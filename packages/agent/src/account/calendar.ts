// google-connect lane: calendar reads (decision 48: reads never ask). Dates come in the calendar's own time zone;
// free slots are worked out here in code from the busy events, never by the model.
import type { calendar_v3 } from "@googleapis/calendar";
import type { AccountApis } from "./client.ts";
import { addDays, validZone, weekday, zonedDate, zonedIso, zonedToUtc } from "./time.ts";

export const MAX_RANGE_DAYS = 31;
export const MAX_EVENTS = 50;
export const MAX_SLOTS = 30;
const DESCRIPTION_MAX = 300;

export class AccountRefusal extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export interface EventView {
  id: string;
  title: string;
  start: string;                   // local ISO with offset, or YYYY-MM-DD for an all-day event
  end: string;
  allDay: boolean;
  busy: boolean;                   // false: marked free, cancelled, or the customer declined
  location?: string;
  description?: string;
  attendees?: number;
  link?: string;                   // the event on the calendar's own page
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function checkRange(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } {
  const f = from ?? today;
  const t = to ?? (DATE.test(f) ? addDays(f, 7) : f);
  if (!DATE.test(f) || !DATE.test(t) || !Number.isFinite(Date.parse(f)) || !Number.isFinite(Date.parse(t))) throw new AccountRefusal("bad_arguments", "from and to are dates YYYY-MM-DD in the calendar's time zone");
  if (t < f) throw new AccountRefusal("bad_arguments", "to is before from");
  if (addDays(f, MAX_RANGE_DAYS) < t) throw new AccountRefusal("bad_arguments", `at most ${MAX_RANGE_DAYS} days in one read`);
  return { from: f, to: t };
}

export function clockMinutes(v: string | undefined, fallback: number, name: string): number {
  if (v === undefined) return fallback;
  const m = CLOCK.exec(v);
  if (!m) throw new AccountRefusal("bad_arguments", `${name} is a time HH:MM`);
  return Number(m[1]) * 60 + Number(m[2]);
}

// The calendar's own time zone (its settings), else the cell's.
export async function calendarZone(apis: AccountApis, fallback: string): Promise<string> {
  const r = await apis.calendar.calendars.get({ calendarId: "primary", fields: "timeZone" });
  const z = r.data.timeZone ?? "";
  return z && validZone(z) ? z : fallback;
}

function busyOf(e: calendar_v3.Schema$Event): boolean {
  if (e.status === "cancelled" || e.transparency === "transparent") return false;
  const me = e.attendees?.find((a) => a.self);
  return me?.responseStatus !== "declined";
}

export function eventView(e: calendar_v3.Schema$Event, zone: string): EventView {
  const allDay = !!e.start?.date;
  const at = (t: calendar_v3.Schema$EventDateTime | undefined) => t?.date ?? (t?.dateTime ? zonedIso(Date.parse(t.dateTime), zone) : "");
  const description = (e.description ?? "").trim();
  return {
    id: e.id ?? "",
    title: e.summary ?? "(no title)",
    start: at(e.start),
    end: at(e.end),
    allDay,
    busy: busyOf(e),
    ...(e.location ? { location: e.location } : {}),
    ...(description ? { description: description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX)}…` : description } : {}),
    ...(e.attendees?.length ? { attendees: e.attendees.length } : {}),
    ...(e.htmlLink ? { link: e.htmlLink } : {}),
  };
}

const EVENT_FIELDS = "id,summary,description,location,start,end,status,transparency,attendees(self,responseStatus),htmlLink";

async function rawEvents(apis: AccountApis, zone: string, from: string, to: string, search?: string): Promise<{ items: calendar_v3.Schema$Event[]; more: boolean }> {
  const r = await apis.calendar.events.list({
    calendarId: "primary",
    timeMin: new Date(zonedToUtc(from, 0, zone)).toISOString(),
    timeMax: new Date(zonedToUtc(addDays(to, 1), 0, zone)).toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: 250,
    ...(search ? { q: search } : {}),
    fields: `nextPageToken,items(${EVENT_FIELDS})`,
  });
  return { items: r.data.items ?? [], more: !!r.data.nextPageToken };
}

export async function listEvents(apis: AccountApis, zone: string, range: { from: string; to: string }, search?: string): Promise<{ timeZone: string; from: string; to: string; count: number; items: EventView[]; more: boolean }> {
  const { items, more } = await rawEvents(apis, zone, range.from, range.to, search);
  const views = items.filter((e) => e.status !== "cancelled").map((e) => eventView(e, zone));
  return { timeZone: zone, from: range.from, to: range.to, count: views.length, items: views.slice(0, MAX_EVENTS), more: more || views.length > MAX_EVENTS };
}

export async function getEvent(apis: AccountApis, zone: string, id: string): Promise<EventView | null> {
  try {
    const r = await apis.calendar.events.get({ calendarId: "primary", eventId: id, fields: EVENT_FIELDS });
    return r.data.status === "cancelled" ? null : eventView(r.data, zone);
  } catch (e) {
    if (statusOf(e) === 404 || statusOf(e) === 410) return null;
    throw e;
  }
}

export interface SlotOptions { minutes: number; dayStart: number; dayEnd: number; weekends: boolean; now: number }

// Free slots: each day's window in the calendar's zone minus every busy event (all-day busy events take the whole
// day). Pure, so the arithmetic is tested without a calendar.
export function freeSlots(busy: { start: number; end: number }[], zone: string, range: { from: string; to: string }, o: SlotOptions): { start: string; end: string; minutes: number }[] {
  const out: { start: string; end: string; minutes: number }[] = [];
  const sorted = [...busy].sort((a, b) => a.start - b.start);
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
    const wd = weekday(day);
    if (!o.weekends && (wd === 0 || wd === 6)) continue;
    let cursor = Math.max(zonedToUtc(day, o.dayStart, zone), o.now);
    const close = zonedToUtc(day, o.dayEnd, zone);
    for (const b of sorted) {
      if (b.end <= cursor || b.start >= close) continue;
      if (b.start - cursor >= o.minutes * 60_000) out.push(slot(cursor, b.start, zone));
      cursor = Math.max(cursor, b.end);
      if (cursor >= close) break;
    }
    if (close - cursor >= o.minutes * 60_000) out.push(slot(cursor, close, zone));
    if (out.length >= MAX_SLOTS) break;
  }
  return out.slice(0, MAX_SLOTS);
}
const slot = (start: number, end: number, zone: string) => ({ start: zonedIso(start, zone), end: zonedIso(end, zone), minutes: Math.round((end - start) / 60_000) });

export async function findFreeSlots(apis: AccountApis, zone: string, range: { from: string; to: string }, o: SlotOptions): Promise<{ timeZone: string; from: string; to: string; minutes: number; dayStart: string; dayEnd: string; weekends: boolean; busyEvents: number; slots: { start: string; end: string; minutes: number }[]; partial: boolean }> {
  const { items, more } = await rawEvents(apis, zone, range.from, range.to);
  const busy = items.filter(busyOf).map((e) => e.start?.date
    ? { start: zonedToUtc(e.start.date, 0, zone), end: zonedToUtc(e.end?.date ?? addDays(e.start.date, 1), 0, zone) }
    : { start: Date.parse(e.start?.dateTime ?? ""), end: Date.parse(e.end?.dateTime ?? "") })
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end));
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return {
    timeZone: zone, from: range.from, to: range.to, minutes: o.minutes, dayStart: hhmm(o.dayStart), dayEnd: hhmm(o.dayEnd), weekends: o.weekends,
    busyEvents: busy.length, slots: freeSlots(busy, zone, range, o),
    partial: more,                 // more than 250 events in the range: the slots may miss some
  };
}

export const todayIn = (now: number, zone: string) => zonedDate(now, zone);

export function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown; response?: { status?: unknown } } | null)?.status ?? (e as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof s === "number" ? s : undefined;
}
