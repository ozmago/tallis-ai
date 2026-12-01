// Lane recheck: one look again, as the cell runs it (recheck.ts decides; this drives the page and talks to the broker).
// The cell gives a fresh tab (it closed the one the click ran in) and calls this when the plan is due, never while a run
// holds the browser or the customer holds the screen, and only while the broker still holds the attempt unknown.
import type { AgentBroker, Outcome, Receipt } from "@tallis/contracts";
import type { Page } from "playwright-core";
import type { BlockedHost } from "./site-target.ts";
import type { SiteProfile } from "./site.ts";
import { judge, nextStep, writeRecheckPlan, type RecheckLook, type RecheckPlan, type RecheckStep } from "./recheck.ts";
import { PageTools } from "./tools.ts";

export interface RecheckBroker extends Pick<AgentBroker, "job" | "status"> {
  settleByRecheck(attemptId: string, outcome: Outcome): Promise<Receipt>;
}

export interface LookResult { plan: RecheckPlan; look: RecheckLook; step: RecheckStep; receipt?: Receipt }

const noHelp = {
  open: async () => { throw new Error("a recheck never asks for help"); },
  waitHandBack: async () => { throw new Error("a recheck never asks for help"); },
};

export async function lookAgain(o: {
  page: Page; plan: RecheckPlan; broker: RecheckBroker; stateRoot: string; allowedOrigins: string[];
  ownsContext?: boolean; blockedHost?: BlockedHost; resolvesPublic?: (hostname: string) => Promise<boolean>; site?: SiteProfile;
  now?: () => Date;
  gapMs?: number;                     // the wait before the second look (tests and the fixture cell only shorten it)
}): Promise<LookResult> {
  const now = o.now ?? (() => new Date());
  const plan: RecheckPlan = { ...o.plan, looks: [...o.plan.looks] };
  const job = await o.broker.job(plan.jobId).catch(() => null);
  let look: RecheckLook;
  if (!job) {
    look = { at: now().toISOString(), result: "other", why: "the request this action belonged to is gone" };
  } else {
    const tools = await PageTools.create({
      page: o.page, broker: o.broker as unknown as AgentBroker, job, runId: plan.runId, runDir: plan.runDir, modelId: plan.modelId,
      stateRoot: o.stateRoot, help: noHelp, retryBudget: { left: () => false, used: () => {} }, allowedOrigins: o.allowedOrigins,
      ...(o.ownsContext !== undefined ? { ownsContext: o.ownsContext } : {}), ...(o.blockedHost ? { blockedHost: o.blockedHost } : {}),
      ...(o.resolvesPublic ? { resolvesPublic: o.resolvesPublic } : {}), ...(o.site ? { site: o.site } : {}),
    });
    try {
      const read = await tools.readForRecheck(plan.url, plan.kind);
      // The page is left at once, still read only (Codex review F5): none of its code stays to act after the look, and
      // what it tried while it went is judged too.
      await tools.leaveClickPage();
      const all = await tools.finishRecheck();
      look = judge(plan, { ...read, blocked: all }, now());
    } finally {
      await tools.finishRecheck();
      tools.release();
    }
  }
  const step = nextStep(plan, look, o.gapMs);
  plan.looks.push(look);
  let receipt: Receipt | undefined;
  if ("settle" in step) {
    try {
      receipt = await o.broker.settleByRecheck(plan.attemptId, { state: step.settle, evidence: step.evidence, verifier: step.verifier });
      plan.state = "settled";
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      // The customer answered meanwhile (it is no longer unknown): nothing more to do. Anything else: the customer decides.
      if (/not unknown/.test(message)) { plan.state = "settled"; plan.why = "the customer answered first"; }
      else { plan.state = "customer"; plan.why = `the broker did not settle it: ${message.slice(0, 160)}`; }
    }
  } else if ("again" in step) {
    plan.dueAt = step.again;
  } else {
    plan.state = "customer";
    plan.why = step.customer;
  }
  writeRecheckPlan(o.stateRoot, plan);
  return { plan, look, step, ...(receipt ? { receipt } : {}) };
}
