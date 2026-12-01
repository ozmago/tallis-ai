// fair-usage lane: the plan's use as one line of plain words ("About 60% of this week left"), in the menu and at the top
// of Settings, and the one line under a send that may use the rest. Percents rounded to tens, never money.
import type { PlanView } from "./tallis-bridge";
import { locale, t } from "./i18n.ts";

const when = (at: string) => new Date(at).toLocaleString(locale() ?? [], { weekday: "short", hour: "2-digit", minute: "2-digit" });
const name = (which: "week" | "window") => t(which === "week" ? "usage.week" : "usage.window");

// polish-small item 2 (QW14): a trial or free pass ends on a day; Settings says "Free until 21 Oct". null: not free, or
// a cell that sends no day.
export function freeUntilLine(p: PlanView): string | null {
  return p.plan.freeUntil ? t("usage.freeUntil", new Date(p.plan.freeUntil).toLocaleDateString(locale() ?? [], { day: "numeric", month: "short" })) : null;
}

// null: an older cell that sends no share left (the menu keeps its own words).
export function usageWords(p: PlanView): { words: string; reset: string } | null {
  if (p.usageStatus === "reported" && p.month) return { words: t("usage.monthUsed", p.month.percent), reset: "" };
  if (p.usageStatus === "unavailable") return { words: t("usage.unavailable"), reset: "" };
  if (!p.left) return null;
  if (p.blocked) return { words: t("usage.none"), reset: t("usage.until", when(p.blocked.resetsAt)) };
  const which = name(p.left.which);
  const percent = p.left.percent;
  const words = percent >= 100 ? t("usage.all", which)
    : percent >= 95 ? t("usage.nearlyAll", which)
    : percent < 10 ? t("usage.lessThan10", which)
    : t("usage.about", Math.round(percent / 10) * 10, which);
  const resetsAt = p.left.which === "window" ? p.window.resetsAt ?? p.bindingResetsAt : p.week.resetsAt;
  return { words, reset: resetsAt ? t("usage.resets", when(resetsAt)) : "" };
}

// Under a send that started a job: when less than one job like the recent ones is left, it may use the rest.
export function mayUseRestLine(p: PlanView | null): string | null {
  if (!p || p.usageStatus || p.blocked || p.jobsLeft !== 0 || !p.bindingWhich) return null;
  return t("usage.mayUseRest", name(p.bindingWhich));
}
