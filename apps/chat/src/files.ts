import { html, nothing } from "lit";
import type { FileRef, FileView, FilesList, LoadState } from "./types";
import { formatBytes, icon, loadMessage, relativeTime } from "./view-common";
import { t } from "./i18n.ts";

// The Files tab (files lane): what the customer gave Tallis and what Tallis made for them. Upload (button or drop),
// search, filter, open, download, rename, use in chat and delete. A file's bytes are fetched with the session header
// and shown from a Blob: images in place, text as text, a PDF in its own tab; HTML, SVG and anything else only
// download, so nothing a customer stores runs as a page here.
// plain-ui (decision 52): a title, chips and the list. The undo and backup facts show after a delete (the Undo toast and
// Recently deleted), not under the title.
export type FilesFilter = "" | "uploaded" | "made" | "downloaded" | "email" | "image" | "document";
// At most 4 chips: All, Uploaded, Made by Tallis, More; More shows the rest (Jev unsure, 0.18: our own call).
// Each chip's words are looked up when drawn (`label()`), so a language switch shows the new words.
type FilterChip = { id: FilesFilter; label: () => string };
export const FILTERS: ReadonlyArray<FilterChip> = [
  { id: "", label: () => t("files.filter.all") }, { id: "uploaded", label: () => t("files.filter.uploaded") }, { id: "made", label: () => t("files.filter.made") },
];
export const MORE_FILTERS: ReadonlyArray<FilterChip> = [
  { id: "downloaded", label: () => t("files.filter.downloaded") }, { id: "email", label: () => t("files.filter.email") }, { id: "image", label: () => t("files.filter.image") }, { id: "document", label: () => t("files.filter.document") },
];
// Where a file came from, in plain words. save-files: a download or a PDF with no run (runId null) is the person's own.
export const sourceLine = (file: { source: string; origin?: string | null; runId?: string | null }) => file.source === "made" ? t("files.source.made")
  : file.source === "downloaded" && file.runId === null ? (file.origin ? t("files.source.yoursFrom", file.origin) : t("files.source.yours"))
  : file.source === "downloaded" ? (file.origin ? t("files.source.downloadedFrom", file.origin) : t("files.source.downloaded"))
  : file.source === "email" ? t("files.source.email") : t("files.source.uploaded");
// Images shown in place, by the type the cell sniffed from the bytes; PDF opens in a tab of its own.
export const PREVIEW_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const TEXT_PREVIEW_TYPES = (type: string) => type.startsWith("text/") && type !== "text/html" || type === "application/json";
export const TEXT_PREVIEW_CHARS = 200_000;
export const THUMB_MAX_BYTES = 2 * 1024 * 1024;

export type FilePreview = { file: FileRef; url: string | null; text: string | null; cut: boolean; loading: boolean; error: string };
export type FilesPanel = {
  query: string; filter: FilesFilter; uploading: number; error: string; note: string;
  renaming: string | null; renameText: string; pending: string | null;
  selected: Set<string>; dragging: boolean; more: boolean;
  preview: FilePreview | null; thumbs: Map<string, string>;
};
export const newFilesPanel = (): FilesPanel => ({ query: "", filter: "", uploading: 0, error: "", note: "", renaming: null, renameText: "", pending: null,
  selected: new Set(), dragging: false, more: false, preview: null, thumbs: new Map() });
export type FilesActions = {
  retry(): void; search(text: string): void; filter(filter: FilesFilter): void; more(): void; upload(files: FileList | File[] | null): void; setDragging(on: boolean): void;
  open(file: FileRef): void; closePreview(): void; download(file: FileRef): void; useInChat(file: FileRef): void;
  rename(file: FileView): void; setRename(text: string): void; saveRename(file: FileView): void; select(fileId: string, on: boolean): void;
  // lane undo (decision 48): one tap deletes; the shell's toast offers Undo.
  remove(fileIds: string[]): void;
};

export const filesQuery = (filter: FilesFilter, query: string) => ({
  ...(query.trim() ? { q: query.trim() } : {}),
  ...(filter === "uploaded" || filter === "made" || filter === "downloaded" || filter === "email" ? { source: filter } : {}),
  ...(filter === "image" || filter === "document" ? { kind: filter } : {}),
});

export const glyphOf = (contentType: string) => contentType.startsWith("image/") ? "image" : contentType === "application/pdf" || contentType.startsWith("text/") || contentType === "application/json" ? "file-text" : "file";

// The files the drop or the picker gave, as a list.
const dropped = (event: DragEvent) => (event.dataTransfer?.files && event.dataTransfer.files.length ? event.dataTransfer.files : null);
const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

function card(file: FileView, panel: FilesPanel, actions: FilesActions) {
  const thumb = panel.thumbs.get(file.fileId);
  const busy = panel.pending === file.fileId;
  return html`<article class="file-card ${panel.selected.has(file.fileId) ? "selected" : ""}" data-file=${file.fileId} role="listitem">
    <label class="file-select" title=${t("files.select")}><input type="checkbox" aria-label=${t("files.selectName", file.name)} .checked=${panel.selected.has(file.fileId)} @change=${(event: Event) => actions.select(file.fileId, (event.currentTarget as HTMLInputElement).checked)}></label>
    <button type="button" class="file-thumb" aria-label=${t("files.openName", file.name)} @click=${() => actions.open(file)}>${thumb ? html`<img src=${thumb} alt="" loading="lazy">` : html`<span class="file-glyph">${icon(glyphOf(file.contentType), 26)}</span>`}</button>
    <div class="file-copy">${panel.renaming === file.fileId
      ? html`<form class="file-rename" @submit=${(event: SubmitEvent) => { event.preventDefault(); actions.saveRename(file); }}><input aria-label=${t("files.newName")} maxlength="120" data-file-rename .value=${panel.renameText} @input=${(event: Event) => actions.setRename((event.currentTarget as HTMLInputElement).value)}><button class="button primary" type="submit" ?disabled=${busy || !panel.renameText.trim()}>${t("common.save")}</button><button class="button quiet" type="button" @click=${() => actions.rename(file)}>${t("common.cancel")}</button></form>`
      // ux-files-name-opens-file: the name opens the file too (a newcomer taps the name first; only the picture did).
      : html`<button type="button" class="link-inline file-name" data-file-open-name title=${file.name} @click=${() => actions.open(file)}><strong>${file.name}</strong></button>`}
      <span>${sourceLine(file)} · ${formatBytes(file.bytes)} · ${relativeTime(Date.parse(file.createdAt))}</span></div>
    <div class="file-actions">
      <button type="button" class="button quiet" data-file-use @click=${() => actions.useInChat(file)}>${t("files.useInChat")}</button>
      <button type="button" class="icon-button" aria-label=${t("files.downloadName", file.name)} title=${t("files.download")} @click=${() => actions.download(file)}>${icon("download", 16)}</button>
      <button type="button" class="button quiet" data-file-rename-start ?disabled=${busy} @click=${() => actions.rename(file)}>${t("files.rename")}</button>
      <button type="button" class="button danger quiet" data-file-delete ?disabled=${busy} @click=${() => actions.remove([file.fileId])}>${t("files.delete")}</button>
    </div>
  </article>`;
}

// The open file, over whatever view opened it (the Files tab or a chip in the chat).
export function filePreviewDialog(p: FilePreview, actions: Pick<FilesActions, "useInChat" | "download" | "closePreview">) {
  const image = PREVIEW_IMAGE_TYPES.has(p.file.contentType);
  const body = p.loading ? html`<div class="view-state"><span class="spinner" aria-hidden="true"></span><p>${t("common.loading")}</p></div>`
    : p.error ? html`<div class="view-state error"><p>${p.error}</p></div>`
    : image && p.url ? html`<img src=${p.url} alt=${p.file.name}>`
    : p.text !== null ? html`<pre class="file-text" data-file-text>${p.text}</pre>${p.cut ? html`<p class="card-note">${t("files.onlyStart")}</p>` : nothing}`
    : html`<div class="view-state"><span class="file-large">${icon(glyphOf(p.file.contentType), 40)}</span><p>${p.file.contentType === "application/pdf" ? t("files.pdfTab") : t("files.notShown")}</p>${p.file.contentType === "application/pdf" && p.url ? html`<a class="button secondary" href=${p.url} target="_blank" rel="noopener">${t("files.openName", p.file.name)}</a>` : nothing}</div>`;
  return html`<div class="file-preview-scrim" role="dialog" aria-modal="true" aria-label=${p.file.name} data-file-preview @click=${(event: Event) => { if (event.target === event.currentTarget) actions.closePreview(); }}>
    <section class="pane file-pane"><header class="pane-header"><div><h1>${p.file.name}</h1><span class="pane-sub">${formatBytes(p.file.bytes)}</span></div><div class="pane-actions">
      <button type="button" class="button quiet" @click=${() => actions.useInChat(p.file)}>${t("files.useInChat")}</button>
      <button type="button" class="icon-button" aria-label=${t("files.downloadFile")} title=${t("files.download")} @click=${() => actions.download(p.file)}>${icon("download")}</button>
      <button type="button" class="icon-button" aria-label=${t("files.closeFile")} title=${t("common.close")} @click=${() => actions.closePreview()}>${icon("x")}</button></div></header>
      <div class="file-preview">${body}</div></section></div>`;
}

export function filesView(state: LoadState<FilesList | null>, panel: FilesPanel, actions: FilesActions) {
  const list = state.data;
  const searching = panel.query.trim() !== "" || panel.filter !== "";
  const message = loadMessage({ ...state, data: list?.files ?? [] }, searching ? t("files.noMatch") : t("files.empty"), actions.retry);
  const moreOpen = panel.more || MORE_FILTERS.some((f) => f.id === panel.filter);
  const chip = (f: FilterChip) => html`<button type="button" class="chip ${panel.filter === f.id ? "active" : ""}" aria-pressed=${panel.filter === f.id ? "true" : "false"} data-files-filter=${f.id || "all"} @click=${() => actions.filter(f.id)}>${f.label()}</button>`;
  const selected = [...panel.selected];
  return html`<section class="management-view files-view ${panel.dragging ? "dragging" : ""}" data-files-view
      @dragover=${(event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); if (!panel.dragging) actions.setDragging(true); }}
      @dragleave=${(event: DragEvent) => { if (event.currentTarget === event.target) actions.setDragging(false); }}
      @drop=${(event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); actions.setDragging(false); actions.upload(dropped(event)); }}>
    <header class="view-header"><div><h1>${t("files.title")}</h1></div>
      <label class="button secondary upload-button">${icon("upload", 16)}${panel.uploading ? t("files.uploadingN", panel.uploading) : t("files.upload")}<input type="file" multiple data-files-upload @change=${(event: Event) => { const input = event.currentTarget as HTMLInputElement; actions.upload(input.files); input.value = ""; }}></label></header>
    <div class="files-toolbar">
      <input type="search" class="files-search" placeholder=${t("files.searchPlaceholder")} aria-label=${t("files.searchLabel")} data-files-search .value=${panel.query} @input=${(event: Event) => actions.search((event.currentTarget as HTMLInputElement).value)}>
      <div class="files-filters" role="group" aria-label=${t("files.show")}>${FILTERS.map(chip)}${moreOpen ? MORE_FILTERS.map(chip)
        : html`<button type="button" class="chip" aria-expanded="false" data-files-more @click=${() => actions.more()}>${t("files.more")}</button>`}</div>
      ${list ? html`<span class="files-usage" data-files-usage>${t("files.usage", list.usage.files, formatBytes(list.usage.bytes), formatBytes(list.usage.maxBytes))}</span>` : nothing}
    </div>
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
    ${panel.note ? html`<p class="saved-line" role="status">${panel.note}</p>` : nothing}
    ${selected.length ? html`<div class="files-selection" data-files-selection><span>${t("files.selected", selected.length)}</span><button type="button" class="button danger quiet" ?disabled=${panel.pending !== null} @click=${() => actions.remove(selected)}>${t("files.delete")}</button><button type="button" class="button quiet" @click=${() => { for (const id of selected) actions.select(id, false); }}>${t("files.clear")}</button></div>` : nothing}
    ${message ?? html`<div class="file-grid" role="list">${list!.files.map((file) => card(file, panel, actions))}</div>`}
    ${panel.dragging ? html`<div class="files-drop" aria-hidden="true">${icon("upload", 28)}<span>${t("files.drop")}</span></div>` : nothing}
  </section>`;
}

// The previewable part of a file's bytes: an image (by its sniffed type) as an object URL, text as text (the start).
export async function previewOf(file: FileRef, blob: Blob): Promise<Pick<FilePreview, "url" | "text" | "cut">> {
  if (PREVIEW_IMAGE_TYPES.has(file.contentType) || file.contentType === "application/pdf") return { url: URL.createObjectURL(new Blob([blob], { type: file.contentType })), text: null, cut: false };
  if (TEXT_PREVIEW_TYPES(file.contentType)) {
    const text = await blob.slice(0, TEXT_PREVIEW_CHARS * 4).text();
    return { url: null, text: text.length > TEXT_PREVIEW_CHARS ? text.slice(0, TEXT_PREVIEW_CHARS) : text, cut: blob.size > TEXT_PREVIEW_CHARS * 4 || text.length > TEXT_PREVIEW_CHARS };
  }
  return { url: null, text: null, cut: false };
}

// The composer's attachments (files lane): each upload as it goes, then its ref; the message carries ids only.
export type Attachment = { key: string; name: string; bytes: number; state: "uploading" | "ready" | "failed"; file: FileRef | null; error: string };
export function attachmentChips(list: readonly Attachment[], remove: (key: string) => void) {
  if (!list.length) return nothing;
  return html`<div class="attachments" data-attachments>${list.map((a) => html`<span class="attachment ${a.state}" data-attachment=${a.state}>${icon(a.file ? glyphOf(a.file.contentType) : "file", 14)}<span class="attachment-name" title=${a.name}>${a.name}</span><span class="attachment-meta">${a.state === "uploading" ? t("files.uploading") : a.state === "failed" ? a.error || t("files.notUploaded") : formatBytes(a.bytes)}</span><button type="button" class="chip-close" aria-label=${t("files.remove", a.name)} @click=${() => remove(a.key)}>×</button></span>`)}</div>`;
}

// docs-out lane: the phone's share sheet takes files here (a PDF stands for any kind); else Share is Save (a download).
export function canShareFiles(): boolean {
  try { return typeof navigator.canShare === "function" && navigator.canShare({ files: [new File(["x"], "x.pdf", { type: "application/pdf" })] }); } catch { return false; }
}
// The line under an answer for a file Tallis made or kept: the chip opens it; Share hands it to the phone's share sheet.
// pointerdown starts reading the bytes, so the sheet opens on the tap itself (the share needs the tap's activation).
export function fileLine(file: FileRef, a: { open(file: FileRef): void; prepare(file: FileRef): void; share(file: FileRef): void }, from: { source: string; origin?: string | null }) {
  const share = canShareFiles();
  return html`${fileChip(file, a.open, from)}<button type="button" class="chip file-share" data-file-share=${file.fileId} aria-label=${t(share ? "files.shareNamed" : "files.saveNamed", file.name)} @pointerdown=${() => a.prepare(file)} @click=${() => a.share(file)}>${icon(share ? "share-2" : "download", 14)}<span>${share ? t("files.share") : t("files.save")}</span></button>`;
}

// A file chip in the chat: on a customer's message, or under an answer for a file Tallis made.
// `from`: where a file under an answer came from (made, downloaded from a site, from email); none on the customer's own.
export function fileChip(file: FileRef, open: (file: FileRef) => void, from: { source: string; origin?: string | null } | null = null) {
  return html`<button type="button" class="file-chip ${from ? "made" : ""}" data-file-chip=${file.fileId} @click=${() => open(file)}>${icon(glyphOf(file.contentType), 15)}<span class="file-chip-name">${file.name}</span><span class="file-chip-meta">${from ? `${sourceLine(from)} · ` : ""}${formatBytes(file.bytes)}</span></button>`;
}
