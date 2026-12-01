import { actionTarget } from '../../broker/src/action-target.ts';
// evidence-report lane (2026-10-16; "What Coding Agents Leave Unsaid": summaries keep about half of a task's facts). The
// end of a job says what happened from the run's own events, never only the model's words: one short block of
// "Done: ...", "Not done: ..." and "Check: ..." lines under the model's answer. Pure: no I/O.
// - Done: the run's outward actions the broker settled done (by the verifier with a proof kept, or by the customer).
// - Not done: an action the broker refused, the customer said no to, a card that expired, a click that never happened,
//   an action Tallis checked and found not made, a site the request named that was never tried.
// - Check: an outcome nobody knows yet, a done without a proof from the page, a receipt Tallis could not read, and the
//   audit's other misses. The customer looks on the site; nothing is retried (trust rules).
// A read-only job with none of these gets no block (Jev 1.0). When the run also has an end report card, the card holds
// the items it can list (done, unknown, skipped) and the block only the rest (Jev card_first 0.59: my own call).
// The lines are fixed English sentences; the cell's catalogs (cell/server/locales) say them in the customer's language.
import type { EndReport, OutwardKind, Receipt } from "@tallis/contracts";

// An outward action of this run that ended without a receipt: refused by the broker, declined or expired on its card,
// or not clicked (the claim failed). Saved on the run record, so a resume or a restart keeps it: one entry per kind,
// target and why (the latest), at most ENDED_MAX of them; past that the run counts them (endedMore) and the end says how
// many more (Codex review 3: never silently dropped).
export type EndedWhy = "refused" | "declined" | "expired" | "not_clicked";
export interface EndedAction { kind: OutwardKind; target: string; name?: string; why: EndedWhy; note?: string; at?: string }
export const ENDED_MAX = 50;
export const endedKey = (e: Pick<EndedAction, "kind" | "target" | "why">) => `${e.kind} ${e.target} ${e.why}`;

export interface EvidenceItem {
  line: string;                    // the whole block line, "Not done: message to ..., you said no."
  kind?: OutwardKind;
  target?: string;
  name?: string;
  receiptId?: string;
  attemptId?: string;
  proofId?: string;
  unproved?: true;
  why?: EndReport["skipped"][number]["why"];
  note?: string;                   // for the report card: the reason alone, one plain line
}
export interface Evidence { done: EvidenceItem[]; notDone: EvidenceItem[]; check: EvidenceItem[] }

export interface EvidenceInput {
  jobId: string;
  runReceiptIds: readonly string[];
  // The run's own receipt lines ("<id>: <kind> to <target> → <state>"), for an id the broker does not list.
  receiptLines?: readonly string[];
  receipts: readonly Receipt[];
  receiptsRead: boolean;           // false: the broker's receipts could not be read just now
  proofOf?: (attemptId: string) => string | undefined;
  names?: ReadonlyMap<string, string>;   // target -> a name the job or plan gave it
  ended?: readonly EndedAction[];
  endedMore?: number;              // ended actions past ENDED_MAX, counted only
  // The completion audit's misses the runner would have said as "Not verified" (no card claims, no "Nothing was
  // changed"); the ones the receipts above already say are left out here.
  missing?: readonly string[];
}

const KIND: Record<OutwardKind, string> = {
  "linkedin.connect": "invitation to",
  "linkedin.connect_note": "invitation with a note to",
  "linkedin.message": "message to",
  "web.other": "change on",
  "web.upload": "file put on",
  "mcp.tool": "app action",
  "phone.call": "call to",
};
const LINE_MAX = 3;                  // lines a heading shows before "n more" (phone first)
const NOTE_CHARS = 140;

const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu;
const plain = (s: unknown): string => String(typeof s === "string" ? s : "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const noDot = (s: string) => s.replace(/[.\s]+$/, "");

// A target as a person reads it: the name the job gave it, else the address without its scheme, "www." and last slash.
export function shortTarget(target: string): string {
  const s = plain(target).replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^tel:/i, "").replace(/^www\./i, "").replace(/\/+$/, "");
  return clip(s, 60) || "the site";
}

function what(kind: OutwardKind, target: string, name?: string): string {
  const who = name ? clip(plain(name), 60) : shortTarget(target);
  return `${KIND[kind] ?? "action on"} ${who}`;
}

// One receipt line of the run ("rcp_1: linkedin.message to https://x → unknown") back to its parts.
function parseLine(line: string): { id: string; kind: OutwardKind; target: string } | null {
  const m = /^(\S+): (\S+) to (.+?) → \S+$/.exec(line);
  return m && m[2]! in KIND ? { id: m[1]!, kind: m[2] as OutwardKind, target: m[3]! } : null;
}

const NEVER_TRIED = / was never tried$/;
const CHANGE_ON = /^the change on /;
const NO_RECEIPT = /^target \d+: no verified receipt for (.+)$/;
const NOT_CONFIRMED_PREFIX = "not confirmed: Tallis kept no proof from the page";

export function evidenceOf(i: EvidenceInput): Evidence {
  const out: Evidence = { done: [], notDone: [], check: [] };
  const names = i.names ?? new Map<string, string>();
  const ids = new Set(i.runReceiptIds);
  const touched = new Set<string>();
  if (!i.receiptsRead && ids.size) {
    out.check.push({ line: "Check: Tallis could not read what this job did just now; look on the site." });
  } else {
    // The latest settlement of each attempt: the customer's or a recheck's answer supersedes the verifier's unknown.
    const latest = new Map<string, Receipt>();
    for (const r of i.receipts) {
      if (r.jobId !== i.jobId || !ids.has(r.id)) continue;
      const was = latest.get(r.attemptId);
      if (!was || r.settledBy === "customer" || (was.settledBy !== "customer" && r.at >= was.at)) latest.set(r.attemptId, r);
    }
    // A sibling receipt of a listed attempt (the customer's answer) settles it too.
    for (const r of i.receipts) {
      if (r.jobId !== i.jobId || ids.has(r.id) || !latest.has(r.attemptId)) continue;
      const was = latest.get(r.attemptId)!;
      if (r.settledBy === "customer" || (was.settledBy !== "customer" && r.at >= was.at)) latest.set(r.attemptId, r);
    }
    for (const r of latest.values()) {
      const name = names.get(r.target);
      const base = { kind: r.kind, target: r.target, ...(name ? { name } : {}) };
      const it = what(r.kind, r.target, name);
      touched.add(actionTarget(r.target));
      const proofId = i.proofOf?.(r.attemptId);
      if (r.state === "done" && (r.settledBy === "customer" || r.kind === "phone.call" && r.evidence.length > 0 || !i.proofOf || proofId)) {
        out.done.push({ ...base, line: `Done: ${it}.`, receiptId: r.id, ...(proofId ? { proofId } : {}) });
      } else if (r.state === "done") {
        out.check.push({ ...base, attemptId: r.attemptId, unproved: true, line: `Check: ${it}, no proof kept from the page; look on the site.` });
      } else if (r.state === "unknown") {
        out.check.push({ ...base, attemptId: r.attemptId, line: `Check: ${it}, the outcome is not known; look on the site.` });
      } else {
        out.notDone.push({ ...base, why: "not_done", note: "Tallis checked: it did not happen.", line: `Not done: ${it}, Tallis checked and it did not happen.` });
      }
    }
    // A receipt id the run holds and the broker does not list is an outcome nobody knows (never "nothing").
    const listed = new Set(i.receipts.map((r) => r.id));
    for (const id of ids) {
      if (listed.has(id)) continue;
      const p = (i.receiptLines ?? []).map(parseLine).find((x) => x?.id === id);
      if (p) touched.add(actionTarget(p.target));
      out.check.push(p ? { kind: p.kind, target: p.target, line: `Check: ${what(p.kind, p.target, names.get(p.target))}, the outcome is not known; look on the site.` }
        : { line: "Check: one action of this job has an outcome Tallis could not read; look on the site." });
    }
  }
  // The latest of each kind, target and why.
  const lastEnded = new Map<string, EndedAction>();
  for (const e of i.ended ?? []) { lastEnded.delete(endedKey(e)); lastEnded.set(endedKey(e), e); }
  for (const e of lastEnded.values()) {
    // Only a receipt of the same kind and target made AFTER it says what finally happened (a second try after a
    // refusal); an earlier one is another action (Codex review 2: a done message never hides a later refused one).
    if (e.at && i.receiptsRead && i.receipts.some((r) => r.jobId === i.jobId && ids.has(r.id) && r.target === e.target && r.kind === e.kind && r.at > e.at!)) continue;
    const name = e.name ?? names.get(e.target);
    const it = what(e.kind, e.target, name);
    const base = { kind: e.kind, target: e.target, ...(name ? { name } : {}) };
    touched.add(actionTarget(e.target));
    const reason = noDot(clip(plain(e.note), NOTE_CHARS));
    if (e.why === "refused") out.notDone.push({ ...base, why: "refused", note: reason ? `${reason}.` : "Refused.", line: reason ? `Not done: ${it}, refused: ${reason}.` : `Not done: ${it}, refused.` });
    else if (e.why === "declined") out.notDone.push({ ...base, why: "other", note: "You said no.", line: `Not done: ${it}, you said no.` });
    else if (e.why === "expired") out.notDone.push({ ...base, why: "other", note: "The card expired.", line: `Not done: ${it}, the card expired.` });
    else out.notDone.push({ ...base, why: "other", note: "Not clicked.", line: `Not done: ${it}, not clicked.` });
  }
  if (i.endedMore) out.notDone.push({ line: `Not done: ${i.endedMore} more; see the steps above.` });
  for (const m of i.missing ?? []) {
    const s = noDot(plain(m));
    if (!s || CHANGE_ON.test(s) || s.startsWith(NOT_CONFIRMED_PREFIX)) continue;       // the receipts above say these
    const r = NO_RECEIPT.exec(s);
    if (r && touched.has(actionTarget(r[1]!))) continue;
    if (NEVER_TRIED.test(s)) out.notDone.push({ line: `Not done: ${clip(s, NOTE_CHARS)}.` });
    else if (r) out.notDone.push({ line: `Not done: nothing verified for ${shortTarget(r[1]!)}.` });
    else out.check.push({ line: `Check: ${clip(s, NOTE_CHARS)}.` });
  }
  return out;
}

// The block for the summary, "" when there is nothing to say. Done shows at most LINE_MAX lines, then one "Done: n more;
// see the steps above." line; Not done and Check show every line (Codex review 4: an unresolved action is never folded).
export function evidenceBlock(e: Evidence): string {
  const all = (items: EvidenceItem[]) => [...new Set(items.map((x) => x.line))];
  const done = all(e.done);
  const folded = done.length > LINE_MAX ? [...done.slice(0, LINE_MAX), `Done: ${done.length - LINE_MAX} more; see the steps above.`] : done;
  return [...folded, ...all(e.notDone), ...all(e.check)].join("\n");
}

// Card first: an end report card lists what it can (done, unknown, skipped); those items leave the text block. The same
// action is not listed twice: a done by its receipt, an unknown by its attempt, a skip by kind and target among the
// card's own skips. A blocked repeat of a settled item remains text detail, not a second item.
export function intoReport(report: EndReport, e: Evidence): { report: EndReport; rest: Evidence } {
  const skippedHas = (kind: OutwardKind | undefined, target: string) => skipped
    .some((x) => x.target === target && (x.kind === undefined || kind === undefined || x.kind === kind));
  const done = [...report.done];
  const unknown = [...report.unknown];
  const skipped = [...report.skipped];
  const rest: Evidence = { done: [], notDone: [], check: [] };
  for (const d of e.done) {
    if (d.receiptId && done.some((x) => x.receiptId === d.receiptId)) continue;
    if (d.receiptId && d.kind && d.target) done.push({ receiptId: d.receiptId, kind: d.kind, target: d.target, ...(d.name ? { name: d.name } : {}), ...(d.proofId ? { proofId: d.proofId } : {}) });
    else rest.done.push(d);
  }
  // An unknown outcome goes to the card's "checking" list; every other check (no proof, an unread receipt, the audit's)
  // has no place on the card and stays in the text.
  for (const c of e.check) {
    if (c.unproved && c.attemptId && c.kind && c.target) rest.check.push(c); // retain why proof is missing in the detail, without another item
    if (c.attemptId && c.kind && c.target) { if (!unknown.some((x) => x.attemptId === c.attemptId)) unknown.push({ attemptId: c.attemptId, kind: c.kind, target: c.target, ...(c.name ? { name: c.name } : {}) }); }
    else rest.check.push(c);
  }
  for (const n of e.notDone) {
    // A later blocked proposal is audit detail, not another batch item.
    if (n.target && [...done, ...unknown].some(x => actionTarget(x.target) === actionTarget(n.target!) && (!n.kind || x.kind === n.kind))) {
      rest.notDone.push({ ...n, line: `${n.line.replace(/^Not done:/, "Repeat blocked:")} Check the earlier result above.` }); continue;
    }
    if (n.target && skippedHas(n.kind, n.target)) continue;
    if (n.target && n.why && n.note) skipped.push({ ...(n.kind ? { kind: n.kind } : {}), target: n.target, ...(n.name ? { name: n.name } : {}), why: n.why, note: n.note });
    else rest.notDone.push(n);
  }
  return { report: { ...report, done, unknown, skipped }, rest };
}

// Counts for the integrator's view (tester.ts report): how much of a run's end rests on events.
export function evidenceCounts(e: Evidence): { done: number; notDone: number; check: number } {
  return { done: e.done.length, notDone: e.notDone.length, check: e.check.length };
}
