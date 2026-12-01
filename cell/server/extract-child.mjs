// The text of one PDF or Office file (files-2 slice 1), in its own child process: the cell server starts it with a
// memory cap and kills it when its time is up (extract.mjs), so a hostile file can hang or crash only this process.
// Input: argv[2] = the file's path, argv[3] = JSON { type, maxText, maxUnpacked, maxEntries, maxPages, pageMarks }.
// pageMarks (agent-sees lane, a PDF webFetch read): each PDF page's text follows a "[Page n]" line.
// Output: one JSON line on stdout, { text } or { error }. It reads that one file and opens no network connection.
// Office files are read from their zip with the inflated bytes counted as they come (a zip bomb stops at the cap,
// whatever its headers claim) and only from the known XML parts; any DOCTYPE is refused and only the five XML entities
// and numeric references are decoded (no external entities, no entity expansion). The zip, the addresses of cells and
// slides and the decoding are shared with the edit child (office-xml.mjs, files-edit lane).
import { readFileSync } from "node:fs";
import { CELL, ROW, Refused, attrOf, cellStyles, cellValue, columnIndex, columnName, date1904, decode, sharedStrings, slideParts, unzipParts, workbookTabs, xmlOf } from "./office-xml.mjs";

const OFFICE = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

// The paragraphs' text of one XML part: `textTag` holds text, `paraTag` ends a line, tabs and breaks kept.
function paragraphs(xml, { textTag, paraTag }) {
  const out = [];
  let line = "";
  // Each tag with the text right after it; only an opening text tag's text counts.
  const re = new RegExp(`<(/?)(${textTag}|${paraTag}|w:tab|w:br|a:br)\\b[^>]*?(/?)>([^<]*)`, "g");
  for (const [, closing, tag, selfClosing, after] of xml.matchAll(re)) {
    if (tag === textTag) { if (!closing && !selfClosing) line += decode(after); }
    else if (tag === paraTag && closing) { out.push(line); line = ""; }
    else if (!closing && tag === "w:tab") line += "\t";
    else if (!closing && (tag === "w:br" || tag === "a:br")) line += "\n";
  }
  if (line) out.push(line);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// One sheet as a table the model can address (files-edit lane, Jev 0.8): a header row of column letters, then each row
// that holds a value, led by its row number; a cell whose style shows a date reads as YYYY-MM-DD (a time after it).
function sheetText(xml, ctx) {
  const rows = [];
  let width = 0;
  let next = 1;
  for (const row of xml.matchAll(ROW)) {
    const number = Number(attrOf(row[1], "r")) || next;
    next = number + 1;
    const cells = [];
    for (const cell of (row[2] ?? "").matchAll(CELL)) {
      const at = columnIndex(attrOf(cell[1], "r"));
      const value = cellValue(cell[1], cell[2] ?? "", ctx);
      if (at >= 0 && at < 1000) cells[at] = value; else cells.push(value);
    }
    if (!cells.some((c) => c)) continue;
    const line = Array.from(cells, (c) => (c ?? "").replace(/[\t\n]+/g, " "));
    while (line.length && !line[line.length - 1]) line.pop();
    width = Math.max(width, line.length);
    rows.push(`${number}\t${line.join("\t")}`);
  }
  return rows.length ? [["row", ...Array.from({ length: width }, (_, i) => columnName(i))].join("\t"), ...rows].join("\n") : "";
}

const XLSX_PARTS = new Set(["xl/sharedStrings.xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml"]);
const PPTX_PARTS = new Set(["ppt/presentation.xml", "ppt/_rels/presentation.xml.rels"]);

async function office(kind, bytes, limits) {
  const wanted = kind === "docx" ? (n) => n === "word/document.xml"
    : kind === "pptx" ? (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n) || PPTX_PARTS.has(n)
    : (n) => XLSX_PARTS.has(n) || /^xl\/worksheets\/sheet\d+\.xml$/.test(n);
  const { parts } = await unzipParts(bytes, limits, wanted);
  if (kind === "docx") {
    const doc = parts.get("word/document.xml");
    if (!doc) throw new Refused("the document has no text part");
    return paragraphs(xmlOf(doc, "the document"), { textTag: "w:t", paraTag: "w:p" });
  }
  if (kind === "pptx") {
    return slideParts(parts).map((name, i) => `Slide ${i + 1}\n${paragraphs(xmlOf(parts.get(name), name), { textTag: "a:t", paraTag: "a:p" })}`).join("\n\n");
  }
  const ctx = { shared: sharedStrings(parts), styles: cellStyles(parts), is1904: date1904(parts) };
  return workbookTabs(parts).map((tab) => `Sheet: ${tab.name}\n${sheetText(xmlOf(parts.get(tab.part), tab.part), ctx)}`).join("\n\n");
}

async function pdf(bytes, limits) {
  const { getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, useSystemFonts: false, disableFontFace: true, stopAtErrors: false });
  const pages = Math.min(doc.numPages, limits.maxPages);
  const out = [];
  let size = 0;
  for (let n = 1; n <= pages && size < limits.maxText; n += 1) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const text = content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("").trim();
    out.push(text);
    size += Buffer.byteLength(text, "utf8");
  }
  if (!out.join("").trim()) throw new Refused("the PDF has no text (it may be a scan)");
  const text = (limits.pageMarks ? out.map((t, i) => `[Page ${i + 1}]\n${t}`) : out).join("\n\n").trim();
  return doc.numPages > pages ? `${text}\n\n[Only the first ${pages} of ${doc.numPages} pages were read.]` : text;
}

async function main() {
  const [path, raw] = process.argv.slice(2);
  const limits = JSON.parse(raw);
  const bytes = readFileSync(path);
  const kind = OFFICE[limits.type];
  let text = limits.type === "application/pdf" ? await pdf(bytes, limits) : kind ? await office(kind, bytes, limits) : null;
  if (text === null) throw new Refused("this kind of file has no text to read");
  // The cap is in bytes of UTF-8 (review F7), the note included; a character cut at the end is dropped.
  if (Buffer.byteLength(text, "utf8") > limits.maxText) {
    const note = "\n\n[The text was cut here.]";
    const kept = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.from(text, "utf8").subarray(0, limits.maxText - Buffer.byteLength(note))).replace(/�+$/, "");
    text = `${kept}${note}`;
  }
  process.stdout.write(`${JSON.stringify({ text })}\n`);
}

main().catch((error) => {
  process.stdout.write(`${JSON.stringify({ error: error instanceof Refused ? error.message : "the file could not be read" })}\n`);
  process.exitCode = 0;
});
