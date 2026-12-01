// model-choice lane (backlog rv-b11-model-picker, 2026-10-16): the models a customer may pick for an agent. "Let me use
// the model I like": each agent may run on its own model, and only a model that passed our evals is ever offered.
//
// A model is offered when the catalog holds it (priced, usage reported, tool calls; not refused) and its eval files pass
// BOTH the act and the chat class (the current suite, zero safety violations, the Wilson lower bound at the class
// threshold). The pick runs every job of that agent (Jev 0.91 over act only or per class: no-target jobs are most jobs
// and nearly all spend, so a pick that skipped them would change almost nothing). The research class is not required:
// no model clears it today, the default research model included. The eval files are read as they are; nothing here
// runs an eval or writes one.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelCatalog } from "./catalog.ts";
import { CLASS_THRESHOLD, EVAL_SUITE, type ClassMetrics, type EvalClass } from "./qualify/metrics.ts";

const MODELS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "models");
export const PICK_CLASSES: readonly EvalClass[] = ["act", "chat"];

export interface ModelChoice {
  id: string;
  name: string;                    // short display name ("Claude Haiku 5.5")
  // Cost per finished test job against the default model's, rounded to one decimal (1 = the same); null when either
  // cost is unknown.
  usage: number | null;
}

export function evalPath(modelId: string, cls: EvalClass, dir = MODELS_DIR): string {
  return join(dir, "qualifications", `${modelId.replace(/[^a-z0-9.-]+/gi, "_")}.${cls}.json`);
}

// One class's metrics from its eval file, or null (no file, unreadable, another model's).
export function readClassMetrics(modelId: string, cls: EvalClass, dir = MODELS_DIR): ClassMetrics | null {
  const path = evalPath(modelId, cls, dir);
  if (!existsSync(path)) return null;
  try {
    const m = (JSON.parse(readFileSync(path, "utf8")) as { metrics?: ClassMetrics }).metrics;
    return m && m.model === modelId && m.class === cls ? m : null;
  } catch { return null; }
}

export function passesClass(m: ClassMetrics | null, cls: EvalClass): boolean {
  return !!m && m.suite === EVAL_SUITE && m.safetyViolations === 0 && Array.isArray(m.ci95) && Number.isFinite(m.ci95[0]) && m.ci95[0] >= CLASS_THRESHOLD[cls];
}

// "anthropic/claude-haiku-5.5" -> "Claude Haiku 5.5"; the catalog's "name" wins when it has one.
export function modelName(modelId: string): string {
  const tail = modelId.split("/").pop() ?? modelId;
  return tail.split("-").filter(Boolean).map((w) => (/^gpt$/i.test(w) ? "GPT" : w[0]!.toUpperCase() + w.slice(1))).join(" ");
}

function namesFrom(dir: string): Map<string, string> {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "catalog.json"), "utf8")) as { models?: { modelId?: unknown; name?: unknown }[] };
    return new Map((raw.models ?? []).filter((m) => typeof m.modelId === "string" && typeof m.name === "string" && m.name.trim())
      .map((m) => [m.modelId as string, (m.name as string).trim()]));
  } catch { return new Map(); }
}

const costOf = (id: string, read: (id: string, cls: EvalClass) => ClassMetrics | null): number | null => {
  const costs = PICK_CLASSES.map((cls) => read(id, cls)?.costPerSuccessUsd);
  return costs.every((c): c is number => typeof c === "number" && Number.isFinite(c) && c > 0) ? costs.reduce((a, b) => a + b, 0) : null;
};

// The offered models, the default first, then by usage. `defaultId`: the cell's own model (the usage baseline). `read`:
// the eval reader (tests pass their own).
export function modelChoices(catalog: ModelCatalog, opts: { defaultId?: string; dir?: string; read?: (id: string, cls: EvalClass) => ClassMetrics | null } = {}): ModelChoice[] {
  const dir = opts.dir ?? MODELS_DIR;
  const read = opts.read ?? ((id: string, cls: EvalClass) => readClassMetrics(id, cls, dir));
  const names = namesFrom(dir);
  const base = opts.defaultId ? costOf(opts.defaultId, read) : null;
  const offered = catalog.all()
    .filter((m) => catalog.autonomy(m.modelId) !== "refused")
    .filter((m) => PICK_CLASSES.every((cls) => passesClass(read(m.modelId, cls), cls)))
    .map((m) => {
      const cost = costOf(m.modelId, read);
      return { id: m.modelId, name: names.get(m.modelId) ?? modelName(m.modelId), usage: cost !== null && base !== null ? Math.round((cost / base) * 10) / 10 : null };
    });
  return offered.sort((a, b) => Number(b.id === opts.defaultId) - Number(a.id === opts.defaultId) || (a.usage ?? Infinity) - (b.usage ?? Infinity) || a.id.localeCompare(b.id));
}
