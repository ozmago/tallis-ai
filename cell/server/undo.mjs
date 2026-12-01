// Undo after a delete (lane undo, decision 48, contract 7l). "Only ask when something is truly irreversible": a delete
// is not, for a while. A customer delete takes the item out of its store at once (so every list, search, export and
// the agent stop seeing it, as before) and hands the store's copy to this bin. Undo puts the copy back, the same id in
// the same place. After KEEP_MS the purge drops the copy for good; a delete that frees something outside the cell
// (reply recipients at the mail provisioner, a shop key) does it then, in its kind's purge.
//
// One file per deleted item in DATA_LAYOUT.undo (/data/undo): <undoId>.json (kind, name, times, the store's copy) and,
// when the store moved files, a folder <undoId>.d. Written whole (a temporary file, fsync, rename), mode 600 in a 700
// folder, so a restart in the window keeps the undo. The agent never reaches the bin: no tool, no route.
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const UNDO_DIR = "/data/undo";
export const KEEP_MS = 24 * 3600_000;
export const SWEEP_MS = 60_000;
export const NAME_MAX = 80;
export const UNDO_ID = /^del_[0-9a-f]{24}$/;
export const DELETED_KINDS = Object.freeze(["memory", "brain_page", "order", "old_chat", "table", "table_row", "mail_allowed", "shop", "agent", "file", "site_access", "chat", "routine"]);

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

function fsyncPath(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

const label = (name) => {
  const flat = String(name ?? "").replace(/\s+/g, " ").trim();
  return flat.length > NAME_MAX ? `${flat.slice(0, NAME_MAX - 1)}…` : flat || "item";
};

export class UndoBin {
  constructor({ dir = UNDO_DIR, now = () => Date.now(), keepMs = KEEP_MS, timers = { setTimeout, clearTimeout }, warn = (line) => process.stderr.write(`${line}\n`) } = {}) {
    this.dir = dir;
    this.now = now;
    this.keepMs = keepMs;
    this.timers = timers;
    this.warn = warn;
    this.kinds = new Map();
    this.timer = null;
    this.sweeping = null;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(dir)) if (name.endsWith(".tmp")) rmSync(join(dir, name), { force: true });
  }

  // Each store says how its copy goes back and what its purge frees outside the cell. A kind with no handler yet
  // (its store could not open) is kept, never purged blind: its outside side effect would be lost.
  register(kind, { restore, purge = async () => {} }) {
    if (!DELETED_KINDS.includes(kind)) throw new Error(`unknown deleted kind ${kind}`);
    this.kinds.set(kind, { restore, purge });
    return this;
  }

  // A new undo id and its folder, before the store moves anything (files, a brain page, a shop key) into it.
  reserve() {
    const undoId = `del_${randomBytes(12).toString("hex")}`;
    return { undoId, folder: join(this.dir, `${undoId}.d`) };
  }

  folderOf(undoId) { return join(this.dir, `${undoId}.d`); }

  // The store took the item out; this keeps its copy. Answers the DeletedView the chat's toast shows.
  put({ kind, name, data = null, undoId = null }) {
    if (!this.kinds.has(kind) && !DELETED_KINDS.includes(kind)) throw new Error(`unknown deleted kind ${kind}`);
    const id = undoId ?? this.reserve().undoId;
    const at = this.now();
    // seq keeps the order of deletes made in the same millisecond (the newest first in the list).
    const seq = this.entries().reduce((max, e) => Math.max(max, Number.isInteger(e.seq) ? e.seq : 0), 0) + 1;
    const entry = { undoId: id, kind, name: label(name), deletedAt: new Date(at).toISOString(), purgeAt: new Date(at + this.keepMs).toISOString(), seq, data };
    this.write(id, entry);
    return view(entry);
  }

  // GET /chat/deleted: what can still come back, newest first.
  list() {
    return this.entries().filter((entry) => Date.parse(entry.purgeAt) > this.now()).map(view).reverse();
  }

  get(undoId) {
    if (typeof undoId !== "string" || !UNDO_ID.test(undoId)) return null;
    const path = join(this.dir, `${undoId}.json`);
    if (!existsSync(path)) return null;
    try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
  }

  // POST /chat/deleted/:undoId/undo. The store puts its copy back or throws (409 when it cannot, the copy stays).
  async undo(undoId) {
    const entry = this.get(undoId);
    if (!entry || Date.parse(entry.purgeAt) <= this.now()) throw failure(404, "This can no longer be undone.");
    const handler = this.kinds.get(entry.kind);
    if (!handler) throw failure(503, "This part of Tallis is not available right now. Try again in a minute.");
    await handler.restore({ ...entry, folder: this.folderOf(entry.undoId) });
    this.drop(entry.undoId);
    return { restored: entry.kind };
  }

  // Every copy past its time goes; its kind's purge runs first (a failed purge keeps the copy for the next sweep).
  async sweep() {
    if (this.sweeping) return this.sweeping;
    this.sweeping = (async () => {
      let purged = 0;
      for (const entry of this.entries()) {
        if (Date.parse(entry.purgeAt) > this.now()) continue;
        const handler = this.kinds.get(entry.kind);
        if (!handler) continue;
        try {
          await handler.purge({ ...entry, folder: this.folderOf(entry.undoId) });
          this.drop(entry.undoId);
          purged += 1;
        } catch (error) {
          this.warn(`undo: purge of a ${entry.kind} failed: ${error?.message ?? error}`);
        }
      }
      return purged;
    })();
    try { return await this.sweeping; } finally { this.sweeping = null; }
  }

  // lane trust (contract 7o): Delete everything purges every entry now, due or not, so a delete that frees something
  // outside the cell (a shop key, reply recipients) still does it before the bin is emptied. The number that failed.
  async purgeAll() {
    while (this.sweeping) await this.sweeping;
    let failed = 0;
    for (const entry of this.entries()) {
      const handler = this.kinds.get(entry.kind);
      try {
        // Codex review 2: a kind nobody registered (its store did not open) may still have something outside to free.
        if (!handler) throw new Error("no purge for this kind");
        await handler.purge({ ...entry, folder: this.folderOf(entry.undoId) });
        this.drop(entry.undoId);
      } catch (error) {
        failed += 1;
        this.warn(`undo: purge of a ${entry.kind} failed: ${error?.message ?? error}`);
      }
    }
    return failed;
  }

  // The purge timer: a sweep now and every SWEEP_MS (a restart purges what fell due while the cell was down).
  start(everyMs = SWEEP_MS) {
    const tick = () => {
      void this.sweep().catch((error) => this.warn(`undo: ${error?.message ?? error}`)).finally(() => {
        if (this.timer !== false) this.timer = this.timers.setTimeout(tick, everyMs);
      });
    };
    this.timer = null;
    tick();
    return this;
  }

  stop() {
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = false;
  }

  entries() {
    const out = [];
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(".json")) continue;
      const entry = this.get(name.slice(0, -5));
      if (entry) out.push(entry);
    }
    return out.sort((a, b) => Date.parse(a.deletedAt) - Date.parse(b.deletedAt) || (a.seq ?? 0) - (b.seq ?? 0));
  }

  write(undoId, entry) {
    const path = join(this.dir, `${undoId}.json`);
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(entry)}\n`, { mode: 0o600, flag: "wx" });
      fsyncPath(temporary);
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
    fsyncPath(this.dir);
  }

  drop(undoId) {
    rmSync(join(this.dir, `${undoId}.json`), { force: true });
    rmSync(this.folderOf(undoId), { recursive: true, force: true });
    fsyncPath(this.dir);
  }
}

export const view = (entry) => ({ undoId: entry.undoId, kind: entry.kind, name: entry.name, deletedAt: entry.deletedAt, purgeAt: entry.purgeAt });

export const isUndoRoute = (pathname) => pathname === "/chat/deleted" || /^\/chat\/deleted\/[^/]+\/undo$/.test(pathname);

// Customer routes (contract 7l). The agent's credential never reaches them (isCustomerRoute).
export async function undoRoute(request, response, url, { bin, send }) {
  if (!bin) return send(response, 503, { error: "Undo is not available on your computer yet." });
  try {
    if (url.pathname === "/chat/deleted") {
      if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
      return send(response, 200, bin.list());
    }
    const match = url.pathname.match(/^\/chat\/deleted\/([^/]+)\/undo$/);
    if (match && request.method === "POST") return send(response, 200, await bin.undo(match[1]));
    return send(response, 405, { error: "method not allowed" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : Number.isInteger(error?.status) ? error.status : 500;
    return send(response, status, { error: status >= 500 && status !== 503 ? "Undo failed. Try again." : error.message });
  }
}
