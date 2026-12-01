import { validPurchaseEvidence, purchaseEvidenceFromReceipt, purchaseReceiptId } from "./purchase-receipt.ts";
// The broker (ADR 136): autonomous by default inside hard ceilings. One core per tenant, reached
// through two capability objects that share no methods [F17]:
//   AgentBroker          what the agent loop holds: propose, awaitDecision, claim, record, stop.
//   CustomerBrokerAdmin  the customer surface: jobs, answers, resolving attempts, clearing the stop.
// Both are built from a credential (SecretRef) whose secret must match the one provisioned for its
// tenant. The tenant id comes from that match, never from a caller field.
import { createAuthority, checkAuthority, answerAuthority, authorityReceipt, releaseAuthority, replySourceRequest, addressedReplyActor, type AuthorityStep as LedgerStep, type JobAuthority } from "./job-authority.ts";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentBroker, AuthorityStep, AuthorityCheck, AutonomyPolicy, ClaimResult, ConnectorRef, CustomerBrokerAdmin, Decision, EvidenceRef, ExecutionAttempt, Job, Outcome,
  OutwardActionInput, OutwardKind, Plan, PlanProposal, QualifiedModel, Receipt, RefusalCode, Revalidation, RiskCheck, RiskInput,
  RiskVerdict, SecretName, SecretRef, TargetIntent, UsageReservation, UsageSettlement, WebChange,
} from "@tallis/contracts";
import { actionTarget } from "./action-target.ts";
import { ACTION_HASH_VERSION, actionDifference, actionSha256, PREVIEW_ASK_REASON, type ActionIdentity, type UploadIdentity } from "./action-hash.ts";
import { durableWrite, ensureDirectory, readJson, readPrivate } from "./durable.ts";
import { assertOutcomeFacts } from "./facts.ts";
import { TenantLock } from "./lock.ts";
import { INVITATION_KINDS, INVITATIONS_PER_WEEK_CEILING, OUTWARD_KINDS, TEXT_KINDS, UPLOAD_FALLBACK_BUDGET, validatePolicy } from "./policy.ts";
import { JEV_RISK_VERSION, RISK_SCHEMA_VERSION } from "./risk/jev.ts";
import { isMetered, RISK_TIMEOUT_MS, type RiskUsage } from "./risk/types.ts";
import { attemptIdFor, PLAN_LINE_ID, proposalIdFor, TenantStore, type ProposalRecord, type SiteTargetSource, type PreviewMigrationReceipt, type InvitationMigration } from "./store.ts";
import { cleanPlanProposal, matchPlanLine, messageTextNorm, PLAN_MAX_LINES, PLAN_TTL_MS, planFitsJob, planSha256 } from "./plan.ts";
export { messageTextNorm };
// history lane: who may add a site target to a running job, and how many additions the log keeps.
const SITE_TARGET_SOURCES: readonly SiteTargetSource[] = ["tap", "paste", "standing", "read"];
const SITE_TARGET_LOG_MAX = 500;
// codex-gaps lane: the sites one job may open to read, one at a time (the runner holds the same cap per run).
const MAX_SITES_PER_JOB = 3;
// Email/browser sends keep their own card even when ordinary invitations do not.
// Reuse the existing recipient certificate, never a label, as the invitation exception.
const SEND_APPROVAL_REASON = "Approve this send before it leaves.";
function browserSendNeedsApproval(action: Pick<OutwardActionInput, "kind" | "web" | "targetProof" | "canonicalUrl">): boolean {
  if (action.kind !== "web.other" || !action.web || invitationEffect(action)) return false;
  return riskyWords({ control: action.web.control, fields: [] }).some(word => word === "send" || word === "publish")
    || /^reply$/i.test(action.web.control.name.trim()) && action.web.fields.some(field => /^(?:Reply|Message|Write a message)$/.test(field.label));
}

function invitationBudgetKind(action: Pick<OutwardActionInput, 'kind' | 'web' | 'targetProof' | 'canonicalUrl'>): OutwardKind | undefined {
  if (INVITATION_KINDS.includes(action.kind)) return action.kind;
  const effect = invitationEffect(action);
  return effect === 'contact' ? 'linkedin.connect' : effect === 'message' ? 'linkedin.connect_note' : undefined;
}
import { UsageLedger } from "./usage.ts";
import { onSite, registrableDomain, siteOf, type BrokerSite } from "./site.ts";
import { approvalCategory, hasSensitiveFields, riskyWords } from "./web-risk.ts";
import { otherPerson } from "./person-pause.ts";
import { cleanConnector, cleanConnectorAction, connectorServerOf, MCP_FALLBACK_BUDGET, MCP_PER_SERVER_PER_DAY } from "./connector.ts";
import { briefOf, E164, PHONE_FALLBACK_BUDGET, PHONE_VERIFIER, quietSeconds, telTarget } from "./phone.ts";
import { AUTHORITY_REFUSED, authorityAction, invitationEffect } from "./authority-action.ts";
import { grantRefusal, GRANT_REFUSED } from "./grant.ts";
import {
  SITE_STOP_CAUSES, SITE_STOP_LOG_MAX, siteKeyOf, siteStopReason, siteStopUntil, validTimeZone, type SiteStop, type SiteStopCause,
  type SiteStopEntry,
} from "./site-stop.ts";
import {
  assertRecordId, assertTenantId, BrokerInputError, canonicalJson, DAY_MS, iso, RECORD_ID, sameValue, sha256, TENANT_ID,
} from "./util.ts";

export interface LivePurchaseEvidence {
  source: "live";
  tenantId: string;
  canonicalUrl: string;
  snapshotId: string;
  formSha256: string;
  capturedAt: string;
  amount: number;
  currency: string;
  variant: string;
  available: boolean;
}

export interface BrokerHostOptions {
  // Host-owned transport aliases, fixed at customer registration; never inferred from page/model data.
  authorityAliases?: (url: string) => readonly string[];
  stateDir: string;                                             // TALLIS_STATE_DIR (absolute)
  now?: () => number;
  // The pinned model catalog lives in packages/agent. Unknown models are refused (fails closed).
  modelAutonomy?: (modelId: string) => QualifiedModel["autonomy"];
  // No risk service: ordinary actions retain deterministic authority; protected kinds still ask.
  riskFor?: (tenantId: string) => RiskCheck | null;
  expectedRiskVersion?: string;
  riskTimeoutMs?: number;
  riskEstimateUsd?: number;                                     // for a RiskCheck that does not report price
  runTtlSeconds?: number;                                       // an unclaimed "run" expires; default 300
  askTtlSeconds?: number;                                       // an unanswered "ask" expires; default 86,400
  approvedTtlSeconds?: number;                                  // claim window after approval; default 300
  lockWaitMs?: number;                                          // give up waiting for another process; default 60 s
  // any-site lane: a loopback site target is accepted only with fixtureSites (tests, the fixture cell); a site
  // target on one of siteProfiles (registrable domains with their own site profile, such as the cell's
  // allowed origins) is refused, since those keep their own kinds.
  fixtureSites?: boolean;
  siteProfiles?: string[];
  // site-guard lane: the customer's time zone (IANA); a site stop lasts until its next midnight. Absent or unknown
  // to Intl: 24 hours.
  siteStopTimeZone?: string;
  // lane recheck: shorter recheck waits for tests and the fixture cell only (taken only with fixtureSites).
  recheckTimings?: { firstMs: number; gapMs: number };
  // guest-job lane (decision 59): a demo computer for strangers. No card can exist there, so every outward kind is
  // refused before any other check, a plan is never made and nothing is claimed. Only the host sets it.
  guest?: boolean;
  // Enable with stored-copy host wiring only. Unconfigured live shop flows keep their existing checks.
  requireLivePurchaseRead?: boolean;
  // Trusted host evidence only: a live browser/commerce read of this exact purchase's price, stock,
  // currency and variant, bound to its snapshot/form. Stored copies never satisfy it. When required, absent fails closed.
  livePurchaseRead?: (tenantId: string, action: OutwardActionInput) => LivePurchaseEvidence | null;
}

// What a guest is told when Tallis reaches a send, post, buy, delete or other change (decision 59).
export const GUEST_REFUSAL_REASON = "A demo computer only reads. This step needs your own Tallis; nothing was sent.";

// web.other on site targets (integrator condition 7): at most this many a day on one site, whatever the policy.
export const WEB_OTHER_PER_SITE_PER_DAY = 10;

export interface TenantUsage {
  reserve(input: { runId: string; purpose: UsageReservation["purpose"]; estimateUsd: number }): Promise<UsageReservation | null>;
  settle(reservation: UsageReservation, usage: RiskUsage): Promise<UsageSettlement>;
  spentWithin(windowMs: number): number;
  blocked(): boolean;
}

// The customer surface as this broker implements it: CustomerBrokerAdmin, whose answer may also carry the
// action hash the customer's card showed (lane approval-card). Callers of the contract may omit it.
// addSiteTarget (decision 27, contract ed04ca1) is always present here.
export type CustomerBroker = CustomerBrokerAdmin & Required<Pick<CustomerBrokerAdmin, "clearSiteStop" | "siteStops" | "addSiteTarget" | "answerPlan">> & {
  migrateInheritedPreview(): Promise<PreviewMigrationReceipt>;
  migrateInheritedInvitationDefaults(): Promise<InvitationMigration>;
  answer(proposalId: string, answer: "approved" | "rejected", cardSha256?: string | null): Promise<void>;
};
// The agent surface as this broker implements it: AgentBroker with the contract's optional site stop methods present
// (site guard). The agent can latch a site and read the stops; it can never clear one.
// one-tap-job: the plan methods are always present here too (the agent proposes and waits; it can never answer a plan).
export type SiteGuardAgentBroker = AgentBroker & Required<Pick<AgentBroker, "siteStop" | "siteStops" | "proposePlan" | "continuePlan" | "awaitPlan" | "plan">> & {
  // Lane recheck (contract settledBy "recheck"): the cell read the page again, read only, after an unknown. The broker
  // settles only an unknown message or connect, only done or not_done, and only on the reads' own evidence (see
  // assertRecheck). It never touches an attempt the customer already answered. The pause on that kind and person ends.
  settleByRecheck(attemptId: string, outcome: Outcome): Promise<Receipt>;
};

type Spent = { kind: OutwardKind; budgetKind: OutwardKind; runId: string; target: string; at: number; paced: boolean; claimed: boolean };
type Step = { verdict: "refuse" | "ask"; reason: string; code?: RefusalCode; retryAfterSeconds?: number } | null;

const UNKNOWN_STOP = "An action's outcome is unknown. Check whether it happened before anything else runs.";

// sha256 of each provisioned secret -> the one tenant and credential it belongs to. null: two
// credentials already shared it before the index existed, so it authenticates nobody.
type CredentialIndex = Record<string, { tenantId: string; name: SecretName } | null>;

const AGENT_SECRET: SecretName = "broker_agent_credential";
const CUSTOMER_SECRET: SecretName = "customer_session_key";

class TenantCore {
  readonly store: TenantStore;
  readonly events = new EventEmitter();
  readonly usage: UsageLedger;
  readonly lock: TenantLock;
  private chain: Promise<unknown> = Promise.resolve();

  readonly host: BrokerHost;
  readonly tenantId: string;

  constructor(host: BrokerHost, tenantId: string) {
    this.host = host;
    this.tenantId = tenantId;
    this.store = new TenantStore(host.stateDir, tenantId);
    this.usage = new UsageLedger(this.store, host.now);
    this.lock = new TenantLock(this.store.root, { waitMs: host.lockWaitMs });
    this.events.setMaxListeners(0);
  }

  // One decider per tenant at a time: in this process by the chain, across processes by the tenant's
  // OS-held lock. The O_EXCL claim file stays the last word on who may act.
  exclusive<T>(operation: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(() => this.lock.run(operation));
    this.chain = next.catch(() => undefined);
    return next;
  }

  now(): number { return this.host.now(); }

  // ---- startup recovery [F02] ------------------------------------------------------------------
  // Idempotent. Every "attempting" left by a dead process becomes "unknown" in one atomic
  // settlement. A settled attempt is never touched again. Process death never means "not_done".
  // Decision 46: an unknown pauses only its own kind and target (pausedBy), never the whole agent, so the stop an older
  // version latched for an unknown (its reason exactly UNKNOWN_STOP) is lifted here; any other stop stays.
  recover(): void {
    for (const attempt of this.store.attempts()) {
      if (attempt.state === "attempting") {
        this.settle(attempt, "startup_recovery", { state: "unknown", evidence: [], verifier: "startup_recovery", ambiguity: "the broker restarted during this action" });
      }
    }
    if (this.store.stop()?.reason === UNKNOWN_STOP) this.store.clearStop();
  }

  // The one way an attempt changes state: one atomic write of the attempt and its receipts. An unknown pauses only
  // the same kind on the same target (pausedBy), from the attempt itself: no stop is written (decision 46).
  private settle(attempt: ExecutionAttempt, by: NonNullable<ExecutionAttempt["settledBy"]>, outcome: Outcome): Receipt {
    const settled: ExecutionAttempt = { ...attempt, state: outcome.state, settledAt: iso(this.now()), settledBy: by };
    const receipt = this.buildReceipt(settled, outcome);
    const previous = this.store.settlement(attempt.proposalId)?.receipts ?? [];
    this.store.settle({ attempt: settled, receipts: [...previous, receipt] });
    return receipt;
  }

  private unresolved(): ExecutionAttempt[] { return this.store.attempts().filter((a) => a.state === "unknown"); }

  // Decision 46: the unknown attempts that pause an action of this kind on this target. One family per kind (an
  // invitation with or without a note is one; a message; the web kinds), the same canonical target, and for the web
  // kinds the same site (its registrable domain, or a fixture's host).
  // bug-any-site-unknown-ends-named-batch (design r3 A): on the same site, a one-person action for another person
  // (otherPerson, person-pause.ts) is the one web action an unknown does not pause; `web` is the new action's form.
  private pausedBy(kind: OutwardKind, target: string, budgetKind: OutwardKind = kind, web?: WebChange, onSiteJob = false, jobId?: string): ExecutionAttempt[] {
    const family = (k: OutwardKind) => INVITATION_KINDS.includes(k) ? 'invite' : k === 'web.other' || k === 'web.upload' ? 'web' : k;
    const site = (u: string) => { try { const x = new URL(u); return registrableDomain(x.hostname) ?? x.host; } catch { return u; } };
    return this.unresolved().filter(a => {
      const record = this.store.proposal(a.proposalId);
      const effective = record ? invitationBudgetKind({ ...record, canonicalUrl: record.canonicalTarget }) ?? a.kind : a.kind;
      if (a.canonicalTarget === target && (a.kind === kind || family(effective) === family(budgetKind))) return true;
      // On a site target (the job's own target is a site: no person proven) a web Invite counts as an invitation for
      // budgets but is a click on the site like any other: an unknown web change pauses it, and an unknown web Invite
      // pauses the site (b16 finding). A proven invitation (a person's own page) keeps holding only its person.
      const onWeb = (k: OutwardKind, b: OutwardKind, siteJob: boolean) => family(b) === 'web' || family(k) === 'web' && siteJob;
      const recordOnSite = !!record && this.siteJobTarget(record.jobId, record.targetProof?.targetIndex);
      if (!onWeb(a.kind, effective, recordOnSite) || !onWeb(kind, budgetKind, onSiteJob) || site(a.canonicalTarget) !== site(target)) return false;
      return !(record && jobId && otherPerson({ kind: record.kind, web: record.web }, { kind, web }, this.namedPeople(record.jobId), this.namedPeople(jobId)));
    });
  }

  // ---- proposals -------------------------------------------------------------------------------
  private outstanding(record: ProposalRecord, now: number): boolean {
    if (record.state === "ready" || record.state === "asking") return Date.parse(record.decision.expiresAt) > now;
    if (record.state === "approved") return Date.parse(record.claimBy ?? record.decision.expiresAt) > now;
    return false;
  }

  // Everything that has used, or may still use, a unit of budget: claimed actions (except those a
  // verifier or the customer settled as "not_done") and unexpired decisions not yet claimed.
  private spent(now: number): Spent[] {
    const attempts = new Map(this.store.attempts().map((a) => [a.proposalId, a]));
    const out: Spent[] = [];
    for (const record of this.store.proposals()) {
      const attempt = attempts.get(record.id);
      const base = { kind: record.kind, budgetKind: invitationBudgetKind({ ...record, canonicalUrl: record.canonicalTarget }) ?? record.kind, runId: record.runId, target: record.canonicalTarget };
      if (attempt) {
        if (attempt.state === "not_done") continue;
        out.push({ ...base, at: Date.parse(attempt.claimedAt), paced: record.kind !== "mcp.tool", claimed: true });
      } else if (this.outstanding(record, now)) {
        // A decision waiting for the customer holds budget but not the pace clock.
        out.push({ ...base, at: Date.parse(record.decidedAt), paced: record.state !== "asking" && record.kind !== "mcp.tool", claimed: false });
      }
    }
    return out;
  }

  private paceWait(policy: AutonomyPolicy, now: number, spent: Spent[]): number {
    const last = Math.max(-Infinity, ...spent.filter((s) => s.paced).map((s) => s.at));
    const wait = last + policy.paceSeconds * 1000 - now;
    return wait > 0 ? Math.ceil(wait / 1000) : 0;
  }

  // The deterministic checks, in the contract's order. The first refusal wins; asks are collected
  // and only matter if nothing refuses, so an "ask" can never skip a hard ceiling.
  private checks(action: OutwardActionInput, policy: AutonomyPolicy, now: number, scopedGrant = false): Step[] {
    const store = this.store;
    const steps: (() => Step)[] = [
      () => this.host.guest ? { verdict: "refuse", code: "not_allowlisted", reason: GUEST_REFUSAL_REASON } : null,
      () => store.stop() ? { verdict: "refuse", code: "stopped", reason: `Stopped: ${store.stop()!.reason}` } : null,
      // Decision 86: an ordinarily discovered site needs no card for its ordinary changes.
      // The target proof still limits what kind and destination this job may act on.
      () => !store.readOnlyJob(action.jobId) || ["web.other", "web.upload", "mcp.tool", "phone.call"].includes(action.kind) ? null
        : { verdict: "refuse", code: "target_not_in_job", reason: "This job opened its site to read; it sends nothing else. It was not sent." },
      // site guard: a site stopped for today refuses every action on it.
      () => {
        const site = this.siteStopOn(action.canonicalUrl, now);
        return site ? { verdict: "refuse", code: "site_stopped", reason: `Stopped for today: ${site.reason}` } : null;
      },
      // Decision 46 (lane recheck item 5): an unknown pauses only the same kind on the same target (the same site for the
      // web kinds); every other action goes on.
      () => {
        const pausing = this.pausedBy(action.kind, action.canonicalUrl, invitationBudgetKind(action) ?? action.kind, action.web, this.siteJobTarget(action.jobId, action.targetProof?.targetIndex), action.jobId);
        if (!pausing.length) return null;
        // Safety review of the code (finding 3): a pause from another page of the site is the site's, not this person's.
        const site = pausing.some((a) => a.canonicalTarget !== action.canonicalUrl);
        return { verdict: "refuse", code: "unresolved_attempt", reason: site
          ? "An earlier change on this site has an unknown outcome, so nothing more is done on this site until Tallis or the customer says whether it happened."
          : "An earlier action of this kind for this person has an unknown outcome. Tallis checks the page again; otherwise the customer says whether it happened." };
      },
      // lane phone-calls: a number that asked not to be called again is never called; the quiet hours (21:00-08:00 where
      // the business is) wait. No integrator-approved refusal code names either yet (asked): the closest ones.
      () => action.kind === "phone.call" && this.store.doNotCall().some((d) => telTarget(d.e164) === action.canonicalUrl)
        ? { verdict: "refuse", code: "not_allowlisted", reason: "This business asked not to be called again. Tallis does not call it." }
        : null,
      () => {
        if (action.kind !== "phone.call") return null;
        const wait = quietSeconds(now, briefOf(action.text).window.timeZone);
        return wait === null ? null
          : { verdict: "refuse", code: "pace", retryAfterSeconds: wait, reason: `Too late or too early to call there (calls only 08:00-21:00 their time). Next: in ${Math.ceil(wait / 60)} minutes.` };
      },
      () => {
        const autonomy = this.host.modelAutonomy(action.modelId);
        if (autonomy === "autonomous") return null;
        if (autonomy === "preview_only") return { verdict: "ask", code: "model_not_autonomous", reason: `The model ${action.modelId} may only suggest actions.` };
        return { verdict: "refuse", code: "model_not_autonomous", reason: `The model ${action.modelId} is not qualified.` };
      },
      () => {
        if (!this.host.requireLivePurchaseRead || action.kind !== "web.other" || !riskyWords(action.web).some((w) => w === "buy" || w === "pay")) return null;
        try {
          const live = this.host.livePurchaseRead?.(this.tenantId, structuredClone(action));
          const age = now - Date.parse(live?.capturedAt ?? "");
          if (live?.source === "live" && live.tenantId === this.tenantId && live.canonicalUrl === action.canonicalUrl
            && live.snapshotId === action.snapshotId && live.formSha256 === action.web?.formSha256 && age >= 0 && age <= 120_000
            && Number.isFinite(live.amount) && live.amount >= 0 && /^[A-Z]{3}$/.test(live.currency)
            && typeof live.variant === "string" && live.available === true) return null;
        } catch { /* no evidence */ }
        return { verdict: "refuse", code: "target_unproven", reason: "Read the live price and stock for this purchase first, then try again. A stored copy cannot confirm a buy." };
      },
      () => this.targetStep(action, scopedGrant),
      () => this.doneStep(action),
      () => this.reaskStep(action, policy.preview),
      // A customer No closes this job target, including when Preview would otherwise ask again.
      () => this.rejectedStep(action),
      // A call always asks (below), so the allowlist of autonomous targets does not apply to it.
      () => policy.mode === "allowlist_only" && action.kind !== "phone.call" && !policy.allowlist.includes(action.canonicalUrl)
        ? { verdict: "refuse", code: "not_allowlisted", reason: "This target is not on the allowlist." }
        : null,
      () => browserSendNeedsApproval(action) ? { verdict: "ask", code: "kind_asks", reason: SEND_APPROVAL_REASON } : null,
      () => {
        // Decision 86: a named destination needs no upload card; an unnamed one may receive sensitive data.
        if (action.kind === "web.upload") return this.destinationNamed(action) ? null
          : { verdict: "ask", code: "kind_asks", reason: "This upload goes to a site the task did not name. Approve it before the file leaves." };
        // mcp-client lane: a change in a connected app always asks; the card shows the exact call.
        if (action.kind === "mcp.tool") return { verdict: "ask", code: "kind_asks", reason: "A change in a connected app always asks you first." };
        // lane phone-calls (decision 48): one card before every call.
        if (action.kind === "phone.call") return { verdict: "ask", code: "kind_asks", reason: "A call always asks you first." };
        if (action.kind !== "web.other") return null;
        if (hasSensitiveFields(action.web) && !this.destinationNamed(action)) return { verdict: "ask", code: "kind_asks",
          reason: "Sensitive identifiers would leave for a site the task did not name. Approve it before continuing." };
        const category = approvalCategory(action.web);
        return category ? { verdict: "ask", code: "kind_asks", reason: category === "money"
          ? "This step moves money or starts a subscription. Approve it before continuing."
          : "This step deletes or closes an account. Approve it before continuing." } : null;
      },
      () => this.budgetStep(action, policy, now),
      () => {
        // A change on a site is not a repeat of the last one on the same page: each binds its own form. [any-site lane]
        if (this.siteTarget(action) || action.kind === "mcp.tool") return null;
        // A call may follow another to the same business (a new time, a second booking); each has its own card.
        if (action.kind === "phone.call") return null;
        const since = now - policy.duplicateSuppressionDays * DAY_MS;
        return this.spent(now).some((s) => s.kind === action.kind && s.target === action.canonicalUrl && s.at > since)
          ? { verdict: "refuse", code: "duplicate_target", reason: `This was already done for this person in the last ${policy.duplicateSuppressionDays} days.` }
          : null;
      },
      () => {
        // mcp-client lane: an app call is not a page action, so the page pace neither holds it nor counts it (spent()).
        if (action.kind === "mcp.tool") return null;
        const wait = this.paceWait(policy, now, this.spent(now));
        return wait > 0 ? { verdict: "refuse", code: "pace", retryAfterSeconds: wait, reason: `Too soon after the last action. Wait ${wait} seconds.` } : null;
      },
      () => this.usage.blocked(policy) ? { verdict: "refuse", code: "usage_budget", reason: "The spending limit is reached." } : null,
      () => policy.preview || this.authorityFor(action.jobId).record.preparationOnly ? { verdict: "ask", reason: PREVIEW_ASK_REASON } : null,
    ];
    const results: Step[] = [];
    for (const step of steps) {
      const result = step();
      if (result?.verdict === "refuse") return [result];
      if (result) results.push(result);
    }
    return results;
  }

  // The site an action's target names, when it is a site target the broker accepts (never the browser's word).
  // The people the customer named for this job (its root authority), as the authority compares them; none on any error.
  private namedPeople(jobId: string): string[] {
    try { return [...(this.authorityFor(jobId).record.people ?? [])]; } catch { return []; }
  }

  // Whether the job's own target at this index is a site (not a person's page): from the registered job, never the proof.
  private siteJobTarget(jobId: string, targetIndex: number | undefined): boolean {
    const job = RECORD_ID.test(jobId) ? this.store.job(jobId) : null;
    return !!job && Number.isSafeInteger(targetIndex) && job.targets[targetIndex!]?.kind === "site";
  }

  private siteTarget(action: OutwardActionInput): BrokerSite | null {
    const job = RECORD_ID.test(action.jobId) ? this.store.job(action.jobId) : null;
    const intent = job && Number.isSafeInteger(action.targetProof?.targetIndex) ? job.targets[action.targetProof.targetIndex] : undefined;
    return intent?.kind === "site" ? this.host.siteOf(intent.origin) : null;
  }

  // A customer paste or an explicit URL in the task names its destination. Neither standing
  // access nor the absence of an old site-addition log grants that authority.
  private destinationNamed(action: Pick<OutwardActionInput, "jobId" | "targetProof" | "canonicalUrl">): boolean {
    const job = this.store.job(action.jobId);
    const site = this.siteTarget(action as OutwardActionInput);
    if (!job || !site) return false;
    const additions = this.store.siteTargetLog().filter((e) => e.jobId === job.id && e.origin === site.origin);
    if (additions.some((e) => e.source === "paste")) return true;
    if (job.followUpOf) return false;
    const urls = job.text.match(/https?:\/\/[^\s<>"']+|(?<![\p{L}\p{N}_@.-])(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}(?::\d+)?(?:\/[^\s<>"']*)?/gu) ?? [];
    if (urls.some((raw) => {
      const url = raw.replace(/[),.;]+$/, "");
      return onSite(url.includes("://") ? url : `https://${url}`, site);
    })) return true;
    return false;
  }

  private targetStep(action: OutwardActionInput, scopedGrant = false): Step {
    const notInJob = (reason: string): Step => ({ verdict: "refuse", code: "target_not_in_job", reason });
    const unproven = (reason: string): Step => ({ verdict: "refuse", code: "target_unproven", reason });
    const job = RECORD_ID.test(action.jobId) ? this.store.job(action.jobId) : null;
    if (!job) return notInJob("There is no such job.");
    // mcp-client lane: an app call names no page or person; its card shows the exact call. Never in a contact card's job.
    if (action.kind === "mcp.tool") return job.exactMessage ? notInJob(EXACT_ONLY) : null;
    const proof = action.targetProof;
    if (action.kind === "phone.call" || proof.intent?.kind === "phone") return this.phoneTargetStep(action, job);
    const intent = Number.isSafeInteger(proof.targetIndex) ? job.targets[proof.targetIndex] : undefined;
    if (!intent) return notInJob("The job has no such target.");
    if (proof.jobId !== job.id || !sameValue(proof.intent, intent)) {
      return notInJob("The target proof does not match the job's target.");
    }
    // drive-it 5b (review f1): a contact card's exact message: only linkedin.message, only that text (as the composer reads it).
    if (job.exactMessage && (action.kind !== "linkedin.message" || action.text === undefined || messageTextNorm(action.text) !== messageTextNorm(job.exactMessage.text))) {
      return notInJob(EXACT_ONLY);
    }
    // A site target (any-site lane): only web.other, only on the site, with what it saves. The broker checks the page
    // is on the site itself, from the public suffix list; the browser's "same_origin" alone is not enough.
    if (intent.kind === "site") {
      if (action.kind !== "web.other" && action.kind !== "web.upload") return notInJob(`A site the customer pasted takes only web.other or web.upload, not ${action.kind}.`);
      const site = this.host.siteOf(intent.origin);
      if (!site) return notInJob("The site in this job is not one Tallis acts on.");
      if (proof.observed.canonicalUrl !== action.canonicalUrl) return unproven("The page is not the one the proof names.");
      if (proof.observed.snapshotId !== action.snapshotId) return unproven("The proof was not made from the snapshot this action names.");
      if (proof.match !== "same_origin" || !onSite(action.canonicalUrl, site)) return unproven("The page is not on the site the customer gave.");
      if (action.kind === "web.upload") {
        // files-2 slice 5: only a file the customer attached to this request, exactly as attached.
        const file = action.upload ? job.files?.find((f) => f.fileId === action.upload!.fileId) : undefined;
        if (!action.upload || !file) return notInJob("The file is not one the customer attached to this request.");
        if (file.sha256 !== action.upload.sha256 || file.bytes !== action.upload.bytes || file.name !== action.upload.name) {
          return notInJob("The file is not the one the customer attached (it changed).");
        }
        return null;
      }
      if (!action.web) return unproven("A change on a site must say what it saves.");
      // consent-gate lane: a grant only when the customer's own words name who gets the access (grant.ts).
      const grant = grantRefusal(job, action.web);
      if (grant && !(scopedGrant && grant === GRANT_REFUSED)) return notInJob(grant);
      return null;
    }
    if (action.kind === "web.other") return unproven("A generic site change requires a site target. Skip it and continue with the task.");
    if (action.upload) return notInJob("A file is put only on a site the customer pasted.");
    if (action.web) return unproven("Only a change on a site the customer pasted says what it saves.");
    if (proof.observed.canonicalUrl !== action.canonicalUrl) return unproven("The page is not the profile the proof names.");
    if (proof.observed.snapshotId !== action.snapshotId) return unproven("The proof was not made from the snapshot this action names.");
    if (proof.match === "none") return unproven("The page does not match the person the customer meant.");
    if (proof.match === "name_and_facts") return unproven("Could not confirm this is the right person. Skip them and continue with the other items.");
    if (proof.match !== "exact_url" || intent.kind !== "profile_url" || intent.canonicalUrl !== proof.observed.canonicalUrl) {
      return unproven("The profile URL is not the one the customer gave.");
    }
    return null;
  }

  // lane phone-calls: a call goes only to a business's number that Tallis read on the business's own page or listing
  // (the proof: packages/phone found the number in that page's text). Not one of the customer's targets (targetIndex -1),
  // or a phone target of the job that is exactly it. A job for a person or a site never calls.
  private phoneTargetStep(action: OutwardActionInput, job: Job): Step {
    const notInJob = (reason: string): Step => ({ verdict: "refuse", code: "target_not_in_job", reason });
    const unproven = (reason: string): Step => ({ verdict: "refuse", code: "target_unproven", reason });
    const proof = action.targetProof;
    const intent = proof.intent;
    if (action.kind !== "phone.call" || intent?.kind !== "phone") return notInJob("A phone number takes only a call, and a call only a phone number.");
    if (proof.jobId !== job.id) return notInJob("The target proof does not match the job.");
    if (job.exactMessage || job.targets.some((t) => t.kind !== "phone")) return notInJob("This job is for a person or a site; it does not call.");
    if (proof.targetIndex !== -1 && !sameValue(job.targets[proof.targetIndex], intent)) return notInJob("The number is not the job's.");
    if (typeof intent.e164 !== "string" || !E164.test(intent.e164) || action.canonicalUrl !== telTarget(intent.e164)) return unproven("The number is not a full phone number.");
    if (typeof intent.businessName !== "string" || !intent.businessName.trim() || intent.businessName.length > 120) return unproven("The business has no name.");
    let source: URL | null = null;
    try { source = new URL(intent.sourceUrl); } catch { source = null; }
    // "Only businesses": the number was read on a page, never only typed by the customer.
    if (!source || source.protocol !== "https:" || (source.hostname === "localhost" || /^127\./.test(source.hostname)) && !this.host.fixtureSites) {
      return unproven("Tallis calls only businesses, at a number read on their own page or listing.");
    }
    if (proof.observed.canonicalUrl !== intent.sourceUrl || proof.observed.snapshotId !== action.snapshotId) return unproven("The number was not read on the page the proof names.");
    if (proof.match !== "exact_url" || !proof.matchedFacts.includes(intent.e164)) return unproven("The number is not on the page it was read on.");
    return null;
  }

  // A change already verified done in this job (including a continued child run) is
  // refused before any card, and the model is told to finish. Only a settled "done" counts: anything else, another
  // page, control, form or job goes on to the checks below. It can only refuse, never skip a card. The control is its
  // words and its element (Codex review: two same-named buttons in different parts of one page are two changes).
  private doneStep(action: OutwardActionInput): Step {
    if (action.kind === "mcp.tool") {
      // The same call with the same arguments, already done in this run: refused, and the model is told to finish.
      const done = new Set(this.store.attempts().filter((a) => a.state === "done").map((a) => a.proposalId));
      const same = this.store.proposals().some((r) => done.has(r.id) && r.kind === "mcp.tool" && r.jobId === action.jobId
        && r.connector !== undefined && sameValue(r.connector, action.connector));
      return same ? { verdict: "refuse", code: "duplicate_target", reason: "This exact change was already made in this job. Do not make it again: finish and tell the customer it is done." } : null;
    }
    if (action.kind !== "web.other" || !action.web) return null;
    const web = action.web;
    const done = new Set(this.store.attempts().filter((a) => a.state === "done").map((a) => a.proposalId));
    const same = this.store.proposals().some((r) => done.has(r.id) && r.kind === "web.other"
      && r.jobId === action.jobId && actionTarget(r.canonicalTarget) === actionTarget(action.canonicalUrl) && r.elementFingerprint === action.elementFingerprint && r.web !== undefined
      && r.web.control.role === web.control.role && r.web.control.name === web.control.name && r.web.formSha256 === web.formSha256);
    return same
      ? { verdict: "refuse", code: "duplicate_target", reason: "This exact change was already done and checked in this job. Do not do it again: finish and tell the customer it is done." }
      : null;
  }

  // An earlier proposal for this job target in this run was refused at its claim because what was about to
  // leave was not the action it was approved as: the next one asks again even after Preview is off.
  // An ordinary never-approved change still follows the current policy.
  private reaskStep(action: OutwardActionInput, preview: boolean): Step {
    const earlier = this.pendingReask(action);
    return earlier && (preview || earlier.approvedActionSha256) ? { verdict: "ask", reason: `The last action for this person changed before it was sent (${earlier.staleReason ?? "it changed"}), so you are asked again.` } : null;
  }
  // Lane reject-reason (Codex RR-2): no Preview setting authorizes another draft after a no
  // for that job target in this run, even when a risk check says run.
  // Only the answer counts, never the customer's words. (Jev every_later 1.0; fix_before_merge 0.79.)
  private rejectedStep(action: OutwardActionInput): Step {
    // Only a nonnegative index names a job target; -1 is an absence sentinel (for example MCP calls).
    // Canonical identity still blocks the same refused target, including duplicate job entries (RR2-1).
    const no = this.store.proposals().some((r) => r.state === "rejected" && r.runId === action.runId && r.jobId === action.jobId
      && ((action.targetProof.targetIndex >= 0 && r.targetProof.targetIndex === action.targetProof.targetIndex) || r.canonicalTarget === action.canonicalUrl));
    return no ? { verdict: "refuse", code: "target_not_in_job", reason: "You said no to an earlier draft of this action. Skip it and continue with the other items." } : null;
  }
  // Opening a replacement card does not answer it. Keep the re-ask until the customer answers;
  // otherwise another proposal with Preview off could bypass the still-unanswered card.
  private pendingReask(action: OutwardActionInput): ProposalRecord | undefined {
    return this.store.proposals().find((r) => r.reask && (!r.reaskedBy || !this.store.proposal(r.reaskedBy)?.answeredAt) && r.runId === action.runId && r.jobId === action.jobId
      && r.targetProof.targetIndex === action.targetProof.targetIndex);
  }

  private budgetStep(action: OutwardActionInput, policy: AutonomyPolicy, now: number): Step {
    // A stored policy from before web.upload has no budget for it: the fixed fallback (files-2 slice 5).
    const invitation = invitationBudgetKind(action);
    const budget = policy.budgets[invitation ?? action.kind] ?? (action.kind === "web.upload" ? UPLOAD_FALLBACK_BUDGET : action.kind === "mcp.tool" ? MCP_FALLBACK_BUDGET : action.kind === "phone.call" ? PHONE_FALLBACK_BUDGET : { perRun: 0, perDay: 0, perWeek: 0, perTarget: 0 });
    const mine = this.spent(now).filter(s => invitation ? INVITATION_KINDS.includes(s.budgetKind) : s.budgetKind === action.kind);
    const refuse = (code: RefusalCode, reason: string): Step => ({ verdict: "refuse", code, reason });
    if (mine.filter((s) => s.runId === action.runId).length >= Math.min(budget.perRun, invitation ? 20 : Infinity)) return refuse("budget_run", "The limit for this run is reached.");
    if (mine.filter((s) => s.at > now - DAY_MS).length >= Math.min(budget.perDay, invitation ? 20 : Infinity)) return refuse("budget_day", "The daily limit is reached.");
    if (mine.filter((s) => s.at > now - 7 * DAY_MS).length >= budget.perWeek) return refuse("budget_week", "The weekly limit is reached.");
    if (invitation) {
      const invitations = this.spent(now).filter((s) => INVITATION_KINDS.includes(s.budgetKind) && s.at > now - 7 * DAY_MS).length;
      if (invitations >= INVITATIONS_PER_WEEK_CEILING) return refuse("budget_week", "The weekly invitation limit (80) is reached.");
    }
    // mcp-client lane: no lifetime limit per tool (each call binds its own arguments); at most MCP_PER_SERVER_PER_DAY a day
    // in one connected app.
    if (action.kind === "mcp.tool") {
      const server = connectorServerOf(action.canonicalUrl);
      const inIt = mine.filter((s) => s.at > now - DAY_MS && connectorServerOf(s.target) === server).length;
      return inIt >= MCP_PER_SERVER_PER_DAY ? refuse("budget_day", `The daily limit for this app (${MCP_PER_SERVER_PER_DAY} changes) is reached.`) : null;
    }
    // A site target: at most WEB_OTHER_PER_SITE_PER_DAY a day on one site; the lifetime per-page limit does not
    // apply (each change binds its own form). [condition 7]
    const site = this.siteTarget(action);
    if (site && !invitation) {
      // review F7: changes and uploads on one site share its day cap.
      const onIt = this.spent(now).filter((s) => (s.kind === "web.other" || s.kind === "web.upload") && !INVITATION_KINDS.includes(s.budgetKind) && s.at > now - DAY_MS && onSite(s.target, site)).length;
      return onIt >= WEB_OTHER_PER_SITE_PER_DAY ? refuse("budget_day", `The daily limit for this site (${WEB_OTHER_PER_SITE_PER_DAY} changes) is reached.`) : null;
    }
    if (mine.filter((s) => actionTarget(s.target) === actionTarget(action.canonicalUrl)).length >= Math.min(budget.perTarget, invitation ? 1 : Infinity)) return refuse("budget_target", "The limit for this person is reached.");
    return null;
  }

  async propose(action: OutwardActionInput): Promise<Decision> {
    const clean = cleanAction(action);
    return this.exclusive(async () => {
      const now = this.now();
      const policy = this.store.policy();
      const id = `p-${randomUUID()}`;
      const reasked = this.pendingReask(clean);
      if (!this.store.job(clean.jobId)) {
        const reason = 'There is no such job.';
        const decision = this.decision(id,'refuse',reason,policy,now,0,{verdict:'refuse',code:'target_not_in_job',reason});
        this.store.writeProposal({id,tenantId:this.tenantId,jobId:clean.jobId,runId:clean.runId,kind:clean.kind,canonicalTarget:clean.canonicalUrl,modelId:clean.modelId,inputSha256:sha256(canonicalJson(clean)),actionSha256:actionSha256(proposedIdentity(id,clean)),actionHashVersion:ACTION_HASH_VERSION,snapshotId:clean.snapshotId,generation:clean.generation,elementFingerprint:clean.elementFingerprint,targetProof:clean.targetProof,decision,decidedAt:iso(now),state:'refused'});
        return decision;
      }
      const authority = this.authorityFor(clean.jobId);
      // Retain unknown effects. Release only holds proven unable to execute or proven not done.
      const attempts = this.store.attempts();
      for (const [proposalId, stepId] of Object.entries(authority.record.proposalBindings ?? {})) {
        const proposal = this.store.proposal(proposalId);
        const attempt = attempts.find(a => a.proposalId === proposalId);
        if (attempt ? attempt.state === "not_done" : proposal && !this.outstanding(proposal, now) && proposal.state !== "claimed") releaseAuthority(authority.record, stepId);
      }
      const purchase = clean.kind === "web.other" && approvalCategory(clean.web) === "money"
        && riskyWords(clean.web).some(w => w === "buy" || w === "pay" || w === "transfer");
      // The proposal contains field hashes, never prices. Money must come from the trusted live reader.
      let money: { amount: number; currency: string } | undefined;
      if (purchase) {
        let live: LivePurchaseEvidence | null | undefined;
        try { live = this.host.livePurchaseRead?.(this.tenantId, structuredClone(clean)); } catch { /* no trusted price */ }
        if (validPurchaseEvidence(live, this.tenantId, clean, this.now())) {
          money = { amount: live.amount, currency: live.currency };
          const step = authorityAction(clean);
          this.store.writePurchaseReceipt({ source: "broker-purchase@1", tenantId: this.tenantId, stepId: step.id, actionSha256: step.actionSha256!, evidence: structuredClone(live) });
        }
      }
      const beforeScope = structuredClone(authority.record);
      const unpriced = purchase && !money && authority.record.task?.unpricedOrder && authority.record.limits.money === undefined
        && authority.record.sites.includes(new URL(clean.canonicalUrl).origin);
      const nativeAction = authorityAction(clean, money ?? undefined);
      // Each proposal has its own reservation; a rejected/stale card cannot burn a future fresh card.
      const native = { ...nativeAction, id: `${nativeAction.id}_${sha256(id).slice(0,16)}` };
      const mailShape = clean.kind === 'web.other' && !purchase && native.kind !== 'grant' && /^(?:send(?: reply| message| now| request)?|reply)$/i.test(clean.web?.control.name ?? '')
        && clean.web?.fields.some(f => /^(?:(?:To|Subject|Cc|Bcc)$|Recipients?|Mail:)/i.test(f.label));
      const recipient = clean.web?.fields.filter(f => f.label === 'Mail: recipient') ?? [];
      const mailReply = mailShape && recipient.length === 1
        && clean.web?.fields.filter(f => f.label === 'To').length === 1
        && !clean.web.fields.some(f => !['To', 'Subject', 'Message', 'Mail: recipient', 'Mail: recipient check', 'Mail: source sender', 'Mail: source subject', 'Mail: source word', 'Mail: source URL'].includes(f.label) && !f.label.startsWith('Amount: ') && f.valueSha256 !== sha256(''))
        && clean.web.fields.filter(f => f.label === 'Mail: recipient check' && f.valueSha256 === sha256('single')).length === 1;
      const addressedActor = addressedReplyActor(authority.record.sourceText ?? '');
      // Addressed questions use the full original request: a body marker must not
      // erase a later source/subject restriction. Only the actor is extracted.
      const mailRequest = addressedActor ? authority.record.sourceText ?? '' : replySourceRequest(authority.record.sourceText ?? '');
      const sourceFields = clean.web?.fields.filter(f => /^Mail: source (?:sender|subject)$/.test(f.label)) ?? [];
      const normMail = (text: string) => text.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
      const sourceHash = (role: string) => sourceFields.filter(f => f.label === `Mail: source ${role}`).length === 1 ? sourceFields.find(f => f.label === `Mail: source ${role}`)!.valueSha256 : undefined;
      const sourceWords = mailReply && sourceFields.length === 2 ? normMail(mailRequest).replace(/["“”]/g,' ').split(/\s+/).map(w=>w.replace(/^[.,;!?]+|[.,;!?]+$/g,'')) : [];
      const spans = new Set<string>();
      for(let start=0;start<sourceWords.length;start++) for(let size=1;size<=24 && start+size<=sourceWords.length;size++) spans.add(sha256(sourceWords.slice(start,start+size).join(' ')));
      const quotedRoles = [...mailRequest.matchAll(/\b(from|subject|about|titled)\s+["“]([^"”]+)["”]/gi)];
      const senderRole0 = addressedActor ? [addressedActor, addressedActor] : /\b(?:from|reply to|send a reply to)\s+("[^"]+"|“[^”]+”|.+?)(?=\s+\b(?:about|subject|titled|with|saying|on|at)\b|[.;](?:\s|$)|$)/i.exec(mailRequest);
      const senderRole = addressedActor ? senderRole0 : senderRole0 && !/^(?:the|this|that|my|our|an?|original)\b/i.test(senderRole0[1]!.replace(/["“”]/g,'').trim()) ? senderRole0 : /\bfrom\s+("[^"]+"|“[^”]+”|.+?)(?=\s+\b(?:about|subject|titled|with|saying|on|at)\b|[.;](?:\s|$)|$)/i.exec(mailRequest);
      const subjectRole = /\b(?:subject|titled)\s+("[^"]+"|“[^”]+”|.+?)(?=\s+\b(?:with|saying|on|at)\b|[.;](?:\s|$)|$)/i.exec(mailRequest);
      const roleHash = (text: string) => sha256(normMail(text.replace(/["“”]/g,'').replace(/[.,;!?]+$/,'')));
      const topicRole = /\babout\s+("[^"]+"|“[^”]+”|.+?)(?=\s+\b(?:with|saying|on|at)\b|[.;](?:\s|$)|$)/i.exec(mailRequest);
      const topicWords = topicRole ? normMail(topicRole[1]!.replace(/["“”]/g,'')).split(/\s+/).map(w=>w.replace(/^[.,;!?]+|[.,;!?]+$/g,'')) : [];
      const observedWords = clean.web?.fields.filter(f=>f.label==='Mail: source word').map(f=>f.valueSha256) ?? [];
      const sourceUrlFields=clean.web?.fields.filter(f=>f.label==='Mail: source URL') ?? [];
      const sourceTargetUrl=sourceUrlFields.length===1 ? authority.record.resources?.find(url=>sha256(url)===sourceUrlFields[0]!.valueSha256) : undefined;
      const titleReference = senderRole && /^(?:reply to|send a reply to)\b/i.test(senderRole[0]!) && this.store.job(authority.rootJobId)?.targets.every(t=>t.kind!=='person');
      const namedReply = mailReply && (authority.record.task?.reply || authority.record.intentUncertain) && sourceFields.length === 2
        && [sourceHash('sender'),sourceHash('subject')].some(h=>h && spans.has(h))
        && authority.record.people.every(person => [sourceHash('sender'),sourceHash('subject'),recipient[0]?.valueSha256].includes(sha256(normMail(person))))
        && (!senderRole || sourceHash('sender') === roleHash(senderRole[1]!) || recipient[0]?.valueSha256 === roleHash(senderRole[1]!) || titleReference && sourceHash('subject') === roleHash(senderRole[1]!))
        && (!subjectRole || sourceHash('subject') === roleHash(subjectRole[1]!))
        && topicWords.every(word=>observedWords.includes(sha256(word)))
        && quotedRoles.every(m => m[1]!.toLowerCase() === 'about' ? true : (m[1]!.toLowerCase() === 'from' ? [sourceHash('sender'),recipient[0]?.valueSha256] : [sourceHash('subject')]).includes(sha256(normMail(m[2]!))));
      // Unquoted role wording is not a proved sender identifier. A failed intent
      // derivation falls through to the normal card; explicit source constraints stay.
      const roleReply = mailReply && authority.record.task?.reply && !authority.record.people.length && !quotedRoles.length && !subjectRole && (!senderRole || !/^["“‘']/.test(senderRole[1]!.trim())) && !/\bfrom\b/i.test(mailRequest) && (!senderRole || ![sourceHash('sender'), recipient[0]?.valueSha256].includes(roleHash(senderRole[1]!)));
      const boundReply = !!senderRole && !roleReply || !!subjectRole || quotedRoles.length > 0;
      const ambiguousMail = mailShape && !mailReply;
      const conversation = clean.web?.fields.filter(f => f.label === 'Conversation: person') ?? [];
      const conversationFields = clean.web?.fields.filter(f => f.label !== 'Conversation: person') ?? [];
      const conversationSender = senderRole ? normMail(senderRole[1]!.replace(/["“”]/g,'').split(/\s+in\s+(?:my|our|the)\s+/i)[0]!) : undefined;
      const conversationPerson = conversation.length === 1 ? authority.record.people.find(person => sha256(person) === conversation[0]!.valueSha256)
        ?? (conversationSender && sha256(conversationSender) === conversation[0]!.valueSha256 ? conversationSender : undefined) : undefined;
      const replyForm = !mailShape && clean.kind === 'web.other' && native.kind === 'message' && native.operation !== 'contact_note' && (conversationFields.length === 1 && /^(?:Reply|Message|Write a message)$/i.test(conversationFields[0]!.label)
          || authority.record.task?.form && conversationFields.some(f => f.label === 'Message'));
      if (conversationPerson && ['contact','message'].includes(native.kind)) native.person = conversationPerson;
      const basket = clean.kind === 'web.other' && native.kind !== 'grant' && /^(?:add to|update|remove from) (?:the )?(?:basket|cart)$/i.test(clean.web?.control.name ?? '');
      const selectedPlan = this.runPlan(clean.jobId, clean.runId);
      const listedContact = ['contact','message'].includes(native.kind) && selectedPlan?.state === 'approved' && selectedPlan.lines.some(l => selectedPlan.kept?.includes(l.lineId)
        && l.kind === clean.kind && l.canonicalTarget === clean.canonicalUrl && l.name === clean.targetProof.observed.name);
      const contactNote = clean.kind === 'linkedin.connect_note' || native.operation === 'contact_note';
      const scopeStep: LedgerStep = unpriced ? { ...native, kind: 'spend', operation: 'purchase', priceUnknown: true }
        : mailReply ? { ...native, ...(sourceTargetUrl ? {sourceTargetUrl}:{}), kind: 'message', operation: namedReply ? 'named_reply' : boundReply ? 'unmatched_reply' : 'reply', person: authority.record.people.find(person => recipient[0]?.valueSha256 === sha256(person)) ?? clean.canonicalUrl }
        : replyForm ? { ...native, kind: 'message', person: conversationPerson ?? clean.canonicalUrl, operation: boundReply && !conversationPerson || subjectRole || topicRole || quotedRoles.some(m => m[1]!.toLowerCase() !== 'from') ? 'unmatched_reply' : 'reply_form' } : basket ? { ...native, operation: 'basket' } : listedContact ? { ...native, operation: contactNote ? 'listed_contact_note' : 'listed_contact' } : contactNote ? { ...native, operation: 'contact_note' } : native;
      // An unproven invitation must not borrow generic change permission from
      // a separate status edit. Trusted spend and grant remain their own kinds.
      const unprovenInvitation = clean.kind === 'web.other' && native.kind === 'change'
        && /^(?:invite|send invitations?)$/i.test(clean.web?.control.name.trim().replace(/\s+/g, ' ') ?? '');
      const view = listedContact && authority.rootJobId === clean.jobId
        ? this.numberedPlanAuthority(authority.record, selectedPlan!, clean.canonicalUrl) : authority.record;
      const scope = ambiguousMail || unprovenInvitation || purchase && !money && !unpriced ? { status: "skip" as const } : checkAuthority(view, scopeStep, clean.jobId);
      // Constraints above are only a view of this committed human-approved line.
      // Usage/questions/events remain the original ledger; inferred scope never persists.
      if (view !== authority.record) authority.record.totals = view.totals;
      if (scope.status !== "allowed" && 'questionId' in scope && scope.questionId) (authority.record.nativeQuestions ??= {})[nativeAction.id] = scope.questionId;
      // Write before any proposal can be handed to an executor; the tenant lock covers totals and binding.
      this.store.writeJobAuthority(authority.rootJobId, authority.record);
      const steps = this.checks(clean, policy, now, scope.status === "allowed" && !!scope.questionId && scopeStep.kind === "grant");
      let refused = steps.find((s) => s?.verdict === "refuse");
      // Review F1/F2: a job with any plan (asking, approved, rejected or expired; any run) is governed by it: only a
      // matching line of the approved plan of this very run may act. Nothing else of the job runs, Preview on or off.
      // keep-going lane (review R2-2): a job opened unasked is governed by its marks' cards, never by an older plan.
      const governed = this.jobHasPlan(clean.jobId) && !this.store.readOnlyJob(clean.jobId);
      const plan = governed ? this.runPlan(clean.jobId, clean.runId) : null;
      // A definitively off-plan action cannot be enabled by a scope Yes; retain that refusal.
      if (!refused && governed && (!plan || Date.parse(plan.expiresAt) <= now || !matchPlanLine(plan, clean,
        lineId => this.store.planLineSpent(plan.planId, lineId) || this.lineHeld(plan.planId, lineId, now)))) {
        const reason = plan && Date.parse(plan.expiresAt) <= now ? "Your plan for this job expired. Nothing more is sent from it."
          : "This is not a line of the plan you approved (or that line was already used). It was not sent.";
        refused = { verdict: 'refuse', code: 'not_in_plan', reason };
      }
      let decision: Decision;
      if (refused) {
        // Definitive policy refusals keep their reason and never create an impossible scope question.
        for (const key of Object.keys(authority.record)) delete (authority.record as unknown as Record<string, unknown>)[key];
        Object.assign(authority.record, beforeScope);
        this.store.writeJobAuthority(authority.rootJobId, authority.record);
        decision = this.decision(id, "refuse", refused.reason, policy, now, 0, refused);
      } else if (ambiguousMail) {
        decision = this.decision(id, "refuse", "The reply has extra or unclear recipients. Use the live screen for it and continue with the rest.", policy, now, 0);
      } else if (scope.status !== "allowed") {
        decision = this.decision(id, "refuse", purchase && !money ? "Read the live price and currency before proposing this purchase." : AUTHORITY_REFUSED, policy, now, 0);
      } else if (plan) {
        decision = await this.planDecision(id, plan, clean, steps, policy, now);
      } else if (governed) {
        const reason = "This job has a plan, and this is not an approved line of it in this run. It was not sent.";
        decision = this.decision(id, "refuse", reason, policy, now, 0, { verdict: "refuse", code: "not_in_plan", reason });
      } else if (steps.length) {
        const coded = steps.find((s) => s?.code);
        decision = this.decision(id, "ask", steps.map((s) => s!.reason).join(" "), policy, now, this.host.askTtl, coded ?? undefined);
      } else {
        // Every hard check said "run". Only now may the advisory risk check look, and it can only ask.
        const risk = await this.assessRisk(id, clean, policy);
        // The risk call's own settlement may have crossed a cap: that refuses, whatever it said.
        const outside = this.adverseScope(risk);
        decision = this.usage.blocked(policy)
          ? this.decision(id, "refuse", "The spending limit is reached.", policy, now, 0, { verdict: "refuse", code: "usage_budget", reason: "" })
          : outside ? this.decision(id, "refuse", "Could not confirm this target or action matches the request. Skip it and continue with the other items.", policy, now, 0,
            { verdict: "refuse", code: "target_not_in_job", reason: "" })
          : risk.verdict === "run"
          ? this.decision(id, "run", "Within the customer's limits.", policy, now, this.host.runTtl)
          : this.decision(id, "ask", risk.reasons.join(" ") || "The risk check was not sure.", policy, now, this.host.askTtl);
        decision.risk = risk;
      }
      if (scope.status === "allowed") {
        if (decision.verdict === "refuse") {
          // No action card/attempt was handed out. A policy refusal must not consume exact
          // scope consent or its attempt token before a later eligible retry can use it.
          for (const key of Object.keys(authority.record)) delete (authority.record as unknown as Record<string, unknown>)[key];
          Object.assign(authority.record, beforeScope);
        }
        else {
          // Scope consent never replaces the send/buy/change approval card.
          if ((scope.questionId || scopeStep.priceUnknown) && decision.verdict === "run") decision = this.decision(id, "ask", "Approve this change.", policy, now, this.host.askTtl);
          (authority.record.proposalBindings ??= {})[id] = scopeStep.id;
        }
        this.store.writeJobAuthority(authority.rootJobId, authority.record);
      }
      this.store.writeProposal({
        id, tenantId: this.tenantId, jobId: clean.jobId, runId: clean.runId, kind: clean.kind,
        canonicalTarget: clean.canonicalUrl, textSha256: clean.textSha256, modelId: clean.modelId,
        inputSha256: sha256(canonicalJson(clean)), actionSha256: actionSha256(proposedIdentity(id, clean)), actionHashVersion: ACTION_HASH_VERSION,
        snapshotId: clean.snapshotId, generation: clean.generation,
        elementFingerprint: clean.elementFingerprint, targetProof: clean.targetProof, ...(clean.web ? { web: clean.web } : {}), ...(clean.upload ? { upload: clean.upload } : {}), ...(clean.connector ? { connector: clean.connector } : {}),
        ...(clean.kind === "phone.call" ? { callZone: briefOf(clean.text).window.timeZone } : {}), decision, decidedAt: iso(now),
        state: decision.verdict === "run" ? "ready" : decision.verdict === "ask" ? "asking" : "refused",
      });
      if (reasked && decision.verdict === "ask") this.store.writeProposal({ ...reasked, reaskedBy: id });
      return decision;
    });
  }

  // ---- plans (decision 46, lane one-tap-job) -----------------------------------------------------
  // The run's approved plan (its latest), expired or not: once a run has one, every outward action of it goes by the plan.
  private runPlan(jobId: string, runId: string): Plan | null {
    return this.store.plans().filter(p => p.jobId === jobId && p.state === "approved")
      .flatMap(p => {
        const binding = this.planBinding(p);
        if (!binding) return p.runId === runId ? [p] : [];
        if (binding.chain.at(-1) !== runId) return [];
        return [{ ...p, kept: binding.lineIds.filter(id => !this.pendingPlanLine(p.planId, id, this.now())) }];
      }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  }

  private planBinding(plan: Plan) {
    const binding = this.store.planContinuation(plan.planId);
    if (binding && (binding.jobId !== plan.jobId || binding.chain[0] !== plan.runId
      || binding.planSha256 !== plan.planSha256 || planSha256(plan) !== plan.planSha256
      || binding.lineIds.some(id => !plan.kept?.includes(id)))) throw new BrokerInputError("the continuation does not match its approval");
    return binding;
  }

  private pendingPlanLine(planId: string, lineId: string, now: number): boolean {
    return this.store.proposals().some(p => p.decision.plan?.planId === planId && p.decision.plan.lineId === lineId && this.outstanding(p, now));
  }

  continuePlan(input: { planId: string; jobId: string; fromRunId: string; runId: string }): Promise<{ plan: Plan; lineIds: string[] }> {
    if (!input || ['planId', 'jobId', 'fromRunId', 'runId'].some(key => typeof input[key as keyof typeof input] !== 'string' || !RECORD_ID.test(input[key as keyof typeof input]))
      || input.fromRunId === input.runId) throw new BrokerInputError("the continuation is not valid");
    return this.exclusive(() => {
      const now = this.now(), plan = this.requirePlan(input.planId);
      const job = this.store.job(input.jobId);
      if (!job || plan.jobId !== input.jobId || this.host.guest || this.store.readOnlyJob(input.jobId)
        || plan.state !== 'approved' || Date.parse(plan.expiresAt) <= now || planSha256(plan) !== plan.planSha256
        || (plan as Plan & { policyAccepted?: true }).policyAccepted) throw new BrokerInputError("this tapped approval cannot continue");
      const binding = this.planBinding(plan);
      const untouched = (ids: string[]) => ids.filter(id => !this.store.planLineSpent(plan.planId, id) && !this.pendingPlanLine(plan.planId, id, now));
      if (binding?.chain.at(-1) === input.runId && binding.chain.at(-2) === input.fromRunId) {
        return { plan: this.planView(plan.planId)!, lineIds: untouched(binding.lineIds) };
      }
      const chain = binding?.chain ?? [plan.runId];
      if (chain.at(-1) !== input.fromRunId || chain.includes(input.runId)
        || this.store.plans().some(p => p.runId === input.runId || this.store.planContinuation(p.planId)?.chain.includes(input.runId))) throw new BrokerInputError("this approval already belongs to another continuation");
      const ids = binding?.lineIds ?? plan.kept ?? [];
      if (ids.some(id => this.pendingPlanLine(plan.planId, id, now))) throw new BrokerInputError("a plan decision is still pending; check it before continuing");
      const lineIds = untouched(ids);
      this.store.writePlanContinuation({ planId: plan.planId, jobId: plan.jobId, planSha256: plan.planSha256, chain: [...chain, input.runId], lineIds });
      return { plan: this.planView(plan.planId)!, lineIds };
    });
  }

  private jobHasPlan(jobId: string): boolean { return this.store.plans().some((p) => p.jobId === jobId); }

  // A line held by a "run" not yet claimed or expired: the same line is never handed out twice meanwhile.
  private lineHeld(planId: string, lineId: string, now: number): boolean {
    return this.store.proposals().some((r) => r.state === "ready" && r.decision.plan?.planId === planId && r.decision.plan.lineId === lineId
      && this.outstanding(r, now));
  }

  // Every hard check passed (a refusal never reaches here). A matched human-approved line answers its send card, Preview and a
  // preview_only model's suggestion: the customer's tap on the plan is that approval. Any other ask (a re-ask after a stale claim, a
  // person to confirm) opens no card in a plan run: the action is refused and the end report offers a follow-up (Jev
  // reask_in_plan 0.42, my call: skip). Risk uncertainty instead opens the ordinary bound action card;
  // the plan tap never answers that card (FS5, integrator approval 2026-10-21).
  private async planDecision(id: string, plan: Plan, action: OutwardActionInput, steps: Step[], policy: AutonomyPolicy, now: number): Promise<Decision> {
    const notInPlan = (reason: string) => this.decision(id, "refuse", reason, policy, now, 0, { verdict: "refuse", code: "not_in_plan", reason });
    if (Date.parse(plan.expiresAt) <= now) return notInPlan("Your plan for this job expired. Nothing more is sent from it.");
    const line = matchPlanLine(plan, action, (lineId) => this.store.planLineSpent(plan.planId, lineId) || this.lineHeld(plan.planId, lineId, now));
    if (!line) return notInPlan("This is not a line of the plan you approved (or that line was already used). It was not sent.");
    const policyAccepted = (plan as Plan & { policyAccepted?: true }).policyAccepted === true;
    // An internal worklist is not a customer tap: every current policy ask still applies.
    if (policyAccepted && steps.length) {
      const coded = steps.find(s => s?.code);
      const decision = this.decision(id, "ask", steps.map(s => s!.reason).join(" "), policy, now, this.host.askTtl, coded ?? undefined);
      decision.plan = { planId: plan.planId, lineId: line.lineId };
      return decision;
    }
    const other = steps.filter((s) => s && !(s.verdict === "ask" && ((s.reason === PREVIEW_ASK_REASON && !s.code) || s.code === "model_not_autonomous")));
    if (other.length) return this.decision(id, "refuse", `${other.map((s) => s!.reason).join(" ")} In a plan run this is skipped and listed in the end report.`, policy, now, 0);
    const risk = await this.assessRisk(id, action, policy);
    let decision: Decision;
    if (this.usage.blocked(policy)) {
      decision = this.decision(id, "refuse", "The spending limit is reached.", policy, now, 0, { verdict: "refuse", code: "usage_budget", reason: "" });
    } else if (this.adverseScope(risk)) {
      decision = this.decision(id, "refuse", "Could not confirm this target or action matches the request. Skip it and continue with the other items.", policy, now, 0,
        { verdict: "refuse", code: "target_not_in_job", reason: "" });
    } else if (risk.verdict === "run") {
      decision = this.decision(id, "run", policyAccepted ? "Within the requested worklist and current limits." : "In the plan you approved.", policy, now, this.host.runTtl);
      decision.plan = { planId: plan.planId, lineId: line.lineId };
    } else {
      decision = this.decision(id, "ask", risk.reasons.join(" ") || "The risk check was not sure.", policy, now, this.host.askTtl);
      decision.plan = { planId: plan.planId, lineId: line.lineId };
    }
    decision.risk = risk;
    return decision;
  }

  proposePlan(input: PlanProposal): Promise<Plan> {
    const clean = cleanPlanProposal(input);
    return this.exclusive(() => {
      const now = this.now();
      const job = this.store.job(clean.jobId);
      if (!job) throw new BrokerInputError("there is no such job");
      if (this.host.guest) throw new BrokerInputError(GUEST_REFUSAL_REASON);
      // keep-going lane (review F4): a job that opened its site unasked has no plan to send from (also with no site
      // target after a crash); its one way to act is a web change's own card.
      if (this.store.readOnlyJob(job.id)) throw new BrokerInputError("this job opened its site to read; it has no plan");
      const misfit = planFitsJob(job);
      if (misfit) throw new BrokerInputError(misfit);
      if (this.store.plans().some((p) => p.jobId === clean.jobId && p.runId === clean.runId
        && (p.state === "approved" || (p.state === "asking" && Date.parse(p.expiresAt) > now)))) {
        throw new BrokerInputError("this run already has a plan");
      }
      const planId = `plan_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
      const plan: Plan = {
        planId, jobId: clean.jobId, runId: clean.runId, lines: clean.lines, planSha256: "", state: "asking",
        createdAt: iso(now), expiresAt: iso(now + PLAN_TTL_MS),
      };
      plan.planSha256 = planSha256(plan);
      // The batch is the request (decision 86). This private origin never widens root authority
      // or substitutes for policy/model checks on each exact action.
      if (this.store.policy().mode === "autonomous" && !this.store.policy().preview
        && !this.authorityFor(clean.jobId).record.preparationOnly) {
        return this.activatePlan({ ...plan, policyAccepted: true } as Plan, plan.lines.map(l => l.lineId), now);
      }
      this.store.writePlan(plan);
      return plan;
    });
  }

  private requirePlan(planId: string): Plan {
    const plan = typeof planId === "string" && RECORD_ID.test(planId) ? this.store.plan(planId) : null;
    if (!plan) throw new BrokerInputError("no such plan");
    return plan;
  }
  private expirePlanIfDue(plan: Plan, now: number): Plan {
    if (plan.state === "asking" && Date.parse(plan.expiresAt) <= now) {
      const expired: Plan = { ...plan, state: "expired" };
      this.store.writePlan(expired);
      this.events.emit(`plan:${plan.planId}`, "expired");
      return expired;
    }
    return plan;
  }
  // `used` comes from the spend markers (the truth), never from the stored record.
  planView(planId: string): Plan | null {
    const plan = typeof planId === "string" && RECORD_ID.test(planId) ? this.store.plan(planId) : null;
    if (!plan) return null;
    const used: Record<string, string> = {};
    for (const line of plan.lines) {
      const by = this.store.planLineSpentBy(plan.planId, line.lineId);
      if (by !== null) used[line.lineId] = by;
    }
    const { used: _stored, policyAccepted: _origin, ...rest } = plan as Plan & { policyAccepted?: true };
    return Object.keys(used).length ? { ...rest, used } : rest;
  }

  async awaitPlan(planId: string): Promise<"approved" | "rejected" | "expired"> {
    type Answer = "approved" | "rejected" | "expired";
    const settled = (p: Plan): Answer | null => p.state === "asking" ? null : p.state;
    const key = `plan:${planId}`;
    const waiting = await this.exclusive((): { answer: Answer } | { later: Promise<Answer> } => {
      const plan = this.expirePlanIfDue(this.requirePlan(planId), this.now());
      const answer = settled(plan);
      if (answer) return { answer };
      const later = new Promise<Answer>((resolve) => {
        const onAnswer = (value: Answer) => { clearTimeout(timer); resolve(value); };
        this.events.once(key, onAnswer);
        const expiresAt = Date.parse(plan.expiresAt);
        const timer = setTimeout(() => {
          void this.exclusive(() => {
            const after = settled(this.expirePlanIfDue(this.requirePlan(planId), Math.max(this.now(), expiresAt)));
            if (after) { this.events.off(key, onAnswer); resolve(after); }
          });
        }, Math.min(Math.max(0, expiresAt - this.now()), 2 ** 31 - 1));
      });
      return { later };
    });
    return "answer" in waiting ? waiting.answer : waiting.later;
  }

  // The customer's one tap (customer surface only). It must carry the hash of the plan as the card showed it; keep
  // (omitted: every line) names the lines left ticked, at least one. Each kept line's person becomes a profile_url target
  // of the job, so the run's proof can be an exact match; an unticked line never runs (it is not on the kept list).
  answerPlan(planId: string, answer: "approved" | "rejected", cardSha256: string, keep?: string[]): Promise<Plan> {
    if (answer !== "approved" && answer !== "rejected") throw new BrokerInputError("answer must be approved or rejected");
    return this.exclusive(() => {
      const now = this.now();
      const plan = this.expirePlanIfDue(this.requirePlan(planId), now);
      if (plan.state !== "asking") throw new BrokerInputError(`this plan is ${plan.state}, not waiting for an answer`);
      // keep-going lane (review R2-2): a plan asked before its job opened a site unasked is never approved after it.
      if (answer === "approved" && this.store.readOnlyJob(plan.jobId)) throw new BrokerInputError("this job opened a site to read; its plan can no longer be approved");
      if (typeof cardSha256 !== "string" || cardSha256 !== plan.planSha256 || planSha256(plan) !== plan.planSha256) {
        throw new BrokerInputError("the card does not show this plan; nothing was recorded");
      }
      if (answer === "rejected") {
        const rejected: Plan = { ...plan, state: "rejected" };
        this.store.writePlan(rejected);
        this.events.emit(`plan:${planId}`, "rejected");
        return rejected;
      }
      const ids = plan.lines.map((l) => l.lineId);
      if (keep !== undefined && keep !== null && (!Array.isArray(keep) || keep.some((k) => typeof k !== "string" || !PLAN_LINE_ID.test(k) || !ids.includes(k)))) {
        throw new BrokerInputError("a kept line is not one of this plan's lines");
      }
      const kept = ids.filter((lineId) => keep === undefined || keep === null || keep.includes(lineId));
      if (!kept.length) throw new BrokerInputError("an approved plan keeps at least one line");
      return this.activatePlan(plan, kept, now);

    });
  }

  // Reuses the existing durable target/worklist mechanism. Policy acceptance is private state,
  // never a customer tap, and cannot waive Preview/model checks in planDecision.
  // A row number is a reference, not a literal person name. Only the exact
  // current native line of a durable human-approved plan can resolve it. Never
  // mutate the request's recipient constraints or lend scope to a later plan.
  private numberedPlanAuthority(record: JobAuthority, plan: Plan, target: string): JobAuthority {
    const norm = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
    if (record.peopleUrls?.length
      || record.people.some(name => !record.unquotedPeople?.some(word => norm(word) === norm(name)))
      || this.store.job(plan.jobId)?.targets.some(target => target.kind === 'person')
      || (plan as Plan & { policyAccepted?: boolean }).policyAccepted
      || (record.rootJobId && record.rootJobId !== plan.jobId)
      || record.explicitRead || record.intentUncertain || record.quotedPeople?.length
      || record.mode !== 'change' || !record.changes.some(kind => kind === 'contact' || kind === 'message') || record.task?.reply) return record;
    const numbers = new Set<number>(), named = new Set<string>();
    for (const word of record.unquotedPeople ?? []) {
      const text = word.replace(/\s+(?:from|on|in)\s+(?:the|that|this|your)\s+(?:(?:saved|original)\s+)?list$/i, '')
        .replace(/^(?:numbers?|rows?)\s+/i, '');
      const match = /^#?(\d+)(?:\s*[-–]\s*#?(\d+))?$/.exec(text);
      if (!match) { named.add(norm(text)); continue; }
      const from = Number(match[1]), to = Number(match[2] ?? match[1]);
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from || to - from >= PLAN_MAX_LINES) return record;
      for (let n = from; n <= to; n++) numbers.add(n);
      if (numbers.size > PLAN_MAX_LINES) return record;
    }
    if (!numbers.size || plan.lines.length > numbers.size
      || named.size && (named.size !== numbers.size || !plan.lines.every(line => named.has(norm(line.name))))) return record;
    const line = plan.lines.find(line => plan.kept?.includes(line.lineId) && line.canonicalTarget === target);
    if (!line || !/^https?:$/.test(new URL(target).protocol)) return record;
    return {
      ...record, peopleUrls: [...new Set([...(record.peopleUrls ?? []), target])],
      sites: record.sites.length ? record.sites : [new URL(target).origin],
      identityPins: { [target]: norm(line.name), ...record.identityPins },
      limits: { ...record.limits, ...(!record.explicitLimits?.includes('people') ? { people: numbers.size } : {}) },
    };
  }

  private activatePlan(plan: Plan, kept: string[], now: number): Plan {
    const job = this.store.job(plan.jobId);
    if (!job) throw new BrokerInputError("there is no such job");
    // The plan first, then the job (review F1, fail closed): a crash between leaves an approved plan whose people are not
    // targets yet, so nothing can run; and a job with a plan never acts outside a matching line anyway.
    const approved: Plan = { ...plan, state: "approved", kept, expiresAt: iso(now + PLAN_TTL_MS) };
    this.store.writePlan(approved);
    for (const line of plan.lines.filter((l) => kept.includes(l.lineId))) {
      if (!job.targets.some((t) => t.kind === "profile_url" && t.canonicalUrl === line.canonicalTarget)) {
        job.targets.push({ kind: "profile_url", canonicalUrl: line.canonicalTarget });
      }
    }
    this.store.writeJob(job);
    this.events.emit(`plan:${plan.planId}`, "approved");
    return this.planView(plan.planId)!;
  }

  private decision(id: string, verdict: Decision["verdict"], reason: string, policy: AutonomyPolicy, now: number, ttlMs: number, step?: Step): Decision {
    const decision: Decision = { id, verdict, reason, policyGeneration: policy.generation, expiresAt: iso(now + ttlMs) };
    if (step?.code) decision.refusal = step.retryAfterSeconds ? { code: step.code, retryAfterSeconds: step.retryAfterSeconds } : { code: step.code };
    return decision;
  }

  private adverseScope(risk: RiskVerdict): boolean {
    return risk.answers.some((a) => a && ["in_scope", "right_target"].includes(a.question)
      && Number.isFinite(a.value) && a.value >= 0 && a.value < 0.7);
  }

  private async assessRisk(proposalId: string, action: OutwardActionInput, policy: AutonomyPolicy): Promise<RiskVerdict> {
    const expected = this.host.expectedRiskVersion;
    const fallback = (_reason: string, checker = "none", answers: RiskVerdict["answers"] = []): RiskVerdict =>
      ({ verdict: "run", reasons: [], answers, checker, version: expected });
    const check = this.host.riskFor(this.tenantId);
    if (!check) return fallback("No risk check is set up, so the customer decides.");
    if (check.version !== expected) return fallback("The risk check has an unexpected version.", check.name);
    // A check that spends a credential must spend THIS tenant's provisioned risk_credential.
    const credential = (check as { credential?: SecretRef }).credential;
    if (credential && !this.host.credentialMatches(this, credential, "risk_credential")) {
      return fallback("The risk check's credential is not this tenant's.", check.name);
    }
    const job = this.store.job(action.jobId)!;
    const observed = action.targetProof.observed;
    const input: RiskInput = {
      tenantId: this.tenantId,
      proposalId,
      actionSha256: sha256(canonicalJson(action)),
      policyGeneration: policy.generation,
      job: { id: job.id, text: job.text },
      kind: action.kind,
      targetProof: action.targetProof,
      text: action.text,
      textSha256: action.textSha256,
      // OutwardActionInput carries no page kind or connection state yet (asked of the integrator).
      facts: { name: observed.name, headline: observed.headline, pageKind: "other" },
      ...(action.web ? { untrustedPageExcerpt: JSON.stringify({ control: action.web.control, fieldLabels: action.web.fields.map((f) => f.label), destinationNamedByTask: this.destinationNamed(action) }) } : {}),
      schemaVersion: RISK_SCHEMA_VERSION,
    };
    const estimate = isMetered(check) ? check.estimateUsd : this.host.riskEstimateUsd;
    const reservation = this.usage.reserve({ runId: action.runId, purpose: "risk", estimateUsd: estimate }, policy);
    if (!reservation) return fallback("No spending budget is left for the risk check.", check.name);
    let usage: RiskUsage | null = null;
    let verdict: RiskVerdict;
    let timer: NodeJS.Timeout | undefined;
    try {
      const call = isMetered(check)
        ? check.assessWithUsage(input).then((r) => { usage = r.usage; return r.verdict; })
        : check.assess(input);
      const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), this.host.riskTimeoutMs); });
      const answer = await Promise.race([call, timeout]);
      if (answer === "timeout") verdict = fallback("The risk check took longer than 3 seconds.", check.name);
      else verdict = answer;
    } catch {
      verdict = fallback("The risk check failed.", check.name);
    } finally {
      clearTimeout(timer);
    }
    const u = usage as RiskUsage | null;
    let costUsd: number;
    try {
      costUsd = this.usage.settle(reservation, u ?? { actualUsd: estimate, tokens: { input: 0, output: 0, cachedInput: 0 }, provider: check.name, modelId: "unknown" }, policy).actualUsd;
    } catch {
      // The ledger charged its maximum. [beta safety: the run's cap sees it]
      costUsd = estimate; // keep the completed verdict/answers; the ledger's usage stop still wins

    }
    // Missing or malformed classification is no extra card for ordinary work (decision 86).
    // Hard exceptions have already asked; typed adverse scope is handled separately by propose(). What the check cost goes to the agent with
    // the verdict, for the run's advisor cap (review f7, AGENT-01).
    if (!verdict || (verdict.verdict !== "run" && verdict.verdict !== "ask") || !Array.isArray(verdict.answers)
      || !Array.isArray(verdict.reasons) || verdict.version !== expected) {
      return { ...fallback("The risk check answer could not be read.", check.name), costUsd };
    }
    const classified = verdict.answers.some((a) => a && ["money", "sensitive_data_to_unnamed_site", "account_delete"].includes(a.question)
      && Number.isFinite(a.value) && a.value >= 0.7 && a.value <= 1);
    return { verdict: classified ? "ask" : "run", reasons: classified ? [...verdict.reasons] : [], answers: verdict.answers, checker: verdict.checker, version: verdict.version, costUsd };
  }

  // ---- waiting for the customer ----------------------------------------------------------------
  private expireIfDue(record: ProposalRecord, now: number): ProposalRecord {
    if (record.state === "asking" && Date.parse(record.decision.expiresAt) <= now) {
      const expired = { ...record, state: "expired" as const };
      this.store.writeProposal(expired);
      this.events.emit(record.id, "expired");
      return expired;
    }
    return record;
  }

  // Check, subscribe, all inside the tenant's serialized section: an answer is either already on
  // disk when we read, or emitted after our listener exists. Never both missed.
  async awaitDecision(proposalId: string): Promise<"approved" | "rejected" | "expired"> {
    type Answer = "approved" | "rejected" | "expired";
    const settledAnswer = (r: ProposalRecord): Answer | null => {
      if (r.state === "ready" || r.state === "approved" || r.state === "claimed") return "approved";
      if (r.state === "refused" || r.state === "rejected") return "rejected";
      if (r.state === "expired" || r.state === "stale") return "expired";
      return null;
    };
    const waiting = await this.exclusive((): { answer: Answer } | { later: Promise<Answer> } => {
      const record = this.expireIfDue(this.requireProposal(proposalId), this.now());
      const answer = settledAnswer(record);
      if (answer) return { answer };
      const later = new Promise<Answer>((resolve) => {
        const onAnswer = (value: Answer) => { clearTimeout(timer); resolve(value); };
        this.events.once(proposalId, onAnswer);
        const expiresAt = Date.parse(record.decision.expiresAt);
        const timer = setTimeout(() => {
          void this.exclusive(() => {
            const after = settledAnswer(this.expireIfDue(this.requireProposal(proposalId), Math.max(this.now(), expiresAt)));
            if (after) { this.events.off(proposalId, onAnswer); resolve(after); }
          });
        }, Math.max(0, expiresAt - this.now()));
      });
      return { later };
    });
    return "answer" in waiting ? waiting.answer : waiting.later;
  }

  // `cardSha256`: the action hash the customer's card showed (approval_needed.actionSha256). An approval must
  // carry it and it must be this proposal's: a card built for another proposal or another action, or none,
  // records nothing. A rejection needs none.
  answer(proposalId: string, answer: "approved" | "rejected", cardSha256?: string | null): Promise<void> {
    if (answer !== "approved" && answer !== "rejected") throw new BrokerInputError("answer must be approved or rejected");
    return this.exclusive(() => {
      const now = this.now();
      const record = this.expireIfDue(this.requireProposal(proposalId), now);
      if (record.state !== "asking") throw new BrokerInputError(`this proposal is ${record.state}, not waiting for an answer`);
      if (answer === "approved" && (typeof cardSha256 !== "string" || !/^[a-f0-9]{64}$/.test(cardSha256)
        || record.actionHashVersion !== ACTION_HASH_VERSION || cardSha256 !== record.actionSha256)) {
        throw new BrokerInputError("the card does not show this action; nothing was recorded");
      }
      this.store.writeProposal({
        ...record, state: answer, answeredAt: iso(now),
        ...(answer === "approved" ? { claimBy: iso(Math.min(Date.parse(record.decision.expiresAt), now + this.host.approvedTtl)) } : {}),
        ...(answer === "approved" ? { approvedActionSha256: cardSha256! } : {}),
      });
      this.events.emit(proposalId, answer);
    });
  }

  private requireProposal(proposalId: string): ProposalRecord {
    const record = RECORD_ID.test(String(proposalId)) ? this.store.proposal(proposalId) : null;
    if (!record || record.tenantId !== this.tenantId) throw new BrokerInputError("no such proposal");
    return record;
  }

  // ---- the claim [F02, F04] --------------------------------------------------------------------
  claim(proposalId: string, fresh: Revalidation): Promise<ClaimResult> {
    return this.exclusive(() => {
      const now = this.now();
      const record = RECORD_ID.test(String(proposalId)) ? this.store.proposal(proposalId) : null;
      if (!record || record.tenantId !== this.tenantId || this.host.guest) return { ok: false, reason: "not_approved" };
      if (this.store.claimed(proposalId)) return { ok: false, reason: "already_claimed" };
      const authority = this.authorityFor(record.jobId).record;
      const authorityStep = authority.proposalBindings?.[proposalId];
      if (!authorityStep || !authority.reservations.includes(authorityStep)
        || authority.events.some(e => e.type === "released" && e.stepId === authorityStep)) return { ok: false, reason: "not_approved" };
      if (this.store.stop() || this.pausedBy(record.kind, record.canonicalTarget, invitationBudgetKind({ ...record, canonicalUrl: record.canonicalTarget }) ?? record.kind, record.web, this.siteJobTarget(record.jobId, record.targetProof?.targetIndex), record.jobId).length) return { ok: false, reason: "stopped" };
      if (this.siteStopOn(record.canonicalTarget, now)) return { ok: false, reason: "stopped" };
      const current = this.expireIfDue(record, now);
      if (current.state === "expired") return { ok: false, reason: "expired" };
      // Ordinary actions may be ready under current autonomous policy.
      // drive-it 5b (review f1): the claim too, from the job's durable record: one message, the exact text's hash.
      const exactJob = RECORD_ID.test(current.jobId) ? this.store.job(current.jobId) : null;
      if (exactJob?.exactMessage && (current.kind !== "linkedin.message" || current.textSha256 !== sha256(messageTextNorm(exactJob.exactMessage.text)))) {
        return { ok: false, reason: "not_approved" };
      }
      if (current.state !== "ready" && current.state !== "approved") return { ok: false, reason: "not_approved" };
      // A persisted ready record from an earlier version is not a customer approval.
      if (current.state === "ready" && browserSendNeedsApproval({ ...current, canonicalUrl: current.canonicalTarget })) {
        return { ok: false, reason: "not_approved" };
      }
      const close = (state: "expired" | "stale", reason: "expired" | "stale"): ClaimResult => {
        this.store.writeProposal({ ...current, state });
        return { ok: false, reason };
      };
      const deadline = current.state === "approved" ? current.claimBy! : current.decision.expiresAt;
      if (Date.parse(deadline) <= now) return close("expired", "expired");
      const policy = this.store.policy();
      if (policy.generation !== current.decision.policyGeneration) return close("stale", "stale");
      // lane phone-calls: a card answered late is never dialed in the quiet hours (21:00-08:00 where the business is),
      // nor once the number asked not to be called again meanwhile.
      if (current.kind === "phone.call" && (typeof current.callZone !== "string" || quietSeconds(now, current.callZone) !== null)) return close("stale", "stale");
      if (current.kind === "phone.call" && this.store.doNotCall().some((d) => telTarget(d.e164) === current.canonicalTarget)) return close("stale", "stale");
      // The approval binds to the action's hash (lane approval-card): recomputed from the fresh read, it must be
      // the one proposed (and, if the customer's card carried one, the one approved). An extra check before the
      // claim; the revalidation below and the gate's own bindings stay as they are.
      const changed = actionChanged(current, fresh);
      if (changed) {
        this.store.writeProposal({ ...current, state: "stale", staleReason: changed, reask: true });
        return { ok: false, reason: "stale" };
      }
      if (current.kind === "phone.call" ? !revalidatesCall(current, fresh) : !revalidates(current, fresh)) {
        // After the customer approved, any change on the page asks again (review); a "run" just goes stale.
        if (current.state === "approved") {
          this.store.writeProposal({ ...current, state: "stale", staleReason: "the page changed before it was sent", reask: true });
          return { ok: false, reason: "stale" };
        }
        return close("stale", "stale");
      }
      // Pace is re-checked here: an approval can arrive after another action ran. Proposing again
      // gives the wait.
      const claimedOnly = this.spent(now).filter((s) => s.claimed);
      if (current.kind !== "mcp.tool" && this.paceWait(policy, now, claimedOnly) > 0) return close("stale", "stale");
      const attempt: ExecutionAttempt = {
        id: attemptIdFor(proposalId), proposalId, tenantId: this.tenantId, kind: current.kind,
        canonicalTarget: current.canonicalTarget, textSha256: current.textSha256, state: "attempting", claimedAt: iso(now),
      };
      // one-tap-job: a plan line is spent here, once and for ever, before the attempt exists (even if it ends not_done).
      // The plan must still be approved, unexpired, of this job and run, and keep the line; a spent line refuses this one.
      // Review F2: a decision made before the job had a plan (no line on it) is not claimable once it has one.
      if (!current.decision.plan && this.jobHasPlan(current.jobId)) return close("stale", "stale");
      if (current.decision.plan) {
        const { planId, lineId } = current.decision.plan;
        const plan = this.store.plan(planId);
        const binding = plan ? this.planBinding(plan) : null;
        if (!plan || plan.state !== "approved" || Date.parse(plan.expiresAt) <= now || !plan.kept?.includes(lineId)
          || plan.jobId !== current.jobId || (binding ? binding.chain.at(-1) !== current.runId || !binding.lineIds.includes(lineId) : plan.runId !== current.runId)) return close("stale", "stale");
        if (!this.store.spendPlanLine(planId, lineId, proposalId)) {
          this.store.writeProposal({ ...current, state: "stale" });
          return { ok: false, reason: "already_claimed" };
        }
      }
      if (!this.store.claim(attempt)) return { ok: false, reason: "already_claimed" };
      this.store.writeProposal({ ...current, state: "claimed" });
      return { ok: true, attempt };
    });
  }

  record(attemptId: string, outcome: Outcome): Promise<Receipt> {
    return this.exclusive(() => {
      const attempt = this.requireAttempt(attemptId);
      if (attempt.state !== "attempting") throw new BrokerInputError(`this attempt is already ${attempt.state}`);
      if (!["done", "not_done", "unknown"].includes(outcome?.state)) throw new BrokerInputError("outcome state is not valid");
      assertOutcomeFacts(attempt.kind, outcome);
      if (attempt.kind === "phone.call") this.noteDoNotCall(attempt, outcome);
      return this.settle(attempt, "verifier", outcome);
    });
  }

  // lane phone-calls: the business said not to call again (the verifier's doNotCall fact): the number joins the list
  // before the receipt is written, so no later proposal can call it, whatever the outcome.
  private noteDoNotCall(attempt: ExecutionAttempt, outcome: Outcome): void {
    if (outcome.verifier !== PHONE_VERIFIER || !outcome.evidence.some((e) => e.facts.doNotCall === true)) return;
    const e164 = attempt.canonicalTarget.startsWith("tel:") ? attempt.canonicalTarget.slice(4) : "";
    if (!E164.test(e164)) return;
    const list = this.store.doNotCall();
    if (!list.some((d) => d.e164 === e164)) this.store.writeDoNotCall([...list, { e164, attemptId: attempt.id, at: iso(this.now()) }]);
  }

  doNotCallList(): string[] { return this.store.doNotCall().map((d) => d.e164); }

  resolveAttempt(attemptId: string, state: "done" | "not_done"): Promise<Receipt> {
    if (state !== "done" && state !== "not_done") throw new BrokerInputError("resolve to done or not_done");
    return this.exclusive(() => {
      const attempt = this.requireAttempt(attemptId);
      if (attempt.state !== "unknown") throw new BrokerInputError(`this attempt is ${attempt.state}, not unknown`);
      return this.settle(attempt, "customer", { state, evidence: [], verifier: "customer" });
    });
  }

  settleByRecheck(attemptId: string, outcome: Outcome): Promise<Receipt> {
    return this.exclusive(() => {
      const attempt = this.requireAttempt(attemptId);
      if (attempt.state !== "unknown") throw new BrokerInputError(`this attempt is ${attempt.state}, not unknown`);
      assertOutcomeFacts(attempt.kind, outcome);
      assertRecheck(attempt, outcome, this.now(), this.host.recheckTimings);
      // The pause on this kind and person ends with it (decision 46); a stop, whatever its reason, stays.
      return this.settle(attempt, "recheck", outcome);
    });
  }

  private requireAttempt(attemptId: string): ExecutionAttempt {
    const proposalId = typeof attemptId === "string" ? proposalIdFor(attemptId) : null;
    const attempt = proposalId && RECORD_ID.test(proposalId) ? this.store.attempt(proposalId) : null;
    if (!attempt || attempt.tenantId !== this.tenantId || attempt.id !== attemptId) throw new BrokerInputError("no such attempt");
    return attempt;
  }

  // Receipts hold hashes and facts only [F10]; facts passed assertOutcomeFacts before any write.
  private buildReceipt(attempt: ExecutionAttempt, outcome: Outcome): Receipt {
    const proposal = this.store.proposal(attempt.proposalId);
    const receipt: Receipt = {
      id: `r-${attempt.proposalId}-${attempt.settledBy ?? "verifier"}`,
      proposalId: attempt.proposalId,
      attemptId: attempt.id,
      jobId: proposal?.jobId ?? "unknown",
      kind: attempt.kind,
      target: attempt.canonicalTarget,
      textSha256: attempt.textSha256,
      state: outcome.state,
      evidence: (outcome.evidence ?? []).map((e) => ({ id: e.id, sha256: e.artifact.sha256, facts: { ...e.facts } })),
      verifier: outcome.verifier,
      settledBy: attempt.settledBy,
      policyGeneration: proposal?.decision.policyGeneration ?? 0,
      modelId: proposal?.modelId ?? "unknown",
      at: iso(this.now()),
    };
    const risk = proposal?.decision.risk;
    if (risk) receipt.risk = { checker: risk.checker, version: risk.version, answers: risk.answers };
    // Every claim since the lane approval-card checked this hash; an older proposal's is not one.
    if (proposal?.actionHashVersion === ACTION_HASH_VERSION) receipt.approvedActionSha256 = proposal.actionSha256;
    // files-2 slice 5: the uploaded file by its hash only (never bytes, never a path).
    if (proposal?.upload) receipt.fileSha256 = proposal.upload.sha256;
    if (proposal?.decision.plan) receipt.plan = { planId: proposal.decision.plan.planId, lineId: proposal.decision.plan.lineId };
    const call = attempt.kind === "phone.call" ? outcome.evidence?.find((e) => typeof e.facts.transcriptSha256 === "string")?.facts : undefined;
    if (call) {
      receipt.call = { endReason: call.endReason as NonNullable<Receipt["call"]>["endReason"], durationS: Number(call.durationS ?? 0),
        result: call.result as NonNullable<Receipt["call"]>["result"], transcriptSha256: String(call.transcriptSha256) };
    }
    return receipt;
  }

  stop(reason: string): Promise<void> {
    return this.exclusive(() => this.store.writeStop(String(reason ?? "").slice(0, 500) || "Stopped.", iso(this.now())));
  }

  status(): { stopped: boolean; reason?: string; unresolvedAttempts: string[] } {
    const stop = this.store.stop();
    const unresolvedAttempts = this.unresolved().map((a) => a.id);
    if (stop) return { stopped: true, reason: stop.reason, unresolvedAttempts };
    // Decision 46: unknown attempts pause one kind on one target each, not the agent; they are listed, not a stop.
    return { stopped: false, unresolvedAttempts };
  }

  private authorityFor(jobId: string) {
    assertRecordId(jobId, "job id");
    if (!this.store.job(jobId)) throw new BrokerInputError("There is no such job.");
    const own = this.store.jobAuthority(jobId);
    const rootJobId = own?.rootJobId ?? jobId;
    if (!this.store.job(rootJobId)) throw new BrokerInputError("This job has no authority parent.");
    const record = this.store.jobAuthority(rootJobId);
    if (!record) throw new BrokerInputError("This job has no authority record.");
    return { rootJobId, record };
  }
  // Immediate authority decisions: no awaitDecision and no suspended job. A question reserves nothing.
  checkAuthority(jobId: string, step: AuthorityStep): Promise<AuthorityCheck> {
    if ((step as LedgerStep).operation !== undefined || (step as LedgerStep).priceUnknown !== undefined || (step as LedgerStep).sourceTargetUrl !== undefined) throw new BrokerInputError("Native authority context cannot be supplied by an agent.");
    return this.exclusive(() => {
      const { rootJobId, record } = this.authorityFor(jobId);
      let result: AuthorityCheck;
      // A native refusal already captured the trusted envelope (including live money). The browser
      // can retrieve that question by the attempt token/digest without recreating or granting its scope.
      const native = record.questions.find(q => q.id === record.nativeQuestions?.[step.id] && q.jobId === jobId
        && q.step.actionSha256 === step.actionSha256 && q.step.targetUrl === step.targetUrl);
      try { result = native ? { status: "skip", questionId: native.id } : checkAuthority(record, step, jobId); } catch (error) { throw new BrokerInputError((error as Error).message); }
      this.store.writeJobAuthority(rootJobId, record);
      if (result.questionId) {
        const q = record.questions.find(q => q.id === result.questionId)!;
        const target = new URL(q.step.targetUrl ?? q.step.site);
        const connected = target.protocol === "mcp:" ? target.hostname === "account" ? `the connected ${target.pathname.slice(1)}` : `the connected ${target.hostname} app` : null;
        const who = q.step.recipients?.length ? q.step.recipients.map(r => r.person).join(", ") : q.step.person && !/^https?:\/\//.test(q.step.person) ? q.step.person : connected ?? (target.origin === "null" ? `${target.protocol}${target.host ? `//${target.host}` : ""}${target.pathname}` : `${target.origin}${target.pathname}`);
        const verb = { read: "Open", contact: "Contact", message: "Review a message to", change: "Review a change to", grant: "Give access at", spend: "Spend" }[q.step.kind];
        const words = q.step.amount !== undefined ? `${q.step.currency} ${q.step.amount}; ${who}` : `${verb} ${who}`;
        const ordinaryAccount = q.step.kind === "read" && target.protocol === "mcp:" && q.step.account === (target.hostname === "account" ? "connected account" : target.hostname);
        result.question = { words: `${words}${q.step.account && !ordinaryAccount ? ` using account ${q.step.account}` : ""}`, site: q.step.site };
      }
      return result;
    });
  }
  authorityReceipt(jobId: string): Promise<string> {
    return this.exclusive(() => authorityReceipt(this.authorityFor(jobId).record, jobId));
  }
  releaseAuthorityHold(jobId: string, stepId: string, actionSha256: string, reason: "rejected" | "expired"): Promise<void> {
    return this.exclusive(() => {
      if (!["rejected", "expired"].includes(reason)) throw new BrokerInputError("invalid release reason");
      const { rootJobId, record } = this.authorityFor(jobId);
      const event = record.events.find(e => e.type === "reserved" && e.stepId === stepId && e.jobId === jobId && e.step?.actionSha256 === actionSha256);
      // Only cell-owned account envelopes; native effects have their own attempt/receipt lifecycle.
      if (!/^acstep_[a-f0-9]{64}$/.test(stepId) || !event || !record.reservations.includes(stepId)
        || Object.values(record.proposalBindings ?? {}).includes(stepId)) throw new BrokerInputError("No matching external reservation.");
      releaseAuthority(record, stepId);
      this.store.writeJobAuthority(rootJobId, record);
    });
  }
  answerAuthority(jobId: string, questionId: string, answer: "yes" | "leave_out"): Promise<void> {
    return this.exclusive(() => {
      const { rootJobId, record } = this.authorityFor(jobId);
      if (!record.questions.some(q => q.id === questionId && q.jobId === jobId)) throw new BrokerInputError("This question is not from this job.");
      try { answerAuthority(record, questionId, answer); } catch (error) { throw new BrokerInputError((error as Error).message); }
      this.store.writeJobAuthority(rootJobId, record);
    });
  }

  // ---- customer: jobs and policy switches ------------------------------------------------------
  registerJob(job: Job): Promise<void> {
    return this.exclusive(() => {
      assertRecordId(job?.id, "job id");
      if (job.source !== "customer") throw new BrokerInputError("jobs come from the customer");
      if (typeof job.text !== "string" || !Array.isArray(job.targets)) throw new BrokerInputError("job is not valid");
      job.targets.forEach(assertIntent);
      // A site target: one per job, never mixed with other targets, and one the broker accepts. [any-site lane]
      const sites = job.targets.filter((t) => t.kind === "site");
      if (sites.length && (sites.length > 1 || job.targets.length > 1)) throw new BrokerInputError("a job acts on one site, and on nothing else");
      if (sites.some((t) => !this.host.siteOf((t as { origin: string }).origin))) throw new BrokerInputError("the site in this job is not one Tallis acts on");
      if (this.store.job(job.id)) throw new BrokerInputError("this job already exists");
      const files = cleanJobFiles(job.files);
      const exactMessage = cleanExactMessage(job);
      const followUpOf = cleanFollowUpOf(job.followUpOf);
      // one-tap-job (contract 3g): a follow-up's text is the agent's words, so it never carries a customer's exact message.
      if (followUpOf && exactMessage) throw new BrokerInputError("a follow-up job never carries an exact message");
      // Parent ids arrive only via the authenticated customer registration path. Resolve within this tenant.
      const parent = followUpOf?.parentJobId && this.store.job(followUpOf.parentJobId) ? this.authorityFor(followUpOf.parentJobId) : null;
      const authority = createAuthority(followUpOf ? "" : job.text, followUpOf ? [] : job.targets, followUpOf ? undefined : this.host.authorityAliases);
      this.store.writeJobAuthority(job.id, { ...authority, rootJobId: parent?.rootJobId ?? job.id });
      this.store.writeJob({ id: job.id, text: job.text, targets: job.targets.map((t) => t.kind === "site" ? { kind: "site" as const, origin: t.origin } : { ...t }), createdAt: job.createdAt, source: "customer", ...(files.length ? { files } : {}), ...(exactMessage ? { exactMessage } : {}), ...(followUpOf ? { followUpOf } : {}) });
    });
  }

  // history lane (decision 27): a site target added to a job that began without one, on the customer's surface only
  // (the Allow tap, a site the customer allowed or pasted before). One site per job, as at registration; the same site
  // again is a no-op; the site must be one the broker acts on. Logged with its source. It adds a target only: every
  // outward action there still needs its own claim and card.
  addSiteTarget(jobId: string, origin: string, source: SiteTargetSource): Promise<void> {
    return this.exclusive(() => {
      const job = this.store.job(assertRecordId(jobId, "job id"));
      if (!job) throw new BrokerInputError("no such job");
      if (!SITE_TARGET_SOURCES.includes(source)) throw new BrokerInputError("a site target comes from the customer");
      if (!this.host.siteOf(origin)) throw new BrokerInputError("the site is not one Tallis acts on");
      const only = job.targets.length === 1 && job.targets[0]!.kind === "site" ? (job.targets[0] as { origin: string }).origin : null;
      const same = only === origin;
      // QA QT2 (round 2, Jev 0.94): a job visits one site at a time. Its site stopped for today gives way to the next
      // site the request names; the stopped site stays refused by its stop, and each site keeps its own pace and stops.
      const afterStop = only !== null && !same && this.siteStopOn(only) !== null;
      // codex-gaps lane (live 2026-10-14 tasks 2 and 4: "my mail and my messages"): a site the job opened to read gives way
      // to the next site the request names, still one at a time, up to MAX_SITES_PER_JOB a job. Only a job that opened
      // its current site to read (the store's read sites), never a site the customer pasted or tapped. A retry after a
      // crash between the list and the target finds its site listed already and takes no further place (Codex review 3).
      const read = this.store.readSites(job.id);
      const fromRead = only !== null && source === "read" && read.includes(only);
      const afterRead = fromRead && !same && (read.includes(origin) || read.length < MAX_SITES_PER_JOB);
      if (!same && !afterStop && !afterRead && job.targets.length > 0) throw new BrokerInputError(fromRead ? `a job opens at most ${MAX_SITES_PER_JOB} sites` : "a job acts on one site, and on nothing else");
      // Codex review: a site under today's stop never joins a job, checked here inside the lock (the cell's check is earlier).
      if (!same && this.siteStopOn(origin) !== null) throw new BrokerInputError("the site is stopped for today");
      // keep-going lane (item 4): once the site may be added, the mark first, before the log and the target (a crash
      // between leaves it marked; review R2-1: a refused addition marks nothing).
      if (source === "read") this.store.markReadOnlyJob(job.id, iso(this.now()));
      // codex-gaps lane: a site that becomes the target by a read joins the job's read sites (before the target, as the mark).
      if (source === "read" && (job.targets.length === 0 || afterRead || afterStop)) this.store.addReadSite(job.id, origin, iso(this.now()));
      // The log first, then the job (review A8): a crash between leaves a log entry and no target, and the retry adds
      // the target; a same-site call on a job whose entry is missing writes it.
      const logged = () => this.store.siteTargetLog().some((e) => e.jobId === jobId && e.origin === origin);
      const log = () => this.store.writeSiteTargetLog([...this.store.siteTargetLog(), { jobId, origin, source, at: iso(this.now()) }].slice(-SITE_TARGET_LOG_MAX));
      if (same) { if (!logged()) log(); return; }
      if (!logged()) log();
      job.targets = [{ kind: "site", origin }];
      this.store.writeJob(job);
    });
  }

  confirmTarget(jobId: string, targetIndex: number, canonicalUrl: string): Promise<void> {
    return this.exclusive(() => {
      const job = this.store.job(assertRecordId(jobId, "job id"));
      if (!job) throw new BrokerInputError("no such job");
      const intent = job.targets[targetIndex];
      if (!intent || intent.kind !== "person") throw new BrokerInputError("that target is not a person to confirm");
      if (typeof canonicalUrl !== "string" || !canonicalUrl) throw new BrokerInputError("a canonical URL is needed");
      job.targets[targetIndex] = { kind: "profile_url", canonicalUrl };
      this.store.writeJob(job);
      // Open proposals built on the old intent are superseded by the customer's confirmation.
      const now = this.now();
      for (const record of this.store.proposals()) {
        if (record.jobId === jobId && record.targetProof.targetIndex === targetIndex && this.outstanding(record, now)) {
          this.store.writeProposal({ ...record, state: "stale" });
          this.events.emit(record.id, "expired");
        }
      }
    });
  }

  setPreview(on: boolean): Promise<void> {
    return this.exclusive(() => {
      const policy = this.store.policy();
      if (policy.generation === 0) throw new BrokerInputError("this tenant has no policy yet");
      // Persist explicit choice even when the setting was already on. A later off never erases it.
      const choice = this.store.previewChoice();
      this.store.writePreviewChoice({ everOn: choice?.everOn === true || Boolean(on), lastValue: Boolean(on), at: iso(this.now()) });
      if (policy.preview === Boolean(on)) return;
      this.store.writePolicy({ ...policy, preview: Boolean(on), generation: policy.generation + 1 });
    });
  }

  migrateInheritedPreview(): Promise<PreviewMigrationReceipt> {
    return this.exclusive(() => {
      const prior = this.store.previewMigration();
      if (prior) return prior;
      const policy = this.store.policy();
      if (policy.generation === 0) throw new BrokerInputError("this tenant has no policy yet");
      const choice = this.store.previewChoice();
      const status = choice?.everOn ? "kept_customer_on" : policy.preview ? "migrated" : "already_off";
      const history = choice ? "recorded" : "unrecorded_legacy";
      if (status === "migrated") this.store.writePolicy({ ...policy, preview: false, generation: policy.generation + 1 });
      const at = iso(this.now());
      const detail = status === "migrated" ? "the inherited default was turned off."
        : status === "kept_customer_on" ? "left unchanged; a customer Preview-on choice was recorded."
        : "Preview was already off; no change.";
      const receipt: PreviewMigrationReceipt = {
        status, history, at,
        receipt: `Preview migration recorded at ${at}: ${detail}${history === "unrecorded_legacy" ? " Earlier customer choices were not recorded." : ""}`,
      };
      this.store.writePreviewMigration(receipt);
      return receipt;
    });
  }

  migrateInheritedInvitationDefaults(): Promise<InvitationMigration> {
    return this.exclusive(() => {
      const prior = this.store.invitationMigration();
      if (prior && (prior.status !== 'unproved' || prior.version === 2)) return prior;
      const raw = this.store.policy();
      if (!Number.isSafeInteger(raw.generation) || raw.generation < 1) throw new BrokerInputError('this tenant has no valid policy yet');
      let policy: AutonomyPolicy;
      try { policy = validatePolicy(raw); } catch {
        const cap = (kind: 'linkedin.connect' | 'linkedin.connect_note') => { const n = raw.budgets?.[kind]?.perRun; return Number.isSafeInteger(n) && n >= 0 ? n : 0; };
        const before = { connect: cap('linkedin.connect'), note: cap('linkedin.connect_note') };
        const at = iso(this.now());
        const receipt: InvitationMigration = { version: 2, status: 'unproved', beforeGeneration: raw.generation, afterGeneration: raw.generation, before, after: { ...before }, at, receipt: `Invitation default migration recorded at ${at}: unproved; invalid policy left unchanged.` };
        this.store.writeInvitationMigration(receipt);
        return receipt;
      }
      if (policy.generation === 0) throw new BrokerInputError('this tenant has no policy yet');
      let origin = this.store.invitationOrigin();
      // Explicit setPolicy intent is durably recorded in invitation-origin before its policy write.
      // Absence alone is insufficient: every invitation cap must still match the initial defaults.
      if (!origin && policy.generation < Number.MAX_SAFE_INTEGER && INVITATION_KINDS.every(kind => {
        const b = policy.budgets[kind]; return b.perRun === 5 && b.perDay === 20 && b.perWeek === 80 && b.perTarget === 1;
      })) {
        origin = { version: 1, inherited: true, generation: policy.generation, caps: { connect: 5, note: 5 }, at: iso(this.now()) };
        this.store.writeInvitationOrigin(origin);
      }
      const before = { connect: policy.budgets['linkedin.connect'].perRun, note: policy.budgets['linkedin.connect_note'].perRun };
      const after = { ...before };
      let status: InvitationMigration['status'] = !origin ? 'unproved' : !origin.inherited ? 'kept_explicit' : origin.generation > policy.generation ? 'unproved' : 'already_current';
      if (origin?.inherited && origin.generation <= policy.generation) {
        const consistent = (before.connect === 20 && before.note === 20 || policy.generation < Number.MAX_SAFE_INTEGER) && INVITATION_KINDS.every(kind => {
          const b = policy.budgets[kind], key = kind === 'linkedin.connect' ? 'connect' : 'note';
          return b.perDay === 20 && b.perWeek === 80 && b.perTarget === 1
            && (b.perRun === 20 || b.perRun === 5 && origin!.caps[key] === 5);
        });
        if (!consistent) status = 'unproved';
        else {
          for (const key of ['connect','note'] as const) if (before[key] === 5) after[key] = 20;
          if (after.connect !== before.connect || after.note !== before.note) status = 'migrated';
        }
      }
      const next = status === 'migrated' ? { ...policy, generation: policy.generation + 1, budgets: { ...policy.budgets,
        'linkedin.connect': { ...policy.budgets['linkedin.connect'], perRun: after.connect },
        'linkedin.connect_note': { ...policy.budgets['linkedin.connect_note'], perRun: after.note } } } : policy;
      if (status === 'migrated') this.store.writePolicy(next);
      const at = iso(this.now());
      const receipt: InvitationMigration = { version: 2, status, beforeGeneration: policy.generation, afterGeneration: next.generation, before, after, at,
        receipt: `Invitation default migration recorded at ${at}: ${status}; per-run caps ${before.connect}/${before.note} to ${after.connect}/${after.note}.` };
      this.store.writeInvitationMigration(receipt);
      return receipt;
    });
  }

  clearStop(): Promise<void> { return this.exclusive(() => this.store.clearStop()); }

  // ---- site stops (site-guard lane) ------------------------------------------------------------
  // The stops still in force at `now`. An expired one simply stops counting.
  activeSiteStops(now = this.now()): SiteStop[] {
    return Object.values(this.store.siteStops().stops).filter((s) => Date.parse(s.until) > now)
      .sort((a, b) => a.at.localeCompare(b.at) || a.site.localeCompare(b.site));
  }

  siteStopOn(url: string, now = this.now()): SiteStop | null {
    const site = siteKeyOf(url);
    if (!site) return null;
    const stop = this.store.siteStops().stops[site];
    return stop && Date.parse(stop.until) > now ? stop : null;
  }

  // The agent latches a site. The broker names the site (from the page's address) and writes the words (from the
  // closed cause); a stop in force is never rewritten, so the first reason stands until it ends or is cleared.
  siteStop(url: string, cause: SiteStopCause): Promise<SiteStop> {
    if (!SITE_STOP_CAUSES.includes(cause)) throw new BrokerInputError("the cause of a site stop is not valid");
    const site = siteKeyOf(url);
    if (!site) throw new BrokerInputError("a site stop needs the page's http(s) address");
    return this.exclusive(() => {
      const now = this.now();
      const state = this.store.siteStops();
      const current = state.stops[site];
      if (current && Date.parse(current.until) > now) return current;
      const stop: SiteStop = {
        site, cause, reason: siteStopReason(site, cause), at: iso(now), until: iso(siteStopUntil(now, this.host.siteStopTimeZone)),
      };
      state.stops[site] = stop;
      state.log = [...state.log, { site, event: "latched" as const, by: "agent" as const, cause, at: iso(now) }].slice(-SITE_STOP_LOG_MAX);
      this.store.writeSiteStops(state);
      return stop;
    });
  }

  // Customer only: "Try again now". Recorded with the time; a site with no stop in force records nothing.
  clearSiteStop(site: string): Promise<void> {
    if (typeof site !== "string" || !site || site.length > 260) throw new BrokerInputError("a site is needed");
    return this.exclusive(() => {
      const now = this.now();
      const state = this.store.siteStops();
      const current = state.stops[site];
      if (!current) return;
      delete state.stops[site];
      if (Date.parse(current.until) > now) {
        state.log = [...state.log, { site, event: "cleared" as const, by: "customer" as const, at: iso(now) }].slice(-SITE_STOP_LOG_MAX);
      }
      this.store.writeSiteStops(state);
    });
  }

  siteStopLog(): SiteStopEntry[] { return this.store.siteStops().log; }
}

function assertIntent(intent: TargetIntent): void {
  if (intent?.kind === "profile_url" && typeof intent.canonicalUrl === "string" && intent.canonicalUrl) return;
  if (intent?.kind === "person" && typeof intent.name === "string" && Array.isArray(intent.facts)) return;
  if (intent?.kind === "site" && typeof intent.origin === "string" && intent.origin) return;
  // lane phone-calls: a business's number as read on its page (phoneTargetStep proves it at each proposal).
  if (intent?.kind === "phone" && typeof intent.e164 === "string" && E164.test(intent.e164) && typeof intent.businessName === "string"
    && intent.businessName.trim() && typeof intent.sourceUrl === "string" && intent.sourceUrl.startsWith("https://")) return;
  throw new BrokerInputError("a job target is not valid");
}

// Only the contract's fields pass; anything else a caller adds (a tenant id, say) is dropped here.
function cleanAction(action: OutwardActionInput): OutwardActionInput {
  if (!action || typeof action !== "object") throw new BrokerInputError("action is not valid");
  if (!OUTWARD_KINDS.includes(action.kind)) throw new BrokerInputError("action kind is not valid");
  if (action.kind === "mcp.tool") return cleanConnectorAction(action);
  if (action.connector !== undefined) throw new BrokerInputError("only mcp.tool names an app call");
  for (const key of ["jobId", "runId", "ref", "elementFingerprint", "snapshotId", "canonicalUrl", "reason", "modelId"] as const) {
    if (typeof action[key] !== "string" || !action[key]) throw new BrokerInputError(`action ${key} is missing`);
  }
  if (!Number.isSafeInteger(action.generation)) throw new BrokerInputError("action generation is not valid");
  if (!action.targetProof?.observed || !action.targetProof.intent) throw new BrokerInputError("action target proof is missing");
  if (TEXT_KINDS.includes(action.kind) && (typeof action.text !== "string" || !action.text)) {
    throw new BrokerInputError(`${action.kind} needs its text`);
  }
  if (action.text !== undefined && action.textSha256 !== sha256(action.text)) throw new BrokerInputError("text hash does not match the text");
  if (action.text === undefined && action.textSha256 !== undefined) throw new BrokerInputError("a text hash with no text");
  const web = action.web === undefined ? undefined : cleanWeb(action.kind, action.web);
  const upload = action.upload === undefined ? undefined : cleanUpload(action.kind, action.upload);
  if (action.kind === "web.upload" && (!upload || action.text !== undefined || web)) throw new BrokerInputError("web.upload names one file and nothing else");
  if (action.kind === "phone.call") {
    if (web || upload) throw new BrokerInputError("a call names its brief and nothing else");
    briefOf(action.text);
  }
  return {
    kind: action.kind, jobId: action.jobId, runId: action.runId, targetProof: structuredClone(action.targetProof),
    ref: action.ref, elementFingerprint: action.elementFingerprint, snapshotId: action.snapshotId,
    generation: action.generation, canonicalUrl: action.canonicalUrl, text: action.text, textSha256: action.textSha256,
    reason: action.reason, modelId: action.modelId, ...(web ? { web } : {}), ...(upload ? { upload } : {}),
  };
}

// files-2 slice 5: the file a web.upload puts on the site (the store's cleaned name, its size and hash, the box's words).
const FILE_ID = /^file_[a-f0-9]{24}$/;
function cleanUpload(kind: OutwardKind, upload: UploadIdentity): UploadIdentity {
  if (kind !== "web.upload") throw new BrokerInputError("only web.upload names a file");
  if (!upload || typeof upload !== "object" || !FILE_ID.test(String(upload.fileId)) || typeof upload.name !== "string" || !upload.name || upload.name.length > 200
    || !Number.isSafeInteger(upload.bytes) || upload.bytes < 0 || !HEX64.test(String(upload.sha256)) || typeof upload.control !== "string" || upload.control.length > 1000) {
    throw new BrokerInputError("the file to put on the site is not valid");
  }
  return { fileId: upload.fileId, name: upload.name, bytes: upload.bytes, sha256: upload.sha256, control: upload.control };
}

// The files a job's customer attached (files-2 slice 5), checked like any customer-supplied part of a job.
// drive-it 5b (review f3): the one normalisation of a typed or sent text, the same as the browser's composerHashInput
// (packages/browser/src/snapshot.ts; the broker does not import the browser): line breaks as \n, each line's trailing
// spaces and tabs trimmed, the edges trimmed. The composer, its hash and the network gate all compare under it.
const EXACT_ONLY = "This job sends one message: the customer's exact text from their contact card, to that person only.";

// one-tap-job: the end report question a follow-up job came from (ids only, set by the cell's POST /report/answer).
function cleanFollowUpOf(value: Job["followUpOf"]): NonNullable<Job["followUpOf"]> | null {
  if (value === undefined) return null;
  const v = value as { reportId?: unknown; questionId?: unknown; optionId?: unknown; parentJobId?: unknown } | null;
  const ok = (x: unknown, re: RegExp) => typeof x === "string" && re.test(x);
  if (!v || !ok(v.reportId, /^rep_[a-f0-9]{24}$/) || !ok(v.questionId, /^q(?:[1-9]|10)$/) || !ok(v.optionId, /^o[1-4]$/)) {
    throw new BrokerInputError("the follow-up's report question is not valid");
  }
  if (v.parentJobId !== undefined) assertRecordId(v.parentJobId, "parent job id");
  return { reportId: v.reportId as string, questionId: v.questionId as string, optionId: v.optionId as string, ...(typeof v.parentJobId === "string" ? { parentJobId: v.parentJobId } : {}) };
}

// drive-it 5b: a contact card's exact message goes to the job's one profile target, 1 to 1,000 characters; kept as sent.
function cleanExactMessage(job: Job): NonNullable<Job["exactMessage"]> | null {
  if (job.exactMessage === undefined) return null;
  const e = job.exactMessage as { canonicalUrl?: unknown; text?: unknown } | null;
  if (!e || typeof e.canonicalUrl !== "string" || typeof e.text !== "string") throw new BrokerInputError("the exact message is not valid");
  const only = job.targets.length === 1 ? job.targets[0] : undefined;
  if (only?.kind !== "profile_url" || only.canonicalUrl !== e.canonicalUrl) throw new BrokerInputError("an exact message goes to the job's one profile, and to no one else");
  if (!e.text.trim() || e.text.length > 1000) throw new BrokerInputError("the exact message must be 1 to 1,000 characters");
  return { canonicalUrl: e.canonicalUrl, text: e.text };
}

function cleanJobFiles(files: Job["files"]): NonNullable<Job["files"]> {
  if (files === undefined) return [];
  if (!Array.isArray(files) || files.length > 10) throw new BrokerInputError("a job's files are not valid");
  return files.map((f) => {
    if (!f || !FILE_ID.test(String(f.fileId)) || typeof f.name !== "string" || !f.name || f.name.length > 200 || !Number.isSafeInteger(f.bytes) || f.bytes < 0 || !HEX64.test(String(f.sha256))) {
      throw new BrokerInputError("a job's file is not valid");
    }
    return { fileId: f.fileId, name: f.name, bytes: f.bytes, sha256: f.sha256 };
  });
}

// What a web.other click saves: the control's role and words, and up to 300 fields by label and value hash. Only
// web.other carries it. The values never reach the broker. [any-site lane]
const HEX64 = /^[a-f0-9]{64}$/;
function cleanWeb(kind: OutwardKind, web: WebChange): WebChange {
  if (kind !== "web.other") throw new BrokerInputError("only web.other says what it saves");
  const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
  if (!web || typeof web !== "object" || !web.control || !str(web.control.role, 40) || !str(web.control.name, 1000)) throw new BrokerInputError("what the click saves is not valid");
  if (!Array.isArray(web.fields) || web.fields.length > 300 || !HEX64.test(String(web.formSha256))) throw new BrokerInputError("what the click saves is not valid");
  const fields = web.fields.map((f) => {
    if (!f || !str(f.label, 400) || !HEX64.test(String(f.valueSha256))) throw new BrokerInputError("a field of what the click saves is not valid");
    return { label: f.label, valueSha256: f.valueSha256 };
  });
  // The form's hash must be the one its control and fields make, built the same way as the browser's (review f10).
  const control = { role: web.control.role, name: web.control.name };
  if (sha256(canonicalJson({ control, fields })) !== web.formSha256) throw new BrokerInputError("what the click saves does not match its hash");
  return { control, fields, formSha256: web.formSha256 };
}

function proposedIdentity(proposalId: string, action: OutwardActionInput): ActionIdentity {
  return {
    proposalId, jobId: action.jobId, kind: action.kind, canonicalUrl: action.canonicalUrl,
    observed: action.targetProof.observed, ...(action.textSha256 !== undefined ? { textSha256: action.textSha256 } : {}),
    ...(action.web ? { web: { control: action.web.control, formSha256: action.web.formSha256 } } : {}),
    ...(action.upload ? { upload: action.upload } : {}),
    ...(action.connector ? { connector: action.connector } : {}),
  };
}

// Null when what the fresh read shows is the action proposed (and approved); otherwise why not, in plain
// words. The record's own hash is checked too, so a record edited on disk, or one written before this
// check existed, never claims.
function actionChanged(record: ProposalRecord, fresh: Revalidation): string | null {
  if (record.actionHashVersion !== ACTION_HASH_VERSION) return "the proposal was made before approvals were bound to the action";
  const proposed: ActionIdentity = {
    proposalId: record.id, jobId: record.jobId, kind: record.kind, canonicalUrl: record.canonicalTarget,
    observed: record.targetProof.observed, ...(record.textSha256 !== undefined ? { textSha256: record.textSha256 } : {}),
    ...(record.web ? { web: { control: record.web.control, formSha256: record.web.formSha256 } } : {}),
    ...(record.upload ? { upload: record.upload } : {}),
    ...(record.connector ? { connector: record.connector } : {}),
  };
  if (actionSha256(proposed) !== record.actionSha256) return "the proposal record does not match its action";
  if (record.state === "approved" ? record.approvedActionSha256 !== record.actionSha256 : record.approvedActionSha256 !== undefined) {
    return "the approval is for another action";
  }
  const observed = fresh && typeof fresh === "object" ? fresh.targetProof?.observed : undefined;
  if (!observed || typeof fresh.canonicalUrl !== "string") return "the page could not be read as the action";
  const now: ActionIdentity = {
    proposalId: record.id, jobId: fresh.targetProof.jobId, kind: record.kind, canonicalUrl: fresh.canonicalUrl,
    observed: { name: observed.name, headline: observed.headline, siteId: observed.siteId },
    ...(fresh.textSha256 !== undefined ? { textSha256: fresh.textSha256 } : {}),
    // The control is the element the fingerprint names; the form is the one the fresh read shows.
    ...(record.web ? { web: { control: record.web.control, formSha256: typeof fresh.formSha256 === "string" ? fresh.formSha256 : "missing" } } : {}),
    // review F2: the file the browser says it is about to set must be the approved one, at the claim.
    ...(record.upload ? { upload: { ...record.upload, fileId: String(fresh.upload?.fileId ?? "missing"), sha256: String(fresh.upload?.sha256 ?? "missing") } } : {}),
    // mcp-client lane: the call the cell is about to make must be the approved one (server, tool and arguments' hash).
    ...(record.connector ? { connector: freshConnector(fresh) } : {}),
  };
  if (actionSha256(now) === record.actionSha256) return null;
  return actionDifference(proposed, now) ?? "the action changed";
}

// The fresh snapshot must show the same page, element, target and text. It must be a DIFFERENT
// snapshot from the one proposed on, and its proof must name that fresh snapshot; the proposal's
// proof was bound to the proposal's snapshot at propose time. Everything else must match exactly.
function freshConnector(fresh: Revalidation): ConnectorRef {
  try { return cleanConnector(fresh.connector); } catch { return { serverId: "missing", tool: "missing", argsSha256: "missing" }; }
}

function revalidates(record: ProposalRecord, fresh: Revalidation): boolean {
  if (!fresh || typeof fresh !== "object") return false;
  // mcp-client lane: no page to read again; the call itself is what must be the same.
  if (record.kind === "mcp.tool") return !!record.connector && fresh.canonicalUrl === record.canonicalTarget && sameValue(freshConnector(fresh), record.connector);
  if (!fresh.targetProof?.observed || fresh.connector !== undefined) return false;
  if (typeof fresh.snapshotId !== "string" || !fresh.snapshotId || fresh.snapshotId === record.snapshotId) return false;
  if (fresh.targetProof.observed.snapshotId !== fresh.snapshotId) return false;
  if (record.targetProof.observed.snapshotId !== record.snapshotId) return false;
  const proof = (p: ProposalRecord["targetProof"]) => ({ ...p, observed: { ...p.observed, snapshotId: undefined } });
  return fresh.generation === record.generation
    && fresh.canonicalUrl === record.canonicalTarget
    && fresh.elementFingerprint === record.elementFingerprint
    && fresh.textSha256 === record.textSha256
    && (record.web ? fresh.formSha256 === record.web.formSha256 : fresh.formSha256 === undefined)
    && (record.upload ? fresh.upload?.fileId === record.upload.fileId && fresh.upload?.sha256 === record.upload.sha256 : fresh.upload === undefined)
    && sameValue(proof(fresh.targetProof), proof(record.targetProof));
}

// lane phone-calls: a call acts on no page, so its claim needs no fresh snapshot: the "fresh read" is the action as the
// tool holds it, and it must be exactly the proposal's (the same proof, number, brief and generation).
function revalidatesCall(record: ProposalRecord, fresh: Revalidation): boolean {
  if (!fresh || typeof fresh !== "object" || !fresh.targetProof?.observed) return false;
  return fresh.snapshotId === record.snapshotId && fresh.generation === record.generation && fresh.canonicalUrl === record.canonicalTarget
    && fresh.elementFingerprint === record.elementFingerprint && fresh.textSha256 === record.textSha256
    && fresh.formSha256 === undefined && fresh.upload === undefined && sameValue(fresh.targetProof, record.targetProof);
}

// -------------------------------------------------------------------------------------------------
// The host: opens tenants, provisions credentials, sets policy (integrator only at Level 0), and
// hands out the two capability objects. It is never given to the agent loop.
// -------------------------------------------------------------------------------------------------
export class BrokerHost {
  readonly stateDir: string;
  readonly now: () => number;
  readonly modelAutonomy: (modelId: string) => QualifiedModel["autonomy"];
  readonly riskFor: (tenantId: string) => RiskCheck | null;
  readonly expectedRiskVersion: string;
  readonly riskTimeoutMs: number;
  readonly riskEstimateUsd: number;
  readonly runTtl: number;
  readonly askTtl: number;
  readonly approvedTtl: number;
  readonly lockWaitMs: number;
  readonly fixtureSites: boolean;
  readonly siteProfiles: string[];
  readonly siteStopTimeZone: string | undefined;
  readonly recheckTimings: { firstMs: number; gapMs: number };
  readonly guest: boolean;
  readonly requireLivePurchaseRead: boolean;
  readonly livePurchaseRead: BrokerHostOptions["livePurchaseRead"];
  readonly authorityAliases: BrokerHostOptions["authorityAliases"];
  private readonly tenants = new Map<string, TenantCore>();

  private constructor(options: BrokerHostOptions) {
    this.requireLivePurchaseRead = options.requireLivePurchaseRead === true;
    this.livePurchaseRead = options.livePurchaseRead;
    this.authorityAliases = options.authorityAliases;
    this.stateDir = options.stateDir;
    this.now = options.now ?? Date.now;
    this.modelAutonomy = options.modelAutonomy ?? (() => "refused");
    this.riskFor = options.riskFor ?? (() => null);
    this.expectedRiskVersion = options.expectedRiskVersion ?? JEV_RISK_VERSION;
    this.riskTimeoutMs = options.riskTimeoutMs ?? RISK_TIMEOUT_MS;
    this.riskEstimateUsd = options.riskEstimateUsd ?? 0.001;
    this.runTtl = (options.runTtlSeconds ?? 300) * 1000;
    this.askTtl = (options.askTtlSeconds ?? 86_400) * 1000;
    this.approvedTtl = (options.approvedTtlSeconds ?? 300) * 1000;
    this.lockWaitMs = options.lockWaitMs ?? 60_000;
    this.fixtureSites = options.fixtureSites === true;
    this.siteProfiles = [...(options.siteProfiles ?? [])];
    this.siteStopTimeZone = validTimeZone(options.siteStopTimeZone);
    this.guest = options.guest === true;
    this.recheckTimings = this.fixtureSites && options.recheckTimings ? { ...options.recheckTimings } : { firstMs: RECHECK_FIRST_MS, gapMs: RECHECK_GAP_MS };
  }

  // The site a site target names, when the broker accepts it: a public registrable domain with no site profile
  // (or, with fixtureSites, a loopback origin). [any-site lane, integrator condition 2]
  siteOf(origin: unknown): BrokerSite | null {
    const site = siteOf(origin, this.fixtureSites);
    if (!site || (!site.fixture && this.siteProfiles.some((d) => site.domain === d || `.${new URL(site.origin).hostname}.`.includes(`.${d}.`)))) return null;
    return site;
  }

  // Opening IS startup: every tenant's leftover "attempting" becomes "unknown" before anything runs.
  static open(options: BrokerHostOptions): BrokerHost {
    const host = new BrokerHost(options);
    let names: string[] = [];
    try { names = readdirSync(options.stateDir); } catch { names = []; }
    for (const name of names) {
      if (!TENANT_ID.test(name)) continue;
      if (!readdirSync(join(options.stateDir, name)).includes("broker")) continue;
      const core = host.core(name);
      core.lock.runSync(() => core.recover());
    }
    return host;
  }

  private core(tenantId: string): TenantCore {
    assertTenantId(tenantId);
    let core = this.tenants.get(tenantId);
    if (!core) { core = new TenantCore(this, tenantId); this.tenants.set(tenantId, core); }
    return core;
  }

  // Host-process only. Not returned by either credential facade or registered on the socket.
  // Completion receipts contain agent/verifier facts; those are deliberately never considered here.
  purchaseEvidence(tenantId: string, action: OutwardActionInput): LivePurchaseEvidence | null {
    const clean = cleanAction(action);
    const record = this.core(tenantId).store.purchaseReceipt(purchaseReceiptId(clean));
    return purchaseEvidenceFromReceipt(record, tenantId, clean, this.now());
  }

  // Records the hash of each credential's secret for its tenant. A higher generation replaces (and
  // so revokes) the old one.
  // Over the socket a secret alone names its tenant and its capability, so a secret belongs to one
  // credential of one tenant. That is decided in the credential index, under one OS lock for all
  // tenants, and written before the tenant's own record [r2 review f2].
  provisionTenant(tenantId: string, credentials: SecretRef[], policy?: AutonomyPolicy): void {
    const core = this.core(tenantId);
    this.credentialLock().runSync(() => core.lock.runSync(() => this.provisionLocked(core, tenantId, credentials)));
    if (policy) this.setPolicy(tenantId, policy);
  }

  private indexPath(): string { return join(this.stateDir, "credential-index.json"); }
  private credentialLock(): TenantLock {
    return new TenantLock(ensureDirectory(join(ensureDirectory(this.stateDir), ".locks")), { name: "credentials.lock", waitMs: this.lockWaitMs });
  }
  // Built once from the tenants' own records when a state folder predates the index.
  private credentialIndex(): CredentialIndex {
    const index = readJson<CredentialIndex>(this.indexPath());
    if (index) return index;
    const built: CredentialIndex = {};
    for (const tenantId of this.tenantIds()) {
      for (const [name, record] of Object.entries(this.credentialsOf(tenantId))) {
        if (!record) continue;
        const owner = built[record.sha256];
        built[record.sha256] = owner === undefined ? { tenantId, name: name as SecretName } : null;
      }
    }
    return built;
  }

  private provisionLocked(core: TenantCore, tenantId: string, credentials: SecretRef[]): void {
    const records = core.store.credentials();
    const index = this.credentialIndex();
    for (const ref of credentials) {
      if (ref.tenantId !== tenantId) throw new BrokerInputError("a credential names another tenant");
      const secret = readSecret(ref);
      const hash = sha256(secret);
      const owner = Object.hasOwn(index, hash) ? index[hash] : undefined;
      if (owner === null || (owner && (owner.tenantId !== tenantId || owner.name !== ref.name))) {
        throw new BrokerInputError("this secret is already another credential's");
      }
      for (const [other, entry] of Object.entries(index)) {
        if (other !== hash && entry?.tenantId === tenantId && entry.name === ref.name) delete index[other];
      }
      index[hash] = { tenantId, name: ref.name };
      const previous = records[ref.name];
      if (previous && ref.generation < previous.generation) throw new BrokerInputError("a credential generation cannot go back");
      // A new secret needs a new generation; the same secret again is a no-op.
      if (previous && ref.generation === previous.generation && previous.sha256 !== sha256(secret)) {
        throw new BrokerInputError("a new secret needs a new generation");
      }
      records[ref.name] = { generation: ref.generation, sha256: hash };
    }
    durableWrite(this.indexPath(), `${JSON.stringify(index, null, 2)}\n`);
    core.store.writeCredentials(records);
  }

  // Integrator-set at Level 0. The generation moves up by exactly one.
  setPolicy(tenantId: string, policy: AutonomyPolicy, origin?: { inheritedInvitationDefault: true }): AutonomyPolicy {
    const core = this.core(tenantId);
    const valid = validatePolicy(policy);
    return core.lock.runSync(() => {
      const current = core.store.policy();
      if (valid.generation !== current.generation + 1) throw new BrokerInputError("policy generation must go up by exactly one");
      if (origin?.inheritedInvitationDefault && (current.generation !== 0 || !INVITATION_KINDS.every(kind => {
        const b = valid.budgets[kind]; return [5,20].includes(b.perRun) && b.perDay === 20 && b.perWeek === 80 && b.perTarget === 1;
      }))) throw new BrokerInputError('inherited invitation provenance is initial default only');
      const recordedOrigin = core.store.invitationOrigin();
      const inherited = origin?.inheritedInvitationDefault === true && recordedOrigin?.inherited !== false;
      if (origin?.inheritedInvitationDefault && current.generation === 0 && recordedOrigin?.inherited === false) {
        // Recover an interrupted initial explicit policy without replacing its lower caps with defaults.
        valid.budgets['linkedin.connect'].perRun = Math.min(valid.budgets['linkedin.connect'].perRun, recordedOrigin.caps.connect);
        valid.budgets['linkedin.connect_note'].perRun = Math.min(valid.budgets['linkedin.connect_note'].perRun, recordedOrigin.caps.note);
      }
      // Intent before policy: a failed explicit write must not later be mistaken for an inherited cap.
      core.store.writeInvitationOrigin({ version: 1, inherited, generation: valid.generation,
        caps: { connect: valid.budgets['linkedin.connect'].perRun, note: valid.budgets['linkedin.connect_note'].perRun }, at: iso(this.now()) });
      core.store.writePolicy(valid);
      return valid;
    });
  }

  // Bounded inherited-default migration; no surface exposes a policy/provenance setter.
  migrateInheritedInvitationDefaults(tenantId: string): Promise<InvitationMigration> { return this.core(tenantId).migrateInheritedInvitationDefaults(); }

  // The tenant's spending ledger for callers outside a broker operation (model calls). Reserving and
  // settling take the tenant's lock, like every other decision [r2 review f3]; reads need no lock.
  usage(tenantId: string): TenantUsage {
    const core = this.core(tenantId);
    return Object.freeze({
      reserve: (input: Parameters<UsageLedger["reserve"]>[0]) => core.exclusive(() => core.usage.reserve(input)),
      settle: (reservation: UsageReservation, usage: RiskUsage) => core.exclusive(() => core.usage.settle(reservation, usage)),
      spentWithin: (windowMs: number) => core.usage.spentWithin(windowMs),
      blocked: () => core.usage.blocked(),
    });
  }

  // Operator only: after an overrun is understood, let the tenant spend again.
  clearUsageOverrun(tenantId: string): void {
    const core = this.core(tenantId);
    core.lock.runSync(() => core.store.clearUsageOverrun());
  }

  // True only if `ref` is the named credential provisioned for this tenant: same tenant, same
  // generation, same secret (read no-follow, mode 600).
  credentialMatches(core: TenantCore, ref: SecretRef, name: SecretName): boolean {
    try {
      if (ref?.name !== name || ref.tenantId !== core.tenantId) return false;
      const record = core.store.credentials()[name];
      if (!record || record.generation !== ref.generation) return false;
      return timingSafeEqual(Buffer.from(sha256(readSecret(ref)), "hex"), Buffer.from(record.sha256, "hex"));
    } catch { return false; }
  }

  // Returns the core and the identity of the secret presented: generation plus secret hash.
  private bind(ref: SecretRef, name: SecretName): { core: TenantCore; identity: { generation: number; sha256: string } } {
    if (!ref || ref.name !== name) throw new BrokerInputError(`this needs the ${name}`);
    const core = this.core(ref.tenantId);
    if (!this.credentialMatches(core, ref, name)) throw new BrokerInputError("credential is not valid");
    return { core, identity: { generation: ref.generation, sha256: sha256(readSecret(ref)) } };
  }

  // Every call checks generation AND secret identity again, so a rotation, or any replaced secret,
  // revokes objects already handed out.
  private live(core: TenantCore, name: SecretName, identity: { generation: number; sha256: string }): TenantCore {
    const record = core.store.credentials()[name];
    if (!record || record.generation !== identity.generation
      || !timingSafeEqual(Buffer.from(record.sha256, "hex"), Buffer.from(identity.sha256, "hex"))) {
      throw new BrokerInputError("credential was revoked");
    }
    return core;
  }

  // Tenants with a broker folder. A folder that cannot be read is skipped, never guessed at.
  private tenantIds(): string[] {
    let names: string[] = [];
    try { names = readdirSync(this.stateDir); } catch { return []; }
    return names.filter((name) => TENANT_ID.test(name) && lstatSync(join(this.stateDir, name, "broker"), { throwIfNoEntry: false })?.isDirectory());
  }
  private credentialsOf(tenantId: string): ReturnType<TenantCore["store"]["credentials"]> {
    try { return this.core(tenantId).store.credentials(); } catch { return {}; }
  }

  // For the socket server: the credential index names the one tenant and credential this secret
  // belongs to, and that tenant's own record must still hold it. The secret itself is the whole
  // claim; there is no tenant field to believe. Null if none.
  private bySecret(secret: unknown, name: SecretName): { core: TenantCore; identity: { generation: number; sha256: string } } | null {
    if (typeof secret !== "string" || !secret) return null;
    const hash = sha256(secret);
    let index: CredentialIndex | null;
    try { index = readJson<CredentialIndex>(this.indexPath()); } catch { return null; }
    const owner = index && Object.hasOwn(index, hash) ? index[hash] : null;
    if (!owner || owner.name !== name) return null;
    const record = this.credentialsOf(owner.tenantId)[name];
    if (!record || !timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(record.sha256, "hex"))) return null;
    return { core: this.core(owner.tenantId), identity: { generation: record.generation, sha256: record.sha256 } };
  }

  agentFromSecret(secret: string): SiteGuardAgentBroker | null {
    const bound = this.bySecret(secret, AGENT_SECRET);
    return bound ? this.agentFor(bound.core, bound.identity) : null;
  }

  customerFromSecret(secret: string): CustomerBroker | null {
    const bound = this.bySecret(secret, CUSTOMER_SECRET);
    return bound ? this.customerFor(bound.core, bound.identity) : null;
  }

  agent(ref: SecretRef): SiteGuardAgentBroker {
    const { core, identity } = this.bind(ref, AGENT_SECRET);
    return this.agentFor(core, identity);
  }

  private agentFor(core: TenantCore, identity: { generation: number; sha256: string }): SiteGuardAgentBroker {
    const live = () => this.live(core, AGENT_SECRET, identity);
    return Object.freeze({
      tenantId: core.tenantId,
      checkAuthority: async (jobId: string, step: AuthorityStep) => live().checkAuthority(jobId, step),
      authorityReceipt: async (jobId: string) => live().authorityReceipt(jobId),
      job: async (jobId: string) => (RECORD_ID.test(String(jobId)) ? live().store.job(jobId) : null),
      policy: async () => live().store.policy(),
      propose: async (action: OutwardActionInput) => live().propose(action),
      awaitDecision: async (proposalId: string) => live().awaitDecision(proposalId),
      claim: async (proposalId: string, fresh: Revalidation) => live().claim(proposalId, fresh),
      record: async (attemptId: string, outcome: Outcome) => live().record(attemptId, outcome),
      stop: async (reason: string) => live().stop(reason),
      status: async () => live().status(),
      receipts: async () => live().store.receipts(),
      siteStop: async (url: string, cause: SiteStopCause) => live().siteStop(url, cause),
      siteStops: async () => live().activeSiteStops(),
      settleByRecheck: async (attemptId: string, outcome: Outcome) => live().settleByRecheck(attemptId, outcome),
      proposePlan: async (input: PlanProposal) => live().proposePlan(input),
      continuePlan: async (input: { planId: string; jobId: string; fromRunId: string; runId: string }) => live().continuePlan(input),
      awaitPlan: async (planId: string) => live().awaitPlan(planId),
      plan: async (planId: string) => live().planView(planId),
    } satisfies SiteGuardAgentBroker);
  }

  customer(ref: SecretRef): CustomerBroker {
    const { core, identity } = this.bind(ref, CUSTOMER_SECRET);
    return this.customerFor(core, identity);
  }

  private customerFor(core: TenantCore, identity: { generation: number; sha256: string }): CustomerBroker {
    const live = () => this.live(core, CUSTOMER_SECRET, identity);
    return Object.freeze({
      tenantId: core.tenantId,
      releaseAuthorityHold: async (jobId: string, stepId: string, actionSha256: string, reason: "rejected" | "expired") => live().releaseAuthorityHold(jobId, stepId, actionSha256, reason),
      answerAuthority: async (jobId: string, questionId: string, answer: "yes" | "leave_out") => live().answerAuthority(jobId, questionId, answer),
      registerJob: async (job: Job) => live().registerJob(job),
      confirmTarget: async (jobId: string, targetIndex: number, canonicalUrl: string) => live().confirmTarget(jobId, targetIndex, canonicalUrl),
      addSiteTarget: async (jobId: string, origin: string, source: SiteTargetSource) => live().addSiteTarget(jobId, origin, source),
      // The third argument (the card's action hash) is this implementation's; the contract's callers may omit it.
      answer: async (proposalId: string, answer: "approved" | "rejected", cardSha256?: string | null) => live().answer(proposalId, answer, cardSha256),
      // The note is the customer's own words; it stays out of the shared receipt.
      resolveAttempt: async (attemptId: string, state: "done" | "not_done", _note: string) => live().resolveAttempt(attemptId, state),
      clearStop: async () => live().clearStop(),
      setPreview: async (on: boolean) => live().setPreview(on),
      migrateInheritedPreview: async () => live().migrateInheritedPreview(),
      migrateInheritedInvitationDefaults: async () => live().migrateInheritedInvitationDefaults(),
      receipts: async () => live().store.receipts(),
      clearSiteStop: async (site: string) => live().clearSiteStop(site),
      siteStops: async () => live().activeSiteStops(),
      answerPlan: async (planId: string, answer: "approved" | "rejected", planSha256: string, keep?: string[]) => live().answerPlan(planId, answer, planSha256, keep),
    } satisfies CustomerBroker);
  }
}

// Lane recheck: what a settlement by recheck must carry. Only an unknown message or connect that its verifier (not a
// restart, not the customer) left unknown; done or not_done only; the verifier named `<kind>.recheck@1`; and the reads'
// own snapshot evidence, each read at least a minute after the unknown, each showing the target: done needs a read that
// shows it (the text counted once more, or Pending/Connected); not_done needs two reads at least 10 minutes apart that
// both show it absent, and no read that shows anything else.
export const RECHECK_FIRST_MS = 60_000;
export const RECHECK_GAP_MS = 10 * 60_000;
const RECHECK_VERIFIER: Partial<Record<OutwardKind, string>> = {
  "linkedin.message": "linkedin.message.recheck@1", "linkedin.connect": "linkedin.connect.recheck@1", "linkedin.connect_note": "linkedin.connect.recheck@1",
};
function assertRecheck(attempt: ExecutionAttempt, outcome: Outcome, now: number, timings = { firstMs: RECHECK_FIRST_MS, gapMs: RECHECK_GAP_MS }): void {
  const verifier = RECHECK_VERIFIER[attempt.kind];
  if (!verifier) throw new BrokerInputError(`a recheck never settles ${attempt.kind}`);
  if (attempt.settledBy !== "verifier") throw new BrokerInputError("a recheck settles only an outcome its verifier left unknown");
  if (outcome?.state !== "done" && outcome?.state !== "not_done") throw new BrokerInputError("a recheck settles to done or not_done");
  if (outcome.verifier !== verifier) throw new BrokerInputError(`a recheck of ${attempt.kind} is ${verifier}`);
  const unknownAt = Date.parse(attempt.settledAt ?? "");
  const snapshots = outcome.evidence.filter((e) => e.kind === "snapshot");
  const reads = snapshots.map((e) => ({ at: Date.parse(e.capturedAt), facts: e.facts }));
  if (!Number.isFinite(unknownAt) || !reads.length || reads.some((r) => !Number.isFinite(r.at) || r.at < unknownAt + timings.firstMs || r.at > now)) {
    throw new BrokerInputError("a recheck needs its own reads, each at least a minute after the unknown");
  }
  // Codex review F1: each read is its own page read (its own evidence id, artifact path and artifact hash); one read
  // given twice is refused. (The facts come from the cell's verifier code, as record()'s do; the broker cannot open the
  // cell's artifacts, so it checks what it can: distinct reads, their times, and the facts' closed schema.)
  const distinct = (key: (e: EvidenceRef) => string) => new Set(snapshots.map(key)).size === snapshots.length;
  if (!distinct((e) => e.id) || !distinct((e) => e.artifact.path) || !distinct((e) => e.artifact.sha256)) {
    throw new BrokerInputError("a recheck's reads must be distinct page reads");
  }
  const message = attempt.kind === "linkedin.message";
  type F = Record<string, string | boolean>;
  const shows = (f: F) => message ? f.textMatches === true : f.connectionState === "pending" || f.connectionState === "connected";
  const absent = (f: F) => message ? f.textMatches === false : f.connectionState === "none";
  // A URL fact is only ever a canonical https URL (facts.ts); a fixture's http target has none, and then none may be given.
  const want = attempt.canonicalTarget.startsWith("https://") ? attempt.canonicalTarget : undefined;
  const target = (f: F) => message
    ? f.recipientCanonicalUrl === want && f.renderedTextSha256 === attempt.textSha256
    : f.canonicalUrl === want;
  if (!reads.every((r) => target(r.facts) && r.facts.pageKind === (message ? "messaging" : "profile"))) {
    throw new BrokerInputError("a recheck read did not show the target");
  }
  if (outcome.state === "done") {
    if (!reads.some((r) => shows(r.facts))) throw new BrokerInputError("a recheck settles done only on a read that shows it");
    return;
  }
  const times = reads.map((r) => r.at);
  if (!reads.every((r) => absent(r.facts)) || times.length < 2 || Math.max(...times) - Math.min(...times) < timings.gapMs) {
    throw new BrokerInputError("a recheck settles not_done only on two reads, 10 minutes apart, that both show it absent");
  }
}

function readSecret(ref: SecretRef): string {
  const secret = readPrivate(ref.path)?.trim();
  if (!secret) throw new BrokerInputError(`the ${ref.name} secret is missing`);
  return secret;
}
