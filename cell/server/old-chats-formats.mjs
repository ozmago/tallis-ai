// One chat from an export, in any of the four shapes we read, as one plain shape (lane import-elsewhere, slice B):
//   { sourceId, title, messages: [{ role: "user" | "assistant", at: ms | null, text }], attachments }
// The shape is found from the chat's own keys, never from a name the customer types. Text only: attachments, images,
// tool calls, hidden system messages and reasoning are skipped (attachments are counted). Format notes we read:
// Superkikim/nexus-ai-chat-importer docs/architecture/providers (docs only; the code is GPL), gbrain transcripts ingest.
//   ChatGPT     { title, create_time, current_node, mapping: { id: { parent, children, message: { author: { role },
//               content: { content_type, parts }, create_time, metadata } } } }: the kept branch runs from current_node
//               up through parent (an edited message leaves a side branch, which is not kept).
//   Claude      { uuid, name, created_at, chat_messages: [{ sender: human | assistant, text, content: [{ type, text }],
//               created_at, attachments, files }] }
//   Grok        { conversation: { id, title, create_time }, responses: [{ response: { sender, message, create_time } }] }
//   Perplexity  { context_uuid, context_title, created_at, entries: [{ query, answer, created_at }] }

export const SERVICES = Object.freeze(["chatgpt", "claude", "grok", "perplexity"]);

export function serviceOf(chat) {
  if (!chat || typeof chat !== "object" || Array.isArray(chat)) return null;
  if (chat.mapping && typeof chat.mapping === "object") return "chatgpt";
  if (Array.isArray(chat.chat_messages)) return "claude";
  if (Array.isArray(chat.responses) && chat.conversation && typeof chat.conversation === "object") return "grok";
  if (Array.isArray(chat.entries) && ("context_uuid" in chat || "context_title" in chat)) return "perplexity";
  return null;
}

const str = (v) => (typeof v === "string" ? v : "");
// A time from seconds (ChatGPT), an ISO text (Claude, Perplexity) or Mongo's { $date: { $numberLong } } (Grok).
// Only a time between 1990 and 2100 counts (review f4: 1e100 would break every date shown later).
const MIN_MS = Date.UTC(1990, 0, 1), MAX_MS = Date.UTC(2100, 0, 1);
const inRange = (ms) => (Number.isFinite(ms) && ms >= MIN_MS && ms < MAX_MS ? ms : null);
export function timeOf(v) {
  if (typeof v === "number" && Number.isFinite(v)) return inRange(v > 1e11 ? Math.round(v) : Math.round(v * 1000));
  if (typeof v === "string" && v) { const t = Date.parse(v); return Number.isNaN(t) ? null : inRange(t); }
  if (v && typeof v === "object") {
    const d = v.$date ?? v.date;
    if (d && typeof d === "object" && d.$numberLong !== undefined) return timeOf(Number(d.$numberLong));
    return timeOf(d);
  }
  return null;
}
const clean = (t) => str(t).replace(/\r\n?/g, "\n").trim();

function chatgpt(chat) {
  const mapping = chat.mapping;
  let attachments = 0;
  // The kept branch: from current_node up to the root. Without current_node, the newest leaf.
  const has = (id) => typeof id === "string" && Object.hasOwn(mapping, id);   // never an inherited name (__proto__)
  let node = has(chat.current_node) ? chat.current_node : null;
  if (!node) {
    let best = null, bestAt = -1;
    for (const [id, n] of Object.entries(mapping)) {
      if (Array.isArray(n?.children) && n.children.length) continue;
      const at = timeOf(n?.message?.create_time) ?? 0;
      if (at >= bestAt) { best = id; bestAt = at; }
    }
    node = best;
  }
  const branch = [];
  const seen = new Set();
  while (has(node) && !seen.has(node) && branch.length < 100_000) {
    seen.add(node);
    branch.push(mapping[node]);
    node = mapping[node].parent;
  }
  const messages = [];
  for (const n of branch.reverse()) {
    const m = n?.message;
    if (!m) continue;
    const role = m.author?.role;
    if (role !== "user" && role !== "assistant") continue;
    if (m.metadata?.is_visually_hidden_from_conversation) continue;
    const content = m.content ?? {};
    if (Array.isArray(m.metadata?.attachments)) attachments += m.metadata.attachments.length;
    if (content.content_type !== "text" && content.content_type !== "multimodal_text") continue;
    const parts = Array.isArray(content.parts) ? content.parts : [];
    const text = parts.map((p) => { if (typeof p === "string") return p; attachments += 1; return ""; }).filter(Boolean).join("\n");
    if (clean(text)) messages.push({ role, at: timeOf(m.create_time), text: clean(text) });
  }
  return { sourceId: str(chat.id ?? chat.conversation_id), title: clean(chat.title), at: timeOf(chat.create_time), messages, attachments };
}

function claude(chat) {
  let attachments = 0;
  const messages = [];
  for (const m of chat.chat_messages) {
    if (!m || typeof m !== "object") continue;
    const role = m.sender === "human" ? "user" : m.sender === "assistant" ? "assistant" : null;
    if (!role) continue;
    attachments += (Array.isArray(m.attachments) ? m.attachments.length : 0) + (Array.isArray(m.files) ? m.files.length : 0);
    const blocks = Array.isArray(m.content) ? m.content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text) : [];
    const text = clean(blocks.length ? blocks.join("\n") : m.text);
    if (text) messages.push({ role, at: timeOf(m.created_at), text });
  }
  return { sourceId: str(chat.uuid), title: clean(chat.name), at: timeOf(chat.created_at), messages, attachments };
}

function grok(chat) {
  let attachments = 0;
  const messages = [];
  for (const r of chat.responses) {
    const m = r?.response ?? r;
    if (!m || typeof m !== "object") continue;
    const sender = str(m.sender).toLowerCase();
    const role = sender === "human" || sender === "user" ? "user" : sender === "assistant" ? "assistant" : null;
    if (!role) continue;
    if (Array.isArray(m.file_attachments)) attachments += m.file_attachments.length;
    const text = clean(m.message);
    if (text) messages.push({ role, at: timeOf(m.create_time), text });
  }
  messages.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const c = chat.conversation;
  return { sourceId: str(c.id ?? c._id), title: clean(c.title), at: timeOf(c.create_time), messages, attachments };
}

function perplexity(chat) {
  const messages = [];
  for (const e of chat.entries) {
    if (!e || typeof e !== "object") continue;
    const at = timeOf(e.created_at);
    if (clean(e.query)) messages.push({ role: "user", at, text: clean(e.query) });
    if (clean(e.answer)) messages.push({ role: "assistant", at, text: clean(e.answer) });
  }
  return { sourceId: str(chat.context_uuid), title: clean(chat.context_title), at: timeOf(chat.created_at), messages, attachments: 0 };
}

const READERS = { chatgpt, claude, grok, perplexity };

// A parsed chat element -> { service, chat } or null when it is none of our shapes.
export function readChat(element) {
  const service = serviceOf(element);
  if (!service) return null;
  return { service, chat: READERS[service](element) };
}

// Which files of an export hold chats: ChatGPT's and Claude's conversations.json (or ChatGPT's split
// conversations-NNN.json), Grok's prod-grok-backend.json, Perplexity's conversations-<date>-<hash>.json.
export const CHAT_FILE = /(^|\/)(conversations(-[A-Za-z0-9_-]+)?|prod-grok-backend)\.json$/i;
