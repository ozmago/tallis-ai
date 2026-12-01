// Push notifications (lane push-notifications, contract 7q): WHEN the cell asks the control plane to ping its customer.
// The control plane holds the push keys and the device list; this cell holds only its notify token (signed by the
// control plane at each handoff, kept in /data/push, 600) and says "notify <kind>" with an event id:
//   - card: a card waits for the customer's yes (approval, plan, site allow, plan check) and no visible chat showed
//     it within PUSH_WAIT_MS;
//   - help: Tallis needs the customer in the live screen (sign in) and nobody opened it within PUSH_WAIT_MS;
//   - done: a run of LONG_RUN_MS or more ended (not stopped) and no visible chat showed its end within PUSH_WAIT_MS;
//   - limit: a run ended at the plan's limit, the same rule without the length;
//   - scheduled_failed: a scheduled native run failed; the same done preference and end key;
//   - job_failed: a long typed native turn failed; the same done preference and end key;
//   - done, too: a routine's run ended (ran or did not run), whatever its length (lane routines);
//   - expired: a card closed unanswered, nothing sent (approvals-bound; its run's done ping is not sent too).
//   A native (OpenClaw) turn's end counts as a run's end (nativeRunEnd, native-done-ping): "limit" when the key proxy
//   stopped it at the spend cap, and a schedule's turn as a routine's run.
// "Showed" is the notices rule (cell/server/notices.mjs): the chat posts the last seq it showed while its tab is
// visible (POST /notices/seen). Only an event's type and ids are read here: nothing of a card, a page or a summary.
// The control plane sends one ping per event id, so a retry here is safe; a lasting refusal (400, 401, 403, 404) is not
// tried again, a passing one (429, 5xx, no answer) at most MAX_TRIES times. After a restart, events younger than
// REPLAY_WINDOW_MS are looked at again (their ids make a second ping impossible). The seen seq and the live screen's last
// opening survive a restart in push's own file (seenPath, push-seen-file; the server keeps it beside the notify token), and
// the seq starts from at least the one the caller hands in (push-seen-b2: the mail notices' seq). A file that cannot be
// read is no seen point: the old rule, a ping rather than none.
import { createHash, createPublicKey, verify } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { nativeRunEnd, readSeen, writeSeen } from "./notices.mjs";

export const NOTIFY_TOKEN_PATH = "/data/push/notify-token";
export const PUSH_WAIT_MS = 30_000;
export const LONG_RUN_MS = 2 * 60_000;
export const REPLAY_WINDOW_MS = 60 * 60_000;
export const MAX_TRIES = 4;
export const RETRY_MS = 30_000;
const LASTING = new Set([400, 401, 403, 404]);

const idKey = (kind, id) => `${kind}:${createHash("sha256").update(String(id)).digest("hex").slice(0, 32)}`;

// A notify token of the control plane (n1, aud tallis-notify), for this tenant, unexpired, signed by one of the sign-in
// keys this cell trusts (signInKeyMap). The cell never trusts one it did not check.
export function checkNotifyToken(token, { signInKeys, tenantId, now = () => Date.now() }) {
  const parts = typeof token === "string" && token.length <= 1024 ? token.split(".") : [];
  if (!signInKeys || parts.length !== 3 || parts[0] !== "n1") return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const key = signInKeys.get(claims?.kid);
    if (!key || claims.aud !== "tallis-notify" || claims.tenantId !== tenantId || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now()) return false;
    return verify(null, Buffer.from(`n1.${parts[1]}`), key.type === "public" ? key : createPublicKey(key), Buffer.from(parts[2], "base64url"));
  } catch { return false; }
}

function readToken(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 2048) return null;
    const value = readFileSync(fd, "utf8").trim();
    return /^n1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value) ? value : null;
  } catch { return null; } finally { closeSync(fd); }
}

// The cell's side of the control plane's /api/push/*. The token is read at each call and never logged.
export class PushClient {
  constructor({ controlPlaneOrigin, tokenPath = NOTIFY_TOKEN_PATH, fetchImpl = (...args) => fetch(...args), timeoutMs = 8000, log = () => {} }) {
    Object.assign(this, { controlPlaneOrigin, tokenPath, fetchImpl, timeoutMs, log });
  }

  ready() { return this.controlPlaneOrigin !== null && readToken(this.tokenPath) !== null; }

  // The newest token from a handoff: written whole (600), so a crash leaves the old one or the new one.
  saveToken(token) {
    mkdirSync(dirname(this.tokenPath), { recursive: true, mode: 0o700 });
    const temporary = `${this.tokenPath}.${process.pid}.tmp`;
    writeFileSync(temporary, `${token}\n`, { mode: 0o600 });
    const fd = openSync(temporary, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, this.tokenPath);
  }

  // { status, body }; status 0 when the control plane did not answer. null when this cell cannot push yet.
  async call(method, path, body) {
    const token = readToken(this.tokenPath);
    if (this.controlPlaneOrigin === null || token === null) return null;
    try {
      const response = await this.fetchImpl(`${this.controlPlaneOrigin}${path}`, {
        method, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs),
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text().catch(() => "");
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { /* not JSON */ }
      return { status: response.status, body: parsed };
    } catch {
      return { status: 0, body: null };
    }
  }
}

export function openPushNotices({ eventLog, push, now = () => Date.now(), timers = { setTimeout, clearTimeout }, log = () => {}, waitMs = PUSH_WAIT_MS, retryMs = RETRY_MS, seenSeq: startSeen = 0, seenPath = null }) {
  let seenSeq = 0;
  let liveOpenedAt = -Infinity;
  let closed = false;
  const pending = new Map();   // key -> timer
  const done = new Set();      // keys this process has finished with (sent, refused or given up)
  const events = () => eventLog.after(0);
  const saved = seenPath ? readSeen(seenPath) : { seq: 0, liveOpenedAt: -Infinity };
  const start = Math.max(Number.isSafeInteger(startSeen) && startSeen > 0 ? startSeen : 0, saved.seq);
  if (start > 0) seenSeq = Math.min(start, events().at(-1)?.seq ?? 0);
  liveOpenedAt = saved.liveOpenedAt;
  const save = () => { if (seenPath) try { writeSeen(seenPath, { seq: seenSeq, liveOpenedAt }); } catch { /* kept in memory */ } };
  const atOf = (event) => Date.parse(event.at);
  const say = (line) => { try { log(line); } catch { /* a log line never stops the cell */ } };

  function later(key, atMs, work) {
    if (closed || pending.has(key)) return;
    const handle = timers.setTimeout(() => { pending.delete(key); if (!closed) work(); }, Math.max(0, atMs - now()));
    handle?.unref?.();
    pending.set(key, handle);
  }

  // `unknown`: what to do instead when the control plane does not take this kind (400), once.
  async function send(key, kind, still, tries = 1, unknown = null) {
    if (closed || done.has(key) || !still()) return;
    const answer = await push.call("POST", "/api/push/notify", { kind, eventId: key });
    if (answer === null) { done.add(key); return; }        // no sign-in or no token yet: nothing to ping
    if (answer.status === 200) { done.add(key); say(`push ${kind}: ${answer.body?.outcome ?? "?"}`); return; }
    if (LASTING.has(answer.status) || tries >= MAX_TRIES) {
      done.add(key);
      say(`push ${kind} not sent (${answer.status})`);
      if (answer.status === 400 && unknown) unknown();
      return;
    }
    later(`${key}#${tries}`, now() + retryMs * 2 ** (tries - 1), () => { void send(key, kind, still, tries + 1, unknown); });
  }

  // approvals-bound: a card that closed "expired" (nothing was sent), and the run that asked it.
  const runOfCard = (closing) => {
    const [needType, id] = closing.type === "plan_closed" ? ["plan_needed", closing.planId] : ["approval_needed", closing.proposalId];
    const needed = events().findLast((e) => e.type === needType && (needType === "plan_needed" ? e.plan?.planId : e.proposalId) === id);
    return typeof needed?.runId === "string" ? needed.runId : null;
  };
  const expiredCard = (e) => (e.type === "approval_closed" || e.type === "plan_closed") && e.answer === "expired";
  const runHadExpiredCard = (runId) => events().some((e) => expiredCard(e) && runOfCard(e) === runId);

  const closedCard = { approval_needed: ["approval_closed", "proposalId"], plan_needed: ["plan_closed", "planId"],
    site_allow_needed: ["site_allow_closed", "requestId"], plan_check_needed: ["plan_check_closed", "checkId"] };
  const cardId = (event) => (event.type === "plan_needed" ? event.plan?.planId : event[closedCard[event.type][1]]);
  const cardOpen = (event) => {
    const [closeType, field] = closedCard[event.type];
    const id = cardId(event);
    if (event.type === "approval_needed" && Date.parse(event.expiresAt) <= now()) return false;
    return !events().some((e) => e.type === closeType && e[field] === id);
  };
  const longRun = (ended) => {
    const started = events().find((e) => e.type === "run_started" && e.runId === ended.runId);
    return started !== undefined && atOf(ended) - atOf(started) >= LONG_RUN_MS;
  };
  const nativeKind = (event, native) => {
    const spend = typeof native.jobId === "string"
      ? events().findLast(e => e.type === "native_turn_spend" && e.jobId === native.jobId && e.seq < event.seq) : undefined;
    const limit = native.state === "failed" && (spend?.refused > 0 || event.runtimeTurn?.error?.code === "limit_reached");
    return limit ? "limit" : native.state === "failed" ? (native.scheduled ? "scheduled_failed" : "job_failed") : "done";
  };

  function onEvent(event, { replay = false } = {}) {
    if (replay && !(atOf(event) >= now() - REPLAY_WINDOW_MS)) return;
    if (closedCard[event.type]) {
      const id = cardId(event);
      if (typeof id !== "string") return;
      const key = idKey("card", id);
      later(key, atOf(event) + waitMs, () => { void send(key, "card", () => cardOpen(event) && seenSeq < event.seq); });
      return;
    }
    // approvals-bound: a card never disappears in silence. A control plane that does not know "expired" yet gets the
    // run's "done" ping instead (Jev push_shape 0.76), with the run's own id, so it is never pinged twice.
    if (expiredCard(event)) {
      const id = event.type === "plan_closed" ? event.planId : event.proposalId;
      if (typeof id !== "string") return;
      const runId = runOfCard(event);
      const key = idKey("expired", id);
      const instead = runId === null ? null : () => { const doneKey = idKey("done", runId); void send(doneKey, "done", () => seenSeq < event.seq); };
      later(key, atOf(event) + waitMs, () => { void send(key, "expired", () => seenSeq < event.seq, 1, instead); });
      return;
    }
    if (event.type === "help_needed") {
      const key = idKey("help", event.helpId);
      const open = () => !events().some((e) => e.type === "help_closed" && e.helpId === event.helpId) && liveOpenedAt < atOf(event);
      later(key, atOf(event) + waitMs, () => { void send(key, "help", open); });
      return;
    }
    // Lane routines: a routine's run ended (ran, or could not run): the customer did not just start it, so it pings even
    // when short. The id is its run's when it had one, so a long run's own ping and this one are one ping.
    if (event.type === "routine" && (event.state === "ran" || event.state === "not_run")) {
      const runId = event.jobId ? events().findLast((e) => e.type === "run_started" && e.jobId === event.jobId)?.runId : undefined;
      if (runId && runHadExpiredCard(runId)) return;   // its expired card's ping says it (approvals-bound, Codex review)
      const key = idKey("done", runId ?? `${event.routineId}#${event.seq}`);
      later(key, atOf(event) + waitMs, () => { void send(key, "done", () => seenSeq < event.seq); });
      return;
    }
    // native-done-ping: "limit" by the host's own rule for the spend line (failed, and its turn's total refused a call).
    const native = nativeRunEnd(event);
    if (native?.quiet) return;
    if (native && native.state !== "stopped") {
      const kind = nativeKind(event, native), limit = kind === "limit";
      if (!limit && !native.scheduled && !(native.lengthMs >= LONG_RUN_MS)) return;
      // A schedule's turns delivered late (the cron catching up after a restart) are old news: no ping for each.
      if (native.scheduled && !(native.endedAt >= now() - REPLAY_WINDOW_MS)) return;
      if (!limit && runHadExpiredCard(native.runId)) return;
      // Keep each failed typed turn's existing done key too: a recovered answer and replay stay one end.
      const key = idKey(native.scheduled || kind === "job_failed" ? "done" : kind, native.runId);
      const notify = () => {
        if (!native.scheduled) { void send(key, kind, () => seenSeq < event.seq); return; }
        const latest = events().findLast(e => nativeRunEnd(e)?.runId === native.runId) ?? event;
        const end = nativeRunEnd(latest);
        if (end.quiet || end.state === "stopped" || !(end.endedAt >= now() - REPLAY_WINDOW_MS)) return;
        // A recovered original result supersedes the observation's words, with the same full visibility delay.
        if (atOf(latest) + waitMs > now()) { later(key, atOf(latest) + waitMs, notify); return; }
        const currentKind = nativeKind(latest, end);
        if (currentKind !== "limit" && runHadExpiredCard(end.runId)) return;
        void send(key, currentKind, () => {
          const current = events().findLast(e => nativeRunEnd(e)?.runId === native.runId) ?? latest;
          return seenSeq < latest.seq && !nativeRunEnd(current).quiet;
        });
      };
      later(key, atOf(event) + waitMs, notify);
      return;
    }
    if (event.type === "run_ended" && event.state !== "stopped") {
      const limit = event.end?.code === "limit_reached";
      if (!limit && !longRun(event)) return;
      // Its expired card's ping already says why it ended (approvals-bound).
      if (!limit && runHadExpiredCard(event.runId)) return;
      const kind = limit ? "limit" : "done";
      const key = idKey(kind, event.runId);
      later(key, atOf(event) + waitMs, () => { void send(key, kind, () => seenSeq < event.seq); });
    }
  }

  for (const event of events()) { try { onEvent(event, { replay: true }); } catch { /* pings never stop the chat */ } }
  const unsubscribe = eventLog.subscribe((event) => { try { onEvent(event); } catch { /* as above */ } });

  return {
    // The chat showed events up to seq (POST /notices/seen).
    seen(seq) {
      if (!Number.isSafeInteger(seq) || seq <= seenSeq) return;
      const next = Math.min(seq, events().at(-1)?.seq ?? 0);
      if (next > seenSeq) { seenSeq = next; save(); }
    },
    // The live screen was opened (POST /live/open): a waiting help request needs no ping.
    liveOpened() { liveOpenedAt = now(); save(); },
    pendingChecks: () => pending.size,
    close() {
      closed = true;
      unsubscribe();
      for (const handle of pending.values()) timers.clearTimeout(handle);
      pending.clear();
    },
  };
}

// The chat's Settings row (customer routes): the cell forwards to the control plane with its notify token.
export const isPushRoute = (pathname) => pathname === "/settings/notifications" || pathname === "/settings/notifications/devices"
  || pathname === "/settings/notifications/devices/revoke";

const FORWARD = {
  "GET /settings/notifications": "/api/push/settings",
  "POST /settings/notifications": "/api/push/settings",
  "POST /settings/notifications/devices": "/api/push/devices",
  "POST /settings/notifications/devices/revoke": "/api/push/devices/revoke",
};

export async function pushRoute(request, response, url, push, { readJson, sendJson }) {
  const target = FORWARD[`${request.method} ${url.pathname}`];
  if (!target) { sendJson(response, 405, { error: "method not allowed" }); return; }
  const body = request.method === "POST" ? await readJson(request, 8192) : undefined;
  if (request.method === "POST" && (body === null || typeof body !== "object" || Array.isArray(body))) { sendJson(response, 400, { error: "a JSON object" }); return; }
  const answer = push ? await push.call(request.method, target, body) : null;
  // No token yet; a control plane without push keys (404); a token it no longer takes (401: expired, or the account is
  // not active). Each one ends with a sign-in or with the operator, never with a retry.
  if (answer === null || answer.status === 404 || answer.status === 401) {
    sendJson(response, 404, { code: "not_set_up", error: "Notifications start after your next sign-in." });
    return;
  }
  if (answer.status === 200 || answer.status === 400) { sendJson(response, answer.status, answer.body ?? {}); return; }
  sendJson(response, 502, { error: "Notifications could not be reached. Try again." });
}
