import type { AgentView, AppConnection, AppsView, FileRef, FileSource, FileView, FilesList, Look, LookColor, LookMark, OrderRecord, PeoplePage, PersonEntry, PersonListItem, PersonView, RoutineTrigger, RoutineView } from "./types";
import { triggerOf } from "./workspace-state.ts";
import type { CallView } from "./phone-call";
import type { ShareLink, SharePreview } from "./share-steps";
import type { Draft, SavedSkill, ShowState, ShowStep } from "./show-me";
import type { ModelChoice, OwnKeyView } from "./model-key";
import { weekShown, type WeekView } from "./week-view.ts";
import type { AccessLogEntry, ChatStopRequest, ChatStopResponse, ChatView, DeletedKind, DeletedView, PointView, PushDeviceAdd, PushSettingsChange, PushSettingsView } from "@tallis/contracts";
import { t } from "./i18n.ts";

// show-me-once: the cell's recording, draft and skills, checked field by field (page text stays plain strings).
const strOf = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const examplesOf = (v: unknown): Record<string, string> => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === "string").map(([k, x]) => [k.slice(0, 80), (x as string).slice(0, 200)])) : {});
export function showStateOf(value: unknown): ShowState {
  const v = value as { recording?: unknown; steps?: unknown; line?: unknown } | null;
  const steps = Array.isArray(v?.steps) ? v!.steps.flatMap((s: any): ShowStep[] => (s && Number.isInteger(s.n) && typeof s.action === "string" ? [{
    n: s.n, action: s.action.slice(0, 10), label: strOf(s.label, 200), url: strOf(s.url, 2000), ...(typeof s.value === "string" ? { value: s.value.slice(0, 200) } : {}),
    ...(s.secret === true ? { secret: true } : {}), ...(s.private === true ? { private: true } : {}) }] : [])) : [];
  return { recording: v?.recording === true, steps, line: strOf(v?.line, 200), busy: false, error: "" };
}
export function draftOf(value: unknown): Draft | null {
  const d = value as Partial<Draft> | null;
  if (!d || typeof d.title !== "string" || typeof d.site !== "string" || !Array.isArray(d.steps)) return null;
  return { title: d.title.slice(0, 60), when: strOf(d.when, 200), site: d.site.slice(0, 200), steps: d.steps.filter((s): s is string => typeof s === "string").map((s) => s.slice(0, 300)), examples: examplesOf(d.examples) };
}
function savedOf(value: unknown): SavedSkill | null {
  const draft = draftOf(value);
  const v = value as { name?: unknown; parameters?: unknown } | null;
  if (!draft || typeof v?.name !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v.name)) return null;
  return { ...draft, name: v.name, parameters: Array.isArray(v.parameters) ? v.parameters.filter((p): p is string => typeof p === "string").map((p) => p.slice(0, 80)) : [] };
}

// lane telegram: the Settings row's answers, checked field by field. null: an answer of another shape.
export interface TelegramView { bot: string; linked: boolean; linkedAt?: string | null }
export interface TelegramCode { payload: string; link: string; expiresAt: string }

export function telegramViewOf(value: unknown): TelegramView | null {
  const v = value as Partial<TelegramView> | null;
  if (!v || typeof v.bot !== "string" || typeof v.linked !== "boolean") return null;
  return { bot: v.bot, linked: v.linked, ...(typeof v.linkedAt === "string" ? { linkedAt: v.linkedAt } : {}) };
}

export function telegramCodeOf(value: unknown): TelegramCode | null {
  const v = value as Partial<TelegramCode> | null;
  if (!v || typeof v.payload !== "string" || typeof v.link !== "string" || !v.link.startsWith("https://t.me/") || typeof v.expiresAt !== "string") return null;
  return { payload: v.payload, link: v.link, expiresAt: v.expiresAt };
}
const TELEGRAM_SHAPE = () => t("telegram.badAnswer");

// plans-and-upgrade: GET /plan, when well formed. { plan: null } (no plan, no limit) reads as null.
// prices-shown: a plan's monthly price in the currency the customer pays, from the plan record (the cell's plan view:
// `price`). taxOnTop: dollars with tax added where it applies (only where the sign-in site says so). A cell that sends
// only priceUsd (older) is in dollars, no tax line.
export type PlanPrice = { amount: number; currency: "usd" | "eur"; taxOnTop: boolean };
export type PlanOffer = { id: string; name: string; times: number; price: PlanPrice };
export type PlanView = {
  plan: PlanOffer & { paidBy: "beta_credit" | "trial" | "stripe"; freeUntil?: string | null };   // freeUntil: polish-small item 2
  usageStatus?: "unavailable" | "reported";
  month?: { percent: number; checkedAt: string } | null;
  week: { percent: number | null; resetsAt: string }; window: { percent: number | null; resetsAt: string | null };
  blocked: { which: "week" | "window"; resetsAt: string } | null; typicalJobsLeft: number | null; upgrade: PlanOffer | null;
  // usage-clarity: jobs like the recent ones left in the allowance that runs out first, when it resets, and whether
  // half or more of it is left. Older cells send none: then jobsLeft is null and the meter keeps its percents.
  jobsLeft: number | null; bindingResetsAt: string | null; plenty: boolean;
  // fair-usage: the allowance that runs out first, and the share left of the window or the week, whichever is lower.
  // Older cells send none (null).
  bindingWhich: "week" | "window" | null; left: { which: "week" | "window"; percent: number } | null;
  // profiles-addon (decision 66): own sign-ins for agents: included (Plan 100, 200), on (until a day once removed) or
  // off; price: Plan 20's add-on, offered on the sign-in site. Older cells send none (null).
  profiles: { state: "included" | "on" | "off"; until: string | null; price: PlanPrice | null } | null;
};
const priceOf = (o: any): PlanPrice | null => (o?.price && Number.isFinite(o.price.amount) && o.price.amount >= 0 && (o.price.currency === "usd" || o.price.currency === "eur")
  ? { amount: o.price.amount, currency: o.price.currency, taxOnTop: o.price.currency === "usd" && o.price.taxOnTop === true }
  : Number.isFinite(o?.priceUsd) ? { amount: o.priceUsd, currency: "usd", taxOnTop: false } : null);
const offerOf = (o: any): PlanOffer | null => {
  const price = priceOf(o);
  return o && typeof o.id === "string" && typeof o.name === "string" && Number.isFinite(o.times) && price ? { id: o.id, name: o.name.slice(0, 40), times: o.times, price } : null;
};
const pct = (n: any) => (Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0);
const iso = (s: any) => (typeof s === "string" && Number.isFinite(Date.parse(s)) ? s : null);
// 7q: the control plane's view, checked; never an endpoint or a key (the control plane sends neither).
export function pushViewOf(payload: any): PushSettingsView {
  const kinds = payload?.kinds;
  if (!payload || typeof payload.on !== "boolean" || !kinds || !["card", "help", "done"].every((k) => typeof kinds[k] === "boolean") || !Array.isArray(payload.devices)) {
    throw new ApiError(502, { error: t("bridge.unshowable", "settings") });
  }
  return {
    on: payload.on, kinds: { card: kinds.card, help: kinds.help, done: kinds.done }, timeZone: typeof payload.timeZone === "string" ? payload.timeZone : "UTC",
    quiet: { from: "22:00", to: "08:00" }, vapidPublicKey: typeof payload.vapidPublicKey === "string" && /^[A-Za-z0-9_-]{80,100}$/.test(payload.vapidPublicKey) ? payload.vapidPublicKey : null,
    devices: payload.devices.filter((d: any) => d && typeof d.id === "string" && (d.kind === "web" || d.kind === "fcm"))
      .map((d: any) => ({ id: d.id, kind: d.kind, label: String(d.label ?? "").slice(0, 40), addedAt: iso(d.addedAt) ?? "" })),
  };
}
export function planViewOf(payload: any): PlanView | null {
  const plan = offerOf(payload?.plan);
  if (!plan || !payload.week || !payload.window) return null;
  // Keep the wire's legacy unavailable flag: old open tabs must never infer zero Tallis meters.
  const unknownUsage = payload.usageStatus === "unavailable" || payload.usageStatus === "reported";
  const month = unknownUsage && payload.month?.status === "reported" && Number.isFinite(payload.month.percent)
    && payload.month.percent >= 0 && payload.month.percent <= 100 && iso(payload.month.checkedAt)
    ? { percent: Math.round(payload.month.percent), checkedAt: payload.month.checkedAt as string } : null;
  const blocked = !unknownUsage && payload.blocked && (payload.blocked.which === "week" || payload.blocked.which === "window") && iso(payload.blocked.resetsAt)
    ? { which: payload.blocked.which, resetsAt: payload.blocked.resetsAt } : null;
  return {
    // upgrade-at-limit: trial and stripe plans are upgraded on the sign-in site, never in the cell.
    plan: { ...plan, paidBy: payload.plan.paidBy === "stripe" || payload.plan.paidBy === "trial" ? payload.plan.paidBy : "beta_credit",
      freeUntil: payload.plan.paidBy === "stripe" ? null : iso(payload.plan.freeUntil) },
    ...(unknownUsage ? { usageStatus: month ? "reported" as const : "unavailable" as const, month } : {}),
    week: { percent: unknownUsage ? null : pct(payload.week.percent), resetsAt: unknownUsage ? "" : iso(payload.week.resetsAt) ?? "" },
    window: { percent: unknownUsage ? null : pct(payload.window.percent), resetsAt: unknownUsage ? null : iso(payload.window.resetsAt) },
    blocked, typicalJobsLeft: unknownUsage ? null : Number.isSafeInteger(payload.typicalJobsLeft) ? Math.max(0, payload.typicalJobsLeft) : 0, upgrade: offerOf(payload.upgrade),
    jobsLeft: !unknownUsage && Number.isSafeInteger(payload.jobsLeft) ? Math.max(0, payload.jobsLeft) : null, bindingResetsAt: unknownUsage ? null : iso(payload.bindingResetsAt), plenty: !unknownUsage && payload.plenty === true,
    bindingWhich: !unknownUsage && (payload.bindingWhich === "week" || payload.bindingWhich === "window") ? payload.bindingWhich : null,
    left: !unknownUsage && payload.left && (payload.left.which === "week" || payload.left.which === "window") && Number.isFinite(payload.left.percent)
      ? { which: payload.left.which, percent: pct(payload.left.percent) } : null,
    profiles: ["included", "on", "off"].includes(payload.profiles?.state)
      ? { state: payload.profiles.state, until: payload.profiles.state === "on" ? iso(payload.profiles.until) : null, price: priceOf(payload.profiles) } : null,
  };
}
import type { TableColumn, TableRow, TableRowsPage, TableView, BrainImportPreview, ContactsImportPreview, ContactsImportResult, BrainImportResult, BrainPage, BrainPageEdit, BrainPageSummary, BrainPageType, BrainView, BrowserNavRequest, ImportItemKind, OldChatHitView, OldChatsImportView, OldChatsService, MemoryImportConfirm, MemoryImportItem, MemoryImportPreview, MemoryImportResult, BrowserTabs, ChatEvent, ChatSendResponse, CustomerMailView, MailSettingsView, MemoryItem, MemoryKey, OnboardingAnswers, OnboardingResult, OnboardingView, Suggestion, SuggestionKind } from "@tallis/contracts";

// share-result: a link the cell made on the sign-in site (an https page there, or the local one in tests).
export function shareLinkShown(r: any): ShareLink | null {
  if (!r || typeof r.shareId !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(r.shareId) || typeof r.url !== "string" || typeof r.jobId !== "string" || typeof r.createdAt !== "string") return null;
  let url: URL;
  try { url = new URL(r.url); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.pathname !== `/s/${r.shareId}`) return null;
  return { shareId: r.shareId, url: url.href, jobId: r.jobId, createdAt: r.createdAt, opens: Number.isInteger(r.opens) && r.opens >= 0 ? r.opens : 0 };
}

// 7e: what the cell sends, each field checked; anything else is not shown.
const SUGGESTION_KINDS: readonly SuggestionKind[] = ["profile", "find", "research", "message", "question", "help", "email"];
const MEMORY_KEYS: readonly MemoryKey[] = ["profile.role", "profile.target", "profile.place", "profile.helpWith"];
export function suggestionsShown(payload: any, max: number): Suggestion[] | null {
  if (!Array.isArray(payload)) return null;
  const ok = (s: any) => s && typeof s.id === "string" && SUGGESTION_KINDS.includes(s.kind) && typeof s.title === "string"
    && (s.prefill === null || typeof s.prefill === "string") && typeof s.getsBack === "string" && typeof s.approvalLine === "boolean";
  if (!payload.every(ok)) return null;
  return payload.slice(0, max).map(({ id, kind, title, prefill, getsBack, approvalLine }: Suggestion) => ({ id, kind, title, prefill, getsBack, approvalLine }));
}
// 7g: the brain's list and pages as the cell sent them, checked field by field; anything else is not shown.
const BRAIN_TYPES: readonly BrainPageType[] = ["person", "company", "note", "finding"];
const isSummary = (p: any) => p && typeof p.slug === "string" && /^(people|companies|notes|findings)\/[a-z0-9][a-z0-9-]{0,79}$/.test(p.slug)
  && BRAIN_TYPES.includes(p.type) && typeof p.title === "string" && (p.origin === "learned" || p.origin === "imported")
  && typeof p.updatedAt === "string" && Number.isInteger(p.revision) && Number.isInteger(p.bytes);
const summaryOf = ({ slug, type, title, origin, updatedAt, revision, bytes }: BrainPageSummary): BrainPageSummary => ({ slug, type, title, origin, updatedAt, revision, bytes });
export function brainShown(payload: any): BrainView | null {
  if (!payload || !Array.isArray(payload.pages) || !payload.pages.every(isSummary) || !Number.isInteger(payload.total)) return null;
  return { pages: payload.pages.map(summaryOf), total: payload.total, caps: { pages: Number(payload.caps?.pages) || 0, pageBytes: Number(payload.caps?.pageBytes) || 0 } };
}
export function brainPageShown(payload: any): BrainPage | null {
  if (!isSummary(payload) || !Array.isArray(payload.aliases) || !Array.isArray(payload.sources) || typeof payload.summary !== "string"
    || typeof payload.body !== "string" || !Array.isArray(payload.timeline)) return null;
  const strings = (list: unknown[]) => list.filter((x): x is string => typeof x === "string");
  const timeline = payload.timeline.filter((e: any) => e && typeof e.date === "string" && typeof e.source === "string" && typeof e.text === "string")
    .map(({ date, source, text }: any) => ({ date, source, text }));
  return { ...summaryOf(payload), aliases: strings(payload.aliases), sources: strings(payload.sources), summary: payload.summary, body: payload.body, timeline };
}

// 7h: tables and rows as the cell sent them, checked field by field; anything else is not shown.
const TABLE_TYPES = ["text", "number", "date", "link", "choice", "person"];
const isColumn = (c: any) => c && typeof c.key === "string" && typeof c.name === "string" && TABLE_TYPES.includes(c.type) && (c.choices === undefined || (Array.isArray(c.choices) && c.choices.every((x: unknown) => typeof x === "string")));
export function tableShown(t: any): TableView | null {
  if (!t || typeof t.tableId !== "string" || !/^tbl_[a-f0-9]{24}$/.test(t.tableId) || typeof t.name !== "string" || !Array.isArray(t.columns) || !t.columns.every(isColumn)
    || !Number.isInteger(t.rows) || !(t.builtIn === null || t.builtIn === "contacts") || !Number.isInteger(t.revision)) return null;
  return { tableId: t.tableId, name: t.name, columns: t.columns.map(({ key, name, type, choices }: TableColumn) => ({ key, name, type, ...(choices ? { choices } : {}) })), rows: t.rows, builtIn: t.builtIn, createdAt: String(t.createdAt), updatedAt: String(t.updatedAt), revision: t.revision };
}
const rowShown = (r: any): TableRow | null => (r && typeof r.rowId === "string" && /^row_[a-f0-9]{24}$/.test(r.rowId) && r.cells && typeof r.cells === "object" && typeof r.source === "string" && Number.isInteger(r.revision)
  ? { rowId: r.rowId, cells: Object.fromEntries(Object.entries(r.cells).filter(([, v]) => v === null || typeof v === "string" || typeof v === "number")) as TableRow["cells"], source: r.source, updatedAt: String(r.updatedAt), revision: r.revision } : null);
const tablePath = (id: string) => { if (!/^tbl_[a-f0-9]{24}$/.test(id)) throw new ApiError(400, { error: t("bridge.notTable") }); return `/tables/${id}`; };
const rowPath = (id: string) => { if (!/^row_[a-f0-9]{24}$/.test(id)) throw new ApiError(400, { error: t("bridge.notRow") }); return id; };
// people-track: a person's timeline, checked field by field (every word is shown as text only).
const PERSON_DAY = /^\d{4}-\d{2}-\d{2}$/;
const KINDS: readonly PersonEntry["kind"][] = ["drafted", "waiting", "declined", "sent", "invited", "unsure", "reply"];
export function personShown(p: any): PersonView | null {
  if (!p || typeof p.rowId !== "string" || !/^row_[a-f0-9]{24}$/.test(p.rowId) || !Array.isArray(p.entries)) return null;
  const day = (v: unknown) => (typeof v === "string" && PERSON_DAY.test(v) ? v : null);
  const str = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : null);
  return {
    rowId: p.rowId, revision: Number.isInteger(p.revision) ? p.revision : 0, person: str(p.person, 200) ?? "", profileUrl: typeof p.profileUrl === "string" && /^https?:\/\//.test(p.profileUrl) ? p.profileUrl : null,
    stage: str(p.stage, 40), notes: str(p.notes, 1000), waiting: p.waiting === true, waitingSince: day(p.waitingSince), invitedOnly: p.invitedOnly === true, yourTurn: p.yourTurn === true, lastReply: day(p.lastReply), followUp: day(p.followUp),
    entries: p.entries.filter((e: any) => e && day(e.day) && KINDS.includes(e.kind)).slice(0, 500)
      .map((e: any) => ({ day: e.day, kind: e.kind, ...(typeof e.text === "string" ? { text: e.text.slice(0, 10_000) } : {}), ...(typeof e.receiptId === "string" ? { receiptId: e.receiptId.slice(0, 80) } : {}) })),
  };
}

// people-entry: a page of the People list, each line checked like a person (dates only, short words).
export function peoplePageShown(page: any): PeoplePage | null {
  if (!page || !Array.isArray(page.people) || !Number.isInteger(page.total)) return null;
  const day = (v: unknown) => (typeof v === "string" && PERSON_DAY.test(v) ? v : null);
  const str = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : null);
  const people = page.people.filter((p: any) => p && typeof p.rowId === "string" && /^row_[a-f0-9]{24}$/.test(p.rowId)).slice(0, 500).map((p: any): PersonListItem => ({
    rowId: p.rowId, person: str(p.person, 200) ?? "", stage: str(p.stage, 40), lastDate: day(p.lastDate), waiting: p.waiting === true, waitingSince: day(p.waitingSince), invitedOnly: p.invitedOnly === true,
    yourTurn: p.yourTurn === true, lastReply: day(p.lastReply), followUp: day(p.followUp), due: p.due === true,
  }));
  return { people, total: page.total, next: typeof page.next === "string" && /^row_[a-f0-9]{24}$/.test(page.next) ? page.next : null };
}

// A page's address: its two checked parts, each URL-encoded.
function brainPath(slug: string): string {
  const m = /^(people|companies|notes|findings)\/([a-z0-9][a-z0-9-]{0,79})$/.exec(slug);
  if (!m) throw new ApiError(400, { error: t("bridge.notPage") });
  return `${m[1]}/${encodeURIComponent(m[2]!)}`;
}

export function memoryShown(payload: any): MemoryItem[] | null {
  if (!Array.isArray(payload)) return null;
  const ok = (m: any) => m && typeof m.id === "string" && (m.key === null || MEMORY_KEYS.includes(m.key)) && typeof m.text === "string"
    && m.origin === "you_said" && (m.source === "welcome" || m.source === "memory_view" || m.source === "import") && typeof m.createdAt === "string"
    && typeof m.updatedAt === "string" && Number.isSafeInteger(m.revision);
  if (!payload.every(ok)) return null;
  // memory-share: missing or "web" shows as usable; any other value as only for Tallis, like the cell (fail closed).
  return payload.map(({ id, key, text, origin, source, createdAt, updatedAt, revision, share }: MemoryItem) => ({ id, key, text, origin, source, createdAt, updatedAt, revision, ...(share === undefined || share === "web" ? {} : { share: "private" as const }) }));
}

// lane memory-learns: GET /memory/learned as the cell sends it; an item that does not fit is left out.
export type LearnedItem = { id: string; text: string; jobId: string; createdAt: string; shownAt: string | null };
export type LearnedList = { on: boolean; items: LearnedItem[] };
export function learnedShown(payload: any): LearnedList | null {
  if (!payload || typeof payload.on !== "boolean" || !Array.isArray(payload.items)) return null;
  const items = payload.items.filter((m: any) => m && typeof m.id === "string" && /^lrn_[a-f0-9]{20}$/.test(m.id) && typeof m.text === "string" && m.text.trim()
    && typeof m.jobId === "string" && typeof m.createdAt === "string")
    .map((m: any) => ({ id: m.id, text: m.text, jobId: m.jobId, createdAt: m.createdAt, shownAt: typeof m.shownAt === "string" ? m.shownAt : null }));
  return { on: payload.on, items };
}

// 7i: an import preview as the cell sends it, each item checked; an item that does not fit is left out of the card.
const IMPORT_KINDS: readonly ImportItemKind[] = ["profile", "preference", "person", "company", "project", "note"];
export function memoryImportShown(payload: any): MemoryImportPreview | null {
  if (!payload || typeof payload.importId !== "string" || !/^mimp_[a-f0-9]{24}$/.test(payload.importId) || !Array.isArray(payload.items)) return null;
  const items = payload.items.filter((i: any) => i && typeof i.id === "string" && /^it_\d{1,3}$/.test(i.id) && IMPORT_KINDS.includes(i.kind)
    && typeof i.text === "string" && (i.title === null || typeof i.title === "string") && (i.date === null || typeof i.date === "string"))
    .slice(0, 200)
    .map((i: any): MemoryImportItem => ({ id: i.id, kind: i.kind, title: i.title, text: i.text, date: i.date, sensitive: i.sensitive === true, canAlways: i.canAlways === true }));
  const d = payload.dropped ?? {};
  return { importId: payload.importId, items, dropped: { secrets: Number(d.secrets) || 0, rules: Number(d.rules) || 0, overCap: Number(d.overCap) || 0 },
    memoryRoom: Number(payload.memoryRoom) || 0, expiresAt: String(payload.expiresAt ?? "") };
}

// 7k: an old-chats import as the cell sends it, each field checked.
const OLD_SERVICES: readonly OldChatsService[] = ["chatgpt", "claude", "grok", "perplexity"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
export function oldChatsImportShown(p: any): OldChatsImportView | null {
  if (!p || typeof p.importId !== "string" || !/^oimp_[a-f0-9]{24}$/.test(p.importId) || !["reading", "ready", "done", "failed"].includes(p.state)) return null;
  const s = p.skipped ?? {};
  return {
    importId: p.importId, state: p.state, service: OLD_SERVICES.includes(p.service) ? p.service : null,
    chats: count(p.chats), messages: count(p.messages),
    from: typeof p.from === "string" && DAY.test(p.from) ? p.from : null, to: typeof p.to === "string" && DAY.test(p.to) ? p.to : null,
    skipped: { attachments: count(s.attachments), unreadable: count(s.unreadable), overCap: count(s.overCap) },
    error: typeof p.error === "string" ? p.error.slice(0, 300) : null, createdAt: String(p.createdAt ?? ""),
    expiresAt: typeof p.expiresAt === "string" ? p.expiresAt : null,
  };
}
export function oldChatHitShown(h: any): OldChatHitView | null {
  if (!h || typeof h.chatId !== "string" || !/^och_[a-f0-9]{24}$/.test(h.chatId) || !OLD_SERVICES.includes(h.service) || typeof h.title !== "string" || typeof h.excerpt !== "string") return null;
  return { chatId: h.chatId, importId: String(h.importId ?? ""), service: h.service, title: h.title.slice(0, 200), date: typeof h.date === "string" && DAY.test(h.date) ? h.date : null, excerpt: h.excerpt.slice(0, 600) };
}

// make-it-yours: the cell's look, each field checked.
const LOOK_NAME_MAX = 24;
const LOOK_HEX = /^#[0-9a-f]{6}$/;
const LOOK_ID = /^[a-z]{1,16}$/;
// Only the path letters the cell writes (moves, lines, numbers): nothing else reaches an SVG attribute.
const LOOK_PATH = /^[MLZ0-9 .-]{1,4000}$/;

const colorShown = (c: any): LookColor | null => c && LOOK_ID.test(c.id) && LOOK_HEX.test(c.hex) ? { id: c.id, hex: c.hex } : null;
const markShown = (m: any): LookMark | null => m && LOOK_ID.test(m.id) && LOOK_PATH.test(m.path) ? { id: m.id, path: m.path } : null;

// The cell's answer, each field checked; null when it is not a look this page can show (an older cell answers 404).
// review-ask: the run the review line sits under and its https link; null while there is no line.
export interface ReviewAsk { runId: string; url: string }
// cohorts: the disappointment question's answers (cell/server/ellis-ask.mjs ELLIS_ANSWERS).
export const ELLIS_ANSWERS = ["very", "somewhat", "not", "gone"] as const;
export type EllisAnswer = (typeof ELLIS_ANSWERS)[number];
export function reviewAskShown(payload: any): ReviewAsk | null {
  if (!payload || typeof payload.runId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(payload.runId) || typeof payload.url !== "string") return null;
  try { return new URL(payload.url).protocol === "https:" ? { runId: payload.runId, url: payload.url } : null; } catch { return null; }
}

export function lookShown(payload: any): Look | null {
  if (!payload || typeof payload !== "object") return null;
  const color = colorShown(payload.color);
  const mark = markShown(payload.mark);
  const name = typeof payload.name === "string" ? payload.name.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, LOOK_NAME_MAX) : "";
  if (!color || !mark || !name || !LOOK_HEX.test(payload.color.onDark) || !LOOK_HEX.test(payload.color.soft)) return null;
  const colors = Array.isArray(payload.choices?.colors) ? payload.choices.colors.slice(0, 40).map(colorShown).filter(Boolean) as LookColor[] : [];
  const marks = Array.isArray(payload.choices?.marks) ? payload.choices.marks.slice(0, 40).map(markShown).filter(Boolean) as LookMark[] : [];
  return {
    name, mark, custom: payload.custom === true, introClosed: payload.introClosed === true,
    color: { ...color, onDark: payload.color.onDark, soft: payload.color.soft },
    firstDoneRunId: typeof payload.firstDoneRunId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(payload.firstDoneRunId) ? payload.firstDoneRunId : null,
    choices: { colors, marks },
  };
}
// make-it-yours: a PATCH and a shuffle answer the look without the choices; the shell keeps the ones it has.
function lookOrThrow(payload: any): Look {
  const look = lookShown(payload);
  if (!look) throw new ApiError(502, { error: t("bridge.unshowable", "look") });
  return look;
}
// named-agents lane: an agent as the cell sends it, each field checked (an id like a2, a name of 1 to 40 characters).
export function agentShown(payload: any): AgentView | null {
  if (!payload || typeof payload !== "object" || typeof payload.id !== "string" || !/^a[1-9][0-9]{0,2}$/.test(payload.id)) return null;
  if (typeof payload.name !== "string" || !payload.name || Array.from(payload.name).length > 40 || typeof payload.createdAt !== "string") return null;
  // 7r: the job and the instructions, each checked; anything else is left out.
  const job = typeof payload.job === "string" && payload.job && Array.from(payload.job).length <= 200 ? payload.job : null;
  const lines = Array.isArray(payload.instructions) && payload.instructions.length <= 20
    ? payload.instructions.filter((line: any) => line && typeof line.text === "string" && line.text && Array.from(line.text).length <= 300 && typeof line.followed === "boolean")
      .map((line: any) => ({ text: line.text, followed: line.followed, ...(!line.followed && typeof line.why === "string" ? { why: line.why.slice(0, 200) } : {}) }))
    : [];
  // model-choice lane: the model the agent picked (absent: Automatic).
  const modelId = typeof payload.modelId === "string" && /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9.:_-]{0,95}$/i.test(payload.modelId) ? payload.modelId : null;
  return { id: payload.id, name: payload.name, createdAt: payload.createdAt, ...(job ? { job } : {}), ...(lines.length ? { instructions: lines } : {}), ...(modelId ? { modelId } : {}),
    ...(payload.ownProfile === true && payload.id !== "a1" ? { ownProfile: true as const } : {}) };
}

// model-choice lane: GET /chat/models and the own key's state, each field checked; null for another shape.
export function ownKeyOf(value: unknown): OwnKeyView | null {
  const v = value as Partial<OwnKeyView> | null;
  return v && typeof v.set === "boolean" && typeof v.zdr === "boolean" ? { set: v.set, zdr: v.zdr, offered: v.offered === true } : null;
}
export function modelsOf(value: unknown): { models: ModelChoice[]; ownKey: OwnKeyView } | null {
  const v = value as { models?: unknown; ownKey?: unknown } | null;
  const ownKey = ownKeyOf(v?.ownKey);
  if (!v || !Array.isArray(v.models) || !ownKey) return null;
  const models = v.models.filter((m: any) => m && typeof m.id === "string" && m.id.length <= 160 && typeof m.name === "string" && m.name && m.name.length <= 60)
    .map((m: any) => ({ id: m.id as string, name: m.name as string, usage: typeof m.usage === "number" && Number.isFinite(m.usage) && m.usage > 0 ? m.usage : null }));
  return { models, ownKey };
}
// lane chats (7m): a chat as the cell sends it, each field checked.
// task-first (7m): a task the person pinned or archived says so (only true travels).
export function chatShown(payload: any): ChatView | null {
  if (!payload || typeof payload !== "object" || typeof payload.id !== "string" || !/^c[1-9][0-9]{0,3}$/.test(payload.id)) return null;
  if (typeof payload.agentId !== "string" || !/^a[1-9][0-9]{0,2}$/.test(payload.agentId)) return null;
  if (typeof payload.name !== "string" || !payload.name || Array.from(payload.name).length > 40) return null;
  if (!["customer", "first_message", "generated", "none"].includes(payload.named) || typeof payload.createdAt !== "string" || typeof payload.lastAt !== "string") return null;
  return { id: payload.id, agentId: payload.agentId, name: payload.name, named: payload.named, createdAt: payload.createdAt, lastAt: payload.lastAt, empty: payload.empty === true,
    ...(payload.pinned === true ? { pinned: true as const } : {}), ...(payload.archived === true ? { archived: true as const } : {}) };
}
export function agentsShown(payload: any): AgentView[] | null {
  // A moved cell can retain the AgentStore's full MAX_STORED list even though creation is capped much lower.
  if (!payload || !Array.isArray(payload.agents) || payload.agents.length > 200) return null;
  const list = payload.agents.map(agentShown);
  return list.every((agent: AgentView | null) => agent !== null) ? list : null;
}

// 7d: the email settings as the cell sends them, each field checked; anything else is not shown.
export function mailSettingsShown(payload: any): MailSettingsView | null {
  if (!payload || typeof payload !== "object") return null;
  const { address, allowed, pending, notices, mail } = payload;
  if (address !== null && typeof address !== "string") return null;
  if (!Array.isArray(allowed) || !allowed.every((a) => a && typeof a.address === "string" && typeof a.addedAt === "string")) return null;
  if (!Array.isArray(pending) || !pending.every((p) => p && typeof p.address === "string" && typeof p.phrase === "string" && typeof p.expiresAt === "string")) return null;
  return {
    // contract 7f: "none" until the agent has an address; an older cell sends none (mailState reads the address).
    ...(mail === "none" || mail === "on" ? { mail } : {}),
    address,
    allowed: allowed.map(({ address, addedAt }: any) => ({ address, addedAt })),
    pending: pending.map(({ address, phrase, expiresAt }: any) => ({ address, phrase, expiresAt })),
    // A cell from before notices sends none: the panel then shows no switch.
    ...(notices && typeof notices === "object" && typeof notices.on === "boolean" && (notices.to === null || typeof notices.to === "string")
      ? { notices: { on: notices.on, to: notices.to } } : {}),
  };
}

// Connections lane (decision 21): the Connections tab as the cell sends it (GET /site/connections). One card per
// platform; every field checked, anything else is not shown. A card's words come from the cell, never from HTML.
export type SiteService = "wordpress" | "woocommerce";
export const SITE_SERVICES: readonly SiteService[] = ["wordpress", "woocommerce"];
export type SiteCardStatus = "connected" | "disconnected" | "reconnect-needed" | "connecting" | "restricted" | "unable-to-check";
const CARD_STATUSES: readonly string[] = ["connected", "disconnected", "reconnect-needed", "connecting", "restricted", "unable-to-check"];
export type SiteCard = { service: SiteService; status: SiteCardStatus; address: string | null; account: string | null; checkedAt: string | null;
  message: string | null; byOperator: boolean; expiresAt: string | null };
export type ConnectionsView = { cards: SiteCard[]; canConnect: boolean; dismissed: SiteService[] };
const textOrNull = (v: unknown, max = 500) => (v === null || v === undefined ? null : typeof v === "string" && v.length <= max ? v : undefined);
export const isSiteService = (v: unknown): v is SiteService => typeof v === "string" && (SITE_SERVICES as readonly string[]).includes(v);
export function connectionsShown(payload: any): ConnectionsView | null {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.cards) || payload.cards.length > SITE_SERVICES.length) return null;
  const cards: SiteCard[] = [];
  for (const c of payload.cards) {
    if (!c || typeof c !== "object" || !isSiteService(c.service) || !CARD_STATUSES.includes(c.status) || cards.some((x) => x.service === c.service)) return null;
    const fields = { address: textOrNull(c.address, 300), account: textOrNull(c.account, 80), checkedAt: textOrNull(c.checkedAt, 40), message: textOrNull(c.message), expiresAt: textOrNull(c.expiresAt, 40) };
    if (Object.values(fields).some((v) => v === undefined)) return null;
    cards.push({ service: c.service, status: c.status, ...(fields as { [K in keyof typeof fields]: string | null }), byOperator: c.byOperator === true });
  }
  const dismissed = Array.isArray(payload.dismissed) ? payload.dismissed.filter(isSiteService) : [];
  return { cards, canConnect: payload.canConnect === true, dismissed };
}

// google-connect lane: the calendar and files card as the cell sends it (GET /account/connection). Every field checked.
export type AccountStatus = "connected" | "disconnected" | "reconnect-needed" | "connecting";
export type AccountCard = { status: AccountStatus; account: string | null; checkedAt: string | null; message: string | null; missing: string[]; canConnect: boolean };
const ACCOUNT_STATUSES: readonly string[] = ["connected", "disconnected", "reconnect-needed", "connecting"];
export function accountShown(payload: any): AccountCard | null {
  if (!payload || typeof payload !== "object" || payload.service !== "account" || !ACCOUNT_STATUSES.includes(payload.status)) return null;
  const fields = { account: textOrNull(payload.account, 200), checkedAt: textOrNull(payload.checkedAt, 40), message: textOrNull(payload.message) };
  if (Object.values(fields).some((v) => v === undefined)) return null;
  const missing = Array.isArray(payload.missing) ? payload.missing.filter((m: unknown): m is string => typeof m === "string" && m.length <= 40).slice(0, 4) : [];
  return { status: payload.status, ...(fields as { [K in keyof typeof fields]: string | null }), missing, canConnect: payload.canConnect === true };
}

// mcp-client: the connected apps as the cell sends them (GET /connectors). Every field checked; anything else: null.
const APP_STATUSES: readonly string[] = ["connected", "disconnected", "reconnect-needed", "connecting"];
const SERVER_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
export function appsShown(payload: any): AppsView | null {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.apps) || payload.apps.length > 50) return null;
  const apps: AppConnection[] = [];
  for (const a of payload.apps) {
    if (!a || typeof a.serverId !== "string" || !SERVER_ID.test(a.serverId) || typeof a.name !== "string" || !a.name || a.name.length > 260 || !APP_STATUSES.includes(a.status)) return null;
    const f = { about: textOrNull(a.about, 200), address: textOrNull(a.address, 260), checkedAt: textOrNull(a.checkedAt, 40), message: textOrNull(a.message, 300) };
    if (Object.values(f).some((v) => v === undefined)) return null;
    apps.push({ serverId: a.serverId, name: a.name, about: f.about ?? "", custom: a.custom === true, status: a.status, address: f.address ?? null, checkedAt: f.checkedAt ?? null, message: f.message ?? null });
  }
  return { canConnect: payload.canConnect === true, apps };
}

// access lane (decision 23): "What Tallis can use" as the cell sends it (GET /site/access). Every field checked; a
// receipt shows kind, state and time only.
export type AccessSiteStatus = "signed-in" | "kept" | "signed-out" | "warning" | "no-sign-in";
export type AccessSite = { site: string; status: AccessSiteStatus; checkedAt: string | null; removedAt: string | null;
  // trust-small (NA-07): agent, the name of the agent whose job it was (the cell sends it once the customer has two).
  actions: { kind: string; state: string; at: string | null; agent?: string }[];
  // history lane (decision 27): pages worked there, the last visit, and the customer's allow (since when, how).
  visits: number; lastVisitAt: string | null; allowed: { at: string | null; how: "card" | "pasted" | "in-use" } | null };
export type ResearchSite = { site: string; pages: number; lastAt: string };
export type AccessView = { sites: AccessSite[]; research: ResearchSite[]; email: { address: string; allowed: string[] } | null; connections: ConnectionsView | null };
const SITE_KEY = /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/;
export function accessShown(payload: any): AccessView | null {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.sites) || payload.sites.length > 200) return null;
  const sites: AccessSite[] = [];
  for (const s of payload.sites) {
    if (!s || typeof s.site !== "string" || !SITE_KEY.test(s.site) || !["signed-in", "kept", "signed-out", "warning", "no-sign-in"].includes(s.status) || !Array.isArray(s.actions)) return null;
    const checkedAt = textOrNull(s.checkedAt, 40); const removedAt = textOrNull(s.removedAt, 40);
    if (checkedAt === undefined || removedAt === undefined) return null;
    const actions = s.actions.slice(0, 3).filter((a: any) => a && typeof a.kind === "string" && a.kind.length <= 40 && typeof a.state === "string" && a.state.length <= 20)
      .map((a: any) => ({ kind: a.kind, state: a.state, at: typeof a.at === "string" && a.at.length <= 40 ? a.at : null,
        ...(typeof a.agent === "string" && a.agent.trim() && a.agent.length <= 40 ? { agent: a.agent.trim() } : {}) }));
    const lastVisitAt = textOrNull(s.lastVisitAt, 40);
    if (lastVisitAt === undefined) return null;
    const a = s.allowed;
    const allowed = a && typeof a === "object" && ["card", "pasted", "in-use"].includes(a.how) ? { at: typeof a.at === "string" && a.at.length <= 40 ? a.at : null, how: a.how } : null;
    sites.push({ site: s.site, status: s.status, checkedAt, removedAt, actions, visits: Number.isInteger(s.visits) && s.visits >= 0 ? s.visits : 0, lastVisitAt, allowed });
  }
  const research: ResearchSite[] = (Array.isArray(payload.research) ? payload.research : []).slice(0, 500)
    .filter((r: any) => r && typeof r.site === "string" && SITE_KEY.test(r.site) && typeof r.lastAt === "string" && r.lastAt.length <= 40)
    .map((r: any) => ({ site: r.site, pages: Number.isInteger(r.pages) && r.pages >= 0 ? r.pages : 0, lastAt: r.lastAt }));
  const e = payload.email;
  const email = e && typeof e.address === "string" && e.address.length <= 254 && Array.isArray(e.allowed)
    ? { address: e.address, allowed: e.allowed.filter((a: unknown): a is string => typeof a === "string" && a.length <= 254).slice(0, 20) } : null;
  const connections = payload.connections === null || payload.connections === undefined ? null : connectionsShown(payload.connections);
  if (payload.connections && connections === null) return null;
  return { sites, research, email, connections };
}

// files lane: a file ref as the cell sends it (the same check as workspace-state.ts: modules node tests load import
// nothing at run time from each other).
const FILE_ID = /^file_[a-f0-9]{24}$/;
function fileRefOf(value: unknown): FileRef | null {
  const f = value as Partial<FileRef> | null;
  if (!f || typeof f.fileId !== "string" || !FILE_ID.test(f.fileId) || typeof f.name !== "string" || f.name.length > 512
    || typeof f.contentType !== "string" || f.contentType.length > 200 || typeof f.bytes !== "number" || !Number.isSafeInteger(f.bytes) || f.bytes < 0) return null;
  return { fileId: f.fileId, name: f.name, contentType: f.contentType, bytes: f.bytes };
}
// files lane: a file and the file list as the cell sends them (GET /files), each field checked.
export function fileViewShown(f: any): FileView | null {
  const ref = fileRefOf(f);
  if (!ref || !["image", "document", "other"].includes(f.kind) || typeof f.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(f.sha256)
    || !["uploaded", "made", "downloaded", "email"].includes(f.source) || !(f.runId === null || typeof f.runId === "string")
    || !(f.origin === undefined || (typeof f.origin === "string" && f.origin.length <= 260))
    || typeof f.createdAt !== "string" || typeof f.updatedAt !== "string") return null;
  return { ...ref, kind: f.kind, sha256: f.sha256, source: f.source as FileSource, ...(typeof f.origin === "string" ? { origin: f.origin } : {}), runId: f.runId, createdAt: f.createdAt, updatedAt: f.updatedAt };
}
export function filesShown(payload: any): FilesList | null {
  if (!payload || !Array.isArray(payload.files) || payload.files.length > 5000 || !payload.usage) return null;
  // One file this page cannot show is left out; it never hides the others (review F6).
  const files = payload.files.map(fileViewShown).filter((f: FileView | null): f is FileView => f !== null);
  const u = payload.usage;
  const n = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (![u.files, u.bytes, u.maxFiles, u.maxBytes, u.maxFileBytes].every(n)) return null;
  return { files, usage: { files: u.files, bytes: u.bytes, maxFiles: u.maxFiles, maxBytes: u.maxBytes, maxFileBytes: u.maxFileBytes } };
}

// The cell's mail ids (cell/server: GET /mail/:mailId).
const MAIL_ID = /^[A-Za-z0-9_]{1,64}$/;
export type MailViewShown = Pick<CustomerMailView, "mailId" | "from" | "to" | "cc" | "subject" | "date" | "text" | "kind">;
const isText = (value: unknown): value is string => typeof value === "string";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
export function mailViewShown(payload: any): MailViewShown | null {
  if (!payload || typeof payload !== "object") return null;
  const { mailId, from, to, cc, subject, date, text, kind } = payload;
  if (![mailId, from, subject, date, text, kind].every(isText) || !isTextList(to) || !isTextList(cc)) return null;
  return { mailId, from, to: [...to], cc: [...cc], subject, date, text, kind: kind as MailViewShown["kind"] };
}

// THE ONE TRANSPORT (contract 7b). The page talks only to the cell's customer routes, same origin,
// with the customer session as a Bearer header. The session is never put in a URL, a log line or an
// error message. It comes from POST /login (a one-time code) or, for tests and old links, once through
// the address-bar fragment, and lives in localStorage so this device stays signed in until Log out
// [cell round 5].
export const SESSION_KEY = "tallis.customerSession";
const RECONNECT_MS = [250, 500, 1000, 2000, 5000];
// chat-speed: the cell pings every 20 s; no byte for 45 s means the stream is dead. "Connection lost" waits 5 s.
const STREAM_IDLE_MS = 45_000;
const OFFLINE_NOTICE_MS = 5_000;
const STREAM_STABLE_MS = 1_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Win = { location: { pathname: string; search: string; hash: string; replace(url: string): void }; history: Pick<History, "replaceState" | "state">; localStorage: Store };

// Reads `#session=...` once, keeps it in localStorage and takes it out of the address bar. The
// session is used only once the address bar no longer shows it: if scrubbing fails, the page tries
// location.replace to the scrubbed address and then fails closed, without storing or using it.
export function takeSession(win: Win = window): string | null {
  const params = new URLSearchParams(win.location.hash.slice(1));
  const fromUrl = params.get("session");
  if (fromUrl !== null) {
    params.delete("session");
    const rest = params.toString();
    const scrubbed = `${win.location.pathname}${win.location.search}${rest ? `#${rest}` : ""}`;
    let clean = false;
    try { win.history.replaceState(win.history.state, "", scrubbed); clean = !new URLSearchParams(win.location.hash.slice(1)).has("session"); }
    catch { clean = false; }
    if (!clean) {
      try { win.location.replace(scrubbed); } catch { /* nothing more the page can do */ }
      forgetSession(win);
      return null;
    }
    if (fromUrl) { try { win.localStorage.setItem(SESSION_KEY, fromUrl); } catch { return fromUrl; } }
  }
  try { return win.localStorage.getItem(SESSION_KEY) || null; } catch { return fromUrl || null; }
}
// agent-drivable: a sign-in link `#code=XXXX-XXXX-XXXX` (a test login, cell/server/session-keys.mjs mint-agent-test)
// logs in at once with that one-time code. The code leaves the address bar before it is used, and is never kept.
export function takeLinkCode(win: Win = window): string | null {
  const params = new URLSearchParams(win.location.hash.slice(1));
  const code = params.get("code");
  if (code === null) return null;
  params.delete("code");
  const rest = params.toString();
  try { win.history.replaceState(win.history.state, "", `${win.location.pathname}${win.location.search}${rest ? `#${rest}` : ""}`); } catch { return null; }
  if (new URLSearchParams(win.location.hash.slice(1)).has("code")) return null;
  return /^[0-9A-Za-z]{4}-?[0-9A-Za-z]{4}-?[0-9A-Za-z]{4}$/.test(code.trim()) ? code.trim() : null;
}
export function forgetSession(win: Pick<Win, "localStorage"> = window) { try { win.localStorage.removeItem(SESSION_KEY); } catch { /* nothing to forget */ } }
// retention-mails: a nudge mail's link `#ask=<words>` puts a job in the box; it never sends it. The words leave the
// address bar at once and wait in this tab's sessionStorage, so they survive the sign-in round trip; takenAsk gives them
// once.
export const ASK_KEY = "tallis.ask";
export const MAX_ASK = 300;
type AskWin = Pick<Win, "location" | "history"> & { sessionStorage: Store };
export function takeAsk(win: AskWin = window): void {
  const params = new URLSearchParams(win.location.hash.slice(1));
  const ask = params.get("ask");
  if (ask === null) return;
  params.delete("ask");
  const rest = params.toString();
  try { win.history.replaceState(win.history.state, "", `${win.location.pathname}${win.location.search}${rest ? `#${rest}` : ""}`); } catch { /* it stays in the bar */ }
  const text = ask.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_ASK);
  if (text) { try { win.sessionStorage.setItem(ASK_KEY, text); } catch { /* not kept: the box stays empty */ } }
}
// people-entry: the People view's address, for the sidebar (lane task-first) and any link: `#people` opens the list,
// `#people=<rowId>` one person. It leaves the address bar at once (Back then closes the view, as for any screen).
export function takePeopleRoute(win: Pick<Win, "location" | "history"> = window): { rowId: string | null } | null {
  const params = new URLSearchParams(win.location.hash.slice(1));
  const value = params.get("people");
  if (value === null) return null;
  params.delete("people");
  const rest = params.toString();
  try { win.history.replaceState(win.history.state, "", `${win.location.pathname}${win.location.search}${rest ? `#${rest}` : ""}`); } catch { /* it stays in the bar */ }
  return { rowId: /^row_[a-f0-9]{24}$/.test(value) ? value : null };
}
export function takenAsk(win: Pick<AskWin, "sessionStorage"> = window): string | null {
  try { const text = win.sessionStorage.getItem(ASK_KEY); win.sessionStorage.removeItem(ASK_KEY); return text || null; } catch { return null; }
}

// POST /login: a one-time code for a customer session, kept on this device. Public route; the code
// is sent once in the body and never kept. A code from a #code= link is sent the same way; a link never replaces a
// session the chat holds (shell.ts, trust-small login CSRF).
export async function loginWithCode(code: string, { fetchImpl = window.fetch.bind(window), win = window as Pick<Win, "localStorage"> } = {}): Promise<string> {
  const response = await fetchImpl("/login", { method: "POST", credentials: "omit", cache: "no-store",
    headers: { accept: "application/json", "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ code }) });
  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.session !== "string" || !payload.session) {
    const error = new ApiError(response.ok ? 502 : response.status, payload);
    if (response.status === 401) error.message = t("bridge.badCode");
    if (response.status === 429) error.message = t("bridge.tooMany", Math.max(1, Math.ceil(Number(payload?.retryAfterSeconds ?? 60) / 60)));
    // This page's own words for these two (errorWords shows cellText): a whole catalog sentence.
    if (response.status === 401 || response.status === 429) error.cellText = error.message;
    throw error;
  }
  try { win.localStorage.setItem(SESSION_KEY, payload.session); } catch { /* this tab only */ }
  return payload.session;
}

// GET /login/options (login-redirect lane): the email sign-in page this cell takes sessions from, or null when it has
// none (the code form). Public and session-less. Only an absolute https URL counts (http on loopback, for tests);
// anything else reads as null, so the code form is always reachable. first-login: no answer (offline, `timeoutMs`, a 5xx)
// is undefined, not "no email sign-in": the chat asks again and then offers Try again, never only the operator's code form.
export async function emailSignInUrl({ fetchImpl = window.fetch.bind(window), timeoutMs = 4000 } = {}): Promise<string | null | undefined> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl("/login/options", { credentials: "omit", cache: "no-store", headers: { accept: "application/json" },
      signal: abort.signal });
  } catch { clearTimeout(timer); return undefined; }
  try {
    if (response.status >= 500) return undefined;
    if (!response.ok) return null;
    const email = (await response.json())?.email;
    if (typeof email !== "string") return null;
    const url = new URL(email);
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
    if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) return null;
    return url.href;
  } catch { return abort.signal.aborted ? undefined : null; } finally { clearTimeout(timer); }
}

// browser-tabs: the cell marks Tallis's own tab (own: true; the chat shows it as Tallis, with no close). Outside the
// BrowserTab contract for now (additive JSON, read here only).
// browser-jobs: a job's tab also says whose it is (`job`: the start of the customer's words for it) and whether that job
// drives it now (`driven`: it never comes to the front from the pane then).
// agent-browsers: an agent's tab says whose agent it is (`agent`: its id); a tab with none is the customer's own.
export type PaneTab = BrowserTabs["tabs"][number] & { own?: true; job?: string; driven?: true; agent?: string; chatId?: string };
// live-tab-r5 (BUGS R1-5): `held`, on a native cell while another task's sign-in hold shows on this task's screen: that
// task and its pause (the pane names it in one line; its Let Tallis continue resumes that pause).
export type PaneHeld = { agentId: string; chatId: string; pauseId: string };
export type PaneTabs = { tabs: PaneTab[]; canAct: boolean; held?: PaneHeld | null };

// Only well-formed tabs are kept; anything else is no tab at all.
function browserTabsOf(payload: any): PaneTabs {
  const tabs = Array.isArray(payload?.tabs) ? payload.tabs.filter((tab: any) => typeof tab?.id === "string" && typeof tab.title === "string" && typeof tab.url === "string" && typeof tab.active === "boolean")
    .map((tab: any): PaneTab => ({ id: tab.id, title: tab.title.slice(0, 200), url: tab.url.slice(0, 2048), active: tab.active, ...(tab.own === true ? { own: true as const } : {}),
        ...(tab.own === true && typeof tab.job === "string" && tab.job.trim() ? { job: tab.job.trim().slice(0, 60) } : {}), ...(tab.driven === true ? { driven: true as const } : {}),
        ...(typeof tab.chatId === "string" && /^c[0-9]+$/.test(tab.chatId) ? { chatId: tab.chatId } : {}),
        ...(tab.own === true && typeof tab.agent === "string" && /^a\d{1,3}$/.test(tab.agent) ? { agent: tab.agent } : {}) })) : [];
  const held = payload?.held;
  const heldOk = typeof held?.agentId === "string" && /^a\d{1,3}$/.test(held.agentId) && typeof held.chatId === "string" && /^c[0-9]+$/.test(held.chatId)
    && typeof held.pauseId === "string" && held.pauseId.length > 0 && held.pauseId.length <= 128;
  return { tabs, canAct: payload?.canAct === true, held: heldOk ? { agentId: held.agentId, chatId: held.chatId, pauseId: held.pauseId } : null };
}

export class ApiError extends Error {
  status: number;
  // The cell's own reason code when it gives one (pane-direct: "agent_working", "not_holder").
  code: string | null;
  // The cell's own words, or null when it gave none (the message is then this page's own default).
  cellText: string | null;
  constructor(status: number, payload: any) {
    // The cell's own words when it gives them, never the request (which carries the session header).
    super(typeof payload?.error === "string" && payload.error ? payload.error : status === 503 ? t("bridge.unavailable") : t("bridge.failed", status));
    this.name = "ApiError";
    this.status = status;
    this.code = typeof payload?.code === "string" ? payload.code : null;
    this.cellText = typeof payload?.error === "string" && payload.error ? payload.error : null;
    this.runtime = payload?.runtime === "tallis" || payload?.runtime === "openclaw" ? payload.runtime : null;
  }
  // The cell's assistant runtime when an answer that is not ready still names it (/chat/agents 503).
  runtime: "tallis" | "openclaw" | null;
}





const ERROR_KEYS = {
  agent_working: "err.agentWorking", not_holder: "err.notHolder", own_tab: "err.ownTab", last_tab: "err.lastTab",
  no_tab: "err.noTab", bad_address: "err.badAddress", browser_down: "err.browserDown", no_answer: "err.browserDown",
  bad_link: "err.badLink", other_site: "err.otherSite", link_used: "err.linkUsed",
} as const satisfies Record<string, Parameters<typeof t>[0]>;
const INTERNAL = /\b(receipt|attempt|gate|broker|cell|run ?id|runId|undefined|null|NaN|stack|ECONN\w*|HTTP \d{3})\b|\[object|\b[a-z]+_[a-z0-9]{6,}\b|[{}<>]/i;
export const customerSentence = (text: unknown): text is string => typeof text === "string" && text.length > 0 && text.length <= 240
  && /^[\p{Lu}¿¡"“]/u.test(text) && /[.!?…"”]$/.test(text) && !INTERNAL.test(text) && !/\s{2,}/.test(text);
// A cell code's own catalog sentence, or undefined for a code the chat has no words for.
export const codeWords = (code: string | null | undefined): string | undefined =>
  code && Object.hasOwn(ERROR_KEYS, code) ? t(ERROR_KEYS[code as keyof typeof ERROR_KEYS]) : undefined;
export function errorWords(error: unknown, fallback: string): string {
  if ((error as { name?: string } | null)?.name === "AbortError") return "";
  if (error instanceof ApiError) {
    const key = error.code !== null && Object.hasOwn(ERROR_KEYS, error.code) ? ERROR_KEYS[error.code as keyof typeof ERROR_KEYS] : null;
    if (key) return t(key);
    if (customerSentence(error.cellText)) return error.cellText;
  }
  return fallback;
}

// Server-sent events, parsed from a fetch body (EventSource cannot send the Authorization header).
export type SseMessage = { id: string | null; event: string; data: string };
export function sseParser(onMessage: (message: SseMessage) => void) {
  let buffer = "", data: string[] = [], id: string | null = null, event = "message";
  const line = (text: string) => {
    if (text === "") {
      if (data.length) onMessage({ id, event, data: data.join("\n") });
      data = []; id = null; event = "message"; return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data.push(value);
    else if (field === "id") id = value;
    else if (field === "event") event = value;
  };
  return (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.search(/\r\n|\r|\n/)) !== -1) {
      const newline = buffer.startsWith("\r\n", end) ? 2 : 1;
      line(buffer.slice(0, end));
      buffer = buffer.slice(end + newline);
    }
  };
}

type BridgeOptions = { session: string; fetchImpl?: typeof fetch; randomId?: () => string; streamIdleMs?: number; offlineNoticeMs?: number; streamStableMs?: number };
type Listener = (event: { type: "event"; detail: ChatEvent } | { type: "deleted"; detail: DeletedView } | { type: "online" | "offline" | "session-ended"; detail?: undefined }) => void;

// lane undo (7l): a delete's answer carries { deleted }; checked here, so the shell shows only what it can name.
const DELETED_KINDS: readonly DeletedKind[] = ["memory", "brain_page", "order", "old_chat", "table", "table_row", "mail_allowed", "shop", "agent", "file", "site_access", "chat", "routine"];
export function deletedShown(value: any): DeletedView | null {
  if (!value || typeof value !== "object") return null;
  const { undoId, kind, name, deletedAt, purgeAt } = value;
  if (typeof undoId !== "string" || !/^del_[0-9a-f]{24}$/.test(undoId) || !DELETED_KINDS.includes(kind) || typeof name !== "string"
    || typeof deletedAt !== "string" || typeof purgeAt !== "string" || Number.isNaN(Date.parse(purgeAt))) return null;
  return { undoId, kind, name: name.slice(0, 80), deletedAt, purgeAt };
}

export class TallisBridge {
  private session: string;
  private fetchImpl: typeof fetch;
  private randomId: () => string;
  private listeners = new Set<Listener>();
  private stream: AbortController | null = null;
  private disposed = false;
  private streamIdleMs: number;
  private offlineNoticeMs: number;
  private streamStableMs: number;
  lastSeq = 0;

  constructor(options: BridgeOptions) {
    this.session = options.session;
    this.fetchImpl = options.fetchImpl ?? window.fetch.bind(window);
    this.randomId = options.randomId ?? (() => crypto.randomUUID());
    this.streamIdleMs = options.streamIdleMs ?? STREAM_IDLE_MS;
    this.offlineNoticeMs = options.offlineNoticeMs ?? OFFLINE_NOTICE_MS;
    this.streamStableMs = options.streamStableMs ?? STREAM_STABLE_MS;
  }

  on(listener: Listener) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  get isDisposed() { return this.disposed; }
  private emit(event: Parameters<Listener>[0]) { for (const listener of this.listeners) listener(event); }
  newClientMessageId() { return `cm_${this.randomId().replaceAll("-", "")}`; }
  private headers(extra: Record<string, string> = {}) { return { authorization: `Bearer ${this.session}`, ...extra }; }
  private ended() { if (this.disposed) return; forgetSession(); this.dispose(); this.emit({ type: "session-ended" }); }
  // lane undo: every answer that says something was deleted tells the shell, which shows the Undo toast.
  private noteDeleted(payload: any) {
    const deleted = payload && typeof payload === "object" ? deletedShown(payload.deleted) : null;
    if (deleted) this.emit({ type: "deleted", detail: deleted });
  }
  // lane undo (7l): what can still come back (newest first), and Undo of one item.
  async deletedList(): Promise<DeletedView[]> {
    const list = await this.call<unknown>("GET", "/chat/deleted").catch((error) => { if (error instanceof ApiError && (error.status === 404 || error.status === 503)) return []; throw error; });
    return Array.isArray(list) ? list.map(deletedShown).filter((d): d is DeletedView => d !== null) : [];
  }
  undoDelete(undoId: string) { return this.call<{ restored: DeletedKind }>("POST", `/chat/deleted/${encodeURIComponent(undoId)}/undo`, {}); }

  private async post<T>(path: string, body: unknown): Promise<T> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl(path, { method: "POST", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", "content-type": "application/json; charset=utf-8" }), body: JSON.stringify(body) });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    return payload as T;
  }

  // Body shapes follow CustomerBrokerAdmin's arguments; the contract names the routes, not the bodies.
  // named-agents lane: agentId names the agent the message goes to (left out for Agent 1, as an older cell expects).
  // point-at-page: pointId, the part of the page this message points at (once).
  // lane chats: chatId names the agent's chat (left out for c1, as an older cell expects).
  send(text: string, clientMessageId: string, files: readonly string[] = [], agentId = "a1", pointId: string | null = null, chatId = "c1") {
    return this.post<ChatSendResponse>("/chat", { text, clientMessageId, ...(files.length ? { files } : {}), ...(agentId !== "a1" ? { agentId } : {}), ...(chatId !== "c1" ? { chatId } : {}), ...(pointId ? { pointId } : {}) });
  }
  // lane chats (7m): an agent's chats, newest first. A cell from before chats answers 404.
  async chats(agentId: string, signal?: AbortSignal): Promise<ChatView[]> {
    const payload = await this.call<any>("GET", `/chat/agents/${encodeURIComponent(agentId)}/chats`, undefined, signal);
    const list = Array.isArray(payload?.chats) && payload.chats.length <= 1000 ? payload.chats.map(chatShown) : null;
    if (!list || list.some((chat: ChatView | null) => chat === null)) throw new ApiError(502, { error: t("bridge.unshowable", "chats") });
    return list;
  }
  async newChat(agentId: string): Promise<ChatView> {
    const chat = chatShown(await this.call<unknown>("POST", `/chat/agents/${encodeURIComponent(agentId)}/chats`, {}));
    if (!chat) throw new ApiError(502, { error: t("bridge.unshowable", "chat") });
    return chat;
  }
  async renameChat(agentId: string, chatId: string, name: string): Promise<ChatView> {
    const chat = chatShown(await this.call<unknown>("PATCH", `/chat/agents/${encodeURIComponent(agentId)}/chats/${encodeURIComponent(chatId)}`, { name }));
    if (!chat) throw new ApiError(502, { error: t("bridge.unshowable", "chat") });
    return chat;
  }
  // task-first: pin or archive a task (or undo either).
  async markChat(agentId: string, chatId: string, marks: { pinned?: boolean; archived?: boolean }): Promise<ChatView> {
    const chat = chatShown(await this.call<unknown>("PATCH", `/chat/agents/${encodeURIComponent(agentId)}/chats/${encodeURIComponent(chatId)}`, marks));
    if (!chat) throw new ApiError(502, { error: t("bridge.unshowable", "chat") });
    return chat;
  }
  deleteChat(agentId: string, chatId: string) { return this.call<unknown>("DELETE", `/chat/agents/${encodeURIComponent(agentId)}/chats/${encodeURIComponent(chatId)}`); }
  // named-agents lane: the customer's agents. A cell from before them answers 404: then there is only "Your agent".
  // agent-browsers part 2: profilesAllowed: this tenant may give an agent its own sign-ins (the cell's flag).
  profilesAllowed = false;
  runtime: "tallis" | "openclaw" | null = null;
  uiCapabilities: Record<string, unknown> = {};
  async agents(): Promise<AgentView[]> {
    let payload: any;
    // Not ready yet, but the cell names its runtime: the page shows that runtime's surfaces while the list is asked again.
    try { payload = await this.call<any>("GET", "/chat/agents"); }
    catch (error) { if (error instanceof ApiError && error.status === 503 && error.runtime && this.runtime === null) this.runtime = error.runtime; throw error; }
    const list = agentsShown(payload);
    if (!list) throw new ApiError(502, { error: t("bridge.unshowable", "agents") });
    if (payload.runtime !== undefined && payload.runtime !== "tallis" && payload.runtime !== "openclaw") throw new ApiError(502, { error: t("bridge.unshowable", "agents") });
    this.runtime = payload.runtime ?? "tallis";
    this.uiCapabilities = payload.capabilities && typeof payload.capabilities === "object" && !Array.isArray(payload.capabilities) ? payload.capabilities : {};
    this.profilesAllowed = payload?.profiles === true;
    return list;
  }
  async newAgent(): Promise<AgentView> {
    const agent = agentShown(await this.call<unknown>("POST", "/chat/agents", {}));
    if (!agent) throw new ApiError(502, { error: t("bridge.unshowable", "agent") });
    return agent;
  }
  async renameAgent(agentId: string, name: string): Promise<AgentView> {
    const agent = agentShown(await this.call<unknown>("PATCH", `/chat/agents/${encodeURIComponent(agentId)}`, { name }));
    if (!agent) throw new ApiError(502, { error: t("bridge.unshowable", "agent") });
    return agent;
  }
  // 7r: the name, job and instructions in one change; the cell answers with what it kept and which lines it does not follow.
  // model-choice lane: and the model (null: Automatic).
  async configureAgent(agentId: string, settings: { name?: string; job?: string; instructions?: string[]; modelId?: string | null; ownProfile?: boolean }): Promise<AgentView> {
    const agent = agentShown(await this.call<unknown>("PATCH", `/chat/agents/${encodeURIComponent(agentId)}`, settings));
    if (!agent) throw new ApiError(502, { error: t("bridge.unshowable", "agent") });
    return agent;
  }
  // 7r: "Keep as instruction" on the customer's own message.
  async addInstruction(agentId: string, text: string): Promise<AgentView> {
    const agent = agentShown(await this.call<unknown>("POST", `/chat/agents/${encodeURIComponent(agentId)}/instructions`, { text }));
    if (!agent) throw new ApiError(502, { error: t("bridge.unshowable", "agent") });
    return agent;
  }
  // make-it-yours: the cell's look (name, color, mark), a change to it, and Shuffle. A cell from before it answers 404.
  async look(): Promise<Look> { return lookOrThrow(await this.call<unknown>("GET", "/chat/look")); }
  async setLook(change: { name?: string; color?: string; mark?: string; introClosed?: true }): Promise<Look> { return lookOrThrow(await this.call<unknown>("PATCH", "/chat/look", change)); }
  async shuffleLook(): Promise<Look> { return lookOrThrow(await this.call<unknown>("POST", "/chat/look/shuffle", {})); }
  // review-ask: the one review line (the run it sits under and the link, or nulls), a claim for the run that just ended
  // done, and Review or Not now. A cell from before it answers 404.
  async reviewAsk(): Promise<ReviewAsk | null> { return reviewAskShown(await this.call<unknown>("GET", "/chat/review-ask")); }
  async claimReviewAsk(runId: string): Promise<ReviewAsk | null> { return reviewAskShown(await this.call<unknown>("POST", "/chat/review-ask/claim", { runId })); }
  answerReviewAsk(runId: string, answer: "review" | "not_now") { return this.call<unknown>("POST", "/chat/review-ask/answer", { runId, answer }); }
  // weekly-summary: the "Your week" card (null: none now), and that a visible chat showed it (once per week).
  async week(): Promise<WeekView | null> { return weekShown(await this.call<unknown>("GET", "/chat/week")); }
  weekSeen(week: string) { return this.call<unknown>("POST", "/chat/week/seen", { week }); }
  // cohorts: the one disappointment question (ask or not), its answer with an optional line, and Not now. A cell from
  // before it answers 404 (no question).
  async ellisAsk(): Promise<boolean> { return (await this.call<{ ask?: unknown }>("GET", "/chat/ellis"))?.ask === true; }
  answerEllis(answer: EllisAnswer, why: string) { return this.call<unknown>("POST", "/chat/ellis/answer", { answer, ...(why.trim() ? { why: why.trim() } : {}) }); }
  dismissEllis() { return this.call<unknown>("POST", "/chat/ellis/dismiss", {}); }
  // outcome-signals: what the customer did with a job's work (Copy, Download, Share), as a count. Only the signal and a
  // run or file id leave the page; the cell finds the job. Never awaited by a tap and never an error the customer sees.
  noteOutcome(signal: "copied" | "downloaded" | "shared", ref: { runId: string } | { fileId: string } | { jobId: string }): void {
    void this.call<null>("POST", "/chat/outcome", { signal, ...ref }).catch(() => undefined);
  }
  // Delete hides the agent; its messages stay in the cell.
  deleteAgent(agentId: string) { return this.call<null>("DELETE", `/chat/agents/${encodeURIComponent(agentId)}`); }
  // reject-reason: `reason`, the customer's optional words, goes with a reject only.
  answer(proposalId: string, answer: "approved" | "rejected", actionSha256: string | null = null, reason = "") {
    const said = answer === "rejected" ? reason.trim() : "";
    return this.post<unknown>("/broker/answer", { proposalId, answer, ...(actionSha256 ? { actionSha256 } : {}), ...(said ? { reason: said } : {}) });
  }
  // lane phone-calls: the live line and the latest calls, End call, and one call's transcript (customer routes).
  async calls(): Promise<CallView[]> {
    const list = (await this.call<unknown>("GET", "/chat/calls") as { calls?: unknown } | null)?.calls;
    return Array.isArray(list) ? list.filter((c): c is CallView => !!c && typeof (c as CallView).attemptId === "string" && typeof (c as CallView).state === "string" && Array.isArray((c as CallView).lines)) : [];
  }
  endCall(attemptId: string) { return this.call<unknown>("POST", `/chat/calls/${encodeURIComponent(attemptId)}/end`, {}); }
  async callTranscript(attemptId: string): Promise<{ lines: CallView["lines"] }> {
    const t = await this.call<{ lines?: unknown } | null>("GET", `/chat/calls/${encodeURIComponent(attemptId)}`);
    return { lines: Array.isArray(t?.lines) ? (t!.lines as CallView["lines"]) : [] };
  }
  // one-tap-job: the plan card's one tap, with the hash of the plan it shows and the lines left ticked (all: no keep).
  answerPlan(planId: string, answer: "approved" | "rejected", planSha256: string, keep: string[] | null) {
    return this.post<unknown>("/broker/plan-answer", { planId, answer, planSha256, ...(answer === "approved" && keep ? { keep } : {}) });
  }
  // one-tap-job: an end report answer starts its follow-up job (a second tap gives the same job).
  // follow-ups (contract 7s): a Check back option gives the check back it scheduled instead of a job.
  answerReport(reportId: string, questionId: string, optionId: string) { return this.call<{ jobId?: string; routineId?: string; dueAt?: string }>("POST", "/broker/report-answer", { reportId, questionId, optionId }); }
  // follow-ups: Cancel on a check back that waits (204).
  // QW10: a cancel or delete that deleted something answers { deleted } (the Undo toast); 204 from an older cell.
  async cancelRoutine(routineId: string) { this.noteDeleted(await this.call<unknown>("POST", `/chat/routines/${encodeURIComponent(routineId)}/cancel`, {})); return null; }
  // routines (7w): the Routines tab's list, and Pause, Resume and Delete.
  async routines(): Promise<RoutineView[]> {
    const list = (await this.call<unknown>("GET", "/chat/routines") as { routines?: unknown } | null)?.routines;
    if (!Array.isArray(list)) throw new ApiError(502, { error: t("bridge.unshowable", "routines") });
    const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);
    const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    const everyOf = (e: any): RoutineView["every"] => (e && Array.isArray(e.days) && e.days.length && e.days.every((d: unknown) => days.includes(d as string))
      && typeof e.time === "string" && /^\d{2}:\d{2}$/.test(e.time) ? { days: e.days, time: e.time, timeZone: str(e.timeZone, 64) ?? "UTC" } : null);
    return list.flatMap((r: any): RoutineView[] => (r && typeof r.routineId === "string" && /^rtn_[a-f0-9]{24}$/.test(r.routineId) && (r.kind === "repeat" || r.kind === "check_back" || (r.kind === "trigger" && triggerOf(r.trigger)))
      && typeof r.text === "string" && ["waiting", "running", "paused"].includes(r.state)
      ? [{ routineId: r.routineId, kind: r.kind, text: r.text.slice(0, 1000), state: r.state, nextAt: str(r.nextAt, 40), every: everyOf(r.every),
        lastLine: str(r.lastLine, 200), lastAt: str(r.lastAt, 40), agentId: str(r.agentId, 64), trigger: triggerOf(r.trigger), firedAt: str(r.firedAt, 40) }] : []));
  }
  // routine-triggers: the Routines form makes a routine that starts on a mail or a page change.
  makeRoutine(body: { text: string; trigger: RoutineTrigger; requestId: string }) { return this.call<{ routineId?: string }>("POST", "/chat/routines", body); }
  async routineAction(routineId: string, action: "pause" | "resume" | "delete") {
    const payload = await this.call<unknown>("POST", `/chat/routines/${encodeURIComponent(routineId)}/${action}`, {});
    if (action === "delete") this.noteDeleted(payload);
    return null;
  }
  // show-me-once: the recording of the customer's steps on the live screen, the draft, and their saved skills.
  showState() { return this.call<unknown>("GET", "/chat/show").then(showStateOf); }
  showStart() { return this.call<unknown>("POST", "/chat/show/start", {}).then(showStateOf); }
  showPrivate(n: number) { return this.call<unknown>("POST", "/chat/show/private", { n }).then(showStateOf); }
  showCancel() { return this.call<unknown>("POST", "/chat/show/cancel", {}).then(showStateOf); }
  async showDone(title = ""): Promise<Draft> {
    const draft = draftOf((await this.call<{ draft?: unknown }>("POST", "/chat/show/done", { title }))?.draft);
    if (!draft) throw new ApiError(502, { error: t("bridge.unshowable", "draft") });
    return draft;
  }
  async skills(): Promise<SavedSkill[]> {
    const list = (await this.call<{ skills?: unknown }>("GET", "/chat/skills"))?.skills;
    return Array.isArray(list) ? list.map(savedOf).filter((s): s is SavedSkill => s !== null) : [];
  }
  async saveSkill(draft: Draft, replace: string | null) {
    const saved = savedOf((await this.call<{ skill?: unknown }>("POST", "/chat/skills", { draft, ...(replace ? { replace } : {}) }))?.skill);
    if (!saved) throw new ApiError(502, { error: t("bridge.unshowable", "skill") });
    return saved;
  }
  deleteSkill(name: string) { return this.call<unknown>("POST", `/chat/skills/${encodeURIComponent(name)}/delete`, {}); }
  runSkill(name: string, values: Record<string, string>, agentId?: string, chatId?: string) {
    return this.call<{ messageId?: string; jobId?: string }>("POST", `/chat/skills/${encodeURIComponent(name)}/run`, { values, clientMessageId: this.newClientMessageId(),
      ...(agentId && agentId !== "a1" ? { agentId } : {}), ...(chatId && chatId !== "c1" ? { chatId } : {}) });
  }
  resolve(attemptId: string, state: "done" | "not_done", note: string) { return this.post<unknown>("/broker/resolve", { attemptId, state, note }); }
  clearStop() { return this.post<unknown>("/broker/clear-stop", {}); }
  // site-guard lane: "Try again now" on one site stopped for the day. Recorded by the broker; retries nothing itself.
  clearSiteStop(site: string) { return this.post<unknown>("/broker/clear-site-stop", { site }); }
  // A request waiting in the queue (parallel-jobs lane): cancelled before it starts.
  cancelQueued(jobId: string) { return this.post<{ cancelled: boolean }>("/chat/cancel", { jobId }); }
  // stuck-jobs: "Stop this job" on a card a run waits on. The cell's closing events close the card.
  stopJob(runId: string) { const body: ChatStopRequest = { runId }; return this.post<ChatStopResponse>("/chat/stop", body); }
  // browser-jobs: Stop on one running job's line (it stops at its next safe step; the other jobs go on).
  relationshipStatus(runId:string) {
    return this.call<{relationships:{target:string;status:'pending'|'connected'|'invited-by-receipt'|'unknown';at:string}[]}>("GET",`/chat/relationships?runId=${encodeURIComponent(runId)}`);
  }
  savedCheckpoint(runId: string, jobId: string, agentId: string, chatId: string) {
    return this.post<{ available: boolean }>("/chat/checkpoint", { runId, jobId, agentId, chatId });
  }
  resumeSavedRun(runId: string, jobId: string, agentId: string, chatId: string) {
    return this.post<{ runId: string; jobId: string; waiting?: boolean }>("/chat/continue", { runId, jobId, agentId, chatId });
  }
  stopRunning(runId: string) { const body: ChatStopRequest = { runId }; return this.post<ChatStopResponse>("/chat/stop-job", body); }
  // no-surprise-bills: Stop all, every job going and every request waiting. `left`: what could not stop yet.
  stopAll() { return this.post<{ stopped: number; cancelled: number; left: number }>("/chat/stop-all", {}); }
  // drive-it slice 3: a contact card's Use (the customer's text as edited) and Not this person.
  // send-once: `send` makes the tap the customer's one approval of this exact message.
  useContact(contactId: string, text: string, send = false) { return this.call<{ jobId: string }>("POST", `/contacts/${encodeURIComponent(contactId)}/use`, send ? { text, send: true } : { text }); }
  // send-once: Try again on a result our own safety check stopped (the same request as a new job; once per result).
  retryNotSent(receiptId: string) { return this.call<{ jobId: string }>("POST", "/chat/retry", { receiptId }); }
  dismissContact(contactId: string) { return this.call<null>("POST", `/contacts/${encodeURIComponent(contactId)}/dismiss`, {}); }
  // privacy-guard (decision 76): the customer's one tap on "Use <words> ...?".
  answerPrivateAsk(askId: string, answer: "yes" | "leave_out") { return this.call<{ answer: string }>("POST", `/chat/private-asks/${encodeURIComponent(askId)}`, { answer }); }
  // live-tab-r1 (R1-1): the chat the screen opens for (a native cell brings that task's own tab to the front).
  openLive(agentId?: string, chatId?: string) { return this.post<{ url: string; expiresAt: string }>("/live/open", agentId && chatId ? { agentId, chatId } : {}); }
  // chat-split: a watch-only live session for the pane beside the chat (view only; the agent keeps working).
  openWatch() { return this.post<{ url: string; expiresAt: string }>("/live/watch", {}); }
  // With a helpId it answers the agent's help request; without one it closes the customer's own browser session
  // (pane-direct: the pane was hidden or closed).
  // first-login (Jev 0.92): the open help request and what the cell's last look at its page saw ("sign_in", "clear", or
  // null: not looked at yet). Additive to GET /help (an older cell answers no page: null).
  async helpPage(): Promise<{ helpId: string | null; page: "sign_in" | "clear" | null }> {
    const status = await this.call<{ helpId?: unknown; page?: unknown } | null>("GET", "/help");
    return { helpId: typeof status?.helpId === "string" ? status.helpId : null, page: status?.page === "sign_in" || status?.page === "clear" ? status.page : null };
  }
  // first-login: anyway, the customer's Carry on anyway after the cell said the page still shows a sign-in.
  handback(helpId?: string, anyway = false) { return this.post<unknown>("/help/handback", helpId ? { helpId, ...(anyway ? { anyway } : {}) } : {}); }
  // pane-direct: the browser's tabs, and the customer's own step on them (the address line, back, a tab).
  async browserTabs(): Promise<PaneTabs> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl("/browser/tabs", { credentials: "omit", cache: "no-store", headers: this.headers({ accept: "application/json" }) });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    return browserTabsOf(payload);
  }
  async browserNav(request: BrowserNavRequest): Promise<PaneTabs> { return browserTabsOf(await this.post<unknown>("/browser/nav", request)); }
  // magic-link (SH5): Paste link, a sign-in link from the person's mail, opened in the tab that waits for it (the cell
  // opens it only on that page's own site). Answers the tabs.
  async browserLink(url: string): Promise<PaneTabs> { return browserTabsOf(await this.post<unknown>("/browser/link", { url })); }
  // agent-browsers: the agent this chat looks at; the live screen shows its own tab. Answers the tabs.
  async browserView(agentId: string, chatId?: string): Promise<PaneTabs> { return browserTabsOf(await this.post<unknown>("/browser/view", { agentId, ...(chatId ? { chatId } : {}) })); }
  // pane-direct: the customer clicked the browser while the agent works in it (it stops at its next safe step), and
  // the "Let Tallis continue" pill.
  pause() { return this.post<{ state: "pausing" | "paused"; pauseId?: string }>("/live/pause", {}); }
  // point-at-page: the part of the page under a point in the pane (CSS pixels in the frame, with its size).
  async point(x: number, y: number, width: number, height: number): Promise<PointView> {
    const view = await this.post<unknown>("/live/point", { x, y, width, height }) as Partial<PointView> | null;
    if (!view || typeof view.pointId !== "string" || !/^pt_[a-f0-9]{24}$/.test(view.pointId) || typeof view.label !== "string" || typeof view.url !== "string") {
      throw new ApiError(502, { error: t("bridge.unshowable", "point") });
    }
    return { pointId: view.pointId, label: view.label.replace(/\s+/g, " ").trim().slice(0, 80), url: view.url };
  }
  resume(pauseId?: string) { return this.post<{ state: "running" }>("/live/resume", pauseId ? { pauseId } : {}); }
  // b31: the paused card's Stop: the hold ends and nothing runs.
  stopHold(pauseId: string) { return this.post<{ state: "stopped" }>("/live/stop-hold", { pauseId }); }
  // Revokes this session on the cell (beta safety). The cell answers 204 with no body.
  async logout() {
    if (this.disposed) return;
    const response = await this.fetchImpl("/logout", { method: "POST", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json" }) });
    if (!response.ok && response.status !== 401) throw new ApiError(response.status, await response.json().catch(() => null));
  }
  // A message for the founder, kept in the customer's own cell and sent on to the founder (delivered: it arrived now).
  feedback(text: string) { return this.post<{ id: string; at: string; delivered?: boolean }>("/feedback", { text }); }
  // GET /mail/:mailId (7c): one mail as the customer sees it, codes and sign-in links included. Only
  // the fields the panel shows are kept, each checked; the page never stores it.
  async mail(mailId: string): Promise<MailViewShown> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    if (!MAIL_ID.test(mailId)) throw new ApiError(400, { error: t("bridge.mailCannotOpen") });
    const response = await this.fetchImpl(`/mail/${mailId}`, { method: "GET", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json" }) });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (response.status === 404) throw new ApiError(404, { error: t("bridge.mailGone") });
    if (!response.ok) throw new ApiError(response.status, payload);
    const view = mailViewShown(payload);
    if (!view || view.mailId !== mailId) throw new ApiError(502, { error: t("bridge.unshowable", "mail") });
    return view;
  }
  // 7d: the email settings. Each answer is the whole MailSettingsView, checked; the page keeps it only
  // while the settings are open (a phrase lives nowhere else).
  private async settingsCall(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<MailSettingsView> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl(path, { method, credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json; charset=utf-8" }) }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) {
      const error = new ApiError(response.status, payload);
      if (response.status === 404 && path === "/mail/settings") { error.message = t("bridge.mailNotSetUp"); error.cellText = error.message; }
      throw error;
    }
    const view = mailSettingsShown(payload);
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "settings") });
    this.noteDeleted(payload);
    return view;
  }
  mailSettings() { return this.settingsCall("GET", "/mail/settings"); }
  setHandle(handle: string) { return this.settingsCall("POST", "/mail/settings/handle", { handle }); }
  addAllowed(address: string) { return this.settingsCall("POST", "/mail/settings/allowed", { address }); }
  removeAllowed(address: string) { return this.settingsCall("DELETE", `/mail/settings/allowed/${encodeURIComponent(address)}`); }
  // "Email me when Tallis needs me": on or off, and which allowed address gets the mails.
  setNotices(on: boolean, to?: string) { return this.settingsCall("POST", "/mail/settings/notices", { on, ...(to === undefined ? {} : { to }) }); }

  // Notices: while the tab is visible, the chat tells the cell the last event it showed, so a card or a run's
  // end the customer saw sends no mail. One request at a time; the newest seq wins. A cell without the route
  // (404) is not asked again.
  private seenSent = 0;
  private seenBusy = false;
  private seenGone = false;
  // named-agents lane: `upTo` caps it below an event the customer could not see (a card in another agent's chat).
  private seenCap = Number.POSITIVE_INFINITY;
  async markSeen(upTo = Number.POSITIVE_INFINITY): Promise<void> {
    this.seenCap = upTo;
    while (!this.disposed && !this.seenBusy && !this.seenGone && Math.min(this.lastSeq, this.seenCap) > this.seenSent) {
      const seq = Math.min(this.lastSeq, this.seenCap);
      this.seenBusy = true;
      try {
        const response = await this.fetchImpl("/notices/seen", { method: "POST", credentials: "omit", cache: "no-store",
          headers: this.headers({ "content-type": "application/json; charset=utf-8" }), body: JSON.stringify({ seq }) });
        if (response.status === 404) this.seenGone = true;
        if (!response.ok) return;
        this.seenSent = seq;
      } catch { return; } finally { this.seenBusy = false; }
    }
  }

  // Connections lane: the customer's site, one card per platform. Each answer is checked; a key typed in the
  // fallback form goes once in a body, never in a URL, and is not kept by the page.
  private async siteCall(method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl(path, { method, credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json; charset=utf-8" }) }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    this.noteDeleted(payload);
    return payload;
  }
  private connectionsView(payload: any): ConnectionsView {
    const view = connectionsShown(payload);
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "something") });
    return view;
  }
  async connections() { return this.connectionsView(await this.siteCall("GET", "/site/connections")); }
  // The hop is on the cell's public origin (it may not be the one this page is open on), always /site/go/<id>.
  private async hop(path: string, body: unknown): Promise<string> {
    const payload = await this.siteCall("POST", path, body);
    let go: URL | null = null;
    try { go = typeof payload?.go === "string" ? new URL(payload.go, window.location.origin) : null; } catch { go = null; }
    if (!go || !/^https?:$/.test(go.protocol) || !/^\/site\/go\/[A-Za-z0-9_-]+$/.test(go.pathname) || go.search || go.hash || go.username || go.password) {
      throw new ApiError(502, { error: t("bridge.unusable", "something") });
    }
    return go.href;
  }
  // Where to send this page next: the cell's one-time hop to the site's approval page.
  connect(service: SiteService, address: string, origin: string) {
    return service === "woocommerce" ? this.hop("/site/connect", { address, origin }) : this.hop("/site/connect-content", { ...(address ? { address } : {}), origin });
  }
  async connectByHand(form: { address: string; consumerKey: string; consumerSecret: string; user?: string; appPassword?: string }) {
    await this.siteCall("POST", "/site/manual", form);
  }
  async disconnect(service: SiteService): Promise<{ revoke: string[]; note: string | null }> {
    const payload = await this.siteCall("POST", "/site/disconnect", { service });
    const revoke = Array.isArray(payload?.revoke) ? payload.revoke.filter((line: unknown): line is string => typeof line === "string") : [];
    return { revoke, note: typeof payload?.note === "string" ? payload.note : null };
  }
  async cancelConnect(service: SiteService) { return this.connectionsView(await this.siteCall("POST", "/site/cancel", { service })); }
  async checkConnection(service: SiteService) { return this.connectionsView(await this.siteCall("POST", "/site/check", { service })); }
  async dismissOffer(service: SiteService | "account" | `app:${string}`) { return this.connectionsView(await this.siteCall("POST", "/site/offers/dismiss", { service })); }
  // google-connect lane: the calendar and files. A cell from before it answers 404: no card (null).
  private accountView(payload: any): AccountCard {
    const card = accountShown(payload);
    if (!card) throw new ApiError(502, { error: t("account.badAnswer") });
    return card;
  }
  async account(): Promise<AccountCard | null> {
    try { return this.accountView(await this.siteCall("GET", "/account/connection")); }
    catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
  }
  // Where to send this page next: the cell's one-time hop to the consent page, always /account/go/<id>.
  async connectAccount(origin: string): Promise<string> {
    const payload = await this.siteCall("POST", "/account/connect", { origin });
    let go: URL | null = null;
    try { go = typeof payload?.go === "string" ? new URL(payload.go, window.location.origin) : null; } catch { go = null; }
    if (!go || !/^https?:$/.test(go.protocol) || !/^\/account\/go\/[A-Za-z0-9_-]+$/.test(go.pathname) || go.search || go.hash || go.username || go.password) {
      throw new ApiError(502, { error: t("account.badHop") });
    }
    return go.href;
  }
  // A change card's answer: Approve names the card's hash, so only the request on that card can run.
  async answerAccountChange(changeId: string, answer: "approved" | "rejected", cardSha256: string): Promise<{ state: string; proof?: { title: string; lines: string[]; link?: string }; why?: string }> {
    if (!/^chg_[0-9a-f]{24}$/.test(changeId)) throw new ApiError(400, { error: "not a card" });
    return this.siteCall("POST", `/account/changes/${changeId}/answer`, { answer, cardSha256 });
  }
  async disconnectAccount() { const payload = await this.siteCall("POST", "/account/disconnect", {}); return this.accountView(payload?.card); }
  async cancelAccount() { return this.accountView(await this.siteCall("POST", "/account/cancel", {})); }
  // mcp-client: the connected apps (null: this cell has none), one-tap connect, Add by address, Disconnect, call cards.
  private appsView(payload: any): AppsView {
    const view = appsShown(payload);
    if (!view) throw new ApiError(502, { error: "Your computer sent something this page cannot show." });
    return view;
  }
  async apps(): Promise<AppsView | null> {
    try { return this.appsView(await this.siteCall("GET", "/connectors")); }
    catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
  }
  // Where to send this page next: the cell's one-time hop to the app's consent page, always /connectors/go/<id>.
  private connectorGo(payload: any): string {
    let go: URL | null = null;
    try { go = typeof payload?.go === "string" ? new URL(payload.go, window.location.origin) : null; } catch { go = null; }
    if (!go || !/^https?:$/.test(go.protocol) || !/^\/connectors\/go\/[A-Za-z0-9_-]+$/.test(go.pathname) || go.search || go.hash || go.username || go.password) {
      throw new ApiError(502, { error: "Your computer sent something this page cannot use." });
    }
    return go.href;
  }
  async connectApp(serverId: string, origin: string): Promise<string> { return this.connectorGo(await this.siteCall("POST", "/connectors/connect", { serverId, origin })); }
  async addApp(address: string, origin: string): Promise<string> { return this.connectorGo(await this.siteCall("POST", "/connectors/add", { address, origin })); }
  async disconnectApp(serverId: string) { const payload = await this.siteCall("POST", "/connectors/disconnect", { serverId }); return this.appsView(payload?.view); }
  async cancelApp() { return this.appsView(await this.siteCall("POST", "/connectors/cancel", {})); }
  async answerAppCall(callId: string, answer: "approved" | "rejected", cardSha256: string): Promise<{ state: string; line?: string }> {
    if (!/^p-[0-9a-f-]{36}$/.test(callId)) throw new ApiError(400, { error: "not a card" });
    return this.siteCall("POST", `/connectors/calls/${callId}/answer`, { answer, cardSha256 });
  }
  async settleAppCall(callId: string, happened: boolean): Promise<{ state: string; line?: string }> {
    if (!/^p-[0-9a-f-]{36}$/.test(callId)) throw new ApiError(400, { error: "not a card" });
    return this.siteCall("POST", `/connectors/calls/${callId}/settle`, { happened });
  }
  // access lane: the whole list, and Remove on a browser site (the chat asked once before).
  private accessView(payload: any): AccessView {
    const view = accessShown(payload);
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "something") });
    return view;
  }
  async access() { return this.accessView(await this.siteCall("GET", "/site/access")); }
  async signOutSite(site: string) { return this.accessView(await this.siteCall("POST", "/site/access/sign-out", { site })); }
  // history lane: the customer's answer to an "Allow?" card.
  // history lane: forget a site Tallis only read for research.
  async forgetSite(site: string) { return this.accessView(await this.siteCall("POST", "/site/access/forget", { site })); }

  // files lane: the customer's files. The list as the cell sends it (each field checked); an upload is the raw bytes
  // with the name in a header; the bytes come back as a Blob, so the session never goes in a URL.
  async files(filter: { q?: string; source?: string; kind?: string } = {}): Promise<FilesList> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filter)) if (value) params.set(key, value);
    const list = filesShown(await this.call<unknown>("GET", `/files${params.size ? `?${params}` : ""}`));
    if (!list) throw new ApiError(502, { error: t("bridge.unshowable", "fileList") });
    return list;
  }
  async uploadFile(file: Blob & { name?: string }, name = file.name ?? "file"): Promise<FileView> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl("/files", { method: "POST", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name) }), body: file });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    const view = fileViewShown(payload);
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "file") });
    return view;
  }
  async fileBytes(fileId: string): Promise<Blob> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl(`/files/${encodeURIComponent(fileId)}`, { method: "GET", credentials: "omit", cache: "no-store", headers: this.headers() });
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
    return response.blob();
  }
  // proof lane (7t): the picture that shows an action was done (customer session only).
  async proofImage(proofId: string): Promise<Blob> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl(`/chat/proofs/${encodeURIComponent(proofId)}.png`, { method: "GET", credentials: "omit", cache: "no-store", headers: this.headers() });
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
    return response.blob();
  }
  async renameFile(fileId: string, name: string): Promise<FileView> {
    const view = fileViewShown(await this.call<unknown>("PATCH", `/files/${encodeURIComponent(fileId)}`, { name }));
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "file") });
    return view;
  }
  deleteFile(fileId: string) { return this.call<null>("DELETE", `/files/${encodeURIComponent(fileId)}`); }

  // 7e: memory, the welcome, suggestion cards and chips. JSON both ways, the session in the header only.
  // `signal`: the caller may give up on the request (bug-nd8-list-never-recovers: a stuck task list read).
  private async call<T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl(path, { method, credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json; charset=utf-8" }) }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal ? { signal } : {}) });
    const payload = response.status === 204 ? null : await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    if (method === "DELETE") this.noteDeleted(payload);
    return payload as T;
  }
  async memory(): Promise<MemoryItem[]> {
    const list = memoryShown(await this.call<unknown>("GET", "/memory"));
    if (!list) throw new ApiError(502, { error: t("bridge.unshowable", "memory") });
    return list;
  }
  addMemory(text: string) { return this.call<MemoryItem>("POST", "/memory", { text }); }
  // 7k: old chats from other assistants. The file goes to the customer's own cell as it is; the cell reads it.
  async uploadOldChats(file: Blob, name: string): Promise<OldChatsImportView> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const type = /\.json$/i.test(name) ? "application/json" : "application/zip";
    const response = await this.fetchImpl("/chat/imports", { method: "POST", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", "content-type": type }), body: file });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    const view = oldChatsImportShown(payload);
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "import") });
    return view;
  }
  // lane voice (7u): a held voice note (16 kHz mono WAV) to the customer's own cell; its words come back for the box.
  async transcribe(wav: Blob): Promise<{ text: string; seconds: number }> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl("/chat/transcribe", { method: "POST", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", "content-type": "audio/wav" }), body: wav });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    if (typeof payload?.text !== "string") throw new ApiError(502, { error: t("bridge.unusable", "answer") });
    return { text: payload.text, seconds: Number(payload.seconds) || 0 };
  }
  async oldChatsImports(): Promise<OldChatsImportView[]> {
    const list = await this.call<unknown>("GET", "/chat/imports").catch((error) => { if (error instanceof ApiError && (error.status === 404 || error.status === 503)) return []; throw error; });
    return Array.isArray(list) ? list.map(oldChatsImportShown).filter((v): v is OldChatsImportView => v !== null) : [];
  }
  async oldChatsImport(importId: string): Promise<OldChatsImportView> {
    const view = oldChatsImportShown(await this.call<unknown>("GET", `/chat/imports/${encodeURIComponent(importId)}`));
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "import") });
    return view;
  }
  async confirmOldChats(importId: string): Promise<OldChatsImportView> {
    const view = oldChatsImportShown(await this.call<unknown>("POST", `/chat/imports/${encodeURIComponent(importId)}/confirm`));
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "import") });
    return view;
  }
  deleteOldChatsImport(importId: string) { return this.call<null>("DELETE", `/chat/imports/${encodeURIComponent(importId)}`); }
  async searchOldChats(q: string): Promise<OldChatHitView[]> {
    const list = await this.call<unknown>("GET", `/chat/old?q=${encodeURIComponent(q)}`);
    return Array.isArray(list) ? list.map(oldChatHitShown).filter((h): h is OldChatHitView => h !== null) : [];
  }
  deleteOldChat(chatId: string) { return this.call<null>("DELETE", `/chat/old/${encodeURIComponent(chatId)}`); }
  // 7i: import from another assistant. The paste goes to the cell once; nothing is written before confirm.
  async memoryImportPrompt(): Promise<string> {
    const payload = await this.call<any>("GET", "/memory/import/prompt");
    if (!payload || typeof payload.prompt !== "string") throw new ApiError(502, { error: t("bridge.unshowable", "prompt") });
    return payload.prompt;
  }
  async previewMemoryImport(text: string): Promise<MemoryImportPreview> {
    const preview = memoryImportShown(await this.call<unknown>("POST", "/memory/import", { text }));
    if (!preview) throw new ApiError(502, { error: t("bridge.unshowable", "import") });
    return preview;
  }
  confirmMemoryImport(importId: string, confirm: MemoryImportConfirm) { return this.call<MemoryImportResult>("POST", `/memory/import/${encodeURIComponent(importId)}/confirm`, confirm); }
  cancelMemoryImport(importId: string) { return this.call<null>("DELETE", `/memory/import/${encodeURIComponent(importId)}`); }
  correctMemory(id: string, text: string, revision: number) { return this.call<MemoryItem>("PATCH", `/memory/${encodeURIComponent(id)}`, { text, revision }); }
  shareMemory(id: string, share: "web" | "private", revision: number) { return this.call<MemoryItem>("PATCH", `/memory/${encodeURIComponent(id)}`, { share, revision }); }
  forgetMemory(id: string) { return this.call<null>("DELETE", `/memory/${encodeURIComponent(id)}`); }
  // lane memory-learns: what Tallis learned from what the customer did, and the switch.
  async learned(): Promise<LearnedList> {
    const list = learnedShown(await this.call<unknown>("GET", "/memory/learned"));
    if (!list) throw new ApiError(502, { error: t("bridge.unshowable", "memory") });
    return list;
  }
  setLearning(on: boolean) { return this.call<{ on: boolean }>("PUT", "/memory/learned", { on }); }
  forgetLearned(id: string) { return this.call<null>("DELETE", `/memory/learned/${encodeURIComponent(id)}`); }
  learnedSeen(id: string) { return this.call<unknown>("POST", `/memory/learned/${encodeURIComponent(id)}/shown`); }
  // shopping slice 2: the customer's confirmed orders; a cell without them (404, 503) has none.
  async orders(): Promise<OrderRecord[]> {
    const raw = await this.call<unknown>("GET", "/orders").catch((error) => { if (error instanceof ApiError && (error.status === 404 || error.status === 503)) return []; throw error; });
    if (!Array.isArray(raw)) return [];
    return raw.filter((o) => o && typeof o.id === "string" && /^ord_[a-f0-9]{32}$/.test(o.id) && typeof o.site === "string" && typeof o.at === "string" && Array.isArray(o.lines))
      .map((o) => ({ id: o.id, site: String(o.site).slice(0, 200), at: o.at, total: typeof o.total === "string" ? o.total.slice(0, 200) : null,
        lines: o.lines.filter((l: unknown): l is string => typeof l === "string").slice(0, 5).map((l: string) => l.slice(0, 200)) }));
  }
  deleteOrder(id: string) { return this.call<null>("DELETE", `/orders/${encodeURIComponent(id)}`); }
  // The export as a file: fetched with the session header, handed to the page as a Blob (never a URL with the session).
  async exportMemory(): Promise<Blob> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl("/memory/export", { method: "GET", credentials: "omit", cache: "no-store", headers: this.headers({ accept: "application/json" }) });
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
    return new Blob([await response.text()], { type: "application/json" });
  }
  // Download everything: a one-time link to the zip (single use, 60 seconds), which the browser saves as it comes; the
  // zip may be about 1 GB, too big to hold in the page. Only a link this cell made is used.
  async exportLink(): Promise<string> {
    const body = await this.call<unknown>("POST", "/chat/export");
    const url = (body as { url?: unknown } | null)?.url;
    if (typeof url !== "string" || !/^\/chat\/export\/[A-Za-z0-9_-]{43}$/.test(url)) throw new ApiError(502, { error: t("bridge.unusable", "link") });
    return url;
  }
  // lane trust (7o): Delete everything (one confirm on the page first), its state, and the access log.
  async deleteEverything(): Promise<"deleting" | "closed"> {
    const body = await this.call<unknown>("POST", "/settings/data/delete-all", { confirm: "delete" });
    const state = (body as { state?: unknown } | null)?.state;
    if (state !== "deleting" && state !== "closed") throw new ApiError(502, { error: t("bridge.unusable", "answer") });
    return state;
  }
  async deleteState(): Promise<"none" | "deleting" | "done"> {
    const state = (await this.call<unknown>("GET", "/settings/data/delete-all") as { state?: unknown } | null)?.state;
    if (state !== "none" && state !== "deleting" && state !== "done") throw new ApiError(502, { error: t("bridge.unusable", "answer") });
    return state;
  }
  // share-result: a done job's steps as a link on the sign-in site. The cell builds and redacts the page; this only asks.
  async sharePreview(jobId: string): Promise<SharePreview> {
    const p = await this.call<unknown>("POST", "/chat/shares/preview", { jobId }) as Partial<SharePreview> | null;
    const c = p?.copy;
    const lines = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
    if (!p || typeof p.previewSha !== "string" || !c || typeof c.request !== "string" || typeof c.doneOn !== "string" || !lines(c.steps) || !lines(c.result)) {
      throw new ApiError(502, { error: t("share.badPage") });
    }
    return { copy: { v: 1, request: c.request, steps: c.steps, result: c.result, doneOn: c.doneOn }, proofId: typeof p.proofId === "string" ? p.proofId : null, previewSha: p.previewSha };
  }
  async createShare(jobId: string, previewSha: string, proof: boolean, request = true, invite = false): Promise<ShareLink> {
    const link = shareLinkShown(await this.call<unknown>("POST", "/chat/shares", { jobId, previewSha, proof, request, invite }));
    if (!link) throw new ApiError(502, { error: t("share.badLink") });
    return link;
  }
  async shares(): Promise<ShareLink[]> {
    const rows = (await this.call<unknown>("GET", "/chat/shares") as { shares?: unknown } | null)?.shares;
    if (!Array.isArray(rows)) throw new ApiError(502, { error: t("share.badList") });
    return rows.map(shareLinkShown).filter((l): l is ShareLink => l !== null);
  }
  revokeShare(shareId: string) { return this.call<null>("POST", `/chat/shares/${encodeURIComponent(shareId)}/revoke`); }
  // share-invite: how many invite links the customer has left (0 when the cell cannot say) and the one the card would
  // carry; once the card was shared with it, the cell tells the site (a count; never in the way of the share).
  async shareInvites(): Promise<{ left: number; url: string | null }> {
    const answer = await this.call<unknown>("GET", "/chat/shares/invite") as { left?: unknown; url?: unknown } | null;
    const left = typeof answer?.left === "number" && Number.isInteger(answer.left) && answer.left > 0 ? answer.left : 0;
    const url = typeof answer?.url === "string" && /^https?:\/\/[^\s/?#]+\/signup\?invite=[A-Za-z0-9_-]{43}$/.test(answer.url) ? answer.url : null;
    return { left, url: left > 0 ? url : null };
  }
  noteCardInvite(url: string) { void this.call<null>("POST", "/chat/shares/invite", { url }).catch(() => {}); }
  async accessLog(): Promise<AccessLogEntry[]> {
    const entries = (await this.call<unknown>("GET", "/settings/data/access-log") as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(entries)) throw new ApiError(502, { error: t("bridge.unshowable", "list") });
    return entries.filter((e): e is AccessLogEntry => typeof e?.at === "string" && typeof e?.action === "string" && typeof e?.reason === "string");
  }
  // 7h: the customer's tables. JSON both ways; the CSV as a Blob.
  async tables(): Promise<TableView[]> {
    const list = await this.call<unknown>("GET", "/tables");
    if (!Array.isArray(list)) throw new ApiError(502, { error: t("bridge.unshowable", "tables") });
    return list.map(tableShown).filter((t): t is TableView => t !== null);
  }
  async tableRows(tableId: string, query: { q?: string; sort?: string; dir?: "asc" | "desc"; after?: string } = {}): Promise<TableRowsPage> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v) params.set(k, String(v).slice(0, 200));
    const page = await this.call<any>("GET", `${tablePath(tableId)}/rows${params.size ? `?${params}` : ""}`);
    if (!page || !Array.isArray(page.rows) || !Number.isInteger(page.total)) throw new ApiError(502, { error: t("bridge.unshowable", "rows") });
    return { rows: page.rows.map(rowShown).filter((r: TableRow | null): r is TableRow => r !== null), total: page.total, next: typeof page.next === "string" ? page.next : null };
  }
  async createTable(name: string, columns: Omit<TableColumn, "key">[]): Promise<TableView> {
    const table = tableShown(await this.call<unknown>("POST", "/tables", { name, columns }));
    if (!table) throw new ApiError(502, { error: t("bridge.unshowable", "table") });
    return table;
  }
  deleteTable(tableId: string) { return this.call<null>("DELETE", tablePath(tableId)); }
  addTableRow(tableId: string, cells: Record<string, unknown>) { return this.call<TableRow>("POST", `${tablePath(tableId)}/rows`, { cells }); }
  editTableRow(tableId: string, rowId: string, cells: Record<string, unknown>, revision: number) { return this.call<TableRow>("PATCH", `${tablePath(tableId)}/rows/${rowPath(rowId)}`, { cells, revision }); }
  deleteTableRow(tableId: string, rowId: string) { return this.call<null>("DELETE", `${tablePath(tableId)}/rows/${rowPath(rowId)}`); }
  undoTable(tableId: string, runId: string) { return this.call<{ removed: number; restored: number; kept?: number }>("POST", `${tablePath(tableId)}/undo`, { runId }); }
  answerTableProposal(proposalId: string, answer: "approved" | "rejected", name?: string) {
    if (!/^tprop_[a-f0-9]{24}$/.test(proposalId)) throw new ApiError(400, { error: t("bridge.notCard") });
    return this.call<{ tableId: string | null }>("POST", `/tables/proposals/${proposalId}/answer`, { answer, ...(name ? { name } : {}) });
  }
  async exportTable(tableId: string): Promise<{ blob: Blob; name: string }> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl(`${tablePath(tableId)}/export`, { method: "GET", credentials: "omit", cache: "no-store", headers: this.headers({ accept: "text/csv" }) });
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
    const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "table.csv";
    return { blob: new Blob([await response.arrayBuffer()], { type: "text/csv" }), name };
  }
  // people-track: Keep track of people (null: not asked yet), a person's timeline, and the exports as Blobs.
  async peopleTracking(): Promise<boolean | null> {
    const body = await this.call<any>("GET", "/tables/contacts/tracking");
    return body?.on === true ? true : body?.on === false ? false : null;
  }
  setPeopleTracking(on: boolean, from: "offer" | "settings") { return this.call<{ on: boolean }>("POST", "/tables/contacts/tracking", { on, from }); }
  async peopleList(query: { q?: string; after?: string } = {}): Promise<PeoplePage> {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q.slice(0, 200));
    if (query.after) params.set("after", query.after);
    const page = peoplePageShown(await this.call<unknown>("GET", `/tables/contacts/people${params.size ? `?${params}` : ""}`));
    if (!page) throw new ApiError(502, { error: t("bridge.unshowable", "list") });
    return page;
  }
  async person(rowId: string): Promise<PersonView> {
    const view = personShown(await this.call<unknown>("GET", `/tables/contacts/people/${rowPath(rowId)}`));
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "something") });
    return view;
  }
  async peopleFile(rowId: string | null, kind: "md" | "csv" | "zip"): Promise<{ blob: Blob; name: string }> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const path = rowId === null ? "/tables/contacts/people.zip" : `/tables/contacts/people/${rowPath(rowId)}/export.${kind === "md" ? "md" : "csv"}`;
    const response = await this.fetchImpl(path, { method: "GET", credentials: "omit", cache: "no-store", headers: this.headers({}) });
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
    const type = kind === "zip" ? "application/zip" : kind === "md" ? "text/markdown" : "text/csv";
    const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? `people.${kind}`;
    return { blob: new Blob([await response.arrayBuffer()], { type }), name };
  }
  // 7g: the customer's brain: what Tallis learned on jobs, as pages. JSON both ways; the zips as Blobs.
  async brain(query: { type?: BrainPageType; q?: string } = {}): Promise<BrainView> {
    const params = new URLSearchParams();
    if (query.type) params.set("type", query.type);
    if (query.q) params.set("q", query.q.slice(0, 200));
    const view = brainShown(await this.call<unknown>("GET", `/brain${params.size ? `?${params}` : ""}`));
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "brain") });
    return view;
  }
  async brainPage(slug: string): Promise<BrainPage> {
    const page = brainPageShown(await this.call<unknown>("GET", `/brain/pages/${brainPath(slug)}`));
    if (!page) throw new ApiError(502, { error: t("bridge.unshowable", "page") });
    return page;
  }
  async editBrainPage(slug: string, edit: BrainPageEdit): Promise<BrainPage> {
    const page = brainPageShown(await this.call<unknown>("PATCH", `/brain/pages/${brainPath(slug)}`, edit));
    if (!page) throw new ApiError(502, { error: t("bridge.unshowable", "page") });
    return page;
  }
  forgetBrainPage(slug: string) { return this.call<null>("DELETE", `/brain/pages/${brainPath(slug)}`); }
  async exportBrain(): Promise<Blob> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl("/brain/export", { method: "GET", credentials: "omit", cache: "no-store", headers: this.headers({ accept: "application/zip" }) });
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
    return new Blob([await response.arrayBuffer()], { type: "application/zip" });
  }
  async importBrain(zip: Blob): Promise<BrainImportPreview & { memory?: number }> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl("/brain/import", { method: "POST", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", "content-type": "application/zip" }), body: zip });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    if (!payload || typeof payload.importId !== "string" || !/^imp_[a-f0-9]{32}$/.test(payload.importId) || typeof payload.counts !== "object") {
      throw new ApiError(502, { error: t("bridge.unshowable", "import") });
    }
    const counts = Object.fromEntries(BRAIN_TYPES.map((t) => [t, Number(payload.counts?.[t]) || 0])) as BrainImportPreview["counts"];
    const skipped = Array.isArray(payload.skipped) ? payload.skipped.filter((x: any) => x && typeof x.name === "string" && typeof x.reason === "string").map(({ name, reason }: any) => ({ name, reason })) : [];
    // chat-small (bet B6): a zip from Download everything also brings its Memory back; the cell counts it (proposed additive).
    const memory = Number.isInteger(payload.memory) && payload.memory >= 0 ? { memory: payload.memory as number } : {};
    return { importId: payload.importId, counts, replaces: Number(payload.replaces) || 0, ...memory, skipped, expiresAt: String(payload.expiresAt ?? "") };
  }
  // drive-it slice 4: a LinkedIn export into Contacts (the zip as it is; the preview's counts are checked here).
  // people-entry: kind "csv" (additive) says the file was a CRM's CSV, for the preview's words.
  async importContacts(zip: Blob): Promise<ContactsImportPreview> {
    if (this.disposed) throw new DOMException("Session ended", "AbortError");
    const response = await this.fetchImpl("/tables/contacts/import", { method: "POST", credentials: "omit", cache: "no-store",
      headers: this.headers({ accept: "application/json", "content-type": zip.type || "application/octet-stream" }), body: zip });
    const payload = await response.json().catch(() => null);
    if (response.status === 401) this.ended();
    if (!response.ok) throw new ApiError(response.status, payload);
    if (!payload || typeof payload.importId !== "string" || !/^cimp_[a-f0-9]{32}$/.test(payload.importId)) throw new ApiError(502, { error: t("bridge.unshowable", "import") });
    const skipped = Array.isArray(payload.skipped) ? payload.skipped.filter((x: any) => x && typeof x.reason === "string" && Number.isFinite(x.count)).map(({ reason, count }: any) => ({ reason, count: Number(count) })) : [];
    return { importId: payload.importId, people: Number(payload.people) || 0, newPeople: Number(payload.newPeople) || 0, skipped, expiresAt: String(payload.expiresAt ?? ""), ...(payload.kind === "csv" ? { kind: "csv" } : {}) } as ContactsImportPreview;
  }
  // people-entry: the import's run (runId, tableId) for Undo, kept only in their checked forms.
  async confirmContactsImport(importId: string): Promise<ContactsImportResult & { runId?: string; tableId?: string }> {
    const r = await this.call<any>("POST", `/tables/contacts/import/${encodeURIComponent(importId)}/confirm`);
    const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
    return { added: n(r?.added), updated: n(r?.updated),
      ...(typeof r?.runId === "string" && /^import_[a-f0-9]{32}$/.test(r.runId) && typeof r?.tableId === "string" && /^tbl_[a-f0-9]{24}$/.test(r.tableId) ? { runId: r.runId, tableId: r.tableId } : {}) };
  }
  cancelContactsImport(importId: string) { return this.call<null>("DELETE", `/tables/contacts/import/${encodeURIComponent(importId)}`); }
  confirmBrainImport(importId: string) { return this.call<BrainImportResult & { memory?: number }>("POST", `/brain/import/${encodeURIComponent(importId)}/confirm`); }
  cancelBrainImport(importId: string) { return this.call<null>("DELETE", `/brain/import/${encodeURIComponent(importId)}`); }
  async onboarding(): Promise<OnboardingView> {
    const view = await this.call<any>("GET", "/onboarding");
    if (!view || !["new", "done", "skipped"].includes(view.state)) throw new ApiError(502, { error: t("bridge.unshowable", "welcome") });
    return { state: view.state };
  }
  async answerOnboarding(body: OnboardingAnswers | { skip: true } | { reopen: true }): Promise<OnboardingResult> {
    const result = await this.call<any>("POST", "/onboarding", body);
    if (!result || !["new", "done", "skipped"].includes(result.state) || !(result.firstPrefill === null || typeof result.firstPrefill === "string")) {
      throw new ApiError(502, { error: t("bridge.unshowable", "welcome") });
    }
    return { state: result.state, firstPrefill: result.firstPrefill };
  }
  async suggestions(context: "empty" | "after_run", runId?: string): Promise<Suggestion[]> {
    const query = context === "empty" ? "context=empty" : `context=after_run&runId=${encodeURIComponent(runId ?? "")}`;
    const list = suggestionsShown(await this.call<unknown>("GET", `/suggestions?${query}`), context === "empty" ? 3 : 2);
    if (!list) throw new ApiError(502, { error: t("bridge.unshowable", "suggestions") });
    return list;
  }
  dismissSuggestion(id: string, scope: "today" | "kind") { return this.call<null>("POST", "/suggestions/dismiss", { id, scope }); }
  // The tap counter (counts only; proposed for 7e). It never sends, starts or opens anything.
  tappedSuggestion(id: string) { return this.call<null>("POST", "/suggestions/tap", { id }); }
  // blank-slate OM5: the chat came into view (the first time, or after more than 30 minutes away): ids only.
  chatOpened(agentId: string, chatId: string) { return this.call<null>("POST", "/chat/opened", { agentId, chatId }); }
  async suggestionSettings(): Promise<{ on: boolean; hiddenKinds: SuggestionKind[] }> {
    const view = await this.call<any>("GET", "/settings/suggestions");
    if (!view || typeof view.on !== "boolean" || !Array.isArray(view.hiddenKinds)) throw new ApiError(502, { error: t("bridge.unshowable", "settings") });
    return { on: view.on, hiddenKinds: view.hiddenKinds.filter((kind: any) => SUGGESTION_KINDS.includes(kind)) };
  }
  setSuggestions(body: { on?: boolean; resetHidden?: true }) { return this.call<null>("PUT", "/settings/suggestions", body); }
  // loop-self-bugs: Send problem reports on or off; null from a cell without the switch (404).
  async problemReports(): Promise<boolean | null> {
    try { const view = await this.call<{ on?: unknown }>("GET", "/settings/problem-reports"); return typeof view?.on === "boolean" ? view.on : null; }
    catch (error: any) { if (error?.status === 404) return null; throw error; }
  }
  setProblemReports(on: boolean) { return this.call<null>("PUT", "/settings/problem-reports", { on }); }
  // i18n-es: the customer's language as the cell keeps it ({ lang: null } until a device told it one); `chosen` is a pick
  // in Settings, which a device's browser language never replaces.
  async language(): Promise<{ lang: string | null; chosen: boolean }> {
    const view = await this.call<any>("GET", "/settings/language");
    return { lang: typeof view?.lang === "string" ? view.lang : null, chosen: view?.chosen === true };
  }
  setLanguage(lang: string, chosen: boolean) { return this.call<unknown>("PUT", "/settings/language", { lang, chosen }); }

  // Push notifications (7q): the Settings row. The cell forwards each to the control plane; null: not set up yet (404
  // not_set_up: no sign-in, or before the customer's next sign-in).
  async notifications(): Promise<PushSettingsView | null> {
    try { return pushViewOf(await this.call<unknown>("GET", "/settings/notifications")); }
    catch (error) { if (error instanceof ApiError && error.code === "not_set_up") return null; throw error; }
  }
  async changeNotifications(change: PushSettingsChange) { return pushViewOf(await this.call<unknown>("POST", "/settings/notifications", change)); }
  async addPushDevice(device: PushDeviceAdd) { return pushViewOf(await this.call<unknown>("POST", "/settings/notifications/devices", device)); }
  async revokePushDevice(deviceId: string) { return pushViewOf(await this.call<unknown>("POST", "/settings/notifications/devices/revoke", { deviceId })); }

  // model-choice lane: the models an agent may pick and the own key's state (null: a cell from before, 404); the key is
  // sent once to be kept and never comes back.
  async models(): Promise<{ models: ModelChoice[]; ownKey: OwnKeyView } | null> {
    let answer: unknown;
    try { answer = await this.call<unknown>("GET", "/chat/models"); }
    catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
    const view = modelsOf(answer);
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "settings") });
    return view;
  }
  async setModelKey(key: string): Promise<OwnKeyView> {
    const view = ownKeyOf(await this.call<unknown>("PUT", "/chat/model-key", { key }));
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "settings") });
    return view;
  }
  async removeModelKey(): Promise<OwnKeyView> {
    const view = ownKeyOf(await this.call<unknown>("DELETE", "/chat/model-key"));
    if (!view) throw new ApiError(502, { error: t("bridge.unshowable", "settings") });
    return view;
  }

  // lane telegram: the Settings row. null: this Tallis has no Telegram bot set up (404 not_set_up).
  async telegram(): Promise<TelegramView | null> {
    let answer: unknown;
    try { answer = await this.call<unknown>("GET", "/settings/telegram"); }
    catch (error) { if (error instanceof ApiError && error.code === "not_set_up") return null; throw error; }
    const view = telegramViewOf(answer);
    if (!view) throw new ApiError(502, { error: TELEGRAM_SHAPE() });
    return view;
  }
  async telegramCode(): Promise<TelegramCode> {
    const code = telegramCodeOf(await this.call<unknown>("POST", "/settings/telegram/code"));
    if (!code) throw new ApiError(502, { error: TELEGRAM_SHAPE() });
    return code;
  }
  async unlinkTelegram(): Promise<void> { await this.call<null>("POST", "/settings/telegram/unlink"); }

  // plans-and-upgrade (decision 26): the plan's meter (percents and reset times, never dollars), and the upgrade.
  async plan(): Promise<PlanView | null> { return planViewOf(await this.call<unknown>("GET", "/plan")); }
  async upgradePlan(to: string): Promise<PlanView | null> { return planViewOf(await this.call<unknown>("POST", "/plan/upgrade", { to })); }

  // debug-replay: whether this cell records the chat page (its config's recordSessions), and one batch of
  // rrweb events kept in the customer's own cell. Recording never ends the session or blocks the chat: a
  // failure is "off" here, and a status the recorder reads for itself.
  async recordingStatus(): Promise<{ on: boolean }> {
    if (this.disposed) return { on: false };
    try {
      const response = await this.fetchImpl("/recording", { method: "GET", credentials: "omit", cache: "no-store", headers: this.headers({ accept: "application/json" }) });
      const payload = await response.json().catch(() => null);
      return { on: response.ok && payload?.on === true };
    } catch { return { on: false }; }
  }
  async sendRecording(batch: { session: string; seq: number; events: unknown[] }, keepalive = false): Promise<number> {
    if (this.disposed) return 0;
    const response = await this.fetchImpl("/recording", { method: "POST", credentials: "omit", cache: "no-store", keepalive,
      headers: this.headers({ accept: "application/json", "content-type": "application/json; charset=utf-8" }), body: JSON.stringify(batch) });
    return response.status;
  }








  connectEvents() {
    if (this.disposed || this.stream) return;
    const controller = new AbortController();
    this.stream = controller;
    let offlineTimer: ReturnType<typeof setTimeout> | null = null, toldOffline = false;
    const stopOfflineTimer = () => { if (offlineTimer !== null) clearTimeout(offlineTimer); offlineTimer = null; };
    controller.signal.addEventListener("abort", stopOfflineTimer);
    void (async () => {
      let failures = 0;
      while (!this.disposed && !controller.signal.aborted) {
        let idle = false, wasHealthy = false;
        const attempt = new AbortController();
        const abortAttempt = () => attempt.abort();
        controller.signal.addEventListener("abort", abortAttempt);
        let idleTimer: ReturnType<typeof setTimeout> | null = null, stableTimer: ReturnType<typeof setTimeout> | null = null;
        // Review CS-2: a stream counts as back (online, the notice's wait and the back-off reset) only once it has stayed
        // open streamStableMs or brought an event: one that opens and ends at once, again and again, is still offline.
        const healthy = () => {
          if (wasHealthy || attempt.signal.aborted) return;
          wasHealthy = true; failures = 0; stopOfflineTimer(); toldOffline = false; this.emit({ type: "online" });
        };
        const heard = () => { if (idleTimer !== null) clearTimeout(idleTimer); idleTimer = setTimeout(() => { idle = true; attempt.abort(); }, this.streamIdleMs); };
        try {
          heard();
          const response = await this.fetchImpl("/events", { method: "GET", credentials: "omit", cache: "no-store", signal: attempt.signal,
            headers: this.headers({ accept: "text/event-stream", ...(this.lastSeq > 0 ? { "last-event-id": String(this.lastSeq) } : {}) }) });
          if (response.status === 401) { this.ended(); return; }
          if (!response.ok || !response.body) throw new ApiError(response.status, null);
          stableTimer = setTimeout(healthy, this.streamStableMs);
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          const feed = sseParser((message) => this.accept(message));
          heard();
          for (;;) {
            const { value, done } = await reader.read(); if (done) break;
            heard(); const before = this.lastSeq; feed(value); if (this.lastSeq > before) healthy();
          }
        } catch { /* reconnect below */ } finally {
          if (idleTimer !== null) clearTimeout(idleTimer);
          if (stableTimer !== null) clearTimeout(stableTimer);
          controller.signal.removeEventListener("abort", abortAttempt);
        }
        if (this.disposed || controller.signal.aborted) return;
        if (!toldOffline && offlineTimer === null) offlineTimer = setTimeout(() => { offlineTimer = null; toldOffline = true; this.emit({ type: "offline" }); }, this.offlineNoticeMs);
        if (idle && wasHealthy) continue;
        await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS[Math.min(failures++, RECONNECT_MS.length - 1)]));
      }
    })();
  }
  private accept(message: SseMessage) {
    let event: ChatEvent;
    try { event = JSON.parse(message.data); } catch { return; }
    if (!event || typeof event !== "object" || !Number.isSafeInteger(event.seq) || typeof event.type !== "string") return;
    if (event.seq <= this.lastSeq) return;
    this.lastSeq = event.seq;
    this.emit({ type: "event", detail: event });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stream?.abort(); this.stream = null;
  }
}
