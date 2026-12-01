// The customer's feedback notes (beta-kit): written by the chat's feedback button (POST /feedback, a
// customer route), kept in the tenant's own data next to the chat (backed up with it), and read back
// only by the operator's scripts/tester.sh feedback <tenant>. No external service.
// The file is opened without following a link, must be a regular file, and is kept at mode 600
// (review f10).
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, mkdirSync, openSync, readSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

export const FEEDBACK_PATH = "/data/conversations/feedback.jsonl";
export const MAX_NOTE_CHARS = 4000;
export const MAX_NOTES = 1000;

function openNotes(path, flags) {
  const fd = openSync(path, flags | constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("the feedback file is not a regular file");
    if ((stat.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    return { fd, size: stat.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function readAll(fd, size) {
  const buffer = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const read = readSync(fd, buffer, offset, size - offset, offset);
    if (read <= 0) break;
    offset += read;
  }
  return buffer.subarray(0, offset);
}

function parse(buffer) {
  return buffer.toString("utf8").split("\n").filter((line) => line.trim() !== "").flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }   // a torn line is skipped
  });
}

export class FeedbackNotes {
  constructor({ path = FEEDBACK_PATH, now = () => Date.now() } = {}) {
    this.path = path;
    this.now = now;
  }

  list() {
    let opened;
    try { opened = openNotes(this.path, constants.O_RDONLY); } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    try { return parse(readAll(opened.fd, opened.size)); } finally { closeSync(opened.fd); }
  }

  // Returns the stored note, or throws an error with a statusCode the server passes on.
  add({ text, customerId }) {
    const clean = typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "";
    if (clean === "") throw Object.assign(new Error("write a note first"), { statusCode: 400 });
    if (clean.length > MAX_NOTE_CHARS) {
      throw Object.assign(new Error(`a note has at most ${MAX_NOTE_CHARS} characters`), { statusCode: 400 });
    }
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const { fd, size } = openNotes(this.path, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT);
    try {
      const existing = readAll(fd, size);
      if (parse(existing).length >= MAX_NOTES) throw Object.assign(new Error("too many notes"), { statusCode: 429 });
      const note = { id: randomUUID(), at: new Date(this.now()).toISOString(), customerId: String(customerId ?? ""), text: clean };
      const torn = existing.length > 0 && existing.at(-1) !== 0x0a;
      writeSync(fd, `${torn ? "\n" : ""}${JSON.stringify(note)}\n`);
      fsyncSync(fd);
      return note;
    } finally {
      closeSync(fd);
    }
  }
}

// Message the founder: each note also goes to the founder's inbox (apps/founder-inbox, a small function that
// emails one fixed address only). The cell posts it with this tenant's pass (the founder_inbox_pass secret, an
// HMAC the operator derives per tenant, so a note can never claim another tenant). A 5xx, a 429 or a network error
// is tried again after a wait that doubles from retryMs up to maxBackoffMs; a refusal that will not change (400,
// 401, 403, 404, 413, 422) and a note older than maxAgeMs are never sent again (review SEC-003): the note stays in
// the cell (scripts/tester.sh feedback), marked undeliverable. What arrived and what was given up are kept next to
// the notes (feedback-sent.jsonl, same file rules), so a restart sends only the rest. A lost answer may send a note
// twice (review SEC-001: the inbox drops a repeat it has seen itself). The pass is read at each send and never logged.
export const FOUNDER_INBOX_URL = "https://tallis-inbox.vercel.app/api/message";
export const FOUNDER_INBOX_PASS = "/run/secrets/founder_inbox_pass";
export const SENT_PATH = "/data/conversations/feedback-sent.jsonl";

const LASTING_REFUSALS = new Set([400, 401, 403, 404, 413, 422]);

export class FounderInbox {
  constructor({ notes, tenantId, url = FOUNDER_INBOX_URL, passPath = FOUNDER_INBOX_PASS, sentPath = SENT_PATH,
    fetchImpl = (...args) => fetch(...args), timeoutMs = 8000, retryMs = 300_000, maxBackoffMs = 6 * 3_600_000,
    maxAgeMs = 14 * 86_400_000, now = () => Date.now(), readPass = defaultReadPass } = {}) {
    Object.assign(this, { notes, tenantId, url, passPath, sentPath, fetchImpl, timeoutMs, retryMs, maxBackoffMs, maxAgeMs, now, readPass });
    this.inFlight = new Map();
    this.waits = new Map();   // note id -> { tries, nextAt }: this process only; a restart tries each once more
    this.timer = null;
  }

  rows() {
    let opened;
    try { opened = openNotes(this.sentPath, constants.O_RDONLY); } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    try { return parse(readAll(opened.fd, opened.size)); } finally { closeSync(opened.fd); }
  }

  // Every id that is done: arrived ({ id }) or given up ({ id, undeliverable: reason }).
  sent() { return new Set(this.rows().map((row) => row.id)); }

  undeliverable() {
    return this.rows().filter((row) => row.undeliverable !== undefined).map((row) => ({ id: row.id, reason: String(row.undeliverable) }));
  }

  markSent(id, undeliverable) {
    mkdirSync(dirname(this.sentPath), { recursive: true, mode: 0o700 });
    const { fd, size } = openNotes(this.sentPath, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT);
    try {
      const torn = size > 0 && readAll(fd, size).at(-1) !== 0x0a;
      writeSync(fd, `${torn ? "\n" : ""}${JSON.stringify(undeliverable === undefined ? { id } : { id, undeliverable })}\n`);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    this.waits.delete(id);
  }

  pending() {
    const sent = this.sent();
    return this.notes.list().filter((note) => typeof note.id === "string" && !sent.has(note.id));
  }

  // A passing failure: the next try waits retryMs, then twice as long each time, up to maxBackoffMs.
  later(id) {
    const tries = (this.waits.get(id)?.tries ?? 0) + 1;
    this.waits.set(id, { tries, nextAt: this.now() + Math.min(this.retryMs * 2 ** (tries - 1), this.maxBackoffMs) });
    return false;
  }

  // True once the inbox took the note (2xx). One send per note at a time.
  deliver(note) {
    const running = this.inFlight.get(note.id);
    if (running) return running;
    const attempt = this.send(note).finally(() => this.inFlight.delete(note.id));
    this.inFlight.set(note.id, attempt);
    return attempt;
  }

  async send(note) {
    const pass = this.readPass(this.passPath);
    if (!pass) return false;
    try {
      const response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${pass}` },
        body: JSON.stringify({ tenant: this.tenantId, id: note.id, at: note.at, text: note.text }),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
      await response.arrayBuffer().catch(() => {});
      if (response.ok) { this.markSent(note.id); return true; }
      if (LASTING_REFUSALS.has(response.status)) { this.markSent(note.id, String(response.status)); return false; }
      return this.later(note.id);
    } catch {
      return this.later(note.id);
    }
  }

  async flush() {
    let pending;
    try { pending = this.pending(); } catch { return; }
    for (const note of pending) {
      const age = this.now() - Date.parse(note.at);
      if (age > this.maxAgeMs) { try { this.markSent(note.id, "expired"); } catch { /* tried again next flush */ } continue; }
      if ((this.waits.get(note.id)?.nextAt ?? 0) > this.now()) continue;
      await this.deliver(note);
    }
  }

  start() {
    if (this.timer) return;
    void this.flush();
    this.timer = setInterval(() => { void this.flush(); }, this.retryMs);
    this.timer.unref?.();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

// The mounted pass (read-only, 0400): opened without following a link, a regular file, one well-formed value.
function defaultReadPass(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024) return null;
    const value = readAll(fd, stat.size).toString("utf8").trim();
    return /^[A-Za-z0-9_-]{32,128}$/.test(value) ? value : null;
  } catch { return null; } finally { closeSync(fd); }
}
