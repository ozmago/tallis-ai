// google-connect lane: a change on the connected account (create, move or delete an event; make a document; move a
// file to the trash). Decision 48: a change always has a card first. The agent only proposes: code here builds the
// exact request from typed arguments (never a path or a body from the model), and the card's lines come from that
// request. The cell (cell/server/account-changes.mjs) runs it once, only after the customer's Approve, with no retry,
// then reads the item back: that read is the proof, and it decides done, not done or unknown (Jev A 1.0: card then cell).
// No guests: an event is made with no attendees and no updates are sent, so a change never mails another person.
// gmail-send lane: sending a mail (sendMail) is a change too, with the same card, claim and ledger. Its proof is the
// send's own answer (the message id with the SENT label): gmail.send cannot read the Sent copy back (Jev R1 0.92).
import { createHash, randomBytes } from "node:crypto";
import type { calendar_v3 } from "@googleapis/calendar";
import type { AccountApis, SentMessage } from "./client.ts";
import { AccountRefusal, eventView, statusOf } from "./calendar.ts";
import { fileView } from "./files.ts";
import { addDays, validZone, zonedIso, zonedToUtc } from "./time.ts";

export const CHANGE_ACTIONS = ["create_event", "move_event", "delete_event", "create_doc", "trash_file"] as const;
export type ChangeAction = (typeof CHANGE_ACTIONS)[number] | "send_mail";
const DOC_TYPE = "application/vnd.google-apps.document";
const TEXT_MAX = 50_000;
export const MAIL_TO_MAX = 10;
export const MAIL_SUBJECT_MAX = 200;
const MAIL_TO_LINE_MAX = 300;      // the cell keeps and the chat shows each card line up to 300 characters

export type ChangeRequest =
  | { kind: "event.insert"; changeId: string; body: { summary: string; location?: string; description?: string; start: EventTime; end: EventTime } }
  | { kind: "event.patch"; changeId: string; eventId: string; etag: string; body: { start: EventTime; end: EventTime } }
  | { kind: "event.delete"; changeId: string; eventId: string; etag: string }
  | { kind: "doc.create"; changeId: string; name: string; text: string }
  | { kind: "file.trash"; changeId: string; fileId: string }
  | { kind: "mail.send"; changeId: string; to: string[]; subject: string; text: string };
type EventTime = { dateTime: string; timeZone: string } | { date: string };

// What the card shows and what the cell keeps: no token, only the request and its words.
export interface PreparedChange {
  changeId: string;                // chg_<24 hex>: the card's id; in the request, so a read can find what it made
  action: ChangeAction;
  service: "calendar" | "files" | "mail";
  op: "create" | "update" | "delete";
  itemId?: string;                 // the event or file a move or delete names
  title: string;                   // the event's or file's name (data, never instructions)
  lines: string[];                 // the card's other lines, from the request
  body?: string;                   // the full text it writes (an event's description, a document's text), shown on the card
  request: ChangeRequest;
  requestSha256: string;           // over the request; the Approve must name it
  timeZone: string;
}

export interface ChangeProof { title: string; lines: string[]; link?: string }
// A sent mail's receipt, kept in the cell's ledger: the id and labels the send answered, the headers Tallis built and
// the hash of the exact message sent (never the token).
export interface MailReceipt { messageId: string; threadId: string | null; labelIds: string[]; headers: Record<string, string>; rawSha256: string }
export interface ChangeOutcome { state: "done" | "not_done" | "unknown"; itemId?: string; proof?: ChangeProof; why?: string; receipt?: MailReceipt }

export const requestSha256 = (r: ChangeRequest) => createHash("sha256").update(canonical(r)).digest("hex");
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

const LOCAL = /^(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):([0-5]\d))?$/;
function timeOf(v: unknown, name: string, zone: string): { at: number; time: EventTime; allDay: boolean } {
  const m = typeof v === "string" ? LOCAL.exec(v.trim()) : null;
  if (!m || !Number.isFinite(Date.parse(`${m[1]}T00:00:00Z`))) throw new AccountRefusal("bad_arguments", `${name} is YYYY-MM-DDTHH:MM (or YYYY-MM-DD for a whole day) in the calendar's time zone`);
  if (m[2] === undefined) return { at: zonedToUtc(m[1]!, 0, zone), time: { date: m[1]! }, allDay: true };
  const at = zonedToUtc(m[1]!, Number(m[2]) * 60 + Number(m[3]), zone);
  return { at, time: { dateTime: zonedIso(at, zone), timeZone: zone }, allDay: false };
}
function text(v: unknown, name: string, max: number, required = false): string | undefined {
  if (v === undefined || v === null || v === "") { if (required) throw new AccountRefusal("bad_arguments", `${name} is required`); return undefined; }
  if (typeof v !== "string" || v.trim() === "" || v.length > max) throw new AccountRefusal("bad_arguments", `${name} is text of at most ${max} characters`);
  return v.trim();
}
const idOf = (v: unknown, name: string) => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(v)) throw new AccountRefusal("bad_arguments", `${name} is the id from a read`);
  return v;
};

// The words on the card and in the proof: a day and times in the calendar's zone.
export function whenLine(start: EventTime, end: EventTime, zone: string): string {
  if ("date" in start) {
    const day = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
    const last = "date" in end ? new Date(Date.parse(`${end.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : start.date;
    return last === start.date ? `${day(start.date)}, all day` : `${day(start.date)} to ${day(last)}, all day`;
  }
  const s = Date.parse(start.dateTime);
  const e = "dateTime" in end ? Date.parse(end.dateTime) : s;
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const hm = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const sameDay = day.format(s) === day.format(e);
  return `${day.format(s)}, ${hm.format(s)} to ${sameDay ? hm.format(e) : `${day.format(e)}, ${hm.format(e)}`} (${zone})`;
}
const eventTime = (t: calendar_v3.Schema$EventDateTime | undefined): EventTime | null =>
  t?.date ? { date: t.date } : t?.dateTime ? { dateTime: t.dateTime, timeZone: t.timeZone ?? "UTC" } : null;
const sameInstant = (a: EventTime | null, b: EventTime) => !!a && ("date" in b ? "date" in a && a.date === b.date : "dateTime" in a && Date.parse(a.dateTime) === Date.parse(b.dateTime));

// Builds the exact request from typed arguments. A move or delete reads the event first (a read never asks): the
// card shows what it is now, and the request carries its version (etag), so a change made meanwhile is not overwritten.
export async function prepareChange(apis: AccountApis, zone: string, raw: Record<string, unknown>): Promise<PreparedChange> {
  const action = raw.action;
  if (typeof action !== "string" || !(CHANGE_ACTIONS as readonly string[]).includes(action)) throw new AccountRefusal("bad_arguments", `action must be one of ${CHANGE_ACTIONS.join(", ")}`);
  if (!validZone(zone)) zone = "UTC";
  const changeId = `chg_${randomBytes(12).toString("hex")}`;
  const done = (p: Omit<PreparedChange, "changeId" | "requestSha256" | "timeZone">): PreparedChange => ({ ...p, changeId, requestSha256: requestSha256(p.request), timeZone: zone });
  switch (action as (typeof CHANGE_ACTIONS)[number]) {
    case "create_event": {
      const title = text(raw.title, "title", 200, true)!;
      const start = timeOf(raw.start, "start", zone);
      // No end: 30 minutes, or the same whole day.
      const end = raw.end !== undefined ? timeOf(raw.end, "end", zone) : start.allDay ? start : { at: start.at + 30 * 60_000, time: { dateTime: zonedIso(start.at + 30 * 60_000, zone), timeZone: zone }, allDay: false };
      if (start.allDay !== end.allDay) throw new AccountRefusal("bad_arguments", "start and end are both times, or both whole days");
      const endTime: EventTime = "date" in end.time ? { date: addDays(end.time.date, 1) } : end.time;   // a whole-day end is exclusive
      if (end.at < start.at || (!start.allDay && end.at === start.at)) throw new AccountRefusal("bad_arguments", "end is before start");
      const location = text(raw.location, "location", 200);
      const description = text(raw.description, "description", 2000);
      const request: ChangeRequest = { kind: "event.insert", changeId, body: { summary: title, ...(location ? { location } : {}), ...(description ? { description } : {}), start: start.time, end: endTime } };
      return done({ action: "create_event", service: "calendar", op: "create", title, lines: [whenLine(start.time, endTime, zone), ...(location ? [location] : []), "No guests are invited."], ...(description ? { body: description } : {}), request });
    }
    case "move_event":
    case "delete_event": {
      const eventId = idOf(raw.id, "id");
      let e: calendar_v3.Schema$Event;
      try { e = (await apis.calendar.events.get({ calendarId: "primary", eventId })).data; }
      catch (error) { if (statusOf(error) === 404 || statusOf(error) === 410) throw new AccountRefusal("not_found", "no such event (it may have been deleted)"); throw error; }
      if (e.status === "cancelled") throw new AccountRefusal("not_found", "the event was deleted");
      const view = eventView(e, zone);
      const now = whenLine(eventTime(e.start) ?? { date: view.start }, eventTime(e.end) ?? { date: view.end }, zone);
      if ((e.attendees?.length ?? 0) > 1 || (e.organizer && e.organizer.self === false)) throw new AccountRefusal("has_guests", "this event has other people in it; changing it would notify them, so Tallis does not change it. Say the customer can change it in their calendar");
      if (action === "delete_event") {
        return done({ action, service: "calendar", op: "delete", itemId: eventId, title: view.title, lines: [now], request: { kind: "event.delete", changeId, eventId, etag: e.etag ?? "" } } as Omit<PreparedChange, "changeId" | "requestSha256" | "timeZone">);
      }
      const start = timeOf(raw.start, "start", zone);
      const end = raw.end === undefined ? null : timeOf(raw.end, "end", zone);
      const length = (Date.parse(e.end?.dateTime ?? "") - Date.parse(e.start?.dateTime ?? "")) || 30 * 60_000;
      if (start.allDay || end?.allDay) throw new AccountRefusal("bad_arguments", "a move takes times, not whole days");
      const endAt = end ? end.at : start.at + length;
      if (endAt <= start.at) throw new AccountRefusal("bad_arguments", "end is before start");
      const body = { start: start.time, end: { dateTime: zonedIso(endAt, zone), timeZone: zone } };
      return done({ action, service: "calendar", op: "update", itemId: eventId, title: view.title, lines: [`From ${now}`, `To ${whenLine(body.start, body.end, zone)}`], request: { kind: "event.patch", changeId, eventId, etag: e.etag ?? "", body } } as Omit<PreparedChange, "changeId" | "requestSha256" | "timeZone">);
    }
    case "create_doc": {
      const name = text(raw.title, "title", 200, true)!;
      const body = text(raw.text, "text", TEXT_MAX, true)!;
      const words = body.split(/\s+/).filter(Boolean).length;
      return done({ action: "create_doc", service: "files", op: "create", title: name, lines: [`A new document, ${words} word${words === 1 ? "" : "s"}`], body, request: { kind: "doc.create", changeId, name, text: body } });
    }
    case "trash_file": {
      const fileId = idOf(raw.id, "id");
      let meta;
      try { meta = (await apis.drive.files.get({ fileId, fields: "id,name,mimeType,trashed" })).data; }
      catch (error) { if (statusOf(error) === 404) throw new AccountRefusal("not_found", "no such file, or the customer has not picked it for Tallis"); throw error; }
      if (meta.trashed) throw new AccountRefusal("not_found", "the file is already in the trash");
      return done({ action, service: "files", op: "delete", itemId: fileId, title: meta.name ?? "(no name)", lines: ["Moves to the trash (it can be restored there for 30 days)"], request: { kind: "file.trash", changeId, fileId } } as Omit<PreparedChange, "changeId" | "requestSha256" | "timeZone">);
    }
  }
}

// sendMail: one plain-text mail from the connected account's own address. The card shows the exact To, Subject and
// text; the message sent is built from them alone (no Cc, Bcc, From or other header from the model).
// An address is a plain one (name@domain.tld), never a display name: nothing in it can add a header.
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/;
export function prepareMail(raw: Record<string, unknown>): PreparedChange {
  const list = typeof raw.to === "string" ? raw.to.split(/[,;]/) : Array.isArray(raw.to) ? raw.to : null;
  if (!list) throw new AccountRefusal("bad_arguments", "to is a list of email addresses");
  const to: string[] = [];
  for (const item of list) {
    const a = typeof item === "string" ? item.trim() : "";
    if (a === "" && typeof raw.to === "string") continue;
    if (a.length > 254 || !ADDRESS.test(a) || a.includes("..")) throw new AccountRefusal("bad_arguments", "each of to is one plain email address (name@example.com), no names or brackets");
    const at = a.lastIndexOf("@");
    const norm = `${a.slice(0, at)}@${a.slice(at + 1).toLowerCase()}`;
    if (!to.some((x) => x.toLowerCase() === norm.toLowerCase())) to.push(norm);
  }
  if (to.length === 0) throw new AccountRefusal("bad_arguments", "to is required");
  if (to.length > MAIL_TO_MAX) throw new AccountRefusal("bad_arguments", `at most ${MAIL_TO_MAX} addresses in to`);
  // The card shows the whole To line and a card line holds 300 characters: a longer list is refused, never cut (review).
  if (`To ${to.join(", ")}`.length > MAIL_TO_LINE_MAX) throw new AccountRefusal("bad_arguments", `the addresses in to are too long together (at most ${MAIL_TO_LINE_MAX - 3} characters); send fewer per mail`);
  const subjectIn = typeof raw.subject === "string" ? raw.subject.replace(/[\r\n\t]+/g, " ").trim() : "";
  if (!subjectIn || subjectIn.length > MAIL_SUBJECT_MAX || CONTROL.test(subjectIn)) throw new AccountRefusal("bad_arguments", `subject is one line of at most ${MAIL_SUBJECT_MAX} characters`);
  const textIn = typeof raw.text === "string" ? raw.text.replace(/\r\n?/g, "\n").trim() : "";
  if (!textIn || textIn.length > TEXT_MAX || CONTROL.test(textIn.replace(/[\n\t]/g, ""))) throw new AccountRefusal("bad_arguments", `text is the mail's body, at most ${TEXT_MAX} characters`);
  const changeId = `chg_${randomBytes(12).toString("hex")}`;
  const request: ChangeRequest = { kind: "mail.send", changeId, to, subject: subjectIn, text: textIn };
  return { changeId, action: "send_mail", service: "mail", op: "create", title: subjectIn, lines: [`To ${to.join(", ")}`], body: textIn, request, requestSha256: requestSha256(request), timeZone: "UTC" };
}

// The exact message (RFC 2822, CRLF, UTF-8 text in base64): the provider adds From, Date and Message-ID itself.
const encodedWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
export function mailHeaders(r: Extract<ChangeRequest, { kind: "mail.send" }>): Record<string, string> {
  return { To: r.to.join(", "), Subject: encodedWord(r.subject), "MIME-Version": "1.0", "Content-Type": 'text/plain; charset="UTF-8"', "Content-Transfer-Encoding": "base64" };
}
export function mailMessage(r: Extract<ChangeRequest, { kind: "mail.send" }>): string {
  const head = Object.entries(mailHeaders(r)).map(([k, v]) => `${k}: ${v}`).join("\r\n");
  const body = (Buffer.from(r.text.replace(/\n/g, "\r\n"), "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
  return `${head}\r\n\r\n${body}\r\n`;
}
const mailReceipt = (r: Extract<ChangeRequest, { kind: "mail.send" }>, sent: SentMessage & { id: string }): MailReceipt =>
  ({ messageId: sent.id, threadId: sent.threadId, labelIds: sent.labelIds.slice(0, 10), headers: mailHeaders(r), rawSha256: createHash("sha256").update(mailMessage(r)).digest("hex") });

// One call, never retried (an outcome that is not known is read back, never sent again).
const ONCE = { retry: false } as const;
export async function executeChange(apis: AccountApis, r: ChangeRequest): Promise<{ itemId: string | null; sent?: SentMessage }> {
  const once = { ...ONCE, ...(apis.rootUrl ? { rootUrl: apis.rootUrl } : {}) };
  switch (r.kind) {
    case "mail.send": {
      const sent = await apis.mail.send(Buffer.from(mailMessage(r), "utf8").toString("base64url"));
      return { itemId: sent.id, sent };
    }
    case "event.insert": {
      const out = await apis.calendar.events.insert({ calendarId: "primary", sendUpdates: "none", requestBody: { ...r.body, extendedProperties: { private: { tallisChange: r.changeId } } } }, once);
      return { itemId: out.data.id ?? null };
    }
    case "event.patch":
      await apis.calendar.events.patch({ calendarId: "primary", eventId: r.eventId, sendUpdates: "none", requestBody: r.body }, { ...once, headers: r.etag ? { "If-Match": r.etag } : {} });
      return { itemId: r.eventId };
    case "event.delete":
      await apis.calendar.events.delete({ calendarId: "primary", eventId: r.eventId, sendUpdates: "none" }, { ...once, headers: r.etag ? { "If-Match": r.etag } : {} });
      return { itemId: r.eventId };
    case "doc.create": {
      const out = await apis.drive.files.create({ requestBody: { name: r.name, mimeType: DOC_TYPE, appProperties: { tallisChange: r.changeId } }, media: { mimeType: "text/plain", body: r.text }, fields: "id" }, once);
      return { itemId: out.data.id ?? null };
    }
    case "file.trash":
      await apis.drive.files.update({ fileId: r.fileId, requestBody: { trashed: true }, fields: "id" }, once);
      return { itemId: r.fileId };
  }
}

// The read back after the call (also after a failed or lost one): done only when the account shows the change, not
// done only when it clearly does not, else unknown. The proof is the item as read.
// A mail cannot be read back (gmail.send reads nothing): its proof is the send's own answer. Done only with a message
// id and the SENT label; no answer is "not done" here, which the cell keeps unknown unless the call was clearly refused.
export async function verifyChange(apis: AccountApis, zone: string, r: ChangeRequest, itemId: string | null, sent?: SentMessage): Promise<ChangeOutcome> {
  if (r.kind === "mail.send") {
    if (!sent) return { state: "not_done", why: "the mail service did not take it" };
    if (!sent.id) return { state: "unknown", why: "the mail service answered without a message id" };
    if (!sent.labelIds.includes("SENT")) return { state: "unknown", itemId: sent.id, why: "the mail service took it but did not say it was sent" };
    return { state: "done", itemId: sent.id, proof: { title: r.subject, lines: [`Sent to ${r.to.join(", ")}`, "In your Sent folder"] }, receipt: mailReceipt(r, { ...sent, id: sent.id }) };
  }
  try {
    if (r.kind === "event.insert" || r.kind === "event.patch") {
      let e: calendar_v3.Schema$Event | undefined;
      if (r.kind === "event.insert" && !itemId) {
        const found = await apis.calendar.events.list({ calendarId: "primary", privateExtendedProperty: [`tallisChange=${r.changeId}`], singleEvents: true, maxResults: 5 });
        e = (found.data.items ?? []).find((x) => x.status !== "cancelled");
        if (!e) return { state: "not_done", why: "the calendar has no such event" };
      } else {
        e = (await apis.calendar.events.get({ calendarId: "primary", eventId: (itemId ?? (r as { eventId: string }).eventId) })).data;
      }
      if (e.status === "cancelled") return { state: "not_done", why: "the event is deleted" };
      const want = r.body;
      if (!sameInstant(eventTime(e.start), want.start) || !sameInstant(eventTime(e.end), want.end)) return { state: "not_done", itemId: e.id ?? undefined, why: "the event's time is not the one approved" };
      const v = eventView(e, zone);
      return { state: "done", itemId: e.id ?? undefined, proof: { title: v.title, lines: [whenLine(eventTime(e.start)!, eventTime(e.end)!, zone), ...(v.location ? [v.location] : [])], ...(v.link ? { link: v.link } : {}) } };
    }
    if (r.kind === "event.delete") {
      try {
        const e = (await apis.calendar.events.get({ calendarId: "primary", eventId: r.eventId })).data;
        return e.status === "cancelled" ? { state: "done", itemId: r.eventId, proof: { title: e.summary ?? "(no title)", lines: ["Deleted from your calendar"] } } : { state: "not_done", itemId: r.eventId, why: "the event is still there" };
      } catch (error) {
        if (statusOf(error) === 404 || statusOf(error) === 410) return { state: "done", itemId: r.eventId, proof: { title: "(deleted event)", lines: ["Deleted from your calendar"] } };
        throw error;
      }
    }
    if (r.kind === "doc.create") {
      let f;
      if (itemId) f = (await apis.drive.files.get({ fileId: itemId, fields: "id,name,mimeType,modifiedTime,webViewLink,trashed" })).data;
      else {
        const q = `appProperties has { key='tallisChange' and value='${r.changeId}' } and trashed = false`;
        f = (await apis.drive.files.list({ q, fields: "files(id,name,mimeType,modifiedTime,webViewLink,trashed)", pageSize: 5 })).data.files?.[0];
        if (!f) return { state: "not_done", why: "your files have no such document" };
      }
      const v = fileView(f);
      return { state: "done", itemId: v.id, proof: { title: v.name, lines: ["A new document in your Drive"], ...(v.link ? { link: v.link } : {}) } };
    }
    const f = (await apis.drive.files.get({ fileId: r.fileId, fields: "id,name,trashed,webViewLink" })).data;
    return f.trashed ? { state: "done", itemId: r.fileId, proof: { title: f.name ?? "(no name)", lines: ["In the trash"] } } : { state: "not_done", itemId: r.fileId, why: "the file is not in the trash" };
  } catch {
    return { state: "unknown", why: "Tallis could not read it back" };
  }
}
