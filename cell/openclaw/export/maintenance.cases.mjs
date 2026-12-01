import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeJournal } from './journal.mjs';
import { emptyNativeTree } from './maintenance-files.mjs';
import { executeNativeMaintenance } from './maintenance.mjs';
import { failureReason, noteFailure, clearFailure } from './controller.mjs';

const request = (operation = 'export', nonce = 'a'.repeat(32)) => ({ operation, nonce, binding: 'b'.repeat(64),
  ...(operation === 'wipe' ? { generation: 'c'.repeat(32), at: '2026-11-04T12:00:00.000Z', close: false } : {}) });
async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-maintenance-'));
  const source = join(root, 'native'); await mkdir(source);
  const journal = await NativeJournal.open({ root: join(root, 'journal'), statusDir: join(root, 'status'), ownerUid: process.getuid(), serverGid: process.getgid() });
  const calls = [], actions = Object.fromEntries(['stop', 'discard', 'snapshot', 'project', 'rotate', 'resume'].map((name) => [name, async () => { calls.push(name); }]));
  actions.assertActive = async () => {};
  actions.publish = async () => { calls.push('publish'); return { sha256: 'd'.repeat(64), bytes: 100 }; };
  actions.wipe = async () => { calls.push('wipe'); await emptyNativeTree(source); };
  try { await fn({ root, source, journal, calls, actions }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('export stops all writers and invalidates old credentials before publishing or resuming', () => fixture(async ({ journal, actions, calls }) => {
  const state = await executeNativeMaintenance({ journal, request: request(), actions });
  assert.equal(state.phase, 'ready');
  assert.ok(calls.indexOf('stop') < calls.indexOf('snapshot'));
  assert.ok(calls.indexOf('project') < calls.indexOf('rotate'));
  assert.ok(calls.indexOf('rotate') < calls.indexOf('publish'));
  assert.ok(calls.indexOf('publish') < calls.indexOf('resume'));
}));

test('a failed writer stop never reads, deletes, publishes or restarts data', () => fixture(async ({ journal, actions, calls, source }) => {
  await writeFile(join(source, 'keep'), 'unchanged');
  actions.stop = async () => { throw new Error('writers remain'); };
  await assert.rejects(executeNativeMaintenance({ journal, request: request('wipe'), actions }), /writers remain/);
  assert.deepEqual(calls, []);
  assert.equal(await readFile(join(source, 'keep'), 'utf8'), 'unchanged');
  assert.equal((await journal.read()).phase, 'requested');
}));

test('retrying a completed wipe never removes content created after that generation', () => fixture(async ({ journal, actions, source, calls }) => {
  await writeFile(join(source, 'old'), 'remove me');
  await executeNativeMaintenance({ journal, request: request('wipe'), actions });
  assert.deepEqual(await readdir(source), []);
  await writeFile(join(source, 'fresh'), 'keep me');
  const before = calls.length;
  await executeNativeMaintenance({ journal, request: request('wipe', 'e'.repeat(32)), actions });
  assert.equal(await readFile(join(source, 'fresh'), 'utf8'), 'keep me');
  assert.equal(calls.length, before);
}));

test('a failed export is a recorded failure: the partial copy goes, the export aborts and an active assistant resumes', () => fixture(async ({ journal, actions, calls }) => {
  actions.project = async () => { throw new Error('corrupt required data'); };
  await assert.rejects(executeNativeMaintenance({ journal, request: request(), actions }), /corrupt required/);
  assert.equal((await journal.read()).phase, 'aborted');
  assert.ok(!calls.includes('publish'));
  assert.ok(calls.lastIndexOf('discard') > calls.indexOf('snapshot') && calls.lastIndexOf('discard') < calls.indexOf('resume'));
  calls.length = 0; actions.project = async () => { calls.push('project'); };
  await executeNativeMaintenance({ journal, request: request('export', 'e'.repeat(32)), actions });
  assert.equal((await journal.read()).phase, 'ready');
  assert.ok(calls.indexOf('stop') < calls.indexOf('discard'));
}));

test('a failed export after a deletion started stays stopped', () => fixture(async ({ journal, actions, calls }) => {
  let active = true;
  actions.assertActive = async () => { if (!active) throw new Error('account deleting'); };
  actions.resume = async () => { await actions.assertActive(); calls.push('resume'); };
  actions.snapshot = async () => { active = false; throw new Error('copy failed'); };
  await assert.rejects(executeNativeMaintenance({ journal, request: request(), actions }), /copy failed/);
  assert.ok(!calls.includes('resume'));
}));

test('a same-generation retry rewrites the server status a recreated container lost', () => fixture(async ({ root, journal, actions }) => {
  const wipe = request('wipe');
  await executeNativeMaintenance({ journal, request: wipe, actions });
  await rm(join(root, 'status', 'status.json'));
  await executeNativeMaintenance({ journal, request: { ...wipe, nonce: 'f'.repeat(32) }, actions });
  const status = JSON.parse(await readFile(join(root, 'status', 'status.json'), 'utf8'));
  assert.equal(status.applied.generation, wipe.generation);
}));

test('closure or a deletion arriving during export prevents publication', () => fixture(async ({ journal, actions, calls }) => {
  let active = true;
  actions.assertActive = async () => { if (!active) throw new Error('account deleting'); };
  actions.project = async () => { active = false; };
  await assert.rejects(executeNativeMaintenance({ journal, request: request(), actions }), /account deleting/);
  assert.ok(!calls.includes('publish'));
}));

test('the fixed helper entry is never imported back by its lifecycle (no module cycle under top-level await)', async () => {
  const { readFile } = await import('node:fs/promises');
  // Node 22.23.4 (the cell image; not 22.23.3) never settled maintenance.mjs's await import('./lifecycle.mjs') while lifecycle.mjs
  // imported maintenance.mjs back: the root helper exited 13 before doing anything.
  const lifecycle = await readFile(new URL('./lifecycle.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(lifecycle, /from '\.\/maintenance\.mjs'/);
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, [new URL('./maintenance.mjs', import.meta.url).pathname, 'export'], { encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stderr, /unsettled top-level await/);
});

test('a failure says why in one line with names only: no paths, values or tokens', () => {
  const denied = Object.assign(new Error("EACCES: permission denied, open '/data/openclaw/agents/a1/notes.txt'"), { code: 'EACCES', syscall: 'open', path: '/data/openclaw/agents/a1/notes.txt' });
  assert.equal(failureReason(denied), 'Error EACCES open');
  assert.equal(failureReason(new Error('Uncovered populated native table: user_notes')), 'Error: Uncovered populated native table: user_notes');
  const parsed = (() => { try { JSON.parse('{"note":"my private words"'); } catch (error) { return error; } })();
  assert.equal(failureReason(parsed), 'SyntaxError (content not shown)');
  const mixed = failureReason(new TypeError(`Cannot read "private value" in /data/openclaw/x.txt with ${'a'.repeat(40)}\nsecond line`));
  assert.match(mixed, /^TypeError: Cannot read <value> in <path> with <redacted> second line$/);
  assert.equal(failureReason('thrown text'), 'Error');
});

test('the reason goes into the journal and the server status, and the next success clears it', () => fixture(async ({ root, journal, actions }) => {
  actions.project = async () => { throw new Error('Uncovered populated native table: user_notes'); };
  await assert.rejects(executeNativeMaintenance({ journal, request: request(), actions }), /user_notes/);
  await noteFailure(journal, new Error('Uncovered populated native table: user_notes'));
  const status = JSON.parse(await readFile(join(root, 'status', 'status.json'), 'utf8'));
  assert.equal(status.phase, 'aborted');
  assert.equal(status.reason, 'Error: Uncovered populated native table: user_notes');
  assert.equal((await journal.read()).reason, status.reason);
  actions.project = async () => {};
  await executeNativeMaintenance({ journal, request: request('export', 'e'.repeat(32)), actions });
  await clearFailure(journal);
  assert.equal((await journal.read()).reason, undefined);
  assert.equal(JSON.parse(await readFile(join(root, 'status', 'status.json'), 'utf8')).reason, undefined);
}));

test('the helper entry prints its reason on one line', async () => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, [new URL('./maintenance.mjs', import.meta.url).pathname, 'export', 'unexpected'], { encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, 'Native data maintenance did not complete: Error: Invalid fixed helper arguments\n');
});

test('a failed export never leaves the assistant stopped, even when the stop itself is not confirmed', () => fixture(async ({ journal, actions, calls }) => {
  actions.stop = async () => { calls.push('stop'); throw new Error('Native supervisor did not confirm a stop (state STOPPING)'); };
  await assert.rejects(executeNativeMaintenance({ journal, request: request(), actions }), /did not confirm a stop/);
  assert.ok(calls.includes('resume'), calls.join());
  assert.ok(!calls.includes('snapshot') && !calls.includes('publish'));
  assert.ok(['aborted', 'idle'].includes((await journal.read()).phase));
  // The same while it clears an earlier export that never finished.
  calls.length = 0;
  await journal.save({ version: 1, request: request('export', '1'.repeat(32)), phase: 'stopped', startedAt: Date.now(), applied: null });
  await assert.rejects(executeNativeMaintenance({ journal, request: request('export', '2'.repeat(32)), actions }), /did not confirm a stop/);
  assert.ok(calls.includes('resume'), calls.join());
}));

test('an export that published but could not resume keeps its download and tries the assistant again', () => fixture(async ({ journal, actions, calls }) => {
  let tries = 0;
  actions.resume = async () => { calls.push('resume'); if (++tries === 1) throw new Error('Native lifecycle control did not complete (start openclaw)'); };
  await assert.rejects(executeNativeMaintenance({ journal, request: request(), actions }), /start openclaw/);
  assert.equal((await journal.read()).phase, 'ready');
  assert.equal(calls.filter((name) => name === 'resume').length, 2);
}));

test('a retry of the same request after an aborted export starts over instead of refusing', () => fixture(async ({ journal, actions }) => {
  actions.project = async () => { throw new Error('corrupt required data'); };
  await assert.rejects(executeNativeMaintenance({ journal, request: request(), actions }), /corrupt required/);
  assert.equal((await journal.read()).phase, 'aborted');
  actions.project = async () => {};
  await executeNativeMaintenance({ journal, request: request(), actions });
  assert.equal((await journal.read()).phase, 'ready');
}));

test('the unprivileged worker says why on one line too', async () => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, ['--no-warnings', new URL('./worker.mjs', import.meta.url).pathname, 'project', 'a'.repeat(32)], { encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, 'Native data worker did not complete: Error: Invalid worker identity or request\n');
});
