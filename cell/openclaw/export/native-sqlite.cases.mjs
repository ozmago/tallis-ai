import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, rm, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { exportNativeDatabase } from './native-sqlite.mjs';
import { revokeNativeAuthorities } from './credentials.mjs';
import { failureReason } from './controller.mjs';

const coverage = JSON.parse(await readFile(new URL('./native-coverage.json', import.meta.url), 'utf8'));
async function fixture(kind, fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-sqlite-export-'));
  const databasePath = join(root, 'input.sqlite'), outputRoot = join(root, 'output');
  await mkdir(outputRoot);
  const db = new DatabaseSync(databasePath);
  for (const [name, policy] of Object.entries(coverage.databases[kind].tables)) {
    db.exec(`CREATE TABLE "${name}" (${policy.columns.map((c) => `"${c.name}" ${c.type}`).join(',')})`);
  }
  try { await fn({ db, databasePath, outputRoot, kind }); }
  finally { if (db.isOpen) db.close(); await rm(root, { recursive: true, force: true }); }
}
const rows = async (root, table) => (await readFile(join(root, 'tables', `${table}.jsonl`), 'utf8')).split('\n').filter(Boolean).map(JSON.parse);

test('native conversation export retains every event and archive while removing credential fields', () => fixture('agent', async ({ db, ...options }) => {
  const token = 'synthetic-native-capability-0123456789';
  const insert = db.prepare('INSERT INTO transcript_events VALUES (?,?,?,?)');
  for (let seq = 0; seq < 505; seq++) insert.run('session-a', seq, JSON.stringify({ type: 'message', message: { role: seq % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `Saved turn ${seq} ${token}` }], apiKey: 'REMOVE_ME' } }), seq);
  db.prepare('INSERT INTO session_transcript_archives (session_id,generation,encoding,archive_blob) VALUES (?,?,?,?)').run('session-a', 'older', 'gzip', gzipSync(JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Archived preference' }] } }) + '\n'));
  db.prepare('INSERT INTO auth_profile_store (store_key,store_json) VALUES (?,?)').run('private', '{"apiKey":"REMOVE_ME"}');
  db.close();
  const result = await exportNativeDatabase({ ...options, knownTokens: [token] });
  const events = await rows(options.outputRoot, 'transcript_events');
  assert.equal(events.length, 505);
  assert.equal(new Set(events.map((r) => r.seq)).size, 505);
  assert.equal(events[0].event_json.message.apiKey, undefined);
  assert.match(events[0].event_json.message.content[0].text, /REDACTED MANAGED CREDENTIAL/);
  assert.equal(result.tables.auth_profile_store.rows, 1);
  await assert.rejects(readFile(join(options.outputRoot, 'tables/auth_profile_store.jsonl')), { code: 'ENOENT' });
  const transcript = await readFile(join(options.outputRoot, 'transcripts.md'), 'utf8');
  assert.match(transcript, /Saved turn 504/);
  assert.match(transcript, /Archived preference/);
  assert.ok(!transcript.includes(token));
}));

test('native schedules retain their owner, prompt, state and run result without becoming active on import', () => fixture('global', async ({ db, ...options }) => {
  db.prepare('INSERT INTO cron_jobs (job_id,owner_agent_id,name,enabled,job_json,state_json) VALUES (?,?,?,?,?,?)').run('job-a', 'main', 'Morning reminder', 1, '{"payload":{"message":"Bring the notebook"},"delivery":{"token":"REMOVE_ME"}}', '{"nextRunAtMs":12345}');
  db.prepare('INSERT INTO cron_run_receipts (receipt_id,job_id,status) VALUES (?,?,?)').run('receipt-a', 'job-a', 'ok');
  db.prepare('INSERT INTO secret_store_entries (scope_kind,name,value) VALUES (?,?,?)').run('global', 'provider', 'REMOVE_ME');
  db.close();
  const result = await exportNativeDatabase(options);
  const jobs = await rows(options.outputRoot, 'cron_jobs');
  assert.equal(jobs[0].owner_agent_id, 'main');
  assert.equal(jobs[0].job_json.payload.message, 'Bring the notebook');
  assert.equal(jobs[0].job_json.delivery.token, undefined);
  assert.equal((await rows(options.outputRoot, 'cron_run_receipts'))[0].status, 'ok');
  assert.equal(result.restorableRuntime, false);
}));

test('uncovered populated native state, corrupt message JSON and oversized archives fail completeness', async () => {
  for (const mutate of [
    (db) => db.exec("CREATE TABLE unknown_state (value TEXT); INSERT INTO unknown_state VALUES ('retained')"),
    (db) => db.prepare('INSERT INTO transcript_events (session_id,seq,event_json) VALUES (?,?,?)').run('s', 1, 'broken json'),
    (db) => db.prepare('INSERT INTO session_transcript_archives (session_id,archive_blob) VALUES (?,?)').run('s', gzipSync('x'.repeat(4096))),
  ]) {
    await fixture('agent', async ({ db, ...options }) => {
      mutate(db); db.close();
      await assert.rejects(exportNativeDatabase({ ...options, limits: { maxArchiveBytes: 1024 } }), /uncovered|JSON|archive|limit/i);
    });
  }
});

test('a JSON value that does not parse names its table and column, never the value', async () => {
  const value = 'private words not json';
  for (const [kind, table, column, mutate] of [
    ['agent', 'transcript_events', 'event_json', (db) => db.prepare('INSERT INTO transcript_events (session_id,seq,event_json) VALUES (?,?,?)').run('s', 1, value)],
    ['global', 'cron_jobs', 'state_json', (db) => db.prepare('INSERT INTO cron_jobs (job_id,name,job_json,state_json) VALUES (?,?,?,?)').run('j', 'n', '{}', value)],
    ['agent', 'session_transcript_archives', 'archive_blob', (db) => db.prepare('INSERT INTO session_transcript_archives (session_id,archive_blob) VALUES (?,?)').run('s', gzipSync(`{}\n${value}\n`))],
  ]) {
    await fixture(kind, async ({ db, ...options }) => {
      mutate(db); db.close();
      const error = await exportNativeDatabase(options).then(() => null, (e) => e);
      assert.equal(error?.message, `Required native JSON is corrupt: ${table}.${column}`);
      assert.equal(failureReason(error), `Error: Required native JSON is corrupt: ${table}.${column}`);
    });
  }
});

test('archives decode by their encoding column: zstd (what the assistant writes), identity and gzip; others refuse by name', async () => {
  const line = (text) => JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n';
  const archive = 'INSERT INTO session_transcript_archives (session_id,generation,encoding,archive_blob) VALUES (?,?,?,?)';
  await fixture('agent', async ({ db, ...options }) => {
    db.prepare(archive).run('session-z', 'one', 'zstd', zstdCompressSync(line('Archived in zstd') + line('Second zstd line')));
    db.prepare(archive).run('session-i', 'one', 'identity', Buffer.from(line('Archived as identity')));
    db.prepare(archive).run('session-g', 'one', 'gzip', gzipSync(line('Archived in gzip')));
    db.close();
    const result = await exportNativeDatabase(options);
    assert.deepEqual(result.tables.session_transcript_archives, { disposition: 'exported', rows: 3 });
    const saved = Object.fromEntries((await rows(options.outputRoot, 'session_transcript_archives')).map((r) => [r.session_id, r.archive_blob.map((e) => e.message.content[0].text)]));
    assert.deepEqual(saved, { 'session-z': ['Archived in zstd', 'Second zstd line'], 'session-i': ['Archived as identity'], 'session-g': ['Archived in gzip'] });
    assert.match(await readFile(join(options.outputRoot, 'transcripts.md'), 'utf8'), /Archived in zstd/);
  });
  for (const [encoding, blob, message] of [
    ['zstd', zstdCompressSync('x'.repeat(4096)), /^Native transcript archive is corrupt or over its limit: session_transcript_archives\.archive_blob$/],
    ['zstd', Buffer.from('not zstd at all'), /^Native transcript archive is corrupt or over its limit: session_transcript_archives\.archive_blob$/],
    ['brotli', Buffer.from(line('x')), /^Unsupported native archive encoding: brotli$/],
    ['private value with spaces', Buffer.from(line('x')), /^Unsupported native archive encoding: <unnamed>$/],
  ]) {
    await fixture('agent', async ({ db, ...options }) => {
      db.prepare(archive).run('s', 'one', encoding, blob); db.close();
      await assert.rejects(exportNativeDatabase({ ...options, limits: { maxArchiveBytes: 1024 } }), { message });
    });
  }
});

test('a skill upload keeps its archive as exact bytes beside its sha256, never parsed or unpacked', () => fixture('global', async ({ db, ...options }) => {
  const zip = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('\n{not json}\n\x00\xff\n')]), gz = gzipSync('{}\n');
  const insert = db.prepare('INSERT INTO skill_uploads (upload_id,kind,slug,size_bytes,sha256,actual_sha256,archive_blob,committed) VALUES (?,?,?,?,?,?,?,?)');
  for (const [id, blob] of [['upload-zip', zip], ['upload-gz', gz]]) {
    const sha = createHash('sha256').update(blob).digest('hex');
    insert.run(id, 'zip', 'notes', blob.length, sha, sha, blob, 1);
  }
  db.close();
  const result = await exportNativeDatabase(options);
  assert.deepEqual(result.tables.skill_uploads, { disposition: 'exported', rows: 2 });
  const saved = Object.fromEntries((await rows(options.outputRoot, 'skill_uploads')).map((r) => [r.upload_id, r]));
  for (const [id, blob] of [['upload-zip', zip], ['upload-gz', gz]]) {
    assert.deepEqual(saved[id].archive_blob, { encoding: 'base64', data: blob.toString('base64') });
    assert.equal(saved[id].actual_sha256, createHash('sha256').update(blob).digest('hex'));
    assert.equal(saved[id].size_bytes, blob.length);
  }
}));

test('gateway authority rotation removes device bearer access while retaining customer schedules', () => fixture('global', async ({ db, databasePath }) => {
  db.prepare('INSERT INTO cron_jobs (job_id,name) VALUES (?,?)').run('keep-job', 'Keep this reminder');
  const columns = coverage.databases.global.tables.device_auth_tokens.columns;
  const values = columns.map((column) => /INT/i.test(column.type) ? 1 : 'fixture-device-authority');
  db.prepare(`INSERT INTO device_auth_tokens VALUES (${columns.map(() => '?').join(',')})`).run(...values);
  db.close();
  const nativeRoot = join(databasePath, '..', 'native'); await mkdir(join(nativeRoot, 'state'), { recursive: true });
  await cp(databasePath, join(nativeRoot, 'state/openclaw.sqlite'));
  const result = await revokeNativeAuthorities({ nativeRoot });
  assert.equal(result.gateway, 'revoked');
  const after = new DatabaseSync(join(nativeRoot, 'state/openclaw.sqlite'), { readOnly: true });
  try {
    assert.equal(after.prepare('SELECT count(*) AS n FROM device_auth_tokens').get().n, 0);
    assert.equal(after.prepare('SELECT name FROM cron_jobs').get().name, 'Keep this reminder');
  } finally { after.close(); }
}));

test('pinned tables the assistant has not made yet are recorded absent; anything that exists stays pinned or empty', async () => {
  // A real assistant adds these after it starts: its user profiles, and the memory search index of a new agent (ND1).
  const late = { global: ['user_profiles', 'user_profile_emails', 'user_profile_identities'],
    agent: Object.keys(coverage.databases.agent.tables).filter((name) => /^memory_index_(chunks|paths)_fts/.test(name)) };
  assert.equal(late.agent.length, 12);
  for (const kind of ['global', 'agent']) {
    await fixture(kind, async ({ db, ...options }) => {
      for (const name of late[kind]) db.exec(`DROP TABLE "${name}"`);
      db.close();
      const result = await exportNativeDatabase(options);
      for (const name of late[kind]) assert.deepEqual(result.tables[name], { disposition: 'absent', rows: 0 });
      assert.equal(Object.keys(result.tables).length, Object.keys(coverage.databases[kind].tables).length);
    });
  }
  await fixture('agent', async ({ db, ...options }) => {
    db.exec(`DROP TABLE "${late.agent[0]}"; CREATE TABLE unknown_state (value TEXT); INSERT INTO unknown_state VALUES ('retained')`); db.close();
    await assert.rejects(exportNativeDatabase(options), /Uncovered populated native table: unknown_state/);
  });
  await fixture('agent', async ({ db, ...options }) => {
    db.exec(`DROP TABLE "${late.agent[0]}"; CREATE VIEW unknown_view AS SELECT 1`); db.close();
    await assert.rejects(exportNativeDatabase(options), /Uncovered native view: unknown_view/);
  });
});
