// Plans (decision 46, lane one-tap-job): one card per run lists every outward action; one tap approves them all.
// The pure parts: the shape a plan must have, its hash, and whether one proposed action is one of its lines.
import type { Job, OutwardActionInput, Plan, PlanKind, PlanLine, PlanProposal } from "@tallis/contracts";
import { PLAN_LINE_ID } from "./store.ts";
import { BrokerInputError, canonicalJson, RECORD_ID, sha256 } from "./util.ts";

export const PLAN_KINDS: readonly PlanKind[] = ["linkedin.connect", "linkedin.connect_note", "linkedin.message"];
export const PLAN_MAX_LINES = 20;
export const PLAN_TTL_MS = 24 * 3600_000;                       // asking: 24 h; approved: 24 h after the tap at most
const TEXT_MAX: Record<PlanKind, number> = { "linkedin.connect": 0, "linkedin.connect_note": 300, "linkedin.message": 1000 };

// The one normalisation of a sent text the broker uses (the composer trims each line's end and the edges).
export function messageTextNorm(value: string): string {
  return value.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n").trim();
}
export const planTextSha256 = (text: string): string => sha256(messageTextNorm(text));
const squash = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim();

// Only the contract's fields pass, each checked; the text hash is the broker's own, never the caller's word.
export function cleanPlanProposal(input: PlanProposal): PlanProposal {
  if (!input || typeof input !== "object") throw new BrokerInputError("the plan is not valid");
  if (typeof input.jobId !== "string" || !RECORD_ID.test(input.jobId)) throw new BrokerInputError("the plan's job id is not valid");
  if (typeof input.runId !== "string" || !RECORD_ID.test(input.runId)) throw new BrokerInputError("the plan's run id is not valid");
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > PLAN_MAX_LINES) {
    throw new BrokerInputError(`a plan has 1 to ${PLAN_MAX_LINES} lines`);
  }
  const ids = new Set<string>();
  const actions = new Set<string>();
  const lines = input.lines.map((raw): PlanLine => {
    const l = raw as Partial<PlanLine> | null;
    if (!l || typeof l !== "object") throw new BrokerInputError("a plan line is not valid");
    if (typeof l.lineId !== "string" || !PLAN_LINE_ID.test(l.lineId) || ids.has(l.lineId)) throw new BrokerInputError("a plan line id is not valid or is used twice");
    ids.add(l.lineId);
    if (!PLAN_KINDS.includes(l.kind as PlanKind)) throw new BrokerInputError("a plan line's kind is not one a plan can hold");
    const kind = l.kind as PlanKind;
    const target = cleanTarget(l.canonicalTarget);
    if (actions.has(`${kind} ${target}`)) throw new BrokerInputError("a plan has the same action for the same person twice");
    actions.add(`${kind} ${target}`);
    const name = typeof l.name === "string" ? squash(l.name) : "";
    if (!name || name.length > 200) throw new BrokerInputError("a plan line needs the person's name as the page shows it");
    if (l.headline !== undefined && (typeof l.headline !== "string" || l.headline.length > 200)) throw new BrokerInputError("a plan line's headline is not valid");
    const headline = typeof l.headline === "string" ? squash(l.headline) : "";
    const max = TEXT_MAX[kind];
    let text: string | undefined;
    if (max === 0) {
      if (l.text !== undefined || l.textSha256 !== undefined) throw new BrokerInputError(`${kind} has no text`);
    } else {
      if (typeof l.text !== "string" || !messageTextNorm(l.text) || l.text.length > max) throw new BrokerInputError(`${kind} needs its exact text, 1 to ${max} characters`);
      text = l.text;
      if (l.textSha256 !== undefined && l.textSha256 !== planTextSha256(text)) throw new BrokerInputError("a plan line's text hash does not match its text");
    }
    return {
      lineId: l.lineId, kind, canonicalTarget: target, name, ...(headline ? { headline } : {}),
      ...(text !== undefined ? { text, textSha256: planTextSha256(text) } : {}),
    };
  });
  return { jobId: input.jobId, runId: input.runId, lines };
}

function cleanTarget(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 500) throw new BrokerInputError("a plan line needs the person's profile address");
  let url: URL;
  try { url = new URL(value); } catch { throw new BrokerInputError("a plan line's profile address is not valid"); }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.href !== value) {
    throw new BrokerInputError("a plan line's profile address must be its canonical http(s) form");
  }
  return value;
}

// What a plan card binds: the plan's identity and every line as shown.
export function planSha256(plan: Pick<Plan, "planId" | "jobId" | "runId" | "lines">): string {
  return sha256(canonicalJson({ planId: plan.planId, jobId: plan.jobId, runId: plan.runId, lines: plan.lines }));
}

// A plan is for a job that sends to people: never one bound to a site or to a contact card's exact message.
export function planFitsJob(job: Job): string | null {
  if (job.targets.some((t) => t.kind === "site")) return "A job on a site takes no plan; each change there asks.";
  if (job.exactMessage) return "This job already has the customer's one approved message.";
  return null;
}

// The kept, unspent line this action is, on all four fields: kind, exact canonical target, text hash and the page's
// name for the person. The proof must be an exact_url match of a profile_url target with that same address.
export function matchPlanLine(plan: Plan, action: OutwardActionInput, spent: (lineId: string) => boolean): PlanLine | null {
  const proof = action.targetProof;
  if (proof?.match !== "exact_url" || proof.intent?.kind !== "profile_url") return null;
  const name = squash(proof.observed?.name);
  if (!name) return null;
  const textHash = typeof action.text === "string" ? planTextSha256(action.text) : undefined;
  for (const line of plan.lines) {
    if (!plan.kept?.includes(line.lineId) || spent(line.lineId)) continue;
    if (line.kind !== action.kind || line.canonicalTarget !== action.canonicalUrl) continue;
    if (proof.intent.canonicalUrl !== line.canonicalTarget || proof.observed.canonicalUrl !== line.canonicalTarget) continue;
    if (line.textSha256 !== textHash) continue;
    if (squash(line.name) !== name) continue;
    return line;
  }
  return null;
}
