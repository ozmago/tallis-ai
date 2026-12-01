// review-ask (lanes/review-ask.md): happy customers can say so where others search. After the customer's 3rd finished
// job (done with proof, decision 54: an action done on the page in a run that ended done), one short line under that
// job's end: "Would you review Tallis?", Review (the review link, a new tab) and Not now. Once per account; Not now hides
// it 30 days, then it comes once more, then never. Never during a running job, never under a job that did not finish,
// never in the first session (the first login session, for its first 24 hours). Off while the review link is empty.
// No reward, discount or invite is ever tied to a review.
//
// Kept in /data/conversations/review-ask.json: counts, times, run ids and a hash of the first session id; never customer
// text. The tester report reads the counts (asks shown, Review taps, Not now).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { DATA_ROOT } from "./your-data.mjs";

export const REVIEW_ASK_HIDE_MS = 30 * 24 * 3600_000;
// The line goes under a job that just ended while the chat was open, never under an old one far up the chat.
export const REVIEW_ASK_FRESH_MS = 10 * 60_000;
const NTH = 3;
const MAX_ASKS = 2;
// The first session: the first login session, until 24 hours after the first look (a phone stays signed in for weeks).
export const FIRST_SESSION_MS = 24 * 3600_000;
const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/;

// The review link: https only, else the line is off.
export function reviewUrlOf(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

// The jobs finished with proof, in the order they finished: { jobId, runId, at } (the run that ended done).
export function doneJobs(events) {
  const jobOfRun = new Map();
  const proved = new Set();
  const counted = new Set();
  const out = [];
  for (const event of events ?? []) {
    if (event?.type === "run_started" && event.runId && event.jobId) jobOfRun.set(event.runId, event.jobId);
    else if (event?.type === "receipt" && event.receipt?.state === "done" && event.receipt.jobId) proved.add(event.receipt.jobId);
    else if (event?.type === "run_ended" && event.state === "done") {
      const jobId = jobOfRun.get(event.runId);
      if (jobId && proved.has(jobId) && !counted.has(jobId)) { counted.add(jobId); out.push({ jobId, runId: event.runId, at: event.at }); }
    }
  }
  return out;
}

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
export function reviewAskCounts(state) {
  const c = state?.counts ?? {};
  return { shown: count(c.shown), review: count(c.review), notNow: count(c.notNow) };
}

const hashOf = (sid) => createHash("sha256").update(`review-ask:${sid}`).digest("hex");
export class ReviewAskStore {
  constructor({ dir = join(DATA_ROOT, "conversations"), now = () => Date.now(), url = null } = {}) {
    this.file = join(dir, "review-ask.json");
    this.now = now;
    this.url = reviewUrlOf(url);
  }

  read() {
    try {
      const value = JSON.parse(readFileSync(this.file, "utf8"));
      return value && typeof value === "object" ? value : {};
    } catch { return {}; }
  }

  write(value) {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }

  // The chat opened (GET): the first session and the first day are kept once. A cell that ran before this lane takes
  // its first day from the log's first event.
  seen(sessionId, eventLog = null) {
    const state = this.read();
    if (typeof state.firstAt === "string") return;
    const first = eventLog?.after?.(0)?.find((event) => Number.isFinite(Date.parse(event?.at)))?.at;
    const at = Math.min(this.now(), Number.isFinite(Date.parse(first)) ? Date.parse(first) : Infinity);
    this.write({ ...state, firstAt: new Date(at).toISOString(), firstSession: typeof sessionId === "string" && sessionId ? hashOf(sessionId) : null });
  }

  // The run the line sits under now, or null.
  current() {
    if (!this.url) return null;
    const state = this.read();
    return state.reviewed !== true && typeof state.runId === "string" ? state.runId : null;
  }

  // A job just ended done while the chat was open: the run the line goes under (this one), or null.
  claim({ runId, sessionId = null, eventLog = null, busy = false } = {}) {
    if (!this.url || typeof runId !== "string" || !RUN_ID.test(runId)) return null;
    const state = this.read();
    if (state.reviewed === true || count(state.asks) >= MAX_ASKS) return null;
    if (typeof state.runId === "string") return state.runId === runId ? runId : null;
    const now = this.now();
    if (typeof state.hiddenUntil === "number" && state.hiddenUntil > now) return null;
    if (busy) return null;
    // Never in the first session: another login session, or 24 hours after the first look.
    const firstAt = Date.parse(state.firstAt);
    const otherSession = typeof sessionId === "string" && sessionId !== "" && typeof state.firstSession === "string" && hashOf(sessionId) !== state.firstSession;
    if (!Number.isFinite(firstAt) || !(otherSession || now - firstAt >= FIRST_SESSION_MS)) return null;
    const jobs = doneJobs(eventLog?.after?.(0) ?? []);
    const index = jobs.findIndex((job) => job.runId === runId);
    if (index < NTH - 1) return null;
    const ended = Date.parse(jobs[index].at);
    if (!Number.isFinite(ended) || now - ended > REVIEW_ASK_FRESH_MS || ended > now + 60_000) return null;
    if (typeof state.hiddenUntil === "number" && ended < state.hiddenUntil) return null;
    const counts = reviewAskCounts(state);
    this.write({ ...state, runId, placedAt: new Date(now).toISOString(), asks: count(state.asks) + 1, counts: { ...counts, shown: counts.shown + 1 } });
    return runId;
  }

  // Review or Not now on the line under runId. False: no line there.
  answer(runId, answer) {
    if (answer !== "review" && answer !== "not_now") throw Object.assign(new Error("answer is review or not_now"), { statusCode: 400 });
    const state = this.read();
    if (typeof state.runId !== "string" || state.runId !== runId || state.reviewed === true) return false;
    const counts = reviewAskCounts(state);
    const { runId: _placed, placedAt: _at, ...rest } = state;
    if (answer === "review") this.write({ ...rest, reviewed: true, counts: { ...counts, review: counts.review + 1 } });
    else this.write({ ...rest, hiddenUntil: this.now() + REVIEW_ASK_HIDE_MS, counts: { ...counts, notNow: counts.notNow + 1 } });
    return true;
  }
}

// ---- the routes (customer, under /chat/ so both front doors pass it) ------------------------------------------------
//   GET  /chat/review-ask           -> { runId, url } (both null while there is no line)
//   POST /chat/review-ask/claim     { runId } -> { runId, url } (the run that just ended done; null: no line)
//   POST /chat/review-ask/answer    { runId, answer: "review" | "not_now" } -> { runId: null, url: null } | 404
export function isReviewAskRoute(pathname) {
  return pathname === "/chat/review-ask" || pathname === "/chat/review-ask/claim" || pathname === "/chat/review-ask/answer";
}

function send(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

export async function reviewAskRoute(request, response, url, { asks, eventLog = null, sessionId = null, busy = () => false, readJson }) {
  const view = (runId) => ({ runId: runId ?? null, url: runId ? asks.url : null });
  try {
    if (url.pathname === "/chat/review-ask") {
      if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
      if (asks.url) asks.seen(sessionId, eventLog);
      // Never during a running job (on any device): the line comes back with the next read.
      return send(response, 200, view(busy() ? null : asks.current()));
    }
    if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
    const body = await readJson(request);
    if (url.pathname === "/chat/review-ask/claim") {
      if (asks.url) asks.seen(sessionId, eventLog);
      return send(response, 200, view(asks.claim({ runId: body?.runId, sessionId, eventLog, busy: Boolean(busy()) })));
    }
    if (url.pathname === "/chat/review-ask/answer") {
      if (!asks.answer(body?.runId, body?.answer)) return send(response, 404, { error: "no review line there" });
      return send(response, 200, view(null));
    }
    return send(response, 404, { error: "not found" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    return send(response, status, { error: status === 500 ? "the review line could not be read" : error.message });
  }
}
