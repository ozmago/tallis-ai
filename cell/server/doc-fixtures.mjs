// Small PDF, Word, Excel and PowerPoint files for tests (files-2 slice 1), built in memory.
import { strToU8, zipSync } from "fflate";

export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const xml = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`;
export function docx(paragraphs) {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join("");
  return Buffer.from(zipSync({ "[Content_Types].xml": strToU8(xml("<Types/>")), "word/document.xml": strToU8(xml(`<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`))}));
}
// A workbook as Excel writes it: tabs in workbook.xml point at their sheet parts through workbook.xml.rels.
// `sheets`: [{ name, rows }]; `order` (optional): the part number of each tab, to test tabs that were moved.
export function xlsx(rowsOrSheets, { order } = {}) {
  const sheets = Array.isArray(rowsOrSheets[0]?.rows) ? rowsOrSheets : [{ name: "Prices", rows: rowsOrSheets }];
  const shared = [...new Set(sheets.flatMap((s) => s.rows.flat()).filter((v) => typeof v === "string"))];
  const cell = (v, r, c) => typeof v === "number" ? `<c r="${String.fromCharCode(65 + c)}${r + 1}"><v>${v}</v></c>` : `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="s"><v>${shared.indexOf(v)}</v></c>`;
  const parts = order ?? sheets.map((_, i) => i + 1);
  const files = {
    "xl/workbook.xml": strToU8(xml(`<workbook xmlns:r="r"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`)),
    "xl/_rels/workbook.xml.rels": strToU8(xml(`<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="worksheet" Target="worksheets/sheet${parts[i]}.xml"/>`).join("")}</Relationships>`)),
    "xl/sharedStrings.xml": strToU8(xml(`<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`)),
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${parts[i]}.xml`] = strToU8(xml(`<worksheet><sheetData>${s.rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`).join("")}</sheetData></worksheet>`));
  });
  return Buffer.from(zipSync(files));
}
export function pptx(slides) {
  const files = {};
  slides.forEach((lines, i) => { files[`ppt/slides/slide${i + 1}.xml`] = strToU8(xml(`<p:sld><p:txBody>${lines.map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sld>`)); });
  return Buffer.from(zipSync(files));
}
// A small valid PDF with one page of text (Helvetica), its cross-reference table computed.
export function pdf(lines) {
  const stream = `BT /F1 18 Tf 72 720 Td ${lines.map((l, i) => `${i ? "0 -24 Td " : ""}(${l}) Tj`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

