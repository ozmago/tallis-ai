// The call adapter (lane phone-calls). Nothing outside an adapter names a voice platform: the broker, the agent
// tool, the cell and the chat see only these words. An adapter places one call per claim id, reports its life as
// events, and gives one CallReport at the end. It refuses a second place for the same claim id, whatever happened to
// the first (at-most-once, ADR 136): a call whose end it never heard stays unknown and is never placed again.
import type { CallBrief } from "@tallis/contracts";
import type { CallLine, CallReport } from "@tallis/broker";

export type { CallLine, CallReport };

export interface CallTarget { e164: string; businessName: string }

// What the live line shows: Calling, Ringing, Talking, On hold (since), Ended. `line` carries each new transcript
// line as it is said (the chat folds them).
export type CallEvent =
  | { type: "calling"; at: number }
  | { type: "ringing"; at: number }
  | { type: "answered"; at: number; by: "human" | "machine" }
  | { type: "on_hold"; at: number }
  | { type: "talking"; at: number }
  | { type: "line"; at: number; line: CallLine }
  | { type: "ended"; at: number; endReason: CallReport["endReason"] };

export interface PhoneAdapter {
  readonly name: string;                                     // for logs only; never shown to the customer
  place(claimId: string, target: CallTarget, brief: CallBrief): Promise<string>;   // -> callId
  events(callId: string): AsyncIterable<CallEvent>;
  result(callId: string): Promise<CallReport>;
  end(callId: string): Promise<void>;                        // the customer's End call
}

export class AdapterRefusal extends Error {
  override name = "AdapterRefusal";
  readonly code: "already_placed" | "not_placed";
  constructor(code: "already_placed" | "not_placed", message: string) { super(message); this.code = code; }
}

// The hard limits every adapter keeps, whatever the platform's own defaults (research: a hold-music silence never
// fires a silence timeout, so a hard maximum is needed).
export const MAX_CALL_SECONDS = 15 * 60;
export const MAX_HOLD_SECONDS = 10 * 60;
export const MAX_MENU_TRIES = 2;
