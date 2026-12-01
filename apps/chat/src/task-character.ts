import { actionItems, actionResult } from "./action-result.ts";
import type { ChatRow } from "./types.ts";

export type CharacterState = "working" | "waiting" | "success" | "stopped" | "failed" | "blocked" | "unknown" | "disconnected";
export type CharacterContext = { offline?: boolean; blocked?: boolean; pausedRunId?: string };

// Existing task events only. Progress text can be generated prose, never a phase discriminator.
export function taskCharacterState(rows: readonly ChatRow[], runId: string, context: CharacterContext = {}): CharacterState {
  // Native take-over ends the model turn but retains this exact task's explicit browser hold.
  if (context.pausedRunId === runId) return context.offline ? "disconnected" : "waiting";
  const native = rows.find(row => row.kind === "agent" && row.runtimeTurn?.runId === runId);
  const end = rows.find((row): row is Extract<ChatRow, { kind: "run_ended" }> => row.kind === "run_ended" && row.runId === runId);
  const terminal = native?.kind === "agent" ? native.runtimeTurn?.state : end?.state;
  if (terminal === "stopped") return "stopped";
  if (terminal === "failed") return "failed";
  if (end && end.state !== "done") return "blocked";
  if (end?.outward === "unknown" || actionItems(rows, runId).some(item => item.state === "unknown")) return "unknown";
  if (end) {
    const result = actionResult(rows, end);
    if (result?.unknown || result?.unconfirmed) return "unknown";
  }
  if (rows.some(row => row.kind === "work" && row.runId === runId && row.stopping)) return "stopped";
  if (!terminal && context.offline) return "disconnected";
  if (!terminal && context.blocked) return "blocked";
  if (rows.some(row => {
    if (row.kind === "report" && row.report.runId === runId) return !rows.slice(rows.indexOf(row) + 1).some(later => later.kind === "customer")
      && row.report.questions.some(q => q.text.trim() && !row.answered.has(q.questionId) && !row.checkBacks?.has(q.questionId));
    if (row.kind === "account_change") return row.change.runId === runId && row.state === "open";
    if (row.kind === "app_call") return row.call.runId === runId && row.state === "open";
    if (!("runId" in row) || row.runId !== runId) return false;
    if (row.kind === "approval" || row.kind === "plan") return !row.answer && !row.sent;
    if (row.kind === "help") return !row.closed && !row.handedBack;
    if (row.kind === "private_ask") return !row.answer;
    return false;
  })) return "waiting";
  return terminal === "completed" || terminal === "done" ? "success" : "working";
}

// Transcript stretches close on customer messages too; active run IDs own task lifetime.
// The filtered rows keep old-runtime work out of an OpenClaw cell's mark.
export function cellCharacterWorking(tasks: readonly { rows: readonly ChatRow[]; runs: readonly string[]; pausedRunId?: string }[], offline = false): string | null {
  for (const task of tasks) for (const runId of task.runs) {
    if (task.rows.some(row => row.kind === "work" && row.runId === runId) && taskCharacterState(task.rows, runId, { offline, pausedRunId: task.pausedRunId }) === "working") return runId;
  }
  return null;
}
