import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';

const nativeCoverage = JSON.parse(await readFile(new URL('./native-coverage.json', import.meta.url), 'utf8'));
const memoryCoverage = JSON.parse(await readFile(new URL('./coverage.json', import.meta.url), 'utf8'));
const gatewayTables = ['device_auth_tokens', 'device_bootstrap_tokens', 'gateway_origin_device_tokens',
  'device_pairing_join_codes', 'device_pair_setup_completions', 'device_pairing_pending', 'device_pairing_paired'];
const memoryTables = ['access_tokens', 'oauth_clients', 'oauth_codes', 'oauth_tokens'];
async function present(path, directory = false) {
  let stat;
  try { stat = await lstat(path); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) throw new Error('Invalid native authority store');
  for (let part = resolve(path); part !== '/'; part = dirname(part)) if ((await lstat(part)).isSymbolicLink()) throw new Error('Linked native authority store');
  return true;
}

// Never called as root. Native processes must already be stopped, and their
// original fixed store is opened with the pinned engines, never a configured URL.
export async function revokeNativeAuthorities({ nativeRoot }) {
  if (process.getuid() === 0) throw new Error('Native authority revocation must be unprivileged');
  const result = { gateway: 'unused', memory: 'unused' };
  const gatewayPath = join(nativeRoot, 'state/openclaw.sqlite');
  if (await present(gatewayPath)) {
    const db = new DatabaseSync(gatewayPath, { allowExtension: false });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;');
      for (const table of gatewayTables) {
        const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map(({ name, type }) => ({ name, type }));
        if (JSON.stringify(columns) !== JSON.stringify(nativeCoverage.databases.global.tables[table].columns)) throw new Error('Uncovered gateway authority schema');
        db.exec(`DELETE FROM "${table}";`);
      }
      db.exec('COMMIT'); result.gateway = 'revoked';
    } finally { db.close(); }
  }
  const memoryPath = join(nativeRoot, 'gbrain/.gbrain/brain.pglite');
  if (await present(memoryPath, true)) {
    const db = await PGlite.create({ dataDir: memoryPath, extensions: { vector, pg_trgm } });
    try {
      await db.exec("BEGIN; SET LOCAL statement_timeout = '10s';");
      for (const table of memoryTables) {
        const columns = (await db.query("SELECT column_name AS name,udt_name AS type FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [table])).rows;
        if (JSON.stringify(columns) !== JSON.stringify(memoryCoverage.tables[table].columns)) throw new Error('Uncovered memory authority schema');
      }
      await db.exec('UPDATE public.access_tokens SET revoked_at = now() WHERE revoked_at IS NULL; DELETE FROM public.oauth_tokens; DELETE FROM public.oauth_codes; UPDATE public.oauth_clients SET deleted_at = now() WHERE deleted_at IS NULL; COMMIT;');
      result.memory = 'revoked';
    } finally { await db.close(); }
  }
  const token = join(nativeRoot, 'gbrain.token');
  if (await present(token)) await unlink(token);
  return result;
}
