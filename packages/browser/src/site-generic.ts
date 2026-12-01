// The profile of any site the customer pasted (any-site lane, 2026-09-29): no site code. It names only what is
// safe to say about any page (a sign-in page, a security check, a rate limit), keeps the query in the canonical
// URL (an admin page is often /edit.php?post=12), and proves one thing for web.other: a button, link or menu
// item that is not disabled, on the site. Its request family is the site's whole registrable domain, at most
// four requests for the one approved click (tools.ts). Nothing here reads a person; no kind but web.other acts.
import type { SafetyFrame } from "@tallis/contracts";
import type { SiteProfile } from "./site.ts";
import { onSite, type SiteScope } from "./site-target.ts";

const NEVER = /(?!)/;
const NO_ELEMENT = ":not(*)";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

// The requests a claimed web.other click may send: the site's own domain (a fixture: its exact origin).
export function siteFamily(site: SiteScope): RegExp {
  if (site.fixture) return new RegExp(`^${escapeRe(site.origin)}(?:[/?#]|$)`);
  return new RegExp(`^https://(?:[^/?#@]+\\.)?${escapeRe(site.domain)}(?::443)?(?:[/?#]|$)`, "i");
}

// The canonical URL of a page on any site: no fragment, the query's keys sorted (values kept), repeated slashes
// collapsed. Two reads of the same admin page give the same URL.
export function canonicalSiteUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { return raw; }
  const params = [...u.searchParams.entries()].sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0);
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/{2,}/g, "/")}${query}`;
}

// A limit or a held account, in the languages the fixtures cover: a warning page, where outwardAction refuses. A bot
// check is known by its shape instead (agent-honest item 5: page-walls.ts interstitialInPage, raw.interstitial).
// A limit said to the reader ("rate limited", "rate limit exceeded"), never a page that only talks about rate limits
// (review SG-09: a page read as a warning now stops the site for the day).
const RATE_LIMIT = /too many requests|(?:you(?:'ve| have)? been|you are|you're) rate[- ]limited|rate[- ]limit (?:exceeded|reached)|demasiadas solicitudes|trop de requêtes|zu viele anfragen/i;
// The account itself is held back (review SG-08).
const RESTRICTION = /(?:your )?account (?:has been|is|was) (?:temporarily |permanently )?(?:restricted|suspended|locked|disabled)|tu cuenta (?:ha sido|está) (?:restringida|suspendida|bloqueada)/i;

export function genericSite(site: SiteScope): SiteProfile {
  return {
    name: "any-site@2026-09-29",
    excludeHeadings: NEVER,
    // action-first item A: the site's menus and header are how a model finds its pages (Jev: cap 15 at 0.41, own call 30).
    menuElements: 30,
    recipientSelector: NO_ELEMENT,
    messageBodySelector: NO_ELEMENT,
    messageAuthorSelector: NO_ELEMENT,
    incomingMarker: NO_ELEMENT,



    sensitivePath: /(?:^|\/)(?:login|log-in|signin|sign-in|sign_in|auth|oauth|sso|password|2fa|mfa|verify|wp-login\.php)(?:[/._?-]|$)/i,
    sensors: [],
    assetOrigins: [],
    staticHosts: [],
    telemetryPaths: [],
    renderPosts: [],
    canonicalUrl: canonicalSiteUrl,
    titleName: () => undefined,
    pageKind(url: URL, raw): SafetyFrame["pageKind"] {
      const body = raw.bodySample.toLowerCase();
      if (RESTRICTION.test(body)) return "restriction";
      // page-walls lane (Codex review): a sign-in form the page shows (a password box, or an email or phone step: round 3),
      // a robot check on it too, is the customer's own sign-in (the live screen), never a bot check that stops the site.
      // browser-default lane (OZ1): a code to scan that links a device is a sign-in too.
      if (raw.visiblePasswordField || raw.visibleSignInStep || raw.deviceLinkCode) return "sign_in";
      // agent-honest item 5: a bot check by its shape (interstitialInPage), never by a list of its words.
      if (raw.interstitial) return "checkpoint";
      if (RATE_LIMIT.test(body)) return "rate_limit";
      // A password field: a sign-in page, for the customer (a settings page that asks for a password is too;
      // they sign in or confirm on the live screen). [lane risk: may be too wide; it fails safe]
      if (raw.hasPasswordField || raw.hasSignInStep || this.sensitivePath.test(url.pathname)) return "sign_in";
      return "other";
    },
    identity: () => undefined,
    connectionState: () => undefined,
    elementTargetName: () => undefined,
    invitePage: () => false,
    composePage: () => undefined,
    recipientArea: NEVER,
    permitOnly: [],
    typingIndicator: [],
    afterSendHousekeeping: [],
    backgroundRequests: [],
    requestFamilies: { "linkedin.connect": [], "linkedin.connect_note": [], "linkedin.message": [], "web.other": [siteFamily(site)], "web.upload": [siteFamily(site)], "mcp.tool": [], "phone.call": [] },
    readAllowlist: [],
    crossOriginReads: [],
    actionProof(kind, el, page) {
      const no = (reason: string) => ({ ok: false as const, reason });
      if (kind !== "web.other" && kind !== "web.upload") return no("on this site only web.other and web.upload act");
      if (!page.meta.get(el.ref)) return no("the element is not on the page");
      // web.upload (files-2 slice 5): the file box itself, or a button that opens the file chooser (a hidden input).
      if (!["button", "link", "menuitem"].includes(el.role)) return no(`a ${el.role} is not a control that ${kind === "web.upload" ? "takes a file" : "saves"}`);
      if (el.disabled) return no("the control is disabled");
      if (!onSite(page.safety.canonicalUrl, site)) return no("the page is not on the site the customer gave");
      return { ok: true, family: [siteFamily(site)] };
    },
  };
}
