import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {root} from '../scripts/lib.mjs';
import {writeAuditReport} from '../scripts/ui-audit-report.mjs';

async function fixture(t) {
  const local = path.join(root, '.local');
  await fs.mkdir(local, {recursive: true});
  const directory = await fs.mkdtemp(path.join(local, 'audit-report-test-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const output = path.join(directory, 'output');
  await fs.mkdir(output);
  const report = {
    origin: 'http://127.0.0.1:5173/?example=<draft>&theme=light',
    screenshots: [{file: 'projects-light.png', theme: 'light'}],
  };
  await fs.writeFile(path.join(output, 'projects-light.png'), 'link fixture');
  return {directory, output, report};
}

async function checkLinks(output) {
  const html = await fs.readFile(path.join(output, 'index.html'), 'utf8');
  const base = pathToFileURL(path.join(output, 'index.html'));
  for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const target = fileURLToPath(new URL(link, base));
    assert.ok((await fs.stat(target)).isFile(), `Missing report asset: ${link}`);
  }
  return html;
}

test('audit report without logs has no log links or invented test results', async t => {
  const {output, report} = await fixture(t);
  await writeAuditReport(output, report);
  const html = await checkLinks(output);
  assert.doesNotMatch(html, /href="[^"]+\.log"|42 项|projects-dark\.png/);
  assert.match(html, /verify 日志：未提供/);
  assert.match(html, /E2E 日志：未提供/);
  assert.match(html, /Windows 启动日志：未提供/);
  assert.match(html, /测试结果：未提供/);
  assert.match(html, /&lt;draft&gt;&amp;theme=light/);
});

test('audit report links existing output logs and copies explicitly provided logs', async t => {
  const {directory, output, report} = await fixture(t);
  const verify = path.join(directory, 'verify run & #.log');
  const desktop = path.join(directory, 'desktop.log');
  await fs.writeFile(verify, 'Explicit verify fixture: no result supplied.');
  await fs.writeFile(desktop, 'Explicit desktop fixture: startup failed.');
  await fs.writeFile(path.join(output, 'e2e.log'), 'E2E fixture: 1 failed.');
  await writeAuditReport(output, report, {
    verify: path.relative(root, verify),
    desktop,
  });

  const html = await checkLinks(output);
  for (const file of ['verify.log', 'e2e.log', 'desktop-dev.log']) {
    assert.ok(html.includes(`href="${file}"`));
  }
  assert.equal(await fs.readFile(path.join(output, 'verify.log'), 'utf8'), await fs.readFile(verify, 'utf8'));
  assert.equal(await fs.readFile(path.join(output, 'desktop-dev.log'), 'utf8'), await fs.readFile(desktop, 'utf8'));
  assert.match(html, /测试结果：未提供。日志存在不代表测试通过/);
  assert.doesNotMatch(html, /42 项/);
});

test('audit report ignores directories named like logs and rejects invalid explicit paths', async t => {
  const {output, report} = await fixture(t);
  await fs.mkdir(path.join(output, 'verify.log'));
  await writeAuditReport(output, report);
  const html = await checkLinks(output);
  assert.match(html, /verify 日志：未提供/);
  assert.doesNotMatch(html, /href="verify\.log"/);

  for (const verify of [path.join(output, 'missing.log'), path.join(output, 'verify.log')]) {
    await assert.rejects(writeAuditReport(output, report, {verify}), /Provided verify 日志 is not a file/);
  }
});

test('audit report fails instead of publishing a missing screenshot link', async t => {
  const {output, report} = await fixture(t);
  report.screenshots.push({file: 'missing-dark.png', theme: 'dark'});
  await assert.rejects(writeAuditReport(output, report), /Screenshot is missing/);
  await assert.rejects(fs.access(path.join(output, 'index.html')), {code: 'ENOENT'});
});
