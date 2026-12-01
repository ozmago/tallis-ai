// connect-parity (integrator 2026-10-19, the routing test: "is the model the issue?"). One general rule, no site names:
// a cheap model by default; the strong model for a turn that comes right after a refusal or an error, a turn after the
// run repeated its last step, and a turn whose last answer asks for the send itself (an outward action's last step).
// The reply's provider cost carries the strong model's real price (the runner settles the larger of the catalog price
// and the provider's cost).
import { messageText, type ChatModel, type CompleteInput, type ModelReply } from "./model.ts";

// A step line's answer that calls for judgement: refused, failed, not run, no answer, still to do, or the next step is
// the send ("call outwardAction").
const HARD = /\b(refused|error|failed|not run|no answer|stuck|still to do|may or may not|covered by|another window)\b|call outwardAction/i;

export function lastStepLine(text: string): string {
  const from = text.lastIndexOf("STEPS SO FAR:");
  if (from < 0) return "";
  const to = text.indexOf("CURRENT PAGE:", from);
  const lines = text.slice(from, to < 0 ? undefined : to).split("\n").map((l) => l.trim()).filter((l) => /^s\d+ /.test(l));
  return lines.at(-1) ?? "";
}

// The step's call without its number and answer ("click ref=e4"), to see a repeat.
const callOf = (line: string) => line.replace(/^s\d+ /, "").split(" → ")[0]!.trim();

export function needsStrong(text: string): boolean {
  const from = text.lastIndexOf("STEPS SO FAR:");
  const steps = from < 0 ? [] : text.slice(from).split("\n").map((l) => l.trim()).filter((l) => /^s\d+ /.test(l));
  const last = steps.at(-1) ?? "";
  if (!last) return false;
  if (HARD.test(last.split(" → ").slice(1).join(" → "))) return true;
  return steps.length >= 2 && callOf(steps.at(-2)!) === callOf(last);
}

export interface RoutedModel extends ChatModel { strongTurns: number; cheapTurns: number }

export function routedModel(cheap: ChatModel, strong: ChatModel, strongCost: (reply: ModelReply) => number): RoutedModel {
  const m: RoutedModel = {
    id: cheap.id, strongTurns: 0, cheapTurns: 0,
    async complete(input: CompleteInput): Promise<ModelReply> {
      const text = input.messages.map(messageText).join("\n");
      if (!needsStrong(text)) { m.cheapTurns += 1; return cheap.complete(input); }
      m.strongTurns += 1;
      const reply = await strong.complete(input);
      return { ...reply, providerCostUsd: Math.max(reply.providerCostUsd ?? 0, strongCost(reply)) };
    },
  };
  return m;
}
