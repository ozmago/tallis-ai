import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NativeJournal } from './journal.mjs';
import { nativeBridgeUsable, nativeMaintenanceAllowsStart, recoverColdStart } from './startup.mjs';

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-startup-'));
  const paths = { root: join(root, 'maintenance'), statusDir: join(root, 'status'), work: join(root, 'work'), artifacts: join(root, 'artifacts') };
  const ownerUid = process.getuid(), serverGid = process.getgid();
  for (const p of [paths.work, paths.artifacts]) await mkdir(p);
  const journal = await NativeJournal.open({ ...paths, ownerUid, serverGid });
  const options = { paths, ownerUid, serverGid };
  try { await fn({ paths, journal, options }); } finally { await rm(root, { recursive: true, force: true }); }
}
const request = (operation) => ({ operation, nonce: 'a'.repeat(32), binding: 'b'.repeat(64), ...(operation === 'wipe' ? { generation: 'c'.repeat(32), at: '2026-11-04T12:00:00.000Z', close: false } : {}) });

test('native startup stays closed during maintenance; cold restart abandons export and removes orphan artifacts', () => fixture(async ({ paths, journal, options }) => {
  assert.equal(nativeMaintenanceAllowsStart(options), true);
  await journal.begin(request('export')); await journal.advance('stopped');
  await writeFile(join(paths.work, 'partial'), 'private data');
  await writeFile(join(paths.artifacts, 'expired'), 'private data');
  assert.equal(nativeMaintenanceAllowsStart(options), false);
  await recoverColdStart(options);
  assert.equal((await journal.read()).phase, 'aborted');
  assert.deepEqual(await readdir(paths.work), []);
  assert.deepEqual(await readdir(paths.artifacts), []);
  assert.equal(nativeMaintenanceAllowsStart(options), true);
}));

test('cold restart never clears an unfinished wipe, and a corrupt journal fails closed', () => fixture(async ({ paths, journal, options }) => {
  await journal.begin(request('wipe')); await journal.advance('stopped');
  await recoverColdStart(options);
  assert.equal((await journal.read()).phase, 'stopped');
  assert.equal(nativeMaintenanceAllowsStart(options), false);
  await journal.completeWipe();
  assert.equal(nativeMaintenanceAllowsStart(options), true);
  await writeFile(journal.file, 'truncated');
  assert.equal(nativeMaintenanceAllowsStart(options), false);
  await assert.rejects(recoverColdStart(options));
  assert.equal(await readFile(journal.file, 'utf8'), 'truncated');
}));

test('restored deletion blocks startup until its exact generation is applied; closure remains stopped', () => fixture(async ({ paths, journal, options }) => {
  const dataDir = join(paths.root, '..');
  await mkdir(join(dataDir, 'forget'));
  const generation = 'e'.repeat(32), at = '2026-11-04T14:00:00.000Z';
  await writeFile(join(dataDir, 'forget/after-restore.jsonl'), JSON.stringify({ kind: 'delete-all', ref: generation, at }) + '\n');
  assert.equal(nativeMaintenanceAllowsStart({ ...options, dataDir }), false);
  await journal.begin({ ...request('wipe'), generation, at });
  await journal.advance('stopped'); await journal.completeWipe();
  assert.equal(nativeMaintenanceAllowsStart({ ...options, dataDir }), true);
  await writeFile(join(dataDir, 'forget/after-restore.jsonl'), JSON.stringify({ kind: 'close', ref: 'f'.repeat(32), at }) + '\n');
  assert.equal(nativeMaintenanceAllowsStart({ ...options, dataDir }), false);
}));

test('the server sees the bridge only with both helpers configured and a settled published state, also after /run is lost', () => fixture(async ({ paths, journal, options }) => {
  const dataDir = join(paths.root, '..'), supervisorConf = join(dataDir, 'supervisord.conf');
  const bridge = { paths, ownerUid: options.ownerUid, dataDir, supervisorConf };
  await writeFile(supervisorConf, '[program:native-data-export]\ncommand=x\n[program:native-data-wipe]\ncommand=y\n');
  assert.equal(nativeMaintenanceAllowsStart({ ...options, dataDir }), true);
  assert.equal(nativeBridgeUsable(bridge), false, 'no published state before the cold start');
  await recoverColdStart(options);
  assert.equal(nativeBridgeUsable(bridge), true);
  await journal.begin(request('export')); await journal.advance('stopped');
  assert.equal(nativeBridgeUsable(bridge), false);
  await rm(join(paths.statusDir, 'status.json'));
  await recoverColdStart(options);
  assert.equal((await journal.read()).phase, 'aborted');
  assert.equal(nativeBridgeUsable(bridge), true, 'a recreated container republishes the state');
  await mkdir(join(dataDir, 'forget'));
  await writeFile(join(dataDir, 'forget/after-restore.jsonl'), JSON.stringify({ kind: 'delete-all', ref: 'e'.repeat(32), at: '2026-11-04T14:00:00.000Z' }) + '\n');
  assert.equal(nativeBridgeUsable(bridge), false, 'a restored deletion not yet applied');
  await rm(join(dataDir, 'forget'), { recursive: true });
  await writeFile(supervisorConf, '[program:native-data-export]\ncommand=x\n');
  assert.equal(nativeBridgeUsable(bridge), false, 'one helper missing');
  assert.equal(nativeBridgeUsable({ ...bridge, supervisorConf: join(dataDir, 'absent.conf') }), false);
}));
