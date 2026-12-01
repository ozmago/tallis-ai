// A fixed copy of the customer's own spreadsheet or slides (files-edit lane): typed edits applied to a copy of an xlsx
// or pptx, every other part kept as it was, so the customer gets their file back in its own format with its formulas,
// styles and layout. The original is never written. Runs in its own child process under the same lock as the reader
// (edit.mjs: a memory cap, a time limit, Node's permission model, no secrets in its environment).
// Input: argv[2] = the file's path, argv[3] = JSON { kind, edits, maxUnpacked, maxEntries }.
// Output: one JSON line on stdout, { bytes (base64), counts } or { error, problems }.
// All or nothing (Jev 0.67, own call): when one edit cannot be applied, none is, and each problem is named.
// The edits:
//   { sheet, cell, value }   xlsx: one cell's value: text, YYYY-MM-DD (a real date, shown in a date style) or "" (empty);
//   { sheet, cell, number }  or a number. The cell keeps its style; a formula there is replaced by the value.
//   { find, replace, slide? } pptx: text replaced in every paragraph of the deck (or of one slide), each run's own look kept.
//   { font?, size?, slide? } pptx: one font (and/or a size in points) for all text on every slide (or one slide).
import { readFileSync } from "node:fs";
import { CELL, ROW, Refused, attrOf, cellStyles, cellValue, columnIndex, date1904, decode, escapeXml, isoSerial, sharedStrings, slideParts, unzipParts, workbookTabs, xmlOf } from "./office-xml.mjs";

export const MAX_EDITS = 2000;
const CELL_REF = /^([A-Z]{1,3})([1-9]\d{0,6})$/;

class Problems extends Error {
  constructor(problems) { super(problems[0]); this.problems = problems; }
}

const text = (bytes) => new TextDecoder("utf-8", { fatal: false }).decode(bytes);
const utf8 = (xml) => Buffer.from(xml, "utf8");

// --- xlsx -----------------------------------------------------------------------------------------------------------

// A cell element for `ref` with `value`, keeping the old cell's style (or `style` when given).
function cellXml(ref, value, style) {
  const s = style === undefined || style === null ? "" : ` s="${style}"`;
  if (value === null) return `<c r="${ref}"${s}/>`;
  if (typeof value === "number") return `<c r="${ref}"${s}><v>${value}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

// Puts `cell` (the element's text) into the sheet at `ref`: over the cell that is there, or into its row in column
// order, or as a new row in row order.
function putCell(xml, ref, cell) {
  const [, col, rowText] = CELL_REF.exec(ref);
  const rowNumber = Number(rowText);
  const column = columnIndex(col);
  const data = /<sheetData\b([^>]*?)(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml);
  if (!data) throw new Refused("the sheet has no cells part");
  const inner = data[2] ?? "";
  let out = null;
  let before = null;
  for (const row of inner.matchAll(ROW)) {
    const n = Number(attrOf(row[1], "r"));
    if (n === rowNumber) {
      const body = row[2] ?? "";
      let placed = null;
      let insertAt = null;
      for (const c of body.matchAll(CELL)) {
        const at = columnIndex(attrOf(c[1], "r"));
        if (at === column) { placed = body.slice(0, c.index) + cell + body.slice(c.index + c[0].length); break; }
        if (at > column && insertAt === null) insertAt = c.index;
      }
      if (placed === null) placed = insertAt === null ? body + cell : body.slice(0, insertAt) + cell + body.slice(insertAt);
      // A row's "spans" hint may no longer hold: it is dropped (Excel recomputes it).
      const head = `<row${row[1].replace(/\sspans="[^"]*"/, "")}>`;
      out = inner.slice(0, row.index) + `${head}${placed}</row>` + inner.slice(row.index + row[0].length);
      break;
    }
    if (n > rowNumber && before === null) before = row.index;
  }
  if (out === null) {
    const row = `<row r="${rowNumber}">${cell}</row>`;
    out = before === null ? inner + row : inner.slice(0, before) + row + inner.slice(before);
  }
  return xml.slice(0, data.index) + `<sheetData${data[1]}>${out}</sheetData>` + xml.slice(data.index + data[0].length);
}

// The cell at `ref` as it is now: its attributes and body, or null.
function findCell(xml, ref) {
  const [, col, rowText] = CELL_REF.exec(ref);
  const rowNumber = Number(rowText);
  const column = columnIndex(col);
  for (const row of xml.matchAll(ROW)) {
    if (Number(attrOf(row[1], "r")) !== rowNumber) continue;
    for (const c of (row[2] ?? "").matchAll(CELL)) if (columnIndex(attrOf(c[1], "r")) === column) return { attrs: c[1], body: c[2] ?? "" };
    return null;
  }
  return null;
}

// A style like `index` that shows a date: the same one when it already does, else a copy with Excel's short date (14),
// added once per source style.
function dateStyle(state, index) {
  const xf = state.styles.xfs[index];
  if (xf?.kind === "date" || xf?.kind === "datetime") return index;
  if (state.dateStyles.has(index)) return state.dateStyles.get(index);
  if (!state.stylesXml || !/<cellXfs\b/.test(state.stylesXml)) throw new Refused("the workbook has no cell styles, so a date cannot be shown as a date");
  const source = xf?.xml ?? `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`;
  let copy = /\bnumFmtId="/.test(source) ? source.replace(/\bnumFmtId="[^"]*"/, `numFmtId="14"`) : source.replace(/^<xf\b/, `<xf numFmtId="14"`);
  copy = /\bapplyNumberFormat="/.test(copy) ? copy.replace(/\bapplyNumberFormat="[^"]*"/, `applyNumberFormat="1"`) : copy.replace(/^<xf\b/, `<xf applyNumberFormat="1"`);
  const added = state.styles.xfs.length;
  state.styles.xfs.push({ xml: copy, numFmtId: 14, kind: "date" });
  state.stylesXml = state.stylesXml.replace(/(<cellXfs\b[^>]*?)(?:\s+count="\d+")?(\s*>)([\s\S]*?)(<\/cellXfs>)/, (whole, open, close, body, end) => `${open} count="${added + 1}"${close}${body}${copy}${end}`);
  state.dateStyles.set(index, added);
  return added;
}

function editWorkbook(parts, edits) {
  const tabs = workbookTabs(parts);
  const is1904 = date1904(parts);
  const state = { styles: cellStyles(parts), stylesXml: parts.get("xl/styles.xml") ? xmlOf(parts.get("xl/styles.xml"), "the styles") : null, dateStyles: new Map() };
  const shared = sharedStrings(parts);
  const sheets = new Map();
  const problems = [];
  let formulas = 0;
  edits.forEach((edit, i) => {
    const at = `edit ${i + 1}`;
    // A field sent as null beside the other one is not there (live probe: a model sent number: null with its value).
    for (const k of ["value", "number"]) if (edit[k] === null && (k === "value" ? "number" : "value") in edit) delete edit[k];
    if (edit.number === null) { delete edit.number; edit.value = null; }
    if (typeof edit.sheet !== "string" || typeof edit.cell !== "string" || ("value" in edit) === ("number" in edit)) { problems.push(`${at}: a spreadsheet edit needs sheet, cell and one of value or number`); return; }
    // The problem lines name only what the edit itself said (a sheet's name in the file is the file's text).
    const tab = tabs.find((t) => t.name === edit.sheet) ?? tabs.find((t) => t.name.toLowerCase() === edit.sheet.trim().toLowerCase());
    if (!tab) { problems.push(`${at}: there is no sheet named "${edit.sheet.slice(0, 60)}"`); return; }
    const ref = edit.cell.trim().toUpperCase().replace(/\$/g, "");
    const where = `${edit.sheet.slice(0, 60)}!${ref}`;
    if (!CELL_REF.test(ref) || columnIndex(ref) > 16383) { problems.push(`${at}: "${edit.cell.slice(0, 20)}" is not a cell address like B5`); return; }
    const value = "number" in edit ? edit.number : edit.value;
    if ("number" in edit ? !(typeof value === "number" && Number.isFinite(value)) : value !== null && typeof value !== "string") { problems.push(`${at}: number must be a number and value text`); return; }
    let xml = sheets.get(tab.part) ?? xmlOf(parts.get(tab.part), tab.part);
    const old = findCell(xml, ref);
    if (/<sheetData\b/.test(xml) && [...xml.matchAll(ROW)].some((r) => !attrOf(r[1], "r"))) { problems.push(`${at}: sheet "${edit.sheet.slice(0, 60)}" has rows without addresses; it cannot be edited safely`); return; }
    const f = old ? /<f\b([^>]*)/.exec(old.body) : null;
    if (f && (/\bref="/.test(f[1]) || /\bt="array"/.test(f[1]))) { problems.push(`${at}: ${where} holds a formula other cells share; it cannot be changed here`); return; }
    if (f) formulas += 1;
    const style = old ? attrOf(old.attrs, "s") : undefined;
    let cell;
    const serial = typeof value === "string" ? isoSerial(value.trim(), is1904) : null;
    if (serial !== null) {
      try { cell = cellXml(ref, serial, dateStyle(state, Number(style ?? 0))); } catch (error) { problems.push(`${at}: ${error.message}`); return; }
    } else cell = cellXml(ref, value === "" ? null : value, style);
    xml = putCell(xml, ref, cell);
    sheets.set(tab.part, xml);
    // Read back: the cell now shows the value asked for (a date as its YYYY-MM-DD).
    const now = findCell(xml, ref);
    const shown = now ? cellValue(now.attrs, now.body, { shared, styles: serial !== null ? state.styles : null, is1904 }) : "";
    const want = value === null ? "" : serial !== null ? value.trim() : String(value);
    if (shown !== want) problems.push(`${at}: ${where} did not take the value`);
  });
  if (problems.length) throw new Problems(problems);
  for (const [part, xml] of sheets) parts.set(part, utf8(xml));
  if (state.dateStyles.size) parts.set("xl/styles.xml", utf8(state.stylesXml));
  // Formulas elsewhere may read the changed cells: Excel works them out again on open.
  const workbook = parts.get("xl/workbook.xml");
  if (workbook) {
    let wb = xmlOf(workbook, "the workbook");
    if (/<calcPr\b/.test(wb)) { if (!/<calcPr\b[^>]*fullCalcOnLoad=/.test(wb)) wb = wb.replace(/<calcPr\b/, `<calcPr fullCalcOnLoad="1"`); }
    else wb = wb.replace(/(<\/sheets>(?:\s*<functionGroups\b[\s\S]*?(?:\/>|<\/functionGroups>))?(?:\s*<externalReferences\b[\s\S]*?<\/externalReferences>)?(?:\s*<definedNames\b[\s\S]*?<\/definedNames>)?)/, `$1<calcPr fullCalcOnLoad="1"/>`);
    parts.set("xl/workbook.xml", utf8(wb));
  }
  // A formula replaced by a value leaves the calculation chain stale: it goes, and Excel builds it again.
  if (formulas > 0 && parts.has("xl/calcChain.xml")) {
    parts.delete("xl/calcChain.xml");
    for (const [name, rewrite] of [["xl/_rels/workbook.xml.rels", (x) => x.replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/g, "")], ["[Content_Types].xml", (x) => x.replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, "")]]) {
      if (parts.has(name)) parts.set(name, utf8(rewrite(text(parts.get(name)))));
    }
  }
  return { cells: edits.length, sheets: sheets.size };
}

// --- pptx -----------------------------------------------------------------------------------------------------------

const RUN_TEXT = /(<a:t\b[^>]*>)([^<]*)(<\/a:t>)/g;
const count = (haystack, needle) => (needle ? haystack.split(needle).length - 1 : 0);

// Replaces `find` in each paragraph: inside one run where it fits (that run keeps its look), else across the runs of
// the paragraph, the new text in its first run.
function replaceInSlide(xml, find, replace) {
  let n = 0;
  const out = xml.replace(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g, (para) => {
    const runs = [...para.matchAll(RUN_TEXT)];
    const whole = runs.map((r) => decode(r[2])).join("");
    const times = count(whole, find);
    if (!times) return para;
    n += times;
    let next = para.replace(RUN_TEXT, (m, open, body, close) => `${open}${escapeXml(decode(body).split(find).join(replace))}${close}`);
    const left = [...next.matchAll(RUN_TEXT)].map((r) => decode(r[2])).join("");
    if (count(left, find)) {
      const joined = left.split(find).join(replace);
      let first = true;
      next = next.replace(RUN_TEXT, (m, open, body, close) => { const t = first ? escapeXml(joined) : ""; first = false; return `${open.includes("xml:space") ? open : open.replace(/>$/, ' xml:space="preserve">')}${t}${close}`; });
    }
    return next;
  });
  return { xml: out, n };
}

// The children of a:rPr that come after the latin font (ECMA-376 CT_TextCharacterProperties order).
const AFTER_LATIN = /<a:(ea|cs|sym|hlinkClick|hlinkMouseOver|rtl|extLst)\b/;

// One run-properties element with `font` as its latin font and `size` (points) as its size.
function withLook(rPr, tag, font, size) {
  let open = /^<a:(?:rPr|defRPr|endParaRPr)\b[^>]*?\/?>/.exec(rPr)[0];
  const selfClosing = open.endsWith("/>");
  if (size) open = /\bsz="/.test(open) ? open.replace(/\bsz="[^"]*"/, `sz="${Math.round(size * 100)}"`) : open.replace(new RegExp(`^<a:${tag}\\b`), `<a:${tag} sz="${Math.round(size * 100)}"`);
  if (!font) return selfClosing ? open : rPr.replace(/^<a:(?:rPr|defRPr|endParaRPr)\b[^>]*?>/, open);
  const latin = `<a:latin typeface="${escapeXml(font)}"/>`;
  if (selfClosing) return `${open.slice(0, -2)}>${latin}</a:${tag}>`;
  let body = rPr.slice(/^<a:(?:rPr|defRPr|endParaRPr)\b[^>]*?>/.exec(rPr)[0].length, -`</a:${tag}>`.length);
  if (/<a:latin\b/.test(body)) body = body.replace(/<a:latin\b[^>]*?(?:\/>|>[\s\S]*?<\/a:latin>)/, latin);
  else { const at = AFTER_LATIN.exec(body)?.index ?? body.length; body = body.slice(0, at) + latin + body.slice(at); }
  return `${open}${body}</a:${tag}>`;
}

// Every run on the slide gets the look: its rPr (made when it has none) and each paragraph's end mark.
function lookOnSlide(xml, font, size) {
  let runs = 0;
  let out = xml.replace(/<a:r>|<a:r\b[^>]*>/g, (open) => `${open}\u0000`);
  out = out.replace(/\u0000\s*(<a:rPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:rPr>))?/g, (m, rPr) => { runs += 1; return withLook(rPr ?? "<a:rPr/>", "rPr", font, size); });
  out = out.replace(/<a:endParaRPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:endParaRPr>)/g, (m) => withLook(m, "endParaRPr", font, size));
  return { xml: out, runs };
}

// The deck's theme fonts (headings and body) become `font`, so text that takes the theme's font shows it too.
function themeFont(xml, font) {
  return xml.replace(/(<a:(?:majorFont|minorFont)>[\s\S]*?)<a:latin\b[^>]*?\/>/g, `$1<a:latin typeface="${escapeXml(font)}"/>`);
}

function editDeck(parts, edits) {
  const slides = slideParts(parts);
  const problems = [];
  const changed = new Map();
  let replaced = 0;
  let runs = 0;
  let themes = 0;
  const get = (part) => changed.get(part) ?? xmlOf(parts.get(part), part);
  edits.forEach((edit, i) => {
    const at = `edit ${i + 1}`;
    const slide = edit.slide;
    if (slide !== undefined && slide !== null && !(Number.isInteger(slide) && slide >= 1 && slide <= slides.length)) { problems.push(`${at}: there is no slide ${slide} (the deck has ${slides.length})`); return; }
    const targets = slide ? [slides[slide - 1]] : slides;
    if (typeof edit.find === "string") {
      if (!edit.find || typeof edit.replace !== "string") { problems.push(`${at}: a text edit needs find (not empty) and replace`); return; }
      let n = 0;
      for (const part of targets) { const r = replaceInSlide(get(part), edit.find, edit.replace); if (r.n) { changed.set(part, r.xml); n += r.n; } }
      if (!n) { problems.push(`${at}: "${edit.find.slice(0, 60)}" is not on ${slide ? `slide ${slide}` : "any slide"}`); return; }
      replaced += n;
      return;
    }
    const font = typeof edit.font === "string" ? edit.font.trim() : "";
    const size = edit.size;
    if (edit.font !== undefined && (!font || font.length > 64 || /[<>&"]/.test(font))) { problems.push(`${at}: font must be a font's name`); return; }
    if (size !== undefined && !(typeof size === "number" && size >= 1 && size <= 400)) { problems.push(`${at}: size must be points, 1 to 400`); return; }
    if (!font && !size) { problems.push(`${at}: each edit needs find and replace, or font or size`); return; }
    for (const part of targets) { const r = lookOnSlide(get(part), font, size); changed.set(part, r.xml); runs += r.runs; }
    // A whole deck's font: its theme too, so placeholders and new text follow.
    if (font && !slide) for (const part of [...parts.keys()].filter((p) => /^ppt\/theme\/theme\d+\.xml$/.test(p))) { changed.set(part, themeFont(get(part), font)); themes += 1; }
  });
  if (problems.length) throw new Problems(problems);
  for (const [part, xml] of changed) parts.set(part, utf8(xml));
  return { replaced, runs, slides: [...changed.keys()].filter((p) => slides.includes(p)).length, themes };
}

// --- both -----------------------------------------------------------------------------------------------------------

export async function editOffice(kind, bytes, edits, limits) {
  if (!Array.isArray(edits) || edits.length === 0) throw new Problems(["there are no edits"]);
  if (edits.length > MAX_EDITS) throw new Problems([`at most ${MAX_EDITS} edits at once`]);
  if (edits.some((e) => !e || typeof e !== "object" || Array.isArray(e))) throw new Problems(["each edit is an object"]);
  const { parts, order } = await unzipParts(bytes, limits);
  const isDeck = kind === "pptx";
  if (isDeck ? !slideParts(parts).length : !workbookTabs(parts).length) throw new Refused(isDeck ? "the deck has no slides" : "the workbook has no sheets");
  const counts = isDeck ? editDeck(parts, edits) : editWorkbook(parts, edits);
  const { zipSync } = await import("fflate");
  const files = {};
  for (const name of order) if (parts.has(name)) files[name] = [new Uint8Array(parts.get(name)), { level: 6 }];
  return { bytes: Buffer.from(zipSync(files)), counts };
}

async function main() {
  const [path, raw] = process.argv.slice(2);
  const input = JSON.parse(raw);
  const out = await editOffice(input.kind, readFileSync(path), input.edits, input);
  process.stdout.write(`${JSON.stringify({ bytes: out.bytes.toString("base64"), counts: out.counts })}\n`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    const problems = error instanceof Problems ? error.problems.slice(0, 20) : error instanceof Refused ? [error.message] : ["the file could not be edited"];
    process.stdout.write(`${JSON.stringify({ error: problems[0], problems })}\n`);
    process.exitCode = 0;
  });
}
