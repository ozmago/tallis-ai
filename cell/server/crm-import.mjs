// Lane people-entry (Sally's call, sc6-crm-import): "check the CRM". The customer's own contacts from any CRM's CSV
// export (or a spreadsheet, or Google Contacts' CSV) into the built-in Contacts table, through the same preview,
// confirm and Undo as the LinkedIn export. Read as untrusted data. Kept per person, as for the LinkedIn export: the
// name, the profile link (the table's key), the site, the last contact's day and a stage when the file's status words
// match one. Never kept: emails, phone numbers, companies, positions, notes or any other column (Jev: rows without a
// link are skipped and counted, 0.64; a company column 0.45, own call: not kept; stage words mapped, 0.70).
import { canonicalProfile, parseCsv } from "./contacts-import.mjs";

export const CSV_IMPORT_CAPS = Object.freeze({ bytes: 5 * 1024 * 1024, rows: 10_000, headerRows: 20, field: 2_000 });

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

// Header words, lowercased with spaces squeezed. A LinkedIn column wins over a general link column.
const NAME = ["name", "full name", "person", "contact", "contact name", "display name"];
const FIRST = ["first name", "firstname", "given name", "first"];
const LAST = ["last name", "lastname", "family name", "surname", "last"];
const LINK = ["profile", "profile link", "profile url", "url", "link", "website", "website 1 - value", "web page", "webpage", "homepage"];
const DATE = ["last contacted", "last contact", "last contact date", "last contacted date", "last activity", "last activity date", "last message", "last touch", "last engagement date"];
const STAGE = ["stage", "status", "lead status", "deal stage", "lifecycle stage", "pipeline stage"];
// A status word onto the table's stages (CONTACT_STAGES); anything else leaves the stage as it is (New for a new row).
const STAGE_WORDS = [
  ["Not now", /\b(not now|not interested|lost|closed lost|unqualified|disqualified|do not contact|cold)\b/],
  ["Meeting", /\b(meeting|meeting booked|demo|call booked|scheduled|booked)\b/],
  ["Replied", /\b(replied|responded|answered|engaged|in conversation|connected)\b/],
  ["Contacted", /\b(contacted|attempted|attempting|reached out|in progress|open|sent|messaged|working)\b/],
  ["New", /\b(new|lead|to contact|prospect)\b/],
];
const words = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/[_\s]+/g, " ").trim();
const oneLine = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function stageOf(value) {
  const w = words(value);
  if (!w) return null;
  return STAGE_WORDS.find(([, re]) => re.test(w))?.[0] ?? null;
}

// A day the file wrote as YYYY-MM-DD (or YYYY/MM/DD), with or without a time after it; any other form is not guessed
// (03/04 is March or April).
export function dayOfCell(value) {
  const m = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:$|[ T])/.exec(String(value ?? "").trim());
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  const ms = Date.parse(`${d}T00:00:00Z`);   // Codex review: 2026-13-01 is no day (and never throws)
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(d) ? d : null;
}

// A profile link: LinkedIn's in the chat's canonical form; any other http(s) address as the URL reads it. A bare
// "linkedin.com/in/x" gets its https. Anything else (an email, text) is not a link.
export function linkOf(value) {
  let s = String(value ?? "").trim();
  if (!s) return null;
  if (/^(?:www\.)?linkedin\.com\//i.test(s)) s = `https://${s}`;
  if (!/^https?:\/\//i.test(s)) return null;
  const linkedIn = canonicalProfile(s);
  if (linkedIn) return linkedIn;
  if (/linkedin\.com\/in\//i.test(s)) return null;      // a member id or an encoded slug: not a link the chat acts on
  try {
    const u = new URL(s);
    if (u.username || u.password || !u.hostname.includes(".")) return null;
    u.hash = "";
    return u.href.length <= 500 ? u.href : null;
  } catch { return null; }
}

// The header: the first row (of the first few) that names a person. Columns by their first matching header cell.
function headerOf(rows) {
  for (let i = 0; i < Math.min(rows.length, CSV_IMPORT_CAPS.headerRows); i += 1) {
    const cells = rows[i].map(words);
    const at = (list) => { for (const name of list) { const j = cells.indexOf(name); if (j >= 0) return j; } return -1; };
    const name = at(NAME), first = at(FIRST), last = at(LAST);
    if (name < 0 && first < 0) continue;
    const linkedIn = cells.findIndex((c) => /linkedin/.test(c));
    return { row: i, name, first, last, link: linkedIn >= 0 ? linkedIn : at(LINK), date: at(DATE), stage: at(STAGE) };
  }
  return null;
}

// The contacts of a CSV file: { contacts: [{ person, site, profileUrl, lastMessageDate, stage }], skipped: { reason: count } }.
export function readCrmCsv(bytes, caps = CSV_IMPORT_CAPS) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (buf.length === 0) throw failure(400, "the file is empty");
  if (buf.length > caps.bytes) throw failure(413, "a contacts file has at most 5 MB");
  const text = buf.toString("utf8");
  if (text.includes("\u0000")) throw failure(400, "this is not a CSV file");
  const rows = parseCsv(text);
  const head = headerOf(rows);
  if (!head) throw failure(400, "this file has no Name column (or First name and Last name)");
  if (head.link < 0) throw failure(400, "this file has no profile link column (LinkedIn, Profile, URL or Website)");
  const body = rows.slice(head.row + 1).filter((r) => r.some((c) => c.trim() !== ""));
  if (body.length > caps.rows) throw failure(413, `a contacts file has at most ${caps.rows} people`);
  const skipped = {};
  const skip = (reason) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };
  const cell = (r, j) => (j >= 0 ? String(r[j] ?? "").slice(0, caps.field) : "");
  const people = new Map();
  for (const r of body) {
    const person = oneLine(head.name >= 0 && cell(r, head.name).trim() ? cell(r, head.name) : `${cell(r, head.first)} ${cell(r, head.last)}`, 100);
    const raw = cell(r, head.link).trim();
    if (!raw) { skip("no_link"); continue; }
    const profileUrl = linkOf(raw);
    if (!profileUrl) { skip("link_form"); continue; }
    if (!person) { skip("no_name"); continue; }
    const contact = { person, site: new URL(profileUrl).host, profileUrl, lastMessageDate: dayOfCell(cell(r, head.date)), stage: stageOf(cell(r, head.stage)) };
    const before = people.get(profileUrl);
    if (before) { skip("repeated"); if ((contact.lastMessageDate ?? "") <= (before.lastMessageDate ?? "")) continue; }
    people.set(profileUrl, contact);
  }
  return { contacts: [...people.values()], skipped };
}
