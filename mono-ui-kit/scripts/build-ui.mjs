import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {root} from './lib.mjs';

const core = path.join(root, 'packages', 'core');
const dist = path.join(core, 'dist');

async function cleanDist() {
  // Resolve the package before deleting anything; never follow a redirected parent.
  if (await fs.realpath(core) !== core) {
    throw new Error(`Refusing to clean a redirected component directory: ${core}`);
  }

  let entry;
  try {
    entry = await fs.lstat(dist);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return;
    }
    throw error;
  }

  if (entry.isSymbolicLink() || !entry.isDirectory() || await fs.realpath(dist) !== dist) {
    throw new Error(`Refusing to clean a linked or non-directory component dist: ${dist}`);
  }

  console.log(`Cleaning component output: ${dist}`);
  await fs.rm(dist, {recursive: true, force: true});
}

function runScript(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${path.basename(script)} failed (${result.signal ?? result.status}).`);
  }
}

try {
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  await cleanDist();
  runScript(tsc, ['-p', path.join(core, 'tsconfig.build.json')]);
  runScript(path.join(root, 'scripts', 'copy-assets.mjs'));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
