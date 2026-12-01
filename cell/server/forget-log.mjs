// A restore from backup keeps forgotten Memory forgotten (lane fleet-auto, backlog dec12b-forget-survives-restore,
// decision 12b: memory the customer can view, correct, forget and export). "I told Tallis to forget this, and after a
// restore it is back" must never happen.
//
// Every forget of a memory item, a learned item or a brain page adds a line here, and its Undo another; at each start
// the cell applies the log: anything whose last line is a forget and is still there is forgotten again. A restored
// volume carries its old log, so the newer lines come from outside the backup: the server keeps a copy (health.sh reads
// `forgetLog` on /health every round into /var/lib/tallis/forget/<tenant>.jsonl) and restore.sh puts it back as
// after-restore.jsonl before the cell starts, where the next start merges it.
//
// A line names no text: { at, kind, ref[, undo] }, ref an HMAC of the item's id under this cell's own key (key, in the
// volume, so a restored cell computes the same refs), so neither the log nor the server's copy says what was forgotten.
// Lines older than KEEP_DAYS go (no backup is older: backup.sh keeps 14 days).
import { createHmac, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

export const FORGET_DIR = "/data/forget";
export const KINDS = Object.freeze(["memory", "learned", "brain", "delete-all", "close"]);
export const KEEP_DAYS = 16;
const DAY_MS = 86_400_000;
const REF = /^[0-9a-f]{32}$/;

export function validLine(l) {
  return !!l && typeof l === "object" && KINDS.includes(l.kind) && REF.test(l.ref ?? "") && typeof l.at === "string" && Number.isFinite(Date.parse(l.at))
    && (l.undo === undefined || (l.undo === true && !["delete-all", "close"].includes(l.kind))) && Object.keys(l).every((k) => ["at", "kind", "ref", "undo"].includes(k));
}

const parse = (text) => text.split("\n").map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(validLine);
const keyOf = (l) => `${l.at} ${l.kind} ${l.ref} ${l.undo ? 1 : 0}`;

export class ForgetLog {
  constructor({ dir = FORGET_DIR, now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const keyFile = join(dir, "key");
    if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
    this.key = Buffer.from(readFileSync(keyFile, "utf8").trim(), "hex");
    if (this.key.length !== 32) throw new Error("forget log: its key is not 32 bytes");
    this.file = join(dir, "log.jsonl");
  }

  wholeDataGeneration({ generation, at, close }) {
    const line = { at, kind: close ? "close" : "delete-all", ref: generation };
    if (typeof close !== "boolean" || !validLine(line)) throw new Error("Invalid whole-data generation");
    if (this.lines().some(l => keyOf(l) === keyOf(line))) return;
    const fd = openSync(this.file, "a", 0o600);
    try { writeSync(fd, `${JSON.stringify(line)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
    const directory = openSync(this.dir, "r");
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }

  ref(kind, id) { return createHmac("sha256", this.key).update(`${kind}:${id}`).digest("hex").slice(0, 32); }

  // Each line is on disk (fsync) before the forget answers.
  add(kind, id, undo = false) {
    if (!["memory", "learned", "brain"].includes(kind) || typeof id !== "string" || !id) return;
    // Each line a later time than the last (Codex review: forget, Undo, forget in one millisecond would merge the two
    // forgets into one line and leave the Undo last).
    this.lastMs ??= this.lines().reduce((m, l) => Math.max(m, Date.parse(l.at)), 0);
    const ms = Math.max(this.now(), this.lastMs + 1);
    this.lastMs = ms;
    const line = { at: new Date(ms).toISOString(), kind, ref: this.ref(kind, id), ...(undo ? { undo: true } : {}) };
    const fd = openSync(this.file, "a", 0o600);
    try { writeSync(fd, `${JSON.stringify(line)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  }
  forgot(kind, id) { this.add(kind, id, false); }
  undid(kind, id) { this.add(kind, id, true); }

  /** The lines of the last KEEP_DAYS, oldest first (for /health: no text in them). */
  lines() {
    let text = "";
    try { text = readFileSync(this.file, "utf8"); } catch { return []; }
    const since = this.now() - KEEP_DAYS * DAY_MS;
    return parse(text).filter((l) => Date.parse(l.at) >= since);
  }

  /** after-restore.jsonl (the server's copy, put back by restore.sh) joins the log, each line once, by time; the old
   *  lines go. Answers how many lines came in. */
  merge() {
    const incoming = join(this.dir, "after-restore.jsonl");
    let extra = [];
    try { extra = parse(readFileSync(incoming, "utf8")); } catch { /* none */ }
    const since = this.now() - KEEP_DAYS * DAY_MS;
    const seen = new Set();
    const all = [...this.lines(), ...extra].filter((l) => Date.parse(l.at) >= since && !seen.has(keyOf(l)) && seen.add(keyOf(l)))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const before = this.lines().length;
    writeFileSync(`${this.file}.tmp`, all.map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });
    const fd = openSync(`${this.file}.tmp`, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(`${this.file}.tmp`, this.file);
    rmSync(incoming, { force: true });
    return all.length - before;
  }

  /** kind -> ref -> when it was forgotten (ms), for the refs whose last line is a forget. */
  forgotten() {
    const last = new Map();
    for (const l of this.lines()) last.set(`${l.kind} ${l.ref}`, l);
    const out = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
    for (const l of last.values()) if (!l.undo) out[l.kind].set(l.ref, Date.parse(l.at));
    return out;
  }
}

/**
 * At each start, before anything reads memory: merge the server's copy, then forget again whatever the log says is
 * forgotten and is still there (a restore brought it back). Only a copy from before the forget goes: an item written
 * since (a brain page made again under the same name) stays; one with no time goes. The stores' own forgets do not log
 * again (quiet).
 */
export function applyForgetLog({ log, memory = null, brain = null }) {
  const merged = log.merge();
  const gone = log.forgotten();
  const counts = { merged, memory: 0, learned: 0, brain: 0 };
  const stale = (kind, id, at) => {
    const when = gone[kind].get(log.ref(kind, id));
    if (when === undefined) return false;
    const t = typeof at === "number" ? at : Date.parse(at ?? "");
    return !Number.isFinite(t) || t <= when;
  };
  if (memory) {
    for (const item of memory.state().items) if (stale("memory", item.id, item.updatedAt ?? item.createdAt)) { memory.forget(item.id, { quiet: true }); counts.memory++; }
    for (const item of memory.learnedState().items) if (stale("learned", item.id, item.createdAt)) { memory.forgetLearned(item.id, { quiet: true }); counts.learned++; }
  }
  if (brain) {
    for (const { slug, mtime } of brain.pageTimes()) if (stale("brain", slug, mtime)) { brain.forget(slug, { quiet: true }); counts.brain++; }
  }
  return counts;
}
