import {verifiedSendEvent} from './relationships.mjs';





















import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";

// Display provenance only: a name cannot move to a different receipt/job/target/action.
const receiptNameKey = r => 'people_receipt_name:' + createHash('sha256').update(JSON.stringify([
  r.id, r.proposalId, r.attemptId, r.jobId, r.kind, r.target, r.plan?.planId, r.plan?.lineId,
])).digest('hex');

import { composerHashInput } from "../../packages/browser/src/snapshot.ts";

// Days from the thread's first ask: four follow-ups over two weeks (YC's first-10-customers talk: 3 to 4 over 2 weeks;
// Jev 0.41 for 3/7/10/14 over 2/5/9/14, my own call).
export const FOLLOW_UP_CADENCE = Object.freeze([3, 7, 10, 14]);
export const FOLLOW_UP_DAYS = FOLLOW_UP_CADENCE[0];
// The nudge comes this many days before Follow up (and on the day, when the cell was off the day before).
export const NUDGE_DAYS_BEFORE = 1;
export const TICK_MS = 60 * 60_000;
export const HISTORY_CHARS = 900;
const HISTORY_ENTRIES = 6;
export const LIST_PAGE = 100;
const DAY_MS = 86_400_000;
const PERSON_KINDS = new Set(["linkedin.connect", "linkedin.connect_note", "linkedin.message"]);
const ROW_ID = /^row_[a-f0-9]{24}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (d) => typeof d === "string" && ISO_DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const textSha = (text) => createHash("sha256").update(composerHashInput(String(text ?? ""))).digest("hex");
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

// The day an instant falls on in the customer's zone (UTC when none is known).
export function dayIn(at, timeZone = null) {
  const ms = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
    return isDay(parts) ? parts : new Date(ms).toISOString().slice(0, 10);
  } catch { return new Date(ms).toISOString().slice(0, 10); }
}

// Every person's entries from the event log, by profile link, oldest first. An entry: { at, day, kind, text?,
// receiptId?, attemptId? } with kind one of
//   drafted   a contact card was made for them (its draft is not shown: it was never sent)
//   waiting   an approval card waits for the customer's yes (not sent)
//   declined  the customer said no to a card
//   sent      a message went (the receipt says done); text is the card's, only when the receipt's hash is its hash
//   invited   an invitation went (with its note as text, when it had one; blank: true without a note)
//   unsure    the outcome is unknown (never counted as sent)
//   reply     a reply was seen on the thread (the day the thread showed)
export function personEntries(events, { timeZone = null } = {}) {
  const byPerson = new Map();
  const add = (url, entry) => {
    if (typeof url !== "string" || !url) return;
    if (!byPerson.has(url)) byPerson.set(url, []);
    byPerson.get(url).push(entry);
  };
  const cards = new Map();       // proposalId -> approval_needed
  const closed = new Map();      // proposalId -> answer
  const latest = new Map();      // attemptId -> receipt event (an unknown later settled is one entry)
  for (const event of events ?? []) {
    if (event?.type === "contact_found" && event.contact?.profileUrl) {
      const c = event.contact;
      add(c.profileUrl, { at: event.at, day: dayIn(event.at, timeZone), kind: "drafted" });
      if (c.lastMessage?.from === "contact" && isDay(c.lastMessage.at)) add(c.profileUrl, { at: event.at, day: c.lastMessage.at, kind: "reply" });
    } else if (event?.type === "approval_needed" && PERSON_KINDS.has(event.kind) && typeof event.target === "string") {
      cards.set(event.proposalId, event);
    } else if (event?.type === "approval_closed" && typeof event.proposalId === "string") {
      closed.set(event.proposalId, event.answer);
    } else if (event?.type === "receipt" && PERSON_KINDS.has(event.receipt?.kind) && typeof event.receipt.target === "string") {
      latest.set(event.receipt.attemptId ?? event.receipt.id, event);
    }
  }
  const settled = new Set();
  for (const event of latest.values()) {
    const r = event.receipt;
    settled.add(r.proposalId);
    const card = cards.get(r.proposalId);
    const base = { at: r.at ?? event.at, day: dayIn(r.at ?? event.at, timeZone), receiptId: r.id, attemptId: r.attemptId };
    // The text is the approved card's, only when the receipt hashed that same text (or the card's text was the send's).
    const text = typeof card?.text === "string" && card.target === r.target && (!r.textSha256 || r.textSha256 === textSha(card.text)) ? card.text : null;
    if (r.state === "done") {
      if (r.kind === "linkedin.message") add(r.target, { ...base, kind: "sent", ...(text ? { text } : {}) });
      else add(r.target, { ...base, kind: "invited", ...(r.kind === "linkedin.connect" ? { blank: true } : {}), ...(r.kind === "linkedin.connect_note" && text ? { text } : {}) });
    } else if (r.state === "unknown") add(r.target, { ...base, kind: "unsure" });
  }
  for (const [proposalId, card] of cards) {
    if (settled.has(proposalId)) continue;
    const answer = closed.get(proposalId);
    if (answer === "rejected") add(card.target, { at: card.at, day: dayIn(card.at, timeZone), kind: "declined" });
    else if (answer === undefined && Date.parse(card.expiresAt) > Date.now()) add(card.target, { at: card.at, day: dayIn(card.at, timeZone), kind: "waiting" });
  }
  for (const list of byPerson.values()) list.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return byPerson;
}

// Where a person's threads stand: the last ask (a send or an invitation), the last reply, and whether the ask waits.
// Ordered by time, not day (Codex review 1: a reply and a later send on one day). The row's own last message (an
// import's, a card's) counts too, when it is a real day, read on the safe side: a reply at the day's start, an ask at
// its end, so a same-day tie keeps the ask waiting (no new ask). Follow up is the row's own day only: Tallis sets it at
// each send, and a day the customer cleared stays cleared (Codex review 3). opened: the row's kept thread day (below).
export function threadState(entries, cells = {}, { opened: openedDay = null } = {}) {
  let ask = null;
  let reply = null;
  for (const e of entries ?? []) {
    if (e.kind === "sent" || e.kind === "invited") ask = e;
    if (e.kind === "reply") reply = e;
  }
  if (isDay(cells.c_last_date)) {
    const start = `${cells.c_last_date}T00:00:00.000Z`;
    const end = `${cells.c_last_date}T23:59:59.999Z`;
    if (cells.c_last_from === "them" && (!reply || start > reply.at)) reply = { at: start, day: cells.c_last_date };
    if (cells.c_last_from === "you" && (!ask || (end > ask.at && cells.c_last_date > ask.day))) ask = { at: end, day: cells.c_last_date };
  }
  const waiting = ask !== null && (reply === null || reply.at < ask.at);
  const yourTurn = reply !== null && (ask === null || reply.at > ask.at);
  const followUp = waiting && isDay(cells.c_follow_up) ? cells.c_follow_up : null;
  // The cadence: the asks since the last reply (or the row's own unanswered ask, for an imported row).
  const since = waiting ? (entries ?? []).filter((e) => (e.kind === "sent" || e.kind === "invited") && (!reply || e.at > reply.at)) : [];
  const logged = since.filter((e) => !e.blank);
  // The row's own unanswered message from before Tallis's first logged one (an import, a thread a card read) opens the
  // thread too; once a send moves the row's last date, People keeps that day as the row's thread day (Codex review,
  // outreach-cadence: else the first logged follow-up restarted the count and a fifth one was due).
  const first = since[0]?.day ?? null;
  const rowAsk = cells.c_last_from === "you" && isDay(cells.c_last_date) ? cells.c_last_date : null;
  const anchor = waiting ? [openedDay, rowAsk].filter((d) => isDay(d) && (!reply || `${d}T23:59:59.999Z` > reply.at) && (!first || d < first)).sort()[0] ?? null : null;
  const messages = anchor ? [{ day: anchor }, ...logged] : logged;
  const invitedOnly = since.length > 0 && messages.length === 0;
  const opened = messages[0] ?? since[0] ?? (waiting ? ask : null);
  const followUpsSent = Math.max(0, messages.length - 1);
  const step = invitedOnly ? 0 : followUpsSent;
  const nextDue = waiting && opened && step < FOLLOW_UP_CADENCE.length ? addDays(opened.day, FOLLOW_UP_CADENCE[step]) : null;
  const followUpsDone = waiting && !invitedOnly && followUpsSent >= FOLLOW_UP_CADENCE.length;
  return { lastAsk: ask?.day ?? null, lastReply: reply?.day ?? null, waiting, yourTurn, followUp, followUpsSent, followUpsDone, invitedOnly, nextDue, anchor };
}

// Where the cadence stands, in a few words (History, export): what is due next, or that the follow-ups are done.
export function cadenceWords(state) {
  if (!state.waiting) return "";
  if (state.followUpsDone) return `${FOLLOW_UP_CADENCE.length} follow-ups sent, no reply: no more follow-ups`;
  if (!state.followUp) return "";
  if (state.invitedOnly) return `once they accept, a short message is due ${state.followUp}`;
  return `follow-up ${Math.min(state.followUpsSent + 1, FOLLOW_UP_CADENCE.length)} of ${FOLLOW_UP_CADENCE.length} due ${state.followUp}`;
}

const WORDS = {
  drafted: "Draft made (not sent)", waiting: "Card waiting for your yes (not sent)", declined: "You said no to a draft",
  sent: "You sent a message", invited: "You sent an invitation", unsure: "Not sure it was sent", reply: "They replied",
};
export const entryLine = (e) => WORDS[e.kind] ?? e.kind;

// The person's History as the agent reads it in Contacts: the latest entries, then where the thread stands.
export function historyText(entries, state) {
  const shown = (entries ?? []).filter((e) => e.kind !== "drafted" || !(entries ?? []).some((x) => x.kind === "sent" && x.day >= e.day)).slice(-HISTORY_ENTRIES);
  const parts = shown.map((e) => `${e.day} ${entryLine(e).toLowerCase()}${e.text ? `: "${squash(e.text).slice(0, 200)}"` : ""}`);
  const cadence = cadenceWords(state);
  if (state.waiting) parts.push(`${state.invitedOnly ? "invitation waiting since" : "waiting for their reply since"} ${state.lastAsk}${cadence ? `; ${cadence}` : ""}`);
  else if (state.yourTurn) parts.push(`they answered on ${state.lastReply}; your turn`);
  const text = parts.join(" | ");
  return Array.from(text).length > HISTORY_CHARS ? `…${Array.from(text).slice(-(HISTORY_CHARS - 1)).join("")}` : text;
}

const csvField = (v) => {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const fileStem = (name) => String(name ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "person";

export class People {
  // store: the cell's TableStore. eventLog: bound later (bind). now: ms. timeZone: the customer's zone, for days.
  constructor({ store, now = () => Date.now(), timeZone = null, tickMs = TICK_MS } = {}) {
    this.store = store;
    this.now = now;
    this.timeZone = timeZone;
    this.tickMs = tickMs;
    this.eventLog = null;
    this.timer = null;
    this.unsubscribe = null;
  }

  // --- The setting and the offer --------------------------------------------------------------------------------------

  meta(k) { return this.store.db.prepare("SELECT v FROM meta WHERE k = ?").get(k)?.v ?? null; }
  setMeta(k, v) { this.store.db.prepare("INSERT INTO meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v); }
  // true, false, or null (not asked yet).
  tracking() { const v = this.meta("people_tracking"); return v === "on" ? true : v === "off" ? false : null; }

  // Settings, or the offer's Yes / Not now. Turning it on reads the past once (sends and replies already in the log).
  setTracking(on, { from = "settings" } = {}) {
    const was = this.tracking();
    this.setMeta("people_tracking", on ? "on" : "off");
    const offer = this.openOffer();
    if (offer) this.eventLog?.append({ type: "people_offer_closed", runId: offer.runId, answer: on ? "yes" : "not_now", ...(from === "settings" ? { from } : {}) });
    if (on && was !== true) { try { this.catchUp(); } catch { /* the setting stands; the next send fills the row */ } }
    if (on) this.arm(); else this.disarm();
    return { on };
  }

  openOffer() {
    const events = this.eventLog?.after(0) ?? [];
    const offer = events.findLast((e) => e.type === "people_offer");
    return offer && !events.some((e) => e.type === "people_offer_closed" && e.runId === offer.runId) ? offer : null;
  }

  // A run touched a person: a contact card, an approval card or a receipt for a person's profile.
  touchedPerson(runId) {
    const events = this.eventLog?.after(0) ?? [];
    const jobId = events.find((e) => e.type === "run_started" && e.runId === runId)?.jobId;
    return events.some((e) => (e.type === "contact_found" && e.contact?.runId === runId)
      || (e.type === "approval_needed" && e.runId === runId && PERSON_KINDS.has(e.kind))
      || (e.type === "receipt" && jobId && e.receipt?.jobId === jobId && PERSON_KINDS.has(e.receipt?.kind)));
  }

  // --- The event log --------------------------------------------------------------------------------------------------

  bind(eventLog) {
    this.eventLog = eventLog;
    this.unsubscribe = eventLog.subscribe((event) => { try { this.observe(event); } catch { /* tracking never breaks the chat */ } });
    if (this.tracking() === true) this.arm();
  }

  close() { this.unsubscribe?.(); this.disarm(); }

  observe(event) {
    // The offer: once, under the answer of the first job that touched a person, while the customer has not answered.
    if (event.type === "run_ended" && this.tracking() === null && event.state !== "stopped") {
      const events = this.eventLog.after(0);
      if (!events.some((e) => e.type === "people_offer") && this.touchedPerson(event.runId)) {
        this.eventLog.append({ type: "people_offer", runId: event.runId, ...(event.agentId ? { agentId: event.agentId } : {}), ...(event.chatId ? { chatId: event.chatId } : {}) });
      }
      return;
    }
    if (this.tracking() !== true) return;
    this.apply(event);
  }

  // Each send and reply reaches the table once (Codex review 2: off then on again never replays an old send over the
  // customer's own Follow up): the last event seq applied is kept in tables.db's meta.
  apply(event) {
    if (event.type !== "receipt" && event.type !== "contact_found") return;
    const done = Number(this.meta("people_seq") ?? 0);
    if (Number.isSafeInteger(event.seq) && event.seq <= done) return;
    if (event.type === "receipt") this.fromReceipt(event);
    else this.fromCard(event);
    if (Number.isSafeInteger(event.seq)) this.setMeta("people_seq", String(event.seq));
  }

  // The cell reads the broker's stored plan before publishing the receipt. Keep only its
  // exact name, privately, so later tracking opt-in and restart need no approval-card event.
  rememberReceiptPlan(event, plan) {
    const r = event?.receipt;
    if (!verifiedSendEvent(event) || !['linkedin.connect', 'linkedin.connect_note'].includes(r.kind)
      || !r.plan?.planId || !r.plan.lineId || plan?.planId !== r.plan.planId || plan.jobId !== r.jobId
      || plan.state !== 'approved' || !plan.kept?.includes(r.plan.lineId)
      || plan.used?.[r.plan.lineId] !== r.proposalId || !Array.isArray(plan.lines)) return;
    const lines = plan.lines.filter(line => line.lineId === r.plan.lineId);
    const line = lines.length === 1 ? lines[0] : null;
    if (!line || line.canonicalTarget !== r.target || line.kind !== r.kind
      || typeof line.name !== 'string' || !line.name.trim()) return;
    this.setMeta(receiptNameKey(r), line.name);
  }

  // A send done to a person: their row (added or brought up to date) and Follow up on the cadence's next day (cleared
  // after the last follow-up). Dates and direction only; the name is the one the page showed on the approval card.
  fromReceipt(event) {
    const r = event.receipt;
    if (!verifiedSendEvent(event) || !PERSON_KINDS.has(r.kind) || typeof r.target !== "string") return;
    const card = this.eventLog.after(0).findLast((e) => e.type === "approval_needed" && e.proposalId === r.proposalId);
    const day = dayIn(r.at ?? event.at, this.timeZone);
    let site = null;
    try { site = new URL(r.target).host; } catch { return; }
    const row = this.contactRow(r.target);
    if (!row) {
      const name = squash(card?.targetName) || this.meta(receiptNameKey(r)) || site;
      this.store.upsertContacts([{ person: name, site, profileUrl: r.target, lastMessageDate: day, lastFrom: "customer" }], { source: "contact", stage: "Contacted" });
      const added = this.contactRow(r.target);
      if (added) this.updateCells(added, { c_follow_up: this.stateUpTo(event, r.target, null).nextDue });
      return;
    }
    const state = this.stateUpTo(event, r.target, row);
    if (state.anchor) this.setMeta(`people_open:${row.rowId}`, state.anchor);
    const next = { c_last_date: day, c_last_from: "you", c_follow_up: state.nextDue };
    // A newer day the row already holds (a reply after this send) stays; a stage past Contacted stays.
    if (isDay(row.cells.c_last_date) && row.cells.c_last_date > day) { delete next.c_last_date; delete next.c_last_from; }
    if (!row.cells.c_stage || row.cells.c_stage === "New") next.c_stage = "Contacted";
    this.updateCells(row, next);
  }

  // Where the thread stands right after this send, from the log up to it (catching up never counts a later send early)
  // and the row as it was before the send.
  stateUpTo(event, target, row) {
    const upTo = Number.isSafeInteger(event.seq) ? this.eventLog.after(0).filter((e) => !Number.isSafeInteger(e.seq) || e.seq <= event.seq) : this.eventLog.after(0);
    return this.stateOf(row, personEntries(upTo, { timeZone: this.timeZone }).get(target) ?? []);
  }

  // A row's thread, with the thread day kept for it (people_open:<rowId> in tables.db's meta).
  stateOf(row, list) {
    return threadState(list, row?.cells ?? {}, { opened: row ? this.meta(`people_open:${row.rowId}`) : null });
  }

  // A contact card that read a reply on the thread: the row's last message is theirs, and Contacted becomes Replied.
  fromCard(event) {
    const c = event.contact;
    if (c?.lastMessage?.from !== "contact" || !isDay(c.lastMessage.at)) return;
    const row = this.contactRow(c.profileUrl);
    if (!row) return;
    const next = {};
    if (!isDay(row.cells.c_last_date) || row.cells.c_last_date <= c.lastMessage.at) Object.assign(next, { c_last_date: c.lastMessage.at, c_last_from: "them" });
    if (row.cells.c_stage === "New" || row.cells.c_stage === "Contacted" || !row.cells.c_stage) next.c_stage = "Replied";
    if (Object.keys(next).length) this.updateCells(row, next);
  }

  // Turning it on: every send and reply in the log not applied yet, in order.
  catchUp() {
    for (const event of this.eventLog?.after(0) ?? []) this.apply(event);
  }

  updateCells(row, cells) {
    const fresh = this.store.db.prepare("SELECT revision FROM row WHERE id = ?").get(row.rowId);
    if (!fresh) return;
    this.store.updateRow(this.store.contactsId(), row.rowId, cells, { revision: fresh.revision, source: row.source });
  }

  // --- Reads ----------------------------------------------------------------------------------------------------------

  contactRows() {
    return this.store.db.prepare("SELECT * FROM row WHERE tableId = ? ORDER BY updated DESC, id").all(this.store.contactsId()).map((r) => this.store.rowView(r));
  }
  contactRow(profileUrl) { return this.contactRows().find((r) => r.cells.c_profile === profileUrl) ?? null; }
  row(rowId) {
    if (typeof rowId !== "string" || !ROW_ID.test(rowId)) throw failure(404, "There is no such person.");
    const r = this.store.db.prepare("SELECT * FROM row WHERE id = ? AND tableId = ?").get(rowId, this.store.contactsId());
    if (!r) throw failure(404, "There is no such person.");
    return this.store.rowView(r);
  }

  entries() { return personEntries(this.eventLog?.after(0) ?? [], { timeZone: this.timeZone }); }

  // GET /tables/contacts/people/:rowId: the person, their timeline (newest first) and where the thread stands.
  timeline(rowId, entries = this.entries()) {
    const row = this.row(rowId);
    const list = entries.get(row.cells.c_profile) ?? [];
    const state = this.stateOf(row, list);
    return {
      rowId: row.rowId, revision: row.revision, person: row.cells.c_person ?? "", profileUrl: row.cells.c_profile ?? null, site: row.cells.c_site ?? null,
      stage: row.cells.c_stage ?? null, notes: row.cells.c_notes ?? null,
      entries: list.map((e) => ({ day: e.day, kind: e.kind, ...(e.text ? { text: e.text } : {}), ...(e.receiptId ? { receiptId: e.receiptId } : {}) })).reverse(),
      waiting: state.waiting, waitingSince: state.waiting ? state.lastAsk : null, invitedOnly: state.waiting && state.invitedOnly, yourTurn: state.yourTurn, lastReply: state.lastReply, followUp: state.followUp,
      followUpsSent: state.followUpsSent, followUpsDone: state.followUpsDone,
    };
  }

  // GET /tables/contacts/people (lane people-entry): the People list, one line per person. Who needs the customer
  // comes first (they answered: your turn; a follow-up due today or before), then everyone by latest change. q finds
  // people whose cells hold all the words. A page of `limit`, after the row id `after`. Dates and direction only.
  list({ q = "", after = null, limit = LIST_PAGE } = {}) {
    const today = dayIn(this.now(), this.timeZone);
    const words = squash(q).toLowerCase().split(" ").filter(Boolean).slice(0, 8);
    const entries = this.entries();
    const rows = this.contactRows().filter((r) => !words.length || words.every((w) => Object.values(r.cells).filter((v) => v !== null).join(" ").toLowerCase().includes(w)));
    const all = rows.map((row, i) => {
      const state = this.stateOf(row, entries.get(row.cells.c_profile) ?? []);
      const due = state.waiting && state.followUp !== null && state.followUp <= today && row.cells.c_stage !== "Not now";
      return { i, rank: state.yourTurn ? 0 : due ? 1 : 2, person: {
        rowId: row.rowId, person: row.cells.c_person ?? "", site: row.cells.c_site ?? null, stage: row.cells.c_stage ?? null,
        lastDate: isDay(row.cells.c_last_date) ? row.cells.c_last_date : null, waiting: state.waiting, waitingSince: state.waiting ? state.lastAsk : null,
        invitedOnly: state.waiting && state.invitedOnly,
        yourTurn: state.yourTurn, lastReply: state.lastReply, followUp: state.followUp, due,
      } };
    }).sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.person);
    const max = Math.max(1, Math.min(LIST_PAGE, Number(limit) || LIST_PAGE));
    const start = after ? all.findIndex((p) => p.rowId === after) + 1 : 0;
    const page = all.slice(start, start + max);
    return { people: page, total: all.length, next: start + max < all.length ? page[page.length - 1].rowId : null };
  }

  // The ledger rule on an approval card: the day of the unanswered ask to this person, or null.
  waitingSince(target, kind) {
    if (this.tracking() !== true || !PERSON_KINDS.has(kind) || typeof target !== "string") return null;
    const row = this.contactRow(target);
    const state = this.stateOf(row, this.entries().get(target) ?? []);
    return state.waiting ? state.lastAsk : null;
  }

  // The History of each row, for the agent's read of Contacts (only while tracking is on).
  histories(rows) {
    if (this.tracking() !== true) return null;
    const entries = this.entries();
    return new Map(rows.map((r) => [r.rowId, historyText(entries.get(r.cells.c_profile) ?? [], this.stateOf(r, entries.get(r.cells.c_profile) ?? []))]));
  }

  // --- The nudge ------------------------------------------------------------------------------------------------------

  arm() {
    if (this.timer || !this.eventLog) return;
    this.timer = setInterval(() => { try { this.nudge(); } catch { /* the next tick tries again */ } }, this.tickMs);
    this.timer.unref?.();
    try { this.nudge(); } catch { /* as above */ }
  }
  disarm() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  // One people_nudge per person and due day, from the day before it is due (or on the day, or after it, when the cell
  // slept): the row id and the day, never a name (table text stays out of events).
  nudge() {
    if (this.tracking() !== true || !this.eventLog) return 0;
    const today = dayIn(this.now(), this.timeZone);
    const said = new Set(this.eventLog.after(0).filter((e) => e.type === "people_nudge").map((e) => `${e.rowId}|${e.due}`));
    const entries = this.entries();
    let n = 0;
    for (const row of this.contactRows()) {
      const state = this.stateOf(row, entries.get(row.cells.c_profile) ?? []);
      if (!state.waiting || !state.followUp || row.cells.c_stage === "Not now") continue;
      if (addDays(state.followUp, -NUDGE_DAYS_BEFORE) > today || said.has(`${row.rowId}|${state.followUp}`)) continue;
      this.eventLog.append({ type: "people_nudge", rowId: row.rowId, due: state.followUp, when: state.followUp > today ? "soon" : "due" });
      n += 1;
    }
    return n;
  }

  // --- Export ---------------------------------------------------------------------------------------------------------

  markdown(rowId, entries = this.entries()) {
    const t = this.timeline(rowId, entries);
    const lines = [`# ${t.person || "Person"}`, ""];
    if (t.profileUrl) lines.push(`Profile: ${t.profileUrl}`);
    if (t.stage) lines.push(`Stage: ${t.stage}`);
    if (t.waiting) lines.push(`Waiting for their reply since ${t.waitingSince}.${t.followUpsDone ? ` ${FOLLOW_UP_CADENCE.length} follow-ups sent: no more.` : t.followUp ? ` Follow up: ${t.followUp}.` : ""}`);
    else if (t.yourTurn) lines.push(`They answered on ${t.lastReply}. Your turn.`);
    if (t.notes) lines.push("", "## Notes", "", t.notes);
    lines.push("", "## Timeline", "");
    if (!t.entries.length) lines.push("Nothing yet.");
    for (const e of [...t.entries].reverse()) {
      lines.push(`- ${e.day}: ${entryLine(e)}${e.receiptId ? ` (receipt ${e.receiptId})` : ""}`);
      if (e.text) lines.push(...String(e.text).split("\n").map((l) => `  > ${l}`));
    }
    return { name: `${fileStem(t.person)}.md`, text: `${lines.join("\n")}\n` };
  }

  csv(rowId, entries = this.entries()) {
    const t = this.timeline(rowId, entries);
    const out = [["Person", "Profile link", "Day", "What", "Text", "Receipt"].join(",")];
    for (const e of [...t.entries].reverse()) out.push([t.person, t.profileUrl, e.day, entryLine(e), e.text ?? "", e.receiptId ?? ""].map(csvField).join(","));
    return { name: `${fileStem(t.person)}.csv`, text: `﻿${out.join("\r\n")}\r\n` };
  }

  // All people in one zip: a Markdown and a CSV per person, and people.csv (the Contacts table as it is).
  zip() {
    const entries = this.entries();
    const files = {};
    const used = new Set();
    for (const row of this.contactRows()) {
      const md = this.markdown(row.rowId, entries);
      let stem = md.name.slice(0, -3);
      for (let n = 2; used.has(stem.toLowerCase()); n++) stem = `${md.name.slice(0, -3)}-${n}`;
      used.add(stem.toLowerCase());
      files[`people/${stem}.md`] = strToU8(md.text);
      files[`people/${stem}.csv`] = strToU8(this.csv(row.rowId, entries).text);
    }
    files["people.csv"] = strToU8(this.store.exportCsv(this.store.contactsId()).csv);
    return Buffer.from(zipSync(files, { level: 6, mtime: new Date(this.now()) }));
  }
}
