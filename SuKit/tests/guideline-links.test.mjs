import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from '../scripts/lib.mjs';
import {packageGuideline, checkGuidelineLinks} from '../scripts/guideline-links.mjs';

async function fixture(t) {
  await fs.mkdir(path.join(root, '.local'), {recursive: true});
  const directory = await fs.mkdtemp(path.join(root, '.local', 'guideline-links-test-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const pkg = path.join(directory, 'package');
  const guidelines = path.join(pkg, 'dist/guidelines');
  await fs.mkdir(guidelines, {recursive: true});
  await fs.mkdir(path.join(pkg, 'docs'));
  await fs.writeFile(path.join(pkg, 'README.md'), '# Package');
  await fs.writeFile(path.join(pkg, 'CHANGELOG.md'), '# Changelog');
  await fs.writeFile(path.join(pkg, 'docs/API.md'), '# API');
  return {directory, pkg, guidelines};
}

test('packaged guidelines rebase package links and label repository-only material without bundling history', async t => {
  const {pkg, guidelines} = await fixture(t);
  for (const file of ['ARCHITECTURE.md', 'VERSIONING.md', 'FILES.md', 'WORKFLOW.md', 'TESTING.md']) {
    const source = await fs.readFile(path.join(root, 'docs', file), 'utf8');
    await fs.writeFile(path.join(guidelines, file), packageGuideline(file, source));
  }
  assert.ok(await checkGuidelineLinks(pkg) >= 8);
  const architecture = await fs.readFile(path.join(guidelines, 'ARCHITECTURE.md'), 'utf8');
  assert.match(architecture, /\[组件包入口\]\(\.\.\/\.\.\/README\.md\)/);
  const versioning = await fs.readFile(path.join(guidelines, 'VERSIONING.md'), 'utf8');
  assert.match(versioning, /VALIDATION\.md（源码仓库专属，未随包提供）/);
  assert.doesNotMatch(versioning, /\]\(VALIDATION\.md\)/);
  assert.match(versioning, /\]\(\.\.\/\.\.\/CHANGELOG\.md\)/);
  const sourceReview = await fs.readFile(path.join(root, 'docs/visual-review.json'), 'utf8');
  const review = JSON.parse(packageGuideline('visual-review.json', sourceReview));
  assert.equal(review.status, JSON.parse(sourceReview).status);
  assert.deepEqual(review.referenceScreens, []);
  await assert.rejects(fs.access(path.join(guidelines, 'VALIDATION.md')), {code: 'ENOENT'});
});

test('guideline checker rejects missing links and links escaping to existing source files', async t => {
  const {directory, pkg, guidelines} = await fixture(t);
  const external = path.join(directory, 'source-only.md');
  await fs.writeFile(external, 'not included in the package');
  const escape = path.relative(guidelines, external).replaceAll(path.sep, '/');
  await fs.writeFile(path.join(guidelines, 'bad.md'), `[missing](missing.md)\n[outside](${escape})`);
  await assert.rejects(checkGuidelineLinks(pkg), error => error.message.includes('missing.md') && error.message.includes('outside the package'));
});

test('guideline checker validates inline, reference and HTML links and skips external URLs and code examples', async t => {
  const {pkg, guidelines} = await fixture(t);
  await fs.writeFile(path.join(pkg, 'docs/a note.md'), '# Note');
  await fs.writeFile(path.join(pkg, 'docs/pic.svg'), '<svg/>');
  await fs.writeFile(path.join(guidelines, 'good.md'), '[api](../../docs/API.md#api)\n[note](<../../docs/a note.md>)\n[reference][entry]\n[entry]: ../../README.md\n<a href="../../README.md">Package</a>\n![picture](../../docs/pic.svg)\n[external](https://example.com/missing)\n[anchor](#heading)\n```md\n[example](missing-example.md)\n```\n');
  assert.equal(await checkGuidelineLinks(pkg), 5);
});
