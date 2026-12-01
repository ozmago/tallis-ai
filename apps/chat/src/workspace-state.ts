import { nativeRows } from "./runtime-capabilities.ts";
import type { ProofView, TableProposal, RuntimeTurnEnd } from "@tallis/contracts";
import type { AccountChangeCard, HandOff, AccountChangeProof, AccountChangeState, AppCallCard, AppCallState, OfferService, ChatEvent, ChatRow, CheckBackView, ContactCard, Destination, EndReport, FileRef, HeldChat, LoadState, QueueNote, RecheckView, RoutineTrigger, RunEndView, SiteStopState, StopState, Weekday } from "./types";
import { locale, t } from "./i18n.ts";

// Native completion is separate from audited run_ended; invalid metadata is never terminal.
export function runtimeTurnOf(event: unknown): RuntimeTurnEnd | null {
  const e = event as { type?: unknown; runId?: unknown; runtimeTurn?: Partial<RuntimeTurnEnd> } | null;
  const turn = e?.runtimeTurn;
  if (e?.type !== "agent_message" || !turn || turn.runtime !== "openclaw" || turn.assurance !== "runtime-reported"
    || typeof turn.runId !== "string" || !turn.runId || turn.runId !== e.runId || typeof turn.jobId !== "string" || !turn.jobId
    || !["completed", "stopped", "failed"].includes(String(turn.state))
    || typeof turn.startedAt !== "string" || !Number.isFinite(Date.parse(turn.startedAt))
    || typeof turn.endedAt !== "string" || !Number.isFinite(Date.parse(turn.endedAt))) return null;
  return turn as RuntimeTurnEnd;
}

// The run's end reason on a run_ended event (run-end-reasons lane; older cells send none). Only known actions pass.
const END_ACTIONS = new Set(["try_again", "wait_until", "go_on", "sign_in", "contact_founder", "upgrade", "none"]);
export function runEndOf(event: unknown): RunEndView | null {
  const end = (event as { end?: unknown })?.end as Record<string, unknown> | undefined;
  if (!end || typeof end !== "object" || typeof end.code !== "string" || typeof end.label !== "string" || typeof end.action !== "string" || !END_ACTIONS.has(end.action)) return null;
  const resetsAt = typeof end.resetsAt === "string" && Number.isFinite(Date.parse(end.resetsAt)) ? end.resetsAt : null;
  // small-ui-2 (D19): only a site name gets the tap, as on the report's site line (a number would open another host).
  const site = typeof end.site === "string" && SITE_NAME.test(end.site) ? end.site.toLowerCase() : null;
  return { code: end.code.slice(0, 40), label: end.label.slice(0, 40), action: end.action, resetsAt, ...(site ? { site } : {}) };
}
const SITE_NAME = /^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/i;

// files lane: file refs on a customer_message or a file_made (proposed additive for 7b), when well formed.
const FILE_ID = /^file_[a-f0-9]{24}$/;
export function fileRefOf(value: unknown): FileRef | null {
  const f = value as Partial<FileRef> | null;
  if (!f || typeof f.fileId !== "string" || !FILE_ID.test(f.fileId) || typeof f.name !== "string" || f.name.length > 512
    || typeof f.contentType !== "string" || f.contentType.length > 200 || typeof f.bytes !== "number" || !Number.isSafeInteger(f.bytes) || f.bytes < 0) return null;
  return { fileId: f.fileId, name: f.name, contentType: f.contentType, bytes: f.bytes };
}
export const fileRefsOf = (value: unknown): FileRef[] => (Array.isArray(value) ? value.slice(0, 10).map(fileRefOf).filter((f): f is FileRef => f !== null) : []);

// file_made (a file Tallis made) and file_added (files-2: a file kept from a download or an email), when well formed.
type FileMadeEvent = { type: "file_made"; runId: string | null; file: FileRef; source: "made" | "downloaded" | "email"; origin: string | null };
export function fileMadeEvent(event: unknown): FileMadeEvent | null {
  const e = event as { type?: unknown; runId?: unknown; file?: unknown; source?: unknown; origin?: unknown };
  if (e?.type !== "file_made" && e?.type !== "file_added") return null;
  const source = e.type === "file_made" ? "made" : e.source === "downloaded" || e.source === "email" ? e.source : null;
  const file = fileRefOf(e.file);
  if (!file || !source) return null;
  const origin = typeof e.origin === "string" && e.origin.length <= 260 ? e.origin : null;
  return { type: "file_made", runId: typeof e.runId === "string" && e.runId ? e.runId : null, file, source, origin };
}

// The queue field of an agent_message, when it is well formed (parallel-jobs lane).
export function queueNote(event: unknown): QueueNote | null {
  const queue = (event as { queue?: unknown })?.queue as Partial<QueueNote> | undefined;
  if (!queue || typeof queue.jobId !== "string" || !queue.jobId || (queue.state !== "queued" && queue.state !== "cancelled")) return null;
  const ahead = typeof queue.ahead === "number" && Number.isFinite(queue.ahead) && queue.ahead >= 0 ? Math.floor(queue.ahead) : 0;
  const site = typeof queue.site === "string" && queue.site ? queue.site : undefined;
  const holder = typeof queue.holder === "string" && /^a[1-9][0-9]{0,2}$/.test(queue.holder) ? queue.holder : undefined;
  // input-bridge (NB5): the run of a sign-in that waits on the live screen and holds the browser.
  const signIn = typeof queue.signIn === "string" && /^[\w-]{1,80}$/.test(queue.signIn) ? queue.signIn : undefined;
  // live-tab-q: the task holding the browser for its sign-in (well-formed ids only).
  const held = queue.heldChat as Partial<HeldChat> | undefined;
  const heldChat = typeof held?.agentId === "string" && /^a[1-9][0-9]{0,2}$/.test(held.agentId) && typeof held.chatId === "string" && /^c[0-9]{1,6}$/.test(held.chatId)
    ? { agentId: held.agentId, chatId: held.chatId } : undefined;
  return { jobId: queue.jobId, state: queue.state, ahead, ...(site ? { site } : {}), ...(holder ? { holder } : {}), ...(signIn ? { signIn } : {}), ...(heldChat ? { heldChat } : {}) };
}

// The site-guard events (proposed for 7b, not in the contract's union yet), when well formed.
type SiteEvent = { type: "site_stopped"; site: string; reason: string; until: string } | { type: "site_stop_cleared"; site: string };
export function siteEvent(event: unknown): SiteEvent | null {
  const e = event as { type?: unknown; site?: unknown; reason?: unknown; until?: unknown };
  if (typeof e?.site !== "string" || !e.site) return null;
  if (e.type === "site_stopped" && typeof e.reason === "string" && typeof e.until === "string") return { type: "site_stopped", site: e.site, reason: e.reason, until: e.until };
  if (e.type === "site_stop_cleared") return { type: "site_stop_cleared", site: e.site };
  return null;
}

// The connections-lane events (proposed additive, not in the contract's union yet), when well formed.
// google-connect: "account", the calendar and files; mcp-client: "app:<id>", an app with its name from the cell.
type OfferEvent = { type: "connection_offer"; service: OfferService; name?: string; runId: string | null }
  | { type: "connection_offer_closed"; service: OfferService; answer: "not_now" | "connected" };
const APP_SERVICE = /^app:[a-z0-9][a-z0-9-]{0,47}$/;
export function offerEvent(event: unknown): OfferEvent | null {
  const e = event as { type?: unknown; service?: unknown; runId?: unknown; answer?: unknown; name?: unknown };
  if (e?.service !== "wordpress" && e?.service !== "woocommerce" && e?.service !== "account" && !(typeof e?.service === "string" && APP_SERVICE.test(e.service))) return null;
  const service = e.service as OfferService;
  if (e.type === "connection_offer") {
    const name = typeof e.name === "string" && e.name.trim() ? e.name.trim().slice(0, 60) : undefined;
    if (service.startsWith("app:") && !name) return null;
    return { type: "connection_offer", service, ...(name ? { name } : {}), runId: typeof e.runId === "string" && e.runId ? e.runId : null };
  }
  if (e.type === "connection_offer_closed" && (e.answer === "not_now" || e.answer === "connected")) return { type: "connection_offer_closed", service, answer: e.answer };
  return null;
}

// send-once: the fields and events the cell adds for one approval and "Not sent" (ChatEvent, additive 2026-10-10),
// read through this narrow shape. Well formed or nothing.
// Lane recheck: the cell's { type: "recheck", attemptId, state, line, dueAt?, why? } (cell/server/recheck.mjs), checked.
export function recheckEvent(event: unknown): { attemptId: string; view: RecheckView } | null {
  const e = event as { type?: unknown; attemptId?: unknown; state?: unknown; line?: unknown; dueAt?: unknown; why?: unknown };
  if (e?.type !== "recheck" || typeof e.attemptId !== "string" || !e.attemptId || e.attemptId.length > 200) return null;
  if (e.state !== "waiting" && e.state !== "settled" && e.state !== "customer") return null;
  if (typeof e.line !== "string" || !e.line.trim()) return null;
  return { attemptId: e.attemptId, view: { state: e.state, line: e.line.slice(0, 400),
    dueAt: typeof e.dueAt === "string" && !Number.isNaN(Date.parse(e.dueAt)) ? e.dueAt : null, why: typeof e.why === "string" ? e.why.slice(0, 300) : null } };
}

// proof lane (7t): a receipt event's proof, when well formed. The address is shown only as an http(s) link; the
// picture is fetched by its id through the customer's session.
export function proofEvent(event: unknown): ProofView | null {
  const p = (event as { type?: unknown; proof?: any })?.type === "receipt" ? (event as { proof?: any }).proof : null;
  if (!p || typeof p !== "object" || typeof p.proofId !== "string" || !/^prf_[A-Za-z0-9]{1,64}$/.test(p.proofId) || typeof p.attemptId !== "string") return null;
  let url: string | undefined;
  if (typeof p.url === "string") { try { const u = new URL(p.url); if (u.protocol === "https:" || u.protocol === "http:") url = u.href.split("#")[0]; } catch { url = undefined; } }
  const dims = p.image && Number.isFinite(p.image.width) && Number.isFinite(p.image.height) && p.image.width > 0 && p.image.height > 0
    ? { width: Math.min(720, Math.round(p.image.width)), height: Math.min(360, Math.round(p.image.height)) } : undefined;
  if (!url && !dims) return null;
  return { proofId: p.proofId, attemptId: p.attemptId.slice(0, 200), ...(url ? { url } : {}), ...(dims ? { image: dims } : {}), capturedAt: typeof p.capturedAt === "string" ? p.capturedAt : "" };
}

export function sendOnceEvent(event: unknown): { notSent: string | null; approvalBy: { proposalId: string; used: boolean } | null } {
  const e = event as { type?: unknown; notSent?: { why?: unknown }; proposalId?: unknown };
  const notSent = e?.type === "receipt" && typeof e.notSent?.why === "string" && e.notSent.why.trim() ? e.notSent.why.slice(0, 300) : null;
  const approvalBy = (e?.type === "contact_approval_used" || e?.type === "contact_approval_failed") && typeof e.proposalId === "string"
    ? { proposalId: e.proposalId, used: e.type === "contact_approval_used" } : null;
  return { notSent, approvalBy };
}

// drive-it slice 3: a contact card's events, when well formed (fields are shown as text only, never as markup).
type ContactEvent = { type: "contact_found"; contact: ContactCard } | { type: "contact_closed"; contactId: string; answer: "used" | "dismissed"; jobId: string | null; how: "send" | "auto" | null };
const CONTACT_ID = /^contact_[a-f0-9]{24}$/;
export function contactEvent(event: unknown): ContactEvent | null {
  const e = event as { type?: unknown; contact?: any; contactId?: unknown; answer?: unknown; jobId?: unknown };
  if (e?.type === "contact_closed" && typeof e.contactId === "string" && CONTACT_ID.test(e.contactId) && (e.answer === "used" || e.answer === "dismissed")) {
    const how = (e as { approved?: unknown }).approved === true ? "send" : (e as { auto?: unknown }).auto === true ? "auto" : null;
    return { type: "contact_closed", contactId: e.contactId, answer: e.answer, jobId: typeof e.jobId === "string" ? e.jobId : null, how };
  }
  const c = e?.type === "contact_found" ? e.contact : null;
  if (!c || typeof c.contactId !== "string" || !CONTACT_ID.test(c.contactId) || typeof c.runId !== "string" || typeof c.name !== "string"
    || typeof c.profileUrl !== "string" || !/^https:\/\//.test(c.profileUrl) || typeof c.draft !== "string") return null;
  const last = c.lastMessage && typeof c.lastMessage.date === "string" && (c.lastMessage.from === "customer" || c.lastMessage.from === "contact")
    ? { lastMessage: { date: c.lastMessage.date.slice(0, 40), from: c.lastMessage.from,
      ...(typeof c.lastMessage.at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.lastMessage.at) ? { at: c.lastMessage.at } : {}) } } : {};
  return { type: "contact_found", contact: { contactId: c.contactId, runId: c.runId, name: c.name.slice(0, 100), profileUrl: c.profileUrl, draft: c.draft.slice(0, 1000), ...last } };
}

// privacy-guard (decision 76): the one tap question before a protected value leaves, when well formed (words and site
// are shown as text only).
type PrivateAskEvent = { type: "private_ask"; authority?: boolean; askId: string; runId: string; words: string; site: string | null; at?: string } | { type: "private_ask_closed"; askId: string; answer: "yes" | "leave_out" | "expired" };
const PRIVATE_ASK_ID = /^pask_[a-z0-9]{6,40}$/;
export function privateAskEvent(event: unknown): PrivateAskEvent | null {
  const e = event as { type?: unknown; askId?: unknown; runId?: unknown; words?: unknown; site?: unknown; answer?: unknown; at?: unknown; authorityQuestionId?: unknown };
  if (typeof e?.askId !== "string" || !PRIVATE_ASK_ID.test(e.askId)) return null;
  if (e.type === "private_ask_closed") return e.answer === "yes" || e.answer === "leave_out" || e.answer === "expired" ? { type: e.type, askId: e.askId, answer: e.answer } : null;
  if (e.type !== "private_ask" || typeof e.runId !== "string" || typeof e.words !== "string" || !e.words.trim()) return null;
  if (e.site !== null && (typeof e.site !== "string" || !e.site)) return null;
  return { type: "private_ask", ...(typeof e.authorityQuestionId === "string" && /^authority_[a-f0-9]{64}$/.test(e.authorityQuestionId) ? { authority: true } : {}), askId: e.askId, runId: e.runId, words: e.words.slice(0, 120), site: e.site === null ? null : e.site.slice(0, 253), ...(typeof e.at === "string" ? { at: e.at } : {}) };
}

// sc3 slice 1: a message the customer sends from their own app, when well formed: a known app, the message (at most
// 1000 characters, shown as text only) and an https link carrying exactly that message as its one parameter.
type HandToAppEvent = HandOff & { runId: string; mailProposalId?: string; joinCardId?: string; at?: string };
export function handToAppEvent(event: unknown): HandToAppEvent | null {
  const e = event as { type?: unknown; cardId?: unknown; runId?: unknown; app?: unknown; text?: unknown; href?: unknown; subject?: unknown; mailProposalId?: unknown; joinCardId?: unknown; rank?: unknown; at?: unknown };
  if (e?.type !== "hand_to_app" || typeof e.cardId !== "string" || !HAND_ID.test(e.cardId) || typeof e.runId !== "string" || (e.app !== "whatsapp" && e.app !== "mail")) return null;
  if (typeof e.text !== "string" || !e.text.trim() || Array.from(e.text).length > 1000 || typeof e.href !== "string") return null;
  if (e.subject !== undefined && (e.app !== "mail" || typeof e.subject !== "string" || !e.subject.trim() || Array.from(e.subject).length > 200)) return null;
  let url: URL;
  try { url = new URL(e.href); } catch { return null; }
  // The cell made and checked the link against the app's own (app-links.json); here: the app's scheme, no user, the
  // message as the one message parameter (and the subject, for an email).
  const params = [...url.searchParams.keys()];
  const fits = e.app === "whatsapp"
    ? url.protocol === "https:" && params.join() === "text" && url.searchParams.get("text") === e.text
    : url.protocol === "mailto:" && params.join() === (e.subject !== undefined ? "subject,body" : "body") && url.searchParams.get("body") === e.text && (e.subject === undefined || url.searchParams.get("subject") === e.subject);
  if (!fits || url.username || url.password || url.hash) return null;
  if (e.mailProposalId !== undefined && (typeof e.mailProposalId !== "string" || !/^chg_[0-9a-f]{24}$/.test(e.mailProposalId))) return null;
  if (e.joinCardId !== undefined && (typeof e.joinCardId !== "string" || !HAND_ID.test(e.joinCardId))) return null;
  const rank = Number.isInteger(e.rank) && (e.rank as number) >= 0 && (e.rank as number) <= 9 ? (e.rank as number) : 0;
  return { cardId: e.cardId, runId: e.runId, app: e.app, text: e.text, href: url.href, rank, ...(e.subject !== undefined ? { subject: e.subject as string } : {}),
    ...(e.mailProposalId ? { mailProposalId: e.mailProposalId as string } : {}), ...(e.joinCardId ? { joinCardId: e.joinCardId as string } : {}), ...(typeof e.at === "string" ? { at: e.at } : {}) };
}
const HAND_ID = /^hand_[a-f0-9]{16}$/;

// b29: a review-only card, when well formed: its own id, the run, 1 to 20 rows of a name and an http(s) link.
type ReviewOnlyEvent = { cardId: string; runId: string; rows: { name: string; url: string }[]; at?: string };
export function reviewOnlyEvent(event: unknown): ReviewOnlyEvent | null {
  const e = event as { type?: unknown; cardId?: unknown; runId?: unknown; rows?: unknown; at?: unknown };
  if (e?.type !== "review_only" || typeof e.cardId !== "string" || !/^review_[a-f0-9]{16}$/.test(e.cardId) || typeof e.runId !== "string" || !Array.isArray(e.rows) || !e.rows.length || e.rows.length > 20) return null;
  const rows: { name: string; url: string }[] = [];
  for (const row of e.rows as { name?: unknown; url?: unknown }[]) {
    if (typeof row?.name !== "string" || !row.name.trim() || typeof row.url !== "string" || !/^https?:\/\//.test(row.url)) return null;
    rows.push({ name: row.name.trim().slice(0, 120), url: row.url });
  }
  return { cardId: e.cardId, runId: e.runId, rows, ...(typeof e.at === "string" ? { at: e.at } : {}) };
}

// people-track's ledger rule on an approval card (an additive field the cell sets): the day, or null.
const waitingSinceOf = (event: unknown): string | null => {
  const v = (event as { waitingSince?: unknown }).waitingSince;
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
};

// people-track: the offer, its answer, and a nudge (ids and days only), checked field by field.
type PeopleEvent = { type: "people_offer"; runId: string } | { type: "people_offer_closed"; answer: "yes" | "not_now" }
  | { type: "people_nudge"; rowId: string; due: string; when: "soon" | "due" };
export function peopleEvent(event: unknown): PeopleEvent | null {
  const e = event as any;
  if (e?.type === "people_offer" && typeof e.runId === "string" && e.runId) return { type: "people_offer", runId: e.runId };
  if (e?.type === "people_offer_closed" && (e.answer === "yes" || e.answer === "not_now")) return { type: "people_offer_closed", answer: e.answer };
  if (e?.type === "people_nudge" && typeof e.rowId === "string" && /^row_[a-f0-9]{24}$/.test(e.rowId) && typeof e.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.due)) {
    return { type: "people_nudge", rowId: e.rowId, due: e.due, when: e.when === "soon" ? "soon" : "due" };
  }
  return null;
}

// 7h: the table card and a run's table changes, checked field by field (names and columns are shown as text only).
type TableEvent = { type: "table_proposed"; proposal: TableProposal } | { type: "table_proposal_closed"; proposalId: string; answer: "approved" | "rejected"; tableId: string | null }
  | { type: "tables_changed"; runId: string; tableId: string; added: number; updated: number };
const COLUMN_TYPES = ["text", "number", "date", "link", "choice", "person"];
export function tableEvent(event: unknown): TableEvent | null {
  const e = event as any;
  if (e?.type === "table_proposal_closed" && typeof e.proposalId === "string" && /^tprop_[a-f0-9]{24}$/.test(e.proposalId) && (e.answer === "approved" || e.answer === "rejected")) {
    return { type: "table_proposal_closed", proposalId: e.proposalId, answer: e.answer, tableId: typeof e.tableId === "string" && /^tbl_[a-f0-9]{24}$/.test(e.tableId) ? e.tableId : null };
  }
  if (e?.type === "tables_changed" && typeof e.runId === "string" && e.runId && typeof e.tableId === "string" && /^tbl_[a-f0-9]{24}$/.test(e.tableId)) {
    const n = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0);
    return { type: "tables_changed", runId: e.runId, tableId: e.tableId, added: n(e.added), updated: n(e.updated) };
  }
  const p = e?.type === "table_proposed" ? e.proposal : null;
  if (!p || typeof p.proposalId !== "string" || !/^tprop_[a-f0-9]{24}$/.test(p.proposalId) || typeof p.runId !== "string" || typeof p.name !== "string"
    || !Array.isArray(p.columns) || !p.columns.every((c: any) => c && typeof c.key === "string" && typeof c.name === "string" && COLUMN_TYPES.includes(c.type))) return null;
  const columns = p.columns.slice(0, 20).map((c: any) => ({ key: c.key, name: c.name.slice(0, 60), type: c.type, ...(Array.isArray(c.choices) ? { choices: c.choices.filter((x: unknown) => typeof x === "string").slice(0, 20) } : {}) }));
  return { type: "table_proposed", proposal: { proposalId: p.proposalId, runId: p.runId, name: p.name.slice(0, 80), columns, ask: typeof p.ask === "string" ? p.ask.slice(0, 1000) : null } };
}

// google-connect: the change card and its end, checked field by field (every word is shown as text only).
const CHANGE_ACTIONS = ["create_event", "move_event", "delete_event", "create_doc", "trash_file", "send_mail"];
const CHANGE_ENDS = ["done", "not_done", "unknown", "rejected", "expired"];
type ChangeEvent = { type: "account_change_proposed"; change: AccountChangeCard }
  | { type: "account_change_closed"; changeId: string; state: Exclude<AccountChangeState, "open">; proof: AccountChangeProof | null; why: string | null; at: string | null };
const words = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);
const lineList = (v: unknown) => (Array.isArray(v) ? v.filter((l): l is string => typeof l === "string").slice(0, 6).map((l) => l.slice(0, 300)) : []);
export function accountChangeEvent(event: unknown): ChangeEvent | null {
  const e = event as any;
  if (e?.type === "account_change_closed" && typeof e.changeId === "string" && /^chg_[0-9a-f]{24}$/.test(e.changeId) && CHANGE_ENDS.includes(e.state)) {
    const p = e.proof && typeof e.proof === "object" && typeof e.proof.title === "string" ? e.proof : null;
    const link = p && typeof p.link === "string" && /^https?:\/\//.test(p.link) ? p.link.slice(0, 2000) : null;
    // bug-mail-answer-after-send (B): when the card closed (the event's own time), for "You tapped Send at <time>".
    const at = typeof e.at === "string" && Number.isFinite(Date.parse(e.at)) ? e.at : null;
    return { type: "account_change_closed", changeId: e.changeId, state: e.state, proof: p ? { title: p.title.slice(0, 200), lines: lineList(p.lines), link } : null, why: words(e.why, 300), at };
  }
  const c = e?.type === "account_change_proposed" ? e.change : null;
  if (!c || typeof c.changeId !== "string" || !/^chg_[0-9a-f]{24}$/.test(c.changeId) || typeof c.runId !== "string" || !CHANGE_ACTIONS.includes(c.action)
    || typeof c.title !== "string" || typeof c.cardSha256 !== "string" || !/^[0-9a-f]{64}$/.test(c.cardSha256)) return null;
  return { type: "account_change_proposed", change: { changeId: c.changeId, runId: c.runId, action: c.action, title: c.title.slice(0, 200), lines: lineList(c.lines), body: words(c.body, 50_000), cardSha256: c.cardSha256 } };
}

// mcp-client: an app call's card and its end, checked field by field (every word is shown as text only).
const APP_CALL_ID = /^p-[0-9a-f-]{36}$/;
const APP_CALL_ENDS = ["done", "not_done", "unknown", "rejected", "expired"];
type AppCallEvent = { type: "connector_call_proposed"; call: AppCallCard } | { type: "connector_call_closed"; callId: string; state: Exclude<AppCallState, "open">; line: string | null };
export function appCallEvent(event: unknown): AppCallEvent | null {
  const e = event as any;
  if (e?.type === "connector_call_closed" && typeof e.callId === "string" && APP_CALL_ID.test(e.callId) && APP_CALL_ENDS.includes(e.state)) {
    return { type: "connector_call_closed", callId: e.callId, state: e.state, line: words(e.line, 600) };
  }
  const c = e?.type === "connector_call_proposed" ? e.call : null;
  if (!c || typeof c.callId !== "string" || !APP_CALL_ID.test(c.callId) || typeof c.runId !== "string" || typeof c.appName !== "string" || typeof c.tool !== "string"
    || typeof c.cardSha256 !== "string" || !/^[0-9a-f]{64}$/.test(c.cardSha256)) return null;
  // Every line whole (review F2): what the card shows is all that is sent. A card the cell sent cut is not shown.
  const lines = Array.isArray(c.lines) ? c.lines.filter((l: unknown): l is string => typeof l === "string") : [];
  if (lines.length > 500 || lines.join("").length > 40_000) return null;
  return { type: "connector_call_proposed", call: { callId: c.callId, runId: c.runId, appName: c.appName.slice(0, 60), tool: c.tool.slice(0, 128), what: words(c.what, 200), reason: words(c.reason, 300) ?? "", lines, cardSha256: c.cardSha256 } };
}

// ask-less (decision 48): no "Allow?" and no "Before it starts" card. An older cell's events of them show nothing.
const RETIRED_CARDS = new Set(["site_allow_needed", "site_allow_closed", "plan_check_needed", "plan_check_closed"]);

// stuck-jobs: a card's run id (its "Stop this job"), or null when the event has none (an older cell).
const runIdOf = (value: unknown): string | null => (typeof value === "string" && value && value.length <= 200 ? value : null);

// one-tap-job: a plan card from plan_needed, every field checked (an older or broken event shows no card).
const PLAN_KINDS = new Set(["linkedin.connect", "linkedin.connect_note", "linkedin.message"]);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);
export function planOf(raw: unknown): Pick<Extract<ChatRow, { kind: "plan" }>, "planId" | "planSha256" | "expiresAt" | "lines"> | null {
  const p = raw as { planId?: unknown; planSha256?: unknown; expiresAt?: unknown; lines?: unknown } | null;
  if (!p || typeof p.planId !== "string" || !/^plan_[a-f0-9]{24}$/.test(p.planId) || typeof p.planSha256 !== "string" || !/^[a-f0-9]{64}$/.test(p.planSha256)) return null;
  if (!Array.isArray(p.lines) || !p.lines.length || p.lines.length > 20) return null;
  const lines = p.lines.map((l: any) => (l && typeof l.lineId === "string" && PLAN_KINDS.has(l.kind) && typeof l.canonicalTarget === "string" && typeof l.name === "string"
    ? { lineId: l.lineId, kind: l.kind, target: l.canonicalTarget.slice(0, 500), name: l.name.slice(0, 200), headline: str(l.headline, 200), text: str(l.text, 1000), ticked: true } : null));
  if (lines.some((l) => l === null)) return null;
  return { planId: p.planId, planSha256: p.planSha256, expiresAt: typeof p.expiresAt === "string" ? p.expiresAt : "", lines: lines as Extract<ChatRow, { kind: "plan" }>["lines"] };
}

// one-tap-job: the end report from run_ended, kept only in its contract shape.
export function reportOf(raw: unknown): EndReport | null {
  const r = raw as EndReport | null;
  if (!r || typeof r.reportId !== "string" || !/^rep_[a-f0-9]{24}$/.test(r.reportId)) return null;
  if (![r.done, r.skipped, r.unknown, r.questions].every(Array.isArray)) return null;
  const questions = r.questions.filter((q) => q && typeof q.questionId === "string" && typeof q.text === "string" && Array.isArray(q.options))
    .slice(0, 10).map((q) => ({ questionId: q.questionId, text: q.text.slice(0, 300), options: q.options.filter((o) => o && typeof o.optionId === "string" && typeof o.label === "string" && typeof o.followUp === "string").slice(0, 4)
      .map((o) => ({ optionId: o.optionId, label: o.label.slice(0, 60), followUp: o.followUp.slice(0, 1000),
        ...(Number.isInteger(o.checkBackHours) && o.checkBackHours! >= 1 && o.checkBackHours! <= 168 ? { checkBackHours: o.checkBackHours } : {}),
        ...(o.repeat && typeof o.repeat === "object" ? { repeat: {} } : {}) })) })).filter((q) => q.options.length);
  return { reportId: r.reportId, runId: String(r.runId ?? ""), jobId: String(r.jobId ?? ""), done: r.done.slice(0, 50), skipped: r.skipped.slice(0, 50), unknown: r.unknown.slice(0, 50), questions };
}

// routines (7w): a repeat's times in words, "Every Monday at 09:00" (its zone is the customer's own, shown in Routines).
const WEEKDAYS: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
// i18n-es: the day names from Intl in the chat's language (English: "Monday", "Mon"); 2026-10-11 is a Sunday.
const dayName = (day: Weekday, weekday: "long" | "short") =>
  new Intl.DateTimeFormat(locale() ?? "en-US", { weekday, timeZone: "UTC" }).format(Date.UTC(2026, 9, 11 + WEEKDAYS.indexOf(day), 12));
export function everyWords(every: { days: readonly Weekday[]; time: string }): string {
  const days = WEEKDAYS.filter((d) => every.days.includes(d));
  if (days.length === 7) return t("routines.everyDay", every.time);
  if (days.length === 1) return t("routines.everyOne", dayName(days[0]!, "long"), every.time);
  return t("routines.everyMany", days.map((d) => dayName(d, "short")).join(", "), every.time);
}
export function everyOf(raw: unknown): { days: Weekday[]; time: string; timeZone: string } | null {
  const e = raw as { days?: unknown; time?: unknown; timeZone?: unknown } | null;
  if (!e || !Array.isArray(e.days) || !e.days.length || !e.days.every((d) => WEEKDAYS.includes(d)) || typeof e.time !== "string" || !/^\d{2}:\d{2}$/.test(e.time)) return null;
  return { days: e.days as Weekday[], time: e.time, timeZone: typeof e.timeZone === "string" ? e.timeZone.slice(0, 64) : "UTC" };
}

// routine-triggers: a routine that starts on a mail or a page change, checked, and in words ("When a mail from Lee arrives").
export function triggerOf(raw: unknown): RoutineTrigger | null {
  const r = raw as { on?: unknown; from?: unknown; words?: unknown; url?: unknown } | null;
  const one = (v: unknown) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, 200) : undefined);
  if (r?.on === "page" && typeof r.url === "string" && /^https?:\/\//i.test(r.url)) return { on: "page", url: r.url.slice(0, 2000) };
  if (r?.on !== "mail") return null;
  const from = one(r.from);
  const words = one(r.words);
  return from || words ? { on: "mail", ...(from ? { from } : {}), ...(words ? { words } : {}) } : null;
}
export const pageWords = (url: string) => { try { const u = new URL(url); return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "")}`; } catch { return url; } };
export function triggerWords(trigger: RoutineTrigger): string {
  if (trigger.on === "page") return t("routines.whenPage", pageWords(trigger.url));
  if (trigger.from && trigger.words) return t("routines.whenMailFromSays", trigger.from, trigger.words);
  return trigger.from ? t("routines.whenMailFrom", trigger.from) : t("routines.whenMailSays", trigger.words ?? "");
}

// follow-ups: the cell's { type: "routine", routineId, state, line, dueAt?, reportId?, questionId? } (contract 7s), checked.
// routines (7w): paused and resumed, and a repeat's every.
const ROUTINE_STATES = new Set(["scheduled", "cancelled", "late", "ran", "not_run", "paused", "resumed"]);
export function routineEvent(event: unknown): { routineId: string; state: CheckBackView["state"] | "resumed"; line: string; dueAt: string | null; reportId: string | null; questionId: string | null; every: string | null } | null {
  const e = event as { type?: unknown; routineId?: unknown; state?: unknown; line?: unknown; dueAt?: unknown; reportId?: unknown; questionId?: unknown; every?: unknown };
  if (e?.type !== "routine" || typeof e.routineId !== "string" || !/^rtn_[a-f0-9]{24}$/.test(e.routineId)) return null;
  if (typeof e.state !== "string" || !ROUTINE_STATES.has(e.state) || typeof e.line !== "string" || !e.line.trim()) return null;
  const every = everyOf(e.every);
  return { routineId: e.routineId, state: e.state as CheckBackView["state"] | "resumed", line: e.line.replace(/\s+/g, " ").trim().slice(0, 200), every: every ? everyWords(every) : null,
    dueAt: typeof e.dueAt === "string" && !Number.isNaN(Date.parse(e.dueAt)) ? e.dueAt : null,
    reportId: typeof e.reportId === "string" ? e.reportId : null, questionId: typeof e.questionId === "string" ? e.questionId : null };
}

export const emptyLoad =<T>(data: T): LoadState<T> => ({ phase: "idle", data, message: "" });
export const loadingLoad = <T>(previous: LoadState<T>): LoadState<T> => ({ ...previous, phase: "loading", message: "" });
export function settledLoad<T>(data: T, empty: boolean): LoadState<T> { return { phase: empty ? "empty" : "ready", data, message: "" }; }
export function failedLoad<T>(previous: LoadState<T>, error: any): LoadState<T> {
  return { ...previous, phase: error?.unavailable ? "unavailable" : "error", message: error?.message || t("state.loadFailed") };
}

export class WorkspaceState {
  destination: Destination = "chats";
  // rail-expand: null until the person chooses; then the width decides (narrow at 900-1179 px).
  railCollapsed: boolean | null = null;
  drawerOpen = false;
  draft = "";
  followed = true;
}

// THE CHAT, FROM THE STREAM ALONE. Every row comes from a 7b event, except the customer's own words
// between tapping Send and the cell's customer_message, which show once as "Sending" and are then
// replaced by the event (matched on the messageId POST /chat returned). Approval cards come only from
// approval_needed and close only on approval_closed; the stop banner comes only from stopped and goes
// only on stop_cleared. Replaying the log from the start rebuilds the same screen.
//
// A run's notes (agent_message with the running run's id) fold into "work" rows: one per stretch
// between cards, opened by run_started or by the card's answer, closed by the next card, receipt,
// stop or run_ended. Messages with no run id stay plain agent answers, and so does run_ended's summary.
// Two runs at once (a research run next to a browser run, parallel-jobs lane): each run has its own open
// row, told apart by run id; one run's notes never close the other's row.
// item 4b: a native cell's screen reads only native run state. Old Tallis history (a stop latch, a sign-in wait, a run that
// never ended, a pause) stays saved but never blocks the composer or shows work the native runtime is not doing.
export type RuntimeView = { nativeOnly: boolean };
const nativeRun = (runId: string) => runId.startsWith("oc_");
export class ChatState {
  private readonly view: RuntimeView;
  constructor(view: RuntimeView = { nativeOnly: false }) { this.view = view; }
  get nativeOnly() { return this.view.nativeOnly; }
  rows: ChatRow[] = [];
  // What waits for the customer is read from these: on a native cell, never an old card the screen does not show.
  liveRows(): ChatRow[] { return this.view.nativeOnly ? nativeRows(this.rows) : this.rows; }
  // Lane recheck: the latest look-again state per attempt (applied to the unknown's row when it comes).
  private pendingRechecks = new Map<string, RecheckView>();
  // proof lane: the proof of each receipt (by receipt id), for the end report's done lines.
  readonly proofs = new Map<string, ProofView>();
  private stopState: StopState | null = null;
  get stop(): StopState | null { return this.view.nativeOnly ? null : this.stopState; }
  set stop(value: StopState | null) { this.stopState = value; }
  // Sites stopped for the day (site-guard lane), from site_stopped until site_stop_cleared.
  siteStops: SiteStopState[] = [];
  // desktop-workspace: runs a site stopped while they ran; their end offers no Continue (the banner's Try again is the way).
  private siteStoppedRuns = new Set<string>();
  // The ones still in force at `now` (a stop past its end is gone even before the cell says so).
  activeSiteStops(now = Date.now()) { return this.siteStops.filter((stop) => !(Date.parse(stop.until) <= now)); }
  siteStop(site: string) { return this.siteStops.find((stop) => stop.site === site) ?? null; }
  // The runs going now, by id, oldest first (a recovered run may end while a newer one works; review).
  runs: string[] = [];
  get running() { return this.liveRuns().length > 0; }
  // live-tab-r6 (BUGS R1-6): a request of this chat waits its turn (its queued line shows; run_started removes it as the run
  // starts, in the same event that makes the chat running).
  get waiting() { return this.rows.some((row) => row.kind === "queued" && row.state === "queued"); }
  private liveRuns() { return this.view.nativeOnly ? this.runs.filter(nativeRun) : this.runs; }
  get activeJobCount() { return this.liveRuns().length + this.liveRows().filter(row => row.kind === "queued" && row.state === "queued").length; }
  // run-end-reasons: each run's job, so its end can offer Try again with the customer's own words.
  private jobOfRun = new Map<string, string>();
  // drawer-tasks: a run's job, so a task's line counts only that run's own sends.
  jobOf(runId: string) { return this.jobOfRun.get(runId) ?? null; }
  // drawer-tasks: when each run started, so an older run's end never answers a newer request.
  private runStart = new Map<string, string>();
  // F9 turn-cap-b2: native runs the key proxy stopped at their spend ceiling (the turn's end says why, not "our side").
  private spendCapped = new Set<string>();
  private quietCronRuns = new Set<string>();
  spendLimited(runId: string) { return this.spendCapped.has(runId); }
  startOf(runId: string) { return this.runStart.get(runId) ?? null; }
  // The customer's words that started a run: the cell names a chat job after its message (job_x for msg_x).
  // round5-fixes item 7 (first-run test: "a pause or edit or stop"): the customer's last message, while its job waits in
  // the queue or runs with no approval, plan or receipt yet (the cell checks again: 409 after an outward step). A message
  // with files or by email has no Edit (only its words go back in the box).
  editable(): { messageId: string; text: string; jobId: string; runId: string | null } | null {
    const last = [...this.rows].reverse().find((row) => row.kind === "customer");
    if (!last || last.kind !== "customer" || last.pending || last.handBack || last.via !== "chat" || last.files.length || !last.messageId?.startsWith("msg_")) return null;
    const jobId = `job_${last.messageId.slice(4)}`;
    const base = { messageId: last.messageId, text: last.text, jobId };
    if (this.rows.some((row) => row.kind === "queued" && row.jobId === jobId && row.state === "queued")) return { ...base, runId: null };
    const runId = this.liveRuns().find((id) => this.jobOfRun.get(id) === jobId);
    if (!runId) return null;
    // Review F4: any card of the run (approval, plan, help, offer, a contact card) or a pause: Stop on that card instead.
    const carded = this.paused?.runId === runId || this.rows.some((row) => (row.kind === "receipt" && row.receipt.jobId === jobId)
      || (row.kind !== "work" && row.kind !== "run_ended" && "runId" in row && row.runId === runId)
      || (row.kind === "contact" && (row.contact as { runId?: string }).runId === runId));
    return carded ? null : { ...base, runId };
  }

  requestOf(runId: string): string | null {
    const jobId = this.jobOfRun.get(runId);
    if (!jobId?.startsWith("job_")) return null;
    const row = this.rows.find((item) => (item.kind === "customer" || item.kind === "routine_run") && item.messageId === `msg_${jobId.slice(4)}`);
    // QW9: a routine's run that failed offers Try again with its job's words, as before (Codex review).
    if (row?.kind === "routine_run") return row.text.trim() ? row.text : null;
    // A request with files gets no Try again: the words alone would drop them (review F6); the customer sends it anew.
    // v1c Q3: a hand-back's row shows display words, never words to send again.
    return row?.kind === "customer" && !row.handBack && row.text.trim() && row.files.length === 0 ? row.text : null;
  }
  // desktop-workspace: what the run did outside, from its job's receipts: nothing, only verified actions, or one whose
  // outcome is not known (a run with no known job counts as not known: its recovery never sends the request again).
  // Codex review: an approved card with no receipt yet counts as not known; a receipt that comes later (or settles an
  // unknown) updates the end's button (refreshOutward).
  outwardOf(runId: string): "none" | "done" | "unknown" {
    const jobId = this.jobOfRun.get(runId);
    if (!jobId) return "unknown";
    const receipts = this.rows.flatMap((row) => (row.kind === "receipt" && row.receipt.jobId === jobId ? [row] : []));
    if (receipts.some((row) => row.receipt.state !== "done" && row.receipt.state !== "not_done" && !row.settled)) return "unknown";
    const settledBy = new Set(receipts.map((row) => row.receipt.proposalId));
    if (this.rows.some((row) => row.kind === "approval" && row.runId === runId && (row.answer === "approved" || row.sending === "approved") && !settledBy.has(row.proposalId))) return "unknown";
    return receipts.some((row) => row.receipt.state === "done") ? "done" : "none";
  }
  private refreshOutward(jobId: string | undefined) {
    for (const row of this.rows) if (row.kind === "run_ended" && (jobId === undefined || this.jobOfRun.get(row.runId) === jobId)) row.outward = this.outwardOf(row.runId);
  }
  // pane-direct (decision 24): the run the customer paused to use the browser, until it goes on or ends.
  private pausedState: { runId: string; pauseId: string } | null = null;
  get paused(): { runId: string; pauseId: string } | null {
    const paused = this.pausedState;
    return paused && (!this.view.nativeOnly || nativeRun(paused.runId)) ? paused : null;
  }
  set paused(value: { runId: string; pauseId: string } | null) { this.pausedState = value; }

  // Every other row closes the open stretches before it goes in, so open ones are always the last rows.
  private openWorks() {
    return this.rows.filter((row): row is Extract<ChatRow, { kind: "work" }> => row.kind === "work" && row.endedAt === null);
  }
  private openWork(runId?: string) {
    const open = this.openWorks();
    return (runId === undefined ? open[open.length - 1] : open.find((row) => row.runId === runId)) ?? null;
  }
  private push(row: ChatRow, at: string) {
    this.endWork(at);
    this.rows.push(row);
  }
  // fix-li LI2: the first question the customer sent after the one that started this run, when there is one.
  private newerQuestion(runId: string): ChatRow | null {
    const jobId = this.jobOfRun.get(runId);
    if (!jobId?.startsWith("job_")) return null;
    const asked = this.rows.findIndex((row) => (row.kind === "customer" || row.kind === "routine_run") && row.messageId === `msg_${jobId.slice(4)}`);
    if (asked === -1) return null;
    return this.rows.slice(asked + 1).find((row) => row.kind === "customer" || row.kind === "routine_run") ?? null;
  }
  // fix-li LI2: the run's end rows, and the run's own notes made after the newer question, go right before it.
  private placeBefore(newer: ChatRow, runId: string, end: ChatRow[], at: string) {
    for (const work of this.openWorks()) if (work.runId === runId) work.endedAt = at;
    const at0 = this.rows.indexOf(newer);
    const later = this.rows.slice(at0).filter((row) => row.kind === "work" && row.runId === runId);
    this.rows = this.rows.filter((row) => !later.includes(row));
    this.rows.splice(this.rows.indexOf(newer), 0, ...later, ...end);
  }
  // A stretch for this run (the newest going run by default). Another run's open stretch stays open.
  private startWork(at: string, runId = this.runs[this.runs.length - 1]) {
    if (!runId) return null;
    const open = this.openWork(runId);
    if (open) return open;
    const work: Extract<ChatRow, { kind: "work" }> = { kind: "work", runId, steps: [], startedAt: at, endedAt: null };
    this.rows.push(work);
    return work;
  }
  // A card or a sign-in closed: its run's work goes on (the one going run when the card names none).
  // Codex review 8: not while another card or sign-in of that run still waits (its wait line stays).
  private goOn(at: string, runId: string | null) {
    const waits = (id: string) => this.rows.some((row) => (row.kind === "approval" && !row.answer && row.runId === id)
      || (row.kind === "help" && !row.closed && !row.handedBack && row.runId === id) || (row.kind === "plan" && !row.answer && row.runId === id));
    if (runId && this.runs.includes(runId)) { if (!waits(runId)) this.startWork(at, runId); }
    else if (this.runs.length === 1) this.startWork(at);
  }
  private endWork(at: string) {
    for (const work of this.openWorks()) work.endedAt = at;
  }

  // Offer cards whose run still works: they go in right after its answer (run_ended), so they sit under it.
  private heldOffers: Extract<ChatRow, { kind: "offer" }>[] = [];
  // Files a running run made (files lane): shown right after its answer.
  private heldFiles: Extract<ChatRow, { kind: "file" }>[] = [];
  // Contact cards whose run still works (drive-it slice 3): shown right after its answer, like an offer card.
  private heldContacts: Extract<ChatRow, { kind: "contact" }>[] = [];
  // 7h: a table card of a run still going sits under its answer, like a contact card.
  private heldTables: Extract<ChatRow, { kind: "table_card" }>[] = [];
  private heldChanges: Extract<ChatRow, { kind: "account_change" }>[] = [];
  // sc3 slice 2: a hand-off already inside a mail card or another hand-off's card.
  private handOffPlaced(cardId: string): boolean {
    return [...this.rows, ...this.heldChanges].some((row) => (row.kind === "account_change" && row.handOff?.cardId === cardId)
      || (row.kind === "hand_to_app" && row.partner?.cardId === cardId));
  }
  private heldAppCalls: Extract<ChatRow, { kind: "app_call" }>[] = [];
  appCall(callId: string) {
    return [...this.rows, ...this.heldAppCalls].find((row): row is Extract<ChatRow, { kind: "app_call" }> => row.kind === "app_call" && row.call.callId === callId) ?? null;
  }
  accountChange(changeId: string) {
    return [...this.rows, ...this.heldChanges].find((row): row is Extract<ChatRow, { kind: "account_change" }> => row.kind === "account_change" && row.change.changeId === changeId) ?? null;
  }
  tableCard(proposalId: string) {
    return [...this.rows, ...this.heldTables].find((row): row is Extract<ChatRow, { kind: "table_card" }> => row.kind === "table_card" && row.proposal.proposalId === proposalId) ?? null;
  }
  tablesChanged(runId: string, tableId: string) {
    return this.rows.find((row): row is Extract<ChatRow, { kind: "tables_changed" }> => row.kind === "tables_changed" && row.runId === runId && row.tableId === tableId) ?? null;
  }
  learned(runId: string) {
    return this.rows.find((row): row is Extract<ChatRow, { kind: "learned" }> => row.kind === "learned" && row.runId === runId) ?? null;
  }
  privateAsk(askId: string) {
    return this.rows.find((row): row is Extract<ChatRow, { kind: "private_ask" }> => row.kind === "private_ask" && row.askId === askId) ?? null;
  }
  contact(contactId: string) {
    return [...this.rows, ...this.heldContacts].find((row): row is Extract<ChatRow, { kind: "contact" }> => row.kind === "contact" && row.contact.contactId === contactId) ?? null;
  }
  private closeOffers(service: string, state: "not_now" | "connected") {
    for (const row of [...this.rows, ...this.heldOffers]) if (row.kind === "offer" && row.service === service && row.state === "open") { row.state = state; row.busy = false; row.error = ""; }
  }

  apply(event: ChatEvent) {
    if (RETIRED_CARDS.has((event as { type?: unknown }).type as string)) return;
    // b31: the line while another task uses the browser (hold_yielded), gone when this task's hold comes back
    // (customer_paused, below) or the yield ends (hold_yield_ended). Read by shape until the contract names them.
    const yielded = event as { type?: unknown; runId?: unknown; pauseId?: unknown; at?: unknown; ready?: unknown };
    if ((yielded.type === "hold_yielded" || yielded.type === "hold_yield_ended") && typeof yielded.runId === "string" && typeof yielded.pauseId === "string") {
      const pauseId = yielded.pauseId;
      if (yielded.type === "hold_yield_ended") { this.rows = this.rows.filter((row) => !(row.kind === "hold_yielded" && row.pauseId === pauseId)); return; }
      // The same pause again with ready: the other work is done; the line says the person can sign in now.
      const shown = this.rows.find((row) => row.kind === "hold_yielded" && row.pauseId === pauseId);
      if (shown && shown.kind === "hold_yielded") { if (yielded.ready === true) shown.ready = true; return; }
      this.push({ kind: "hold_yielded", runId: yielded.runId, pauseId, ...(yielded.ready === true ? { ready: true } : {}) }, typeof yielded.at === "string" ? yielded.at : new Date().toISOString());
      return;
    }
    const made = fileMadeEvent(event);
    if (made) {
      // save-files: the person's own download or PDF (no run) is a toast and a file in Files, not a line in the chat.
      if (made.source === "downloaded" && !made.runId) return;
      if (this.rows.some((row) => row.kind === "file" && row.file.fileId === made.file.fileId) || this.heldFiles.some((row) => row.file.fileId === made.file.fileId)) return;
      const row: Extract<ChatRow, { kind: "file" }> = { kind: "file", runId: made.runId, file: made.file, source: made.source, origin: made.origin };
      // A file made by a run still going sits under its answer, like an offer card.
      if (made.runId && this.runs.includes(made.runId)) this.heldFiles.push(row);
      else this.push(row, new Date().toISOString());
      return;
    }
    const change = accountChangeEvent(event);
    if (change) {
      if (change.type === "account_change_closed") {
        const row = this.accountChange(change.changeId);
        if (row) { row.state = change.state; row.proof = change.proof; row.why = change.why; row.closedAt = change.at; row.busy = false; row.error = ""; }
        return;
      }
      if (this.accountChange(change.change.changeId)) return;
      const row: Extract<ChatRow, { kind: "account_change" }> = { kind: "account_change", change: change.change, state: "open", proof: null, why: null, busy: false, error: "" };
      // sc3 slice 2: a hand-off that named this mail card before it came joins it now.
      const waiting = this.rows.find((r): r is Extract<ChatRow, { kind: "hand_to_app" }> => r.kind === "hand_to_app" && r.mailProposalId === change.change.changeId);
      if (waiting) { const { kind: _k, runId: _r, mailProposalId: _m, partner: _p, ...off } = waiting; row.handOff = off; this.rows = this.rows.filter((r) => r !== waiting); }
      // Under the run's answer, like the other cards of a run still going.
      if (this.runs.includes(change.change.runId)) this.heldChanges.push(row);
      else this.push(row, new Date().toISOString());
      return;
    }
    const appCall = appCallEvent(event);
    if (appCall) {
      if (appCall.type === "connector_call_closed") {
        const row = this.appCall(appCall.callId);
        if (row) { row.state = appCall.state; row.line = appCall.line; row.busy = false; row.error = ""; }
        return;
      }
      if (this.appCall(appCall.call.callId)) return;
      const row: Extract<ChatRow, { kind: "app_call" }> = { kind: "app_call", call: appCall.call, state: "open", line: null, busy: false, error: "" };
      if (this.runs.includes(appCall.call.runId)) this.heldAppCalls.push(row);
      else this.push(row, new Date().toISOString());
      return;
    }
    const people = peopleEvent(event);
    if (people) {
      if (people.type === "people_offer") {
        if (!this.peopleOffer()) this.push({ kind: "people_offer", runId: people.runId, state: "open", busy: false, error: "" }, new Date().toISOString());
      } else if (people.type === "people_offer_closed") {
        const row = this.peopleOffer();
        if (row) { row.state = people.answer; row.busy = false; row.error = ""; }
      } else if (!this.rows.some((r) => r.kind === "people_nudge" && r.rowId === people.rowId && r.due === people.due)) {
        this.push({ kind: "people_nudge", rowId: people.rowId, due: people.due, when: people.when }, new Date().toISOString());
      }
      return;
    }
    const table = tableEvent(event);
    if (table) {
      if (table.type === "table_proposal_closed") {
        const row = this.tableCard(table.proposalId);
        if (row) { row.state = table.answer; row.tableId = table.tableId; row.busy = false; row.error = ""; }
        return;
      }
      if (table.type === "tables_changed") {
        if (table.added + table.updated > 0 && !this.tablesChanged(table.runId, table.tableId)) {
          this.push({ kind: "tables_changed", runId: table.runId, tableId: table.tableId, added: table.added, updated: table.updated, undone: null, busy: false, error: "" }, new Date().toISOString());
        }
        return;
      }
      if (this.tableCard(table.proposal.proposalId)) return;
      const row: Extract<ChatRow, { kind: "table_card" }> = { kind: "table_card", proposal: table.proposal, state: "open", name: table.proposal.name, busy: false, error: "", tableId: null };
      if (this.runs.includes(table.proposal.runId)) this.heldTables.push(row);
      else this.push(row, new Date().toISOString());
      return;
    }
    // sc3 slice 1: shown at once, once (the run goes on beside it).
    // b29: shown at once, once; it holds nothing to answer.
    const review = reviewOnlyEvent(event);
    if (review) {
      if (this.rows.some((row) => row.kind === "review_only" && row.cardId === review.cardId)) return;
      const at = review.at ?? new Date().toISOString();
      this.push({ kind: "review_only", cardId: review.cardId, runId: review.runId, rows: review.rows }, at);
      this.goOn(at, review.runId);
      return;
    }
    const handed = handToAppEvent(event);
    if (handed) {
      // sc3 slice 2: one card per person: a hand-off that joins a mail card (its proposal id) goes into that card, and one
      // that joins another hand-off goes into that one; the same card id again (the cell's join) moves it there.
      const off: HandOff = { cardId: handed.cardId, app: handed.app, text: handed.text, href: handed.href, rank: handed.rank, ...(handed.subject !== undefined ? { subject: handed.subject } : {}) };
      const own = this.rows.find((row): row is Extract<ChatRow, { kind: "hand_to_app" }> => row.kind === "hand_to_app" && row.cardId === handed.cardId);
      const placed = this.handOffPlaced(handed.cardId);
      if (handed.mailProposalId) {
        const mail = this.accountChange(handed.mailProposalId);
        if (mail && !mail.handOff) { mail.handOff = off; if (own) this.rows = this.rows.filter((row) => row !== own); return; }
        if (own) { own.mailProposalId = handed.mailProposalId; return; }
      }
      if (own || placed) return;
      if (handed.joinCardId) {
        const first = this.rows.find((row): row is Extract<ChatRow, { kind: "hand_to_app" }> => row.kind === "hand_to_app" && row.cardId === handed.joinCardId);
        if (first && !first.partner) { first.partner = off; return; }
      }
      const at = handed.at ?? new Date().toISOString();
      this.push({ kind: "hand_to_app", runId: handed.runId, ...off, ...(handed.mailProposalId ? { mailProposalId: handed.mailProposalId } : {}) }, at);
      this.goOn(at, handed.runId);
      return;
    }
    // privacy-guard: shown at once (the run goes on beside it, so its work line starts again under the card).
    const privateAsk = privateAskEvent(event);
    if (privateAsk) {
      const row = this.privateAsk(privateAsk.askId);
      if (privateAsk.type === "private_ask_closed") {
        if (row) { row.answer = privateAsk.answer; row.busy = false; row.error = ""; }
        return;
      }
      if (row) return;
      const at = privateAsk.at ?? new Date().toISOString();
      this.push({ kind: "private_ask", ...(privateAsk.authority ? { authority: true } : {}), askId: privateAsk.askId, runId: privateAsk.runId, words: privateAsk.words, site: privateAsk.site, answer: null, busy: false, error: "" }, at);
      this.goOn(at, privateAsk.runId);
      return;
    }
    const contact = contactEvent(event);
    if (contact) {
      if (contact.type === "contact_closed") {
        const row = this.contact(contact.contactId);
        if (row) { row.state = contact.answer; row.jobId = contact.jobId; row.how = contact.how; row.busy = false; row.error = ""; }
        return;
      }
      if (this.contact(contact.contact.contactId)) return;
      const row: Extract<ChatRow, { kind: "contact" }> = { kind: "contact", contact: contact.contact, state: "open", draft: contact.contact.draft, busy: false, error: "", jobId: null, how: null };
      if (this.runs.includes(contact.contact.runId)) this.heldContacts.push(row);
      else this.push(row, new Date().toISOString());
      return;
    }
    const offer = offerEvent(event);
    if (offer) {
      if (offer.type === "connection_offer_closed") { this.closeOffers(offer.service, offer.answer); return; }
      const row: Extract<ChatRow, { kind: "offer" }> = { kind: "offer", service: offer.service, ...(offer.name ? { name: offer.name } : {}), runId: offer.runId, state: "open", busy: false, error: "" };
      if (offer.runId && this.runs.includes(offer.runId)) this.heldOffers.push(row);
      else this.push(row, new Date().toISOString());
      return;
    }
    const site = siteEvent(event);
    if (site) {
      this.siteStops = this.siteStops.filter((stop) => stop.site !== site.site);
      if (site.type === "site_stopped") {
        this.siteStops.push({ site: site.site, reason: site.reason, until: site.until, busy: false, clearing: false, error: "" });
        for (const runId of this.runs) this.siteStoppedRuns.add(runId);
      }
      return;
    }
    // 7g: a run's brain_changed comes right after its run_ended, so the line sits under the answer. An import's
    // (runId null) is shown in Memory, not here.
    const brain = event as { type: string; runId?: unknown; added?: unknown; updated?: unknown };
    if (brain.type === "brain_changed") {
      const added = Number.isSafeInteger(brain.added) ? Math.max(0, brain.added as number) : 0;
      const updated = Number.isSafeInteger(brain.updated) ? Math.max(0, brain.updated as number) : 0;
      if (typeof brain.runId === "string" && brain.runId && added + updated > 0 && !this.rows.some((row) => row.kind === "brain" && row.runId === brain.runId)) {
        this.push({ kind: "brain", runId: brain.runId, added, updated }, new Date().toISOString());
      }
      return;
    }
    // lane memory-learns: what the run's job taught Tallis, named by id only; the shell reads the text.
    if (brain.type === "memory_learned") {
      const learned = event as { runId?: unknown; ids?: unknown };
      const ids = Array.isArray(learned.ids) ? learned.ids.filter((id): id is string => typeof id === "string" && /^lrn_[a-f0-9]{20}$/.test(id)).slice(0, 2) : [];
      if (typeof learned.runId === "string" && learned.runId && ids.length && !this.learned(learned.runId)) {
        this.push({ kind: "learned", runId: learned.runId, ids, items: null, busy: null, error: "" }, new Date().toISOString());
      }
      return;
    }
    // send-once: the cell approved this card for the customer, from their Send on the contact card (or could not).
    const once = sendOnceEvent(event);
    if (once.approvalBy) {
      const card = this.approval(once.approvalBy.proposalId);
      if (card) { card.byContact = once.approvalBy.used; card.sent = once.approvalBy.used; if (once.approvalBy.used) card.error = ""; }
      return;
    }
    // follow-ups: a check back on its report question (scheduled, cancelled, ran); its own line when no answer says it.
    const routine = routineEvent(event);
    if (routine) {
      const row = routine.reportId ? this.report(routine.reportId) : this.rows.find((r): r is Extract<ChatRow, { kind: "report" }> => r.kind === "report" && [...(r.checkBacks?.values() ?? [])].some((c) => c.routineId === routine.routineId)) ?? null;
      const questionId = routine.questionId ?? [...(row?.checkBacks?.entries() ?? [])].find(([, c]) => c.routineId === routine.routineId)?.[0] ?? null;
      if (row && questionId) {
        const known = (row.checkBacks ??= new Map()).get(questionId);
        // Only the same routine keeps its times: a check back and a repeat from one question are two (Codex, second pass).
        const every = routine.every ?? (known?.routineId === routine.routineId ? known.every ?? null : null);
        // routines: a repeat's line under its question says its times, paused or deleted; its runs are the chat's own.
        const state: CheckBackView["state"] = every
          ? (routine.state === "scheduled" || routine.state === "resumed" ? "scheduled" : routine.state === "paused" || routine.state === "cancelled" ? routine.state : known?.state ?? "scheduled")
          : routine.state === "resumed" ? "scheduled" : routine.state;
        row.checkBacks.set(questionId, { routineId: routine.routineId, state, dueAt: routine.dueAt ?? known?.dueAt ?? null, busy: false, error: "", every });
        if (row.busy === questionId) row.busy = null;
      }
      if (routine.state === "late" || routine.state === "not_run" || routine.state === "paused") this.push({ kind: "routine_line", routineId: routine.routineId, state: routine.state, line: routine.line, at: event.at }, event.at);
      return;
    }
    // Lane recheck: Tallis's look again at an unknown outcome, on that person's row (it may come before the row does).
    const look = recheckEvent(event);
    if (look) {
      this.pendingRechecks.set(look.attemptId, look.view);
      for (const row of this.rows) if (row.kind === "receipt" && row.receipt.attemptId === look.attemptId && row.receipt.state === "unknown") row.recheck = look.view;
      return;
    }
    // QW7: the cell's words for a waiting request name what holds the browser now ("waits for you on the live screen.
    // Hand the screen back or stop that one"). Once a wait like that closes, or a run ends, they may be stale: the row
    // shows the chat's own line (Queued, its place) until the cell says more or the request starts.
    if (["help_closed", "approval_closed", "plan_closed", "customer_resumed", "run_ended", "stopped"].includes(event.type)) {
      for (const row of this.rows) if (row.kind === "queued" && row.state === "queued" && !row.site && !row.holder) row.text = "";
    }
    switch (event.type) {
      case "customer_message": {
        // main-green (BUGS MG2): the cell's copy may come before the send's answer (a slow phone network); it is the
        // oldest message still sending with the same words, not a second one beside it. confirmPending keeps its id. Words
        // alone only: a message with files or a page point waits for its answer (Codex review: never another's files).
        const plain = (event as { routine?: unknown }).routine === undefined && event.via !== "email"
          && !fileRefsOf((event as { files?: unknown }).files).length && (event as { point?: unknown }).point === undefined;
        const pending = this.rows.find((row) => row.kind === "customer" && row.pending && row.messageId === event.messageId)
          ?? (!plain || this.rows.some((row) => (row.kind === "customer" || row.kind === "routine_run") && row.messageId === event.messageId) ? undefined
            : this.rows.find((row) => row.kind === "customer" && row.pending && row.messageId === null && row.text === event.text && !row.files.length && !row.point));
        if (pending && pending.kind === "customer" && pending.messageId === null) pending.messageId = event.messageId;
        const files = fileRefsOf((event as { files?: unknown }).files);
        // point-at-page: the part of the page the message pointed at, by its label (page text, at most 80 characters).
        const label = (event as { point?: { label?: unknown } }).point?.label;
        const point = typeof label === "string" && label.trim() ? { point: label.replace(/\s+/g, " ").trim().slice(0, 80) } : {};
        if (pending && pending.kind === "customer") { pending.pending = false; pending.text = event.text; pending.at = event.at; pending.files = files; if (point.point) pending.point = point.point; else delete pending.point; return; }
        if (this.rows.some((row) => (row.kind === "customer" || row.kind === "routine_run") && row.messageId === event.messageId)) return;
        // QW9: a routine's run is the routine's (its times; a check back says so), on Tallis's side with no Edit.
        const routine = (event as { routine?: { routineId?: unknown; every?: unknown; trigger?: unknown } }).routine;
        if (routine && typeof routine.routineId === "string" && /^rtn_[a-f0-9]{24}$/.test(routine.routineId)) {
          const every = everyOf(routine.every);
          // routine-triggers: a run a mail or a page change started says what started it.
          const trigger = triggerOf(routine.trigger);
          this.push({ kind: "routine_run", messageId: event.messageId, routineId: routine.routineId,
            head: every ? t("routines.runHead", everyWords(every)) : trigger ? t("routines.runHead", triggerWords(trigger)) : t("routines.checkBack"),
            text: event.text, at: event.at }, event.at);
          return;
        }
        // v1c Q3: the native hand-back carries the model's instruction; the customer sees one short line of their own.
        const handBack = (event as { handBack?: unknown }).handBack === true;
        this.push({ kind: "customer", messageId: event.messageId, clientMessageId: null, text: handBack ? t("chat.handedBack") : event.text, at: event.at, pending: false,
          via: event.via === "email" ? "email" : "chat", files, ...point, ...(handBack ? { handBack: true } : {}) }, event.at);
        return;
      }
      case "email_received":
        if (this.rows.some((row) => row.kind === "mail" && row.mailId === event.mailId)) return;
        this.push({ kind: "mail", mailId: event.mailId, from: event.from, subject: event.subject, mailKind: event.kind, at: event.at }, event.at);
        return;
      case "agent_message": {
        if (event.runId && this.quietCronRuns.has(event.runId)) return;
        const turn = runtimeTurnOf(event);
        const previous = event.runId ? this.rows.find(row => row.kind === "agent" && row.runtimeTurn?.runId === event.runId) : undefined;
        if (previous?.kind === "agent") {
          // A cron observer can lose a retained record before the runtime restores its real answer. Replace only that
          // provisional interruption; typed completions and authoritative scheduled replies keep their ordinary dedup.
          if (!turn || !turn.runId.startsWith("oc_cron_") || previous.runtimeTurn?.error?.code !== "interrupted") return;
          this.rows = this.rows.filter(row => row !== previous);
        }
        if (turn) {
          this.jobOfRun.set(turn.runId, turn.jobId);
          this.runs = this.runs.filter(runId => runId !== turn.runId);
          if (this.paused?.runId === turn.runId) this.paused = null;
          for (const row of this.rows) {
            if (row.kind === "work" && row.runId === turn.runId && !row.endedAt) row.endedAt = event.at;
            if (row.kind === "queued" && row.state === "queued" && !row.site && !row.holder) row.text = "";
          }
          if (turn.state === "completed" && turn.runId.startsWith("oc_cron_") && event.text === "") {
            this.quietCronRuns.add(turn.runId);
            this.rows = this.rows.filter(row => !(row.kind === "work" && row.runId === turn.runId));
            return;
          }
          const row: ChatRow = { kind: "agent", text: event.text, at: event.at, runId: turn.runId, runtimeTurn: turn };
          const before = this.newerQuestion(turn.runId);
          if (before) this.placeBefore(before, turn.runId, [row], event.at);
          else this.rows.push(row);
          return;
        }
        const queue = queueNote(event);
        if (queue) {
          const row = this.queued(queue.jobId);
          if (row) {
            // A later place, or the cancel: the same row changes where it stands.
            row.state = queue.state; row.ahead = queue.ahead ?? 0; row.text = event.text; row.busy = false; row.error = ""; row.site = queue.site ?? null; row.holder = queue.holder ?? null; row.signIn = queue.signIn ?? null; row.heldChat = queue.heldChat ?? null;
            return;
          }
          this.push({ kind: "queued", jobId: queue.jobId, ahead: queue.ahead ?? 0, state: queue.state, text: event.text, at: event.at, busy: false, error: "", site: queue.site ?? null, holder: queue.holder ?? null, signIn: queue.signIn ?? null, heldChat: queue.heldChat ?? null }, event.at);
          return;
        }
        if (event.runId !== undefined && this.runs.includes(event.runId)) {
          this.startWork(event.at, event.runId)?.steps.push({ text: event.text, at: event.at });
          return;
        }
        this.push({ kind: "agent", text: event.text, at: event.at }, event.at);
        return;
      }
      case "native_turn_spend":
        if (event.refused > 0 && typeof event.runId === "string") this.spendCapped.add(event.runId);
        return;
      case "run_started":
        if (this.quietCronRuns.has(event.runId)) return;
        if (this.rows.some(row => row.kind === "agent" && row.runtimeTurn?.runId === event.runId)) {
          if (!event.runId.startsWith("oc_cron_") || !this.rows.some(row => row.kind === "agent"
            && row.runtimeTurn?.runId === event.runId && row.runtimeTurn.error?.code === "interrupted")) return;
          this.rows = this.rows.filter(row => !(row.kind === "agent" && row.runtimeTurn?.runId === event.runId));
        }
        // A queued request that starts leaves its line; its run's work shows from here.
        this.rows = this.rows.filter((row) => !(row.kind === "queued" && row.jobId === event.jobId && row.state === "queued"));
        this.jobOfRun.set(event.runId, event.jobId);
        // bug-continuation-reads-as-failure: a later run of the same job (an automatic continuation, or the customer's
        // Continue) makes every earlier end of that job a checkpoint, not a failure.
        for (const row of this.rows) if (row.kind === "run_ended" && row.runId !== event.runId && !row.continued && this.jobOfRun.get(row.runId) === event.jobId) row.continued = true;
        if (!this.runStart.has(event.runId)) this.runStart.set(event.runId, event.at);
        if (this.runs.includes(event.runId)) return;
        this.runs.push(event.runId);
        this.startWork(event.at, event.runId);
        return;
      case "approval_needed":
        if (this.approval(event.proposalId)) return;
        this.push({ kind: "approval", proposalId: event.proposalId, action: event.kind, target: event.target, text: event.text ?? null,
          reason: event.reason, expiresAt: event.expiresAt,
          targetName: typeof event.targetName === "string" && event.targetName ? event.targetName : null,
          targetHeadline: typeof event.targetHeadline === "string" && event.targetHeadline ? event.targetHeadline : null,
          actionSha256: typeof event.actionSha256 === "string" ? event.actionSha256 : null,
          // Anything but the broker's own marker counts as the agent's words (never shown as the action).
          reasonSource: event.reasonSource === "policy" ? "policy" : "agent",
          control: typeof event.control === "string" && event.control ? event.control : null,
          fields: Array.isArray(event.fields) ? event.fields.filter((f) => f && typeof f.label === "string" && typeof f.value === "string").slice(0, 21) : [],
          warning: typeof event.warning === "string" && event.warning ? event.warning : null,
          file: event.file && typeof event.file.name === "string" && Number.isSafeInteger(event.file.bytes) && /^[a-f0-9]{64}$/.test(String(event.file.sha256))
            ? { name: event.file.name.slice(0, 200), bytes: event.file.bytes, sha256: event.file.sha256 } : null,
          recentOrders: recentOrdersOf(event.recentOrders),
          answer: null, sending: null, sent: false, error: "", rejecting: false, reasonDraft: "", runId: runIdOf(event.runId), stopping: false, byContact: false,
          waitingSince: waitingSinceOf(event) }, event.at);
        return;
      case "approval_closed": {
        const card = this.approval(event.proposalId);
        if (card) { card.answer = event.answer; card.sending = null; card.error = ""; card.rejecting = false; card.reasonDraft = ""; }
        if (card?.runId && event.answer === "approved") this.refreshOutward(this.jobOfRun.get(card.runId) ?? "");
        // Its run's work goes on at once. trust-small: the cell names that run on the event (runId, additive; the card's
        // own runId before); an event with neither, with two runs going, waits for the run's next note. agent-honest
        // (PJ-004, Codex review 8): not while another card of that run still waits.
        this.goOn(event.at, runIdOf((event as { runId?: unknown }).runId) ?? card?.runId ?? null);
        return;
      }
      // one-tap-job: the plan card (lines as the broker holds them; the page's names and the agent's texts shown as text).
      case "plan_needed": {
        const p = planOf(event.plan);
        if (!p || this.plan(p.planId)) return;
        this.push({ kind: "plan", ...p, runId: runIdOf(event.runId), answer: null, kept: null, sending: null, sent: false, error: "", stopping: false }, event.at);
        return;
      }
      case "plan_closed": {
        const card = this.plan(event.planId);
        if (card) { card.answer = event.answer; card.kept = typeof event.kept === "number" ? event.kept : null; card.sending = null; card.error = ""; }
        this.goOn(event.at, card?.runId ?? null);
        return;
      }
      case "report_answered": {
        const row = this.report(event.reportId);
        if (row && typeof event.jobId === "string") { row.answered.set(event.questionId, { optionId: event.optionId, jobId: event.jobId }); row.busy = null; row.error = ""; }
        return;
      }
      case "help_needed":
        if (this.help(event.helpId) || this.rows.some(row => row.kind === "run_ended" && row.runId === event.runId)) return;
        this.push({ kind: "help", helpId: event.helpId, reason: event.reason, closed: null, liveUrl: null, pane: false, busy: false, handedBack: false, error: "", runId: runIdOf(event.runId), stopping: false }, event.at);
        return;
      case "help_closed": {
        const help = this.help(event.helpId);
        // first-login: signedIn (contract, additive): the cell says it only on the page's evidence.
        if (help) { help.closed = event.reason; help.busy = false; help.error = ""; help.still = false; help.signedIn = event.signedIn === true; }
        this.goOn(event.at, help?.runId ?? null);
        return;
      }
      case "receipt": {
        const why = sendOnceEvent(event).notSent;
        const attemptId = event.receipt?.attemptId;
        // A later settlement of an unknown (by Tallis's look or the customer): the unknown row keeps its history, answered.
        if (event.receipt?.state !== "unknown") {
          for (const row of this.rows) if (row.kind === "receipt" && row.receipt.attemptId === attemptId && row.receipt.state === "unknown") row.settled = true;
        }
        // Preserve action ownership across terminal results and later settlements. Never borrow another task's receipts.
        const receipt = event.receipt;
        const previous = this.rows.find(row => row.kind === "receipt" && (row.receipt.id === receipt.id || (receipt.attemptId && row.receipt.attemptId === receipt.attemptId)));
        const proposal = this.rows.find(row => row.kind === "approval" && row.proposalId === receipt.proposalId);
        const reported = this.rows.find(row => row.kind === "report" && row.report.jobId === receipt.jobId
          && (row.report.done.some(done => done.receiptId === receipt.id)
            || (receipt.attemptId && row.report.unknown.some(unknown => unknown.attemptId === receipt.attemptId))));
        const owners = [...this.jobOfRun].filter(([, jobId]) => jobId === receipt.jobId).map(([runId]) => runId);
        const receiptRun = previous?.kind === "receipt" ? previous.runId ?? null
          : proposal?.kind === "approval" && proposal.runId ? proposal.runId
          : reported?.kind === "report" ? reported.report.runId
          : owners.length === 1 ? owners[0]! : this.runs.find(runId => owners.includes(runId)) ?? null;
        const proof = proofEvent(event);
        if (proof && event.receipt?.id) this.proofs.set(event.receipt.id, proof);
        this.push({ kind: "receipt", runId: receiptRun, receipt: event.receipt, notSent: event.receipt?.state === "not_done" ? why : null, retry: "idle", retryError: "", proof,
          ...(event.receipt?.state === "unknown" ? { recheck: this.pendingRechecks.get(attemptId) ?? null, answer: { busy: false, recorded: null, error: "" } } : {}) }, event.at);
        this.refreshOutward(event.receipt?.jobId);
        return;
      }
      case "stopped":
        this.endWork(event.at);
        this.stop = { reason: event.reason, unresolvedAttempts: [...event.unresolvedAttempts], resolved: new Map(), busy: false, clearing: false, error: "" };
        return;
      case "stop_cleared": this.stop = null; return;
      case "customer_paused":
        this.paused = { runId: event.runId, pauseId: event.pauseId };
        this.rows = this.rows.filter((row) => !(row.kind === "hold_yielded" && row.runId === event.runId));
        return;

      case "customer_resumed": if (this.paused?.pauseId === event.pauseId) this.paused = null; return;
      case "run_ended": {
        // The task can no longer take an answer, even if its card-close event is delayed.
        // A later authoritative yes/leave_out event still replaces this provisional expiry.
        for (const row of this.rows) if (row.kind === "private_ask" && row.runId === event.runId && !row.answer) {
          row.answer = "expired"; row.busy = false; row.error = "";
        }
        // The event log keeps the audit; a finished task cannot still ask for screen help.
        this.rows = this.rows.filter(row => !(row.kind === "help" && row.runId === event.runId && !row.closed));
        this.runs = this.runs.filter((runId) => runId !== event.runId);
        if (this.paused?.runId === event.runId) this.paused = null;
        // fix-li LI2 (founder cell, phone, 2026-10-15): a run that ends after a newer question was sent puts its answer
        // under its own question, before the newer one (with its own notes made after it), never under the newer one.
        const end: ChatRow[] = [];
        const before = this.newerQuestion(event.runId);
        const add = (row: ChatRow) => { if (before) end.push(row); else this.push(row, event.at); };
        const siteStopped = this.siteStoppedRuns.delete(event.runId);
        // no-surprise-bills: the run's share of the week, one line under its answer.
        add({ kind: "run_ended", runId: event.runId, state: event.state, summary: event.summary, at: event.at, ...((event as {sourcesUnread?:unknown}).sourcesUnread===true ? {sourcesUnread:true} : {}), ...((event as {readResult?:unknown}).readResult===true ? {readResult:true} : {}), end: runEndOf(event), request: this.requestOf(event.runId), outward: this.outwardOf(event.runId), ...(siteStopped ? { siteStopped } : {}),
          usedPercent: typeof event.usedPercent === "number" && Number.isFinite(event.usedPercent) && event.usedPercent >= 0 ? Math.round(event.usedPercent) : null });
        // one-tap-job: the job's one end report, right under its answer.
        { const report = reportOf(event.report); if (report && !this.report(report.reportId)) add({ kind: "report", report, answered: new Map(), busy: null, error: "" }); }
        const own = (row: ChatRow) => { if (before) end.push(row); else this.rows.push(row); };
        for (const held of this.heldFiles.filter((row) => row.runId === event.runId)) own(held);
        this.heldFiles = this.heldFiles.filter((row) => row.runId !== event.runId);
        for (const held of this.heldOffers.filter((row) => row.runId === event.runId)) own(held);
        this.heldOffers = this.heldOffers.filter((row) => row.runId !== event.runId);
        for (const held of this.heldContacts.filter((row) => row.contact.runId === event.runId)) own(held);
        this.heldContacts = this.heldContacts.filter((row) => row.contact.runId !== event.runId);
        for (const held of this.heldTables.filter((row) => row.proposal.runId === event.runId)) own(held);
        this.heldTables = this.heldTables.filter((row) => row.proposal.runId !== event.runId);
        for (const held of this.heldChanges.filter((row) => row.change.runId === event.runId)) own(held);
        this.heldChanges = this.heldChanges.filter((row) => row.change.runId !== event.runId);
        for (const held of this.heldAppCalls.filter((row) => row.call.runId === event.runId)) own(held);
        this.heldAppCalls = this.heldAppCalls.filter((row) => row.call.runId !== event.runId);
        if (before) this.placeBefore(before, event.runId, end, event.at);
        return;
      }
    }
  }
  // What the agent is doing now, for the live status line: the latest note of the open stretch, or
  // what it waits for. Null when no run is going.
  status(): { text: string; waiting: boolean } | null {
    return this.statusLines()[0] ?? null;
  }
  // One live line for each going run that has no open stretch of its own (an open stretch shows its own
  // line). A card or a sign-in waiting for the customer is shown on its own run (agent-honest, PJ-004); one that names no
  // going run on the first such run.
  // fix-li LI6: a message on its way shows its own running line at once, under it (before the cell has taken it).
  // ui-small-3: given `now` (the screen's clock), a card past its time waits for nothing, even before the cell closes it.
  statusLines(now?: number): { text: string; waiting: boolean; runId: string; pending?: true }[] {
    const last = [...this.rows].reverse().find((row) => row.kind === "customer" || row.kind === "routine_run");
    const sending = last?.kind === "customer" && last.pending ? [{ text: t("state.working"), waiting: false, runId: "", pending: true as const }] : [];
    return [...this.runLines(now), ...sending];
  }
  private runLines(now?: number): { text: string; waiting: boolean; runId: string }[] {
    if (!this.running) return [];
    // agent-honest (PJ-004): a card or a sign-in that names its run waits on that run's line; one that names no going run
    // (an older cell) takes the first free line, as before.
    // drawer-2 (DR1, the novice run): an answer the person sent is no longer awaited, even before the cell closes the
    // card: the line says what the answer does, never "Waiting for your approval".
    // ui-small-4 (US5): a card that ran out on the screen (a clock given) is no longer awaited: its run's line says so.
    const named = new Map<string, "state.waitApproval" | "state.waitSignIn" | "state.handbackFailed" | "state.approvedGoing" | "state.rejectedSent" | "state.ranOut">();
    let approval = false;
    let help = false;
    let answered: "state.approvedGoing" | "state.rejectedSent" | null = null;
    for (const row of this.rows) {
      if (row.kind !== "approval" && row.kind !== "help") continue;
      const kind = row.kind === "approval"
        // Only an answer the cell took (no error on the card): an unconfirmed one keeps the card's own words.
        ? (row.answer ? null : row.sent && row.sentAnswer && !row.error ? (row.sentAnswer === "approved" ? "state.approvedGoing" as const : "state.rejectedSent" as const) : now !== undefined && now >= Date.parse(row.expiresAt) ? (row.sending === null && !row.sent ? "state.ranOut" as const : null) : "state.waitApproval" as const)
        : (row.closed || row.handedBack ? null : row.handbackFailed ? "state.handbackFailed" as const : "state.waitSignIn" as const);
      if (kind === null) continue;
      if (row.runId && this.runs.includes(row.runId)) { if (!named.has(row.runId) || named.get(row.runId) === "state.ranOut" || kind === "state.waitApproval") named.set(row.runId, kind); }
      else if (kind === "state.ranOut") continue;   // an older cell's card (no run named): its run's own line
      else if (kind === "state.approvedGoing" || kind === "state.rejectedSent") answered = kind;
      else if (kind === "state.waitApproval") approval = true;
      else help = true;
    }
    const lines: { text: string; waiting: boolean; runId: string }[] = [];
    for (const runId of this.liveRuns()) {
      if (this.openWork(runId)) continue;
      const wait = named.get(runId);
      if (wait) { lines.push({ text: t(wait), waiting: wait === "state.waitApproval" || wait === "state.waitSignIn" || wait === "state.handbackFailed", runId }); continue; }
      if (approval) { approval = false; lines.push({ text: t("state.waitApproval"), waiting: true, runId }); continue; }
      if (help) { help = false; lines.push({ text: t("state.waitSignIn"), waiting: true, runId }); continue; }
      if (answered) { lines.push({ text: t(answered), waiting: false, runId }); answered = null; continue; }
      // Its latest note, when another row closed its stretch (a message, the other run's end) [review PJ-005].
      const last = [...this.rows].reverse().find((row) => row.kind === "work" && row.runId === runId && row.steps.length > 0);
      const step = last?.kind === "work" ? last.steps[last.steps.length - 1] : undefined;
      lines.push({ text: step?.text ?? t("state.working"), waiting: false, runId });
    }
    return lines;
  }
  // The customer's words, shown at once and marked Sending until the stream confirms them.
  addPending(clientMessageId: string, text: string, files: FileRef[] = [], point = "") {
    const existing = this.rows.find((row) => row.kind === "customer" && row.clientMessageId === clientMessageId);
    if (existing) return;
    this.push({ kind: "customer", messageId: null, clientMessageId, text, at: null, pending: true, via: "chat", files, ...(point ? { point } : {}) }, new Date().toISOString());
  }
  confirmPending(clientMessageId: string, messageId: string) {
    const index = this.rows.findIndex((row) => row.kind === "customer" && row.clientMessageId === clientMessageId);
    if (index === -1) return;
    const row = this.rows[index];
    // MG2: the same words sent from another device at the same moment took this row first; the row is that message's.
    const taken = row?.kind === "customer" && row.messageId !== null && row.messageId !== messageId;
    // The event may have come first; then it already stands in the chat and the pending copy goes (or, taken, stays the other's).
    if (this.rows.some((other, at) => at !== index && other.kind === "customer" && other.messageId === messageId)) {
      if (taken && row?.kind === "customer") row.clientMessageId = null; else this.rows.splice(index, 1);
      return;
    }
    // Taken, and this message's own copy not here yet: the other's comes back beside it, and this row is this message's.
    if (taken && row?.kind === "customer") this.push({ ...row, clientMessageId: null, pending: false }, row.at ?? new Date().toISOString());
    if (row?.kind === "customer") row.messageId = messageId;
  }
  // fair-usage: one line under a sent message ("This may use the rest of this week.").
  noteUnder(messageId: string, note: string) {
    const row = this.rows.find((item) => item.kind === "customer" && item.messageId === messageId);
    if (row?.kind === "customer") row.note = note;
  }
  dropPending(clientMessageId: string) {
    this.rows = this.rows.filter((row) => !(row.kind === "customer" && row.pending && row.clientMessageId === clientMessageId));
  }
  queued(jobId: string) { const row = this.rows.find((item) => item.kind === "queued" && item.jobId === jobId); return row?.kind === "queued" ? row : null; }
  approval(proposalId: string) { const row = this.rows.find((item) => item.kind === "approval" && item.proposalId === proposalId); return row?.kind === "approval" ? row : null; }
  plan(planId: string) { const row = this.rows.find((item) => item.kind === "plan" && item.planId === planId); return row?.kind === "plan" ? row : null; }
  report(reportId: string) { const row = this.rows.find((item) => item.kind === "report" && item.report.reportId === reportId); return row?.kind === "report" ? row : null; }
  help(helpId: string) { const row = this.rows.find((item) => item.kind === "help" && item.helpId === helpId); return row?.kind === "help" ? row : null; }
  // stuck-jobs: the open cards a run waits on (help, approval, plan), for its "Stop this job".
  waitingCards(runId: string) {
    return this.rows.filter((row): row is Extract<ChatRow, { kind: "help" | "approval" | "plan" }> =>
      (row.kind === "help" && row.runId === runId && row.closed === null)
      || (row.kind === "approval" && row.runId === runId && row.answer === null)
      || (row.kind === "plan" && row.runId === runId && row.answer === null));
  }
  peopleOffer() { return this.rows.find((row): row is Extract<ChatRow, { kind: "people_offer" }> => row.kind === "people_offer") ?? null; }
  offers(service: string) { return this.rows.filter((row): row is Extract<ChatRow, { kind: "offer" }> => row.kind === "offer" && row.service === service && row.state === "open"); }
}

// shopping slice 2: the orders a buy card lists (approval_needed.recentOrders): page text
// shown plain, 5 orders of 5 lines at most, 200 characters a line. Anything else is left out.
function recentOrdersOf(raw: unknown): { date: string; total: string | null; lines: string[] }[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((o): o is { date: string; total?: unknown; lines: unknown[] } => !!o && typeof o.date === "string" && Array.isArray(o.lines)).slice(0, 5)
    .map((o) => ({ date: o.date, total: typeof o.total === "string" ? o.total.slice(0, 200) : null, lines: o.lines.filter((l): l is string => typeof l === "string").slice(0, 5).map((l) => l.slice(0, 200)) }));
}
