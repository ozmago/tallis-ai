import { open, readdir, lstat, unlink, rmdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { openPrivateDirectory } from './files.mjs';

const at = (fd, name = '') => `/proc/self/fd/${fd}${name ? '/' + name : ''}`;
async function walk(root, { directory, entry, remove = false, maxEntries = 100000, maxDepth = 64 }) {
  const handle = await openPrivateDirectory(root);
  let entries = 0;
  const device = (await handle.stat()).dev;
  async function visit(current, path, depth) {
    if (depth > maxDepth) throw new Error('Native maintenance depth limit exceeded');
    await directory?.(current);
    for (const name of (await readdir(at(current.fd))).sort()) {
      if (++entries > maxEntries) throw new Error('Native maintenance entry limit exceeded');
      const child = at(current.fd, name), relative = path ? path + '/' + name : name;
      const stat = await lstat(child);
      if (stat.dev !== device) throw new Error('Refusing mounted native data');
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        const next = await open(child, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try {
          const opened = await next.stat();
          if (opened.dev !== device || opened.ino !== stat.ino) throw new Error('Native directory changed');
          await visit(next, relative, depth + 1);
        } finally { await next.close(); }
        if (remove) await rmdir(child);
      } else {
        await entry?.(child, relative, stat);
        if (remove) await unlink(child); // Removes the entry; never opens or follows child links.
      }
    }
    if (remove) await current.sync();
  }
  try { await visit(handle, '', 0); return entries; } finally { await handle.close(); }
}

// Root itself must be a real directory. Child links/sockets are unlinked, not
// followed or opened; deleting a hardlink does not change its other destination.
export async function emptyNativeTree(root, limits = {}) {
  return walk(root, { remove: true, ...limits });
}

export async function ownPrivateTree(root, { uid, gid, fileMode = 0o600, directoryMode = 0o700 }) {
  return walk(root, {
    directory: async (handle) => { await handle.chown(uid, gid); await handle.chmod(directoryMode); },
    entry: async (path, relative, stat) => {
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('Native staging contains a linked or non-regular file');
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.ino !== stat.ino || opened.nlink !== 1) throw new Error('Native staging changed');
        await handle.chown(uid, gid); await handle.chmod(fileMode);
      } finally { await handle.close(); }
    },
  });
}

export async function inventoryArtifact(root, { maxBytes = 1024 * 1024 * 1024, maxEntries = 30000 } = {}) {
  const files = [];
  let bytes = 0;
  await walk(root, { maxEntries,
    entry: async (path, relative, stat) => {
      if (!stat.isFile() || stat.nlink !== 1 || /[\\\x00-\x1f\x7f]/.test(relative) || relative.length > 1024) throw new Error('Artifact has a linked, unsafe or non-regular file');
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = await handle.stat();
        if (!before.isFile() || before.ino !== stat.ino || before.nlink !== 1) throw new Error('Artifact changed');
        const hash = createHash('sha256'), buffer = Buffer.alloc(65536);
        let size = 0;
        for (;;) {
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
          if (!bytesRead) break;
          size += bytesRead; bytes += bytesRead;
          if (bytes > maxBytes || size > before.size) throw new Error('Artifact byte limit exceeded');
          hash.update(buffer.subarray(0, bytesRead));
        }
        const after = await handle.stat();
        if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1) throw new Error('Artifact changed while reading');
        files.push({ path: relative, size, sha256: hash.digest('hex') });
      } finally { await handle.close(); }
    },
  });
  return { files, bytes, sha256: createHash('sha256').update(JSON.stringify(files)).digest('hex') };
}
