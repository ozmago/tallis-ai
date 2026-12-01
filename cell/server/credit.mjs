





import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";

export const LOW_CREDIT_FRACTION = 0.2;
export const CREDIT_CHECK_MS = 3600_000;

// The UTC date: one notice of a kind per day.
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

function readKey(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) return "";
    return readFileSync(fd, "utf8").trim();
  } finally { closeSync(fd); }
}

// A probe of the cell's own key: { limit, remaining } in USD, or null (no limit, not OpenRouter, no answer). Only an
// https OpenRouter base URL is asked (a fixture or another provider has no /key). cell-hardening: with `via` (the cell's
// key proxy) the call goes there and keyPath is the proxy's token; the proxy adds the key.
export function keyCreditProbe({ keyPath, baseUrl, via = null, fetchImpl = fetch, timeoutMs = 10_000 }) {
  let url;
  try {
    const base = new URL(String(baseUrl ?? ""));
    if (base.protocol !== "https:" || base.hostname !== "openrouter.ai") return null;
    url = `${(via ?? base.href).replace(/\/+$/, "")}/key`;
  } catch { return null; }
  return async () => {
    let key;
    try { key = readKey(keyPath); } catch { return null; }
    if (!key) return null;
    try {
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return null;
      const data = (await res.json())?.data;
      const limit = data?.limit, remaining = data?.limit_remaining;
      if (!validCredit({ limit, remaining })) return null;
      return { limit, remaining };
    } catch { return null; }
  };
}

export const isLow = (credit) => credit !== null && credit.limit > 0 && credit.remaining < LOW_CREDIT_FRACTION * credit.limit;

// Native monthly Plan usage covers every caller of this tenant's key. Read only, no model calls.
const MONTH_CHECK_MS = 60_000;
const monthOf = now => new Date(now).toISOString().slice(0,7);
const validCredit = value => value && Number.isFinite(value.limit) && value.limit > 0
  && Number.isFinite(value.remaining) && value.remaining <= value.limit;
export class KeyMonthUsage {
  constructor(probe, now = Date.now) { this.probe = probe; this.now = now; this.reading = null; this.checked = null; this.pending = null; this.spentAt = null; }
  fresh(now = this.now()) { return this.checked !== null && now >= this.checked && now-this.checked < MONTH_CHECK_MS && monthOf(now) === monthOf(this.checked); }
  view(now = this.now()) { return this.fresh(now) ? this.reading : null; }
  // F9 (b): this month's last reading, fresh or not (null in a new month or before any): a used-up one is read again
  // before a native turn is refused on it.
  lastOfMonth(now = this.now()) { return this.checked !== null && monthOf(now) === monthOf(this.checked) ? this.reading : null; }
  async refresh() {
    if (this.pending) return this.pending;
    if (this.fresh() || !this.probe) return;
    this.pending = (async () => {
      this.reading = null;
      const started = this.now();
      let value = null; try { value = await this.probe(); } catch { /* unavailable; never keep an old estimate */ }
      if (this.spentAt !== null && this.spentAt >= started) return;   // the provider's refusal came after this read began
      this.checked = this.now();
      // A read crossing the month boundary has ambiguous attribution. Retry on the next view.
      if (monthOf(started) !== monthOf(this.checked)) { this.checked = null; return; }
      if (validCredit(value)) this.reading = { percent: Math.max(0,Math.min(100,Math.round((1-value.remaining/value.limit)*100))), checkedAt: new Date(this.checked).toISOString() };
    })().finally(() => { this.pending = null; });
    return this.pending;
  }
  // F9 key-402: the provider refused a call for credit. That is this month's reading now: used up, fresh for the usual
  // minute; after it, a used-up reading is read again before a turn is refused on it (a top-up gives room).
  spent(now = this.now()) {
    this.spentAt = now; this.checked = now;
    this.reading = { percent: 100, checkedAt: new Date(now).toISOString() };
  }
}
