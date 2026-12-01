// Site targets as the broker checks them (any-site lane, 2026-09-29): the broker never trusts the browser's word
// that a page is on the customer's site; it computes the registrable domain itself from the public suffix list
// (tldts, pinned, private domains on), the same way packages/browser/src/site-target.ts does (a test keeps them
// equal). A loopback fixture origin counts only when the host allows fixture sites (tests and the fixture cell).
import { isIP } from "node:net";
import { parse } from "tldts";

const LOCAL_NAME = /(?:^|\.)(?:localhost|local|internal|home\.arpa|lan|intranet|corp|test|example|invalid)$/i;
const OWN_DOMAINS = ["tallis.works", "ts.net"];
const LOOPBACK = ["127.0.0.1", "[::1]", "localhost"];

export interface BrokerSite { origin: string; domain: string; fixture: boolean }

export function registrableDomain(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");
  if (!host || isIP(host) || LOCAL_NAME.test(host)) return null;
  const p = parse(host, { allowPrivateDomains: true });
  if (p.isIp || !p.domain || !p.publicSuffix || (!p.isIcann && !p.isPrivate)) return null;
  return p.domain;
}

// The site an intent names, or null when it is not a site the broker accepts: an https origin with no port, user
// or path on a public registrable domain that is not Tallis's own or the tailnet; or, with fixtures on, a loopback
// origin.
export function siteOf(origin: unknown, fixtures: boolean): BrokerSite | null {
  if (typeof origin !== "string") return null;
  let u: URL;
  try { u = new URL(origin); } catch { return null; }
  if (u.origin !== origin) return null;
  if (LOOPBACK.includes(u.hostname)) return fixtures ? { origin, domain: u.host, fixture: true } : null;
  if (u.protocol !== "https:" || u.port !== "") return null;
  const domain = registrableDomain(u.hostname);
  if (!domain || OWN_DOMAINS.some((d) => domain === d || u.hostname.endsWith(`.${d}`))) return null;
  return { origin, domain, fixture: false };
}

// Is this page URL on the site? https on its domain (a fixture: its exact origin).
export function onSite(url: string, site: BrokerSite): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (site.fixture) return u.origin === site.origin;
  const host = u.hostname.toLowerCase();
  return u.protocol === "https:" && u.port === "" && !u.username && !u.password && (host === site.domain || host.endsWith(`.${site.domain}`));
}
