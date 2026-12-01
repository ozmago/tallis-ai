// The tenant's spending ledger [F09]. Every priced call reserves first and settles after. An open
// reservation counts at its estimate until it settles, so a crash mid-call never under-counts.
// Windows are rolling: the last 24 hours against maxUsdPerDay, the last 30 days against maxUsdPerMonth.
import { randomUUID } from "node:crypto";
import type { AutonomyPolicy, UsageReservation, UsageSettlement } from "@tallis/contracts";
import type { RiskUsage } from "./risk/types.ts";
import type { TenantStore } from "./store.ts";
import { assertRecordId, BrokerInputError, DAY_MS, iso } from "./util.ts";

export class UsageLedger {
  private readonly store: TenantStore;
  private readonly now: () => number;

  constructor(store: TenantStore, now: () => number) {
    this.store = store;
    this.now = now;
  }

  spentWithin(windowMs: number): number {
    const since = this.now() - windowMs;
    const settled = new Map(this.store.settlements().map((s) => [s.reservationId, s]));
    let total = 0;
    for (const reservation of this.store.reservations()) {
      const settlement = settled.get(reservation.id);
      const at = Date.parse(settlement?.at ?? reservation.at);
      if (at > since) total += settlement ? settlement.actualUsd : reservation.estimateUsd;
    }
    return total;
  }

  // Fails closed: a latched overrun, or spend at or over either cap.
  blocked(policy: AutonomyPolicy = this.store.policy()): boolean {
    return this.store.usageOverrun() !== null
      || this.spentWithin(DAY_MS) >= policy.maxUsdPerDay
      || this.spentWithin(30 * DAY_MS) >= policy.maxUsdPerMonth;
  }

  // `estimateUsd` is the MAXIMUM charge the call may cost; a settlement above it latches an overrun.
  // Null when that maximum would cross a cap or an overrun is latched: the caller must not call.
  reserve(input: { runId: string; purpose: UsageReservation["purpose"]; estimateUsd: number }, policy: AutonomyPolicy = this.store.policy()): UsageReservation | null {
    if (!money(input.estimateUsd)) throw new BrokerInputError("a maximum charge must be a finite, non-negative price");
    if (!["model", "risk", "progress"].includes(input.purpose)) throw new BrokerInputError("usage purpose is not valid");
    assertRecordId(input.runId, "run id");
    if (this.store.usageOverrun()) return null;
    if (this.spentWithin(DAY_MS) + input.estimateUsd > policy.maxUsdPerDay) return null;
    if (this.spentWithin(30 * DAY_MS) + input.estimateUsd > policy.maxUsdPerMonth) return null;
    const reservation: UsageReservation = { id: `u-${randomUUID()}`, runId: input.runId, purpose: input.purpose, estimateUsd: input.estimateUsd, at: iso(this.now()) };
    this.store.writeReservation({ ...reservation, tenantId: this.store.tenantId });
    return reservation;
  }

  // Settles once, with checked numbers. The real cost is always recorded; if it exceeds the
  // reservation or pushes spend over a cap, the tenant is latched to usage_budget refusals.
  settle(reservation: UsageReservation, usage: RiskUsage, policy: AutonomyPolicy = this.store.policy()): UsageSettlement {
    const stored = this.store.reservation(reservation?.id);
    if (!stored || stored.tenantId !== this.store.tenantId) throw new BrokerInputError("no such reservation");
    if (this.store.settlementFor(stored.id)) throw new BrokerInputError("this reservation is already settled");
    const tokens = usage?.tokens;
    if (!money(usage?.actualUsd) || !tokens || ![tokens.input, tokens.output, tokens.cachedInput].every((n) => Number.isSafeInteger(n) && n >= 0)
      || typeof usage.provider !== "string" || !usage.provider || typeof usage.modelId !== "string" || !usage.modelId) {
      // A settlement that cannot be read is charged at its maximum and latches the overrun.
      this.store.writeSettlement({ reservationId: stored.id, actualUsd: stored.estimateUsd, tokens: { input: 0, output: 0, cachedInput: 0 }, provider: "invalid", modelId: "invalid", at: iso(this.now()) });
      this.store.writeUsageOverrun("A usage settlement could not be read.", iso(this.now()));
      throw new BrokerInputError("usage settlement is not valid");
    }
    const settlement: UsageSettlement = {
      reservationId: stored.id, actualUsd: usage.actualUsd, tokens: { input: tokens.input, output: tokens.output, cachedInput: tokens.cachedInput },
      provider: usage.provider, modelId: usage.modelId, at: iso(this.now()),
    };
    this.store.writeSettlement(settlement);
    if (usage.actualUsd > stored.estimateUsd) {
      this.store.writeUsageOverrun("A call cost more than its reservation.", iso(this.now()));
    } else if (this.spentWithin(DAY_MS) > policy.maxUsdPerDay || this.spentWithin(30 * DAY_MS) > policy.maxUsdPerMonth) {
      this.store.writeUsageOverrun("Spending went over the limit.", iso(this.now()));
    }
    return settlement;
  }
}

const money = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
