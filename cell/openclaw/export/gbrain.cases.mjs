import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { exportGbrain } from './gbrain.mjs';
import { revokeNativeAuthorities } from './credentials.mjs';

let baseline;
before(async () => {
  baseline = await mkdtemp(join(tmpdir(), 'native-brain-fixture-'));
  execFileSync(process.env.GBRAIN_TEST_BINARY || '/opt/tallis-openclaw/bin/gbrain', ['init', '--pglite', '--no-embedding', '--non-interactive'], {
    env: { HOME: baseline, GBRAIN_HOME: baseline, PATH: '/usr/local/bin:/usr/bin:/bin' },
    stdio: 'pipe', timeout: 90000,
  });
});
after(async () => { if (baseline) await rm(baseline, { recursive: true, force: true }); });
async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-brain-export-'));
  const databasePath = join(root, 'db'), outputRoot = join(root, 'export');
  await cp(join(baseline, '.gbrain', 'brain.pglite'), databasePath, { recursive: true });
  await mkdir(outputRoot);
  const db = await PGlite.create({ dataDir: databasePath, extensions: { vector, pg_trgm } });
  try { await fn({ db, databasePath, outputRoot }); }
  finally { if (!db.closed) await db.close(); await rm(root, { recursive: true, force: true }); }
}
async function rows(root, table) {
  return (await readFile(join(root, 'tables', `${table}.jsonl`), 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('fact-only memory includes private, expired and other-source facts beyond a default page', () => fixture(async ({ db, databasePath, outputRoot }) => {
  await db.query("INSERT INTO sources (id,name) VALUES ('second','second')");
  await db.query("INSERT INTO facts (source_id,entity_slug,fact,kind,visibility,expired_at,source) SELECT CASE WHEN n%2=0 THEN 'default' ELSE 'second' END, 'preferences', 'Saved fact '||n, 'preference', CASE WHEN n%2=0 THEN 'private' ELSE 'world' END, CASE WHEN n%3=0 THEN now() ELSE NULL END, 'user' FROM generate_series(1,1005) n");
  await db.close();
  const result = await exportGbrain({ databasePath, outputRoot });
  const facts = await rows(outputRoot, 'facts');
  assert.equal(facts.length, 1005);
  assert.equal(new Set(facts.map((v) => v.fact)).size, 1005);
  assert.ok(facts.some((v) => v.visibility === 'private' && v.expired_at));
  assert.ok(facts.some((v) => v.source_id === 'second'));
  assert.equal(result.tables.pages.rows, 0);
  assert.equal(result.tables.facts.rows, 1005);
}));

test('pages, provenance and retained versions are exported while auth/config and copied capabilities are removed', () => fixture(async ({ db, databasePath, outputRoot }) => {
  const token = 'synthetic-capability-never-a-real-credential';
  const page = (await db.query("INSERT INTO pages (slug,type,title,compiled_truth,frontmatter) VALUES ('../../outside','note','Saved title',$1,$2::jsonb) RETURNING id", [`Retained preference ${token}`, JSON.stringify({ colour: 'blue', apiKey: 'MUST_NOT_EXPORT' })])).rows[0];
  await db.query("INSERT INTO page_versions (page_id,compiled_truth,frontmatter) VALUES ($1,'Earlier saved preference','{}'::jsonb)", [page.id]);
  await db.query("UPDATE sources SET config = '{\"api_key\":\"MUST_NOT_EXPORT\"}'::jsonb");
  await db.query("INSERT INTO access_tokens (name,token_hash,scopes) VALUES ('private-secret','MUST_NOT_EXPORT',ARRAY['read'])");
  await db.close();
  const result = await exportGbrain({ databasePath, outputRoot, knownTokens: [token] });
  const pages = await rows(outputRoot, 'pages');
  assert.equal(pages[0].id, page.id);
  assert.match(pages[0].compiled_truth, /\[REDACTED MANAGED CREDENTIAL\]/);
  assert.deepEqual(pages[0].frontmatter, { colour: 'blue' });
  assert.equal((await rows(outputRoot, 'sources'))[0].config, undefined);
  await assert.rejects(readFile(join(outputRoot, 'tables', 'access_tokens.jsonl')), { code: 'ENOENT' });
  assert.equal(result.tables.access_tokens.rows, 1);
  assert.equal((await rows(outputRoot, 'page_versions'))[0].compiled_truth, 'Earlier saved preference');
  const readable = await readFile(join(outputRoot, result.pages[0].file), 'utf8');
  assert.match(readable, /Saved title/);
  assert.match(readable, /Retained preference/);
  assert.ok(!readable.includes(token));
}));

test('unknown nonempty tables and new populated columns cannot silently disappear from a complete export', async () => {
  for (const sql of ["CREATE TABLE unclassified (body text); INSERT INTO unclassified VALUES ('saved work')", "ALTER TABLE pages ADD COLUMN unseen text; INSERT INTO pages (slug,type,title,unseen) VALUES ('test','note','test','saved work')"]) {
    await fixture(async ({ db, databasePath, outputRoot }) => {
      await db.exec(sql); await db.close();
      await assert.rejects(exportGbrain({ databasePath, outputRoot }), /unclassified|uncovered|schema/i);
    });
  }
});

test('row and byte limits fail completeness instead of truncating retained memory', async () => {
  for (const limits of [{ maxRows: 1 }, { maxBytes: 16 }]) {
    await fixture(async ({ db, databasePath, outputRoot }) => {
      await db.query("INSERT INTO facts (entity_slug,fact,kind,source) VALUES ('test','first retained fact','preference','user'),('test','second retained fact','preference','user')");
      await db.close();
      await assert.rejects(exportGbrain({ databasePath, outputRoot, limits }), /limit/i);
    });
  }
});

test('unavailable file-storage bytes cannot be described as a complete memory export', () => fixture(async ({ db, databasePath, outputRoot }) => {
  await db.query("INSERT INTO files (filename,storage_path,size_bytes,content_hash) VALUES ('missing.pdf','outside/missing.pdf',5,'fixture-hash')");
  await db.close();
  await assert.rejects(exportGbrain({ databasePath, outputRoot }), /file.*storage|attachment|unavailable/i);
}));

test('export rotation revokes retained memory authorities without deleting customer facts', () => fixture(async ({ db, databasePath }) => {
  await db.query("INSERT INTO access_tokens (name,token_hash,scopes) VALUES ('old-local-token','fixture-token-hash',ARRAY['read','write'])");
  await db.query("INSERT INTO facts (entity_slug,fact,kind,source) VALUES ('preferences','Keep the blue suitcase','preference','user')");
  await db.close();
  const nativeRoot = join(databasePath, '..', 'native');
  await mkdir(join(nativeRoot, 'gbrain/.gbrain'), { recursive: true });
  await cp(databasePath, join(nativeRoot, 'gbrain/.gbrain/brain.pglite'), { recursive: true });
  const result = await revokeNativeAuthorities({ nativeRoot });
  assert.equal(result.memory, 'revoked');
  const after = await PGlite.create({ dataDir: join(nativeRoot, 'gbrain/.gbrain/brain.pglite'), extensions: { vector, pg_trgm } });
  try {
    assert.equal((await after.query('SELECT count(*)::int AS n FROM access_tokens WHERE revoked_at IS NULL')).rows[0].n, 0);
    assert.equal((await after.query("SELECT fact FROM facts WHERE entity_slug='preferences'")).rows[0].fact, 'Keep the blue suitcase');
  } finally { await after.close(); }
}));
