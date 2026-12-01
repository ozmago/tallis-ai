import { spawn, execFileSync } from 'node:child_process';
import { open, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

// One HTTP GBrain owns PGLite for all of this tenant's chat sessions. Starting
// one stdio GBrain per OpenClaw session would collide on PGLite's writer lock.
export async function supervise({ memory, gateway, ready, onStart = () => {}, quiet = false }) {
  const children = [];
  const readiness = new AbortController();
  let stopped = false;
  let signalStop;
  const stopping = new Promise((resolve) => { signalStop = resolve; });
  const stop = () => { stopped = true; readiness.abort(); signalStop(); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const start = ([command, ...args]) => {
    const child = spawn(command, args, { detached: true, stdio: quiet ? 'ignore' : 'inherit' });
    const done = new Promise((resolve) => {
      child.once('error', resolve);
      child.once('exit', resolve);
    });
    children.push({ child, done });
    onStart(child);
    return done;
  };
  try {
    const memoryDone = start(memory);
    await Promise.race([
      ready(readiness.signal), stopping,
      memoryDone.then(() => { throw new Error('Memory service exited before readiness'); }),
    ]);
    if (stopped) return 0;
    const gatewayDone = start(gateway);
    await Promise.race([memoryDone, gatewayDone, stopping]);
    return stopped ? 0 : 1;
  } catch {
    if (!quiet) console.error('OpenClaw runtime failed to start; inspect service diagnostics.');
    return 1;
  } finally {
    readiness.abort();
    const kill = (signal) => {
      for (const { child } of children) {
        if (!child.pid) continue;
        try { process.kill(-child.pid, signal); } catch (e) { if (e.code !== 'ESRCH') throw e; }
      }
    };
    kill('SIGTERM');
    let timer;
    await Promise.race([
      Promise.all(children.map(({ done }) => done)),
      new Promise((resolve) => { timer = setTimeout(resolve, 5000); }),
    ]);
    clearTimeout(timer);
    kill('SIGKILL');
    await Promise.all(children.map(({ done }) => done));
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
}

async function memoryToken(root, wrapper) {
  const path = join(root, 'gbrain.token');
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { return (await file.readFile('utf8')).trim(); } finally { await file.close(); }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  // CLI prints the generated credential. Capture it locally, never into logs.
  let output;
  try {
    output = execFileSync(wrapper, ['auth', 'create', 'openclaw-local', '--scopes', 'read,write'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000,
    });
  } catch { throw new Error('Could not create private memory credential'); }
  const token = output.split(/\s+/).find((word) => /^gbrain_[A-Za-z0-9_-]+$/.test(word));
  if (!token) throw new Error('Memory credential response was invalid');
  await writeFile(path, `${token}\n`, { flag: 'wx', mode: 0o600 });
  return token;
}

// The launcher starts the gateway only after its local memory service responds.
export async function waitForMemoryService(signal, { fetchImpl = fetch, timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !signal.aborted) {
    try {
      const response = await fetchImpl('http://127.0.0.1:18790/health', { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) });
      if (response.ok) return;
    } catch { /* Startup is still in progress. */ }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Memory service did not become ready');
}

async function main() {
  const root = process.env.TALLIS_OPENCLAW_ROOT;
  if (!root) throw new Error('TALLIS_OPENCLAW_ROOT required');
  const wrapper = '/opt/tallis/cell/openclaw/gbrain.sh';
  process.env.TALLIS_OPENCLAW_GBRAIN_TOKEN = await memoryToken(root, wrapper);
  if (!process.env.TALLIS_OPENCLAW_GBRAIN_TOKEN) throw new Error('Empty memory credential');
  return supervise({
    memory: [wrapper, 'serve', '--http', '--bind', '127.0.0.1', '--port', '18790', '--surface', 'starter', '--suppress-bootstrap-token'],
    gateway: ['/opt/tallis-openclaw/node_modules/.bin/openclaw', 'gateway', 'run', '--bind', 'loopback', '--port', '18789'],
    ready: waitForMemoryService,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => { process.exitCode = code; }).catch(() => {
    console.error('OpenClaw runtime initialization failed; no credentials were logged.');
    process.exitCode = 1;
  });
}
