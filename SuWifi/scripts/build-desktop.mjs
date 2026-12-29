import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, readFileSync, renameSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const app = fileURLToPath(new URL('../', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const release = join(app, 'target', 'release');
const service = 'suwifi-service.exe';
const bundle = process.argv[2] === '--bundle';
if (process.argv.length > 3 || ![undefined, '--bundle', '--no-bundle'].includes(process.argv[2])) {
  throw new Error('仅支持 --no-bundle 或 --bundle');
}
function run(program, args, cwd = app) {
  execFileSync(program, args, {cwd, stdio: 'inherit', windowsHide: true});
}

function verifyPe(name) {
  const path = join(release, name);
  const pe = readFileSync(path);
  const u16 = offset => pe.readUInt16LE(offset);
  const u32 = offset => pe.readUInt32LE(offset);
  const header = u32(0x3c);
  const optional = header + 24;
  if (u16(0) !== 0x5a4d || u32(header) !== 0x4550 || u16(header + 4) !== 0x8664 ||
      u16(optional) !== 0x20b || u16(optional + 68) !== 2) {
    throw new Error(name + ' 必须为 x64 Windows 无控制台程序');
  }
  function offsetOf(rva) {
    const sections = optional + u16(header + 20);
    for (let i = 0; i < u16(header + 6); i++) {
      const section = sections + i * 40;
      const delta = rva - u32(section + 12);
      if (delta >= 0 && delta < u32(section + 16)) return u32(section + 20) + delta;
    }
    throw new Error(name + ' 的导入目录无效');
  }
  // PE32+ import descriptors are 20 bytes long, with the DLL name RVA at offset 12.
  for (let entry = offsetOf(u32(optional + 120)); u32(entry + 12); entry += 20) {
    const start = offsetOf(u32(entry + 12));
    const dll = pe.toString('ascii', start, pe.indexOf(0, start));
    if (dll.toLowerCase() === 'wlanapi.dll') throw new Error(name + ' 不允许静态导入 wlanapi.dll');
  }
  console.log(`${path}  ${pe.length.toLocaleString('en-US')} bytes  x64 / Windows`);
}

run('cargo', ['build', '--manifest-path', 'SuWifi/Cargo.toml', '-p', 'suwifi-service', '--release', '--locked'], root);
run(process.execPath, ['SuWifi/scripts/check-service-deps.mjs'], root);
verifyPe(service);
const staging = join(app, 'src-tauri', 'staged');
mkdirSync(staging, {recursive: true});
copyFileSync(join(release, service), join(staging, service));
if (process.env.npm_execpath) {
  run(process.execPath, [process.env.npm_execpath, 'run', 'build:desktop-ui']);
} else {
  run('cmd.exe', ['/d', '/c', 'npm run build:desktop-ui']);
}
const config = {bundle: {active: bundle, resources: {['staged/' + service]: service}}};
run(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), 'build', '--ci',
  ...(bundle ? ['--bundles', 'nsis'] : ['--no-bundle']), '--config', JSON.stringify(config), '--', '--locked']);
// Cargo links its executable to deps/. The elevated companion must have a single directory entry.
const copy = join(release, service + '.new');
copyFileSync(join(staging, service), copy);
renameSync(copy, join(release, service));
verifyPe('suwifi.exe');
verifyPe(service);
run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  "$gui=(Get-Item -LiteralPath 'suwifi.exe').VersionInfo; $helper=(Get-Item -LiteralPath 'suwifi-service.exe').VersionInfo; " +
  "if (!$gui.ProductVersion -or $gui.ProductVersion -ne $helper.ProductVersion -or $helper.OriginalFilename -ne 'suwifi-service.exe') { exit 1 }; " +
  "Write-Output ('SuWifi ' + $gui.ProductVersion)"], release);
