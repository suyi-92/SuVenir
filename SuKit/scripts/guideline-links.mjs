import fs from 'node:fs/promises';
import path from 'node:path';

export function packageGuideline(file, text) {
  if (file === 'visual-review.json') {
    const review = JSON.parse(text);
    review.referenceScreens = [];
    review.notes = 'Package snapshot: source-repository screenshots and validation reports are not bundled. Visual approval is not implied. ' + review.notes;
    return JSON.stringify(review, null, 2) + '\n';
  }
  if (file === 'ARCHITECTURE.md') {
    text = text.replace('[工程 README](../README.md)', '[组件包入口](../../README.md)');
  }
  if (file === 'VERSIONING.md') {
    text = text.replaceAll('[VALIDATION.md](VALIDATION.md)', 'VALIDATION.md（源码仓库专属，未随包提供）');
    text = text.replaceAll('(../packages/core/CHANGELOG.md)', '(../../CHANGELOG.md)');
  }
  if (file === 'FILES.md' || file === 'WORKFLOW.md') {
    text = text.replace(/\[([^\]]+)\]\(\.\.\/\.\.\/AGENTS\.md\)/g, '$1（源码仓库专属，未随包提供）');
  }
  return '> 固定版本组件包规范快照：[公共 API](../../docs/API.md) · [包入口](../../README.md)。文中 SuVenir 目录、源码命令、验证记录与历史截图仅适用于源码仓库；消费项目使用自己的安装、测试与原生构建入口。\n\n' + text;
}

function relativeLinks(markdown) {
  const text = markdown.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, '');
  const links = [];
  for (const match of text.matchAll(/!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g)) {
    links.push(match[1] ?? match[2]);
  }
  for (const match of text.matchAll(/^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/gm)) {
    links.push(match[1] ?? match[2]);
  }
  for (const match of text.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
    links.push(match[1]);
  }
  return links.filter(link => !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(link));
}

export async function checkGuidelineLinks(packageRoot) {
  packageRoot = await fs.realpath(packageRoot);
  const guidelines = path.join(packageRoot, 'dist', 'guidelines');
  const failures = [];
  let checked = 0;
  async function inspect(directory) {
    for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await inspect(file);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        for (const link of relativeLinks(await fs.readFile(file, 'utf8'))) {
          checked++;
          try {
            const target = path.resolve(path.dirname(file), decodeURIComponent(link.split(/[?#]/)[0]));
            const actual = await fs.realpath(target);
            if (!actual.startsWith(packageRoot + path.sep) || !(await fs.stat(actual)).isFile()) {
              throw new Error('target is outside the package or is not a file');
            }
          } catch (error) {
            failures.push(`${path.relative(packageRoot, file)} → ${link}: ${error.message}`);
          }
        }
      }
    }
  }
  await inspect(guidelines);
  if (failures.length) {
    throw new Error('Broken package guideline links:\n- ' + failures.join('\n- '));
  }
  return checked;
}
