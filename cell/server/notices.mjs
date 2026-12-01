// Notices (lanes/notices.md, change 1): WHEN the cell emails its customer. What leaves, to whom and how often
// is packages/mail's MailNoticer (one fixed line per kind and a link; 30 minutes per kind; 10 a day).
//   - An approval card waits 10 minutes and no chat showed it  -> "approval" (with how many cards wait).
//   - Help is needed and nobody opened the live screen in 10 minutes -> "help".
//   - An "Allow?" card (history lane) waits 10 minutes and no chat showed it -> "site_allow" (no site named).
//   - A stop: the stop latch -> "stop"; an outcome the broker could not confirm -> "unknown_outcome";
//     a site stopped for the day -> "site_stop". At once.
//   - A run of 10 minutes or more ends (not stopped, not a job that came by email: that one gets its reply) and
//     no chat showed its end within 2 minutes -> "finished". A native (OpenClaw) turn's end counts as a run's end
//     (nativeRunEnd: native-done-ping).
//   - Low AI credit (keys-and-spend lane): after a run ends, at most once an hour, the cell's own key with under a
//     fifth of its monthly limit left -> "low_credit", one a UTC day (cell/server/credit.mjs).
//   - The week (weekly-summary lane): Monday 08:00 in the customer's time zone (else UTC), when the week before had at
//     least one job done -> "week", keyed by that week's ISO id, so never two. A cell that was off at 08:00 sends it at
//     its next start that week; a week with no job done sends nothing (no nudge, decision 12b).
// "Showed" (Jev seen_rule: a visible chat acknowledges, 0.37: my call): the chat, while its tab is visible,
// posts the last event seq it showed (POST /notices/seen). A tab left open in the background acknowledges
// nothing, so it cannot hide a waiting card. The acknowledged seq is on disk, so a restart keeps it.
// Only the event's type and ids are read here: no card text, reason, summary or name reaches MailNoticer, with one
// exception (trust-small, NA-06): the name the customer gave the agent whose card, help request or job it is (agentOf,
// null while they have one agent), as `agent` beside the count, read when the mail is built like the count. An approval
// mail names it only while exactly one card waits. packages/mail decides whether and how it goes in the mail.
import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { CREDIT_CHECK_MS, isLow, utcDay } from "./credit.mjs";
import { nextAt, validZone } from "./routines.mjs";
import { weekJobsDone } from "./value.mjs";
import { weekOf } from "./week.mjs";

export const NOTICE_WAIT_MS = 10 * 60_000;
export const LONG_RUN_MS = 10 * 60_000;           // Jev long_run: 10 minutes, 0.73
export const FINISHED_GRACE_MS = 2 * 60_000;
// After a restart, stops and run ends younger than this are looked at again (their keys make a second mail
// impossible); open cards until they expire, open help requests for a day.
export const REPLAY_WINDOW_MS = 60 * 60_000;
export const HELP_REPLAY_MS = 24 * 3600_000;
export const WEEK_MAIL_TIME = "08:00";
// The week's timer looks again at least this often (a long timer can drift across a host's sleep).
export const WEEK_RECHECK_MS = 6 * 3600_000;

// native-done-ping: a native (OpenClaw) turn ends as the agent_message carrying runtimeTurn, never a run_ended (the
// contract); the finished mail and the phone pings (push.mjs) read it as its run's end: its ids, state and length, never
// its text. An unreadable time gives no length, so never a long turn; nor does a turn a restart cut off (its end is the
// recovery's time, so the cell's downtime would count as work). A schedule's turn has openclaw-cron.mjs's run id.
// Its empty completed receipt settles a quiet trigger observation; it is not a reply or a reason to notify.
export function nativeRunEnd(event) {
  const turn = event.type === "agent_message" ? event.runtimeTurn : undefined;
  if (turn?.runtime !== "openclaw" || turn.assurance !== "runtime-reported" || typeof turn.runId !== "string" || !turn.runId
    || turn.runId !== event.runId) return null;
  const lengthMs = turn.error?.code === "interrupted" ? NaN : Date.parse(turn.endedAt) - Date.parse(turn.startedAt);
  return { runId: turn.runId, jobId: turn.jobId, state: turn.state, lengthMs, endedAt: Date.parse(turn.endedAt), scheduled: turn.runId.startsWith("oc_cron_"),
    ...(turn.state === "completed" && turn.runId.startsWith("oc_cron_") && event.text === "" ? { quiet: true } : {}) };
}

const idKey = (kind, id) => `${kind}:${createHash("sha256").update(String(id)).digest("hex").slice(0, 32)}`;

// push-seen-file: the phone pings (push.mjs) keep their own seen point the same way, beside the notify token.
export function readSeen(path) {
  try {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    const seq = Number.isSafeInteger(saved?.seq) && saved.seq >= 0 ? saved.seq : 0;
    const liveOpenedAt = Number.isFinite(saved?.liveOpenedAt) ? saved.liveOpenedAt : -Infinity;
    return { seq, liveOpenedAt };
  } catch { return { seq: 0, liveOpenedAt: -Infinity }; }
}

// The acknowledged seq and when the live screen was last opened (review N-04: a restart keeps both).
export function writeSeen(path, { seq, liveOpenedAt }) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ seq, ...(Number.isFinite(liveOpenedAt) ? { liveOpenedAt } : {}) })}\n`, { mode: 0o600 });
  const fd = openSync(temporary, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
}

export function openCellNotices({
  eventLog,
  noticer,                      // packages/mail MailNoticer
  seenPath,                     // where the acknowledged seq lives (/data/mail/notices/seen.json)
  isEmailRun = () => false,     // a run whose job came by email (it gets its reply instead)
  now = () => Date.now(),
  timers = { setTimeout, clearTimeout },
  log = () => {},
  creditProbe = null,           // keyCreditProbe (credit.mjs): the cell's own key, { limit, remaining } or null
  agentOf = () => null,         // trust-small (NA-06): runId -> the name of that run's agent, or null
  timeZone = null,              // the customer's IANA zone (config.json timeZone), for the week's mail; else UTC
}) {
  let { seq: seenSeq, liveOpenedAt } = existsSync(seenPath) ? readSeen(seenPath) : { seq: 0, liveOpenedAt: -Infinity };
  const save = () => { try { writeSeen(seenPath, { seq: seenSeq, liveOpenedAt }); } catch { /* kept in memory */ } };
  let closed = false;
  const pending = new Map();    // key -> timer
  let work = Promise.resolve();

  const events = () => eventLog.after(0);
  const lastSeq = () => eventLog.after(0).at(-1)?.seq ?? 0;
  const atOf = (event) => Date.parse(event.at);

  // still: whether the event still needs a mail. Asked now, and again by the noticer right before the
  // send (review N-03: a card closed, or a chat showed it, while the mail waited behind another).
  // A name that cannot be read is no name: a notice never fails for it.
  const nameOf = (runId) => { try { const name = agentOf(runId); return typeof name === "string" && name ? name : null; } catch { return null; } };

  function send(key, kind, { count = 1, still = () => true, agent = null } = {}) {
    if (closed || !still()) return;
    work = work.then(async () => {
      const outcome = await noticer.notify({ key, kind, count, still: () => !closed && still(), ...(agent ? { agent } : {}) });
      if (outcome.errorCode) {
        try { log(`notice failed: ${outcome.errorCode} (${kind})`); } catch { /* a log line never stops the cell */ }
      }
    }).catch(() => {
      try { log(`notice failed: Unknown (${kind})`); } catch { /* as above */ }
    });
  }

  function schedule(key, atMs, check) {
    if (closed || pending.has(key)) return;
    const handle = timers.setTimeout(() => {
      pending.delete(key);
      if (!closed) check();
    }, Math.max(0, atMs - now()));
    handle?.unref?.();
    pending.set(key, handle);
  }

  const cardClosed = (proposalId) => events().some((e) => e.type === "approval_closed" && e.proposalId === proposalId);
  const cardOpen = (card) => !cardClosed(card.proposalId) && !(Date.parse(card.expiresAt) <= now());

  function checkCard(card) {
    // The cards still waiting (a count only; nothing of what they say), counted when the mail is built.
    const waiting = () => new Set(events().filter((e) => e.type === "approval_needed" && cardOpen(e)).map((e) => e.proposalId)).size;
    send(idKey("approval", card.proposalId), "approval", {
      count: () => Math.max(1, waiting()),
      still: () => cardOpen(card) && seenSeq < card.seq,
      agent: () => (waiting() <= 1 ? nameOf(card.runId) : null),
    });
  }

  function checkHelp(help) {
    send(idKey("help", help.helpId), "help", {
      still: () => !events().some((e) => e.type === "help_closed" && e.helpId === help.helpId) && liveOpenedAt < atOf(help),
      agent: () => nameOf(help.runId),
    });
  }

  function checkFinished(ended) {
    send(idKey("finished", ended.runId), "finished", { still: () => seenSeq < ended.seq, agent: () => nameOf(ended.runId) });
  }

  // At most one probe an hour, never two at once; a low key gets one notice a day.
  let lastCreditCheck = -Infinity;
  let checkingCredit = false;
  function checkCredit() {
    if (!creditProbe || checkingCredit || now() - lastCreditCheck < CREDIT_CHECK_MS) return;
    lastCreditCheck = now();
    checkingCredit = true;
    Promise.resolve().then(creditProbe).then((credit) => {
      if (isLow(credit ?? null)) send(idKey("low_credit", utcDay(now())), "low_credit");
    }).catch(() => undefined).finally(() => { checkingCredit = false; });
  }

  // The week's mail: due from Monday 08:00 of this week; about the week before; once (its key). Then the next look.
  const zone = validZone(timeZone) ?? "UTC";
  const mondayMail = { days: ["mon"], time: WEEK_MAIL_TIME, timeZone: zone };
  let weekTimer = null;
  function checkWeek() {
    weekTimer = null;
    if (closed) return;
    const nowMs = now();
    const week = weekOf(nowMs, zone);
    if (nowMs >= nextAt(mondayMail, week.start - 1)) {
      const before = weekOf(week.start - 1, zone);
      if (weekJobsDone(events(), before) > 0) send(`week:${before.id}`, "week");
    }
    weekTimer = timers.setTimeout(checkWeek, Math.max(0, Math.min(nextAt(mondayMail, nowMs) - nowMs, WEEK_RECHECK_MS)));
    weekTimer?.unref?.();
  }

  function longRun(ended) {
    const started = events().find((e) => e.type === "run_started" && e.runId === ended.runId);
    return started !== undefined && atOf(ended) - atOf(started) >= LONG_RUN_MS;
  }

  function onEvent(event, { replay = false } = {}) {
    const recent = !replay || atOf(event) >= now() - REPLAY_WINDOW_MS;
    switch (event.type) {
      case "approval_needed":
        if (replay && !cardOpen(event)) return;
        schedule(idKey("approval", event.proposalId), atOf(event) + NOTICE_WAIT_MS, () => checkCard(event));
        return;
      case "site_allow_needed": {
        const open = () => !events().some((e) => e.type === "site_allow_closed" && e.requestId === event.requestId);
        if (replay && !open()) return;
        schedule(idKey("site_allow", event.requestId), atOf(event) + NOTICE_WAIT_MS, () => send(idKey("site_allow", event.requestId), "site_allow", {
          still: () => open() && seenSeq < event.seq,
        }));
        return;
      }
      case "help_needed":
        if (replay && atOf(event) < now() - HELP_REPLAY_MS) return;
        schedule(idKey("help", event.helpId), atOf(event) + NOTICE_WAIT_MS, () => checkHelp(event));
        return;
      case "stopped":
        if (!recent) return;
        if (Array.isArray(event.unresolvedAttempts) && event.unresolvedAttempts.length > 0) send(idKey("unknown_outcome", event.seq), "unknown_outcome");
        else send(idKey("stop", event.seq), "stop");
        return;
      case "site_stopped":
        if (recent) send(idKey("site_stop", event.seq), "site_stop");
        return;
      case "run_ended":
        if (!replay) checkCredit();
        if (!recent || event.state === "stopped" || !longRun(event) || isEmailRun(event.runId)) return;
        schedule(idKey("finished", event.runId), atOf(event) + FINISHED_GRACE_MS, () => checkFinished(event));
        return;
      case "agent_message": {
        const native = nativeRunEnd(event);
        if (!native || native.quiet) return;
        if (!replay) checkCredit();
        if (!recent || native.state === "stopped" || !(native.lengthMs >= LONG_RUN_MS) || isEmailRun(native.runId)) return;
        schedule(idKey("finished", native.runId), atOf(event) + FINISHED_GRACE_MS, () => checkFinished({ runId: native.runId, seq: event.seq }));
        return;
      }
      default:
    }
  }

  for (const record of noticer.recoverPending()) {
    try { log(`notice unknown after restart (${record.kind})`); } catch { /* as above */ }
  }
  for (const event of events()) onEvent(event, { replay: true });
  const unsubscribe = eventLog.subscribe((event) => { try { onEvent(event); } catch { /* notices never stop the chat */ } });
  try { checkWeek(); } catch { /* notices never stop the chat */ }

  return {
    // POST /notices/seen: the last seq a visible chat showed. Clamped to the log; only ever moves forward.
    seen(seq) {
      if (!Number.isSafeInteger(seq) || seq < 0) return false;
      const next = Math.min(seq, lastSeq());
      if (next > seenSeq) {
        seenSeq = next;
        save();
      }
      return true;
    },
    // POST /live/open succeeded: a help request waiting now counts as opened.
    liveOpened() { liveOpenedAt = now(); save(); },
    get seenSeq() { return seenSeq; },
    pendingChecks: () => pending.size,
    drain: () => work,
    close() {
      closed = true;
      unsubscribe();
      for (const handle of pending.values()) timers.clearTimeout(handle);
      pending.clear();
      if (weekTimer) timers.clearTimeout(weekTimer);
    },
  };
}
