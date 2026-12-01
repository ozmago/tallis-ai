// Start fresh in words (lane chats, item 4; decision 51). Found by the integrator: a reply said "Cleared, we're starting
// fresh" while every run still saw the last 40 turns, a claim with no action. Now the model calls startFresh when the
// customer asks to start over in any words or any language ("/clear" too; the model decides, no keyword list), and the
// cell opens a new chat of the agent for real (chat_started by "agent"; the screen moves to it). The rest of the message,
// when it asks for something, goes on as the new chat's first message, but only as a verbatim part of the customer's own
// words (verbatimQuote, as rememberPreference): never a mail's quoted part, page, file or earlier-chat text. (Jev
// fresh_rest 0.34 picked asking for a resend; our own call: the screen moves at once, so a reply left in the old chat
// is unseen.) replay "safe": the run saves that it called the tool before the cell opens the chat, so a restarted run
// never opens a second one.
import type { ToolDef } from "./model.ts";

// The cell's side: opens a new chat of the run's agent and sends `request` (when not null) there as the customer's
// message. Null when no chat opened; `carried` only once the request is recorded in the new chat (Codex G1: never a
// claim that it is there when its admission failed).
export interface FreshResult { carried: boolean }
export interface FreshChat { open(runId: string, request: string | null): Promise<FreshResult | null> | FreshResult | null }

// A carried request: a part of the customer's message of this many characters.
export const FRESH_REQUEST = { min: 2, max: 4_000 } as const;

export const START_FRESH_TOOL_DEF: ToolDef = {
  name: "startFresh",
  replay: "safe",
  description: "Open a new, empty chat with the customer when they ask to start over, start fresh or clear the chat, in any words (\"/clear\" too). The screen moves to it; this chat stays in their list. Once per run; then finish in one line.",
  parameters: {
    type: "object",
    properties: { request: { type: "string", description: "Only when the message also asks for something to do in the new chat: those words of the JOB, copied unchanged" } },
    additionalProperties: false,
  },
};
