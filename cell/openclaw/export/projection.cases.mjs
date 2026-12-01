import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { projectNativeData } from './projection.mjs';

const schema = JSON.parse(await readFile(new URL('./native-coverage.json', import.meta.url), 'utf8'));
async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-export-projection-'));
  const sourceRoot = join(root, 'source'), outputRoot = join(root, 'output');
  await mkdir(sourceRoot); await mkdir(outputRoot);
  try { await fn({ sourceRoot, outputRoot }); }
  finally { await rm(root, { recursive: true, force: true }); }
}
async function database(root, path, kind, seed) {
  await mkdir(join(root, path, '..'), { recursive: true });
  const db = new DatabaseSync(join(root, path));
  try {
    for (const [name, policy] of Object.entries(schema.databases[kind].tables)) {
      db.exec(`CREATE TABLE "${name}" (${policy.columns.map((c) => `"${c.name}" ${c.type}`).join(',')})`);
    }
    seed?.(db);
  } finally { db.close(); }
}

test('complete native manifest covers files and multiple agents without raw databases or credentials', () => fixture(async (options) => {
  const { sourceRoot, outputRoot } = options;
  await mkdir(join(sourceRoot, 'workspace'));
  await writeFile(join(sourceRoot, 'workspace', 'notes.md'), 'Remember the blue suitcase.');
  await writeFile(join(sourceRoot, 'openclaw.json'), '{"gateway":{"token":"never publish"}}');
  await mkdir(join(sourceRoot, 'plugin-skills'));
  await symlink('/not-a-customer-file', join(sourceRoot, 'plugin-skills', 'browser'));
  await database(sourceRoot, 'state/openclaw.sqlite', 'global', (db) => db.prepare('INSERT INTO cron_jobs (job_id,name) VALUES (?,?)').run('j1', 'Reminder'));
  for (const agent of ['main', 'helper']) await database(sourceRoot, `agents/${agent}/agent/openclaw-agent.sqlite`, 'agent',
    (db) => db.prepare('INSERT INTO transcript_events (session_id,seq,event_json) VALUES (?,?,?)').run(agent, 1, '{"message":"Saved work"}'));
  const result = await projectNativeData(options);
  assert.equal(result.manifest.complete, true);
  assert.equal(result.manifest.native.global.tables.cron_jobs.rows, 1);
  assert.equal(Object.keys(result.manifest.native.agents).length, 2);
  assert.equal(await readFile(join(outputRoot, 'files/workspace/notes.md'), 'utf8'), 'Remember the blue suitcase.');
  await assert.rejects(readFile(join(outputRoot, 'files/state/openclaw.sqlite')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(outputRoot, 'files/openclaw.json')), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(join(outputRoot, 'manifest.json'), 'utf8')).complete, true);
}));

test('missing required stores and uncovered runtime databases never publish a complete manifest', async () => {
  for (const path of ['state/unrecognized.sqlite', 'gbrain/.gbrain/config.json', 'agents/main/agent/unknown.sqlite']) {
    await fixture(async (options) => {
      await mkdir(join(options.sourceRoot, path, '..'), { recursive: true });
      await writeFile(join(options.sourceRoot, path), 'uncovered');
      await assert.rejects(projectNativeData(options), /unavailable|uncovered|missing/i);
      assert.ok(!(await readdir(options.outputRoot)).includes('manifest.json'));
    });
  }
});

test('byte and row limits apply across every exported agent', () => fixture(async (options) => {
  for (const agent of ['first', 'second']) await database(options.sourceRoot, `agents/${agent}/agent/openclaw-agent.sqlite`, 'agent',
    (db) => db.prepare('INSERT INTO transcript_events (session_id,seq,event_json) VALUES (?,?,?)').run(agent, 1, '{"message":"Saved work"}'));
  await assert.rejects(projectNativeData({ ...options, limits: { maxRows: 1 } }), /limit/i);
  assert.ok(!(await readdir(options.outputRoot)).includes('manifest.json'));
}));
