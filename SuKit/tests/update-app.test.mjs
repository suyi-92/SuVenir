import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root, hash, readJson, writeJson} from '../scripts/lib.mjs';
import {upgradeApp} from '../scripts/update-app.mjs';

async function fixture(t, pinned = '0.4.28') {
  await fs.mkdir(path.join(root, '.local'), {recursive: true});
  const directory = await fs.mkdtemp(path.join(root, '.local', 'app-upgrade-test-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const project = path.join(directory, 'consumer');
  const releases = path.join(directory, 'test-packages');
  await fs.mkdir(releases);
  await fs.mkdir(path.join(project, 'vendor'), {recursive: true});
  const archives = {};
  for (const version of ['0.4.28', '0.4.29']) {
    const file = path.join(releases, `sukit-core-${version}.tgz`);
    await fs.writeFile(file, `Checksum fixture ${version}, not an installable package.\n`);
    const meta = {name: '@sukit/core', version, sha256: await hash(file)};
    await writeJson(file + '.json', meta);
    archives[version] = {file, meta};
  }
  for (const version of new Set(['0.4.28', pinned])) {
    const source = archives[version].file;
    for (const suffix of ['', '.json']) await fs.copyFile(source + suffix, path.join(project, 'vendor', path.basename(source) + suffix));
  }
  // Deliberately preserve formatting and an installed/locked old version.
  await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({name: 'fixture', dependencies: {'@sukit/core': `file:vendor/sukit-core-${pinned}.tgz`}}, null, 4) + '\n');
  await writeJson(path.join(project, 'ui-system.json'), {schemaVersion: 1, package: '@sukit/core', version: pinned, archive: `vendor/sukit-core-${pinned}.tgz`, sha256: archives[pinned].meta.sha256, history: []});
  await fs.writeFile(path.join(project, 'package-lock.json'), '{"fixture":"old installed dependency 0.4.28"}\n');
  await writeJson(path.join(project, 'node_modules/@sukit/core/package.json'), {version: '0.4.28'});
  await fs.mkdir(path.join(project, '.ui-history', 'old-recovery'), {recursive: true});
  await fs.writeFile(path.join(project, '.ui-history', 'old-recovery', 'keep.txt'), 'existing rollback material');
  return {directory, project, archives, release: archives['0.4.29'].file};
}

async function tree(directory, omitNewHistory = false) {
  const result = {};
  async function walk(current) {
    for (const entry of await fs.readdir(current, {withFileTypes: true})) {
      const file = path.join(current, entry.name);
      const relative = path.relative(directory, file).replaceAll(path.sep, '/');
      if (omitNewHistory && relative.startsWith('.ui-history/') && !relative.startsWith('.ui-history/old-recovery')) continue;
      result[relative] = entry.isDirectory() ? 'directory' : (await fs.readFile(file)).toString('base64');
      if (entry.isDirectory()) await walk(file);
    }
  }
  await walk(directory);
  return result;
}

test('already-pinned check verifies every record and vendor field; dry runs never mutate', async t => {
  const cases = [
    ['state version', 'ui-system.json version', async project => {const state = await readJson(path.join(project, 'ui-system.json')); state.version = '0.0.9'; await writeJson(path.join(project, 'ui-system.json'), state);}],
    ['state checksum', 'ui-system.json sha256', async project => {const state = await readJson(path.join(project, 'ui-system.json')); state.sha256 = 'incorrect'; await writeJson(path.join(project, 'ui-system.json'), state);}],
    ['state path', 'ui-system.json archive', async project => {const state = await readJson(path.join(project, 'ui-system.json')); state.archive = 'vendor/wrong.tgz'; await writeJson(path.join(project, 'ui-system.json'), state);}],
    ['dependency range', 'package.json dependencies', async project => {const pkg = await readJson(path.join(project, 'package.json')); pkg.dependencies['@sukit/core'] = '^0.4.29'; await writeJson(path.join(project, 'package.json'), pkg);}],
    ['missing dependency', 'package.json dependencies', async project => {const pkg = await readJson(path.join(project, 'package.json')); delete pkg.dependencies; await writeJson(path.join(project, 'package.json'), pkg);}],
    ['missing vendor', 'sukit-core-0.4.29.tgz: missing', project => fs.unlink(path.join(project, 'vendor/sukit-core-0.4.29.tgz'))],
    ['corrupt vendor', 'does not match', project => fs.writeFile(path.join(project, 'vendor/sukit-core-0.4.29.tgz'), 'corrupt archive')],
    ['missing metadata', '.tgz.json: missing', project => fs.unlink(path.join(project, 'vendor/sukit-core-0.4.29.tgz.json'))],
    ['invalid metadata', 'metadata does not match', project => fs.writeFile(path.join(project, 'vendor/sukit-core-0.4.29.tgz.json'), '{invalid')],
  ];
  for (const [name, message, mutate] of cases) {
    await t.test(name, async child => {
      const {project, release} = await fixture(child, '0.4.29');
      await mutate(project);
      const before = await tree(project);
      const lock = await fs.readFile(path.join(project, 'package-lock.json'));
      const logs = [];
      const result = await upgradeApp(project, release, {log: text => logs.push(text)});
      assert.equal(result.changed, false);
      assert.ok(logs.join('\n').includes(message));
      assert.ok(!logs.join('\n').includes('Already pinned'));
      assert.deepEqual(await tree(project), before);
      await upgradeApp(project, release, {apply: true, log() {}});
      assert.deepEqual(await fs.readFile(path.join(project, 'package-lock.json')), lock);
      assert.equal((await readJson(path.join(project, 'node_modules/@sukit/core/package.json'))).version, '0.4.28');
      const repaired = await tree(project);
      assert.equal((await upgradeApp(project, release, {apply: true, log() {}})).changed, false);
      assert.deepEqual(await tree(project), repaired);
      assert.equal(await fs.readFile(path.join(project, '.ui-history/old-recovery/keep.txt'), 'utf8'), 'existing rollback material');
    });
  }
});

test('a consistent target pending npm install is a no-op, not an upgrade failure', async t => {
  const {project, release} = await fixture(t, '0.4.29');
  const before = await tree(project);
  const result = await upgradeApp(project, release, {apply: true, log() {}});
  assert.equal(result.changed, false);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(await tree(project), before);
});

test('failed second dependency replacement restores exact bytes and newly copied vendor files', async t => {
  const {project, release} = await fixture(t);
  const before = await tree(project, true);
  let dependencyWrites = 0;
  const io = {...fs, rename: async (source, destination) => {
    if (['package.json', 'ui-system.json'].includes(path.basename(destination)) && ++dependencyWrites === 2) {
      throw new Error('second dependency write fixture');
    }
    return fs.rename(source, destination);
  }};
  let failure;
  try {
    await upgradeApp(project, release, {apply: true, io, log() {}});
  } catch (error) {
    failure = error;
  }
  assert.ok(failure);
  assert.match(failure.message, /second dependency write fixture[\s\S]*Attempted target changes restored/);
  assert.deepEqual(await tree(project, true), before);
  const backup = failure.message.match(/Backup location: (.+)$/)[1];
  for (const file of ['package.json', 'package-lock.json', 'ui-system.json']) {
    assert.deepEqual(await fs.readFile(path.join(backup, file)), await fs.readFile(path.join(project, file)));
  }
  assert.equal((await readJson(path.join(backup, 'recovery.json'))).files.find(file => file.file.endsWith('0.4.29.tgz')).existed, false);
});

test('failed recovery names each remaining file and keeps its backup and old rollback material', async t => {
  const {project, release} = await fixture(t);
  const packagePath = path.join(project, 'package.json');
  const original = await fs.readFile(packagePath);
  const state = await fs.readFile(path.join(project, 'ui-system.json'));
  const io = {...fs,
    rename: async (source, destination) => {
      if (destination === path.join(project, 'ui-system.json')) throw new Error('second dependency write fixture');
      return fs.rename(source, destination);
    },
    copyFile: async (source, destination) => {
      if (destination === packagePath) throw new Error('restore failure fixture');
      return fs.copyFile(source, destination);
    },
  };
  let failure;
  try {
    await upgradeApp(project, release, {apply: true, io, log() {}});
  } catch (error) {
    failure = error;
  }
  assert.ok(failure);
  assert.match(failure.message, /Recovery incomplete/);
  assert.ok(failure.message.includes(packagePath));
  assert.match(failure.message, /restore failure fixture/);
  const backup = failure.message.match(/Backup location: (.+)$/)[1];
  assert.ok(failure.message.includes(path.join(backup, 'package.json')));
  assert.deepEqual(await fs.readFile(path.join(backup, 'package.json')), original);
  assert.notDeepEqual(await fs.readFile(packagePath), original);
  assert.deepEqual(await fs.readFile(path.join(project, 'ui-system.json')), state);
  await assert.rejects(fs.access(path.join(project, 'vendor/sukit-core-0.4.29.tgz')), {code: 'ENOENT'});
  assert.equal(await fs.readFile(path.join(project, '.ui-history/old-recovery/keep.txt'), 'utf8'), 'existing rollback material');
});

test('preparation and input-validation failures happen before any file replacement', async t => {
  const {project, release} = await fixture(t);
  const before = await tree(project, true);
  let replacements = 0;
  const io = {...fs,
    writeFile: async (file, ...args) => {
      if (file.includes(`${path.sep}.prepared${path.sep}`) && file.endsWith('ui-system.json')) throw new Error('preparation failure fixture');
      return fs.writeFile(file, ...args);
    },
    rename: async (...args) => {replacements++; return fs.rename(...args);},
  };
  await assert.rejects(upgradeApp(project, release, {apply: true, io, log() {}}), /preparation failure fixture[\s\S]*no target replacements attempted/);
  assert.equal(replacements, 0);
  assert.deepEqual(await tree(project, true), before);
  await fs.appendFile(release, 'tampered');
  const afterPreparation = await tree(project);
  await assert.rejects(upgradeApp(project, release, {apply: true, log() {}}), /checksum/);
  assert.deepEqual(await tree(project), afterPreparation);
});

test('cross-identity upgrade and rollback migrate manifests and source imports with backup recovery', async t => {
  const {directory, release} = await fixture(t);
  const legacyFile = path.join(directory, 'test-packages', 'mono-ui-core-0.4.28.tgz');
  await fs.writeFile(legacyFile, 'Legacy checksum fixture\r\n');
  const legacyMeta = {name: '@mono-ui/core', version: '0.4.28', sha256: await hash(legacyFile)};
  await writeJson(legacyFile + '.json', legacyMeta);
  const consumer = path.join(directory, 'legacy-consumer');
  await fs.mkdir(path.join(consumer, 'vendor'), {recursive: true});
  await fs.mkdir(path.join(consumer, 'src'), {recursive: true});
  for (const suffix of ['', '.json']) await fs.copyFile(legacyFile + suffix, path.join(consumer, 'vendor', path.basename(legacyFile) + suffix));
  await fs.writeFile(path.join(consumer, 'package.json'), '{\r\n  "name": "legacy-consumer",\r\n  "dependencies": {\r\n    "@mono-ui/core": "file:vendor/mono-ui-core-0.4.28.tgz",\r\n    "react": "19.1.1"\r\n  }\r\n}\r\n');
  await fs.writeFile(path.join(consumer, 'ui-system.json'), JSON.stringify({schemaVersion: 1, package: '@mono-ui/core', version: '0.4.28', archive: 'vendor/mono-ui-core-0.4.28.tgz', sha256: legacyMeta.sha256, history: []}, null, 2).replaceAll('\n', '\r\n') + '\r\n');
  await fs.writeFile(path.join(consumer, 'vite.config.ts'), "export const chunk = '/node_modules/@mono-ui/core/';\r\n");
  await fs.writeFile(path.join(consumer, 'src/App.tsx'), "import {Button} from '@mono-ui/core';\r\nimport '@mono-ui/core/styles.css';\r\nconst keep = '@mono-ui/core-extra';\r\nconst keepUnderscore = '@mono-ui/core_helper';\r\n");

  const dry = await upgradeApp(consumer, release, {log() {}});
  assert.equal(dry.changed, false);
  assert.match(await fs.readFile(path.join(consumer, 'src/App.tsx'), 'utf8'), /@mono-ui\/core';/);

  const applied = await upgradeApp(consumer, release, {apply: true, log() {}});
  assert.equal(applied.changed, true);
  const upgradedPkgText = await fs.readFile(path.join(consumer, 'package.json'), 'utf8');
  assert.ok(upgradedPkgText.includes('\r\n') && !/[^\r]\n/.test(upgradedPkgText));
  const upgradedPkg = JSON.parse(upgradedPkgText);
  assert.equal(upgradedPkg.dependencies['@sukit/core'], 'file:vendor/sukit-core-0.4.29.tgz');
  assert.equal(upgradedPkg.dependencies['@mono-ui/core'], undefined);
  assert.equal((await readJson(path.join(consumer, 'ui-system.json'))).package, '@sukit/core');
  assert.match(await fs.readFile(path.join(consumer, 'vite.config.ts'), 'utf8'), /\/node_modules\/@sukit\/core\//);
  const upgradedApp = await fs.readFile(path.join(consumer, 'src/App.tsx'), 'utf8');
  assert.match(upgradedApp, /from '@sukit\/core'/);
  assert.match(upgradedApp, /import '@sukit\/core\/styles\.css'/);
  assert.match(upgradedApp, /'@mono-ui\/core-extra'/);
  assert.match(upgradedApp, /'@mono-ui\/core_helper'/);
  assert.match(await fs.readFile(path.join(applied.backup, 'src/App.tsx'), 'utf8'), /from '@mono-ui\/core'/);

  const rolledBack = await upgradeApp(consumer, legacyFile, {apply: true, log() {}});
  assert.equal(rolledBack.changed, true);
  const restoredPkg = await readJson(path.join(consumer, 'package.json'));
  assert.equal(restoredPkg.dependencies['@mono-ui/core'], 'file:vendor/mono-ui-core-0.4.28.tgz');
  assert.equal(restoredPkg.dependencies['@sukit/core'], undefined);
  assert.equal((await readJson(path.join(consumer, 'ui-system.json'))).package, '@mono-ui/core');
  const rolledBackApp = await fs.readFile(path.join(consumer, 'src/App.tsx'), 'utf8');
  assert.match(rolledBackApp, /from '@mono-ui\/core'/);
  assert.match(rolledBackApp, /'@mono-ui\/core-extra'/);
});

test('cross-identity migration fails closed on linked source paths and syncs legacy template ownership scripts with backup recovery', async t => {
  const {directory, release} = await fixture(t);
  const legacyFile = path.join(directory, 'test-packages', 'mono-ui-core-0.4.28.tgz');
  await fs.writeFile(legacyFile, 'Legacy template checksum fixture\r\n');
  const legacyMeta = {name: '@mono-ui/core', version: '0.4.28', sha256: await hash(legacyFile)};
  await writeJson(legacyFile + '.json', legacyMeta);

  const consumer = path.join(directory, 'legacy-template-app');
  await fs.cp(path.join(root, 'templates/desktop'), consumer, {recursive: true});
  await fs.mkdir(path.join(consumer, 'vendor'), {recursive: true});
  for (const suffix of ['', '.json']) await fs.copyFile(legacyFile + suffix, path.join(consumer, 'vendor', path.basename(legacyFile) + suffix));

  // Simulate pre-0.4.29 template project where scripts/lib.mjs, scripts/ui-ownership.mjs and src/* only know @mono-ui/core
  const legacyLib = (await fs.readFile(path.join(consumer, 'scripts/lib.mjs'), 'utf8'))
    .replaceAll("['@sukit/core','@mono-ui/core']", "['@mono-ui/core']")
    .replaceAll('@sukit/core', '@mono-ui/core');
  const legacyOwnership = (await fs.readFile(path.join(consumer, 'scripts/ui-ownership.mjs'), 'utf8'))
    .replaceAll("['@sukit/core','@mono-ui/core']", "['@mono-ui/core']")
    .replaceAll("id==='@sukit/core'||id==='@mono-ui/core'", "id==='@mono-ui/core'")
    .replaceAll('@sukit/core', '@mono-ui/core');
  await fs.writeFile(path.join(consumer, 'scripts/lib.mjs'), legacyLib, 'utf8');
  await fs.writeFile(path.join(consumer, 'scripts/ui-ownership.mjs'), legacyOwnership, 'utf8');
  for (const rel of ['src/App.tsx', 'src/main.tsx']) {
    const srcText = await fs.readFile(path.join(consumer, rel), 'utf8');
    await fs.writeFile(path.join(consumer, rel), srcText.replaceAll('@sukit/core', '@mono-ui/core'), 'utf8');
  }
  const pkg = await readJson(path.join(consumer, 'package.json'));
  delete pkg.dependencies['@sukit/core'];
  pkg.dependencies['@mono-ui/core'] = 'file:vendor/mono-ui-core-0.4.28.tgz';
  await writeJson(path.join(consumer, 'package.json'), pkg);
  await writeJson(path.join(consumer, 'ui-system.json'), {
    schemaVersion: 1,
    package: '@mono-ui/core',
    version: '0.4.28',
    archive: 'vendor/mono-ui-core-0.4.28.tgz',
    sha256: legacyMeta.sha256,
    history: [],
  });

  // 1. Fail-closed check when src/ contains a linked directory/junction
  const externalDir = path.join(directory, 'external-src');
  await fs.mkdir(externalDir, {recursive: true});
  await fs.writeFile(path.join(externalDir, 'Leak.tsx'), "import {Button} from '@mono-ui/core';\n");
  const linkedPath = path.join(consumer, 'src', 'linked-external');
  await fs.symlink(externalDir, linkedPath, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(upgradeApp(consumer, release, {apply: true, log() {}}), /Expected an unlinked path during source migration/);
  await fs.unlink(linkedPath);

  // 2. Upgrade to @sukit/core syncs scripts/lib.mjs & scripts/ui-ownership.mjs and backs up original scripts
  const applied = await upgradeApp(consumer, release, {apply: true, log() {}});
  assert.equal(applied.changed, true);
  assert.equal(await fs.readFile(path.join(applied.backup, 'scripts/ui-ownership.mjs'), 'utf8'), legacyOwnership);
  assert.equal(await fs.readFile(path.join(applied.backup, 'scripts/lib.mjs'), 'utf8'), legacyLib);

  // Stage minimal installed @sukit/core + typescript symlink/module resolution so consumer's own `node scripts/check-ui.mjs --strict` runs cleanly
  await fs.symlink(
    path.join(root, 'node_modules'),
    path.join(consumer, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const checkRun = spawnSync(process.execPath, [path.join(consumer, 'scripts/check-ui.mjs'), '--strict'], {
    cwd: consumer,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(checkRun.status, 0, checkRun.stdout + checkRun.stderr);
  assert.match(checkRun.stdout, /UI ownership check passed/);

  // 3. Restoring backed-up files from .ui-history restores exact pre-upgrade legacy scripts and manifests
  for (const rel of ['package.json', 'ui-system.json', 'src/App.tsx', 'src/main.tsx', 'scripts/lib.mjs', 'scripts/ui-ownership.mjs']) {
    await fs.copyFile(path.join(applied.backup, rel), path.join(consumer, rel));
  }
  assert.equal(await fs.readFile(path.join(consumer, 'scripts/ui-ownership.mjs'), 'utf8'), legacyOwnership);
  assert.equal((await readJson(path.join(consumer, 'ui-system.json'))).package, '@mono-ui/core');
});
