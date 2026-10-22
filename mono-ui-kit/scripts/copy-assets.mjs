import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from './lib.mjs';
import {packageGuideline, checkGuidelineLinks} from './guideline-links.mjs';

const dir = path.join(root, 'packages', 'core');
const dist = path.join(dir, 'dist');
const guidelines = path.join(dist, 'guidelines');

if (await fs.realpath(dist) !== dist) {
  throw new Error(`Refusing to copy assets into a redirected component dist: ${dist}`);
}
for (const file of ['tokens.css', 'styles.css']) {
  await fs.copyFile(path.join(dir, 'src', file), path.join(dist, file));
}
console.log('UI CSS assets copied to dist/.');

// Ship maintained consumer guidance, not source handoffs, audits or validation logs.
await fs.rm(guidelines, {recursive: true, force: true});
await fs.mkdir(guidelines, {recursive: true});
for (const file of ['ARCHITECTURE.md', 'DECISIONS.md', 'DESIGN.md', 'FILES.md', 'SOURCES.md', 'TESTING.md', 'VERSIONING.md', 'VISUAL_REVIEW.md', 'WORKFLOW.md', 'visual-review.json']) {
  const source = await fs.readFile(path.join(root, 'docs', file), 'utf8');
  await fs.writeFile(path.join(guidelines, file), packageGuideline(file, source));
}
console.log(`Package guideline links checked: ${await checkGuidelineLinks(dir)}.`);
