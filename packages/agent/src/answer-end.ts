// right-end lane (live test round 3, 2026-10-11): what a research finish says about its own answer. Pure: no I/O.
// `answered`: whether the answer gives the customer what the request asked for (Jev 0.55 on a finish field over a
// classifier or a word pattern, my own call: the model knows whether it found it, in any language). "no" makes the run
// not_done (s01 and s03 said "done" on jobs their answers say are not done). `meaning`: a name nothing in the chat,
// Memory or the brain settled; the answer says the meaning taken first, and the end report offers the other one as a
// one-tap follow-up (decision 48: no question card; Jev 0.46 on a finish field, my own call).
// QA QT5 (the same answer done in one pass, not_done in the other): a part a site refused, named in the answer, is
// answered; "partly" is only a part the run could have read and did not (one rule; Jev prompt_rule 0.51, my own call).
import type { EndReport, ReportQuestion } from "@tallis/contracts";
import { FOLLOW_UP_MAX, QUESTION_MAX } from "./plan.ts";
import type { ToolDef } from "./model.ts";
import { withSitesField } from "./keep-going.ts";
import { withSourcesField } from "./answer-check.ts";

export type Answered = "yes" | "partly" | "no";
export interface Meaning { term: string; took: string; other: string }

export const ANSWERED_FIELD = {
  type: "string", enum: ["yes", "partly", "no"],
  description: "Does your answer give the customer what the request asked for? yes: every part the request names is answered, said not found (a fact no page states) or said blocked (the answer names the site that refused or needs a sign-in), or the right reply is how to do it themselves (a tap, a link to paste); partly: you did not get to a part you could have read (say which); no: the request asked you to find, read or check something and you found none of it (no listing, no result, nothing readable, every source refused), even when you give tips or links to search themselves.",
};

export const MEANING_FIELD = {
  type: "object",
  description: "Only when a word or name of the request can mean several things and nothing you were given settled which: the word, the meaning you took, the likeliest other. Leave it out otherwise.",
  properties: {
    term: { type: "string", maxLength: 80 },
    took: { type: "string", maxLength: 120 },
    other: { type: "string", maxLength: 120 },
  },
  required: ["term", "took", "other"],
  additionalProperties: false,
};

// The research finish: the sites the request names (research-depth F11), whether it answered, the meaning taken, and
// (meaning-2) the sources the answer names.
// `answered` is required in the schema (review F2: optional, a model left it out and "no listing" ended done); a finish
// without it, from a model that ignores the schema, still ends as before.
export function withResearchFinish(d: ToolDef): ToolDef {
  const s = withSourcesField(withSitesField(d));
  const params = s.parameters as { properties: Record<string, unknown>; required?: string[] };
  return { ...s, parameters: { ...s.parameters, properties: { ...params.properties, summary: { type: "string", description: "Use their language. Questions/advice/plans without research/actions: max 20 words unless detail/length asked; no extra offers/requests or assumed site behavior. Read-only people searches: numbered fits, copied profile links; count/shortfall." }, answered: ANSWERED_FIELD, meaning: MEANING_FIELD, nextAction: NEXT_ACTION_FIELD, wider: WIDER_FIELD }, required: [...new Set([...(params.required ?? []), "answered", "nextAction", "wider"])] } };
}

export function answeredOf(v: unknown): Answered | undefined {
  return v === "yes" || v === "partly" || v === "no" ? v : undefined;
}

const CONTROL = new RegExp(`[\\p{Cc}\\p{Cf}${String.fromCharCode(0x2028, 0x2029)}]+`, "gu");
const plain = (v: unknown, max: number): string => {
  const s = String(typeof v === "string" ? v : "").replace(CONTROL, " ").replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
  return s.length > max ? "" : s;          // too long is not a few words: dropped, never cut mid-meaning
};

// The model's meaning, cleaned: every part present, short, plain text, and the two meanings different.
export function meaningOf(v: unknown): Meaning | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  const term = plain(r.term, 80), took = plain(r.took, 120), other = plain(r.other, 120);
  if (!term || !took || !other || took.toLowerCase() === other.toLowerCase()) return undefined;
  return { term, took, other };
}

// The answer's first line says the meaning taken, unless it already does: the term and a word that says a meaning was
// taken in its first line (eval: the model wrote the meaning in other words, and the line came twice).
export function withMeaningFirst(summary: string, m: Meaning): string {
  const first = (summary.split("\n").find((l) => l.trim()) ?? "").toLowerCase();
  if (first.includes(m.term.toLowerCase()) && /\b(took|take|taking|mean|meant|means|assum\w*|read it|reading it)\b/.test(first)) return summary;
  return `I took ${m.term} to mean ${m.took}.\n\n${summary}`.trim();
}

// One question for the end report: the other meaning, as a follow-up job the customer starts with one tap. The words are
// the runner's around the customer's own request (sent on the tap; the question already says them).
// mobile-polish (2026-10-13): the option is "Yes" (the question names the other meaning; a chip is one short word).
// Null when the request and the meaning do not fit one follow-up (review F5: never a silently shortened request).
export function meaningQuestion(n: number, jobText: string, m: Meaning): ReportQuestion | null {
  const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
  const followUp = `${jobText.trim()}\n\nBy "${m.term}" I mean ${m.other}.`;
  if (followUp.length > FOLLOW_UP_MAX) return null;
  return {
    questionId: `q${n}`,
    text: clip(`I took ${m.term} to mean ${m.took}. Did you mean ${m.other}?`, QUESTION_MAX),
    options: [{ optionId: "o1", label: "Yes", followUp }],
  };
}

// The run's end report with the meaning question added (a run with no report gets one that holds only it).
export function withMeaningReport(report: EndReport | undefined, make: () => Pick<EndReport, "reportId" | "runId" | "jobId">, jobText: string, m: Meaning): EndReport | undefined {
  const q = meaningQuestion((report?.questions.length ?? 0) + 1, jobText, m);
  if (!q || (report?.questions.length ?? 0) >= 10) return report;
  const base: EndReport = report ?? { ...make(), done: [], skipped: [], unknown: [], questions: [] };
  return { ...base, questions: [...base.questions, q] };
}

// follow-ups lane (2026-10-13): a result with a natural next check (a sent message waiting for a reply, a price that may
// drop, a form waiting for an answer) offers one tap under the answer, "Check back tomorrow"; the cell keeps it as a
// routine and runs it then (contract 7s, checkBackHours; no card: reading never asks, decision 48). The finish's own
// words name the check (Jev not reachable on the build server: a finish field over a classifier is my own call, as for
// the meaning above).
export const CHECK_BACK_LABEL = "Check back tomorrow";
export const CHECK_BACK_HOURS = 24;
const CHECK_BACK_MAX = 300;

// The check, cleaned: plain words, one line, at most 300 characters; anything else is no check back.
export function checkBackOf(v: unknown): string | undefined {
  const s = plain(v, CHECK_BACK_MAX);
  return s.length >= 3 ? `${s}.` : undefined;
}


// routines lane (2026-10-14, contract 7w): "Every Monday I want Tallis to do this for me, without me asking again." The
// same words also offer "Do this every week" (a routine at the weekday and hour the run ended; the cell keeps it). When
// the customer named times in their words, the finish writes them first ("mon 9:00: ...", "mon,thu 18:30: ...",
// "daily 7:00: ...") and the one chip says them. Nothing starts on the tap (decision 48: no card). One field for both:
// Jev (0.82) chose a finish field over the customer's one-off words, and the prompt budget had no room for a second one.
export const REPEAT_LABEL = "Do this every week";
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
type Weekday = (typeof WEEKDAYS)[number];
const TIMED = /^((?:daily|[a-z]{3,9}(?:\s*(?:,|and)\s*[a-z]{3,9})*))\s+([01]?\d|2[0-3]):([0-5]\d)\s*:\s*(.+)$/i;

// "mon,thu 9:00: list the new posts" -> the times and the job; anything else (an interval, a bad time) is untimed.
export function timedOf(check: string): { days: Weekday[]; time: string; text: string } | null {
  const m = TIMED.exec(check);
  if (!m) return null;
  const words = m[1]!.toLowerCase().split(/\s*(?:,|\sand\s|\s)\s*/).filter(Boolean);
  const named = words.length === 1 && words[0] === "daily" ? [...WEEKDAYS] : words.map((w) => w.slice(0, 3));
  if (!named.length || named.some((d) => !(WEEKDAYS as readonly string[]).includes(d))) return null;
  const text = m[4]!.trim();
  if (text.length < 3) return null;
  return { days: WEEKDAYS.filter((d) => named.includes(d)), time: `${m[2]!.padStart(2, "0")}:${m[3]}`, text: text[0]!.toUpperCase() + text.slice(1) };
}

const everyLabel = (days: Weekday[], time: string) => `Every ${days.length === 7 ? "day" : days.map((d) => d[0]!.toUpperCase() + d.slice(1)).join(", ")} at ${time}`;

// One question for the end report: the check in the agent's words, with its taps. `repeatable`: false on a follow-up's
// own run (a routine's run offers no second routine).
export function checkBackQuestion(n: number, check: string, repeatable = true): ReportQuestion | null {
  const found = timedOf(check);
  const timed = repeatable ? found : null;
  const text = found?.text ?? check;
  if (text.length > Math.min(QUESTION_MAX, FOLLOW_UP_MAX)) return null;
  if (timed) return { questionId: `q${n}`, text, options: [{ optionId: "o1", label: everyLabel(timed.days, timed.time), followUp: text, repeat: { days: timed.days, time: timed.time } }] };
  return { questionId: `q${n}`, text, options: [{ optionId: "o1", label: CHECK_BACK_LABEL, followUp: text, checkBackHours: CHECK_BACK_HOURS },
    ...(repeatable ? [{ optionId: "o2", label: REPEAT_LABEL, followUp: text, repeat: {} }] : [])] };
}

// The run's end report with the check back added (a run with no report gets one that holds only it).
export function withCheckBackReport(report: EndReport | undefined, make: () => Pick<EndReport, "reportId" | "runId" | "jobId">, check: string, repeatable = true): EndReport | undefined {
  const q = checkBackQuestion((report?.questions.length ?? 0) + 1, check, repeatable);
  if (!q || (report?.questions.length ?? 0) >= 10) return report;
  const base: EndReport = report ?? { ...make(), done: [], skipped: [], unknown: [], questions: [] };
  return { ...base, questions: [...base.questions, q] };
}

// day2-return lane (2026-10-16): new customers ran a few read-only jobs on day one, all done, never asked for an action and
// never came back; a done read ended with no next step that does something. come-back lane (2026-10-16, blank-slate R3):
// two or three next steps under every done answer, written by the model from that result, the change it could make
// first (decision 54), then a widening; each chip's words are the job it starts (a follow-up: a send still stops at its
// card). Code only cleans them and keeps at most three.
export const NEXT_STEPS_MAX = 3;
const NEXT_STEP_MAX = 200;
const LABEL_MAX = 60;                      // the chat shows a chip label of at most 60 characters
export const NEXT_ACTION_FIELD = {
  type: "string", maxLength: NEXT_STEP_MAX,
  description: "For people discovery lists, value MUST be \"\". Otherwise one useful verb-first change using these results, no search/check; \"\" when none.",
};
export const WIDER_FIELD = { type: "string", maxLength: NEXT_STEP_MAX, description: "A wider request (Find 10 more like these), or \"\"." };

// The steps, cleaned: plain short text, at least a few letters, no repeats; anything else is dropped, never cut. The
// finish names them in two slots, the action (required: left optional, the eval's model left it out 10 of 12 times) and
// the widening (eval: one list of steps came back as checks, 0/8 actions).
export function nextStepsOf(args: { nextAction?: unknown; wider?: unknown } | undefined): string[] {
  const out: string[] = [];
  for (const x of [args?.nextAction, args?.wider]) {
    const s = plain(x, NEXT_STEP_MAX);
    if (s.length >= 8 && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.slice(0, NEXT_STEPS_MAX);
}

// The model wrote a wider request: the result is a list that can grow, so it can repeat (come-back: the first routine).
export const growsOf = (args: { wider?: unknown } | undefined) => nextStepsOf({ wider: args?.wider }).length > 0;

// come-back lane (blank-slate R4; Jev 0.89 over a required checkBack or a routine made unasked): in the customer's first
// week, while they keep no routine, a done list result offers its own request every morning, so day 2 opens on finished
// work. 08:00 in the cell's zone (Jev 0.77 over weekdays or weekly): the run ends after the push's quiet hours (22 to 8).
export const FIRST_ROUTINE_LABEL = "Every morning";
export const FIRST_ROUTINE_TIME = "08:00";

// The run's end report with the next steps as one row of chips: a question with no words of its own (the chat shows
// the chips only). A repeat offered by the check back joins the row as its last chip (Jev 0.5, my own call: one row on
// a phone), and the check back keeps the rest. `firstRoutine`: the customer's own words, offered every morning when no
// repeat is.
export function withNextStepsReport(report: EndReport | undefined, make: () => Pick<EndReport, "reportId" | "runId" | "jobId">, steps: string[], firstRoutine?: string): EndReport | undefined {
  if (!steps.length || (report?.questions.length ?? 0) >= 10) return report;
  const base: EndReport = report ?? { ...make(), done: [], skipped: [], unknown: [], questions: [] };
  let repeat: ReportQuestion["options"][number] | undefined;
  const questions: ReportQuestion[] = [];
  for (const q of base.questions) {
    const r = repeat ? undefined : q.options.find((o) => o.repeat);
    if (!r) { questions.push(q); continue; }
    repeat = r;
    const rest = q.options.filter((o) => o !== r);
    if (rest.length) questions.push({ ...q, options: rest });
  }
  const own = firstRoutine?.trim();
  if (!repeat && own && own.length <= FOLLOW_UP_MAX) {
    repeat = { optionId: "", label: FIRST_ROUTINE_LABEL, followUp: own, repeat: { days: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"], time: FIRST_ROUTINE_TIME } };
  }
  const shown = steps.slice(0, repeat ? NEXT_STEPS_MAX - 1 : NEXT_STEPS_MAX);
  const options = [...shown.map((s, i) => ({ optionId: `o${i + 1}`, label: s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1).trimEnd()}…` : s, followUp: s })), ...(repeat ? [{ ...repeat, optionId: `o${shown.length + 1}` }] : [])];
  return { ...base, questions: [...questions, { questionId: `q${base.questions.length + 1}`, text: "", options }] };
}

// A report question with no words is a row of next steps (the chat shows it as chips under the answer).
export const isNextSteps = (q: Pick<ReportQuestion, "text">) => !q.text.trim();
