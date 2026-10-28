import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root, readJson, writeJson, hash} from '../scripts/lib.mjs';
import {releaseCore} from '../scripts/release.mjs';

async function fixture(t) {
  await fs.mkdir(path.join(root, '.local'), {recursive: true});
  const projectRoot = await fs.mkdtemp(path.join(root, '.local', 'release-test-'));
  t.after(() => fs.rm(projectRoot, {recursive: true, force: true}));
  const workspace = {name: 'release-fixture', version: '3.4.5'};
  const core = {name: '@mono-ui/core', version: '0.2.0'};
  const lab = {name: '@mono-ui/lab', version: '0.1.0', dependencies: {'@mono-ui/core': '0.2.0'}};
  const lock = {...workspace, lockfileVersion: 3, packages: {'': {...workspace}, 'packages/core': {...core}, 'apps/ui-lab': structuredClone(lab)}};
  await writeJson(path.join(projectRoot, 'package.json'), workspace);
  await writeJson(path.join(projectRoot, 'packages/core/package.json'), core);
  await writeJson(path.join(projectRoot, 'apps/ui-lab/package.json'), lab);
  await writeJson(path.join(projectRoot, 'package-lock.json'), lock);
  await fs.mkdir(path.join(projectRoot, 'packages/core/src'));
  await fs.writeFile(path.join(projectRoot, 'packages/core/src/version.ts'), "export const uiVersion = '0.2.0' as const;\n");
  return {projectRoot, archive: path.join(projectRoot, 'releases/mono-ui-core-0.2.0.tgz')};
}

async function changeJson(projectRoot, relative, change) {
  const file = path.join(projectRoot, relative);
  const data = await readJson(file);
  change(data);
  await writeJson(file, data);
}

test('release refuses either existing archive or metadata before npm and preserves original bytes', async t => {
  for (const suffix of ['', '.json']) {
    await t.test(suffix ? 'metadata only' : 'archive only', async child => {
      const {projectRoot, archive} = await fixture(child);
      await fs.mkdir(path.dirname(archive));
      const original = Buffer.from(`existing release fixture ${suffix || 'archive'}\r\n`);
      await fs.writeFile(archive + suffix, original);
      let calls = 0;
      await assert.rejects(releaseCore({projectRoot, npm: () => {calls++;}, log() {}}), /already exists.*immutable/);
      assert.equal(calls, 0);
      assert.deepEqual(await fs.readFile(archive + suffix), original);
      assert.deepEqual(await fs.readdir(path.dirname(archive)), [path.basename(archive + suffix)]);
    });
  }
});

test('release version mismatches stop before npm or release directory creation', async t => {
  const cases = [
    ['source constant', 'version.ts uiVersion', projectRoot => fs.writeFile(path.join(projectRoot, 'packages/core/src/version.ts'), "// Expected release '0.2.0'\nexport const uiVersion = '0.1.1' as const;\n")],
    ['commented export', 'version.ts uiVersion', projectRoot => fs.writeFile(path.join(projectRoot, 'packages/core/src/version.ts'), "/* export const uiVersion = '0.2.0' as const; */\nconst uiVersion = '0.2.0';\n")],
    ['Lab version range', 'apps/ui-lab/package.json dependencies', projectRoot => changeJson(projectRoot, 'apps/ui-lab/package.json', data => {data.dependencies['@mono-ui/core'] = '^0.2.0';})],
    ['workspace lock version', 'package-lock.json version', projectRoot => changeJson(projectRoot, 'package-lock.json', data => {data.version = '0.2.0';})],
    ['workspace lock entry', 'packages[""] version', projectRoot => changeJson(projectRoot, 'package-lock.json', data => {data.packages[''].version = '0.2.0';})],
    ['core lock entry', 'packages/core version', projectRoot => changeJson(projectRoot, 'package-lock.json', data => {data.packages['packages/core'].version = '0.1.1';})],
    ['missing core lock entry', 'packages/core version', projectRoot => changeJson(projectRoot, 'package-lock.json', data => {delete data.packages['packages/core'];})],
    ['Lab dependency lock', 'apps/ui-lab dependencies', projectRoot => changeJson(projectRoot, 'package-lock.json', data => {data.packages['apps/ui-lab'].dependencies['@mono-ui/core'] = '0.1.1';})],
    ['Lab own version lock', 'apps/ui-lab version', projectRoot => changeJson(projectRoot, 'package-lock.json', data => {data.packages['apps/ui-lab'].version = '0.2.0';})],
  ];
  for (const [name, message, change] of cases) {
    await t.test(name, async child => {
      const {projectRoot, archive} = await fixture(child);
      await change(projectRoot);
      let calls = 0;
      await assert.rejects(releaseCore({projectRoot, npm: () => {calls++;}, log() {}}), error => error.message.includes('Release version mismatch') && error.message.includes(message));
      assert.equal(calls, 0);
      await assert.rejects(fs.access(path.dirname(archive)), {code: 'ENOENT'});
    });
  }
});

test('aligned independent workspace and application versions preserve release checks and checksum metadata', async t => {
  const {projectRoot, archive} = await fixture(t);
  const calls = [];
  // This is a byte-level release lifecycle fixture, never a real npm package or build.
  const contents = Buffer.from('isolated package bytes');
  await releaseCore({projectRoot, log() {}, npm: async (args, cwd) => {
    assert.equal(cwd, projectRoot);
    calls.push(args.slice(0, args[0] === 'pack' ? 3 : args.length));
    if (args[0] === 'pack') await fs.writeFile(path.join(args.at(-1), path.basename(archive)), contents);
  }});
  assert.deepEqual(calls, [['run', 'ui:check', '--', '--strict'], ['run', 'typecheck'], ['test'], ['run', 'build:ui'], ['pack', '--workspace', '@mono-ui/core']]);
  assert.deepEqual(await fs.readFile(archive), contents);
  const metadata = await readJson(archive + '.json');
  assert.equal(metadata.name, '@mono-ui/core');
  assert.equal(metadata.version, '0.2.0');
  assert.equal(metadata.sha256, await hash(archive));
  assert.equal(metadata.visualApproval, 'not-implied');
  assert.ok(Number.isFinite(Date.parse(metadata.createdAt)));
  assert.deepEqual((await fs.readdir(path.dirname(archive))).sort(), [path.basename(archive), path.basename(archive) + '.json']);
});

test('release cannot overwrite an archive or metadata created after preflight', async t => {
  for (const suffix of ['', '.json']) {
    await t.test(suffix ? 'late metadata' : 'late archive', async child => {
      const {projectRoot, archive} = await fixture(child);
      const original = Buffer.from(`release from another writer ${suffix}\r\n`);
      await assert.rejects(releaseCore({projectRoot, log() {}, npm: async args => {
        if (args[0] !== 'pack') return;
        await fs.writeFile(path.join(args.at(-1), path.basename(archive)), 'new candidate fixture');
        await fs.writeFile(archive + suffix, original, {flag: 'wx'});
      }}), {code: 'EEXIST'});
      assert.deepEqual(await fs.readFile(archive + suffix), original);
      assert.ok(!(await fs.readdir(path.dirname(archive))).some(name => name.startsWith('.pack-')));
      let calls = 0;
      await assert.rejects(releaseCore({projectRoot, log() {}, npm: () => {calls++;}}), /already exists.*immutable/);
      assert.equal(calls, 0);
      assert.deepEqual(await fs.readFile(archive + suffix), original);
    });
  }
});
