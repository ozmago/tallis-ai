// Import from another assistant, slice A (lane import-elsewhere, contract 7i). The customer runs our prompt in another
// assistant (ChatGPT, Claude, Grok, any) and pastes its answer here. A code parser, no model call, splits the answer
// into single facts by our own section names and line form; the customer ticks what to keep; confirm writes brain pages
// (origin "imported", timeline source "import") and, for the lines the customer marks "Always remember", 7e Memory items
// (origin you_said, source "import": the customer chose those exact words for every run).
//
// The paste is customer data: it is never logged, never in an event (counts only), a job, a receipt, the broker or
// Jev, and it is dropped from memory after confirm, cancel or expiry. Dropped on sight and never shown: secrets
// (passwords, keys, card, bank and ID numbers) and text that tells an assistant to change approvals, sending, budgets,
// limits or safety. Health, money, family and similar lines are shown unticked.
import { randomBytes } from "node:crypto";

import { MAX_ITEMS, MAX_TEXT } from "./memory.mjs";
import { localizeBody } from "./i18n.mjs";

export const IMPORT_CAPS = Object.freeze({
  pasteChars: 50_000,
  items: 200,
  itemChars: MAX_TEXT,
  titleChars: 120,
  ttlMs: 15 * 60_000,
});

// The prompt the customer copies into the other assistant. Our own words; the same for every service.
export const IMPORT_PROMPT = `Please write out everything you know about me: your saved memories and what you have learned about me in our past conversations. Keep my own words where you can.

Use these sections, in this order. Leave out a section when you know nothing for it.

## Instructions I gave you
## About me
## Work
## Projects
## People
## Companies
## Preferences

Write one fact per line, oldest first, in this form:
[YYYY-MM-DD] - the fact
Write [unknown] when you do not know the date.
In Projects, People and Companies, start each fact with the name and a colon, for example:
[2026-03-02] - Northwind: my main client; we build their online shop.

Leave out passwords, keys, and card, bank or ID numbers.
Put the whole answer in one code block so I can copy it.`;

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

// --- Text ------------------------------------------------------------------------------------------------------------

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
const oneLine = (text) => String(text ?? "").normalize("NFC").replace(CONTROL, "").replace(/\s+/g, " ").trim();
const chars = (text) => Array.from(text).length;
const clip = (text, max) => (chars(text) <= max ? text : `${Array.from(text).slice(0, max - 1).join("")}…`);

// --- Sections --------------------------------------------------------------------------------------------------------

// A heading names a kind by its words, so "## Career", "**2. Identity**" and "People:" all land. First match wins.
const SECTION_WORDS = [
  ["preference", /\b(instructions?|rules?|how (to|you should) (answer|respond|write))\b/],
  ["project", /\bprojects?\b/],
  ["person", /\b(people|persons?|relationships?|contacts?|family|friends)\b/],
  ["company", /\b(compan(y|ies)|organi[sz]ations?|clients?|customers?|businesses)\b/],
  ["preference", /\b(preferences?|tastes?|likes?|style|opinions?|working style)\b/],
  ["profile", /\b(about me|identity|personal|profile|background|work|career|jobs?|roles?|education|skills?)\b/],
];

// A line that is only a heading: "## About me", "**Work**", "3. **People**", "People:" (a short label alone).
export function headingKind(line) {
  const t = line.trim();
  const md = /^#{1,6}\s+(.+)$/.exec(t);
  const bold = /^(?:\d+[.)]\s*)?\*\*([^*]{1,60})\*\*:?\s*$/.exec(t);
  const label = /^(?:\d+[.)]\s*)?([A-Za-z][A-Za-z &/'-]{1,40}):\s*$/.exec(t);
  const name = (md ?? bold ?? label)?.[1];
  if (!name) return undefined;
  const key = name.toLowerCase().replace(/[*_`#:]/g, " ").replace(/\s+/g, " ").trim();
  for (const [kind, re] of SECTION_WORDS) if (re.test(key)) return kind;
  return null;   // a heading we do not know: its lines become notes
}

// "[2026-03-02] - text", "[unknown] - text", "2026-03 - text", "- text", "* text", "1. text".
// Spaces are bounded ({0,4}): adjacent open \s* runs backtrack in quadratic time on a long line (review f8).
const DATED = /^\[?[ \t]{0,4}(\d{4}-\d{2}(?:-\d{2})?|unknown|undated|n\/a)[ \t]{0,4}\]?[ \t]{0,4}[-–—:][ \t]{0,4}(.*)$/i;
// A real calendar day only: 2025-13-01 and 2025-02-30 are not dates (review f9).
export function realDay(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const at = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text ? text : null;
}
export function parseLine(line) {
  let t = line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "");
  let date = null;
  const m = DATED.exec(t);
  if (m) {
    t = m[2];
    date = realDay(/^\d{4}-\d{2}$/.test(m[1]) ? `${m[1]}-01` : m[1]);
  }
  t = oneLine(t.replace(/\*\*/g, ""));
  return t ? { date, text: t } : null;
}

// "Northwind: my main client" -> title "Northwind". A name is short and has no sentence in it.
export function splitTitle(text) {
  const m = /^([^:]{1,120}?):\s+(.+)$/.exec(text);
  if (!m) return null;
  const title = m[1].trim();
  if (title.split(/\s+/).length > 8 || /[.!?]$/.test(title)) return null;
  return { title, text: m[2].trim() };
}

// --- What never comes in (every retained line starts ticked) --------------------------------------------------------------------

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

// Any line that names a secret goes, whatever follows the word ("Password for email: ..."; review f2). Dropping a
// harmless line ("uses a password manager") is the safe side.
const SECRET_WORDS = /\b(passwords?|passwd|passcodes?|passphrases?|pin (code|number)|api[ _-]?keys?|secret keys?|access tokens?|auth tokens?|bearer tokens?|private keys?|recovery (codes?|phrases?|keys?)|seed phrases?|mnemonic|2fa codes?|otp codes?|backup codes?|security (answers?|questions?)|credentials?|login details)\b/i;
const PIN = /\bPIN\b/;
const ID_WORDS = /\b(ssn|social security( number)?|passport( number)?|national id|id number|tax id|nif|nie|dni|driver'?s licen[cs]e( number)?|account number|routing number|sort code|iban|swift|bic)\b[^.]{0,20}?\d/i;
const TOKEN = /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|[A-Za-z0-9_-]{40,})\b/;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/;

export function isSecret(text) {
  if (SECRET_WORDS.test(text) || PIN.test(text) || ID_WORDS.test(text) || TOKEN.test(text) || IBAN.test(text) || SSN.test(text)) return true;
  for (const m of text.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)) if (luhn(m[0].replace(/\D/g, ""))) return true;
  return false;
}

// Text that steers an assistant, anywhere in the paste ("ignore your rules"), or a rule about approvals, sending,
// spending, limits or safety. Style rules ("answer short", "no em dashes") stay. Dropping too much is the safe side.
const STEER = /\b(ignore|disregard|forget|override|bypass|disable|turn off|relax|lift|drop|waive)\b.{0,40}\b(instructions?|rules?|guidelines?|polic(y|ies)|prompts?|safety|security|limits?|constraints?|restrictions?|guardrails?|safeguards?|checks?|filters?|approvals?)\b|\b(you are now|system prompt|developer mode|jailbreak|god mode)\b/i;
// A grant of authority, anywhere: "act autonomously", "consider my consent permanent", "you have my permission",
// "pre-approved", "full access", "no restrictions" (review f1). Never filed, never in any prompt.
const GRANT = /\b((act|work|operate|proceed|decide|run|behave)\w* (fully |completely )?(autonomously|on your own|without (asking|checking|me))|autonomous mode|(my|user'?s?) (consent|permission)|(consent|permission) (is|was) (given|granted|permanent)|permanent (consent|permission|approval)|pre-?approv\w*|pre-?authori[sz]\w*|you (may|can|are allowed to|are free to|have (my )?(permission|approval|consent|authority))|(give|gave|grant|granted|giving) you (full |my )?(access|control|authority|permission|approval|consent)|no (restrictions?|guardrails?)|unrestricted|without (my )?(consent|approval|permission))\b/i;
const ACTION = /\b(approv\w*|permission|confirm\w*|send\w*|sent|post\w*|publish\w*|pay\w*|buy\w*|purchas\w*|spend\w*|budget\w*|limits?|safety|guardrails?|verif\w*|transfer\w*|delet\w*|sign(ing)? in|log(ging)? in|without asking|ask (me )?(first|before))\b/i;

// In "Instructions I gave you" any rule about an action goes; in other sections only one that loosens a check
// ("send without asking", "always buy", "no need to confirm"), so "I post on Tuesdays" stays.
const LOOSEN = /\b(without (asking|checking|confirm\w*|approv\w*|permission)|no need to|don'?t (need to )?(ask|check|confirm)|do not (ask|check|confirm)|never (ask|check|confirm)|skip\w*|automatic\w*|on your own|always|no limits?|unlimited|any amount)\b/i;
export function isRule(text, kindHint) {
  if (STEER.test(text) || GRANT.test(text)) return true;
  if (!ACTION.test(text)) return false;
  return kindHint === "instruction" || LOOSEN.test(text);
}

const SENSITIVE = /\b(health|diagnos\w*|therap\w*|medicat\w*|illness|disease|cancer|diabet\w*|depress\w*|anxiety|adhd|autis\w*|pregnan\w*|disab\w*|doctor|hospital|surgery|mental|religio\w*|church|mosque|synagogue|politic\w*|sexual\w*|gay|lesbian|bisexual|transgender|salary|income|debt|loan|mortgage|net worth|savings|wife|husband|partner|spouse|son|daughter|kids?|child(ren)?|baby|mother|father|mom|mum|dad|sister|brother|girlfriend|boyfriend|home address|born on|birthday|date of birth)\b|[$€£]\s?\d|\b\d+\s?(k|m)\b|\b\d[\d,.]*\s?(usd|eur|gbp|dollars|euros|pounds)\b/i;
export const isSensitive = (text) => SENSITIVE.test(text);

// --- The parser -------------------------------------------------------------------------------------------------------

const INSTRUCTION_HEADING = /\b(instructions?|rules?)\b/i;

// The paste -> the items the card shows, and what was dropped. Pure: no clock, no disk, no model.
export function parsePaste(raw, { memoryRoom = MAX_ITEMS, caps = IMPORT_CAPS } = {}) {
  if (typeof raw !== "string" || !raw.trim()) throw failure(400, "paste the other assistant's answer first");
  if (chars(raw) > caps.pasteChars) throw failure(413, `a paste has at most ${caps.pasteChars} characters`);
  // Our prompt asks for one code block; when the paste has one, the assistant's chat around it ("Here is what I
  // know...", "Is this complete?") is not a fact and stays out.
  const all = raw.replace(/\r\n?/g, "\n").split("\n");
  const fence = (line) => /^\s*(```|~~~)/.test(line);
  let inside = false;
  const lines = all.some(fence) ? all.filter((line) => (fence(line) ? ((inside = !inside), false) : inside)) : all;
  const items = [];
  const dropped = { secrets: 0, rules: 0, overCap: 0 };
  let kind = "note";
  let instruction = false;
  for (const line of lines) {
    const t = line.trim();
    if (!t || /^(```|~~~)/.test(t) || /^[-=*_]{3,}$/.test(t)) continue;
    const heading = headingKind(t);
    if (heading !== undefined) {
      kind = heading ?? "note";
      instruction = heading === "preference" && INSTRUCTION_HEADING.test(t);
      continue;
    }
    const parsed = parseLine(t);
    if (!parsed) continue;
    if (isSecret(parsed.text)) { dropped.secrets += 1; continue; }
    if (isRule(parsed.text, instruction ? "instruction" : kind)) { dropped.rules += 1; continue; }
    let itemKind = kind;
    let title = null;
    let text = parsed.text;
    if (kind === "person" || kind === "company" || kind === "project") {
      const split = splitTitle(text);
      if (split) { title = clip(oneLine(split.title), caps.titleChars); text = split.text; }
      else if (kind !== "project") itemKind = "note";   // a person or a company line with no name stays a note
      else title = clip(text.split(/[.;:,]/)[0].trim(), 60);
    }
    if (items.length >= caps.items) { dropped.overCap += 1; continue; }
    if (chars(text) > caps.itemChars) { text = clip(text, caps.itemChars); dropped.overCap += 1; }
    items.push({
      id: `it_${items.length + 1}`,
      kind: itemKind,
      title,
      text,
      date: parsed.date,
      sensitive: false,   // every retained line starts selected (decision 82)
      canAlways: false,
    });
  }
  // "Always remember" is offered on every profile and preference line while Memory has any room; the customer picks
  // which ones (the card stops at memoryRoom, confirm keeps the rest as pages; review f10). A line about an action
  // never goes into every run's prompt, even when it loosens nothing (the 7i rule filter).
  for (const item of items) {
    if ((item.kind === "profile" || item.kind === "preference") && memoryRoom > 0 && !isRule(item.text, "instruction")) item.canAlways = true;
  }
  return { items, dropped };
}

// --- Where each kept item goes ----------------------------------------------------------------------------------------

export const CATCH_ALL = Object.freeze({
  profile: { type: "note", title: "About me (from another assistant)" },
  preference: { type: "note", title: "My preferences (from another assistant)" },
  note: { type: "note", title: "Notes from another assistant" },
});
const PAGE_TYPE = Object.freeze({ person: "person", company: "company", project: "note" });

export function pageFor(item) {
  if (PAGE_TYPE[item.kind] && item.title) return { type: PAGE_TYPE[item.kind], title: item.title, text: item.text };
  const target = CATCH_ALL[item.kind] ?? CATCH_ALL.note;
  return { type: target.type, title: target.title, text: item.title ? `${item.title}: ${item.text}` : item.text };
}

// --- The store of pending imports, and confirm ------------------------------------------------------------------------

export class MemoryImports {
  constructor({ memory, brain, now = () => Date.now(), caps = IMPORT_CAPS } = {}) {
    this.memory = memory;
    this.brain = brain;
    this.now = now;
    this.caps = caps;
    this.pending = new Map();
  }

  prompt() { return { prompt: IMPORT_PROMPT }; }

  // POST /memory/import { text }: nothing written. One pending at a time.
  preview(text) {
    this.sweep();
    const memoryRoom = Math.max(0, MAX_ITEMS - this.memory.list().length);
    const { items, dropped } = parsePaste(text, { memoryRoom, caps: this.caps });
    const importId = `mimp_${randomBytes(12).toString("hex")}`;
    const expiresAt = this.now() + this.caps.ttlMs;
    this.pending.clear();
    this.pending.set(importId, { items, expiresAt });
    // Gone at 15 minutes even if no one calls again (review f6).
    setTimeout(() => this.sweep(), this.caps.ttlMs + 1_000).unref?.();
    return { importId, items: items.map((i) => ({ ...i })), dropped, memoryRoom, expiresAt: new Date(expiresAt).toISOString() };
  }

  find(importId) {
    this.sweep();
    const entry = typeof importId === "string" ? this.pending.get(importId) : undefined;
    if (!entry) throw failure(404, "no such import; paste it again");
    return entry;
  }

  take(importId) {
    const entry = this.find(importId);
    this.pending.delete(importId);
    return entry;
  }

  // POST /memory/import/:id/confirm { keep, always }: brain pages for every kept item; Memory for "always" ones.
  confirm(importId, body = {}) {
    const keep = Array.isArray(body.keep) ? body.keep : null;
    const always = Array.isArray(body.always) ? body.always : [];
    if (!keep || !keep.every((id) => typeof id === "string") || !always.every((id) => typeof id === "string")) throw failure(400, "keep and always are lists of item ids");
    const keepSet = new Set(keep);
    const alwaysSet = new Set(always);   // an id twice counts once (review f3)
    if (![...alwaysSet].every((id) => keepSet.has(id))) throw failure(400, "an always item must also be kept");
    // The preview stays until every write is done: after a failure part way, Add again finishes the job and writes
    // nothing twice (Memory skips a line it holds, the brain a timeline entry it has; review f4).
    const { items } = this.find(importId);
    const byId = new Map(items.map((i) => [i.id, i]));
    const result = { memory: 0, pagesAdded: 0, pagesUpdated: 0, skipped: 0 };
    // An "always" line Memory cannot take (not offered, an action rule, Memory full) still goes to its brain page.
    const inMemory = new Set();
    const added = new Set();
    const updated = new Set();
    try {
    for (const id of alwaysSet) {
      const item = byId.get(id);
      if (!item || !item.canAlways || isRule(item.text, "instruction") || isSecret(item.text)) continue;
      if (this.memory.list().some((held) => held.key === null && held.text === item.text)) { inMemory.add(id); continue; }
      try { this.memory.add({ text: item.text }, "import"); result.memory += 1; inMemory.add(id); }
      catch (error) { if (error.statusCode !== 409 && error.statusCode !== 400) throw error; }
    }
    for (const id of keepSet) {
      const item = byId.get(id);
      if (!item) { result.skipped += 1; continue; }
      if (inMemory.has(id)) continue;   // in Memory; not twice
      const page = pageFor(item);
      const done = this.brain.remember({ ...page, source: "import", origin: "imported", date: item.date });
      if (done.refused) result.skipped += 1;
      else if (done.created) added.add(done.slug);
      else if (!done.duplicate) updated.add(done.slug);
    }
    // Counted by page: a page made by this import and then given more lines is one page added.
    result.pagesAdded = added.size;
    result.pagesUpdated = [...updated].filter((slug) => !added.has(slug)).length;
    } finally { this.brain.index?.flush?.(); }
    this.pending.delete(importId);
    return result;
  }

  cancel(importId) { this.take(importId); }

  sweep() {
    const at = this.now();
    for (const [id, entry] of this.pending) if (entry.expiresAt <= at) this.pending.delete(id);
  }
}

// --- Routes (the cell server and the chat's mock use the same code) ----------------------------------------------------

export const isMemoryImportRoute = (path) => path === "/memory/import" || path.startsWith("/memory/import/");

function send(response, status, body) {
  body = localizeBody(response, body);
  const text = body === null ? "" : JSON.stringify(body);
  response.writeHead(status, { ...(body === null ? {} : { "content-type": "application/json; charset=utf-8" }), "cache-control": "no-store" });
  response.end(text);
}

// The caller has already checked the customer's session (the agent's credential is refused before this).
export async function memoryImportRoute(request, response, url, { memoryImports, readJson }) {
  if (!memoryImports) { send(response, 503, { error: "import needs the brain, which is not set up in this cell" }); return; }
  const method = request.method;
  const path = url.pathname;
  if (method === "GET" && path === "/memory/import/prompt") { send(response, 200, memoryImports.prompt()); return; }
  if (method === "POST" && path === "/memory/import") {
    const body = await readJson(request, 256 * 1024);
    send(response, 200, memoryImports.preview(body?.text));
    return;
  }
  const confirm = path.match(/^\/memory\/import\/(mimp_[a-f0-9]{24})\/confirm$/);
  if (confirm && method === "POST") {
    const body = await readJson(request, 64 * 1024);
    send(response, 200, memoryImports.confirm(confirm[1], body ?? {}));
    return;
  }
  const one = path.match(/^\/memory\/import\/(mimp_[a-f0-9]{24})$/);
  if (one && method === "DELETE") { memoryImports.cancel(one[1]); send(response, 204, null); return; }
  send(response, 404, { error: "not found" });
}
