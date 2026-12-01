// Types for self-reports.mjs, for the TypeScript that shares it (scripts/self-bugs.ts, the collector).
export interface SelfReport {
  id: string; kind: string; step: string; site: string; version: string; ring: number | null; code: string; text: string;
  count: number; firstAt: string; lastAt: string;
}
export const KINDS: Readonly<Record<string, { workaround: string | null }>>;
export const KIND_NAMES: readonly string[];
export const CODES: Readonly<Record<string, string>>;
export const STEPS: readonly string[];
export const SITES: readonly string[];
export function redact(report: unknown): SelfReport | null;
