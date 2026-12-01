// Old chats from other assistants (contract 7j, lane import-elsewhere slice B): the customer uploads a chat export
// (ChatGPT, Claude, Grok or Perplexity) and Tallis can search it. DATA_LAYOUT.importedChats (/data/imported-chats):
//   archive.db   SQLite (node:sqlite, WAL, secure_delete, FTS5 secure-delete): imports, chats, messages and the
//                full-text index over messages. Read-only once confirmed; not in the nightly backups (the customer
//                keeps their own file); a move carries it.
//   tmp/         the upload while it is read; deleted once read, whatever the outcome, and at every start.
// Life of an import: POST streams the file to tmp/ and answers at once (reading); the cell reads it chat by chat into
// the archive as pending rows, never searchable; the customer sees the counts (ready) and confirms (done) or cancels.
// Cancel, expiry (30 minutes), a failure and Delete all remove the rows with the same code; a restart drops any import
// that was not confirmed. Chat text never goes into an event, a job, a receipt, the broker or Jev; the agent sees it
// only through searchOldChats, as quoted data.
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, readdirSync, rmSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

import { chatElements } from "./json-stream.mjs";
import { CHAT_FILE, readChat } from "./old-chats-formats.mjs";
import { entryStream, extractEntry, safeEntryName, zipFileEntries } from "./zip-file.mjs";
import { localizeBody } from "./i18n.mjs";

export const OLD_CHATS_DIR = "/data/imported-chats";
export const OLD_CHATS_CAPS = Object.freeze({
  uploadBytes: 500 * 1024 * 1024,
  fileBytes: 2 * 1024 * 1024 * 1024,     // a file inside the zip, unpacked
  innerZipBytes: 600 * 1024 * 1024,      // a zip inside the zip, written to tmp/
  importInflatedBytes: 4 * 1024 * 1024 * 1024, // every chat file of one import together, unpacked (review f3)
  chatFiles: 500,                        // chat files in one export (ChatGPT splits a big one into numbered files)
  batchBytes: 8 * 1024 * 1024,           // a batch of chats is written once it holds this much text (review f2)
  chats: 20_000,
  archiveBytes: 2 * 1024 * 1024 * 1024,
  messageChars: 20_000,
  titleChars: 200,
  readyTtlMs: 30 * 60_000,
  excerptChars: 600,
  batch: 200,
});
const VERSION = "1";

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}
const id = (prefix) => `${prefix}_${randomBytes(12).toString("hex")}`;
const day = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null);
const chars = (t) => Array.from(t).length;
const clip = (t, max) => (t.length <= max || chars(t) <= max ? t : `${Array.from(t).slice(0, max - 1).join("")}…`);
// Control characters go; line breaks and tabs stay.
const plain = (t) => String(t ?? "").normalize("NFC").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");

// What the customer reads when an import fails: plain words, never text from the file.
const ERRORS = {
  not_zip: "This is not a zip or JSON file. Upload the export file the other assistant sent you.",
  unknown_shape: "Tallis can't read this file yet. Upload the ChatGPT, Claude, Grok or Perplexity export as it came.",
  no_chats: "There are no chats in this file. Upload the file with your conversations in it.",
  damaged: "This file is damaged. Download the export again and upload it.",
  too_big: "This file is too large. Exports up to 500 MB can be added.",
  zip64: "This file is too large. Exports up to 500 MB can be added.",
  too_many: "This file has too many parts to read.",
  full: "Your old chats are full. Delete an import to make room.",
};
const plainError = (error) => ERRORS[error?.code] ?? "Something went wrong while reading this file. Try again.";

export class OldChatsArchive {
  constructor({ dir = OLD_CHATS_DIR, now = () => Date.now(), caps = {} } = {}) {
    this.dir = dir;
    this.tmp = join(dir, "tmp");
    this.now = now;
    this.caps = { ...OLD_CHATS_CAPS, ...caps };
    mkdirSync(this.tmp, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(this.tmp)) rmSync(join(this.tmp, name), { force: true, recursive: true });
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    this.dbPath = join(dir, "archive.db");
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;");
    this.schema();
    // lane undo (7l): a deleted chat keeps its rows, marked, for 24 h; every read leaves it out.
    if (!this.db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "deleted")) this.db.exec("ALTER TABLE chats ADD COLUMN deleted INTEGER");
    this.reading = new Map();   // importId -> { cancelled }
    this.timers = new Map();
    // An import that was not confirmed before a restart is dropped: its upload is gone and nobody saw its counts.
    for (const row of this.db.prepare("SELECT id FROM imports WHERE state IN ('reading', 'ready')").all()) this.dropRows(row.id);
    this.flush();
  }

  schema() {
    const meta = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").get();
    if (meta && this.db.prepare("SELECT v FROM meta WHERE k='version'").get()?.v === VERSION) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS imports(id TEXT PRIMARY KEY, state TEXT NOT NULL, service TEXT, chats INTEGER NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0, from_ms INTEGER, to_ms INTEGER, attachments INTEGER NOT NULL DEFAULT 0,
        unreadable INTEGER NOT NULL DEFAULT 0, over_cap INTEGER NOT NULL DEFAULT 0, error TEXT, created INTEGER NOT NULL, expires INTEGER,
        msg_lo INTEGER, msg_hi INTEGER);
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, import_id TEXT NOT NULL REFERENCES imports(id), service TEXT NOT NULL,
        source_id TEXT, title TEXT NOT NULL, started INTEGER, messages INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS chats_import ON chats(import_id);
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id), seq INTEGER NOT NULL,
        role TEXT NOT NULL, at INTEGER, text TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, seq);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id',
        tokenize = 'unicode61 remove_diacritics 2');
      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
      INSERT INTO messages_fts(messages_fts, rank) VALUES ('secure-delete', 1);
      INSERT OR REPLACE INTO meta(k, v) VALUES ('version', '${VERSION}');
    `);
  }

  // A read still going stops at its next chunk and touches the database no more (the cell is stopping).
  close() {
    this.closed = true;
    for (const job of this.reading.values()) job.cancelled = true;
    for (const t of this.timers.values()) clearTimeout(t);
    try { this.flush(); } catch { /* closing anyway */ }
    this.db.close();
  }
  // The text of deleted rows leaves the database file: a checkpoint moves the WAL in and empties it.
  flush() { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); }

  view(row) {
    return {
      importId: row.id, state: row.state, service: row.service ?? null, chats: row.chats, messages: row.messages,
      from: day(row.from_ms), to: day(row.to_ms),
      skipped: { attachments: row.attachments, unreadable: row.unreadable, overCap: row.over_cap },
      error: row.error ?? null, createdAt: new Date(row.created).toISOString(),
      expiresAt: row.state === "ready" && row.expires ? new Date(row.expires).toISOString() : null,
    };
  }
  row(importId) { return typeof importId === "string" ? this.db.prepare("SELECT * FROM imports WHERE id = ?").get(importId) : undefined; }
  list() { return this.db.prepare("SELECT * FROM imports ORDER BY created DESC").all().map((r) => this.view(r)); }
  get(importId) { const r = this.row(importId); if (!r) throw failure(404, "no such import"); return this.view(r); }

  // POST /chat/imports: the body to tmp/ (at most 500 MB), then the reading starts in the background.
  async upload(request) {
    // The check and the reading row are one synchronous step, so two uploads at once cannot both pass (review f5).
    if (this.db.prepare("SELECT id FROM imports WHERE state = 'reading'").get()) throw failure(409, "an import is being read; wait for it or cancel it");
    const importId = id("oimp");
    this.db.prepare("INSERT INTO imports(id, state, created) VALUES (?, 'reading', ?)").run(importId, this.now());
    const job = { cancelled: false };
    this.reading.set(importId, job);
    try {
      // One import waits for a confirm at a time: a new upload replaces it.
      for (const r of this.db.prepare("SELECT id FROM imports WHERE state = 'ready'").all()) await this.remove(r.id);
    } catch (error) { this.reading.delete(importId); this.dropRows(importId); throw error; }
    const path = join(this.tmp, `${importId}.upload`);
    let bytes = 0;
    const max = this.caps.uploadBytes;
    const counter = new Transform({ transform(chunk, _e, done) { bytes += chunk.length; if (bytes > max) done(failure(413, "an export has at most 500 MB")); else done(null, chunk); } });
    const refuse = async (error) => { await rm(path, { force: true }); this.reading.delete(importId); this.dropRows(importId); throw error; };
    try {
      await pipeline(request, counter, createWriteStream(path, { mode: 0o600 }));
    } catch (error) {
      await refuse(error.statusCode ? error : failure(400, "the upload did not finish"));
    }
    if (bytes === 0) await refuse(failure(400, "the file is empty"));
    if (job.cancelled) await refuse(failure(409, "cancelled"));
    job.done = this.read(importId, path, job).catch((error) => { if (!this.closed) process.stderr.write(`old chats: a read failed (${error?.code ?? "error"})\n`); })
      .finally(() => this.reading.delete(importId));
    return this.get(importId);
  }

  // The reading: a zip (its chat files, or a zip inside it one level down) or one JSON file.
  async read(importId, path, job) {
    // Room in the archive, counted once: chats already kept (other imports) against the 20,000 cap.
    const room = this.caps.chats - this.db.prepare("SELECT count(*) AS n FROM chats WHERE import_id <> ?").get(importId).n;
    const stats = { service: null, chats: 0, messages: 0, from: null, to: null, attachments: 0, unreadable: 0, overCap: 0, room };
    const made = [path];
    // The upload (and any zip found inside it) is deleted before the import shows ready or failed.
    const clean = async () => { for (const p of made) await rm(p, { force: true }); };
    try {
      const sources = await this.chatFiles(path, made, { left: this.caps.importInflatedBytes });
      for (const open of sources) {
        await this.readFile(importId, await open(), stats, job);
        if (job.cancelled) break;
      }
      if (job.cancelled) return;
      if (!stats.chats) throw Object.assign(new Error("no chats"), { code: stats.unreadable ? "unknown_shape" : "no_chats" });
      await clean();
      // The message ids this import holds (one reader at a time, so they are one range): search leaves them out until
      // the customer adds them, so pending text never fills the search's shortlist (review f10).
      const range = this.db.prepare("SELECT min(m.id) AS lo, max(m.id) AS hi FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.import_id = ?").get(importId);
      this.db.prepare("UPDATE imports SET msg_lo = ?, msg_hi = ? WHERE id = ?").run(range.lo ?? null, range.hi ?? null, importId);
      const expires = this.now() + this.caps.readyTtlMs;
      this.db.prepare("UPDATE imports SET state = 'ready', service = ?, chats = ?, messages = ?, from_ms = ?, to_ms = ?, attachments = ?, unreadable = ?, over_cap = ?, expires = ? WHERE id = ?")
        .run(stats.service, stats.chats, stats.messages, stats.from, stats.to, stats.attachments, stats.unreadable, stats.overCap, expires, importId);
      const timer = setTimeout(() => { this.timers.delete(importId); void this.remove(importId).catch(() => {}); }, this.caps.readyTtlMs);
      timer.unref?.();
      this.timers.set(importId, timer);
    } catch (error) {
      await clean();
      if (this.closed) return;
      await this.dropRowsSoon(importId);
      if (!job.cancelled && this.row(importId)) {
        this.db.prepare("UPDATE imports SET state = 'failed', chats = 0, messages = 0, error = ? WHERE id = ?").run(plainError(error), importId);
      }
    } finally {
      await clean();
      if (!this.closed) {
        if (job.cancelled) await this.dropRowsSoon(importId, { andImport: true });
        this.flush();
      }
    }
  }

  // The files that hold chats, as functions that open each one as a byte stream.
  async chatFiles(path, made, budget) {
    const head = Buffer.alloc(4);
    const fh = await open(path, "r");
    try { await fh.read(head, 0, 4, 0); } finally { await fh.close(); }
    if (head.readUInt32LE(0) !== 0x04034b50) {
      const { createReadStream } = await import("node:fs");
      return [async () => createReadStream(path)];
    }
    const entries = (await zipFileEntries(path)).filter((e) => !e.name.endsWith("/") && safeEntryName(e.name) && !e.link);
    const chatEntries = entries.filter((e) => CHAT_FILE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    if (chatEntries.length > this.caps.chatFiles) throw Object.assign(new Error("too many chat files"), { code: "too_many" });
    if (chatEntries.length) return chatEntries.map((e) => () => entryStream(path, e, this.caps.fileBytes, budget));
    // ChatGPT's privacy portal: the export zip inside a zip. One level only.
    const inner = entries.filter((e) => /\.zip$/i.test(e.name));
    if (inner.length === 1 && !made.some((p) => p.endsWith(".inner"))) {
      const target = join(this.tmp, `${randomBytes(8).toString("hex")}.inner`);
      made.push(target);
      await extractEntry(path, inner[0], target, this.caps.innerZipBytes);
      return this.chatFiles(target, made, budget);
    }
    throw Object.assign(new Error("no chat file"), { code: "unknown_shape" });
  }

  async readFile(importId, stream, stats, job) {
    const insertChat = this.db.prepare("INSERT INTO chats(id, import_id, service, source_id, title, started, messages) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const insertMessage = this.db.prepare("INSERT INTO messages(chat_id, seq, role, at, text) VALUES (?, ?, ?, ?, ?)");
    let batch = [];
    let batchBytes = 0;
    const write = () => {
      if (!batch.length) return;
      this.db.exec("BEGIN IMMEDIATE");
      try {
        for (const { service, chat } of batch) {
          const chatId = id("och");
          const title = clip(plain(chat.title).replace(/\s+/g, " ").trim(), this.caps.titleChars) || "Untitled chat";
          insertChat.run(chatId, importId, service, chat.sourceId ? clip(chat.sourceId, 100) : null, title, chat.at ?? chat.messages[0]?.at ?? null, chat.messages.length);
          chat.messages.forEach((m, n) => insertMessage.run(chatId, n, m.role, m.at ?? null, m.text));
        }
        this.db.exec("COMMIT");
      } catch (error) { this.db.exec("ROLLBACK"); throw error; }
      batch = []; batchBytes = 0;
      // Checked after each write, so the last batch cannot pass the cap either (review f11).
      if (this.usedBytes() > this.caps.archiveBytes) throw Object.assign(new Error("full"), { code: "full" });
    };
    try {
    for await (const element of chatElements(stream)) {
      if (job.cancelled) { stream.destroy?.(); return; }
      if (element.skipped) { stats.unreadable += 1; continue; }
      let parsed;
      try { parsed = readChat(JSON.parse(element.text)); } catch { parsed = null; }
      if (!parsed) { stats.unreadable += 1; continue; }
      const { service, chat } = parsed;
      stats.attachments += chat.attachments;
      chat.messages = chat.messages.map((m) => {
        const text = plain(m.text);
        if (chars(text) > this.caps.messageChars) stats.overCap += 1;
        return { ...m, text: clip(text, this.caps.messageChars) };
      }).filter((m) => m.text.trim());
      if (!chat.messages.length) { stats.unreadable += 1; continue; }
      if (stats.chats >= stats.room) { stats.overCap += 1; continue; }
      stats.service ??= service;
      stats.chats += 1;
      stats.messages += chat.messages.length;
      for (const m of chat.messages) {
        if (m.at === null) continue;
        stats.from = stats.from === null ? m.at : Math.min(stats.from, m.at);
        stats.to = stats.to === null ? m.at : Math.max(stats.to, m.at);
      }
      batch.push(parsed);
      batchBytes += chat.messages.reduce((n, m) => n + m.text.length, 0);
      if (batch.length >= this.caps.batch || batchBytes >= this.caps.batchBytes) { write(); await new Promise((resolve) => setImmediate(resolve)); }
    }
    write();
    } finally {
      stream.destroy?.();   // a reader stopped early closes its file (review f6)
    }
  }

  // What the archive's rows take, not the file's size: pages freed by a delete count as free (review f12).
  usedBytes() {
    const pages = this.db.prepare("PRAGMA page_count").get().page_count;
    const free = this.db.prepare("PRAGMA freelist_count").get().freelist_count;
    const size = this.db.prepare("PRAGMA page_size").get().page_size;
    return (pages - free) * size;
  }

  // POST /chat/imports/:id/confirm: the chats become searchable.
  confirm(importId) {
    const row = this.row(importId);
    if (!row) throw failure(404, "no such import");
    if (row.state !== "ready") throw failure(409, row.state === "done" ? "this import is already added" : "this import is not ready to add");
    if (row.expires && row.expires <= this.now()) throw failure(404, "this import expired; upload the file again");
    this.db.prepare("UPDATE imports SET state = 'done', expires = NULL WHERE id = ?").run(importId);
    clearTimeout(this.timers.get(importId)); this.timers.delete(importId);
    return this.get(importId);
  }

  // DELETE /chat/imports/:id: a reading import stops; any import's chats go, and the import with them.
  async remove(importId) {
    const row = this.row(importId);
    if (!row) throw failure(404, "no such import");
    clearTimeout(this.timers.get(importId)); this.timers.delete(importId);
    const job = this.reading.get(importId);
    if (job) { job.cancelled = true; await job.done; return; }
    await this.dropRowsSoon(importId, { andImport: true });
    this.flush();
  }

  // Rows go in chunks, so a big import never holds the cell for long; the index entries go with them (trigger).
  async dropRowsSoon(importId, { andImport = false } = {}) {
    const chunk = this.db.prepare("SELECT id FROM chats WHERE import_id = ? LIMIT 200");
    for (;;) {
      const ids = chunk.all(importId).map((r) => r.id);
      if (!ids.length) break;
      for (const c of ids) await this.dropMessagesSoon(c);
      this.dropChats(ids);
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (andImport) this.db.prepare("DELETE FROM imports WHERE id = ?").run(importId);
  }
  dropRows(importId) {
    const ids = this.db.prepare("SELECT id FROM chats WHERE import_id = ?").all(importId).map((r) => r.id);
    if (ids.length) this.dropChats(ids);
    this.db.prepare("DELETE FROM imports WHERE id = ?").run(importId);
  }
  dropChats(ids) {
    const delMessages = this.db.prepare("DELETE FROM messages WHERE chat_id = ?");
    const delChat = this.db.prepare("DELETE FROM chats WHERE id = ?");
    this.db.exec("BEGIN IMMEDIATE");
    try { for (const c of ids) { delMessages.run(c); delChat.run(c); } this.db.exec("COMMIT"); } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  // One chat's messages in chunks of 2,000, with a pause between, so a huge chat never holds the cell (review f13).
  async dropMessagesSoon(chatId) {
    const chunk = this.db.prepare("DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE chat_id = ? LIMIT 2000)");
    while (chunk.run(chatId).changes > 0) await new Promise((resolve) => setImmediate(resolve));
  }

  // DELETE /chat/old/:chatId. keep (lane undo, 7l): the chat is only marked deleted (hidden from every read at once) and
  // purgeChat drops its rows later; without it the rows go now. Answers the chat's id and title.
  async deleteChat(chatId, { keep = false } = {}) {
    const chat = typeof chatId === "string" ? this.db.prepare("SELECT c.id, c.import_id, c.title FROM chats c JOIN imports i ON i.id = c.import_id WHERE c.id = ? AND i.state = 'done' AND c.deleted IS NULL").get(chatId) : undefined;
    if (!chat) throw failure(404, "no such chat");
    if (keep) this.db.prepare("UPDATE chats SET deleted = ? WHERE id = ?").run(this.now(), chat.id);
    else { await this.dropMessagesSoon(chat.id); this.dropChats([chat.id]); }
    this.recount(chat.import_id);
    if (!keep) this.flush();
    return { chatId: chat.id, title: chat.title };
  }
  // A chat the customer can see and delete, or 404 (lane undo names it before anything changes).
  liveChat(chatId) {
    const chat = typeof chatId === "string" ? this.db.prepare("SELECT c.id, c.title FROM chats c JOIN imports i ON i.id = c.import_id WHERE c.id = ? AND i.state = 'done' AND c.deleted IS NULL").get(chatId) : undefined;
    if (!chat) throw failure(404, "no such chat");
    return { chatId: chat.id, title: chat.title };
  }
  recount(importId) {
    const left = this.db.prepare("SELECT count(*) AS n, coalesce(sum(messages), 0) AS m FROM chats WHERE import_id = ? AND deleted IS NULL").get(importId);
    this.db.prepare("UPDATE imports SET chats = ?, messages = ? WHERE id = ?").run(left.n, left.m, importId);
  }
  // Undo (7l): a marked chat whose import is still there comes back as it was (one never marked is back already).
  restoreChat(chatId) {
    const chat = typeof chatId === "string" ? this.db.prepare("SELECT id, import_id, deleted FROM chats WHERE id = ?").get(chatId) : undefined;
    if (!chat) throw failure(409, "This chat can no longer come back: its import was deleted.");
    if (chat.deleted === null) return;
    this.db.prepare("UPDATE chats SET deleted = NULL WHERE id = ?").run(chat.id);
    this.recount(chat.import_id);
  }
  // The purge (7l): a chat still marked loses its rows and their index entries; no text stays in the files.
  async purgeChat(chatId) {
    const chat = typeof chatId === "string" ? this.db.prepare("SELECT id, import_id FROM chats WHERE id = ? AND deleted IS NOT NULL").get(chatId) : undefined;
    if (!chat) return;
    await this.dropMessagesSoon(chat.id);
    this.dropChats([chat.id]);
    this.recount(chat.import_id);
    this.flush();
  }

  // The best chats for the words: confirmed imports only, one hit per chat, its best message.
  matches(query, limit) {
    const match = ftsQuery(query);
    if (!match) return [];
    const pending = this.db.prepare("SELECT msg_lo, msg_hi FROM imports WHERE state <> 'done' AND msg_lo IS NOT NULL").all();
    const outside = pending.map(() => " AND rowid NOT BETWEEN ? AND ?").join("");
    const ranges = pending.flatMap((r) => [r.msg_lo, r.msg_hi]);
    // bm25 and snippet live only in the full-text query; the best 400 messages are ranked there, then one per chat.
    return this.db.prepare(`
      WITH hits AS (SELECT rowid AS mid, bm25(messages_fts) AS score, snippet(messages_fts, 0, '', '', '…', 40) AS snip
        FROM messages_fts WHERE messages_fts MATCH ?${outside} ORDER BY score LIMIT 400)
      SELECT c.id AS chatId, c.import_id AS importId, c.service, c.title, c.started, m.id AS messageId, m.seq, h.snip, min(h.score) AS score
      FROM hits h JOIN messages m ON m.id = h.mid JOIN chats c ON c.id = m.chat_id JOIN imports i ON i.id = c.import_id
      WHERE i.state = 'done' AND c.deleted IS NULL
      GROUP BY c.id ORDER BY score LIMIT ?`).all(match, ...ranges, Math.max(1, Math.min(20, limit)));
  }

  // GET /chat/old?q=: the customer's own search, at most 20 chats.
  search(query) {
    return this.matches(query, 20).map((h) => ({
      chatId: h.chatId, importId: h.importId, service: h.service, title: h.title, date: day(h.started),
      excerpt: clip(plain(h.snip).replace(/\s+/g, " ").trim(), this.caps.excerptChars),
    }));
  }

  // searchOldChats: the matching message with its pair (a question with the answer after it, an answer with the
  // question before it), read again by id each turn, so a deleted chat is gone from the next turn.
  agentSearch(query, limit = 5) {
    return this.matches(query, limit).map((h) => ({ chatId: h.chatId, messageId: h.messageId }));
  }
  agentRead(refs) {
    const one = this.db.prepare(`SELECT c.id AS chatId, c.service, c.title, c.started, m.seq, m.role, m.at, m.text FROM messages m
      JOIN chats c ON c.id = m.chat_id JOIN imports i ON i.id = c.import_id WHERE m.id = ? AND c.id = ? AND i.state = 'done' AND c.deleted IS NULL`);
    const before = this.db.prepare("SELECT role, at, text FROM messages WHERE chat_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1");
    const after = this.db.prepare("SELECT role, at, text FROM messages WHERE chat_id = ? AND seq > ? ORDER BY seq LIMIT 1");
    return (Array.isArray(refs) ? refs.slice(0, 20) : []).flatMap((r) => {
      const hit = one.get(r?.messageId, r?.chatId);
      if (!hit) return [];
      const self = { role: hit.role, date: day(hit.at), text: hit.text };
      const pair = hit.role === "user" ? after.get(hit.chatId, hit.seq) : before.get(hit.chatId, hit.seq);
      const other = pair ? { role: pair.role, date: day(pair.at), text: pair.text } : null;
      const messages = !other ? [self] : hit.role === "user" ? [self, other] : [other, self];
      return [{ chatId: hit.chatId, service: hit.service, title: hit.title, date: day(hit.started), messages }];
    });
  }
}

// Keywords as an FTS5 query: each word quoted, any of them may match (as brain.mjs ftsQuery).
export function ftsQuery(text) {
  const words = String(text ?? "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = [...new Set(words)].filter((w) => w.length > 1).slice(0, 12);
  return kept.length ? kept.map((w) => `"${w}"`).join(" OR ") : null;
}

// --- Routes (the cell server and the chat's mock use the same code) ----------------------------------------------------

export const isOldChatsRoute = (path) => path === "/chat/imports" || path.startsWith("/chat/imports/") || path === "/chat/old" || path.startsWith("/chat/old/");

function send(response, status, body) {
  body = localizeBody(response, body);
  const text = body === null ? "" : JSON.stringify(body);
  response.writeHead(status, { ...(body === null ? {} : { "content-type": "application/json; charset=utf-8" }), "cache-control": "no-store" });
  response.end(text);
}

// The caller has already checked the customer's session (the agent's credential is refused before this).
export async function oldChatsRoute(request, response, url, { archive, del = null }) {
  if (!archive) { send(response, 503, { error: "old chats are not set up in this cell" }); return; }
  const method = request.method;
  const path = url.pathname;
  if (path === "/chat/imports" && method === "POST") { send(response, 202, await archive.upload(request)); return; }
  if (path === "/chat/imports" && method === "GET") { send(response, 200, archive.list()); return; }
  if (path === "/chat/old" && method === "GET") { send(response, 200, archive.search(url.searchParams.get("q") ?? "")); return; }
  const confirm = path.match(/^\/chat\/imports\/(oimp_[a-f0-9]{24})\/confirm$/);
  if (confirm && method === "POST") { send(response, 200, archive.confirm(confirm[1])); return; }
  const one = path.match(/^\/chat\/imports\/(oimp_[a-f0-9]{24})$/);
  if (one && method === "GET") { send(response, 200, archive.get(one[1])); return; }
  if (one && method === "DELETE") { await archive.remove(one[1]); send(response, 204, null); return; }
  const chat = path.match(/^\/chat\/old\/(och_[a-f0-9]{24})$/);
  if (chat && method === "DELETE") {
    // lane undo (7l): 200 with { deleted } when the cell keeps an Undo; 204 as before when it does not.
    if (del?.oldChat) { send(response, 200, { deleted: await del.oldChat(chat[1]) }); return; }
    await archive.deleteChat(chat[1]); send(response, 204, null); return;
  }
  send(response, 404, { error: "not found" });
}
