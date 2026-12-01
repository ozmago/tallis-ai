// JevProgressCheck: the advisory supervisor on Jev (OpenRouter decisions endpoint). It sees typed
// observations only: hashes, counts and fractions. No page text, no model-written summaries. [F14]
import type { ProgressCheck, ProgressObservation, ProgressVerdict, SecretRef } from "@tallis/contracts";
import { readFileSync } from "node:fs";
import { creditRefusal, ModelError } from "../model.ts";

export const JEV_PROGRESS_VERSION = "jev-progress@1";
const LEGEND = ["No progress: the same actions or errors repeat and nothing new is found", "Some progress: new pages or evidence, but no receipts yet", "Clear progress: new receipts or the job is nearly complete"];

// endpoint (cell-hardening, st-key-proxy): the cell's key proxy's decisions route; the credential is then its token.
export function jevProgressCheck(opts: { credential: SecretRef; endpoint?: string; model?: string; fetchImpl?: typeof fetch; onCost?: (usd: number) => void }): ProgressCheck {
  const model = opts.model ?? "typesafe/jev-1.13";
  const f = opts.fetchImpl ?? fetch;
  return {
    name: `jev:${model}`,
    version: JEV_PROGRESS_VERSION,
    async assess(obs: ProgressObservation): Promise<ProgressVerdict> {
      const distinct = (xs: string[]) => new Set(xs).size;
      const state = {
        step: obs.step,
        distinctActionsInLast10: distinct(obs.actionFingerprints),
        actionsInLast10: obs.actionFingerprints.length,
        distinctPageStatesInLast10: distinct(obs.safetySha256s),
        recentErrors: obs.errors,
        newEvidence: obs.newEvidence,
        newReceipts: obs.newReceipts,
        usageFraction: obs.usageFraction,
      };
      const key = readFileSync(opts.credential.path, "utf8").trim();
      const res = await f(opts.endpoint ?? "https://openrouter.ai/api/alpha/decisions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          // Only zero-data-retention endpoints (files security follow-up, 2026-10-02; Jev's TypeSafe endpoint is one).
          provider: { zdr: true },
          state: JSON.stringify(state),
          questions: {
            progress: { type: "score", instructions: "How much progress has this browser agent made over its last 10 steps?", criteria: LEGEND },
          },
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        // No AI credit is not a failed check: the run ends as out of credit, never retried (run-end-reasons; taken from
        // the parked keys-and-spend branch cc73d0e).
        const body = await res.text().catch(() => "");
        if (creditRefusal(res.status, body)) throw new ModelError(`the progress check answered HTTP ${res.status}`, { failure: "credit" });
        throw new Error(`HTTP ${res.status}`);
      }
      const out = (await res.json()) as { answers?: { progress?: { score?: number; confidence?: number } }; usage?: { cost?: number } };
      if (typeof out.usage?.cost === "number") opts.onCost?.(out.usage.cost);
      const a = out.answers?.progress;
      if (typeof a?.score !== "number" || typeof a.confidence !== "number") throw new Error("no progress answer");
      // Low confidence continues; a confident "no progress" stops. It can never extend a limit.
      const verdict: ProgressVerdict["verdict"] = a.confidence >= 0.6 && a.score < 0.5 ? "stop" : "continue";
      return { verdict, score: a.score, confidence: a.confidence, reason: `${LEGEND[Math.round(a.score)] ?? "?"} (confidence ${a.confidence.toFixed(2)})`, checker: `jev:${model}`, version: JEV_PROGRESS_VERSION };
    },
  };
}
