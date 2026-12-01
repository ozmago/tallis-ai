// ops-final-text-diagnosis (batch-actions b17, 2026-11-07): a private copy of a failed final answer, for diagnosis.
// A finish the output cap or a filter cut, a finish whose arguments carry no answer, or a finish repair that ended with
// no tool call left nothing to read back but token counts (live 2026-11-02; J2 F1 kept finishReason and output tokens
// only). Kept in the run's own folder (runs/<runId>/final-cuts.json), a file no reader of run.json opens, so the words
// never reach the result, the chat, a shared page or a log; Delete all my data empties runs/ with it. After a file read
// only the lengths are kept, never the words (review F3's rule for the history).
import { join } from "node:path";
import { readJson, writeJsonDurable } from "@tallis/browser";

export const FINAL_CUTS_FILE = "final-cuts.json";
export const FINAL_CUTS_KEPT = 5;
export const FINAL_ARGS_KEPT = 4000;
export const FINAL_TEXT_KEPT = 2000;

export interface FinalCut {
  at: string;
  step: number;
  modelId: string;
  cap: number;                      // the turn's maxOutputTokens
  finishReason?: string;
  why: "cut" | "no_answer" | "repair_no_tool";
  usage?: { input: number; output: number };
  argsChars: number;
  textChars: number;
  args?: string;                    // clipped; absent after a file read
  text?: string;                    // clipped; absent after a file read
}

const ENDED = new Set(["stop", "tool_calls"]);

function answered(args: string | undefined): boolean {
  try {
    const parsed = JSON.parse(args || "{}") as { summary?: unknown };
    return typeof parsed?.summary === "string" && parsed.summary.trim().length > 0;
  } catch { return false; }
}

// Why this turn's final failed, or null for an ordinary turn (a finish that ended and answered, or any other tool).
export function finalCutWhy(turn: { finishCall: boolean; args?: string; finishReason?: string; repairing: boolean; anyCall: boolean }): FinalCut["why"] | null {
  if (turn.finishCall) {
    if (turn.finishReason !== undefined && !ENDED.has(turn.finishReason)) return "cut";
    return answered(turn.args) ? null : "no_answer";
  }
  return turn.repairing && !turn.anyCall ? "repair_no_tool" : null;
}

export function finalCutEntry(o: {
  at: string; step: number; modelId: string; cap: number; finishReason?: string; why: FinalCut["why"];
  usage?: { input?: number; output?: number }; args?: string; text?: string; afterFileRead: boolean;
}): FinalCut {
  const args = o.args ?? "", text = o.text ?? "";
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    at: o.at, step: o.step, modelId: o.modelId, cap: o.cap, ...(o.finishReason ? { finishReason: o.finishReason } : {}), why: o.why,
    ...(o.usage ? { usage: { input: n(o.usage.input), output: n(o.usage.output) } } : {}),
    argsChars: args.length, textChars: text.length,
    ...(o.afterFileRead ? {} : { ...(args ? { args: args.slice(0, FINAL_ARGS_KEPT) } : {}), ...(text ? { text: text.slice(0, FINAL_TEXT_KEPT) } : {}) }),
  };
}

// Appends one entry to the run's file, keeping the last FINAL_CUTS_KEPT. Never throws: diagnosis must not end a run.
export function keepFinalCut(runDir: string, entry: FinalCut): void {
  try {
    const path = join(runDir, FINAL_CUTS_FILE);
    const prior = readJson<{ cuts?: FinalCut[] }>(path)?.cuts ?? [];
    writeJsonDurable(path, { cuts: [...prior, entry].slice(-FINAL_CUTS_KEPT) });
  } catch { /* the run goes on without its diagnosis copy */ }
}
