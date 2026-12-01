// Types for failure-causes.mjs, for the TypeScript that shares it (the failure eval cases' test, scripts/tester-causes.ts).
export interface FailureCause { readonly code: string; readonly means: string; readonly evalCase: string | null; readonly owner: string | null }
export const CAUSES: readonly FailureCause[];
export const CAUSE_CODES: readonly string[];
export function helpCause(reason: unknown): string;
export function causeOf(run: { state?: string; end?: string | null; stop?: string | null; error?: string | null; unknown?: number; blocks?: string[]; helps?: string[] }): string | null;
export function countCauses(codes: readonly string[]): Record<string, number>;
