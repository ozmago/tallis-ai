// The LinkedIn data export into the built-in Contacts table (drive-it lane, slice 4; the tables lane owns the table and
// its store). Read: messages.csv and Connections.csv, as untrusted data. Kept per person: their name, their profile
// link in the chat's canonical form, the last message's date (YYYY-MM-DD) and who sent it. Never kept: message text,
// subjects, emails, companies or positions. Only people the customer exchanged messages with in a one-to-one
// conversation (Jev 0.58, own call: messaged_only); group threads and links in another form are skipped and counted.

import { randomBytes } from "node:crypto";
import { entryBytes, zipEntries } from "./brain.mjs";

export const IMPORT_CAPS = Object.freeze({
  zipBytes: 20 * 1024 * 1024,          // the upload
  fileBytes: 50 * 1024 * 1024,         // each file read, inflated (a bomb stops here)
  entries: 2000,                       // a LinkedIn export has a few dozen
  ttlMs: 15 * 60_000,                  // a preview waits this long for its confirm
});
const READ = new Map([["messages.csv", "messages"], ["connections.csv", "connections"]]);   // review f4: a Map, no inherited names

function failure(status, message) {
  const error = new Error(message);
  error.statusCode = status;
  return error;
}

// The two files an export is read for, by name, at the top or one folder down; every other entry is never unpacked.
// A link, an absolute or Windows path, ".." or a control character never names one (as the brain import).
export function readExportZip(bytes, caps = IMPORT_CAPS) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (buf.length === 0) throw failure(400, "the file is empty");
  if (buf.length > caps.zipBytes) throw failure(413, "an export has at most 20 MB");
  const entries = zipEntries(buf);
  if (entries.length > caps.entries) throw failure(413, "this is not a LinkedIn export (too many files)");
  const out = {};
  for (const e of entries) {
    const name = e.name;
    if (e.link || /[\u0000-\u001f\\]/.test(name) || name.startsWith("/") || /^[A-Za-z]:/.test(name)) continue;
    const parts = name.split("/");
    if (parts.length > 2 || parts.some((p) => p === ".." || p === "." || p === "")) continue;
    const key = READ.get(parts.at(-1).toLowerCase());
    if (!key || out[key] !== undefined) continue;
    const got = entryBytes(buf, e, caps.fileBytes);
    if (got.skip === "too_big") throw failure(413, "a file in this export unpacks to more than 50 MB");
    if (got.skip) throw failure(400, `this export's ${parts.at(-1)} cannot be read (${got.skip})`);
    out[key] = Buffer.from(got.bytes).toString("utf8");
  }
  if (out.messages === undefined) throw failure(400, "this is not a LinkedIn export: it has no messages.csv");
  return out;
}

// Preview, then confirm (as the brain import): one pending at a time, 15 minutes. Nothing is written by a preview.
export class ContactsImport {
  // readCsv (lane people-entry): a CRM's CSV export, read by crm-import.mjs; a zip is LinkedIn's export.
  constructor({ store, now = () => Date.now(), caps = IMPORT_CAPS, readCsv = null }) {
    this.store = store;
    this.now = now;
    this.caps = caps;
    this.readCsv = readCsv;
    this.pending = new Map();
  }
  preview(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
    const zip = buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
    if (!zip && !this.readCsv) throw failure(400, "this is not a LinkedIn export (a .zip file)");
    const { contacts, skipped } = zip ? readExport(readExportZip(buf, this.caps)) : this.readCsv(buf);
    const known = new Set((this.store.contactProfiles?.() ?? []));
    const importId = `cimp_${randomBytes(16).toString("hex")}`;
    const expiresAt = this.now() + this.caps.ttlMs;
    this.pending.clear();
    this.pending.set(importId, { contacts, expiresAt });
    return {
      importId, people: contacts.length, newPeople: contacts.filter((c) => !known.has(c.profileUrl)).length,
      skipped: Object.entries(skipped).map(([reason, count]) => ({ reason, count })), expiresAt: new Date(expiresAt).toISOString(),
      kind: zip ? "linkedin" : "csv",
    };
  }
  take(importId) {
    const p = this.pending.get(importId);
    if (!p || p.expiresAt <= this.now()) { this.pending.delete(importId); throw failure(404, "no such import; choose the file again"); }
    this.pending.delete(importId);
    return p;
  }
  // lane people-entry: each import is one change run (its id), so POST /tables/:contactsId/undo { runId } takes it back.
  confirm(importId) {
    const { contacts } = this.take(importId);
    const runId = `import_${importId.slice(5)}`;
    return { ...this.store.upsertContacts(contacts, { source: "import", runId }), runId, tableId: this.store.contactsId() };
  }
  cancel(importId) { this.pending.delete(importId); }
}

// RFC 4180: quoted fields may hold commas, doubled quotes and line breaks. Rows are arrays of strings.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const s = String(text ?? "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") { quoted = true; continue; }
    if (ch === ",") { row.push(field); field = ""; continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      rows.push(row); row = [];
      continue;
    }
    field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

// Bounds while reading a file (review f5): only the wanted columns are kept, each at most `keptField` characters;
// other fields are passed over without being built; the lines before the header are few and short.
export const CSV_CAPS = Object.freeze({ rows: 200_000, keptField: 4_000, preambleRows: 20, preambleField: 2_000 });

// Rows as objects with only `columns`, from the first row that has a cell equal to `first`. A header that repeats a
// wanted column, or lacks one, is not an export's file (review f3). Returns [] when no header is found.
export function readRecords(text, { first, columns, caps = CSV_CAPS }) {
  const s = String(text ?? "").replace(/^\uFEFF/, "");
  const out = [];
  let header = null;                 // column index -> wanted name
  let preamble = 0;
  let row = [];                      // before the header: every cell; after: the wanted cells by name
  let rec = {};
  let col = 0;
  let field = "";
  let keep = true;
  let quoted = false;
  let atStart = true;
  const limit = () => (header ? caps.keptField : caps.preambleField);
  const endField = () => {
    if (header) { const name = header.get(col); if (name !== undefined) rec[name] = field.trim(); }
    else row.push(field);
    col += 1; field = ""; atStart = true;
    keep = !header || header.has(col);
  };
  const endRow = () => {
    endField();
    if (!header) {
      if (row.some((c) => c.trim() === first)) {
        const names = row.map((c) => c.trim());
        header = new Map();
        for (const name of columns) {
          const at = names.indexOf(name);
          if (at < 0 || names.indexOf(name, at + 1) >= 0) throw failure(400, `this file's ${name} column is missing or repeated`);
          header.set(at, name);
        }
      } else if (row.some((c) => c.trim() !== "")) {
        preamble += 1;
        if (preamble > caps.preambleRows) return false;
      }
    } else if (Object.keys(rec).length) {
      out.push(rec);
      if (out.length > caps.rows) throw failure(413, "this export has too many rows");
    }
    row = []; rec = {}; col = 0; keep = !header || header.has(0);
    return true;
  };
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { if (keep) field += '"'; i += 1; } else quoted = false;
      } else if (keep) field += ch;
      if (keep && field.length > limit()) throw failure(400, "a value in this export is too long");
      continue;
    }
    if (ch === '"' && atStart) { quoted = true; atStart = false; continue; }
    if (ch === ",") { endField(); continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      if (!endRow()) return [];
      continue;
    }
    atStart = false;
    if (keep) {
      field += ch;
      if (field.length > limit()) throw failure(400, "a value in this export is too long");
    }
  }
  if (field !== "" || col > 0) endRow();
  return out;
}

// The chat's canonical profile link (apps/chat profileLink): https://www.linkedin.com/in/<lowercase slug>/. The export
// writes https://www.linkedin.com/in/<slug>; a slug of letters, digits and dashes is lowercased; a member id or an
// encoded slug is not a link the chat acts on.
export function canonicalProfile(raw) {
  const m = /^https?:\/\/(?:www\.)?linkedin\.com\/in\/([A-Za-z0-9][A-Za-z0-9-]{1,99})\/?$/.exec(String(raw ?? "").trim());
  if (!m || /^acoa/i.test(m[1])) return null;
  return `https://www.linkedin.com/in/${m[1].toLowerCase()}/`;
}

const dayOf = (date) => /^(\d{4}-\d{2}-\d{2})\b/.exec(String(date ?? "").trim())?.[1] ?? null;
const oneLine = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// A person's key: the canonical link, else the address as written, lowercased, without a final slash (review f2), so
// one person is one key whatever the case or slash.
const keyOf = (raw) => {
  const u = String(raw ?? "").trim();
  return u ? canonicalProfile(u) ?? u.toLowerCase().replace(/\/+$/, "") : "";
};
const MESSAGE_COLUMNS = ["CONVERSATION ID", "FROM", "SENDER PROFILE URL", "TO", "RECIPIENT PROFILE URLS", "DATE"];
const CONNECTION_COLUMNS = ["First Name", "Last Name", "URL"];

// The contacts of an export: { contacts: [{ person, site, profileUrl, lastMessageDate, lastFrom }], skipped: { reason: count } }.
// The owner (review f1) is the person in the most conversations; a tie (a tiny export) is refused, never guessed.
export function readExport({ messages = "", connections = "" } = {}) {
  const skipped = {};
  const skip = (reason) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };
  const rows = readRecords(messages, { first: "CONVERSATION ID", columns: MESSAGE_COLUMNS });
  const conversations = new Map();
  for (const r of rows) {
    const id = r["CONVERSATION ID"];
    if (!id) continue;
    const c = conversations.get(id) ?? { rows: [], people: new Set() };
    c.rows.push(r);
    const from = keyOf(r["SENDER PROFILE URL"]);
    if (from) c.people.add(from);
    for (const u of String(r["RECIPIENT PROFILE URLS"] ?? "").split(",")) { const k = keyOf(u); if (k) c.people.add(k); }
    conversations.set(id, c);
  }
  const inConversations = new Map();
  for (const c of conversations.values()) for (const k of c.people) inConversations.set(k, (inConversations.get(k) ?? 0) + 1);
  const ranked = [...inConversations.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { contacts: [], skipped };
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) throw failure(400, "Tallis cannot tell whose export this is (too few conversations). Choose the full export LinkedIn sent you.");
  const owner = ranked[0][0];
  const names = new Map();
  for (const c of readRecords(connections, { first: "First Name", columns: CONNECTION_COLUMNS })) {
    const url = canonicalProfile(c.URL);
    const name = oneLine(`${c["First Name"] ?? ""} ${c["Last Name"] ?? ""}`, 100);
    if (url && name) names.set(url, name);
  }
  const people = new Map();
  for (const c of conversations.values()) {
    const others = [...c.people].filter((k) => k !== owner);
    if (others.length !== 1) { skip(others.length === 0 ? "no_other_person" : "group_thread"); continue; }
    const profileUrl = canonicalProfile(others[0]);
    if (!profileUrl) { skip("link_form"); continue; }
    // The last message: the latest DATE (the export's "YYYY-MM-DD HH:MM:SS UTC" sorts as text).
    const last = c.rows.filter((r) => dayOf(r.DATE)).sort((a, b) => String(b.DATE).localeCompare(String(a.DATE)))[0];
    if (!last) { skip("no_date"); continue; }
    const fromOwner = keyOf(last["SENDER PROFILE URL"]) === owner;
    const named = names.get(profileUrl) ?? oneLine(fromOwner ? last.TO : last.FROM, 100);
    if (!named) { skip("no_name"); continue; }
    const contact = { person: named, site: "www.linkedin.com", profileUrl, lastMessageDate: dayOf(last.DATE), lastFrom: fromOwner ? "you" : "them", sortKey: String(last.DATE) };
    const before = people.get(profileUrl);
    if (!before || before.sortKey < contact.sortKey) people.set(profileUrl, contact);
  }
  const contacts = [...people.values()].sort((a, b) => b.sortKey.localeCompare(a.sortKey)).map(({ sortKey, ...c }) => c);
  return { contacts, skipped };
}
