import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { mkdir, readFile, open, writeFile, lstat } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';

const coverage = JSON.parse(await readFile(new URL('./coverage.json', import.meta.url), 'utf8'));
const SECRET_FIELD = /^(?:api[_-]?key|password|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key|authorization|cookie|cookies|credential|credentials|auth|authProfiles|token)$/i;
const REPLACEMENT = '[REDACTED MANAGED CREDENTIAL]';
const identifier = (value) => {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(value)) throw new Error('Unclassified database identifier');
  return `"${value}"`;
};

export function sanitizeRecord(value, knownTokens = [], depth = 0) {
  if (depth > 64) throw new Error('Export structure depth limit exceeded');
  if (typeof value === 'string') {
    for (const token of knownTokens) value = value.split(token).join(REPLACEMENT);
    return value;
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Uint8Array) return { encoding: 'base64', data: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return value.map((item) => sanitizeRecord(item, knownTokens, depth + 1));
  if (value && typeof value === 'object') {
    const output = Object.create(null);
    for (const [key, item] of Object.entries(value)) if (!SECRET_FIELD.test(key)) output[key] = sanitizeRecord(item, knownTokens, depth + 1);
    return output;
  }
  return value;
}

async function noSymlinks(path) {
  for (let part = resolve(path); part !== '/'; part = dirname(part)) {
    const info = await lstat(part);
    if (info.isSymbolicLink()) throw new Error('Refusing symbolic link in database export');
  }
}

// Called ONLY by the unprivileged worker, against its stopped, private copy.
// Never loads GBrain config, remote URLs, hooks, or customer-selected modules.
export async function exportGbrain({ databasePath, outputRoot, knownTokens = [], limits = {} }) {
  const bounds = { maxRows: 100000, maxBytes: 256 * 1024 * 1024, ...limits };
  if (Object.values(bounds).some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error('Invalid database export limit');
  if (!Array.isArray(knownTokens) || knownTokens.length > 32 || knownTokens.some((v) => typeof v !== 'string' || v.length < 8 || v.length > 4096)) throw new Error('Invalid managed credential list');
  await noSymlinks(databasePath); await noSymlinks(outputRoot);
  const result = { gbrainVersion: coverage.gbrainVersion, tables: {}, pages: [], rows: 0, bytes: 0 };
  await mkdir(join(outputRoot, 'tables'), { mode: 0o700 });
  await mkdir(join(outputRoot, 'pages'), { mode: 0o700 });
  const db = await PGlite.create({ dataDir: databasePath, extensions: { vector, pg_trgm } });
  try {
    await db.exec("BEGIN READ ONLY; SET LOCAL statement_timeout = '10s'; SET LOCAL lock_timeout = '2s'; SET LOCAL TIME ZONE 'UTC';");
    const schema = (await db.query("SELECT c.table_name,c.column_name,c.udt_name,t.table_type FROM information_schema.columns c JOIN information_schema.tables t ON c.table_schema=t.table_schema AND c.table_name=t.table_name WHERE c.table_schema='public' ORDER BY c.table_name,c.ordinal_position")).rows;
    const tables = new Map();
    for (const row of schema) {
      if (!tables.has(row.table_name)) tables.set(row.table_name, []);
      tables.get(row.table_name).push(row);
    }
    for (const name of Object.keys(coverage.tables)) if (!tables.has(name)) throw new Error(`Incomplete GBrain schema: ${name}`);
    for (const [name, columns] of tables) {
      const table = identifier(name), policy = coverage.tables[name];
      const count = Number((await db.query(`SELECT count(*) AS n FROM public.${table}`)).rows[0].n);
      if (!Number.isSafeInteger(count)) throw new Error('Database row limit exceeded');
      if (!policy) {
        if (count) throw new Error(`Unclassified nonempty GBrain table: ${name}`);
        result.tables[name] = { disposition: 'empty unknown table', rows: 0 }; continue;
      }
      if (policy.disposition === 'exclude') {
        result.tables[name] = { disposition: 'excluded', reason: policy.reason, rows: count }; continue;
      }
      if (columns.some((c) => c.table_type !== 'BASE TABLE') || JSON.stringify(columns.map((c) => ({ name: c.column_name, type: c.udt_name }))) !== JSON.stringify(policy.columns)) throw new Error(`Uncovered GBrain schema: ${name}`);
      if (name === 'files' && count) throw new Error('GBrain file-storage attachments are unavailable to the fixed local exporter');
      if (result.rows + count > bounds.maxRows) throw new Error('Database row limit exceeded');
      const names = policy.columns.map((c) => c.name).filter((c) => !Object.hasOwn(policy.omitColumns, c));
      const handle = await open(join(outputRoot, 'tables', `${name}.jsonl`), 'wx', 0o600);
      let written = 0;
      async function write(bytes) {
        if (result.bytes + bytes.length > bounds.maxBytes) throw new Error('Database byte limit exceeded');
        for (let offset = 0; offset < bytes.length;) {
          const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
          if (!bytesWritten) throw new Error('Database export write failed');
          offset += bytesWritten;
        }
        result.bytes += bytes.length;
      }
      try {
        for (let offset = 0; offset < count; offset += 32) {
          const batch = (await db.query(`SELECT ${names.map(identifier).join(',')} FROM public.${table} ORDER BY ctid LIMIT $1 OFFSET $2`, [32, offset])).rows;
          for (const raw of batch) {
            const row = sanitizeRecord(raw, knownTokens);
            await write(Buffer.from(JSON.stringify(row) + '\n')); written++;
            if (name === 'pages') {
              const filename = `pages/${createHash('sha256').update(JSON.stringify([row.source_id, row.id])).digest('hex')}.md`;
              const text = `# ${row.title}\n\n${row.compiled_truth || ''}\n\n${row.timeline || ''}\n`;
              const bytes = Buffer.from(text);
              if (result.bytes + bytes.length > bounds.maxBytes) throw new Error('Database byte limit exceeded');
              await writeFile(join(outputRoot, filename), bytes, { flag: 'wx', mode: 0o600 });
              result.bytes += bytes.length; result.pages.push({ source: row.source_id, slug: row.slug, file: filename });
            }
          }
        }
        if (written !== count) throw new Error(`Incomplete database projection: ${name}`);
        await handle.sync();
      } finally { await handle.close(); }
      result.tables[name] = { disposition: 'exported', rows: written, omittedColumns: policy.omitColumns };
      result.rows += written;
    }
    await db.exec('ROLLBACK');
    return result;
  } finally { await db.close(); }
}
