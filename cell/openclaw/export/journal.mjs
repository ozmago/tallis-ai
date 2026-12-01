import { constants } from 'node:fs';
import { open, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

export const ARTIFACT_TTL_MS = 15 * 60 * 1000;
export const NATIVE_PATHS = Object.freeze({
  root: '/data/native-maintenance', statusDir: '/run/tallis-native-data',
  source: '/data/openclaw', staging: '/run/tallis-openclaw', work: '/data/native-export-work',
  artifacts: '/data/native-exports', requestDir: '/run/tallis',
});
const NONCE = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const PHASES = new Set(['idle', 'requested', 'stopped', 'projected', 'rotated', 'ready', 'wiped', 'aborted']);
const finished = (value) => ['idle', 'ready', 'wiped', 'aborted'].includes(value.phase);
const validTime = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
export function validNativeRequest(value) {
  return value && ['export', 'wipe'].includes(value.operation) && NONCE.test(value.nonce ?? '') && HASH.test(value.binding ?? '') &&
    (value.operation === 'export' || (NONCE.test(value.generation ?? '') && validTime(value.at) && typeof value.close === 'boolean')) &&
    Object.keys(value).every((key) => ['operation', 'nonce', 'binding', 'generation', 'at', 'close'].includes(key));
}

export async function checkedDirectory(path, { uid = 0, gid = uid, mode = 0o700 } = {}) {
  for (let part = resolve(path); part !== '/'; part = dirname(part)) {
    try { if ((await lstat(part)).isSymbolicLink()) throw new Error('Symbolic link in maintenance path'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  try { await mkdir(path, { mode }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (stat.uid !== uid || (stat.mode & 0o022)) throw new Error('Maintenance directory has an unsafe owner or mode');
    if (process.getuid() === 0) await handle.chown(uid, gid);
    await handle.chmod(mode);
  } finally { await handle.close(); }
}

export async function readBounded(path, { uid, maxBytes = 8192, json = true, optional = false } = {}) {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (optional && error.code === 'ENOENT') return null; throw error; }
  try {
    const stat = await handle.stat();
    const allowedOwners = uid === undefined ? null : Array.isArray(uid) ? uid : [uid];
    if (!stat.isFile() || stat.nlink !== 1 || (allowedOwners && !allowedOwners.includes(stat.uid)) || stat.size > maxBytes) throw new Error('Maintenance input is not a bounded owned regular file');
    const bytes = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset > maxBytes || offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw new Error('Maintenance input changed or exceeded its limit');
    const text = bytes.subarray(0, offset).toString('utf8');
    return json ? JSON.parse(text) : text;
  } finally { await handle.close(); }
}

export async function atomicJson(path, value, { uid = 0, gid = uid, mode = 0o600 } = {}) {
  const temporary = `${path}.${randomBytes(16).toString('hex')}.tmp`;
  try {
    const old = await lstat(path);
    if (!old.isFile() || old.nlink !== 1 || old.uid !== uid) throw new Error('Refusing linked or unowned maintenance record');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try {
    if (process.getuid() === 0) await handle.chown(uid, gid);
    await handle.chmod(mode); // the fixed helpers run with umask 077
    await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync();
  } finally { await handle.close(); }
  try {
    await rename(temporary, path);
    const dir = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await dir.sync(); } finally { await dir.close(); }
  } finally { await rm(temporary, { force: true }); }
}

export function validState(value) {
  return value?.version === 1 && PHASES.has(value.phase) &&
    (value.phase === 'idle' || validNativeRequest(value.request)) &&
    (!value.applied || (NONCE.test(value.applied.generation ?? '') && validTime(value.applied.at) && typeof value.applied.close === 'boolean')) &&
    (value.phase !== 'ready' || (HASH.test(value.sha256 ?? '') && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && Number.isSafeInteger(value.expiresAt)));
}

// Writes occur only while the fixed supervisor helper holds its OS flock.
// The native uid has neither this directory nor the supervisor socket.
export class NativeJournal {
  static async open({ root = NATIVE_PATHS.root, statusDir = NATIVE_PATHS.statusDir, ownerUid = 0, serverGid = 10001, now = Date.now } = {}) {
    await checkedDirectory(root, { uid: ownerUid });
    await checkedDirectory(statusDir, { uid: ownerUid, gid: serverGid, mode: 0o750 });
    const journal = new NativeJournal();
    Object.assign(journal, { root, statusDir, ownerUid, serverGid, now, file: join(root, 'journal.json') });
    await journal.read(); return journal;
  }
  async read() {
    const value = await readBounded(this.file, { uid: this.ownerUid, optional: true });
    if (value === null) return { version: 1, phase: 'idle', applied: null };
    if (!validState(value)) throw new Error('Invalid native maintenance journal');
    return value;
  }
  async save(value) {
    if (!validState(value)) throw new Error('Invalid native maintenance transition');
    await atomicJson(this.file, value, { uid: this.ownerUid });
    return this.publish(value);
  }
  // The server's read-only copy. /run starts empty in a recreated container, so cold start publishes it again.
  async publish(value) {
    await atomicJson(join(this.statusDir, 'status.json'), value, { uid: this.ownerUid, gid: this.serverGid, mode: 0o640 });
    return value;
  }
  async begin(request) {
    if (!validNativeRequest(request)) throw new Error('Invalid native maintenance request');
    const current = await this.read();
    if (current.request?.nonce === request.nonce) {
      if (JSON.stringify(current.request) !== JSON.stringify(request)) throw new Error('Nonce reused for another request');
      return current;
    }
    if (!finished(current)) throw new Error('Native maintenance is busy with an unfinished operation');
    return this.save({ version: 1, request, phase: 'requested', startedAt: this.now(), applied: current.applied });
  }
  async advance(phase) {
    const current = await this.read();
    const allowed = { requested: ['stopped'], stopped: ['projected'], projected: ['rotated'] };
    if (!allowed[current.phase]?.includes(phase)) throw new Error('Invalid native maintenance phase');
    return this.save({ ...current, phase });
  }
  async completeExport({ sha256, bytes }) {
    const current = await this.read();
    if (current.phase !== 'rotated' || current.request.operation !== 'export') throw new Error('Export credentials have not been rotated');
    const state = await this.save({ ...current, phase: 'ready', sha256, bytes, expiresAt: this.now() + ARTIFACT_TTL_MS });
    return { ...state, ...state.request };
  }
  async completeWipe() {
    const current = await this.read();
    if (current.phase !== 'stopped' || current.request.operation !== 'wipe') throw new Error('Wipe has not stopped all writers');
    const { generation, at, close } = current.request;
    return this.save({ ...current, phase: 'wiped', applied: { generation, at, close } });
  }
  async abortExport() {
    const current = await this.read();
    if (current.request?.operation !== 'export') throw new Error('Only an export can be abandoned');
    return this.save({ version: 1, request: current.request, phase: 'aborted', applied: current.applied });
  }
  async artifactValid(nonce, binding, now = this.now()) {
    const current = await this.read();
    return current.phase === 'ready' && current.request.nonce === nonce && current.request.binding === binding && now < current.expiresAt;
  }
}
