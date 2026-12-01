// weekly-summary: the cell's week answer (GET /chat/week), each field checked. Its own file with no lit, so the bridge
// loads under node's own TypeScript in tests (week-card.ts draws the card).

export type WeekHighlight = { kind: "drafts"; count: number } | { kind: "sent"; count: number; noun: "messages" | "invitations" | "actions" } | { kind: "jobs"; count: number };
export interface WeekItem { jobId: string; title: string | null; at: string }
export interface WeekView {
  id: string; start: string; end: string; timeZone: string; highlight: WeekHighlight;
  jobsDone: number; jobs: WeekItem[]; draftsApproved: number; sent: number; sends: WeekItem[];
  waiting: { cards: number; help: number };
}

const WEEK_ID = /^\d{4}-W\d{2}$/;
const count = (n: unknown) => (Number.isSafeInteger(n) && (n as number) >= 0 ? Math.min(n as number, 999) : null);
const at = (s: unknown) => (typeof s === "string" && Number.isFinite(Date.parse(s)) ? s : null);
const items = (list: unknown): WeekItem[] => (Array.isArray(list) ? list.slice(0, 10) : []).flatMap((x: any) => {
  const when = at(x?.at);
  if (!when || typeof x?.jobId !== "string") return [];
  const title = typeof x.title === "string" ? x.title.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 80) || null : null;
  return [{ jobId: x.jobId, title, at: when }];
});

// The cell's answer, each field checked; null when there is no card or it is not one this page can show.
export function weekShown(payload: any): WeekView | null {
  const w = payload?.week;
  if (!w || typeof w.id !== "string" || !WEEK_ID.test(w.id) || !at(w.start) || !at(w.end)) return null;
  const h = w.highlight;
  const n = count(h?.count);
  if (n === null || n < 1) return null;
  let highlight: WeekHighlight;
  if (h.kind === "drafts" || h.kind === "jobs") highlight = { kind: h.kind, count: n };
  else if (h.kind === "sent" && ["messages", "invitations", "actions"].includes(h.noun)) highlight = { kind: "sent", count: n, noun: h.noun };
  else return null;
  const jobsDone = count(w.jobsDone), draftsApproved = count(w.draftsApproved), sent = count(w.sent);
  const cards = count(w.waiting?.cards), help = count(w.waiting?.help);
  if (jobsDone === null || jobsDone < 1 || draftsApproved === null || sent === null || cards === null || help === null) return null;
  let timeZone = "UTC";
  try { if (typeof w.timeZone === "string") timeZone = new Intl.DateTimeFormat("en", { timeZone: w.timeZone }).resolvedOptions().timeZone; } catch { /* UTC */ }
  return { id: w.id, start: w.start, end: w.end, timeZone, highlight, jobsDone, jobs: items(w.jobs), draftsApproved, sent, sends: items(w.sends), waiting: { cards, help } };
}
