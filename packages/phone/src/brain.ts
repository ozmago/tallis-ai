// The call brain (lane phone-calls, build step 5): one business line in, one Tallis turn out. Platform-free: the
// fixture adapter calls it directly; a platform adapter calls it from its model webhook (the cell's call route). The
// model chooses the words; the safety rules that must never depend on it are code (decision 50: safety and money):
//   - the first sentence is fixed (AI, for whom, transcribed), in the business's language;
//   - a line with a card, bank or ID-like number is never said (the fixed refusal is said instead);
//   - an agreement outside the window, the day, the party or the money limit is never made, and no line naming money
//     above the limit is said: the call ends "needs you" (a malformed agreement drops the whole turn, its words too);
//   - "don't call again" ends the call at once, and the number goes on the do-not-call list (the broker);
//   - a menu that needs too many key presses, or a model that keeps failing, ends the call "needs you".
import type { CallBrief, CallEndReason, CallResult } from "@tallis/contracts";
import { asksNotToCall, longNumberIn, overMoneyLimit } from "@tallis/broker";
import type { CallLine, CallReport } from "./adapter.ts";
import type { CallModel, CallTurn } from "./model.ts";
import { linesFor } from "./opening.ts";
import { callSystemPrompt } from "./prompt.ts";

export interface BrainReply {
  say?: string;                    // what Tallis says now (already guarded)
  keys?: string;                   // menu keys to press
  wait?: boolean;                  // stay silent (hold, a recorded menu)
  end?: { result: CallResult; endReason: CallEndReason };   // hang up after saying `say`
}

export const MAX_KEY_PRESSES = 6;

const END_REASON: Record<NonNullable<CallTurn["end"]>, CallEndReason> = {
  booked: "goal_read_back", needs_you: "limit", not_available: "not_available", later: "later", wants_person: "wants_person",
};

export class CallBrain {
  readonly brief: CallBrief;
  readonly businessName: string;
  readonly transcript: CallLine[] = [];
  agreed: CallReport["agreed"] = null;
  requestSpoken = false;
  humanAnswered = false;
  private opened = false;
  private keyPresses = 0;
  private failures = 0;
  ended: BrainReply["end"] | null = null;
  private readonly model: CallModel;
  private readonly system: string;
  private readonly lines: ReturnType<typeof linesFor>;

  constructor(o: { brief: CallBrief; businessName: string; model: CallModel }) {
    this.brief = o.brief;
    this.businessName = o.businessName;
    this.model = o.model;
    this.system = callSystemPrompt(o.brief, o.businessName);
    this.lines = linesFor(o.brief.language);
  }

  get opening(): string { return this.lines.opening(this.brief.name); }

  // A person spoke (a machine's greeting goes to the adapter's voicemail check, never here).
  async onBusiness(text: string, at: number): Promise<BrainReply> {
    if (this.ended) return { end: this.ended };
    this.humanAnswered = true;
    this.transcript.push({ who: "business", text: text.slice(0, 2000), at });
    if (asksNotToCall(text)) return this.finish(at, this.lines.goodbye, { result: "wants_person", endReason: "do_not_call" });
    let turn: CallTurn | null = null;
    for (let tries = 0; tries < 2 && !turn; tries++) {
      try {
        const t = await this.model.next({ system: this.system, transcript: this.transcript });
        // An agreement the code cannot read is no agreement: the turn's words go with it (Codex review 1).
        if (!t.badAgree && (t.say || t.wait || t.keys || t.end)) turn = t;
      } catch { /* one more try, then the call ends safely */ }
    }
    if (!turn) {
      // finish() says the opening first when it was not said yet (never twice).
      if (++this.failures >= 2 || !this.opened) return this.finish(at, `${this.lines.checkWith(this.brief.name)} ${this.lines.goodbye}`, { result: "needs_you", endReason: "failed" });
      return { wait: true };
    }
    // Agreements are checked in code before a word of them is said.
    const checkWith = () => this.finish(at, `${this.lines.checkWith(this.brief.name)} ${this.lines.goodbye}`, { result: "needs_you", endReason: "limit" });
    if (turn.agree) {
      if (!this.inside(turn.agree)) return checkWith();
      // From this Tallis line on, a read-back counts (the request before it never does).
      this.agreed = { ...turn.agree, at: this.transcript.length };
    }
    // Money above the card is never said, agreed or not (Codex review 1: words that promise without an agreement).
    if (turn.say && overMoneyLimit(turn.say, this.brief)) { this.agreed = turn.agree ? null : this.agreed; return checkWith(); }
    if (turn.keys) {
      this.keyPresses++;
      if (this.keyPresses > MAX_KEY_PRESSES) return this.finish(at, undefined, { result: "needs_you", endReason: "menu_failed" });
    }
    let say = turn.say;
    if (say && !this.opened) { say = `${this.opening} ${say}`; this.opened = true; this.requestSpoken = true; }
    // The whole line as it will be said, the fixed opening too (Codex review 2).
    if (say && longNumberIn(say, this.brief)) say = this.lines.refuseSecret;
    const end = turn.end ? { result: turn.end as CallResult, endReason: END_REASON[turn.end] } : undefined;
    if (end) return this.finish(at, say, end);
    if (say) this.transcript.push({ who: "tallis", text: say, at });
    return { ...(say ? { say } : {}), ...(turn.keys ? { keys: turn.keys } : {}), ...(!say && turn.wait ? { wait: true } : {}) };
  }

  private inside(a: NonNullable<CallTurn["agree"]>): boolean {
    const w = this.brief.window;
    if (!(a.time >= w.from && a.time <= w.to)) return false;
    if (this.brief.party !== undefined && a.party !== undefined && a.party !== this.brief.party) return false;
    if (a.day !== undefined && a.day !== w.day) return false;
    if (a.amount !== undefined && a.amount > 0 && (!this.brief.moneyLimit || a.amount > this.brief.moneyLimit.amount
      || (a.currency !== undefined && a.currency !== this.brief.moneyLimit.currency))) return false;
    return true;
  }

  private finish(at: number, say: string | undefined, end: NonNullable<BrainReply["end"]>): BrainReply {
    if (say && !this.opened) { say = `${this.opening} ${say}`; this.opened = true; }
    if (say) this.transcript.push({ who: "tallis", text: say, at });
    this.ended = end;
    return { ...(say ? { say } : {}), end };
  }

  // The adapter's end of the call, with what the brain knows.
  report(o: { callId: string; durationS: number; endReason?: CallEndReason; result?: CallResult; humanAnswered?: boolean }): CallReport {
    const endReason = o.endReason ?? this.ended?.endReason ?? "dropped";
    const result = o.result ?? this.ended?.result ?? "needs_you";
    return {
      callId: o.callId, endReason, durationS: o.durationS, humanAnswered: o.humanAnswered ?? this.humanAnswered, requestSpoken: this.requestSpoken,
      result, agreed: this.agreed, transcript: this.transcript.map((l) => ({ ...l })),
    };
  }
}
