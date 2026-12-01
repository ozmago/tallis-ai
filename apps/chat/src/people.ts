import { html, nothing } from "lit";
import type { LoadState, PersonEntry, PersonListItem, PersonView } from "./types";
import { cardDay } from "./dates";
import { icon, loadMessage } from "./view-common";
import { contactsImport, type TablesActions, type TablesPanel } from "./tables-view";
import { t } from "./i18n.ts";

// people-track: one person, opened from the People list or a nudge. Where the thread stands in one line, what the
// customer may change (stage, follow up, notes), what happened (newest first; a send shows the exact text it sent,
// nothing else is ever shown as sent), and the exports. Phone first: one column, buttons that wrap.
// people-entry (Sally's call, U2): People is its own place on the rail, apart from Tables: a calm list of the Contacts
// table, who needs the customer first, details on tap.
export type PeopleState = {
  on: boolean | null; person: PersonView | null; loading: string | null; followUp: string; stage: string; notes: string; pending: string | null; error: string;
  list: LoadState<readonly PersonListItem[]>; total: number; next: string | null; query: string;
  // The built-in Contacts table: its id (for edits) and its stages (the choices, as the cell makes them).
  tableId: string | null; stages: readonly string[];
};
export const newPeopleState = (): PeopleState => ({
  on: null, person: null, loading: null, followUp: "", stage: "", notes: "", pending: null, error: "",
  list: { phase: "idle", data: [], message: "" }, total: 0, next: null, query: "", tableId: null, stages: [],
});
export type PeopleActions = {
  close(): void; setFollowUp(v: string): void; setStage(v: string): void; setNotes(v: string): void; save(): void; remove(): void;
  download(rowId: string | null, kind: "md" | "csv" | "zip"): void; setTracking(on: boolean): void;
};
export type PeopleListActions = { retry(): void; search(q: string): void; more(): void; open(rowId: string): void };
type ImportActions = Pick<TablesActions, "pickImport" | "confirmImport" | "cancelImport" | "undoImport">;

const KIND: Record<PersonEntry["kind"], Parameters<typeof t>[0]> = {
  drafted: "people.kind.drafted", waiting: "people.kind.waiting", declined: "people.kind.declined", sent: "people.kind.sent",
  invited: "people.kind.invited", unsure: "people.kind.unsure", reply: "people.kind.reply",
};

// One short line under a name: what the customer owes first, else the stage and the last message's day.
function personLine(p: PersonListItem, now: number) {
  const day = (d: string) => cardDay(d, now);
  if (p.yourTurn && p.lastReply) return t("people.line.turn", day(p.lastReply));
  // bug-people-invitation-subtitle: an invitation waits to be accepted; "No reply" is for a message.
  if (p.invitedOnly && p.waiting && p.waitingSince) return t("people.line.invited", day(p.waitingSince));
  if (p.due && p.waitingSince) return t("people.line.due", day(p.waitingSince));
  if (p.waiting && p.waitingSince) return t("people.line.waiting", day(p.waitingSince));
  return [p.stage ? t("tables.contactsWord", p.stage) : "", p.lastDate ? day(p.lastDate) : ""].filter(Boolean).join(" · ");
}

export function peopleView(state: PeopleState, actions: PeopleListActions, importPanel: TablesPanel, importActions: ImportActions, now: number) {
  const message = loadMessage(state.list, state.query.trim() ? t("people.noMatch") : t("people.empty"), actions.retry);
  return html`<section class="management-view people-view" data-people-view><header class="view-header"><div><h1>${t("people.title")}</h1></div></header>
    ${state.error ? html`<p class="form-error" role="alert">${state.error}</p>` : nothing}
    ${importPanel.error ? html`<p class="form-error" role="alert">${importPanel.error}</p>` : nothing}
    ${state.total > 0 || state.query ? html`<form class="memory-add people-find" @submit=${(e: SubmitEvent) => e.preventDefault()}>
      <label>${t("tables.find")}<input type="search" maxlength="200" data-people-search .value=${state.query} @input=${(e: Event) => actions.search((e.currentTarget as HTMLInputElement).value)}></label></form>` : nothing}
    ${message ?? html`<ul class="people-list" data-people-list>${state.list.data.map((p) => html`<li><button type="button" class="button quiet person-pick ${p.yourTurn || p.due ? "needs" : ""}" data-person-pick=${p.rowId} @click=${() => actions.open(p.rowId)}>
        <strong>${p.person || t("people.someone")}</strong>${personLine(p, now) ? html`<span class="card-note">${personLine(p, now)}</span>` : nothing}</button></li>`)}</ul>
      ${state.next ? html`<div class="inline-actions"><button type="button" class="button secondary small" data-people-more ?disabled=${state.list.phase === "loading"} @click=${() => actions.more()}>${t("people.more")}</button></div>` : nothing}`}
    <div class="people-import" data-people-import>
      ${importPanel.importPreview ? nothing : html`<div class="inline-actions"><label class="button secondary small">${icon("upload", 16)}${t("people.import")}<input type="file" accept=".csv,.zip,text/csv,application/zip" hidden data-contacts-import @change=${(event: Event) => { const el = event.currentTarget as HTMLInputElement; const file = el.files?.[0]; el.value = ""; if (file) importActions.pickImport(file); }}></label></div>`}
      ${contactsImport(importPanel, importActions)}
    </div>
  </section>`;
}

export function personView(state: PeopleState, actions: PeopleActions, now: number) {
  const p = state.person;
  if (!p) return nothing;
  const day = (d: string) => cardDay(d, now);
  const where = p.waiting && p.waitingSince ? t(p.invitedOnly ? "people.invited" : "people.waiting", day(p.waitingSince)) : p.yourTurn && p.lastReply ? t("people.yourTurn", day(p.lastReply)) : null;
  const changed = state.followUp !== (p.followUp ?? "") || state.stage !== (p.stage ?? "") || state.notes !== (p.notes ?? "");
  return html`<section class="management-view person-view" data-person-view=${p.rowId}>
    <header class="view-header"><div><button type="button" class="button quiet small" data-person-back @click=${() => actions.close()}>${icon("arrow-left", 16)}<span>${t("people.back")}</span></button>
      <h1 data-person-name>${p.person || t("people.someone")}</h1>${p.profileUrl ? html`<p class="card-note"><a href=${p.profileUrl} target="_blank" rel="noopener noreferrer" data-person-link>${new URL(p.profileUrl).host.replace(/^www\./, "")}</a></p>` : nothing}</div></header>
    ${state.error ? html`<p class="form-error" role="alert">${state.error}</p>` : nothing}
    ${where ? html`<p class="person-where ${p.waiting ? "waiting" : ""}" data-person-where>${where}</p>` : nothing}
    <form class="memory-add person-follow-up" @submit=${(e: SubmitEvent) => { e.preventDefault(); actions.save(); }}>
      ${state.stages.length ? html`<label>${t("people.stage")}<select data-person-stage @change=${(e: Event) => actions.setStage((e.currentTarget as HTMLSelectElement).value)}>
        <option value="" ?selected=${!state.stage}>${t("tables.noChoice")}</option>${state.stages.map((s) => html`<option value=${s} ?selected=${s === state.stage}>${t("tables.contactsWord", s)}</option>`)}</select></label>` : nothing}
      <label>${t("people.followUp")}<input type="date" data-person-follow-up .value=${state.followUp} @input=${(e: Event) => actions.setFollowUp((e.currentTarget as HTMLInputElement).value)}></label>
      <label class="person-notes">${t("people.notes")}<textarea rows="2" maxlength="1000" data-person-notes .value=${state.notes} @input=${(e: Event) => actions.setNotes((e.currentTarget as HTMLTextAreaElement).value)}></textarea></label>
      <button class="button secondary small" type="submit" data-person-follow-up-save ?disabled=${state.pending === "save" || !changed}>${t("common.save")}</button>
    </form>
    <h2 class="person-heading">${t("people.happened")}</h2>
    ${p.entries.length ? html`<ol class="person-timeline" data-person-timeline>${p.entries.map((e) => html`<li class="person-entry ${e.kind}" data-person-entry=${e.kind}>
        <p><time>${day(e.day)}</time> · ${t(KIND[e.kind])}</p>${e.text ? html`<blockquote data-person-sent>${e.text}</blockquote>` : nothing}</li>`)}</ol>`
      : html`<p class="card-note" data-person-empty>${t("people.nothing")}</p>`}
    <div class="inline-actions person-exports"><button type="button" class="button secondary small" data-person-md @click=${() => actions.download(p.rowId, "md")}>${icon("download", 16)}${t("people.markdown")}</button>
      <button type="button" class="button secondary small" data-person-csv @click=${() => actions.download(p.rowId, "csv")}>${icon("download", 16)}${t("people.csv")}</button>
      <button type="button" class="button danger quiet small" data-person-remove ?disabled=${state.pending === "remove" || !state.tableId} @click=${() => actions.remove()}>${t("people.remove")}</button></div>
  </section>`;
}

// Settings: Keep track of people on or off, and every person in one zip.
export function peopleSection(state: PeopleState, actions: PeopleActions) {
  return html`<section class="data-section" aria-labelledby="people-title" data-people-settings><h2 id="people-title">${t("people.title")}</h2>
    <label class="switch-row"><input type="checkbox" role="switch" data-people-switch ?checked=${state.on === true} ?disabled=${state.pending === "tracking"} @change=${(event: Event) => actions.setTracking((event.currentTarget as HTMLInputElement).checked)}><span>${t("people.keepTrack")}</span></label>
    <div class="inline-actions"><button type="button" class="button secondary small" data-people-zip @click=${() => actions.download(null, "zip")}>${icon("download", 16)}${t("people.zip")}</button></div>
    ${state.error && !state.person ? html`<p class="form-error" role="alert">${state.error}</p>` : nothing}
  </section>`;
}
