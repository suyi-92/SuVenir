import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from './lib.mjs';

const logTypes = [
  {key: 'verify', file: 'verify.log', label: 'verify 日志'},
  {key: 'e2e', file: 'e2e.log', label: 'E2E 日志'},
  {key: 'desktop', file: 'desktop-dev.log', label: 'Windows 启动日志'},
];

async function isFile(file) {
  try {
    return (await fs.stat(file)).isFile();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return false;
    }
    throw error;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

async function renderLogs(output, logPaths) {
  const links = [];
  for (const {key, file, label} of logTypes) {
    const destination = path.join(output, file);
    const explicitPath = logPaths[key];
    if (explicitPath) {
      // Like MONO_AUDIT_OUTPUT, relative log paths are relative to the project root.
      const source = path.resolve(root, explicitPath);
      if (!await isFile(source)) {
        throw new Error(`Provided ${label} is not a file: ${source}`);
      }
      if (source !== destination) {
        await fs.copyFile(source, destination);
      }
    }

    if (await isFile(destination)) {
      links.push(`<a href="${file}">${label}</a>`);
    } else {
      links.push(`${label}：未提供`);
    }
  }
  return links.join(' · ');
}

export async function writeAuditReport(output, report, logPaths = {}) {
  output = path.resolve(output);
  await fs.mkdir(output, {recursive: true});
  const logs = await renderLogs(output, logPaths);
  const groups = new Map();
  for (const shot of report.screenshots) {
    if (!await isFile(path.join(output, shot.file))) {
      throw new Error(`Screenshot is missing from the report output: ${shot.file}`);
    }
    const name = shot.file.replace(/-(light|dark)\.png$/, '');
    if (!groups.has(name)) {
      groups.set(name, []);
    }
    groups.get(name).push(shot);
  }

  const sections = [...groups].map(([name, shots]) => {
    const figures = shots.map(shot => {
      const file = escapeHtml(encodeURIComponent(shot.file));
      const theme = shot.theme === 'light' ? '浅色' : '深色';
      return `<figure><figcaption>${theme}</figcaption><a href="${file}"><img loading="lazy" src="${file}" alt="${escapeHtml(name)} ${theme}"></a></figure>`;
    }).join('');
    return `<section><h2>${escapeHtml(name)}</h2><div class="pair">${figures}</div></section>`;
  }).join('\n');

  await fs.writeFile(path.join(output, 'measurements.json'), JSON.stringify(report, null, 2) + '\n');
  await fs.writeFile(path.join(output, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Mono UI 0.1.1 · 完整程序截图</title><style>body{font:14px/1.6 system-ui;margin:32px;background:#f5f5f5;color:#242424}main{max-width:1800px;margin:auto}.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px}figure{margin:0}img{width:100%;height:auto;border:1px solid #ddd}section{margin:32px 0}a{color:inherit}code{font-size:12px}@media(max-width:900px){.pair{grid-template-columns:1fr}}</style><main><h1>完整程序 · 0.1.1 · 明暗主题</h1><p>实际 Vite 应用：${escapeHtml(report.origin)}。React、Radix、页面组合和 localStorage 均为真实运行；${report.screenshots.length} 张原图，包含 1280×880 与 960×680。图片仍为视觉草案。</p><p>保存失败画面通过定向注入 Storage 写入失败触发，再恢复并重试。截图来自 Chromium，不是 Windows 原生窗口截图。</p><p><a href="measurements.json">截图与测量记录</a> · ${logs}</p><p>测试结果：未提供。日志存在不代表测试通过或 Windows 原生启动成功。</p>${sections}</main></html>`);
}
