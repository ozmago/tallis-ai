// cohorts (lanes/cohorts.md, decision 12): to learn who would be very disappointed without Tallis, we ask. After two
// active weeks (14 days or more since the customer's first job, with jobs on 4 different days), one card, once, at the
// end of the chat while no job runs or waits (never in a job's flow; Jev 0.91): "How disappointed would you be without
// Tallis?" Very, Somewhat, Not, I no longer use it, and an optional one-line why. Dismissible: after a first dismissal it
// comes back 7 days later (the lane's own call; Jev 0.23 was not sure), and never again after an answer or a second one.
//
// Founder automation is not the customer's use: jobs of an agent named "Live test ..." (scripts/live-test.ts) or
// "Integrator ..." count apart, for the ask and for the report (cohortUse).
//
// Kept in /data/conversations/ellis.json: the answer, its one line, counts and times. The tester report reads them
// (tester-data.mjs, with a line in the access log, like every operator read); /health carries the counts and the answer
// code for the server's digest, never the line.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { DATA_ROOT } from "./your-data.mjs";

// agents.mjs's FIRST_AGENT and agentsPath, kept here so the tester's read (tester-data.mjs) loads no agent code.
const FIRST_AGENT = "a1";
const agentsPath = (stateRoot) => join(stateRoot, "conversations", "agents.json");

export const ELLIS_ANSWERS = ["very", "somewhat", "not", "gone"];
export const ELLIS_MIN_DAYS = 14;
export const ELLIS_JOB_DAYS = 4;
export const ELLIS_HIDE_MS = 7 * 24 * 3600_000;
export const ELLIS_MAX_DISMISSALS = 2;
export const ELLIS_WHY_MAX = 200;
// The agents of founder automation, by name (the live-test runner names each "Live test <id>").
export const AUTOMATION_NAME = /^(live test|integrator)\b/i;

const DAY_MS = 24 * 3600_000;
const utcDay = (at) => (typeof at === "string" && /^\d{4}-\d\d-\d\d/.test(at) ? at.slice(0, 10) : null);
const dayStart = (day) => Date.parse(`${day}T00:00:00Z`);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

// The ids of the automation agents in the cell's saved agents (hidden ones too).
export function automationAgents(stateRoot) {
  try {
    const saved = JSON.parse(readFileSync(agentsPath(stateRoot), "utf8"));
    return new Set((Array.isArray(saved?.agents) ? saved.agents : [])
      .filter((a) => typeof a?.id === "string" && typeof a?.name === "string" && AUTOMATION_NAME.test(a.name.trim())).map((a) => a.id));
  } catch { return new Set(); }
}

const agentOf = (event) => (typeof event?.agentId === "string" ? event.agentId : FIRST_AGENT);

// Each job once: { jobId, day, at, automated, end, sent, cards[] } (cards: the answers, in order).
export function jobsOf(events, automation = new Set()) {
  const jobs = new Map();
  const jobOfRun = new Map();
  for (const e of events ?? []) {
    if (e?.type !== "run_started" || typeof e.jobId !== "string") continue;
    if (typeof e.runId === "string") jobOfRun.set(e.runId, e.jobId);
    const job = jobs.get(e.jobId) ?? { jobId: e.jobId, at: e.at, day: utcDay(e.at), automated: automation.has(agentOf(e)), lastRun: null, end: null, sent: false, cards: [] };
    job.lastRun = e.runId;
    job.end = null;
    jobs.set(e.jobId, job);
  }
  const answers = new Map();
  for (const e of events ?? []) if (e?.type === "approval_closed" && e.proposalId) answers.set(e.proposalId, e.answer);
  for (const e of events ?? []) {
    if (e?.type === "run_ended") { const job = jobs.get(jobOfRun.get(e.runId)); if (job && job.lastRun === e.runId) job.end = e.state; }
    else if (e?.type === "receipt" && e.receipt?.state === "done") { const job = jobs.get(e.receipt.jobId); if (job) job.sent = true; }
    else if (e?.type === "approval_needed") {
      const job = jobs.get(jobOfRun.get(e.runId));
      const answer = answers.get(e.proposalId);
      if (job && answer) job.cards.push(answer);
    }
  }
  return [...jobs.values()];
}

// lane ops-quiet (od-replies-meetings): the problems solved past a send, as counts, from the event log alone.
//   replies   people who answered: a contact card read their message on the thread (lastMessage from the contact) on a
//             day after a send or invitation Tallis made to them (a done receipt with that person as its target), or on
//             the day of a message Tallis sent there (the thread's last message is theirs, so it came after; an older
//             same-day message before an invitation does not count, Codex ops-quiet 2). The thread shows days only.
//             Each reply counts once, in the window Tallis first saw it.
//   meetings  events Tallis put on the customer's calendar (a create_event card, closed done with its proof read back).
//             The calendar card invites no guests, so this is "put on the calendar", not "a meeting with someone".
// The ask or the event belongs to the job or agent that made it: founder automation apart.
export function peopleOutcomes(events, automation = new Set(), inWindow = () => true) {
  const automatedJob = new Map(jobsOf(events, automation).map((j) => [j.jobId, j.automated]));
  const asks = { own: new Map(), automation: new Map() };       // target -> its first ask's day
  const messaged = { own: new Set(), automation: new Set() };   // "<target> <day>": a message sent on that day
  const seen = new Set();
  const replies = { own: new Set(), automation: new Set() };
  const created = new Set();
  const meetings = { own: 0, automation: 0 };
  for (const e of events ?? []) {
    if (e?.type === "receipt" && e.receipt?.state === "done" && typeof e.receipt.target === "string") {
      const side = automatedJob.get(e.receipt.jobId) ? "automation" : "own";
      const day = utcDay(e.receipt.at ?? e.at);
      if (day && !(asks[side].get(e.receipt.target) <= day)) asks[side].set(e.receipt.target, day);
      if (day && String(e.receipt.kind ?? "").endsWith(".message")) messaged[side].add(`${e.receipt.target} ${day}`);
    } else if (e?.type === "contact_found" && typeof e.contact?.profileUrl === "string" && e.contact.lastMessage?.from === "contact") {
      const url = e.contact.profileUrl, day = e.contact.lastMessage.at;
      if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) || seen.has(`${url} ${day}`)) continue;
      seen.add(`${url} ${day}`);
      if (!inWindow(e.at)) continue;
      for (const side of ["own", "automation"]) {
        if (asks[side].get(url) < day || messaged[side].has(`${url} ${day}`)) { replies[side].add(`${url} ${day}`); break; }
      }
    } else if (e?.type === "account_change_proposed" && e.change?.action === "create_event" && typeof e.change.changeId === "string") {
      created.add(e.change.changeId);
    } else if (e?.type === "account_change_closed" && e.state === "done" && created.has(e.changeId) && inWindow(e.at)) {
      created.delete(e.changeId);
      meetings[automation.has(agentOf(e)) ? "automation" : "own"] += 1;
    }
  }
  return { own: { replies: replies.own.size, meetings: meetings.own }, automation: { replies: replies.automation.size, meetings: meetings.automation } };
}

// Is the customer due the question? Their own jobs only: the first one 14 days or more ago, jobs on 4 different days.
// The 14 days run from the first job's own time, not its day's midnight (Codex review 3).
export function ellisDue(events, automation = new Set(), now = Date.now()) {
  const own = jobsOf(events, automation).filter((j) => !j.automated && j.day);
  if (new Set(own.map((j) => j.day)).size < ELLIS_JOB_DAYS) return false;
  return now - Math.min(...own.map((j) => Date.parse(j.at))) >= ELLIS_MIN_DAYS * DAY_MS;
}

// The customer's own use and the founder automation, apart (the report's cohort block; counts and UTC dates only).
//   own.activeDays     days in the window with a message of the customer's own (not an automation agent's)
//   own.day2Return     a message on the day after the first one (null: too soon to say)
//   own.week2Return    a message in days 8 to 14 after the first one (null: too soon to say)
//   own.week2Job       fleet-auto (rs2-weekly-users-by-source): a job of its own that ended done, started in days 8 to 14
//                      after the first message: a weekly user (null: too soon to say)
//   own.unedited       jobs whose first answered card was approved as it was (an edit is a no and a new draft)
//   replies, meetings  ops-quiet: peopleOutcomes's counts in the window, own and automation apart
export function cohortUse(events, automation = new Set(), inWindow = () => true, now = Date.now()) {
  const jobs = jobsOf(events, automation).filter((j) => inWindow(j.at));
  const part = (list) => ({ jobs: list.length, jobsDone: list.filter((j) => j.end === "done").length });
  const own = jobs.filter((j) => !j.automated);
  // come-back lane: a routine's own run logs a customer_message too (with its routine); it is not the customer back.
  const messages = (events ?? []).filter((e) => e?.type === "customer_message" && !e.routine && utcDay(e.at) && !automation.has(agentOf(e)));
  const days = new Set(messages.map((e) => utcDay(e.at)));
  const first = [...days].sort()[0] ?? null;
  const returned = (from, to) => {
    if (!first) return null;
    for (let d = from; d <= to; d++) if (days.has(new Date(dayStart(first) + d * DAY_MS).toISOString().slice(0, 10))) return true;
    return now >= dayStart(first) + (to + 1) * DAY_MS ? false : null;
  };
  const withCards = own.filter((j) => j.cards.length > 0);
  // All its own jobs, not only the window's: the second week may be before this window.
  const week2Job = (() => {
    if (!first) return null;
    const from = dayStart(first) + 7 * DAY_MS, to = dayStart(first) + 14 * DAY_MS;
    if (jobsOf(events, automation).some((j) => !j.automated && j.end === "done" && j.day && dayStart(j.day) >= from && dayStart(j.day) < to)) return true;
    return now >= to ? false : null;
  })();
  const past = peopleOutcomes(events, automation, inWindow);
  return {
    own: {
      ...part(own),
      jobDays: new Set(own.map((j) => j.day).filter(Boolean)).size,
      activeDays: new Set(messages.filter((e) => inWindow(e.at)).map((e) => utcDay(e.at))).size,
      firstDay: first,
      day2Return: returned(1, 1),
      week2Return: returned(7, 13),
      week2Job,
      cardJobs: withCards.length,
      unedited: withCards.filter((j) => j.cards[0] === "approved").length,
      ...past.own,
    },
    automation: { ...part(jobs.filter((j) => j.automated)), ...past.automation },
  };
}

// One line of plain text, at most ELLIS_WHY_MAX characters; "" when blank.
export function whyLine(value) {
  if (typeof value !== "string") return "";
  return Array.from(value.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim()).slice(0, ELLIS_WHY_MAX).join("");
}

// What leaves the store: the answer (a code or null), its line, counts and times.
export function ellisView(state) {
  const s = state && typeof state === "object" ? state : {};
  return {
    answer: ELLIS_ANSWERS.includes(s.answer) ? s.answer : null,
    why: whyLine(s.why),
    answeredAt: typeof s.answeredAt === "string" ? s.answeredAt : null,
    shown: count(s.shown),
    dismissals: count(s.dismissals),
  };
}

export class EllisAskStore {
  constructor({ dir = join(DATA_ROOT, "conversations"), now = () => Date.now() } = {}) {
    this.file = join(dir, "ellis.json");
    this.now = now;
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

  // Whether the card shows now. A card shown counts once per day it shows.
  ask({ events = [], automation = new Set(), busy = false } = {}) {
    const state = this.read();
    if (ELLIS_ANSWERS.includes(state.answer) || count(state.dismissals) >= ELLIS_MAX_DISMISSALS) return false;
    const now = this.now();
    if (typeof state.hiddenUntil === "number" && state.hiddenUntil > now) return false;
    if (busy || !ellisDue(events, automation, now)) return false;
    const today = new Date(now).toISOString().slice(0, 10);
    if (state.shownOn !== today) this.write({ ...state, shown: count(state.shown) + 1, shownOn: today });
    return true;
  }

  // An answer: once (a second is refused). The why is one line, optional.
  answer(answer, why = "") {
    if (!ELLIS_ANSWERS.includes(answer)) throw Object.assign(new Error("answer is very, somewhat, not or gone"), { statusCode: 400 });
    const state = this.read();
    if (ELLIS_ANSWERS.includes(state.answer)) return false;
    const line = whyLine(why);
    this.write({ ...state, answer, ...(line ? { why: line } : {}), answeredAt: new Date(this.now()).toISOString() });
    return true;
  }

  // Not now (the card's close): back in 7 days; the second ends it.
  dismiss() {
    const state = this.read();
    if (ELLIS_ANSWERS.includes(state.answer) || count(state.dismissals) >= ELLIS_MAX_DISMISSALS) return false;
    this.write({ ...state, dismissals: count(state.dismissals) + 1, hiddenUntil: this.now() + ELLIS_HIDE_MS });
    return true;
  }
}

// ---- the routes (customer, under /chat/ so both front doors pass it) ------------------------------------------------
//   GET  /chat/ellis            -> { ask: boolean }
//   POST /chat/ellis/answer     { answer: "very" | "somewhat" | "not" | "gone", why?: string } -> { ask: false } | 409
//   POST /chat/ellis/dismiss    -> { ask: false } | 409
export function isEllisRoute(pathname) {
  return pathname === "/chat/ellis" || pathname === "/chat/ellis/answer" || pathname === "/chat/ellis/dismiss";
}

function send(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

export async function ellisRoute(request, response, url, { store, events = () => [], automation = () => new Set(), busy = () => false, readJson }) {
  try {
    if (url.pathname === "/chat/ellis") {
      if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
      return send(response, 200, { ask: store.ask({ events: events(), automation: automation(), busy: Boolean(busy()) }) });
    }
    if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
    if (url.pathname === "/chat/ellis/answer") {
      const body = await readJson(request);
      if (!store.answer(body?.answer, body?.why)) return send(response, 409, { error: "already answered" });
      return send(response, 200, { ask: false });
    }
    if (url.pathname === "/chat/ellis/dismiss") {
      if (!store.dismiss()) return send(response, 409, { error: "no question to dismiss" });
      return send(response, 200, { ask: false });
    }
    return send(response, 404, { error: "not found" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    return send(response, status, { error: status === 500 ? "the question could not be read" : error.message });
  }
}
