import {Relationships,verifiedSendEvent} from './relationships.mjs';
const contactSendEvent = event => event.type === 'receipt' && verifiedSendEvent(event)
  && ['linkedin.connect','linkedin.connect_note','linkedin.message'].includes(event.receipt.kind);
// The customer's tables (lane tables, contract 7h): databases the customer owns (competitors, a CRM, lists) that the
// agent fills only on the customer's ask. One SQLite file per cell, DATA_LAYOUT.tables/tables.db (/data/tables):
//   tbl       the tables: a name and typed columns (text, number, date, link, choice, person)
//   row       the rows: one JSON object of cells per row, its source ("you", "job:<id>", a page the run read, "contact")
//   change    what each run changed (added, or updated with the row as it was), so the customer can undo one run
//   proposal  tables the agent proposed and the customer has not answered yet
// A table exists only after the customer approves a proposal or makes it. The agent never deletes rows or tables and
// never changes columns. A delete leaves no text behind: secure_delete is on, the change log rows of a deleted row go
// with it, and the WAL is checkpointed. Table text is customer data: never in an event (counts only), a job, a
// receipt, the broker or Jev; the agent reads it only as quoted data.
import { randomBytes } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ContactsImport, IMPORT_CAPS } from "./contacts-import.mjs";
import { readCrmCsv } from "./crm-import.mjs";
import { localizeBody } from "./i18n.mjs";
import { People } from "./people.mjs";

export const TABLES_DIR = "/data/tables";
export const TABLE_CAPS = Object.freeze({
  tables: 50,
  columns: 20,
  rows: 10_000,
  nameChars: 80,
  columnChars: 60,
  choices: 20,
  choiceChars: 40,
  cellChars: 1_000,
  pageRows: 200,
  undoDays: 30,
});
export const COLUMN_TYPES = Object.freeze(["text", "number", "date", "link", "choice", "person"]);
const VERSION = "1";
const ID = { table: /^tbl_[a-f0-9]{24}$/, row: /^row_[a-f0-9]{24}$/, proposal: /^tprop_[a-f0-9]{24}$/ };
const newId = (prefix) => `${prefix}_${randomBytes(12).toString("hex")}`;

// The built-in Contacts table (drive-it's contacts memory, lane tables): dates and direction only, never message text.
export const CONTACT_STAGES = Object.freeze(["New", "Contacted", "Replied", "Meeting", "Not now"]);
export const CONTACTS_COLUMNS = Object.freeze([
  { key: "c_person", name: "Person", type: "person" },
  { key: "c_site", name: "Site", type: "text" },
  { key: "c_profile", name: "Profile link", type: "link" },
  { key: "c_last_date", name: "Last message", type: "text" },
  { key: "c_last_from", name: "Last from", type: "choice", choices: ["you", "them"] },
  { key: "c_stage", name: "Stage", type: "choice", choices: [...CONTACT_STAGES] },
  { key: "c_notes", name: "Notes", type: "text" },
  // people-track: the day a follow-up is due (set after a send that has no reply yet; the customer can change it).
  { key: "c_follow_up", name: "Follow up", type: "date" },
]);

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

// --- Text and values ------------------------------------------------------------------------------------------------

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
const oneLine = (text) => String(text ?? "").normalize("NFC").replace(CONTROL, "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const multiLine = (text) => String(text ?? "").normalize("NFC").replace(/\r\n?/g, "\n").replace(CONTROL, "").trim();
const chars = (text) => Array.from(text).length;

function cleanName(raw, max, what) {
  if (typeof raw !== "string") throw failure(400, `${what} must be text`);
  const name = oneLine(raw);
  if (!name) throw failure(400, `${what} is empty`);
  if (chars(name) > max) throw failure(413, `${what} has at most ${max} characters`);
  return name;
}

const keyOf = (name) => `c_${name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "col"}`;

// Columns as given by the customer or the agent: names unique (ignoring case), types known, choices for a choice
// column. A column that keeps its key keeps its values; a new one gets a key from its name.
export function cleanColumns(raw, { previous = [] } = {}) {
  if (!Array.isArray(raw) || raw.length === 0) throw failure(400, "a table needs at least one column");
  if (raw.length > TABLE_CAPS.columns) throw failure(413, `a table has at most ${TABLE_CAPS.columns} columns`);
  const known = new Set(previous.map((c) => c.key));
  const keys = new Set();
  const names = new Set();
  return raw.map((c) => {
    if (!c || typeof c !== "object") throw failure(400, "a column must be an object");
    const name = cleanName(c.name, TABLE_CAPS.columnChars, "a column name");
    if (names.has(name.toLowerCase())) throw failure(400, `two columns are called ${name}`);
    names.add(name.toLowerCase());
    if (!COLUMN_TYPES.includes(c.type)) throw failure(400, `a column's type is one of ${COLUMN_TYPES.join(", ")}`);
    let key = typeof c.key === "string" && known.has(c.key) ? c.key : keyOf(name);
    for (let n = 2; keys.has(key) || (!known.has(c.key) && known.has(key)); n++) key = `${keyOf(name).slice(0, 28)}_${n}`;
    keys.add(key);
    const column = { key, name, type: c.type };
    if (c.type === "choice") {
      if (!Array.isArray(c.choices) || c.choices.length === 0) throw failure(400, `${name} needs its choices`);
      if (c.choices.length > TABLE_CAPS.choices) throw failure(413, `a choice column has at most ${TABLE_CAPS.choices} choices`);
      column.choices = [...new Set(c.choices.map((x) => cleanName(x, TABLE_CAPS.choiceChars, "a choice")))];
    }
    return column;
  });
}

// One cell, checked against its column. null clears it.
export function cleanCell(column, value) {
  if (value === null || value === undefined || value === "") return null;
  switch (column.type) {
    case "number": {
      const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/[\s,]/g, "")) : NaN;
      if (!Number.isFinite(n)) throw failure(400, `${column.name} takes a number`);
      return n;
    }
    case "date": {
      const s = oneLine(value);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) throw failure(400, `${column.name} takes a date as YYYY-MM-DD`);
      return s;
    }
    case "link": {
      const s = oneLine(value);
      let url;
      try { url = new URL(s); } catch { throw failure(400, `${column.name} takes a web address`); }
      if (url.protocol !== "https:" && url.protocol !== "http:") throw failure(400, `${column.name} takes a web address`);
      if (url.username || url.password) throw failure(400, `${column.name} takes a web address without a user name`);
      if (chars(url.toString()) > TABLE_CAPS.cellChars) throw failure(413, `a value has at most ${TABLE_CAPS.cellChars} characters`);
      return url.toString();
    }
    case "choice": {
      const s = oneLine(value);
      const hit = column.choices.find((c) => c.toLowerCase() === s.toLowerCase());
      if (!hit) throw failure(400, `${column.name} is one of ${column.choices.join(", ")}`);
      return hit;
    }
    case "person": {
      const s = oneLine(value);
      if (chars(s) > 200) throw failure(413, "a name has at most 200 characters");
      return s || null;
    }
    default: {
      const s = multiLine(value);
      if (chars(s) > TABLE_CAPS.cellChars) throw failure(413, `a value has at most ${TABLE_CAPS.cellChars} characters`);
      return s || null;
    }
  }
}

function cleanCells(columns, raw, { partial = false } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw failure(400, "cells must be an object");
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const byName = new Map(columns.map((c) => [c.name.toLowerCase(), c]));
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const column = byKey.get(k) ?? byName.get(String(k).toLowerCase());
    if (!column) throw failure(400, `there is no column ${oneLine(k).slice(0, 60)}`);
    out[column.key] = cleanCell(column, v);
  }
  if (!partial) for (const c of columns) if (!(c.key in out)) out[c.key] = null;
  return out;
}

// A source on a row: "you", "contact", "import", "job:<id>", or a web address (scheme, host and path only).
export function cleanSource(raw) {
  const s = oneLine(raw);
  if (s === "you" || s === "contact" || s === "import" || /^job:[A-Za-z0-9_-]{1,64}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return `${u.protocol}//${u.host}${u.pathname}`;
  } catch { /* not an address */ }
  throw failure(400, "a row's source is a page the run read, the chat, or you");
}

// --- The store ------------------------------------------------------------------------------------------------------

// tables.db, checked: a damaged file (a torn copy from a backup taken mid-write) is replaced by the last consistent
// snapshot; with no snapshot the error stands and the cell runs without tables (nothing is overwritten).
function openChecked(dir) {
  // Loaded here, not at import: a cell or a test that never opens tables prints no SQLite warning.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const path = join(dir, "tables.db");
  const openDb = () => {
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
      const check = db.prepare("PRAGMA quick_check").get();
      if (Object.values(check ?? {})[0] !== "ok") throw new Error("tables.db failed its check");
      return db;
    } catch (error) { try { db.close(); } catch { /* already broken */ } throw error; }
  };
  try {
    return openDb();
  } catch (error) {
    const snapshot = join(dir, "snapshot.db");
    if (!existsSync(snapshot) || !existsSync(path)) throw error;
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    copyFileSync(snapshot, path);
    process.stderr.write("tables: tables.db was damaged; opened the last snapshot\n");
    return openDb();
  }
}

export class TableStore {
  // `caps` lowers a limit in a test only.
  constructor({ dir = TABLES_DIR, now = () => Date.now(), caps = {} } = {}) {
    this.caps = { ...TABLE_CAPS, ...caps };
    this.now = now;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.dir = dir;
    this.db = openChecked(dir);
    this.snapshotTimer = null;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS tbl(id TEXT PRIMARY KEY, name TEXT NOT NULL, columns TEXT NOT NULL, builtIn TEXT,
        created TEXT NOT NULL, updated TEXT NOT NULL, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS row(id TEXT PRIMARY KEY, tableId TEXT NOT NULL REFERENCES tbl(id) ON DELETE CASCADE,
        cells TEXT NOT NULL, source TEXT NOT NULL, updated TEXT NOT NULL, revision INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS row_table ON row(tableId, updated);
      CREATE TABLE IF NOT EXISTS change(n INTEGER PRIMARY KEY AUTOINCREMENT, runId TEXT NOT NULL, tableId TEXT NOT NULL,
        rowId TEXT NOT NULL, kind TEXT NOT NULL, before TEXT, afterRevision INTEGER NOT NULL, at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS change_run ON change(runId, tableId);
      CREATE INDEX IF NOT EXISTS change_row ON change(rowId);
      CREATE TABLE IF NOT EXISTS proposal(id TEXT PRIMARY KEY, runId TEXT NOT NULL, name TEXT NOT NULL, columns TEXT NOT NULL,
        ask TEXT, created TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', tableId TEXT);
    `);
    this.db.prepare("INSERT OR IGNORE INTO meta(k, v) VALUES ('version', ?)").run(VERSION);
    this.ensureContacts();
    this.pruneChanges();
  }

  close() {
    if (this.snapshotTimer) { clearTimeout(this.snapshotTimer); this.snapshotTimer = null; try { this.snapshotNow(); } catch { /* the live file stands */ } }
    try { this.flush(); } catch { /* closing anyway */ }
    this.db.close();
  }

  // Backups copy the cell's files while it runs, and a copy of a live SQLite file can be torn (review TB-08). So a
  // whole copy, snapshot.db, follows every change within 2 seconds (VACUUM INTO a temporary file, then rename): a
  // backup always holds one consistent copy, and a damaged tables.db opens from it. A deleted row is gone from the next
  // snapshot too.
  scheduleSnapshot() {
    if (this.snapshotTimer) return;
    this.snapshotTimer = setTimeout(() => { this.snapshotTimer = null; try { this.snapshotNow(); } catch (error) { process.stderr.write(`tables snapshot: ${error.message}\n`); } }, 2000);
    this.snapshotTimer.unref?.();
  }
  snapshotNow() {
    const temporary = join(this.dir, `snapshot.db.${process.pid}.tmp`);
    rmSync(temporary, { force: true });
    this.db.prepare("VACUUM INTO ?").run(temporary);
    const fd = openSync(temporary, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, join(this.dir, "snapshot.db"));
    const dirFd = openSync(this.dir, "r");
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  }
  // The text of deleted rows leaves the file: a checkpoint moves the WAL in (into zeroed pages) and empties it.
  flush() { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); }
  iso() { return new Date(this.now()).toISOString(); }

  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); this.scheduleSnapshot(); return r; } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  ensureContacts() {
    const known = this.db.prepare("SELECT id, columns FROM tbl WHERE builtIn = 'contacts'").get();
    if (known) {
      // people-track: a Contacts table made before a built-in column existed gets it, at the end (its values stay).
      const cols = JSON.parse(known.columns);
      const missing = CONTACTS_COLUMNS.filter((c) => !cols.some((x) => x.key === c.key));
      if (missing.length) this.db.prepare("UPDATE tbl SET columns = ? WHERE id = ?").run(JSON.stringify([...cols, ...missing]), known.id);
      return;
    }
    const at = this.iso();
    this.db.prepare("INSERT INTO tbl(id, name, columns, builtIn, created, updated, revision) VALUES (?, 'Contacts', ?, 'contacts', ?, ?, 1)")
      .run(newId("tbl"), JSON.stringify(CONTACTS_COLUMNS), at, at);
  }

  // Undo is kept 30 days; older change rows (which may hold old cell text) go.
  pruneChanges() {
    const before = new Date(this.now() - this.caps.undoDays * 86_400_000).toISOString();
    this.db.prepare("DELETE FROM change WHERE at < ?").run(before);
  }

  view(t) {
    const rows = this.db.prepare("SELECT count(*) AS n FROM row WHERE tableId = ?").get(t.id).n;
    return { tableId: t.id, name: t.name, columns: JSON.parse(t.columns), rows, builtIn: t.builtIn ?? null, createdAt: t.created, updatedAt: t.updated, revision: t.revision };
  }

  // A table by id, or (for the agent) by its name, ignoring case.
  table(ref) {
    const t = typeof ref === "string" && ID.table.test(ref)
      ? this.db.prepare("SELECT * FROM tbl WHERE id = ?").get(ref)
      : typeof ref === "string" ? this.db.prepare("SELECT * FROM tbl WHERE lower(name) = lower(?)").get(oneLine(ref)) : undefined;
    if (!t) throw failure(404, "no such table");
    return t;
  }

  list() { return this.db.prepare("SELECT * FROM tbl ORDER BY builtIn IS NULL, updated DESC").all().map((t) => this.view(t)); }
  get(ref) { return this.view(this.table(ref)); }
  contactsId() { return this.db.prepare("SELECT id FROM tbl WHERE builtIn = 'contacts'").get().id; }
  // drive-it slice 4: the profile links already in Contacts (the import preview counts the new people).
  contactProfiles() {
    return this.db.prepare("SELECT cells FROM row WHERE tableId = ?").all(this.contactsId()).map((r) => JSON.parse(r.cells).c_profile).filter(Boolean);
  }

  create({ name, columns } = {}) {
    const clean = cleanName(name, this.caps.nameChars, "a table name");
    const cols = cleanColumns(columns);
    if (this.db.prepare("SELECT id FROM tbl WHERE lower(name) = lower(?)").get(clean)) throw failure(409, `a table is already called ${clean}`);
    if (this.db.prepare("SELECT count(*) AS n FROM tbl").get().n >= this.caps.tables) throw failure(507, `a cell has at most ${this.caps.tables} tables`);
    const id = newId("tbl");
    const at = this.iso();
    this.transaction(() => this.db.prepare("INSERT INTO tbl(id, name, columns, builtIn, created, updated, revision) VALUES (?, ?, ?, NULL, ?, ?, 1)").run(id, clean, JSON.stringify(cols), at, at));
    return this.get(id);
  }

  // The customer renames a table or changes its columns. A removed column's values go from every row.
  edit(tableId, { name, columns, revision } = {}) {
    const t = this.table(tableId);
    if (!Number.isInteger(revision)) throw failure(400, "revision must be a number");
    if (revision !== t.revision) throw failure(409, "the table changed; reload it");
    const next = { name: t.name, columns: JSON.parse(t.columns) };
    if (name !== undefined) {
      next.name = cleanName(name, this.caps.nameChars, "a table name");
      const other = this.db.prepare("SELECT id FROM tbl WHERE lower(name) = lower(?) AND id <> ?").get(next.name, t.id);
      if (other) throw failure(409, `a table is already called ${next.name}`);
    }
    if (columns !== undefined) {
      if (t.builtIn) throw failure(409, "the Contacts table keeps its columns");
      next.columns = cleanColumns(columns, { previous: next.columns });
    }
    const keep = new Set(next.columns.map((c) => c.key));
    this.transaction(() => {
      this.db.prepare("UPDATE tbl SET name = ?, columns = ?, updated = ?, revision = revision + 1 WHERE id = ?").run(next.name, JSON.stringify(next.columns), this.iso(), t.id);
      if (columns !== undefined) {
        for (const r of this.db.prepare("SELECT id, cells FROM row WHERE tableId = ?").all(t.id)) {
          const cells = Object.fromEntries(Object.entries(JSON.parse(r.cells)).filter(([k]) => keep.has(k)));
          this.db.prepare("UPDATE row SET cells = ? WHERE id = ?").run(JSON.stringify(cells), r.id);
        }
        this.db.prepare("DELETE FROM change WHERE tableId = ?").run(t.id);   // old values of removed columns go too
      }
    });
    this.flush();
    return this.get(t.id);
  }

  // DELETE /tables/:id: the table, its rows and their change log go. The built-in Contacts table stays (409).
  // The table, its rows, change log and proposals as they are (lane undo keeps that copy for 24 h, 7l; restoreTable
  // puts it back). The same checks as remove().
  tableCopy(tableId) {
    const t = this.table(tableId);
    if (t.builtIn) throw failure(409, "the Contacts table cannot be deleted; delete its rows instead");
    return {
      tbl: { ...t },
      rows: this.db.prepare("SELECT * FROM row WHERE tableId = ?").all(t.id).map((r) => ({ ...r })),
      changes: this.db.prepare("SELECT * FROM change WHERE tableId = ?").all(t.id).map((c) => ({ ...c })),
      proposals: this.db.prepare("SELECT * FROM proposal WHERE tableId = ?").all(t.id).map((p) => ({ ...p })),
    };
  }

  // Answers the copy of what went (tableCopy).
  remove(tableId) {
    const copy = this.tableCopy(tableId);
    const t = copy.tbl;
    this.transaction(() => {
      this.db.prepare("DELETE FROM change WHERE tableId = ?").run(t.id);
      this.db.prepare("DELETE FROM row WHERE tableId = ?").run(t.id);
      this.db.prepare("DELETE FROM proposal WHERE tableId = ?").run(t.id);
      this.db.prepare("DELETE FROM tbl WHERE id = ?").run(t.id);
    });
    this.flush();
    return copy;
  }

  // Undo of a table delete (7l): the same table, rows, change log and proposals. 409 when a table took its name since or
  // the cell is full.
  restoreTable({ tbl, rows = [], changes = [], proposals = [] } = {}) {
    if (!tbl || !ID.table.test(tbl.id ?? "")) throw failure(400, "nothing to restore");
    if (this.db.prepare("SELECT id FROM tbl WHERE id = ?").get(tbl.id)) return;
    if (this.db.prepare("SELECT id FROM tbl WHERE lower(name) = lower(?)").get(tbl.name)) throw failure(409, `A table is called ${tbl.name} again since. Rename it to bring this one back.`);
    if (this.db.prepare("SELECT count(*) AS n FROM tbl").get().n >= this.caps.tables) throw failure(409, `You can have at most ${this.caps.tables} tables. Delete one first.`);
    this.transaction(() => {
      this.db.prepare("INSERT INTO tbl(id, name, columns, builtIn, created, updated, revision) VALUES (?, ?, ?, ?, ?, ?, ?)").run(tbl.id, tbl.name, tbl.columns, tbl.builtIn ?? null, tbl.created, tbl.updated, tbl.revision);
      const row = this.db.prepare("INSERT INTO row(id, tableId, cells, source, updated, revision) VALUES (?, ?, ?, ?, ?, ?)");
      for (const r of rows) row.run(r.id, tbl.id, r.cells, r.source, r.updated, r.revision);
      this.insertChanges(changes);
      const proposal = this.db.prepare("INSERT OR IGNORE INTO proposal(id, runId, name, columns, ask, created, state, tableId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const p of proposals) proposal.run(p.id, p.runId, p.name, p.columns, p.ask ?? null, p.created, p.state, p.tableId ?? null);
    });
  }
  insertChanges(changes) {
    const insert = this.db.prepare("INSERT OR IGNORE INTO change(n, runId, tableId, rowId, kind, before, afterRevision, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    for (const c of changes) insert.run(c.n, c.runId, c.tableId, c.rowId, c.kind, c.before ?? null, c.afterRevision, c.at);
  }

  rowView(r) { return { rowId: r.id, cells: JSON.parse(r.cells), source: r.source, updatedAt: r.updated, revision: r.revision }; }

  // GET /tables/:id/rows: newest first, or sorted by a column; q finds rows whose cells hold the words.
  rows(tableId, { q = "", sort = null, dir = "asc", after = null, limit = this.caps.pageRows } = {}) {
    const t = this.table(tableId);
    const cols = JSON.parse(t.columns);
    const max = Math.max(1, Math.min(this.caps.pageRows, Number(limit) || this.caps.pageRows));
    let all = this.db.prepare("SELECT * FROM row WHERE tableId = ? ORDER BY updated DESC, id").all(t.id).map((r) => this.rowView(r));
    const words = oneLine(q).toLowerCase().split(" ").filter(Boolean).slice(0, 8);
    if (words.length) all = all.filter((r) => { const hay = Object.values(r.cells).filter((v) => v !== null).join(" ").toLowerCase(); return words.every((w) => hay.includes(w)); });
    if (sort) {
      const col = cols.find((c) => c.key === sort || c.name.toLowerCase() === String(sort).toLowerCase());
      if (!col) throw failure(400, "no such column to sort by");
      const sign = dir === "desc" ? -1 : 1;
      all.sort((a, b) => {
        const x = a.cells[col.key], y = b.cells[col.key];
        if (x === null || x === undefined) return 1;
        if (y === null || y === undefined) return -1;
        return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sign;
      });
    }
    const start = after ? all.findIndex((r) => r.rowId === after) + 1 : 0;
    const page = all.slice(start, start + max);
    return { rows: page, total: all.length, next: start + max < all.length ? page[page.length - 1].rowId : null };
  }

  // A row added by the customer, the agent (with its run id, for undo) or a contact card.
  addRow(tableId, cells, { source = "you", runId = null } = {}) {
    const t = this.table(tableId);
    const clean = cleanCells(JSON.parse(t.columns), cells);
    if (this.db.prepare("SELECT count(*) AS n FROM row WHERE tableId = ?").get(t.id).n >= this.caps.rows) throw failure(507, `a table has at most ${this.caps.rows} rows`);
    const id = newId("row");
    const at = this.iso();
    this.transaction(() => {
      this.db.prepare("INSERT INTO row(id, tableId, cells, source, updated, revision) VALUES (?, ?, ?, ?, ?, 1)").run(id, t.id, JSON.stringify(clean), cleanSource(source), at);
      if (runId) this.db.prepare("INSERT INTO change(runId, tableId, rowId, kind, before, afterRevision, at) VALUES (?, ?, ?, 'add', NULL, 1, ?)").run(runId, t.id, id, at);
      this.db.prepare("UPDATE tbl SET updated = ? WHERE id = ?").run(at, t.id);
    });
    return this.rowView(this.db.prepare("SELECT * FROM row WHERE id = ?").get(id));
  }

  // A row's cells changed: the customer's edit needs its revision; the agent's (runId) keeps the row as it was, so
  // Undo can put it back.
  updateRow(tableId, rowId, cells, { revision, source = "you", runId = null } = {}) {
    const t = this.table(tableId);
    const r = typeof rowId === "string" && ID.row.test(rowId) ? this.db.prepare("SELECT * FROM row WHERE id = ? AND tableId = ?").get(rowId, t.id) : undefined;
    if (!r) throw failure(404, "no such row");
    if (!runId && revision !== r.revision) throw failure(409, "the row changed; reload it");
    const merged = { ...JSON.parse(r.cells), ...cleanCells(JSON.parse(t.columns), cells, { partial: true }) };
    const at = this.iso();
    this.transaction(() => {
      this.db.prepare("UPDATE row SET cells = ?, source = ?, updated = ?, revision = revision + 1 WHERE id = ?").run(JSON.stringify(merged), cleanSource(source), at, r.id);
      if (runId) this.db.prepare("INSERT INTO change(runId, tableId, rowId, kind, before, afterRevision, at) VALUES (?, ?, ?, 'update', ?, ?, ?)").run(runId, t.id, r.id, JSON.stringify({ cells: JSON.parse(r.cells), source: r.source }), r.revision + 1, at);
      this.db.prepare("UPDATE tbl SET updated = ? WHERE id = ?").run(at, t.id);
    });
    return this.rowView(this.db.prepare("SELECT * FROM row WHERE id = ?").get(r.id));
  }

  // DELETE a row: it and its change log (which may hold its old text) go.
  // The row and its change log as they are (lane undo keeps that copy, 7l; restoreRow puts it back).
  rowCopy(tableId, rowId) {
    const t = this.table(tableId);
    const r = typeof rowId === "string" && ID.row.test(rowId) ? this.db.prepare("SELECT * FROM row WHERE id = ? AND tableId = ?").get(rowId, t.id) : undefined;
    if (!r) throw failure(404, "no such row");
    return { row: { ...r }, changes: this.db.prepare("SELECT * FROM change WHERE rowId = ?").all(r.id).map((c) => ({ ...c })), columns: JSON.parse(t.columns) };
  }

  // Answers the copy of what went (rowCopy).
  deleteRow(tableId, rowId) {
    const copy = this.rowCopy(tableId, rowId);
    const r = copy.row;
    this.transaction(() => {
      this.db.prepare("DELETE FROM change WHERE rowId = ?").run(r.id);
      this.db.prepare("DELETE FROM row WHERE id = ?").run(r.id);
    });
    this.flush();
    return copy;
  }

  // Undo of a row delete (7l): the same row id, cells, source, time and revision. A column removed since loses its
  // value, as an edit would have done. 409 when the table went or is full.
  restoreRow({ row, changes = [] } = {}) {
    if (!row || !ID.row.test(row.id ?? "")) throw failure(400, "nothing to restore");
    if (this.db.prepare("SELECT id FROM row WHERE id = ?").get(row.id)) return;
    const t = this.db.prepare("SELECT * FROM tbl WHERE id = ?").get(row.tableId);
    if (!t) throw failure(409, "This row's table was deleted since. Bring the table back first.");
    if (this.db.prepare("SELECT count(*) AS n FROM row WHERE tableId = ?").get(t.id).n >= this.caps.rows) throw failure(409, `A table has at most ${this.caps.rows} rows. Delete one first.`);
    const keys = new Set(JSON.parse(t.columns).map((c) => c.key));
    const cells = Object.fromEntries(Object.entries(JSON.parse(row.cells)).filter(([key]) => keys.has(key)));
    this.transaction(() => {
      this.db.prepare("INSERT INTO row(id, tableId, cells, source, updated, revision) VALUES (?, ?, ?, ?, ?, ?)").run(row.id, t.id, JSON.stringify(cells), row.source, row.updated, row.revision);
      this.insertChanges(changes);
    });
  }

  // POST /tables/:id/undo: one run's changes to one table. Each row the run touched is undone as a whole (review
  // TB-05): a row the run added goes, even if it changed it again; a row it updated, once or more, gets back the cells
  // it had before the run's first change. A row someone changed after the run's last change is left as it is (kept).
  undo(tableId, runId) {
    const t = this.table(tableId);
    if (typeof runId !== "string" || !runId) throw failure(400, "runId is required");
    let removed = 0, restored = 0, kept = 0;
    this.transaction(() => {
      const chains = new Map();
      for (const c of this.db.prepare("SELECT * FROM change WHERE runId = ? AND tableId = ? ORDER BY n").all(runId, t.id)) {
        const chain = chains.get(c.rowId) ?? { first: c, last: c };
        chain.last = c;
        chains.set(c.rowId, chain);
      }
      for (const [rowId, { first, last }] of chains) {
        const r = this.db.prepare("SELECT * FROM row WHERE id = ?").get(rowId);
        if (!r) continue;
        if (r.revision !== last.afterRevision) { kept += 1; continue; }
        if (first.kind === "add") {
          this.db.prepare("DELETE FROM change WHERE rowId = ?").run(r.id);
          this.db.prepare("DELETE FROM row WHERE id = ?").run(r.id);
          removed += 1;
        } else {
          const before = JSON.parse(first.before);
          this.db.prepare("UPDATE row SET cells = ?, source = ?, updated = ?, revision = revision + 1 WHERE id = ?").run(JSON.stringify(before.cells), before.source, this.iso(), r.id);
          restored += 1;
        }
      }
      this.db.prepare("DELETE FROM change WHERE runId = ? AND tableId = ?").run(runId, t.id);
    });
    this.flush();
    return { removed, restored, kept };
  }

  // A run's changes per table (counts only), for its tables_changed events.
  changesOf(runId) {
    return this.db.prepare("SELECT tableId, sum(kind = 'add') AS added, sum(kind = 'update') AS updated FROM change WHERE runId = ? GROUP BY tableId").all(runId)
      .map((c) => ({ tableId: c.tableId, added: c.added, updated: c.updated }));
  }

  // GET /tables/:id/export: CSV with the column names as the header. A value that a spreadsheet would read as a
  // formula (= + - @ at the start) gets a leading ' so opening the file never runs it.
  exportCsv(tableId) {
    const t = this.table(tableId);
    const cols = JSON.parse(t.columns);
    const field = (v) => {
      if (v === null || v === undefined) return "";
      let s = String(v);
      if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = `'${s}`;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [cols.map((c) => field(c.name)).join(",")];
    for (const r of this.db.prepare("SELECT cells FROM row WHERE tableId = ? ORDER BY updated DESC, id").all(t.id)) {
      const cells = JSON.parse(r.cells);
      lines.push(cols.map((c) => field(cells[c.key])).join(","));
    }
    return { name: t.name, csv: `\ufeff${lines.join("\r\n")}\r\n` };
  }

  // --- Proposals (the agent's table card) ---------------------------------------------------------------------------

  // proposeTable: the card's content, checked like a customer's table; nothing is made until the customer approves.
  propose({ runId, name, columns, ask = null } = {}) {
    const clean = cleanName(name, this.caps.nameChars, "a table name");
    const cols = cleanColumns(columns);
    const id = newId("tprop");
    const words = typeof ask === "string" ? multiLine(ask).slice(0, 1000) || null : null;
    this.transaction(() => this.db.prepare("INSERT INTO proposal(id, runId, name, columns, ask, created) VALUES (?, ?, ?, ?, ?, ?)").run(id, String(runId), clean, JSON.stringify(cols), words, this.iso()));
    return { proposalId: id, runId: String(runId), name: clean, columns: cols, ask: words };
  }

  // The customer's answer. Approve makes the table and marks the proposal approved in one transaction (review TB-09):
  // a second answer gives the same table, never a second one; a name already taken is refused and the card stays open.
  // The approved proposal keeps only the customer's ask, until the fill request has gone (filled()). Reject deletes it.
  // Either way its text leaves the database files (review TB-07).
  answer(proposalId, { answer, name, columns } = {}) {
    const p = typeof proposalId === "string" && ID.proposal.test(proposalId) ? this.db.prepare("SELECT * FROM proposal WHERE id = ?").get(proposalId) : undefined;
    if (!p) throw failure(404, "no such proposal");
    if (answer !== "approved" && answer !== "rejected") throw failure(400, "answer is approved or rejected");
    if (p.state === "approved") {
      const t = p.tableId ? this.db.prepare("SELECT * FROM tbl WHERE id = ?").get(p.tableId) : undefined;
      return { table: t ? this.view(t) : null, ask: p.ask ?? null };
    }
    if (answer === "rejected") {
      this.transaction(() => this.db.prepare("DELETE FROM proposal WHERE id = ?").run(p.id));
      this.flush();
      return { table: null, ask: null };
    }
    const clean = cleanName(name ?? p.name, this.caps.nameChars, "a table name");
    const cols = cleanColumns(columns ?? JSON.parse(p.columns));
    if (this.db.prepare("SELECT id FROM tbl WHERE lower(name) = lower(?)").get(clean)) throw failure(409, `a table is already called ${clean}`);
    if (this.db.prepare("SELECT count(*) AS n FROM tbl").get().n >= this.caps.tables) throw failure(507, `a cell has at most ${this.caps.tables} tables`);
    const id = newId("tbl");
    const at = this.iso();
    this.transaction(() => {
      this.db.prepare("INSERT INTO tbl(id, name, columns, builtIn, created, updated, revision) VALUES (?, ?, ?, NULL, ?, ?, 1)").run(id, clean, JSON.stringify(cols), at, at);
      this.db.prepare("UPDATE proposal SET state = 'approved', tableId = ?, name = '', columns = '[]' WHERE id = ?").run(id, p.id);
    });
    this.flush();
    return { table: this.get(id), ask: p.ask ?? null };
  }

  // The fill request went: the proposal's last text (the ask) goes.
  filled(proposalId) {
    this.transaction(() => this.db.prepare("UPDATE proposal SET ask = NULL WHERE id = ?").run(String(proposalId)));
    this.flush();
  }

  // --- Contacts -----------------------------------------------------------------------------------------------------

  // Contacts by profile link: a new one is added (stage New, or the given stage); a known one gets its newer facts.
  // Never message text. Used by contact cards (source "contact") and drive-it's data-export reader (source "import").
  // An import (lane people-entry) passes its runId: each add and update is logged, so Undo takes the import back; a
  // contact's own stage (a CRM file's status) is used as the stage argument is.
  upsertContacts(list, { source = "contact", stage = null, runId = null } = {}) {
    const id = this.contactsId();
    const cols = CONTACTS_COLUMNS;
    let added = 0, updated = 0;
    // The table is read once (drive-it slice 4: an export brings about a thousand contacts at a time).
    const byProfile = new Map();
    for (const r of this.db.prepare("SELECT * FROM row WHERE tableId = ?").all(id)) {
      const profile = JSON.parse(r.cells).c_profile;
      if (profile && !byProfile.has(profile)) byProfile.set(profile, r);
    }
    for (const c of Array.isArray(list) ? list : []) {
      const cells = cleanCells(cols, {
        c_person: c.person, c_site: c.site ?? null, c_profile: c.profileUrl, c_last_date: c.lastMessageDate ?? null,
        // The contact card's words ("customer", "contact") and the column's ("you", "them") mean the same.
        ...(c.lastFrom ? { c_last_from: { customer: "you", contact: "them" }[c.lastFrom] ?? c.lastFrom } : {}),
      }, { partial: true });
      if (!cells.c_profile) throw failure(400, "a contact needs its profile link");
      const existing = byProfile.get(cells.c_profile);
      if (existing) {
        const old = JSON.parse(existing.cells);
        // drive-it slice 4 (review f6): an import's last message replaces the stored one only when it is newer (both
        // as YYYY-MM-DD); a card's date (page text from a live thread) is never replaced by an import.
        const iso = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
        const fresh = { ...cells };
        if (source === "import" && old.c_last_date && !(iso(old.c_last_date) && iso(fresh.c_last_date) && fresh.c_last_date > old.c_last_date)) {
          delete fresh.c_last_date; delete fresh.c_last_from;
        }
        const next = { ...old, ...Object.fromEntries(Object.entries(fresh).filter(([, v]) => v !== null)) };
        const want = c.stage ?? stage;
        if (want && (old.c_stage === null || old.c_stage === undefined || old.c_stage === "New")) next.c_stage = cleanCell(cols[5], want);
        if (JSON.stringify(next) !== JSON.stringify(old)) {
          const at = this.iso();
          this.transaction(() => {
            this.db.prepare("UPDATE row SET cells = ?, updated = ?, revision = revision + 1 WHERE id = ?").run(JSON.stringify(next), at, existing.id);
            if (runId) this.db.prepare("INSERT INTO change(runId, tableId, rowId, kind, before, afterRevision, at) VALUES (?, ?, ?, 'update', ?, ?, ?)").run(runId, id, existing.id, JSON.stringify({ cells: old, source: existing.source }), existing.revision + 1, at);
          });
          byProfile.set(cells.c_profile, { ...existing, cells: JSON.stringify(next), revision: existing.revision + 1 });
          updated += 1;
        }
      } else {
        const row = this.addRow(id, { ...cells, c_stage: c.stage ?? stage ?? "New" }, { source, runId });
        const fresh = row?.rowId ? this.db.prepare("SELECT * FROM row WHERE id = ?").get(row.rowId) : null;
        if (fresh) byProfile.set(cells.c_profile, fresh);
        added += 1;
      }
    }
    return { added, updated };
  }

  // --- The agent's reads ------------------------------------------------------------------------------------------

  // The rows with these ids that still exist, in the given order (at most 50).
  rowsById(tableId, rowIds) {
    const t = this.table(tableId);
    const ids = (Array.isArray(rowIds) ? rowIds : []).filter((id) => typeof id === "string" && ID.row.test(id)).slice(0, 50);
    return ids.map((id) => this.db.prepare("SELECT * FROM row WHERE id = ? AND tableId = ?").get(id, t.id)).filter(Boolean).map((r) => this.rowView(r));
  }

  // readTable: at most 50 rows matching the words, newest first or sorted; the agent gets them as quoted data.
  read(ref, { filter = "", sort = null, dir = "asc", limit = 50 } = {}) {
    const t = this.table(ref);
    const page = this.rows(t.id, { q: filter, sort, dir, limit: Math.min(50, Number(limit) || 50) });
    return { table: this.view(t), rows: page.rows, total: page.total };
  }
}

export { ID as TABLE_IDS };

// --- The cell's glue: the agent's access, the card, Contacts from contact cards -------------------------------------

// The words that started a run: its customer_message (the customer's own words, never a page's), or null.
export function askOfRun(events, runId) {
  const started = events.find((e) => e.type === "run_started" && e.runId === runId);
  if (!started?.jobId || !String(started.jobId).startsWith("job_")) return null;
  const messageId = `msg_${String(started.jobId).slice(4)}`;
  const message = events.find((e) => e.type === "customer_message" && e.messageId === messageId);
  return typeof message?.text === "string" ? message.text : null;
}

// `send(input)`: the chat's own sendChat (a fill request after an approved card). `agentOf(runId)`: the event fields
// of the run's agent (named agents). The event log is bound once it is open.
export function cellTables({ store, send = null, agentOf = () => ({}), timeZone = null, now = () => Date.now() } = {}) {
  let eventLog = null;
  const answering = new Map();
  const rowOf = (r) => ({ rowId: r.rowId, cells: r.cells, source: r.source });
  // people-track: Tallis keeps track of the people the customer works with (people.mjs).
  const people = new People({ store, timeZone, now });
  const relationships = new Relationships(store);
  // people-track: the agent's read of Contacts, while tracking is on, carries each person's History (from the cell's
  // own timeline, never stored in the table) as one more read-only column, and its words match the History too.
  const HISTORY = { key: "c_history", name: "History", type: "text" };
  const withHistory = (read) => {
    if (store.get(read.table.tableId).builtIn !== "contacts") return read;
    const histories = people.histories(read.rows);
    if (!histories) return read;
    return { ...read, table: { ...read.table, columns: [...read.table.columns, HISTORY] },
      rows: read.rows.map((r) => ({ ...r, cells: { ...r.cells, c_history: histories.get(r.rowId) || null } })) };
  };
  const readContacts = (table, opts) => {
    const t = store.get(table);
    if (t.builtIn !== "contacts" || people.tracking() !== true || !opts.filter) return null;
    const words = String(opts.filter).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const all = people.contactRows();
    const histories = people.histories(all);
    const hits = all.filter((r) => { const hay = [...Object.values(r.cells).filter((v) => v !== null), histories.get(r.rowId) ?? ""].join(" ").toLowerCase(); return words.every((w) => hay.includes(w)); });
    return { table: { tableId: t.tableId, name: t.name, columns: t.columns }, rows: hits.slice(0, Math.min(50, Number(opts.limit) || 50)).map(rowOf), total: hits.length };
  };
  const write = (fn) => (input) => {
    let done = 0;
    const refused = [];
    (Array.isArray(input?.rows) ? input.rows : []).forEach((row, index) => {
      // Fixed words only: a store message can hold a column name or a value (review TB-02).
      try { fn(input, row); done += 1; } catch (error) { refused.push({ index, reason: error?.statusCode === 404 ? "no such row" : error?.statusCode === 507 ? "the table is full" : "a value does not fit its column" }); }
    });
    return { done, refused };
  };
  const glue = {
    store,
    // drive-it slice 4: the LinkedIn export import into Contacts (preview, then confirm).
    contactsImport: new ContactsImport({ store, readCsv: readCrmCsv }),
    people,
    relationships,
    bind(log) {
      eventLog = log;
      // Repair only the proved old automatic draft-use write. Customer edits/imports are not evidence of a send.
      if (!store.db.prepare("SELECT v FROM meta WHERE k='contacted_draft_reconciled'").get()) {
        const events = log.after(0), used = new Set(events.filter(e => e.type === "contact_closed" && e.answer === "used").map(e => e.contactId));
        const draftTargets = new Set(events.filter(e => e.type === "contact_found" && used.has(e.contact?.contactId)).map(e => e.contact.profileUrl));
        const verified = new Set(events.filter(contactSendEvent).map(e => e.receipt.target));
        let reset=0;
        store.transaction(() => {
          for (const row of store.db.prepare("SELECT * FROM row WHERE tableId=? AND source='contact' AND revision=1").all(store.contactsId())) {
            const cells=JSON.parse(row.cells);
            if (cells.c_stage === "Contacted" && draftTargets.has(cells.c_profile) && !verified.has(cells.c_profile)) {
              cells.c_stage="New";store.db.prepare("UPDATE row SET cells=?,revision=revision+1 WHERE id=?").run(JSON.stringify(cells),row.id);reset++;
            }
          }
          store.db.prepare("INSERT INTO meta(k,v) VALUES('contacted_draft_reconciled',?)").run(JSON.stringify({reset,at:new Date(now()).toISOString()}));
        });
      }
      people.bind(log);
      // drive-it's contact cards: a used card adds or updates its person in Contacts (dates and direction only).
      log.subscribe((event) => {
        if (contactSendEvent(event)) {
          const r = event.receipt;
          const found = log.after(0).findLast(e => e.type === "contact_found" && e.contact?.profileUrl === r.target);
          try {
            if (found?.contact) store.upsertContacts([{ person: found.contact.name, site: new URL(r.target).host, profileUrl: r.target, lastMessageDate: String(r.at ?? event.at).slice(0,10), lastFrom: "customer" }], {source:"contact",stage:"Contacted"});
            const row = store.db.prepare("SELECT * FROM row WHERE tableId=?").all(store.contactsId()).find(x => JSON.parse(x.cells).c_profile === r.target);
            if (row) { const cells=JSON.parse(row.cells);if (!cells.c_stage || cells.c_stage === "New") {cells.c_stage="Contacted";store.db.prepare("UPDATE row SET cells=?,revision=revision+1 WHERE id=?").run(JSON.stringify(cells),row.id);} }
          } catch { /* malformed receipt projection cannot break the event */ }
          return;
        }
        if (event.type !== "contact_closed" || event.answer !== "used") return;
        const found = log.after(0).find((e) => e.type === "contact_found" && e.contact?.contactId === event.contactId);
        const c = found?.contact;
        if (!c) return;
        let site = null;
        try { site = new URL(c.profileUrl).host; } catch { /* the card's link is canonical */ }
        try {
          store.upsertContacts([{ person: c.name, site, profileUrl: c.profileUrl, lastMessageDate: c.lastMessage?.at ?? c.lastMessage?.date ?? null, lastFrom: c.lastMessage?.from ?? null }], { source: "contact", stage: "New" });
        } catch { /* a contact that does not fit never breaks the card */ }
      });
    },
    // packages/agent TableAccess.
    access: {
      list: () => store.list().map((t) => ({ name: t.name, columns: t.columns, rows: t.rows, builtIn: t.builtIn })),
      read: (table, opts = {}) => {
        const found = readContacts(table, opts);
        if (found) return withHistory(found);
        const r = store.read(table, opts);
        return withHistory({ table: { tableId: r.table.tableId, name: r.table.name, columns: r.table.columns }, rows: r.rows.map(rowOf), total: r.total });
      },
      rows: (tableId, rowIds) => {
        const t = store.get(tableId);
        const rows = store.rowsById(tableId, rowIds).map(rowOf);
        return withHistory({ table: { tableId: t.tableId, name: t.name, columns: t.columns }, rows, total: rows.length });
      },
      add: (input) => { const r = write((i, row) => store.addRow(i.table, row?.cells, { source: row?.source, runId: i.runId }))(input); return { added: r.done, refused: r.refused }; },
      update: (input) => { const r = write((i, row) => store.updateRow(i.table, row?.rowId, row?.cells, { source: row?.source, runId: i.runId }))(input); return { updated: r.done, refused: r.refused }; },
      // The card: the proposal carries the customer's own words that started the run (askOfRun), never the model's.
      propose: ({ runId, name, columns }) => {
        try {
          const proposal = store.propose({ runId, name, columns, ask: eventLog ? askOfRun(eventLog.after(0), runId) : null });
          eventLog?.append({ type: "table_proposed", proposal, ...agentOf(runId) });
          return { proposalId: proposal.proposalId };
        } catch (error) {
          return { refused: "the name or the columns do not fit" };
        }
      },
    },
    // POST /tables/proposals/:id/answer. Approve makes the table, then the customer's ask goes in as a normal chat
    // request so a new run fills it (the contact-card path). One answer per card, even when tapped twice.
    async answer(proposalId, body = {}) {
      const running = answering.get(proposalId);
      if (running) return running;
      const pending = (async () => {
        // A card already answered gives the same answer again (a second tap, another device).
        const closed = eventLog?.after(0).find((e) => e.type === "table_proposal_closed" && e.proposalId === proposalId);
        if (closed) return { tableId: closed.tableId ?? null };
        const proposal = store.db.prepare("SELECT runId FROM proposal WHERE id = ?").get(String(proposalId));
        const agent = proposal ? agentOf(proposal.runId) : {};
        const { table, ask } = store.answer(proposalId, { answer: body.answer, name: body.name, columns: body.columns });
        let jobId;
        if (table && ask && send) {
          // Fixed words and the customer's own ask only: the table's name is model text and never goes into a job (review
          // TB-01). The same clientMessageId on a retry gives the same request, never a second one.
          const response = await send({ text: `Fill the new table: ${ask}`, clientMessageId: `table-${proposalId}`, request: true, ...agent }).catch(() => null);
          if (typeof response?.jobId !== "string") throw Object.assign(new Error("The table is made, but Tallis could not start filling it. Tap Make table again."), { statusCode: 503 });
          jobId = response.jobId;
          store.filled(proposalId);
        }
        eventLog?.append({ type: "table_proposal_closed", proposalId, answer: body.answer === "approved" ? "approved" : "rejected", ...(table ? { tableId: table.tableId } : {}), ...(jobId ? { jobId } : {}), ...agent });
        return { tableId: table?.tableId ?? null };
      })().finally(() => answering.delete(proposalId));
      answering.set(proposalId, pending);
      return pending;
    },
    // After a run ends: one tables_changed per table it changed (counts only).
    runEnded(runId) {
      for (const c of store.changesOf(runId)) eventLog?.append({ type: "tables_changed", runId, tableId: c.tableId, added: c.added, updated: c.updated, ...agentOf(runId) });
    },
  };
  return glue;
}

// --- The customer's routes (contract 7h) ----------------------------------------------------------------------------

// The request body, at most `max` bytes (a longer one is refused while it comes).
async function readBody(request, max) {
  const declared = request.headers["content-length"];
  if (declared !== undefined && Number(declared) > max) throw failure(413, "an export has at most 20 MB");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) throw failure(413, "an export has at most 20 MB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export const isTablesRoute = (pathname) => pathname === "/tables" || pathname.startsWith("/tables/");

function send(response, status, body) {
  body = localizeBody(response, body);
  if (status === 204) { response.writeHead(204).end(); return; }
  const text = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
  response.end(text);
}

// A file the customer saves (an export): its bytes, its name, never sniffed.
function download(response, type, name, bytes) {
  response.writeHead(200, { "content-type": type, "content-length": bytes.length, "cache-control": "no-store",
    "content-disposition": `attachment; filename="${name}"`, "x-content-type-options": "nosniff" });
  response.end(bytes);
}

// The customer's routes (the agent's credential was refused before this). `tables` is cellTables(...).
export async function tablesRoute(request, response, url, { tables, readJson, del = null }) {
  if (tables === null) { send(response, 503, { error: "tables are not set up in this cell" }); return; }
  const store = tables.store;
  const method = request.method;
  const path = url.pathname;
  if (path === "/tables" && method === "GET") { send(response, 200, store.list()); return; }
  if (path === "/tables" && method === "POST") {
    const body = await readJson(request, 64 * 1024);
    send(response, 201, store.create({ name: body?.name, columns: body?.columns }));
    return;
  }
  // drive-it slice 4: a LinkedIn export into Contacts. The preview writes nothing; confirm writes dates and direction only.
  if (path === "/tables/contacts/import" && method === "POST") {
    send(response, 200, tables.contactsImport.preview(await readBody(request, IMPORT_CAPS.zipBytes)));
    return;
  }
  const imported = path.match(/^\/tables\/contacts\/import\/(cimp_[a-f0-9]{32})(\/confirm)?$/);
  if (imported && method === "POST" && imported[2]) { send(response, 200, tables.contactsImport.confirm(imported[1])); return; }
  if (imported && method === "DELETE" && !imported[2]) { tables.contactsImport.cancel(imported[1]); send(response, 204); return; }
  // people-track: Keep track of people (the offer's Yes / Not now, and Settings), a person's timeline, the exports.
  if (path === "/tables/contacts/tracking" && method === "GET") { send(response, 200, { on: tables.people.tracking() }); return; }
  if (path === "/tables/contacts/tracking" && method === "POST") {
    const body = await readJson(request, 4096);
    if (typeof body?.on !== "boolean") { send(response, 400, { error: "on must be true or false" }); return; }
    send(response, 200, tables.people.setTracking(body.on, { from: body.from === "offer" ? "offer" : "settings" }));
    return;
  }
  if (path === "/tables/contacts/people.zip" && method === "GET") {
    download(response, "application/zip", `people-${new Date(store.now()).toISOString().slice(0, 10)}.zip`, tables.people.zip());
    return;
  }
  if (path === "/tables/contacts/people" && method === "GET") {
    const q = url.searchParams;
    send(response, 200, tables.people.list({ q: (q.get("q") ?? "").slice(0, 200), after: q.get("after") || null }));
    return;
  }
  const person = path.match(/^\/tables\/contacts\/people\/(row_[a-f0-9]{24})(?:\/export\.(md|csv))?$/);
  if (person && method === "GET") {
    if (!person[2]) { send(response, 200, tables.people.timeline(person[1])); return; }
    const file = person[2] === "md" ? tables.people.markdown(person[1]) : tables.people.csv(person[1]);
    download(response, person[2] === "md" ? "text/markdown; charset=utf-8" : "text/csv; charset=utf-8", file.name, Buffer.from(file.text, "utf8"));
    return;
  }
  const answer = path.match(/^\/tables\/proposals\/(tprop_[a-f0-9]{24})\/answer$/);
  if (answer && method === "POST") {
    const body = await readJson(request, 64 * 1024);
    send(response, 200, await tables.answer(answer[1], body ?? {}));
    return;
  }
  const m = path.match(/^\/tables\/(tbl_[a-f0-9]{24})(?:\/(rows|export|undo)(?:\/(row_[a-f0-9]{24}))?)?$/);
  if (!m) { send(response, 404, { error: "not found" }); return; }
  const [, tableId, part, rowId] = m;
  if (!part) {
    if (method === "GET") { send(response, 200, store.get(tableId)); return; }
    if (method === "PATCH") { const b = await readJson(request, 64 * 1024); send(response, 200, store.edit(tableId, { name: b?.name, columns: b?.columns, revision: b?.revision })); return; }
    if (method === "DELETE") { if (del?.table) { send(response, 200, { deleted: del.table(tableId) }); return; } store.remove(tableId); send(response, 204); return; }
  } else if (part === "rows" && !rowId) {
    if (method === "GET") {
      const q = url.searchParams;
      send(response, 200, store.rows(tableId, { q: (q.get("q") ?? "").slice(0, 200), sort: q.get("sort") || null, dir: q.get("dir") === "desc" ? "desc" : "asc", after: q.get("after") || null }));
      return;
    }
    if (method === "POST") { const b = await readJson(request, 64 * 1024); send(response, 201, store.addRow(tableId, b?.cells, { source: "you" })); return; }
  } else if (part === "rows" && rowId) {
    if (method === "PATCH") { const b = await readJson(request, 64 * 1024); send(response, 200, store.updateRow(tableId, rowId, b?.cells, { revision: b?.revision, source: "you" })); return; }
    if (method === "DELETE") { if (del?.tableRow) { send(response, 200, { deleted: del.tableRow(tableId, rowId) }); return; } store.deleteRow(tableId, rowId); send(response, 204); return; }
  } else if (part === "export" && method === "GET") {
    const { name, csv } = store.exportCsv(tableId);
    const file = `${name.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "table"}.csv`;
    response.writeHead(200, {
      "content-type": "text/csv; charset=utf-8", "content-length": Buffer.byteLength(csv), "cache-control": "no-store",
      "content-disposition": `attachment; filename="${file}"`, "x-content-type-options": "nosniff",
    });
    response.end(csv);
    return;
  } else if (part === "undo" && method === "POST") {
    const b = await readJson(request, 4096);
    send(response, 200, store.undo(tableId, b?.runId));
    return;
  }
  send(response, 405, { error: "method not allowed" });
}
