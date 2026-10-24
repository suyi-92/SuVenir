import path from 'node:path';
import {root, verifyArchive} from './lib.mjs';

export const releaseUpgradeUsage = 'Usage: npm run test:release-upgrade -- <new-official-release.tgz> [--from <old-official-release.tgz>]';

export function parseReleaseUpgradeArgs(args) {
  let archive, from;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--from') {
      if (from !== undefined || !args[index + 1] || args[index + 1].startsWith('-')) throw new Error(releaseUpgradeUsage);
      from = args[++index];
    } else if (argument.startsWith('-') || archive !== undefined) {
      throw new Error(releaseUpgradeUsage);
    } else archive = argument;
  }
  if (!archive) throw new Error(releaseUpgradeUsage);
  return {archive, from};
}

// Validate both final archive identities before creating any consumer directory.
// Metadata, rather than a guessed filename substring, determines stage versions.
export async function resolveReleaseUpgradeInput({archive, from, projectRoot = root} = {}) {
  if (!archive) throw new Error(releaseUpgradeUsage);
  archive = path.resolve(archive);
  const oldArchive = from === undefined ? path.join(projectRoot, 'releases/mono-ui-core-0.2.0.tgz') : path.resolve(from);
  const releases = path.join(projectRoot, 'releases');
  if (path.dirname(archive) !== releases || path.dirname(oldArchive) !== releases) {
    throw new Error('Historical validation requires both final formal archives from releases/.');
  }
  const oldMeta = await verifyArchive(oldArchive), newMeta = await verifyArchive(archive);
  if (oldMeta.version === newMeta.version) throw new Error('Historical upgrade requires two different release versions.');
  if (from === undefined && oldMeta.version !== '0.2.0') throw new Error('Default historical archive must be fixed 0.2.0.');
  return {archive, oldArchive, oldMeta, newMeta};
}
