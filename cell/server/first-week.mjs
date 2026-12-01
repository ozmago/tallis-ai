// day2-return lane: where a new customer stops in their first week. "A tester signed up, had no day-2 return and ran 0
// actions": people who never get a first action done never feel what Tallis is for. Read inside the cell from the event
// log and the action jobs (cell/tester-data.mjs actionJobs); only a stage code, booleans, counts and a UTC day leave it.
//
// The week runs from the day of the customer's first own message (founder automation agents are left out) for 7 days.
// Its stage is the furthest step reached in that week:
//   no_message           the chat was never used (signed up, then nothing)
//   no_job               messages, but no job started
//   no_action_asked      jobs, none asked Tallis to change or send something (research, questions, reads)
//   action_not_finished  an action was asked, none finished in the week (stopAt: the most common reason, a code;
//                        finished_later: it finished after the week)
//   action_done          an action finished (a done receipt, or an approved card on a job that ended done)
// day1Action: an action finished on the first day. siteSignIn: a sign-in on the live screen in the week
// (an action on a site needs one). final: the week is over, the stage can no longer move.
// come-back lane (blank-slate R3, R4): nextStepTaps: taps on a next-steps chip that started a job in the week (a row is
// an end-report question with no words); routineKept: a repeat or a trigger was scheduled in the week; routineByDay2: a
// routine or a check back ran before the end of day 2, so day 2 had finished work waiting (the hypothesis the day-2
// return tests; a check back counts on purpose: it is finished work waiting too). Founder automation agents left out.
export const FIRST_WEEK_STAGES = ["no_message", "no_job", "no_action_asked", "action_not_finished", "action_done"];
const DAY_MS = 24 * 3600_000;
const WEEK_DAYS = 7;
const utcDay = (at) => (typeof at === "string" && /^\d{4}-\d\d-\d\d/.test(at) ? at.slice(0, 10) : null);
const dayStart = (day) => Date.parse(`${day}T00:00:00Z`);

// events: the chat's event log; jobs: actionJobs(); automation: the founder automation agents' ids.
export function firstWeek(events, jobs, automation = new Set(), now = Date.now()) {
  const own = (agentId) => !automation.has(typeof agentId === "string" ? agentId : "a1");
  const firstDay = (events ?? []).filter((e) => e?.type === "customer_message" && !e.routine && utcDay(e.at) && own(e.agentId))
    .map((e) => utcDay(e.at)).sort()[0] ?? null;
  if (!firstDay) return { stage: "no_message", firstDay: null, final: false, jobs: 0, actionsAsked: 0, actionsFinished: 0, day1Action: false, siteSignIn: false, stopAt: null, nextStepTaps: 0, routineKept: false, routineByDay2: false };
  const from = dayStart(firstDay), to = from + WEEK_DAYS * DAY_MS;
  const inWeek = (at) => { const t = Date.parse(at); return Number.isFinite(t) && t >= from && t < to; };
  const week = (jobs ?? []).filter((j) => inWeek(j.at) && own(j.agentId));
  const asked = week.filter((j) => j.asked);
  // Finished in the week (Codex review 1: a job started in the week and finished after it does not count, so a final
  // week never moves).
  const finished = asked.filter((j) => j.finished && inWeek(j.finishedAt));
  const reasons = {};
  for (const j of asked) if (!finished.includes(j)) { const why = j.finished ? "finished_later" : j.atCard ? "at_card" : j.notFinished ?? "running"; reasons[why] = (reasons[why] ?? 0) + 1; }
  const stopAt = finished.length ? null : Object.entries(reasons).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0] ?? null;
  const stage = finished.length ? "action_done" : asked.length ? "action_not_finished" : week.length ? "no_action_asked" : "no_job";
  return {
    stage, firstDay, final: now >= to, jobs: week.length, actionsAsked: asked.length, actionsFinished: finished.length,
    day1Action: finished.some((j) => utcDay(j.finishedAt) === firstDay),
    siteSignIn: (events ?? []).some((e) => e?.type === "help_closed" && e.reason === "handed_back" && inWeek(e.at)),
    stopAt,
    ...comeBack((events ?? []).filter((e) => own(e?.agentId)), inWeek, from + 2 * DAY_MS),
  };
}

// come-back lane: the next-step taps, and the first routine kept and run before day 2 ended (ids and states only).
function comeBack(events, inWeek, day2End) {
  const rows = new Set();
  for (const e of events) if (e?.type === "run_ended" && Array.isArray(e.report?.questions)) {
    for (const q of e.report.questions) if (typeof q?.text === "string" && !q.text.trim()) rows.add(`${e.report.reportId}|${q.questionId}`);
  }
  const routine = (e) => e?.type === "routine" && inWeek(e.at);
  return {
    nextStepTaps: events.filter((e) => e?.type === "report_answered" && inWeek(e.at) && rows.has(`${e.reportId}|${e.questionId}`)).length,
    routineKept: events.some((e) => routine(e) && e.state === "scheduled" && Boolean(e.every || e.trigger)),
    routineByDay2: events.some((e) => routine(e) && e.state === "ran" && Date.parse(e.at) < day2End),
  };
}

// Across cells: how many stopped at each stage (final weeks apart from weeks still running), the share with an action
// done on day 1 and the day-2 return (cohort own.day2Return), out of the cells where it is known. come-back: the day-2
// return of the cells whose day 2 had a routine's work waiting, and of the others (the R4 hypothesis, side by side).
// reports: [{ firstWeek, day2Return }] (a cell that did not answer is left out).
export function firstWeekFunnel(reports) {
  const known = (reports ?? []).filter((r) => r?.firstWeek && FIRST_WEEK_STAGES.includes(r.firstWeek.stage));
  const stages = Object.fromEntries(FIRST_WEEK_STAGES.map((s) => [s, 0]));
  for (const r of known) stages[r.firstWeek.stage] += 1;
  const started = known.filter((r) => r.firstWeek.firstDay);
  const back = started.filter((r) => r.day2Return === true || r.day2Return === false);
  const share = (n, of) => (of ? Math.round((n / of) * 100) / 100 : 0);
  // Out of every new cell, one that never wrote too (Codex review 2: else nine silent cells vanish from the share).
  const day1 = started.filter((r) => r.firstWeek.day1Action).length;
  const returned = back.filter((r) => r.day2Return === true).length;
  const split = (list) => { const yes = list.filter((r) => r.day2Return === true).length; return { yes, of: list.length, share: share(yes, list.length) }; };
  return {
    cells: known.length, stages, stillInWeek: known.filter((r) => r.firstWeek.firstDay && !r.firstWeek.final).length,
    day1Action: { yes: day1, of: known.length, share: share(day1, known.length) },
    day2Return: { yes: returned, of: back.length, share: share(returned, back.length) },
    day2ReturnWithRoutine: split(back.filter((r) => r.firstWeek.routineByDay2)),
    day2ReturnWithout: split(back.filter((r) => !r.firstWeek.routineByDay2)),
  };
}

// One line for the operator's terminal. Untrusted: only known stages, codes shaped like codes, numbers and a date.
export function firstWeekLine(t, host, w) {
  const n = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.floor(Number(x))) : 0);
  const stage = FIRST_WEEK_STAGES.includes(w?.stage) ? w.stage : "unknown";
  const day = typeof w?.firstDay === "string" && /^\d{4}-\d\d-\d\d$/.test(w.firstDay) ? w.firstDay : "none";
  const stop = typeof w?.stopAt === "string" && /^[a-z_]{1,32}$/.test(w.stopAt) ? `, stopped at ${w.stopAt}` : "";
  return `${t} (${host}): first week from ${day}${w?.final ? "" : " (still running)"}: ${stage}; jobs ${n(w?.jobs)}, actions asked ${n(w?.actionsAsked)}, `
    + `finished ${n(w?.actionsFinished)}${stop}; action on day 1 ${w?.day1Action ? "yes" : "no"}; site sign-in ${w?.siteSignIn ? "yes" : "no"}`
    + `; next-step taps ${n(w?.nextStepTaps)}; routine kept ${w?.routineKept ? "yes" : "no"}, ran by day 2 ${w?.routineByDay2 ? "yes" : "no"}`;
}
