// The chat's session recordings (debug-replay lane): rrweb events of the chat page only, sent in batches
// by the chat (POST /recording, a customer route) when the cell's config says recordSessions: true, kept
// in the tenant's own data and read back only by the operator (scripts/tester.sh replay). Nothing goes to
// an outside service.
//
// One append-only JSONL file per recording session (one line per batch). At most 50 MB on disk and 500
// sessions per tenant: the oldest sessions are dropped first to make room; a session is dropped 14 days
// after its last batch.
// Files are opened without following a link, must be regular files, and are kept at mode 600 (as the
// feedback notes, review f10).
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

export const RECORDINGS_PATH = "/data/recordings";
export const MAX_RECORDING_BYTES = 50 * 1024 * 1024;
export const KEEP_DAYS = 14;
// At most this many sessions (a session is one page load of the chat); the oldest go first.
export const MAX_SESSIONS = 500;
// A new file takes at least one block on disk.
const BLOCK_BYTES = 4096;
// One batch, as the chat sends it (the chat flushes well below this).
export const MAX_BATCH_BYTES = 2 * 1024 * 1024;
export const MAX_BATCH_EVENTS = 5000;
export const SESSION_ID = /^rec_[A-Za-z0-9]{16,64}$/;
const FILE = /^(rec_[A-Za-z0-9]{16,64})\.jsonl$/;

const refuse = (message, statusCode) => Object.assign(new Error(message), { statusCode });

function openFile(path, flags) {
  const fd = openSync(path, flags | constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("a recording file is not a regular file");
    if ((stat.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    return { fd, size: stat.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function readAll(path) {
  const { fd, size } = openFile(path, constants.O_RDONLY);
  try {
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const read = readSync(fd, buffer, offset, size - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    return buffer.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

// An rrweb event, as far as the cell checks it: a plain object with a numeric type and time.
function isEvent(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Number.isInteger(value.type) && value.type >= 0 && value.type <= 10 && Number.isFinite(value.timestamp);
}

export class SessionRecordings {
  constructor({ dir = RECORDINGS_PATH, maxBytes = MAX_RECORDING_BYTES, maxSessions = MAX_SESSIONS, keepDays = KEEP_DAYS, now = () => Date.now() } = {}) {
    this.maxSessions = maxSessions;
    this.dir = dir;
    this.maxBytes = maxBytes;
    this.keepMs = keepDays * 24 * 3600_000;
    this.now = now;
  }

  // The sessions on disk, oldest last batch first: { id, path, bytes, disk (whole blocks), lastAt (ms) }. A link or anything
  // but a regular file with a session's name is skipped (and never followed).
  sessions() {
    let names;
    try { names = readdirSync(this.dir); } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    const out = [];
    for (const name of names) {
      const m = FILE.exec(name);
      if (!m) continue;
      const path = join(this.dir, name);
      let stat;
      try { stat = lstatSync(path); } catch { continue; }
      if (!stat.isFile()) continue;
      out.push({ id: m[1], path, bytes: stat.size, disk: Math.max(stat.size, Number(stat.blocks) * 512), lastAt: stat.mtimeMs });
    }
    return out.sort((a, b) => a.lastAt - b.lastAt || a.id.localeCompare(b.id));
  }

  // Drops every session whose last batch is older than the retention. Returns how many were dropped.
  prune() {
    const cutoff = this.now() - this.keepMs;
    let dropped = 0;
    for (const s of this.sessions()) {
      if (s.lastAt < cutoff) { rmSync(s.path, { force: true }); dropped += 1; }
    }
    return dropped;
  }

  // Keeps one batch. Throws an error with a statusCode the server passes on.
  add({ session, seq, events }) {
    if (typeof session !== "string" || !SESSION_ID.test(session)) throw refuse("session must look like rec_ and 16 to 64 letters or digits", 400);
    if (!Number.isSafeInteger(seq) || seq < 0) throw refuse("seq must be a whole number from 0", 400);
    if (!Array.isArray(events) || events.length === 0 || events.length > MAX_BATCH_EVENTS) throw refuse(`events must be 1 to ${MAX_BATCH_EVENTS} rrweb events`, 400);
    if (!events.every(isEvent)) throw refuse("events must be rrweb events", 400);
    const line = `${JSON.stringify({ seq, at: new Date(this.now()).toISOString(), events })}\n`;
    const need = Buffer.byteLength(line);
    if (need > this.maxBytes) throw refuse("this batch is larger than the recording space", 413);

    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.prune();
    // Room for the batch: the oldest other sessions go first; the session being recorded stays whole.
    // Space is what the files take on disk (whole blocks), and a new session may not pass the count cap,
    // so many tiny sessions cannot use more disk or inodes than the cap says (review f2).
    const all = this.sessions();
    const isNew = !all.some((s) => s.id === session);
    const needOnDisk = need + (isNew ? BLOCK_BYTES : 0);
    let total = all.reduce((sum, s) => sum + s.disk, 0);
    let count = all.length;
    for (const s of all) {
      if (total + needOnDisk <= this.maxBytes && (!isNew || count < this.maxSessions)) break;
      if (s.id === session) continue;
      rmSync(s.path, { force: true });
      total -= s.disk;
      count -= 1;
    }
    if (total + needOnDisk > this.maxBytes || (isNew && count >= this.maxSessions)) throw refuse("the recording space is full", 507);

    const { fd, size } = openFile(join(this.dir, `${session}.jsonl`), constants.O_RDWR | constants.O_APPEND | constants.O_CREAT);
    try {
      const torn = size > 0 && (() => { const b = Buffer.alloc(1); readSync(fd, b, 0, 1, size - 1); return b[0] !== 0x0a; })();
      const buffer = Buffer.from(`${torn ? "\n" : ""}${line}`);
      let offset = 0;
      while (offset < buffer.length) offset += writeSync(fd, buffer, offset, buffer.length - offset);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return { session, seq, bytes: need };
  }

  // One session's events in order (by seq, then as written). A torn line is skipped.
  events(session) {
    if (typeof session !== "string" || !SESSION_ID.test(session)) throw new Error("a session id looks like rec_<letters and digits>");
    const found = this.sessions().find((s) => s.id === session);
    if (!found) throw new Error(`no recording ${session}`);
    const batches = readAll(found.path).toString("utf8").split("\n").filter((l) => l.trim() !== "").flatMap((l) => {
      try { return [JSON.parse(l)]; } catch { return []; }
    });
    return batches.map((b, i) => ({ b, i })).sort((x, y) => x.b.seq - y.b.seq || x.i - y.i).flatMap(({ b }) => (Array.isArray(b.events) ? b.events : []));
  }
}
