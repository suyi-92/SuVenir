import { readdirSync, statSync } from 'node:fs';

const dir = new URL('../apps/desktop/dist/assets/', import.meta.url);
const chunks = readdirSync(dir).filter((name) => /\.(js|css)$/.test(name));
if (!chunks.length) throw new Error('未找到前端产物');
for (const name of chunks) {
  const bytes = statSync(new URL(name, dir)).size;
  if (bytes >= 200_000) throw new Error(`${name} 超过分包预算（${bytes} B）`);
}
