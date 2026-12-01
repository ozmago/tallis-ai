// lane memory-trust ("It refused because of something it saw weeks ago"; agent-engineering brief item 4): a fact read
// from a web page carries that page and its day (BrainTimelineEntry source and date) and expires: past PAGE_FACT_DAYS
// days the agent no longer sees it (the customer's page keeps it). A fact the customer said ("job:" from chat) or
// imported never expires. A page's summary that is only an expired fact's words goes with it, and a page left with
// nothing to say is not shown. A body, or a summary the customer rewrote, is the customer's own words (remember writes
// neither), so it stays (Codex MT-1, my call). Settable per cell (config.json pageFactDays, 1 to 365).
// (Jev, memory-trust design: in the cell's access, not deleted 0.92; 14 days 0.94.)
//
// Dependency-free, so the cell's brain store imports it without reaching the browser package (gate-scope).
export interface PageFactEntry { date: string; source: string; text: string }
export interface PageFactHit { summary: string; body: string; timeline: readonly PageFactEntry[] }

export const PAGE_FACT_DAYS = 14;
export function pageFactDays(raw: unknown): number {
  return Number.isInteger(raw) && (raw as number) >= 1 && (raw as number) <= 365 ? (raw as number) : PAGE_FACT_DAYS;
}
const DAY_MS = 24 * 3600_000;
const fromPage = (source: string) => /^https?:\/\//i.test(source);
const same = (s: string) => String(s ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
// Whole days since the entry's day (UTC), or null when the day is not one.
function ageDays(date: string, now: number): number | null {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
  return Number.isNaN(at) ? null : Math.floor((now - at) / DAY_MS);
}
export function expiredPageFact(entry: PageFactEntry, now: number, days = PAGE_FACT_DAYS): boolean {
  if (!fromPage(entry.source)) return false;
  const age = ageDays(entry.date, now);
  return age === null || age > days;       // a page fact with no real day cannot show it is fresh
}
export function freshBrainHits<H extends PageFactHit>(hits: readonly H[], now: number, days = PAGE_FACT_DAYS): H[] {
  return hits.flatMap((hit) => {
    const expired = hit.timeline.filter((e) => expiredPageFact(e, now, days));
    if (!expired.length) return [hit];
    const timeline = hit.timeline.filter((e) => !expiredPageFact(e, now, days));
    const kept = new Set(timeline.map((e) => same(e.text)));
    const gone = new Set(expired.map((e) => same(e.text)));
    const summary = gone.has(same(hit.summary)) && !kept.has(same(hit.summary)) ? "" : hit.summary;
    if (!summary && !hit.body && !timeline.length) return [];
    return [{ ...hit, summary, timeline }];
  });
}
