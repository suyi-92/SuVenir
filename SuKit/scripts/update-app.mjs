import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {root, verifyArchive, SUPPORTED_UI_PACKAGES} from './lib.mjs';
import {replaceProjectFiles} from './file-updates.mjs';

const json = (value, eol = '\n') => JSON.stringify(value, null, 2).replaceAll('\n', eol) + eol;
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const ignoredMigrationDirs = new Set(['node_modules', 'dist', 'target', 'gen', '.local', '.git', '.ui-history', 'vendor']);
const migratableFilePattern = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|css)$/;
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const packagePattern = pkg => new RegExp(`${escapeRegExp(pkg)}(?![\\w-])`, 'g');

async function optionalFile(file) {
  try {
    const entry = await fs.lstat(file);
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Error(`Expected a regular, unlinked file: ${file}`);
    return await fs.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function collectPackageSourceMigrations(project, fromPkg, toPkg) {
  const migrations = [];
  const pattern = packagePattern(fromPkg);
  async function inspectEntry(relative) {
    const full = path.join(project, relative);
    let stat;
    try {
      stat = await fs.lstat(full);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Expected an unlinked path during source migration: ${full}`);
    }
    if (stat.isDirectory()) {
      const entries = (await fs.readdir(full, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isDirectory() && ignoredMigrationDirs.has(entry.name)) continue;
        await inspectEntry(path.posix.join(relative, entry.name));
      }
      return;
    }
    if (!stat.isFile() || !migratableFilePattern.test(relative)) return;
    const original = await fs.readFile(full);
    const text = original.toString('utf8');
    const updated = text.replace(pattern, toPkg);
    if (updated === text) return;
    migrations.push({
      file: relative,
      expected: original,
      content: Buffer.from(updated, 'utf8'),
    });
  }
  for (const target of ['vite.config.ts', 'src', 'tests']) {
    await inspectEntry(target);
  }
  const scriptsDir = path.join(project, 'scripts');
  try {
    const dirStat = await fs.lstat(scriptsDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error(`Expected an unlinked directory: ${scriptsDir}`);
    }
    const fromRe = packagePattern(fromPkg);
    const toRe = packagePattern(toPkg);
    for (const relative of ['scripts/lib.mjs', 'scripts/ui-ownership.mjs']) {
      const existing = await optionalFile(path.join(project, relative));
      if (existing === null) continue;
      const text = existing.toString('utf8');
      fromRe.lastIndex = 0;
      toRe.lastIndex = 0;
      if (!fromRe.test(text) || toRe.test(text)) continue;
      const templateBytes = await fs.readFile(path.join(root, 'templates/desktop', relative));
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const synced = templateBytes.toString('utf8').replace(/\r?\n/g, eol);
      if (synced === text) continue;
      migrations.push({
        file: relative,
        expected: existing,
        content: Buffer.from(synced, 'utf8'),
      });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return migrations;
}

export async function upgradeApp(project, release, {apply = false, io = fs, log = console.log} = {}) {
  project = path.resolve(project);
  release = path.resolve(release);
  const meta = await verifyArchive(release);
  const archiveBytes = await fs.readFile(release);
  const metaBytes = await fs.readFile(release + '.json');
  const currentMeta = JSON.parse(metaBytes);
  if (checksum(archiveBytes) !== meta.sha256 || currentMeta.name !== meta.name || currentMeta.version !== meta.version || currentMeta.sha256 !== meta.sha256) {
    throw new Error('The input release changed during validation. No project files changed.');
  }
  const packageBytes = await fs.readFile(path.join(project, 'package.json'));
  const stateBytes = await fs.readFile(path.join(project, 'ui-system.json'));
  const packageEol = packageBytes.toString('utf8').includes('\r\n') ? '\r\n' : '\n';
  const stateEol = stateBytes.toString('utf8').includes('\r\n') ? '\r\n' : '\n';
  const manifest = JSON.parse(packageBytes);
  const previous = JSON.parse(stateBytes);
  if (!SUPPORTED_UI_PACKAGES.includes(previous.package)) throw new Error('The project does not declare a supported UI system.');
  if (previous.history !== undefined && !Array.isArray(previous.history)) throw new Error('ui-system.json history must be an array.');
  if (manifest.dependencies !== undefined && (!manifest.dependencies || typeof manifest.dependencies !== 'object' || Array.isArray(manifest.dependencies))) {
    throw new Error('package.json dependencies must be an object.');
  }

  const otherPackage = meta.name === '@sukit/core' ? '@mono-ui/core' : '@sukit/core';
  const archive = `vendor/${path.basename(release)}`;
  const dependency = `file:${archive}`;
  const vendorPath = path.join(project, archive);
  const vendorBytes = await optionalFile(vendorPath);
  const vendorMetaBytes = await optionalFile(vendorPath + '.json');
  const issues = [];
  const expectedState = {
    ...(previous.package !== meta.name ? {package: meta.name} : {}),
    version: meta.version,
    archive,
    sha256: meta.sha256,
  };
  for (const [field, expected] of Object.entries(expectedState)) {
    if (previous[field] !== expected) issues.push(`ui-system.json ${field}: ${JSON.stringify(previous[field])} → ${JSON.stringify(expected)}`);
  }
  if (manifest.dependencies?.[meta.name] !== dependency) {
    issues.push(`package.json dependencies[${JSON.stringify(meta.name)}]: ${JSON.stringify(manifest.dependencies?.[meta.name])} → ${JSON.stringify(dependency)}`);
  }
  if (manifest.dependencies && Object.hasOwn(manifest.dependencies, otherPackage)) {
    issues.push(`package.json dependencies[${JSON.stringify(otherPackage)}]: ${JSON.stringify(manifest.dependencies[otherPackage])} → removed`);
  }
  const sourceMigrations = previous.package !== meta.name || Object.hasOwn(manifest.dependencies ?? {}, otherPackage)
    ? await collectPackageSourceMigrations(project, otherPackage, meta.name)
    : [];
  for (const migration of sourceMigrations) {
    issues.push(`${migration.file}: ${otherPackage} → ${meta.name}`);
  }
  const archiveMatches = vendorBytes !== null && checksum(vendorBytes) === meta.sha256;
  if (!archiveMatches) issues.push(`${archive}: ${vendorBytes === null ? 'missing' : `SHA-256 ${checksum(vendorBytes)} does not match ${meta.sha256}`}`);
  let metadataMatches = false;
  try {
    const localMeta = vendorMetaBytes === null ? null : JSON.parse(vendorMetaBytes);
    metadataMatches = localMeta?.name === meta.name && localMeta?.version === meta.version && localMeta?.sha256 === meta.sha256;
  } catch {
    // Malformed local metadata can be repaired from the explicitly supplied verified release.
  }
  if (!metadataMatches) issues.push(`${archive}.json: ${vendorMetaBytes === null ? 'missing' : 'metadata does not match the supplied release'}`);

  log(`Plan: ${previous.version} → ${meta.version}\nArchive SHA-256: ${meta.sha256}\nTarget: ${project}`);
  if (!issues.length) {
    log('Already pinned to this exact release: ui-system.json, exact dependency and vendor checksum agree. No changes.\nInstallation and review remain separate; node_modules and lockfile are not used to infer upgrade failure.');
    return {changed: false, issues};
  }
  log('Dependency-file inconsistencies / planned changes:\n- ' + issues.join('\n- '));
  if (!apply) {
    log('Dry run only. Add --apply to repair dependency files; nothing has been modified.');
    return {changed: false, issues};
  }

  manifest.dependencies ??= {};
  if (Object.hasOwn(manifest.dependencies, otherPackage)) {
    delete manifest.dependencies[otherPackage];
    manifest.dependencies[meta.name] = dependency;
    manifest.dependencies = Object.fromEntries(
      Object.entries(manifest.dependencies).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    );
  } else {
    manifest.dependencies[meta.name] = dependency;
  }
  const changes = [];
  if (!archiveMatches) changes.push({file: archive, expected: vendorBytes, content: archiveBytes});
  if (!metadataMatches) changes.push({file: archive + '.json', expected: vendorMetaBytes, content: metaBytes});
  for (const migration of sourceMigrations) changes.push(migration);
  changes.push({file: 'package.json', expected: packageBytes, content: json(manifest, packageEol)});
  changes.push({file: 'ui-system.json', expected: stateBytes, content: ({backup, stamp}) => json({
    ...previous,
    package: meta.name,
    version: meta.version,
    archive,
    sha256: meta.sha256,
    visualBaseline: 'pending-review',
    history: [...(previous.history ?? []), {
      from: previous.version, to: meta.version, at: stamp, backup: path.relative(project, backup),
      status: 'dependency-edited-pending-install-and-review',
    }],
  }, stateEol)});
  const result = await replaceProjectFiles(project, changes, {io, preserve: ['package-lock.json']});
  log(`Dependency files updated; installation and review are pending. Backup: ${result.backup}\nNext: npm install, npm run verify, representative light/dark review, then desktop build.\nRollback: use the OLD vendor archive, or restore backed-up manifests/lockfile and npm ci.\nData migrations are outside this UI-only rollback.`);
  return {changed: true, issues, ...result};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [project, release] = process.argv.slice(2).filter(argument => !argument.startsWith('--'));
    if (!project || !release) throw new Error('Usage: npm run app:upgrade -- <project-directory> <release.tgz> [--apply]');
    await upgradeApp(project, release, {apply: process.argv.includes('--apply')});
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
