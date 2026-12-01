// What the Office readers share (files-edit lane): the reader child (extract-child.mjs) and the edit child
// (office-edit.mjs) unzip, decode and address a workbook or a deck the same way, so a cell or a slide the customer reads
// as "B5" or "Slide 3" is the one an edit changes. Loaded inside those children only (their permission lock allows
// this file, extract.mjs readablePaths). No network, no file access of its own.

export class Refused extends Error {}

export function decode(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (whole, name) => {
    if (name === "amp") return "&";
    if (name === "lt") return "<";
    if (name === "gt") return ">";
    if (name === "quot") return "\"";
    if (name === "apos") return "'";
    const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}

// Text for an XML text node or attribute; characters XML 1.0 cannot hold are dropped.
export const escapeXml = (text) => String(text).replace(/[^\t\n\r -퟿-�\u{10000}-\u{10ffff}]/gu, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function xmlOf(bytes, name) {
  const xml = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) throw new Refused(`${name} declares a DOCTYPE or an entity; it was not read`);
  return xml;
}

export function columnIndex(ref) {
  const letters = /^([A-Z]+)/.exec(ref ?? "")?.[1] ?? "";
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

export function columnName(index) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

// The parts of a zip whose names `wanted` accepts, in the zip's order, with the inflated bytes counted as they come (a
// zip bomb stops at the cap, whatever its headers claim).
export async function unzipParts(bytes, limits, wanted = () => true) {
  const { Unzip, UnzipInflate } = await import("fflate");
  const parts = new Map();
  const order = [];
  let entries = 0;
  let unpacked = 0;
  let failure = null;
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.onfile = (file) => {
    entries += 1;
    if (entries > limits.maxEntries) { failure ??= new Refused(`the file has more than ${limits.maxEntries} parts`); return; }
    if (!wanted(file.name) || failure) return;
    // A part whose own header says it is too big is not inflated at all (a lying header is caught by the count below).
    if (typeof file.originalSize === "number" && file.originalSize > limits.maxUnpacked) { failure = new Refused("the file unpacks to more than the limit"); return; }
    order.push(file.name);
    const chunks = [];
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) { failure = new Refused("the file is damaged"); return; }
      unpacked += chunk.length;
      if (unpacked > limits.maxUnpacked) { failure = new Refused("the file unpacks to more than the limit"); file.terminate(); return; }
      chunks.push(chunk);
      if (final) parts.set(file.name, Buffer.concat(chunks));
    };
    file.start();
  };
  // Pushed in slices, so a part over the cap stops at its first slices instead of inflating whole.
  for (let at = 0; at < bytes.length && !failure; at += 65536) unzip.push(bytes.subarray(at, at + 65536), at + 65536 >= bytes.length);
  if (failure) throw failure;
  return { parts, order: order.filter((name) => parts.has(name)) };
}

const attr = (attrs, name) => {
  const v = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];
  return v === undefined ? undefined : decode(v);
};
export { attr as attrOf };

// A relationships part as id -> the part it points to, resolved against `base` (the folder of the part that owns it).
function relTargets(xml, base) {
  return new Map([...xml.matchAll(/<Relationship\b([^>]*)\/?>/g)].map((m) => {
    const target = attr(m[1], "Target") ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `${base}${target}`;
    const parts = [];
    for (const seg of path.split("/")) { if (seg === "..") parts.pop(); else if (seg !== "." && seg !== "") parts.push(seg); }
    return [attr(m[1], "Id"), parts.join("/")];
  }));
}

const numbered = (prefix, suffix) => (names) => names.filter((n) => n.startsWith(prefix) && n.endsWith(suffix) && /^\d+$/.test(n.slice(prefix.length, -suffix.length)))
  .sort((a, b) => Number(a.slice(prefix.length, -suffix.length)) - Number(b.slice(prefix.length, -suffix.length)));

// The workbook's tabs, each with its name and its sheet part, in the workbook's order (review F8 of files-2); parts no
// tab names come last under their file names.
export function workbookTabs(parts) {
  const workbook = parts.get("xl/workbook.xml");
  const rels = parts.get("xl/_rels/workbook.xml.rels");
  const targets = rels ? relTargets(xmlOf(rels, "the workbook's links"), "xl/") : new Map();
  const tabs = workbook ? [...xmlOf(workbook, "the workbook").matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => ({
    name: attr(m[1], "name") ?? "", part: targets.get(attr(m[1], "r:id")) ?? null,
  })) : [];
  const sheets = numbered("xl/worksheets/sheet", ".xml")([...parts.keys()]);
  const named = tabs.filter((tab) => tab.part && parts.has(tab.part));
  const rest = sheets.filter((part) => !named.some((tab) => tab.part === part)).map((part) => ({ name: part.slice("xl/worksheets/".length), part }));
  return [...named, ...rest];
}

// The deck's slide parts in the order the deck shows them (presentation.xml), then any slide part it does not list.
export function slideParts(parts) {
  const all = numbered("ppt/slides/slide", ".xml")([...parts.keys()]);
  const pres = parts.get("ppt/presentation.xml");
  const rels = parts.get("ppt/_rels/presentation.xml.rels");
  if (!pres || !rels) return all;
  const targets = relTargets(xmlOf(rels, "the deck's links"), "ppt/");
  const listed = [...xmlOf(pres, "the deck").matchAll(/<p:sldId\b([^>]*)\/?>/g)].map((m) => targets.get(attr(m[1], "r:id"))).filter((p) => p && parts.has(p));
  return [...new Set([...listed, ...all])];
}

export function sharedStrings(parts) {
  const xml = parts.get("xl/sharedStrings.xml");
  return xml ? [...xmlOf(xml, "the shared strings").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)]
    .map((si) => [...si[1].matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((m) => decode(m[1])).join("")) : [];
}

// Excel's built-in number formats that show a date (ECMA-376 18.8.30, and the East Asian ones Excel maps to dates).
const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const TIME_ONLY_IDS = new Set([18, 19, 20, 21, 45, 46, 47]);
// A custom format code shows a date when, outside quoted text, escapes and [brackets], it has a day, month or year part.
function formatKind(code) {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "").split(";")[0].toLowerCase();
  if (/[dy]/.test(bare) || /(^|[^h:])m{3,}/.test(bare)) return /h/.test(bare) ? "datetime" : "date";
  if (/h/.test(bare) || /s/.test(bare) && /:/.test(bare)) return "time";
  return null;
}

// The styles part as the cell styles (cellXfs) and which of them show a date, a time or both.
export function cellStyles(parts) {
  const xml = parts.get("xl/styles.xml") ? xmlOf(parts.get("xl/styles.xml"), "the styles") : "";
  const custom = new Map([...xml.matchAll(/<numFmt\b([^>]*)\/?>/g)].map((m) => [Number(attr(m[1], "numFmtId")), attr(m[1], "formatCode") ?? ""]));
  const xfsBlock = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
  const xfs = [...xfsBlock.matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => {
    const id = Number(attr(m[1], "numFmtId") ?? 0);
    const kind = custom.has(id) ? formatKind(custom.get(id)) : DATE_FORMAT_IDS.has(id) ? (TIME_ONLY_IDS.has(id) ? "time" : id === 22 ? "datetime" : "date") : null;
    return { xml: m[0], numFmtId: id, kind };
  });
  return { xml, xfs };
}

export const date1904 = (parts) => {
  const workbook = parts.get("xl/workbook.xml");
  return workbook ? /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(xmlOf(workbook, "the workbook")) : false;
};

const DAY_MS = 86_400_000;
const epoch = (is1904) => (is1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30));
// A serial day number as the date (and time) it shows; Excel's 1900 leap-year bug only moves dates before March 1900.
export function serialText(serial, kind, is1904 = false) {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  const ms = Math.round(serial * DAY_MS / 1000) * 1000;
  const iso = new Date(epoch(is1904) + ms).toISOString();
  if (kind === "time") return iso.slice(11, iso.endsWith(":00.000Z") ? 16 : 19);
  if (kind === "datetime" && ms % DAY_MS !== 0) return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  return iso.slice(0, 10);
}

// A YYYY-MM-DD date (a real calendar day) as its serial day number.
export function isoSerial(text, is1904 = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== text) return null;
  const serial = (ms - epoch(is1904)) / DAY_MS;
  return serial >= 1 ? serial : null;
}

// One cell's shown value: shared or inline text, a number, or a date when its style shows one.
export function cellValue(attrs, body, ctx) {
  const type = attr(attrs, "t") ?? "";
  if (type === "s") return ctx.shared[Number(/<v>([^<]*)<\/v>/.exec(body)?.[1])] ?? "";
  if (type === "inlineStr") return [...body.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((m) => decode(m[1])).join("");
  const raw = decode(/<v>([^<]*)<\/v>/.exec(body)?.[1] ?? "");
  // A formula with no saved result (a file a program wrote and nobody opened) shows as its formula.
  const formula = raw === "" ? /<f\b[^>]*>([^<]+)<\/f>/.exec(body)?.[1] : undefined;
  if (formula) return `=${decode(formula)}`;
  if (type === "" || type === "n") {
    const kind = ctx.styles?.xfs[Number(attr(attrs, "s") ?? 0)]?.kind;
    if (kind && raw !== "") return serialText(Number(raw), kind, ctx.is1904) ?? raw;
  }
  return raw;
}

export const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
export const ROW = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
