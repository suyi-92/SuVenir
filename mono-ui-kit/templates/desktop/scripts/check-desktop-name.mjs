import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Tauri exposes CLI configuration overrides as JSON, including JSON5/TOML input
// already parsed by the CLI. Apply the same JSON merge-patch semantics here.
function merge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const result = {...base};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else result[key] = merge(result[key], value);
  }
  return result;
}

export async function checkDesktopName({projectRoot = root, environment = process.env, platform = process.platform} = {}) {
  const targetPlatform = environment.TAURI_ENV_PLATFORM ?? (platform === 'win32' ? 'windows' : platform);
  if (targetPlatform !== 'windows') return;
  let config = JSON.parse(await fs.readFile(path.join(projectRoot, 'src-tauri/tauri.conf.json'), 'utf8'));
  const windowsConfig = path.join(projectRoot, 'src-tauri/tauri.windows.conf.json');
  try { config = merge(config, JSON.parse(await fs.readFile(windowsConfig, 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (environment.TAURI_CONFIG) config = merge(config, JSON.parse(environment.TAURI_CONFIG));
  if (!config.productName?.includes("'")) return;

  const bundleOverride = environment.MONO_UI_BUILD_BUNDLES;
  const targets = bundleOverride === undefined ? config.bundle?.targets ?? 'all' : JSON.parse(bundleOverride);
  const active = bundleOverride === undefined ? config.bundle?.active === true : true;
  const formats = (Array.isArray(targets) ? targets : [targets]).map(target => String(target).toLowerCase());
  const nsis = formats.includes('nsis') || formats.includes('all');
  if (active && nsis) {
    throw new Error(`Windows NSIS 打包预检失败：显示名称 ${JSON.stringify(config.productName)} 含 ASCII 单引号 (')，当前 Tauri CLI 2.8.4 的快捷方式宏不支持，尚未开始网页或 Rust 编译。\n名称未被修改。请自行选择不含 ASCII 单引号的显示名（可用中文引号），并同步 src/app-config.ts、index.html 和 src-tauri/tauri.conf.json 的 productName / 窗口 title。\n仅验证网页可运行 npm run verify；仅编译 EXE 可运行 npm run desktop:build:exe，但 Windows 产品资源名称仍可能出现额外反斜线，不能视为完整安装包可交付。`);
  }
  console.warn(`Windows 名称提示：${JSON.stringify(config.productName)} 保留原始 ASCII 单引号；本次不生成 NSIS，但 EXE 产品资源名称仍可能出现额外反斜线。此预检未修复底层工具链。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await checkDesktopName(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
