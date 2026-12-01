// codex-gap lane (item 4, 2026-10-12): one short question without stopping. When a number the answer depends on is
// missing (a target, a budget, a place), a research run posts one short question in the chat and keeps working on the
// parts that do not need it; the customer's answer, when it comes, joins a later turn. Decision 48 allows it: it blocks
// nothing. At most one a run.
import type { ToolDef } from "./model.ts";

export const QUESTION_MAX = 200;
export const ANSWER_MAX = 1000;

// The cell's side: posts the question as a plain chat line of the run's agent and chat; true when it was posted.
export interface AskSink { ask(question: { runId: string; jobId: string; question: string }): boolean }

export const ASK_CUSTOMER_TOOL_DEF: ToolDef = {
  name: "askCustomer",
  replay: "safe",
  description: "Ask the customer one short question in the chat and keep working. Only when a number or fact the answer depends on is missing and nothing they told you settles it (a target, a budget, a place, a date). It does not wait: go on with what does not need it and say what you assumed. An answer that comes in time shows in a later turn. Once per job; never for permission or a meaning.",
  parameters: { type: "object", properties: { question: { type: "string", minLength: 5, maxLength: QUESTION_MAX, description: "One short question about one thing, in the customer's language" } }, required: ["question"], additionalProperties: false },
};

// The question as it is posted: one line, clipped.
export function cleanQuestion(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const q = raw.replace(/\s+/g, " ").trim();
  if (q.length < 5) return null;
  return q.length > QUESTION_MAX ? `${q.slice(0, QUESTION_MAX - 1)}…` : q;
}

// The turn's note once the customer answered: their own words (they may say what to do), with the question they answer.
export function answerNote(question: string, answer: string): string {
  return `THE CUSTOMER'S NEXT MESSAGE, after your question ("${question}"): ${answer}\nUse the answer for the rest of the job. If it also asks for something more, do that too.`;
}
