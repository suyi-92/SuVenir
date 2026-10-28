import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {verifyArchive} from './lib.mjs';
import {replaceProjectFiles} from './file-updates.mjs';

const json = value => JSON.stringify(value, null, 2) + '\n';
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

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
  const manifest = JSON.parse(packageBytes);
  const previous = JSON.parse(stateBytes);
  if (previous.package !== '@mono-ui/core') throw new Error('The project does not declare a supported UI system.');
  if (previous.history !== undefined && !Array.isArray(previous.history)) throw new Error('ui-system.json history must be an array.');
  if (manifest.dependencies !== undefined && (!manifest.dependencies || typeof manifest.dependencies !== 'object' || Array.isArray(manifest.dependencies))) {
    throw new Error('package.json dependencies must be an object.');
  }

  const archive = `vendor/${path.basename(release)}`;
  const dependency = `file:${archive}`;
  const vendorPath = path.join(project, archive);
  const vendorBytes = await optionalFile(vendorPath);
  const vendorMetaBytes = await optionalFile(vendorPath + '.json');
  const issues = [];
  for (const [field, expected] of Object.entries({version: meta.version, archive, sha256: meta.sha256})) {
    if (previous[field] !== expected) issues.push(`ui-system.json ${field}: ${JSON.stringify(previous[field])} → ${JSON.stringify(expected)}`);
  }
  if (manifest.dependencies?.['@mono-ui/core'] !== dependency) {
    issues.push(`package.json dependencies["@mono-ui/core"]: ${JSON.stringify(manifest.dependencies?.['@mono-ui/core'])} → ${JSON.stringify(dependency)}`);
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
  manifest.dependencies['@mono-ui/core'] = dependency;
  const changes = [];
  if (!archiveMatches) changes.push({file: archive, expected: vendorBytes, content: archiveBytes});
  if (!metadataMatches) changes.push({file: archive + '.json', expected: vendorMetaBytes, content: metaBytes});
  changes.push({file: 'package.json', expected: packageBytes, content: json(manifest)});
  changes.push({file: 'ui-system.json', expected: stateBytes, content: ({backup, stamp}) => json({
    ...previous,
    version: meta.version,
    archive,
    sha256: meta.sha256,
    visualBaseline: 'pending-review',
    history: [...(previous.history ?? []), {
      from: previous.version, to: meta.version, at: stamp, backup: path.relative(project, backup),
      status: 'dependency-edited-pending-install-and-review',
    }],
  })});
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
