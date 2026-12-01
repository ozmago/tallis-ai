












import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { AGENT_ID, FIRST_AGENT, FIRST_CHAT, TENANT_WIDE } from "./agents.mjs";
import { localizeBody } from "./i18n.mjs";

export { FIRST_CHAT };
export const CHAT_ID = /^c[1-9][0-9]{0,3}$/;
export const MAX_STORED_CHATS = 1000;
export const MAX_CHAT_NAME = 40;
export const NEW_CHAT_NAME = "New chat";
export const NO_CHAT_TEXT = "There is no chat with this id.";
export const BAD_CHAT_NAME_TEXT = `A chat name is 1 to ${MAX_CHAT_NAME} characters of plain text.`;
export const CHATS_FULL_TEXT = `This agent already has ${MAX_STORED_CHATS} chats. Delete old ones to start more.`;
export const LAST_CHAT_TEXT = "This is the agent's only chat, so it stays.";
export const CHAT_BUSY_TEXT = "This chat is working or has a request waiting. Delete it when that is done.";
export const OTHER_CHAT_TEXT = "This message was already sent in another chat. Send it again as a new message.";
export const CHAT_GONE_TEXT = "This chat can no longer come back.";
export const BAD_CHAT_CHANGE_TEXT = "Send a name, or pinned or archived as true or false.";

const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/gu;
const numberOf = (id) => Number(id.slice(1));

// The key of one conversation: the agent's own id for c1 (its summary file from before this lane stays), else a2-c3.
export const convKey = (agentId, chatId) => (chatId === FIRST_CHAT ? agentId : `${agentId}-${chatId}`);
export const CONV_KEY = /^a[1-9][0-9]{0,2}(?:-c[1-9][0-9]{0,3})?$/;

export const agentOfEvent = (event) => (typeof event?.agentId === "string" ? event.agentId : FIRST_AGENT);
export const chatOfEvent = (event) => (typeof event?.chatId === "string" ? event.chatId : FIRST_CHAT);

// A chat's name from its first message: the first line, plain text, at most 40 characters cut at a word. Null: none.
export function chatNameFrom(text) {
  if (typeof text !== "string") return null;
  const line = text.replace(NOT_PLAIN, (c) => (c === "\n" || c === "\r" ? c : "")).trim().split(/\r?\n|\r/)[0].replace(/\s+/g, " ").trim();
  if (!line) return null;
  const chars = Array.from(line);
  if (chars.length <= MAX_CHAT_NAME) return line;
  const head = chars.slice(0, MAX_CHAT_NAME - 1).join("");
  const space = head.lastIndexOf(" ");
  // At a word only when that keeps at least half the room (a long link is cut, not dropped).
  return `${(space >= MAX_CHAT_NAME / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

// A name the customer typed, trimmed, or null when it is not 1 to 40 characters of plain text.
export function chatName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_CHAT_NAME || /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/u.test(name)) return null;
  return name;
}

function failure(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export const chatsPath = (stateRoot) => join(stateRoot, "conversations", "chats.json");

export class ChatStore {
  // `events()`: the chat log as it is now; `agentCreatedAt(agentId)`: when the agent was made (c1's createdAt).
  // `onPurge(agentId, chatId)`: what else the purge takes out for good (the chat's summary; Codex review F5).
  constructor({ path, events = () => [], agentCreatedAt = () => null, now = () => Date.now(), warn = (line) => process.stderr.write(`${line}\n`), onPurge = null }) {
    this.path = path;
    this.onPurge = onPurge;
    this.events = events;
    this.agentCreatedAt = agentCreatedAt;
    this.now = now;
    this.entries = this.load(warn);
  }

  load(warn) {
    if (!existsSync(this.path)) return [];
    let saved = [];
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8"));
      saved = Array.isArray(parsed?.chats) ? parsed.chats : [];
    } catch {
      warn("chats: the saved chats could not be read; names and deletes come back at the next change");
    }
    const seen = new Set();
    const out = [];
    for (const entry of saved) {
      if (!AGENT_ID.test(String(entry?.agentId)) || !CHAT_ID.test(String(entry?.id))) continue;
      const key = `${entry.agentId}/${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const name = entry.name === undefined ? null : chatName(entry.name);
      const title = entry.title === undefined ? null : chatName(entry.title);
      out.push({
        agentId: entry.agentId, id: entry.id,
        ...(name ? { name } : {}),
        ...(title ? { title } : {}),
        ...(typeof entry.titleTriedAt === "string" ? { titleTriedAt: entry.titleTriedAt } : {}),
        ...(typeof entry.createdAt === "string" ? { createdAt: entry.createdAt } : {}),
        ...(typeof entry.hiddenAt === "string" ? { hiddenAt: entry.hiddenAt } : {}),
        ...(typeof entry.purgedAt === "string" ? { purgedAt: entry.purgedAt } : {}),
        ...(typeof entry.pinnedAt === "string" ? { pinnedAt: entry.pinnedAt } : {}),
        ...(typeof entry.archivedAt === "string" ? { archivedAt: entry.archivedAt } : {}),
      });
    }
    return out;
  }

  save(entries) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ chats: entries })}\n`, { mode: 0o600 });
    const descriptor = openSync(temporary, "r");
    try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
    renameSync(temporary, this.path);
    const folder = openSync(dirname(this.path), "r");
    try { fsyncSync(folder); } finally { closeSync(folder); }
    this.entries = entries;
  }

  entry(agentId, chatId) {
    return this.entries.find((e) => e.agentId === agentId && e.id === chatId) ?? null;
  }

  // What the log says about each chat of one agent: the first customer message, the newest event, the first event.
  scan(agentId) {
    const found = new Map();
    for (const event of this.events()) {
      if (TENANT_WIDE.has(event?.type) || agentOfEvent(event) !== agentId) continue;
      const chatId = chatOfEvent(event);
      if (!CHAT_ID.test(chatId)) continue;
      let seen = found.get(chatId);
      if (!seen) { seen = { firstAt: event.at, lastAt: event.at, first: null }; found.set(chatId, seen); }
      seen.lastAt = event.at;
      if (event.type === "customer_message" && seen.first === null && typeof event.text === "string") seen.first = event.text;
    }
    return found;
  }

  // Every chat id of the agent: c1, the saved ones and the ones the log names.
  ids(agentId, scanned = this.scan(agentId)) {
    const ids = new Set([FIRST_CHAT, ...scanned.keys()]);
    for (const e of this.entries) if (e.agentId === agentId) ids.add(e.id);
    return [...ids];
  }

  shown(agentId, chatId) {
    const e = this.entry(agentId, chatId);
    if (!e) return chatId === FIRST_CHAT;
    return !(e.hiddenAt || e.purgedAt);
  }

  view(agentId, chatId, scanned = this.scan(agentId)) {
    const e = this.entry(agentId, chatId);
    const seen = scanned.get(chatId);
    const fromFirst = chatNameFrom(seen?.first ?? null);
    const createdAt = e?.createdAt ?? (chatId === FIRST_CHAT ? this.agentCreatedAt(agentId) : null) ?? seen?.firstAt ?? new Date(this.now()).toISOString();
    return {
      id: chatId, agentId,
      // drawer-tasks (7m, named "generated"): a short title written once after the first run; a typed name wins.
      name: e?.name ?? e?.title ?? fromFirst ?? NEW_CHAT_NAME,
      named: e?.name ? "customer" : e?.title ? "generated" : fromFirst ? "first_message" : "none",
      createdAt,
      lastAt: seen?.lastAt ?? createdAt,
      empty: typeof seen?.first !== "string",
      // task-first (additive, only when true): the person pinned it to the top, or archived it out of the list.
      ...(e?.pinnedAt ? { pinned: true } : {}),
      ...(e?.archivedAt ? { archived: true } : {}),
    };
  }

  // The agent's visible chats, newest activity first (a tie: the newer chat first).
  list(agentId) {
    const scanned = this.scan(agentId);
    return this.ids(agentId, scanned).filter((id) => this.shown(agentId, id)).map((id) => this.view(agentId, id, scanned))
      .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt) || numberOf(b.id) - numberOf(a.id));
  }

  visibleChats(agentId) { return this.list(agentId).map((chat) => chat.id); }

  get(agentId, chatId) {
    if (!CHAT_ID.test(String(chatId)) || !this.shown(agentId, chatId)) return null;
    const scanned = this.scan(agentId);
    if (!this.ids(agentId, scanned).includes(chatId)) return null;
    return this.view(agentId, chatId, scanned);
  }

  isPurged(agentId, chatId) { return Boolean(this.entry(agentId, chatId)?.purgedAt); }

  // Where a message with no chat goes when it must not be lost (an instruction mail): c1, else the newest visible chat.
  defaultChat(agentId) {
    if (this.get(agentId, FIRST_CHAT)) return FIRST_CHAT;
    return this.list(agentId)[0]?.id ?? FIRST_CHAT;
  }

  // New chat: an empty visible chat if the agent has one (no pile of empty chats), else the next id never used.
  // `reuseEmpty: false` (the agent's startFresh): always the next id.
  create(agentId, { reuseEmpty = true } = {}) {
    const scanned = this.scan(agentId);
    const empty = !reuseEmpty ? null : this.ids(agentId, scanned).filter((id) => this.shown(agentId, id)).map((id) => this.view(agentId, id, scanned))
      .filter((chat) => chat.empty && !chat.archived).sort((a, b) => numberOf(b.id) - numberOf(a.id))[0];
    if (empty) return { chat: empty, created: false };
    const ids = this.ids(agentId, scanned);
    if (ids.length >= MAX_STORED_CHATS) throw failure(409, CHATS_FULL_TEXT);
    const number = Math.max(...ids.map(numberOf)) + 1;
    if (number > 9999) throw failure(409, CHATS_FULL_TEXT);
    const id = `c${number}`;
    this.save([...this.entries, { agentId, id, createdAt: new Date(this.now()).toISOString() }]);
    return { chat: this.view(agentId, id), created: true };
  }

  change(agentId, chatId, patch) {
    const e = this.entry(agentId, chatId);
    const next = e ? this.entries.map((x) => (x === e ? patch({ ...x }) : x)) : [...this.entries, patch({ agentId, id: chatId })];
    this.save(next);
  }

  rename(agentId, chatId, value) {
    const name = chatName(value);
    if (name === null) throw failure(400, BAD_CHAT_NAME_TEXT);
    if (this.get(agentId, chatId) === null) throw failure(404, NO_CHAT_TEXT);
    this.change(agentId, chatId, (e) => ({ ...e, name }));
    return this.get(agentId, chatId);
  }

  // drawer-tasks: the generated title, written once: never over a name the customer typed, never a second time, and
  // only for a visible chat. Returns whether it was written.
  setTitle(agentId, chatId, value) {
    const title = chatName(value);
    const e = this.entry(agentId, chatId);
    if (title === null || e?.name || e?.title || this.get(agentId, chatId) === null) return false;
    this.change(agentId, chatId, (x) => ({ ...x, title }));
    return true;
  }

  // drawer-tasks (Codex review): one title attempt per task, kept before the call, so a failed or lost call (a
  // restart) never brings a second one with a later run's words. Returns whether this caller may try.
  markTitleTried(agentId, chatId) {
    const e = this.entry(agentId, chatId);
    if (e?.name || e?.title || e?.titleTriedAt || this.get(agentId, chatId) === null) return false;
    this.change(agentId, chatId, (x) => ({ ...x, titleTriedAt: new Date(this.now()).toISOString() }));
    return true;
  }

  // drawer-2: how many title attempts this cell made since `sinceMs` (the backfill's hourly bound; kept in chats.json,
  // so a restart keeps the count).
  titleTriesSince(sinceMs) {
    return this.entries.filter((e) => typeof e.titleTriedAt === "string" && Date.parse(e.titleTriedAt) >= sinceMs).length;
  }

  // drawer-2: whether a task may still get a generated title (no typed name, no title, never tried).
  titleOpen(agentId, chatId) {
    const e = this.entry(agentId, chatId);
    return !(e?.name || e?.title || e?.titleTriedAt);
  }

  // task-first: pin (to the top of the list) and archive (out of the list, under Archived; a clean start never needs a
  // delete). Each is a boolean; anything else is refused.
  mark(agentId, chatId, { pinned, archived }) {
    if (this.get(agentId, chatId) === null) throw failure(404, NO_CHAT_TEXT);
    const at = new Date(this.now()).toISOString();
    this.change(agentId, chatId, (e) => {
      const next = { ...e };
      if (pinned === true) next.pinnedAt = e.pinnedAt ?? at; else if (pinned === false) delete next.pinnedAt;
      if (archived === true) next.archivedAt = e.archivedAt ?? at; else if (archived === false) delete next.archivedAt;
      return next;
    });
    return this.get(agentId, chatId);
  }

  // Delete hides the chat; its events stay in the log. Never the agent's only visible chat, never one with work going.
  hide(agentId, chatId, { busy = () => false } = {}) {
    const shown = this.get(agentId, chatId);
    if (shown === null) throw failure(404, NO_CHAT_TEXT);
    if (this.visibleChats(agentId).length <= 1) throw failure(409, LAST_CHAT_TEXT);
    if (busy(agentId, chatId)) throw failure(409, CHAT_BUSY_TEXT);
    this.change(agentId, chatId, (e) => ({ ...e, hiddenAt: new Date(this.now()).toISOString() }));
    return shown;
  }

  // Undo (7l): the chat shows again with its name and conversation. A purged one never comes back.
  unhide(agentId, chatId) {
    const e = this.entry(agentId, chatId);
    if (e?.purgedAt) throw failure(409, CHAT_GONE_TEXT);
    if (!e?.hiddenAt) return this.get(agentId, chatId);
    this.change(agentId, chatId, ({ hiddenAt: _hidden, ...rest }) => rest);
    return this.get(agentId, chatId);
  }

  // The 7l purge (24 h after the delete): gone from the list, search, summaries and every history for good. Its events
  // stay only in the append-only log; the entry keeps the id so it is never given again.
  purge(agentId, chatId) {
    this.change(agentId, chatId, (e) => ({ agentId: e.agentId, id: e.id, ...(e.createdAt ? { createdAt: e.createdAt } : {}), hiddenAt: e.hiddenAt ?? new Date(this.now()).toISOString(), purgedAt: new Date(this.now()).toISOString() }));
    try { this.onPurge?.(agentId, chatId); } catch { /* the chat is purged; a summary left behind goes at the next sweep */ }
  }

  // The conversation keys of every visible chat of the given agents (the summaries keep only these).
  visibleKeys(agentIds) {
    return agentIds.flatMap((agentId) => this.visibleChats(agentId).map((chatId) => convKey(agentId, chatId)));
  }
}

// ---- the customer routes (contract 7m) -------------------------------------------------------------
//   GET    /chat/agents/:id/chats                 -> { chats: ChatView[] }
//   POST   /chat/agents/:id/chats                 -> 201 ChatView (new) | 200 ChatView (the empty one) | 404 | 409
//   PATCH  /chat/agents/:id/chats/:chatId { name?, pinned?, archived? } -> ChatView | 400 | 404 (task-first: pin, archive)
//   DELETE /chat/agents/:id/chats/:chatId         -> 200 { deleted } | 404 | 409
const ROUTE = /^\/chat\/agents\/([^/]+)\/chats(?:\/([^/]+))?$/;
export function isChatsRoute(pathname) {
  return ROUTE.test(pathname);
}

function send(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(localizeBody(response, value)));
}

// `host`: the CellAgentHost (agents, chats, newChat, chatBusy); `del.chat`: the undoable delete (7l).
export async function chatsRoute(request, response, url, { host, readJson, del = null }) {
  try {
    const [, agentId, chatId] = ROUTE.exec(url.pathname);
    if (!AGENT_ID.test(agentId) || host.agents.get(agentId) === null) return send(response, 404, { error: "There is no agent with this id." });
    if (chatId === undefined) {
      if (request.method === "GET") return send(response, 200, { chats: host.chats.list(agentId) });
      if (request.method === "POST") {
        const { chat, created } = host.newChat(agentId, { by: "customer" });
        return send(response, created ? 201 : 200, chat);
      }
      return send(response, 405, { error: "method not allowed" });
    }
    if (!CHAT_ID.test(chatId)) return send(response, 404, { error: NO_CHAT_TEXT });
    if (request.method === "PATCH") {
      const body = await readJson(request);
      const flag = (value) => value === undefined || typeof value === "boolean";
      const marks = body?.pinned !== undefined || body?.archived !== undefined;
      if (marks && (!flag(body.pinned) || !flag(body.archived))) return send(response, 400, { error: BAD_CHAT_CHANGE_TEXT });
      if (body?.name !== undefined || !marks) host.chats.rename(agentId, chatId, body?.name);
      return send(response, 200, marks ? host.chats.mark(agentId, chatId, { pinned: body.pinned, archived: body.archived }) : host.chats.get(agentId, chatId));
    }
    if (request.method === "DELETE") {
      const busy = (a, c) => host.chatBusy(a, c);
      if (del?.chat) return send(response, 200, { deleted: del.chat(agentId, chatId, { busy }) });
      return send(response, 200, { deleted: null, chat: host.chats.hide(agentId, chatId, { busy }) });
    }
    return send(response, 405, { error: "method not allowed" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : Number.isInteger(error?.status) ? error.status : 500;
    return send(response, status, { error: status === 500 ? "internal server error" : error.message });
  }
}
