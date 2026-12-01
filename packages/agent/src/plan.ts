// One tap per job, one report at the end (decision 46, lane one-tap-job). A job that finds people and sends gathers
// first (reads only: every person and every draft), then shows one plan card; one tap approves every line. Questions
// that do not block the whole job wait for the end report. This file: the tools the model sees in such a run, the
// prompt note, and the end report built from what the run did (never from the model's claims).
import { randomBytes } from "node:crypto";
import type { EndReport, OutwardKind, Plan, PlanKind, PlanLine, Receipt, ReportQuestion } from "@tallis/contracts";
import type { ToolDef } from "./model.ts";
import { urlsIn } from "./keep-going.ts";
import { contactProfileUrl } from "./contacts.ts";

export const PLAN_MAX_LINES = 20;
export const NOTE_MAX = 300;
export const QUESTION_MAX = 300;
export const FOLLOW_UP_MAX = 1000;
export const REPORT_QUESTIONS_MAX = 10;
export const PACE_WAIT_MAX_SECONDS = 300;      // a plan run waits out the pace itself, at most this long per send

// The gather tool in a plan run: the same page-identity rules as the contact card (runner.proposeContact), but the
// person goes onto the plan instead of a card. Same name, so its refusal lines stay true.
export const PLAN_CONTACT_TOOL_DEF: ToolDef = {
  name: "proposeContact",
  replay: "safe",                  // one line per person and kind: a replay adds nothing
  description:
    "Add the open person and draft; page supplies name/link. Read their last messages first. Call showPlan once everyone is listed. Sends nothing.",
  parameters: {
    type: "object",
    properties: {
      draft: { type: "string", description: "Empty for connect. The exact message (or a connect_note's note) in the customer's voice, under 75 words (a note at most 300 characters): it answers the last conversation, makes one clear ask and reads well aloud." },
      kind: { type: "string", enum: ["message", "connect", "connect_note"], description: "What the customer asked for, never another kind (who cannot get it: noteForReport): message; connect = an invitation without a note; connect_note = an invitation with the draft as its note, only when the customer asks for one." },
      lastMessageDate: { type: "string", description: "The date of the last message between them, as the page shows it (optional)." },
      lastMessageFrom: { type: "string", enum: ["customer", "contact"], description: "Who sent the last message (optional)." },
    },
    required: [],
    additionalProperties: false,
  },
};

// fix-targets (BUGS ST6): the people the agent's own earlier replies in this chat listed (the bold names of a people
// list, as the find skills write them), which the customer saw. In a chat that has such a list, a plan line's person must
// be one of them or a person the customer's own words name: a name a page puts in front of the run is never a line.
const LISTED_MAX = 50;
// A name's words: no accents, case, apostrophes or hyphens ("Anne-Marie O’Neill" = "anne marie oneill"), each once; a
// one-letter Latin initial is left out.
const nameWords = (name: string): string[] => [...new Set(name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase()
  .replace(/['’ʼ]/g, "").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 || /[^a-z0-9]/.test(w)))];
// Only a name opening a list item: plain bold, linked bold or linked text; never prose or quotes.
export type PersonRead = { url: string; name: string };
export type SavedListRow = {name:string;urls:string[];sourceText?:string};
function listedPersonLine(line: string, reads: readonly PersonRead[]): { name: string; urls: string[] } | null {
  const row = /^[ \t]*(?:\d{1,2}[.)]|[-*•])[ \t]+(?:\*\*([^*\n]{1,2048})\*\*|(\[[^\]\n]{1,80}\]\(https?:\/\/[^\s)]+\)))(.*)$/.exec(line);
  if (!row) return null;
  const marked = row[1] ?? row[2]!;
  const linked = /^\[([^\]\n]{1,80})\]\((https?:\/\/[^\s)]+)\)$/.exec(marked);
  const name = (linked?.[1] ?? marked).replace(/\s+/g, " ").trim();
  // Validate the displayed name, never the digits or punctuation in a Markdown destination.
  const words = nameWords(name);
  if (name.length > 80 || words.length < 1 || words.length > 6 || /[:?!]$/.test(name) || /\d/.test(name)) return null;
  let urls = [...new Set(urlsIn(`${linked?.[2] ?? ""} ${row[3]}`))];
  const explicitProfiles = [...row[3]!.matchAll(/\[Profile\]\((https?:\/\/[^\s)]+)\)/gi)].map(m => m[1]!);
  if (!linked && explicitProfiles[0]) urls = [explicitProfiles[0], ...urls.filter(url => url !== explicitProfiles[0])];
  if (linked) {
    const profile = linked[2]!;
    // A path never proves a person. The row may repeat its own explicit Profile link,
    // or the source job must have successfully read this URL as this person.
    const explicit = explicitProfiles.includes(profile);
    if (!explicit && !reads.some(read => read.url === profile && onTheList(name, [read.name], null))) return null;
    urls = [profile, ...urls.filter(url => url !== profile)];
  }
  return { name, urls };
}
export function listedPeople(replies: readonly string[], reads: readonly PersonRead[] = []): string[] {
  const names: string[] = [];
  for (const reply of replies) {
    for (const line of reply.split("\n")) {
      const person = listedPersonLine(line, reads);
      if (person && !names.includes(person.name) && names.length < LISTED_MAX) names.push(person.name);
    }
  }
  return names;
}
// Persisted customer-visible replies are the source, never current page/model text.
// Keep the newest list, including rows whose links were lost to the existing history cap.
export function savedListTargets(replies: readonly string[], reads: readonly PersonRead[] = [], profileUrl?: (raw: string) => string | null): SavedListRow[] {
  for (const reply of [...replies].reverse()) {
    const rows = reply.split("\n").flatMap(line => {
      const person = listedPersonLine(line, reads);
      return person ? [{...person,...(profileUrl && !person.urls.some(url=>profileUrl(url)) ? {sourceText:line} : {})}] : [];
    });
    if (rows.length) {
      // Citations are not recipients. Prefer any recognized profile, even when
      // the saved answer placed its evidence link first. Generic explicit or
      // observed profile bindings retain their existing exact URL semantics.
      const resolve = profileUrl ?? contactProfileUrl;
      for (const row of rows) {
        const profile = row.urls.find(url => resolve(url));
        if (profile) row.urls = [profile, ...row.urls.filter(url => url !== profile)];
      }
      const explicit = new Set([...reply.matchAll(/\[Profile\]\((https?:\/\/[^\s)]+)\)/gi)].map(m=>m[1]!));
      const seen=new Set<string>();
      return rows.filter(row=>{
        // Membership remains in the saved answer; one canonical profile is one action target.
        const primary = row.urls[0];
        if (!primary) return true;
        // The producer puts the profile first; supporting evidence never changes identity.
        // Only the existing profile resolver may remove identity-bearing query/fragment parts.
        let key: string;
        try {
          const identity = resolve(primary) ?? (!profileUrl && (explicit.has(primary)
            || reads.some(read => read.url === primary && onTheList(row.name, [read.name], null))) ? primary : null);
          if (!identity) return true;
          const u = new URL(identity);u.pathname=u.pathname.replace(/\/+$/,'')||'/';key=u.href;
        } catch { return true; }
        if (seen.has(key)) return false;seen.add(key);return true;
      });
    }
  }
  return [];
}

// The page's name is a listed person when it has the same words, or when every word of one is in the other (a middle
// name, a title or a shortened name on either side) with at least two words in common. The customer's own words name
// the person when the page name's first and last words (two different words) are in one run of words the customer wrote
// with capitals ("Ana Ruiz", "Anne-Marie O'Neill"): "connect with them" or "ask Jordan about Morgan" names no one.
export function onTheList(pageName: string, listed: readonly string[], ownWords: string | null): boolean {
  const page = nameWords(pageName);
  if (page.length === 0) return false;
  const inPage = new Set(page);
  for (const name of listed) {
    const words = nameWords(name);
    const common = words.filter((w) => inPage.has(w)).length;
    if (common === words.length && common === page.length) return true;
    if (common >= 2 && (common === words.length || common === page.length)) return true;
  }
  if (!ownWords || page.length < 2 || page[0] === page.at(-1)) return false;
  const runs = ownWords.normalize("NFC").match(/\p{Lu}[\p{L}\p{M}'’ʼ]*(?:[ -]\p{Lu}[\p{L}\p{M}'’ʼ]*)+/gu) ?? [];
  return runs.some((run) => { const words = nameWords(run); return words.includes(page[0]!) && words.includes(page.at(-1)!); });
}

export const SHOW_PLAN_TOOL_DEF: ToolDef = {
  name: "showPlan",
  replay: "never",                 // finalizes the run-bound worklist
  description: "Finalize the checked contact worklist after every requested person has a line. Ordinary requested actions proceed under the current policy; a card appears only when that policy requires it. Returns the exact lines you may send.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

export const NOTE_FOR_REPORT_TOOL_DEF: ToolDef = {
  name: "noteForReport",
  replay: "safe",
  description: "Skip one item and go on with the rest; the customer sees it in one report when the job ends, never as a card now. Use it for a person you could not find, two people with the same name, or a choice only the customer can make. Never use it for a sign-in or a security check (call requestHelp).",
  parameters: {
    type: "object",
    properties: {
      item: { type: "string", description: "Who or what this is about, in a few words (at most 120 characters)." },
      why: { type: "string", enum: ["not_found", "ambiguous", "other"], description: "not_found = could not find them; ambiguous = more than one fits; other." },
      note: { type: "string", description: `Why it was skipped (at most ${NOTE_MAX} characters), kept in the run record. The report uses verified page status or says it could not be checked.` },
      question: { type: "string", description: `Optional: what to ask the customer (at most ${QUESTION_MAX} characters).` },
      options: {
        type: "array", maxItems: 4,
        description: "With a question: 1 to 4 answers. Each starts a new job with its followUp as the request (shown to the customer before the tap).",
        items: { type: "object", properties: { label: { type: "string", description: "The button, at most 60 characters" }, followUp: { type: "string", description: "The request that answer starts, in plain words, at most 1000 characters" } }, required: ["label", "followUp"], additionalProperties: false },
      },
    },
    required: ["item", "why", "note"],
    additionalProperties: false,
  },
};

export const PLAN_NOTE = `Keep the requested result and channel:
- Find/list/read/check only, including people the customer could contact: finish with names, reasons they fit and source links. No outreach drafts, proposeContact, showPlan or outward proposals.
- Write/draft only: finish with complete copyable words in chat in the requested format. An email draft is not a site message; no recipient lookup or delivery navigation, proposeContact or showPlan.
- Explicit outreach requests only: find everyone named (earlier lists too); proposeContact on each profile/conversation with exact text. showPlan once; outwardAction each returned line, nothing else. Sends follow current policy.
Missing person (do not retry), ambiguous match or customer-only choice: noteForReport and continue with others; name everyone not found at finish. Only sign-in, security checks or site warnings need requestHelp at once.`;

export const PLAN_SEND_NOTE = (lines: string[], autonomous = false) => `${autonomous ? "The requested worklist is ready under the current policy." : "The customer approved your plan."} Send each line below once, exactly as written: open that person's conversation or profile, type the exact text, then call outwardAction with the kind, the same text and the targetIndex given. An invitation is sent from its window: open it with the person's Connect (look in a menu such as More when it is not shown), then call outwardAction on the window's Send. Send nothing else. A pace wait that explicitly confirms nothing was sent leaves that line pending: call outwardAction again only as its reply directs. Never repeat a claimed or unknown send. After a refused finish, continue these remaining lines. If a line genuinely cannot be sent, name it with noteForReport and continue the rest. Call finish only when every line is sent or skipped.\n${lines.join("\n")}`;

export const planKindOf = (kind: unknown): PlanKind | null =>
  kind === undefined || kind === "message" ? "linkedin.message" : kind === "connect" ? "linkedin.connect" : kind === "connect_note" ? "linkedin.connect_note" : null;

// What the run keeps for its end report: skips it saw itself (broker refusals) or the model noted, and questions.
export interface PlanSkip {
  kind?: OutwardKind; target?: string; name?: string; lineId?: string;
  why: EndReport["skipped"][number]["why"]; note: string;
  reportOnly?: true;              // an untouched item named by a checkpoint report, not an execution skip
  lookupRowId?: string;           // native directory lookup outcome, never model testimony
  numberedUnavailable?: true;     // runner-observed failure for a prebound numbered row; never model testimony
  budgetLimit?: boolean;           // broker-derived; a new plan cannot remove this limit
  outcomeUnknown?: true;           // a prior attempt is still held; never offer another send
  text?: string;                   // the exact text of a send that was refused (for a follow-up), never shown as the agent's claim
}
export interface PlanState {
  lines: PlanLine[];               // gathered, in order
  planId?: string;
  answer?: "approved" | "rejected" | "expired";
  autonomous?: true;              // activated by policy, never a fictional customer tap
  kept?: string[];
  skips: PlanSkip[];
  questions: ReportQuestion[];
  crashed?: string[];              // act-connect (LI8): lines whose send the browser's crash cut off; never offered again
  localTries?: Record<string, number>;   // act-connect (LI7): the browser's own refusals so far, by line ("" for none)
  reached?: Record<string, "pending" | "connected">; // only successful full profile reads
  seen?: Record<string, string>;   // connect-parity: profiles of people the customer named, read while gathering (link -> name)
}

// act-connect (BUGS LI7): a refusal by the browser before the broker (PageTools.local): nothing was claimed or spent. One
// such refusal per line leaves it to do; the next skips it, before the loop check (three same errors) could end the run.
export const LOCAL_TRIES_MAX = 1;
export const STEP_TRIES_MAX = 2;          // ...and a refusal that took a step toward the send (STEP_TAKEN), by line
export const localRefusal = (d: { id: string; policyGeneration: number }) => d.policyGeneration === -1 && d.id.startsWith("local_");

const clipText = (s: string, n: number) => s.length > n ? `${s.slice(0, n - 1)}…` : s;
const CONTROL = new RegExp(`[\\p{Cc}\\p{Cf}${String.fromCharCode(0x2028, 0x2029)}]+`, "gu");
const plain = (s: unknown) => String(s ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();

// One question from the model's noteForReport, cleaned: text and options as data, ids assigned here.
export function questionFrom(n: number, question: unknown, options: unknown): ReportQuestion | null {
  const text = clipText(plain(question), QUESTION_MAX);
  if (!text || !Array.isArray(options)) return null;
  const opts = options.slice(0, 4).map((o, i) => {
    const r = o as { label?: unknown; followUp?: unknown } | null;
    const label = clipText(plain(r?.label), 60);
    const followUp = clipText(String(r?.followUp ?? "").trim(), FOLLOW_UP_MAX);
    return label && followUp ? { optionId: `o${i + 1}`, label, followUp } : null;
  }).filter((o): o is ReportQuestion["options"][number] => o !== null);
  return opts.length ? { questionId: `q${n}`, text, options: opts } : null;
}

const KIND_WORDS: Record<string, string> = { "linkedin.message": "message", "linkedin.connect": "invitation", "linkedin.connect_note": "invitation with a note" };

// The follow-up the runner writes itself for a send that did not run (never the model's words): a new job that finds the
// person again and shows its own plan card.
export function followUpFor(skip: PlanSkip): string | null {
  if (skip.budgetLimit || skip.outcomeUnknown || skip.note === 'An earlier send to this person is still being checked.') return null;
  if (!skip.kind || !skip.target || !KIND_WORDS[skip.kind]) return null;
  const who = skip.name ? `${skip.name} (${skip.target})` : skip.target;
  if (skip.kind === "linkedin.connect") return `Invite ${who} without a note.`;
  if (!skip.text) return null;
  return clipText(`Send this ${KIND_WORDS[skip.kind]} to ${who}, exactly as written: ${skip.text}`, FOLLOW_UP_MAX);
}

// Budget refusals are a result, not a stack of questions that create new jobs.
export function budgetResultLine(report: EndReport, limited: number): string {
  const connected = report.skipped.filter(s => /^Already connected;/.test(s.note)).length;
  const pending = report.skipped.filter(s => /^Invitation pending;/.test(s.note)).length;
  const other = Math.max(0, report.skipped.length - limited - connected - pending);
  return [`${report.done.length} completed.`, connected ? `${connected} already connected.` : '', pending ? `${pending} pending.` : '',
    `${limited} not contacted: the sending limit.`, other ? `${other} others skipped.` : '',
    report.unknown.length ? `${report.unknown.length} outcome${report.unknown.length === 1 ? '' : 's'} unknown; check the site before asking again.` : ''].filter(Boolean).join(' ');
}

export const newReportId = () => `rep_${randomBytes(12).toString("hex")}`;

// The end report: what was done (receipts), skipped and why, still unknown (lane recheck settles those), and the
// questions, each answer a one-tap follow-up job. Built from the broker's receipts and the run's own records only.
// Review F3/F5: only this run's receipts (its own ids, or its plan's lines) count; a line is settled only by a receipt of
// this very plan; a line the broker marks spent with no receipt is unknown (it may have left), and when the receipts
// could not be read (`known` false) a line is never called not sent.
// proof lane: `proofOf` gives the proof kept for an attempt (its id), so a done line can show it.
export function buildEndReport(o: { reportId: string; runId: string; jobId: string; plan: Plan | null; state: PlanState; receipts: Receipt[]; unsettled?: readonly { kind: string; target: string }[]; runReceiptIds?: string[]; known?: boolean; proofOf?: (attemptId: string) => string | undefined; canonicalize?: (target: string) => string }): EndReport {
  const names = new Map<string, string>();
  for (const l of o.plan?.lines ?? o.state.lines) names.set(l.canonicalTarget, l.name);
  const planId = o.plan?.planId ?? o.state.planId;
  const ours = (r: Receipt) => r.jobId === o.jobId && ((planId !== undefined && r.plan?.planId === planId) || (o.runReceiptIds ?? []).includes(r.id));
  const lineOf = (r: Receipt) => (planId !== undefined && r.plan?.planId === planId ? r.plan.lineId : undefined);
  const known = o.known !== false;
  // The latest settlement of each attempt: a customer's or a recheck's answer supersedes the verifier's unknown.
  const latest = new Map<string, Receipt>();
  for (const r of o.receipts.filter(ours)) {
    const was = latest.get(r.attemptId);
    if (!was || r.at >= was.at) latest.set(r.attemptId, r);
  }
  // A refusal can be held by an older job. Those receipts do not count as this
  // run's outcomes, but they must still suppress a new invitation suggestion.
  const allSettlements = new Map<string, Receipt>();
  for (const receipt of o.receipts) {
    const key = receipt.jobId + ' ' + receipt.attemptId;
    const previous = allSettlements.get(key);
    if (!previous || receipt.at >= previous.at) allSettlements.set(key, receipt);
  }
  const done: EndReport["done"] = [];
  const unknown: EndReport["unknown"] = [];
  const skipped: EndReport["skipped"] = [];
  const settledLines = new Set<string>();
  for (const r of latest.values()) {
    const name = names.get(r.target);
    const lineId = lineOf(r);
    if (lineId) settledLines.add(lineId);
    const base = { kind: r.kind, target: r.target, ...(name ? { name } : {}), ...(lineId ? { lineId } : {}) };
    if (r.state === "done") {
      const proofId = o.proofOf?.(r.attemptId);
      if (o.proofOf && !proofId && r.settledBy !== "customer" && !(r.kind === "phone.call" && r.evidence.length > 0)) unknown.push({ attemptId: r.attemptId, ...base });
      else done.push({ receiptId: r.id, ...base, ...(proofId ? { proofId } : {}) });
    }
    else if (r.state === "unknown") unknown.push({ attemptId: r.attemptId, ...base });
    else skipped.push({ ...base, why: "not_done", note: "Tallis checked: it was not sent." });
  }
  const reportTarget = (target: string): string => { try { return o.canonicalize?.(target) ?? target; } catch { return target; } };
  const questions: ReportQuestion[] = [];
  const suggestions: { skip: PlanSkip; row: EndReport['skipped'][number]; question: Omit<ReportQuestion, 'questionId'> }[] = [];
  const skippedLines = new Set<string>();
  const skippedTargets = new Set<string>();
  const unticked = (lineId: string | undefined) => !!lineId && o.plan?.state === "approved" && !o.plan.kept?.includes(lineId);
  for (const s of o.state.skips) {
    if (!s.lineId && s.target && [...latest.values()].some(r => reportTarget(r.target) === reportTarget(s.target!) && (!s.kind || r.kind === s.kind))) continue;
    if (s.lineId && (settledLines.has(s.lineId) || skippedLines.has(s.lineId) || unticked(s.lineId))) continue;
    if (!s.lineId && s.kind && s.target) {
      const key = `${s.kind} ${s.target}`;
      if (skippedTargets.has(key)) continue;
      skippedTargets.add(key);
    }
    // A spent or crash-held line cannot become a retry just because a refusal
    // note also exists. Let the plan ledger classify it below.
    if (s.lineId && (o.plan?.used?.[s.lineId] !== undefined || o.state.crashed?.includes(s.lineId))) continue;
    if (s.lineId) skippedLines.add(s.lineId);
    const row: EndReport['skipped'][number] = { ...(s.kind ? { kind: s.kind } : {}), ...(s.target ? { target: s.target } : {}), ...(s.name ? { name: s.name } : {}), ...(s.lineId ? { lineId: s.lineId } : {}), why: s.why, note: clipText(plain(s.note), NOTE_MAX) || "Skipped." };
    skipped.push(row);
    const unsettled = s.target && o.unsettled?.some(claim => reportTarget(claim.target) === reportTarget(s.target!)
      && (claim.kind === s.kind || s.kind === 'linkedin.connect' && claim.kind === 'linkedin.connect_note'));
    const held = unsettled || s.kind === 'linkedin.connect' && s.target && [...allSettlements.values()].some(receipt => (receipt.state === 'unknown' || receipt.state === 'done')
      && (receipt.kind === 'linkedin.connect' || receipt.kind === 'linkedin.connect_note') && reportTarget(receipt.target) === reportTarget(s.target!));
    const followUp = known && !held && (s.why === "not_in_plan" || s.why === "refused") ? followUpFor(s) : null;
    if (followUp) {
      const who = s.name ?? s.target ?? "this person";
      suggestions.push({ skip: s, row, question: { text: clipText(s.why === "not_in_plan" ? `Not in your plan: a ${KIND_WORDS[s.kind!] ?? "send"} to ${who}. Approve it?` : `Not sent: a ${KIND_WORDS[s.kind!] ?? "send"} to ${who}. Try it in a new plan?`, QUESTION_MAX),
        options: [{ optionId: "o1", label: "Show me a plan for it", followUp }] } });
    }
  }
  if (o.plan?.state === "approved") {
    for (const l of o.plan.lines) {
      if (settledLines.has(l.lineId) || skippedLines.has(l.lineId)) continue;
      const base = { kind: l.kind, target: l.canonicalTarget, name: l.name, lineId: l.lineId };
      const spentBy = o.plan.used?.[l.lineId];
      if (!o.plan.kept?.includes(l.lineId)) skipped.push({ ...base, why: "unticked", note: "You unticked it." });
      else if (spentBy !== undefined) unknown.push({ attemptId: spentBy ? `a-${spentBy}` : "a-unknown", ...base });
      // act-connect (LI8): cut off by a browser crash before the broker spent it: nothing could leave (the gate lets an
      // action's request out only under a claim).
      else if (known && o.state.crashed?.includes(l.lineId)) skipped.push({ ...base, why: "other", note: "Not sent: the browser stopped before it went out. It is never sent again by this job." });
      else if (!known)skipped.push({ ...base, why: "other", note: "Tallis could not read what happened to this one just now. It is never sent again by this job." });
      else skipped.push({ ...base, why: "other", note: "Not sent: the job ended before this line." });
    }
  }
  // Keep an exact, bounded group of untouched blank invitations together. This
  // is a new ordinary send request, never an approval or a policy change.
  const eligible = suggestions.flatMap(entry => {
    const line = o.plan?.state === 'approved' && o.plan.jobId === o.jobId && o.plan.planId === o.state.planId && entry.skip.lineId && o.plan.kept?.includes(entry.skip.lineId)
      ? o.plan.lines.find(line => line.lineId === entry.skip.lineId) : undefined;
    return line?.kind === 'linkedin.connect' && entry.skip.kind === line.kind && !line.text
      && entry.skip.target && reportTarget(entry.skip.target) === reportTarget(line.canonicalTarget)
      && !o.plan?.used?.[line.lineId] && !o.state.crashed?.includes(line.lineId)
      && !done.some(row => row.kind === line.kind && reportTarget(row.target) === reportTarget(line.canonicalTarget))
      && !unknown.some(row => row.kind === line.kind && row.target && reportTarget(row.target) === reportTarget(line.canonicalTarget))
      ? [{ ...entry, line }] : [];
  });
  const groupedText = 'Invite these people without a note:\n' + eligible.map(({ line }) => `- ${JSON.stringify(plain(line.name))} (${line.canonicalTarget})`).join('\n');
  const grouped = eligible.length > 1 && groupedText.length <= FOLLOW_UP_MAX;
  let offeredGroup = false;
  for (const entry of suggestions) {
    if (questions.length >= REPORT_QUESTIONS_MAX) break;
    if (grouped && eligible.some(item => item.skip === entry.skip)) {
      if (/Ask me to line it up again\./.test(entry.row.note)) entry.row.note = 'Not sent. Try again below.';
      if (offeredGroup) continue;
      offeredGroup = true;
      questions.push({ questionId: `q${questions.length + 1}`, text: `${eligible.length} invitations were not sent. Try again?`,
        options: [{ optionId: 'o1', label: `Try sending ${eligible.length} invitations`, followUp: groupedText }] });
    } else questions.push({ questionId: `q${questions.length + 1}`, ...entry.question });
  }
  for (const q of o.state.questions) {
    if (questions.length >= REPORT_QUESTIONS_MAX) break;
    questions.push({ ...q, questionId: `q${questions.length + 1}` });
  }
  return { reportId: o.reportId, runId: o.runId, jobId: o.jobId, done, skipped, unknown, questions };
}

// A paused approved plan expires without another model turn. Keep attempted but unconfirmed lines separate.
export function expiredPlanSummary(report: EndReport, known: boolean): string {
  if (!known) return "Your approved plan expired. Some results could not be checked. Check the results before asking again.";
  const name = (line: { name?: string; target?: string }) => line.name ?? line.target ?? "one line";
  const unsent = report.skipped.filter((line) => line.lineId && line.why !== "unticked").map(name);
  const unknown = report.unknown.map(name);
  return ["Your approved plan expired.", unsent.length ? `Not sent: ${unsent.join(", ")}.` : "",
    unknown.length ? `Outcome unknown: ${unknown.join(", ")}. Check the site before asking again.` : "Ask again for any unsent lines."].filter(Boolean).join(" ");
}
