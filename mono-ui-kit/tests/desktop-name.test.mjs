import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root, writeJson} from '../scripts/lib.mjs';
import {checkDesktopName} from '../templates/desktop/scripts/check-desktop-name.mjs';

async function fixture(t) {
  const base = path.join(root, '.local', 'round-2', 'inputs');
  await fs.mkdir(base, {recursive:true});
  const projectRoot = await fs.mkdtemp(path.join(base, 'desktop-name-'));
  t.after(() => fs.rm(projectRoot, {recursive:true, force:true}));
  const config = {productName: "Test's desk", bundle: {active:true, targets:['nsis']}};
  await writeJson(path.join(projectRoot, 'src-tauri/tauri.conf.json'), config);
  return {projectRoot, config};
}

async function buildFixture(t) {
  const fixtureFiles = await fixture(t);
  const {projectRoot} = fixtureFiles;
  await fs.mkdir(path.join(projectRoot, 'scripts'), {recursive:true});
  await fs.copyFile(path.join(root, 'templates/desktop/scripts/build-desktop.mjs'), path.join(projectRoot, 'scripts/build-desktop.mjs'));
  const cli = path.join(projectRoot, 'node_modules/@tauri-apps/cli');
  await fs.mkdir(cli, {recursive:true});
  await fs.writeFile(path.join(cli, 'tauri.js'), 'console.log(JSON.stringify({args:process.argv.slice(2),bundles:process.env.MONO_UI_BUILD_BUNDLES}));');
  return fixtureFiles;
}

function runBuildWrapper(projectRoot, args) {
  const result = spawnSync(process.execPath, ['scripts/build-desktop.mjs', ...args], {cwd:projectRoot, encoding:'utf8', env:{...process.env, MONO_UI_BUILD_BUNDLES:'["inherited-must-not-leak"]'}});
  assert.equal(result.status, 0, result.stderr);
  const forwarded = JSON.parse(result.stdout);
  assert.deepEqual(forwarded.args, ['build', ...args]);
  return forwarded;
}

test('Windows NSIS name preflight follows effective productName and leaves the config untouched', async t => {
  const {projectRoot, config} = await fixture(t);
  const environment = {TAURI_ENV_PLATFORM:'windows'};
  await assert.rejects(checkDesktopName({projectRoot, environment, platform:'linux'}), /Windows NSIS 打包预检失败/);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(projectRoot, 'src-tauri/tauri.conf.json'))), config);
  await checkDesktopName({projectRoot, environment:{...environment, TAURI_CONFIG:'{"productName":"普通中文 “名称”"}'}});
  await writeJson(path.join(projectRoot, 'src-tauri/tauri.windows.conf.json'), {productName:'Windows title'});
  await checkDesktopName({projectRoot, environment});
  await assert.rejects(checkDesktopName({projectRoot, environment:{...environment, TAURI_CONFIG:JSON.stringify({productName:"Override's name"})}}), /Windows NSIS 打包预检失败/);
  for (const targets of ['nsis', ['NSIS'], 'all']) {
    await assert.rejects(checkDesktopName({projectRoot, environment:{...environment, TAURI_CONFIG:JSON.stringify({productName:"Override's name",bundle:{targets}})}}), /Windows NSIS 打包预检失败/);
  }
});

test('non-Windows, EXE-only and non-NSIS builds are not blocked by the NSIS limitation', async t => {
  const {projectRoot} = await fixture(t);
  await checkDesktopName({projectRoot, environment:{TAURI_ENV_PLATFORM:'linux'}, platform:'win32'});
  for (const patch of [{bundle:{active:false}}, {bundle:{targets:['msi']}}]) {
    await checkDesktopName({projectRoot, environment:{TAURI_ENV_PLATFORM:'windows', TAURI_CONFIG:JSON.stringify(patch)}});
  }
  for (const bundles of [[], ['msi']]) {
    await checkDesktopName({projectRoot, environment:{TAURI_ENV_PLATFORM:'windows', MONO_UI_BUILD_BUNDLES:JSON.stringify(bundles)}});
  }
  await assert.rejects(checkDesktopName({projectRoot, environment:{TAURI_ENV_PLATFORM:'windows', TAURI_CONFIG:'{"bundle":{"active":false}}', MONO_UI_BUILD_BUNDLES:'["nsis"]'}}), /Windows NSIS 打包预检失败/);
});

test('desktop build forwards CLI arguments unchanged and conveys bundle selection to the Tauri hook', async t => {
  const {projectRoot} = await buildFixture(t);
  for (const [args, bundles] of [
    [[], undefined], [['--no-bundle'], []], [['--bundles','msi'], ['msi']],
    [['--bundles=nsis'], ['nsis']], [['--bundles=msi','nsis'], ['msi','nsis']],
    [['-b','msi'], ['msi']], [['-bnsis'], ['nsis']], [['-b=msi','nsis'], ['msi','nsis']],
    [['--bundles','msi,nsis','--debug'], ['msi','nsis']], [['--bundles','nsis','-bmsi'], ['nsis','msi']],
    [['-dbmsi'], ['msi']], [['-vbmsi'], ['msi']], [['-db','nsis'], ['nsis']],
    [['-vvdb=msi','nsis'], ['msi','nsis']], [['-dbmsi','-vbnsis'], ['msi','nsis']],
    [['-dbmsi','--no-bundle'], []], [['--no-bundle','-dbnsis'], []],
    [['--config','{"productName":"名字"}','--target','x86_64-pc-windows-msvc'], undefined],
    [['-rbmsi','-tbnsis','-fbmsi','-cbnsis','-drbmsi'], undefined],
    [['--runner=bmsi','--config=dbnsis','-xbmsi'], undefined],
    [['--','--no-bundle'], undefined], [['--','-dbnsis'], undefined],
    [['-dbmsi','--','-dbnsis','--no-bundle'], ['msi']],
  ]) {
    const forwarded = runBuildWrapper(projectRoot, args);
    assert.equal(forwarded.bundles, bundles === undefined ? undefined : JSON.stringify(bundles));
  }
});

test('grouped bundle arguments govern the actual Windows apostrophe-name preflight', async t => {
  const {projectRoot, config} = await buildFixture(t);
  for (const args of [['-dbmsi'], ['-vbmsi'], ['-dbmsi','--no-bundle']]) {
    const forwarded = runBuildWrapper(projectRoot, args);
    await checkDesktopName({projectRoot, environment:{TAURI_ENV_PLATFORM:'windows', MONO_UI_BUILD_BUNDLES:forwarded.bundles}});
  }
  await writeJson(path.join(projectRoot, 'src-tauri/tauri.conf.json'), {...config, bundle:{active:true, targets:['msi']}});
  for (const args of [['-dbnsis'], ['-db','nsis']]) {
    const forwarded = runBuildWrapper(projectRoot, args);
    await assert.rejects(checkDesktopName({projectRoot, environment:{TAURI_ENV_PLATFORM:'windows', MONO_UI_BUILD_BUNDLES:forwarded.bundles}}), /Windows NSIS 打包预检失败/);
  }
  const forwarded = runBuildWrapper(projectRoot, ['--','-dbnsis']);
  await checkDesktopName({projectRoot, environment:{TAURI_ENV_PLATFORM:'windows', MONO_UI_BUILD_BUNDLES:forwarded.bundles}});
});
