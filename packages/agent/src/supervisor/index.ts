// The supervisor. [F14] Deterministic loop detection first: the same action fingerprint 3 times with an
// unchanged safety frame, or 3 identical errors in a row, both counted only over the steps since the last step that
// brought new evidence (research-depth lane, 2026-10-11, Jev 1.0: since_fresh; live test round 1 stopped two research
// runs as stuck while they still read new pages). Then, every 10 steps, an advisory ProgressCheck on typed
// observations only. Its timeouts and errors are counted durably: the first continues, the second in a row stops. It
// may stop early, but not a run whose last steps brought new evidence (Jev 0.86: veto); it never extends a limit.
import type { ProgressCheck, ProgressObservation, ProgressVerdict, Sha256, StopReason } from "@tallis/contracts";
import { ModelError } from "../model.ts";

// fresh: the step brought new evidence (a result never seen in this run, a page state never seen, a read with new
// arguments). A step saved by an older version has none: it counts as not fresh, as before.
// browser (right-end review F3, F4): the step used the site browser (a page tool, needBrowser, a contact card). Its
// freshness is the page's URL and safety frame, which miss new listing content, so it breaks the stale count.
export interface SupervisorStep { fingerprint: Sha256; safety: Sha256; error?: string; fresh?: boolean; browser?: boolean }

export interface SupervisorState {
  steps: SupervisorStep[];
  advisoryFailuresInRow: number;
  lastAdvisoryStep: number;
  newEvidence: number;
  newReceipts: number;
  seen?: string[];                 // evidence keys met in this run (newest last, bounded)
}

export const SEEN_MAX = 2000;

// Marks the keys as met; true when any of them was new to the run.
export function noteEvidence(s: SupervisorState, keys: readonly string[]): boolean {
  const seen = (s.seen ??= []);
  let fresh = false;
  for (const k of keys) if (!seen.includes(k)) { seen.push(k); fresh = true; }
  if (seen.length > SEEN_MAX) seen.splice(0, seen.length - SEEN_MAX);
  return fresh;
}

export function emptySupervisor(): SupervisorState {
  return { steps: [], advisoryFailuresInRow: 0, lastAdvisoryStep: 0, newEvidence: 0, newReceipts: 0 };
}

export function recordStep(s: SupervisorState, step: SupervisorStep): void {
  s.steps.push(step);
  if (s.steps.length > 50) s.steps.splice(0, s.steps.length - 50);
}

// The steps since the last fresh one (that one excluded), at most the last 10.
export function sinceFresh(s: SupervisorState): SupervisorStep[] {
  const last = s.steps.findLastIndex((x) => x.fresh === true);
  return s.steps.slice(last + 1).slice(-10);
}

// right-end lane: how many steps in a row brought nothing new: since the last fresh step or the last browser step (all
// the kept ones if neither).
export function staleSteps(s: SupervisorState): number {
  return s.steps.length - 1 - s.steps.findLastIndex((x) => x.fresh === true || x.browser === true);
}

export function detectLoop(s: SupervisorState): StopReason | null {
  const last10 = sinceFresh(s);
  const latest = last10[last10.length - 1];
  if (latest) {
    const same = last10.filter((x) => x.fingerprint === latest.fingerprint && x.safety === latest.safety);
    if (same.length >= 3) return { kind: "loop_detected", fingerprint: latest.fingerprint };
  }
  const last3 = last10.slice(-3);
  if (last3.length === 3 && last3.every((x) => x.error && x.error === last3[0]!.error)) {
    return { kind: "loop_detected", fingerprint: last3[2]!.fingerprint };
  }
  return null;
}

export const ADVISORY_EVERY = 10;
export const ADVISORY_TIMEOUT_MS = 3000;

export async function advisory(
  check: ProgressCheck,
  s: SupervisorState,
  obs: ProgressObservation,
  timeoutMs = ADVISORY_TIMEOUT_MS,
): Promise<{ stop: StopReason | null; verdict: ProgressVerdict | null; failed: boolean }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const verdict = await Promise.race([
      check.assess(obs),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("progress check timed out")), timeoutMs); }),
    ]);
    s.advisoryFailuresInRow = 0;
    if ((verdict.verdict === "stop" || verdict.verdict === "ask") && obs.newEvidence > 0) {
      return { stop: null, verdict: { ...verdict, verdict: "continue", reason: `${verdict.reason}; new evidence in the last steps, so the run goes on` }, failed: false };
    }
    if (verdict.verdict === "stop" || verdict.verdict === "ask") return { stop: { kind: "supervisor", verdict }, verdict, failed: false };
    return { stop: null, verdict, failed: false };
  } catch (error) {
    // Out of AI credit ends the run itself (its end reason); it is not a check that failed. [run-end-reasons]
    if (error instanceof ModelError && error.failure === "credit") throw error;
    s.advisoryFailuresInRow += 1;
    if (s.advisoryFailuresInRow >= 2) {
      const verdict: ProgressVerdict = {
        verdict: "stop", score: 0, confidence: 0, reason: `the progress check failed twice in a row: ${(error as Error).message}`,
        checker: check.name, version: check.version,
      };
      return { stop: { kind: "supervisor", verdict }, verdict, failed: true };
    }
    return { stop: null, verdict: null, failed: true };
  } finally {
    clearTimeout(timer);
  }
}
