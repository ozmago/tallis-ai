import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { BrainImportPreview, BrainImportResult, BrainPage, BrainPageSummary, BrainPageType, ImportItemKind, MemoryImportItem, MemoryImportPreview, MemoryImportResult, OldChatHitView, OldChatsImportView, OldChatsService } from "@tallis/contracts";
import type { LoadState, MemoryItem, OrderRecord } from "./types";
import { icon, loadMessage, relativeTime } from "./view-common";
import { importAddedLine } from "./card-text";
import { locale, t } from "./i18n.ts";

// The Memory tab (7e): what the customer told Tallis, with Correct, Forget and Export, and the settings for
// suggestions. Only what the customer said is here; nothing inferred.
// plain-ui (decision 52): no line under the title. Forget does not reach the 30-day backups until backups honour
// tombstones (integrator, 2026-09-30): that fact shows after a forget, in Recently deleted (undo.ts BACKUP_LINE).
const LABEL: Record<string, Parameters<typeof t>[0]> = { "profile.role": "memory.label.role", "profile.target": "memory.label.target", "profile.place": "memory.label.place", "profile.helpWith": "memory.label.helpWith" };

export type MemoryPanel = {
  open: string | null;   // ui-simplify U3: the one item whose details show (a tap on its line)
  moreOpen: boolean;     // More is open (a tap, or the chat's "Tallis learned" line that opens Memory)
  editing: string | null; editText: string; pending: string | null; note: string; error: string;
  settings: { on: boolean; hiddenKinds: readonly string[] } | null;
  // shopping slice 2: the orders you confirmed (the next buy card on the same site lists them).
  orders: readonly OrderRecord[];
};
export const newMemoryPanel = (): MemoryPanel => ({ open: null, moreOpen: false, editing: null, editText: "", pending: null, note: "", error: "", settings: null, orders: [] });
// The orders you confirmed in the last 90 days; a new buy card on the same site lists them (that is where they matter).
export type MemoryActions = {
  retry(): void; toggle(row: MemoryItem): void; edit(row: MemoryItem): void; setEdit(text: string): void; save(row: MemoryItem): void; forget(row: MemoryItem): void;
  share(row: MemoryItem, on: boolean): void;
  exportAll(): void; setNote(text: string): void; addNote(): void;
  setSuggestions(on: boolean): void; resetHidden(): void; reopenWelcome(): void;
  deleteOrder(order: OrderRecord): void;
};

// memory-share (decision 48): on = Tallis may use the item in searches and on other sites (the default); off = only for
// Tallis: its words never leave the cell, and Tallis searches with general words instead.
export const SHARE_ON = () => t("memory.share.on");
export const SHARE_OFF = () => t("memory.share.off");
const shareSwitch = (row: MemoryItem, panel: MemoryPanel, actions: MemoryActions) => {
  const on = row.share !== "private";
  return html`<label class="switch-row" title=${t("memory.share.title")}><input type="checkbox" role="switch" data-memory-share .checked=${on} ?disabled=${panel.pending === row.id} @change=${(event: Event) => actions.share(row, (event.currentTarget as HTMLInputElement).checked)}><span>${on ? SHARE_ON() : SHARE_OFF()}</span></label>`;
};

// ui-simplify U3 (Sally's call, 2026-10-16: "too much going on"): a calm list. What Tallis remembers, one line each; a tap
// opens that one item (all its words, where it came from, the share switch, Correct and Forget). The add box and the
// importer stay on top; the learned pages stay visible; Export, chats from other AIs, orders and suggestions sit under More.
// `brain` (7g): the "What Tallis learned" section; `importer` (7i): "Import from another AI"; `oldChats` (7k).
export function memoryView(state: LoadState<readonly MemoryItem[]>, panel: MemoryPanel, actions: MemoryActions, brain: unknown = nothing, importer: unknown = nothing, oldChats: unknown = nothing) {
  // Personal notes are only one part of Memory; learned pages have their own list and states.
  const message = state.phase === "empty" ? nothing : loadMessage(state, t("memory.empty"), actions.retry);
  const settings = panel.settings;
  return html`<section class="management-view memory-view" data-memory-view><header class="view-header"><div><h1>${t("memory.title")}</h1></div></header>
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
    <form class="memory-add" @submit=${(event: SubmitEvent) => { event.preventDefault(); actions.addNote(); }}>
      <label>${t("memory.add")}<textarea rows="1" maxlength="300" data-memory-note .value=${panel.note} @input=${(event: Event) => actions.setNote((event.currentTarget as HTMLTextAreaElement).value)}></textarea></label>
      <button class="button secondary" type="submit" ?disabled=${panel.pending === "note" || !panel.note.trim()}>${t("common.save")}</button>
    </form>
    ${importer}
    ${message ?? html`<ul class="memory-rows" data-memory-list>${repeat(state.data, (row) => row.id, (row) => memoryRow(row, panel, actions))}</ul>`}
    ${brain}
    <details class="memory-more" data-memory-more ?open=${panel.moreOpen} @toggle=${(event: Event) => { panel.moreOpen = (event.currentTarget as HTMLDetailsElement).open; }}><summary>${t("memory.more")}</summary>
      <div class="inline-actions"><button type="button" class="button secondary" data-memory-export @click=${() => actions.exportAll()}>${icon("download", 16)}${t("memory.export")}</button></div>
      ${oldChats}
      ${panel.orders.length ? html`<section class="memory-orders" aria-label=${t("memory.orders.label")} data-memory-orders><h2>${t("memory.orders.title")}</h2>
        ${panel.orders.map((o) => html`<article class="memory-card" data-order=${o.id}><p><span class="card-note">${o.site}</span>${o.total ? html` · <strong>${o.total}</strong>` : nothing}${o.lines.length ? html`<br><span class="order-lines">${o.lines.join(" · ")}</span>` : nothing}</p><div class="card-foot"><span>${new Date(o.at).toLocaleDateString(locale())}</span><div class="inline-actions"><button class="button danger quiet" data-order-delete ?disabled=${panel.pending === o.id} @click=${() => actions.deleteOrder(o)}>${t("memory.delete")}</button></div></div></article>`)}</section>` : nothing}
      <section class="memory-settings" aria-label=${t("memory.suggestions.label")}>
        <label class="switch-row"><input type="checkbox" role="switch" data-suggestions-switch ?checked=${settings?.on ?? true} ?disabled=${!settings || panel.pending === "settings"} @change=${(event: Event) => actions.setSuggestions((event.currentTarget as HTMLInputElement).checked)}><span>${t("memory.suggestions", settings?.on !== false)}</span></label>
        <div class="inline-actions">
          <button type="button" class="button quiet" data-reopen-welcome @click=${() => actions.reopenWelcome()}>${t("memory.reopenWelcome")}</button>
          ${settings && settings.hiddenKinds.length ? html`<button type="button" class="button quiet" data-reset-hidden ?disabled=${panel.pending === "settings"} @click=${() => actions.resetHidden()}>${t("memory.resetHidden")}</button>` : nothing}
        </div>
      </section>
    </details>
  </section>`;
}

// One line; its details only while it is open (or being corrected).
function memoryRow(row: MemoryItem, panel: MemoryPanel, actions: MemoryActions) {
  const open = panel.open === row.id || panel.editing === row.id;
  const from = row.source === "welcome" ? t("memory.from.welcome") : row.source === "import" ? t("memory.from.import") : t("memory.from.you");
  return html`<li class="memory-row ${open ? "open" : ""}" data-memory-item=${row.id}>
    <button type="button" class="link-inline memory-line" data-memory-open aria-expanded=${open ? "true" : "false"} @click=${() => actions.toggle(row)}>${row.key ? html`<span class="memory-key">${t(LABEL[row.key] ?? "memory.label.profile")}</span>` : nothing}<span class="memory-text">${row.text}</span></button>
    ${!open ? nothing : panel.editing === row.id
      ? html`<div class="memory-detail"><textarea rows="3" maxlength="300" aria-label=${t("memory.correctLabel")} .value=${panel.editText} @input=${(event: Event) => actions.setEdit((event.currentTarget as HTMLTextAreaElement).value)}></textarea><div class="inline-actions"><button class="button primary" data-memory-save ?disabled=${panel.pending === row.id || !panel.editText.trim()} @click=${() => actions.save(row)}>${t("memory.saveCorrection")}</button><button class="button quiet" @click=${() => actions.edit(row)}>${t("common.cancel")}</button></div></div>`
      : html`<div class="memory-detail" data-memory-detail><p class="memory-full">${row.text}</p><p class="card-note">${from} · ${relativeTime(Date.parse(row.updatedAt))}</p>
        <div class="inline-actions">${shareSwitch(row, panel, actions)}<button class="button quiet" data-memory-correct @click=${() => actions.edit(row)}>${t("memory.correct")}</button><button class="button danger quiet" data-memory-forget ?disabled=${panel.pending === row.id} @click=${() => actions.forget(row)}>${t("memory.forget")}</button></div></div>`}
  </li>`;
}

// ---- 7g: what Tallis learned (the brain) ------------------------------------------------------------------------
// Pages the agent saved on jobs, or the customer imported: find, read, correct, forget; download all of them as
// Markdown files (gbrain, Obsidian or any text editor open them); add pages from such a zip after a preview.
// plain-ui (decision 52): a title and its buttons; Download says "Markdown" in its tooltip, not in a paragraph.
const TYPE_LABEL = (type: BrainPageType) => t(`memory.brain.type.${type}`);
const typeCount = (type: BrainPageType, n: number) => t(`memory.brain.count.${type}`, n);
const sourceShown = (source: string) => { try { return /^https?:\/\//i.test(source) ? new URL(source).host.replace(/^www\./, "") : source.startsWith("job:") ? t("memory.brain.source.job") : source; } catch { return t("memory.brain.source.page"); } };

export type BrainPanel = {
  query: string; open: string | null; page: BrainPage | null; editing: boolean; editText: string; pending: string | null; error: string;
  // chat-small (bet B6): `memory`, the Memory items a zip from Download everything brings back (proposed additive).
  preview: (BrainImportPreview & { memory?: number }) | null; added: (BrainImportResult & { memory?: number }) | null;
};
export const newBrainPanel = (): BrainPanel => ({ query: "", open: null, page: null, editing: false, editText: "", pending: null, error: "", preview: null, added: null });
export type BrainActions = {
  retry(): void; search(query: string): void; open(slug: string): void; edit(): void; setEdit(text: string): void; save(): void; forget(slug: string): void;
  exportAll(): void; pick(file: File): void; confirmImport(): void; cancelImport(): void;
};

// Keyed by slug (zero-flakes): a list read that reorders the pages (a corrected page moves to the top) must not hand one
// page's Forget button to another page under a tap already on its way.
export function brainView(state: LoadState<readonly BrainPageSummary[]>, panel: BrainPanel, actions: BrainActions) {
  const message = loadMessage(state, panel.query ? t("memory.nothingMatches") : t("memory.brain.empty"), actions.retry);
  const preview = panel.preview;
  const total = preview ? Object.values(preview.counts).reduce((n, c) => n + c, 0) : 0;
  const memoryBack = preview?.memory ?? 0;
  return html`<section class="memory-brain" aria-label=${t("memory.brain.title")} data-brain-view>
    <header class="view-header"><div><h2 data-brain-line>${t("memory.brain.title")}</h2></div>
      <div class="inline-actions"><button type="button" class="button secondary" data-brain-export title=${t("memory.brain.downloadTitle")} @click=${() => actions.exportAll()}>${icon("download", 16)}${t("memory.brain.download")}</button>
        <label class="button secondary">${icon("upload", 16)}${t("memory.brain.addPages")}<input type="file" accept=".zip,application/zip" hidden data-brain-import @change=${(event: Event) => { const input = event.currentTarget as HTMLInputElement; const file = input.files?.[0]; input.value = ""; if (file) actions.pick(file); }}></label></div></header>
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
    ${preview ? html`<article class="memory-card" data-brain-preview>${memoryBack ? html`<p data-brain-memory>${t("memory.brain.memoryBack", memoryBack)}</p>` : nothing}${total || !memoryBack ? html`<p>${total ? t("memory.brain.preview", total, (Object.keys(preview.counts) as BrainPageType[]).filter((type) => preview.counts[type]).map((type) => typeCount(type, preview.counts[type])).join(", ")) : t("memory.brain.nothingToAdd")}</p>` : nothing}
      ${preview.replaces ? html`<p class="card-note" data-brain-replaces>${t("memory.brain.replaces", preview.replaces)}</p>` : nothing}
      ${preview.skipped.length ? html`<p class="card-note" data-brain-skipped>${t("memory.brain.skipped", preview.skipped.length)}</p>` : nothing}
      <div class="inline-actions">${total || memoryBack ? html`<button class="button primary" data-brain-import-confirm ?disabled=${panel.pending === "import"} @click=${() => actions.confirmImport()}>${t("memory.brain.add")}</button>` : nothing}<button class="button quiet" data-brain-import-cancel @click=${() => actions.cancelImport()}>${t("common.cancel")}</button></div></article>` : nothing}
    ${panel.added ? html`<p class="card-note" role="status" data-brain-added>${t("memory.brain.added", panel.added.added, panel.added.updated)}${panel.added.memory ? ` ${t("memory.brain.memoryAdded", panel.added.memory)}` : ""}</p>` : nothing}
    <form class="memory-add" role="search" @submit=${(event: SubmitEvent) => { event.preventDefault(); actions.search(panel.query); }}>
      <label>${t("memory.find")}<input type="search" maxlength="200" data-brain-search .value=${panel.query} @input=${(event: Event) => actions.search((event.currentTarget as HTMLInputElement).value)}></label>
    </form>
    ${message ?? html`<div class="memory-list">${repeat(state.data, (row) => row.slug, (row) => html`<article class="memory-card" data-brain-page=${row.slug}>
      <button type="button" class="link-button" data-brain-open aria-expanded=${panel.open === row.slug ? "true" : "false"} @click=${() => actions.open(row.slug)}>${row.title} <span class="card-note">${TYPE_LABEL(row.type)}</span></button>
      ${panel.open === row.slug && panel.page?.slug === row.slug ? brainPageView(panel.page, panel, actions) : nothing}
      <div class="card-foot"><span>${row.origin === "imported" ? t("memory.from.you") : t("memory.brain.learned")} · ${relativeTime(Date.parse(row.updatedAt))}</span><div class="inline-actions"><button class="button danger quiet" data-brain-forget ?disabled=${panel.pending === row.slug} @click=${() => actions.forget(row.slug)}>${t("memory.forget")}</button></div></div></article>`)}</div>`}
  </section>`;
}

function brainPageView(page: BrainPage, panel: BrainPanel, actions: BrainActions) {
  return html`<div class="brain-page" data-brain-detail>
    ${panel.editing
      ? html`<textarea rows="3" maxlength="2000" aria-label=${t("memory.brain.correctLabel")} .value=${panel.editText} @input=${(event: Event) => actions.setEdit((event.currentTarget as HTMLTextAreaElement).value)}></textarea><div class="inline-actions"><button class="button primary" data-brain-save ?disabled=${panel.pending === page.slug} @click=${() => actions.save()}>${t("memory.saveCorrection")}</button><button class="button quiet" @click=${() => actions.edit()}>${t("common.cancel")}</button></div>`
      : html`${page.summary ? html`<p data-brain-summary>${page.summary}</p>` : nothing}${page.body ? html`<div class="brain-body" data-brain-body>${page.body}</div>` : nothing}<div class="inline-actions"><button class="button quiet" data-brain-correct @click=${() => actions.edit()}>${t("memory.correct")}</button></div>`}
    ${page.timeline.length ? html`<ul class="brain-timeline">${page.timeline.slice(0, 20).map((e) => html`<li><span class="card-note">${e.date} · ${sourceShown(e.source)}</span> ${e.text}</li>`)}</ul>` : nothing}
  </div>`;
}

// ---- 7i: bring what another AI knows about you --------------------------------------------------------------------
// Two steps on one card: copy our prompt into the other assistant, paste its answer back. The cell reads it into single
// lines; the customer ticks what to keep (all lines start ticked) and which lines Tallis should read on every
// job ("Always remember", into Memory). Everything else ticked goes to "What Tallis learned". Nothing is kept before Add.
// plain-ui (decision 52): the closed card is a title and one button; the steps say the rest when it opens.
export const IMPORT_WHERE_LINE = () => t("memory.import.where");
const KIND_HEADING = (kind: ImportItemKind) => t(`memory.import.kind.${kind}`);
const KIND_ORDER: readonly ImportItemKind[] = ["profile", "preference", "project", "person", "company", "note"];

export type ImportPanel = {
  open: boolean; prompt: string; copied: boolean; text: string; pending: boolean; error: string;
  preview: MemoryImportPreview | null; keep: ReadonlySet<string>; always: ReadonlySet<string>; result: MemoryImportResult | null;
  added: { memory: number; learned: number } | null;   // QM5: what the customer ticked, counted as they ticked it
  gen: number;   // bumped by Cancel and Add, so a preview that comes back late is dropped
};
export const newImportPanel = (): ImportPanel => ({ open: false, prompt: "", copied: false, text: "", pending: false, error: "", preview: null, keep: new Set(), always: new Set(), result: null, added: null, gen: 0 });
export type ImportActions = {
  toggle(): void; copy(): void; setText(text: string): void; read(): void;
  keep(id: string, on: boolean): void; always(id: string, on: boolean): void; add(): void; cancel(): void;
};

export function importView(panel: ImportPanel, actions: ImportActions) {
  if (!panel.open) {
    return html`<section class="memory-import" aria-label=${t("memory.import.title")} data-import>
      <div class="memory-import-head"><div><h2>${t("memory.import.title")}</h2></div>
        <button type="button" class="button secondary" data-import-open @click=${() => actions.toggle()}>${t("memory.import.open")}</button></div>
      ${panel.result ? html`<p class="card-note" role="status" data-import-result>${panel.added ? importAddedLine(panel.added.memory, panel.added.learned)
        : t("memory.import.result", panel.result.memory, panel.result.pagesAdded, panel.result.pagesUpdated)}</p>` : nothing}
    </section>`;
  }
  const preview = panel.preview;
  return html`<section class="memory-import open" aria-label=${t("memory.import.title")} data-import>
    <div class="memory-import-head"><div><h2>${t("memory.import.title")}</h2></div>
      <button type="button" class="button quiet" data-import-close @click=${() => actions.cancel()}>${t("common.cancel")}</button></div>
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
    ${preview ? importPreviewView(preview, panel, actions) : html`
      <ol class="import-steps">
        <li><p>${t("memory.import.step1")}</p>
          <textarea readonly rows="6" data-import-prompt aria-label=${t("memory.import.promptLabel")} .value=${panel.prompt}></textarea>
          <div class="inline-actions"><button type="button" class="button secondary" data-import-copy ?disabled=${!panel.prompt} @click=${() => actions.copy()}>${panel.copied ? t("memory.import.copied") : t("memory.import.copy")}</button></div></li>
        <li><p>${t("memory.import.step2")}</p>
          <textarea rows="8" maxlength="50000" data-import-paste aria-label=${t("memory.import.pasteLabel")} .value=${panel.text} @input=${(event: Event) => actions.setText((event.currentTarget as HTMLTextAreaElement).value)}></textarea>
          <div class="inline-actions"><button type="button" class="button primary" data-import-read ?disabled=${panel.pending || !panel.text.trim()} @click=${() => actions.read()}>${t("memory.import.read")}</button></div></li>
      </ol>`}
  </section>`;
}

function importPreviewView(preview: MemoryImportPreview, panel: ImportPanel, actions: ImportActions) {
  const left = [
    preview.dropped.secrets ? t("memory.import.secrets", preview.dropped.secrets) : "",
    preview.dropped.rules ? t("memory.import.rules", preview.dropped.rules) : "",
  ].filter(Boolean);
  const kept = preview.items.filter((i) => panel.keep.has(i.id)).length;
  if (!preview.items.length) {
    return html`<p data-import-empty>${t("memory.import.empty")}</p>
      <div class="inline-actions"><button type="button" class="button secondary" data-import-again @click=${() => actions.cancel()}>${t("common.tryAgain")}</button></div>`;
  }
  return html`<p>${t("memory.import.choose")}</p>
    <p class="card-note">${IMPORT_WHERE_LINE()}</p>
    ${left.length ? html`<p class="card-note" data-import-left>${t("memory.import.left", left.join(", "))}</p>` : nothing}
    ${preview.dropped.overCap ? html`<p class="card-note" data-import-overcap>${t("memory.import.overCap", preview.dropped.overCap)}</p>` : nothing}
    ${KIND_ORDER.filter((k) => preview.items.some((i) => i.kind === k)).map((k) => html`<fieldset class="import-group" data-import-group=${k}><legend>${KIND_HEADING(k)}</legend>
      ${preview.items.filter((i) => i.kind === k).map((i) => importItemView(i, panel, actions))}</fieldset>`)}
    <div class="inline-actions"><button type="button" class="button primary" data-import-add ?disabled=${panel.pending || kept === 0} @click=${() => actions.add()}>${t("memory.import.add", kept)}</button></div>`;
}

function importItemView(item: MemoryImportItem, panel: ImportPanel, actions: ImportActions) {
  const kept = panel.keep.has(item.id);
  return html`<div class="import-item" data-import-item=${item.id}>
    <label class="import-keep"><input type="checkbox" data-import-keep .checked=${kept} @change=${(event: Event) => actions.keep(item.id, (event.currentTarget as HTMLInputElement).checked)}>
      <span>${item.title ? html`<strong>${item.title}:</strong> ` : nothing}${item.text}${item.date ? html` <span class="card-note import-date">${item.date}</span>` : nothing}</span></label>
    ${item.canAlways ? html`<label class="import-always"><input type="checkbox" data-import-always .checked=${panel.always.has(item.id)} ?disabled=${!kept || (!panel.always.has(item.id) && panel.always.size >= (panel.preview?.memoryRoom ?? 0))} @change=${(event: Event) => actions.always(item.id, (event.currentTarget as HTMLInputElement).checked)}><span>${t("memory.import.always")}</span></label>` : nothing}
  </div>`;
}

// ---- 7k: chats from other assistants --------------------------------------------------------------------------------
// Upload an export file; the cell reads it (the card polls); the customer sees the counts and adds or cancels; added
// chats can be searched, and deleted one by one or by import. Where to get each file: our research note of 2026-10-03.
// plain-ui (decision 52): "not in the nightly backups" shows on the file's card before Add, where it matters.
export const OLD_CHATS_BACKUP_LINE = () => t("memory.old.backup");
export const SERVICE_LABEL: Record<OldChatsService, string> = { chatgpt: "ChatGPT", claude: "Claude", grok: "Grok", perplexity: "Perplexity" };
const WHERE = (): readonly [string, string][] => [
  ["ChatGPT", t("memory.old.where.chatgpt")],
  ["Claude", t("memory.old.where.claude")],
  ["Grok", t("memory.old.where.grok")],
  ["Perplexity", t("memory.old.where.perplexity")],
];

export type OldChatsPanel = { imports: readonly OldChatsImportView[]; uploading: boolean; pending: string | null; error: string; query: string; hits: readonly OldChatHitView[] | null };
export const newOldChatsPanel = (): OldChatsPanel => ({ imports: [], uploading: false, pending: null, error: "", query: "", hits: null });
export type OldChatsActions = { pick(file: File): void; add(id: string): void; remove(id: string): void; search(q: string): void; deleteChat(chatId: string): void };

function importLine(v: OldChatsImportView) {
  const who = v.service ? SERVICE_LABEL[v.service] : t("memory.old.who");
  const span = v.from && v.to ? (v.from === v.to ? t("memory.old.on", v.from) : t("memory.old.fromTo", v.from, v.to)) : "";
  return t("memory.old.line", who, v.chats, span);
}
function skippedLine(v: OldChatsImportView) {
  const parts = [
    v.skipped.attachments ? t("memory.old.attachments", v.skipped.attachments) : "",
    v.skipped.unreadable ? t("memory.old.unreadable", v.skipped.unreadable) : "",
    v.skipped.overCap ? t("memory.old.overCap", v.skipped.overCap) : "",
  ].filter(Boolean);
  return parts.length ? t("memory.old.notAdded", parts.join(", ")) : "";
}

export function oldChatsView(panel: OldChatsPanel, actions: OldChatsActions) {
  const busy = panel.uploading || panel.imports.some((v) => v.state === "reading");
  const done = panel.imports.filter((v) => v.state === "done");
  return html`<section class="memory-brain memory-old-chats" aria-label=${t("memory.old.title")} data-old-chats>
    <header class="view-header"><div><h2>${t("memory.old.title")}</h2></div>
      <div class="inline-actions"><label class="button secondary" aria-disabled=${busy ? "true" : "false"}>${icon("upload", 16)}${panel.uploading ? t("memory.old.uploading") : t("memory.old.upload")}<input type="file" accept=".zip,.json,application/zip,application/json" hidden data-old-chats-upload ?disabled=${busy} @change=${(event: Event) => { const input = event.currentTarget as HTMLInputElement; const file = input.files?.[0]; input.value = ""; if (file) actions.pick(file); }}></label></div></header>
    <details class="old-chats-where"><summary>${t("memory.old.whereQ")}</summary><ul>${WHERE().map(([who, how]) => html`<li><strong>${who}:</strong> ${how}</li>`)}</ul></details>
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
    ${panel.imports.map((v) => html`<article class="memory-card" data-old-chats-import=${v.importId} data-state=${v.state}>
      ${v.state === "reading" ? html`<p data-old-chats-reading>${t("memory.old.reading")}</p><div class="inline-actions"><button class="button quiet" data-old-chats-cancel ?disabled=${panel.pending === v.importId} @click=${() => actions.remove(v.importId)}>${t("common.cancel")}</button></div>`
        : v.state === "ready" ? html`<p data-old-chats-ready>${importLine(v)}</p>${skippedLine(v) ? html`<p class="card-note" data-old-chats-skipped>${skippedLine(v)}</p>` : nothing}<p class="card-note" data-old-chats-backup>${OLD_CHATS_BACKUP_LINE()}</p>
          <div class="inline-actions"><button class="button primary" data-old-chats-add ?disabled=${panel.pending === v.importId} @click=${() => actions.add(v.importId)}>${t("memory.old.add", v.chats)}</button><button class="button quiet" data-old-chats-cancel ?disabled=${panel.pending === v.importId} @click=${() => actions.remove(v.importId)}>${t("common.cancel")}</button></div>`
        : v.state === "failed" ? html`<p class="form-error" data-old-chats-failed>${v.error ?? t("memory.old.failed")}</p><div class="inline-actions"><button class="button quiet" data-old-chats-dismiss @click=${() => actions.remove(v.importId)}>${t("memory.old.dismiss")}</button></div>`
        : html`<p data-old-chats-done>${importLine(v)}</p><div class="card-foot"><span>${t("memory.old.added", relativeTime(Date.parse(v.createdAt)))}</span><div class="inline-actions"><button class="button danger quiet" data-old-chats-delete ?disabled=${panel.pending === v.importId} @click=${() => actions.remove(v.importId)}>${t("memory.old.deleteAll")}</button></div></div>`}
    </article>`)}
    ${done.length ? html`<form class="memory-add" role="search" @submit=${(event: SubmitEvent) => { event.preventDefault(); actions.search(panel.query); }}>
      <label>${t("memory.old.find")}<input type="search" maxlength="200" data-old-chats-search .value=${panel.query} @input=${(event: Event) => actions.search((event.currentTarget as HTMLInputElement).value)}></label></form>
      ${panel.hits === null ? nothing : panel.hits.length === 0 ? html`<p class="card-note" data-old-chats-none>${t("memory.nothingMatches")}</p>` : html`<div class="memory-list">${panel.hits.map((h) => html`<article class="memory-card" data-old-chat=${h.chatId}>
        <p><strong>${h.title}</strong><br><span class="old-chat-excerpt">${h.excerpt}</span></p>
        <div class="card-foot"><span>${SERVICE_LABEL[h.service]}${h.date ? ` · ${h.date}` : ""}</span><div class="inline-actions"><button class="button danger quiet" data-old-chat-delete ?disabled=${panel.pending === h.chatId} @click=${() => actions.deleteChat(h.chatId)}>${t("memory.old.deleteChat")}</button></div></div></article>`)}</div>`}` : nothing}
  </section>`;
}
