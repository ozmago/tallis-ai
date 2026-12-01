// Run limits and usage. [F09, F15] Limits are copied at run start. Every priced call reserves first
// and settles after. A counter at its limit refuses the next unit; a settlement over a limit stops at
// once. A cap is a typed stop, never "done". The active clock runs only while the loop runs.
import type { RunLimits, RunUsage, StopReason, UsageReservation, UsageSettlement } from "@tallis/contracts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appendLineDurable, newId, nowIso } from "@tallis/browser";

export const DEFAULT_LIMITS: RunLimits = {
  maxTurns: 60,
  maxModelTokens: 400_000,
  maxModelCostUsd: 0.5,
  maxAdvisorCostUsd: 0.05,
  maxActiveMinutes: 30,
  maxToolCalls: 200,
  maxSnapshotTokens: 4_000,
  maxSnapshotArtifacts: 300,
  maxRetries: 10,
  maxOutwardProposals: 5,
  maxWebSearches: 20,
  maxWebFetches: 20,
};

export function emptyUsage(): RunUsage {
  return {
    turns: 0, modelTokens: { input: 0, output: 0, cachedInput: 0 }, modelCostUsd: 0, advisorCalls: { risk: 0, progress: 0 },
    advisorCostUsd: 0, activeMs: 0, toolCalls: 0, snapshotArtifacts: 0, retries: 0, outwardProposals: 0, outwardClaims: 0, outwardEffects: {},
  };
}

const limit = (l: keyof RunLimits): StopReason => ({ kind: "limit", limit: l });
type Estimate = { inputTokens: number; maxOutputTokens: number; usd: number };

// Most artifacts one call can write: a read writes one; an outward action may read before it
// proposes, again before the claim, and after the click.
export const ARTIFACTS_PER_TOOL: Record<string, number> = { navigate: 1, snapshot: 1, click: 1, type: 1, scroll: 1, requestHelp: 1, outwardAction: 3 };
// The provider's input already holds its cached tokens (ModelUsage.input), so they are not added again (research-depth
// lane, Jev 0.91: live s06 used 746k tokens and was stopped as if it had used 998k).
export const totalTokens = (u: RunUsage) => u.modelTokens.input + u.modelTokens.output;

export class UsageMeter {
  get limits(): RunLimits { return this.caps; }
  private caps: RunLimits;
  readonly usage: RunUsage;
  private readonly log: string;
  private readonly clock: () => number;
  private since: number | null = null;

  constructor(opts: { limits: RunLimits; usage?: RunUsage; runId: string; stateRoot: string; runDir: string; clock?: () => number }) {
    this.caps = Object.freeze({ ...opts.limits });
    this.usage = opts.usage ? structuredClone(opts.usage) : emptyUsage();
    this.log = join(opts.stateRoot, opts.runDir, "usage.jsonl");
    this.clock = opts.clock ?? (() => performance.now());
    this.runId = opts.runId;
  }
  private readonly runId: string;

  // paused-holds lane: a resume may lower the money cap to what the plan has left for the run; never raise it.
  lowerModelCost(usd: number): void {
    if (Number.isFinite(usd) && usd < this.caps.maxModelCostUsd) this.caps = Object.freeze({ ...this.caps, maxModelCostUsd: Math.max(0, usd) });
  }

  // act-connect (BUGS LI7): an approved plan may need more outward calls than one run's default (each line's send, a
  // pace wait, the browser's own refusals); the plan's lines are the bound then (the broker refuses anything else).
  raiseOutwardProposals(n: number): void {
    if (Number.isFinite(n) && n > this.caps.maxOutwardProposals) this.caps = Object.freeze({ ...this.caps, maxOutwardProposals: n });
  }

  // A plan preserved at a mechanical limit still needs room after its approval. One bounded allowance,
  // based on the already kept lines; never reset usage or raise money, token, advisor or retry caps.
  planWorkingRoom(lines: number): void {
    const n = Math.max(0, Math.min(20, Math.floor(lines)));
    if (!n) return;
    this.caps = Object.freeze({ ...this.caps,
      maxTurns: Math.max(this.caps.maxTurns, this.usage.turns + n * 6 + 1),
      maxToolCalls: Math.max(this.caps.maxToolCalls, this.usage.toolCalls + n * 6),
      maxSnapshotArtifacts: Math.max(this.caps.maxSnapshotArtifacts, this.usage.snapshotArtifacts + n * 10),
      maxActiveMinutes: Math.max(this.caps.maxActiveMinutes, this.activeMs() / 60_000 + n * 2),
    });
  }

  // ---- the active clock (paused while suspended)
  startClock(): void { if (this.since === null) this.since = this.clock(); }
  pauseClock(): void { if (this.since !== null) { this.usage.activeMs += this.clock() - this.since; this.since = null; } }
  activeMs(): number { return this.usage.activeMs + (this.since !== null ? this.clock() - this.since : 0); }
  snapshotUsage(): RunUsage { const u = structuredClone(this.usage); u.activeMs = this.activeMs(); return u; }

  checkActive(): StopReason | null {
    return this.activeMs() >= this.limits.maxActiveMinutes * 60_000 ? limit("maxActiveMinutes") : null;
  }

  // ---- the main model
  reserveModel(estimate: { inputTokens: number; maxOutputTokens: number; usd: number }): StopReason | UsageReservation {
    if (this.usage.turns >= this.limits.maxTurns) return limit("maxTurns");
    if (totalTokens(this.usage) + estimate.inputTokens + estimate.maxOutputTokens > this.limits.maxModelTokens) return limit("maxModelTokens");
    if (this.usage.modelCostUsd + estimate.usd > this.limits.maxModelCostUsd) return limit("maxModelCostUsd");
    const r: UsageReservation = { id: newId("res"), runId: this.runId, purpose: "model", estimateUsd: estimate.usd, at: nowIso() };
    // The token estimate goes to the log beside the reservation, so recoverFromLog can charge it too (review f1).
    appendLineDurable(this.log, JSON.stringify({ reserve: r, tokens: { input: estimate.inputTokens, output: estimate.maxOutputTokens } }));
    return r;
  }

  // research-depth lane: the cap this turn would leave no room under for one more turn of the same size (the run's last
  // answer), or null. The caps are unchanged; the run only stops one turn earlier, to answer.
  // `next`: the last turn's size at the most (this turn's result may grow the prompt; review F3).
  roomForTwo(estimate: Estimate, next: Estimate = estimate): StopReason | null {
    if (this.usage.turns + 2 > this.limits.maxTurns) return limit("maxTurns");
    if (totalTokens(this.usage) + estimate.inputTokens + estimate.maxOutputTokens + next.inputTokens + next.maxOutputTokens > this.limits.maxModelTokens) return limit("maxModelTokens");
    if (this.usage.modelCostUsd + estimate.usd + next.usd > this.limits.maxModelCostUsd) return limit("maxModelCostUsd");
    return null;
  }

  // How many more turns fit before roomForTwo ends the run, the last answer's turn included. A read turn costs what
  // the last one really cost (`per`); the two reservations roomForTwo keeps are at their full size. Counting reads at
  // the reservation's size (its whole output cap) said "about 4 turns left" on the first turn of an eval run that had
  // room for about 15, and the model skipped its last searches.
  // `grow`: how much each prompt grows (the last turn's growth): each later turn and both reservations grow by it, so
  // the count steps turn by turn as roomForTwo will (review R1: a fixed size said 5 turns left on the last read).
  // 0 when not even one reservation fits (review R2).
  turnsLeft(estimate: Estimate, per?: { tokens: number; usd: number }, next: Estimate = estimate, grow = { tokens: 0, usd: 0 }): number {
    const L = this.limits;
    let tokens = totalTokens(this.usage), usd = this.usage.modelCostUsd;
    const grown = (e: Estimate): Estimate => ({ inputTokens: e.inputTokens + grow.tokens, maxOutputTokens: e.maxOutputTokens, usd: e.usd + grow.usd });
    let e = grown(estimate), n = grown(next);
    if (this.usage.turns >= L.maxTurns || tokens + e.inputTokens + e.maxOutputTokens > L.maxModelTokens || usd + e.usd > L.maxModelCostUsd) return 0;
    let perTokens = (per?.tokens ?? estimate.inputTokens + estimate.maxOutputTokens) + grow.tokens, perUsd = (per?.usd ?? estimate.usd) + grow.usd;
    let reads = 0;
    const most = Math.min(L.maxTurns - this.usage.turns - 1, 1_000);
    while (reads < most && tokens + e.inputTokens + e.maxOutputTokens + n.inputTokens + n.maxOutputTokens <= L.maxModelTokens && usd + e.usd + n.usd <= L.maxModelCostUsd) {
      tokens += perTokens; usd += perUsd; reads += 1;
      e = grown(e); n = grown(n); perTokens += grow.tokens; perUsd += grow.usd;
    }
    return reads + 1;
  }

  // `turn: false`: a provider attempt that failed (one reservation per provider attempt, review f10): its cost and
  // tokens count, it is not a turn.
  settleModel(r: UsageReservation, s: Omit<UsageSettlement, "reservationId" | "at">, opts: { turn?: boolean } = {}): StopReason | null {
    if (opts.turn !== false) this.usage.turns += 1;
    this.usage.modelTokens.input += s.tokens.input;
    this.usage.modelTokens.output += s.tokens.output;
    this.usage.modelTokens.cachedInput += s.tokens.cachedInput;
    this.usage.modelCostUsd += s.actualUsd;
    const settlement: UsageSettlement = { ...s, reservationId: r.id, at: nowIso() };
    appendLineDurable(this.log, JSON.stringify({ settle: settlement }));
    if (totalTokens(this.usage) > this.limits.maxModelTokens) return limit("maxModelTokens");
    if (this.usage.modelCostUsd > this.limits.maxModelCostUsd) return limit("maxModelCostUsd");
    return null;
  }

  // After a crash (restart, decision 11): the usage log is the record. A reservation with no settlement was open
  // when the process stopped (a model call may have been billed): it is settled now at its most, cost and tokens. Totals the log
  // holds beyond the run record's (a settlement written before the record was saved) are taken over.
  recoverFromLog(): void {
    if (!existsSync(this.log)) return;
    const reserves = new Map<string, UsageReservation>();
    const reservedTokens = new Map<string, { input: number; output: number }>();
    const settles: UsageSettlement[] = [];
    for (const line of readFileSync(this.log, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry: { reserve?: UsageReservation; tokens?: { input: number; output: number }; settle?: UsageSettlement };
      try { entry = JSON.parse(line); } catch { continue; }       // a line cut by the crash
      if (entry.reserve) reserves.set(entry.reserve.id, entry.reserve);
      if (entry.reserve && entry.tokens) reservedTokens.set(entry.reserve.id, entry.tokens);
      if (entry.settle) settles.push(entry.settle);
    }
    const settled = new Set(settles.map((s) => s.reservationId));
    for (const r of reserves.values()) {
      if (settled.has(r.id)) continue;
      const t = reservedTokens.get(r.id);
      const s: UsageSettlement = {
        reservationId: r.id, actualUsd: r.estimateUsd, tokens: { input: t?.input ?? 0, output: t?.output ?? 0, cachedInput: 0 }, provider: "cut-by-restart", modelId: "", at: nowIso(),
      };
      appendLineDurable(this.log, JSON.stringify({ settle: s }));
      settles.push(s);
    }
    const sum = { model: 0, advisor: 0, input: 0, output: 0, cachedInput: 0, turns: 0 };
    for (const s of settles) {
      const purpose = reserves.get(s.reservationId)?.purpose ?? "model";
      if (purpose !== "model") { sum.advisor += s.actualUsd; continue; }
      sum.model += s.actualUsd;
      sum.input += s.tokens.input; sum.output += s.tokens.output; sum.cachedInput += s.tokens.cachedInput;
      if (!["attempt-failed", "attempt-rejected", "cut-by-restart"].includes(s.provider)) sum.turns += 1;
    }
    const u = this.usage;
    u.modelCostUsd = Math.max(u.modelCostUsd, sum.model);
    u.advisorCostUsd = Math.max(u.advisorCostUsd, sum.advisor);
    u.modelTokens.input = Math.max(u.modelTokens.input, sum.input);
    u.modelTokens.output = Math.max(u.modelTokens.output, sum.output);
    u.modelTokens.cachedInput = Math.max(u.modelTokens.cachedInput, sum.cachedInput);
    u.turns = Math.max(u.turns, sum.turns);
  }

  // ---- advisors: the progress check, and the broker's RiskCheck, reserved at its most before each outward
  // proposal (review f7: the run's advisor cap covers both, as RunLimits says)
  reserveAdvisor(purpose: "progress" | "risk", usd: number): StopReason | UsageReservation {
    if (this.usage.advisorCostUsd + usd > this.limits.maxAdvisorCostUsd) return limit("maxAdvisorCostUsd");
    const r: UsageReservation = { id: newId("res"), runId: this.runId, purpose, estimateUsd: usd, at: nowIso() };
    appendLineDurable(this.log, JSON.stringify({ reserve: r }));
    return r;
  }

  // `ran: false`: the call never happened (a proposal the broker decided before any RiskCheck): not counted.
  settleAdvisor(r: UsageReservation, actualUsd: number, modelId: string, opts: { ran?: boolean } = {}): StopReason | null {
    if (opts.ran !== false) { if (r.purpose === "progress") this.usage.advisorCalls.progress += 1; else this.usage.advisorCalls.risk += 1; }
    this.usage.advisorCostUsd += actualUsd;
    appendLineDurable(this.log, JSON.stringify({ settle: { reservationId: r.id, actualUsd, tokens: { input: 0, output: 0, cachedInput: 0 }, provider: "openrouter", modelId, at: nowIso() } }));
    return this.usage.advisorCostUsd > this.limits.maxAdvisorCostUsd ? limit("maxAdvisorCostUsd") : null;
  }

  advisorOver(): StopReason | null { return this.usage.advisorCostUsd > this.limits.maxAdvisorCostUsd ? limit("maxAdvisorCostUsd") : null; }

  // ---- tools
  beforeToolCall(tool: string): StopReason | null {
    if (this.usage.toolCalls >= this.limits.maxToolCalls) return limit("maxToolCalls");
    // Reserve the most snapshot artifacts the tool can write, so none crosses the cap mid-action. [f6]
    const need = ARTIFACTS_PER_TOOL[tool] ?? 0;
    if (need && this.usage.snapshotArtifacts + need > this.limits.maxSnapshotArtifacts) return limit("maxSnapshotArtifacts");
    if (tool === "outwardAction" && this.usage.outwardProposals >= this.limits.maxOutwardProposals) return limit("maxOutwardProposals");
    this.usage.toolCalls += 1;
    if (tool === "outwardAction") this.usage.outwardProposals += 1;
    return null;
  }

  artifactWritten(): void { this.usage.snapshotArtifacts += 1; }
  artifactsOver(): StopReason | null { return this.usage.snapshotArtifacts > this.limits.maxSnapshotArtifacts ? limit("maxSnapshotArtifacts") : null; }

  retryLeft(): boolean { return this.usage.retries < this.limits.maxRetries; }
  retryUsed(): void { this.usage.retries += 1; }
}
