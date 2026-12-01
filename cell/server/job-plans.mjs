// One tap per job, one report at the end (decision 46, lane one-tap-job): the cell's side.
//   - the plan card as the chat sees it (lines, names, headlines and texts; never which lines were used),
//   - the follow-up a report answer starts (the option's own words, as a job with followUpOf; never the customer's words),
//   - per-job counts for the measure (customer taps, cards shown, cards in the middle of the job, one end report):
//     derived from the event log at each run's end and kept in conversations/job-metrics.json (counts and ids only).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function readJson(path) {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null; } catch { return null; }
}
function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

export const PLAN_ID = /^plan_[a-f0-9]{24}$/;
export const REPORT_ID = /^rep_[a-f0-9]{24}$/;
export const QUESTION_ID = /^q(?:[1-9]|10)$/;
export const OPTION_ID = /^o[1-4]$/;
export const LINE_ID = /^l(?:[1-9]|1[0-9]|20)$/;
const METRICS_MAX = 500;

// The card: only what the customer needs to decide. The broker's spend record (`used`) stays out (integrator, 3g).
export function planForChat(plan) {
  const { used: _used, ...rest } = plan;
  return {
    ...rest,
    lines: plan.lines.map((l) => ({ lineId: l.lineId, kind: l.kind, canonicalTarget: l.canonicalTarget, name: l.name,
      ...(l.headline ? { headline: l.headline } : {}), ...(l.text !== undefined ? { text: l.text, textSha256: l.textSha256 } : {}) })),
  };
}

// keep from a request body: absent = every line; else 1..20 distinct line ids. Anything else: null (refused).
export function cleanKeep(keep) {
  if (keep === undefined) return undefined;
  if (!Array.isArray(keep) || keep.length < 1 || keep.length > 20 || keep.some((k) => typeof k !== "string" || !LINE_ID.test(k))) return null;
  return [...new Set(keep)];
}

// The report question's option a tap answers, from the run's own run_ended event (never from the request's words).
export function reportOption(events, { reportId, questionId, optionId }) {
  if (!REPORT_ID.test(String(reportId)) || !QUESTION_ID.test(String(questionId)) || !OPTION_ID.test(String(optionId))) return null;
  const ended = events.findLast((e) => e.type === "run_ended" && e.report?.reportId === reportId);
  const question = ended?.report?.questions?.find((q) => q.questionId === questionId);
  const option = question?.options?.find((o) => o.optionId === optionId);
  return option && typeof option.followUp === "string" && option.followUp.trim() ? { ended, question, option } : null;
}

// ---- the measure (compass rule 3) -------------------------------------------------------------------------------
const CARD_TYPES = new Set(["approval_needed", "plan_needed", "help_needed", "site_allow_needed", "plan_check_needed", "table_proposed"]);

// One job's counts from the log: taps the customer made for it, cards it showed, cards in the middle of the job (every
// card but its one plan card), whether it ended with one end report, and its sends. Ids and counts only.
export function jobCounts(events, jobId) {
  const runs = new Set(events.filter((e) => e.type === "run_started" && e.jobId === jobId).map((e) => e.runId));
  const proposals = new Set();
  const helps = new Set();
  const plans = new Set();
  const allows = new Set();
  const contacts = new Set();
  let cards = 0;
  let planCards = 0;
  let taps = 0;
  let report = 0;
  let sends = 0;
  for (const e of events) {
    const mine = (e.runId && runs.has(e.runId)) || e.jobId === jobId;
    if (CARD_TYPES.has(e.type) && mine) {
      cards += 1;
      if (e.type === "approval_needed") proposals.add(e.proposalId);
      if (e.type === "help_needed") helps.add(e.helpId);
      if (e.type === "plan_needed") { planCards += 1; plans.add(e.plan?.planId); }
      if (e.type === "site_allow_needed") allows.add(e.requestId);
    }
    if (e.type === "contact_closed" && e.jobId === jobId && e.answer === "used") contacts.add(e.contactId);
    // A tap is the customer's own answer; an expiry, the cell's auto-answer (contact_approval_used) or a stop is not.
    if (e.type === "approval_closed" && proposals.has(e.proposalId) && (e.answer === "approved" || e.answer === "rejected")
      && !events.some((x) => x.type === "contact_approval_used" && x.proposalId === e.proposalId)) taps += 1;
    if (e.type === "plan_closed" && plans.has(e.planId) && (e.answer === "approved" || e.answer === "rejected")) taps += 1;
    if (e.type === "help_closed" && helps.has(e.helpId) && e.reason === "handed_back") taps += 1;
    if (e.type === "site_allow_closed" && allows.has(e.requestId) && (e.answer === "allowed" || e.answer === "not_now")) taps += 1;
    if (e.type === "plan_check_closed" && e.jobId === jobId && (e.answer === "start" || e.answer === "not_now")) taps += 1;
    if (e.type === "run_ended" && runs.has(e.runId) && e.report) report += 1;
    if (e.type === "receipt" && e.receipt?.jobId === jobId && e.receipt.state === "done") sends += 1;
  }
  // The contact card's Send that started this job was the customer's tap for it (decision 44).
  taps += contacts.size;
  return { jobId, taps, cards, midJobCards: cards - Math.min(planCards, 1), endReport: report === 1, sends };
}

export class JobMetrics {
  constructor(stateRoot) {
    this.path = join(stateRoot, "conversations", "job-metrics.json");
    this.followUpsPath = join(stateRoot, "conversations", "follow-up-jobs.json");
  }
  // Review F4: the jobs started from an end report's answer (their text is the agent's words), kept on disk.
  followUps() { const v = readJson(this.followUpsPath); return Array.isArray(v?.jobs) ? v.jobs : []; }
  noteFollowUp(jobId) {
    if (this.isFollowUp(jobId)) return;
    writeJsonAtomic(this.followUpsPath, { jobs: [...this.followUps(), jobId].slice(-2000) });
  }
  isFollowUp(jobId) { return typeof jobId === "string" && this.followUps().includes(jobId); }
  list() { const v = readJson(this.path); return Array.isArray(v?.jobs) ? v.jobs : []; }
  // At a run's end: the job's counts as they are now (a later run of the same job replaces them).
  note(events, jobId, at = new Date().toISOString()) {
    if (typeof jobId !== "string" || !jobId) return null;
    const counts = { ...jobCounts(events, jobId), at };
    const jobs = [...this.list().filter((j) => j.jobId !== jobId), counts].slice(-METRICS_MAX);
    writeJsonAtomic(this.path, { jobs });
    return counts;
  }
  // Per job on average, over the jobs kept: what the lane's measure reads (taps per job, mid-job cards per job, the share
  // of jobs that ended with one report).
  summary() {
    const jobs = this.list();
    const n = jobs.length;
    const mean = (k) => (n ? jobs.reduce((s, j) => s + (Number(j[k]) || 0), 0) / n : 0);
    return { jobs: n, tapsPerJob: mean("taps"), midJobCardsPerJob: mean("midJobCards"), endReportShare: n ? jobs.filter((j) => j.endReport).length / n : 0 };
  }
}
