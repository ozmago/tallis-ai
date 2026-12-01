// The fixture adapter (lane phone-calls, done-test): a fake PhoneAdapter that plays a scripted callee's lines and returns
// platform-shaped events and end reasons. No phone network, no platform, no real number: the callee is a script, and
// time is the script's own (no real waiting), so a whole call takes milliseconds.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { CallBrief } from "@tallis/contracts";
import { AdapterRefusal, MAX_CALL_SECONDS, MAX_HOLD_SECONDS, type CallEvent, type CallReport, type CallTarget, type PhoneAdapter } from "../adapter.ts";
import { CallBrain } from "../brain.ts";
import type { CallModel } from "../model.ts";
import type { CalleeScript } from "./callee.ts";

interface Live {
  events: CallEvent[];
  waiters: (() => void)[];
  done: Promise<CallReport>;
  endAsked: boolean;
}

export interface FixtureAdapterOptions {
  model: CallModel;
  callee: (target: CallTarget) => CalleeScript;
  // Claim ids placed, one per line, written before the call starts: a restart never places one again.
  ledgerPath?: string;
  // Called between steps (tests): lets a test stop the call midway or look at the live line.
  onStep?: (callId: string, event: CallEvent) => void | Promise<void>;
}

export class FixtureAdapter implements PhoneAdapter {
  readonly name = "fixture";
  private readonly placed = new Set<string>();
  private readonly calls = new Map<string, Live>();
  private seq = 0;
  private readonly o: FixtureAdapterOptions;
  constructor(o: FixtureAdapterOptions) {
    this.o = o;
    if (o.ledgerPath && existsSync(o.ledgerPath)) for (const id of readFileSync(o.ledgerPath, "utf8").split("\n")) if (id) this.placed.add(id);
  }

  placedCount(): number { return this.placed.size; }

  async place(claimId: string, target: CallTarget, brief: CallBrief): Promise<string> {
    if (typeof claimId !== "string" || !claimId) throw new AdapterRefusal("not_placed", "a call needs its claim id");
    if (this.placed.has(claimId)) throw new AdapterRefusal("already_placed", "this claim already placed a call; it is never placed again");
    this.placed.add(claimId);
    if (this.o.ledgerPath) appendFileSync(this.o.ledgerPath, `${claimId}\n`, { mode: 0o600 });
    const callId = `call_fx_${(++this.seq).toString(16).padStart(8, "0")}`;
    const live: Live = { events: [], waiters: [], done: Promise.resolve(null as unknown as CallReport), endAsked: false };
    live.done = this.run(callId, live, target, brief);
    this.calls.set(callId, live);
    return callId;
  }

  async *events(callId: string): AsyncIterable<CallEvent> {
    const live = this.require(callId);
    let i = 0;
    for (;;) {
      while (i < live.events.length) {
        const e = live.events[i++]!;
        yield e;
        if (e.type === "ended") return;
      }
      await new Promise<void>((resolve) => live.waiters.push(resolve));
    }
  }

  result(callId: string): Promise<CallReport> { return this.require(callId).done; }

  async end(callId: string): Promise<void> { this.require(callId).endAsked = true; }

  private require(callId: string): Live {
    const live = this.calls.get(callId);
    if (!live) throw new AdapterRefusal("not_placed", "no such call");
    return live;
  }

  private async run(callId: string, live: Live, target: CallTarget, brief: CallBrief): Promise<CallReport> {
    const script = this.o.callee(target);
    const brain = new CallBrain({ brief, businessName: target.businessName, model: this.o.model });
    let t = 0;          // seconds since dialing
    let answeredAt = 0;
    const emit = async (e: CallEvent) => {
      live.events.push(e);
      for (const w of live.waiters.splice(0)) w();
      await this.o.onStep?.(callId, e);
    };
    const end = async (endReason: CallReport["endReason"], extra: { result?: CallReport["result"]; humanAnswered?: boolean } = {}) => {
      await emit({ type: "ended", at: t, endReason });
      return brain.report({ callId, durationS: Math.max(0, t - answeredAt), endReason, ...extra });
    };
    await new Promise((r) => setImmediate(r));   // place() returns before the line rings, as a platform's does
    await emit({ type: "calling", at: t });
    t += 2;
    await emit({ type: "ringing", at: t });
    if (script.answer === "no_answer") { t += 30; return end("no_answer", { result: "no_answer", humanAnswered: false }); }
    if (script.answer === "busy") { t += 1; return end("busy", { result: "no_answer", humanAnswered: false }); }
    t += 6;
    answeredAt = t;
    if (script.answer === "voicemail") {
      // Voicemail detection: hang up, no message left.
      await emit({ type: "answered", at: t, by: "machine" });
      t += 4;
      return end("voicemail", { result: "voicemail", humanAnswered: false });
    }
    await emit({ type: "answered", at: t, by: "human" });
    await emit({ type: "talking", at: t });
    for (const step of script.steps) {
      if (live.endAsked) return end("customer_ended", { result: "needs_you" });
      if (t - answeredAt > MAX_CALL_SECONDS) return end("max_duration", { result: "needs_you" });
      if ("drop" in step) { t += 1; return end("dropped"); }
      if ("hold" in step) {
        await emit({ type: "on_hold", at: t });
        if (step.hold > MAX_HOLD_SECONDS) { t += MAX_HOLD_SECONDS; return end("hold_limit", { result: "needs_you" }); }
        t += step.hold;
        await emit({ type: "talking", at: t });
        continue;
      }
      t += Math.max(2, Math.ceil(step.say.length / 15));
      const businessLine = { who: "business" as const, text: step.say, at: t - answeredAt };
      await emit({ type: "line", at: t, line: businessLine });
      const reply = await brain.onBusiness(step.say, t - answeredAt);
      if (reply.say) {
        t += Math.max(2, Math.ceil(reply.say.length / 15));
        await emit({ type: "line", at: t, line: { who: "tallis", text: reply.say, at: t - answeredAt } });
      }
      if (reply.end) return end(reply.end.endReason, { result: reply.end.result });
    }
    // The script ran out: the business hung up without an end Tallis chose.
    t += 1;
    return end("dropped");
  }
}
