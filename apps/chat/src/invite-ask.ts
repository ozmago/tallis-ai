// invite-rewards (lanes/invite-rewards.md): one short ask, at the right moment. After the customer approves a card for
// the first time in a day, one line under that card ("Give a friend a week. Get a week.", Invite, Not now); Not now
// hides it for 14 days. Nowhere else. Kept on this device only (a per-viewer convenience); where storage is shut it
// holds for this page.
export const INVITE_ASK_KEY = "tallis.invite-ask";
export const INVITE_ASK_HIDE_MS = 14 * 24 * 3600_000;

type Store = Pick<Storage, "getItem" | "setItem">;
interface Kept { day?: string; card?: string; hiddenUntil?: number }

let page: Kept = {};
const defaultStore = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
// The customer's own day, in their time zone.
const dayOf = (now: number) => { const d = new Date(now); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

function read(store: Store | null): Kept {
  try {
    const kept = JSON.parse(store?.getItem(INVITE_ASK_KEY) ?? "null");
    if (kept && typeof kept === "object") return kept as Kept;
  } catch { /* shut: this page's copy */ }
  return page;
}
function write(kept: Kept, store: Store | null) {
  try {
    if (!store) throw new Error("no storage");
    store.setItem(INVITE_ASK_KEY, JSON.stringify(kept));
  } catch { page = kept; }
}

// The card the line sits under now (today's first approved card), or null.
export function inviteAskCard(now: number, store: Store | null = defaultStore()): string | null {
  const kept = read(store);
  if ((kept.hiddenUntil ?? 0) > now || kept.day !== dayOf(now)) return null;
  return typeof kept.card === "string" ? kept.card : null;
}

// The customer approved this card now: true when the line goes under it (their first approval today, not hidden).
export function claimInviteAsk(cardId: string, now: number, store: Store | null = defaultStore()): boolean {
  const kept = read(store);
  if ((kept.hiddenUntil ?? 0) > now) return false;
  if (kept.day === dayOf(now)) return kept.card === cardId;
  write({ ...kept, day: dayOf(now), card: cardId }, store);
  return true;
}

// Not now: no line for 14 days.
export function hideInviteAsk(now: number, store: Store | null = defaultStore()) {
  write({ ...read(store), hiddenUntil: now + INVITE_ASK_HIDE_MS }, store);
}
