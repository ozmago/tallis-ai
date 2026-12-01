// outcome-signals lane (decision 12): what the customer did with a job's work, as counts. One line per job and signal in
// <data>/conversations/outcomes.jsonl: { at, signal, jobId }. Never a text, a file name, a link or a page: the signal is
// from a closed list and the job id is checked, so nothing else can reach the file. tester-data.mjs joins the lines to
// the run records (model, skill, A/B arm) for the weekly line.
//
//   shared             a share link made for the job (share-result), or its answer, card or file handed to the share sheet
//   downloaded         a file the job made, downloaded or saved (docs-out: a PDF, a document)
//   copied             the job's answer copied with Copy
//   card_used          a contact card's draft sent as the run wrote it
//   card_used_edited   a contact card's draft sent after the customer changed it
//
// (Approval cards approved, edited or rejected come from the chat's own events; tester-data counts them there.)
//
// The chat posts the first three: POST /chat/outcome { signal, runId | fileId | jobId }. The cell finds the job itself (a run it
// started, a file a job made); anything else is dropped without an error, so a tap never fails for a count.
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { NATIVE_ID } from "./run-watch.mjs";

export const OUTCOMES_FILE = join("conversations", "outcomes.jsonl");
export const CHAT_SIGNALS = ["shared", "downloaded", "copied"];
export const SIGNALS = [...CHAT_SIGNALS, "card_used", "card_used_edited"];
export const MAX_LINES = 100_000;
const JOB_ID = /^job_[A-Za-z0-9_-]{1,80}$/;
const RUN_ID = /^run_[A-Za-z0-9]{1,64}$/;
// A native customer turn (F7, 2026-11-05) has its run_started too, so its job is found the same way. A schedule's
// (oc_cron_) has none, and its usefulness is routine_delivered, not a keep: it stays dropped.
const isRunId = (id) => RUN_ID.test(id) || NATIVE_ID.test(id);
const FILE_ID = /^file_[a-f0-9]{24}$/;

function readAll(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("the outcomes file is not a regular file");
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const read = readSync(fd, buffer, offset, stat.size - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally { closeSync(fd); }
}

// Only well-formed lines: a known signal, a job id, an ISO time. A torn or foreign line is skipped.
export function readOutcomes(dataDir) {
  return readAll(join(dataDir, OUTCOMES_FILE)).split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    let row;
    try { row = JSON.parse(line); } catch { return []; }
    if (!SIGNALS.includes(row?.signal) || !JOB_ID.test(String(row.jobId)) || !Number.isFinite(Date.parse(row.at))) return [];
    return [{ at: row.at, signal: row.signal, jobId: row.jobId }];
  });
}

export class OutcomeSignals {
  constructor({ dataDir, now = () => Date.now() }) {
    this.dataDir = dataDir;
    this.path = join(dataDir, OUTCOMES_FILE);
    this.now = now;
    this.seen = null;   // "signal job" already written (loaded once)
  }

  // Once per job and signal: a second copy of the same answer is the same signal. True when a line was written.
  record(signal, jobId) {
    if (!SIGNALS.includes(signal) || !JOB_ID.test(String(jobId))) return false;
    this.seen ??= new Set(readOutcomes(this.dataDir).map((r) => `${r.signal} ${r.jobId}`));
    const key = `${signal} ${jobId}`;
    if (this.seen.has(key) || this.seen.size >= MAX_LINES) return false;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const fd = openSync(this.path, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
      const { size } = fstatSync(fd);
      const last = Buffer.alloc(1);
      const torn = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
      writeSync(fd, `${torn ? "\n" : ""}${JSON.stringify({ at: new Date(this.now()).toISOString(), signal, jobId })}\n`);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    this.seen.add(key);
    return true;
  }
}

// ------------------------------------------------------------------------------------------ the week
// The weekly counts (scripts/tester.sh report; tester-data.mjs report's "outcomes"). A job counts in the week its first
// run started; its model is its last run's, its skill and arm its first run's. Per job:
//   done        its last run ended done
//   returned    the customer wrote on a later UTC day (eligible: jobs started before today, so a day could follow)
//   cards       its first answered approval card: approved (unedited), approved after a no (edited), never approved
//               (rejected); with no approval card, a contact card's Use (card_used, card_used_edited)
//   redone      the customer asked the same again within a day: a later job of theirs, started within 24 hours, whose
//               words match (the same words, or 80% of the words shared). The words are read here, in the cell; only the
//               count leaves it. A card's Use or a tapped follow-up is not a new request.
//   shared, downloaded, copied   from outcomes.jsonl
// People: `activeDays` (UTC days the customer wrote in the week); came back = 2 or more.
export const WEEK_DAYS = 7;
const DAY_MS = 86_400_000;
const REDO_MS = DAY_MS;
const REDO_OVERLAP = 0.8;
// A model id as the catalog writes them (vendor/model, no link), and the skill tags the runner writes (job-model.ts
// skillTag); anything else counts as unknown, so nothing else can leave the cell as a tag (Codex review 1).
export const MODEL_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}\/[A-Za-z0-9._:-]{1,80}$/;
export const SKILL_TAGS = ["site-change", "act", "research-people", "find-people"];
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export function emptyCounts() {
  return { jobs: 0, done: 0, eligible: 0, returned: 0, cardJobs: 0, unedited: 0, edited: 0, rejected: 0, redone: 0, shared: 0, downloaded: 0, copied: 0 };
}

export function wordsOf(text) {
  return String(text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}
export function sameRequest(a, b) {
  const x = new Set(wordsOf(a));
  const y = new Set(wordsOf(b));
  if (x.size === 0 || y.size === 0) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both / (x.size + y.size - both) >= REDO_OVERLAP;
}

function runRecordsByJob(dataDir) {
  const runsDir = join(dataDir, "runs");
  const byJob = new Map();
  let ids = [];
  try { ids = readdirSync(runsDir).filter((id) => RUN_ID.test(id)); } catch { return byJob; }
  for (const id of ids) {
    let record;
    try { record = JSON.parse(readFileSync(join(runsDir, id, "run.json"), "utf8")); } catch { continue; }
    if (!record || record.runId !== id || !JOB_ID.test(String(record.jobId))) continue;
    const list = byJob.get(record.jobId) ?? [];
    list.push(record);
    byJob.set(record.jobId, list);
  }
  for (const list of byJob.values()) list.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  return byJob;
}

function add(into, job) {
  into.jobs += 1;
  if (job.done) into.done += 1;
  if (job.eligible) { into.eligible += 1; if (job.returned) into.returned += 1; }
  if (job.card) { into.cardJobs += 1; into[job.card] += 1; }
  if (job.redone) into.redone += 1;
  for (const s of CHAT_SIGNALS) if (job.signals.has(s)) into[s] += 1;
}

export function weekOutcomes(dataDir, events, now = Date.now()) {
  const since = now - WEEK_DAYS * DAY_MS;
  const today = utcDay(now);
  const records = runRecordsByJob(dataDir);
  const signals = new Map();
  for (const row of readOutcomes(dataDir)) {
    const set = signals.get(row.jobId) ?? new Set();
    set.add(row.signal);
    signals.set(row.jobId, set);
  }
  // Jobs from the events (the chat's own record), their runs in order.
  const jobs = new Map();
  const jobOfRun = new Map();
  for (const e of events) {
    if (e.type !== "run_started" || !JOB_ID.test(String(e.jobId))) continue;
    const at = Date.parse(e.at);
    if (!Number.isFinite(at)) continue;
    jobOfRun.set(e.runId, e.jobId);
    const job = jobs.get(e.jobId) ?? { jobId: e.jobId, startedAt: at, runs: [], end: null };
    job.runs.push(e.runId);
    job.end = null;
    jobs.set(e.jobId, job);
  }
  const answers = new Map();
  for (const e of events) {
    if (e.type === "run_ended") { const job = jobs.get(jobOfRun.get(e.runId)); if (job && job.runs.at(-1) === e.runId) job.end = e.state; }
    if (e.type === "approval_closed" && e.proposalId) answers.set(e.proposalId, e.answer);
  }
  const cardAnswers = new Map();
  for (const e of events) {
    if (e.type !== "approval_needed") continue;
    const jobId = jobOfRun.get(e.runId);
    const answer = answers.get(e.proposalId);
    if (!jobId || !answer) continue;
    const list = cardAnswers.get(jobId) ?? [];
    list.push(answer);
    cardAnswers.set(jobId, list);
  }
  const messageDays = [...new Set(events.filter((e) => e.type === "customer_message" && Number.isFinite(Date.parse(e.at)) && Date.parse(e.at) <= now)
    .map((e) => utcDay(Date.parse(e.at))))].sort();
  const requests = [...jobs.values()].map((job) => {
    const first = records.get(job.jobId)?.[0];
    const text = first && !first.job?.followUpOf && !first.job?.exactMessage && typeof first.job?.text === "string" ? first.job.text : null;
    return { jobId: job.jobId, at: job.startedAt, text };
  });

  const total = emptyCounts();
  // No prototype, so no tag can land on an inherited name (Codex review 3).
  const byModel = Object.create(null);
  const bySkill = Object.create(null);
  const arms = Object.create(null);
  for (const job of jobs.values()) {
    if (job.startedAt < since || job.startedAt > now) continue;
    const runs = records.get(job.jobId) ?? [];
    const first = runs[0];
    const last = runs.at(-1);
    const answered = cardAnswers.get(job.jobId) ?? [];
    const own = signals.get(job.jobId) ?? new Set();
    const card = answered.length ? (answered[0] === "approved" ? "unedited" : answered.includes("approved") ? "edited" : "rejected")
      : own.has("card_used_edited") ? "edited" : own.has("card_used") ? "unedited" : null;
    const startDay = utcDay(job.startedAt);
    const mine = requests.find((r) => r.jobId === job.jobId);
    const view = {
      done: job.end === "done",
      eligible: startDay < today,
      returned: messageDays.some((day) => day > startDay),
      card,
      redone: mine?.text ? requests.some((r) => r.jobId !== job.jobId && r.text && r.at > job.startedAt && r.at - job.startedAt <= REDO_MS && sameRequest(mine.text, r.text)) : false,
      signals: own,
    };
    add(total, view);
    const model = typeof last?.modelId === "string" && MODEL_TAG.test(last.modelId) ? last.modelId : "unknown";
    const skill = SKILL_TAGS.includes(first?.skill) ? first.skill : "untagged";
    add(byModel[model] ??= emptyCounts(), view);
    add(bySkill[skill] ??= emptyCounts(), view);
    // An arm per model too: a split whose model changed in the week shows both (Codex review 2).
    if (first?.abArm === "a" || first?.abArm === "b") add(arms[`${first.abArm} ${model}`] ??= { arm: first.abArm, model, ...emptyCounts() }, view);
  }
  // Days the customer wrote in the last 7 days to the minute (Codex review 5).
  const weekDays = new Set(events.filter((e) => e.type === "customer_message" && Date.parse(e.at) >= since && Date.parse(e.at) <= now).map((e) => utcDay(Date.parse(e.at))));
  const ab = Object.values(arms).sort((x, y) => x.arm.localeCompare(y.arm) || x.model.localeCompare(y.model));
  return { days: WEEK_DAYS, ...total, activeDays: weekDays.size, cameBack: weekDays.size >= 2, byModel: { ...byModel }, bySkill: { ...bySkill }, ab: ab.length ? ab : null };
}

export const isOutcomeRoute = (pathname) => pathname === "/chat/outcome";

// POST /chat/outcome { signal, runId | fileId | jobId } -> 204. `jobOfRun(runId)` is the job of a run this cell started;
// `jobOfFile(fileId)` the job that made the file (null for a file the customer brought); `isJob(jobId)` a job this cell
// started (the result card's share). 400 only for a body that is not a chat signal; an unknown run, file or job is 204
// with nothing written.
export async function outcomeRoute(request, response, { outcomes, jobOfRun, jobOfFile, isJob = () => false, readJson, sendJson }) {
  if (request.method !== "POST") { sendJson(response, 405, { error: "POST only" }); return; }
  const body = await readJson(request, 1024);
  if (!CHAT_SIGNALS.includes(body?.signal)) { sendJson(response, 400, { error: `signal is one of ${CHAT_SIGNALS.join(", ")}` }); return; }
  let jobId = null;
  try {
    if (isRunId(String(body.runId))) jobId = jobOfRun(body.runId);
    else if (FILE_ID.test(String(body.fileId))) jobId = jobOfFile(body.fileId);
    else if (JOB_ID.test(String(body.jobId)) && isJob(body.jobId)) jobId = body.jobId;
    if (outcomes && jobId) outcomes.record(body.signal, jobId);
  } catch { /* a count, never the customer's tap */ }
  response.writeHead(204, { "cache-control": "no-store" });
  response.end();
}
