import type { PurchaseReceipt } from "./purchase-receipt.ts";
// One tenant's durable broker state under TALLIS_STATE_DIR/<tenant>/broker/. Tenants never share a
// file or a folder. Jev (0.82): one JSON file per record, written atomically, over an event log.
//
//   policy.json  stop.json  credentials.json
//   site-stops.json                     per-site stops and the record of every latch and clear (site-guard)
//   site-targets.json                   every site target the customer added to a running job, and why (decision 27)
//   jobs/<jobId>.json
//   proposals/<proposalId>.json         the decision; the text only as a hash
//   claims/<proposalId>.claim           O_EXCL marker holding the "attempting" attempt [F02]
//   attempts/<proposalId>.json          the settlement: the attempt's state and every receipt it has
//                                       produced, written as ONE atomic record (absent while
//                                       "attempting"). Receipts hold hashes and facts only [F10].
//   usage/reservations/<id>.json  usage/settlements/<reservationId>.json   [F09]
//   plans/<planId>.json                 one-tap-job (decision 46): the plan card, its answer and the lines spent
//   plan-claims/<planId>.<lineId>.claim O_EXCL marker: the one claim that spent this plan line (holds its proposal id)
//   do-not-call.json                    phone.call: the numbers that asked not to be called again, and when
import { isAbsolute, join } from "node:path";
import type { ConnectorRef, WebChange,
  AutonomyPolicy, Decision, ExecutionAttempt, Iso, Job, OutwardKind, Plan, Receipt, SecretName, Sha256, TargetProof,
  UsageReservation, UsageSettlement,
} from "@tallis/contracts";
import { createExclusive, durableWrite, ensureDirectory, listNames, readJson, readPrivate, removeDurable } from "./durable.ts";
import { absentPolicy } from "./policy.ts";
import type { JobAuthority } from "./job-authority.ts";
import type { SiteStopState } from "./site-stop.ts";
import { RECORD_ID, assertRecordId, assertTenantId } from "./util.ts";
import type { UploadIdentity } from "./action-hash.ts";

export interface InvitationOrigin {
  version: 1; inherited: boolean; generation: number; at: string;
  caps: { connect: number; note: number };
}
export interface InvitationMigration {
  version?: 2;
  status: 'migrated' | 'already_current' | 'kept_explicit' | 'unproved';
  beforeGeneration: number; afterGeneration: number; at: string; receipt: string;
  before: { connect: number; note: number }; after: { connect: number; note: number };
}
export interface PreviewChoice {
  everOn: boolean;
  lastValue: boolean;
  at: string;
}
export interface PreviewMigrationReceipt {
  status: "migrated" | "kept_customer_on" | "already_off";
  receipt: string;
  at: string;
  history: "recorded" | "unrecorded_legacy";
}

export type ProposalState =
  | "refused"      // verdict "refuse"; never claimable
  | "ready"        // verdict "run", not yet claimed
  | "asking"       // verdict "ask", waiting for the customer
  | "approved"     // the customer approved; claimable until claimBy
  | "rejected" | "expired" | "stale" | "claimed";

export interface ProposalRecord {
  id: string;
  tenantId: string;
  jobId: string;
  runId: string;
  kind: OutwardKind;
  canonicalTarget: string;
  textSha256?: Sha256;
  modelId: string;
  inputSha256: Sha256;             // hash of the whole OutwardActionInput (the risk check's actionSha256)
  // The action hash the approval binds to (action-hash.ts), and its version. A record without the version
  // (written before the lane approval-card) never matches at the claim: it is closed as stale.
  actionSha256: Sha256;
  actionHashVersion?: string;
  snapshotId: string;
  generation: number;
  elementFingerprint: Sha256;
  targetProof: TargetProof;
  web?: WebChange;                 // web.other on a site target: the control and form the approval binds [any-site lane]
  upload?: UploadIdentity;         // web.upload: the file and file box the approval binds (files-2 slice 5)
  connector?: ConnectorRef;        // mcp.tool: the app call the approval binds (mcp-client lane)
  callZone?: string;               // phone.call: the business's time zone from the brief (quiet hours again at the claim)
  decision: Decision;
  decidedAt: Iso;
  state: ProposalState;
  answeredAt?: Iso;
  claimBy?: Iso;
  approvedActionSha256?: Sha256;   // the hash the customer's card showed, when the answer carried it
  staleReason?: string;            // why the claim was refused, when the action no longer matched its hash
  reask?: true;                    // ...and so the next proposal for this job target in this run asks
  reaskedBy?: string;              // the proposal that asked again (the re-ask is spent)
}

// One settlement per attempt, rewritten whole on each transition, so the attempt's state and its
// receipts can never disagree after a crash.
export interface Settlement { attempt: ExecutionAttempt; receipts: Receipt[] }

export interface StopRecord { stopped: true; reason: string; at: Iso }
export type CredentialRecords = Partial<Record<SecretName, { generation: number; sha256: Sha256 }>>;
export interface ReservationRecord extends UsageReservation { tenantId: string }

export interface PlanContinuationBinding {
  planId: string;
  jobId: string;
  planSha256: string;
  chain: string[]; // original approval run, then successive unique owners
  lineIds: string[]; // broker-derived untouched subset; never widens
}

export class TenantStore {
  readonly tenantId: string;
  readonly root: string;
  private readonly dirs: Record<"jobs" | "proposals" | "claims" | "attempts" | "reservations" | "settlements" | "plans" | "planContinuations" | "planClaims" | "readOnly" | "authority" | "purchaseReceipts", string>;

  constructor(stateDir: string, tenantId: string) {
    if (!isAbsolute(stateDir)) throw new Error("TALLIS_STATE_DIR must be absolute");
    this.tenantId = assertTenantId(tenantId);
    ensureDirectory(stateDir);
    ensureDirectory(join(stateDir, tenantId));
    this.root = ensureDirectory(join(stateDir, tenantId, "broker"));
    ensureDirectory(join(this.root, "usage"));
    this.dirs = {
      authority: ensureDirectory(join(this.root, "authority")),
      purchaseReceipts: ensureDirectory(join(this.root, "purchase-receipts")),
      jobs: ensureDirectory(join(this.root, "jobs")),
      proposals: ensureDirectory(join(this.root, "proposals")),
      claims: ensureDirectory(join(this.root, "claims")),
      attempts: ensureDirectory(join(this.root, "attempts")),
      reservations: ensureDirectory(join(this.root, "usage", "reservations")),
      settlements: ensureDirectory(join(this.root, "usage", "settlements")),
      plans: ensureDirectory(join(this.root, "plans")),
      planContinuations: ensureDirectory(join(this.root, "plan-continuations")),
      planClaims: ensureDirectory(join(this.root, "plan-claims")),
      readOnly: ensureDirectory(join(this.root, "read-only")),   // keep-going lane: one mark per job (review R2-4)
    };
  }

  private write(path: string, value: unknown): void {
    durableWrite(path, `${JSON.stringify(value, null, 2)}\n`);
  }
  private all<T>(dir: string, suffix = ".json"): T[] {
    return listNames(dir, suffix).map((name) => {
      const record = readJson<T>(join(dir, name));
      if (record === null) throw new Error(`broker record vanished: ${name}`);
      return record;
    });
  }

  // ---- policy, stop latch, credentials ---------------------------------------------------------
  policy(): AutonomyPolicy { return readJson<AutonomyPolicy>(join(this.root, "policy.json")) ?? absentPolicy(); }
  writePolicy(policy: AutonomyPolicy): void { this.write(join(this.root, "policy.json"), policy); }

  private invitationCaps(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const caps = value as Record<string, unknown>;
    return Object.keys(caps).length === 2 && ['connect', 'note'].every(k => Number.isSafeInteger(caps[k]) && Number(caps[k]) >= 0);
  }
  invitationOrigin(): InvitationOrigin | null {
    const value = this.previewRecord('invitation-origin.json');
    if (!value) return null;
    if (value.version !== 1 || typeof value.inherited !== 'boolean' || !Number.isSafeInteger(value.generation) || Number(value.generation) < 1
      || !this.previewTimestamp(value.at) || !this.invitationCaps(value.caps)
      || value.inherited && !Object.values(value.caps as object).every(n => n === 5 || n === 20)) throw new Error('broker record is corrupt: invitation-origin.json');
    return value as unknown as InvitationOrigin;
  }
  writeInvitationOrigin(value: InvitationOrigin): void { this.write(join(this.root, 'invitation-origin.json'), value); }
  invitationMigration(): InvitationMigration | null {
    const value = this.previewRecord('invitation-migration.json');
    if (!value) return null;
    if (value.version !== undefined && value.version !== 2
      || !['migrated','already_current','kept_explicit','unproved'].includes(value.status as string)
      || !Number.isSafeInteger(value.beforeGeneration) || Number(value.beforeGeneration) < 1
      || !Number.isSafeInteger(value.afterGeneration) || Number(value.afterGeneration) < Number(value.beforeGeneration)
      || !this.previewTimestamp(value.at) || !this.invitationCaps(value.before) || !this.invitationCaps(value.after)
      || typeof value.receipt !== 'string' || !value.receipt || value.receipt.length > 500 || /[\r\n\u2028\u2029]/.test(value.receipt)) throw new Error('broker record is corrupt: invitation-migration.json');
    return value as unknown as InvitationMigration;
  }
  writeInvitationMigration(value: InvitationMigration): void { this.write(join(this.root, 'invitation-migration.json'), value); }

  // Only an absent file means legacy history. Present but malformed records must never enable migration.
  private previewRecord(name: string): Record<string, unknown> | null {
    const text = readPrivate(join(this.root, name));
    if (text === null) return null;
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new Error(`broker record is corrupt: ${name}`); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`broker record is corrupt: ${name}`);
    return value as Record<string, unknown>;
  }
  private previewTimestamp(value: unknown): boolean {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
  }
  previewChoice(): PreviewChoice | null {
    const value = this.previewRecord("preview-choice.json");
    if (value === null) return null;
    if (typeof value.everOn !== "boolean" || typeof value.lastValue !== "boolean"
      || value.lastValue && !value.everOn || !this.previewTimestamp(value.at)) {
      throw new Error("broker record is corrupt: preview-choice.json");
    }
    return value as unknown as PreviewChoice;
  }
  writePreviewChoice(choice: PreviewChoice): void { this.write(join(this.root, "preview-choice.json"), choice); }
  previewMigration(): PreviewMigrationReceipt | null {
    const value = this.previewRecord("preview-migration.json");
    if (value === null) return null;
    if (!["migrated", "kept_customer_on", "already_off"].includes(value.status as string)
      || !["recorded", "unrecorded_legacy"].includes(value.history as string)
      || typeof value.receipt !== "string" || !value.receipt.trim() || /[\r\n\u2028\u2029]/.test(value.receipt)
      || !this.previewTimestamp(value.at)) throw new Error("broker record is corrupt: preview-migration.json");
    return value as unknown as PreviewMigrationReceipt;
  }
  writePreviewMigration(receipt: PreviewMigrationReceipt): void { this.write(join(this.root, "preview-migration.json"), receipt); }

  stop(): StopRecord | null { return readJson<StopRecord>(join(this.root, "stop.json")); }
  writeStop(reason: string, at: Iso): void {
    if (this.stop()) return; // the first reason stands; a latch is not rewritten
    this.write(join(this.root, "stop.json"), { stopped: true, reason, at } satisfies StopRecord);
  }
  clearStop(): void {
    removeDurable(join(this.root, "stop.json"));
  }

  // Per-site stops (site-guard lane): one file, rewritten whole, so a stop and its log line never disagree.
  siteStops(): SiteStopState {
    const state = readJson<SiteStopState>(join(this.root, "site-stops.json"));
    return { stops: { ...(state?.stops ?? {}) }, log: [...(state?.log ?? [])] };
  }
  writeSiteStops(state: SiteStopState): void { this.write(join(this.root, "site-stops.json"), state); }
  // history lane (decision 27): { jobId, origin, source, at } per site target added after the job began.
  siteTargetLog(): SiteTargetEntry[] {
    const log = readJson<SiteTargetEntry[]>(join(this.root, "site-targets.json"));
    return Array.isArray(log) ? log : [];
  }
  writeSiteTargetLog(log: SiteTargetEntry[]): void { this.write(join(this.root, "site-targets.json"), log); }

  // lane phone-calls: the tenant's do-not-call list (E.164 numbers). Only grows from a call's own record; never sent anywhere.
  doNotCall(): DoNotCallEntry[] {
    const list = readJson<DoNotCallEntry[]>(join(this.root, "do-not-call.json"));
    return Array.isArray(list) ? list : [];
  }
  writeDoNotCall(list: DoNotCallEntry[]): void { this.write(join(this.root, "do-not-call.json"), list); }

  credentials(): CredentialRecords { return readJson<CredentialRecords>(join(this.root, "credentials.json")) ?? {}; }
  writeCredentials(records: CredentialRecords): void { this.write(join(this.root, "credentials.json"), records); }

  // ---- jobs --------------------------------------------------------------------------------------
  // All totals, reservations, questions and answer events share one atomic record. Mutation callers
  // must hold TenantCore.exclusive; storage alone neither authorizes a step nor exposes customer answers.
  purchaseReceipt(id: string): PurchaseReceipt | null {
    return readJson<PurchaseReceipt>(join(this.dirs.purchaseReceipts, `${assertRecordId(id, "purchase receipt id")}.json`));
  }
  writePurchaseReceipt(receipt: PurchaseReceipt): void {
    this.write(join(this.dirs.purchaseReceipts, `${assertRecordId(receipt.stepId, "purchase receipt id")}.json`), receipt);
  }
  jobAuthority(jobId: string): JobAuthority | null {
    return readJson<JobAuthority>(join(this.dirs.authority, `${assertRecordId(jobId, "job id")}.json`));
  }
  writeJobAuthority(jobId: string, authority: JobAuthority): void {
    this.write(join(this.dirs.authority, `${assertRecordId(jobId, "job id")}.json`), authority);
  }
  job(jobId: string): Job | null { return readJson<Job>(join(this.dirs.jobs, `${assertRecordId(jobId, "job id")}.json`)); }
  writeJob(job: Job): void { this.write(join(this.dirs.jobs, `${assertRecordId(job.id, "job id")}.json`), job); }
  // keep-going lane (item 4): a job whose site Tallis opened without asking. One file per job, written before its target
  // and never removed, so no log trim or later call lets the job act there without the customer's card.
  // In a folder of their own (review R2-4): a mark never collides with a job record, and a job listing never reads one.
  readOnlyJob(jobId: string): boolean { return readJson<{ at: string }>(join(this.dirs.readOnly, `${assertRecordId(jobId, "job id")}.json`)) !== null; }
  markReadOnlyJob(jobId: string, at: string): void { this.write(join(this.dirs.readOnly, `${assertRecordId(jobId, "job id")}.json`), { ...this.readMark(jobId), at }); }
  // codex-gaps lane (Codex review 1, 3, 4): the sites this job took as its target because it opened them to read, in the
  // same mark file (never trimmed, written before the target). A site the customer pasted or tapped is never on it.
  readSites(jobId: string): string[] { return this.readMark(jobId)?.sites ?? []; }
  addReadSite(jobId: string, origin: string, at: string): void {
    const mark = this.readMark(jobId);
    const sites = mark?.sites ?? [];
    if (!sites.includes(origin)) this.write(join(this.dirs.readOnly, `${assertRecordId(jobId, "job id")}.json`), { at: mark?.at ?? at, sites: [...sites, origin] });
  }
  private readMark(jobId: string): { at: string; sites?: string[] } | null { return readJson<{ at: string; sites?: string[] }>(join(this.dirs.readOnly, `${assertRecordId(jobId, "job id")}.json`)); }

  // ---- proposals ---------------------------------------------------------------------------------
  proposal(id: string): ProposalRecord | null {
    return readJson<ProposalRecord>(join(this.dirs.proposals, `${assertRecordId(id, "proposal id")}.json`));
  }
  proposals(): ProposalRecord[] { return this.all<ProposalRecord>(this.dirs.proposals); }
  writeProposal(record: ProposalRecord): void {
    this.write(join(this.dirs.proposals, `${assertRecordId(record.id, "proposal id")}.json`), record);
  }

  // ---- claims and attempts -----------------------------------------------------------------------
  // The claim marker IS the "attempting" attempt, so there is no window where a claim exists and
  // its attempt does not.
  claim(attempt: ExecutionAttempt): boolean {
    return createExclusive(join(this.dirs.claims, `${assertRecordId(attempt.proposalId, "proposal id")}.claim`),
      `${JSON.stringify(attempt, null, 2)}\n`);
  }
  claimed(proposalId: string): boolean {
    return readPrivate(join(this.dirs.claims, `${assertRecordId(proposalId, "proposal id")}.claim`)) !== null;
  }
  settlement(proposalId: string): Settlement | null {
    return readJson<Settlement>(join(this.dirs.attempts, `${assertRecordId(proposalId, "proposal id")}.json`));
  }
  settle(settlement: Settlement): void {
    this.write(join(this.dirs.attempts, `${assertRecordId(settlement.attempt.proposalId, "proposal id")}.json`), settlement);
  }
  // A marker torn by a crash mid-write still proves a claim happened; it is rebuilt from its proposal.
  attempt(proposalId: string): ExecutionAttempt | null {
    const settled = this.settlement(proposalId);
    if (settled) return settled.attempt;
    const marker = readPrivate(join(this.dirs.claims, `${proposalId}.claim`));
    if (marker === null) return null;
    try { return JSON.parse(marker) as ExecutionAttempt; }
    catch {
      const proposal = this.proposal(proposalId);
      if (!proposal) throw new Error(`claim ${proposalId} is torn and has no proposal`);
      return {
        id: attemptIdFor(proposalId), proposalId, tenantId: this.tenantId, kind: proposal.kind,
        canonicalTarget: proposal.canonicalTarget, textSha256: proposal.textSha256, state: "attempting",
        claimedAt: proposal.decidedAt,
      };
    }
  }
  attempts(): ExecutionAttempt[] {
    return listNames(this.dirs.claims, ".claim").map((name) => this.attempt(name.slice(0, -".claim".length))!);
  }

  // ---- plans (one-tap-job) -----------------------------------------------------------------------
  plan(planId: string): Plan | null { return readJson<Plan>(join(this.dirs.plans, `${assertRecordId(planId, "plan id")}.json`)); }
  plans(): Plan[] { return this.all<Plan>(this.dirs.plans); }
  writePlan(plan: Plan): void { this.write(join(this.dirs.plans, `${assertRecordId(plan.planId, "plan id")}.json`), plan); }
  planContinuation(planId: string): PlanContinuationBinding | null {
    const path = join(this.dirs.planContinuations, `${assertRecordId(planId, "plan id")}.json`);
    const text = readPrivate(path);
    if (text === null) return null;
    let value: PlanContinuationBinding;
    try { value = JSON.parse(text); } catch { throw new Error("broker continuation record is corrupt"); }
    if (!value || value.planId !== planId || typeof value.jobId !== 'string' || !RECORD_ID.test(value.jobId)
      || typeof value.planSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.planSha256)
      || !Array.isArray(value.chain) || value.chain.length < 2 || new Set(value.chain).size !== value.chain.length
      || value.chain.some(id => typeof id !== 'string' || !RECORD_ID.test(id))
      || !Array.isArray(value.lineIds) || new Set(value.lineIds).size !== value.lineIds.length
      || value.lineIds.some(id => typeof id !== 'string' || !PLAN_LINE_ID.test(id))) throw new Error("broker continuation record is corrupt");
    return value;
  }
  writePlanContinuation(binding: PlanContinuationBinding): void {
    this.write(join(this.dirs.planContinuations, `${assertRecordId(binding.planId, "plan id")}.json`), binding);
  }
  // The marker is the spend: once written, the line never runs again, whatever the plan record says.
  spendPlanLine(planId: string, lineId: string, proposalId: string): boolean {
    return createExclusive(join(this.dirs.planClaims, `${assertRecordId(planId, "plan id")}.${assertLineId(lineId)}.claim`), `${proposalId}\n`);
  }
  planLineSpent(planId: string, lineId: string): boolean { return this.planLineSpentBy(planId, lineId) !== null; }
  // The proposal whose claim spent the line; "" for a marker torn by a crash (still spent).
  planLineSpentBy(planId: string, lineId: string): string | null {
    const marker = readPrivate(join(this.dirs.planClaims, `${assertRecordId(planId, "plan id")}.${assertLineId(lineId)}.claim`));
    return marker === null ? null : marker.trim();
  }

  // ---- receipts ----------------------------------------------------------------------------------
  receipts(): Receipt[] {
    return this.all<Settlement>(this.dirs.attempts).flatMap((s) => s.receipts).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  }

  // ---- usage -------------------------------------------------------------------------------------
  reservations(): ReservationRecord[] { return this.all<ReservationRecord>(this.dirs.reservations); }
  settlements(): UsageSettlement[] { return this.all<UsageSettlement>(this.dirs.settlements); }
  writeReservation(record: ReservationRecord): void {
    this.write(join(this.dirs.reservations, `${assertRecordId(record.id, "reservation id")}.json`), record);
  }
  reservation(id: string): ReservationRecord | null {
    return readJson<ReservationRecord>(join(this.dirs.reservations, `${assertRecordId(id, "reservation id")}.json`));
  }
  settlementFor(reservationId: string): UsageSettlement | null {
    return readJson<UsageSettlement>(join(this.dirs.settlements, `${assertRecordId(reservationId, "reservation id")}.json`));
  }
  // Latched when a settlement exceeds its reservation or a cap; only the operator clears it.
  usageOverrun(): StopRecord | null { return readJson<StopRecord>(join(this.root, "usage", "overrun.json")); }
  writeUsageOverrun(reason: string, at: Iso): void {
    if (this.usageOverrun()) return;
    this.write(join(this.root, "usage", "overrun.json"), { stopped: true, reason, at } satisfies StopRecord);
  }
  clearUsageOverrun(): void { removeDurable(join(this.root, "usage", "overrun.json")); }
  writeSettlement(record: UsageSettlement): void {
    this.write(join(this.dirs.settlements, `${assertRecordId(record.reservationId, "reservation id")}.json`), record);
  }
}

export const PLAN_LINE_ID = /^l(?:[1-9]|1[0-9]|20)$/;
function assertLineId(lineId: string): string {
  if (typeof lineId !== "string" || !PLAN_LINE_ID.test(lineId)) throw new Error("plan line id is not valid");
  return lineId;
}

export const attemptIdFor = (proposalId: string): string => `a-${proposalId}`;
export const proposalIdFor = (attemptId: string): string | null =>
  attemptId.startsWith("a-") ? attemptId.slice(2) : null;

// "read" (keep-going lane, item 4; decision 48): a site Tallis opened without asking; every change there asks with its card.
export type SiteTargetSource = "tap" | "paste" | "standing" | "read";
export interface DoNotCallEntry { e164: string; attemptId: string; at: string }
export interface SiteTargetEntry { jobId: string; origin: string; source: SiteTargetSource; at: string }
