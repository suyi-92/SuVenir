import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {root, readJson, assertName, verifyArchive, pinnedArchive} from './lib.mjs';

const ignoredDirectories = new Set(['node_modules', 'dist', 'target', 'gen', '.local', '.git', '.ui-history', 'vendor']);
const ignoredFiles = new Set(['package-lock.json', 'Cargo.lock', 'ui-system.json']);
const json = value => JSON.stringify(value, null, 2) + '\n';
const html = value => value.replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const packagePattern = pkg => new RegExp(`${escapeRegExp(pkg)}(?![\\w-])`, 'g');

export function parseAppArguments(args) {
  const options = {}, positional = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (!argument.startsWith('--')) { positional.push(argument); continue; }
    if (!['--display-name', '--identifier'].includes(argument)) throw new Error(`Unknown option: ${argument}`);
    if (Object.hasOwn(options, argument)) throw new Error(`Duplicate option: ${argument}`);
    const value = args[++index];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
    options[argument] = value;
  }
  if (positional.length > 2) throw new Error('Usage: app:create <machine-name> [archive.tgz] [--display-name "Display name"] [--identifier com.example.app]');
  const name = assertName(positional[0]);
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)) throw new Error('Project name is a reserved Windows filename.');
  const displayName = options['--display-name'] ?? name;
  // Tauri's productName is also used for installer filenames; keep all display surfaces identical.
  if (!displayName.trim() || displayName !== displayName.trim() || /[\u0000-\u001f\u007f/\\:*?"<>|]/u.test(displayName) || displayName.endsWith('.')) {
    throw new Error('Display name must be nonempty, without surrounding whitespace, control characters, a trailing dot, or / \\ : * ? " < > | (Tauri productName restrictions).');
  }
  const identifier = options['--identifier'] ?? `com.example.${name}`;
  if (!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(identifier)) {
    throw new Error('Application identifier must use reverse-domain notation with letters, digits, hyphens and periods, e.g. com.example.my-app.');
  }
  return {name, archive: positional[1], displayName, identifier};
}

async function readTemplate(directory) {
  const files = new Map();
  async function walk(current, relative = '') {
    for (const entry of await fs.readdir(current, {withFileTypes: true})) {
      const location = path.join(current, entry.name), key = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name)) await walk(location, key);
      } else if (entry.isFile()) {
        if (!ignoredFiles.has(entry.name)) files.set(key, await fs.readFile(location));
      } else {
        throw new Error(`Template links or special files are not supported: ${key}`);
      }
    }
  }
  await walk(directory);
  return files;
}

export async function createApp(args, {projectRoot = root} = {}) {
  const {name, archive, displayName, identifier} = parseAppArguments(args);
  const target = path.join(projectRoot, 'projects', name);
  try {
    await fs.lstat(target);
    throw new Error('Destination already exists; no files were changed.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const pkg = await readJson(path.join(projectRoot, 'packages/core/package.json'));
  const source = path.resolve(archive ?? path.join(projectRoot, 'releases', pinnedArchive(pkg.version, pkg.name ?? '@sukit/core')));
  const meta = await verifyArchive(source);
  const fileName = path.basename(source);
  const files = await readTemplate(path.join(projectRoot, 'templates/desktop'));
  const manifest = JSON.parse(files.get('package.json').toString());
  manifest.name = name;
  delete manifest.dependencies['@sukit/core'];
  delete manifest.dependencies['@mono-ui/core'];
  manifest.dependencies = {[meta.name]: `file:vendor/${fileName}`, ...manifest.dependencies};
  files.set('package.json', json(manifest));
  const otherPackage = meta.name === '@sukit/core' ? '@mono-ui/core' : '@sukit/core';
  const otherPattern = packagePattern(otherPackage);
  for (const [key, buffer] of files) {
    if ((key.startsWith('src/') || key === 'vite.config.ts') && /\.(?:ts|tsx|css|mts|cts|js|jsx)$/.test(key)) {
      const text = buffer.toString('utf8');
      const updated = text.replace(otherPattern, meta.name);
      if (updated !== text) files.set(key, Buffer.from(updated, 'utf8'));
    }
  }
  const tauri = JSON.parse(files.get('src-tauri/tauri.conf.json').toString());
  tauri.productName = displayName;
  tauri.mainBinaryName = name;
  tauri.identifier = identifier;
  tauri.app.windows.find(window => window.label === 'main').title = displayName;
  files.set('src-tauri/tauri.conf.json', json(tauri));
  files.set('src/app-config.ts', `// Application display name; keep HTML and Tauri titles in sync when renaming.\nexport const appName = ${JSON.stringify(displayName)};\n`);
  files.set('index.html', files.get('index.html').toString().replace(/<title>[^]*?<\/title>/, () => `<title>${html(displayName)}</title>`));
  const library = `${name.replaceAll('-', '_')}_lib`;
  files.set('src-tauri/Cargo.toml', files.get('src-tauri/Cargo.toml').toString()
    .replace(/(\[package\]\s*name\s*=\s*)"[^"]*"/, `$1"${name}"`)
    .replace(/(\[lib\]\s*name\s*=\s*)"[^"]*"/, `$1"${library}"`));
  files.set('src-tauri/src/main.rs', `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]\nfn main() { ${library}::run(); }\n`);
  files.set(`vendor/${fileName}`, await fs.readFile(source));
  files.set(`vendor/${fileName}.json`, await fs.readFile(source + '.json'));
  files.set('ui-system.json', json({schemaVersion: 1, package: meta.name, version: meta.version, archive: `vendor/${fileName}`, sha256: meta.sha256, visualBaseline: 'pending-review', history: []}));

  // Validate and prepare everything before claiming the target. mkdir also refuses a concurrent creator.
  await fs.mkdir(path.dirname(target), {recursive: true});
  try { await fs.mkdir(target); } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Destination already exists; no files were changed.');
    throw error;
  }
  try {
    for (const [relative, contents] of files) {
      const destination = path.join(target, relative);
      await fs.mkdir(path.dirname(destination), {recursive: true});
      await fs.writeFile(destination, contents, {flag: 'wx'});
    }
  } catch (error) {
    throw new Error(`Creation stopped: ${error.message}. Partial project retained at ${target}; inspect it before retrying.`);
  }
  const warnings = displayName.includes("'")
    ? [`Windows 交付提示：显示名称 ${JSON.stringify(displayName)} 含 ASCII 单引号 (')，已原样保留。网页可运行；EXE 可单独编译，但 Windows 产品资源名称可能出现额外反斜线，当前 Tauri CLI 2.8.4 的 NSIS 安装包不支持此名称。\n完整 npm run desktop:build 会在网页/Rust 编译前拒绝；仅验证网页使用 npm run verify，仅编译 EXE 使用 npm run desktop:build:exe。完整 Windows 交付请自行选择不含 ASCII 单引号的显示名（可用中文引号），重命名同步位置见生成项目 docs/UI.md。这是已知限制的提前提示，底层尚未修复。`]
    : [];
  return {target, name, displayName, identifier, version: meta.version, warnings};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const {target, name, displayName, identifier, warnings} = await createApp(process.argv.slice(2));
    console.log(`Created ${target}\nDisplay name: ${displayName}\nIdentifier: ${identifier}\nWindows executable: ${name}.exe\nNext: cd projects/${name}, npm install, npm run dev.\nThe UI is a pinned archive; the source library was NOT copied.\nBefore distributing: use an identifier you control instead of com.example.*.`);
    for (const warning of warnings) console.warn(warning);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
