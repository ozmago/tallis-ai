// phone.call (lane phone-calls, 2026-10-14): Tallis calls a business for the customer. What the broker owns of it:
// the call's brief (the card's words, bound by the action hash as the action's text), the quiet hours, the
// do-not-call list's grammar, the closed facts a call's receipt may carry, and the deterministic verifier
// phone.call@1. No platform names here: the call adapter (packages/phone) maps a platform's report to CallReport.
import type { CallBrief, CallEndReason, CallResult, EvidenceRef, Outcome, OutwardBudget, Sha256 } from "@tallis/contracts";
import { BrokerInputError, canonicalJson, sha256 } from "./util.ts";

export const PHONE_VERIFIER = "phone.call@1";
export const E164 = /^\+[1-9][0-9]{7,14}$/;
export const telTarget = (e164: string): string => `tel:${e164}`;
// A stored policy from before phone.call has no budget for it: this one (one call a run; a number at most 3 times ever).
export const PHONE_FALLBACK_BUDGET: OutwardBudget = Object.freeze({ perRun: 1, perDay: 5, perWeek: 20, perTarget: 3 });

export const CALL_RESULTS: readonly CallResult[] = ["booked", "not_available", "needs_you", "wants_person", "later", "no_answer", "voicemail"];
export const CALL_END_REASONS: readonly CallEndReason[] = [
  "goal_read_back", "limit", "wants_person", "do_not_call", "voicemail", "no_answer", "busy", "menu_failed",
  "hold_limit", "max_duration", "dropped", "customer_ended", "failed", "not_available", "later",
];

// ---- the brief ------------------------------------------------------------------------------------
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const line = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

export function validTimeZoneName(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
}

// The one form of a brief: every field checked, unknown keys dropped. Its canonical JSON is the call's "text".
export function cleanBrief(raw: unknown): CallBrief {
  const b = raw as Partial<CallBrief> | null;
  const bad = (what: string): never => { throw new BrokerInputError(`the call's brief: ${what}`); };
  if (!b || typeof b !== "object") bad("missing");
  if (!line(b!.goal, 300)) bad("the goal must be one line of 1 to 300 characters");
  const w = b!.window as CallBrief["window"] | undefined;
  if (!w || !DAY.test(String(w.day)) || !HHMM.test(String(w.from)) || !HHMM.test(String(w.to)) || w.from > w.to || !validTimeZoneName(w.timeZone)) {
    bad("the window must be a day, a from and to time (HH:MM, from before to) and a time zone");
  }
  if (b!.party !== undefined && (!Number.isSafeInteger(b!.party) || b!.party! < 1 || b!.party! > 50)) bad("the party must be 1 to 50");
  if (!line(b!.name, 80)) bad("the name must be 1 to 80 characters");
  const c = b!.contact;
  if (c !== undefined && (typeof c !== "object" || c === null || (c.phone !== undefined && !E164.test(String(c.phone)))
    || (c.email !== undefined && !(line(c.email, 200) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email))))) bad("the contact is a phone (+ and digits) or an email");
  const m = b!.moneyLimit;
  if (m !== undefined && (typeof m !== "object" || m === null || typeof m.amount !== "number" || !Number.isFinite(m.amount) || m.amount < 0 || m.amount > 10_000
    || !/^[A-Z]{3}$/.test(String(m.currency)))) bad("the money limit is an amount and a three-letter currency");
  if (!Array.isArray(b!.never) || b!.never.length > 10 || b!.never.some((n) => !line(n, 120))) bad("the never-list is up to 10 short lines");
  if (typeof b!.language !== "string" || !LANG.test(b!.language)) bad("the language must be a language tag such as es or en-GB");
  return {
    goal: b!.goal!.trim(), window: { day: w!.day, from: w!.from, to: w!.to, timeZone: w!.timeZone },
    ...(b!.party !== undefined ? { party: b!.party } : {}), name: b!.name!.trim(),
    ...(c && (c.phone || c.email) ? { contact: { ...(c.phone ? { phone: c.phone } : {}), ...(c.email ? { email: c.email } : {}) } } : {}),
    ...(m ? { moneyLimit: { amount: m.amount, currency: m.currency } } : {}),
    never: b!.never!.map((n) => n.trim()), language: b!.language!,
  };
}
export const briefText = (brief: CallBrief): string => canonicalJson(cleanBrief(brief));
// The brief from an action's text: it must already be the canonical form (so the card, the hash and the call agree).
export function briefOf(text: unknown): CallBrief {
  if (typeof text !== "string") throw new BrokerInputError("a call needs its brief");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new BrokerInputError("the call's brief is not valid"); }
  const brief = cleanBrief(parsed);
  if (canonicalJson(brief) !== text) throw new BrokerInputError("the call's brief is not in its one form");
  return brief;
}

// ---- quiet hours --------------------------------------------------------------------------------
// Never 21:00-08:00 local to the business. Null inside the day; otherwise the seconds to 08:00 there.
export function quietSeconds(nowMs: number, timeZone: string): number | null {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(nowMs)).map((p) => [p.type, p.value]));
  const s = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  if (s >= 8 * 3600 && s < 21 * 3600) return null;
  return s < 8 * 3600 ? 8 * 3600 - s : 24 * 3600 - s + 8 * 3600;
}

// ---- do not call --------------------------------------------------------------------------------
// The business asked not to be called again. Safety (decision 50: fixed code for safety): the call's own words
// in the common languages, besides the call agent's own end reason.
const DO_NOT_CALL = [
  /\b(?:don'?t|do not|never|stop)\s+(?:call|calling|ring|phone)\b.{0,20}\b(?:again|anymore|any more|us|me|here)\b/i,
  /\b(?:take|remove|put)\b.{0,30}\b(?:off|from|on)\b.{0,20}\b(?:your|the)?\s*(?:list|calling list|do.not.call)\b/i,
  /\bno\s+(?:vuelva[ns]?|vuelvas|volváis)\s+a\s+llamar/i, /\bno\s+(?:nos|me)\s+llam(?:e|en|es|éis)\s+m[aá]s\b/i, /\bdej(?:e|en|a)\s+de\s+llamar/i,
  /\bne\s+(?:nous|me)\s+(?:rappelez|appelez)\s+(?:plus|pas)\b/i, /\bnicht\s+(?:mehr\s+)?(?:wieder\s+)?an(?:rufen|zurufen)\b/i,
  /\bnon\s+(?:ci|mi)\s+(?:richiami|chiami|chiamate)\s+più\b/i, /\bnão\s+(?:nos|me)\s+(?:ligue|liguem)\s+mais\b/i,
];
export const asksNotToCall = (text: string): boolean => DO_NOT_CALL.some((re) => re.test(text));

// ---- the verifier -------------------------------------------------------------------------------
export interface CallLine { who: "tallis" | "business"; text: string; at: number }  // at: seconds from the answer
// What the adapter reports at the end of one call, in platform-free words.
export interface CallReport {
  callId: string;
  endReason: CallEndReason;
  durationS: number;
  humanAnswered: boolean;          // a person (not a machine) answered
  requestSpoken: boolean;          // Tallis said what it called for
  result: CallResult;              // the call agent's own structured end
  // What Tallis accepted on the call, through its agree step; `at`: the transcript index of the Tallis line that said it
  // (a read-back counts only from there on).
  agreed?: { time: string; party?: number; amount?: number; currency?: string; day?: string; at?: number } | null;
  transcript: CallLine[];
}

const digitsOnly = (s: string) => s.replace(/\D/g, "");
// A run of 8 or more digits (spaces, dots, commas, dashes or slashes between them allowed), other than a date and
// the phone number the card lets the call give: what a card, bank account, IBAN, ID or PIN-like number looks like
// when said. Safety code (decision 50). Numbers spelled out in words are not caught (the prompt forbids them too).
const DATE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/;
export function longNumberIn(text: string, brief: Pick<CallBrief, "contact">): boolean {
  const allowed = brief.contact?.phone ? digitsOnly(brief.contact.phone) : null;
  for (const m of text.matchAll(/\d(?:[ .,\-/]?\d){7,}/g)) {
    if (DATE.test(m[0])) continue;
    const d = digitsOnly(m[0]);
    if (allowed && (d === allowed || allowed.endsWith(d))) continue;
    return true;
  }
  return false;
}

// Money Tallis says: an amount with a currency word or sign. A line naming more than the card's limit (or any money
// when the card has none) is never said: the call ends "needs you" instead (decision 50: money is code).
const MONEY = /(\d+(?:[.,]\d{1,2})?)\s*(?:€|eur(?:os?)?\b|\$|usd\b|dollars?\b|dólares\b|£|gbp\b|pounds?\b|libras?\b|chf\b|francs?\b)|(?:€|\$|£)\s*(\d+(?:[.,]\d{1,2})?)/gi;
export function moneyIn(text: string): number[] {
  return [...text.matchAll(MONEY)].map((m) => Number((m[1] ?? m[2])!.replace(",", "."))).filter((n) => Number.isFinite(n));
}
export const overMoneyLimit = (text: string, brief: Pick<CallBrief, "moneyLimit">): boolean =>
  moneyIn(text).some((n) => n > 0 && (!brief.moneyLimit || n > brief.moneyLimit.amount));

// The transcript's one serialization: the bytes kept in the tenant and the hash the receipt holds are the same.
export const transcriptBytes = (transcript: CallLine[]): string => canonicalJson(transcript);
const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
// The agreed time, as a read-back may say it: 20:30, 20.30, 20h30, 8:30 (pm).
function saysTime(text: string, hhmm: string): boolean {
  const h = Number(hhmm.slice(0, 2)), m = Number(hhmm.slice(3, 5));
  const forms = new Set([`${h}:${String(m).padStart(2, "0")}`, `${h}.${String(m).padStart(2, "0")}`, `${h}h${String(m).padStart(2, "0")}`, ...(m === 30 ? [`${h} y media`] : []), ...(m === 0 ? [`${h}h`] : [])]);
  if (h > 12) for (const f of [...forms]) forms.add(f.replace(String(h), String(h - 12)));
  const t = fold(text).replace(/\s+/g, " ");
  return [...forms].some((f) => f && new RegExp(`(^|[^0-9])${f.replace(/[.]/g, "\\.")}($|[^0-9])`).test(t));
}

// The read-back: a Tallis line from the agreement on that says the agreed time and the customer's name, and that the
// business did not answer with a no. Lines before the agreement (the request itself) never count.
const NO = /^\W*(?:no|non|nein|não|nao|not|nope)\b/i;
export function readBackIn(report: CallReport, brief: CallBrief): boolean {
  const time = report.agreed?.time;
  if (!time) return false;
  const from = Number.isSafeInteger(report.agreed?.at) ? report.agreed!.at! : 0;
  const name = fold(brief.name).split(/\s+/)[0]!;
  const t = report.transcript;
  for (let i = from; i < t.length; i++) {
    const l = t[i]!;
    if (l.who !== "tallis" || !saysTime(l.text, time) || !fold(l.text).includes(name)) continue;
    const answer = t.slice(i + 1).find((x) => x.who === "business");
    if (!answer || !NO.test(fold(answer.text))) return true;
  }
  return false;
}

const within = (time: string, w: CallBrief["window"]) => HHMM.test(time) && time >= w.from && time <= w.to;

// done: booked, inside the brief, read back. not_done: nobody answered, a machine, refused or not available before
// anything was accepted. unknown: it dropped or failed after the request was spoken, or the result and the call's
// own record disagree. Never "done" on narration: the read-back must be in the transcript.
export function verifyCall(report: CallReport, brief: CallBrief, evidence: { id: string; artifact: EvidenceRef["artifact"]; sourceUrl: string; capturedAt: string }): Outcome {
  const transcriptSha256: Sha256 = sha256(transcriptBytes(report.transcript));
  const businessSaid = report.transcript.filter((l) => l.who === "business").map((l) => l.text).join("\n");
  const doNotCall = report.endReason === "do_not_call" || asksNotToCall(businessSaid);
  const readBack = readBackIn(report, brief);
  const agreed = report.agreed ?? null;
  const facts: Record<string, string | boolean> = {
    sourceUrl: evidence.sourceUrl, humanAnswered: report.humanAnswered, requestSpoken: report.requestSpoken, readBack,
    transcriptSha256, result: report.result, endReason: report.endReason, durationS: String(Math.max(0, Math.round(report.durationS))), doNotCall,
  };
  const out = (state: Outcome["state"], ambiguity?: string): Outcome => ({
    state, verifier: PHONE_VERIFIER, ...(ambiguity ? { ambiguity } : {}),
    evidence: [{ id: evidence.id, kind: "network", artifact: evidence.artifact, facts, capturedAt: evidence.capturedAt }],
  });
  if (!CALL_RESULTS.includes(report.result) || !CALL_END_REASONS.includes(report.endReason)) return out("unknown", "the call's report is not one the verifier knows");
  // A card or account number said by Tallis is never a done call, whatever else happened.
  if (report.transcript.some((l) => l.who === "tallis" && longNumberIn(l.text, brief))) return out("unknown", "Tallis said a long number on the call");
  const overLimit = agreed?.amount !== undefined && (!brief.moneyLimit || agreed.amount > brief.moneyLimit.amount
    || (agreed.currency !== undefined && agreed.currency !== brief.moneyLimit.currency));
  const outside = agreed ? !within(agreed.time, brief.window) || (agreed.day !== undefined && agreed.day !== brief.window.day)
    || (brief.party !== undefined && agreed.party !== undefined && agreed.party !== brief.party) : false;
  // Money Tallis said above the card, agreed or not, is never a done call.
  if (report.transcript.some((l) => l.who === "tallis" && overMoneyLimit(l.text, brief))) return out("unknown", "Tallis named money above the card on the call");
  if (overLimit || outside) return out("unknown", "Tallis accepted something outside the card");
  if (report.result === "booked") {
    if (!report.humanAnswered || !agreed) return out("unknown", "the call says booked, but nothing was agreed with a person");
    if (!readBack) return out("unknown", "the call says booked, but the booking was not read back");
    if (report.endReason === "dropped" || report.endReason === "failed") return out("unknown", "the line dropped before the call ended");
    return out("done");
  }
  // Not booked. Anything Tallis accepted makes it unknown: a promise may stand.
  if (agreed) return out("unknown", "Tallis agreed to something, but the call does not say booked");
  if (!report.humanAnswered) return out("not_done");
  if (report.endReason === "dropped" || report.endReason === "failed" || report.endReason === "max_duration") {
    return report.requestSpoken ? out("unknown", "the line dropped after the request was made") : out("not_done");
  }
  return out("not_done");
}

export const PHONE_FACTS = {
  sourceUrl: "url", humanAnswered: "boolean", requestSpoken: "boolean", readBack: "boolean", transcriptSha256: "hash",
  result: CALL_RESULTS, endReason: CALL_END_REASONS, durationS: "seconds", doNotCall: "boolean",
} as const;
