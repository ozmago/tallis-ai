// Opening hours (lane phone-calls, build step 2). The model reads them on the same page as the number and passes them
// as data; each time it gives must be on that page (so a guess is refused), and a call outside them waits with the
// next open time. Never 21:00-08:00 local, open or not (the broker refuses that too).
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export const WEEKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export interface OpenRange { days: Weekday[]; from: string; to: string }   // HH:MM local; to after from

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// The time as a page may write it: 13:00, 13.00, 13h00, 13h, 13 h, 1:00 pm, 1 pm.
export function pageSaysTime(text: string, hhmm: string): boolean {
  const h = Number(hhmm.slice(0, 2)), m = hhmm.slice(3, 5);
  const t = text.toLowerCase().replace(/\u00a0/g, " ");
  const forms = [`${h}:${m}`, `${h}.${m}`, `${h}h${m}`, `${h}:${m}h`];
  if (m === "00") forms.push(`${h}h`, `${h} h`, `${h}:00`);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const ampm = h < 12 ? "a" : "p";
  forms.push(`${h12}:${m} ${ampm}`, `${h12}:${m}${ampm}`, ...(m === "00" ? [`${h12} ${ampm}`, `${h12}${ampm}`] : []));
  const pad = (f: string) => (/^\d:/.test(f) || /^\d[^\d]/.test(f) ? [f, `0${f}`] : [f]);
  return forms.flatMap(pad).some((f) => new RegExp(`(^|[^0-9])${f.replace(/[.]/g, "\\.")}(?![0-9])`).test(t));
}

export function checkHours(ranges: OpenRange[], pageText: string): string | null {
  if (!Array.isArray(ranges) || ranges.length > 21) return "the opening hours are not valid";
  for (const r of ranges) {
    if (!r || !Array.isArray(r.days) || !r.days.length || r.days.some((d) => !WEEKDAYS.includes(d)) || !HHMM.test(r.from) || !HHMM.test(r.to) || r.from >= r.to) {
      return "each opening range needs days and a from and to time (HH:MM)";
    }
    if (!pageSaysTime(pageText, r.from) || !pageSaysTime(pageText, r.to)) return `the page does not show the hours ${r.from}-${r.to}`;
  }
  return null;
}

// Local weekday and minutes in a time zone.
function localOf(ms: number, timeZone: string): { day: Weekday; minutes: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { day: String(parts.weekday).slice(0, 3).toLowerCase() as Weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const QUIET_FROM = 21 * 60, QUIET_TO = 8 * 60;

// Open now (and outside the quiet hours)? Else the next minute it is, within 8 days: as ms, for "next open" words.
export function openAt(ranges: OpenRange[] | undefined, nowMs: number, timeZone: string): { open: true } | { open: false; nextMs: number | null } {
  const ok = (ms: number) => {
    const { day, minutes } = localOf(ms, timeZone);
    if (minutes >= QUIET_FROM || minutes < QUIET_TO) return false;
    if (!ranges?.length) return true;
    // A call needs a few minutes of the range left: not in its last 10 minutes.
    return ranges.some((r) => r.days.includes(day) && minutes >= mins(r.from) && minutes < mins(r.to) - 10);
  };
  if (ok(nowMs)) return { open: true };
  const step = 5 * 60_000;
  const start = Math.ceil(nowMs / step) * step;
  for (let t = start; t < nowMs + 8 * 86_400_000; t += step) if (ok(t)) return { open: false, nextMs: t };
  return { open: false, nextMs: null };
}

export function whenWords(ms: number, timeZone: string, locale = "en-GB"): string {
  return new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
}
