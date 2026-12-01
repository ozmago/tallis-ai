// i18n-es (lane i18n-es, 2026-10-14): the words the cell itself shows a customer, in the customer's language.
//
// One catalog per language in ./locales/<code>.mjs, found by reading the folder: a new language is one new file. Each
// exports { keys, texts }:
// - keys: the cell's own words by key ("live.keyboard": "Keyboard"); a language without a key shows English.
// - texts: translations of fixed English sentences other parts put into what the chat shows (the runner's and the
//   broker's lines, the cell's errors), keyed by the English sentence. {name} stands for a part that varies; its value
//   is kept as it is. A sentence with no entry stays as it is (Tallis's own answers are already in the customer's
//   language: the LANGUAGE line). Placeholders: {n}, {n2}... a number; {site}, {host}, {page}, {url}, {address}, {id}
//   one word without spaces; a name ending in "Text" ({reasonText}) is itself a fixed sentence, localized in turn;
//   {country}, {country2}... a country's English name, shown in the target language; any other name, any text (or none).
// Nothing here changes what is stored: the event log and every record stay English; words change on the way out.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LOCALES_DIR = fileURLToPath(new URL("./locales/", import.meta.url));
const CODE_FILE = /^([a-z]{2,3})\.mjs$/;
const WORD = new Set(["site", "host", "page", "url", "address", "id"]);
// The most sentences one template may span when a text is read sentence by sentence.
const SPAN = 4;
const CACHE_MAX = 4000;

// {country}, {country2}...: a country's English name (Intl's), shown in the target language ("Spain" -> "España"); a
// name Intl does not know stays as it is (exit-country lane).
const COUNTRY = /^country\d*$/;
let englishCountries = null;
export function countryIn(lang, english) {
  if (!englishCountries) {
    englishCountries = new Map();
    const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
    for (let a = 65; a <= 90; a += 1) for (let b = 65; b <= 90; b += 1) {
      const code = String.fromCharCode(a, b);
      let name;
      try { name = names.of(code); } catch { name = undefined; }
      if (name && !englishCountries.has(name)) englishCountries.set(name, code);
    }
  }
  const code = englishCountries.get(english);
  if (!code) return english;
  try { return new Intl.DisplayNames([lang], { type: "region", fallback: "none" }).of(code) ?? english; } catch { return english; }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The policy's en-GB UTC reset date, formatted only on output. Never parse arbitrary prose or normalize invalid dates.
function utcDateTimeIn(lang, value) {
  const match = /^(\d{1,2}) ([A-Za-z]+) (\d{4}), (\d{2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const [, day, month, year, hour, minute] = match;
  const english = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });
  const monthIndex = Array.from({ length: 12 }, (_, index) => english.format(new Date(Date.UTC(2000, index, 1)))).indexOf(month);
  if (monthIndex < 0) return value;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), monthIndex, Number(day));
  date.setUTCHours(Number(hour), Number(minute), 0, 0);
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== monthIndex || date.getUTCDate() !== Number(day)
    || date.getUTCHours() !== Number(hour) || date.getUTCMinutes() !== Number(minute)) return value;
  try { return new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(date); }
  catch { return value; }
}

function placeholderPattern(name) {
  if (/^n\d*$/.test(name)) return "(\\d+(?:[.,]\\d+)?)";
  if (WORD.has(name.replace(/\d+$/, ""))) return "(\\S+)";
  return "([\\s\\S]*?)";
}

// One template entry: its anchored pattern, its placeholder names, the longest literal part (a quick test before the
// pattern) and its translation.
function compile(english, translated) {
  const names = [];
  const literals = [];
  let source = "^";
  let last = 0;
  for (const match of english.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)) {
    const literal = english.slice(last, match.index);
    literals.push(literal);
    source += escapeRegExp(literal) + placeholderPattern(match[1]);
    names.push(match[1]);
    last = match.index + match[0].length;
  }
  literals.push(english.slice(last));
  source += `${escapeRegExp(english.slice(last))}$`;
  const anchor = literals.reduce((a, b) => (b.length > a.length ? b : a), "");
  return { pattern: new RegExp(source), names, anchor, translated, weight: literals.join("").length };
}

class Language {
  constructor(code, catalog) {
    this.code = code;
    this.keys = catalog.keys ?? {};
    this.exact = new Map();
    this.templates = [];
    for (const [english, translated] of Object.entries(catalog.texts ?? {})) {
      if (typeof translated !== "string") continue;
      if (/\{[A-Za-z][A-Za-z0-9]*\}/.test(english)) this.templates.push(compile(english, translated));
      else this.exact.set(english, translated);
    }
    // The most specific template first (the longest fixed words).
    this.templates.sort((a, b) => b.weight - a.weight);
    this.cache = new Map();
  }

  // The translation of one whole piece of text, or null.
  match(text, depth = 0) {
    const exact = this.exact.get(text);
    if (exact !== undefined) return exact;
    for (const template of this.templates) {
      if (template.anchor && !text.includes(template.anchor)) continue;
      const found = template.pattern.exec(text);
      if (!found) continue;
      // A name used twice must catch the same words both times (review F1: "alpha.example ... beta.example" never reads
      // as one site twice): otherwise this template does not fit the text.
      const raw = {};
      let fits = true;
      template.names.forEach((name, index) => {
        const value = found[index + 1];
        if (name in raw && raw[name] !== value) fits = false;
        raw[name] = value;
      });
      if (!fits) continue;
      const values = {};
      for (const [name, value] of Object.entries(raw)) {
        values[name] = name === "utcDateTime" ? utcDateTimeIn(this.code, value)
          : name.endsWith("Text") && depth < 3 ? this.inner(value, depth + 1) : COUNTRY.test(name) ? countryIn(this.code, value) : value;
      }
      return template.translated.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (all, name) => (name in values ? values[name] : all));
    }
    return null;
  }

  // A sentence inside a template ("Stopped: {reasonText}."): as a whole, or with the period its template cut off.
  inner(value, depth) {
    const whole = this.match(value, depth) ?? this.match(value.trim(), depth);
    if (whole !== null) return whole;
    if (!/[.!?]$/.test(value)) {
      const dotted = this.match(`${value}.`, depth);
      if (dotted !== null) return dotted.replace(/\.$/, "");
      const read = this.sentences(`${value}.`, depth);
      return read.endsWith(".") ? read.slice(0, -1) : read;
    }
    return this.sentences(value, depth);
  }

  // A line read sentence by sentence: the longest run of sentences (at most SPAN) that matches an entry, in order.
  sentences(line, depth = 0) {
    const parts = line.split(/((?<=[.!?])\s+)/);
    const sentences = [];
    for (let index = 0; index < parts.length; index += 2) sentences.push({ text: parts[index], gap: parts[index + 1] ?? "" });
    if (sentences.length < 2) return line;
    let out = "";
    let index = 0;
    while (index < sentences.length) {
      let done = false;
      for (let span = Math.min(SPAN, sentences.length - index); span >= 1; span -= 1) {
        const run = sentences.slice(index, index + span);
        const text = run.map((s, i) => s.text + (i < run.length - 1 ? s.gap : "")).join("");
        const found = text ? this.match(text, depth) : null;
        if (found !== null) {
          out += found + run[run.length - 1].gap;
          index += span;
          done = true;
          break;
        }
      }
      if (!done) { out += sentences[index].text + sentences[index].gap; index += 1; }
    }
    return out;
  }

  localize(text) {
    if (typeof text !== "string" || text === "") return text;
    const cached = this.cache.get(text);
    if (cached !== undefined) return cached;
    let out = this.match(text);
    if (out === null) {
      out = text.split(/(\n+)/).map((piece, index) => {
        if (index % 2 === 1 || piece.trim() === "") return piece;
        return this.match(piece) ?? this.sentences(piece);
      }).join("");
    }
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(text, out);
    return out;
  }
}

export class I18n {
  // catalogs: { en: { keys, texts }, es: { keys, texts }, ... }
  constructor(catalogs) {
    this.english = catalogs.en?.keys ?? {};
    this.languages = new Map();
    for (const [code, catalog] of Object.entries(catalogs)) {
      if (code !== "en") this.languages.set(code, new Language(code, catalog));
    }
  }

  // The languages with a catalog (English always).
  codes() { return ["en", ...this.languages.keys()]; }

  // The code a page says it is in: the customer's when there is a catalog for it, else English.
  pageLang(lang) { return this.languages.has(lang) ? lang : "en"; }

  t(lang, key, vars = {}) {
    const own = this.languages.get(lang)?.keys?.[key];
    const text = typeof own === "string" ? own : this.english[key] ?? key;
    return text.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (all, name) => (name in vars ? String(vars[name]) : all));
  }

  localizeText(lang, text) {
    const language = this.languages.get(lang);
    return language ? language.localize(text) : text;
  }
}

// Loads every catalog in `dir` (default ./locales). English comes from that folder's en.mjs.
export async function loadI18n(dir = LOCALES_DIR) {
  const catalogs = {};
  for (const name of readdirSync(dir).sort()) {
    const code = CODE_FILE.exec(name)?.[1];
    if (!code) continue;
    const module = await import(pathToFileURL(join(dir, name)).href);
    const catalog = module.default ?? module;
    catalogs[code] = { keys: catalog.keys ?? {}, texts: catalog.texts ?? {} };
  }
  return new I18n(catalogs);
}

export const i18n = await loadI18n();
export const t = (lang, key, vars) => i18n.t(lang, key, vars);
export const localizeText = (lang, text) => i18n.localizeText(lang, text);

// The customer's language as the LanguageStore keeps it, read again only when its file changed (one stat a call).
export function languageReader(store) {
  if (!store || typeof store.get !== "function") return () => null;
  let seen = null;
  let lang = null;
  return () => {
    let stamp = "none";
    try { const info = statSync(store.file); stamp = `${info.mtimeMs}:${info.size}:${info.ino}`; } catch { /* none yet */ }
    if (stamp !== seen) {
      seen = stamp;
      try { lang = store.get().lang; } catch { lang = null; }
    }
    return lang;
  };
}

// The language a response speaks in (set once per request by the server), for the send helpers of every route.
const responseLanguage = new WeakMap();
const responseI18n = new WeakMap();
export function setResponseLanguage(response, lang, catalogs = i18n) {
  if (response && typeof response === "object") {
    responseLanguage.set(response, lang ?? null);
    responseI18n.set(response, catalogs);
  }
}
export const languageOf = (response) => (response && typeof response === "object" ? responseLanguage.get(response) ?? null : null);
export const i18nOf = (response) => (response && typeof response === "object" ? responseI18n.get(response) ?? i18n : i18n);

// A JSON answer on its way out: a customer-visible `error` string in the response's language. Anything else is as given.
export function localizeBody(response, value) {
  const lang = languageOf(response);
  if (lang === null || lang === "en" || !value || typeof value !== "object" || typeof value.error !== "string") return value;
  const error = i18nOf(response).localizeText(lang, value.error);
  return error === value.error ? value : { ...value, error };
}

// The words of one chat event the chat shows, in `lang`; the event itself (the stored log) is never changed.
const SHOWN = {
  agent_message: ["text"],
  help_needed: ["reason"],
  stopped: ["reason"],
  site_stopped: ["reason"],
  site_allow_needed: ["reason"],
  recheck: ["line", "why"],
  routine: ["line"],
  email_received: ["note"],
};
export function localizeEvent(lang, event, catalogs = i18n) {
  if (lang === null || lang === "en" || !event || typeof event !== "object") return event;
  if (!catalogs.languages.has(lang)) return event;
  const tr = (value) => (typeof value === "string" ? catalogs.localizeText(lang, value) : value);
  let out = event;
  const set = (field, value) => {
    if (value === out[field]) return;
    if (out === event) out = { ...event };
    out[field] = value;
  };
  for (const field of SHOWN[event.type] ?? []) set(field, tr(event[field]));
  if (event.type === "approval_needed") {
    // The broker's words for the card (a policy reason, a warning); the agent's own words are passed on as they are.
    if (event.reasonSource !== "agent") set("reason", tr(event.reason));
    set("warning", tr(event.warning));
  }
  // bug-mail-card-to-untranslated (b25 verifier): an account change card's lines and its end. A mail's recipients line by its
  // own key (the English "To ..." is also a moved event's time line); the rest through the texts; titles and bodies are the
  // customer's own and stay.
  if (event.type === "account_change_proposed" && event.change && Array.isArray(event.change.lines)) {
    const mail = event.change.action === "send_mail";
    const lines = event.change.lines.map((line) => (typeof line !== "string" ? line
      : mail && line.startsWith("To ") ? catalogs.t(lang, "change.mailTo", { to: line.slice(3) }) : tr(line)));
    if (JSON.stringify(lines) !== JSON.stringify(event.change.lines)) set("change", { ...event.change, lines });
  }
  if (event.type === "account_change_closed") {
    set("why", tr(event.why));
    if (event.proof && Array.isArray(event.proof.lines)) {
      const lines = event.proof.lines.map(tr);
      if (JSON.stringify(lines) !== JSON.stringify(event.proof.lines)) set("proof", { ...event.proof, lines });
    }
  }
  if (event.type === "receipt" && event.notSent && typeof event.notSent.why === "string") {
    const why = tr(event.notSent.why);
    if (why !== event.notSent.why) set("notSent", { ...event.notSent, why });
  }
  if (event.type === "run_ended") {
    set("summary", tr(event.summary));
    if (event.end && typeof event.end.label === "string") {
      const label = tr(event.end.label);
      if (label !== event.end.label) set("end", { ...event.end, label });
    }
    if (event.report && Array.isArray(event.report.questions)) {
      const questions = event.report.questions.map((q) => (q && typeof q === "object" ? {
        ...q,
        ...(typeof q.text === "string" ? { text: tr(q.text) } : {}),
        ...(Array.isArray(q.options) ? { options: q.options.map((o) => (o && typeof o.label === "string" ? { ...o, label: tr(o.label) } : o)) } : {}),
      } : q));
      if (JSON.stringify(questions) !== JSON.stringify(event.report.questions)) set("report", { ...out.report, questions });
    }
    // fix-agent-core: a skipped line's note (the runner's "<site> refused to show a page; ..." lines).
    if (event.report && Array.isArray(event.report.skipped)) {
      const skipped = event.report.skipped.map((s) => (s && typeof s === "object" && typeof s.note === "string" ? { ...s, note: tr(s.note) } : s));
      if (JSON.stringify(skipped) !== JSON.stringify(event.report.skipped)) set("report", { ...out.report, skipped });
    }
  }
  return out;
}

// HTML text and attribute values, and a JS string literal inside an inline script (non-ASCII as \u escapes, so a page
// in English stays byte for byte what it was).
export const html = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const js = (text) => JSON.stringify(String(text)).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).replace(/</g, "\\u003c");
