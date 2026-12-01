// Read retries are state, not prose. [F13] A persisted journal per run. Only the closed list of
// read failures retries, at most twice per operation. A fresh safety frame equal to the one before
// the failed try is meaningful only after the caller checks renderer health. Live transient reads retry
// within the same bound; sign-in and site refusals keep their own next steps. outwardAction never comes here.
import type { ReadAttempt, ReadFailureCode, RetryPolicy } from "@tallis/contracts";
import { join } from "node:path";
import { appendLineDurable, nowIso, readJsonLines } from "./util.ts";
import { ReadFailure } from "./snapshot.ts";

export const RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  retryable: ["timeout", "navigation_failed", "element_gone", "detached", "blank_page"],
};

export class ReadJournal {
  private readonly path: string;
  constructor(stateRoot: string, runDir: string) {
    this.path = join(stateRoot, runDir, "read-attempts.jsonl");
  }
  all(): ReadAttempt[] { return readJsonLines<ReadAttempt>(this.path); }
  failures(operationId: string): ReadAttempt[] { return this.all().filter((a) => a.operationId === operationId); }
  append(a: ReadAttempt): void { appendLineDurable(this.path, JSON.stringify(a)); }
}

// The public contract has no crash code. Keep its detached code for journals, with an internal
// discriminator so renderer failure is routed to session recovery before ordinary retry/help.
export class CrashedReadFailure extends ReadFailure {
  readonly kind = "crashed" as const;
  constructor(message: string) { super("detached", message); }
}

export function toReadFailure(error: unknown): ReadFailure | null {
  const e = error as { name?: string; message?: string };
  const msg = String(e?.message ?? error);
  if (/Target crashed|Page crashed|Target closed|Target page, context or browser has been closed|Browser has been closed|browser has disconnected|renderer (?:crashed|process (?:crashed|gone))/i.test(msg)) return error instanceof CrashedReadFailure ? error : new CrashedReadFailure(msg);
  if (error instanceof ReadFailure) return error;
  if (e?.name === "TimeoutError" || /Timeout \d+ms exceeded|timed? ?out/i.test(msg)) return new ReadFailure("timeout", msg);
  if (/net::ERR_|NS_ERROR|navigation failed|ERR_ABORTED/i.test(msg)) return new ReadFailure("navigation_failed", msg);
  if (/not attached to the DOM|detached|Execution context was destroyed|Target closed|Frame was detached/i.test(msg)) return new ReadFailure("detached", msg);
  if (/element is not visible|not an HTMLElement|No node found|element_gone/i.test(msg)) return new ReadFailure("element_gone", msg);
  return null;
}

// How long a read may take on try `attempt` (1-based) after one ran out of time: twice as long each time (5, 10, 20 s).
// Used by the tools' capture, which reads a late page again itself (never repeating the tool's action). [gate flakes]
export function readTimeoutFor(base: number, attempt: number): number {
  return base * 2 ** Math.max(0, Math.min(attempt - 1, RETRY_POLICY.maxRetries));
}

export type RetryDecision =
  | { kind: "retry"; attempt: ReadAttempt }
  | { kind: "help"; attempt: ReadAttempt; reason: string };

// Record one failed try and decide what happens next.
export function decideRetry(
  journal: ReadJournal,
  input: { operationId: string; tool: ReadAttempt["tool"]; error: ReadFailureCode; beforeSafetySha256: string; afterSafetySha256: string },
  runBudgetLeft: boolean,
  pageAlive = false,
): RetryDecision {
  const previous = journal.failures(input.operationId);
  const attempt: ReadAttempt = { ...input, attempt: previous.length + 1, at: nowIso() };
  journal.append(attempt);
  if (!RETRY_POLICY.retryable.includes(input.error)) return { kind: "help", attempt, reason: `${input.error} is not retryable` };
  const transientRead = pageAlive && ["navigate", "snapshot", "scroll"].includes(input.tool)
    && (input.error === "timeout" || input.error === "navigation_failed");
  if (!transientRead && input.afterSafetySha256 === input.beforeSafetySha256) return { kind: "help", attempt, reason: "the page did not change after the failure" };
  if (!transientRead && previous.some((p) => p.afterSafetySha256 === input.afterSafetySha256)) return { kind: "help", attempt, reason: "the page is back to a state that already failed" };
  if (attempt.attempt > RETRY_POLICY.maxRetries) return { kind: "help", attempt, reason: `failed ${attempt.attempt} times` };
  if (!runBudgetLeft) return { kind: "help", attempt, reason: "the run's retry budget is used up" };
  return { kind: "retry", attempt };
}
