import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root} from '../scripts/lib.mjs';
import {checkGuidelineLinks} from '../scripts/guideline-links.mjs';

async function fixture(t) {
  const local = path.join(root, '.local');
  await fs.mkdir(local, {recursive: true});
  const directory = await fs.mkdtemp(path.join(local, 'core-build-test-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const core = path.join(directory, 'packages', 'core');
  await fs.mkdir(core, {recursive: true});
  await fs.mkdir(path.join(directory, 'scripts'));
  for (const file of ['build-ui.mjs', 'copy-assets.mjs', 'guideline-links.mjs', 'lib.mjs']) {
    await fs.copyFile(path.join(root, 'scripts', file), path.join(directory, 'scripts', file));
  }
  await fs.copyFile(path.join(root, 'tsconfig.base.json'), path.join(directory, 'tsconfig.base.json'));
  await fs.copyFile(path.join(root, 'packages/core/tsconfig.build.json'), path.join(core, 'tsconfig.build.json'));
  await fs.cp(path.join(root, 'packages/core/src'), path.join(core, 'src'), {recursive: true});
  await fs.copyFile(path.join(root, 'packages/core/README.md'), path.join(core, 'README.md'));
  await fs.copyFile(path.join(root, 'packages/core/CHANGELOG.md'), path.join(core, 'CHANGELOG.md'));
  await fs.cp(path.join(root, 'packages/core/docs'), path.join(core, 'docs'), {recursive: true});
  await fs.mkdir(path.join(directory, 'docs'));
  for (const file of await fs.readdir(path.join(root, 'docs'), {withFileTypes: true})) {
    if (file.isFile()) {
      await fs.copyFile(path.join(root, 'docs', file.name), path.join(directory, 'docs', file.name));
    }
  }
  const cwd = path.join(directory, 'unrelated-working-directory');
  await fs.mkdir(cwd);
  return {directory, core, dist: path.join(core, 'dist'), cwd};
}

function execute(directory, cwd, script = 'build-ui.mjs') {
  return spawnSync(process.execPath, [path.join(directory, 'scripts', script)], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
  });
}

test('component build removes obsolete JS and declarations and keeps all current assets from another cwd', async t => {
  const {directory, core, dist, cwd} = await fixture(t);
  await fs.mkdir(path.join(dist, 'obsolete'), {recursive: true});
  const stale = ['removed.js', 'removed.d.ts', 'obsolete/nested.js', 'obsolete/nested.d.ts'];
  for (const file of stale) {
    await fs.writeFile(path.join(dist, file), 'obsolete build fixture');
  }
  const protectedFiles = [
    'unrelated-working-directory/dist/keep.txt',
    'releases/keep.tgz',
    'projects/consumer/vendor/keep.tgz',
    'projects/consumer/.ui-history/keep.json',
    'apps/other/dist/keep.js',
  ];
  for (const file of protectedFiles) {
    await fs.mkdir(path.dirname(path.join(directory, file)), {recursive: true});
    await fs.writeFile(path.join(directory, file), `protected fixture: ${file}`);
  }

  const result = execute(directory, cwd);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const file of stale) {
    await assert.rejects(fs.access(path.join(dist, file)), {code: 'ENOENT'});
  }
  for (const source of await fs.readdir(path.join(core, 'src'))) {
    if (/\.tsx?$/.test(source)) {
      for (const extension of ['.js', '.d.ts']) {
        const file = source.replace(/\.tsx?$/, extension);
        assert.ok((await fs.stat(path.join(dist, file))).size > 0, `Missing compiler output: ${file}`);
      }
    }
  }
  for (const file of ['styles.css', 'tokens.css']) {
    assert.deepEqual(await fs.readFile(path.join(dist, file)), await fs.readFile(path.join(core, 'src', file)));
  }
  const guides = ['ARCHITECTURE.md', 'DECISIONS.md', 'DESIGN.md', 'FILES.md', 'SOURCES.md', 'TESTING.md', 'VERSIONING.md', 'VISUAL_REVIEW.md', 'WORKFLOW.md', 'visual-review.json'];
  assert.deepEqual((await fs.readdir(path.join(dist, 'guidelines'))).sort(), guides.sort());
  for (const file of guides) {
    const content = await fs.readFile(path.join(dist, 'guidelines', file), 'utf8');
    if (file === 'visual-review.json') {
      const source = JSON.parse(await fs.readFile(path.join(directory, 'docs', file), 'utf8'));
      const packaged = JSON.parse(content);
      assert.equal(packaged.status, source.status);
      assert.deepEqual(packaged.referenceScreens, []);
    } else {
      assert.match(content, /固定版本组件包规范快照/);
      if (!['ARCHITECTURE.md', 'VERSIONING.md', 'FILES.md', 'WORKFLOW.md'].includes(file)) {
        assert.ok(content.endsWith(await fs.readFile(path.join(directory, 'docs', file), 'utf8')));
      }
    }
  }
  assert.ok(await checkGuidelineLinks(core) > 0);
  assert.ok((await fs.stat(path.join(core, 'docs/API.md'))).size > 0);
  for (const file of protectedFiles) {
    assert.equal(await fs.readFile(path.join(directory, file), 'utf8'), `protected fixture: ${file}`);
  }
});

test('component build and asset copy refuse redirected dist and preserve its target', async t => {
  const {directory, dist, cwd} = await fixture(t);
  const target = path.join(directory, 'releases');
  await fs.mkdir(target);
  await fs.writeFile(path.join(target, 'keep.tgz'), 'protected release fixture');
  await fs.symlink(target, dist, process.platform === 'win32' ? 'junction' : 'dir');

  for (const script of ['build-ui.mjs', 'copy-assets.mjs']) {
    const result = execute(directory, cwd, script);
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing to (clean|copy assets)/);
    assert.deepEqual(await fs.readdir(target), ['keep.tgz']);
    assert.equal(await fs.readFile(path.join(target, 'keep.tgz'), 'utf8'), 'protected release fixture');
  }
});

test('component build stops before copying assets when compilation fails', async t => {
  const {directory, core, dist, cwd} = await fixture(t);
  await fs.appendFile(path.join(core, 'src', 'index.ts'), '\nconst invalidBuildFixture: string = 1;\n');
  const result = execute(directory, cwd);
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tsc failed/);
  for (const file of ['styles.css', 'tokens.css', 'guidelines']) {
    await assert.rejects(fs.access(path.join(dist, file)), {code: 'ENOENT'});
  }
});
