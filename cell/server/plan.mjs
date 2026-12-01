








import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function writeJsonDurable(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  const descriptor = openSync(temporary, "r");
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
  renameSync(temporary, path);
}

export const PLANS = {
  p20: { id: "p20", name: "Plan 20", times: 1, priceUsd: 20, priceEur: 22 },
  p100: { id: "p100", name: "Plan 100", times: 5, priceUsd: 100, priceEur: 110 },
  p200: { id: "p200", name: "Plan 200", times: 20, priceUsd: 200, priceEur: 220 },
};
// prices-shown (decision 41): the currency the customer pays, written by the sign-in worker (set-plan.mjs --currency):
// "eur" (VAT included), "usd", or "usd-plus-tax" (dollars with tax added where it applies: the sign-in site's country
// mode). The plan file keeps `currency` ("eur" | "usd") and `taxOnTop` (true only for usd-plus-tax). No currency: usd,
// as before. The chat shows the price from planView's `price`, never a fixed "$".
export const CURRENCIES = ["eur", "usd", "usd-plus-tax"];
export const currencyOf = (plan) => (plan?.currency === "eur" ? "eur" : plan?.taxOnTop === true ? "usd-plus-tax" : "usd");
const priceOf = (plan, entry) => (plan.currency === "eur" ? { amount: entry.priceEur, currency: "eur", taxOnTop: false }
  : { amount: entry.priceUsd, currency: "usd", taxOnTop: plan.taxOnTop === true });
// browser-jobs lane (parity gap 7): how many browser jobs a plan runs at once, each in its own tab of the one browser. A
// cell with no plan runs one, as before (Jev cap_no_plan "one", 0.86).
export const BROWSER_JOBS = { p20: 2, p100: 3, p200: 3 };
export const MAX_BROWSER_JOBS = 3;
export const browserJobsOf = (plan) => (plan && Number.isSafeInteger(BROWSER_JOBS[plan.id]) ? BROWSER_JOBS[plan.id] : 1);
// profiles-addon (decision 66): separate browsers per agent (the agent-profiles flag) are included on Plan 100 and 200,
// and an add-on on Plan 20, bought on the sign-in site (set-plan --profiles on). A removed add-on stays on until the
// paid period's end (--profiles-until); after it the cell turns it off by itself. Prices: the sign-in site's (legal.ts).
export const PROFILES_INCLUDED = ["p100", "p200"];
export const ADDON_PRICES = { profiles: { eur: 5, usd: 4 } };
export function profilesOf(plan, now = Date.now()) {
  if (!plan) return { state: "off" };
  if (PROFILES_INCLUDED.includes(plan.id)) return { state: "included" };
  const until = plan.profiles?.until ?? null;
  if (plan.profiles && (until === null || Date.parse(until) > now)) return { state: "on", ...(until ? { until } : {}) };
  return { state: "off" };
}
export const profilesByPlan = (plan, now = Date.now()) => profilesOf(plan, now).state !== "off";
export const ONE_X_WEEK_USD = 1.6;                // $7 a month / 4.35 weeks, rounded down
export const WINDOW_SHARE = 0.25;                  // one 5-hour window may use a quarter of the week
export const WINDOW_MS = 5 * 3600_000;
const WEEK_MS = 7 * 86_400_000;
export const SEARCH_USD = 0.005;                   // Brave's price per request (decision 16's cost table)
export const TYPICAL_JOB_USD = 0.06;               // measured 2026-10-01: 52 founder jobs, model plus searches
// fair-usage lane: failed work does not cost you. A run that ended on our side (our_side), on the AI provider (down,
// busy, out of credit) or in a crash (interrupted) gives what it used back to the window and the week; the money the
// provider charged stays our cost. Never a run the customer stopped (stopped), a job that did its work (done), a big job
// or a stuck one. A crash leaves a record with no result and status interrupted; one marked restartable may still go on
// (the cell relaunches it), so it counts like a run going now. Read from each run record, never kept as a ledger, so a
// run's end seen twice gives back once.
const GIVEN_BACK = new Set(["out_of_credit", "ai_busy", "ai_down", "our_side", "interrupted"]);
export function givenBack(record) {
  // Codex review F1: a run whose completion audit passed did its work, even when a later call failed.
  if (record?.result) return record.result.state !== "done" && record.result.audit?.passed !== true && GIVEN_BACK.has(record.result.end?.code);
  return record?.status === "interrupted" && record.restartable !== true;
}
// limit_reached: the plan refused the job before it started; it used nothing to give back.
const notCounted = (record) => givenBack(record) || record?.result?.end?.code === "limit_reached";

// The plan lives in its own folder the cell user owns (entrypoint.sh), since /data itself is root's and the atomic
// write needs to make a file beside the plan (2026-10-02: set-plan failed with EACCES in every cell). A plan written
// at the old place, <data>/plan.json, is still read until the next write moves it.
export const PAYERS = ["beta_credit", "trial", "stripe"];
export const paidOnSite = (plan) => plan?.paidBy === "trial" || plan?.paidBy === "stripe";
// The plan a trial or Stripe customer can move up to: the next one (the sign-in site takes the payment).
const nextPlan = (plan) => Object.values(PLANS).filter((p) => p.times > plan.times).sort((a, b) => a.times - b.times)[0] ?? null;

export const planPath = (stateRoot) => join(stateRoot, "plan", "plan.json");
const oldPlanPath = (stateRoot) => join(stateRoot, "plan.json");

export function readPlan(stateRoot) {
  let raw;
  try { raw = JSON.parse(readFileSync(planPath(stateRoot), "utf8")); } catch {
    try { raw = JSON.parse(readFileSync(oldPlanPath(stateRoot), "utf8")); } catch { return null; }
  }
  const base = PLANS[raw?.id];
  const startsOn = typeof raw?.startsOn === "string" && Number.isFinite(Date.parse(raw.startsOn)) ? raw.startsOn : null;
  if (!base || !startsOn) return null;
  const weekUsd = Number.isFinite(raw.weekUsd) && raw.weekUsd > 0 ? raw.weekUsd : ONE_X_WEEK_USD * base.times;
  const upgradeTo = Array.isArray(raw.upgradeTo) ? raw.upgradeTo.filter((id) => PLANS[id] && PLANS[id].times > base.times) : [];
  const paidBy = PAYERS.includes(raw.paidBy) ? raw.paidBy : "beta_credit";
  const currency = raw.currency === "eur" ? "eur" : "usd";
  return { ...base, startsOn, weekUsd, paidBy, upgradeTo, custom: Number.isFinite(raw.weekUsd), freeUntil: freeUntilOf(raw.freeUntil, paidBy),
    currency, taxOnTop: currency === "usd" && raw.taxOnTop === true, profiles: profilesAddonOf(raw.profiles) };
}

// The Plan 20 add-on as written: null (none), or { until } (null: until it is removed). A bad day reads as none.
const profilesAddonOf = (value) => {
  if (value !== true && !(value && typeof value === "object")) return null;
  const until = value === true ? null : value.until ?? null;
  if (until === null) return { until: null };
  return typeof until === "string" && Number.isFinite(Date.parse(until)) ? { until: new Date(Date.parse(until)).toISOString() } : null;
};

// polish-small item 2 (QW14): a trial or a free pass ends on a day the sign-in site knows; the operator's set-plan
// writes it here (--free-until) and Settings shows "Free until 21 Oct". A Stripe plan is paid, so it has none.
export const freeUntilOf = (value, paidBy) => (paidBy !== "stripe" && typeof value === "string" && Number.isFinite(Date.parse(value))
  ? new Date(Date.parse(value)).toISOString() : null);

export function writePlan(stateRoot, plan) {
  const freeUntil = freeUntilOf(plan.freeUntil, plan.paidBy ?? "beta_credit");
  writeJsonDurable(planPath(stateRoot), {
    id: plan.id, startsOn: plan.startsOn, paidBy: plan.paidBy ?? "beta_credit",
    ...(freeUntil ? { freeUntil } : {}),
    ...(plan.weekUsd !== undefined ? { weekUsd: plan.weekUsd } : {}),
    ...(plan.upgradeTo?.length ? { upgradeTo: plan.upgradeTo } : {}),
    ...(plan.currency === "eur" ? { currency: "eur" } : plan.currency === "usd" ? { currency: "usd", ...(plan.taxOnTop === true ? { taxOnTop: true } : {}) } : {}),
    ...(profilesAddonOf(plan.profiles) ? { profiles: profilesAddonOf(plan.profiles) } : {}),
  });
}

// What one run spent: its model and advisor cost plus its web searches.
export function spentUsd(record) {
  const usage = record?.result?.usage ?? record?.usage ?? {};
  return (Number(usage.modelCostUsd) || 0) + (Number(usage.advisorCostUsd) || 0) + (Number(record?.web?.searches) || 0) * SEARCH_USD;
}

// What one run counts on the plan: what it spent, or nothing when it gave it back (fair-usage).
export function runCostUsd(record) {
  return notCounted(record) ? 0 : spentUsd(record);
}

// fair-usage (the operator's report): the runs started in [since, until] that gave their use back, and what they had
// spent. One count per run id.
export function givenBackTotals(runs, since, until) {
  const seen = new Set();
  let count = 0;
  let usd = 0;
  for (const record of runs) {
    const at = Date.parse(record?.startedAt);
    if (!givenBack(record) || !Number.isFinite(at) || at < since || at > until) continue;
    const id = typeof record.runId === "string" ? record.runId : null;
    if (id !== null && seen.has(id)) continue;
    if (id !== null) seen.add(id);
    count += 1;
    usd += spentUsd(record);
  }
  return { runs: count, usd };
}

export function readRuns(stateRoot) {
  const root = join(stateRoot, "runs");
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((id) => {
    try { return [JSON.parse(readFileSync(join(root, id, "run.json"), "utf8"))]; } catch { return []; }
  });
}

// The meter now: the week (from the plan's start day, every 7 days) and the 5-hour window (it opens with the first
// run after the last one closed, like Claude's sessions). `blocked`: which one is used up, and when it resets.
// `extra` (chat-context lane): other AI costs of the customer's use, [{ at (ms), usd }]: the chat summaries' calls.
export function meter(plan, runs, now = Date.now(), extra = []) {
  if (!plan) return null;
  const start = Date.parse(plan.startsOn);
  const weekStart = now < start ? start : start + Math.floor((now - start) / WEEK_MS) * WEEK_MS;
  const counted = [...runs.map((r) => ({ at: Date.parse(r.startedAt), usd: runCostUsd(r) })), ...extra.map((e) => ({ at: Number(e.at), usd: Number(e.usd) || 0 }))]
    .filter((r) => Number.isFinite(r.at) && r.at <= now)
    .sort((a, b) => a.at - b.at);
  let windowStart = null;
  for (const r of counted) if (windowStart === null || r.at >= windowStart + WINDOW_MS) windowStart = r.at;
  const windowOpen = windowStart !== null && now < windowStart + WINDOW_MS;
  const weekUsed = counted.filter((r) => r.at >= weekStart).reduce((s, r) => s + r.usd, 0);
  const windowUsed = windowOpen ? counted.filter((r) => r.at >= windowStart).reduce((s, r) => s + r.usd, 0) : 0;
  // first-quota: a trial's first session may use its existing week, never extra credit. Anchor to
  // the earliest ledger entry after the plan started (not midnight or the current week), so a
  // restart, midnight, upgrade or weekly reset cannot renew it. Later windows keep their cap.
  const firstUse = counted.find((r) => r.at >= start)?.at ?? null;
  const firstTrialWindow = plan.paidBy === "trial" && now >= start
    && (firstUse === null || now < firstUse + WINDOW_MS);
  const windowUsd = plan.weekUsd * (firstTrialWindow ? 1 : WINDOW_SHARE);
  const week = { fraction: Math.min(1, weekUsed / plan.weekUsd), resetsAt: new Date(weekStart + WEEK_MS).toISOString() };
  const window = { fraction: Math.min(1, windowUsed / windowUsd), resetsAt: windowOpen ? new Date(windowStart + WINDOW_MS).toISOString() : null };
  const blocked = week.fraction >= 1 ? { which: "week", resetsAt: week.resetsAt }
    : window.fraction >= 1 ? { which: "window", resetsAt: window.resetsAt } : null;
  const weekLeft = Math.max(0, plan.weekUsd - weekUsed);
  const windowLeft = Math.max(0, windowUsd - windowUsed);
  const left = Math.min(weekLeft, windowLeft);
  // usage-clarity: the allowance that runs out first, and how many jobs like the customer's recent ones it still holds.
  // A window that is not open yet opens with the next job, so it resets 5 hours from now. `plenty`: half or more of
  // that allowance is left.
  const binding = windowLeft < weekLeft
    ? { which: "window", resetsAt: windowOpen ? window.resetsAt : new Date(now + WINDOW_MS).toISOString(), leftUsd: windowLeft, allowanceUsd: windowUsd }
    : { which: "week", resetsAt: week.resetsAt, leftUsd: weekLeft, allowanceUsd: plan.weekUsd };
  const jobsLeft = Math.floor(left / recentJobUsd(runs) + 1e-9);   // 0.1 / 0.1 is one job, not 0.999...
  // Never "plenty" with 3 jobs or fewer left: then the chat's low line speaks (review A11).
  return { week, window, blocked, typicalJobsLeft: jobsLeft, jobsLeft, leftUsd: left, binding, plenty: binding.leftUsd >= binding.allowanceUsd / 2 && jobsLeft > 3 };
}

// usage-clarity: what a job like the customer's recent ones costs. The median of the last RECENT_RUNS counted runs (of
// one kind: "act" has targets, "research" has none), or the typical job when there are fewer than MIN_RECENT.
export const RECENT_RUNS = 20;
export const MIN_RECENT = 3;
export const jobKind = (record) => (Array.isArray(record?.job?.targets) && record.job.targets.length > 0 ? "act" : "research");
export function recentJobUsd(runs, kind = null) {
  const costs = runs
    .filter((r) => (kind === null || jobKind(r) === kind) && Number.isFinite(Date.parse(r?.startedAt)))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .map(runCostUsd).filter((usd) => usd > 0)
    .slice(0, RECENT_RUNS)
    .sort((a, b) => a - b);
  if (costs.length < MIN_RECENT) return TYPICAL_JOB_USD;
  const mid = Math.floor(costs.length / 2);
  return costs.length % 2 ? costs[mid] : (costs[mid - 1] + costs[mid]) / 2;
}

// usage-clarity: the share of the plan's week one run used, as a whole percent; null with no plan or a run not counted.
export function usedPercent(plan, record) {
  if (!plan || notCounted(record)) return null;
  return Math.round((runCostUsd(record) / plan.weekUsd) * 100);
}

// What the chat shows (GET /plan): the plan's name and times, two percents with reset times, the jobs hint, and the
// upgrade on offer. Never a dollar amount of use.
export function planView(plan, m, now = Date.now()) {
  if (!plan || !m) return { plan: null };
  const next = paidOnSite(plan) ? nextPlan(plan) : plan.upgradeTo.map((id) => PLANS[id]).sort((a, b) => a.times - b.times)[0] ?? null;
  return {
    // polish-small item 2: the day a trial or free pass ends, while it is still ahead.
    // prices-shown: price is the plan record's (amount, currency, taxOnTop); priceUsd stays for older chats.
    plan: { id: plan.id, name: plan.name, times: plan.times, priceUsd: plan.priceUsd, price: priceOf(plan, plan), paidBy: plan.paidBy,
      ...(plan.freeUntil && Date.parse(plan.freeUntil) > now ? { freeUntil: plan.freeUntil } : {}) },
    week: { percent: Math.round(m.week.fraction * 100), resetsAt: m.week.resetsAt },
    window: { percent: Math.round(m.window.fraction * 100), resetsAt: m.window.resetsAt },
    blocked: m.blocked,
    typicalJobsLeft: m.typicalJobsLeft,
    // usage-clarity: jobs like the recent ones left in the allowance that runs out first, when it resets, and whether
    // half or more of it is left ("Plenty left this week").
    jobsLeft: m.jobsLeft, bindingResetsAt: m.binding.resetsAt, plenty: m.plenty,
    // fair-usage: the allowance that runs out first ("This may use the rest of ..."), and the usage line's share left:
    // of the window or the week, whichever has the smaller share left (the week on a tie). A whole percent.
    bindingWhich: m.binding.which,
    left: m.window.fraction > m.week.fraction
      ? { which: "window", percent: Math.round((1 - m.window.fraction) * 100) }
      : { which: "week", percent: Math.round((1 - m.week.fraction) * 100) },
    upgrade: next ? { id: next.id, name: next.name, times: next.times, priceUsd: next.priceUsd, price: priceOf(plan, next) } : null,
    // profiles-addon: separate browsers per agent: included, on (until a day once removed) or off; a Plan 20 paid on the
    // sign-in site is offered the add-on there (its price in the plan's currency, a month).
    profiles: { ...profilesOf(plan, now), ...(plan.id === "p20" && paidOnSite(plan) ? { price: priceOf(plan, { priceEur: ADDON_PRICES.profiles.eur, priceUsd: ADDON_PRICES.profiles.usd }) } : {}) },
  };
}

// The words of a refused request (the run-end card's plain line; the chat shows the clock time from resetsAt).
export function limitLine(blocked, upgrade) {
  const when = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
  }).format(new Date(blocked.resetsAt));
  return `${blocked.which === "week" ? "Weekly limit reached" : "Limit reached"}. Try again after ${when} UTC.${upgrade ? ` Upgrade to ${upgrade.name} (${upgrade.times}x).` : ""}`;
}

// Upgrade (beta credit): only to a plan the operator allowed. Use so far stays counted; the new limits apply at once.
export function upgradePlan(stateRoot, toId) {
  const plan = readPlan(stateRoot);
  if (!plan) return { ok: false, error: "no plan" };
  if (paidOnSite(plan)) return { ok: false, error: "this plan is paid on the sign-in site" };
  if (!plan.upgradeTo.includes(toId)) return { ok: false, error: "that plan is not on offer" };
  writePlan(stateRoot, { id: toId, startsOn: plan.startsOn, paidBy: plan.paidBy, freeUntil: plan.freeUntil, upgradeTo: plan.upgradeTo.filter((id) => PLANS[id].times > PLANS[toId].times),
    currency: plan.currency, taxOnTop: plan.taxOnTop, profiles: plan.profiles });
  return { ok: true, plan: readPlan(stateRoot) };
}
