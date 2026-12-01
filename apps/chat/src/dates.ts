



import { locale as uiLocale, t } from "./i18n.ts";

export type DayOptions = { now: number; timeZone?: string; locale?: string | string[] };

const ms = (at: string | number) => typeof at === "number" ? at : Date.parse(at);
const keyFormat = new Map<string, Intl.DateTimeFormat>();
// "2026-10-09" for the calendar day of `at` in the zone; null for a time that does not parse.
export function dayKey(at: string | number, timeZone?: string): string | null {
  const when = ms(at);
  if (!Number.isFinite(when)) return null;
  let format = keyFormat.get(timeZone ?? "");
  if (!format) keyFormat.set(timeZone ?? "", format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }));
  return format.format(when);
}
const dayNumber = (key: string) => { const [y, m, d] = key.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86_400_000; };
// Days from `at` back to `now` in the zone (negative: ahead); null for a time that does not parse.
const daysBack = (at: string | number, now: number, timeZone?: string): number | null => {
  const day = dayKey(at, timeZone), today = dayKey(now, timeZone);
  return day && today ? dayNumber(today) - dayNumber(day) : null;
};
// A separator starts a line: "jueves" reads "Jueves" (English names are capitalized already).
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// The separator's words. A time a little ahead of `now` (clocks differ) still reads "Today".
export function dayLabel(at: string | number, { now, timeZone, locale = uiLocale() }: DayOptions): string {
  const back = daysBack(at, now, timeZone);
  if (back === null) return "";
  if (back <= 0) return t("dates.today");
  if (back === 1) return t("dates.yesterday");
  if (back < 7) return capital(new Intl.DateTimeFormat(locale, { timeZone, weekday: "long" }).format(ms(at)));
  const sameYear = dayKey(now, timeZone)!.slice(0, 4) === dayKey(at, timeZone)!.slice(0, 4);
  return new Intl.DateTimeFormat(locale, { timeZone, day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(ms(at));
}

// follow-ups: a day ahead, for a check back: "today", "tomorrow", the weekday within a week ("on Thursday"), else the date.
export function aheadLabel(at: string | number, { now, timeZone, locale = uiLocale() }: DayOptions): string {
  const back = daysBack(at, now, timeZone);
  if (back === null) return "";
  const ahead = -back;
  if (ahead <= 0) return t("dates.aheadToday");
  if (ahead === 1) return t("dates.tomorrow");
  if (ahead < 7) return t("dates.on", new Intl.DateTimeFormat(locale, { timeZone, weekday: "long" }).format(ms(at)));
  return t("dates.on", new Intl.DateTimeFormat(locale, { timeZone, day: "numeric", month: "short" }).format(ms(at)));
}

// The time under a message, and its full date and time for hover, tap and screen readers.
export const shortTime = (at: string, { timeZone, locale = uiLocale() }: Omit<DayOptions, "now"> = {}) =>
  new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" }).format(ms(at));
export const fullDate = (at: string, { timeZone, locale = uiLocale() }: Omit<DayOptions, "now"> = {}) =>
  new Intl.DateTimeFormat(locale, { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(ms(at));

// drive-it-polish item 7 (live 2026-10-09: "Friday 8:27 AM" beside "2 October 2026" on two cards).
// A card's day (YYYY-MM-DD): "today", "yesterday", else the weekday and the date ("Fri 2 Oct", the year when not this
// year). Noon local, so the day never shifts with the zone.
export function cardDay(at: string, now: number, timeZone?: string): string {
  const back = daysBack(`${at}T12:00:00`, now, timeZone);
  if (back === null) return "";
  if (back <= 0) return t("dates.cardToday");
  if (back === 1) return t("dates.cardYesterday");
  const sameYear = dayKey(now, timeZone)?.slice(0, 4) === at.slice(0, 4);
  return new Intl.DateTimeFormat(uiLocale() ?? "en-GB", { weekday: "short", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(new Date(`${at}T12:00:00`)).replace(",", "");
}

// fix-chat-cards QW12: a card's expiry in people's words: "Expires at 4:13 PM" today, else "Expires tomorrow at 9:00 AM"
// or the day ("on Friday", "on 21 Oct"). No seconds, no machine date.
// card-polish (kd-d4-expiry): under 10 minutes the line counts down instead ("Expires in 4 min", amber on the card).
// ui-small-4 (US4): the last minute says "Expires in under a minute" (minutes round up: 3 s left read "1 min").
export const SOON_MS = 10 * 60_000;
export function minutesLeft(at: string, now: number): number | null {
  const left = ms(at) - now;
  return Number.isFinite(left) && left > 0 && left <= SOON_MS ? Math.ceil(left / 60_000) : null;
}
export function expiresLine(at: string, { now, timeZone, locale = uiLocale() }: DayOptions): string {
  if (!Number.isFinite(ms(at))) return "";
  const soon = minutesLeft(at, now);
  if (soon === 1) return t("chat.card.expiresSoon");
  if (soon !== null) return t("chat.card.expiresIn", soon);
  const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" }).format(ms(at));
  const day = aheadLabel(at, { now, timeZone, locale });
  return day === t("dates.aheadToday") || day === "" ? t("chat.card.expiresAt", clock) : t("chat.card.expiresOn", day, clock);
}
