// Types for first-week.mjs, for the TypeScript that prints it (scripts/tester.ts report).
export const FIRST_WEEK_STAGES: readonly ["no_message", "no_job", "no_action_asked", "action_not_finished", "action_done"];
export interface FirstWeek {
  stage: (typeof FIRST_WEEK_STAGES)[number]; firstDay: string | null; final: boolean; jobs: number; actionsAsked: number;
  actionsFinished: number; day1Action: boolean; siteSignIn: boolean; stopAt: string | null;
  nextStepTaps: number; routineKept: boolean; routineByDay2: boolean;
}
export function firstWeek(events: unknown[], jobs: unknown[], automation?: Set<string>, now?: number): FirstWeek;
export function firstWeekFunnel(reports: { firstWeek?: FirstWeek; day2Return?: boolean | null }[]): {
  cells: number; stages: Record<string, number>; stillInWeek: number;
  day1Action: { yes: number; of: number; share: number }; day2Return: { yes: number; of: number; share: number };
  day2ReturnWithRoutine: { yes: number; of: number; share: number }; day2ReturnWithout: { yes: number; of: number; share: number };
};
export function firstWeekLine(t: string, host: string, w: unknown): string;
