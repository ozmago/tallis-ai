// share-at-wow (lanes/share-at-wow.md): a person who just got a great result has no easy moment to show a friend. After
// a job whose first card the customer approved (never rejected one) ended done with a checked action, one short line
// under its answer: "Share this?". The tap opens the same choice as Share (the result card, counts only, or the steps
// page the customer checks before a link exists), so a job with private data is shared only as the customer picks.
// Only a job that ended while the chat was open; once a day; never again after 3 lines in a row went untapped. Kept on
// this device only (a per-viewer convenience); where storage is shut it holds for this page.
import { countsOfReceipt, countsOfReport, shareable, type ShareCounts } from "./share-card.ts";
import type { ChatRow } from "./types.ts";

export const SHARE_ASK_KEY = "tallis.share-ask";
export const SHARE_ASK_MAX_IGNORED = 3;

type Store = Pick<Storage, "getItem" | "setItem">;
interface Kept { day?: string; runId?: string; tapped?: boolean; ignored?: number }

let page: Kept = {};
const defaultStore = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const dayOf = (now: number) => { const d = new Date(now); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const ignoredOf = (kept: Kept) => (Number.isSafeInteger(kept.ignored) && kept.ignored! > 0 ? kept.ignored! : 0);

function read(store: Store | null): Kept {
  try {
    const kept = JSON.parse(store?.getItem(SHARE_ASK_KEY) ?? "null");
    if (kept && typeof kept === "object") return kept as Kept;
  } catch { /* shut: this page's copy */ }
  return page;
}
function write(kept: Kept, store: Store | null) {
  try {
    if (!store) throw new Error("no storage");
    store.setItem(SHARE_ASK_KEY, JSON.stringify(kept));
  } catch { page = kept; }
}

// What the line would share for this run, or null: the run's first card (approval or plan) was approved and none of
// its cards was rejected, and its job has a done action checked on the page (the same rule as the Share button).
export function shareAskFor(rows: readonly ChatRow[], runId: string): { counts: ShareCounts; jobId: string } | null {
  const cards = rows.filter((row): row is Extract<ChatRow, { kind: "approval" | "plan" }> => (row.kind === "approval" || row.kind === "plan") && row.runId === runId);
  if (!cards.length || cards[0]!.answer !== "approved" || cards.some((card) => card.answer === "rejected")) return null;
  const report = rows.find((row): row is Extract<ChatRow, { kind: "report" }> => row.kind === "report" && row.report.runId === runId);
  if (report) return report.report.done.length ? { counts: countsOfReport(report.report), jobId: report.report.jobId } : null;
  const proposals = new Set(cards.flatMap((card) => (card.kind === "approval" ? [card.proposalId] : [])));
  const done = rows.filter((row): row is Extract<ChatRow, { kind: "receipt" }> => row.kind === "receipt" && proposals.has(row.receipt.proposalId) && shareable(row.receipt, row.proof ?? null));
  if (!done.length) return null;
  const counts: ShareCounts = {};
  for (const row of done) for (const [kind, n] of Object.entries(countsOfReceipt(row.receipt)) as [keyof ShareCounts, number][]) counts[kind] = (counts[kind] ?? 0) + n;
  return { counts, jobId: done[0]!.receipt.jobId };
}

// The run the line sits under now (today's, not tapped yet), or null.
export function shareAskRun(now: number, store: Store | null = defaultStore()): string | null {
  const kept = read(store);
  return kept.day === dayOf(now) && kept.tapped !== true && typeof kept.runId === "string" ? kept.runId : null;
}

// A job that may be shared just ended: true when the line goes under it (the day's first, while asks are still taken).
// A line before it that went untapped counts as ignored; a tap starts the count again.
export function claimShareAsk(runId: string, now: number, store: Store | null = defaultStore()): boolean {
  const kept = read(store);
  if (kept.day === dayOf(now)) return kept.runId === runId && kept.tapped !== true;
  const ignored = ignoredOf(kept) + (typeof kept.runId === "string" && kept.tapped !== true ? 1 : 0);
  if (ignored >= SHARE_ASK_MAX_IGNORED) { write({ ignored }, store); return false; }
  write({ day: dayOf(now), runId, ignored }, store);
  return true;
}

// The customer tapped "Share this?": the line goes, and the ignored count starts again.
export function tapShareAsk(runId: string, store: Store | null = defaultStore()) {
  const kept = read(store);
  if (kept.runId === runId) write({ ...kept, tapped: true, ignored: 0 }, store);
}
