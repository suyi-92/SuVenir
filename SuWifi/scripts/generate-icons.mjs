import {copyFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const suIconsRoot = resolve(appRoot, '..', '..', 'SuIcons');

const expectedIcoSizes = [16, 24, 32, 48, 64, 128, 256];

const mappings = [
  ['assets/windows/suwifi.ico', 'src-tauri/icons/icon.ico'],
  ['assets/png/32/suwifi.png', 'src-tauri/icons/32x32.png'],
  ['assets/png/128/suwifi.png', 'src-tauri/icons/128x128.png'],
  ['assets/png/256/suwifi.png', 'src-tauri/icons/128x128@2x.png'],
  ['assets/png/256/suwifi.png', 'src-tauri/icons/icon.png'],
  ['assets/png/256/suwifi.png', 'public/suwifi.png'],
  ['assets/png/32/suwifi.png', 'public/suwifi-32.png'],
];

if (!existsSync(resolve(suIconsRoot, 'icons.json'))) {
  throw new Error(`未找到共享图标库 SuIcons: ${suIconsRoot}`);
}

for (const [srcRel, dstRel] of mappings) {
  const src = resolve(suIconsRoot, srcRel);
  const dst = resolve(appRoot, dstRel);
  if (!existsSync(src)) {
    throw new Error(`缺少 SuIcons 资源文件: ${src}`);
  }
  mkdirSync(dirname(dst), {recursive: true});
  copyFileSync(src, dst);
}

const ico = readFileSync(resolve(appRoot, 'src-tauri/icons/icon.ico'));
if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) {
  throw new Error('icon.ico 头格式无效');
}
const count = ico.readUInt16LE(4);
const sizes = [];
for (let i = 0; i < count; i++) {
  const entry = 6 + i * 16;
  const w = ico[entry] === 0 ? 256 : ico[entry];
  const h = ico[entry + 1] === 0 ? 256 : ico[entry + 1];
  if (w !== h) throw new Error(`ICO 图层宽高不一致: ${w}x${h}`);
  sizes.push(w);
}
if (JSON.stringify(sizes) !== JSON.stringify(expectedIcoSizes)) {
  throw new Error(`ICO 图层尺寸不匹配: 实际 ${sizes.join(',')}，期望 ${expectedIcoSizes.join(',')}`);
}
console.log(`Synced SuWifi icons from SuIcons (${sizes.join('/')}px ICO + 32/256px PNG).`);
