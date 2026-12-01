import { html, nothing } from "lit";
import type { ContactsImportPreview, ContactsImportResult, TableColumn, TableRow, TableRowsPage, TableView } from "@tallis/contracts";
import type { LoadState } from "./types";
import { icon, loadMessage, relativeTime } from "./view-common";
import { t } from "./i18n.ts";

// The Tables tab (7h): lists the customer keeps with Tallis. The customer makes a table, edits and deletes rows,
// finds rows, downloads a table as CSV and deletes a table; Tallis fills a table only when asked, never deletes.
// Every value is shown as text only.
// plain-ui (decision 52): a title, the tables, the form. No line under the title.
const sourceShown = (s: string) => { try { return s === "you" ? t("tables.source.you") : s === "contact" ? t("tables.source.contact") : s === "import" ? t("tables.source.import") : s.startsWith("job:") ? t("tables.source.job") : new URL(s).host.replace(/^www\./, ""); } catch { return t("tables.source.page"); } };

export type TablesPanel = {
  open: string | null; rows: TableRowsPage | null; query: string; editing: string | null; editCells: Record<string, string>;
  newRow: Record<string, string>; newName: string; newColumns: string; pending: string | null; error: string;
  // drive-it slice 4: a LinkedIn export into Contacts (preview, then Add).
  importPreview: ContactsImportPreview | null; imported: ImportDone | null;
};
// people-entry: an import done, with its run for Undo (runId, tableId: additive on ContactsImportResult) and, once undone,
// what Undo did.
export type ImportDone = ContactsImportResult & { runId?: string; tableId?: string; busy?: boolean; undone?: { removed: number; restored: number; kept: number } };
const csvFile = (p: ContactsImportPreview) => (p as ContactsImportPreview & { kind?: string }).kind === "csv";
export const newTablesPanel = (): TablesPanel => ({ open: null, rows: null, query: "", editing: null, editCells: {}, newRow: {}, newName: "", newColumns: "", pending: null, error: "", importPreview: null, imported: null });
// plain-ui (decision 52): where to get the export sits under one "Where do I get the file?", as in Memory's old chats.
export const CONTACTS_IMPORT_WHERE = () => t("tables.importWhere");
export type TablesActions = {
  retry(): void; open(tableId: string): void; search(q: string): void; setNewName(v: string): void; setNewColumns(v: string): void; create(): void;
  edit(row: TableRow | null): void; setEditCell(key: string, v: string): void; save(row: TableRow): void; deleteRow(row: TableRow): void;
  setNewCell(key: string, v: string): void; addRow(): void; exportCsv(table: TableView): void; deleteTable(table: TableView): void;
  pickImport(file: File): void; confirmImport(): void; cancelImport(): void; undoImport?(): void;
  // people-track: a Contacts row opens that person (their timeline and exports).
  openPerson?(rowId: string): void;
};

const cellShown = (v: string | number | null | undefined) => (v === null || v === undefined ? "" : String(v));
// i18n-es: the built-in Contacts table's own words (its name, column names and choices, as the cell makes them) are
// shown in the chat's language while they are still the default; the stored values stay as they are.
type Word = (english: string) => string;
const same: Word = (english) => english;
const wordsOf = (table: TableView): Word => (table.builtIn === "contacts" ? (english) => t("tables.contactsWord", english) : same);
const shown = (table: TableView): TableView => {
  const w = wordsOf(table);
  return w === same ? table : { ...table, name: w(table.name), columns: table.columns.map((c) => ({ ...c, name: w(c.name) })) };
};
const input = (col: TableColumn, value: string, onInput: (v: string) => void, attr: string, w: Word = same) => col.type === "choice"
  ? html`<select data-cell-input=${attr} aria-label=${col.name} @change=${(e: Event) => onInput((e.currentTarget as HTMLSelectElement).value)}><option value="" ?selected=${!value}>${t("tables.noChoice")}</option>${(col.choices ?? []).map((c) => w === same ? html`<option ?selected=${c === value}>${c}</option>` : html`<option value=${c} ?selected=${c === value}>${w(c)}</option>`)}</select>`
  : html`<input data-cell-input=${attr} aria-label=${col.name} type=${col.type === "number" ? "text" : col.type === "date" ? "date" : col.type === "link" ? "url" : "text"} inputmode=${col.type === "number" ? "decimal" : nothing} maxlength="1000" .value=${value} @input=${(e: Event) => onInput((e.currentTarget as HTMLInputElement).value)}>`;

export function tablesView(state: LoadState<readonly TableView[]>, panel: TablesPanel, actions: TablesActions) {
  const message = loadMessage(state, t("tables.empty"), actions.retry);
  const table = state.data.find((tb) => tb.tableId === panel.open) ?? null;
  return html`<section class="management-view tables-view" data-tables-view><header class="view-header"><div><h1>${t("tables.title")}</h1></div></header>
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
    ${message ?? html`<div class="table-list">${state.data.map((tb) => html`<button type="button" class="memory-card table-pick ${tb.tableId === panel.open ? "active" : ""}" data-table-open=${tb.tableId} aria-pressed=${tb.tableId === panel.open ? "true" : "false"} @click=${() => actions.open(tb.tableId)}><strong>${shown(tb).name}</strong><span class="card-note">${t("tables.rows", tb.rows)} · ${relativeTime(Date.parse(tb.updatedAt))}</span></button>`)}</div>`}
    <form class="memory-add table-new" data-table-new @submit=${(e: SubmitEvent) => { e.preventDefault(); actions.create(); }}>
      <label>${t("tables.newTable")}<input type="text" maxlength="80" placeholder=${t("tables.namePlaceholder")} data-table-new-name .value=${panel.newName} @input=${(e: Event) => actions.setNewName((e.currentTarget as HTMLInputElement).value)}></label>
      <label>${t("tables.columns")}<input type="text" maxlength="600" placeholder=${t("tables.columnsPlaceholder")} data-table-new-columns .value=${panel.newColumns} @input=${(e: Event) => actions.setNewColumns((e.currentTarget as HTMLInputElement).value)}></label>
      <button class="button secondary" type="submit" ?disabled=${panel.pending === "create" || !panel.newName.trim() || !panel.newColumns.trim()}>${t("tables.make")}</button>
    </form>
    ${table ? tableDetail(table, panel, actions) : nothing}
  </section>`;
}

// drive-it slice 4: what an export would add, then Add or Cancel; the counts only, never a name from the file.
// people-entry: a CRM's CSV (or LinkedIn's zip); after Add, one line with Undo.
export function contactsImport(panel: TablesPanel, actions: Pick<TablesActions, "confirmImport" | "cancelImport" | "undoImport">) {
  const p = panel.importPreview;
  const done = panel.imported;
  if (!p) return html`${done ? html`<p class="card-note" role="status" data-contacts-imported>${done.undone ? t("chat.tables.undone", done.undone.removed, done.undone.restored, done.undone.kept) : t("tables.imported", done.added, done.updated)}
      ${done.runId && !done.undone && actions.undoImport && done.added + done.updated > 0 ? html`<button type="button" class="link-inline" data-contacts-import-undo ?disabled=${done.busy} @click=${() => actions.undoImport!()}>${t("chat.undo")}</button>` : nothing}</p>` : nothing}
    <details class="old-chats-where" data-contacts-import-line><summary>${t("tables.whereQ")}</summary><p class="card-note">${t("people.importWhere")}</p></details>`;
  const left = p.skipped.reduce((n, s) => n + s.count, 0);
  const csv = csvFile(p);
  return html`<article class="memory-card" data-contacts-preview><p>${p.people ? (csv ? t("people.csvPreview", p.people, p.newPeople, p.people - p.newPeople) : t("tables.preview", p.people, p.newPeople, p.people - p.newPeople)) : csv ? t("people.csvNoOne") : t("tables.noOne")}</p>
    ${left ? html`<p class="card-note" data-contacts-skipped>${csv ? t("people.csvSkipped", left) : t("tables.skipped", left)}</p>` : nothing}
    <div class="inline-actions">${p.people ? html`<button class="button primary" data-contacts-import-confirm ?disabled=${panel.pending === "import"} @click=${() => actions.confirmImport()}>${t("tables.add")}</button>` : nothing}<button class="button quiet" data-contacts-import-cancel @click=${() => actions.cancelImport()}>${t("common.cancel")}</button></div></article>`;
}

function tableDetail(stored: TableView, panel: TablesPanel, actions: TablesActions) {
  const rows = panel.rows;
  const table = shown(stored);
  const w = wordsOf(stored);
  const choiceShown = (c: TableColumn, v: string | number | null | undefined) => (c.type === "choice" && typeof v === "string" ? w(v) : cellShown(v));
  return html`<section class="table-detail" data-table-detail=${table.tableId} aria-label=${table.name}>
    <header class="view-header"><div><h2>${table.name}</h2><p class="card-note">${rows ? t("tables.rows", rows.total) : t("common.loading")}</p></div>
      <div class="inline-actions"><button type="button" class="button secondary" data-table-export @click=${() => actions.exportCsv(stored)}>${icon("download", 16)}${t("tables.downloadCsv")}</button>
        ${table.builtIn === "contacts" ? html`<label class="button secondary">${icon("upload", 16)}${t("tables.importLinkedIn")}<input type="file" accept=".zip,application/zip" hidden data-contacts-import @change=${(event: Event) => { const el = event.currentTarget as HTMLInputElement; const file = el.files?.[0]; el.value = ""; if (file) actions.pickImport(file); }}></label>` : nothing}
        ${table.builtIn ? nothing : html`<button type="button" class="button danger quiet" data-table-delete ?disabled=${panel.pending === "table"} @click=${() => actions.deleteTable(stored)}>${t("tables.deleteTable")}</button>`}</div></header>
    ${table.builtIn === "contacts" ? contactsImport(panel, actions) : nothing}
    <form class="memory-add" role="search" @submit=${(e: SubmitEvent) => { e.preventDefault(); actions.search(panel.query); }}>
      <label>${t("tables.find")}<input type="search" maxlength="200" data-table-search .value=${panel.query} @input=${(e: Event) => actions.search((e.currentTarget as HTMLInputElement).value)}></label>
    </form>
    <div class="table-scroll"><table class="data-table"><thead><tr>${table.columns.map((c) => html`<th scope="col">${c.name}</th>`)}<th scope="col">${t("tables.from")}</th><th scope="col"><span class="sr-only">${t("tables.actions")}</span></th></tr></thead>
      <tbody>${(rows?.rows ?? []).map((row) => panel.editing === row.rowId
        ? html`<tr data-table-row=${row.rowId} class="editing">${table.columns.map((c) => html`<td data-label=${c.name}>${input(c, panel.editCells[c.key] ?? "", (v) => actions.setEditCell(c.key, v), c.key, w)}</td>`)}<td data-label=${t("tables.from")}>${sourceShown(row.source)}</td>
            <td><div class="inline-actions"><button class="button primary small" data-row-save ?disabled=${panel.pending === row.rowId} @click=${() => actions.save(row)}>${t("common.save")}</button><button class="button quiet small" @click=${() => actions.edit(null)}>${t("common.cancel")}</button></div></td></tr>`
        : html`<tr data-table-row=${row.rowId}>${table.columns.map((c) => html`<td data-label=${c.name}>${choiceShown(c, row.cells[c.key])}</td>`)}<td data-label=${t("tables.from")}>${sourceShown(row.source)}</td>
            <td><div class="inline-actions">${table.builtIn === "contacts" && actions.openPerson ? html`<button class="button secondary small" data-person-open @click=${() => actions.openPerson!(row.rowId)}>${t("people.open")}</button>` : nothing}<button class="button quiet small" data-row-edit @click=${() => actions.edit(row)}>${t("tables.edit")}</button><button class="button danger quiet small" data-row-delete ?disabled=${panel.pending === row.rowId} @click=${() => actions.deleteRow(row)}>${t("tables.delete")}</button></div></td></tr>`)}
        <tr class="new-row" data-table-new-row>${table.columns.map((c) => html`<td data-label=${c.name}>${input(c, panel.newRow[c.key] ?? "", (v) => actions.setNewCell(c.key, v), c.key, w)}</td>`)}<td data-label=${t("tables.from")}>${t("tables.source.you")}</td>
          <td><button class="button secondary small" data-row-add ?disabled=${panel.pending === "add" || !Object.values(panel.newRow).some((v) => v.trim())} @click=${() => actions.addRow()}>${t("tables.addRow")}</button></td></tr>
      </tbody></table></div>
  </section>`;
}
