// One call, end to end (lane phone-calls, build steps 2-7): prove the number, check the hours, build the brief,
// propose (one card, always), wait for the customer, claim ("attempting" is on disk before the dial), place it once,
// follow it live, verify it (phone.call@1) and record the receipt. Never redialed: an error after the claim leaves
// the attempt to the broker (unknown on restart); a not-done call may be proposed again only on a new card.
import type { CallBrief, Decision, ExecutionAttempt, OutwardActionInput, Receipt, Revalidation } from "@tallis/contracts";
import { briefText, sha256, validTimeZoneName, verifyCall } from "@tallis/broker";
import { AdapterRefusal, type CallEvent, type CallReport, type PhoneAdapter } from "./adapter.ts";
import { checkHours, openAt, whenWords, type OpenRange } from "./hours.ts";
import { e164Of, provePhone, type ReadPage } from "./number.ts";

// What the model gives the tool (packages/agent validates the JSON shape first).
export interface CallArgs {
  businessName: string;
  number: string;                  // as on the page, in full international form (+ and the country code)
  sourceUrl: string;               // the business's own page or listing where Tallis read it
  purpose: "booking" | "appointment" | "question";
  goal: string;
  day: string; from: string; to: string;
  party?: number;
  shareContact?: { phone?: boolean; email?: boolean };
  moneyLimit?: { amount: number; currency: string };
  never?: string[];
  language: string;
  hours?: OpenRange[];             // the opening hours shown on the same page, if it shows them
  name?: string;                   // the customer's name as they gave it, when the cell has none (the card shows it)
  timeZone?: string;               // the business's time zone (IANA), for its hours and the quiet hours; else the customer's
}

// The broker as a call needs it (the agent's capability object, AgentBroker).
export interface CallBroker {
  propose(input: OutwardActionInput): Promise<Decision>;
  awaitDecision(proposalId: string): Promise<"approved" | "rejected" | "expired">;
  claim(proposalId: string, fresh: Revalidation): Promise<{ ok: true; attempt: ExecutionAttempt } | { ok: false; reason: string }>;
  record(attemptId: string, outcome: Awaited<ReturnType<typeof verifyCall>>): Promise<Receipt>;
}

// Proposing needs the run (its pages, its job) and the broker; placing needs only the broker, the adapter and the
// tenant's transcript folder, so the cell places an approved call after the run has ended (Jev 1.0: the cell path).
export interface ProposeDeps {
  broker: Pick<CallBroker, "propose">;
  jobId: string;
  runId: string;
  modelId: string;
  now: () => number;
  pages: () => ReadPage[];                                          // the pages this run read (newest last)
  customer: { name?: string; phone?: string; email?: string; timeZone: string };
  callingCodes: readonly string[];                                  // the country calling codes this cell may call (launch scope)
}
export interface PlaceDeps {
  broker: Pick<CallBroker, "claim" | "record">;
  adapter: PhoneAdapter;
  now: () => number;
  onEvent?: (callId: string, event: CallEvent, attemptId: string) => void;
  // The transcript stays in the tenant (the job's data, deleted with it): saved before the receipt, by its hash.
  saveTranscript: (attemptId: string, report: CallReport) => Promise<{ id: string; path: string; sha256: string; bytes: number }>;
}
export interface CallDeps extends ProposeDeps, PlaceDeps {
  broker: CallBroker;
  // The card is shown (the cell's approval_needed); called before waiting for the answer.
  onCard?: (pending: { input: OutwardActionInput; decision: Decision; brief: CallBrief }) => Promise<void>;
}
// hours: the opening ranges proven on the page (or none): kept with the card and checked again just before the dial.
export type ProposedCall =
  | { stage: "card"; input: OutwardActionInput; decision: Decision; brief: CallBrief; hours?: OpenRange[] }
  | { stage: "refused"; line: string; code?: string };

export type CallOutcome =
  | { stage: "refused"; line: string; code?: string }
  | { stage: "not_approved"; line: string; answer: "rejected" | "expired" }
  | { stage: "called"; line: string; receipt: Receipt; report: CallReport };

const SALES = /\b(?:vend|sell|offer|promot|survey|encuesta|oferta|publicidad|marketing|advert|campaign)/i;

export function buildBrief(args: CallArgs, customer: ProposeDeps["customer"]): CallBrief | string {
  if (!["booking", "appointment", "question"].includes(args.purpose)) return "Tallis calls only for the customer's own booking, appointment or question.";
  if (SALES.test(args.goal)) return "Tallis never calls to sell, survey or promote: only for the customer's own booking, appointment or question.";
  if (!args.language) return "say the business's language";
  if (args.timeZone !== undefined && !validTimeZoneName(args.timeZone)) return "the business's time zone must be an IANA name (Area/City)";
  const name = (customer.name ?? args.name ?? "").trim();
  if (!name) return "the customer's name is not known, so the call cannot say on whose behalf it is. Ask them for it";
  const contact = {
    ...(args.shareContact?.phone && customer.phone ? { phone: customer.phone } : {}),
    ...(args.shareContact?.email && customer.email ? { email: customer.email } : {}),
  };
  return {
    goal: args.goal, window: { day: args.day, from: args.from, to: args.to, timeZone: args.timeZone ?? customer.timeZone },
    ...(args.party !== undefined ? { party: args.party } : {}), name,
    ...(Object.keys(contact).length ? { contact } : {}), ...(args.moneyLimit ? { moneyLimit: args.moneyLimit } : {}),
    never: args.never ?? [], language: args.language,
  };
}

// The whole call in one process (tests, and any host that waits for the answer itself).
export async function callBusiness(args: CallArgs, deps: CallDeps): Promise<CallOutcome> {
  const p = await proposeCall(args, deps);
  if (p.stage === "refused") return p;
  await deps.onCard?.({ input: p.input, decision: p.decision, brief: p.brief });
  const answer = await deps.broker.awaitDecision(p.decision.id);
  if (answer !== "approved") return { stage: "not_approved", answer, line: answer === "rejected" ? "The customer said no to this call. Nothing was dialed." : "The card expired. Nothing was dialed." };
  return placeAfterApproval(p.input, p.decision, p.brief, deps, p.hours);
}

// 2-3. Prove the number, check the hours, build the brief, propose: a card, or a refusal before any card.
export async function proposeCall(args: CallArgs, deps: ProposeDeps): Promise<ProposedCall> {
  const refuse = (line: string, code?: string): ProposedCall => ({ stage: "refused", line, ...(code ? { code } : {}) });
  // 2. Target proof: the number on the business's own page, read in this run.
  const e164 = e164Of(String(args.number ?? ""));
  if (!e164) return refuse("refused: give the number in full international form, with + and the country code, as the business's page shows it.", "bad_arguments");
  // The page by its address, as the model names it (a #fragment never makes another page).
  const key = (u: string) => { try { const x = new URL(u.trim()); x.hash = ""; return x.toString(); } catch { return u.trim(); } };
  const page = [...deps.pages()].reverse().find((p) => key(p.url) === key(String(args.sourceUrl ?? "")));
  const proved = provePhone({ jobId: deps.jobId, page, e164, businessName: String(args.businessName ?? ""), callingCodes: deps.callingCodes });
  if (!proved.ok) return refuse(`refused (only businesses): ${proved.why}.`, "target_unproven");
  const brief0 = buildBrief(args, deps.customer);
  if (typeof brief0 === "string") return refuse(`refused: ${brief0}`, "not_allowed");
  let text: string;
  let brief: CallBrief;
  try { text = briefText(brief0); brief = JSON.parse(text) as CallBrief; } catch (e) { return refuse(`refused: ${(e as Error).message}.`, "bad_arguments"); }
  // Opening hours from the same page (when it shows them), and never 21:00-08:00 there.
  if (args.hours?.length) {
    const bad = checkHours(args.hours, page!.text);
    if (bad) return refuse(`refused: ${bad}. Give only the hours the page shows, or none.`, "bad_arguments");
  }
  const open = openAt(args.hours, deps.now(), brief.window.timeZone);
  if (!open.open) {
    const next = open.nextMs === null ? "no open time this week" : `next open: ${whenWords(open.nextMs, brief.window.timeZone)} (their time)`;
    return refuse(`refused (closed): the business is closed now; ${next}. Tell the customer; a call then needs a new card.`, "closed");
  }
  // 3. The card: always asked (decision 48); the approval binds the number and the brief.
  const input: OutwardActionInput = {
    kind: "phone.call", jobId: deps.jobId, runId: deps.runId, targetProof: proved.proof, ref: "number", elementFingerprint: proved.elementFingerprint,
    snapshotId: proved.snapshotId, generation: 0, canonicalUrl: `tel:${e164}`, text, textSha256: sha256(text),
    reason: brief.goal, modelId: deps.modelId,
  };
  const decision = await deps.broker.propose(input);
  if (decision.verdict === "refuse") return refuse(`refused (${decision.refusal?.code ?? "refused"}): ${decision.reason}`, decision.refusal?.code);
  // A call is never dialed without the customer's card (decision 48), whatever a decision says.
  if (decision.verdict !== "ask") return refuse("refused: a call always asks the customer first.", "kind_asks");
  return { stage: "card", input, decision, brief, ...(args.hours?.length ? { hours: args.hours } : {}) };
}

// 4-6. Claim, dial once, follow, verify, record. Exported for a run resumed after the customer's answer.
export async function placeAfterApproval(input: OutwardActionInput, decision: Decision, brief: CallBrief, deps: PlaceDeps, hours?: OpenRange[]): Promise<CallOutcome> {
  // A card answered late: the business may have closed meanwhile (the broker checks the quiet hours again too).
  const open = openAt(hours, deps.now(), brief.window.timeZone);
  if (!open.open) {
    const next = open.nextMs === null ? "no open time this week" : `next open: ${whenWords(open.nextMs, brief.window.timeZone)} (their time)`;
    return { stage: "refused", line: `not called (closed): the business is closed now; ${next}. Nothing was dialed; a call then needs a new card.`, code: "closed" };
  }
  const same: Revalidation = {
    snapshotId: input.snapshotId, generation: input.generation, canonicalUrl: input.canonicalUrl, elementFingerprint: input.elementFingerprint,
    targetProof: input.targetProof, textSha256: input.textSha256,
  };
  const claim = await deps.broker.claim(decision.id, same);
  if (!claim.ok) return { stage: "refused", line: `not called (${claim.reason}): the call was not claimed, so nothing was dialed.`, code: claim.reason };
  const attempt = claim.attempt;
  const target = { e164: input.canonicalUrl.slice(4), businessName: input.targetProof.observed.name };
  let callId: string;
  try {
    callId = await deps.adapter.place(attempt.id, target, brief);
  } catch (e) {
    // Whether the platform started the call is not known: unknown, never retried (trust rule).
    const report: CallReport = { callId: "none", endReason: "failed", durationS: 0, humanAnswered: false, requestSpoken: false, result: "needs_you", agreed: null, transcript: [] };
    const receipt = await recordReport(attempt, report, brief, input, deps, e instanceof AdapterRefusal && e.code === "already_placed" ? "already placed" : "the call could not be confirmed as placed");
    return { stage: "called", line: lineFor(receipt, report, brief), receipt, report };
  }
  for await (const event of deps.adapter.events(callId)) deps.onEvent?.(callId, event, attempt.id);
  const report = await deps.adapter.result(callId);
  const receipt = await recordReport(attempt, report, brief, input, deps);
  return { stage: "called", line: lineFor(receipt, report, brief), receipt, report };
}

async function recordReport(attempt: ExecutionAttempt, report: CallReport, brief: CallBrief, input: OutwardActionInput, deps: PlaceDeps, failed?: string): Promise<Receipt> {
  const artifact = await deps.saveTranscript(attempt.id, report);
  const sourceUrl = input.targetProof.intent.kind === "phone" ? input.targetProof.intent.sourceUrl : input.targetProof.observed.canonicalUrl;
  const outcome = verifyCall(report, brief, { id: `ev-${attempt.id}`, artifact, sourceUrl, capturedAt: new Date(deps.now()).toISOString() });
  if (failed && outcome.state !== "unknown") outcome.state = "unknown";
  if (failed) outcome.ambiguity = failed;
  return deps.broker.record(attempt.id, outcome);
}

// The line the model reads after the call: what happened, in plain words, and that nothing is redialed by itself.
export function lineFor(receipt: Receipt, report: CallReport, brief: CallBrief): string {
  const a = report.agreed;
  if (receipt.state === "done" && a) return `Call done (booked): ${brief.window.day} at ${a.time}${a.party ? ` for ${a.party}` : ""}, under ${brief.name}; read back on the call. Tell the customer.`;
  const why: Record<CallReport["result"], string> = {
    booked: "it says booked, but that could not be confirmed", not_available: "nothing was free inside the window", needs_you: "it needs the customer (something outside the card)",
    wants_person: "they wanted a person", later: "they asked to call back later", no_answer: "nobody answered", voicemail: "a voicemail answered; no message was left",
  };
  const reason = report.endReason === "do_not_call" ? "they asked not to be called again (that number is now never called)" : why[report.result];
  if (receipt.state === "unknown") return `Call outcome unknown: ${reason}; ${report.endReason === "dropped" ? "the line dropped after the request was made" : "the call and its result disagree"}. It is never redialed by itself; the customer says what happened.`;
  return `Call not done: ${reason}. Nothing was redialed; a new call needs a new card.`;
}
