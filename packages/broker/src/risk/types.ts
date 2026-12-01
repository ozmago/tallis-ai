import type { RiskCheck, RiskInput, RiskVerdict, SecretRef } from "@tallis/contracts";

export interface RiskUsage {
  actualUsd: number;
  tokens: { input: number; output: number; cachedInput: number };
  provider: string;
  modelId: string;
}

// A RiskCheck that reports its price, so the broker can reserve before and settle after [F09].
// A plain RiskCheck is settled at the broker's default estimate.
export interface MeteredRiskCheck extends RiskCheck {
  readonly estimateUsd: number;
  // The risk_credential it spends. When present, the broker binds it to the tenant it serves.
  readonly credential?: SecretRef;
  assessWithUsage(input: RiskInput): Promise<{ verdict: RiskVerdict; usage: RiskUsage | null }>;
}

export const isMetered = (check: RiskCheck): check is MeteredRiskCheck =>
  typeof (check as MeteredRiskCheck).assessWithUsage === "function";

export const RISK_TIMEOUT_MS = 3000;
