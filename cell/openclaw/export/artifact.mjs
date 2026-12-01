import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { NATIVE_PATHS, ARTIFACT_TTL_MS, readBounded, validState } from './journal.mjs';

const NONCE = /^[a-f0-9]{32}$/, HASH = /^[a-f0-9]{64}$/;
const MAX_FILES = 30000, MAX_BYTES = 1024 * 1024 * 1024;
const unavailable = () => Object.assign(new Error('The export is no longer available. Tap Download everything again.'), { statusCode: 410 });
const safePath = (path) => typeof path === 'string' && path.length > 0 && path.length <= 1024 && !/[\\\x00-\x1f\x7f]/.test(path)
  && path.split('/').every((part) => part && part !== '.' && part !== '..');

// The chat server's read of a completed export (server uid, read-only). The root helper made every directory and
// file root-owned and unwritable, so neither the server nor the native uid can swap content; each file is checked
// again here (no link, one name, the indexed size) and hashed as it streams.
export async function openNativeArtifact({ nonce, binding, sha256 }, { paths = NATIVE_PATHS, ownerUid = 0, now = Date.now } = {}) {
  if (!NONCE.test(nonce ?? '') || !HASH.test(binding ?? '') || !HASH.test(sha256 ?? '')) throw unavailable();
  let state, index;
  try {
    state = await readBounded(join(paths.statusDir, 'status.json'), { uid: ownerUid });
    if (!validState(state) || state.phase !== 'ready' || state.request.operation !== 'export' || state.request.nonce !== nonce
      || state.request.binding !== binding || state.sha256 !== sha256 || state.expiresAt <= now() || state.expiresAt > now() + ARTIFACT_TTL_MS) throw unavailable();
    for (const path of [paths.artifacts, join(paths.artifacts, nonce)]) {
      const stat = await lstat(path);
      if (!stat.isDirectory() || stat.uid !== ownerUid || (stat.mode & 0o022)) throw unavailable();
    }
    index = await readBounded(join(paths.artifacts, nonce, 'artifact-index.json'), { uid: ownerUid, maxBytes: 16 * 1024 * 1024 });
  } catch (error) { if (error.statusCode) throw error; throw unavailable(); }
  const files = index?.files;
  if (!Array.isArray(files) || files.length > MAX_FILES || createHash('sha256').update(JSON.stringify(files)).digest('hex') !== sha256) throw unavailable();
  let total = 0;
  for (const file of files) {
    if (!file || Object.keys(file).length !== 3 || !safePath(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 || !HASH.test(file.sha256 ?? '')) throw unavailable();
    total += file.size;
  }
  if (total > MAX_BYTES || total !== state.bytes) throw unavailable();
  const root = join(paths.artifacts, nonce);
  return {
    expiresAt: state.expiresAt,
    files: files.map(({ path, size, sha256: digest }) => ({ path, size, chunks: () => verifiedChunks(root, path, size, digest, ownerUid) })),
  };
}

async function* verifiedChunks(root, path, size, digest, ownerUid) {
  const parts = path.split('/');
  for (let at = 1; at < parts.length; at += 1) {
    const stat = await lstat(join(root, ...parts.slice(0, at)));
    if (!stat.isDirectory() || stat.uid !== ownerUid || (stat.mode & 0o022)) throw new Error('Export folder changed');
  }
  const handle = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== ownerUid || (stat.mode & 0o022) || stat.size !== size) throw new Error('Export file changed');
    const hash = createHash('sha256');
    let read = 0;
    for (;;) {
      const buffer = Buffer.alloc(65536);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      read += bytesRead;
      if (read > size) throw new Error('Export file changed');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      yield chunk;
    }
    if (read !== size || hash.digest('hex') !== digest) throw new Error('Export file changed');
  } finally { await handle.close(); }
}
