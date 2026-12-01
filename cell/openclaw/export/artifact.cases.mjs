import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, chmod, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inventoryArtifact } from './maintenance-files.mjs';
import { openNativeArtifact } from './artifact.mjs';

const uid = process.getuid();
async function fixture(t, { now = 1_000_000 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'native-artifact-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = { statusDir: join(root, 'status'), artifacts: join(root, 'artifacts') };
  const nonce = 'a'.repeat(32), binding = 'b'.repeat(64), dir = join(paths.artifacts, nonce);
  await mkdir(join(dir, 'files', 'workspace'), { recursive: true }); await mkdir(paths.statusDir);
  await writeFile(join(dir, 'manifest.json'), '{"complete":true}');
  await writeFile(join(dir, 'files', 'workspace', 'note.txt'), 'synthetic note');
  const inventory = await inventoryArtifact(dir);
  await writeFile(join(dir, 'artifact-index.json'), JSON.stringify(inventory));
  for (const path of [paths.artifacts, dir, join(dir, 'files'), join(dir, 'files', 'workspace')]) await chmod(path, 0o750);
  for (const path of ['manifest.json', 'artifact-index.json', 'files/workspace/note.txt']) await chmod(join(dir, path), 0o440);
  const state = { version: 1, phase: 'ready', request: { operation: 'export', nonce, binding }, applied: null, startedAt: now,
    sha256: inventory.sha256, bytes: inventory.bytes, expiresAt: now + 60_000 };
  await writeFile(join(paths.statusDir, 'status.json'), JSON.stringify(state));
  return { paths, dir, nonce, binding, sha256: inventory.sha256, options: { paths, ownerUid: uid, now: () => now } };
}
async function readAll(opened) {
  const out = {};
  for (const file of opened.files) { const parts = []; for await (const chunk of file.chunks()) parts.push(chunk); out[file.path] = Buffer.concat(parts).toString('utf8'); }
  return out;
}

test('a completed artifact opens with every indexed file and its bytes', async (t) => {
  const f = await fixture(t);
  const opened = await openNativeArtifact(f, f.options);
  assert.deepEqual(await readAll(opened), { 'files/workspace/note.txt': 'synthetic note', 'manifest.json': '{"complete":true}' });
});

test('a stale, foreign or expired grant cannot open an artifact', async (t) => {
  const f = await fixture(t);
  await assert.rejects(openNativeArtifact({ ...f, binding: 'c'.repeat(64) }, f.options), { statusCode: 410 });
  await assert.rejects(openNativeArtifact({ ...f, nonce: 'd'.repeat(32) }, f.options), { statusCode: 410 });
  await assert.rejects(openNativeArtifact({ ...f, sha256: 'e'.repeat(64) }, f.options), { statusCode: 410 });
  await assert.rejects(openNativeArtifact(f, { ...f.options, now: () => 1_000_000 + 60_000 }), { statusCode: 410 });
  await assert.rejects(openNativeArtifact(f, { ...f.options, ownerUid: uid + 1 }), { statusCode: 410 });
});

test('a changed, linked or extra file fails the stream instead of exporting it', async (t) => {
  const f = await fixture(t);
  const changed = join(f.dir, 'manifest.json');
  await chmod(changed, 0o600); await writeFile(changed, '{"complete":fals}'); await chmod(changed, 0o440);
  await assert.rejects(readAll(await openNativeArtifact(f, f.options)), /changed/);
  await unlink(changed); await symlink('/etc/hostname', changed);
  await assert.rejects(readAll(await openNativeArtifact(f, f.options)));
  const g = await fixture(t);
  await chmod(join(g.dir, 'files', 'workspace'), 0o777);
  await assert.rejects(readAll(await openNativeArtifact(g, g.options)), /changed/);
});

test('an index that escapes the artifact or disagrees with the receipt is refused', async (t) => {
  const f = await fixture(t);
  const files = [{ path: '../status/status.json', size: 10, sha256: 'f'.repeat(64) }];
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  await chmod(join(f.dir, 'artifact-index.json'), 0o600);
  await writeFile(join(f.dir, 'artifact-index.json'), JSON.stringify({ files, bytes: 10, sha256 }));
  const state = JSON.parse(await (await import('node:fs/promises')).readFile(join(f.paths.statusDir, 'status.json'), 'utf8'));
  await writeFile(join(f.paths.statusDir, 'status.json'), JSON.stringify({ ...state, sha256, bytes: 10 }));
  await assert.rejects(openNativeArtifact({ ...f, sha256 }, f.options), { statusCode: 410 });
});
