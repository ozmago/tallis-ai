// The customer's memory, the welcome, the suggestion settings and the funnel counters (contract 7e, lane
// onboarding-a), all in the tenant's own cell at DATA_LAYOUT.memory (/data/memory):
//   items.json        what the customer said (origin "you_said"), and the tombstones of forgotten items
//   onboarding.json   the welcome's state: new, done or skipped
//   suggestions.json  Suggestions on/off, cards dismissed today, kinds hidden for good
//   metrics.json      funnel counters: counts and timestamps only, never text
//   learned.json      lane memory-learns: what Tallis learned from what the customer did (at most 2 a job, each with its
//                     job), the learning switch, and the times of removed items (no text: the measure, kept 7 days)
// Every file is written whole (a temporary file, fsync, rename), mode 600 in a 700 folder, so a forget
// leaves no copy of the text behind. Memory is never shared, never sent to Jev, and never goes into an
// event, a job, a receipt or anything the broker reads; the agent sees it only through profileText().
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { reasonMemoryText } from "./reject-reason.mjs";
import { PREFERENCE_LABEL } from "../../packages/agent/src/preference.ts";
import { CARD_KINDS, dayOf, oneLine, templateOfId } from "./suggestions.mjs";

export const MEMORY_DIR = "/data/memory";
export const MAX_ITEMS = 200;
export const MAX_TEXT = 300;
export const PROFILE_KEYS = Object.freeze({ role: "profile.role", target: "profile.target", place: "profile.place", helpWith: "profile.helpWith" });
const KEYS = new Set(Object.values(PROFILE_KEYS));
// The agent's block, in the customer's own words under plain labels (prompt.ts frames and caps it).
const LABELS = { "profile.role": "What I do", "profile.target": "Who I want to reach", "profile.place": "Where", "profile.helpWith": "What I want help with this week" };
// lane memory-learns: a learned item in the agent's block says it is Tallis's own reading of what the customer did.
export const LEARNED_LABEL = "Learned from what they did (not their words): ";
export const MAX_LEARNED = 50;
export const LEARNED_TEXT_MAX = 160;
const LEARNED_ID = /^lrn_[a-f0-9]{20}$/;
const WEEK_MS = 7 * 24 * 3600_000;

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

function fsyncPath(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// The files, on disk. `memoryFiles()` keeps them in memory instead (the chat's mock cell). A write is a
// temporary file, fsync, rename, then an fsync of the folder, so after a crash either the old or the new
// file stands, never a copy with forgotten text: a temporary file is removed when its write fails, and any
// left by a crash is removed when the store opens (review: Codex f1).
export function diskFiles(dir) {
  return {
    cleanup() {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) if (name.endsWith(".tmp")) rmSync(join(dir, name), { force: true });
    },
    read(name) {
      const path = join(dir, name);
      if (!existsSync(path)) return null;
      try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
    },
    write(name, value) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, name);
      const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
        fsyncPath(temporary);
        renameSync(temporary, path);
      } catch (error) {
        rmSync(temporary, { force: true });
        throw error;
      }
      fsyncPath(dir);
    },
  };
}
export function memoryFiles() {
  const files = new Map();
  return {
    read: (name) => (files.has(name) ? JSON.parse(files.get(name)) : null),
    write: (name, value) => { files.set(name, JSON.stringify(value)); },
    raw: files,
  };
}

// The text a customer gives: one string, trimmed, 1 to 300 characters (413 beyond).
function cleanText(text) {
  if (typeof text !== "string") throw failure(400, "text must be a string");
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (clean === "") throw failure(400, "text is empty");
  if (Array.from(clean).length > MAX_TEXT) throw failure(413, `a memory item has at most ${MAX_TEXT} characters`);
  return clean;
}

const COUNT_KINDS = new Set(CARD_KINDS);
// Product compass (decision 12): problems solved are progress; activity is only a diagnostic.
//   primary     jobs done (run_ended "done"), the first job done, the first approved draft, the day-2 return.
//               (The first approval cannot be tied to a card yet: approval_closed carries no runId, PJ-004.
//               Accepted invitations and replies are not in the chat's events, so they are not counted here.)
//   diagnostic  the welcome shown, done or skipped; cards shown and tapped, chips shown and tapped, by kind;
//               the first day seen, the first job started, the first receipt; the live screen (chat-split):
//               watch sessions opened, control sessions opened, hand-backs. Activity, not progress (12b).
// No time in the app and no streak is ever counted.
const emptyMetrics = () => ({
  primary: { jobsDone: 0, firstJobDoneAt: null, firstApprovalAt: null, dayTwoReturnAt: null },
  diagnostic: {
    onboarding: { shown: 0, done: 0, skipped: 0, firstShownAt: null, doneAt: null, skippedAt: null },
    cards: { shown: {}, tapped: {} },
    chips: { shown: {}, tapped: {} },
    firstSeenAt: null, firstJobStartedAt: null, firstReceiptAt: null,
    live: { watchOpened: 0, controlOpened: 0, handedBack: 0 },
  },
});
const LIVE_COUNTERS = new Set(["watchOpened", "controlOpened", "handedBack"]);

export class MemoryStore {
  constructor({ dir = MEMORY_DIR, now = () => Date.now(), files = diskFiles(dir), forgetLog = null } = {}) {
    this.now = now;
    this.files = files;
    // fleet-auto: each forget and its Undo, so a restore from backup forgets it again (forget-log.mjs).
    this.forgetLog = forgetLog;
    this.seenDay = null;
    files.cleanup?.();
  }
  iso() { return new Date(this.now()).toISOString(); }

  // ---- items ---------------------------------------------------------------------------------------
  state() {
    const stored = this.files.read("items.json");
    return { items: Array.isArray(stored?.items) ? stored.items : [], tombstones: Array.isArray(stored?.tombstones) ? stored.tombstones : [] };
  }
  save(state) { this.files.write("items.json", { items: state.items, tombstones: state.tombstones }); }
  list() { return this.state().items.map((item) => ({ ...item })); }

  // POST /memory: a free note (no key), or a profile answer by key. A key already set is replaced only with
  // its current revision in the body (409 otherwise): no silent overwrite.
  add({ key = null, text, revision } = {}, source = "memory_view") {
    if (key !== null && !KEYS.has(key)) throw failure(400, "key is not a profile key");
    const clean = cleanText(text);
    const state = this.state();
    const at = this.iso();
    const existing = key === null ? null : state.items.find((item) => item.key === key);
    if (existing) {
      if (revision !== existing.revision) throw failure(409, "this is already in your memory; correct it with its current revision");
      Object.assign(existing, { text: clean, source, updatedAt: at, revision: existing.revision + 1 });
      this.save(state);
      return { item: { ...existing }, created: false };
    }
    if (state.items.length >= MAX_ITEMS) throw failure(409, `your memory holds at most ${MAX_ITEMS} items; forget one first`);
    const item = { id: `mem_${randomUUID().replaceAll("-", "").slice(0, 20)}`, key, text: clean, origin: "you_said", source, createdAt: at, updatedAt: at, revision: 1 };
    state.items.push(item);
    this.save(state);
    return { item: { ...item }, created: true };
  }

  // Lane reject-reason: the words the customer typed on Reject, kept as a free note under a fixed label (the label
  // is in the text, so Memory and the agent's About block both show where it came from). The same words twice keep
  // one item; a full memory keeps nothing (the reject itself never fails for it). Null when nothing was added.
  rememberRejectReason(reason) {
    if (typeof reason !== "string" || reason.trim() === "") return null;
    const text = reasonMemoryText(reason, MAX_TEXT);
    const state = this.state();
    if (state.items.some((item) => item.key === null && item.text === text)) return null;
    if (state.items.length >= MAX_ITEMS) return null;
    return this.add({ text }, "memory_view").item;
  }

  // time-and-ranking lane (item 4): a lasting preference the customer stated in a chat message, their exact words (the
  // runner keeps only a verbatim quote of the message), under a fixed label. The same words twice keep one item; a full
  // memory keeps nothing. True when the words are kept (now or already).
  rememberPreference(words) {
    if (typeof words !== "string" || words.trim() === "") return false;
    const text = `${PREFERENCE_LABEL}${words.trim()}`;
    if (Array.from(text).length > MAX_TEXT) return false;
    const state = this.state();
    if (state.items.some((item) => item.key === null && item.text === text)) return true;
    if (state.items.length >= MAX_ITEMS) return false;
    return this.add({ text }, "memory_view").created;
  }

  // PATCH /memory/:id: a correction, with the revision the customer saw (409 when stale).
  correct(id, { text, revision } = {}) {
    const state = this.state();
    const item = state.items.find((candidate) => candidate.id === id);
    if (!item) throw failure(404, "no such memory item");
    if (!Number.isInteger(revision) || revision !== item.revision) throw failure(409, "this item changed; reload it and correct it again");
    Object.assign(item, { text: cleanText(text), updatedAt: this.iso(), revision: item.revision + 1 });
    this.save(state);
    return { ...item };
  }

  // memory-share (decision 48): PATCH /memory/:id {share, revision}. "web" = Tallis may use the item in searches and on
  // other sites (the default: an item with no switch); "private" = only for Tallis. Only the customer sets it.
  setShare(id, { share, revision } = {}) {
    if (share !== "web" && share !== "private") throw failure(400, "share is web or private");
    const state = this.state();
    const item = state.items.find((candidate) => candidate.id === id);
    if (!item) throw failure(404, "no such memory item");
    if (!Number.isInteger(revision) || revision !== item.revision) throw failure(409, "this item changed; reload it and try again");
    Object.assign(item, { share, updatedAt: this.iso(), revision: item.revision + 1 });
    this.save(state);
    return { ...item };
  }

  // DELETE /memory/:id: the item leaves this file at once; a tombstone with no text stays. Forgetting twice is fine.
  // Answers the item and its place (the undo lane keeps that copy for 24 h, 7l), or null when it was already gone.
  forget(id, { quiet = false } = {}) {
    const state = this.state();
    const index = state.items.findIndex((candidate) => candidate.id === id);
    if (index < 0) {
      if (state.tombstones.some((tomb) => tomb.id === id)) return null;
      throw failure(404, "no such memory item");
    }
    // The log line first (Codex review): a stop between the two leaves the item to be forgotten at the next start.
    if (!quiet) this.forgetLog?.forgot("memory", id);
    const [item] = state.items.splice(index, 1);
    state.tombstones.push({ id: item.id, key: item.key, forgottenAt: this.iso() });
    this.save(state);
    return { item: { ...item }, index };
  }

  // Undo of a forget (7l): the same item, same id and place; its tombstone goes. 409 when it cannot come back.
  restore({ item, index } = {}) {
    if (!item || typeof item.id !== "string") throw failure(400, "nothing to restore");
    const state = this.state();
    if (state.items.some((candidate) => candidate.id === item.id)) return { ...item };
    if (item.key !== null && state.items.some((candidate) => candidate.key === item.key)) throw failure(409, "You set this answer again since. Correct it in Memory instead.");
    if (state.items.length >= MAX_ITEMS) throw failure(409, `Your memory holds at most ${MAX_ITEMS} items. Forget one first.`);
    state.items.splice(Math.max(0, Math.min(Number.isInteger(index) ? index : state.items.length, state.items.length)), 0, { ...item });
    state.tombstones = state.tombstones.filter((tomb) => tomb.id !== item.id);
    this.save(state);
    this.forgetLog?.undid("memory", item.id);
    return { ...item };
  }

  export() {
    const state = this.state();
    const learned = this.learnedState();
    return { items: state.items.map((item) => ({ ...item })), tombstones: state.tombstones.map((tomb) => ({ ...tomb })),
      learned: { on: learned.on, items: learned.items.map((item) => ({ ...item })) }, exportedAt: this.iso() };
  }

  // chat-small (surpass bet B6, "Can I take my data with me?"): Memory from a Tallis export (memory/memory.json, as
  // export() wrote it) comes back as it was: each item's words, profile key, switch, dates and revision, the learned items
  // and the learning switch (into an empty Memory only). Nothing already here is overwritten: an item whose profile key or words are here stays out
  // (counted skipped), and the caps hold. Tombstones carry no words, so there is nothing of them to bring. `dryRun`
  // counts and writes nothing (the import's preview). `keep(text)`: false drops the words (the caller's secret and rule
  // check: a file can come from anyone). A file that is not an export brings nothing (null).
  importExport(exported, { dryRun = false, keep = () => true } = {}) {
    if (!exported || typeof exported !== "object" || !Array.isArray(exported.items)) return null;
    const iso = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : this.iso());
    const state = this.state();
    const learned = this.learnedState();
    const fresh = state.items.length === 0 && learned.items.length === 0;
    const words = new Set([...state.items, ...learned.items].map((item) => keyOf(item.text)));
    const ids = new Set(state.items.map((item) => item.id));
    const newId = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    let items = 0, learnedCount = 0, skipped = Math.max(0, exported.items.length - MAX_ITEMS * 2);
    for (const raw of exported.items.slice(0, MAX_ITEMS * 2)) {
      let text;
      try { text = cleanText(raw?.text); } catch { skipped += 1; continue; }
      if (!keep(text)) { skipped += 1; continue; }
      const key = raw?.key === null || raw?.key === undefined ? null : raw.key;
      if ((key !== null && (!KEYS.has(key) || state.items.some((item) => item.key === key))) || words.has(keyOf(text)) || state.items.length >= MAX_ITEMS) { skipped += 1; continue; }
      const id = typeof raw.id === "string" && /^mem_[a-f0-9]{20}$/.test(raw.id) && !ids.has(raw.id) ? raw.id : newId("mem");
      const item = { id, key, text, origin: "you_said", source: typeof raw.source === "string" && /^[a-z_]{1,40}$/.test(raw.source) ? raw.source : "import",
        createdAt: iso(raw.createdAt), updatedAt: iso(raw.updatedAt ?? raw.createdAt), revision: Number.isSafeInteger(raw.revision) && raw.revision >= 1 && raw.revision <= 1_000_000 ? raw.revision : 1,
        ...(raw.share === "web" || raw.share === "private" ? { share: raw.share } : {}) };
      state.items.push(item); words.add(keyOf(text)); ids.add(id); items += 1;
    }
    const given = exported.learned && typeof exported.learned === "object" ? exported.learned : null;
    const undone = new Set(learned.undone);
    const learnedIds = new Set(learned.items.map((item) => item.id));
    const givenLearned = Array.isArray(given?.items) ? given.items : [];
    skipped += Math.max(0, givenLearned.length - MAX_LEARNED * 2);
    for (const raw of givenLearned.slice(0, MAX_LEARNED * 2)) {
      const text = typeof raw?.text === "string" ? oneLine(raw.text).trim() : "";
      if (!text || !keep(text) || Array.from(text).length > LEARNED_TEXT_MAX || words.has(keyOf(text)) || undone.has(undoneHash(text)) || learned.items.length >= MAX_LEARNED) { skipped += 1; continue; }
      const id = typeof raw.id === "string" && LEARNED_ID.test(raw.id) && !learnedIds.has(raw.id) ? raw.id : newId("lrn");
      learned.items.push({ id, text, jobId: typeof raw.jobId === "string" ? raw.jobId : null, createdAt: iso(raw.createdAt), shownAt: typeof raw.shownAt === "string" ? iso(raw.shownAt) : null,
        share: raw.share === "web" ? "web" : "private", ...(typeof raw.shareSetAt === "string" ? { shareSetAt: iso(raw.shareSetAt) } : {}) });
      words.add(keyOf(text)); learnedIds.add(id); learnedCount += 1;
    }
    // The learning switch comes back only into an empty Memory (a fresh cell): an import never turns off a switch the
    // customer set here (Codex review).
    const learningOff = fresh && given?.on === false && learned.on;
    if (!dryRun) {
      if (items) this.save(state);
      if (learnedCount || learningOff) { if (learningOff) learned.on = false; this.saveLearned(learned); }
    }
    return { items, learned: learnedCount, skipped };
  }

  // The four profile answers, as the customer wrote them (only you_said items with a profile key).
  profile() {
    const out = {};
    for (const [name, key] of Object.entries(PROFILE_KEYS)) {
      const item = this.state().items.find((candidate) => candidate.key === key && candidate.origin === "you_said");
      if (item) out[name] = item.text;
    }
    return out;
  }

  // The agent's "About the customer" text: you_said items only, profile answers first, one line each. Read
  // from disk at every call, so a forget reaches the very next turn. Null when there is nothing.
  profileText() {
    const lines = this.profileItems().map((item) => item.line);
    return lines.length ? lines.join("\n") : null;
  }

  // memory-share: the same lines with their item and switch, for the agent's outbound guard (only "private" items give
  // it terms). Agent-internal like profileText().
  profileItems() {
    const items = this.state().items.filter((item) => item.origin === "you_said");
    const order = (item) => (item.key === null ? 99 : Object.values(PROFILE_KEYS).indexOf(item.key));
    const said = items.sort((a, b) => order(a) - order(b))
      .map((item) => ({ id: item.id, line: `${item.key ? `${LABELS[item.key]}: ` : "Note: "}${oneLine(item.text)}`, share: item.share === undefined || item.share === "web" ? "web" : "private" }));
    // Decision 82 + privacy notice: unchosen learned defaults are usable without rewriting storage.
    // An explicit customer switch (shareSetAt) keeps its full effect, including after restart.
    const learned = this.learnedState().items.map((item) => ({ id: item.id, line: `${LEARNED_LABEL}${oneLine(item.text)}`, share: item.share === "private" && item.shareSetAt ? "private" : "web" }));
    return [...said, ...learned].filter((item) => item.line.trim());
  }

  // ---- learned (lane memory-learns) -------------------------------------------------------------------
  // What Tallis learned from what the customer did. The learn pass (learn.mjs) adds; the customer's Undo (or Forget in
  // Settings) deletes at once, with no tombstone text and no 24-hour copy; the switch off adds nothing.
  learnedState() {
    const stored = this.files.read("learned.json");
    const items = Array.isArray(stored?.items) ? stored.items.filter((item) => item && LEARNED_ID.test(item.id) && typeof item.text === "string") : [];
    const removed = Array.isArray(stored?.removed) ? stored.removed.filter((r) => typeof r?.createdAt === "string" && typeof r?.removedAt === "string") : [];
    const undone = Array.isArray(stored?.undone) ? stored.undone.filter((h) => typeof h === "string" && /^[a-f0-9]{64}$/.test(h)) : [];
    return { on: stored?.on !== false, items, removed, undone };
  }
  // privacy-guard: the one-time migration of old learned items (hotfix, ring 1) is retired (Codex review 5, own call over
  // Jev 0.56): it could not tell an untouched default from a switch turned on and then off. Old items stay as they are;
  // profileItems opens only unchosen defaults (decision 82); explicit private choices still ask once.
  // A cell that ran the old migration keeps "migrated" until the next save.
  saveLearned(state) { this.files.write("learned.json", { on: state.on, items: state.items, removed: state.removed, undone: state.undone }); }
  learningOn() { return this.learnedState().on; }
  setLearning(on) {
    if (typeof on !== "boolean") throw failure(400, "on must be true or false");
    const state = this.learnedState();
    state.on = on;
    this.saveLearned(state);
    return { on };
  }
  learned() {
    const state = this.learnedState();
    return { on: state.on, items: state.items.map((item) => ({ ...item })) };
  }
  // The pass's facts for one job ({ text }, already checked in learn.ts): kept unless learning is off, the text is
  // already in Memory, or Memory is full. Answers the items added (none, one or two).
  addLearned(facts, jobId) {
    const state = this.learnedState();
    if (!state.on || !Array.isArray(facts) || typeof jobId !== "string" || !jobId) return [];
    const known = new Set([...state.items.map((item) => keyOf(item.text)), ...this.state().items.map((item) => keyOf(item.text))]);
    // What the customer undid is never learned again, also by a pass that was running when they tapped Undo (review).
    const undone = new Set(state.undone);
    const added = [];
    for (const fact of facts.slice(0, 2)) {
      const text = oneLine(String(fact?.text ?? "")).trim();
      if (!text || Array.from(text).length > LEARNED_TEXT_MAX || known.has(keyOf(text)) || undone.has(undoneHash(text)) || state.items.length >= MAX_LEARNED) continue;
      const at = this.iso();
      const item = { id: `lrn_${randomUUID().replaceAll("-", "").slice(0, 20)}`, text, jobId, createdAt: at, shownAt: null, share: fact?.share === "web" ? "web" : "private" };
      state.items.push(item);
      known.add(keyOf(text));
      added.push({ ...item });
    }
    if (added.length) this.saveLearned(state);
    return added;
  }
  // Undo in the chat, Forget in Settings: gone at once. A second delete is fine (false).
  forgetLearned(id, { quiet = false } = {}) {
    const state = this.learnedState();
    const index = state.items.findIndex((item) => item.id === id);
    if (index < 0) return false;
    if (!quiet) this.forgetLog?.forgot("learned", id);
    const [item] = state.items.splice(index, 1);
    const now = this.now();
    state.removed = [...state.removed.filter((r) => now - Date.parse(r.removedAt) < WEEK_MS), { createdAt: item.createdAt, removedAt: this.iso() }];
    // A hash of the fact, never its text, so it is not learned again (the newest MAX_LEARNED * 4 are kept).
    state.undone = [...state.undone.filter((h) => h !== undoneHash(item.text)), undoneHash(item.text)].slice(-MAX_LEARNED * 4);
    this.saveLearned(state);
    return true;
  }
  // The chat showed the item's line once; it is not shown again.
  learnedShown(id) {
    const state = this.learnedState();
    const item = state.items.find((candidate) => candidate.id === id);
    if (!item) throw failure(404, "no such learned item");
    if (item.shownAt === null || item.shownAt === undefined) { item.shownAt = this.iso(); this.saveLearned(state); }
    return { ...item };
  }
  setLearnedShare(id, share) {
    if (share !== "web" && share !== "private") throw failure(400, "share is web or private");
    const state = this.learnedState();
    const item = state.items.find((candidate) => candidate.id === id);
    if (!item) throw failure(404, "no such learned item");
    // shareSetAt: the customer's own switch, which no migration changes (privacy-guard).
    Object.assign(item, { share, shareSetAt: this.iso() });
    this.saveLearned(state);
    return { ...item };
  }
  // The lane's measure: learned items the customer kept past 7 days, and those removed within 7 days (counts only).
  learnedCounts() {
    const state = this.learnedState();
    const now = this.now();
    return {
      kept: state.items.filter((item) => now - Date.parse(item.createdAt) >= WEEK_MS).length,
      removedWithinWeek: state.removed.filter((r) => Date.parse(r.removedAt) - Date.parse(r.createdAt) < WEEK_MS).length,
    };
  }

  // ---- the welcome -------------------------------------------------------------------------------
  onboarding() {
    const state = this.files.read("onboarding.json")?.state;
    return { state: state === "done" || state === "skipped" ? state : "new" };
  }
  setOnboarding(state) { this.files.write("onboarding.json", { state, at: this.iso() }); }

  // The answers (each optional): saved as you_said items, replacing a profile answer given before (the
  // customer answers the welcome again). Checked all first, so a bad answer saves nothing.
  answer(answers = {}) {
    const given = [];
    for (const [name, key] of Object.entries(PROFILE_KEYS)) {
      const value = answers[name];
      if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) continue;
      given.push([key, cleanText(value)]);
    }
    const state = this.state();
    const fresh = given.filter(([key]) => !state.items.some((item) => item.key === key)).length;
    if (state.items.length + fresh > MAX_ITEMS) throw failure(409, `your memory holds at most ${MAX_ITEMS} items; forget one first`);
    const at = this.iso();
    for (const [key, text] of given) {
      const existing = state.items.find((item) => item.key === key);
      if (existing) Object.assign(existing, { text, source: "welcome", updatedAt: at, revision: existing.revision + 1 });
      else state.items.push({ id: `mem_${randomUUID().replaceAll("-", "").slice(0, 20)}`, key, text, origin: "you_said", source: "welcome", createdAt: at, updatedAt: at, revision: 1 });
    }
    if (given.length) this.save(state);
    this.setOnboarding("done");
    this.count((m) => { m.diagnostic.onboarding.done += 1; m.diagnostic.onboarding.doneAt ??= at; });
    return given.length;
  }
  skip() {
    this.setOnboarding("skipped");
    this.count((m) => { m.diagnostic.onboarding.skipped += 1; m.diagnostic.onboarding.skippedAt ??= this.iso(); });
  }
  reopen() { this.setOnboarding("new"); }
  // chat-split: one more watch session, control session or hand-back. A number only; any other name is dropped.
  liveCounted(name) { if (LIVE_COUNTERS.has(name)) this.count((m) => { m.diagnostic.live[name] += 1; }); }
  onboardingShown() { this.count((m) => { m.diagnostic.onboarding.shown += 1; m.diagnostic.onboarding.firstShownAt ??= this.iso(); }); }

  // ---- suggestion settings -----------------------------------------------------------------------
  suggestionSettings() {
    const stored = this.files.read("suggestions.json") ?? {};
    const kinds = (list) => (Array.isArray(list) ? list.filter((kind) => COUNT_KINDS.has(kind)) : []);
    return {
      on: stored.on !== false,
      today: stored.today && typeof stored.today.day === "string" && Array.isArray(stored.today.ids) ? stored.today : { day: "", ids: [] },
      hidden: { cards: kinds(stored.hidden?.cards), chips: kinds(stored.hidden?.chips) },
    };
  }
  saveSettings(settings) { this.files.write("suggestions.json", settings); }
  setSuggestions({ on, resetHidden } = {}) {
    const settings = this.suggestionSettings();
    if (typeof on === "boolean") settings.on = on;
    if (resetHidden === true) settings.hidden = { cards: [], chips: [] };
    this.saveSettings(settings);
  }
  // "Not now": today hides that card (or chip) for the rest of the day; kind hides its kind for good.
  dismiss({ id, scope } = {}) {
    const named = templateOfId(id);
    if (named === null) throw failure(400, "id is not a suggestion id");
    if (scope !== "today" && scope !== "kind") throw failure(400, "scope must be today or kind");
    const settings = this.suggestionSettings();
    if (scope === "today") {
      const day = dayOf(this.now());
      settings.today = settings.today.day === day ? { day, ids: [...new Set([...settings.today.ids, id])] } : { day, ids: [id] };
    } else {
      const list = named.context === "card" ? "cards" : "chips";
      settings.hidden[list] = [...new Set([...settings.hidden[list], named.template.kind])];
    }
    this.saveSettings(settings);
  }

  // ---- funnel counters: counts and timestamps only -------------------------------------------------
  metrics() {
    const stored = this.files.read("metrics.json");
    return sanitizeMetrics(stored && typeof stored === "object" ? stored : emptyMetrics());
  }
  count(change) {
    const metrics = this.metrics();
    change(metrics);
    this.files.write("metrics.json", sanitizeMetrics(metrics));
  }
  // Diagnostic: cards and chips shown and tapped, by kind.
  shownCards(list, context) {
    if (!list.length) return;
    this.count((m) => { for (const card of list) bump(m.diagnostic[context === "card" ? "cards" : "chips"].shown, card.kind); });
  }
  tapped(id) {
    const named = templateOfId(id);
    if (named === null) throw failure(400, "id is not a suggestion id");
    this.count((m) => bump(m.diagnostic[named.context === "card" ? "cards" : "chips"].tapped, named.template.kind));
  }
  // Kinds of card the customer tried (tapped) before: they go after the new ones.
  triedKinds() { return new Set(Object.entries(this.metrics().diagnostic.cards.tapped).filter(([, n]) => n > 0).map(([kind]) => kind)); }
  jobsDone() { return this.metrics().primary.jobsDone; }
  // Any customer request: the first day seen, and the first later day (the day-2 return). One write a day at most.
  seen() {
    const day = dayOf(this.now());
    if (this.seenDay === day) return;
    this.seenDay = day;
    const metrics = this.metrics();
    if (metrics.diagnostic.firstSeenAt === null) this.count((m) => { m.diagnostic.firstSeenAt = this.iso(); });
    else if (metrics.primary.dayTwoReturnAt === null && dayOf(Date.parse(metrics.diagnostic.firstSeenAt)) < day) this.count((m) => { m.primary.dayTwoReturnAt = this.iso(); });
  }
  // At start, from the chat's events so far: the firsts not yet counted, and the jobs done (never twice).
  backfill(events) {
    const first = (predicate) => events.find(predicate)?.at ?? null;
    const done = events.filter((event) => event.type === "run_ended" && event.state === "done").length;
    const before = JSON.stringify(this.metrics());
    const next = this.metrics();
    next.primary.firstJobDoneAt ??= first((e) => e.type === "run_ended" && e.state === "done");
    next.primary.firstApprovalAt ??= first((e) => e.type === "approval_closed" && e.answer === "approved");
    next.primary.jobsDone = Math.max(next.primary.jobsDone, done);
    next.diagnostic.firstJobStartedAt ??= first((e) => e.type === "run_started");
    next.diagnostic.firstReceiptAt ??= first((e) => e.type === "receipt" && e.receipt?.state === "done");
    if (JSON.stringify(sanitizeMetrics(next)) !== before) this.count((m) => Object.assign(m, next));
  }
  // A chat event: a job done (primary), the first approved draft (primary), the first job started and the first
  // receipt (diagnostic).
  event(event) {
    const at = event?.at ?? this.iso();
    if (event?.type === "run_ended" && event.state === "done") { this.count((m) => { m.primary.jobsDone += 1; m.primary.firstJobDoneAt ??= at; }); return; }
    if (event?.type === "approval_closed" && event.answer === "approved") { if (this.metrics().primary.firstApprovalAt === null) this.count((m) => { m.primary.firstApprovalAt = at; }); return; }
    if (event?.type === "run_started") { if (this.metrics().diagnostic.firstJobStartedAt === null) this.count((m) => { m.diagnostic.firstJobStartedAt = at; }); return; }
    if (event?.type === "receipt" && event.receipt?.state === "done") { if (this.metrics().diagnostic.firstReceiptAt === null) this.count((m) => { m.diagnostic.firstReceiptAt = at; }); }
  }
}

const undoneHash = (text) => createHash("sha256").update(`tallis-learned-undone:${keyOf(text)}`).digest("hex");
const keyOf = (text) => oneLine(String(text ?? "")).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N} ]+/gu, "").replace(/\s+/g, " ").trim();

function bump(table, kind) {
  if (COUNT_KINDS.has(kind)) table[kind] = (table[kind] ?? 0) + 1;
}

// Only the known fields, only numbers and ISO times: nothing else can reach metrics.json.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const time = (value) => (typeof value === "string" && ISO.test(value) ? value : null);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
const counts = (table) => Object.fromEntries(Object.entries(table ?? {}).filter(([kind]) => COUNT_KINDS.has(kind)).map(([kind, n]) => [kind, count(n)]));
export function sanitizeMetrics(m) {
  const p = m?.primary ?? {};
  const d = m?.diagnostic ?? {};
  return {
    primary: { jobsDone: count(p.jobsDone), firstJobDoneAt: time(p.firstJobDoneAt), firstApprovalAt: time(p.firstApprovalAt), dayTwoReturnAt: time(p.dayTwoReturnAt) },
    diagnostic: {
      onboarding: { shown: count(d.onboarding?.shown), done: count(d.onboarding?.done), skipped: count(d.onboarding?.skipped),
        firstShownAt: time(d.onboarding?.firstShownAt), doneAt: time(d.onboarding?.doneAt), skippedAt: time(d.onboarding?.skippedAt) },
      cards: { shown: counts(d.cards?.shown), tapped: counts(d.cards?.tapped) },
      chips: { shown: counts(d.chips?.shown), tapped: counts(d.chips?.tapped) },
      firstSeenAt: time(d.firstSeenAt), firstJobStartedAt: time(d.firstJobStartedAt), firstReceiptAt: time(d.firstReceiptAt),
      live: { watchOpened: count(d.live?.watchOpened), controlOpened: count(d.live?.controlOpened), handedBack: count(d.live?.handedBack) },
    },
  };
}
