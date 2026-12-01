import { constants, openSync, closeSync, fstatSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

// Read-only: startup precedes the server-owned ForgetLog initialization. Include
// the restored copy before merge, and refuse unsafe/unreadable authority files.
export function readWholeDataGeneration(dataDir = '/data') {
  const directory = join(dataDir, 'forget');
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Linked generation directory');
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let latest = null;
  for (const name of ['log.jsonl', 'after-restore.jsonl']) {
    let fd;
    try {
      fd = openSync(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw new Error('Unsafe generation log');
      const text = readFileSync(fd, 'utf8');
      if (Buffer.byteLength(text) !== stat.size) throw new Error('Generation log changed');
      for (const raw of text.split('\n')) {
        let line; try { line = JSON.parse(raw); } catch { continue; }
        if (!['delete-all', 'close'].includes(line?.kind)) continue;
        if (!/^[a-f0-9]{32}$/.test(line.ref ?? '') || typeof line.at !== 'string' || !Number.isFinite(Date.parse(line.at)) || line.undo !== undefined || Object.keys(line).some(k => !['at', 'kind', 'ref'].includes(k))) throw new Error('Invalid whole-data generation');
        // Closure is terminal, including when a stale delete follows it.
        if (!latest || (!latest.close && (line.kind === 'close' || Date.parse(line.at) > Date.parse(latest.at)))) latest = { generation: line.ref, at: line.at, close: line.kind === 'close' };
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  return latest;
}
