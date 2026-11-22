import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root, readJson, writeJson, hash} from '../scripts/lib.mjs';

async function fixture(t) {
  const base = path.join(root, '.local', 'app-create', 'inputs');
  await fs.mkdir(base, {recursive: true});
  const workspace = await fs.mkdtemp(path.join(base, 'workspace-'));
  t.after(() => fs.rm(workspace, {recursive: true, force: true}));
  await fs.cp(path.join(root, 'templates/desktop'), path.join(workspace, 'templates/desktop'), {recursive: true});
  await fs.mkdir(path.join(workspace, 'scripts'));
  for (const file of ['create-app.mjs', 'lib.mjs']) await fs.copyFile(path.join(root, 'scripts', file), path.join(workspace, 'scripts', file));
  await writeJson(path.join(workspace, 'packages/core/package.json'), {name: '@sukit/core', version: '0.4.29'});
  const archive = path.join(workspace, 'releases/sukit-core-0.4.29.tgz');
  await fs.mkdir(path.dirname(archive));
  // Only naming and dependency-file lifecycle are tested here. test:package installs real archives.
  await fs.writeFile(archive, 'Checksum fixture, not an installable npm package.');
  await writeJson(archive + '.json', {name: '@sukit/core', version: '0.4.29', sha256: await hash(archive)});
  const legacyArchive = path.join(workspace, 'releases/mono-ui-core-0.2.0.tgz');
  await fs.writeFile(legacyArchive, 'Historical checksum fixture, not an installable npm package.');
  await writeJson(legacyArchive + '.json', {name: '@mono-ui/core', version: '0.2.0', sha256: await hash(legacyArchive)});
  const execute = args => spawnSync(process.execPath, [path.join(workspace, 'scripts/create-app.mjs'), ...args], {cwd: workspace, encoding: 'utf8'});
  return {workspace, archive, legacyArchive, execute, project: name => path.join(workspace, 'projects', name)};
}

async function tree(directory) {
  const result = {};
  for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
    const file = path.join(directory, entry.name);
    result[entry.name] = entry.isDirectory() ? await tree(file) : (await fs.readFile(file)).toString('base64');
  }
  return result;
}

async function assertNames(project, machine, display, identifier) {
  const manifest = await readJson(path.join(project, 'package.json'));
  const tauri = await readJson(path.join(project, 'src-tauri/tauri.conf.json'));
  const cargo = await fs.readFile(path.join(project, 'src-tauri/Cargo.toml'), 'utf8');
  const library = `${machine.replaceAll('-', '_')}_lib`;
  assert.equal(manifest.name, machine);
  assert.equal(tauri.productName, display);
  assert.equal(tauri.mainBinaryName, machine);
  assert.equal(tauri.app.windows.find(window => window.label === 'main').title, display);
  assert.equal(tauri.identifier, identifier);
  assert.match(cargo, new RegExp(`\\[package\\]\\s*name = "${machine}"`));
  assert.match(cargo, new RegExp(`\\[lib\\]\\s*name = "${library}"`));
  assert.ok((await fs.readFile(path.join(project, 'src-tauri/src/main.rs'), 'utf8')).includes(`${library}::run()`));
  assert.equal(manifest.version, '0.1.0');
  assert.equal(tauri.version, '0.1.0');
  assert.match(cargo, /version = "0\.1\.0"/);
  const config = await fs.readFile(path.join(project, 'src/app-config.ts'), 'utf8');
  assert.equal(JSON.parse(config.match(/export const appName = (.*);/)[1]), display);
  assert.match(await fs.readFile(path.join(project, 'src/App.tsx'), 'utf8'), /<AppShell brand=\{appName\}/);
}

test('legacy positional and default archive calls generate complete, consistently named applications', async t => {
  const {archive, legacyArchive, execute, project} = await fixture(t);
  for (const [name, args] of [['workbench', ['workbench', archive]], ['report-tool2', ['report-tool2']]]) {
    const result = execute(args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '', 'Ordinary names must not receive a Windows name warning');
    await assertNames(project(name), name, name, `com.example.${name}`);
    assert.match(await fs.readFile(path.join(project(name), 'index.html'), 'utf8'), new RegExp(`<title>${name}</title>`));
    const state = await readJson(path.join(project(name), 'ui-system.json'));
    const manifest = await readJson(path.join(project(name), 'package.json'));
    assert.equal(state.package, '@sukit/core');
    assert.equal(state.version, '0.4.29');
    assert.equal(manifest.dependencies['@sukit/core'], `file:${state.archive}`);
    assert.equal(manifest.dependencies['@mono-ui/core'], undefined);
    assert.match(await fs.readFile(path.join(project(name), 'src/App.tsx'), 'utf8'), /from '@sukit\/core'/);
    assert.equal(state.sha256, await hash(archive));
    assert.equal(state.sha256, await hash(path.join(project(name), state.archive)));
    assert.deepEqual(await readJson(path.join(project(name), state.archive + '.json')), await readJson(archive + '.json'));
    await fs.access(path.join(project(name), 'src-tauri/icons/icon.ico'));
    await fs.access(path.join(project(name), 'scripts/check-ui.mjs'));
    assert.match(result.stdout, new RegExp(`${name}\\.exe`));
  }
  const legacyResult = execute(['legacy-app', legacyArchive]);
  assert.equal(legacyResult.status, 0, legacyResult.stderr);
  const legacyState = await readJson(path.join(project('legacy-app'), 'ui-system.json'));
  const legacyManifest = await readJson(path.join(project('legacy-app'), 'package.json'));
  assert.equal(legacyState.package, '@mono-ui/core');
  assert.equal(legacyManifest.dependencies['@mono-ui/core'], `file:${legacyState.archive}`);
  assert.equal(legacyManifest.dependencies['@sukit/core'], undefined);
  assert.match(await fs.readFile(path.join(project('legacy-app'), 'src/App.tsx'), 'utf8'), /from '@mono-ui\/core'/);
  assert.match(await fs.readFile(path.join(project('legacy-app'), 'src/main.tsx'), 'utf8'), /'@mono-ui\/core\/styles\.css'/);
});

test('display and identifier options preserve Chinese, quotes, ampersands and replacement metacharacters', async t => {
  const {archive, execute, project} = await fixture(t);
  const display = "苏忆 '桌面' & “工作台” $& $$ ${name}";
  const result = execute(['atelier-desktop2', '--display-name', display, archive, '--identifier', 'cn.suvenir.atelier2']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /ASCII 单引号/);
  assert.match(result.stderr, /NSIS/);
  assert.match(result.stderr, /desktop:build:exe/);
  assert.match(result.stderr, /底层尚未修复/);
  await assertNames(project('atelier-desktop2'), 'atelier-desktop2', display, 'cn.suvenir.atelier2');
  const document = await fs.readFile(path.join(project('atelier-desktop2'), 'index.html'), 'utf8');
  assert.ok(document.includes('<title>苏忆 &#39;桌面&#39; &amp; “工作台” $&amp; $$ ${name}</title>'));
  assert.equal((document.match(/<title>/g) ?? []).length, 1);
  const before = await tree(project('atelier-desktop2'));
  const preflight = spawnSync(process.execPath, ['scripts/check-desktop-name.mjs'], {
    cwd: project('atelier-desktop2'), encoding: 'utf8', env: {...process.env, TAURI_ENV_PLATFORM: 'windows', TAURI_CONFIG: '{}', MONO_UI_BUILD_BUNDLES: '["nsis"]'},
  });
  assert.notEqual(preflight.status, 0);
  assert.match(preflight.stderr, /Windows NSIS 打包预检失败/);
  assert.deepEqual(await tree(project('atelier-desktop2')), before, 'Rejected build preflight must preserve all generated files');
});

test('Chinese display names pass the generated Windows NSIS preflight without a warning', async t => {
  const {execute, project} = await fixture(t);
  const display = '苏忆 工作台 & “桌面”';
  const result = execute(['chinese-workbench', '--display-name', display]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  await assertNames(project('chinese-workbench'), 'chinese-workbench', display, 'com.example.chinese-workbench');
  const preflight = spawnSync(process.execPath, ['scripts/check-desktop-name.mjs'], {
    cwd: project('chinese-workbench'), encoding: 'utf8', env: {...process.env, TAURI_ENV_PLATFORM: 'windows', TAURI_CONFIG: '{}', MONO_UI_BUILD_BUNDLES: '["nsis"]'},
  });
  assert.equal(preflight.status, 0, preflight.stderr);
  assert.equal(preflight.stderr, '');
  const manifest = await readJson(path.join(project('chinese-workbench'), 'package.json'));
  const tauri = await readJson(path.join(project('chinese-workbench'), 'src-tauri/tauri.conf.json'));
  assert.equal(manifest.scripts['desktop:build'], 'node scripts/build-desktop.mjs');
  assert.equal(manifest.scripts['desktop:build:exe'], 'node scripts/build-desktop.mjs --no-bundle');
  assert.equal(tauri.build.beforeBuildCommand, 'node scripts/check-desktop-name.mjs && npm run build');
});

test('invalid naming and CLI options fail before creating project output', async t => {
  const {workspace, execute} = await fixture(t);
  const cases = [
    [], ['../outside'], ['Uppercase'], ['con'], ['lpt1'],
    ['valid-app', '--unknown', 'value'], ['valid-app', '--display-name'],
    ['valid-app', '--display-name', '--identifier', 'cn.test.app'],
    ['valid-app', '--identifier', 'cn.test.app', '--identifier', 'cn.other.app'],
    ['valid-app', 'a.tgz', 'extra.tgz'],
    ...['', '  ', ' spaced', 'spaced ', 'name.', 'A"B', 'A<B', 'A>B', 'A/B', 'A\\B', 'A:B', 'A*B', 'A?B', 'A|B', 'line\nbreak'].map(value => ['valid-app', '--display-name', value]),
    ...['', 'not-a-domain', 'com..app', 'com.example/app', 'com.example.app_', 'cn.应用', '.com.app'].map(value => ['valid-app', '--identifier', value]),
  ];
  for (const args of cases) {
    const result = execute(args);
    assert.notEqual(result.status, 0, JSON.stringify(args));
    await assert.rejects(fs.access(path.join(workspace, 'projects')), {code: 'ENOENT'});
  }
});

test('existing target directories and files remain byte-for-byte unchanged', async t => {
  const {workspace, archive, execute, project} = await fixture(t);
  await fs.mkdir(project('existing-app'), {recursive: true});
  await fs.writeFile(path.join(project('existing-app'), 'original.txt'), 'User data must survive.');
  await fs.writeFile(project('file-target'), 'Existing file must survive.');
  const before = await tree(path.join(workspace, 'projects'));
  for (const name of ['existing-app', 'file-target']) {
    const result = execute([name, archive, '--display-name', '新名称']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Destination already exists/);
    assert.deepEqual(await tree(path.join(workspace, 'projects')), before);
  }
});

test('bad release checksum and malformed template fail before creating the target', async t => {
  const {workspace, archive, execute} = await fixture(t);
  await fs.appendFile(archive, 'changed');
  let result = execute(['bad-package', archive]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum/);
  await assert.rejects(fs.access(path.join(workspace, 'projects')), {code: 'ENOENT'});
  await writeJson(archive + '.json', {name: '@sukit/core', version: '0.4.29', sha256: await hash(archive)});
  await fs.writeFile(path.join(workspace, 'templates/desktop/src-tauri/tauri.conf.json'), '{broken');
  result = execute(['bad-template', archive]);
  assert.notEqual(result.status, 0);
  await assert.rejects(fs.access(path.join(workspace, 'projects')), {code: 'ENOENT'});
});

test('generation excludes template caches, generated outputs and stale dependency records', async t => {
  const {workspace, archive, execute, project} = await fixture(t);
  const excluded = ['node_modules/cache.txt', 'dist/assets.txt', 'src-tauri/target/old.exe', 'src-tauri/gen/schema.json', '.local/probe.txt', '.ui-history/backup.txt', 'vendor/old.tgz', 'package-lock.json', 'src-tauri/Cargo.lock'];
  for (const relative of excluded) {
    const file = path.join(workspace, 'templates/desktop', relative);
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, 'old generated fixture');
  }
  const result = execute(['clean-template', archive]);
  assert.equal(result.status, 0, result.stderr);
  for (const relative of excluded) await assert.rejects(fs.access(path.join(project('clean-template'), relative)), {code: 'ENOENT'});
  await fs.access(path.join(project('clean-template'), 'src/App.tsx'));
  await fs.access(path.join(project('clean-template'), 'vendor', path.basename(archive)));
});
