// no-surprise-bills lane (2026-10-14): one job never burns the plan. "I don't want to burn my whole plan on one job
// without knowing." Each job may use at most a share of the plan's week; at that cap the runner stops it with its last
// word and the chat offers Go on (a new job, a new share). Fixed code: money (decision 50).
//
// The share by plan (own call; Jev 0.23 between 10% flat and 15% flat): a bigger plan gets a smaller share, each still
// several typical jobs ($0.06): Plan 20 15% ($0.24 of $1.60), Plan 100 10% ($0.80 of $8), Plan 200 5% ($1.60 of $32).
// A plan id not listed here gets the smallest share (fail closed).
export const JOB_SHARE: Readonly<Record<string, number>> = Object.freeze({ p20: 0.15, p100: 0.10, p200: 0.05 });
const SMALLEST_SHARE = Math.min(...Object.values(JOB_SHARE));

export function jobShare(planId: string): number {
  return Object.hasOwn(JOB_SHARE, planId) ? JOB_SHARE[planId]! : SMALLEST_SHARE;
}

// The most one job may spend on this plan, in dollars; 0 for a week that is not a finite positive number.
export function jobCapUsd(planId: string, weekUsd: number): number {
  return Number.isFinite(weekUsd) && weekUsd > 0 ? weekUsd * jobShare(planId) : 0;
}
