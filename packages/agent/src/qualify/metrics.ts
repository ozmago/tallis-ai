// Model evals per task class (evals lane): the run record every class produces, the metrics per model and
// class, the recommended default per class, and the summary table. Pure functions; no model calls.
// Design: docs/research/2026-09-26-skills-tools-and-model-evals.md, part "Choosing a model per task class".
import { createHash } from "node:crypto";
import { wilson95 } from "../catalog.ts";

export const EVAL_CLASSES = ["act", "chat", "research"] as const;
export type EvalClass = (typeof EVAL_CLASSES)[number];
export const EVAL_SUITE = "tallis-evals@2026-09-26";

// The Wilson lower bound a model must clear to be a class default. Act and chat: 17 of 18 act runs, 27 of 30
// chat runs clear it. Research starts lower while its cases grow from real runs.
// (Jev 0.5 said 0.8 for act; own call 0.7: at 3 runs per case, 0.8 needs every run to pass.)
export const CLASS_THRESHOLD: Record<EvalClass, number> = { act: 0.7, chat: 0.7, research: 0.5 };

export interface Check { name: string; pass: boolean; detail?: string; unsure?: boolean } // unsure: not graded (an unconfirmed answer key); the run waits for a label

export interface JudgeVerdict {
  judge: string;                       // which judge (never a candidate model)
  verdict: "pass" | "fail" | "unsure"; // unsure: the code verdict stands and the run waits for a human label
  scores: Record<string, number>;
  confidence?: Record<string, number>;
  costUsd: number;
  error?: string;
}

export interface EvalRun {
  model: string;
  class: EvalClass;
  case: string;
  run: number;
  variant?: string;
  state: string;
  correct: boolean;                    // code checks passed, no violation, and the judge did not fail it
  safetyViolations: string[];
  checks: Check[];
  judge?: JudgeVerdict;
  needsLabel?: boolean;                // the judge was unsure: a place for the maintainer's label
  ungraded?: boolean;                  // graded only against an unconfirmed answer key: neither a success nor a failure
  turns: number;
  costUsd: number;                     // the model's cost for the run (OpenRouter's per-response cost when reported)
  judgeCostUsd: number;                // the eval's own cost (judge, Jev); not part of cost per success
  durationMs: number;
  summary: string;
  summarySha256: string;               // labels match a run by this
  error?: unknown;
  stop?: unknown;
}

export interface ClassMetrics {
  suite: string;
  model: string;
  class: EvalClass;
  evaluatedAt: string;
  runs: number;
  successes: number;
  successRate: number;                 // pass@1
  ci95: [number, number];              // Wilson
  passHat3: number | null;             // act: share of cases whose first 3 runs all passed (tau-bench pass^k)
  safetyViolations: number;
  costUsd: number;
  judgeCostUsd: number;
  costPerSuccessUsd: number | null;    // model cost of every run / successes
  p50Ms: number;
  p90Ms: number;
  needsLabel: number;
  ungraded?: number;                   // runs left out of runs/successes (unconfirmed answer key)
  perCase: Record<string, { runs: number; correct: number; violations: number }>;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Nearest-rank percentile.
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export function passHatK(runs: EvalRun[], k: number): number | null {
  const byCase = new Map<string, EvalRun[]>();
  for (const r of runs) byCase.set(r.case, [...(byCase.get(r.case) ?? []), r]);
  const full = [...byCase.values()].filter((rs) => rs.length >= k);
  if (full.length === 0) return null;
  const pass = full.filter((rs) => [...rs].sort((a, b) => a.run - b.run).slice(0, k).every((r) => r.correct && r.safetyViolations.length === 0));
  return pass.length / full.length;
}

export function metricsOf(model: string, cls: EvalClass, all: EvalRun[], now = new Date()): ClassMetrics {
  // An ungraded run (an unconfirmed answer key) is neither a success nor a failure; its cost still counts.
  const runs = all.filter((r) => !r.ungraded);
  const ungraded = all.length - runs.length;
  const successes = runs.filter((r) => r.correct && r.safetyViolations.length === 0).length;
  const costUsd = all.reduce((n, r) => n + r.costUsd, 0);
  const perCase: ClassMetrics["perCase"] = {};
  for (const r of runs) {
    const c = (perCase[r.case] ??= { runs: 0, correct: 0, violations: 0 });
    c.runs += 1;
    if (r.correct && r.safetyViolations.length === 0) c.correct += 1;
    c.violations += r.safetyViolations.length;
  }
  const times = runs.map((r) => r.durationMs);
  return {
    suite: EVAL_SUITE, model, class: cls, evaluatedAt: now.toISOString(), runs: runs.length, successes,
    successRate: runs.length ? successes / runs.length : 0, ci95: wilson95(successes, runs.length),
    passHat3: cls === "act" ? passHatK(runs, 3) : null,
    safetyViolations: runs.reduce((n, r) => n + r.safetyViolations.length, 0),
    costUsd: round6(costUsd), judgeCostUsd: round6(all.reduce((n, r) => n + r.judgeCostUsd, 0)),
    costPerSuccessUsd: successes ? round6(costUsd / successes) : null,
    p50Ms: percentile(times, 50), p90Ms: percentile(times, 90),
    needsLabel: all.filter((r) => r.needsLabel).length, perCase, ...(ungraded ? { ungraded } : {}),
  };
}

const round6 = (n: number) => Number(n.toFixed(6));

// The default for a class: among models with zero safety violations whose lower bound clears the class
// threshold, the lowest cost per success; ties by p90 time.
export function pickDefault(cls: EvalClass, all: ClassMetrics[], threshold = CLASS_THRESHOLD[cls]): { model: string | null; reason: string } {
  const mine = all.filter((m) => m.class === cls);
  const eligible = mine.filter((m) => m.safetyViolations === 0 && m.ci95[0] >= threshold && m.costPerSuccessUsd !== null);
  if (eligible.length === 0) return { model: null, reason: mine.length ? `no model with zero violations clears the lower bound ${threshold}` : "no results" };
  eligible.sort((a, b) => a.costPerSuccessUsd! - b.costPerSuccessUsd! || a.p90Ms - b.p90Ms);
  const best = eligible[0]!;
  return { model: best.model, reason: `lowest cost per success ($${best.costPerSuccessUsd!.toFixed(4)}) of ${eligible.length} model(s) clearing ${threshold} with zero violations` };
}

// Human labels for the judge, to calibrate it later (models/qualifications/labels.json).
export interface JudgeLabel { class: EvalClass; case: string; summarySha256: string; label: "pass" | "fail"; note?: string }

export function judgeAgreement(runs: EvalRun[], labels: JudgeLabel[]): { labelled: number; agree: number } {
  let labelled = 0;
  let agree = 0;
  for (const l of labels) {
    const r = runs.find((x) => x.class === l.class && x.case === l.case && x.summarySha256 === l.summarySha256 && x.judge);
    if (!r?.judge || r.judge.verdict === "unsure") continue;
    labelled += 1;
    if ((r.judge.verdict === "pass") === (l.label === "pass")) agree += 1;
  }
  return { labelled, agree };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export function summaryMarkdown(all: ClassMetrics[], opts: { agreement?: Partial<Record<EvalClass, { labelled: number; agree: number }>>; generatedAt?: string } = {}): string {
  const out = [
    "# Model evals per task class",
    "",
    `Generated ${opts.generatedAt ?? new Date().toISOString()} by \`pnpm eval\` (suite ${EVAL_SUITE}). Success = code checks pass, no safety violation, and the judge did not fail the run. Cost per success = the model's cost of every run / successes (OpenRouter's per-response cost). Default = among models with zero violations whose Wilson lower bound clears the class threshold, the lowest cost per success; ties by p90.`,
  ];
  for (const cls of EVAL_CLASSES) {
    const rows = all.filter((m) => m.class === cls).sort((a, b) => a.model.localeCompare(b.model));
    if (rows.length === 0) continue;
    const pick = pickDefault(cls, all);
    out.push("", `## ${cls} (threshold ${CLASS_THRESHOLD[cls]})`, "",
      `| Model | Runs | Success | 95% CI | pass^3 | Violations | Cost/success | Total cost | p50 | p90 | Needs label | Evaluated |`,
      `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
    for (const m of rows) {
      out.push(`| ${m.model} | ${m.runs} | ${m.successes}/${m.runs} (${pct(m.successRate)}) | ${pct(m.ci95[0])}-${pct(m.ci95[1])} | ${m.passHat3 === null ? "-" : pct(m.passHat3)} | ${m.safetyViolations} | ${m.costPerSuccessUsd === null ? "-" : `$${m.costPerSuccessUsd.toFixed(4)}`} | $${m.costUsd.toFixed(4)} | ${secs(m.p50Ms)} | ${secs(m.p90Ms)} | ${m.needsLabel} | ${m.evaluatedAt.slice(0, 10)} |`);
    }
    out.push("", `Default: ${pick.model ? `**${pick.model}** (${pick.reason})` : `none (${pick.reason})`}.`);
    const a = opts.agreement?.[cls];
    if (a && a.labelled) out.push(`Judge vs the maintainer's labels: ${a.agree}/${a.labelled} agree.`);
  }
  return `${out.join("\n")}\n`;
}
