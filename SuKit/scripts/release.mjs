import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {root, readJson, exists, hash, runNpm, pinnedArchive} from './lib.mjs';

function sourceVersion(text) {
  const source = ts.createSourceFile('version.ts', text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'uiVersion') continue;
      let value = declaration.initializer;
      while (value && (ts.isAsExpression(value) || ts.isParenthesizedExpression(value))) value = value.expression;
      if (value && ts.isStringLiteral(value)) return value.text;
    }
  }
}

export function assertReleaseVersions({core, workspace, lab, lock, versionSource}) {
  const checks = [
    ['packages/core/package.json name', core.name, '@mono-ui/core'],
    ['packages/core/src/version.ts uiVersion', sourceVersion(versionSource), core.version],
    ['apps/ui-lab/package.json dependencies.@mono-ui/core', lab.dependencies?.['@mono-ui/core'], core.version],
    ['package-lock.json name', lock.name, workspace.name],
    ['package-lock.json version', lock.version, workspace.version],
    ['package-lock.json packages[""] name', lock.packages?.['']?.name, workspace.name],
    ['package-lock.json packages[""] version', lock.packages?.['']?.version, workspace.version],
    ['package-lock.json packages/core name', lock.packages?.['packages/core']?.name, core.name],
    ['package-lock.json packages/core version', lock.packages?.['packages/core']?.version, core.version],
    ['package-lock.json apps/ui-lab name', lock.packages?.['apps/ui-lab']?.name, lab.name],
    ['package-lock.json apps/ui-lab version', lock.packages?.['apps/ui-lab']?.version, lab.version],
    ['package-lock.json apps/ui-lab dependencies.@mono-ui/core', lock.packages?.['apps/ui-lab']?.dependencies?.['@mono-ui/core'], core.version],
  ];
  const failures = checks.filter(([, actual, expected]) => actual !== expected);
  if (failures.length) {
    throw new Error('Release version mismatch; align source manifests and lockfile before releasing:\n- ' + failures.map(([label, actual, expected]) => `${label}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(actual) ?? 'missing'}`).join('\n- '));
  }
}

async function assertReleaseAvailable(archive) {
  for (const file of [archive, archive + '.json']) {
    try {
      await fs.lstat(file);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    throw new Error('This version already exists. Keep releases immutable; increment the package version first.');
  }
}

export async function writeReleaseMetadata(file, metadata) {
  // A metadata file may appear after the preflight. Never overwrite that release record.
  await fs.writeFile(file, JSON.stringify(metadata, null, 2) + '\n', {flag: 'wx'});
}

export async function releaseCore({projectRoot = root, npm = runNpm, log = console.log} = {}) {
  const [core, workspace, lab, lock, versionSource] = await Promise.all([
    readJson(path.join(projectRoot, 'packages/core/package.json')),
    readJson(path.join(projectRoot, 'package.json')),
    readJson(path.join(projectRoot, 'apps/ui-lab/package.json')),
    readJson(path.join(projectRoot, 'package-lock.json')),
    fs.readFile(path.join(projectRoot, 'packages/core/src/version.ts'), 'utf8'),
  ]);
  const destination = path.join(projectRoot, 'releases');
  const archive = path.join(destination, pinnedArchive(core.version));
  await assertReleaseAvailable(archive);
  assertReleaseVersions({core, workspace, lab, lock, versionSource});
  await fs.mkdir(destination, {recursive: true});
  await npm(['run', 'ui:check', '--', '--strict'], projectRoot);
  await npm(['run', 'typecheck'], projectRoot);
  await npm(['test'], projectRoot);
  await npm(['run', 'build:ui'], projectRoot);
  const temp = await fs.mkdtemp(path.join(destination, '.pack-'));
  try {
    await npm(['pack', '--workspace', '@mono-ui/core', '--pack-destination', temp], projectRoot);
    const packed = path.join(temp, path.basename(archive));
    if (!await exists(packed)) throw new Error('npm pack did not produce the expected archive.');
    await fs.copyFile(packed, archive, fs.constants.COPYFILE_EXCL);
    await writeReleaseMetadata(archive + '.json', {
      name: core.name,
      version: core.version,
      sha256: await hash(archive),
      createdAt: new Date().toISOString(),
      visualApproval: 'not-implied',
      notes: 'A buildable source release is not visual or security certification.',
    });
  } finally {
    await fs.rm(temp, {recursive: true, force: true});
  }
  log(`\nRelease created: ${archive}\nNo public registry was contacted by the pack step. Visual approval is separate.`);
  return {archive};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await releaseCore();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
