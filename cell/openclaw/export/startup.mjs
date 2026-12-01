import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { NATIVE_PATHS, NativeJournal, validState } from './journal.mjs';
import { emptyNativeTree } from './maintenance-files.mjs';
import { readWholeDataGeneration } from './generations.mjs';

// Called by the trusted root monitor, including its one-second admission poll.
// Absence means no maintenance has begun; corruption never means permission.
export function nativeMaintenanceAllowsStart({ paths = NATIVE_PATHS, ownerUid = 0, dataDir = '/data' } = {}) {
  return settled(join(paths.root, 'journal.json'), { ownerUid, dataDir, absent: true });
}

// The chat server's read (server uid) for Download and Delete everything: both fixed helpers are configured and their
// published state would let the assistant start. No status file means the helpers' cold start never ran here.
export function nativeBridgeUsable({ paths = NATIVE_PATHS, ownerUid = 0, dataDir = '/data', supervisorConf = '/etc/supervisor/supervisord.conf' } = {}) {
  let conf;
  try { conf = readFileSync(supervisorConf, 'utf8'); } catch { return false; }
  return ['native-data-export', 'native-data-wipe'].every(name => conf.includes(`[program:${name}]`))
    && settled(join(paths.statusDir, 'status.json'), { ownerUid, dataDir, absent: false });
}

function settled(file, { ownerUid, dataDir, absent }) {
  let fd;
  let generation;
  try { generation = readWholeDataGeneration(dataDir); } catch { return false; }
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== ownerUid || stat.size > 8192) return false;
    const state = JSON.parse(readFileSync(fd, 'utf8'));
    return (!generation || (!generation.close && state.applied?.generation === generation.generation && state.applied.at === generation.at)) && validState(state) && !state.applied?.close && ['idle', 'ready', 'wiped', 'aborted'].includes(state.phase);
  } catch (error) { return absent && error.code === 'ENOENT' && !generation; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// The entrypoint calls this before supervisor starts any child. Download tickets
// are in-memory, so no artifact from an earlier process lifetime can be redeemed.
// Wipes retain their generation and are completed by the existing delete transaction.
export async function recoverColdStart({ paths = NATIVE_PATHS, ownerUid = 0, serverGid = 10001 } = {}) {
  const journal = await NativeJournal.open({ root: paths.root, statusDir: paths.statusDir, ownerUid, serverGid });
  const state = await journal.read();
  for (const path of [paths.work, paths.artifacts]) {
    try { await emptyNativeTree(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (state.request?.operation === 'export') await journal.abortExport();
  await journal.publish(await journal.read());
}
