import { DatabaseSync } from 'node:sqlite';
import { readFile, mkdir, open, lstat } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';
import { sanitizeRecord } from './gbrain.mjs';

const coverage = JSON.parse(await readFile(new URL('./native-coverage.json', import.meta.url), 'utf8'));
const identifier = (name) => {
  if (!/^[a-z][a-z0-9_]{0,100}$/.test(name)) throw new Error('Uncovered native database identifier');
  return `"${name}"`;
};
async function checkedPath(path, file) {
  for (let part = resolve(path); part !== '/'; part = dirname(part)) {
    const info = await lstat(part);
    if (info.isSymbolicLink()) throw new Error('Symbolic link in native export path');
    if (part === resolve(path) && file && (!info.isFile() || info.nlink !== 1)) throw new Error('Native database must be a regular file without hard links');
  }
}

export async function exportNativeDatabase({ databasePath, outputRoot, kind, knownTokens = [], limits = {} }) {
  const policies = coverage.databases[kind]?.tables;
  if (!policies) throw new Error('Uncovered native database kind');
  const bounds = { maxRows: 100000, maxBytes: 256 * 1024 * 1024, maxArchiveBytes: 16 * 1024 * 1024, ...limits };
  if (Object.values(bounds).some((v) => !Number.isSafeInteger(v) || v < 1)) throw new Error('Invalid native export limit');
  if (!Array.isArray(knownTokens) || knownTokens.length > 32 || knownTokens.some((v) => typeof v !== 'string' || v.length < 8 || v.length > 4096)) throw new Error('Invalid managed credential list');
  await checkedPath(databasePath, true); await checkedPath(outputRoot, false);
  const db = new DatabaseSync(databasePath, { readOnly: true, allowExtension: false });
  const result = { openclawVersion: coverage.openclawVersion, restorableRuntime: false, tables: {}, rows: 0, bytes: 0 };
  let transcript;
  async function write(handle, text) {
    const bytes = Buffer.from(text);
    if (result.bytes + bytes.length > bounds.maxBytes) throw new Error('Native export byte limit exceeded');
    for (let offset = 0; offset < bytes.length;) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
      if (!bytesWritten) throw new Error('Native export write failed');
      offset += bytesWritten;
    }
    result.bytes += bytes.length;
  }
  // A failure names the pinned table and column, never the value.
  function parseJson(text, where) {
    if (Buffer.byteLength(text) > bounds.maxArchiveBytes) throw new Error(`Native JSON size limit exceeded: ${where}`);
    try { return JSON.parse(text); } catch { throw new Error(`Required native JSON is corrupt: ${where}`); }
  }
  function project(raw, table) {
    const row = { ...raw };
    for (const [name, value] of Object.entries(row)) {
      if (value === null) continue;
      if (name.endsWith('_json') && typeof value === 'string') row[name] = parseJson(value, `${table}.${name}`);
      // Only a conversation archive is unpacked into its events. Every other blob, a skill upload's zip among them, stays
      // its exact bytes (base64, in sanitizeRecord) beside the row's own size and sha256 columns.
      if (table === 'session_transcript_archives' && name === 'archive_blob' && value instanceof Uint8Array) {
        let bytes = Buffer.from(value);
        // The row's encoding column says how it was stored: the assistant writes zstd, or identity where its Node has no
        // zstd. A row without that column falls back to the gzip header. Any other encoding refuses, named if it is a name.
        const encoding = raw.encoding ?? (bytes[0] === 0x1f && bytes[1] === 0x8b ? 'gzip' : 'identity');
        const decode = { gzip: gunzipSync, zstd: zstdDecompressSync }[encoding];
        if (!decode && encoding !== 'identity') throw new Error(`Unsupported native archive encoding: ${typeof encoding === 'string' && /^[a-z0-9-]{1,20}$/.test(encoding) ? encoding : '<unnamed>'}`);
        if (decode) {
          try { bytes = decode(bytes, { maxOutputLength: bounds.maxArchiveBytes }); }
          catch { throw new Error(`Native transcript archive is corrupt or over its limit: ${table}.${name}`); }
        }
        if (bytes.length > bounds.maxArchiveBytes) throw new Error(`Native archive size limit exceeded: ${table}.${name}`);
        row[name] = bytes.toString('utf8').split('\n').filter((line) => line.trim()).map((line) => parseJson(line, `${table}.${name}`));
      }
    }
    return sanitizeRecord(row, knownTokens);
  }
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN;');
    const tables = db.prepare("SELECT name,type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    // The assistant makes some pinned tables after it starts (its profiles, a new agent's memory index): one that does not
    // exist yet holds nothing. Every table that does exist is still pinned or empty, and views still refuse (below).
    for (const name of Object.keys(policies)) if (!tables.some((t) => t.name === name)) result.tables[name] = { disposition: 'absent', rows: 0 };
    await mkdir(join(outputRoot, 'tables'), { mode: 0o700 });
    transcript = await open(join(outputRoot, 'transcripts.md'), 'wx', 0o600);
    await write(transcript, '# Saved native conversations\n\nThis is a readable data export. It does not restore or run tasks.\n');
    for (const { name, type } of tables) {
      const table = identifier(name), policy = policies[name];
      if (type !== 'table') throw new Error(`Uncovered native view: ${name}`);
      const count = db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
      if (!Number.isSafeInteger(count)) throw new Error('Native export row limit exceeded');
      if (!policy) {
        if (count) throw new Error(`Uncovered populated native table: ${name}`);
        result.tables[name] = { disposition: 'empty unknown table', rows: 0 }; continue;
      }
      if (policy.disposition === 'exclude') {
        result.tables[name] = { disposition: 'excluded', reason: policy.reason, rows: count }; continue;
      }
      const columns = db.prepare(`PRAGMA table_info(${table})`).all();
      if (JSON.stringify(columns.map((c) => ({ name: c.name, type: c.type }))) !== JSON.stringify(policy.columns)) throw new Error(`Uncovered native schema: ${name}`);
      if (result.rows + count > bounds.maxRows) throw new Error('Native export row limit exceeded');
      const keys = columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => identifier(c.name));
      const order = keys.length ? keys.join(',') : 'rowid';
      const select = db.prepare(`SELECT * FROM ${table} ORDER BY ${order} LIMIT ? OFFSET ?`);
      const handle = await open(join(outputRoot, 'tables', `${name}.jsonl`), 'wx', 0o600);
      let written = 0;
      try {
        for (let offset = 0; offset < count; offset += 32) {
          for (const raw of select.all(32, offset)) {
            const row = project(raw, name);
            await write(handle, JSON.stringify(row) + '\n'); written++;
            if (name === 'transcript_events') await write(transcript, `\n## Session ${row.session_id}, event ${row.seq}\n\n${JSON.stringify(row.event_json, null, 2)}\n`);
            if (name === 'session_transcript_archives') await write(transcript, `\n## Archived session ${row.session_id}\n\n${JSON.stringify(row.archive_blob, null, 2)}\n`);
          }
        }
        if (written !== count) throw new Error(`Incomplete native projection: ${name}`);
        await handle.sync();
      } finally { await handle.close(); }
      result.rows += written; result.tables[name] = { disposition: 'exported', rows: written };
    }
    await transcript.sync(); db.exec('ROLLBACK');
    return result;
  } finally { await transcript?.close(); db.close(); }
}
