// weekly-summary (lanes/weekly-summary.md): "I don't remember what Tallis did for me, so I forget to use it." Once a week
// the chat shows one "Your week" card (the first open after the week ends) and the cell sends one mail with fixed words
// (notices.mjs, kind "week"). A week is Monday 00:00 to Monday 00:00 in the customer's time zone (config.json "timeZone"),
// else UTC; its id is the ISO week of that Monday ("2026-W42"). The card's content is value.mjs weekSummary, from the
// cell's own records; it never leaves the cell. A week with no job done shows no card.
//
// Kept in /data/conversations/week-card.json: the weeks whose card a visible chat showed, and when (ids and times only).
// The operator's report counts them (weekCardsSeen).
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { nextAt, validZone } from "./routines.mjs";
import { readWeekCards, weekCardPath, weekSummary } from "./value.mjs";

const WEEK_MS = 7 * 24 * 3600_000;
const KEEP_SEEN = 60;
const WEEK_ID = /^\d{4}-W\d{2}$/;

// The ISO week of a calendar date (y, m, d): the year of its Thursday and the week number in that year.
function isoWeek(y, m, d) {
  const date = new Date(Date.UTC(y, m - 1, d));
  const thursday = new Date(date.getTime() + (3 - ((date.getUTCDay() + 6) % 7)) * 86_400_000);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = 1 + Math.floor((thursday.getTime() - yearStart) / (7 * 86_400_000));
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

// The week that holds ms in the zone: { id, start, end } (ms; start inclusive, end exclusive). A week is not always 168
// hours (a clock change), so the Monday midnights are found, not added.
export function weekOf(ms, timeZone) {
  const zone = validZone(timeZone) ?? "UTC";
  const monday = { days: ["mon"], time: "00:00", timeZone: zone };
  let start = nextAt(monday, ms - WEEK_MS - 3600_000);
  for (let next = nextAt(monday, start); next <= ms; next = nextAt(monday, start)) start = next;
  const end = nextAt(monday, start);
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date(start)).split("-").map(Number);
  return { id: isoWeek(y, m, d), start, end };
}

// The last week that has ended at ms.
export const lastWeek = (ms, timeZone) => weekOf(weekOf(ms, timeZone).start - 1, timeZone);

export class WeekCardStore {
  constructor({ dataDir, now = () => Date.now(), timeZone = null }) {
    this.dataDir = dataDir;
    this.now = now;
    this.timeZone = timeZone;
  }

  seen() { return readWeekCards(this.dataDir); }

  // The card to show now: the last week that ended, its summary, or null (no job done that week, or already shown).
  view(events) {
    const now = this.now();
    const week = lastWeek(now, this.timeZone);
    if (this.seen().some((s) => s.week === week.id)) return null;
    const summary = weekSummary(events, { start: week.start, end: week.end, now });
    // timeZone: the week's zone, so the card's days are the customer's, not the device's.
    return summary ? { id: week.id, start: new Date(week.start).toISOString(), end: new Date(week.end).toISOString(), timeZone: validZone(this.timeZone) ?? "UTC", ...summary } : null;
  }

  // A visible chat showed the card for week id: kept once (a second device or tap counts nothing). False: not the week
  // a card shows for now.
  markSeen(id) {
    const now = this.now();
    if (typeof id !== "string" || !WEEK_ID.test(id) || id !== lastWeek(now, this.timeZone).id) return false;
    const seen = this.seen();
    if (seen.some((s) => s.week === id)) return true;
    const file = weekCardPath(this.dataDir);
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ seen: [...seen, { week: id, at: new Date(now).toISOString() }].slice(-KEEP_SEEN) })}\n`, { mode: 0o600 });
    renameSync(temporary, file);
    return true;
  }
}

// ---- the routes (customer, under /chat/ so both front doors pass it) ------------------------------------------------
//   GET  /chat/week        -> { week: WeekView | null }
//   POST /chat/week/seen   { week: "2026-W42" } -> { week: null } | 404 (not the week a card shows for now)
export const isWeekRoute = (pathname) => pathname === "/chat/week" || pathname === "/chat/week/seen";

function send(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

export async function weekRoute(request, response, url, { weeks, eventLog, readJson }) {
  try {
    if (url.pathname === "/chat/week") {
      if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
      return send(response, 200, { week: weeks ? weeks.view(eventLog?.after?.(0) ?? []) : null });
    }
    if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
    const body = await readJson(request);
    if (!weeks || !weeks.markSeen(body?.week)) return send(response, 404, { error: "no week card there" });
    return send(response, 200, { week: null });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    return send(response, status, { error: status === 500 ? "the week could not be read" : error.message });
  }
}
