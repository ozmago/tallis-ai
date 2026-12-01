import { open, readdir, lstat, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, isAbsolute, sep } from 'node:path';

const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 20000, maxEntries: 30000, maxBytes: 1024 * 1024 * 1024,
  maxFileBytes: 64 * 1024 * 1024, maxDepth: 32,
});
const REDACTED = Buffer.from('[REDACTED MANAGED CREDENTIAL]');
const CREDENTIAL_NAME = /^(?:\.env(?:\..*)?|(?:id_(?:rsa|ed25519|dsa|ecdsa))(?:\.pub)?|.*\.(?:pem|key|p12|pfx|token)|auth-profiles\.json|credentials(?:\.json)?)$/i;
const at = (fd, name = '') => `/proc/self/fd/${fd}${name ? `/${name}` : ''}`;
// Linux O_PATH: a descriptor that only names the directory, so a search-only (x) ancestor such as the root helper's
// 0710 work folder can be passed through. Only the last directory is opened for reading.
const O_PATH = 0o10000000;

// Each descent is relative to an open directory descriptor. A renamed parent
// or a symlink swap cannot redirect a subsequent open outside that directory.
async function directory(path) {
  if (!isAbsolute(path) || resolve(path) === '/') throw new Error('An absolute non-root directory is required');
  const names = resolve(path).split('/').filter(Boolean);
  let handle = await open('/', O_PATH | constants.O_DIRECTORY);
  try {
    for (const [index, name] of names.entries()) {
      const child = at(handle.fd, name);
      if ((await lstat(child)).isSymbolicLink()) throw new Error('Refusing symbolic link in export path');
      const next = await open(child, (index === names.length - 1 ? constants.O_RDONLY : O_PATH) | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      await handle.close(); handle = next;
    }
    return handle;
  } catch (error) { await handle.close(); throw error; }
}
export { directory as openPrivateDirectory };

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.nlink === b.nlink;
}

export async function copyRegularTree({ source, destination, knownTokens = [], excludeCredentials = false, excludePaths = [], limits = {} }) {
  const bounds = { ...DEFAULT_LIMITS, ...limits };
  for (const value of Object.values(bounds)) if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid export limit');
  if (!Array.isArray(excludePaths) || excludePaths.length > 4096 || excludePaths.some((entry) =>
    !entry || typeof entry.path !== 'string' || entry.path.length > 1024 ||
    entry.path.split('/').some((part) => !part || part === '.' || part === '..' || /[\\\x00-\x1f\x7f]/.test(part)) ||
    typeof entry.reason !== 'string' || !entry.reason || entry.reason.length > 160 ||
    (entry.kind !== undefined && entry.kind !== 'socket'))) throw new Error('Invalid export exclusion');
  const exclusions = new Map(excludePaths.map((entry) => [entry.path, entry]));
  if (!Array.isArray(knownTokens) || knownTokens.length > 32 || knownTokens.some((v) => typeof v !== 'string' || v.length < 8 || v.length > 4096)) throw new Error('Invalid managed credential list');
  const tokens = [...new Set(knownTokens)].map((v) => Buffer.from(v)).sort((a, b) => b.length - a.length);
  const src = resolve(source), dst = resolve(destination);
  if (src === dst || dst.startsWith(src + sep) || src.startsWith(dst + sep)) throw new Error('Export directories must be separate');
  const result = { files: 0, bytes: 0, redactions: 0, excluded: [] };
  let entries = 0;
  const input = await directory(source);
  let output;
  try {
    output = await directory(destination);
    const sourceDevice = (await input.stat()).dev;

    async function file(from, to, before) {
      const reader = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let writer;
      try {
        const opened = await reader.stat();
        if (!opened.isFile() || !sameFile(before, opened)) throw new Error('Export source changed while opening');
        if (opened.nlink !== 1) throw new Error('Refusing hard link in export');
        if (opened.size > bounds.maxFileBytes || result.bytes + opened.size > bounds.maxBytes) throw new Error('Export byte limit exceeded');
        writer = await open(to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        let pending = Buffer.alloc(0), totalRead = 0;
        const buffer = Buffer.alloc(65536);
        const carry = tokens.length ? Math.max(...tokens.map((t) => t.length)) - 1 : 0;
        async function write(bytes) {
          if (result.bytes + bytes.length > bounds.maxBytes) throw new Error('Export byte limit exceeded');
          for (let offset = 0; offset < bytes.length;) {
            const { bytesWritten } = await writer.write(bytes, offset, bytes.length - offset);
            if (!bytesWritten) throw new Error('Could not write export file');
            offset += bytesWritten;
          }
          result.bytes += bytes.length;
        }
        async function flush(final) {
          const until = final ? pending.length : Math.max(0, pending.length - carry);
          let cursor = 0;
          while (cursor < until) {
            let found = -1, selected;
            for (const token of tokens) {
              const index = pending.indexOf(token, cursor);
              if (index >= 0 && (found < 0 || index < found)) { found = index; selected = token; }
            }
            if (found < 0 || found >= until) { await write(pending.subarray(cursor, until)); cursor = until; break; }
            await write(pending.subarray(cursor, found)); await write(REDACTED);
            result.redactions++; cursor = found + selected.length;
          }
          pending = pending.subarray(cursor);
        }
        for (;;) {
          const { bytesRead } = await reader.read(buffer, 0, buffer.length, null);
          if (!bytesRead) break;
          totalRead += bytesRead;
          if (totalRead > opened.size || totalRead > bounds.maxFileBytes) throw new Error('Export source changed or exceeded limit');
          pending = Buffer.concat([pending, buffer.subarray(0, bytesRead)]);
          await flush(false);
        }
        await flush(true);
        if (totalRead !== opened.size || !sameFile(opened, await reader.stat())) throw new Error('Export source changed while reading');
        await writer.sync();
      } finally { await writer?.close(); await reader.close(); }
    }

    async function walk(from, to, relative, depth) {
      if (depth > bounds.maxDepth) throw new Error('Export depth limit exceeded');
      for (const name of (await readdir(at(from.fd))).sort()) {
        if (++entries > bounds.maxEntries) throw new Error('Export entry limit exceeded');
        if (name === '.' || name === '..' || /[\\\x00-\x1f\x7f]/.test(name)) throw new Error('Unsafe export filename');
        const path = relative ? `${relative}/${name}` : name;
        const sourcePath = at(from.fd, name), outputPath = at(to.fd, name);
        const info = await lstat(sourcePath);
        if (info.isSymbolicLink()) throw new Error('Refusing symbolic link in export');
        if (info.dev !== sourceDevice) throw new Error('Refusing cross-filesystem export');
        const exclusion = exclusions.get(path);
        if (exclusion?.kind === 'socket' && info.isSocket()) { result.excluded.push({ path, reason: exclusion.reason }); continue; }
        if (!info.isDirectory() && !info.isFile()) throw new Error('Export contains a special file');
        if (info.isFile() && info.nlink !== 1) throw new Error('Refusing hard link in export');
        if (exclusion) { result.excluded.push({ path, reason: exclusion.reason }); continue; }
        if (excludeCredentials && CREDENTIAL_NAME.test(name)) { result.excluded.push({ path, reason: 'credential file' }); continue; }
        if (info.isDirectory()) {
          if (depth + 1 > bounds.maxDepth) throw new Error('Export depth limit exceeded');
          const next = await open(sourcePath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
          let target;
          try {
            const current = await next.stat();
            if (current.dev !== sourceDevice || current.ino !== info.ino) throw new Error('Export directory changed');
            await mkdir(outputPath, { mode: 0o700 });
            target = await open(outputPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
            await walk(next, target, path, depth + 1);
          } finally { await target?.close(); await next.close(); }
        } else {
          if (++result.files > bounds.maxFiles) throw new Error('Export file-count limit exceeded');
          await file(sourcePath, outputPath, info);
        }
      }
    }
    await walk(input, output, '', 0);
    return result;
  } finally { await output?.close(); await input.close(); }
}
