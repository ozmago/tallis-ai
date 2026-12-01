















import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { readPlan } from "./plan.mjs";

export const WATCH_HOURS = 24;
const NATIVE_ERRORS = ["gateway_error", "gateway_unavailable", "disconnected", "timeout", "interrupted"];
export const OUR_SIDE = ["our_side", "ai_down", "ai_busy", "out_of_credit", "interrupted", "native_failed",
  ...NATIVE_ERRORS.map(code => `native_${code}`), "native_cron_failed"];
const GRACE_MS = 5 * 60_000;
const RUN_ID = /^run_[A-Za-z0-9]{1,64}$/;
export const NATIVE_ID = /^oc_[0-9a-f]{40}$/;   // a native customer turn (outcome-signals reads it too)
const CRON_ID = /^oc_cron_[0-9a-f]{64}$/;
// The contract's EndCode list (packages/contracts RunEnd): anything else leaves as "other_code" (Codex review 1).
const END_CODES = ["out_of_credit", "ai_busy", "ai_down", "job_too_big", "stuck", "limit_reached", "stopped", "signed_out",
  "site_stopped", "interrupted", "our_side", "private_fact"];
const PAYERS = ["beta_credit", "trial", "stripe"];
const MAX_LISTED = 200;   // the newest first, so a new failure is never behind older ones (Codex review 5)

// Only what the watch uses, from one record.
function brief(record, mtimeMs) {
  if (NATIVE_ID.test(record.runId)) {
    if (record.runtime !== "openclaw" || record.assurance !== "runtime-reported") return null;
    const startedAt = typeof record.startedAt === "string" ? Date.parse(record.startedAt) : NaN;
    if (!Number.isFinite(startedAt) || startedAt < 0) return null;
    if (record.status === "running") {
      const cap = record.maxDurationMs;
      if (!Number.isSafeInteger(cap) || cap < 1 || cap > 86_400_000) return null;
      return { native: true, status: "running", startedAt, deadline: startedAt + cap };
    }
    const turn = record.turn, endedAt = typeof turn?.endedAt === "string" ? Date.parse(turn.endedAt) : NaN;
    if (record.status !== "terminal" || turn?.runId !== record.runId || turn.jobId !== record.jobId
      || turn.runtime !== "openclaw" || turn.assurance !== "runtime-reported" || turn.startedAt !== record.startedAt
      || !["completed", "stopped", "failed"].includes(turn.state) || !Number.isFinite(endedAt) || endedAt < startedAt) return null;
    const code = turn.state === "stopped" ? "native_stopped" : turn.state === "failed"
      ? (NATIVE_ERRORS.includes(turn.error?.code) ? `native_${turn.error.code}` : "native_failed") : null;
    return { native: true, status: "terminal", state: turn.state, code, endedAt, startedAt };
  }
  const result = record.result && typeof record.result === "object" ? record.result : null;
  const endedAt = Date.parse(result?.endedAt ?? "");
  const raw = typeof result?.end?.code === "string" ? result.end.code : null;
  const code = raw === null ? null : END_CODES.includes(raw) ? raw : "other_code";
  return {
    status: typeof record.status === "string" ? record.status : "unknown",
    state: typeof result?.state === "string" ? result.state : null,
    code: code ?? (result?.state === "failed" ? "our_side" : null),
    endedAt: Number.isFinite(endedAt) ? endedAt : mtimeMs,
    restartable: record.restartable === true,
    activeMs: Number(record.usage?.activeMs) || 0,
    limitMs: (Number(record.limits?.maxActiveMinutes) || 30) * 60_000,
    mtimeMs,
  };
}

export class RunWatch {
  constructor(stateRoot) {
    this.stateRoot = stateRoot;
    this.runsRoot = join(stateRoot, "runs");
    this.seen = new Map();          // runId -> { mtimeMs, brief }
    this.cronSeen = { mtimeMs: null, rows: [] };
  }

  // v1c Q2: native scheduled tasks have no run record; their failures (ids and end times only) are kept in the native
  // schedule store (openclaw-cron.mjs). Read again only when it changed; anything malformed adds nothing.
  cronFailures() {
    const path = join(this.stateRoot, "conversations", "openclaw-cron.json");
    let mtimeMs;
    try { mtimeMs = statSync(path).mtimeMs; } catch { this.cronSeen = { mtimeMs: null, rows: [] }; return []; }
    if (this.cronSeen.mtimeMs === mtimeMs) return this.cronSeen.rows;
    let store;
    try { store = JSON.parse(readFileSync(path, "utf8")); } catch { return this.cronSeen.rows; }   // mid-write: next time
    const rows = [], ids = new Set();
    for (const row of Array.isArray(store?.failures) ? store.failures.slice(-MAX_LISTED) : []) {
      const endedAt = typeof row?.endedAt === "string" ? Date.parse(row.endedAt) : NaN;
      if (!CRON_ID.test(row?.runId ?? "") || !Number.isFinite(endedAt) || ids.has(row.runId)) continue;
      ids.add(row.runId); rows.push({ runId: row.runId, endedAt });
    }
    this.cronSeen = { mtimeMs, rows };
    return rows;
  }

  briefs() {
    let ids = [];
    try { ids = readdirSync(this.runsRoot).filter((id) => RUN_ID.test(id) || NATIVE_ID.test(id)); } catch { return []; }
    const out = [];
    for (const id of ids) {
      const path = join(this.runsRoot, id, "run.json");
      let mtimeMs;
      try { mtimeMs = statSync(path).mtimeMs; } catch { this.seen.delete(id); continue; }
      const cached = this.seen.get(id);
      if (cached && cached.mtimeMs === mtimeMs) { out.push({ runId: id, ...cached.brief }); continue; }
      let record;
      try { record = JSON.parse(readFileSync(path, "utf8")); } catch { continue; }   // mid-write: next time
      if (!record || record.runId !== id) continue;
      const b = brief(record, mtimeMs);
      if (!b) { this.seen.delete(id); continue; }
      this.seen.set(id, { mtimeMs, brief: b });
      out.push({ runId: id, ...b });
    }
    return out;
  }

  summary(now = Date.now()) {
    const since = now - WATCH_HOURS * 3600_000;
    const view = { hours: WATCH_HOURS, done: 0, ended: {}, ourSide: [], overdue: [] };
    for (const r of this.briefs()) {
      if (r.status === "running") {
        const overdue = r.native ? r.startedAt <= now && now > r.deadline + GRACE_MS
          : r.activeMs + Math.max(0, now - r.mtimeMs) > r.limitMs + GRACE_MS;
        if (overdue) view.overdue.push(r.runId);
        continue;
      }
      // A run the cell stopped under and will not go on with (a restartable one goes on in the research slot).
      const code = r.status === "interrupted" ? (r.restartable ? null : "interrupted") : r.code;
      const ended = r.status === "terminal" || code === "interrupted";
      if (!ended || r.endedAt < since || r.endedAt > now) continue;
      // A runtime-reported answer is not an audited useful outcome; never add it to Tallis's done count.
      if (r.native && r.state === "completed") continue;
      if (r.state === "done") { view.done += 1; continue; }
      const key = code ?? "no_code";
      view.ended[key] = (view.ended[key] ?? 0) + 1;
      if (OUR_SIDE.includes(key)) view.ourSide.push({ runId: r.runId, code: key, at: r.endedAt });
    }
    for (const r of this.cronFailures()) {
      if (r.endedAt < since || r.endedAt > now) continue;
      view.ended.native_cron_failed = (view.ended.native_cron_failed ?? 0) + 1;
      view.ourSide.push({ runId: r.runId, code: "native_cron_failed", at: r.endedAt });
    }
    view.ourSide = view.ourSide.sort((a, b) => b.at - a.at || a.runId.localeCompare(b.runId)).slice(0, MAX_LISTED)
      .map(({ runId, code }) => ({ runId, code }));
    view.overdue = view.overdue.sort().slice(0, MAX_LISTED);
    let plan = null;
    try { plan = readPlan(this.stateRoot); } catch { /* no plan */ }
    return { ...view, paidBy: PAYERS.includes(plan?.paidBy) ? plan.paidBy : null };
  }
}
