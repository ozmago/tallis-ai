import { validNativeRequest } from './journal.mjs';

// Why a helper run failed, in one line with names only: the error's class and words, with quoted values, paths and long
// tokens taken out. A system error keeps its code and call; a parse error quotes what it read, so it shows none of it.
export function failureReason(error) {
  const name = typeof error?.name === 'string' && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : 'Error';
  if (typeof error?.code === 'string' && /^E[A-Z0-9]{1,20}$/.test(error.code)) return `${name} ${error.code}${/^[a-z]{1,20}$/.test(error.syscall ?? '') ? ` ${error.syscall}` : ''}`;
  if (name === 'SyntaxError') return 'SyntaxError (content not shown)';
  const words = (typeof error?.message === 'string' ? error.message : '').replace(/(["'`]).*?\1/gs, '<value>').replace(/\S*[/\\]\S*/g, '<path>')
    .replace(/[A-Za-z0-9+=_-]{33,}/g, '<redacted>').replace(/\s+/g, ' ').trim().slice(0, 200);
  return words ? `${name}: ${words}` : name;
}
// The same reason beside the journal's state and in the server's status copy; the next run that finishes clears it.
export async function noteFailure(journal, error) {
  return journal.save({ ...await journal.read(), reason: failureReason(error) });
}
export async function clearFailure(journal) {
  const { reason, ...state } = await journal.read();
  return reason === undefined ? state : journal.save(state);
}

// The caller holds the cell-wide root flock. Actions are fixed trusted lifecycle
// functions, never supplied by the HTTP request. A wipe that fails, or a helper that
// is killed, leaves the journal unfinished and the native uid stopped until a fixed
// helper reconciles it. An export that fails anywhere after its first stop attempt is a
// recorded failure: its partial copy is discarded and an active account's assistant starts
// again (an export already published keeps its download).
export async function executeNativeMaintenance({ journal, request, actions }) {
  if (!validNativeRequest(request)) throw new Error('Invalid maintenance request');
  let current = await journal.read();
  if (request.operation === 'wipe' && current.applied) {
    // Saved again: a recreated container has a fresh status folder, and the server reads the receipt there.
    if (current.applied.generation === request.generation && current.applied.at === request.at && current.applied.close === request.close) return journal.save(current);
    if (Date.parse(current.applied.at) >= Date.parse(request.at)) throw new Error('Refusing stale deletion generation');
  }
  if (request.operation === 'wipe') return wipe({ journal, request, actions, current });
  await actions.assertActive();
  if (current.request?.nonce === request.nonce && await journal.artifactValid(request.nonce, request.binding)) return current;
  // The same request again after it failed: start it over.
  if (current.request?.nonce === request.nonce && current.phase === 'aborted') current = await journal.save({ version: 1, phase: 'idle', applied: current.applied });
  let stopping = false;
  try {
    if (current.request?.operation === 'export' && !['idle', 'aborted'].includes(current.phase)) {
      stopping = true; await actions.stop();
      await actions.discard();
      await journal.abortExport();
      current = await journal.save({ version: 1, phase: 'idle', applied: current.applied });
    }
    if (current.request?.operation === 'wipe' && !['wiped', 'idle'].includes(current.phase)) throw new Error('An unfinished deletion must finish first');
    current = await journal.begin(request);
    stopping = true; await actions.stop();
    if (current.phase === 'requested') current = await journal.advance('stopped');
    if (current.phase !== 'stopped') throw new Error(`Unexpected maintenance recovery phase: ${current.phase}`);
    await actions.discard();
    await actions.assertActive();
    await actions.snapshot();
    await actions.project();
    await journal.advance('projected');
    await actions.assertActive();
    await actions.rotate();
    await journal.advance('rotated');
    await actions.assertActive();
    const artifact = await actions.publish();
    await journal.completeExport(artifact);
    await actions.resume();
  } catch (error) {
    if (stopping) {
      const now = await journal.read().catch(() => null);
      if (now?.phase !== 'ready') {
        await actions.discard().catch(() => {});
        if (now?.request?.operation === 'export' && now.phase !== 'aborted') await journal.abortExport().catch(() => {});
      }
      // Before rotation the old keys still hold; after it, resume stages fresh ones. A closed or deleting account
      // refuses inside resume and stays stopped.
      await actions.resume().catch(() => {});
    }
    throw error;
  }
  return journal.read();
}

async function wipe({ journal, request, actions, current }) {
  let stopped = false;
  if (current.request?.operation === 'export' && !['idle', 'aborted'].includes(current.phase)) {
    await actions.stop(); stopped = true;
    await actions.discard();
    await journal.abortExport();
    current = await journal.save({ version: 1, phase: 'idle', applied: current.applied });
  }
  if (current.request?.operation === 'wipe' && !['wiped', 'idle'].includes(current.phase)) {
    if (current.request.generation !== request.generation || current.request.at !== request.at || current.request.close !== request.close) throw new Error('An unfinished deletion must finish first');
    request = current.request;
  }
  current = await journal.begin(request);
  if (!stopped) await actions.stop();
  if (current.phase === 'requested') current = await journal.advance('stopped');
  if (current.phase !== 'stopped') throw new Error(`Unexpected maintenance recovery phase: ${current.phase}`);
  await actions.discard();
  await actions.wipe();
  return journal.completeWipe(); // Whole-data transaction reopens only after its other stores finish.
}
