// Site targets (any-site lane, 2026-09-29): an https origin the customer pasted, on a public registrable
// domain with no site profile. The registrable domain comes from the public suffix list (tldts, pinned, private
// domains on: shop.myshopify.com is its own site), never from a hand-made rule. Strict mode, page loads and the
// claim's request family all cover that whole domain (www.example.com and admin.example.com are one site).
import { isIP } from "node:net";
import { parse } from "tldts";

const PSL = { allowPrivateDomains: true } as const;

// A site the job may act on: its pasted origin and its registrable domain. `fixture`: a local test site on a
// loopback http origin (tests and the fixture cell only); its "domain" is its host, and only that exact origin
// counts as the site.
export interface SiteScope {
  origin: string;
  domain: string;
  fixture?: true;
}

// Names that are never a public site, whatever the public suffix list says.
const LOCAL_NAME = /(?:^|\.)(?:localhost|local|internal|home\.arpa|lan|intranet|corp|test|example|invalid)$/i;
// Tallis's own hosts and the operator's tailnet: never a customer's site (integrator condition 2).
const OWN_DOMAINS = ["tallis.works", "ts.net"];

const hostOf = (hostname: string) => hostname.toLowerCase().replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");

// The registrable domain of a host name, or null (an IP address, a bare public suffix, a local name).
export function registrableDomain(hostname: string): string | null {
  const host = hostOf(hostname);
  if (!host || isIP(host) || LOCAL_NAME.test(host)) return null;
  const p = parse(host, PSL);
  if (p.isIp || !p.domain || !p.publicSuffix || (!p.isIcann && !p.isPrivate)) return null;
  return p.domain;
}

export const underDomain = (host: string, domain: string): boolean => {
  const h = hostOf(host);
  return h === domain || h.endsWith(`.${domain}`);
};

// Is this URL on the site? https on the domain or a subdomain, on the default port; a fixture site only on its
// exact origin.
export function onSite(url: string, site: SiteScope): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (site.fixture) return u.origin === site.origin;
  return u.protocol === "https:" && u.port === "" && !u.username && !u.password && underDomain(u.hostname, site.domain);
}

export type SiteCheck = { ok: true; site: SiteScope } | { ok: false; why: string };

// Integrator condition 2: an https origin on a public registrable domain; never an IP address, a local name,
// Tallis's own hosts, the tailnet, or a domain with a site profile (those keep their own kinds). DNS is checked
// separately (the cell resolves the name and refuses private addresses before the job starts).
export function checkSiteOrigin(raw: string, opts: { profiledDomains?: string[] } = {}): SiteCheck {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, why: "it is not a web address" }; }
  if (u.protocol !== "https:") return { ok: false, why: "it is not an https address" };
  if (u.username || u.password) return { ok: false, why: "it carries a user name or password" };
  if (u.port !== "") return { ok: false, why: "it names a port" };
  const host = hostOf(u.hostname);
  if (isIP(host)) return { ok: false, why: "it is an IP address, not a site name" };
  // A punycode (IDN) label can look like another site's name: refused, the customer pastes the plain name.
  if (host.split(".").some((label) => label.startsWith("xn--"))) return { ok: false, why: "its name uses look-alike letters (punycode)" };
  const domain = registrableDomain(host);
  if (!domain) return { ok: false, why: "it is not on a public domain" };
  if (OWN_DOMAINS.some((d) => underDomain(host, d) || domain === d)) return { ok: false, why: "it is not a customer's site" };
  if ((opts.profiledDomains ?? []).some((d) => domain === d || underDomain(host, d))) return { ok: false, why: "this site has its own rules; paste a profile link instead" };
  // A name that carries a profiled site's name inside it (www.<profiled>.<other>) is a look-alike (review f11).
  if ((opts.profiledDomains ?? []).some((d) => `.${host}.`.includes(`.${d}.`))) return { ok: false, why: "its name imitates a site that has its own rules" };
  return { ok: true, site: { origin: u.origin, domain } };
}

// A local fixture site (tests and the fixture cell only): an http or https loopback origin.
export function fixtureSite(origin: string): SiteScope {
  const u = new URL(origin);
  if (!["127.0.0.1", "[::1]", "localhost"].includes(u.hostname)) throw new Error("a fixture site is a loopback origin");
  return { origin: u.origin, domain: u.host, fixture: true };
}

// Hosts no page of ours may reach, at any time (integrator condition 2: the cell's browser must never reach the
// host's loopback services). The cell passes OpenClaw's classifier (packages/agent/src/web/openclaw/ssrf.ts,
// isBlockedHostnameOrIp); without one, every IP literal and every local name is blocked. Explicitly allowed
// origins (the fixtures' loopback origins) are the only exception, checked by the gate.
export type BlockedHost = (hostname: string) => boolean;
export const failClosedHosts: BlockedHost = (hostname) => {
  const host = hostOf(hostname);
  return !host || isIP(host) !== 0 || host === "localhost" || LOCAL_NAME.test(host) || /^\d+$/.test(host) || /^0x/i.test(host);
};

// The site a page is on, for a site stop (site-guard lane): its registrable domain, else (an IP address, a local name,
// a loopback fixture) its host with the port. Null when it is not an http(s) URL. The broker computes the same key
// (packages/broker/src/site-stop.ts); a test keeps them equal.
export function siteKeyOf(url: unknown): string | null {
  if (typeof url !== "string") return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const key = registrableDomain(u.hostname) ?? u.host.toLowerCase();
  return key && key.length <= 260 ? key : null;
}

// The scope of a site target the customer surface already accepted (checkSiteOrigin): its registrable domain, or
// for a loopback fixture origin, that exact origin. Null when neither.
export function siteScopeOf(origin: string): SiteScope | null {
  let u: URL;
  try { u = new URL(origin); } catch { return null; }
  if (["127.0.0.1", "[::1]", "localhost"].includes(u.hostname)) return fixtureSite(u.origin);
  const domain = u.protocol === "https:" ? registrableDomain(u.hostname) : null;
  return domain ? { origin: u.origin, domain } : null;
}
