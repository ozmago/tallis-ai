import { html, nothing, type TemplateResult } from "lit";
import { t } from "./i18n.ts";

// AGENT TEXT AS MARKDOWN, WITHOUT HTML. Agent text can carry page text from a site (untrusted), so
// this never builds an HTML string: it parses a small Markdown subset (paragraphs with their line
// breaks, headings, bullet and numbered lists, quotes, GitHub-style tables, fenced and inline code, bold, italics,
// links, bare https URLs) into lit templates, where every piece of text is a text binding. Raw HTML stays
// text. Web links require absolute https without credentials and open in a new tab with noopener/noreferrer.
// Answers also allow a plain phone number or single-mailbox contact link; other schemes stay
// its own source text. No images. [chat round 2; own call, Jev 0.38 between this and markdown-it]

type Block =
  | { kind: "p"; lines: string[] }
  | { kind: "h"; level: number; text: string }
  | { kind: "code"; text: string }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "hr" }
  | { kind: "list"; ordered: boolean; start: number; items: Block[][] }
  | { kind: "table"; align: Align[]; head: string[]; rows: string[][] };
type Align = "left" | "center" | "right" | "";

// Beyond these, text is shown as it is: a long or deeply nested text is never parsed at length.
// Every pattern here is anchored or bounded, so no line costs more than linear time times a small bound.
export const MAX_MARKDOWN = 12_000;
const MAX_DEPTH = 6;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
// A heading's closing hashes go when a space comes before them (by hand: a pattern would backtrack).
function headingText(raw: string) {
  const text = raw.trimEnd();
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  return end < text.length && (end === 0 || text[end - 1] === " " || text[end - 1] === "\t") ? text.slice(0, end).trimEnd() : text;
}
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const indentOf = (line: string) => line.length - line.trimStart().length;
const blank = (line: string) => line.trim() === "";
const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);

// bug-md-table-raw-pipes (P1, integrator 2026-11-06T11:18:22Z): research answers write GitHub-style tables, and they
// showed as raw pipes on real phones. A table is a row of cells, then a dash row with as many cells (":" sets the
// alignment), then rows while lines hold a pipe; a row with fewer cells is filled, one with more is cut (as GitHub does).
// Cells split on each pipe a backslash does not escape; the escape stays for inline(), which shows a plain "|". By hand,
// one pass per line: no pattern here can backtrack.
const MAX_COLUMNS = 20;
function cells(line: string): string[] | null {
  let text = line.trim();
  if (!text.includes("|")) return null;
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const out: string[] = [];
  let cell = "";
  for (let at = 0; at < text.length; at++) {
    const c = text[at]!;
    if (c === "\\" && text[at + 1] === "|") { cell += "\\|"; at++; continue; }
    if (c === "|") { out.push(cell.trim()); cell = ""; continue; }
    cell += c;
  }
  out.push(cell.trim());
  return out.length > MAX_COLUMNS ? null : out;
}
function alignments(line: string, count: number): Align[] | null {
  const row = cells(line);
  if (!row || row.length !== count) return null;
  const align: Align[] = [];
  for (const cell of row) {
    const left = cell.startsWith(":"), right = cell.endsWith(":");
    const dashes = cell.slice(left ? 1 : 0, cell.length - (right && cell.length > 1 ? 1 : 0));
    if (!dashes || [...dashes].some((c) => c !== "-")) return null;
    align.push(left && right ? "center" : right ? "right" : left ? "left" : "");
  }
  return align;
}
// The table that starts at this line, and the line after it; or null.
function tableAt(lines: string[], at: number): { table: Block & { kind: "table" }; end: number } | null {
  const head = cells(lines[at]!);
  if (!head || at + 1 >= lines.length || startsBlock(lines[at]!)) return null;
  const align = alignments(lines[at + 1]!, head.length);
  if (!align) return null;
  const rows: string[][] = [];
  let end = at + 2;
  for (; end < lines.length; end++) {
    const line = lines[end]!;
    if (blank(line) || startsBlock(line)) break;
    const row = cells(line);
    if (!row) break;
    rows.push(head.map((_, column) => row[column] ?? ""));
  }
  return { table: { kind: "table", align, head, rows }, end };
}

export function parseBlocks(lines: string[], depth = 0): Block[] {
  const blocks: Block[] = [];
  // The next line that is not blank, from each line (once, so runs of blank lines stay linear).
  const following: (string | undefined)[] = new Array(lines.length + 1);
  for (let index = lines.length - 1; index >= 0; index--) following[index] = blank(lines[index]!) ? following[index + 1] : lines[index];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    if (blank(line)) { at++; continue; }
    if (depth >= MAX_DEPTH) { blocks.push({ kind: "p", lines: lines.slice(at).filter((l) => !blank(l)).map((l) => l.trim()) }); break; }
    const fence = line.match(FENCE);
    if (fence) {
      const body: string[] = [];
      at++;
      while (at < lines.length && !lines[at]!.trimStart().startsWith(fence[1]!)) body.push(lines[at++]!);
      at++;
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) { blocks.push({ kind: "h", level: heading[1]!.length, text: headingText(heading[2]!) }); at++; continue; }
    if (RULE.test(line)) { blocks.push({ kind: "hr" }); at++; continue; }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (at < lines.length && QUOTE.test(lines[at]!)) inner.push(lines[at++]!.replace(QUOTE, ""));
      blocks.push({ kind: "quote", blocks: parseBlocks(inner, depth + 1) });
      continue;
    }
    const table = tableAt(lines, at);
    if (table) { blocks.push(table.table); at = table.end; continue; }
    const item = line.match(ITEM);
    if (item) {
      const ordered = /\d/.test(item[2]!);
      const list: Block & { kind: "list" } = { kind: "list", ordered, start: ordered ? Number.parseInt(item[2]!, 10) : 1, items: [] };
      const base = item[1]!.length;
      while (at < lines.length) {
        const next = lines[at]!.match(ITEM);
        if (!next || next[1]!.length !== base || /\d/.test(next[2]!) !== ordered) break;
        const contentIndent = base + next[2]!.length + 1;
        const body = [next[3]!];
        at++;
        // The item goes on while lines are indented under it, or are plain text right after it.
        while (at < lines.length) {
          const current = lines[at]!;
          if (blank(current)) {
            const after = following[at + 1];
            if (after !== undefined && indentOf(after) >= contentIndent) { body.push(""); at++; continue; }
            break;
          }
          if (indentOf(current) >= contentIndent || (indentOf(current) > base && ITEM.test(current))) { body.push(current.slice(Math.min(contentIndent, indentOf(current)))); at++; continue; }
          if (!startsBlock(current) && !tableAt(lines, at) && !blank(body[body.length - 1]!)) { body.push(current.trim()); at++; continue; }
          break;
        }
        list.items.push(parseBlocks(body, depth + 1));
        while (at < lines.length && blank(lines[at]!) && following[at]?.match(ITEM)?.[1]?.length === base) at++;
      }
      blocks.push(list);
      continue;
    }
    const paragraph: string[] = [];
    while (at < lines.length && !blank(lines[at]!) && (paragraph.length === 0 || !(startsBlock(lines[at]!) || tableAt(lines, at)))) paragraph.push(lines[at++]!.trim());
    blocks.push({ kind: "p", lines: paragraph });
  }
  return blocks;
}

// An absolute https URL with a host and no user or password, or nothing.
export function safeHref(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null;
  return url.href;
}

// Contact links belong to an answer only. Mail previews and review rows still use HTTPS-only safeHref.
function answerHref(raw: string): string | null {
  const web = safeHref(raw);
  if (web) return web;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.search || url.hash) return null;
  let target: string;
  try { target = decodeURIComponent(url.pathname); } catch { return null; }
  if (/[\x00-\x20\x7f]/.test(target)) return null;
  if (url.protocol === "tel:" && /^\+?[0-9][0-9.-]*$/.test(target)) return url.href;
  if (url.protocol === "mailto:" && /^[^<>@,;?]+@[^<>@,;?]+$/.test(target)) return url.href;
  return null;
}

// Trailing punctuation after a bare URL belongs to the sentence (a closing bracket only when the URL
// opened none).
export function trimUrl(raw: string): string {
  let url = raw.replace(/[.,;:!?'"*_]+$/, "");
  while (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) url = url.slice(0, -1).replace(/[.,;:!?'"*_]+$/, "");
  return url;
}

// A LinkedIn profile link in the one canonical form the cell makes a job target of (cell
// agent-host chatTargets: https://www.linkedin.com/in/<lowercase slug>/, the final slash optional), as
// written in the text. Anything else (another host, a query, capitals, a longer path) is not one.
const PROFILE = /^https:\/\/www\.linkedin\.com\/in\/([a-z0-9][a-z0-9-]{1,99})\/?$/;
export function profileLink(raw: string): string | null {
  const slug = PROFILE.exec(raw)?.[1];
  return slug ? `https://www.linkedin.com/in/${slug}/` : null;
}

// What a caller adds after each profile link (the Connect and Message buttons), and the profile
// links found, in order, once each.
export type MarkdownOptions = { profile?: (url: string) => unknown };
type Context = MarkdownOptions & { found: string[] };




export function sourceSite(href: string): string {
  return new URL(href).hostname.replace(/^www\./, "");
}

function link(ctx: Context, source: string, href: string, label: unknown, bare = false) {
  const profile = profileLink(source);
  const anchor = bare && !profile
    ? html`<a class="source-chip" data-source-chip href=${href} target="_blank" rel="noopener noreferrer" title=${href} aria-label=${t("md.source", href)}>${sourceSite(href)}</a>`
    : href.startsWith("https:") ? html`<a href=${href} target="_blank" rel="noopener noreferrer">${label}</a>`
    : html`<a href=${href}>${label}</a>`;
  if (!profile || !ctx.profile) return anchor;
  if (!ctx.found.includes(profile)) ctx.found.push(profile);
  return html`${anchor}${ctx.profile(profile)}`;
}

// Inline spans include escaped punctuation as literal text (never scanned again as a link).
// Every span is bounded, so a long line of unmatched marks costs little.
const INLINE = /(`{1,16})([^`\n]|[^`\n][^\n]{0,500}?[^`\n])\1(?!`)|\[([^\[\]\n]{1,500})\]\(\s*([^()\s]{1,2000})\s*\)|(https:\/\/[^\s<>"'`\[\]]{1,2000})|\*\*(?=\S)([^\n]{0,500}?\S)\*\*|__(?=\S)([^\n]{0,500}?\S)__(?!\w)|\*(?=[^\s*])([^*\n]{0,500}?[^\s*])\*|(?<![\w])_(?=[^\s_])([^_\n]{0,500}?[^\s_])_(?!\w)|\\([\\`*_{}\[\]()#+.!<>|~:=-])/g;

function inline(ctx: Context, text: string, depth = 0, links = true): unknown[] {
  if (depth >= MAX_DEPTH) return [text];
  const out: unknown[] = [];
  let last = 0;
  const scan = new RegExp(INLINE.source, "g");
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    const at = match.index;
    let whole = match[0];
    let piece: unknown;
    if (match[10] !== undefined) piece = match[10];
    else if (match[1] !== undefined) piece = html`<code>${match[2]!.replace(/^ (.*[^ ].*) $/, "$1")}</code>`;
    else if (match[3] !== undefined) {
      const href = links ? answerHref(match[4]!) : null;
      piece = href ? link(ctx, match[4]!, href, inline(ctx, match[3], depth + 1, false)) : whole;
    } else if (match[5] !== undefined && text[at + match[5].length] === "<") {
      // QW16: a URL that runs into a <placeholder> is an example ("https://example.com/in/<name>/"), never a link: the
      // whole of it up to a space stays text, so it reads whole.
      whole = /^\S+/.exec(text.slice(at))![0];
      piece = whole;
    } else if (match[5] !== undefined) {
      // A bare URL gives its trailing punctuation back to the text, and the scan goes on from there.
      whole = trimUrl(match[5]);
      const href = links ? answerHref(whole) : null;
      piece = href ? link(ctx, whole, href, whole, true) : whole;
    } else if (match[6] !== undefined || match[7] !== undefined) piece = html`<strong>${inline(ctx, match[6] ?? match[7]!, depth + 1, links)}</strong>`;
    else piece = html`<em>${inline(ctx, match[8] ?? match[9]!, depth + 1, links)}</em>`;
    if (at > last) out.push(text.slice(last, at));
    out.push(piece);
    last = at + Math.max(whole.length, 1);
    scan.lastIndex = last;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function lines(ctx: Context, paragraph: string[]): unknown[] {
  return paragraph.flatMap((line, index) => index === 0 ? inline(ctx, line) : [html`<br>`, ...inline(ctx, line)]);
}

function block(ctx: Context, item: Block): TemplateResult | typeof nothing {
  const each = (blocks: Block[]) => blocks.map((inner) => block(ctx, inner));
  switch (item.kind) {
    case "p": return html`<p>${lines(ctx, item.lines)}</p>`;
    case "h": return item.level <= 2 ? html`<h3>${inline(ctx, item.text)}</h3>` : html`<h4>${inline(ctx, item.text)}</h4>`;
    case "code": return html`<pre><code>${item.text}</code></pre>`;
    case "hr": return html`<hr>`;
    // Quoted source links are evidence, not recipients. The shared collection
    // must not acquire them for Connect-all, including nested quotes/lists.
    case "quote": return html`<blockquote>${item.blocks.map(inner => block({ ...ctx, profile: undefined }, inner))}</blockquote>`;
    case "list": {
      const items = item.items.map((body) => html`<li>${each(body)}</li>`);
      return item.ordered ? html`<ol start=${item.start}>${items}</ol>` : html`<ul>${items}</ul>`;
    }
    // Its own box scrolls sideways when the table is wider than the answer, so the page never does. Each cell carries its
    // column's name (data-label) for the phone's stacked rows (styles.css); the roles keep it a table to a screen reader
    // when those rows are blocks.
    case "table": {
      const labels = item.head.map((cell) => plainInline(cell));
      const align = (column: number) => item.align[column] || nothing;
      return html`<div class="md-table" data-md-table><table role="table">
        <thead role="rowgroup"><tr role="row">${item.head.map((cell, column) => html`<th role="columnheader" scope="col" data-align=${align(column)}>${inline(ctx, cell)}</th>`)}</tr></thead>
        <tbody role="rowgroup">${item.rows.map((row) => html`<tr role="row">${row.map((cell, column) => html`<td role="cell" data-align=${align(column)} data-label=${labels[column]!}>${inline(ctx, cell)}</td>`)}</tr>`)}</tbody>
      </table></div>`;
    }
  }
}

// F7d (2026-11-05): an answer as plain text for Copy, from the same parse as the screen. Marks go (bold, italics, code
// ticks, heading and quote signs, list bullets); line breaks stay; each list item is its own line (a numbered one keeps
// its number, a nested one is indented); a written link is its words then its URL in brackets, a bare URL stays itself;
// fenced code stays as written. Text the screen shows as source (a link it will not make) stays source here too.
function plainInline(text: string, depth = 0): string {
  if (depth >= MAX_DEPTH) return text;
  let out = "";
  let last = 0;
  const scan = new RegExp(INLINE.source, "g");
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    const at = match.index;
    let whole = match[0];
    let piece: string;
    if (match[10] !== undefined) piece = match[10];
    else if (match[1] !== undefined) piece = match[2]!.replace(/^ (.*[^ ].*) $/, "$1");
    else if (match[3] !== undefined) {
      const href = answerHref(match[4]!);
      const label = plainInline(match[3], depth + 1);
      piece = !href ? whole : label === match[4] || label === href ? match[4]! : `${label} (${match[4]})`;
    } else if (match[5] !== undefined && text[at + match[5].length] === "<") { whole = /^\S+/.exec(text.slice(at))![0]; piece = whole; }
    else if (match[5] !== undefined) { whole = trimUrl(match[5]); piece = whole; }
    else piece = plainInline(match[6] ?? match[7] ?? match[8] ?? match[9]!, depth + 1);
    out += text.slice(last, at) + piece;
    last = at + Math.max(whole.length, 1);
    scan.lastIndex = last;
  }
  return out + text.slice(last);
}

function plainBlock(item: Block, indent: string): string {
  switch (item.kind) {
    case "p": return item.lines.map((line) => indent + plainInline(line)).join("\n");
    case "h": return indent + plainInline(item.text);
    case "code": return item.text.split("\n").map((line) => indent + line).join("\n");
    case "hr": return "";
    case "quote": return plainBlocks(item.blocks, indent);
    case "list": return item.items.map((body, index) => {
      const parts = body.map((inner, at) => plainBlock(inner, at === 0 ? indent : `${indent}  `)).filter((part) => part !== "");
      if (item.ordered && parts.length) parts[0] = `${indent}${item.start + index}. ${parts[0]!.slice(indent.length)}`;
      return parts.join("\n");
    }).join("\n");
    // A table as aligned columns: each as wide as its longest cell, two spaces between, a right-aligned column to the
    // right, a centred one in the middle; no pipes, no dash row.
    case "table": {
      const rows = [item.head, ...item.rows].map((row) => row.map((cell) => plainInline(cell)));
      const width = item.head.map((_, column) => Math.max(...rows.map((row) => [...row[column]!].length)));
      const pad = (text: string, column: number) => {
        const room = width[column]! - [...text].length;
        if (item.align[column] === "right") return " ".repeat(room) + text;
        if (item.align[column] === "center") return " ".repeat(Math.floor(room / 2)) + text + " ".repeat(room - Math.floor(room / 2));
        return text + " ".repeat(room);
      };
      return rows.map((row) => indent + row.map(pad).join("  ").trimEnd()).join("\n");
    }
  }
}

function plainBlocks(blocks: Block[], indent = ""): string {
  return blocks.map((item) => plainBlock(item, indent)).filter((part) => part !== "").join("\n\n");
}

export function plainText(text: string): string {
  if (text.length > MAX_MARKDOWN) return text;
  return plainBlocks(parseBlocks(text.replace(/\r\n?/g, "\n").split("\n")));
}

// The template, and the canonical profile links it shows as links (for "Connect with all").
export function markdown(text: string, options: MarkdownOptions = {}): { view: TemplateResult; profiles: string[] } {
  const ctx: Context = { ...options, found: [] };
  if (text.length > MAX_MARKDOWN) return { view: html`<div class="md plain">${text}</div>`, profiles: [] };
  const view = html`<div class="md">${parseBlocks(text.replace(/\r\n?/g, "\n").split("\n")).map((item) => block(ctx, item))}</div>`;
  return { view, profiles: ctx.found };
}
