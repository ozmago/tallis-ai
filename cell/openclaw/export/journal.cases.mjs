import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeJournal, ARTIFACT_TTL_MS, atomicJson } from './journal.mjs';

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-maintenance-journal-'));
  const options = { root: join(root, 'journal'), statusDir: join(root, 'status'), ownerUid: process.getuid(), serverGid: process.getgid(), now: () => 1000 };
  try { await fn({ root, options, journal: await NativeJournal.open(options) }); }
  finally { await rm(root, { recursive: true, force: true }); }
}
const request = (operation = 'export', nonce = 'a'.repeat(32)) => ({ operation, nonce, binding: 'b'.repeat(64), ...(operation === 'wipe' ? { generation: 'c'.repeat(32), at: '2026-11-04T12:00:00.000Z', close: false } : {}) });

test('a restart retains an unfinished operation and another nonce cannot replace it', () => fixture(async ({ journal, options }) => {
  await journal.begin(request());
  await journal.advance('stopped');
  const recovered = await NativeJournal.open(options);
  assert.equal((await recovered.read()).phase, 'stopped');
  assert.equal((await recovered.begin(request())).phase, 'stopped');
  await assert.rejects(recovered.begin(request('export', 'd'.repeat(32))), /busy|unfinished/);
}));

test('an export cannot become downloadable before credential invalidation and expires after fifteen minutes', () => fixture(async ({ journal }) => {
  await journal.begin(request()); await journal.advance('stopped'); await journal.advance('projected');
  await assert.rejects(journal.completeExport({ sha256: 'd'.repeat(64), bytes: 20 }), /credential|rotated/);
  await journal.advance('rotated');
  const receipt = await journal.completeExport({ sha256: 'd'.repeat(64), bytes: 20 });
  assert.equal(receipt.expiresAt, 1000 + ARTIFACT_TTL_MS);
  assert.equal(receipt.phase, 'ready');
  assert.equal(await journal.artifactValid(receipt.nonce, receipt.binding, receipt.expiresAt), false);
  assert.equal(await journal.artifactValid(receipt.nonce, 'e'.repeat(64), 1001), false);
  assert.equal(await journal.artifactValid(receipt.nonce, receipt.binding, 1001), true);
}));

test('wipe completion is bound to its generation and preserves the applied generation on later exports', () => fixture(async ({ journal, options }) => {
  const r = request('wipe');
  await journal.begin(r); await journal.advance('stopped'); await journal.completeWipe();
  assert.equal((await journal.read()).applied.generation, r.generation);
  await journal.begin(request('export', 'd'.repeat(32)));
  assert.equal((await (await NativeJournal.open(options)).read()).applied.generation, r.generation);
}));

test('a forged or linked journal is refused and cannot change an outside file', () => fixture(async ({ journal, options, root }) => {
  await journal.begin(request());
  await writeFile(join(root, 'outside'), 'unchanged');
  await rm(join(options.root, 'journal.json'));
  await symlink(join(root, 'outside'), join(options.root, 'journal.json'));
  await assert.rejects(journal.read(), /link|regular|ELOOP/);
  assert.equal(await readFile(join(root, 'outside'), 'utf8'), 'unchanged');
}));

// The fixed helpers run with umask 077; a record meant for the worker or server group must still get its mode.
test('records keep their group mode under the helpers umask 077', async () => {
  const { mkdtemp, stat, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'native-umask-'));
  const old = process.umask(0o077);
  try {
    await atomicJson(join(dir, 'status.json'), { ok: true }, { uid: process.getuid(), gid: process.getgid(), mode: 0o640 });
    assert.equal((await stat(join(dir, 'status.json'))).mode & 0o777, 0o640);
  } finally { process.umask(old); await rm(dir, { recursive: true, force: true }); }
});
