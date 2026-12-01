// The wall between the agent and the customer surface. [F17] The loop is handed only this object: the
// AgentBroker methods, bound, frozen, with no prototype and no path to anything else.
import type { AgentBroker } from "@tallis/contracts";

export const AGENT_BROKER_METHODS = ["checkAuthority", "authorityReceipt", "job", "policy", "propose", "awaitDecision", "claim", "record", "stop", "status", "receipts"] as const;
// site-guard lane (proposed for the contract): latch a site's stop and read the stops. Passed when the broker has them;
// a broker without them makes the runner fall back to the tenant stop. Clearing a site stop is the customer's only.
export const SITE_GUARD_METHODS = ["siteStop", "siteStops"] as const;
// one-tap-job (contract 3g): propose a plan, carry its exact broker-owned continuation, wait for it, read it. Answering a plan is the customer's only (answerPlan).
export const PLAN_METHODS = ["proposePlan", "continuePlan", "awaitPlan", "plan"] as const;
export const CUSTOMER_ONLY_METHODS = ["answerAuthority", "registerJob", "confirmTarget", "answer", "resolveAttempt", "clearStop", "setPreview", "clearSiteStop", "answerPlan"] as const;

export function agentOnly(broker: AgentBroker): AgentBroker {
  const facade = Object.create(null) as Record<string, unknown>;
  facade.tenantId = broker.tenantId;
  const source = broker as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const m of AGENT_BROKER_METHODS) {
    const fn = source[m];
    if (typeof fn !== "function") throw new Error(`the broker has no ${m}`);
    facade[m] = (...args: unknown[]) => fn.apply(broker, args);
  }
  for (const m of [...SITE_GUARD_METHODS, ...PLAN_METHODS]) {
    const fn = source[m];
    if (typeof fn === "function") facade[m] = (...args: unknown[]) => fn.apply(broker, args);
  }
  return Object.freeze(facade) as unknown as AgentBroker;
}
