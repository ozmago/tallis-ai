// The customer's brain (decision 31, contract 7g, lane brain): Markdown pages in gbrain's format under
// DATA_LAYOUT.brain (/data/brain), one file per person, company, note or job finding:
//   pages/<folder>/<name>.md   the truth: frontmatter, a summary and state on top, a dated Timeline below a --- line
//   index.db                   a cache: SQLite (node:sqlite) with an FTS5 index over the pages. Deleted or out of
//                              date, it is rebuilt from the pages when the store opens. Never the only copy.
// 7e Memory (memory.mjs) stays beside it: what the customer said lives there; the brain holds what jobs learned
// (origin "learned") and what the customer imported ("imported").
// Every page is written whole (a temporary file, fsync, rename, fsync of the folder), mode 600 in 700 folders. A
// forget deletes the file and its index rows with secure_delete on (FTS5 secure-delete too) and checkpoints the WAL,
// so no text of a forgotten page stays in the index files. Brain text never goes into an event, a job, a receipt,
// the broker or Jev; the agent sees it only as quoted data through searchBrain.
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

import { strToU8, zipSync } from "fflate";
import { localizeBody } from "./i18n.mjs";
import { isRule, isSecret } from "./import-elsewhere.mjs";
import { freshBrainHits, PAGE_FACT_DAYS, pageFactDays as pageFactDaysOf } from "../../packages/agent/src/page-facts.ts";

export const BRAIN_DIR = "/data/brain";
export const BRAIN_CAPS = Object.freeze({
  pages: 5_000,
  pageBytes: 20_000,
  titleChars: 120,
  rememberChars: 500,
  sourceChars: 300,
  aliases: 20,
  sources: 20,
  listMax: 200,
  importBytes: 10 * 1024 * 1024,
  importInflatedBytes: 50 * 1024 * 1024,
  importFiles: 5_000,
  importTtlMs: 15 * 60 * 1000,
});
export const FOLDERS = Object.freeze({ person: "people", company: "companies", note: "notes", finding: "findings" });
const TYPE_OF_FOLDER = Object.freeze(Object.fromEntries(Object.entries(FOLDERS).map(([type, folder]) => [folder, type])));
export const PAGE_TYPES = Object.freeze(Object.keys(FOLDERS));
const INDEX_VERSION = "1";
const SLUG = /^(people|companies|notes|findings)\/([a-z0-9][a-z0-9-]{0,79})$/;
// What the index weighs most: the title, then aliases, summary, body and timeline (bm25 column weights).
const WEIGHTS = "0, 10.0, 8.0, 4.0, 2.0, 1.0";
const TIMELINE_HEADING = "## Timeline";

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

// --- Text ------------------------------------------------------------------------------------------------------------

// Control characters go (tabs and newlines stay where a field allows them); line ends become \n.
function plain(text, { lines = true } = {}) {
  const t = String(text ?? "").replace(/\r\n?/g, "\n").normalize("NFC");
  const kept = t.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, "");
  return lines ? kept : kept.replace(/[\n\t]+/g, " ");
}
const oneLine = (text) => plain(text, { lines: false }).replace(/\s+/g, " ").trim();
const chars = (text) => Array.from(text).length;
function clipChars(text, max) {
  const a = Array.from(text);
  return a.length <= max ? text : a.slice(0, max).join("");
}

// The form two names are compared in: lower case, no accents, single spaces.
export function nameKey(text) {
  return oneLine(text).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
}

// A page name from a title, as gbrain names them: first-last, company-name.
export function slugify(text) {
  const s = nameKey(text).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");
  return s || "page";
}

export function parseSlug(slug) {
  const m = typeof slug === "string" ? SLUG.exec(slug) : null;
  return m ? { folder: m[1], name: m[2], type: TYPE_OF_FOLDER[m[1]] } : null;
}

const today = (ms) => new Date(ms).toISOString().slice(0, 10);

// A source on a timeline entry: "job:<id>", a web address the run read, "chat" or "import". One line, no "|".
export function cleanSource(source) {
  const s = oneLine(source).replace(/\|/g, "/").replace(/\s[—–]\s/g, " - ");
  return clipChars(s, BRAIN_CAPS.sourceChars);
}

// --- The page format ------------------------------------------------------------------------------------------------

// A YAML scalar we write: always a JSON string, which YAML reads as a double-quoted string.
const yamlString = (s) => JSON.stringify(s);
const yamlList = (list) => `[${list.map(yamlString).join(", ")}]`;

// The frontmatter subset we read (ours, and gbrain's or Obsidian's on import): `key: value` with plain, single- or
// double-quoted scalars, flow lists [a, "b"], block lists (`- item` lines under the key) and folded or literal
// blocks (> or |). Anything else is skipped; nothing in it is ever run.
export function parseFrontmatter(lines) {
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(lines[i]);
    if (!m) continue;
    const key = m[1];
    const raw = (m[2] ?? "").trim();
    if (raw === "" || raw === "|" || raw === ">" || /^[|>][+-]?$/.test(raw)) {
      const block = [];
      while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1]) && !/^[A-Za-z_][\w-]*:/.test(lines[i + 1])) block.push(lines[++i]);
      if (raw === "" && block.some((l) => /^\s*-\s+/.test(l))) out[key] = block.filter((l) => /^\s*-\s+/.test(l)).map((l) => scalar(l.replace(/^\s*-\s+/, "")));
      else out[key] = block.map((l) => l.trim()).join(raw.startsWith("|") ? "\n" : " ").trim();
      continue;
    }
    out[key] = raw.startsWith("[") ? flowList(raw) : scalar(raw);
  }
  return out;
}
function scalar(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) { try { return String(JSON.parse(s)); } catch { return s.replace(/^"|"$/g, ""); } }
  if (s.startsWith("'")) return s.replace(/^'|'$/g, "").replace(/''/g, "'");
  return s.replace(/\s+#.*$/, "");
}
function flowList(raw) {
  try { const v = JSON.parse(raw); if (Array.isArray(v)) return v.map((x) => String(x)); } catch { /* YAML, not JSON */ }
  const inner = raw.replace(/^\[|\]$/g, "");
  const items = [];
  let cur = "", quote = null;
  for (const ch of inner) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === ",") { items.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) items.push(cur);
  return items.map((x) => scalar(x)).filter((x) => x !== "");
}

const ENTRY = /^-\s+\*\*(\d{4}-\d{2}-\d{2})\*\*\s*\|\s*(.*?)\s+[—–]\s+(.*)$/;

// A page's text from its fields. The body never holds the Timeline heading (it would move the line), and a summary
// line is always quoted, so what a customer or a page writes cannot change the page's shape.
export function renderPage(page) {
  const head = [
    "---",
    `type: ${page.type}`,
    `title: ${yamlString(page.title)}`,
    `aliases: ${yamlList(page.aliases)}`,
    `origin: ${page.origin}`,
    `sources: ${yamlList(page.sources)}`,
    `updated: ${yamlString(page.updatedAt)}`,
    `revision: ${page.revision}`,
    "---",
    "",
    `# ${page.title}`,
    "",
  ];
  const summary = page.summary ? page.summary.split("\n").map((l) => (l ? `> ${l}` : ">")) : [];
  const body = page.body ? page.body.split("\n").map((l) => (/^\s*##\s+Timeline\s*$/i.test(l) ? `### ${l.replace(/^\s*#+\s*/, "")}` : l)) : [];
  const timeline = page.timeline.map((e) => `- **${e.date}** | ${e.source} — ${e.text}`);
  const parts = [...head];
  if (summary.length) parts.push(...summary, "");
  if (body.length) parts.push(...body, "");
  parts.push("---", "", TIMELINE_HEADING, ...timeline, "");
  return parts.join("\n");
}

// A page's fields from its text (ours or an imported one). `type` comes from the folder, never from the text.
export function parsePage(text, { type, fallbackTitle = "" } = {}) {
  const lines = plain(text).split("\n");
  let i = 0;
  let front = {};
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, n) => n > 0 && l.trim() === "---");
    if (end > 0) { front = parseFrontmatter(lines.slice(1, end)); i = end + 1; }
  }
  let rest = lines.slice(i);
  // The Timeline: the last "## Timeline" heading, with the line before it that marks it when there is one: --- (the
  // format gbrain documents and we write) or <!-- timeline --> (what gbrain's own export writes).
  const at = rest.findLastIndex((l) => /^##\s+Timeline\s*$/i.test(l.trim()));
  let timelineLines = [];
  if (at >= 0) {
    timelineLines = rest.slice(at + 1);
    let cut = at;
    let k = at - 1;
    while (k >= 0 && rest[k].trim() === "") k--;
    if (k >= 0 && /^(---|<!--\s*timeline\s*-->)$/i.test(rest[k].trim())) cut = k;
    rest = rest.slice(0, cut);
  }
  while (rest.length && rest[0].trim() === "") rest.shift();
  let h1 = "";
  if (rest[0] && /^#\s+\S/.test(rest[0])) { h1 = rest.shift().replace(/^#\s+/, "").trim(); }
  while (rest.length && rest[0].trim() === "") rest.shift();
  const summaryLines = [];
  while (rest.length && /^>/.test(rest[0])) summaryLines.push(rest.shift().replace(/^>\s?/, ""));
  const title = clipChars(oneLine(typeof front.title === "string" && front.title ? front.title : h1 || fallbackTitle), BRAIN_CAPS.titleChars) || "Untitled";
  const timeline = [];
  for (const l of timelineLines) {
    const m = ENTRY.exec(l.trim());
    if (m) timeline.push({ date: m[1], source: cleanSource(m[2]), text: oneLine(m[3]) });
  }
  const list = (v) => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []).map(oneLine).filter(Boolean);
  const revision = Number.parseInt(String(front.revision ?? "1"), 10);
  return {
    type,
    title,
    aliases: [...new Set(list(front.aliases))].slice(0, BRAIN_CAPS.aliases),
    origin: front.origin === "imported" ? "imported" : "learned",
    sources: [...new Set(list(front.sources).map(cleanSource))].slice(0, BRAIN_CAPS.sources),
    updatedAt: typeof front.updated === "string" && !Number.isNaN(Date.parse(front.updated)) ? new Date(front.updated).toISOString() : null,
    revision: Number.isFinite(revision) && revision > 0 ? revision : 1,
    summary: summaryLines.join("\n").trim(),
    body: rest.join("\n").trim(),
    timeline,
  };
}

// --- Disk -----------------------------------------------------------------------------------------------------------

function fsyncPath(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function writeWhole(dir, name, text) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
    fsyncPath(temporary);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  fsyncPath(dir);
}

// --- The index ------------------------------------------------------------------------------------------------------

// FTS5 query from free text: each word quoted (no FTS syntax can come through), any word may match.
export function ftsQuery(text) {
  const words = [...new Set((nameKey(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []))].slice(0, 12);
  return words.length ? words.map((w) => `"${w.replace(/"/g, '""')}"`).join(" OR ") : null;
}

class BrainIndex {
  constructor(path) {
    this.path = path;
    // Loaded here, not at import: a cell or a test that never opens a brain prints no SQLite warning.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA synchronous=NORMAL;");
    const meta = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").get();
    const version = meta ? this.db.prepare("SELECT v FROM meta WHERE k='version'").get()?.v : null;
    this.fresh = version !== INDEX_VERSION;
    if (this.fresh) this.reset();
    this.q = {
      put: this.db.prepare("INSERT OR REPLACE INTO pages(slug, type, title, origin, updated, revision, bytes, mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
      delPage: this.db.prepare("DELETE FROM pages WHERE slug = ?"),
      delNames: this.db.prepare("DELETE FROM names WHERE slug = ?"),
      delFts: this.db.prepare("DELETE FROM fts WHERE slug = ?"),
      name: this.db.prepare("INSERT OR IGNORE INTO names(slug, name) VALUES (?, ?)"),
      fts: this.db.prepare("INSERT INTO fts(slug, title, aliases, summary, body, timeline) VALUES (?, ?, ?, ?, ?, ?)"),
      byName: this.db.prepare("SELECT n.slug FROM names n JOIN pages p ON p.slug = n.slug WHERE n.name = ? AND p.type = ? ORDER BY p.updated DESC LIMIT 1"),
      one: this.db.prepare("SELECT * FROM pages WHERE slug = ?"),
      all: this.db.prepare("SELECT slug, mtime, bytes FROM pages"),
      count: this.db.prepare("SELECT count(*) AS n FROM pages"),
    };
  }

  reset() {
    this.db.exec(`
      DROP TABLE IF EXISTS meta; DROP TABLE IF EXISTS pages; DROP TABLE IF EXISTS names; DROP TABLE IF EXISTS fts;
      CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE pages(slug TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL, origin TEXT NOT NULL,
        updated TEXT NOT NULL, revision INTEGER NOT NULL, bytes INTEGER NOT NULL, mtime REAL NOT NULL);
      CREATE TABLE names(slug TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (slug, name));
      CREATE INDEX names_name ON names(name);
      CREATE VIRTUAL TABLE fts USING fts5(slug UNINDEXED, title, aliases, summary, body, timeline,
        tokenize = 'unicode61 remove_diacritics 2');
      INSERT INTO fts(fts, rank) VALUES ('secure-delete', 1);
    `);
    this.db.prepare("INSERT INTO meta(k, v) VALUES ('version', ?)").run(INDEX_VERSION);
  }

  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  remove(slug) {
    this.q.delPage.run(slug);
    this.q.delNames.run(slug);
    this.q.delFts.run(slug);
  }

  upsert(slug, page, { bytes, mtime }) {
    this.remove(slug);
    this.q.put.run(slug, page.type, page.title, page.origin, page.updatedAt, page.revision, bytes, mtime);
    for (const n of new Set([page.title, ...page.aliases].map(nameKey).filter(Boolean))) this.q.name.run(slug, n);
    this.q.fts.run(slug, page.title, page.aliases.join(" "), page.summary, page.body, page.timeline.map((e) => e.text).join("\n"));
  }

  // The text of deleted rows leaves the database file: a checkpoint moves the WAL in and empties it.
  flush() { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); }

  close() { try { this.flush(); } catch { /* closing anyway */ } this.db.close(); }
}

// --- The store ------------------------------------------------------------------------------------------------------

export class BrainStore {
  // `caps` lowers a limit in a test only; a real cell uses BRAIN_CAPS.
  constructor({ dir = BRAIN_DIR, now = () => Date.now(), caps = {}, forgetLog = null } = {}) {
    this.caps = { ...BRAIN_CAPS, ...caps };
    // fleet-auto: each forget and its Undo, so a restore from backup forgets it again (forget-log.mjs).
    this.forgetLog = forgetLog;
    this.dir = dir;
    this.pagesDir = join(dir, "pages");
    this.now = now;
    this.imports = new Map();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const folder of Object.values(FOLDERS)) mkdirSync(join(this.pagesDir, folder), { recursive: true, mode: 0o700 });
    this.cleanup();
    this.index = this.openIndex();
    this.reconcile();
  }

  // A temporary file left by a crash is removed when the store opens.
  cleanup() {
    for (const folder of Object.values(FOLDERS)) {
      const dir = join(this.pagesDir, folder);
      for (const name of readdirSync(dir)) if (name.endsWith(".tmp")) rmSync(join(dir, name), { force: true });
    }
  }

  // A damaged index is dropped and built again: the pages are the truth.
  openIndex() {
    const path = join(this.dir, "index.db");
    try {
      return new BrainIndex(path);
    } catch {
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
      return new BrainIndex(path);
    }
  }

  // The index follows the files: a page written but not indexed (a crash between the two), changed by hand, moved in
  // or removed is put right. A new or out-of-date index is filled from every page.
  reconcile() {
    const onDisk = new Map();
    for (const folder of Object.values(FOLDERS)) {
      for (const file of readdirSync(join(this.pagesDir, folder))) {
        if (!file.endsWith(".md")) continue;
        const slug = `${folder}/${file.slice(0, -3)}`;
        if (!parseSlug(slug)) continue;
        const st = statSync(join(this.pagesDir, folder, file));
        onDisk.set(slug, { mtime: st.mtimeMs, bytes: st.size });
      }
    }
    const indexed = new Map(this.index.q.all.all().map((r) => [r.slug, r]));
    this.index.transaction(() => {
      for (const slug of indexed.keys()) if (!onDisk.has(slug)) this.index.remove(slug);
      for (const [slug, st] of onDisk) {
        const row = indexed.get(slug);
        if (row && row.mtime === st.mtime && row.bytes === st.bytes) continue;
        const page = this.readPage(slug);
        if (page) this.index.upsert(slug, page, st);
      }
    });
    this.index.flush();
  }

  // Rebuild from the pages alone (a test, or an operator after a damaged index).
  rebuildIndex() {
    this.index.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(join(this.dir, `index.db${suffix}`), { force: true });
    this.index = this.openIndex();
    this.reconcile();
  }

  close() { this.index.close(); }

  // fleet-auto: every page on disk and when its file was last written (the forget log forgets only older copies).
  pageTimes() {
    const out = [];
    for (const folder of Object.values(FOLDERS)) {
      for (const file of readdirSync(join(this.pagesDir, folder))) {
        const slug = `${folder}/${file.slice(0, -3)}`;
        if (file.endsWith(".md") && parseSlug(slug)) out.push({ slug, mtime: statSync(join(this.pagesDir, folder, file)).mtimeMs });
      }
    }
    return out;
  }

  pathOf(slug) {
    const p = parseSlug(slug);
    if (!p) throw failure(404, "no such page");
    return { ...p, dir: join(this.pagesDir, p.folder), file: `${p.name}.md` };
  }

  readPage(slug) {
    const p = parseSlug(slug);
    if (!p) return null;
    const path = join(this.pagesDir, p.folder, `${p.name}.md`);
    if (!existsSync(path)) return null;
    let text;
    try { text = readFileSync(path, "utf8"); } catch { return null; }
    const page = parsePage(text, { type: p.type, fallbackTitle: p.name.replace(/-/g, " ") });
    const st = statSync(path);
    return { ...page, slug, updatedAt: page.updatedAt ?? new Date(st.mtimeMs).toISOString(), bytes: Buffer.byteLength(text, "utf8") };
  }

  writePage(slug, page) {
    const { dir, file } = this.pathOf(slug);
    const text = renderPage(page);
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > this.caps.pageBytes) throw failure(413, `a page has at most ${this.caps.pageBytes} bytes`);
    writeWhole(dir, file, text);
    const st = statSync(join(dir, file));
    this.index.transaction(() => this.index.upsert(slug, page, { mtime: st.mtimeMs, bytes: st.size }));
    return { ...page, slug, bytes };
  }

  count() { return this.index.q.count.get().n; }

  summary(row) {
    return { slug: row.slug, type: row.type, title: row.title, origin: row.origin, updatedAt: row.updated, revision: row.revision, bytes: row.bytes };
  }

  // GET /brain: the newest pages (or the best matches for q), at most 200, and how many there are.
  list({ type = null, q = null, limit = BRAIN_CAPS.listMax } = {}) {
    if (type !== null && !FOLDERS[type]) throw failure(400, "type must be person, company, note or finding");
    const max = Math.max(1, Math.min(BRAIN_CAPS.listMax, Number(limit) || BRAIN_CAPS.listMax));
    const match = q ? ftsQuery(q) : null;
    let rows, total;
    if (q && !match) { rows = []; total = 0; }
    else if (match) {
      const where = type ? "AND p.type = ?" : "";
      const args = type ? [match, type] : [match];
      rows = this.index.db.prepare(`SELECT p.* FROM fts JOIN pages p ON p.slug = fts.slug WHERE fts MATCH ? ${where} ORDER BY bm25(fts, ${WEIGHTS}) LIMIT ${max}`).all(...args);
      total = this.index.db.prepare(`SELECT count(*) AS n FROM fts JOIN pages p ON p.slug = fts.slug WHERE fts MATCH ? ${where}`).get(...args).n;
    } else {
      rows = type
        ? this.index.db.prepare(`SELECT * FROM pages WHERE type = ? ORDER BY updated DESC LIMIT ${max}`).all(type)
        : this.index.db.prepare(`SELECT * FROM pages ORDER BY updated DESC LIMIT ${max}`).all();
      total = type ? this.index.db.prepare("SELECT count(*) AS n FROM pages WHERE type = ?").get(type).n : this.count();
    }
    return { pages: rows.map((r) => this.summary(r)), total, caps: { pages: this.caps.pages, pageBytes: this.caps.pageBytes } };
  }

  // GET /brain/pages/:folder/:name
  get(slug) {
    const page = this.readPage(slug);
    if (!page) throw failure(404, "no such page");
    return page;
  }

  // searchBrain: the best pages for the words, read from the files (the truth), newest timeline entries first.
  search(query, limit = 5) {
    const match = ftsQuery(query);
    if (!match) return [];
    const rows = this.index.db.prepare(`SELECT slug FROM fts WHERE fts MATCH ? ORDER BY bm25(fts, ${WEIGHTS}) LIMIT ?`).all(match, Math.max(1, Math.min(20, limit)));
    return rows.map((r) => this.readPage(r.slug)).filter(Boolean)
      .map(hitOf);
  }

  // The pages as they are now, by name (the agent's turn reads them again; a forgotten page is missing).
  read(slugs) {
    return (Array.isArray(slugs) ? slugs.slice(0, 20) : []).map((s) => this.readPage(s)).filter(Boolean).map(hitOf);
  }

  // remember: one fact from a job, as a timeline entry on the page with that title or alias (same type), or on a new
  // page. The same text from the same source is never added twice, so a call replayed after a crash adds nothing.
  // Import (7i) passes origin "imported" (a new page's origin; an existing page keeps its own) and the line's date.
  remember({ type, title, text, source, origin = "learned", date = null } = {}) {
    if (!FOLDERS[type]) return { refused: "bad_type" };
    if (origin !== "learned" && origin !== "imported") return { refused: "bad_origin" };
    const cleanTitle = clipChars(oneLine(title), BRAIN_CAPS.titleChars + 1);
    const cleanText = oneLine(text);
    const cleanSrc = cleanSource(source);
    if (!cleanTitle) return { refused: "empty_title" };
    if (chars(cleanTitle) > BRAIN_CAPS.titleChars) return { refused: "title_too_long" };
    if (!cleanText) return { refused: "empty_text" };
    if (chars(cleanText) > BRAIN_CAPS.rememberChars) return { refused: "text_too_long" };
    if (!cleanSrc) return { refused: "no_source" };
    const at = this.now();
    // A given date must be a real calendar day (2025-13-01 is not; review f9 of import-paste), else today.
    const day = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
    const real = day !== null && !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === date;
    const entry = { date: real ? date : today(at), source: cleanSrc, text: cleanText };
    const found = this.index.q.byName.get(nameKey(cleanTitle), type)?.slug;
    if (found) {
      const page = this.readPage(found);
      if (page) {
        if (page.timeline.some((e) => e.source === entry.source && e.text === entry.text)) return { slug: found, created: false, duplicate: true };
        const next = {
          ...page,
          sources: [...new Set([entry.source, ...page.sources])].slice(0, BRAIN_CAPS.sources),
          timeline: mergeTimeline([entry], page.timeline),
          updatedAt: new Date(at).toISOString(),
          revision: page.revision + 1,
        };
        try { this.writePage(found, next); } catch (error) { if (error.statusCode === 413) return { refused: "page_full" }; throw error; }
        return { slug: found, created: false };
      }
    }
    if (this.count() >= this.caps.pages) return { refused: "brain_full" };
    const slug = this.freeSlug(FOLDERS[type], slugify(cleanTitle));
    this.writePage(slug, {
      type, title: cleanTitle, aliases: [], origin, sources: [entry.source],
      updatedAt: new Date(at).toISOString(), revision: 1, summary: cleanText, body: "", timeline: [entry],
    });
    return { slug, created: true };
  }

  freeSlug(folder, base) {
    for (let n = 1; n < 10_000; n++) {
      const name = n === 1 ? base : `${base.slice(0, 75)}-${n}`;
      const slug = `${folder}/${name}`;
      if (!this.index.q.one.get(slug) && !existsSync(join(this.pagesDir, folder, `${name}.md`))) return slug;
    }
    throw failure(507, "no free page name");
  }

  // PATCH /brain/pages/:folder/:name: the customer's edit. A new title keeps the page's name; the old title becomes
  // an alias so the agent still finds the page by it.
  edit(slug, { title, summary, body, revision } = {}) {
    const page = this.get(slug);
    if (!Number.isInteger(revision)) throw failure(400, "revision must be a number");
    if (revision !== page.revision) throw failure(409, "the page changed; reload it");
    const next = { ...page };
    if (title !== undefined) {
      if (typeof title !== "string") throw failure(400, "title must be a string");
      const t = oneLine(title);
      if (!t) throw failure(400, "title is empty");
      if (chars(t) > BRAIN_CAPS.titleChars) throw failure(413, `a title has at most ${BRAIN_CAPS.titleChars} characters`);
      if (t !== page.title) next.aliases = [...new Set([page.title, ...page.aliases])].filter((a) => a !== t).slice(0, BRAIN_CAPS.aliases);
      next.title = t;
    }
    for (const [key, value] of [["summary", summary], ["body", body]]) {
      if (value === undefined) continue;
      if (typeof value !== "string") throw failure(400, `${key} must be a string`);
      next[key] = plain(value).trim();
    }
    next.updatedAt = new Date(this.now()).toISOString();
    next.revision = page.revision + 1;
    return this.writePage(slug, next);
  }

  // DELETE /brain/pages/:folder/:name: the file and its index rows go; the WAL is emptied into the zeroed pages.
  // keepIn (lane undo, 7l): a folder the page file moves into instead of being deleted, so Undo can put it back; the
  // index rows go either way. Answers the page's slug and title.
  forget(slug, { keepIn = null, quiet = false } = {}) {
    const { dir, file } = this.pathOf(slug);
    const path = join(dir, file);
    const had = existsSync(path);
    const title = had ? (this.readPage(slug)?.title ?? slug) : null;
    // The log line first (Codex review): a stop between the two leaves the page to be forgotten at the next start.
    if (had && !quiet) this.forgetLog?.forgot("brain", slug);
    if (had && keepIn) { mkdirSync(keepIn, { recursive: true, mode: 0o700 }); renameSync(path, join(keepIn, "page.md")); fsyncPath(keepIn); fsyncPath(dir); }
    else if (had) { unlinkSync(path); fsyncPath(dir); }
    this.index.transaction(() => this.index.remove(slug));
    this.index.flush();
    // A pending import holds page text in memory and could bring a forgotten page back: it goes too; the customer
    // uploads the file again (review BR-03).
    this.imports.clear();
    if (!had) throw failure(404, "no such page");
    return { slug, title };
  }

  // Undo of a forget (7l): the page file comes back from `folder` under its slug and is indexed again. A page made
  // again under the same name since is never overwritten (409).
  restore(slug, folder) {
    const { dir, file } = this.pathOf(slug);
    const from = join(folder, "page.md");
    // Kept but never moved (a crash between the two steps): the page is still there.
    if (!existsSync(from) && existsSync(join(dir, file))) return { slug };
    if (!existsSync(from)) throw failure(409, "This page can no longer come back.");
    if (existsSync(join(dir, file))) throw failure(409, "A page with this name was made again since. Delete it first to bring this one back.");
    if (this.count() >= this.caps.pages) throw failure(409, `Your brain holds at most ${this.caps.pages} pages. Forget one first.`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    renameSync(from, join(dir, file));
    fsyncPath(dir);
    const st = statSync(join(dir, file));
    const page = this.readPage(slug);
    if (page) this.index.transaction(() => this.index.upsert(slug, page, { mtime: st.mtimeMs, bytes: st.size }));
    this.forgetLog?.undid("brain", slug);
    return { slug };
  }

  // GET /brain/export: every page as stored, in its folder (people/, companies/, notes/, findings/), plus you/ from
  // 7e Memory (what the customer told Tallis) as one page. gbrain, Obsidian or a text editor read it as it is.
  exportZip({ youItems = [] } = {}) {
    return Buffer.from(zipSync(this.exportFiles({ youItems }), { level: 6, mtime: new Date(this.now()) }));
  }

  // The export's files by path (Download everything puts them under brain/).
  exportFiles({ youItems = [] } = {}) {
    const files = {};
    for (const folder of Object.values(FOLDERS)) {
      for (const file of readdirSync(join(this.pagesDir, folder)).sort()) {
        if (!file.endsWith(".md") || !parseSlug(`${folder}/${file.slice(0, -3)}`)) continue;
        files[`${folder}/${file}`] = new Uint8Array(readFileSync(join(this.pagesDir, folder, file)));
      }
    }
    if (youItems.length) files["you/what-i-told-tallis.md"] = strToU8(renderYouPage(youItems, new Date(this.now()).toISOString()));
    return files;
  }

  // POST /brain/import: read the zip, write nothing; the customer sees what would come in. One pending at a time.
  // chat-small (bet B6): a zip from Download everything also brings its Memory back (`memory`: the cell's MemoryStore);
  // the preview then counts it (`memory`, proposed additive to BrainImportPreview).
  async importPreview(bytes, { memory = null } = {}) {
    const read = await readImportZip(bytes, this.caps);
    let memoryCount = null;
    if (read.memory !== null && memory) {
      const plan = memory.importExport(read.memory, { dryRun: true, keep: keepMemory });
      if (plan) memoryCount = plan.items + plan.learned;
      else read.skipped.push({ name: MEMORY_EXPORT_PATH, reason: "not_memory" });
    }
    const pages = [];
    const skipped = [...read.skipped];
    const seen = new Set();
    for (const f of read.files) {
      const page = parsePage(f.text, { type: f.type, fallbackTitle: f.stem.replace(/[-_]+/g, " ") });
      const slug = `${FOLDERS[f.type]}/${slugify(f.stem)}`;
      if (seen.has(slug)) { skipped.push({ name: f.name, reason: "same_name_twice" }); continue; }
      seen.add(slug);
      pages.push({ slug, page });
    }
    const counts = Object.fromEntries(PAGE_TYPES.map((t) => [t, 0]));
    let replaces = 0;
    for (const { slug, page } of pages) { counts[page.type] += 1; if (this.index.q.one.get(slug)) replaces += 1; }
    const importId = `imp_${randomUUID().replace(/-/g, "")}`;
    const expiresAt = this.now() + this.caps.importTtlMs;
    this.imports.clear();
    this.imports.set(importId, { pages, skipped, expiresAt, ...(memoryCount !== null ? { memory: read.memory } : {}) });
    return { importId, counts, replaces, ...(memoryCount !== null ? { memory: memoryCount } : {}), skipped: skipped.slice(0, 50), expiresAt: new Date(expiresAt).toISOString() };
  }

  pendingImport(importId) {
    const pending = typeof importId === "string" ? this.imports.get(importId) : undefined;
    if (!pending || pending.expiresAt <= this.now()) { if (pending) this.imports.delete(importId); throw failure(404, "no such import; upload the file again"); }
    return pending;
  }

  // POST /brain/import/:id/confirm: an imported page replaces the text of a page with the same name and keeps both
  // timelines; it is marked "imported". Caps hold: a page too big or past 5,000 pages is skipped.
  // chat-small (bet B6): the export's Memory comes back too (`memory` in the result, proposed additive).
  importConfirm(importId, { memory = null } = {}) {
    const pending = this.pendingImport(importId);
    this.imports.delete(importId);
    const fromMemory = pending.memory !== undefined && memory ? memory.importExport(pending.memory, { keep: keepMemory }) : null;
    let added = 0, updated = 0, skipped = pending.skipped.length;
    const at = new Date(this.now()).toISOString();
    for (const { slug, page } of pending.pages) {
      const old = this.readPage(slug);
      if (!old && this.count() >= this.caps.pages) { skipped += 1; continue; }
      const timeline = old ? mergeTimeline(page.timeline, old.timeline) : page.timeline;
      const next = {
        type: page.type,
        title: page.title,
        aliases: [...new Set([...page.aliases, ...(old && old.title !== page.title ? [old.title] : []), ...(old?.aliases ?? [])])].filter((a) => a !== page.title).slice(0, BRAIN_CAPS.aliases),
        origin: "imported",
        sources: [...new Set([...page.sources, ...(old?.sources ?? [])])].slice(0, BRAIN_CAPS.sources),
        updatedAt: at,
        revision: (old?.revision ?? 0) + 1,
        summary: page.summary,
        body: page.body,
        timeline,
      };
      try { this.writePage(slug, next); } catch (error) { if (error.statusCode === 413) { skipped += 1; continue; } throw error; }
      if (old) updated += 1; else added += 1;
    }
    this.index.flush();
    return { added, updated, skipped: skipped + (fromMemory?.skipped ?? 0), ...(fromMemory ? { memory: fromMemory.items + fromMemory.learned } : {}) };
  }

  importCancel(importId) {
    this.pendingImport(importId);
    this.imports.delete(importId);
  }
}

const hitOf = (p) => ({ slug: p.slug, type: p.type, title: p.title, summary: p.summary, body: p.body, timeline: p.timeline });

// Newest first, each entry once.
function mergeTimeline(a, b) {
  const seen = new Set();
  const out = [];
  for (const e of [...a, ...b]) {
    const k = `${e.date}|${e.source}|${e.text}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out.sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0));
}

const YOU_LABELS = { "profile.role": "What I do", "profile.target": "Who I want to reach", "profile.place": "Where", "profile.helpWith": "What I want help with this week" };

// 7e items as one page for the export (export only: 7e stays the store of what the customer said).
export function renderYouPage(items, at) {
  const state = items.filter((i) => i.key).map((i) => `- **${YOU_LABELS[i.key] ?? i.key}:** ${oneLine(i.text)}`);
  const notes = items.filter((i) => !i.key).map((i) => `- ${oneLine(i.text)}`);
  const lines = [
    "---", "type: note", `title: ${yamlString("What I told Tallis")}`, "aliases: []", "origin: you_said", "sources: []",
    `updated: ${yamlString(at)}`, "revision: 1", "---", "", "# What I told Tallis", "",
  ];
  if (state.length) lines.push("## State", ...state, "");
  if (notes.length) lines.push("## Notes", ...notes, "");
  lines.push("---", "", TIMELINE_HEADING, "");
  return lines.join("\n");
}

// --- Import zips ----------------------------------------------------------------------------------------------------

// The zip's central directory: each entry's name, whether it is a link (Unix mode in the external attributes), and
// where its bytes are. Only these entries are ever read (review BR-05: local headers the directory does not list are
// never looked at), so a link, a path trick or too many entries are refused before anything is unpacked.
export function zipEntries(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw failure(400, "not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw failure(400, "a damaged zip file");
    const madeBy = buf.readUInt16LE(at + 4) >> 8;
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const compressedSize = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const external = buf.readUInt32LE(at + 38);
    const localOffset = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const mode = (external >>> 16) & 0o170000;
    entries.push({ name, link: madeBy === 3 && mode === 0o120000, flags, method, compressedSize, localOffset });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// Which entries may come in: <people|companies|notes|findings>/<name>.md, nothing else. A wrapper folder, a path with
// "..", an absolute or Windows path, a link or another kind of file is skipped with its reason.
export function importTarget(entry) {
  const name = entry.name;
  if (name.endsWith("/")) return { skip: null };
  if (entry.link) return { skip: "link" };
  if (/[\u0000-\u001f\\]/.test(name) || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return { skip: "unsafe_path" };
  let parts = name.split("/");
  if (parts.some((p) => p === ".." || p === "." || p === "")) return { skip: "unsafe_path" };
  // chat-small (bet B6): Download everything's zip, as it is: its Memory, and its pages under brain/.
  if (name === MEMORY_EXPORT_PATH) return { memory: true };
  if (parts[0] === "brain" && parts.length === 3) parts = parts.slice(1);
  if (!/\.md$/i.test(name)) return { skip: "not_markdown" };
  if (parts.length !== 2) return { skip: parts[0] === "you" ? "you_pages_stay_in_memory" : "outside_folders" };
  const type = TYPE_OF_FOLDER[parts[0]];
  if (!type) return { skip: parts[0] === "you" ? "you_pages_stay_in_memory" : "outside_folders" };
  const stem = parts[1].replace(/\.md$/i, "");
  if (!stem.trim()) return { skip: "unsafe_path" };
  return { type, stem };
}

// chat-small (bet B6): where Download everything (export-all.mjs) puts Memory, and the most of it an import reads.
export const MEMORY_EXPORT_PATH = "memory/memory.json";
const MEMORY_EXPORT_BYTES = 2 * 1024 * 1024;
// The file can come from anyone, and Memory is read as the customer's own words: what the paste import drops on sight
// (secrets, and text that steers an assistant or loosens a check) stays out here too (counted skipped).
const keepMemory = (text) => !isSecret(text) && !isRule(text);

// One entry's bytes, at most `max`: its local header must match the directory; stored or deflated only. Inflation is
// bounded by zlib's maxOutputLength, so an entry that unpacks huge stops at the cap instead of filling memory (review
// BR-04). Returns the bytes, or a reason to skip it.
export function entryBytes(buf, entry, max) {
  if (entry.flags & 0x1) return { skip: "encrypted" };
  const at = entry.localOffset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) return { skip: "damaged" };
  const nameLen = buf.readUInt16LE(at + 26);
  const extraLen = buf.readUInt16LE(at + 28);
  if (buf.subarray(at + 30, at + 30 + nameLen).toString("utf8") !== entry.name) return { skip: "damaged" };
  const from = at + 30 + nameLen + extraLen;
  if (from + entry.compressedSize > buf.length) return { skip: "damaged" };
  const data = buf.subarray(from, from + entry.compressedSize);
  if (entry.method === 0) return data.length > max ? { skip: "too_big" } : { bytes: data };
  if (entry.method !== 8) return { skip: "not_markdown" };
  try {
    return { bytes: inflateRawSync(data, { maxOutputLength: max }) };
  } catch (error) {
    return { skip: error?.code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError ? "too_big" : "damaged" };
  }
}

async function readImportZip(bytes, caps = BRAIN_CAPS) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (buf.length === 0) throw failure(400, "the file is empty");
  if (buf.length > caps.importBytes) throw failure(413, "an import has at most 10 MB");
  const entries = zipEntries(buf);
  if (entries.length > caps.importFiles * 2) throw failure(413, `an import has at most ${caps.importFiles} pages`);
  const skipped = [];
  const files = [];
  const seen = new Set();
  let inflated = 0;
  const skip = (name, reason) => skipped.push({ name: oneLine(name).slice(0, 200), reason });
  let memory = null;
  for (const e of entries) {
    const t = importTarget(e);
    if (t.skip === null) continue;
    if (t.skip) { skip(e.name, t.skip); continue; }
    if (t.memory) {
      // Codex review: one memory.json, read once, its bytes counted with the pages' (a zip of copies is no bomb).
      if (seen.has(e.name)) { skip(e.name, "same_name_twice"); continue; }
      seen.add(e.name);
      const got = entryBytes(buf, e, MEMORY_EXPORT_BYTES);
      if (got.skip) { skip(e.name, got.skip); continue; }
      inflated += got.bytes.length;
      if (inflated > caps.importInflatedBytes) throw failure(413, "an import unpacks to at most 50 MB");
      try { memory = JSON.parse(Buffer.from(got.bytes).toString("utf8")); } catch { skip(e.name, "not_memory"); }
      continue;
    }
    if (seen.has(e.name)) { skip(e.name, "same_name_twice"); continue; }
    seen.add(e.name);
    if (files.length >= caps.importFiles) { skip(e.name, "too_many"); continue; }
    const got = entryBytes(buf, e, caps.pageBytes);
    if (got.skip) { skip(e.name, got.skip); continue; }
    inflated += got.bytes.length;
    if (inflated > caps.importInflatedBytes) throw failure(413, "an import unpacks to at most 50 MB");
    const text = Buffer.from(got.bytes).toString("utf8");
    if (text.includes("\u0000")) { skip(e.name, "not_markdown"); continue; }
    files.push({ name: e.name, ...t, text });
  }
  return { files, skipped, memory };
}

// --- The agent's access ---------------------------------------------------------------------------------------------

// What the runner gets (packages/agent BrainAccess): search and remember over the store, and the cell's count of each
// run's changes for its brain_changed event (counts only, never titles or text). A failing store finds nothing.
// lane memory-trust: a fact read from a web page more than `pageFactDays` days ago is left out of what the agent sees
// (freshBrainHits), so an old "no such button" cannot stop a job; the customer's own page keeps it.
export function cellBrainAccess(store, { pageFactDays = PAGE_FACT_DAYS } = {}) {
  const changes = new Map();
  const days = pageFactDaysOf(pageFactDays);
  return {
    access: {
      // The store's best 20, then the fresh 5: expired pages never crowd a fresh one out (Codex MT-2).
      search: (query) => freshBrainHits(store.search(query, 20), store.now(), days).slice(0, 5),
      read: (slugs) => freshBrainHits(store.read(slugs), store.now(), days),
      remember: ({ runId, type, title, text, source }) => {
        const result = store.remember({ type, title, text, source });
        if (!result.refused && !result.duplicate && typeof runId === "string") {
          const c = changes.get(runId) ?? { added: 0, updated: 0 };
          if (result.created) c.added += 1; else c.updated += 1;
          changes.set(runId, c);
        }
        return result;
      },
    },
    // The run's counts, once: null when it changed nothing.
    take(runId) {
      const c = changes.get(runId);
      changes.delete(runId);
      return c ?? null;
    },
  };
}

// --- The customer's routes (contract 7g) ----------------------------------------------------------------------------

export const isBrainRoute = (pathname) => pathname === "/brain" || pathname.startsWith("/brain/");

function send(response, status, body) {
  body = localizeBody(response, body);
  const text = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
  response.end(text);
}

// The zip's bytes, at most 10 MB (a longer body is refused while it comes, and the connection closes).
async function readZip(request, maxBytes) {
  const declared = request.headers["content-length"];
  if (declared !== undefined && Number(declared) > maxBytes) throw failure(413, "an import has at most 10 MB");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw failure(413, "an import has at most 10 MB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// The customer's routes (the agent's credential was refused before this). `memory` (7e) gives the you/ page of
// the export; `eventLog` gets brain_changed (counts only) after an import.
export async function brainRoute(request, response, url, { brain, memory = null, eventLog = null, readJson, del = null }) {
  if (brain === null) { send(response, 503, { error: "the brain is not set up in this cell" }); return; }
  const method = request.method;
  const path = url.pathname;
  if (path === "/brain" && method === "GET") {
    const type = url.searchParams.get("type") || null;
    const q = (url.searchParams.get("q") ?? "").slice(0, 200) || null;
    send(response, 200, brain.list({ type, q }));
    return;
  }
  if (path === "/brain/export" && method === "GET") {
    let youItems = [];
    try { youItems = memory?.list() ?? []; } catch { youItems = []; }
    const zip = brain.exportZip({ youItems });
    const day = new Date(brain.now()).toISOString().slice(0, 10);
    response.writeHead(200, {
      "content-type": "application/zip", "content-length": zip.length, "cache-control": "no-store",
      "content-disposition": `attachment; filename="tallis-brain-${day}.zip"`, "x-content-type-options": "nosniff",
    });
    response.end(zip);
    return;
  }
  if (path === "/brain/import" && method === "POST") {
    try {
      send(response, 200, await brain.importPreview(await readZip(request, brain.caps.importBytes), { memory }));
    } catch (error) {
      if (error.statusCode === 413) response.setHeader("connection", "close");
      throw error;
    }
    return;
  }
  const imp = path.match(/^\/brain\/import\/(imp_[a-f0-9]{32})(\/confirm)?$/);
  if (imp && method === "POST" && imp[2]) {
    const result = brain.importConfirm(imp[1], { memory });
    if (result.added || result.updated) {
      try { eventLog?.append({ type: "brain_changed", runId: null, added: result.added, updated: result.updated }); } catch { /* the import stands */ }
    }
    send(response, 200, result);
    return;
  }
  if (imp && method === "DELETE" && !imp[2]) { brain.importCancel(imp[1]); response.writeHead(204).end(); return; }
  const page = path.match(/^\/brain\/pages\/([a-z]+)\/([a-z0-9][a-z0-9-]{0,79})$/);
  const slug = page ? `${page[1]}/${page[2]}` : null;
  if (!slug || !parseSlug(slug)) { send(response, 404, { error: "not found" }); return; }
  if (method === "GET") { send(response, 200, brain.get(slug)); return; }
  if (method === "PATCH") {
    const body = await readJson(request, 64 * 1024);
    send(response, 200, brain.edit(slug, { title: body?.title, summary: body?.summary, body: body?.body, revision: body?.revision }));
    return;
  }
  if (method === "DELETE") {
    // lane undo (7l): 200 with { deleted } when the cell keeps an Undo; 204 as before when it does not.
    if (del?.brainPage) { send(response, 200, { deleted: del.brainPage(slug) }); return; }
    brain.forget(slug); response.writeHead(204).end(); return;
  }
  send(response, 405, { error: "method not allowed" });
}
