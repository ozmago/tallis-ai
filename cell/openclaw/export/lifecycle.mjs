import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readdir, open, rm, rmdir, rename, statfs } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { NATIVE_PATHS as paths, ARTIFACT_TTL_MS, NativeJournal, checkedDirectory, readBounded, atomicJson, validNativeRequest } from './journal.mjs';
import { copyRegularTree } from './files.mjs';
import { nativeExportExclusions } from './projection.mjs';
import { emptyNativeTree, ownPrivateTree, inventoryArtifact } from './maintenance-files.mjs';
import { stopNativeUser, stageNativeRuntime } from '../../server/openclaw-start.mjs';
import { OPENCLAW_GATEWAY_TOKEN_PATH } from '../../server/runtime.mjs';
import { executeNativeMaintenance, noteFailure, clearFailure } from './controller.mjs';

const exec = promisify(execFile);
const supervisorArgs = ['--configuration', '/etc/supervisor/supervisord.conf'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cli = fileURLToPath(new URL('./maintenance.mjs', import.meta.url));
const tokenFields = new Set(['TALLIS_OPENCLAW_GATEWAY_TOKEN', 'TALLIS_OPENCLAW_MODEL_TOKEN', 'TALLIS_OPENCLAW_GBRAIN_TOKEN', 'TALLIS_OPENCLAW_SEARCH_TOKEN']);
async function supervisor(command, program, { optional = false, timeout = 30000 } = {}) {
  if (!['start', 'stop', 'restart', 'status'].includes(command) || !['openclaw', 'key-proxy'].includes(program)) throw new Error('Invalid lifecycle operation');
  try { return (await exec('/usr/bin/supervisorctl', [...supervisorArgs, command, program], { timeout, maxBuffer: 65536 })).stdout; }
  catch (error) { if (optional) return String(error.stdout ?? ''); throw new Error(`Native lifecycle control did not complete (${command} ${program})`); }
}
async function portOpen(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(1000, () => done(true)); socket.once('connect', () => done(true)); socket.once('error', () => done(false));
  });
}
// A grown cell's gateway, memory server and browser can take longer to stop than a fresh one (vmtest confirmed no stop
// within the old 30 s): wait for supervisor's own verdict, up to 2 minutes, and name the state it last showed.
async function stop({ waitMs = 120000 } = {}) {
  const end = Date.now() + waitMs;
  await supervisor('stop', 'openclaw', { optional: true, timeout: 90000 });
  for (let state; ;) {
    state = /^openclaw\s+([A-Z]+)/m.exec(await supervisor('status', 'openclaw', { optional: true }))?.[1] ?? 'unknown';
    if (['STOPPED', 'EXITED', 'FATAL'].includes(state)) break;
    if (Date.now() >= end) throw new Error(`Native supervisor did not confirm a stop (state ${state} after ${Math.round(waitMs / 1000)} s)`);
    await sleep(1000);
  }
  await stopNativeUser();
  if (await portOpen(18789) || await portOpen(18790)) throw new Error('Native service ports remain open');
}
async function token(path, uid) {
  const value = await readBounded(path, { uid, json: false, maxBytes: 4096, optional: true });
  if (value === null) return null;
  const clean = value.trim();
  if (clean.length < 8 || clean.length > 4096) throw new Error('Invalid managed credential');
  return clean;
}
async function knownCapabilities() {
  const found = new Set();
  for (const path of [OPENCLAW_GATEWAY_TOKEN_PATH, '/run/tallis-keys/token', '/run/tallis-keys/search-token']) {
    const value = await token(path); if (value) found.add(value);
  }
  // The native uid controls this name: a directory, FIFO or bad value there means "no token", never a failure
  // (revocation below still removes whatever authority it had).
  try { const value = await token(join(paths.source, 'gbrain.token')); if (value) found.add(value); } catch { /* not a managed token */ }
  // Search-token staging is owned by the key-proxy lane. Read only these four
  // managed names from this cell's dedicated native uid, never arbitrary env.
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const status = await open(`/proc/${pid}/status`, 'r');
      let text; try { text = await status.readFile('utf8'); } finally { await status.close(); }
      if (!/^Uid:\s+10007\s+10007\s+10007\s+10007$/m.test(text)) continue;
      const handle = await open(`/proc/${pid}/environ`, 'r');
      try {
        const buffer = Buffer.alloc(131072), { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        for (const pair of buffer.subarray(0, bytesRead).toString('utf8').split('\0')) {
          const at = pair.indexOf('=');
          if (!tokenFields.has(pair.slice(0, at))) continue;
          const value = pair.slice(at + 1);
          if (value.length >= 8 && value.length <= 4096) found.add(value);
        }
      } finally { await handle.close(); }
    } catch { /* A process may exit; the fixed credentials and revocation still apply. */ }
  }
  if (found.size > 32) throw new Error('Too many managed capabilities');
  return [...found];
}
async function active() {
  if (await readBounded('/data/login/account-closed.json', { uid: 10001, optional: true })) throw new Error('The account is closed');
  const marker = await readBounded('/data/login/delete-all.json', { uid: 10001, optional: true });
  if (marker && marker.state !== 'done') throw new Error('The account is deleting data');
}
async function workDirectory(nonce) {
  await checkedDirectory(paths.work, { gid: 10007, mode: 0o710 });
  const work = join(paths.work, nonce);
  await checkedDirectory(work, { gid: 10007, mode: 0o710 });
  for (const name of ['source', 'output']) {
    const path = join(work, name); await mkdir(path, { mode: 0o700 });
    const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await handle.chown(10007, 10007); } finally { await handle.close(); }
  }
  return work;
}
async function worker(operation, nonce) {
  const result = await exec('/usr/bin/setpriv', ['--reuid=10007', '--regid=10007', '--clear-groups', '--no-new-privs', '--bounding-set=-all', '--pdeathsig=SIGKILL',
    '/usr/bin/prlimit', '--cpu=120:125', '--fsize=2147483648', '--nofile=256', '--', '/usr/local/bin/node', '--max-old-space-size=512',
    '/opt/tallis/cell/openclaw/export/worker.mjs', operation, nonce], {
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C.UTF-8' }, cwd: '/', timeout: 150000, killSignal: 'SIGKILL', maxBuffer: 65536,
  }).catch((error) => {
    // The worker's own one-line reason (names only); the helper's failureReason cleans it once more when it prints.
    const said = /^Native data worker did not complete: (.{1,240})$/m.exec(String(error.stderr ?? ''))?.[1];
    throw new Error(`Unprivileged native worker did not complete (${operation}: ${error.killed ? `killed by ${error.signal}` : `exit ${error.code}`})${said ? `: ${said}` : ''}`);
  });
  const receipt = JSON.parse(result.stdout);
  if (receipt?.completed !== true) throw new Error('Native worker receipt is missing');
  await stopNativeUser();
  return receipt;
}
async function discard() {
  for (const path of [paths.work, paths.artifacts]) {
    try { await emptyNativeTree(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
// The native uid owns the staging folder: anything it left there (a FIFO where the gateway token goes would block root's
// open forever under the lock) is removed before root stages fresh files.
async function restage() {
  try { await emptyNativeTree(paths.staging); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  stageNativeRuntime();
}
async function resume() {
  await active();
  await restage();
  await supervisor('start', 'openclaw');
}
function reapLater(nonce, expiresAt) {
  const child = spawn('/usr/local/bin/node', [fileURLToPath(new URL('./reaper.mjs', import.meta.url)), nonce, String(expiresAt)], {
    detached: true, stdio: 'ignore', env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, cwd: '/',
  });
  child.unref();
}
async function createActions(request) {
  // A wipe redacts nothing: it never reads tokens the native uid could make unreadable to block a deletion.
  const knownTokens = request.operation === 'export' ? await knownCapabilities() : [];
  const oldModel = await token('/run/tallis-keys/token');
  const oldGateway = await token(OPENCLAW_GATEWAY_TOKEN_PATH);
  let work, inventory;
  async function rotateProxy() {
    await supervisor('restart', 'key-proxy');
    const until = Date.now() + 15000;
    for (;;) {
      const fresh = await token('/run/tallis-keys/token');
      if (fresh && fresh !== oldModel) break;
      if (Date.now() > until) throw new Error('Model capability did not rotate');
      await sleep(100);
    }
    if (oldModel) {
      const response = await fetch('http://127.0.0.1:9230/model/v1/models', { headers: { Authorization: `Bearer ${oldModel}` }, signal: AbortSignal.timeout(3000) });
      await response.body?.cancel();
      if (![401, 403].includes(response.status)) throw new Error('Old model capability was not refused');
    }
  }
  return {
    stop, discard, assertActive: active, resume,
    snapshot: async () => {
      work = await workDirectory(request.nonce);
      const disk = await statfs(paths.work);
      const maxBytes = Math.min(1024 * 1024 * 1024, Math.floor(disk.bavail * disk.bsize / 3));
      if (maxBytes < 16 * 1024 * 1024) throw new Error('Not enough free space for a complete export');
      await copyRegularTree({ source: paths.source, destination: join(work, 'source'), excludeCredentials: true,
        excludePaths: await nativeExportExclusions(paths.source, { includeDatabases: true }), limits: { maxFileBytes: 256 * 1024 * 1024, maxBytes } });
      await ownPrivateTree(join(work, 'source'), { uid: 10007, gid: 10007 });
      await atomicJson(join(work, 'tokens.json'), knownTokens, { uid: 0, gid: 10007, mode: 0o440 });
    },
    project: async () => { await worker('project', request.nonce); },
    rotate: async () => {
      const result = await worker('rotate', request.nonce);
      if (!['unused', 'revoked'].includes(result.memory) || !['unused', 'revoked'].includes(result.gateway)) throw new Error('Native authorities were not revoked');
      await rotateProxy();
      await restage();
      if (!await token(OPENCLAW_GATEWAY_TOKEN_PATH) || await token(OPENCLAW_GATEWAY_TOKEN_PATH) === oldGateway) throw new Error('Gateway capability did not rotate');
      if (await portOpen(18789) || await portOpen(18790)) throw new Error('Native writers resumed before publication');
    },
    publish: async () => {
      await checkedDirectory(paths.artifacts, { gid: 10001, mode: 0o750 });
      const pending = join(paths.artifacts, `.pending-${request.nonce}`), target = join(paths.artifacts, request.nonce);
      await mkdir(pending, { mode: 0o700 });
      await copyRegularTree({ source: join(work, 'output'), destination: pending, limits: { maxFileBytes: 1024 * 1024 * 1024 } });
      inventory = await inventoryArtifact(pending);
      await atomicJson(join(pending, 'artifact-index.json'), inventory);
      await ownPrivateTree(pending, { uid: 0, gid: 10001, fileMode: 0o440, directoryMode: 0o750 });
      await rename(pending, target);
      reapLater(request.nonce, Date.now() + ARTIFACT_TTL_MS);
      const directory = await open(paths.artifacts, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await directory.sync(); } finally { await directory.close(); }
      await emptyNativeTree(paths.work);
      return { sha256: inventory.sha256, bytes: inventory.bytes };
    },
    wipe: async () => {
      await emptyNativeTree(paths.source);
      await emptyNativeTree(paths.staging);
      await rotateProxy();
      await rm(OPENCLAW_GATEWAY_TOKEN_PATH, { force: true });
      const handle = await open(paths.source, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await handle.chown(10007, 10007); await handle.chmod(0o700); } finally { await handle.close(); }
    },
  };
}

export async function runFixedMaintenance(operation) {
  if (process.getuid() !== 0 || !['export', 'wipe'].includes(operation)) throw new Error('Only the fixed root helper may run maintenance');
  const request = await readBounded(join(paths.requestDir, `native-data-${operation}.json`), { uid: 10001, maxBytes: 2048 });
  if (!validNativeRequest(request) || request.operation !== operation) throw new Error('Invalid fixed native request');
  const journal = await NativeJournal.open();
  if (operation === 'wipe') {
    const marker = await readBounded('/data/login/delete-all.json', { uid: 10001, maxBytes: 4096 });
    const closed = !!await readBounded('/data/login/account-closed.json', { uid: 10001, optional: true });
    if (!['deleting', 'done'].includes(marker?.state) || marker.generation !== request.generation || marker.at !== request.at || closed !== request.close) throw new Error('Deletion generation does not match the confirmed transaction');
  }
  const state = await executeNativeMaintenance({ journal, request, actions: await createActions(request) });
  if (operation === 'wipe' && !request.close) {
    const marker = await readBounded('/data/login/delete-all.json', { uid: 10001, maxBytes: 4096 });
    if (marker?.state === 'done') {
      const status = await supervisor('status', 'openclaw', { optional: true });
      // Only a confirmed stop: restaging under a monitor that is starting would split its gateway token.
      if (/\b(STOPPED|EXITED|FATAL)\b/.test(status)) await resume();
    }
  }
  return state;
}

export async function expireArtifact(nonce) {
  if (process.getuid() !== 0 || !/^[a-f0-9]{32}$/.test(nonce ?? '')) throw new Error('Invalid artifact expiry');
  const path = join(paths.artifacts, nonce);
  try { await emptyNativeTree(path); await rmdir(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function lockedMain(operation, locked) {
  if (process.getuid() !== 0 || !['export', 'wipe'].includes(operation)) throw new Error('Only the fixed root helper may run maintenance');
  const config = await readBounded('/run/tallis/config.json', { uid: [0, 10001], maxBytes: 65536 });
  if (config.runtime !== 'openclaw') throw new Error('Native maintenance requires a native cell');
  const journal = await NativeJournal.open();
  if (!locked) {
    const result = await new Promise((resolve) => {
      // The locked run prints its own reason (stderr passes through); a held lock exits 75.
      const child = spawn('/usr/bin/flock', ['--exclusive', '--nonblock', '--conflict-exit-code', '75', join(paths.root, 'lock'), '/usr/local/bin/node', cli, operation, 'locked'], { stdio: ['ignore', 'ignore', 'inherit'] });
      child.once('error', () => resolve(-1)); child.once('exit', (code, signal) => resolve(signal ?? code ?? 1));
    });
    if (result === 75) throw new Error('Native maintenance is busy: another helper run holds the lock');
    if (result === -1) throw new Error('Native maintenance could not start its locked run');
    if (typeof result === 'string') throw new Error(`The locked maintenance run was killed by ${result}`);
    if (result !== 0) throw Object.assign(new Error('Native maintenance did not complete'), { reported: true });
    return;
  }
  try { await runFixedMaintenance(operation); }
  catch (error) { await noteFailure(journal, error).catch(() => {}); throw error; }
  await clearFailure(journal);
}
