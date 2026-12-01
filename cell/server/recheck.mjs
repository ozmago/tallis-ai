// Lane recheck (2026-10-11): the cell's schedule for Tallis's looks again. The browser writes a plan per unknown message
// or connect (rechecks/<attemptId>.json, before the unknown is recorded); this reads the plans on start and every
// tickMs, and when one is due it runs one read-only look (the host's recheckLook) in the site browser:
//   - only while the broker still holds the attempt unknown (never after the customer answered);
//   - only while no run holds the site browser and the customer does not hold the screen (it waits for the next tick);
//   - holding the browser slot meanwhile (no run starts, the pane does not open).
// Chat events (the one-tap-job lane reads them too): { type: "recheck", attemptId, proposalId, kind, target, state,
// dueAt?, why?, line, at } with state "waiting" (a look is due at dueAt), "settled" (just before the receipt) or
// "customer" (it stays unknown: why says what Tallis saw). A settlement then appends the broker's receipt as
// { type: "receipt", receipt } (settledBy "recheck"), with notSent on a not_done: Try again is safe then.
import { readRecheckPlans, writeRecheckPlan } from "../../packages/browser/src/recheck.ts";
import { proofOf } from "./proofs.mjs";

export const RECHECK_TICK_MS = 30_000;
const isMessage = (kind) => kind === "linkedin.message";

// The chat's line for each state, in the customer's words (closed set; `why` is the recheck's own plain reason).
export function recheckLine(plan, state, outcome) {
  const what = isMessage(plan.kind) ? "message" : "invitation";
  if (state === "waiting") return `The ${what}'s outcome is unknown. Tallis will check the page again shortly.`;
  if (state === "settled" && outcome === "done") return isMessage(plan.kind) ? "Tallis checked the page: it was sent." : "Tallis checked the page: the invitation was sent.";
  if (state === "settled") return isMessage(plan.kind) ? "Tallis looked twice: it is not in the thread." : "Tallis looked twice: the invitation is not on their profile.";
  return `Tallis could not tell from the page whether the ${what} went out (${plan.why ?? "the page did not show it"}). Check it on the site and say whether it happened.`;
}
export const RECHECK_NOT_SENT = { message: "Tallis looked twice: it is not in the thread.", invitation: "Tallis looked twice: the invitation is not on their profile." };

export class Rechecker {
  constructor({ stateRoot, eventLog, agentBroker, host, look, now = () => Date.now(), tickMs = RECHECK_TICK_MS }) {
    this.stateRoot = stateRoot;
    this.eventLog = eventLog;
    this.agentBroker = agentBroker;
    this.host = host;              // reserveBrowser(), customerHoldsPane()
    this.look = look;              // (plan) => lookAgain's result
    this.now = now;
    this.tickMs = tickMs;
    this.timer = null;
    this.running = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.tickMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  plans() { try { return readRecheckPlans(this.stateRoot); } catch { return []; } }

  // One pass at a time.
  tick() {
    this.running ??= this.pass().finally(() => { this.running = null; });
    return this.running;
  }

  async pass() {
    // Codex review F8: a crash after a plan was saved settled or customer, and before its chat events: published now.
    for (const plan of this.plans().filter((p) => p.state !== "waiting")) await this.reconcile(plan);
    for (const plan of this.plans().filter((p) => p.state === "waiting")) {
      this.announce(plan, "waiting");
      if (Date.parse(plan.dueAt) > this.now()) continue;
      let status;
      try { status = await this.agentBroker.status(); } catch { return; }
      // The customer answered, or it was settled otherwise: nothing more to do.
      if (!status?.unresolvedAttempts?.includes(plan.attemptId)) {
        writeRecheckPlan(this.stateRoot, { ...plan, state: "settled", why: "it is no longer unknown" });
        continue;
      }
      if (this.host.customerHoldsPane?.()) continue;
      const release = this.host.reserveBrowser?.();
      if (!release) continue;
      let result;
      try {
        result = await this.look(plan);
      } catch (error) {
        const failed = { ...plan, state: "customer", why: `the look could not run: ${String(error?.message ?? error).slice(0, 120)}` };
        writeRecheckPlan(this.stateRoot, failed);
        this.announce(failed, "customer");
        continue;
      } finally {
        release();
      }
      this.publish(result);
    }
  }

  publish({ plan, receipt }) {
    if (plan.state === "waiting") { this.announce(plan, "waiting"); return; }
    if (plan.state === "customer") { this.announce(plan, "customer"); return; }
    if (plan.state === "settled" && receipt) {
      this.announce(plan, "settled", receipt.state);
      const notSent = receipt.state === "not_done" ? { why: isMessage(plan.kind) ? RECHECK_NOT_SENT.message : RECHECK_NOT_SENT.invitation } : null;
      // proof lane: the proof kept at the click, if any, shows with the settled receipt.
      const proof = proofOf(this.stateRoot, receipt);
      this.eventLog.append({ type: "receipt", receipt, ...(notSent ? { notSent } : {}), ...(proof ? { proof } : {}) });
    }
  }

  // A terminal plan's chat events, once each: the customer's line, or (settled by this recheck, no why) the broker's own
  // recheck receipt from its receipts.
  async reconcile(plan) {
    if (plan.state === "customer") { this.announce(plan, "customer"); return; }
    if (plan.state !== "settled" || plan.why) return;
    const id = `r-${plan.proposalId}-recheck`;
    if (this.eventLog.after(0).some((e) => e.type === "receipt" && e.receipt?.id === id)) return;
    let receipts;
    try { receipts = await this.agentBroker.receipts(); } catch { return; }
    const receipt = (receipts ?? []).find((r) => r?.id === id);
    if (receipt) this.publish({ plan, receipt });
  }

  // One event per state (and per due time while waiting). Codex review F9: on the agent whose job it was.
  announce(plan, state, outcome) {
    const seen = this.eventLog.after(0).some((e) => e.type === "recheck" && e.attemptId === plan.attemptId && e.state === state
      && (state !== "waiting" || e.dueAt === plan.dueAt));
    if (seen) return;
    const agentId = this.host.agentIndex?.jobAgent?.(plan.jobId);
    this.eventLog.append({
      ...(typeof agentId === "string" ? { agentId } : {}),
      type: "recheck", attemptId: plan.attemptId, proposalId: plan.proposalId, kind: plan.kind, target: plan.canonicalTarget, state,
      ...(state === "waiting" ? { dueAt: plan.dueAt } : {}), ...(state === "settled" ? { outcome } : {}),
      ...(state === "customer" && plan.why ? { why: plan.why } : {}), line: recheckLine(plan, state, outcome), at: new Date(this.now()).toISOString(),
    });
  }
}
