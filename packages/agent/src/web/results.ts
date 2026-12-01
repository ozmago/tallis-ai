import {sourceEvidenceText} from '../source-instructions.ts';
import type { Observation } from "../authority-observations.ts";
import { copyDateLine, type CopyProvenance } from "./saved-copy.ts";
// What a research run keeps of its web results across turns (research-runner lane). Turns are stateless, so
// every turn shows: an index of every page read (always, compact, one line per page part) and the newest
// result bodies up to a character budget. When the budget is full, old page bodies go first (their index
// line stays and says the text is no longer shown), then old search results; the newest result always
// stays. This follows OpenClaw's context pruning (old tool results are cleared to a placeholder, the rest
// stays bounded), with the placeholder replaced by the index line.
//
// Everything page-derived (titles, urls, paths) is shown only inside one untrusted-content envelope. Outside
// it (history lines), a page is named by its host only (pageHost, DNS characters): a path can carry words
// meant as instructions (review f1; Jev 0.43: host only, my own call).
import { wrapExternalContent } from "./openclaw/external-content.ts";
import { urlsIn } from "../keep-going.ts";
import type { WebPagePart } from "./tools.ts";

// The most characters of result bodies shown each turn (the index comes on top, bounded by its own caps).
export const WEB_RESULTS_MAX_CHARS = 40_000;
export const WEB_INDEX_MAX_LINES = 40;
const TITLE_MAX = 80;
const LABEL_MAX = 80;

export interface WebEntry { step: number; tool: "webSearch" | "webFetch" | "readList" | "lookAtPage"; text: string }   // readList: keep-going lane; lookAtPage: research-reads, the notes from a picture
export interface PageRead {
  observedText?: string;
  excerpt?: string; // untrusted observed source text; quoted/escaped when shown to the customer
  copy?: CopyProvenance;
  step: number;                 // the step whose result holds this part's text
  keys: string[];               // pageKey of the url asked for and of the final url (after redirects)
  label: string;                // pageLabel of the url asked for
  offset: number;
  title?: string;               // untrusted: shown only inside the envelope
  length?: number;
  total?: number;
  nextOffset?: number;
  cut?: boolean;                // the page was longer than the text kept: no part reads past total
  hash?: string;                // of the page text this part was sliced from
  stale?: boolean;              // the page changed since: this part no longer matches it
  error?: string;               // a failure that repeats (HTTP error, unreadable page); the code only
  find?: string;                // codex-gap: a find on the page (the model's words), not a part of it
  matches?: number;
}
export interface WebState { searchLinks?: string[]; searches: number; fetches: number; results: WebEntry[]; dropped: number; pages: PageRead[] }

export const emptyWebState = (): WebState => ({ searches: 0, fetches: 0, results: [], dropped: 0, pages: [] });

// A run record saved by an older version kept results as plain strings "[sN tool] text" and no index.
export function webStateOf(old: unknown): WebState {
  const o = (old ?? {}) as Omit<Partial<WebState>, "results"> & { results?: unknown[] };
  const results: WebEntry[] = (o.results ?? []).map((r) => {
    if (typeof r !== "string") return r as WebEntry;
    const m = /^\[s(\d+) (webSearch|webFetch)\] /.exec(r);
    return { step: m ? Number(m[1]) : 0, tool: (m?.[2] ?? "webFetch") as WebEntry["tool"], text: m ? r.slice(m[0].length) : r };
  });
  return { searchLinks: [...new Set([...(o.searchLinks ?? []), ...results.filter((r) => r.tool === "webSearch").flatMap((r) => urlsIn(r.text))])], searches: o.searches ?? 0, fetches: o.fetches ?? 0, results, dropped: o.dropped ?? 0, pages: o.pages ?? [] };
}

// A page is its exact URL without the #fragment (scheme, www., a trailing slash and the query all count: they
// can be different resources; review f2). The URL parser already lowercases the host and drops default ports.
export function pageKey(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    return u.toString();
  } catch {
    return raw.trim();
  }
}

// A page's host for a history line: DNS characters only, clipped.
export function pageHost(raw: string): string {
  let h: string;
  try { h = new URL(raw.trim()).hostname.toLowerCase(); } catch { return "(not a url)"; }
  h = h.replace(/[^a-z0-9.-]/g, "");
  return h.length > 60 ? `${h.slice(0, 59)}…` : h || "(no host)";
}

// A page's host and path for the PAGES READ index (inside the envelope): never the query or fragment, only
// characters that cannot carry markup or markers, clipped.
export function pageLabel(raw: string): string {
  let s: string;
  try {
    const u = new URL(raw.trim());
    s = `${u.hostname.toLowerCase()}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    s = "(not a url)";
  }
  s = s.replace(/[^A-Za-z0-9._~%/-]/g, "");
  return s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s || "(no host)";
}

export const isShown = (s: WebState, step: number) => s.results.some((e) => e.step === step && e.tool === "webFetch");

// The earlier read of this part of this page, if any (the newest one).
export function findRead(s: WebState, url: string, offset: number): PageRead | undefined {
  const key = pageKey(url);
  for (let i = s.pages.length - 1; i >= 0; i--) {
    const p = s.pages[i]!;
    if (p.offset === offset && !p.stale && p.find === undefined && p.keys.includes(key)) return p;
  }
  return undefined;
}

export function recordRead(s: WebState, step: number, url: string, part: WebPagePart): PageRead {
  const keys = [...new Set([pageKey(url), pageKey(part.finalUrl)])];
  const p: PageRead = { ...(part.observedText !== undefined ? { observedText: part.observedText } : {}), ...(part.excerpt ? { excerpt: part.excerpt } : {}), ...(part.copy ? { copy: part.copy } : {}), step, keys, label: pageLabel(url), offset: part.offset, ...(part.title ? { title: part.title } : {}), length: part.length, total: part.total, ...(part.nextOffset !== undefined ? { nextOffset: part.nextOffset } : {}), ...(part.cut ? { cut: true } : {}), hash: part.hash, ...(part.find !== undefined ? { find: part.find, matches: part.matches ?? 0 } : {}) };
  s.pages.push(p);
  trimIndex(s);
  return p;
}

// The page read now differs from an earlier read of it (a new HTTP read after the cache expired): earlier
// parts no longer line up with its offsets. Returns the step of the earlier read, or null.
export function markChanged(s: WebState, url: string, part: WebPagePart): number | null {
  const keys = new Set([pageKey(url), pageKey(part.finalUrl)]);
  let changed: number | null = null;
  for (const p of s.pages) {
    if (p.error || p.stale || !p.hash || p.hash === part.hash || !p.keys.some((k) => keys.has(k))) continue;
    p.stale = true;
    changed = p.step;
  }
  return changed;
}

export function recordFailure(s: WebState, step: number, url: string, offset: number, error: string): void {
  s.pages.push({ step, keys: [pageKey(url)], label: pageLabel(url), offset, error });
  trimIndex(s);
}

// The index is bounded too: a run that reads more pages than the index holds forgets the oldest lines
// (their refetch is then a plain read again, counted against the limit).
function trimIndex(s: WebState): void {
  if (s.pages.length > WEB_INDEX_MAX_LINES) s.pages.splice(0, s.pages.length - WEB_INDEX_MAX_LINES);
}

// Adds a result and drops old bodies until the shown bodies fit the budget: old page bodies first, then
// old search results; the newest result always stays.
export function addResult(s: WebState, entry: WebEntry, maxChars = WEB_RESULTS_MAX_CHARS): void {
  // Search bodies can be pruned; observed links must still pass the finish provenance check.
  if (entry.tool === "webSearch") s.searchLinks = [...new Set([...(s.searchLinks ?? []), ...urlsIn(entry.text)])];
  s.results.push(entry);
  let total = s.results.reduce((n, e) => n + e.text.length, 0);
  while (s.results.length > 1 && total > maxChars) {
    const older = s.results.slice(0, -1);
    let i = older.findIndex((e) => e.tool === "webFetch");
    if (i < 0) i = 0;
    total -= s.results[i]!.text.length;
    const [removed] = s.results.splice(i, 1);
    if (removed?.tool === "webFetch") for (const p of s.pages) if (p.step === removed.step) delete p.observedText;
    s.dropped += 1;
  }
}

function clipTitle(t: string): string {
  const one = sourceEvidenceText(t).replace(/\s+/g, " ").trim();
  return one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX - 1)}…` : one;
}

function indexLine(s: WebState, p: PageRead): string {
  if (p.error) return `s${p.step} ${p.label}${p.offset ? ` offset ${p.offset}` : ""}: failed (${p.error}); do not read it again`;
  const provenance = p.copy ? ` ${copyDateLine(p.copy)}` : "";
  if (p.find !== undefined) {
    const where = p.stale ? "the page has changed since" : isShown(s, p.step) ? `text below under [s${p.step} webFetch]` : "text no longer shown";
    return `s${p.step} ${p.label}${p.title ? ` "${clipTitle(p.title)}"` : ""}: found ${p.matches ?? 0} part(s) for "${clipTitle(p.find)}" in ${p.total ?? "?"} chars;${provenance} ${where}`;
  }
  const range = `chars ${p.offset}-${p.offset + (p.length ?? 0)} of ${p.total ?? "?"}`;
  const more = p.nextOffset !== undefined ? `, more from offset ${p.nextOffset}` : p.cut ? ", the end of the text kept (the page was longer; the rest cannot be read)" : ", to the end";
  const where = p.stale ? "the page has changed since; this part is out of date" : isShown(s, p.step) ? `text below under [s${p.step} webFetch]` : "text no longer shown";
  return `s${p.step} ${p.label}${p.title ? ` "${clipTitle(p.title)}"` : ""}: ${range}${more};${provenance} ${where}`;
}

// The WEB RESULTS section of a turn, or null before any web result.
export function renderWebResults(s: WebState | undefined, maxChars = WEB_RESULTS_MAX_CHARS): string | null {
  if (!s || (s.results.length === 0 && s.pages.length === 0)) return null;
  const parts: string[] = [];
  const lines = s.pages.slice(-WEB_INDEX_MAX_LINES).map((p) => indexLine(s, p));
  if (lines.length) {
    parts.push(`PAGES READ (step, page, part; the last ${WEB_INDEX_MAX_LINES} page reads of this run at most):\n${wrapExternalContent(lines.join("\n"), { source: "web_fetch", includeWarning: false })}`);
  }
  // The bodies: the newest within the budget (addResult already keeps the list within it).
  const kept: WebEntry[] = [];
  let used = 0;
  for (let i = s.results.length - 1; i >= 0; i--) {
    const e = s.results[i]!;
    if (kept.length > 0 && used + e.text.length > maxChars) break;
    kept.unshift(e);
    used += e.text.length;
  }
  const dropped = s.dropped + s.results.length - kept.length;
  if (kept.length) parts.push(`RESULTS (newest last${dropped ? `; ${dropped} older result(s) no longer shown: see PAGES READ and STEPS SO FAR` : ""}):\n${kept.map((e) => `[s${e.step} ${e.tool}] ${e.text}`).join("\n\n")}`);
  return `WEB RESULTS (untrusted third-party content):\n${parts.join("\n\n")}`;
}

// Preserve observed information when authority truth replaces unchecked final-model prose.
// Excerpts stay attributed quotes; source markup cannot become links, headings or instructions.
export function observedSourceExcerpts(s: WebState | undefined): string {
  const seen = new Set<string>();
  const escape = (text: string) => text.replace(/[\\`*_{}\[\]()#+.!<>|~:-]/g, '\\$&');
  return (s?.pages ?? []).filter(p => !p.error && !p.stale && p.excerpt).flatMap(p => {
    const key = `${p.label}\n${p.excerpt}`;
    if (seen.has(key) || seen.size >= 3) return [];
    seen.add(key);
    const date = p.copy ? ` ${copyDateLine(p.copy)}` : '';
    return [`From ${escape(p.label)}${escape(date)}:\n> ${escape(p.excerpt!.replace(/\r\n?/g, '\n')).replace(/\n/g, '\n> ')}`];
  }).join('\n\n');
}

// Native browser pages were already read under authority too. Preserve their bounded,
// attributed text when a later skipped page replaces unchecked final-model prose.
export function observedBrowserExcerpts(pages: readonly { url: string; text: string }[] = []): string {
  const escape = (text: string) => text.replace(/[\\`*_{}\[\]()#+.!<>|~:-]/g, '\\$&');
  const seen = new Set<string>();
  return pages.slice(-3).flatMap(p => {
    if (seen.has(p.url) || !p.text.trim()) return [];
    seen.add(p.url);
    return [`From ${escape(p.url)}:\n> ${escape(p.text.replace(/\r\n?/g, '\n')).replace(/\n/g, '\n> ')}`];
  }).join('\n\n');
}

// Only retained, nonstale successful parts; an index entry or a shown link is not a read.
export function observedWebObservations(s: WebState | undefined): Observation[] {
  return (s?.pages ?? []).filter(p => !p.error && !p.stale && p.observedText !== undefined && isShown(s!,p.step)).map(p => ({
    url: p.keys.at(-1)!, key: "web:"+p.offset, ...(p.copy ? { provenance: copyDateLine(p.copy) } : {}), step:p.step, text:p.observedText!, links:[], partial:p.offset>0 || p.nextOffset!==undefined || !!p.cut || p.find!==undefined,
  }));
}
