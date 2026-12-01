import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { NATIVE_PATHS, ARTIFACT_TTL_MS, atomicJson, readBounded, validNativeRequest, validState } from './journal.mjs';

const execute = promisify(execFile), inFlight = new Set();
// The customer's words for a helper that did not finish; why goes to the cell's own log (logged, below), never to them.
const failure = (operation) => Object.assign(new Error(operation === 'wipe' ? 'Deleting did not complete. Try again or contact support.'
  : 'The download did not complete. Try again or contact support.'), { statusCode: 503 });

// Only the chat server calls this API. HTTP input supplies neither paths nor
// commands. The root helper independently checks this same fixed request shape.
export async function requestNativeMaintenance(operation, fields, {
  paths = NATIVE_PATHS, exec = execute, ownerUid = 0, timeoutMs = 240000,
  now = Date.now, sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)), log = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  const request = { operation, nonce: randomBytes(16).toString('hex'), ...fields };
  if (!validNativeRequest(request)) throw failure(operation);
  const lock = paths.requestDir;
  if (inFlight.has(lock)) throw Object.assign(new Error('Your data is already being saved or deleted. Try again when it finishes.'), { statusCode: 409 });
  inFlight.add(lock);
  const command = '/usr/bin/supervisorctl', args = ['--configuration', '/etc/supervisor/supervisord.conf'];
  const program = `native-data-${operation}`;
  // One line in the cell's own log: the helper's recorded reason for this request (names only), or what happened instead.
  const failed = (why) => { log(`native data ${operation} did not complete: ${String(why).replace(/\s+/g, ' ').slice(0, 300)}`); return failure(operation); };
  try {
    await atomicJson(join(paths.requestDir, `${program}.json`), request, { uid: process.getuid(), gid: process.getgid() });
    await exec(command, [...args, 'start', program], { encoding: 'utf8', timeout: 30000, maxBuffer: 8192 });
    const until = now() + timeoutMs;
    for (;;) {
      let line;
      try { line = (await exec(command, [...args, 'status', program], { encoding: 'utf8', timeout: 10000, maxBuffer: 8192 })).stdout; }
      catch (error) { line = error.stdout ?? ''; }
      if (/\b(EXITED|STOPPED|FATAL|BACKOFF|UNKNOWN)\b/.test(line)) {
        const state = await readBounded(join(paths.statusDir, 'status.json'), { uid: ownerUid, optional: true });
        if (!validState(state)) throw failed('the helper left no valid status');
        const ours = state.request?.nonce === request.nonce;
        const why = () => (ours && typeof state.reason === 'string' ? state.reason : `no reason recorded for this request (phase ${state.phase})`);
        if (operation === 'export') {
          if (state.phase !== 'ready' || !ours || state.request.binding !== request.binding
            || state.expiresAt <= now() || state.expiresAt > now() + ARTIFACT_TTL_MS) throw failed(why());
        } else if (state.applied?.generation !== request.generation || state.applied.at !== request.at || state.applied.close !== request.close) throw failed(why());
        return state;
      }
      if (now() >= until) throw failed(`no helper result within ${Math.round(timeoutMs / 1000)} s`);
      await sleep(250);
    }
  } catch (error) { if (error.statusCode) throw error; throw failed(`the server could not ask the helper (${error?.code ?? error?.name ?? 'error'})`); }
  finally { inFlight.delete(lock); }
}
