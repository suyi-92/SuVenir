import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from '../scripts/lib.mjs';
import {createComponent} from '../scripts/create-component.mjs';

async function fixture(t) {
  await fs.mkdir(path.join(root, '.local'), {recursive: true});
  const projectRoot = await fs.mkdtemp(path.join(root, '.local', 'component-generator-test-'));
  t.after(() => fs.rm(projectRoot, {recursive: true, force: true}));
  const core = path.join(projectRoot, 'packages/core');
  await fs.mkdir(path.join(core, 'src'), {recursive: true});
  await fs.writeFile(path.join(core, 'tsconfig.json'), JSON.stringify({compilerOptions: {module: 'NodeNext', moduleResolution: 'NodeNext', jsx: 'react-jsx'}, include: ['src']}));
  await fs.writeFile(path.join(core, 'src/components.ts'), 'export const Button = () => null;\nexport type ButtonProps = {label: string};\nexport const Panel = Button;\nexport const Text = Button;\n');
  await fs.writeFile(path.join(core, 'src/types.ts'), 'export interface ReservedProps {title: string}\nexport interface InternalProps {value: string}\nexport const InternalName = 1;\n');
  await fs.writeFile(path.join(core, 'src/barrel.ts'), "export * from './types.js';\n");
  await fs.writeFile(path.join(core, 'src/index.ts'), "export * from './components.js';\nexport * from './barrel.js';\nexport {InternalName as PublicAlias} from './types.js';\nexport type {InternalProps as NamedProps} from './types.js';\n// NewSummary and NewSummaryProps are only mentioned here.\n");
  return {projectRoot, core};
}

async function tree(directory) {
  const result = {};
  async function walk(current) {
    for (const entry of await fs.readdir(current, {withFileTypes: true})) {
      const file = path.join(current, entry.name);
      result[path.relative(directory, file)] = entry.isDirectory() ? 'directory' : (await fs.readFile(file)).toString('base64');
      if (entry.isDirectory()) await walk(file);
    }
  }
  await walk(directory);
  return result;
}

test('generator rejects components, types and aliases reached through public export stars', async t => {
  const {projectRoot, core} = await fixture(t);
  const before = await tree(core);
  for (const name of ['Button', 'ButtonProps', 'PublicAlias', 'Reserved', 'Named']) {
    await assert.rejects(createComponent(name, {projectRoot}), /Public export already exists/);
    assert.deepEqual(await tree(core), before, `${name} rejection must not write any files`);
  }
});

test('generator checks both source module and design-note conflicts before writing', async t => {
  const {projectRoot, core} = await fixture(t);
  for (const [name, file] of [['SourceConflict', 'src/extensions/SourceConflict.tsx'], ['ModuleConflict', 'src/extensions/ModuleConflict.ts'], ['NoteConflict', 'docs/components/NoteConflict.md']]) {
    await fs.mkdir(path.dirname(path.join(core, file)), {recursive: true});
    await fs.writeFile(path.join(core, file), '/* existing fixture */');
    const before = await tree(core);
    await assert.rejects(createComponent(name, {projectRoot}), /target already exists/);
    assert.deepEqual(await tree(core), before);
  }
});

test('generator creates a normal component despite a textual mention and rejects a repeat unchanged', async t => {
  const {projectRoot, core} = await fixture(t);
  const originalIndex = await fs.readFile(path.join(core, 'src/index.ts'));
  const {backup} = await createComponent('NewSummary', {projectRoot});
  assert.match(await fs.readFile(path.join(core, 'src/extensions/NewSummary.tsx'), 'utf8'), /export interface NewSummaryProps[\s\S]*export function NewSummary/);
  assert.match(await fs.readFile(path.join(core, 'docs/components/NewSummary.md'), 'utf8'), /^# NewSummary/);
  assert.match(await fs.readFile(path.join(core, 'src/index.ts'), 'utf8'), /export \* from '\.\/extensions\/NewSummary\.js';/);
  assert.deepEqual(await fs.readFile(path.join(backup, 'src/index.ts')), originalIndex);
  const beforeRepeat = await tree(core);
  await assert.rejects(createComponent('NewSummary', {projectRoot}), /Public export already exists/);
  assert.deepEqual(await tree(core), beforeRepeat);
});

test('generator refuses an unresolved public export before generating files', async t => {
  const {projectRoot, core} = await fixture(t);
  await fs.appendFile(path.join(core, 'src/index.ts'), "export * from './missing.js';\n");
  const before = await tree(core);
  await assert.rejects(createComponent('NewSummary', {projectRoot}), /Cannot resolve public re-export/);
  assert.deepEqual(await tree(core), before);
});

test('generator recovers from a failed second replacement without half-generated files', async t => {
  const {projectRoot, core} = await fixture(t);
  const originalIndex = await fs.readFile(path.join(core, 'src/index.ts'));
  let replacements = 0;
  const io = {...fs, rename: async (...args) => {
    if (++replacements === 2) throw new Error('second replacement fixture');
    return fs.rename(...args);
  }};
  await assert.rejects(createComponent('NewSummary', {projectRoot, io}), /Attempted target changes restored; backups retained/);
  assert.deepEqual(await fs.readFile(path.join(core, 'src/index.ts')), originalIndex);
  for (const file of ['src/extensions/NewSummary.tsx', 'docs/components/NewSummary.md']) {
    await assert.rejects(fs.access(path.join(core, file)), {code: 'ENOENT'});
  }
});
