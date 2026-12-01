// Lane recheck (2026-10-11): Tallis looks again before it asks "was it sent?". After an unknown linkedin.message or
// linkedin.connect, the cell reads the thread or the profile again, read only, in a fresh tab: about 2 minutes later,
// and once more at least 10 minutes after that when the first look did not find it. The plan for those looks is held
// on disk with the attempt (rechecks/<attemptId>.json under the tenant's state root), written before the unknown is
// recorded, so a restart keeps it. This module decides; the cell schedules; the broker settles (settleByRecheck) and
// checks the same rules again.
//
//   shows   the exact text counted once more than before the click (message), or Pending/Connected (connect)  -> done
//   absent  the same count as before (message), or Connect (connect), in two looks 10+ minutes apart          -> not_done
//   other   anything else (a capped read, another person, a warning or sign-in page, the count up by 2, a read
//           error, the page trying the action during the look): it stays unknown and the customer decides
import type { EvidenceRef, ExecutionAttempt, FullSnapshot, OutwardKind } from "@tallis/contracts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { composerHashInput, type StoredReading } from "./snapshot.ts";
import { composeTarget, sameName } from "./site.ts";
import { sha256, writeFileDurable } from "./util.ts";

export const RECHECK_DIR = "rechecks";
export const RECHECK_KINDS: readonly OutwardKind[] = ["linkedin.message", "linkedin.connect", "linkedin.connect_note"];
export const FIRST_LOOK_MS = 2 * 60_000;       // about 2 minutes after the unknown
export const SECOND_LOOK_MS = 10 * 60_000;     // at least 10 minutes after the first look

export type RecheckResult = "shows" | "absent" | "other";
export interface RecheckLook { at: string; result: RecheckResult; why: string; evidence?: EvidenceRef }
export interface RecheckPlan {
  v: 1;
  attemptId: string;
  proposalId: string;
  kind: OutwardKind;
  canonicalTarget: string;
  textSha256?: string;
  runId: string;
  runDir: string;
  jobId: string;
  modelId: string;
  url: string;                        // the page to read again: the thread or compose page the click ran on, or the profile
  before: { count?: number; name?: string; composeId?: string; threadPath?: string };
  unknownAt: string;
  dueAt: string;                      // the next look
  // waiting: a look is due; settled: the broker settled it (by this recheck, or the customer did); customer: it stays
  // unknown for the customer (why says what Tallis saw).
  state: "waiting" | "settled" | "customer";
  looks: RecheckLook[];
  why?: string;
}

const planPath = (stateRoot: string, attemptId: string) => join(stateRoot, RECHECK_DIR, `${attemptId}.json`);
const ATTEMPT_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function writeRecheckPlan(stateRoot: string, plan: RecheckPlan): void {
  if (!ATTEMPT_ID.test(plan.attemptId)) throw new Error("not an attempt id");
  writeFileDurable(planPath(stateRoot, plan.attemptId), JSON.stringify(plan));
}
export function readRecheckPlan(stateRoot: string, attemptId: string): RecheckPlan | null {
  if (!ATTEMPT_ID.test(attemptId)) return null;
  try { return JSON.parse(readFileSync(planPath(stateRoot, attemptId), "utf8")) as RecheckPlan; } catch { return null; }
}
export function readRecheckPlans(stateRoot: string): RecheckPlan[] {
  const dir = join(stateRoot, RECHECK_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readRecheckPlan(stateRoot, f.slice(0, -5))).filter((p): p is RecheckPlan => p?.v === 1);
}

// The messages the customer wrote with exactly the claimed text (the verifier's count).
export function sentCount(r: StoredReading | null, textSha256: string | undefined): number {
  if (!r || !textSha256) return -1;
  return (r.messages ?? []).filter((m) => !m.incoming && sha256(composerHashInput(m.text)) === textSha256).length;
}

const threadPath = (href: string): string | undefined => {
  try { return new URL(href).pathname.match(/^\/messaging\/thread\/([^/]+)\/?$/)?.[0]; } catch { return undefined; }
};

// A plan for an unknown outcome, or why there is none (then the customer decides, as before). Only when the page before
// the click was read in full and showed the target, so a later look can be compared with it, and never after a site
// warning (Jev which_unknowns all_readable 0.88).
export function recheckPlanFor(o: {
  attempt: ExecutionAttempt; before: FullSnapshot; beforeStored: StoredReading | null; after?: FullSnapshot;
  runId: string; runDir: string; jobId: string; modelId: string; now?: Date;
}): RecheckPlan | { none: string } {
  const { attempt, before } = o;
  if (!RECHECK_KINDS.includes(attempt.kind)) return { none: `${attempt.kind} has no reader` };
  if (o.after?.safety.warning) return { none: `a ${o.after.safety.pageKind} page after the click` };
  if (!o.beforeStored || o.beforeStored.capped) return { none: "the page before the click was not read in full" };
  if (before.safety.warning || before.safety.primaryIdentity?.canonicalUrl !== attempt.canonicalTarget) return { none: "the page before the click did not show the target" };
  const now = o.now ?? new Date();
  const base = {
    v: 1 as const, attemptId: attempt.id, proposalId: attempt.proposalId, kind: attempt.kind, canonicalTarget: attempt.canonicalTarget,
    runId: o.runId, runDir: o.runDir, jobId: o.jobId, modelId: o.modelId, unknownAt: now.toISOString(),
    dueAt: new Date(now.getTime() + FIRST_LOOK_MS).toISOString(), state: "waiting" as const, looks: [],
  };
  if (attempt.kind === "linkedin.message") {
    const count = sentCount(o.beforeStored, attempt.textSha256);
    if (count < 0 || before.safety.pageKind !== "messaging") return { none: "the thread before the click could not be counted" };
    const compose = composeTarget(before.url);
    const thread = threadPath(before.url);
    if (!compose && !thread) return { none: "the page before the click is neither the person's thread nor their compose page" };
    return { ...base, textSha256: attempt.textSha256, url: compose ? compose.url : before.url,
      before: { count, ...(compose ? { composeId: compose.id } : { threadPath: thread }) } };
  }
  if (before.safety.pageKind !== "profile" || before.safety.connectionState !== "none") return { none: `the profile before the click showed ${before.safety.connectionState ?? "no connection state"}` };
  return { ...base, url: attempt.canonicalTarget, before: { name: before.safety.primaryIdentity!.name } };
}

// One look's facts (the broker's closed set, as the verifiers give them) and its result.
function factUrl(u: string | undefined): string | undefined {
  if (!u) return undefined;
  try { const x = new URL(u); return x.protocol === "https:" && x.href === u && !/\s/.test(u) ? u : undefined; } catch { return undefined; }
}
function evidenceOf(s: FullSnapshot, facts: Record<string, string | boolean | undefined>): EvidenceRef {
  const f = Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined)) as Record<string, string | boolean>;
  return { id: `ev_${s.snapshotId.replace(/[^A-Za-z0-9]/g, "").slice(-24)}r`, kind: "snapshot", artifact: s.artifact, facts: f, capturedAt: s.capturedAt };
}

export interface RecheckRead { snapshot?: FullSnapshot; stored?: StoredReading | null; error?: string; blocked: { method: string; url: string; lateSend?: boolean }[] }

export function judge(plan: RecheckPlan, read: RecheckRead, at = new Date()): RecheckLook {
  const look = (result: RecheckResult, why: string, evidence?: EvidenceRef): RecheckLook => ({ at: at.toISOString(), result, why, ...(evidence ? { evidence } : {}) });
  if (read.blocked.some((b) => b.lateSend)) return look("other", "the page tried the action again while Tallis looked");
  if (read.error || !read.snapshot) return look("other", `the page could not be read: ${(read.error ?? "no page").slice(0, 160)}`);
  const s = read.snapshot;
  const a = s.safety;
  const stored = read.stored ?? null;
  if (a.warning) return look("other", `a ${a.pageKind} page`);
  if (!stored) return look("other", "the full read is missing");
  if (stored.capped) return look("other", "the read was incomplete (capped)");
  if (plan.kind === "linkedin.message") {
    if (a.pageKind !== "messaging" || a.primaryIdentity?.canonicalUrl !== plan.canonicalTarget) return look("other", "the page is not the thread with this person");
    const same = plan.before.composeId ? composeTarget(s.url)?.id === plan.before.composeId : threadPath(s.url) === plan.before.threadPath;
    if (!same) return look("other", "the page is not the conversation the message was sent in");
    const n = sentCount(stored, plan.textSha256);
    const was = plan.before.count ?? -1;
    const ev = evidenceOf(s, { canonicalUrl: factUrl(a.canonicalUrl), pageKind: a.pageKind, recipientCanonicalUrl: factUrl(a.primaryIdentity?.canonicalUrl),
      renderedTextSha256: plan.textSha256, textMatches: n === was + 1, safetySha256: a.sha256 });
    if (n === was + 1) return look("shows", "the thread shows the message", ev);
    if (n === was) return look("absent", "the thread does not show the message", ev);
    return look("other", `the exact text appears ${n} times now and ${was} before the click`);
  }
  if (a.pageKind !== "profile" || a.primaryIdentity?.canonicalUrl !== plan.canonicalTarget) return look("other", "the page is not this person's profile");
  if (!plan.before.name || !sameName(plan.before.name, a.primaryIdentity.name)) return look("other", "the profile is not the person the invitation was for");
  const state = a.connectionState;
  const ev = evidenceOf(s, { canonicalUrl: factUrl(a.primaryIdentity.canonicalUrl), pageKind: a.pageKind, connectionState: state ?? "unknown", safetySha256: a.sha256 });
  if (state === "pending" || state === "connected") return look("shows", `the profile shows ${state === "pending" ? "Pending" : "Connected"}`, ev);
  if (state === "none") return look("absent", "the profile still shows Connect", ev);
  return look("other", `the profile's connection state is ${state ?? "missing"}`);
}

// What to do after a look: settle (done on one look that shows it; not_done on two absent looks 10+ minutes apart), look
// again later, or leave it to the customer.
export type RecheckStep =
  | { settle: "done" | "not_done"; evidence: EvidenceRef[]; verifier: string }
  | { again: string }
  | { customer: string };
export const recheckVerifier = (kind: OutwardKind) => kind === "linkedin.message" ? "linkedin.message.recheck@1" : "linkedin.connect.recheck@1";
export function nextStep(plan: RecheckPlan, look: RecheckLook, gapMs = SECOND_LOOK_MS): RecheckStep {
  if (look.result === "other") return { customer: look.why };
  if (look.result === "shows") return { settle: "done", evidence: [look.evidence!], verifier: recheckVerifier(plan.kind) };
  const first = plan.looks.find((l) => l.result === "absent" && l.evidence);
  if (first && Date.parse(look.at) - Date.parse(first.at) >= gapMs) {
    return { settle: "not_done", evidence: [first.evidence!, look.evidence!], verifier: recheckVerifier(plan.kind) };
  }
  return { again: new Date(Date.parse(look.at) + gapMs).toISOString() };
}
