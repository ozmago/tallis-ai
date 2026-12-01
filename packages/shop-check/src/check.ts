// The free site check: read a public site's own pages, as a visitor would, and list what gets in a buyer's way.
// Read-only by construction: GET only, no cookies, no forms sent, no scripts run, same site only, robots.txt obeyed,
// a page cap and a time budget, public addresses only. No model: it costs nothing per run.
//
//   const report = await checkSite("https://shop.example/", { maxPages: 25 });
import { load, NOT_FOLLOWED, USER_AGENT_TOKEN, type Loaded, type LoadOptions } from "./fetch.ts";
import { readPage } from "./page.ts";
import { ALLOW_ALL, DENY_ALL, parseRobots, type Robots } from "./robots.ts";

export interface CheckOptions {
  maxPages?: number;           // pages opened, robots.txt not counted (default 25)
  budgetMs?: number;           // the whole check (default 60 s); pages not reached are said, not guessed
  pageTimeoutMs?: number;      // one page (default 10 s)
  slowMs?: number;             // a page slower than this is slow (default 3 s)
  maxBytes?: number;           // one page (default 2 MB)
  concurrency?: number;        // pages at once (default 2)
  allowAddress?: LoadOptions["allowAddress"];
  now?: () => Date;
}

export interface BrokenLink { url: string; status: number; error?: string; from: string; text: string }
export interface CheckReport {
  site: string;                // the origin checked
  startUrl: string;
  checkedAt: string;           // ISO time
  outcome: "checked" | "robots" | "unreachable" | "refused" | "moved";
  reason?: string;             // for robots, unreachable, refused
  movedTo?: string;            // moved: the first page sends visitors to another site (check that one instead)
  pagesChecked: number;
  pagesSkippedByRobots: number;
  stoppedEarly: boolean;       // the page cap or the time budget ended it with pages left
  broken: BrokenLink[];
  noPrice: { url: string; title: string }[];
  slow: { url: string; ms: number }[];
  contactWays: string[];       // email, phone, form, contact-link (found on any page)
  productPages: number;
  slowMs: number;              // the threshold used for "slow"
}

// One site: the same host with or without www., over http or https (a shop moving to https is still the shop).
const sameSite = (a: URL, b: URL) => a.port === b.port && a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "");
const isHtml = (l: Loaded) => !l.contentType || /html/i.test(l.contentType);
// Links to files a visitor downloads rather than reads: not opened, not judged.
const FILE_EXT = /\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|zip|gz|mp4|mp3|webm|woff2?|ttf|css|js|xml|json|txt|docx?|xlsx?|csv)$/i;

export async function checkSite(startUrl: string, opts: CheckOptions = {}): Promise<CheckReport> {
  const maxPages = opts.maxPages ?? 25;
  const budgetEnd = Date.now() + (opts.budgetMs ?? 60_000);
  const slowMs = opts.slowMs ?? 3000;
  const loadOpts = (follow?: LoadOptions["follow"]): LoadOptions => ({
    follow,
    timeoutMs: Math.max(1, Math.min(opts.pageTimeoutMs ?? 10_000, budgetEnd - Date.now())),
    maxBytes: opts.maxBytes ?? 2_000_000,
    allowAddress: opts.allowAddress,
  });
  let start: URL;
  try { start = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(startUrl.trim()) ? startUrl.trim() : `https://${startUrl.trim()}`); } catch { start = new URL("invalid:"); }
  start.hash = "";
  const report: CheckReport = {
    site: start.protocol.startsWith("http") ? start.origin : "", startUrl: start.href, checkedAt: (opts.now?.() ?? new Date()).toISOString(),
    outcome: "checked", pagesChecked: 0, pagesSkippedByRobots: 0, stoppedEarly: false,
    broken: [], noPrice: [], slow: [], contactWays: [], productPages: 0, slowMs,
  };
  if (start.protocol !== "http:" && start.protocol !== "https:") return { ...report, outcome: "refused", reason: "not a web address" };
  if (start.username || start.password) return { ...report, outcome: "refused", reason: "address carries a password" };

  // robots.txt first: it may say "do not look" for the whole site.
  // Its redirects stay on this site (http to https, www); one to another site counts as no answer: do not look.
  const robotsLoad = await load(new URL("/robots.txt", start).href, { ...loadOpts((next) => sameSite(next, start)), maxBytes: 500_000 });
  if (robotsLoad.error === "blocked address") return { ...report, outcome: "refused", reason: "not a public address" };
  let robots: Robots;
  if (robotsLoad.status >= 200 && robotsLoad.status < 300) robots = parseRobots(robotsLoad.body, USER_AGENT_TOKEN);
  else if (robotsLoad.status >= 400 && robotsLoad.status < 500) robots = ALLOW_ALL;
  else robots = DENY_ALL;
  if (robotsLoad.error === NOT_FOLLOWED) robots = DENY_ALL;
  else if (robotsLoad.status === 0) return { ...report, outcome: "unreachable", reason: robotsLoad.error ?? "no answer" };
  if (!robots.allows(start.pathname + start.search)) {
    const reason = robotsLoad.error === NOT_FOLLOWED ? "the site's robots file is on another site"
      : robotsLoad.status >= 500 ? "the site's robots file did not answer" : "the site asks robots not to look";
    return { ...report, outcome: "robots", reason };
  }
  const delayMs = Math.min(robots.crawlDelayS, 5) * 1000;

  const seen = new Set<string>([start.href]);
  const queue: { url: string; from: string; text: string }[] = [{ url: start.href, from: "", text: "" }];
  const contact = new Set<string>();
  let opened = 0;

  const visit = async (item: { url: string; from: string; text: string }) => {
    // A redirect is followed only to a new page of this site that robots.txt allows, within the page cap (each hop is
    // a page opened); the rest stop there, and a stop is not a broken link.
    let offSite = false;
    const got = await load(item.url, loadOpts((next) => {
      next.hash = "";
      if (!sameSite(next, start)) { offSite = true; return false; }
      if (seen.has(next.href) || !robots.allows(next.pathname + next.search)) return false;
      if (opened >= maxPages) { report.stoppedEarly = true; return false; }
      seen.add(next.href);
      opened++;
      report.pagesChecked++;
      return true;
    }));
    report.pagesChecked++;
    if (got.error === NOT_FOLLOWED) {
      if (!item.from && offSite) { report.outcome = "moved"; report.movedTo = new URL(got.redirects.at(-1)!).origin; }
      return;
    }
    if (got.error === "timed out" && Date.now() >= budgetEnd) { report.stoppedEarly = true; return; }
    if (got.error || got.status >= 400) {
      // Broken: gone (404, 410), a server error, no answer, or a redirect that leads nowhere. 401, 403 and 429 are a
      // door or a pause, not a dead link.
      const dead = !!got.error || got.status === 404 || got.status === 410 || got.status >= 500;
      if (item.from && dead) report.broken.push({ url: item.url, status: got.status, from: item.from, text: item.text, ...(got.error ? { error: got.error } : {}) });
      else if (!item.from) { report.outcome = "unreachable"; report.reason = got.error ?? `the page answered ${got.status}`; }
      return;
    }
    const final = new URL(got.finalUrl);
    if (!sameSite(final, start) || !isHtml(got)) return;
    if (got.ms > slowMs) report.slow.push({ url: item.url, ms: got.ms });
    const facts = readPage(got.body, got.finalUrl);
    facts.contact.forEach((c) => contact.add(c));
    if (facts.product) {
      report.productPages++;
      if (!facts.price) report.noPrice.push({ url: item.url, title: facts.title });
    }
    for (const link of facts.links) {
      const u = new URL(link.url);
      if (!sameSite(u, start) || seen.has(u.href) || FILE_EXT.test(u.pathname)) continue;
      seen.add(u.href);
      if (!robots.allows(u.pathname + u.search)) { report.pagesSkippedByRobots++; continue; }
      queue.push({ url: u.href, from: item.url, text: link.text });
    }
  };

  const workers = Array.from({ length: Math.max(1, opts.concurrency ?? 2) }, async () => {
    for (;;) {
      if (report.outcome !== "checked") return;
      if (Date.now() >= budgetEnd || opened >= maxPages) { if (queue.length) report.stoppedEarly = true; return; }
      const item = queue.shift();
      if (!item) {
        // Another worker may still add links: wait for it while any page is in flight.
        if (opened > report.pagesChecked) { await new Promise((r) => setTimeout(r, 20)); continue; }
        return;
      }
      opened++;
      await visit(item);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    }
  });
  await Promise.all(workers);
  report.contactWays = [...contact].sort();
  report.broken.sort((a, b) => a.url.localeCompare(b.url));
  report.slow.sort((a, b) => b.ms - a.ms);
  return report;
}
