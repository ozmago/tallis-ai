// Site stops (site-guard lane, 2026-09-30, change 4 of docs/research/2026-09-30-user-voice-change-list.md). A user
// lost an account after an agent kept retrying through a site's warnings. When a site the agent drives shows a
// security check, a restriction or a rate limit, or answers HTTP 403 (a page) or 429, the broker latches a stop for
// that site alone, for the rest of the customer's day: every proposal and claim on it is refused, the cell keeps
// its queued jobs waiting and the agent does not open its pages. Only the customer clears it ("Try again now"),
// and the clear is recorded. Other sites go on.
//
// The types are the contract's (SiteStop, SiteStopCause; contracts 61116e2).
import type { Iso, SiteStop, SiteStopCause } from "@tallis/contracts";
import { registrableDomain } from "./site.ts";
import { DAY_MS } from "./util.ts";

// A closed list: the broker writes the customer's words from it, never from page text or the agent's prose.
export type { SiteStop, SiteStopCause };
export const SITE_STOP_CAUSES: readonly SiteStopCause[] = ["checkpoint", "restriction", "rate_limit", "http_403", "http_429"];

// The record of every latch and every clear, oldest first. `by` says who: the agent latches, only the customer
// clears (an expired stop simply stops counting; nothing is written for it).
export interface SiteStopEntry {
  site: string;
  event: "latched" | "cleared";
  by: "agent" | "customer";
  cause?: SiteStopCause;
  at: Iso;
}
export interface SiteStopState { stops: Record<string, SiteStop>; log: SiteStopEntry[] }
export const SITE_STOP_LOG_MAX = 1000;

// The site a page is on: its registrable domain from the public suffix list, else (an IP address, a local name,
// a loopback fixture) its host with the port. Null when it is not an http(s) URL. The browser package has the same
// function (site-target.ts siteKeyOf); a test keeps them equal.
export function siteKeyOf(url: unknown): string | null {
  if (typeof url !== "string") return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const key = registrableDomain(u.hostname) ?? u.host.toLowerCase();
  return key && key.length <= 260 ? key : null;
}

const WHAT: Record<SiteStopCause, string> = {
  checkpoint: "showed a security check",
  restriction: "said your account is restricted",
  rate_limit: "said there were too many requests",
  http_403: "refused to show a page (HTTP 403)",
  http_429: "answered that there were too many requests (HTTP 429)",
};

export function siteStopReason(site: string, cause: SiteStopCause): string {
  return `${site} ${WHAT[cause]}. I stopped and will not go back there today.`;
}

// When a stop latched at `now` ends: the next midnight in `timeZone` (an IANA name), or 24 hours when there is no
// time zone or it is not one Intl knows. Never earlier than now, never later than 26 hours (a DST day).
export function siteStopUntil(now: number, timeZone?: string): number {
  if (timeZone) {
    const midnight = nextLocalMidnight(now, timeZone);
    if (midnight !== null && midnight > now && midnight <= now + DAY_MS + 2 * 3600_000) return midnight;
  }
  return now + DAY_MS;
}

export function validTimeZone(timeZone: unknown): string | undefined {
  if (typeof timeZone !== "string" || !timeZone) return undefined;
  try { new Intl.DateTimeFormat("en-US", { timeZone }); return timeZone; } catch { return undefined; }
}

// The first instant whose local date is not today's: a search over time, so a day that starts at 01:00 (summer time
// beginning at midnight, review SG-06) or any other offset change is handled without offset arithmetic.
function nextLocalMidnight(now: number, timeZone: string): number | null {
  let format: Intl.DateTimeFormat;
  try { format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }); } catch { return null; }
  const day = (t: number) => format.format(t);
  const today = day(now);
  let lo = now;
  let hi = now + DAY_MS + 3 * 3600_000;
  if (day(hi) === today) return null;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (day(mid) === today) lo = mid; else hi = mid;
  }
  return hi;
}
