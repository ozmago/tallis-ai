














import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { helpCause } from "./failure-causes.mjs";

export const HELP_MINUTES = 15;
export const PAUSE_MINUTES = 20;
export const STALL_MINUTES = 20;
export const TICK_MS = 60_000;
export const HOUR_MS = 3600_000;
export const KEEP_DAYS = 7;
export const MAX_KEPT = 500;
export const MAX_SHOWN = 100;
// A cell-wide kind (no run) counts again only after this long: a pane polled every few seconds is one occurrence.
export const REPEAT_MS = 60_000;

// The kinds, each with its fixed workaround line (null: none known, or the card on screen already says it). The lines
// tell, never ask; cell/server/locales/es.mjs translates each one.
export const KINDS = {
  help_unresolved: { workaround: null },
  sign_in_wall: { workaround: null },
  tool_error: { workaround: "Send Tallis any small request, then send the job again." },
  model_refusal: { workaround: "Send the job again in other words." },
  paused_run: { workaround: "Tallis waits while you use the browser. Tap Let Tallis continue when you are done." },
  run_stalled: { workaround: "Tap Stop, then send the job again." },
  pane_503: { workaround: "Send Tallis any small request, then try the browser again." },
};
export const KIND_NAMES = Object.keys(KINDS);

// Error codes from our own code, each with its fixed text.
export const CODES = {
  help_open: "a help card stayed open",
  help_sign_in: "a help card asked the person to sign in",
  signed_out: "the site signed the person out mid-job",
  browser_error: "a browser tool failed",
  broker_error: "the broker failed",
  internal: "the agent loop failed",
  our_side: "the run ended on our side with no error code",
  content_filter: "the AI model's filter stopped a turn",
  refusal: "the AI model refused a turn",
  paused_long: "a run stayed paused by the person",
  no_progress: "a run wrote no step",
  no_answer: "the live browser did not answer",
};
const CODE_NAMES = Object.keys(CODES);

// The tools a step can name (packages/agent and packages/browser tool definitions); anything else is "other".
export const STEPS = [
  "accountChange", "accountRead", "addRows", "appCall", "appTools", "askCustomer", "callBusiness", "click", "editFile", "finish",
  "listFiles", "listTables", "navigate", "needBrowser", "noteForReport", "offerConnection", "outwardAction", "proposeContact",
  "proposeTable", "readFile", "readList", "readTable", "remember", "rememberPreference", "requestHelp", "saveFile", "scroll",
  "searchBrain", "searchChat", "searchOldChats", "sendMail", "shopCart", "showPlan", "siteRead", "snapshot", "startFresh", "type",
  "updateRows", "webFetch", "webSearch", "widenToWeb",
  "model", "pane", "other",
];
// The page kinds the browser gives each snapshot (packages/contracts PageSafety.pageKind), "none" with no page.
export const SITES = ["profile", "messaging", "checkpoint", "restriction", "sign_in", "rate_limit", "other", "none"];

const ID = /^sr_[0-9a-f]{16}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const VERSION = /^(?:[0-9a-f]{12}|unknown)$/;
// What must never leave the cell, whatever field it hides in.
const LEAKS = [
  /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i,                         // an email
  /\b(?:https?|wss?|ftp|file):\/\//i,                      // a URL
  /\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|io|es|ae|co|uk|de|fr)\b/i, // a host
  /\+?\d[\d\s().-]{7,}\d/,                                   // a phone number
];

const pick = (value, list, fallback) => (list.includes(value) ? value : fallback);
const count = (n) => (Number.isSafeInteger(n) && n >= 1 ? Math.min(n, 1_000_000) : 1);

/** The report as it may leave the cell, rebuilt from the fixed lists; null when it cannot be made safe. */
export function redact(report) {
  if (!report || typeof report !== "object") return null;
  const kind = pick(report.kind, KIND_NAMES, null);
  const code = pick(report.code, CODE_NAMES, null);
  if (kind === null || code === null) return null;
  const firstAt = typeof report.firstAt === "string" && ISO.test(report.firstAt) ? report.firstAt : null;
  const lastAt = typeof report.lastAt === "string" && ISO.test(report.lastAt) ? report.lastAt : firstAt;
  if (firstAt === null) return null;
  const out = {
    id: typeof report.id === "string" && ID.test(report.id) ? report.id : `sr_${"0".repeat(16)}`,
    kind,
    step: pick(report.step, STEPS, "other"),
    site: pick(report.site, SITES, "other"),
    version: typeof report.version === "string" && VERSION.test(report.version) ? report.version : "unknown",
    ring: [0, 1, 2, 3].includes(report.ring) ? report.ring : null,
    code,
    text: CODES[code],
    count: count(report.count),
    firstAt,
    lastAt,
  };
  // The belt: the fields from a list must not look like private data either (the id, version and times have their
  // own patterns, which a date or a hex digest would trip).
  const { id: _id, version: _version, firstAt: _first, lastAt: _last, ...listed } = out;
  const json = JSON.stringify(listed);
  return LEAKS.some((leak) => leak.test(json)) ? null : out;
}

// The version as the reports name it: the image digest's first 12 hex characters.
export function versionOf(imageDigest) {
  const hex = /^(?:sha256:)?([0-9a-f]{12})/.exec(typeof imageDigest === "string" ? imageDigest : "");
  return hex ? hex[1] : "unknown";
}

// The run's last step, as a tool name from STEPS: the history line "s<n> <tool> ..." (cell runs, packages/agent runner).
export function stepOf(history) {
  const lines = Array.isArray(history) ? history : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = typeof lines[i] === "string" ? lines[i] : "";
    if (/^s\d+ \(no tool call/.test(line)) return "model";
    const name = /^s\d+ ([A-Za-z]+)\b/.exec(line)?.[1];
    if (name) return STEPS.includes(name) ? name : "other";
  }
  return "other";
}

// A model refusal in the history: the runner's no-tool-call line names the finish reason.
export function refusalOf(history) {
  const lines = Array.isArray(history) ? history : [];
  for (const line of lines) {
    const why = /^s\d+ \(no tool call, finish (content_filter|refusal)\b/.exec(typeof line === "string" ? line : "")?.[1];
    if (why) return why;
  }
  return null;
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

// The page kind of the run's newest snapshot (runs/<id>/snapshots/*.json), "none" with none.
export function siteOf(runDir) {
  let newest = null;
  try {
    for (const name of readdirSync(join(runDir, "snapshots"))) {
      if (!name.endsWith(".json")) continue;
      const mtimeMs = statSync(join(runDir, "snapshots", name)).mtimeMs;
      if (!newest || mtimeMs > newest.mtimeMs) newest = { name, mtimeMs };
    }
  } catch { return "none"; }
  if (!newest) return "none";
  return pick(readJson(join(runDir, "snapshots", newest.name))?.safety?.pageKind, SITES, "other");
}

// The private files (mode 600, never through a link).
function openPrivate(path, flags) {
  const fd = openSync(path, flags | constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("not a regular file");
    if ((stat.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    return { fd, size: stat.size };
  } catch (error) { closeSync(fd); throw error; }
}

function readPrivate(path) {
  let opened;
  try { opened = openPrivate(path, constants.O_RDONLY); } catch { return null; }
  try {
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < opened.size) {
      const n = readSync(opened.fd, buffer, offset, opened.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally { closeSync(opened.fd); }
}

function writePrivate(path, text) {
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
  const { fd } = openPrivate(temp, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
}

export class SelfReports {
  // `dir`: dataDir/self-reports. `stateRoot`: the agent's state folder (runs/<id>/run.json), or null.
  // `say(line, runId)`: posts the workaround line to the chat. `config`: { imageDigest, ring }.
  constructor({ dir, stateRoot = null, config = {}, now = () => Date.now(), say = () => {} }) {
    Object.assign(this, { dir, stateRoot, now, say });
    this.version = versionOf(config.imageDigest);
    this.ring = [0, 1, 2, 3].includes(config.ring) ? config.ring : null;
    this.reportsPath = join(dir, "reports.json");
    this.settingsPath = join(dir, "settings.json");
    this.state = this.load();
  }

  load() {
    const parsed = (() => { try { return JSON.parse(readPrivate(this.reportsPath) ?? "null"); } catch { return null; } })();
    return {
      reports: Array.isArray(parsed?.reports) ? parsed.reports.filter((r) => r && typeof r === "object") : [],
      // kind:runId -> ms filed (this cell's own), kept by age, so a long run's keys are never pushed out by other runs.
      filed: parsed?.filed && typeof parsed.filed === "object" && !Array.isArray(parsed.filed) ? parsed.filed : {},
      saidAt: parsed?.saidAt && typeof parsed.saidAt === "object" ? parsed.saidAt : {},              // kind -> ms of its last line
    };
  }

  save() {
    const since = this.now() - KEEP_DAYS * 24 * HOUR_MS;
    this.state.reports = this.state.reports.filter((r) => Date.parse(r.lastAt) >= since).slice(-MAX_KEPT);
    this.state.filed = Object.fromEntries(Object.entries(this.state.filed).filter(([, ms]) => Number(ms) >= since));
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writePrivate(this.reportsPath, JSON.stringify(this.state));
  }

  on() {
    const settings = (() => { try { return JSON.parse(readPrivate(this.settingsPath) ?? "{}"); } catch { return {}; } })();
    return settings?.send !== false;
  }

  setOn(send) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writePrivate(this.settingsPath, JSON.stringify({ send: send === true }));
    return this.on();
  }

  // Files one occurrence. `runId`: one report per kind per run (null: the cell's, then per hour, a repeat within
  // REPEAT_MS not counted). `silent`: no line for the person (an event heard again after a restart). Returns the stored
  // report, or null when it was a repeat, the switch is off or it could not be stored. Never throws.
  file(kind, { runId = null, step = "other", site = "none", code, silent = false } = {}) {
    try {
      if (!KIND_NAMES.includes(kind) || !CODE_NAMES.includes(code)) return null;
      const key = `${kind}:${runId ?? "cell"}`;
      if (runId !== null && Object.hasOwn(this.state.filed, key)) return null;
      const nowMs = this.now();
      const at = new Date(nowMs).toISOString();
      const recent = this.state.reports.findLast((r) => r.kind === kind && nowMs - Date.parse(r.firstAt) < HOUR_MS);
      if (runId === null && recent && nowMs - Date.parse(recent.lastAt) < REPEAT_MS) return null;
      if (!silent) this.line(kind, runId, nowMs);
      if (!this.on()) return null;
      if (runId !== null) this.state.filed[key] = nowMs;
      let report;
      if (recent) {
        recent.count = count(recent.count + 1);
        recent.lastAt = at;
        report = recent;
      } else {
        report = { id: `sr_${randomBytes(8).toString("hex")}`, kind, step, site, version: this.version, ring: this.ring, code, count: 1, firstAt: at, lastAt: at };
        this.state.reports.push(report);
      }
      this.save();
      return redact(report);
    } catch { return null; }
  }

  // The person's line: only when the kind has one, at most once per kind per run and per hour.
  line(kind, runId, nowMs) {
    const text = KINDS[kind].workaround;
    if (!text) return;
    if (nowMs - (Number(this.state.saidAt[kind]) || 0) < HOUR_MS) return;
    this.state.saidAt[kind] = nowMs;
    try { this.save(); this.say(text, runId); } catch { /* the line never stops the cell */ }
  }

  // The /health block: the switch and the last week's reports, redacted, the newest last.
  view() {
    if (!this.on()) return { on: false, reports: [] };
    const since = this.now() - KEEP_DAYS * 24 * HOUR_MS;
    const reports = this.state.reports.filter((r) => Date.parse(r.lastAt) >= since).map(redact).filter(Boolean).slice(-MAX_SHOWN);
    return { on: true, reports };
  }

  // The run's record, for its step, page kind and codes.
  run(runId) {
    if (typeof this.stateRoot !== "string" || !/^run_[A-Za-z0-9]{1,64}$/.test(runId ?? "")) return null;
    const dir = join(this.stateRoot, "runs", runId);
    const record = readJson(join(dir, "run.json"));
    return record && record.runId === runId ? { dir, record } : null;
  }

  where(runId) {
    const run = this.run(runId);
    return run ? { step: stepOf(run.record.history), site: siteOf(run.dir) } : { step: "other", site: "none" };
  }
}

// Watches the chat event log and a minute tick for the triggers. Returns { reports, pane503(), tick(), close() }.
export function openSelfReports({ eventLog, reports, now = () => Date.now(), timers = { setInterval, clearInterval }, tickMs = TICK_MS }) {
  const runs = new Map();     // runId -> { at }
  const helps = new Map();    // helpId -> { at, runId, reported }: tracked until closed (a run waiting is not stalled)
  const pauses = new Map();   // runId -> { at, reported }
  let replaying = false;      // the last hour heard again at start: filed (once per run), with no line
  const file = (kind, opts) => reports.file(kind, { ...opts, silent: replaying });
  const cards = new Map();    // proposal, plan or site-allow id -> runId: a run waiting for the person is not stalled

  function hear(event, quiet) {
    const at = Date.parse(event.at);
    switch (event.type) {
      case "run_started": runs.set(event.runId, { at }); break;
      case "run_ended": {
        runs.delete(event.runId);
        pauses.delete(event.runId);
        if (!quiet) ended(event);
        break;
      }
      case "help_needed": {
        helps.set(event.helpId, { at, runId: typeof event.runId === "string" ? event.runId : null });
        if (!quiet && helpCause(event.reason) === "help_sign_in") {
          const runId = typeof event.runId === "string" ? event.runId : null;
          file("sign_in_wall", { runId, step: "requestHelp", site: runId ? reports.where(runId).site : "none", code: "help_sign_in" });
        }
        break;
      }
      case "help_closed": helps.delete(event.helpId); break;
      case "customer_paused": pauses.set(event.runId, { at }); break;
      case "customer_resumed": pauses.delete(event.runId); break;
      case "approval_needed": if (event.runId) cards.set(event.proposalId, event.runId); break;
      case "approval_closed": cards.delete(event.proposalId); break;
      case "plan_needed": if (event.runId && event.plan?.planId) cards.set(event.plan.planId, event.runId); break;
      case "plan_closed": cards.delete(event.planId); break;
      case "site_allow_needed": cards.set(event.requestId, event.runId); break;
      case "site_allow_closed": cards.delete(event.requestId); break;
      default: break;
    }
  }

  function ended(event) {
    const runId = event.runId;
    const run = reports.run(runId);
    const where = reports.where(runId);
    if (event.end?.code === "signed_out") file("sign_in_wall", { runId, ...where, code: "signed_out" });
    const refusal = refusalOf(run?.record?.history);
    if (refusal) file("model_refusal", { runId, ...where, step: "model", code: refusal });
    const error = run?.record?.result?.error?.code;
    if (["browser_error", "broker_error", "internal"].includes(error)) file("tool_error", { runId, ...where, code: error });
    else if (event.state === "failed" || (event.end?.code === "our_side" && !refusal)) file("tool_error", { runId, ...where, code: "our_side" });
  }

  function tick() {
    const nowMs = now();
    for (const help of helps.values()) {
      if (help.reported || nowMs - help.at < HELP_MINUTES * 60_000) continue;
      help.reported = true;
      file("help_unresolved", { runId: help.runId, step: "requestHelp", site: help.runId ? reports.where(help.runId).site : "none", code: "help_open" });
    }
    for (const [runId, pause] of pauses) {
      if (pause.reported || nowMs - pause.at < PAUSE_MINUTES * 60_000) continue;
      pause.reported = true;
      file("paused_run", { runId, ...reports.where(runId), code: "paused_long" });
    }
    const waiting = new Set([...cards.values(), ...[...helps.values()].map((h) => h.runId), ...pauses.keys()]);
    for (const [runId, run] of runs) {
      if (waiting.has(runId)) continue;
      // The run's last write: its record (each step saves it), else its start.
      const record = reports.run(runId);
      let last = run.at;
      try { if (record) last = Math.max(last, statSync(join(record.dir, "run.json")).mtimeMs); } catch { /* the start */ }
      if (record?.record?.status !== "running") continue;   // ended, waiting, interrupted, or no record: not stalled
      if (nowMs - last < STALL_MINUTES * 60_000) continue;
      runs.delete(runId);
      file("run_stalled", { runId, ...reports.where(runId), code: "no_progress" });
    }
  }

  // At start: the log rebuilds what is open; the last hour's events are filed too (a stop between an event and its
  // report loses nothing; each run's kind is filed once, whatever is heard again), with no line for the person.
  replaying = true;
  const since = now() - HOUR_MS;
  for (const event of eventLog.after(0)) { try { hear(event, !(Date.parse(event.at) >= since)); } catch { /* an old event never stops the cell */ } }
  replaying = false;
  const unsubscribe = eventLog.subscribe((event) => { try { hear(event, false); } catch { /* reports never stop the chat */ } });
  const handle = timers.setInterval(() => { try { tick(); } catch { /* quiet */ } }, tickMs);
  handle?.unref?.();

  return {
    reports,
    tick,
    // The live pane's browser did not answer (a 503 on a pane route): the newest open run's, else the cell's.
    pane503: () => file("pane_503", { runId: [...runs.keys()].at(-1) ?? null, step: "pane", site: "none", code: "no_answer" }),
    close() { unsubscribe(); timers.clearInterval(handle); },
  };
}
