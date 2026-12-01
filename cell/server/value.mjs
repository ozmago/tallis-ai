// Problems solved, not activity (value-counts lane, decision 12; weekly-summary lane): the jobs, their ends, their sends
// and their approval cards, read from the chat's own event log. Shared by the operator's report (cell/tester-data.mjs,
// counts only) and the customer's "Your week" card and mail (cell/server/week.mjs, cell/server/notices.mjs).
// Only the card, which stays inside the customer's own cell, shows a job's title: the start of the customer's own words
// that started it. Never page text, a draft, a target or a name.
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Jobs from run_started: those whose first run started inWindow are counted; the state is the last run's end.
// A job: { jobId, counted, firstAt, lastRun, end, endedAt, sent, cards: [answers of its cards, in order] }.
export function jobRecords(all, inWindow = () => true) {
  const jobOfRun = new Map();
  const jobs = new Map();
  for (const e of all) {
    if (e.type !== "run_started" || !e.runId || !e.jobId) continue;
    jobOfRun.set(e.runId, e.jobId);
    const job = jobs.get(e.jobId) ?? { jobId: e.jobId, counted: inWindow(e.at), firstAt: e.at, lastRun: null, end: null, endedAt: null, sent: false, cards: [] };
    job.lastRun = e.runId;
    job.end = null;
    job.endedAt = null;
    jobs.set(e.jobId, job);
  }
  for (const e of all) {
    if (e.type === "run_ended") {
      const job = jobs.get(jobOfRun.get(e.runId));
      if (job && job.lastRun === e.runId) { job.end = e.state; job.endedAt = e.at; }
    }
    if (e.type === "receipt" && e.receipt?.state === "done") { const job = jobs.get(e.receipt.jobId); if (job) job.sent = true; }
  }
  return { jobs, jobOfRun };
}

// Approval cards asked inWindow, joined to their answer by proposalId and to their job by runId (each answer is pushed
// onto its job's cards). An edit on the card is a no plus a new draft (approval_closed has no "edited").
export function cardOutcomes(all, inWindow, { jobs, jobOfRun }) {
  const answers = new Map();
  // reject-reason: a reject the customer said why on (approval_closed.withReason, a flag; the words are never in events).
  const withReason = new Set();
  for (const e of all) {
    if (e.type !== "approval_closed" || !e.proposalId) continue;
    answers.set(e.proposalId, e.answer);
    if (e.answer === "rejected" && e.withReason === true) withReason.add(e.proposalId);
  }
  const cards = { approved: 0, rejected: 0, expired: 0, open: 0, unlinked: 0 };
  let rejectedWithReason = 0;
  for (const e of all) {
    if (e.type !== "approval_needed" || !inWindow(e.at)) continue;
    const answer = answers.get(e.proposalId);
    if (answer === "approved" || answer === "rejected" || answer === "expired") cards[answer]++; else cards.open++;
    if (answer === "rejected" && withReason.has(e.proposalId)) rejectedWithReason++;
    const job = jobs.get(jobOfRun.get(e.runId));
    if (!job) { cards.unlinked++; continue; }
    if (answer) job.cards.push(answer);
  }
  return { cards, rejectedWithReason };
}

// ---- the week ---------------------------------------------------------------------------------------------------
export const WEEK_TITLES = 10;          // the card lists at most this many jobs and sends; the rest are a count
const TITLE_MAX = 80;

// The start of the customer's own words that started the job (job_<x> was started by msg_<x>), or null.
function titleOf(all, jobId) {
  const messageId = `msg_${String(jobId ?? "").slice(4)}`;
  const text = all.findLast((e) => e.type === "customer_message" && e.messageId === messageId)?.text;
  const line = typeof text === "string" ? (text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? "") : "";
  if (!line) return null;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

// The kind of what was sent, for the highlight's noun: messages, invitations, or other actions.
function sentNoun(kinds) {
  if (kinds.length && kinds.every((k) => k === "linkedin.message")) return "messages";
  if (kinds.length && kinds.every((k) => k === "linkedin.connect" || k === "linkedin.connect_note")) return "invitations";
  return "actions";
}

const spanOf = ({ start, end }) => (at) => { const ms = Date.parse(at); return Number.isFinite(ms) && ms >= start && ms < end; };
const runJobs = (all) => new Map(all.filter((e) => e.type === "run_started" && e.runId && e.jobId).map((e) => [e.runId, e.jobId]));

// The jobs done in the week: a job whose last run to end inside the week ended done (a job done on Sunday and taken up
// again on Monday still counts for its Sunday). [{ jobId, at }], in the order they finished.
function doneInWeek(all, inWeek, jobOfRun = runJobs(all)) {
  const last = new Map();
  for (const e of all) {
    if (e.type !== "run_ended" || !inWeek(e.at)) continue;
    const jobId = jobOfRun.get(e.runId);
    if (jobId) last.set(jobId, { jobId, state: e.state, at: e.at });
  }
  return [...last.values()].filter((j) => j.state === "done").sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// The week from start (inclusive) to end (exclusive), in ms, as of now: what Tallis finished, what the customer approved,
// what was sent with a receipt, and what still waits now. highlight: the one large line, picked by fixed code, first match
// wins (lanes/weekly-summary.md): (a) "drafts": every draft (approval card) asked this week was approved as Tallis wrote
// it, on its first card, and its job sent with a receipt this week; at least 2; (b) "sent": confirmed sends; (c) "jobs":
// jobs done. Counts only in the highlight. A week with no job done has no summary (null): no card and no mail.
export function weekSummary(all, { start, end, now = end }) {
  const inWeek = spanOf({ start, end });
  const jobOfRun = runJobs(all);
  const done = doneInWeek(all, inWeek, jobOfRun);
  if (done.length === 0) return null;

  const sends = all.filter((e) => e.type === "receipt" && e.receipt?.state === "done" && inWeek(e.receipt.at ?? e.at))
    .map((e) => ({ jobId: e.receipt.jobId, kind: e.receipt.kind, at: e.receipt.at ?? e.at }));
  const sentJobs = new Set(sends.map((s) => s.jobId));

  // Drafts: the cards asked this week. An edit on a card is a no plus a new draft, so one edit breaks "as written"; a
  // card still open or expired does too.
  const answers = new Map(all.filter((e) => e.type === "approval_closed" && e.proposalId).map((e) => [e.proposalId, e.answer]));
  const drafts = all.filter((e) => e.type === "approval_needed" && inWeek(e.at));
  const asWritten = drafts.length >= 2 && drafts.every((e) => answers.get(e.proposalId) === "approved" && sentJobs.has(jobOfRun.get(e.runId)));
  const draftsApproved = all.filter((e) => e.type === "approval_closed" && e.answer === "approved" && inWeek(e.at)).length;

  // What waits now: approval cards not answered and not expired; help requests not closed.
  const openCards = new Set(all.filter((e) => e.type === "approval_needed" && !answers.has(e.proposalId) && !(Date.parse(e.expiresAt) <= now)).map((e) => e.proposalId)).size;
  const closedHelp = new Set(all.filter((e) => e.type === "help_closed").map((e) => e.helpId));
  const openHelp = new Set(all.filter((e) => e.type === "help_needed" && !closedHelp.has(e.helpId)).map((e) => e.helpId)).size;

  let highlight;
  if (asWritten) highlight = { kind: "drafts", count: drafts.length };
  else if (sends.length > 0) highlight = { kind: "sent", count: sends.length, noun: sentNoun(sends.map((s) => s.kind)) };
  else highlight = { kind: "jobs", count: done.length };

  return {
    highlight,
    jobsDone: done.length,
    jobs: done.slice(0, WEEK_TITLES).map((j) => ({ jobId: j.jobId, title: titleOf(all, j.jobId), at: j.at })),
    draftsApproved,
    sent: sends.length,
    sends: sends.slice(0, WEEK_TITLES).map((s) => ({ jobId: s.jobId, title: titleOf(all, s.jobId), kind: s.kind, at: s.at })),
    waiting: { cards: openCards, help: openHelp },
  };
}

// The jobs done in the week, a count only (the mail's rule: a week with no job sends nothing).
export const weekJobsDone = (all, week) => doneInWeek(all, spanOf(week)).length;


// The card's own record (/data/conversations/week-card.json): the weeks whose card a visible chat showed, and when.
export const weekCardPath = (dataDir) => join(dataDir, "conversations", "week-card.json");
export function readWeekCards(dataDir) {
  try {
    const value = JSON.parse(readFileSync(weekCardPath(dataDir), "utf8"));
    return Array.isArray(value?.seen) ? value.seen.filter((s) => typeof s?.week === "string" && typeof s?.at === "string") : [];
  } catch { return []; }
}

// value counts: the week cards shown in the window (does anyone open it?).
export function weekCardsSeen(dataDir, inWindow) {
  return readWeekCards(dataDir).filter((s) => inWindow(s.at)).length;
}
