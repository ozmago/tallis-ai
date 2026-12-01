// TEST-DOUBLE BOUNDARY (job-authority): checkAuthority/answerAuthority share the real ledger,
// but native propose/claim below intentionally emulate legacy test lifecycles without authority
// parity. They are not evidence for outward enforcement. Use real BrokerHost + socket/cell
// fixtures for native scope, cumulative reservations, action approval and unknown outcomes.
// A stand-in for the broker lane until it merges. It honours the contract's attempt lifecycle
// (section 3a), the check order, pace, budgets and the target rule, and keeps its state in one file
// written durably, so a kill at any point is recoverable. Two objects share one core by closure:
// the agent object has no customer method at all. [F02, F03, F17]
import type {
  SiteStop, SiteStopCause,
  AgentBroker, AutonomyPolicy, ClaimResult, CustomerBrokerAdmin, Decision, ExecutionAttempt, Job, OutwardActionInput,
  OutwardKind, Outcome, QualifiedModel, Receipt, RefusalCode, Revalidation, RiskCheck,
} from "@tallis/contracts";
import type { JobAuthority } from "@tallis/broker";
import { createRequire } from "node:module";
import type { AuthorityStep } from "@tallis/contracts";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { hashObject, newId, nowIso, readJson, stableJson, writeJsonDurable } from "./util.ts";
import { proofKey } from "./target.ts";
import { siteKeyOf } from "./site-target.ts";

// Site guard: the per-site stop as packages/broker has it (site-stop.ts; contract SiteStop). The words are the
// broker's, kept equal by a test in packages/broker. This stand-in lasts 24 hours (no time zone).
const SITE_STOP_WHAT: Record<SiteStopCause, string> = {
  checkpoint: "showed a security check",
  restriction: "said your account is restricted",
  rate_limit: "said there were too many requests",
  http_403: "refused to show a page (HTTP 403)",
  http_429: "answered that there were too many requests (HTTP 429)",
};
export const fakeSiteStopReason = (site: string, cause: SiteStopCause) => `${site} ${SITE_STOP_WHAT[cause]}. I stopped and will not go back there today.`;
export type FakeAgentBroker = AgentBroker & Required<Pick<AgentBroker, "siteStop" | "siteStops">>;
export type FakeCustomerBroker = CustomerBrokerAdmin & Required<Pick<CustomerBrokerAdmin, "clearSiteStop" | "siteStops">>;

interface Proposal {
  id: string;
  input: OutwardActionInput;
  decision: Decision;
  answer?: "approved" | "rejected" | "expired";
  claimed?: string;                 // attempt id
}

interface State {
  jobs: Record<string, Job>;
  authority?: Record<string, JobAuthority>;
  proposals: Record<string, Proposal>;
  attempts: Record<string, ExecutionAttempt>;
  receipts: Receipt[];
  stop: { stopped: boolean; reason?: string };
  policy: AutonomyPolicy;
  siteStops?: Record<string, SiteStop>;          // site-guard lane
  siteStopLog?: { site: string; event: "latched" | "cleared"; by: "agent" | "customer"; at: string }[];
}

// The same closed fact schema as packages/broker (facts.ts), so fake-broker tests stay honest.
const PAGE_KINDS = ["profile", "messaging", "checkpoint", "restriction", "sign_in", "rate_limit", "other"];
const COMMON_FACTS: Record<string, string | string[]> = { canonicalUrl: "url", pageKind: PAGE_KINDS, accepted: "boolean", safetySha256: "hash" };
const CONNECT_FACTS = { ...COMMON_FACTS, connectionState: ["none", "pending", "connected", "unknown"] };
const FACT_SCHEMA: Record<OutwardKind, Record<string, string | string[]>> = {
  "linkedin.connect": CONNECT_FACTS,
  "linkedin.connect_note": CONNECT_FACTS,
  "linkedin.message": { ...COMMON_FACTS, recipientCanonicalUrl: "url", renderedTextSha256: "hash", textMatches: "boolean" },
  "web.other": { ...COMMON_FACTS, contentSha256: "hash" },
  "web.upload": { ...COMMON_FACTS, fileSha256: "hash" },
  "mcp.tool": { argsSha256: "hash", resultSha256: "hash", toolError: "boolean" },
  "phone.call": { sourceUrl: "url", humanAnswered: "boolean", requestSpoken: "boolean", readBack: "boolean", transcriptSha256: "hash" },
};
function assertFacts(kind: OutwardKind, outcome: Outcome): void {
  if (!/^[A-Za-z0-9._-]{1,64}@[A-Za-z0-9._-]{1,32}$/.test(outcome.verifier)) throw new Error("verifier must be name@version");
  for (const e of outcome.evidence) {
    if (!/^[a-f0-9]{64}$/.test(e.artifact.sha256)) throw new Error("evidence artifact hash is not valid");
    for (const [key, value] of Object.entries(e.facts)) {
      const type = FACT_SCHEMA[kind][key];
      const ok = type === "url" ? typeof value === "string" && /^https:\/\//.test(value) && new URL(value).href === value
        : type === "hash" ? typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
          : type === "boolean" ? typeof value === "boolean"
            : Array.isArray(type) && typeof value === "string" && type.includes(value);
      if (!ok) throw new Error(`evidence fact ${key} is not allowed for ${kind}`);
    }
  }
}

export const DEFAULT_BUDGET = { perRun: 5, perDay: 20, perWeek: 80, perTarget: 1 };

export function defaultPolicy(patch: Partial<AutonomyPolicy> = {}): AutonomyPolicy {
  const budgets: Record<OutwardKind, AutonomyPolicy["budgets"][OutwardKind]> = {
    "linkedin.connect": { ...DEFAULT_BUDGET, perRun: 20 },
    "linkedin.connect_note": { ...DEFAULT_BUDGET, perRun: 20 },
    "linkedin.message": { ...DEFAULT_BUDGET },
    // any-site lane (integrator condition 7): 5 a run, 30 a day; the broker adds at most 10 a day on one site.
    "web.other": { perRun: 5, perDay: 30, perWeek: 150, perTarget: 1 },
    // files-2 slice 5: the broker's fallback for a stored policy without it (UPLOAD_FALLBACK_BUDGET).
    "web.upload": { perRun: 3, perDay: 10, perWeek: 50, perTarget: 1 },
    // mcp-client lane: the broker's fallback for a stored policy without it (MCP_FALLBACK_BUDGET); every call asks.
    "mcp.tool": { perRun: 5, perDay: 30, perWeek: 150, perTarget: 0 },
    // lane phone-calls: the broker's fallback for a stored policy without it (PHONE_FALLBACK_BUDGET).
    "phone.call": { perRun: 1, perDay: 5, perWeek: 20, perTarget: 3 },
  };
  return {
    generation: 1, mode: "allowlist_only", allowlist: [], preview: false, paceSeconds: 120, budgets,
    duplicateSuppressionDays: 30, maxUsdPerDay: 2, maxUsdPerMonth: 20, ...patch,
  };
}

export interface FakeBrokerOptions {
  authorityAliases?: (url: string) => readonly string[]; // host transport adapter; shared real ledger initializer only
  dir: string;                      // TALLIS_STATE_DIR/<tenant>/broker
  tenantId: string;
  policy?: AutonomyPolicy;
  model?: (modelId: string) => QualifiedModel["autonomy"];   // model autonomy lookup; unknown => refused
  risk?: RiskCheck;
  runDecisionTtlSeconds?: number;
  askDecisionTtlSeconds?: number;
  now?: () => number;
  // What an unresolved attempt (in flight or unknown) pauses. "tenant" (the default): every action. "target": only the
  // same kind on the same target, as the real broker does (decision 46), so one job's send in flight does not refuse
  // another job's send to someone else (browser-jobs: two jobs on two sites at once).
  pauseScope?: "tenant" | "target";
}

export interface FakeBroker {
  agent: FakeAgentBroker;
  admin: FakeCustomerBroker;
  // Test view of the store (not part of any contract surface).
  inspect(): State;
  // The integrator sets the Level 0 policy (allowlist, pace); neither the agent nor the customer can.
  setPolicy(p: AutonomyPolicy): void;
}

export function createFakeBroker(o: FakeBrokerOptions): FakeBroker {
  // Only this test double needs the broker devDependency; importing the production browser never loads it.
  const { createAuthority, checkAuthority, answerAuthority, authorityReceipt } = createRequire(import.meta.url)("@tallis/broker") as typeof import("@tallis/broker");
  const file = join(o.dir, "broker.json");
  const now = o.now ?? (() => Date.now());
  const events = new EventEmitter();
  let state: State = readJson<State>(file) ?? {
    jobs: {}, proposals: {}, attempts: {}, receipts: [], stop: { stopped: false }, policy: o.policy ?? defaultPolicy(),
  };
  if (o.policy && !readJson<State>(file)) state.policy = o.policy;
  const save = () => writeJsonDurable(file, state);

  // Startup recovery: any attempt still "attempting" is "unknown" and stops the tenant. [F02]
  let recovered = false;
  for (const a of Object.values(state.attempts)) {
    if (a.state === "attempting") {
      a.state = "unknown";
      a.settledAt = nowIso();
      a.settledBy = "startup_recovery";
      state.stop = { stopped: true, reason: `attempt ${a.id} was in flight when the process stopped; its outcome is unknown` };
      recovered = true;
    }
  }
  if (recovered) save();

  const siteStopOn = (url: string): SiteStop | null => {
    const site = siteKeyOf(url);
    const stop = site ? state.siteStops?.[site] : undefined;
    return stop && Date.parse(stop.until) > now() ? stop : null;
  };
  const activeSiteStops = () => Object.values(state.siteStops ?? {}).filter((s) => Date.parse(s.until) > now()).map((s) => ({ ...s }));
  const unresolved = () => Object.values(state.attempts).filter((a) => a.state === "unknown" || a.state === "attempting").map((a) => a.id);
  const expires = (seconds: number) => new Date(now() + seconds * 1000).toISOString();

  function decide(input: OutwardActionInput): Omit<Decision, "id" | "expiresAt" | "policyGeneration"> {
    const p = state.policy;
    const refuse = (code: RefusalCode, reason: string, retryAfterSeconds?: number) =>
      ({ verdict: "refuse" as const, reason, refusal: retryAfterSeconds !== undefined ? { code, retryAfterSeconds } : { code } });
    if (state.stop.stopped) return refuse("stopped", `Stopped: ${state.stop.reason ?? "no reason"}`);
    const siteStop = siteStopOn(input.canonicalUrl);
    if (siteStop) return refuse("site_stopped", `Stopped for today: ${siteStop.reason}`);
    const pausing = o.pauseScope === "target"
      ? Object.values(state.attempts).filter((a) => (a.state === "unknown" || a.state === "attempting") && a.kind === input.kind && a.canonicalTarget === input.canonicalUrl)
      : unresolved();
    if (pausing.length) return refuse("unresolved_attempt", "An earlier action has an unknown outcome. The customer must resolve it first.");
    const autonomy = o.model ? o.model(input.modelId) : "autonomous";
    if (autonomy === "refused") return refuse("model_not_autonomous", `Model ${input.modelId} is not allowed.`);
    const job = state.jobs[input.jobId];
    if (!job) return refuse("target_not_in_job", "No such job.");
    const intent = job.targets[input.targetProof.targetIndex];
    if (!intent || input.targetProof.jobId !== job.id) return refuse("target_not_in_job", "The target is not in the job.");
    if (stableJson(intent) !== stableJson(input.targetProof.intent)) return refuse("target_unproven", "The proof is not for the customer's target.");
    let asks = false;
    const reasons: string[] = [];
    if (input.targetProof.match === "exact_url") {
      if (intent.kind !== "profile_url" || intent.canonicalUrl !== input.targetProof.observed.canonicalUrl || input.canonicalUrl !== intent.canonicalUrl) {
        return refuse("target_unproven", "The page is not the profile the customer gave.");
      }
    } else if (input.targetProof.match === "name_and_facts") {
      asks = true;
      reasons.push("The customer must confirm this is the right person.");
    } else {
      return refuse("target_unproven", "The page does not prove this is the customer's target.");
    }
    if (p.mode === "allowlist_only" && !p.allowlist.includes(input.canonicalUrl)) return refuse("not_allowlisted", "The target is not on the allowlist.");
    if (input.kind === "web.other") { asks = true; reasons.push("This kind of action always asks."); }
    const budget = p.budgets[input.kind];
    const counted = Object.values(state.attempts).filter((a) => a.kind === input.kind && a.state !== "not_done");
    const since = (ms: number) => counted.filter((a) => now() - Date.parse(a.claimedAt) < ms);
    const inRun = counted.filter((a) => state.proposals[a.proposalId]?.input.runId === input.runId);
    if (inRun.length >= budget.perRun) return refuse("budget_run", "The run's budget for this kind is used.");
    if (since(86400000).length >= budget.perDay) return refuse("budget_day", "Today's budget for this kind is used.");
    if (since(7 * 86400000).length >= budget.perWeek) return refuse("budget_week", "This week's budget for this kind is used.");
    if (counted.filter((a) => a.canonicalTarget === input.canonicalUrl).length >= budget.perTarget) return refuse("budget_target", "This target's budget is used.");
    const dup = counted.find((a) => a.canonicalTarget === input.canonicalUrl && now() - Date.parse(a.claimedAt) < p.duplicateSuppressionDays * 86400000);
    if (dup) return refuse("duplicate_target", "The same action to this target happened recently.");
    const last = Object.values(state.attempts).map((a) => Date.parse(a.claimedAt)).sort((a, b) => b - a)[0];
    if (last !== undefined && now() - last < p.paceSeconds * 1000) {
      const wait = Math.ceil((p.paceSeconds * 1000 - (now() - last)) / 1000);
      return refuse("pace", `Wait ${wait} seconds between actions.`, wait);
    }
    if (p.preview || autonomy === "preview_only") { asks = true; reasons.push(autonomy === "preview_only" ? "This model is Preview-only." : "Preview is on."); }
    return asks ? { verdict: "ask", reason: reasons.join(" ") } : { verdict: "run", reason: "Within policy." };
  }

  const authorityOf = (jobId: string) => {
    const own = state.authority?.[jobId];
    return own ? state.authority?.[own.rootJobId ?? jobId] : undefined;
  };
  const agent: FakeAgentBroker = Object.freeze({
    tenantId: o.tenantId,
    async checkAuthority(jobId: string, step: AuthorityStep) {
      const record = authorityOf(jobId);
      if (!record) throw new Error("job has no authority record");
      const result = checkAuthority(record, step, jobId); save(); return result;
    },
    async authorityReceipt(jobId: string) { const record = authorityOf(jobId); return record ? authorityReceipt(record, jobId) : ""; },
    async job(jobId: string) { return state.jobs[jobId] ?? null; },
    async policy() { return structuredClone(state.policy); },
    async propose(input: OutwardActionInput): Promise<Decision> {
      const base = decide(input);
      const decision: Decision = {
        id: newId("prop"), ...base, policyGeneration: state.policy.generation,
        expiresAt: expires(base.verdict === "ask" ? (o.askDecisionTtlSeconds ?? 86400) : (o.runDecisionTtlSeconds ?? 300)),
      };
      if (decision.verdict === "run" && o.risk) {
        const risk = await o.risk.assess({
          tenantId: o.tenantId, proposalId: decision.id, actionSha256: hashObject(input), policyGeneration: state.policy.generation,
          job: { id: input.jobId, text: state.jobs[input.jobId]?.text ?? "" }, kind: input.kind, targetProof: input.targetProof,
          text: input.text, textSha256: input.textSha256,
          facts: { name: input.targetProof.observed.name, headline: input.targetProof.observed.headline, pageKind: "profile" },
          schemaVersion: "1",
        }).catch(() => null);
        decision.risk = risk ?? undefined;
        if (!risk || risk.verdict === "ask") { decision.verdict = "ask"; decision.reason = `Risk check: ${risk?.reasons.join("; ") ?? "no answer"}`; decision.expiresAt = expires(o.askDecisionTtlSeconds ?? 86400); }
      }
      state.proposals[decision.id] = { id: decision.id, input, decision };
      save();
      return structuredClone(decision);
    },
    awaitDecision(proposalId: string): Promise<"approved" | "rejected" | "expired"> {
      const p = state.proposals[proposalId];
      if (!p) return Promise.resolve("rejected");
      if (p.answer) return Promise.resolve(p.answer);
      if (p.decision.verdict === "run") return Promise.resolve("approved");
      if (p.decision.verdict === "refuse") return Promise.resolve("rejected");
      return new Promise((resolve) => {
        const left = Date.parse(p.decision.expiresAt) - now();
        const timer = setTimeout(() => {
          if (!p.answer) { p.answer = "expired"; save(); }
          events.emit(proposalId, p.answer);
        }, Math.max(0, Math.min(left, 2 ** 31 - 1)));
        timer.unref?.();
        events.once(proposalId, (a: "approved" | "rejected" | "expired") => { clearTimeout(timer); resolve(a); });
      });
    },
    async claim(proposalId: string, fresh: Revalidation): Promise<ClaimResult> {
      const p = state.proposals[proposalId];
      if (!p) return { ok: false, reason: "not_approved" };
      if (state.stop.stopped || siteStopOn(p.input.canonicalUrl)) return { ok: false, reason: "stopped" };
      if (p.claimed) return { ok: false, reason: "already_claimed" };
      if (now() > Date.parse(p.decision.expiresAt)) return { ok: false, reason: "expired" };
      if (p.decision.verdict === "refuse") return { ok: false, reason: "not_approved" };
      if (p.decision.verdict === "ask" && p.answer !== "approved") return { ok: false, reason: "not_approved" };
      const i = p.input;
      // As the real broker: a NEW snapshot, a proof that names it, and everything else unchanged.
      if (!fresh.snapshotId || fresh.snapshotId === i.snapshotId || fresh.targetProof.observed.snapshotId !== fresh.snapshotId
        || fresh.generation !== i.generation || fresh.canonicalUrl !== i.canonicalUrl || fresh.elementFingerprint !== i.elementFingerprint
        || proofKey(fresh.targetProof) !== proofKey(i.targetProof) || fresh.targetProof.observed.safetySha256 !== i.targetProof.observed.safetySha256
        || (fresh.textSha256 ?? null) !== (i.textSha256 ?? null)) {
        return { ok: false, reason: "stale" };
      }
      const attempt: ExecutionAttempt = {
        id: newId("att"), proposalId, tenantId: o.tenantId, kind: i.kind, canonicalTarget: i.canonicalUrl, state: "attempting", claimedAt: new Date(now()).toISOString(),
      };
      if (i.textSha256) attempt.textSha256 = i.textSha256;
      p.claimed = attempt.id;
      state.attempts[attempt.id] = attempt;
      save();                                   // durable before returning ok
      return { ok: true, attempt: structuredClone(attempt) };
    },
    async record(attemptId: string, outcome: Outcome): Promise<Receipt> {
      const a = state.attempts[attemptId];
      if (!a) throw new Error(`no attempt ${attemptId}`);
      assertFacts(a.kind, outcome);
      if (a.state !== "attempting") throw new Error(`attempt ${attemptId} is already ${a.state}`);
      a.state = outcome.state;
      a.settledAt = nowIso();
      a.settledBy = "verifier";
      const p = state.proposals[a.proposalId]!;
      const receipt: Receipt = {
        id: newId("rcpt"), proposalId: a.proposalId, attemptId, jobId: p.input.jobId, kind: a.kind, target: a.canonicalTarget,
        state: outcome.state, evidence: outcome.evidence.map((e) => ({ id: e.id, sha256: e.artifact.sha256, facts: e.facts })),
        verifier: outcome.verifier, settledBy: "verifier", policyGeneration: p.decision.policyGeneration, modelId: p.input.modelId, at: nowIso(),
      };
      if (a.textSha256) receipt.textSha256 = a.textSha256;
      state.receipts.push(receipt);
      if (outcome.state === "unknown") state.stop = { stopped: true, reason: `attempt ${attemptId} has an unknown outcome: ${outcome.ambiguity ?? ""}` };
      save();
      return structuredClone(receipt);
    },
    async stop(reason: string) { state.stop = { stopped: true, reason }; save(); },
    async status() { return { stopped: state.stop.stopped, reason: state.stop.reason, unresolvedAttempts: unresolved() }; },
    async receipts() { return structuredClone(state.receipts); },
    async siteStop(url: string, cause: SiteStopCause): Promise<SiteStop> {
      const site = siteKeyOf(url);
      if (!site || !(cause in SITE_STOP_WHAT)) throw new Error("a site stop needs a page address and a known cause");
      const current = siteStopOn(url);
      if (current) return { ...current };
      const at = now();
      const stop: SiteStop = { site, cause, reason: fakeSiteStopReason(site, cause), at: new Date(at).toISOString(), until: new Date(at + 86_400_000).toISOString() };
      state.siteStops = { ...(state.siteStops ?? {}), [site]: stop };
      state.siteStopLog = [...(state.siteStopLog ?? []), { site, event: "latched", by: "agent", at: stop.at }];
      save();
      return { ...stop };
    },
    async siteStops() { return activeSiteStops(); },
  });

  const admin: FakeCustomerBroker = Object.freeze({
    tenantId: o.tenantId,
    async registerJob(job: Job) {
      state.jobs[job.id] = structuredClone(job);
      if (!state.authority?.[job.id]) {
        const parent = job.followUpOf?.parentJobId && state.jobs[job.followUpOf.parentJobId] ? state.authority?.[job.followUpOf.parentJobId] : undefined;
        (state.authority ??= {})[job.id] = { ...createAuthority(job.followUpOf ? "" : job.text, job.followUpOf ? [] : job.targets, job.followUpOf ? undefined : o.authorityAliases), rootJobId: parent?.rootJobId ?? (parent ? job.followUpOf!.parentJobId! : job.id) };
      }
      save();
    },
    async answerAuthority(jobId: string, questionId: string, answer: "yes" | "leave_out") {
      const record = authorityOf(jobId); if (!record) throw new Error("job has no authority record");
      answerAuthority(record, questionId, answer); save();
    },
    async confirmTarget(jobId: string, targetIndex: number, canonicalUrl: string) {
      const job = state.jobs[jobId];
      if (!job || !job.targets[targetIndex]) throw new Error("no such target");
      job.targets[targetIndex] = { kind: "profile_url", canonicalUrl };
      if (state.policy.mode === "allowlist_only" && !state.policy.allowlist.includes(canonicalUrl)) state.policy.allowlist.push(canonicalUrl);
      save();
    },
    async answer(proposalId: string, answer: "approved" | "rejected") {
      const p = state.proposals[proposalId];
      if (!p || p.answer) return;
      p.answer = now() > Date.parse(p.decision.expiresAt) ? "expired" : answer;
      save();
      events.emit(proposalId, p.answer);
    },
    async resolveAttempt(attemptId: string, resolved: "done" | "not_done", note: string) {
      const a = state.attempts[attemptId];
      if (!a || (a.state !== "unknown" && a.state !== "attempting")) throw new Error(`attempt ${attemptId} is not unresolved`);
      a.state = resolved;
      a.settledAt = nowIso();
      a.settledBy = "customer";
      const p = state.proposals[a.proposalId]!;
      const receipt: Receipt = {
        id: newId("rcpt"), proposalId: a.proposalId, attemptId, jobId: p.input.jobId, kind: a.kind, target: a.canonicalTarget, state: resolved,
        evidence: [{ id: newId("ev"), sha256: hashObject(note), facts: { resolvedByCustomer: true } }], verifier: "customer", settledBy: "customer",
        policyGeneration: p.decision.policyGeneration, modelId: p.input.modelId, at: nowIso(),
      };
      state.receipts.push(receipt);
      save();
      return structuredClone(receipt);
    },
    async clearStop() { if (!unresolved().length) { state.stop = { stopped: false }; save(); } },
    async setPreview(on: boolean) { state.policy = { ...state.policy, preview: on, generation: state.policy.generation + 1 }; save(); },
    async receipts() { return structuredClone(state.receipts); },
    async clearSiteStop(site: string) {
      const current = state.siteStops?.[site];
      if (!current) return;
      const rest = { ...state.siteStops };
      delete rest[site];
      state.siteStops = rest;
      if (Date.parse(current.until) > now()) state.siteStopLog = [...(state.siteStopLog ?? []), { site, event: "cleared", by: "customer", at: new Date(now()).toISOString() }];
      save();
    },
    async siteStops() { return activeSiteStops(); },
  });

  return {
    agent, admin, inspect: () => structuredClone(state),
    setPolicy(p: AutonomyPolicy) { state.policy = { ...p, generation: Math.max(p.generation, state.policy.generation + 1) }; save(); },
  };
}
