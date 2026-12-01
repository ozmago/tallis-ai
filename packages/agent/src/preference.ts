







import type { ToolDef } from "./model.ts";

// The cell's side: saves the words (label added there), true when they are kept (saved now or already there).
export interface PreferenceSink { remember(words: string): boolean }

// The memory item's label (the item holds at most 300 characters, label included).
export const PREFERENCE_LABEL = "A lasting preference: ";
export const PREFERENCE_MIN = 8;
export const PREFERENCE_MAX = 300 - PREFERENCE_LABEL.length;

export const REMEMBER_PREFERENCE_TOOL_DEF: ToolDef = {
  name: "rememberPreference",
  replay: "safe",
  description: "Keep a rule the customer says should hold from now on (how to order, filter or cut off results, every time) in their memory, in their own words, so later requests use it. Only for a lasting rule; never for one request. Once per run. This is the 'what you told me' memory, the customer's exact words only; facts you learned go to remember instead.",
  parameters: {
    type: "object",
    properties: { words: { type: "string", description: "The customer's exact words from the JOB that state the rule, copied unchanged" } },
    required: ["words"],
    additionalProperties: false,
  },
};

const squash = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();

// The words as kept: the model's words when they are, after spaces are squashed, a part of the customer's message
// (letter case aside) of PREFERENCE_MIN to PREFERENCE_MAX characters; taken from the message itself, so the customer's
// own spelling is kept. Null otherwise. `bounds`: other lengths (lane chats: startFresh's request).
export function verbatimQuote(jobText: string, words: unknown, bounds: { min: number; max: number } = { min: PREFERENCE_MIN, max: PREFERENCE_MAX }): string | null {
  if (typeof words !== "string") return null;
  const quote = squash(words).replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
  const length = Array.from(quote).length;
  if (length < bounds.min || length > bounds.max) return null;
  const message = squash(jobText);
  // Compared slice by slice on the message's own offsets (review f3): a letter whose lower case has another length
  // elsewhere in the message (such as a dotted capital I) cannot shift the match.
  const want = quote.toLowerCase();
  for (let at = 0; at + quote.length <= message.length; at++) {
    const kept = message.slice(at, at + quote.length);
    if (kept.toLowerCase() === want) return kept;
  }
  return null;
}
