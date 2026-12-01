// Your data (lane trust, contract 7o): Delete everything and the access log.
//
// Delete everything is irreversible (decision 48: one confirm). The route asks the agent host to stop all work first
// (prepareDeleteAll: queued requests cancelled, waits stopped like Stop this job, 409 while a step is in flight), purges
// the Undo bin (a deleted shop key is still revoked at its shop), writes a marker and ends the process. supervisord
// starts the cell server again, and before any store opens, finishDeleteAll: keeps the plan's spending as times and
// costs only, empties every folder of the customer's data once, asks the root program wipe-browser (cell/bin/wipe-browser,
// no input) to stop the browser and empty its profile, then empties the downloads (the browser is stopped by then).
// "done" only after all of it; until then the agent host takes no work and a failed browser wipe is tried again. The
// marker lives in /data/login, which is kept, as are the plan (/data/plan, /data/rented), the broker's record of jobs and
// sends (/data/broker: at-most-once and budgets), mail settings and the sent-mail record, connected shops (/data/site)
// and the access log. Backups keep their copies until they expire.
//
// The access log: one JSON line per operator tool run that entered the cell, appended as root by scripts/tester.ts to
// /data/access-log/log.jsonl (root-owned, 0644 in a 0755 folder). The cell only reads it; nothing here writes there.
import { randomBytes, createHash } from "node:crypto";
import { ForgetLog } from "./forget-log.mjs";
import { readWholeDataGeneration } from "../openclaw/export/generations.mjs";
import { requestNativeMaintenance } from "../openclaw/export/client.mjs";
import { execFile } from "node:child_process";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { readSummaryCosts, SUMMARY_USAGE_FILE } from "./chat-summary.mjs";
import { readRuns, runCostUsd } from "./plan.mjs";

const execFileAsync = promisify(execFile);

export const DATA_ROOT = "/data";
export const RUNTIME_DIR = "/run/tallis";
export const CLOSED_MARKER = join("login", "account-closed.json");
export const accountClosed = (dataDir = DATA_ROOT) => existsSync(join(dataDir, CLOSED_MARKER));
export function markAccountClosed(dataDir = DATA_ROOT, now = Date.now, sessionId = null) {
  writeWhole(join(dataDir, CLOSED_MARKER), `${JSON.stringify({ at: new Date(now()).toISOString(), sessionId })}\n`);
}
export const MARKER = join("login", "delete-all.json");
// Every folder of the customer's own data, emptied in place (the entrypoint made each with its owner and mode). The
// downloads go last, once the browser is stopped.
export const WIPE_DIRS = Object.freeze([
  "conversations", "memory", "files", "schedules", "runs", "continuations", "orders", "brain", "tables",
  "imported-chats", "undo", "recordings", "access", "points", "usage", "proofs",
  "calls",                         // lane phone-calls: call cards not yet answered (transcripts live in runs/<runId>/calls)
  "model-key",                     // model-choice lane: the customer's own model key
  "agent-profiles",                // agent-browsers part 2: agents' own sign-ins (their browser storage)
]);
export const WIPE_LAST = "downloads";
// Of the mail, only the messages; settings, the seen list (so nothing is collected twice), the sent record and the
// notices stay.
export const WIPE_MAIL = Object.freeze([join("mail", "records"), join("mail", "raw")]);
// Never touched by a delete: the folders above are the whole list, and this one is root's.
export const ACCESS_LOG = join("access-log", "log.jsonl");
export const ACCESS_LOG_MAX = 500;
// The plan's week and 5-hour window look back at most 7 days: the spending of the last 8 is kept (times and costs only).
export const SPENDING_KEPT_MS = 8 * 24 * 3600_000;
// wipe-browser's word that it finished (written by root with O_EXCL, never through a link; removed before each start).
export const WIPE_OK = "wipe-browser.ok";
const FIELD_MAX = 200;

const SUPERVISOR = ["--configuration", "/etc/supervisor/supervisord.conf"];

function fsyncPath(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// Written whole and durable: the file, the rename, then its folder (Codex review 2: a crash never rolls a phase back).
function writeWhole(path, text) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  fsyncPath(temporary);
  renameSync(temporary, path);
  fsyncPath(dirname(path));
}

const isTime = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value));

// "none", a valid "deleting" or "done", or "invalid" (unreadable or not a marker this file wrote).
function readMarker(dataDir) {
  let marker;
  try { marker = JSON.parse(readFileSync(join(dataDir, MARKER), "utf8")); } catch (error) {
    return error?.code === "ENOENT" ? { state: "none" } : { state: "invalid" };
  }
  if (marker?.state === "done" && isTime(marker.at) && isTime(marker.doneAt)) return { ...marker, state: "done", at: marker.at, doneAt: marker.doneAt };
  if (marker?.state === "deleting" && isTime(marker.at)) return { ...marker, state: "deleting", at: marker.at, folders: marker.folders === true };
  return { state: "invalid" };
}

// DeleteAllState. An invalid marker shows as "deleting": it is never ignored, and never acted on (finishDeleteAll).
export function deleteState(dataDir = DATA_ROOT) {
  const { state } = readMarker(dataDir);
  return { state: state === "invalid" ? "deleting" : state };
}

export function requestDeleteAll(dataDir = DATA_ROOT, now = () => Date.now()) {
  const generation = randomBytes(16).toString("hex"), at = new Date(now()).toISOString();
  new ForgetLog({ dir: join(dataDir, "forget"), now }).wholeDataGeneration({ generation, at, close: accountClosed(dataDir) });
  writeWhole(join(dataDir, MARKER), `${JSON.stringify({ state: "deleting", generation, at })}\n`);
}

// Empties one folder in place. A folder that is a link, or not a folder, is refused: the delete is then not done.
function emptyFolder(path) {
  let stat;
  try { stat = lstatSync(path); } catch (error) { if (error?.code === "ENOENT") return 0; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${path} is not a folder`);
  let removed = 0;
  for (const name of readdirSync(path)) {
    rmSync(join(path, name), { recursive: true, force: true });   // a link inside is removed, never followed
    removed += 1;
  }
  return removed;
}

export function wipeCustomerData(dataDir = DATA_ROOT) {
  let removed = 0;
  for (const folder of [...WIPE_DIRS, ...WIPE_MAIL]) removed += emptyFolder(join(dataDir, folder));
  return removed;
}

// What the plan's meter counts, as [{ at (ISO), usd }] of the last SPENDING_KEPT_MS: every run's cost and the chat
// summaries' calls. No text, no site, no id.
export function spendingToKeep(dataDir = DATA_ROOT, now = Date.now()) {
  const since = now - SPENDING_KEPT_MS;
  const runs = readRuns(dataDir).map((run) => ({ at: Date.parse(run.startedAt), usd: runCostUsd(run) }));
  return [...runs, ...readSummaryCosts(dataDir)]
    .filter((entry) => Number.isFinite(entry.at) && entry.at >= since && Number.isFinite(entry.usd) && entry.usd > 0)
    .sort((a, b) => a.at - b.at)
    .map((entry) => ({ at: new Date(entry.at).toISOString(), usd: entry.usd }));
}

// Put back where the meter reads its "extra" costs (chat-summary.mjs readSummaryCosts), so the plan stays where it was.
function keepSpending(dataDir, spending) {
  if (spending.length === 0) return;
  writeWhole(join(dataDir, "conversations", SUMMARY_USAGE_FILE), spending.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
}

// The root program wipe-browser, started over the cell's supervisor socket like rotate-vnc-credential. supervisorctl's
// status does not say how a program exited, so only wipe-browser's own file counts: it writes it as its last step.
export async function supervisorWipeBrowser({ exec = execFileAsync, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), timeoutMs = 60_000, now = () => Date.now(), runtimeDir = RUNTIME_DIR } = {}) {
  const ok = join(runtimeDir, WIPE_OK);
  rmSync(ok, { force: true });
  const status = async () => {
    try { return String((await exec("supervisorctl", [...SUPERVISOR, "status", "wipe-browser"], { encoding: "utf8", timeout: 10_000 })).stdout); }
    catch (error) { return String(error?.stdout ?? ""); }   // supervisorctl status exits non-zero for a stopped program
  };
  await exec("supervisorctl", [...SUPERVISOR, "start", "wipe-browser"], { encoding: "utf8", timeout: 30_000 });
  const until = now() + timeoutMs;
  for (;;) {
    const line = await status();
    if (/\b(EXITED|FATAL|BACKOFF|STOPPED|UNKNOWN)\b/.test(line)) {
      let fine = false;
      try { fine = lstatSync(ok).isFile(); } catch { fine = false; }
      rmSync(ok, { force: true });
      if (!fine) throw new Error("wipe-browser did not finish");
      return;
    }
    if (now() > until) throw new Error("wipe-browser took too long");
    await sleep(500);
  }
}

// At start, before any store opens. The folders are emptied once (the marker then says so), so a later try after a
// failed browser wipe never removes what the customer made since. Returns the state after it ran: "deleting" means the
// cell must take no work yet (the caller holds the agent host and tries again).
function configuredRuntime() {
  try { return JSON.parse(readFileSync(join(RUNTIME_DIR, "config.json"), "utf8")).runtime; }
  catch (error) { if (error.code === "ENOENT") return "tallis"; throw error; }
}
export async function finishDeleteAll({ dataDir = DATA_ROOT, wipeBrowser = supervisorWipeBrowser, now = () => Date.now(), warn = () => {}, runtime = configuredRuntime(), wipeNative = fields => requestNativeMaintenance("wipe", fields) } = {}) {
  let asked = readMarker(dataDir);
  const native = runtime === "openclaw";
  const applyNative = async marker => {
    if (!/^[a-f0-9]{32}$/.test(marker.generation ?? "")) throw new Error("Deletion generation is missing");
    const close = accountClosed(dataDir), fields = { generation: marker.generation, at: marker.at, close,
      binding: createHash("sha256").update(`${marker.generation}:${marker.at}:${close}`).digest("hex") };
    const receipt = await wipeNative(fields);
    if (receipt?.applied?.generation !== fields.generation || receipt.applied.at !== fields.at || receipt.applied.close !== close) throw new Error("Native wipe receipt does not match");
  };
  if (native && asked.state !== "invalid") {
    try {
      const restored = readWholeDataGeneration(dataDir);
      if (restored && (asked.generation !== restored.generation && (!asked.at || Date.parse(restored.at) >= Date.parse(asked.at)))) {
        if (restored.close && !accountClosed(dataDir)) markAccountClosed(dataDir, () => Date.parse(restored.at));
        asked = { state: "deleting", at: restored.at, generation: restored.generation };
        writeWhole(join(dataDir, MARKER), `${JSON.stringify(asked)}\n`);
      }
      // A done delete from before generations existed asked nothing of the native store.
      if (asked.state === "done") { if (asked.generation) await applyNative(asked); return "done"; }
    } catch { warn("delete-all: native generation recovery did not complete; contact support"); return "deleting"; }
  }
  if (asked.state === "invalid") { warn("delete-all: the marker is not readable; nothing was removed (the operator looks)"); return "deleting"; }
  if (asked.state !== "deleting") return asked.state;
  try {
    if (native) await applyNative(asked);
    if (!asked.folders) {
      const spending = spendingToKeep(dataDir, now());
      wipeCustomerData(dataDir);
      keepSpending(dataDir, spending);
      writeWhole(join(dataDir, MARKER), `${JSON.stringify({ state: "deleting", generation: asked.generation, at: asked.at, folders: true })}\n`);
    }
    await wipeBrowser();
    emptyFolder(join(dataDir, WIPE_LAST));
  } catch (error) {
    warn(`delete-all: not finished (${error?.message ?? error}); the next try finishes it`);
    return "deleting";
  }
  writeWhole(join(dataDir, MARKER), `${JSON.stringify({ state: "done", generation: asked.generation, at: asked.at, doneAt: new Date(now()).toISOString() })}\n`);
  if (native) {
    try { await applyNative(asked); }
    catch { warn("delete-all: data removed; assistant restart pending; contact support"); return "deleting"; }
  }
  return "done";
}

const clip = (value) => String(value).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, FIELD_MAX);

// Newest first; a line that is not a well-formed entry is skipped. [] when there is no log.
export function readAccessLog(dataDir = DATA_ROOT, max = ACCESS_LOG_MAX) {
  let text;
  try { text = readFileSync(join(dataDir, ACCESS_LOG), "utf8"); } catch (error) { if (error?.code === "ENOENT") return []; throw error; }
  const entries = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (typeof entry?.at !== "string" || Number.isNaN(Date.parse(entry.at)) || typeof entry.action !== "string" || typeof entry.reason !== "string" || !entry.action || !entry.reason) continue;
    entries.push({ at: new Date(Date.parse(entry.at)).toISOString(), action: clip(entry.action), reason: clip(entry.reason) });
  }
  return entries.reverse().slice(0, max);
}


export const DELETE_PATH = "/settings/data/delete-all";
export const CLOSE_PROOF_PATH = "/settings/data/close-proof";
export const ACCESS_LOG_PATH = "/settings/data/access-log";
export const isYourDataRoute = (pathname) => pathname === DELETE_PATH || pathname === ACCESS_LOG_PATH || pathname === CLOSE_PROOF_PATH;

// The customer's routes (a session; the agent's credential was refused before). `exit` ends the process once the
// answer is out, so supervisord starts the cell again and finishDeleteAll runs.
// stopSharing (share-result): stops every shared link first; returns how many could not be stopped.
export async function yourDataRoute(request, response, url, { host, undo, dataDir = DATA_ROOT, readJson, sendJson, exit, now = () => Date.now(), warn = () => {}, stopSharing = async () => 0, closeAccount = null }) {
  if (url.pathname === CLOSE_PROOF_PATH) {
    if (request.method !== "GET") { sendJson(response, 405, { error: "method not allowed" }); return; }
    let marker;
    try { marker = JSON.parse(readFileSync(join(dataDir, CLOSED_MARKER), "utf8")); } catch { /* no confirmed request */ }
    const sid = request.customer?.sessionId;
    sendJson(response, 200, { requested: typeof sid === "string" && marker?.sessionId === sid, sessionId: sid ?? null });
    return;
  }
  if (url.pathname === ACCESS_LOG_PATH) {
    if (request.method !== "GET") { sendJson(response, 405, { error: "method not allowed" }); return; }
    sendJson(response, 200, { entries: readAccessLog(dataDir) });
    return;
  }
  if (request.method === "GET") { sendJson(response, 200, deleteState(dataDir)); return; }
  if (request.method !== "POST") { sendJson(response, 405, { error: "method not allowed" }); return; }
  const body = await readJson(request, 1024);
  if (body?.confirm !== "delete") { sendJson(response, 400, { error: "confirm is required" }); return; }
  if (deleteState(dataDir).state === "deleting") { sendJson(response, 202, { state: "deleting" }); return; }
  if (!host?.ready || typeof host.prepareDeleteAll !== "function") { sendJson(response, 503, { error: "agent not ready" }); return; }
  try {
    await host.prepareDeleteAll();
  } catch (error) {
    if (error?.statusCode === 409) { sendJson(response, 409, { error: error.message, code: "busy" }); return; }
    sendJson(response, error?.statusCode === 503 ? 503 : 500, { error: error?.statusCode === 503 ? error.message : "Tallis could not start the delete. Try again." });
    return;
  }
  let unstopped;
  try { unstopped = await stopSharing(); } catch { unstopped = 1; }
  if (unstopped > 0) {
    host.cancelDeleteAll?.();
    sendJson(response, 503, { error: "A shared link could not be stopped yet. Try again in a moment." });
    return;
  }
  const failed = undo ? await undo.purgeAll() : 0;
  if (failed > 0) {
    host.cancelDeleteAll?.();
    sendJson(response, 503, { error: "Something you deleted earlier could not be removed from its site yet. Try again in a moment." });
    return;
  }
  if (closeAccount) {
    markAccountClosed(dataDir, now, request.customer?.sessionId ?? null);
    try { await closeAccount(request); }
    catch (error) {
      // A definite refusal made no change. An unknown outcome stays stopped for operator reconciliation.
      if (error?.statusCode === 409 || error?.statusCode === 403) { rmSync(join(dataDir, CLOSED_MARKER)); host.cancelDeleteAll?.(); }
      sendJson(response, error?.statusCode === 409 ? 409 : 503, { error: error?.statusCode === 409 ? error.message : "Account closure could not be confirmed. Contact support before trying again." });
      return;
    }
  }
  requestDeleteAll(dataDir, now);
  warn("delete-all: asked; the cell starts again to finish it");
  response.once("finish", () => exit());
  sendJson(response, 202, { state: closeAccount ? "closed" : "deleting" });
}
