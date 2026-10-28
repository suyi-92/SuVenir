import fs from 'node:fs/promises';
import path from 'node:path';

async function snapshot(file, io) {
  let entry;
  try {
    entry = await io.lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return {original: null};
    throw error;
  }
  if (entry.isSymbolicLink() || !entry.isFile()) {
    throw new Error(`Expected a regular, unlinked file: ${file}`);
  }
  return {original: await io.readFile(file), mode: entry.mode};
}

function equalBytes(left, right) {
  return left === null || right === null ? left === right : left.equals(right);
}

async function checkParents(project, directory, io) {
  for (let current = directory; current !== project; current = path.dirname(current)) {
    try {
      const entry = await io.lstat(current);
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        throw new Error(`Expected an unlinked directory: ${current}`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

// Stage every replacement and retain byte-for-byte backups before touching targets.
// Individual renames reduce partial writes; a group of files is not an atomic operation.
export async function replaceProjectFiles(project, changes, {io = fs, preserve = []} = {}) {
  project = await io.realpath(project);
  const records = [];
  for (const relative of new Set([...changes.map(change => change.file), ...preserve])) {
    const file = path.resolve(project, relative);
    if (!file.startsWith(project + path.sep)) {
      throw new Error(`Update target escapes the project: ${relative}`);
    }
    await checkParents(project, path.dirname(file), io);
    const original = await snapshot(file, io);
    const change = changes.find(item => item.file === relative);
    if (change && 'expected' in change && !equalBytes(original.original, change.expected)) {
      throw new Error(`File changed during validation; no replacements made: ${file}`);
    }
    records.push({relative, file, ...original, change});
  }

  const history = path.join(project, '.ui-history');
  await checkParents(project, history, io);
  await io.mkdir(history, {recursive: true});
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = await io.mkdtemp(path.join(history, stamp + '-'));
  const attempted = [];
  const createdDirectories = [];

  async function prepareDirectory(directory) {
    if (directory === project) return;
    try {
      await io.lstat(directory);
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await prepareDirectory(path.dirname(directory));
    await io.mkdir(directory);
    createdDirectories.push(directory);
  }

  try {
    for (const record of records) {
      if (record.original !== null) {
        const destination = path.join(backup, record.relative);
        await io.mkdir(path.dirname(destination), {recursive: true});
        await io.writeFile(destination, record.original, {mode: record.mode});
      }
    }
    await io.writeFile(path.join(backup, 'recovery.json'), JSON.stringify({
      project,
      files: records.map(record => ({file: record.relative, existed: record.original !== null})),
      note: 'Original files are retained at these relative paths. Originally absent files must be removed on manual recovery. Cross-file atomicity is not guaranteed.',
    }, null, 2) + '\n');

    for (const record of records.filter(record => record.change)) {
      const content = typeof record.change.content === 'function'
        ? await record.change.content({backup, stamp})
        : record.change.content;
      record.prepared = path.join(backup, '.prepared', record.relative);
      await io.mkdir(path.dirname(record.prepared), {recursive: true});
      await io.writeFile(record.prepared, content, {mode: record.mode});
      await prepareDirectory(path.dirname(record.file));
    }

    // Detect edits made while preparing, including changes to the preserved lockfile.
    for (const record of records) {
      const current = await snapshot(record.file, io);
      if (!equalBytes(current.original, record.original)) {
        throw new Error(`File changed while preparing the update: ${record.file}`);
      }
    }
    for (const record of records.filter(record => record.change)) {
      attempted.push(record);
      await io.rename(record.prepared, record.file);
    }
    return {backup, stamp};
  } catch (error) {
    const unrestored = [];
    for (const record of [...attempted].reverse()) {
      try {
        if (record.original === null) {
          await io.unlink(record.file).catch(failure => {
            if (failure.code !== 'ENOENT') throw failure;
          });
        } else {
          await io.copyFile(path.join(backup, record.relative), record.file);
        }
      } catch (failure) {
        unrestored.push(`${record.file} — ${failure.message}; backup: ${record.original === null ? 'originally absent (remove the new file)' : path.join(backup, record.relative)}`);
      }
    }
    for (const directory of [...createdDirectories].reverse()) {
      try {
        await io.rmdir(directory);
      } catch (failure) {
        if (failure.code !== 'ENOENT' && failure.code !== 'ENOTEMPTY') {
          unrestored.push(`${directory} — ${failure.message}`);
        }
      }
    }
    const affected = attempted.length ? attempted.map(record => record.file).join('\n- ') : '(no target replacements attempted)';
    const recovery = unrestored.length
      ? `Recovery incomplete; affected paths requiring attention:\n- ${unrestored.join('\n- ')}`
      : 'Attempted target changes restored; backups retained.';
    throw new Error(`Update failed: ${error.message}\nAttempted files:\n- ${affected}\n${recovery}\nBackup location: ${backup}`, {cause: error});
  }
}
