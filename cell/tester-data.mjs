// What the operator reads back from a tester's cell (beta-kit), run inside the cell as its own user by
// scripts/tester.sh (the engine's exec on a local host, tallis-vm over SSH on a VM). Read-only; one JSON
// line. (Login codes go in through login-codes.mjs store; see cell/give-login-code.mjs.)
//
//   node cell/tester-data.mjs report [--hours 24]   counts for the last hours, per service host, and the value
//                                                   counts (jobs done, approval outcomes, return); never a
//                                                   message body, a path or page text
//   node cell/tester-data.mjs scorecard             one row per job of the last 26 weeks for the weekly scorecard: a
//                                                   hashed job id, times, category, evidence level, cost (no text)
//   node cell/tester-data.mjs feedback              the notes the customer left with the feedback button
//   node cell/tester-data.mjs runs [--last 20]      the newest runs: time, job text, state, steps, cost, and why it
//                                                   ended (end code, stop kind, error code: codes only)
//   node cell/tester-data.mjs failures [--days 7]   the runs that did not finish or left unresolved attempts,
//                                                   grouped by end code: counts and run ids only; and the attempts
//                                                   settled by anyone but the verifier, by kind and site
//   node cell/tester-data.mjs shapes [--days 7] [--site <origin>]
//                                                   the gate's shape lines (egress-learn: request shapes, never values)
//   node cell/tester-data.mjs run <id> [--snapshots] one run's timeline (steps, approvals, receipts, stops)
//                                                   and, with --snapshots, the page reads saved per step
//   node cell/tester-data.mjs recordings            the chat's recorded sessions, newest first
//   node cell/tester-data.mjs recording [<id>]      one session's rrweb events (default: the newest)
//
// TALLIS_DATA_DIR (default /data) points tests at a fixture folder.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { FeedbackNotes, FounderInbox } from "./server/feedback.mjs";
import { KEEP_DAYS, SessionRecordings } from "./server/recordings.mjs";
import { summarizeServices } from "./server/service-usage.mjs";
import { givenBackTotals, meter, planView, readPlan, readRuns } from "./server/plan.mjs";
import { readSummaryCosts } from "./server/chat-summary.mjs";
import { doneJobs, reviewAskCounts } from "./server/review-ask.mjs";
import { CAUSE_CODES, causeOf, countCauses } from "./server/failure-causes.mjs";
import { readOutcomes, weekOutcomes } from "./server/outcome-signals.mjs";
import { NATIVE_ID } from "./server/run-watch.mjs";
import { cardOutcomes, jobRecords, weekCardsSeen } from "./server/value.mjs";
import { automationAgents, cohortUse, ellisView, peopleOutcomes } from "./server/ellis-ask.mjs";
import { firstWeek } from "./server/first-week.mjs";

function planNow(dataDir, now) {
  const plan = readPlan(dataDir);
  // chat-context lane (review CC09): the chat summaries' calls count, as in the customer's own meter.
  return plan ? planView(plan, meter(plan, readRuns(dataDir), now, readSummaryCosts(dataDir))) : { plan: null };
}

function givenBackCounts(runs, since, now) {
  const totals = givenBackTotals(runs, since, now);
  return { runs: totals.runs, usd: Math.round(totals.usd * 1e6) / 1e6 };
}

function readLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "").flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

// Runs started, sends (receipts whose outcome is done), receipts, stops, errors (runs that ended failed,
// or could not continue), and the model and advisor cost of the runs started in the window.
export function report(dataDir, hours, now = Date.now()) {
  const since = now - hours * 3600_000;
  const inWindow = (at) => Number.isFinite(Date.parse(at)) && Date.parse(at) >= since && Date.parse(at) <= now;
  const allEvents = readLines(join(dataDir, "conversations", "events.jsonl"));
  const events = allEvents.filter((e) => inWindow(e.at));
  const count = (test) => events.filter(test).length;
  let modelCostUsd = 0;
  let webSearches = 0;
  // outbound-taint: calls not run because they held a private term, and runs that ended on a second one (counts only).
  let outboundBlocked = 0;
  let outboundEnded = 0;
  const exits = [];
  const runsDir = join(dataDir, "runs");
  for (const id of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    let record;
    try { record = JSON.parse(readFileSync(join(runsDir, id, "run.json"), "utf8")); } catch { continue; }
    if (!inWindow(record.startedAt)) continue;
    if (Array.isArray(record.exitLog)) exits.push({ runId: id, exits: record.exitLog.map(({ at, exit, ip }) => ({ at, exit, ...(ip ? { ip } : {}) })) });
    const usage = record.result?.usage ?? record.usage ?? {};
    modelCostUsd += (Number(usage.modelCostUsd) || 0) + (Number(usage.advisorCostUsd) || 0);
    webSearches += Number(record.web?.searches) || 0;
    outboundBlocked += Array.isArray(record.outboundBlocked) ? record.outboundBlocked.length : 0;
    if (record.result?.end?.code === "private_fact") outboundEnded += 1;
  }
  return {
    hours,
    exits,
    runs: new Set(events.filter((e) => e.type === "run_started").map((e) => e.runId)).size,
    sends: count((e) => e.type === "receipt" && e.receipt?.state === "done"),
    receipts: count((e) => e.type === "receipt"),
    stops: count((e) => e.type === "stopped"),
    errors: count((e) => (e.type === "run_ended" && e.state === "failed")
      || (e.type === "agent_message" && !e.runId && typeof e.text === "string" && e.text.startsWith("The run could not continue"))),
    modelCostUsd: Math.round(modelCostUsd * 1e6) / 1e6,
    // chat-context lane (review CC09): the chat summaries' model calls in the window, apart from the runs.
    ...summaryCosts(dataDir, inWindow),
    webSearches,
    outboundBlocked,
    outboundEnded,
    // Per service (a site-browser host, never a path): days used, runs, visits, changes. [services lane]
    services: summarizeServices(dataDir, since, now),
    value: valueCounts(dataDir, allEvents, inWindow, now),
    // send-cost lane: model calls, cost and time per job type (counts only, like the value counts).
    jobCost: jobCost(dataDir, inWindow),
    // cell-hardening (F09): what one finished outward action costs, per model (measured from 30 actions).
    actionCost: actionCost(dataDir, inWindow),
    // plans-and-upgrade: the plan and its meter now (percents, never dollars); { plan: null } with no plan.
    plan: planNow(dataDir, now),
    // fair-usage lane: the runs started in the window that gave their use back to the plan (our side, the AI provider,
    // a crash), and what they had spent (our cost, not the customer's).
    givenBack: givenBackCounts(readRuns(dataDir), since, now),
    // invites lane: did the customer trust it with a site (signed in on the live screen) or a send (approved a card).
    trust: trustCount(allEvents, now),
    // action-first lane (decision 54): the actions asked and finished, the number that lane moves.
    actions: actionCounts(dataDir, allEvents, inWindow),
    // blocked-sites lane: the jobs a site refused, by cause and kind (step 1: measure before a per-customer exit).
    blocks: blockCounts(dataDir, allEvents, inWindow),
    // review-ask lane: since the start, the jobs finished with proof, and the one review line: asks shown, Review taps,
    // Not now (counts only; whether a review was left is on the review site).
    // failures-to-evals lane: the failures' causes per week, the newest four weeks (codes and counts only).
    causes: causeWeeks(dataDir, 4, now),
    reviewAsk: { finished: doneJobs(allEvents).length, ...reviewAskCounts(readJsonFile(join(dataDir, "conversations", "review-ask.json"))) },
    // outcome-signals lane: the last 7 days whatever --hours says: what the customer did with the work, per model, per
    // skill and per A/B arm (counts only).
    outcomes: weekOutcomes(dataDir, allEvents, now),
    // cohorts lane: the customer's own use in the window apart from founder automation (live tests, integrator jobs),
    // day-2 and week-2 return, and the one disappointment question (its answer and one line: an operator read).
    cohort: { ...cohortUse(allEvents, automationAgents(dataDir), inWindow, now), ellis: ellisView(readJsonFile(join(dataDir, "conversations", "ellis.json"))) },
    // evidence-report lane: how the runs in the window ended in their own events (counts only).
    evidence: evidenceTotals(dataDir, inWindow),
    // day2-return lane: where the first week stopped (stage code, counts, booleans, a UTC day), whatever --hours says.
    firstWeek: firstWeek(allEvents, actionJobs(dataDir, allEvents), automationAgents(dataDir), now),
  };
}

// ------------------------------------------------------------------------------------------ actions
// action-first lane (decision 54): the measure is actions Tallis finishes, not research. A job asked for an action
// when something outward was in it (a target the customer gave, an exact message, an outward step, a card, a
// receipt: "observed"), else when the customer's words start with an action ("words"; Jev 0.94 for observed plus
// words, the words-only count shown apart so a wrong guess stays visible). The words are read here, inside the cell;
// only counts leave it. Generic verbs only, English and Spanish (the testers' languages), never a site or a name.
const ACTION_VERBS = new Set([
  "send", "reply", "respond", "message", "dm", "email", "buy", "purchase", "order", "book", "reserve", "submit", "fill",
  "apply", "register", "subscribe", "unsubscribe", "cancel", "delete", "remove", "post", "publish", "invite", "connect",
  "accept", "decline", "pay", "change", "update", "enable", "disable", "schedule", "rsvp", "comment", "upload", "sell",
  "envia", "enviar", "manda", "mandar", "responde", "responder", "contesta", "contestar", "escribe", "escribir", "compra",
  "comprar", "pide", "pedir", "reserva", "reservar", "rellena", "rellenar", "inscribe", "inscribir", "apunta", "apuntar",
  "cancela", "cancelar", "borra", "borrar", "elimina", "eliminar", "publica", "publicar", "paga", "pagar", "cambia",
  "cambiar", "actualiza", "actualizar", "acepta", "aceptar", "rechaza", "rechazar", "invita", "invitar", "sube", "subir",
]);
// Spanish object pronouns fused to the verb (envíale, mándamelo, respóndeles).
const CLITIC = /(?:selo|sela|selos|selas|melo|mela|noslo|le|les|lo|la|los|las|me|nos|te)$/;
const POLITE = /^(?:please|pls|can you|could you|would you|go and|i want you to|i need you to|por favor|puedes|podrias|me puedes|quiero que|necesito que)\s+/;
const CLAUSE = /[.!?;:\n,]+|\s(?:and|then|y|luego|despues)\s/;
const ANYWHERE = [/\badd\b.*\bto (?:the |my |a )?(?:cart|basket|bag)\b/, /\b(?:anade|anadir|mete|meter|pon|poner)\b.*\b(?:al|a la|en el|en la) (?:carrito|cesta)\b/,
  /\bwrite (?:back )?to\b/, /\bescribe(?:le|les)?\b \ba\b/];
function wordsAskAction(text) {
  const plain = String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (ANYWHERE.some((re) => re.test(plain))) return true;
  return plain.split(CLAUSE).some((clause) => {
    let c = clause.trim();
    for (let i = 0; i < 3 && POLITE.test(c); i++) c = c.replace(POLITE, "");
    const first = /^[\p{L}]+/u.exec(c)?.[0] ?? "";
    return ACTION_VERBS.has(first) || (first.length > 5 && ACTION_VERBS.has(first.replace(CLITIC, "")));
  });
}

// A job's run records: "observed", "words", or null (research, chat, a read). Exported for its test.
export function actionAsked(records) {
  if (!records.length) return null;
  const observed = records.some((r) => (Array.isArray(r.job?.targets) && r.job.targets.length > 0) || r.job?.exactMessage
    || (Array.isArray(r.history) && r.history.some((h) => /^s\d+ outwardAction\b/.test(String(h))))
    || Object.keys(r.result?.usage?.outwardEffects ?? r.usage?.outwardEffects ?? {}).length > 0);
  if (observed) return "observed";
  return records.some((r) => wordsAskAction(r.job?.text)) ? "words" : null;
}

// Every run record, by run id.
// A native (OpenClaw) turn's record (runs/oc_<40 hex>/run.json, packages/agent/src/openclaw-runner.ts), for the scorecard's
// category only (F7b, 2026-11-05): its job text decides draft or research by the same rules as a run's. Native first
// answers and recorded costs come from native terminal/spend events below, not legacy usage in these records.
function nativeTurnRecords(dataDir) {
  const records = new Map();
  const runsDir = join(dataDir, "runs");
  for (const id of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    if (!NATIVE_ID.test(id)) continue;
    const r = readJsonFile(join(runsDir, id, "run.json"));
    if (r && r.runId === id && r.runtime === "openclaw") records.set(id, r);
  }
  return records;
}

function runRecords(dataDir) {
  const records = new Map();
  const runsDir = join(dataDir, "runs");
  for (const id of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    if (!RUN_ID.test(id)) continue;
    const r = readJsonFile(join(runsDir, id, "run.json"));
    if (r && r.runId === id) records.set(id, r);
  }
  return records;
}

// Each job once, its runs in order: when it started (its first run), its agent, whether it asked an action
// ("observed", "words" or null), and how that ended: finished (finishedOnPage: a done receipt), at a card, or the code
// it did not finish for. day2-return reads the same jobs for the first week (cell/server/first-week.mjs).
export function actionJobs(dataDir, all) {
  const records = runRecords(dataDir);
  const jobs = new Map();
  for (const e of all) {
    if (e.type !== "run_started" || !e.jobId || !e.runId) continue;
    const job = jobs.get(e.jobId) ?? { at: e.at, agentId: typeof e.agentId === "string" ? e.agentId : null, runs: [], cards: [], done: false, outward: false };
    job.runs.push(e.runId);
    jobs.set(e.jobId, job);
  }
  const jobOfRun = new Map([...jobs].flatMap(([id, j]) => j.runs.map((r) => [r, id])));
  const answers = new Map();
  const endOf = new Map();
  for (const e of all) {
    if (e.type === "approval_closed" && e.proposalId) answers.set(`a:${e.proposalId}`, e.answer);
    if (e.type === "plan_closed" && e.planId) answers.set(`p:${e.planId}`, e.answer);
    if (e.type === "run_ended" && e.runId) endOf.set(e.runId, e);
  }
  for (const e of all) {
    const card = e.type === "approval_needed" && e.proposalId ? `a:${e.proposalId}` : e.type === "plan_needed" && e.plan?.planId ? `p:${e.plan.planId}` : null;
    const job = jobs.get(card ? jobOfRun.get(e.runId) : e.type === "receipt" ? e.receipt?.jobId : undefined);
    if (!job) continue;
    job.outward = true;
    if (card) job.cards.push(card);
    else if (e.receipt?.state === "done") { job.done = true; job.doneAt ??= e.at; }
  }
  return [...jobs.values()].map((job) => {
    const out = { at: job.at, agentId: job.agentId, asked: job.outward ? "observed" : actionAsked(job.runs.map((id) => records.get(id)).filter(Boolean)),
      approvedFirstCard: false, finished: false, finishedOnPage: false, finishedAt: null, atCard: false, notFinished: null };
    if (!out.asked) return out;
    const answered = job.cards.map((c) => answers.get(c));
    out.approvedFirstCard = answered[0] === "approved";
    const lastRun = job.runs[job.runs.length - 1];
    const ended = endOf.get(lastRun);
    if (job.done || (ended?.state === "done" && answered.includes("approved"))) {
      out.finished = true;
      out.finishedOnPage = job.done;
      // When it finished: its first done receipt, else its last run's end (an approved card on a job that ended done).
      out.finishedAt = job.doneAt ?? ended?.at ?? null;
    } else if (!ended) {
      out.atCard = answered.includes(undefined);
    } else if (ended.state === "done") {
      // "I asked it to do something and it did not do it": an action job that ended done with nothing sent or approved.
      out.notFinished = "done_without_action";
    } else {
      const why = whyEnded(records.get(lastRun)?.result, ended);
      out.notFinished = why.error ?? why.end ?? why.stop ?? (typeof ended.state === "string" && /^[a-z_]{1,20}$/.test(ended.state) ? ended.state : "unknown");
    }
    return out;
  });
}

function actionCounts(dataDir, all, inWindow) {
  const out = { jobs: 0, asked: 0, askedByWords: 0, finished: 0, finishedOnPage: 0, approvedFirstCard: 0, atCard: 0, notFinished: {}, share: 0 };
  for (const job of actionJobs(dataDir, all)) {
    if (!inWindow(job.at)) continue;
    out.jobs += 1;
    if (!job.asked) continue;
    out.asked += 1;
    if (job.asked === "words") out.askedByWords += 1;
    if (job.approvedFirstCard) out.approvedFirstCard += 1;
    if (job.finished) out.finished += 1;
    if (job.finishedOnPage) out.finishedOnPage += 1;
    if (job.atCard) out.atCard += 1;
    if (job.notFinished) out.notFinished[job.notFinished] = (out.notFinished[job.notFinished] ?? 0) + 1;
  }
  out.share = out.jobs ? Math.round((out.asked / out.jobs) * 100) / 100 : 0;
  return out;
}

// ------------------------------------------------------------------------------------------ blocks
// blocked-sites lane (step 1, measure first): "It says the site blocked it. Other apps can do it." Each job a site refused,
// tagged from its run records: the cause, whether the job asked for an action or only read (kind), the refused site's
// host (as the services count already shows hosts; never a path, a page or the customer's words; Jev A 0.69) and what the
// rented home address did for it. The numbers step 2 waits for: refused action jobs out of all action jobs (build the
// per-customer exit only at 1 in 20 or more), and, once it exists, refused jobs that end done with 0 sends without a card.
//   http_403 ...  the site guard stopped the site in this run (its cause: http_403, http_429, checkpoint, rate_limit,
//                 restriction)
//   stopped_today the run met a stop set earlier today (the run that set it counted its cause)
//   read_refused  a plain read was refused (403, 429, 503) and the cell's browser was refused too
//   rented        the page went to the rented home address (each try is saved before it, /data/rented/tries.json)
export const BLOCKS_OVER = 1 / 20;
const SITE_KEY = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
export const BLOCK_CAUSES = ["http_403", "http_429", "checkpoint", "rate_limit", "restriction", "stopped_today", "read_refused", "rented"];
const LATCHED = /^site stop: (\S+) \((\w+)\)/;
// A fragment of the runner's RENTED_PAGE_LINE (packages/agent/src/runner.ts), on each page that came through it.
export const RENTED_PAGE = "came through another address for reading only";
const SITES_LISTED = 30;

// One run's blocks, [{ site, cause }], and whether a page came through the rented address. `tried`: the sites this run
// sent to the rented address. Exported for its test.
export function blockTags(record, tried = []) {
  const history = Array.isArray(record?.history) ? record.history.map(String) : [];
  const listed = (x) => (Array.isArray(x) ? x.filter((v) => typeof v === "string") : []);
  const blocks = [];
  const add = (site, cause) => {
    const key = typeof site === "string" ? site.toLowerCase() : "";
    if (SITE_KEY.test(key) && BLOCK_CAUSES.includes(cause) && !blocks.some((b) => b.site === key && b.cause === cause)) blocks.push({ site: key, cause });
  };
  for (const line of history) { const m = LATCHED.exec(line); if (m) add(m[1], m[2]); }
  const latched = new Set(blocks.map((b) => b.site));
  for (const site of [...listed(record?.stoppedSites), ...listed(record?.refusedToday)]) if (!latched.has(site.toLowerCase())) add(site, "stopped_today");
  for (const r of Array.isArray(record?.browserReads) ? record.browserReads : []) if (r?.ok === false) add(r.site, "read_refused");
  for (const site of listed(tried)) add(site, "rented");
  return { blocks, rentedRead: history.some((h) => h.includes(RENTED_PAGE)) };
}

function blockCounts(dataDir, all, inWindow) {
  const records = runRecords(dataDir);
  const triesFile = readJsonFile(join(dataDir, "rented", "tries.json"));
  const tries = triesFile && typeof triesFile === "object" && !Array.isArray(triesFile) ? triesFile : {};
  // Jobs whose first run started in the window, their runs in order; a card, a receipt or a contact card makes it outward.
  const jobs = new Map();
  for (const e of all) {
    if (e.type !== "run_started" || !e.jobId || !e.runId) continue;
    const job = jobs.get(e.jobId) ?? { counted: inWindow(e.at), runs: [], outward: false, approved: 0, sends: 0 };
    job.runs.push(e.runId);
    jobs.set(e.jobId, job);
  }
  const jobOfRun = new Map([...jobs].flatMap(([id, j]) => j.runs.map((r) => [r, id])));
  const cardRun = new Map();
  for (const e of all) {
    if (e.type === "approval_needed" && e.proposalId) cardRun.set(`a:${e.proposalId}`, e.runId);
    if (e.type === "plan_needed" && e.plan?.planId) cardRun.set(`p:${e.plan.planId}`, e.runId);
  }
  const endOf = new Map();
  for (const e of all) {
    if (e.type === "run_ended" && e.runId) endOf.set(e.runId, e);
    const closed = e.type === "approval_closed" ? `a:${e.proposalId}` : e.type === "plan_closed" ? `p:${e.planId}` : null;
    const job = closed ? jobs.get(jobOfRun.get(cardRun.get(closed)))
      : e.type === "approval_needed" || e.type === "plan_needed" ? jobs.get(jobOfRun.get(e.runId))
        : e.type === "receipt" ? jobs.get(e.receipt?.jobId)
          : e.type === "contact_closed" ? jobs.get(e.jobId) : undefined;
    if (!job) continue;
    job.outward = true;
    if ((closed && e.answer === "approved") || (e.type === "contact_closed" && e.approved === true)) job.approved += 1;
    if (e.type === "receipt" && e.receipt?.state === "done") job.sends += 1;
  }
  const out = { jobs: 0, actionJobs: 0, blockedJobs: 0, blockedActionJobs: 0, share: 0, over: false, byCause: {}, byKind: { action: 0, read: 0 },
    blockedDone: 0, rentedRead: 0, sendsWithoutCard: 0, sites: [] };
  const sites = new Map();
  for (const job of jobs.values()) {
    if (!job.counted) continue;
    out.jobs += 1;
    const recs = job.runs.map((id) => records.get(id)).filter(Boolean);
    const action = job.outward || actionAsked(recs) !== null;
    if (action) out.actionJobs += 1;
    const tags = job.runs.map((id) => (records.has(id) ? blockTags(records.get(id), tries[id]) : { blocks: [], rentedRead: false }));
    // Each (site, cause) once per job, whatever the number of its runs (Codex review 2).
    const blocks = [...new Map(tags.flatMap((t) => t.blocks).map((b) => [`${b.site} ${b.cause}`, b])).values()];
    if (!blocks.length) continue;
    out.blockedJobs += 1;
    if (action) out.blockedActionJobs += 1;
    out.byKind[action ? "action" : "read"] += 1;
    for (const cause of new Set(blocks.map((b) => b.cause))) out.byCause[cause] = (out.byCause[cause] ?? 0) + 1;
    if (endOf.get(job.runs[job.runs.length - 1])?.state === "done") out.blockedDone += 1;
    if (tags.some((t) => t.rentedRead)) out.rentedRead += 1;
    // Measure (2): sends in a refused job beyond its approved cards (an approval, a plan or the contact card's Send);
    // each card covers one send (Codex review 1).
    out.sendsWithoutCard += Math.max(0, job.sends - job.approved);
    for (const site of new Set(blocks.map((b) => b.site))) {
      const row = sites.get(site) ?? { site, jobs: 0, actionJobs: 0, causes: {} };
      row.jobs += 1;
      if (action) row.actionJobs += 1;
      for (const b of blocks) if (b.site === site) row.causes[b.cause] = (row.causes[b.cause] ?? 0) + 1;
      sites.set(site, row);
    }
  }
  out.share = out.actionJobs ? Math.round((out.blockedActionJobs / out.actionJobs) * 1000) / 1000 : 0;
  out.over = out.actionJobs > 0 && out.blockedActionJobs / out.actionJobs >= BLOCKS_OVER;
  out.sites = [...sites.values()].sort((a, b) => b.actionJobs - a.actionJobs || b.jobs - a.jobs || a.site.localeCompare(b.site)).slice(0, SITES_LISTED);
  return out;
}

// The trust count (invites lane, product compass rule 3), over the whole log: hand-backs after a sign-in request
// (help_closed handed_back) and approved cards; day-7 return is a customer message in days 7 to 13 after the first
// (null until day 14 starts), day-14 return one in days 14 to 20 (null until day 21; backup-drill, to compare with
// Muse). Counts, booleans and a UTC date only.
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function trustCount(all, now) {
  const signedInLive = all.filter((e) => e.type === "help_closed" && e.reason === "handed_back").length;
  const cardsApproved = all.filter((e) => e.type === "approval_closed" && e.answer === "approved").length;
  const days = all.filter((e) => e.type === "customer_message").map((e) => utcDay(e.at)).filter(Boolean).sort();
  const firstDay = days[0] ?? null;
  // A message in days <from> to <from + 6>: true, false once that week is over, null until then.
  const returned = (from) => {
    if (!firstDay) return null;
    if (days.some((d) => d >= addDays(firstDay, from) && d <= addDays(firstDay, from + 6))) return true;
    return now >= Date.parse(`${addDays(firstDay, from + 7)}T00:00:00Z`) ? false : null;
  };
  return { signedInLive, cardsApproved, trusted: signedInLive + cardsApproved > 0, firstDay, day7Return: returned(7), day14Return: returned(14) };
}

// Across tenants (one report each; a report with no trust, such as a cell that did not answer, is left out): of the
// active customers (any message), the share who trusted it, and the day-7 and day-14 return of those against the others,
// counted only where that week is over (or the customer came back in it).
export function trustShare(reports) {
  const active = reports.map((r) => r?.trust).filter((t) => t && t.firstDay);
  const trusted = active.filter((t) => t.trusted);
  const back = (key) => (list) => ({ returned: list.filter((t) => t[key] === true).length, known: list.filter((t) => t[key] !== null && t[key] !== undefined).length });
  const day7 = back("day7Return"), day14 = back("day14Return");
  return {
    active: active.length, trusted: trusted.length, share: active.length ? Math.round((trusted.length / active.length) * 100) / 100 : 0,
    day7: { trusted: day7(trusted), others: day7(active.filter((t) => !t.trusted)) },
    day14: { trusted: day14(trusted), others: day14(active.filter((t) => !t.trusted)) },
  };
}

function summaryCosts(dataDir, inWindow) {
  const calls = readSummaryCosts(dataDir).filter((c) => inWindow(new Date(c.at).toISOString()));
  return { summaryCalls: calls.length, summaryCostUsd: Math.round(calls.reduce((n, c) => n + c.usd, 0) * 1e6) / 1e6 };
}

// Problems solved, not activity (value-counts lane, decision 12): counts and UTC dates only, never a text,
// a target or a name. An edit on the approval card is a no plus a new draft (approval_closed has no
// "edited"), so it counts under approvedAfterNo.
const utcDay = (at) => (typeof at === "string" && /^\d{4}-\d\d-\d\d/.test(at) ? at.slice(0, 10) : null);
const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

function valueCounts(dataDir, all, inWindow, now) {
  // The jobs and their approval cards: cell/server/value.mjs (shared with the customer's "Your week" card).
  const records = jobRecords(all, inWindow);
  const { jobs } = records;
  const { cards, rejectedWithReason } = cardOutcomes(all, inWindow, records);

  const counted = [...jobs.values()].filter((j) => j.counted);
  // brain lane (decision 12): a done job whose last run found something in the customer's brain, so the customer
  // did not have to say it again. Read from the run record (searchBrain hits); a count only, never a title or text.
  const foundInBrain = (runId) => {
    if (typeof runId !== "string" || !/^[\w-]+$/.test(runId)) return false;
    const record = readJsonFile(join(dataDir, "runs", runId, "run.json"));
    return Array.isArray(record?.brainFound) && record.brainFound.some((f) => (Array.isArray(f?.slugs) && f.slugs.length > 0) || (Array.isArray(f?.hits) && f.hits.length > 0));
  };
  const withCards = counted.filter((j) => j.cards.length > 0);
  const firstMessage = all.find((e) => e.type === "customer_message" && utcDay(e.at));
  const firstDay = firstMessage ? utcDay(firstMessage.at) : null;
  // come-back lane: a routine's own run message is not the customer coming back.
  const messageDays = new Set(all.filter((e) => e.type === "customer_message" && !e.routine).map((e) => utcDay(e.at)).filter(Boolean));
  let day2Return = null;
  if (firstDay) {
    const second = nextDay(firstDay);
    if (messageDays.has(second)) day2Return = true;
    else if (now >= Date.parse(`${nextDay(second)}T00:00:00Z`)) day2Return = false;
  }
  return {
    jobs: counted.length,
    jobsDone: counted.filter((j) => j.end === "done").length,
    jobsNotDone: counted.filter((j) => j.end === "not_done" || j.end === "stopped" || j.end === "failed").length,
    jobsWithSend: counted.filter((j) => j.end === "done" && j.sent).length,
    approvedFirst: withCards.filter((j) => j.cards[0] === "approved").length,
    approvedAfterNo: withCards.filter((j) => j.cards[0] !== "approved" && j.cards.includes("approved")).length,
    neverApproved: withCards.filter((j) => !j.cards.includes("approved")).length,
    cards,
    rejectedWithReason,
    jobsDoneWithBrain: counted.filter((j) => j.end === "done" && foundInBrain(j.lastRun)).length,
    ...tableCounts(dataDir),
    activeDays: new Set(all.filter((e) => e.type === "customer_message" && inWindow(e.at)).map((e) => utcDay(e.at))).size,
    firstDay,
    day2Return,
    feedbackNotes: feedback(dataDir).notes.filter((n) => inWindow(n.at)).length,
    // weekly-summary lane: the "Your week" cards a visible chat showed in the window (does anyone open it?).
    weekCardsSeen: weekCardsSeen(dataDir, inWindow),
  };
}

// ------------------------------------------------------------------------------------------ cost per job
// What each job type costs (send-cost lane): from the run records the cell already keeps. The type comes from
// the outward kind the run proposed, else the job's target kind and the tools it used; never the job text. A job is
// counted when its first run started in the window and its last run has ended; its runs are summed (a retry is
// part of the job's cost). Wall time is the first start to the last end, so it holds any wait for the customer's
// answer; active time is the agent's own working time. Counts and numbers only: no text, target or id.
export const JOB_TYPES = ["connect", "message", "research", "site_change", "conversation", "other"];
const DAY_MS = 24 * 3600_000;
const READ_TOOLS = /^s\d+ (webSearch|webFetch|siteRead)\b/;

export function jobType(record) {
  const history = Array.isArray(record.history) ? record.history.map(String) : [];
  const proposed = history.map((h) => /^s\d+ outwardAction kind=([\w.]+)/.exec(h)?.[1]).filter(Boolean);
  const effects = Object.keys(record.result?.usage?.outwardEffects ?? record.usage?.outwardEffects ?? {});
  const kind = proposed[0] ?? effects[0] ?? "";
  if (kind === "linkedin.message") return "message";
  if (kind.startsWith("linkedin.connect")) return "connect";
  if (kind.startsWith("web.")) return "site_change";
  const targets = Array.isArray(record.job?.targets) ? record.job.targets : [];
  if (targets.some((t) => t?.kind === "site")) return "site_change";
  if (targets.length) return "other";
  const web = record.web ?? {};
  if ((Number(web.searches) || 0) + (Number(web.fetches) || 0) + (Number(record.site?.reads) || 0) > 0 || history.some((h) => READ_TOOLS.test(h))) return "research";
  return "conversation";
}

// The median (the mean of the two middle values for an even count) and the 95th percentile (nearest rank).
export function spread(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return { median: 0, p95: 0, max: 0 };
  const mid = v.length / 2;
  const median = v.length % 2 ? v[Math.floor(mid)] : (v[mid - 1] + v[mid]) / 2;
  return { median, p95: v[Math.ceil(0.95 * v.length) - 1], max: v[v.length - 1] };
}

const round = (x, places) => Math.round(x * 10 ** places) / 10 ** places;

// Each job's run records, oldest first (a retried or resumed job has several).
function jobRuns(dataDir) {
  const runsDir = join(dataDir, "runs");
  const jobs = new Map();
  for (const id of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    if (!RUN_ID.test(id)) continue;
    const record = readJsonFile(join(runsDir, id, "run.json"));
    if (!record || record.runId !== id || typeof record.jobId !== "string") continue;
    const list = jobs.get(record.jobId) ?? [];
    list.push(record);
    jobs.set(record.jobId, list);
  }
  for (const list of jobs.values()) list.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  return jobs;
}

function jobCost(dataDir, inWindow) {
  const jobs = jobRuns(dataDir);
  const rows = new Map();
  let unfinished = 0;
  for (const list of jobs.values()) {
    if (!inWindow(list[0].startedAt)) continue;
    const last = list[list.length - 1];
    if (!last.result?.endedAt) { unfinished += 1; continue; }
    const type = jobType(list.find((r) => jobType(r) !== "other") ?? last);
    const usage = (r) => r.result?.usage ?? r.usage ?? {};
    const row = rows.get(type) ?? { calls: [], costUsd: [], wallSeconds: [], activeSeconds: [] };
    row.calls.push(list.reduce((n, r) => n + (Number(usage(r).turns) || 0), 0));
    row.costUsd.push(list.reduce((n, r) => n + runCost(r), 0));
    row.wallSeconds.push(Math.max(0, Date.parse(last.result.endedAt) - Date.parse(list[0].startedAt)) / 1000);
    row.activeSeconds.push(list.reduce((n, r) => n + (Number(usage(r).activeMs) || 0), 0) / 1000);
    rows.set(type, row);
  }
  const out = {};
  for (const type of JOB_TYPES) {
    const row = rows.get(type);
    if (!row) continue;
    const s = (values, places) => Object.fromEntries(Object.entries(spread(values)).map(([k, x]) => [k, round(x, places)]));
    out[type] = { jobs: row.calls.length, calls: s(row.calls, 1), costUsd: s(row.costUsd, 6), wallSeconds: s(row.wallSeconds, 1), activeSeconds: s(row.activeSeconds, 1) };
  }
  return { ...out, unfinished };
}

// cell-hardening (st-signed-sessions, browser review F09): what one finished outward action costs, per model, from real
// jobs: each finished job that did at least one (a send, an invitation, a change on a site), its whole cost (model and
// advisor calls, the broker's RiskCheck included) shared out over its actions: an action's cost is its job's share, not
// measured alone. Per model: the median, p95 and max of those shares over the actions (a job of n actions counts n
// times), the mean (all cost over all actions), and whether there are enough
// actions from enough jobs (ACTIONS_MEASURED, as F09 asks of the fixture runs) to call it measured. A job's model is the
// one its acting runs used; acting runs on two models make it "mixed" (Codex review). Model ids and numbers only.
export const ACTIONS_MEASURED = 30;

// spread() over values that each stand for `weight` of them ([value, weight] pairs), without making the long list
// (Codex review 2: a job of many actions would). The same median and nearest-rank p95 as spread() on the long list.
export function weightedSpread(pairs) {
  const v = pairs.filter(([x, w]) => Number.isFinite(x) && Number.isSafeInteger(w) && w > 0).sort((a, b) => a[0] - b[0]);
  const total = v.reduce((n, [, w]) => n + w, 0);
  if (!total) return { median: 0, p95: 0, max: 0 };
  const at = (rank) => { let seen = 0; for (const [x, w] of v) { seen += w; if (seen >= rank) return x; } return v[v.length - 1][0]; };
  const median = total % 2 ? at((total + 1) / 2) : (at(total / 2) + at(total / 2 + 1)) / 2;
  return { median, p95: at(Math.ceil(0.95 * total)), max: v[v.length - 1][0] };
}
const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/;

function actionCost(dataDir, inWindow) {
  const rows = new Map();
  for (const list of jobRuns(dataDir).values()) {
    if (!inWindow(list[0].startedAt)) continue;
    const last = list[list.length - 1];
    if (!last.result?.endedAt) continue;
    const actionsOf = (r) => Object.values(r.result?.usage?.outwardEffects ?? r.usage?.outwardEffects ?? {})
      .reduce((m, x) => m + (Number.isSafeInteger(x) && x > 0 ? x : 0), 0);
    const actions = list.reduce((n, r) => n + actionsOf(r), 0);
    if (actions === 0) continue;
    const models = new Set(list.filter((r) => actionsOf(r) > 0).map((r) => (typeof r.modelId === "string" && MODEL_ID.test(r.modelId) ? r.modelId : "unknown")));
    const model = models.size === 1 ? [...models][0] : "mixed";
    const cost = list.reduce((n, r) => n + runCost(r), 0);
    const row = rows.get(model) ?? { jobs: 0, actions: 0, costUsd: 0, perAction: [] };
    row.jobs += 1;
    row.actions += actions;
    row.costUsd += cost;
    row.perAction.push([cost / actions, actions]);
    rows.set(model, row);
  }
  const out = {};
  for (const [model, row] of [...rows].sort(([a], [b]) => a.localeCompare(b))) {
    out[model] = { jobs: row.jobs, actions: row.actions, measured: row.actions >= ACTIONS_MEASURED && row.jobs >= ACTIONS_MEASURED / 3,
      meanUsd: round(row.costUsd / row.actions, 6),
      costPerActionUsd: Object.fromEntries(Object.entries(weightedSpread(row.perAction)).map(([k, x]) => [k, round(x, 6)])) };
  }
  return out;
}

// tables lane (decision 12): the tables the customer has (not the built-in Contacts) and the rows a run filled that are
// still there (not undone or deleted). Counts only, read from tables.db without changing it; none when it is absent.
function tableCounts(dataDir) {
  const path = join(dataDir, "tables", "tables.db");
  if (!existsSync(path)) return { tablesMade: 0, tableRowsKept: 0 };
  try {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const made = db.prepare("SELECT count(*) AS n FROM tbl WHERE builtIn IS NULL").get().n;
      const kept = db.prepare("SELECT count(*) AS n FROM row r JOIN tbl t ON t.id = r.tableId WHERE t.builtIn IS NULL AND (r.source LIKE 'job:%' OR r.source LIKE 'http%')").get().n;
      return { tablesMade: made, tableRowsKept: kept };
    } finally { db.close(); }
  } catch { return { tablesMade: 0, tableRowsKept: 0 }; }
}

// Each note with where it is: sent to the founder's inbox, pending, or undeliverable (a lasting refusal or too old;
// review SEC-003), so the operator sees what never reached the inbox.
export function feedback(dataDir) {
  const notes = new FeedbackNotes({ path: join(dataDir, "conversations", "feedback.jsonl") });
  let done = [];
  try { done = new FounderInbox({ notes, tenantId: "", sentPath: join(dataDir, "conversations", "feedback-sent.jsonl") }).rows(); } catch { done = []; }
  const status = new Map(done.map((row) => [row.id, row.undeliverable === undefined ? "sent" : `undeliverable (${row.undeliverable})`]));
  return { notes: notes.list().map(({ id, at, text }) => ({ at, text, status: status.get(id) ?? "pending" })) };
}

// ------------------------------------------------------------------------------------------ chat recordings
// The chat's session recordings (debug-replay lane), newest first; one past the 14 days is not shown (the
// cell server drops it within the hour).
function liveRecordings(dataDir, now) {
  const store = new SessionRecordings({ dir: join(dataDir, "recordings"), now: () => now });
  const cutoff = now - KEEP_DAYS * 24 * 3600_000;
  return { store, sessions: store.sessions().filter((s) => s.lastAt >= cutoff).reverse() };
}

export function recordings(dataDir, now = Date.now()) {
  return { sessions: liveRecordings(dataDir, now).sessions.map((s) => ({ id: s.id, lastAt: new Date(s.lastAt).toISOString(), bytes: s.bytes })) };
}

// One session's rrweb events (the newest session when none is named).
export function recording(dataDir, session, now = Date.now()) {
  const { store, sessions } = liveRecordings(dataDir, now);
  const id = session ?? sessions[0]?.id;
  if (!id) throw new Error("no recordings in this cell (recording is off, or nothing was recorded in the last 14 days)");
  if (!sessions.some((s) => s.id === id)) throw new Error(`no recording ${id}`);
  const found = sessions.find((s) => s.id === id);
  return { id, lastAt: new Date(found.lastAt).toISOString(), events: store.events(id) };
}

// ------------------------------------------------------------------------------------------ agent runs
// The operator's run viewer (debug-replay lane): what the agent did, read from the run records, the chat
// events and the saved page reads the cell already keeps. Nothing new is recorded for it.
const RUN_ID = /^run_[A-Za-z0-9]{1,64}$/;
// The saved page reads sent back for one run, at most (the newest kept first: a failure is near the end).
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

// evidence-report lane: a run's end block counts as the runner saved them (Done, Not done, Check lines), or null for a
// run from before the lane. Numbers only.
export function evidenceOfRecord(record) {
  const e = record?.evidence;
  if (!e || typeof e !== "object") return null;
  const n = (x) => (Number.isInteger(x) && x >= 0 ? x : 0);
  return { done: n(e.done), notDone: n(e.notDone), check: n(e.check) };
}

// The window's runs: how many ended with their counts saved, how many of those said something under Not done or Check
// (the gaps a summary alone could hide), and the lines under each heading.
function evidenceTotals(dataDir, inWindow) {
  const out = { runs: 0, counted: 0, withGaps: 0, done: 0, notDone: 0, check: 0 };
  for (const record of runRecords(dataDir).values()) {
    if (!inWindow(record.startedAt) || record.status !== "terminal") continue;
    out.runs += 1;
    const e = evidenceOfRecord(record);
    if (!e) continue;
    out.counted += 1;
    if (e.notDone + e.check > 0) out.withGaps += 1;
    out.done += e.done;
    out.notDone += e.notDone;
    out.check += e.check;
  }
  return out;
}

function readJsonFile(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function runCost(record) {
  const usage = record.result?.usage ?? record.usage ?? {};
  return Math.round(((Number(usage.modelCostUsd) || 0) + (Number(usage.advisorCostUsd) || 0)) * 1e6) / 1e6;
}

function runState(record) {
  return record.result?.state ?? record.status ?? "unknown";
}

// Why a run ended, as codes only (real-failures lane): the contract's EndCode, StopReason kind and RunError code.
// Anything else in a record is dropped here; the operator's terminal checks the same lists again.
export const END_CODES = ["out_of_credit", "ai_busy", "ai_down", "job_too_big", "stuck", "limit_reached", "stopped", "signed_out",
  "site_stopped", "interrupted", "our_side", "private_fact"];
export const STOP_KINDS = ["limit", "supervisor", "loop_detected", "broker_stop", "session_expired", "model_not_qualified", "private_fact"];
export const ERROR_CODES = ["model_error", "browser_error", "broker_error", "internal"];
const codeIn = (list, value) => (typeof value === "string" && list.includes(value) ? value : null);

// The record's end code first (the chat's run_ended when the record has none). action-first item 2: when the chat told the
// customer another known code (planEnd rewrites a plan cap's 0-step job_too_big to limit_reached), `told` carries it, so
// the operator sees both (Jev 0.92 record first; 0.79 for told).
function whyEnded(result, ended) {
  const recorded = codeIn(END_CODES, result?.end?.code);
  const said = codeIn(END_CODES, ended?.end?.code);
  return {
    end: codeIn(END_CODES, result?.end?.code ?? ended?.end?.code),
    ...(recorded && said && said !== recorded ? { told: said } : {}),
    stop: codeIn(STOP_KINDS, result?.stop?.kind),
    error: codeIn(ERROR_CODES, result?.error?.code),
  };
}

// The newest runs first: time, job text (first 80 characters), state, steps, cost, and why it ended.
export function runs(dataDir, last = 20) {
  const runsDir = join(dataDir, "runs");
  const all = [];
  const ended = new Map();
  for (const e of readLines(join(dataDir, "conversations", "events.jsonl"))) if (e.type === "run_ended" && typeof e.runId === "string") ended.set(e.runId, e);
  for (const id of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    if (!RUN_ID.test(id)) continue;
    const record = readJsonFile(join(runsDir, id, "run.json"));
    if (!record || record.runId !== id) continue;
    all.push({
      runId: id,
      startedAt: String(record.startedAt ?? ""),
      job: String(record.job?.text ?? "").slice(0, 80),
      state: runState(record),
      steps: Number(record.step) || 0,
      costUsd: runCost(record),
      ...whyEnded(record.result, ended.get(id)),
      evidence: evidenceOfRecord(record),
    });
  }
  all.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.runId.localeCompare(a.runId));
  return { runs: all.slice(0, last) };
}

// Failures by cause (real-failures lane): the runs started in the last days that ended not_done, stopped or failed,
// or that left unresolved attempts, grouped by end code. A run is known by its record or, when the plan refused
// it before it started (run_limit_<id>, no record), by its chat events only, so the totals match the value counts.
// Codes, counts and run ids only: never the job text, a page or a target.
const FAILURE_RUN_ID = /^run_(limit_)?[A-Za-z0-9]{1,64}$/;
const NOT_FINISHED = ["not_done", "stopped", "failed"];

// Every run the failures read knows: by its record, or by its chat events only (a run the plan refused). Each with its
// state, why it ended (codes), its unresolved attempts, its help requests' reasons (read in the cell only), its block
// tags and its end report's unknown outcomes (failures-to-evals lane).
function knownRuns(dataDir) {
  const events = readLines(join(dataDir, "conversations", "events.jsonl"));
  const known = new Map();
  const runOf = (runId) => {
    if (!known.has(runId)) known.set(runId, { runId, startedAt: null, state: null, result: null, ended: null, from: Infinity, to: Infinity, unresolved: 0, helps: [], blocks: [] });
    return known.get(runId);
  };
  for (const e of events) {
    if (typeof e.runId !== "string" || !FAILURE_RUN_ID.test(e.runId)) continue;
    if (e.type === "run_started") { const r = runOf(e.runId); r.startedAt ??= e.at; r.from = Number(e.seq); }
    if (e.type === "run_ended") { const r = runOf(e.runId); r.ended = e; r.to = Number(e.seq); }
  }
  const runsDir = join(dataDir, "runs");
  const triesFile = readJsonFile(join(dataDir, "rented", "tries.json"));
  const tries = triesFile && typeof triesFile === "object" && !Array.isArray(triesFile) ? triesFile : {};
  for (const id of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    if (!RUN_ID.test(id)) continue;
    const record = readJsonFile(join(runsDir, id, "run.json"));
    if (!record || record.runId !== id) continue;
    const r = runOf(id);
    r.startedAt = record.startedAt ?? r.startedAt;
    r.result = record.result ?? null;
    r.state = runState(record);
    r.blocks = [...new Set(blockTags(record, tries[id]).blocks.map((b) => b.cause))];
  }
  for (const e of events) {
    // Unresolved attempts: a stop between a run's start and its end that left an outward attempt unknown.
    if (e.type === "stopped" && Array.isArray(e.unresolvedAttempts) && e.unresolvedAttempts.length > 0) {
      for (const r of known.values()) {
        if (e.runId === r.runId || (Number(e.seq) >= r.from && Number(e.seq) <= r.to && !(e.runId && e.runId !== r.runId))) r.unresolved += 1;
      }
    }
    if (e.type === "help_needed" && typeof e.runId === "string" && known.has(e.runId)) known.get(e.runId).helps.push(String(e.reason ?? ""));
  }
  return [...known.values()];
}

// One run's cause code (cell/server/failure-causes.mjs), or null when it is not a failure.
function runCause(r) {
  const why = whyEnded(r.result, r.ended);
  const reportUnknown = Array.isArray(r.result?.report?.unknown) ? r.result.report.unknown.length : 0;
  return causeOf({ state: r.result?.state ?? r.ended?.state ?? r.state, ...why, unknown: r.unresolved + reportUnknown, blocks: r.blocks, helps: r.helps });
}

// failures-to-evals lane: the failures' causes per UTC week (Monday first), the newest `weeks` weeks, by when the run
// started. Codes and counts only.
export function causeWeeks(dataDir, weeks = 4, now = Date.now()) {
  const day = new Date(now);
  const monday = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) - ((day.getUTCDay() + 6) % 7) * 86_400_000;
  const starts = Array.from({ length: weeks }, (_, i) => monday - (weeks - 1 - i) * 7 * 86_400_000);
  const codes = starts.map(() => []);
  for (const r of knownRuns(dataDir)) {
    const at = Date.parse(r.startedAt);
    if (!Number.isFinite(at) || at < starts[0] || at > now) continue;
    const cause = runCause(r);
    if (cause) codes[starts.findLastIndex((s) => at >= s)].push(cause);
  }
  return starts.map((s, i) => ({ week: new Date(s).toISOString().slice(0, 10), total: codes[i].length, causes: countCauses(codes[i]) }));
}

export function failures(dataDir, days = 7, now = Date.now()) {
  const since = now - days * 24 * 3600_000;
  const causes = new Map();
  const groups = new Map();
  let total = 0;
  for (const r of knownRuns(dataDir)) {
    const at = Date.parse(r.startedAt);
    if (!Number.isFinite(at) || at < since || at > now) continue;
    const cause = runCause(r);
    if (cause) { const c = causes.get(cause) ?? { cause, count: 0, runIds: [] }; c.count += 1; c.runIds.push({ runId: r.runId, startedAt: new Date(at).toISOString() }); causes.set(cause, c); }
    const state = r.result?.state ?? r.ended?.state ?? r.state;
    if (!NOT_FINISHED.includes(state) && r.unresolved === 0) continue;
    const why = whyEnded(r.result, r.ended);
    const key = why.end ?? (r.unresolved > 0 && !NOT_FINISHED.includes(state) ? "unresolved" : "no code");
    const g = groups.get(key) ?? { code: key, count: 0, states: {}, stops: {}, errors: {}, unresolved: 0, runIds: [] };
    if (why.told) { g.told ??= {}; g.told[why.told] = (g.told[why.told] ?? 0) + 1; }
    g.count += 1;
    const stateKey = [...NOT_FINISHED, "done"].includes(state) ? state : "unknown";
    g.states[stateKey] = (g.states[stateKey] ?? 0) + 1;
    if (why.stop) g.stops[why.stop] = (g.stops[why.stop] ?? 0) + 1;
    if (why.error) g.errors[why.error] = (g.errors[why.error] ?? 0) + 1;
    if (r.unresolved > 0) g.unresolved += 1;
    g.runIds.push({ runId: r.runId, startedAt: new Date(at).toISOString() });
    groups.set(key, g);
    total += 1;
  }
  const list = [...groups.values()].map((g) => ({
    ...g, runIds: g.runIds.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.runId.localeCompare(a.runId)).map((x) => x.runId),
  })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  // failures-to-evals lane: every failure by its one cause (help requests and site blocks too), the most first.
  const byCause = [...causes.values()].map((c) => ({
    ...c, runIds: c.runIds.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.runId.localeCompare(a.runId)).map((x) => x.runId),
  })).sort((a, b) => b.count - a.count || CAUSE_CODES.indexOf(a.cause) - CAUSE_CODES.indexOf(b.cause));
  return { days, since: new Date(since).toISOString(), total, groups: list, causes: byCause, handSettled: handSettled(dataDir, days, now) };
}

// egress-learn lane: an outward attempt the verifier did not settle (a person resolved it, or startup recovery marked it
// unknown) is a failure too: the verifier should have known. Grouped by kind and site (the target's origin only, never
// its path), with how it was settled and the attempt ids. Read from the broker's settlements under <data>/broker.
const KIND = /^[a-z]+\.[a-z_]{1,40}$/;
const ATTEMPT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SETTLED_BY = ["customer", "startup_recovery"];
const ATTEMPT_STATES = ["done", "not_done", "unknown"];
export function handSettled(dataDir, days = 7, now = Date.now()) {
  const since = now - days * 24 * 3600_000;
  const root = join(dataDir, "broker");
  const groups = new Map();
  let total = 0;
  for (const tenant of existsSync(root) ? readdirSync(root) : []) {
    const dir = join(root, tenant, "broker", "attempts");
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (!name.endsWith(".json")) continue;
      const a = readJsonFile(join(dir, name))?.attempt;
      if (!a || typeof a !== "object" || typeof a.settledBy !== "string" || a.settledBy === "verifier") continue;
      const at = Date.parse(a.settledAt ?? a.claimedAt);
      if (!Number.isFinite(at) || at < since || at > now) continue;
      const kind = typeof a.kind === "string" && KIND.test(a.kind) ? a.kind : "unknown kind";
      let site = "unknown site";
      try { const u = new URL(String(a.canonicalTarget)); if (u.protocol === "https:" || u.protocol === "http:") site = u.origin; } catch { /* no site */ }
      const by = SETTLED_BY.includes(a.settledBy) ? a.settledBy : "other";
      const key = `${kind} ${site}`;
      const g = groups.get(key) ?? { kind, site, count: 0, by: {}, states: {}, attemptIds: [] };
      g.count += 1;
      g.by[by] = (g.by[by] ?? 0) + 1;
      const state = ATTEMPT_STATES.includes(a.state) ? a.state : "other";
      g.states[state] = (g.states[state] ?? 0) + 1;
      if (typeof a.id === "string" && ATTEMPT_ID.test(a.id)) g.attemptIds.push({ id: a.id, at });
      groups.set(key, g);
      total += 1;
    }
  }
  const list = [...groups.values()].map((g) => ({ ...g, attemptIds: g.attemptIds.sort((x, y) => y.at - x.at || x.id.localeCompare(y.id)).map((x) => x.id) }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.site.localeCompare(b.site));
  return { total, groups: list };
}

// egress-learn lane: the gate's shape lines (runs/<id>/shapes.jsonl) since some days, for one site's origin or all. A
// line is a request's shape and never a value (packages/browser/src/shapes.ts); each is rebuilt here from the fields a
// shape line has, with their types checked, and anything else is dropped. At most 100,000 lines, newest runs first.
const MAX_SHAPE_LINES = 100_000;
const short = (v, max = 200) => (typeof v === "string" && v.length <= max ? v : undefined);
const SHAPE_PHASES = ["outside", "during", "after_2xx"];
function shapeOf(x, runId) {
  if (!x || x.v !== 1 || !Number.isFinite(Date.parse(x.at))) return null;
  const at = new Date(Date.parse(x.at)).toISOString();
  // A capped marker: the run's log was cut short. It is kept for every site (a replay must fail on it).
  if (x.capped === true) return { v: 1, at, run: runId, origin: "*", method: "-", path: "-", type: "-", query: [], body: { kind: "empty", keys: [] },
    action: false, outbound: false, headerOutbound: false, decision: "blocked", phase: "outside", capped: true };
  const origin = short(x.origin), method = short(x.method, 20), type = short(x.type, 40);
  if (!origin || !method || !type) return null;
  if (!["left", "blocked"].includes(x.decision) || !SHAPE_PHASES.includes(x.phase)) return null;
  // Never dropped in silence (review F5): a part too long, or of the wrong type, becomes <key>, {text}, {long} or a body
  // cut short, which no draft uses and every replay treats as unknown.
  const path = short(x.path, 2000) ?? "{long}";
  const query = Array.isArray(x.query) ? x.query.slice(0, 51).map((q) => (Array.isArray(q) && q.length === 2 && short(q[0], 80) && short(q[1], 200) !== undefined ? [q[0], q[1]] : ["<key>", "{text}"])) : [];
  const rawKeys = Array.isArray(x.body?.keys) ? x.body.keys : [];
  const keysOk = rawKeys.length <= 200 && rawKeys.every((k) => short(k, 300));
  const line = {
    v: 1, at, run: runId, origin, method, path, type, query,
    body: { kind: short(x.body?.kind, 20) ?? "other", keys: keysOk ? rawKeys : [], ...(x.body?.truncated === true || !keysOk ? { truncated: true } : {}) },
    action: x.action === true, outbound: x.outbound === true, headerOutbound: x.headerOutbound === true, decision: x.decision, phase: x.phase,
  };
  if (["query", "mutation", "subscription", "opaque"].includes(x.gql)) line.gql = x.gql;
  if (short(x.op, 120) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(x.op)) line.op = x.op;
  if (short(x.tool, 40) && /^[A-Za-z_]+$/.test(x.tool)) line.tool = x.tool;   // which tool the line belongs to (round 4)
  if (Array.isArray(x.overrides) && x.overrides.length) {
    line.overrides = x.overrides.slice(0, 10).map((o) => ({ header: short(o?.header, 60) ?? "<key>", method: short(o?.method, 30) ?? "<value>" }));
  }
  if (short(x.why, 40) && /^[a-z_0-9]+$/.test(x.why)) line.why = x.why;
  if (x.unrelated === true) line.unrelated = true;
  if (short(x.attempt, 80) && ATTEMPT_ID.test(x.attempt)) line.attempt = x.attempt;
  if (x.main === true) line.main = true;
  return line;
}
export function shapes(dataDir, days = 7, site = null, now = Date.now()) {
  const since = now - days * 24 * 3600_000;
  const runsDir = join(dataDir, "runs");
  const ids = (existsSync(runsDir) ? readdirSync(runsDir) : []).filter((id) => RUN_ID.test(id) && existsSync(join(runsDir, id, "shapes.jsonl")));
  ids.sort((a, b) => statSync(join(runsDir, b, "shapes.jsonl")).mtimeMs - statSync(join(runsDir, a, "shapes.jsonl")).mtimeMs);
  const lines = [];
  for (const id of ids) {
    for (const raw of readLines(join(runsDir, id, "shapes.jsonl"))) {
      const line = shapeOf(raw, id);
      if (!line || Date.parse(line.at) < since || Date.parse(line.at) > now || (site && line.origin !== site && !line.capped)) continue;
      if (lines.length >= MAX_SHAPE_LINES) return { days, since: new Date(since).toISOString(), site, truncated: true, lines };
      lines.push(line);
    }
  }
  return { days, since: new Date(since).toISOString(), site, lines };
}

// The chat events of one run: from its run_started to its run_ended (one run is active at a time, so the
// approvals, help, receipts and stops in between are its own), plus any event that names the run.
function runEvents(dataDir, runId) {
  const events = readLines(join(dataDir, "conversations", "events.jsonl"));
  const start = events.find((e) => e.type === "run_started" && e.runId === runId);
  const end = events.find((e) => e.type === "run_ended" && e.runId === runId);
  const from = start?.seq ?? Infinity;
  const to = end?.seq ?? Infinity;
  return events.filter((e) => e.runId === runId || (e.seq >= from && e.seq <= to && !(e.runId && e.runId !== runId)));
}

// One timeline line for a chat event, or null when the event says nothing the step lines do not.
function eventLine(e) {
  switch (e.type) {
    case "approval_needed": return `approval asked: ${e.kind} to ${e.target}${e.text === undefined ? "" : ` with the text "${e.text}"`}${e.reason ? ` (${e.reason})` : ""}`;
    case "approval_closed": return `approval answered: ${e.answer}${e.withReason === true ? " (with a reason)" : ""}`;
    case "help_needed": return `help asked: ${e.reason}`;
    case "help_closed": return `help closed: ${e.reason}`;
    case "receipt": return `receipt ${e.receipt?.id}: ${e.receipt?.kind} to ${e.receipt?.target} -> ${e.receipt?.state}`;
    case "stopped": return `stopped: ${e.reason}${e.unresolvedAttempts?.length ? ` (unresolved attempts: ${e.unresolvedAttempts.length})` : ""}`;
    case "run_ended": return `run ended ${e.state}: ${e.summary}`;
    case "customer_message": return `customer: ${e.text}`;
    case "agent_message": return e.runId ? null : `agent: ${e.text}`;
    default: return null;
  }
}

const EVENT_KIND = { approval_needed: "approval", approval_closed: "approval", help_needed: "help", help_closed: "help", receipt: "receipt", stopped: "stop", run_ended: "end", customer_message: "chat", agent_message: "chat" };

// A saved page read, as the viewer shows it (the conversation bodies are left out: the lines hold what the
// page showed).
function snapshotView(stored) {
  return {
    id: String(stored.snapshotId ?? ""),
    at: String(stored.capturedAt ?? ""),
    url: String(stored.url ?? ""),
    title: String(stored.title ?? ""),
    pageKind: String(stored.safety?.pageKind ?? ""),
    lines: Array.isArray(stored.lines) ? stored.lines.map(String) : [],
    elements: Array.isArray(stored.elements) ? stored.elements.map((el) => ({
      ref: String(el.ref ?? ""), role: String(el.role ?? ""), name: String(el.name ?? ""),
      ...(el.value === undefined ? {} : { value: String(el.value) }), ...(el.href ? { href: String(el.href) } : {}),
      ...(el.disabled ? { disabled: true } : {}),
    })) : [],
  };
}

// One run: its record, a timeline of steps (each tool call and its result line, with the page reads saved
// during it) and chat events (approvals, help, receipts, stops, the end), in time order. With snapshots,
// the saved page reads are included, the newest first up to MAX_SNAPSHOT_BYTES.
export function run(dataDir, runId, { snapshots = false, maxSnapshotBytes = MAX_SNAPSHOT_BYTES } = {}) {
  if (!RUN_ID.test(String(runId))) throw new Error("a run id looks like run_<letters and digits>");
  const dir = join(dataDir, "runs", runId);
  const record = readJsonFile(join(dir, "run.json"));
  if (!record || record.runId !== runId) throw new Error(`no run ${runId}`);
  const events = runEvents(dataDir, runId);

  // Steps from the history lines ("s3 click ref=e1 → ok; ..."); a step waiting for the customer has two
  // lines. Each tool call's status event (agent_message with the run id) gives its time, in order.
  const steps = [];
  const byNumber = new Map();
  const loose = [];
  for (const line of Array.isArray(record.history) ? record.history.map(String) : []) {
    const m = line.match(/^s(\d+) (.*)$/s);
    if (!m) { loose.push(line); continue; }
    const n = Number(m[1]);
    let step = byNumber.get(n);
    if (!step) {
      step = { step: n, tool: m[2].startsWith("(no tool call") ? null : m[2].split(/[\s→]/)[0], lines: [], snapshots: [] };
      byNumber.set(n, step);
      steps.push(step);
    }
    step.lines.push(m[2]);
  }
  // A step's time: the model answer it came from (the run's usage log settles one model call per step, a
  // failed attempt aside); else the tool call's status event in the chat, in order.
  const reserved = new Set();
  const answers = [];
  for (const line of readLines(join(dir, "usage.jsonl"))) {
    if (line.reserve?.purpose === "model") reserved.add(line.reserve.id);
    else if (line.settle && reserved.has(line.settle.reservationId) && !String(line.settle.provider ?? "").startsWith("attempt-")) answers.push(String(line.settle.at ?? ""));
  }
  if (answers.length) {
    for (const s of steps) if (answers[s.step - 1]) s.at = answers[s.step - 1];
  } else {
    const statusEvents = events.filter((e) => e.type === "agent_message" && e.runId === runId);
    steps.filter((s) => s.tool).forEach((s, i) => { if (statusEvents[i]) s.at = String(statusEvents[i].at ?? ""); });
  }

  // Saved page reads, each under the step whose time is the latest at or before its own.
  let snapshotFiles = [];
  try { snapshotFiles = readdirSync(join(dir, "snapshots")).filter((f) => /^snap_[A-Za-z0-9]+\.json$/.test(f)); } catch { /* none */ }
  const reads = snapshotFiles.map((f) => readJsonFile(join(dir, "snapshots", f))).filter(Boolean).map(snapshotView)
    .sort((a, b) => a.at.localeCompare(b.at));
  const timed = steps.filter((s) => s.at);
  const before = [];
  for (const read of reads) {
    const owner = timed.filter((s) => s.at <= read.at).at(-1);
    (owner ? owner.snapshots : before).push(read);
  }
  let omitted = 0;
  if (snapshots) {
    let budget = maxSnapshotBytes;
    for (const read of [...reads].reverse()) {
      const size = Buffer.byteLength(JSON.stringify(read));
      if (size <= budget) { budget -= size; read.kept = true; } else omitted += 1;
    }
  }
  const shown = (list) => (snapshots ? list.filter((r) => r.kept).map(({ kept, ...r }) => r) : list.map(({ id, at, url, title, pageKind }) => ({ id, at, url, title, pageKind })));

  const timeline = [];
  if (before.length) timeline.push({ kind: "reads", at: before[0].at, snapshots: shown(before) });
  let lastAt = String(record.startedAt ?? "");
  for (const s of steps) {
    if (s.at) lastAt = s.at;
    timeline.push({ kind: "step", at: s.at ?? lastAt, timed: Boolean(s.at), step: s.step, tool: s.tool, lines: s.lines, snapshots: shown(s.snapshots) });
  }
  for (const line of loose) timeline.push({ kind: "note", at: lastAt, text: line });
  for (const e of events) {
    const text = eventLine(e);
    if (text !== null) timeline.push({ kind: EVENT_KIND[e.type] ?? "event", at: String(e.at ?? ""), text });
  }
  // The run's own end: why it stopped or failed (the chat's run_ended event carries only the summary).
  const ended = record.result;
  if (ended) {
    const at = String(ended.endedAt ?? lastAt);
    if (ended.stop) timeline.push({ kind: "stop", at, text: `stop: ${ended.stop.kind}${ended.stop.limit ? ` (${ended.stop.limit})` : ""}${ended.stop.reason ? `: ${ended.stop.reason}` : ""}` });
    if (ended.error) timeline.push({ kind: "error", at, text: `error ${ended.error.code}: ${ended.error.message}` });
    if (!events.some((e) => e.type === "run_ended")) timeline.push({ kind: "end", at, text: `run ended ${ended.state}: ${ended.summary}` });
  }
  // Stable by time: steps without their own time stay after the step before them.
  const ordered = timeline.map((entry, i) => ({ entry, i })).sort((a, b) => a.entry.at.localeCompare(b.entry.at) || a.i - b.i).map(({ entry }) => entry);

  const result = record.result ?? {};
  return {
    run: {
      runId,
      job: String(record.job?.text ?? ""),
      startedAt: String(record.startedAt ?? ""),
      endedAt: String(result.endedAt ?? ""),
      state: runState(record),
      status: String(record.status ?? ""),
      steps: Number(record.step) || 0,
      costUsd: runCost(record),
      modelId: String(record.modelId ?? ""),
      summary: String(result.summary ?? ""),
      ...(result.stop ? { stop: result.stop } : {}),
      ...(result.error ? { error: result.error } : {}),
      receipts: Array.isArray(record.receipts) ? record.receipts.map(String) : [],
    },
    timeline: ordered,
    snapshotCount: reads.length,
    ...(snapshots ? { omittedSnapshots: omitted } : {}),
  };
}

// ------------------------------------------------------------------------------------------ scorecard
// scorecard lane (docs/qa/useful-outcome.md): one row per job, for the operator's weekly scorecard (scripts/scorecard.ts),
// which joins every cell's rows into weeks and cohorts. A row is counts, times, codes and a hashed job id: never a text,
// a target, a page or a name. Whether the job was useful, and how strong the evidence is, is decided here, by the table
// in docs/qa/useful-outcome.md; the operator's side only counts.
//   category    send (a message or another outward send), connect (an invitation), change (any other change on a site),
//               draft (words asked for a draft and nothing outward was asked), research (a read, a search, an answer)
//   evidence    page_verified, customer_accepted, customer_kept, routine_delivered (useful); hand_settled, unsent_draft,
//               model_done, not_done, running (not useful). The strongest one the job reached.
//   corrections cards the customer said no to (an edit is a no and a new draft), and drafts sent after a change
//   rescues     outward actions settled by someone but the page's verifier (a customer's or a restart's word)
export const SCORECARD_CATEGORIES = ["send", "connect", "change", "draft", "research"];
export const USEFUL_EVIDENCE = ["page_verified", "customer_accepted", "customer_kept", "routine_delivered"];
export const OTHER_EVIDENCE = ["hand_settled", "unsent_draft", "model_done", "not_done", "running"];
export const SCORECARD_WEEKS = 26;
const VERIFIED_BY = new Set([undefined, "verifier", "recheck"]);
const KEPT_SIGNALS = new Set(["shared", "downloaded", "copied"]);
const DRAFT_SIGNALS = new Set(["copied", "shared", "downloaded", "card_used", "card_used_edited"]);
// Generic words that ask for a draft only, English and Spanish (the testers' languages), at the start of a clause.
const DRAFT_ASK = /(?:^|[.!?;:\n,]\s*)(?:please\s+|por favor\s+)?(?:draft|write (?:me )?(?:a|an|the|some)\b|prepare (?:a|an)\b|redacta|redactar|prepara un|escribe(?:me)? un|haz(?:me)? un borrador)/i;
const weekStartOf = (ms) => { const d = new Date(ms); const day = (d.getUTCDay() + 6) % 7; return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day); };
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const hashId = (id) => createHash("sha256").update(String(id)).digest("hex").slice(0, 12);
// A native (OpenClaw) turn ends with the runtime-reported agent_message, never a run_ended (F7, 2026-11-05). Its state
// reads as a run's (completed is done) at the turn's own end; the same test as agent-host.mjs chatTurnsFor.
const NATIVE_END_STATE = { completed: "done", stopped: "stopped", failed: "failed" };
// Cron receipts use the full SHA-256 identity, unlike native customer turns (NATIVE_ID).
const SCHEDULED_NATIVE_ID = /^oc_cron_[0-9a-f]{64}$/;
function nativeEndOf(e) {
  const turn = e?.type === "agent_message" ? e.runtimeTurn : null;
  if (!turn || turn.runtime !== "openclaw" || turn.assurance !== "runtime-reported" || turn.runId !== e.runId
    || (SCHEDULED_NATIVE_ID.test(e.runId) && turn.error?.code === "interrupted")
    || !Object.hasOwn(NATIVE_END_STATE, turn.state)) return null;
  return { state: NATIVE_END_STATE[turn.state], at: Number.isFinite(Date.parse(turn.endedAt)) ? turn.endedAt : e.at };
}

function scorecardCategory(records, outward, runCount) {
  const kinds = records.map((r) => jobType(r));
  if (kinds.includes("connect")) return "connect";
  if (kinds.includes("message")) return "send";
  // A site address describes scope, not an outward request. Only typed read finishes on every retry
  // can override it; a card, receipt or observed action always retains the action category.
  const acted = records.some((r) => (r.history ?? []).some((h) => /^s\d+ outwardAction\b/.test(String(h)))
    || Object.keys(r.result?.usage?.outwardEffects ?? r.usage?.outwardEffects ?? {}).length);
  if (!outward && !acted && records.length === runCount && records.length && records.every((r) => r.completionAsked === "read")) return "research";
  if (kinds.includes("site_change") || outward) return "change";
  const folded = (text) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  if (records.some((r) => typeof r.job?.text === "string" && DRAFT_ASK.test(folded(r.job.text)))) return "draft";
  return "research";
}

// The north star's first session (decision 75): from the customer's first own message until 30 minutes with no activity.
// Activity is the customer's own (a message that is not a routine's, a card answered, a sign-in handed back, a result
// kept) and the agent's events of a job started inside the session (a start, an end, a receipt), so a job the customer
// waits for still counts (Jev scorecard-first-session-activity: B, 0.92). useful: a useful outcome inside it; founderNotes:
// notes sent to the founder inside it (founder help; the founder's replies and fixes are in the integrator's log).
export const SESSION_IDLE_MS = 30 * 60_000;
function firstSession(all, signals, own, start, rows, dataDir) {
  const events = [];
  for (const e of all) {
    const t = Date.parse(e.at);
    if (!Number.isFinite(t) || t < start) continue;
    if ((e.type === "customer_message" && !e.routine && own(e)) || e.type === "approval_closed" || e.type === "plan_closed"
      || (e.type === "help_closed" && e.reason === "handed_back")) events.push({ t, customer: true });
    else if (e.type === "run_started" && e.jobId && e.runId) events.push({ t, jobId: e.jobId, runId: e.runId, starts: own(e) });
    else if ((e.type === "run_ended" || nativeEndOf(e)) && e.runId) events.push({ t, runId: e.runId });
    else if (e.type === "receipt" && e.receipt?.jobId) events.push({ t, jobId: e.receipt.jobId });
  }
  for (const list of signals.values()) for (const s of list) { const t = Date.parse(s.at); if (t >= start) events.push({ t, customer: true }); }
  events.sort((a, b) => a.t - b.t);
  const jobs = new Set(), runs = new Set();   // the customer's own jobs started inside the session, and their runs
  let end = start;
  for (const e of events) {
    if (e.t > end + SESSION_IDLE_MS) break;
    if (e.starts) { jobs.add(e.jobId); runs.add(e.runId); }
    else if (e.runId && jobs.has(e.jobId)) runs.add(e.runId);
    if (e.customer || jobs.has(e.jobId) || runs.has(e.runId)) end = e.t;
  }
  const hashes = new Set([...jobs].map(hashId));
  const useful = rows.filter((r) => r.useful && !r.automated && Date.parse(r.usefulAt) >= start && Date.parse(r.usefulAt) <= end)
    .sort((a, b) => a.usefulAt.localeCompare(b.usefulAt));
  // A note in the idle tail (before the 30 minutes ran out) is still in the session (Codex scorecard F8).
  const notes = feedback(dataDir).notes.filter((n) => { const t = Date.parse(n.at); return t >= start && t <= end + SESSION_IDLE_MS; }).length;
  return { start: isoOf(start), end: isoOf(end), jobs: rows.filter((r) => hashes.has(r.job)).length, useful: useful.length > 0,
    usefulAt: useful[0]?.usefulAt ?? null, evidence: useful[0]?.evidence ?? null, founderNotes: notes };
}

export function scorecardRows(dataDir, now = Date.now()) {
  const all = readLines(join(dataDir, "conversations", "events.jsonl"));
  const automation = automationAgents(dataDir);
  const records = runRecords(dataDir);
  const nativeTurns = nativeTurnRecords(dataDir);
  const signals = new Map();
  for (const row of readOutcomes(dataDir)) {
    const list = signals.get(row.jobId) ?? [];
    list.push(row);
    signals.set(row.jobId, list);
  }
  const routineJobs = new Set(all.filter((e) => e.type === "customer_message" && e.routine && typeof e.messageId === "string" && e.messageId.startsWith("msg_"))
    .map((e) => `job_${e.messageId.slice(4)}`));
  const answers = new Map(all.filter((e) => e.type === "approval_closed" && e.proposalId).map((e) => [e.proposalId, { answer: e.answer, at: e.at }]));
  const jobs = new Map();
  const jobOfRun = new Map();
  const nativeStarts = new Map(), nativeTerminal = new Set();
  for (const event of all) {
    let e = event;
    // Before cron progress was logged, the receipt alone carried the job and start. Recover that
    // same job, never a second one when a start or a replayed receipt is also present.
    if (e.type !== "run_started") {
      if (!SCHEDULED_NATIVE_ID.test(e.runId) || !nativeEndOf(e) || typeof e.runtimeTurn.jobId !== "string"
        || !e.runtimeTurn.jobId || !Number.isFinite(Date.parse(e.runtimeTurn.startedAt))) continue;
      e = { ...e, at: e.runtimeTurn.startedAt, jobId: e.runtimeTurn.jobId };
    }
    if (!e.jobId || !e.runId) continue;
    const job = jobs.get(e.jobId) ?? { at: e.at, agentId: typeof e.agentId === "string" ? e.agentId : "a1", runs: [], cards: [], receipts: [], end: null, endedAt: null, nativeEnds: [] };
    if (SCHEDULED_NATIVE_ID.test(e.runId)) {
      routineJobs.add(e.jobId);
      if (Date.parse(e.at) < Date.parse(job.at)) job.at = e.at;
    }
    if (!job.runs.includes(e.runId)) job.runs.push(e.runId);
    job.end = null;
    job.endedAt = null;
    jobOfRun.set(e.runId, e.jobId);
    if ((NATIVE_ID.test(e.runId) || SCHEDULED_NATIVE_ID.test(e.runId)) && !nativeStarts.has(e.runId)) nativeStarts.set(e.runId, Date.parse(e.at));
    jobs.set(e.jobId, job);
  }
  for (const e of all) {
    const native = nativeEndOf(e);
    if (native && Date.parse(native.at) <= now) nativeTerminal.add(e.runId);
    if (e.type === "run_ended" || native) {
      const job = jobs.get(jobOfRun.get(e.runId));
      if (job && native) job.nativeEnds.push(Date.parse(native.at));
      if (job && job.runs.at(-1) === e.runId) { job.end = native?.state ?? e.state; job.endedAt = native?.at ?? e.at; }
    } else if (e.type === "approval_needed") {
      const job = jobs.get(jobOfRun.get(e.runId));
      if (job) job.cards.push(answers.get(e.proposalId) ?? { answer: null, at: null });
    } else if (e.type === "receipt" && e.receipt) {
      const job = jobs.get(e.receipt.jobId);
      if (job) job.receipts.push({ state: e.receipt.state, settledBy: e.receipt.settledBy, at: e.receipt.at ?? e.at });
    }
  }
  // The proxy's recorded turn total, not an audited result or a complete provider bill.
  // A repeated total is one observation; conflicting totals make that run unknown.
  const nativeSpend = new Map();
  for (const e of all) {
    if (e.type !== "native_turn_spend") continue;
    const candidates = jobs.get(e.jobId)?.runs.filter(id => NATIVE_ID.test(id)) ?? [];
    const id = e.runId ?? (candidates.length === 1 ? candidates[0] : null);
    if (!id || !nativeStarts.has(id) || jobOfRun.get(id) !== e.jobId) continue;
    const at = Date.parse(e.at);
    if (!Number.isFinite(at) || at < nativeStarts.get(id) || at > now) continue;
    const usd = typeof e.usd === "number" && Number.isFinite(e.usd) && e.usd >= 0
      && Number.isInteger(e.calls) && e.calls >= 0 ? e.usd : null;
    if (nativeSpend.has(id) && nativeSpend.get(id) !== usd) nativeSpend.set(id, null);
    else if (!nativeSpend.has(id)) nativeSpend.set(id, usd);
  }
  const since = weekStartOf(now) - (SCORECARD_WEEKS - 1) * 7 * DAY_MS;
  const rows = [];
  for (const [jobId, job] of jobs) {
    const started = Date.parse(job.at);
    if (!Number.isFinite(started) || started < since || started > now) continue;
    const runs = job.runs.map((id) => records.get(id)).filter(Boolean);
    const done = job.receipts.filter((r) => r.state === "done");
    const outward = job.cards.length > 0 || job.receipts.length > 0;
    const category = scorecardCategory([...runs, ...job.runs.map((id) => nativeTurns.get(id)).filter(Boolean)], outward, job.runs.length);
    const routine = routineJobs.has(jobId);
    const jobSignals = (signals.get(jobId) ?? []).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const approved = job.cards.find((c) => c.answer === "approved");
    let evidence, usefulAt = null;
    if (category === "send" || category === "connect" || category === "change") {
      const verified = done.find((r) => VERIFIED_BY.has(r.settledBy));
      if (verified) { evidence = "page_verified"; usefulAt = verified.at; }
      else if (done.length) evidence = "hand_settled";
      else if (approved) evidence = "unsent_draft";
      else evidence = job.end === null ? "running" : job.end === "done" ? "model_done" : "not_done";
    } else if (category === "draft") {
      const taken = jobSignals.find((s) => DRAFT_SIGNALS.has(s.signal));
      if (taken || approved) { evidence = "customer_accepted"; usefulAt = taken?.at ?? approved.at; }
      else evidence = job.end === null ? "running" : job.end === "done" ? "model_done" : "not_done";
    } else {
      const kept = jobSignals.find((s) => KEPT_SIGNALS.has(s.signal));
      if (kept) { evidence = "customer_kept"; usefulAt = kept.at; }
      else if (routine && job.end === "done") { evidence = "routine_delivered"; usefulAt = job.endedAt; }
      else evidence = job.end === null ? "running" : job.end === "done" ? "model_done" : "not_done";
    }
    // A native turn has no run record: its own end is its first answer.
    const firstEnd = [...runs.map((r) => Date.parse(r.result?.endedAt)), ...job.nativeEnds].filter(Number.isFinite).sort((a, b) => a - b)[0];
    const costs = [...new Set(job.runs)].map(id => {
      if (NATIVE_ID.test(id) || SCHEDULED_NATIVE_ID.test(id)) return { usd: nativeSpend.get(id) ?? null, at: nativeStarts.get(id), terminal: nativeTerminal.has(id) };
      const r = records.get(id), usage = r?.result?.usage ?? r?.usage;
      const priced = [usage?.modelCostUsd, usage?.advisorCostUsd].some(n => typeof n === "number" && Number.isFinite(n) && n >= 0);
      return { usd: priced ? runCost(r) : null, at: Date.parse(r?.startedAt) || started, terminal: !!r?.result || r?.status === "terminal" };
    });
    const priced = costs.filter(c => c.usd !== null);
    const measuredRuns = priced.filter(c => c.terminal).length, totalRuns = costs.length;
    const costCoverage = { status: totalRuns > 0 && measuredRuns === totalRuns ? "measured" : priced.length ? "partial" : "unknown", measuredRuns, totalRuns };
    rows.push({
      job: hashId(jobId),
      at: isoOf(started),
      category,
      routine,
      automated: automation.has(job.agentId),
      runs: job.runs.length,
      end: typeof job.end === "string" && /^[a-z_]{1,20}$/.test(job.end) ? job.end : null,
      evidence,
      useful: USEFUL_EVIDENCE.includes(evidence),
      usefulAt: isoOf(Date.parse(usefulAt)),
      // The first readable answer: the first run's own end (a reply in the chat before any retry).
      firstAnswerAt: isoOf(firstEnd),
      corrections: job.cards.filter((c) => c.answer === "rejected").length + jobSignals.filter((s) => s.signal === "card_used_edited").length,
      rescues: done.filter((r) => !VERIFIED_BY.has(r.settledBy)).length,
      costUsd: priced.length ? Math.round(priced.reduce((n, c) => n + c.usd, 0) * 1e6) / 1e6 : null,
      costCoverage,
      // Each run's cost in the week (from Monday) it started, so a retry is charged to its own week (Codex scorecard F3).
      costWeeks: priced.reduce((weeks, c) => {
        const t = c.at;
        const key = new Date(weekStartOf(Number.isFinite(t) ? t : started)).toISOString().slice(0, 10);
        weeks[key] = Math.round(((weeks[key] ?? 0) + c.usd) * 1e6) / 1e6;
        return weeks;
      }, {}),
    });
  }
  rows.sort((a, b) => a.at.localeCompare(b.at) || a.job.localeCompare(b.job));

  // Replies and calendar events past a send (ellis-ask peopleOutcomes, the customer's own only), per week from Monday.
  const downstream = [];
  for (let w = since; w <= now; w += 7 * DAY_MS) {
    const own = peopleOutcomes(all, automation, (at) => { const t = Date.parse(at); return Number.isFinite(t) && t >= w && t < w + 7 * DAY_MS; }).own;
    if (own.replies || own.meetings) downstream.push({ weekStart: new Date(w).toISOString().slice(0, 10), replies: own.replies, bookings: own.meetings });
  }
  // The serving cost outside the jobs (chat summaries), per week, so the cost per useful outcome holds every call.
  const otherCost = new Map();
  for (const c of readSummaryCosts(dataDir)) {
    const t = Date.parse(c.at);
    if (!Number.isFinite(t) || t < since || t > now) continue;
    const key = new Date(weekStartOf(t)).toISOString().slice(0, 10);
    otherCost.set(key, (otherCost.get(key) ?? 0) + (Number(c.usd) || 0));
  }
  const own = (e) => !automation.has(typeof e.agentId === "string" ? e.agentId : "a1");
  const firstMessage = all.find((e) => e.type === "customer_message" && !e.routine && own(e) && Number.isFinite(Date.parse(e.at)));
  const ellis = ellisView(readJsonFile(join(dataDir, "conversations", "ellis.json")));
  const plan = readPlan(dataDir);
  return {
    version: 3,
    now: isoOf(now),
    firstMessageAt: firstMessage ? isoOf(Date.parse(firstMessage.at)) : null,
    firstSession: firstMessage ? firstSession(all, signals, own, Date.parse(firstMessage.at), rows, dataDir) : null,
    plan: plan ? { id: plan.id, paidBy: plan.paidBy, startsOn: plan.startsOn, freeUntil: plan.freeUntil } : null,
    // The disappointment answer without its words (the scorecard counts, it never quotes).
    ellis: { answer: ellis.answer, answeredAt: ellis.answeredAt, shown: ellis.shown },
    jobs: rows,
    downstream,
    otherCost: [...otherCost].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, usd]) => ({ weekStart, usd: Math.round(usd * 1e6) / 1e6 })),
  };
}

// A diagnostic view only: never rewrites an event, run, or the weekly scorecard. Re-derived counts
// are alternatives, never additions to live counts. Lack of a kept result or page receipt is unknown,
// not proof of failure. Historical done/audit-pass/page-read alone is not usefulness, except
// the documented routine_delivered rule for scheduled research (useful-outcome.md).
export function scorecardRecount(dataDir, now = Date.now(), start = -Infinity, end = Infinity) {
  const rows = scorecardRows(dataDir, now).jobs.filter((r) => Date.parse(r.at) >= start && Date.parse(r.at) < end);
  const groups = new Map();
  for (const r of rows) {
    const key = JSON.stringify([r.category, r.end, r.evidence]);
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const useful = rows.filter((r) => r.useful).length;
  return {
    version: 1, mode: "read-only",
    recordedLive: { jobs: rows.length, useful, groups: [...groups].map(([key, count]) => {
      const [category, end, evidence] = JSON.parse(key);
      return { category, end, evidence, count };
    }) },
    reDerived: { counts: { jobs: rows.length, useful, unknown: rows.length - useful },
      jobs: rows.map((r) => ({ job: r.job, at: r.at, origin: "re-derived", category: r.category,
        recordedEnd: r.end, evidence: r.useful ? r.evidence : "unknown", useful: r.useful,
        usefulAt: r.usefulAt })) },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    const dataDir = process.env.TALLIS_DATA_DIR ?? "/data";
    if (command === "report") {
      const at = rest.indexOf("--hours");
      const hours = at === -1 ? 24 : Number(rest[at + 1]);
      if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 31) throw new Error("--hours must be 1 to 744");
      process.stdout.write(`${JSON.stringify(report(dataDir, hours))}\n`);
    } else if (command === "scorecard") {
      process.stdout.write(`${JSON.stringify(scorecardRows(dataDir))}\n`);
    } else if (command === "scorecard-rederive") {
      const bounds = ["--start", "--end"].map((flag, i) => {
        const at = rest.indexOf(flag);
        if (at === -1) return i === 0 ? -Infinity : Infinity;
        const value = Date.parse(rest[at + 1]);
        if (!Number.isFinite(value)) throw new Error(`${flag} needs an ISO date or time`);
        return value;
      });
      if (bounds[0] >= bounds[1]) throw new Error("--start must be before --end");
      process.stdout.write(`${JSON.stringify(scorecardRecount(dataDir, Date.now(), ...bounds))}\n`);
    } else if (command === "feedback") {
      process.stdout.write(`${JSON.stringify(feedback(dataDir))}\n`);
    } else if (command === "runs") {
      const at = rest.indexOf("--last");
      const last = at === -1 ? 20 : Number(rest[at + 1]);
      if (!Number.isInteger(last) || last < 1 || last > 1000) throw new Error("--last must be 1 to 1000");
      process.stdout.write(`${JSON.stringify(runs(dataDir, last))}\n`);
    } else if (command === "failures") {
      const at = rest.indexOf("--days");
      const days = at === -1 ? 7 : Number(rest[at + 1]);
      if (!Number.isInteger(days) || days < 1 || days > 31) throw new Error("--days must be 1 to 31");
      process.stdout.write(`${JSON.stringify(failures(dataDir, days))}\n`);
    } else if (command === "shapes") {
      const at = rest.indexOf("--days");
      const days = at === -1 ? 7 : Number(rest[at + 1]);
      if (!Number.isInteger(days) || days < 1 || days > 14) throw new Error("--days must be 1 to 14");
      const s = rest.indexOf("--site");
      let site = null;
      if (s !== -1) { site = new URL(rest[s + 1] ?? "").origin; if (site === "null") throw new Error("--site takes an origin"); }
      process.stdout.write(`${JSON.stringify(shapes(dataDir, days, site))}\n`);
    } else if (command === "run") {
      process.stdout.write(`${JSON.stringify(run(dataDir, rest[0], { snapshots: rest.includes("--snapshots") }))}\n`);
    } else if (command === "recordings") {
      process.stdout.write(`${JSON.stringify(recordings(dataDir))}\n`);
    } else if (command === "recording") {
      process.stdout.write(`${JSON.stringify(recording(dataDir, rest[0]))}\n`);
    } else {
      throw new Error("usage: tester-data.mjs report [--hours N] | scorecard | scorecard-rederive [--start ISO --end ISO] | feedback | runs [--last N] | failures [--days N] | shapes [--days N] [--site <origin>] | run <id> [--snapshots] | recordings | recording [<id>]");
    }
  } catch (error) {
    process.stderr.write(`tester data: ${error.message}\n`);
    process.exit(64);
  }
}
