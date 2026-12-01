











import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { nudgeExamples } from "./suggestions.mjs";

export const RETENTION_STATE_PATH = "/data/mail/retention.json";
export const QUIET_DAYS = 3;
export const DAY_MS = 24 * 3600_000;
export const RETURN_WINDOW_MS = 2 * DAY_MS;
export const NUDGE_CHECK_MS = 6 * 3600_000;
export const FIRST_CHECK_MS = 60_000;
export const NUDGE_PATH = "/api/retention/nudge";
export const RETURNED_PATH = "/api/retention/returned";
export const MAX_TRIES = 4;
const KEPT_SPELLS = 8;
// What the site answers in 200's state: each is the end of that spell's mail, never asked again.
const FINAL = new Set(["sent", "off", "already", "unknown", "no_account"]);

export const spellIdOf = (anchor) => createHash("sha256").update(`tallis-quiet:${anchor}`).digest("hex").slice(0, 32);

// The quiet spell now, or null when the customer is not quiet. firstSeenAt: when this cell first looked (ms).
export function quietSpell(events, nowMs, { firstSeenAt, days = QUIET_DAYS } = {}) {
  const last = events.findLast((e) => e.type === "run_started");
  const sinceMs = last ? Date.parse(last.at) : firstSeenAt;
  if (!Number.isFinite(sinceMs) || nowMs - sinceMs < days * DAY_MS) return null;
  return { spell: spellIdOf(last ? `run:${last.runId}` : "start"), quietSince: new Date(sinceMs).toISOString() };
}

function readState(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value && Number.isFinite(value.firstSeenAt) && value.spells && typeof value.spells === "object") return value;
  } catch { /* none yet */ }
  return null;
}

function writeState(path, state) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

// push: the cell's PushClient (its call() carries the notify token). profile(): the welcome answers. lang(): the
// customer's language code or null.
export function openRetention({ eventLog, push, profile = () => ({}), lang = () => null, statePath = RETENTION_STATE_PATH,
  now = () => Date.now(), timers = { setTimeout, clearTimeout }, log = () => {}, checkMs = NUDGE_CHECK_MS, firstCheckMs = FIRST_CHECK_MS }) {
  const state = readState(statePath) ?? { firstSeenAt: now(), spells: {} };
  const save = () => {
    const ids = Object.keys(state.spells);
    for (const id of ids.slice(0, Math.max(0, ids.length - KEPT_SPELLS))) delete state.spells[id];
    try { writeState(statePath, state); } catch { /* kept in memory */ }
  };
  save();
  const say = (line) => { try { log(line); } catch { /* a log line never stops the cell */ } };
  let closed = false;
  let timer = null;
  let busy = false;

  async function check() {
    if (closed || busy || !push?.ready?.()) return;
    busy = true;
    try {
      await tell();
      const quiet = quietSpell(eventLog.after(0), now(), { firstSeenAt: state.firstSeenAt });
      if (quiet === null) return;
      const record = state.spells[quiet.spell] ?? { state: "new", tries: 0 };
      if (FINAL.has(record.state) || record.tries >= MAX_TRIES) return;
      const language = lang() ?? null;
      const examples = nudgeExamples(profile() ?? {}, language);
      const answer = await push.call("POST", NUDGE_PATH, { spell: quiet.spell, quietSince: quiet.quietSince, ...(language ? { lang: language } : {}), examples });
      if (answer === null) return;
      const said = answer.status === 200 && FINAL.has(answer.body?.state) ? answer.body.state : null;

      state.spells[quiet.spell] = { ...record, state: said ?? (answer.status === 409 ? "waiting" : "failed"), at: now(),
        tries: record.tries + (said || answer.status === 409 ? 0 : 1) };
      save();
      say(`nudge: ${said ?? `not sent (${answer.status})`}`);
    } catch {
      say("nudge: not sent (error)");
    } finally { busy = false; }
  }

  // A run that starts within 2 days of a sent nudge: kept as "to tell" first, then told until the site took it (the
  // site counts it once, so telling it again is safe); a return not told yet is told again at each look.
  function returned(event) {
    const at = Date.parse(event.at);
    const entry = Object.entries(state.spells).find(([, r]) => r.state === "sent" && !r.returned && !r.toTell && at >= r.at && at - r.at <= RETURN_WINDOW_MS);
    if (!entry) return;
    entry[1].toTell = true;
    save();
    return tell();
  }
  async function tell() {
    if (!push?.ready?.()) return;
    for (const [spell, record] of Object.entries(state.spells).filter(([, r]) => r.toTell)) {
      const answer = await push.call("POST", RETURNED_PATH, { spell }).catch(() => null);
      if (answer?.status === 204 || answer?.status === 200) { delete record.toTell; record.returned = true; save(); }
      else say(`nudge return not told yet (${answer?.status ?? 0})`);
    }
  }

  function next(ms) {
    if (closed) return;
    timer = timers.setTimeout(() => { timer = null; void check().finally(() => next(checkMs)); }, ms);
    timer?.unref?.();
  }
  const unsubscribe = eventLog.subscribe((event) => {
    if (event.type === "run_started") void Promise.resolve().then(() => returned(event)).catch(() => undefined);
  });
  next(firstCheckMs);

  return {
    check,
    get state() { return state; },
    close() {
      closed = true;
      unsubscribe();
      if (timer) timers.clearTimeout(timer);
    },
  };
}
