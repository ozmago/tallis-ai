// How a snapshot reads to the model. The header (the safety frame) is never cut. Elements and text
// fill the rest up to maxTokens; the rest is left for a cursor.
import type { DiffSnapshot, FullSnapshot, PageElement, SafetyFrame } from "@tallis/contracts";
import { tokens } from "./tokens.ts";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function shortHref(href: string, pageUrl: string): string {
  try {
    const h = new URL(href);
    const p = new URL(pageUrl);
    return h.origin === p.origin ? `${h.pathname}${h.search}` : href;
  } catch {
    return href;
  }
}

export function renderHeader(s: { snapshotId: string; generation: number; title: string; safety: SafetyFrame; mode: string; baseSnapshotId?: string }): string {
  const f = s.safety;
  const lines = [
    `# ${f.pageKind} page ${f.canonicalUrl}  (snapshot ${s.snapshotId}, generation ${s.generation}${s.baseSnapshotId ? `, changes since ${s.baseSnapshotId}` : ""})`,
    `title: ${clip(s.title, 160)}`,
  ];
  if (f.warning) lines.push(`WARNING: this is a ${f.pageKind} page. Do not act on it; use requestHelp.`);
  if (f.primaryIdentity) {
    const p = f.primaryIdentity;
    lines.push(`person: ${clip(p.name, 120)}${p.headline ? ` | ${clip(p.headline, 200)}` : ""} | ${p.canonicalUrl}`);
  }
  if (f.connectionState) lines.push(`connection: ${f.connectionState}`);
  if (f.dialogs.length) lines.push(`open dialogs: ${f.dialogs.map((d) => `"${clip(d, 80)}"`).join(", ")}`);
  if (f.activeComposer) lines.push(`composer: [${f.activeComposer.ref}]${f.activeComposer.recipient ? ` to ${clip(f.activeComposer.recipient, 80)}` : ""}`);
  return lines.join("\n");
}

export function renderElement(e: PageElement, pageUrl: string): string {
  let line = `[${e.ref}] ${e.role} "${clip(e.name, 160)}"`;
  if (e.value !== undefined) line += ` value="${clip(e.value, 400).replace(/\n/g, "\\n")}"`;   // one element per line [multi-line message]
  if (e.href) line += ` -> ${clip(shortHref(e.href, pageUrl), 160)}`;
  if (e.disabled) line += " (disabled)";
  return line;
}

const TRUNCATED = "(truncated: call snapshot with the cursor to read more)";
const CUT = " …(cut to fit)";
const MIN_ROOM = 16;                        // tokens a forced entry keeps even when the header leaves none

// One line cut to at most `room` tokens (a binary search on its length), marked as cut.
function cutTo(line: string, room: number): string {
  if (tokens(line) <= room) return line;
  let lo = 0, hi = line.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (tokens(`${line.slice(0, mid)}${CUT}`) <= room) lo = mid; else hi = mid - 1;
  }
  return `${line.slice(0, lo)}${CUT}`;
}

export interface FitResult {
  text: string;
  tokens: number;
  elementsIncluded: number;
  linesIncluded: number;
  complete: boolean;
}

// Fit a header plus elements and text lines under maxTokens. The header always goes in whole.
export function fitView(header: string, elements: PageElement[], lines: string[], pageUrl: string, maxTokens: number, note?: string): FitResult {
  // Reserve room for the section titles and the truncation line, so a cut always makes progress.
  let used = tokens(`${header}\n## elements\n## text\n${TRUNCATED}`) + 2;
  if (note) used += tokens(note) + 1;
  const elLines: string[] = [];
  let ei = 0;
  for (; ei < elements.length; ei++) {
    const l = renderElement(elements[ei]!, pageUrl);
    const t = tokens(l) + 1;
    if (used + t > maxTokens) break;
    elLines.push(l); used += t;
  }
  const textLines: string[] = [];
  let li = 0;
  if (ei === elements.length) {
    for (; li < lines.length; li++) {
      const t = tokens(lines[li]!) + 1;
      if (used + t > maxTokens) break;
      textLines.push(lines[li]!); used += t;
    }
  }
  // At least one entry always goes in, cut to the room left when it does not fit beside the header, so a
  // cursor always moves on (it made no progress on an element too big to fit: STATE, 2026-09-25).
  const put = (element: boolean, room: number) => {
    if (element) { elLines.splice(0, 1, cutTo(renderElement(elements[0]!, pageUrl), room)); ei = 1; }
    else { textLines.splice(0, 1, cutTo(lines[0]!, room)); li = 1; }
  };
  if (ei === 0 && li === 0 && (elements.length || lines.length)) put(elements.length > 0, Math.max(MIN_ROOM, maxTokens - used - 1));
  const compose = () => [header, ...(note ? [note] : []), "## elements", ...elLines, "## text", ...textLines,
    ...(ei === elements.length && li === lines.length ? [] : [TRUNCATED])].join("\n");
  let text = compose();
  let measured = tokens(text);
  // Per-line sums are close but not exact; cut from the end until the measured count fits, down to one entry,
  // which is then cut shorter instead.
  while (measured > maxTokens && textLines.length + elLines.length > 1) {
    if (textLines.length) { textLines.pop(); li--; } else { elLines.pop(); ei--; }
    text = compose();
    measured = tokens(text);
  }
  if (measured > maxTokens && textLines.length + elLines.length === 1) {
    put(elLines.length > 0, Math.max(MIN_ROOM, tokens((elLines.length ? elLines : textLines)[0]!) - (measured - maxTokens)));
    text = compose();
    measured = tokens(text);
  }
  return { text, tokens: measured, elementsIncluded: ei, linesIncluded: li, complete: ei === elements.length && li === lines.length };
}

export function renderFull(s: FullSnapshot, maxTokens = s.maxTokens): string {
  return fitView(renderHeader(s), s.elements, s.text ? s.text.split("\n") : [], s.url, maxTokens).text;
}

// What changed, for the model. Header in full, then the changes.
export function renderDiff(d: DiffSnapshot): string {
  const out = [renderHeader(d), "## changes"];
  for (const e of d.added) out.push(`+ ${renderElement(e, d.url)}`);
  for (const e of d.changed) out.push(`~ ${renderElement(e, d.url)}`);
  for (const r of d.removed) out.push(`- [${r}]`);
  const text = d.textDelta.split("\n").filter((l) => l.startsWith("+") && l.length > 1).map((l) => `+ text: ${l.slice(1)}`);
  out.push(...text);
  return out.join("\n");
}

// A text edit script that rebuilds the new lines exactly from the old ones:
// "=N" keep N lines, "-N" drop N lines, "+line" insert a line.
export function textDelta(oldLines: string[], newLines: string[]): string {
  const n = oldLines.length, m = newLines.length;
  // LCS table; pages are small (a few hundred lines at most).
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i]![j] = oldLines[i] === newLines[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  }
  const ops: string[] = [];
  let i = 0, j = 0, keep = 0, drop = 0;
  const flush = () => { if (keep) { ops.push(`=${keep}`); keep = 0; } if (drop) { ops.push(`-${drop}`); drop = 0; } };
  while (i < n || j < m) {
    if (i < n && j < m && oldLines[i] === newLines[j]) { if (drop) flush(); keep++; i++; j++; }
    else if (j < m && (i >= n || dp[i]![j + 1]! >= dp[i + 1]![j]!)) { flush(); ops.push(`+${newLines[j]}`); j++; }
    else { if (keep) flush(); drop++; i++; }
  }
  flush();
  return ops.join("\n");
}

export function applyTextDelta(oldLines: string[], delta: string): string[] {
  const out: string[] = [];
  let i = 0;
  for (const op of delta ? delta.split("\n") : []) {
    if (op.startsWith("=")) { const k = Number(op.slice(1)); out.push(...oldLines.slice(i, i + k)); i += k; }
    else if (op.startsWith("-")) { i += Number(op.slice(1)); }
    else if (op.startsWith("+")) { out.push(op.slice(1)); }
  }
  out.push(...oldLines.slice(i));
  return out;
}
