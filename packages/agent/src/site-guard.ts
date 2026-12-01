// The site guard (site-guard lane, change 4 of docs/research/2026-09-30-user-voice-change-list.md). A user lost an
// account after an agent kept retrying through a site's warnings. The rule the runner applies after every tool, and
// at the start of every turn (a resume after the customer had the screen):
//   - a restriction or rate-limit page, or an HTTP 429 (any request) or 403 (a page load) the browser noted from a
//     site it drives: latch that site's stop in the broker and end the run with the broker's words;
//   - a security check on a site this run already worked on (a page there that was not a warning): latch;
//   - any warning on the first page after the customer had the screen (a hand-back or their pause) is theirs
//     (live-browser lane: their own action never stops the site for the day; Jev after_customer_warning
//     end_run_no_day_stop 0.93): no latch, but the run never drives through it: it leaves that site for good;
//   - a security check first thing: the page tells the agent to ask the customer (the live screen), as a sign-in
//     page does. Anything else the agent does next is a retry through the warning: latch.
// A site stopped today is never opened again by this run (navigate is refused) and a run on it ends. Only the
// customer clears a stop ("Try again now"); nothing here can. Jev latch_any_warning: only_after_signed_in_seen
// (0.89), read as "this run worked on the site", plus the retry rule and the restriction/rate-limit pages that
// latched the tenant before (my own call: never weaker than before).
import type { FullSnapshot, SiteStopCause } from "@tallis/contracts";
import { siteKeyOf } from "@tallis/browser";

// Kept in the run record, so a suspension or a restart keeps it.
export interface SiteGuardState {
  workedOn?: string[];             // sites where this run read a page that was not a warning
  checkpointAt?: string;           // a security check the agent saw and has not yet asked the customer about
  afterHelp?: true;                // the customer just had the screen: a warning on the next page latches
  judgedSnapshotId?: string;       // the page already judged (each page is judged once)
}

// `customer`: the warning showed on the first page after the customer had the screen (no day-long stop).
export interface SiteHit { url: string; cause: SiteStopCause; customer?: true }

// live-browser lane: the run's words for a warning that is the customer's own (the broker's words, site-stop.ts, say
// "today"; these never do: nothing is stopped for the day).
const WHAT: Record<SiteStopCause, string> = {
  checkpoint: "showed a security check",
  restriction: "said your account is restricted",
  rate_limit: "said there were too many requests",
  http_403: "refused to show a page",
  http_429: "answered that there were too many requests",
};
export function customerWarningReason(site: string, cause: SiteStopCause): string {
  return `${site} ${WHAT[cause]} after you used the browser, so I stopped there. It is not stopped for the day: start the job again once the site is fine.`;
}

const pageUrl = (s: FullSnapshot) => s.safety.canonicalUrl || s.url;
export const siteOfPage = (s: FullSnapshot | undefined): string | null => (s ? siteKeyOf(pageUrl(s)) : null);

// The page rules. `lastTool`: the tool that just ran (absent at the start of a turn). Mutates `g`.
export function judgePage(g: SiteGuardState, s: FullSnapshot | undefined, lastTool?: string): SiteHit | null {
  if (lastTool !== undefined && g.checkpointAt) {
    const url = g.checkpointAt;
    delete g.checkpointAt;
    if (lastTool !== "requestHelp" && lastTool !== "finish") return { url, cause: "checkpoint" };
  }
  if (!s || s.snapshotId === g.judgedSnapshotId) return null;
  g.judgedSnapshotId = s.snapshotId;
  const url = pageUrl(s);
  const site = siteKeyOf(url);
  const kind = s.safety.pageKind;
  const afterHelp = g.afterHelp === true;
  delete g.afterHelp;
  if (afterHelp && (kind === "restriction" || kind === "rate_limit" || kind === "checkpoint")) return { url, cause: kind, customer: true };
  if (kind === "restriction" || kind === "rate_limit") return { url, cause: kind };
  if (kind === "checkpoint") {
    if (site !== null && (g.workedOn ?? []).includes(site)) return { url, cause: "checkpoint" };
    g.checkpointAt = url;
    return null;
  }
  if (kind !== "sign_in" && site !== null && !(g.workedOn ?? []).includes(site)) g.workedOn = [...(g.workedOn ?? []), site];
  return null;
}
