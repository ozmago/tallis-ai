// codex-gap lane (item 2): find the parts of a long page that hold a few words, instead of reading it part by part.
// One general helper for both page readers (webFetch and the browser read). Words match at a word start, ignoring case
// and accents ("price" finds "Prices", "cafe" finds "Café"). No site, language or word list: the model chooses the words.

export const FIND_MAX_WORDS = 8;
export const FIND_MAX_PASSAGES = 12;
export const FIND_PASSAGE_CHARS = 700;      // a longer paragraph is split into parts of about this size

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();

// The words to look for: letters or digits, folded, each once, at most FIND_MAX_WORDS. Single letters are dropped
// (they match everywhere); a single digit stays (a number of rooms, a floor).
export function findWords(query: string): string[] {
  const out: string[] = [];
  for (const w of fold(query).split(/[^\p{L}\p{N}]+/u)) {
    if (!w || (w.length < 2 && !/\p{N}/u.test(w)) || out.includes(w)) continue;
    out.push(w);
    if (out.length === FIND_MAX_WORDS) break;
  }
  return out;
}

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// One pattern per word: the word at the start of a word in the folded text.
export function wordMatchers(words: string[]): RegExp[] {
  return words.map((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(w)}`, "u"));
}

// How many of the words a text holds.
export function scoreOf(text: string, matchers: RegExp[]): number {
  const f = fold(text);
  let n = 0;
  for (const m of matchers) if (m.test(f)) n++;
  return n;
}

export interface Passage { offset: number; text: string; score: number }
export interface FindResult { words: string[]; matches: number; passages: Passage[] }

// Paragraphs (split at blank lines), long ones cut at a space near FIND_PASSAGE_CHARS, each with its offset in the text.
export function passagesOf(text: string): { offset: number; text: string }[] {
  const out: { offset: number; text: string }[] = [];
  const re = /\n\s*\n/g;
  let start = 0;
  const push = (from: number, to: number) => {
    let a = from;
    while (a < to) {
      while (a < to && /\s/.test(text[a]!)) a++;
      if (a >= to) break;
      let b = Math.min(to, a + FIND_PASSAGE_CHARS);
      if (b < to) {
        const space = text.lastIndexOf(" ", b);
        if (space > a + FIND_PASSAGE_CHARS / 2) b = space;
      }
      const part = text.slice(a, b).trimEnd();
      if (part) out.push({ offset: a, text: part });
      a = b;
    }
  };
  for (let m = re.exec(text); m; m = re.exec(text)) {
    push(start, m.index);
    start = m.index + m[0].length;
  }
  push(start, text.length);
  return out;
}

// The passages of `text` that hold the most of the words, best first until `maxChars`, then shown in page order.
export function findInText(text: string, query: string, maxChars: number): FindResult {
  const words = findWords(query);
  if (!words.length) return { words, matches: 0, passages: [] };
  const matchers = wordMatchers(words);
  const scored = passagesOf(text).map((p) => ({ ...p, score: scoreOf(p.text, matchers) })).filter((p) => p.score > 0);
  return { words, matches: scored.length, passages: pick(scored, maxChars) };
}

function pick(scored: Passage[], maxChars: number): Passage[] {
  const ranked = [...scored].sort((a, b) => b.score - a.score || a.offset - b.offset);
  const kept: Passage[] = [];
  let used = 0;
  for (const p of ranked) {
    if (kept.length >= FIND_MAX_PASSAGES) break;
    const cost = p.text.length + 24;
    if (kept.length > 0 && used + cost > maxChars) continue;
    kept.push(kept.length === 0 && cost > maxChars ? { ...p, text: p.text.slice(0, Math.max(0, maxChars - 24)) } : p);
    used += Math.min(cost, maxChars);
  }
  return kept.sort((a, b) => a.offset - b.offset);
}

// The found passages as plain text: each starts with its place, so the reader can read on from there.
export function renderFound(r: FindResult): string {
  if (!r.passages.length) return `No part of the page holds any of: ${r.words.join(", ")}.`;
  const more = r.matches > r.passages.length ? ` (the ${r.passages.length} best of ${r.matches})` : "";
  return [`${r.matches} part(s) hold some of: ${r.words.join(", ")}${more}.`, ...r.passages.map((p) => `[at offset ${p.offset}]\n${p.text}`)].join("\n\n");
}

// The browser read: the indexes of the lines that hold the words, best first, with one line of context on each side,
// in page order. Lines are short there (one per text block), so a line is the unit.
export function findLines(lines: readonly string[], query: string, maxLines = 60): { words: string[]; matches: number; keep: number[] } {
  const words = findWords(query);
  if (!words.length) return { words, matches: 0, keep: [] };
  const matchers = wordMatchers(words);
  const hits = lines.map((l, i) => ({ i, score: scoreOf(l, matchers) })).filter((h) => h.score > 0);
  const keep = new Set<number>();
  for (const h of [...hits].sort((a, b) => b.score - a.score || a.i - b.i)) {
    if (keep.size >= maxLines) break;
    for (const j of [h.i - 1, h.i, h.i + 1]) if (j >= 0 && j < lines.length) keep.add(j);
  }
  return { words, matches: hits.length, keep: [...keep].sort((a, b) => a - b) };
}
