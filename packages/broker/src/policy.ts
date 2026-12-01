import type { AutonomyPolicy, OutwardBudget, OutwardKind } from "@tallis/contracts";
import { PHONE_FALLBACK_BUDGET } from "./phone.ts";
import { BrokerInputError } from "./util.ts";

import { MCP_FALLBACK_BUDGET } from "./connector.ts";

export const OUTWARD_KINDS: readonly OutwardKind[] = ["linkedin.connect", "linkedin.connect_note", "linkedin.message", "web.other", "web.upload", "mcp.tool", "phone.call"];
// files-2 slice 5 (Jev 0.68: fallback): a stored policy from before web.upload has no budget for it; it gets this one.
export const UPLOAD_FALLBACK_BUDGET: OutwardBudget = Object.freeze({ perRun: 3, perDay: 10, perWeek: 50, perTarget: 1 });
export const INVITATION_KINDS: readonly OutwardKind[] = ["linkedin.connect", "linkedin.connect_note"];
// ADR 133: at most 80 invitations per rolling 7 days, whatever a policy says.
export const INVITATIONS_PER_WEEK_CEILING = 80;
// phone.call: its text is the call's brief (phone.ts), the card's words, bound by the action hash.
export const TEXT_KINDS: readonly OutwardKind[] = ["linkedin.connect_note", "linkedin.message", "phone.call"];

const zeroBudget: OutwardBudget = { perRun: 0, perDay: 0, perWeek: 0, perTarget: 0 };

// No policy on disk grants nothing: Preview, generation zero, every budget zero. Nothing is written.
export function absentPolicy(): AutonomyPolicy {
  return {
    generation: 0,
    mode: "allowlist_only",
    allowlist: [],
    preview: true,
    paceSeconds: 120,
    budgets: Object.fromEntries(OUTWARD_KINDS.map((kind) => [kind, { ...zeroBudget }])) as Record<OutwardKind, OutwardBudget>,
    duplicateSuppressionDays: 30,
    maxUsdPerDay: 0,
    maxUsdPerMonth: 0,
  };
}

const whole = (value: unknown, name: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new BrokerInputError(`${name} must be a whole number`);
  return value as number;
};
const money = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new BrokerInputError(`${name} must be a non-negative number`);
  return value;
};

// Strict: unknown keys, missing kinds and invitation budgets above the ADR 133 ceiling are refused.
export function validatePolicy(raw: AutonomyPolicy): AutonomyPolicy {
  if (!raw || typeof raw !== "object") throw new BrokerInputError("policy must be an object");
  const keys = ["generation", "mode", "allowlist", "preview", "paceSeconds", "budgets", "duplicateSuppressionDays", "maxUsdPerDay", "maxUsdPerMonth"];
  const extra = Object.keys(raw).filter((key) => !keys.includes(key));
  if (extra.length) throw new BrokerInputError(`policy carries unexpected keys: ${extra.join(", ")}`);
  if (raw.mode !== "allowlist_only" && raw.mode !== "autonomous") throw new BrokerInputError("policy mode is not valid");
  if (!Array.isArray(raw.allowlist) || raw.allowlist.some((url) => typeof url !== "string" || !url)) {
    throw new BrokerInputError("allowlist must be a list of canonical URLs");
  }
  if (typeof raw.preview !== "boolean") throw new BrokerInputError("preview must be true or false");
  const budgets = {} as Record<OutwardKind, OutwardBudget>;
  for (const kind of OUTWARD_KINDS) {
    const budget = raw.budgets?.[kind] ?? (kind === "web.upload" ? UPLOAD_FALLBACK_BUDGET : kind === "mcp.tool" ? MCP_FALLBACK_BUDGET : kind === "phone.call" ? PHONE_FALLBACK_BUDGET : undefined);
    if (!budget) throw new BrokerInputError(`budget for ${kind} is missing`);
    budgets[kind] = {
      perRun: whole(budget.perRun, `${kind} perRun`),
      perDay: whole(budget.perDay, `${kind} perDay`),
      perWeek: whole(budget.perWeek, `${kind} perWeek`),
      perTarget: whole(budget.perTarget, `${kind} perTarget`),
    };
    if (INVITATION_KINDS.includes(kind) && budget.perWeek > INVITATIONS_PER_WEEK_CEILING) {
      throw new BrokerInputError(`${kind} perWeek is above ${INVITATIONS_PER_WEEK_CEILING} (ADR 133)`);
    }
  }
  const extraKinds = Object.keys(raw.budgets).filter((kind) => !OUTWARD_KINDS.includes(kind as OutwardKind));
  if (extraKinds.length) throw new BrokerInputError(`budgets name unknown kinds: ${extraKinds.join(", ")}`);
  return {
    generation: whole(raw.generation, "generation"),
    mode: raw.mode,
    allowlist: [...raw.allowlist],
    preview: raw.preview,
    paceSeconds: whole(raw.paceSeconds, "paceSeconds"),
    budgets,
    duplicateSuppressionDays: whole(raw.duplicateSuppressionDays, "duplicateSuppressionDays"),
    maxUsdPerDay: money(raw.maxUsdPerDay, "maxUsdPerDay"),
    maxUsdPerMonth: money(raw.maxUsdPerMonth, "maxUsdPerMonth"),
  };
}
