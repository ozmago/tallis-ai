import { lstat, readdir, mkdir, open } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { copyRegularTree } from './files.mjs';
import { exportGbrain } from './gbrain.mjs';
import { exportNativeDatabase } from './native-sqlite.mjs';

const runtimeDirectories = ['credentials', 'identity', 'devices', 'browser', 'plugin-skills', 'tmp', '.cache'];
const databaseSuffixes = ['', '-wal', '-shm', '.generation-lock.sqlite', '.generation-writer.sqlite', '.reindex-lock.sqlite'];
async function info(path) {
  try { return await lstat(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function directories(path) {
  const stat = await info(path);
  if (!stat) return [];
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unavailable native directory');
  return readdir(path);
}

// Static paths only. These exclusions are also used when making the private,
// quiesced copy, so managed plugin links are never followed by the root helper.
export async function nativeExportExclusions(sourceRoot, { includeDatabases = false } = {}) {
  const result = runtimeDirectories.map((path) => ({ path, reason: 'credentials or installed runtime state' }));
  for (const name of await directories(sourceRoot)) if (/^openclaw\.json(?:\.|$)/.test(name)) result.push({ path: name, reason: 'runtime configuration' });
  for (const path of ['config-journal-fingerprint.key', 'gbrain.token', 'gbrain/.gbrain/config.json', 'gbrain/.gbrain/.locks', 'gbrain/.gbrain/integrations', 'gbrain/.gbrain/last-update-check']) {
    result.push({ path, reason: 'credentials or runtime configuration' });
  }
  result.push({ path: 'gbrain/.gbrain/brain.pglite/.gbrain-resolve.sock', reason: 'runtime resolver socket', kind: 'socket' });
  if (includeDatabases) return result;
  result.push({ path: 'gbrain/.gbrain/brain.pglite', reason: 'memory database exported as logical records' });
  const paths = ['state/openclaw.sqlite'];
  for (const id of await directories(join(sourceRoot, 'agents'))) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) throw new Error('Uncovered native agent directory');
    paths.push(`agents/${id}/agent/openclaw-agent.sqlite`);
  }
  for (const path of paths) for (const suffix of databaseSuffixes) result.push({ path: path + suffix, reason: 'native database exported as logical records or derived lock' });
  return result;
}

async function checkedDatabase(sourceRoot, path, basename) {
  const parent = join(sourceRoot, path);
  const entries = await directories(parent);
  if (!entries.length) return null;
  if (!entries.includes(basename)) throw new Error('Missing required native database');
  for (const name of entries) if (name.includes('.sqlite') && !databaseSuffixes.some((suffix) => name === basename + suffix)) throw new Error('Uncovered native database');
  return join(parent, basename);
}

// Runs only in the unprivileged worker against the private stopped copy. A
// manifest is published last, after every required store has been projected.
export async function projectNativeData({ sourceRoot, outputRoot, knownTokens = [], limits = {} }) {
  const bounds = { maxBytes: 1024 * 1024 * 1024, maxRows: 100000, ...limits };
  if (Object.values(bounds).some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error('Invalid projection limit');
  const src = resolve(sourceRoot), dst = resolve(outputRoot);
  if (src === dst || dst.startsWith(src + sep) || src.startsWith(dst + sep) || (await readdir(outputRoot)).length) throw new Error('Projection needs a separate empty output');
  const manifest = { format: 1, complete: false, restorableRuntime: false, native: { global: null, agents: {} }, memory: null, files: null };
  let bytes = 0, rows = 0;
  const remaining = () => {
    if (bytes >= bounds.maxBytes || rows >= bounds.maxRows) throw new Error('Native projection limit exceeded');
    return { maxBytes: bounds.maxBytes - bytes, maxRows: bounds.maxRows - rows };
  };
  const include = (value) => { bytes += value.bytes; rows += value.rows ?? 0; return value; };
  const globalPath = await checkedDatabase(sourceRoot, 'state', 'openclaw.sqlite');
  const agentPaths = [];
  for (const id of await directories(join(sourceRoot, 'agents'))) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) throw new Error('Uncovered native agent directory');
    const path = await checkedDatabase(sourceRoot, `agents/${id}/agent`, 'openclaw-agent.sqlite');
    if (path) agentPaths.push({ id, path });
  }
  const brainDirectory = join(sourceRoot, 'gbrain/.gbrain');
  const brainEntries = await directories(brainDirectory);
  const brainPath = join(brainDirectory, 'brain.pglite');
  if (brainEntries.length && !(await info(brainPath))) throw new Error('Required GBrain database is unavailable');
  await mkdir(join(outputRoot, 'files'), { mode: 0o700 });
  manifest.files = include(await copyRegularTree({ source: sourceRoot, destination: join(outputRoot, 'files'), knownTokens,
    excludeCredentials: true, excludePaths: await nativeExportExclusions(sourceRoot), limits: { maxBytes: bounds.maxBytes } }));
  if (globalPath || agentPaths.length) await mkdir(join(outputRoot, 'native'), { mode: 0o700 });
  if (globalPath) {
    const output = join(outputRoot, 'native/global'); await mkdir(output, { mode: 0o700 });
    manifest.native.global = include(await exportNativeDatabase({ databasePath: globalPath, outputRoot: output, kind: 'global', knownTokens, limits: remaining() }));
  }
  for (const { id, path } of agentPaths) {
    const output = join(outputRoot, 'native', `agent-${id}`); await mkdir(output, { mode: 0o700 });
    manifest.native.agents[id] = include(await exportNativeDatabase({ databasePath: path, outputRoot: output, kind: 'agent', knownTokens, limits: remaining() }));
  }
  if (await info(brainPath)) {
    const output = join(outputRoot, 'memory'); await mkdir(output, { mode: 0o700 });
    manifest.memory = include(await exportGbrain({ databasePath: brainPath, outputRoot: output, knownTokens, limits: remaining() }));
  }
  manifest.complete = true;
  manifest.counts = { rows, files: manifest.files.files, contentBytes: bytes };
  const documents = [
    ['README.md', '# Your native assistant data\n\nWorkspace files, retained conversations, schedules and memory records are included with their coverage in manifest.json. Missing unused stores are null. Credentials, runtime configuration, installed tools and derived caches are excluded. This is a data export, not a bootable backup; importing records does not run schedules.\n'],
    ['manifest.json', JSON.stringify(manifest, null, 2) + '\n'],
  ];
  for (const [name, text] of documents) {
    bytes += Buffer.byteLength(text);
    if (bytes > bounds.maxBytes) throw new Error('Native projection byte limit exceeded');
    const file = await open(join(outputRoot, name), 'wx', 0o600);
    try { await file.writeFile(text); await file.sync(); } finally { await file.close(); }
  }
  return { manifest, bytes, rows };
}
