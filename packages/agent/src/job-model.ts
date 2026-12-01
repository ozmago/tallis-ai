// Model routing follows requested work. Structural target class remains separate: a
// targetless action request still gathers a saved-list plan with its existing read scope.
import type { Job, RunLimits } from "@tallis/contracts";
import { createAuthority } from "../../broker/src/job-authority.ts";
import { refersToPagePdf } from "./files/tools.ts";
import { DEFAULT_LIMITS } from "./usage.ts";

export const DEFAULT_RESEARCH_MODEL_ID = "deepseek/deepseek-v4.1-flash";   // the maintainer 2026-09-27, from the recorded replay
// Reasoning tokens count against the output limit, and the answer is a ranked list with links.
export const RESEARCH_MAX_OUTPUT_TOKENS = 8192;

export type JobClass = "act" | "research";

export function jobClass(job: Job): JobClass {
  return job.targets.length === 0 ? "research" : "act";
}

// TALLIS_RESEARCH_MODEL_ID, or the default. Never a key.
export function researchModelId(env: Record<string, string | undefined> = process.env): string {
  return env.TALLIS_RESEARCH_MODEL_ID?.trim() || DEFAULT_RESEARCH_MODEL_ID;
}

export function modelForJob<M extends { id: string }>(job: Job, models: { act: M; research?: M }): M {
  return modelJobClass(job) === "research" && models.research ? models.research : models.act;
}

// Reuse the request parser for routing only; do not change the broker's authority.
// Structural class still controls gathering/read scope for targetless action requests.
export function modelJobClass(job: Job): JobClass {
  if (jobClass(job) === 'act') return 'act';
  const intent = createAuthority(job.text);
  if (intent.mode !== 'change') return 'research';
  // Keeping a copy of the current page in Files is local output, not a site change.
  // Discount only save/create directed at the page/PDF; retain outward clauses.
  if (refersToPagePdf(job.text)) {
    const outward = job.text.split("\nSelected page URL")[0]!.split(/[,;]\s*|\.\s+|\s+(?:and|then)\s+/i)
      .map(clause => refersToPagePdf(clause) && !/\b(?:to|in|into|on|at)\s+[^,;\n]*?(?:https?:\/\/|\b(?:site|website)\b)/i.test(clause)
        ? clause.replace(/\b(?:save|create)(?=\s+(?:(?:a|an|the)\s+)?(?:(?:pdf\s+)?copy\s+of\s+)?(?:pdf\b|(?:(?:this|that|current|open)\s+)?page\b|(?:esta|esa|la)\s+p[aá]gina\b))/gi, '') : clause).join('; ');
    if (createAuthority(outward).mode !== 'change') return 'research';
  }
  return 'act';
}

// Research runs make many turns on a model that costs more per token, so they get their own model caps
// (Jev 0.94: raise_for_research). Act jobs keep DEFAULT_LIMITS.
export const RESEARCH_LIMITS: RunLimits = {
  ...DEFAULT_LIMITS,
  maxModelCostUsd: 1.5,
  maxModelTokens: 1_000_000,
  maxActiveMinutes: 60,           // strong research models take 40-60 s a turn [recorded research 2026-09-27]
};

export function limitsForJob(job: Job, base: RunLimits = DEFAULT_LIMITS): RunLimits {
  if (jobClass(job) === "act") return { ...base };
  return { ...base, maxModelCostUsd: Math.max(base.maxModelCostUsd, RESEARCH_LIMITS.maxModelCostUsd), maxModelTokens: Math.max(base.maxModelTokens, RESEARCH_LIMITS.maxModelTokens), maxActiveMinutes: Math.max(base.maxActiveMinutes, RESEARCH_LIMITS.maxActiveMinutes) };
}

// A job on a site the customer pasted (any-site lane): it acts only through web.other, on the act model.
export function hasSiteTarget(job: Job): boolean {
  return job.targets.some((t) => t.kind === "site");
}

// outcome-signals lane: an A/B switch. One job class may run a second model on a share of its jobs (default off: no
// split). The arm comes from a hash of the job id, so a job keeps its arm across runs and restarts with nothing stored
// (Jev 0.76); the run record keeps the arm and the model, and the report compares the two on what customers do with
// the work.
export interface ModelSplit<M extends { id: string }> { jobClass: JobClass; model: M; share: number }
export type AbArm = "a" | "b";

// The job's place in [0, 1): a 32-bit FNV-1a hash of its id, mixed so ids that differ in one character spread over the
// whole range (murmur3's finalizer); the same in every process and version.
export function splitPoint(jobId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < jobId.length; i += 1) { h ^= jobId.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 0x1_0000_0000;
}

export function splitArm(job: Job, split: { jobClass: JobClass; share: number } | undefined): AbArm | null {
  if (!split || !(split.share > 0) || modelJobClass(job) !== split.jobClass) return null;
  return splitPoint(job.id) < Math.min(1, split.share) ? "b" : "a";
}

// The skill a job's prompt is built around (outcome-signals lane): a tag for the report, never the prompt. It follows
// systemPromptFor: a site job, an act job (the base prompt alone), research with the web tools, else find-people.
export function skillTag(job: Job, opts: { web?: boolean } = {}): string {
  if (hasSiteTarget(job)) return "site-change";
  if (job.targets.length > 0) return "act";
  return opts.web ? "research-people" : "find-people";
}
