import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root, hash, readJson, writeJson} from '../scripts/lib.mjs';
import {upgradeApp} from '../scripts/update-app.mjs';

async function fixture(t, pinned = '0.1.0') {
  await fs.mkdir(path.join(root, '.local'), {recursive: true});
  const directory = await fs.mkdtemp(path.join(root, '.local', 'app-upgrade-test-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const project = path.join(directory, 'consumer');
  const releases = path.join(directory, 'test-packages');
  await fs.mkdir(releases);
  await fs.mkdir(path.join(project, 'vendor'), {recursive: true});
  const archives = {};
  for (const version of ['0.1.0', '0.1.1']) {
    const file = path.join(releases, `mono-ui-core-${version}.tgz`);
    await fs.writeFile(file, `Checksum fixture ${version}, not an installable package.\n`);
    const meta = {name: '@mono-ui/core', version, sha256: await hash(file)};
    await writeJson(file + '.json', meta);
    archives[version] = {file, meta};
  }
  for (const version of new Set(['0.1.0', pinned])) {
    const source = archives[version].file;
    for (const suffix of ['', '.json']) await fs.copyFile(source + suffix, path.join(project, 'vendor', path.basename(source) + suffix));
  }
  // Deliberately preserve formatting and an installed/locked old version.
  await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({name: 'fixture', dependencies: {'@mono-ui/core': `file:vendor/mono-ui-core-${pinned}.tgz`}}, null, 4) + '\n');
  await writeJson(path.join(project, 'ui-system.json'), {schemaVersion: 1, package: '@mono-ui/core', version: pinned, archive: `vendor/mono-ui-core-${pinned}.tgz`, sha256: archives[pinned].meta.sha256, history: []});
  await fs.writeFile(path.join(project, 'package-lock.json'), '{"fixture":"old installed dependency 0.1.0"}\n');
  await writeJson(path.join(project, 'node_modules/@mono-ui/core/package.json'), {version: '0.1.0'});
  await fs.mkdir(path.join(project, '.ui-history', 'old-recovery'), {recursive: true});
  await fs.writeFile(path.join(project, '.ui-history', 'old-recovery', 'keep.txt'), 'existing rollback material');
  return {directory, project, archives, release: archives['0.1.1'].file};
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
    ['dependency range', 'package.json dependencies', async project => {const pkg = await readJson(path.join(project, 'package.json')); pkg.dependencies['@mono-ui/core'] = '^0.1.1'; await writeJson(path.join(project, 'package.json'), pkg);}],
    ['missing dependency', 'package.json dependencies', async project => {const pkg = await readJson(path.join(project, 'package.json')); delete pkg.dependencies; await writeJson(path.join(project, 'package.json'), pkg);}],
    ['missing vendor', 'mono-ui-core-0.1.1.tgz: missing', project => fs.unlink(path.join(project, 'vendor/mono-ui-core-0.1.1.tgz'))],
    ['corrupt vendor', 'does not match', project => fs.writeFile(path.join(project, 'vendor/mono-ui-core-0.1.1.tgz'), 'corrupt archive')],
    ['missing metadata', '.tgz.json: missing', project => fs.unlink(path.join(project, 'vendor/mono-ui-core-0.1.1.tgz.json'))],
    ['invalid metadata', 'metadata does not match', project => fs.writeFile(path.join(project, 'vendor/mono-ui-core-0.1.1.tgz.json'), '{invalid')],
  ];
  for (const [name, message, mutate] of cases) {
    await t.test(name, async child => {
      const {project, release} = await fixture(child, '0.1.1');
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
      assert.equal((await readJson(path.join(project, 'node_modules/@mono-ui/core/package.json'))).version, '0.1.0');
      const repaired = await tree(project);
      assert.equal((await upgradeApp(project, release, {apply: true, log() {}})).changed, false);
      assert.deepEqual(await tree(project), repaired);
      assert.equal(await fs.readFile(path.join(project, '.ui-history/old-recovery/keep.txt'), 'utf8'), 'existing rollback material');
    });
  }
});

test('a consistent target pending npm install is a no-op, not an upgrade failure', async t => {
  const {project, release} = await fixture(t, '0.1.1');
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
  assert.equal((await readJson(path.join(backup, 'recovery.json'))).files.find(file => file.file.endsWith('0.1.1.tgz')).existed, false);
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
  await assert.rejects(fs.access(path.join(project, 'vendor/mono-ui-core-0.1.1.tgz')), {code: 'ENOENT'});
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
