import test from 'node:test';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink, link, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyRegularTree } from './files.mjs';

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-export-files-'));
  const source = join(root, 'source'), destination = join(root, 'output');
  await mkdir(source); await mkdir(destination);
  try { await fn({ root, source, destination }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('export preserves nested customer files and redacts a capability across a read boundary', () => fixture(async ({ source, destination }) => {
  const token = 'managed-capability-for-the-test';
  await mkdir(join(source, 'notes'));
  await writeFile(join(source, 'notes', 'plan.md'), 'x'.repeat(65530) + token + '\nKeep this preference.');
  const result = await copyRegularTree({ source, destination, knownTokens: [token] });
  assert.equal(await readFile(join(destination, 'notes', 'plan.md'), 'utf8'), 'x'.repeat(65530) + '[REDACTED MANAGED CREDENTIAL]\nKeep this preference.');
  assert.equal(result.files, 1);
  assert.equal(result.redactions, 1);
}));

test('excluded credential files are listed without copying their contents', () => fixture(async ({ source, destination }) => {
  await writeFile(join(source, '.env'), 'SECRET_DATA');
  await writeFile(join(source, 'answer.txt'), 'The answer');
  const result = await copyRegularTree({ source, destination, excludeCredentials: true });
  assert.deepEqual(result.excluded, [{ path: '.env', reason: 'credential file' }]);
  await assert.rejects(readFile(join(destination, '.env')), { code: 'ENOENT' });
  assert.equal(await readFile(join(destination, 'answer.txt'), 'utf8'), 'The answer');
}));

test('a directory symlink cannot read outside the native snapshot', () => fixture(async ({ root, source, destination }) => {
  const outside = join(root, 'outside'); await mkdir(outside);
  await writeFile(join(outside, 'private.txt'), 'FOREIGN');
  await symlink(outside, join(source, 'escape'));
  await assert.rejects(copyRegularTree({ source, destination }), /symbolic link/i);
  await assert.rejects(readFile(join(destination, 'escape', 'private.txt')), { code: 'ENOENT' });
}));

test('source or destination ancestors may not be symbolic links', () => fixture(async ({ root, source, destination }) => {
  await symlink(source, join(root, 'alias'));
  await assert.rejects(copyRegularTree({ source: join(root, 'alias'), destination }), /symbolic link/i);
  await symlink(destination, join(root, 'alias-output'));
  await assert.rejects(copyRegularTree({ source, destination: join(root, 'alias-output') }), /symbolic link/i);
}));

test('hard-linked files fail completeness instead of exporting another owner’s bytes', () => fixture(async ({ root, source, destination }) => {
  await writeFile(join(root, 'foreign.txt'), 'FOREIGN');
  await link(join(root, 'foreign.txt'), join(source, 'linked.txt'));
  await assert.rejects(copyRegularTree({ source, destination }), /hard link/i);
}));

test('special files fail promptly without opening a FIFO', () => fixture(async ({ source, destination }) => {
  execFileSync('mkfifo', [join(source, 'pipe')]);
  await assert.rejects(copyRegularTree({ source, destination }), /regular file|special file/i);
}));

test('oversized entries and deep directories fail rather than producing a partial success', () => fixture(async ({ source, destination }) => {
  await writeFile(join(source, 'large.txt'), '123456789');
  await assert.rejects(copyRegularTree({ source, destination, limits: { maxFileBytes: 8 } }), /limit/i);
  await rm(join(source, 'large.txt'));
  await mkdir(join(source, 'a')); await mkdir(join(source, 'a', 'b'));
  await assert.rejects(copyRegularTree({ source, destination, limits: { maxDepth: 1 } }), /limit/i);
}));

test('aggregate bytes and file counts are bounded across separate files', async () => {
  for (const limits of [{ maxFiles: 1 }, { maxBytes: 9 }]) {
    await fixture(async ({ source, destination }) => {
      await writeFile(join(source, 'a.txt'), '12345');
      await writeFile(join(source, 'b.txt'), '67890');
      await assert.rejects(copyRegularTree({ source, destination, limits }), /limit/i);
    });
  }
});

test('an existing output file or symlink is never overwritten', () => fixture(async ({ root, source, destination }) => {
  await writeFile(join(source, 'answer.txt'), 'new');
  await writeFile(join(root, 'foreign.txt'), 'unchanged');
  await symlink(join(root, 'foreign.txt'), join(destination, 'answer.txt'));
  await assert.rejects(copyRegularTree({ source, destination }), /exist|symbolic/i);
  assert.equal(await readFile(join(root, 'foreign.txt'), 'utf8'), 'unchanged');
}));

test('an explicitly excluded runtime directory is recorded without traversing its managed links', () => fixture(async ({ root, source, destination }) => {
  await mkdir(join(source, 'plugin-skills'));
  await symlink(join(root, 'not-a-customer-file'), join(source, 'plugin-skills', 'managed'));
  const result = await copyRegularTree({ source, destination, excludePaths: [{ path: 'plugin-skills', reason: 'installed runtime skills' }] });
  assert.deepEqual(result.excluded, [{ path: 'plugin-skills', reason: 'installed runtime skills' }]);
  assert.equal(result.files, 0);
}));

test('a named runtime socket can be omitted without opening it; other special files still fail', () => fixture(async ({ source, destination }) => {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(join(source, '.gbrain-resolve.sock'), resolve));
  try {
    await assert.rejects(copyRegularTree({ source, destination }), /special file/);
    const result = await copyRegularTree({ source, destination, excludePaths: [{ path: '.gbrain-resolve.sock', reason: 'runtime resolver socket', kind: 'socket' }] });
    assert.equal(result.files, 0);
    assert.equal(result.excluded[0].reason, 'runtime resolver socket');
  } finally { await new Promise((resolve) => socket.close(resolve)); }
}));

// The root helper's work folder is search-only (0710) for the worker: an ancestor needs no read permission.
test('a search-only ancestor does not stop the unprivileged copy', async () => {
  const { chmod } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'native-files-search-only-'));
  const work = join(root, 'work');
  try {
    await mkdir(join(work, 'source'), { recursive: true }); await mkdir(join(work, 'output'));
    await writeFile(join(work, 'source', 'note.txt'), 'synthetic');
    await chmod(work, 0o100);
    const result = await copyRegularTree({ source: join(work, 'source'), destination: join(work, 'output') });
    assert.equal(result.files, 1);
    assert.equal(await readFile(join(work, 'output', 'note.txt'), 'utf8'), 'synthetic');
  } finally { await chmod(work, 0o700).catch(() => {}); await rm(root, { recursive: true, force: true }); }
});
