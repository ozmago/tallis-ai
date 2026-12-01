import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NativeJournal } from './journal.mjs';
import { requestNativeMaintenance } from './client.mjs';

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-client-'));
  const paths = { requestDir: join(root, 'request'), statusDir: join(root, 'status'), root: join(root, 'private') };
  await mkdir(paths.requestDir);
  const ownerUid = process.getuid();
  const journal = await NativeJournal.open({ ...paths, ownerUid, serverGid: process.getgid() });
  const options = { paths, ownerUid, timeoutMs: 100, sleep: async () => {}, now: Date.now };
  try { await fn({ paths, journal, options }); } finally { await rm(root, { recursive: true, force: true }); }
}

test('the server asks only the fixed helper and accepts its exact completed receipt', () => fixture(async ({ paths, journal, options }) => {
  const calls = [];
  options.exec = async (command, args) => {
    calls.push({ command, args });
    if (args.includes('start')) {
      const request = JSON.parse(await readFile(join(paths.requestDir, 'native-data-export.json'), 'utf8'));
      await journal.begin(request); await journal.advance('stopped'); await journal.advance('projected'); await journal.advance('rotated');
      await journal.completeExport({ sha256: 'a'.repeat(64), bytes: 123 });
    }
    return { stdout: 'native-data-export EXITED' };
  };
  const receipt = await requestNativeMaintenance('export', { binding: 'b'.repeat(64) }, options);
  assert.equal(receipt.bytes, 123);
  assert.equal(receipt.request.binding, 'b'.repeat(64));
  assert.ok(calls.every(call => call.command === '/usr/bin/supervisorctl' && call.args.at(-1) === 'native-data-export'));
}));

test('a stale completion cannot satisfy a different session and failure stays unavailable', () => fixture(async ({ journal, options }) => {
  await journal.begin({ operation: 'export', nonce: 'a'.repeat(32), binding: 'b'.repeat(64) });
  await journal.advance('stopped'); await journal.advance('projected'); await journal.advance('rotated');
  await journal.completeExport({ sha256: 'c'.repeat(64), bytes: 8 });
  options.exec = async () => ({ stdout: 'native-data-export EXITED' });
  await assert.rejects(requestNativeMaintenance('export', { binding: 'd'.repeat(64) }, options), /download did not complete/);
}));

test('wipe receipts require the exact applied generation, time and closure intent', () => fixture(async ({ paths, journal, options }) => {
  options.exec = async (_command, args) => {
    if (args.includes('start')) {
      const request = JSON.parse(await readFile(join(paths.requestDir, 'native-data-wipe.json'), 'utf8'));
      await journal.begin(request); await journal.advance('stopped'); await journal.completeWipe();
    }
    return { stdout: 'native-data-wipe EXITED' };
  };
  const generation = 'a'.repeat(32), at = '2026-11-04T18:00:00.000Z';
  const receipt = await requestNativeMaintenance('wipe', { generation, at, close: false, binding: 'b'.repeat(64) }, options);
  assert.deepEqual(receipt.applied, { generation, at, close: false });
}));

test('a failure tells the customer in plain words what to do next (ND2)', () => fixture(async ({ options }) => {
  options.exec = async () => ({ stdout: 'native-data-export EXITED' });
  await assert.rejects(requestNativeMaintenance('export', { binding: 'b'.repeat(64) }, options),
    { statusCode: 503, message: 'The download did not complete. Try again or contact support.' });
  options.exec = async () => ({ stdout: 'native-data-wipe EXITED' });
  await assert.rejects(requestNativeMaintenance('wipe', { generation: 'a'.repeat(32), at: '2026-11-04T18:00:00.000Z', close: false, binding: 'b'.repeat(64) }, options),
    { statusCode: 503, message: 'Deleting did not complete. Try again or contact support.' });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  options.exec = async () => { await gate; return { stdout: 'native-data-export EXITED' }; };
  const first = requestNativeMaintenance('export', { binding: 'b'.repeat(64) }, options).catch(() => {});
  await assert.rejects(requestNativeMaintenance('export', { binding: 'b'.repeat(64) }, options),
    { statusCode: 409, message: 'Your data is already being saved or deleted. Try again when it finishes.' });
  release(); await first;
}));

test('on a failure the server logs the helper reason on one line; the customer line stays the same', () => fixture(async ({ paths, journal, options }) => {
  const logged = [];
  options.log = (line) => logged.push(line);
  const reason = 'Error: Unprivileged native worker did not complete (project: exit 1): Error: Uncovered populated native table: user_notes';
  options.exec = async (_command, args) => {
    if (args.includes('start')) {
      const request = JSON.parse(await readFile(join(paths.requestDir, 'native-data-export.json'), 'utf8'));
      await journal.begin(request); await journal.advance('stopped'); await journal.abortExport();
      await journal.save({ ...await journal.read(), reason });
    }
    return { stdout: 'native-data-export EXITED' };
  };
  await assert.rejects(requestNativeMaintenance('export', { binding: 'b'.repeat(64) }, options), { message: 'The download did not complete. Try again or contact support.' });
  assert.deepEqual(logged, [`native data export did not complete: ${reason}`]);
  // A reason left from an earlier request is not this one's.
  logged.length = 0;
  options.exec = async () => ({ stdout: 'native-data-export EXITED' });
  await assert.rejects(requestNativeMaintenance('export', { binding: 'b'.repeat(64) }, options), /download did not complete/);
  assert.deepEqual(logged, ['native data export did not complete: no reason recorded for this request (phase aborted)']);
  logged.length = 0;
  options.exec = async () => ({ stdout: 'native-data-export RUNNING' });
  await assert.rejects(requestNativeMaintenance('export', { binding: 'b'.repeat(64) }, options), /download did not complete/);
  assert.deepEqual(logged, ['native data export did not complete: no helper result within 0 s']);
}));
