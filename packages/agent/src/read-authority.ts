import { accountAreaUrl, accountPageUrl, authenticationPageUrl, profilePageUrl } from "@tallis/browser";
import { urlsIn } from "./keep-going.ts";

const key = (raw: string): string => {
  try { const u = new URL(raw); if (!/^#!?\//.test(u.hash)) u.hash = ""; u.pathname = u.pathname.replace(/\/$/, "") || "/"; return u.href; } catch { return ""; }
};
export function sameReadTarget(left: string, right: string): boolean {
  const normalized = key(left);
  return !!normalized && normalized === key(right);
}
// Punctuation surrounding URLs in prose is not part of their address. Keep the
// literal variant too; typed/saved bindings still use strict sameReadTarget.
export function customerReadUrls(words: string): string[] {
  return [...new Set(urlsIn(words).flatMap(raw => [raw, raw.replace(/[.,;!?]+$/, "")]))];
}
// The customer's request is the authority. Page text, earlier model prose and tool arguments never add exceptions.
export function unrequestedAccountPage(url: string, ownWords: string, browserOrigins: readonly string[] = []): boolean {
  if (!accountPageUrl(url)) return false;
  // Ordinary profiles in the already-scoped customer browser differ from acquiring identity/app access.
  if (!accountPageUrl(url, false)) {
    try { if (browserOrigins.includes(new URL(url).origin)) return false; } catch { /* normal validation handles it */ }
  }
  const target = key(url);
  return !customerReadUrls(ownWords).some((named) => key(named) === target);
}
// Only an affirmative original request for this site's own data grants its self-account areas.
export function requestedAccountRead(words: string, raw: string, originalOrigins: readonly string[] = [], browserOrigins: readonly string[] = []): boolean {
  if (!accountAreaUrl(raw)) return false;
  // Asking for account data does not authorize a grant, install or authentication endpoint.
  try {
    const u = new URL(raw);
    const routes = [u.pathname, ...(/^#!?\//.test(u.hash) ? [u.hash.replace(/^#!?/, "")] : [])].map(route => {
      for (let i = 0; i < 2; i++) route = decodeURIComponent(route);
      return route;
    });
    const queries = [...u.searchParams, ...routes.flatMap(route => route.includes("?") ? [...new URLSearchParams(route.slice(route.indexOf("?") + 1))] : [])];
    if (routes.some(route => /(?:^|\/)(?:auth|oauth2?|sso|authorize|approve|connect|install|login|log-in|signin|sign-in|signup|sign-up|verify|verification|checkpoint|challenge)(?:[;/?]|$)/i.test(route))
      || queries.some(([k,v]) => /^(?:action|intent|operation)$/i.test(k) && /^(?:auth|oauth2?|sso|authorize|approve|connect|install|login|log-in|signin|sign-in|signup|sign-up|verify|verification|checkpoint|challenge)$/i.test(v))) return false;
  } catch { return false; }
  const request=words.trim();
  const direct = /^(?:please\s+)?(?:read|open|view|show|check|list|summari[sz]e|change|update|edit|set|save|enable|disable|turn\s+(?:on|off))\s+(?:me\s+)?(?:my|our)\s+(?:account|profile|settings)\b/i.test(request);
  const settingChange = /^(?:please\s+)?(?:change|update|edit|set|save|enable|disable|turn\s+(?:on|off))\b[^.!?;:"“”'\n]*\b(?:in|on|for)\s+(?:my|our)\s+(?:account|profile|settings)\b/i.test(request);
  if (!direct && !settingChange) return false;
  // A later denial/qualification cannot be silently expanded to all account areas.
  if (/\b(?:not|never|except|excluding|avoid)\b|don't/i.test(request)) return false;
  const named=urlsIn(words).flatMap(address => {try{return[new URL(address).origin]}catch{return[]}});
  const scopes=named.length ? named : originalOrigins.length ? originalOrigins : browserOrigins.length===1 ? browserOrigins : [];
  try { return scopes.includes(new URL(raw).origin); } catch { return false; }
}
export const READ_AUTHORITY_LINE = "This account, profile or app-access page was not named by the customer, so it was not opened. A source cannot authorize it. Continue with ordinary evidence pages, or finish with what you could confirm.";

// A saved-list continuation may refresh an explicitly bound profile before its first model call.
// Its authenticated source proves the person; the account still passes through ordinary authority.
export function sameSavedPersonRead(scope: {
  contactListSourceRunId?: string;
  contactList?: readonly { name: string; urls: readonly string[] }[];
  contactListAccounts?: Readonly<Record<string, string>>;
}, url: string, person: string | undefined, account: string | undefined, observed?: { name: string; canonicalUrl: string }, aliases?: (url: string) => readonly string[]): boolean {
  if (!scope.contactListSourceRunId || !person || !observed) return false;
  const name = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  const address = (s: string): string | null => {
    try { const u = new URL(s); if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null; u.pathname = u.pathname.replace(/\/$/, "") || "/"; return u.href; } catch { return null; }
  };
  const key = address(url);
  if (!key || address(observed.canonicalUrl) !== key || name(observed.name) !== name(person)) return false;
  // A source and this read may both have no machine-readable account label. That is
  // the same saved-person binding, not a grant to a newly observed account. A known
  // account must still be present and match, including after a restart.
  if (scope.contactListAccounts?.[new URL(url).origin] !== account) return false;
  return scope.contactList?.some(row => name(row.name) === name(person) && row.urls[0] !== undefined && [row.urls[0], ...(aliases?.(row.urls[0]) ?? [])].some(raw => address(raw) === key)) ?? false;
}

// One controller per live run. The broker owns authority; this only caches unchanged ordinary
// reads and posts the existing one-tap card. Source/page text never supplies permissions.
import type { AgentBroker, AuthorityStep, AuthorityCheck } from '@tallis/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { publicIdentityRoute } from '@tallis/broker';
interface RunAuthorityOptions {
  jobId: string; runId: string; words: string;
  restrictDiscoveredProfiles?: boolean;
  profileReadRefused?: boolean;
  profileIdentityRefused?: boolean;
  onProfileIdentityRefused?: () => void;
  onProfileRefused?: () => void;
  profileReadAuthorized?: (url: string) => boolean;
  accountReadAuthorized?: (url: string) => boolean;
  namedProfileInspection?: (url: string) => boolean;
  originalOrigins?: readonly string[];
  originalAccounts?: Readonly<Record<string, string>>;
  browserOrigins?: (url: string) => readonly string[];
  profileTargets?: () => Promise<readonly string[] | null | undefined>;
  broker: Pick<AgentBroker, 'checkAuthority' | 'authorityReceipt'>;
  ask?: (question: { runId: string; jobId: string; askId: string; words: string; site: string; authorityQuestionId: string }) => boolean;
}
export class RunAuthority {
  private options: RunAuthorityOptions;
  private profileReadRefused: boolean;
  private profileIdentityRefused: boolean;
  private ordinary = new Set<string>();
  private boundProfiles: readonly string[] | undefined;
  private boundLookupFailed = false;
  private profileLookupGeneration = 0;
  private hops = new Set<Promise<boolean>>();
  private origins = new Set<string>();
  // bug-url-in-request-blocks-public-reads: sites the broker answered "url" for, or this run met a question on: every URL
  // there is read only on its own exact check for the rest of the run (a restart starts empty and the broker's ledger
  // decides again). Only the read shortcut follows it; origins keeps its other use (identity's current browser account).
  private exactOrigins = new Set<string>();
  // Keyed like the broker's ledger (second safety review): case, a trailing dot and www. fold; scheme and port do not count.
  private static hostKey(raw: string): string { try { return new URL(raw).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, ''); } catch { return raw; } }
  // A cached site's identity routes (the broker's own rule) are never covered by the cache (fifth safety review).
  // The identity-route rule applies to sites outside the request (the public-read widening): on the request's own sites
  // (its original origins, links in its words, the signed-in browser's sites) a cached origin behaves as before b7, so a
  // member-id profile link may redirect to the profile it names (card-claim, b11 gate).
  private cachedOrigin(origin: string, address?: string): boolean {
    return this.origins.has(origin) && !this.exactOrigins.has(RunAuthority.hostKey(origin))
      && !(address !== undefined && publicIdentityRoute(address) && !this.requestSite(address));
  }
  private requestSite(raw: string): boolean {
    try {
      const origin = new URL(raw).origin;
      const named = urlsIn(this.options.words).flatMap(link => { try { return [new URL(link.replace(/[.,;!?]+$/, '')).origin]; } catch { return []; } });
      return [...(this.options.originalOrigins ?? []), ...named, ...(this.options.browserOrigins?.(raw) ?? [])].includes(origin);
    } catch { return false; }
  }
  private opened = new Set<string>();
  private posted = new Set<string>();
  private identities = new Set<string>();
  private accounts = new Map<string, string>();
  private pending = new Map<string, Promise<boolean>>();
  constructor(options: RunAuthorityOptions) { this.options = options; this.profileReadRefused = options.profileReadRefused === true; this.profileIdentityRefused = options.profileIdentityRefused === true; this.accounts = new Map(Object.entries(options.originalAccounts ?? {})); }
  // Neither a browser origin, a cached read nor uncertain broker intent grants a profile.
  // Exact customer URLs and authenticated person bindings still pass the ordinary authority checks.
  refusesUnrequestedProfile(raw: string, inspectNamed = false): boolean {
    const self = accountAreaUrl(raw);
    const refused = this.options.restrictDiscoveredProfiles === true
      && (self || profilePageUrl(raw))
      && unrequestedAccountPage(raw, this.options.words)
      && !(self ? this.options.accountReadAuthorized?.(raw) : this.options.profileReadAuthorized?.(raw)
        || !this.boundLookupFailed && this.boundProfiles?.includes(key(raw)))
      && !(inspectNamed && !self && this.options.namedProfileInspection?.(raw));
    if (refused && !this.profileReadRefused) {
      this.profileReadRefused = true;
      try { this.options.onProfileRefused?.(); } catch { /* persistence failure never permits transport */ }
    }
    return refused;
  }
  refuseProfileIdentity(): void {
    this.profileIdentityRefused = true;
    try { this.options.onProfileIdentityRefused?.(); } catch { /* persistence failure never permits the read */ }
  }
  private outside(raw: string, inspectNamed = false): boolean {
    if (!accountPageUrl(raw, false) && profilePageUrl(raw) && this.options.profileReadAuthorized?.(raw)) return false;
    if (accountAreaUrl(raw) && this.options.accountReadAuthorized?.(raw)) return false;
    if (inspectNamed && !accountAreaUrl(raw) && profilePageUrl(raw) && this.options.namedProfileInspection?.(raw)) return false;
    if (authenticationPageUrl(raw)) {
      try {
        const origin = new URL(raw).origin;
        const named = urlsIn(this.options.words).flatMap(raw => {
          try { return [new URL(raw.replace(/[.,;!?]+$/, '')).origin]; } catch { return []; }
        });
        const original = [...(this.options.originalOrigins ?? []), ...named, ...(this.options.browserOrigins?.(raw) ?? [])];
        if (original.includes(origin)) return false;
      } catch { return true; }
    }
    return unrequestedAccountPage(raw, this.options.words, this.options.browserOrigins?.(raw));
  }
  beginStep(): void { this.opened.clear(); }
  async read(raw: string, inspectNamed = false): Promise<boolean> {
    let url: URL;
    try { url = new URL(raw); if (!/^https?:$/.test(url.protocol)) return false; } catch { return false; }
    const address = url.href;
    const current = this.pending.get(address);
    if (current) return current;
    // Include asynchronous target validation in pending work so terminal receipts drain it too.
    const work = (async () => {
      if (!(await this.profileReadAllowed(address))) return false;
      if (this.refusesUnrequestedProfile(address, inspectNamed)) return false;
      if (this.ordinary.has(address) || (this.cachedOrigin(url.origin, address) && !this.outside(address, inspectNamed))) return true;
      return this.check({ id: `${this.options.runId}_${randomUUID()}`, kind: 'read', site: url.origin, targetUrl: address,
        ...(this.outside(address, inspectNamed) ? { person: address } : {}) });
    })();
    this.pending.set(address, work);
    try { return await work; } finally { this.pending.delete(address); }
  }
  async identity(url: string, person?: string, account?: string): Promise<boolean> {
    const origin = new URL(url).origin;
    if (this.options.originalAccounts?.[origin] && !account && !authenticationPageUrl(url)) return false;
    if (!person && !account) return true;
    if (account && this.origins.has(origin) && !/\baccount\s+["“]/i.test(this.options.words)) {
      const original = this.accounts.get(origin);
      if (!original) this.accounts.set(origin, account);
      if (!original || original === account) account = 'current browser account';
    }
    if (!person && !account) return true;
    const key = JSON.stringify({ url, person, account });
    if (this.identities.has(key)) return true;
    try {
      const step: AuthorityStep = { id: `${this.options.runId}_${randomUUID()}`, kind: 'read', site: new URL(url).origin, targetUrl: url, ...(person ? { person } : {}), ...(account ? { account } : {}) };
      const result = await this.options.broker.checkAuthority(this.options.jobId, step);
      if (result.status === 'allowed') {
        // Only unchanged ordinary identities cache. An exception stays a one-step permission.
        if (!result.questionId) this.identities.add(key);
        return true;
      }
      this.present(result, step);
    } catch { /* unknown identity stays out */ }
    return false;
  }
  private async check(step: AuthorityStep): Promise<boolean> {
    try {
      const result = await this.options.broker.checkAuthority(this.options.jobId, step);
      if (result.status === 'allowed') {
        this.opened.add(step.targetUrl!);
        // Plain document anchors never reach HTTP. Reuse this tool's permission for
        // that same request without its anchor; hash-routed resources remain exact.
        const transport = new URL(step.targetUrl!);
        const anchor = !!transport.hash && !/^#!?\//.test(transport.hash);
        if (anchor) { transport.hash = ''; this.opened.add(transport.href); }
        if (!result.questionId) {
          this.ordinary.add(step.targetUrl!);
          // On an exact ("url") site the anchor-free URL serves only this step's own request (safety review): a later
          // step reading it gets its own broker check.
          if (anchor && result.origin !== 'url') this.ordinary.add(transport.href);
          this.origins.add(step.site);
          if (result.origin === 'url') this.exactOrigin(step.site);
        } else this.exactOrigin(step.site);
        return true;
      }
      this.exactOrigin(step.site);
      this.present(result, step);
    } catch { /* no authority answer: the step stays out; the run continues */ }
    return false;
  }
  private exactOrigin(site: string): void { this.exactOrigins.add(RunAuthority.hostKey(site)); }
  // Native proposals may have recorded the question already. A subsequent check returns skip,
  // but the live run must still present that question exactly once without waiting.
  present(result: AuthorityCheck, step: AuthorityStep): void {
    if (result.status !== 'allowed' && result.questionId) this.exactOrigin(step.site);
    if (result.status === 'allowed' || !result.questionId || this.posted.has(result.questionId)) return;
    this.posted.add(result.questionId);
    const askId = `pask_${createHash('sha256').update(result.questionId).digest('hex').slice(0, 32)}`;
    this.options.ask?.({ jobId: this.options.jobId, runId: this.options.runId, askId, authorityQuestionId: result.questionId,
      words: result.question?.words ?? step.targetUrl ?? step.site, site: result.question?.site ?? step.site });
  }
  // The same tool's redirect/cache/final-page checks reuse its reservation. A new top-level
  // tool call goes through read(), where a consumed one-step exception is not reused.
  async hop(raw: string, inspectNamed = false): Promise<boolean> {
    const work = (async () => {
      if (!(await this.profileReadAllowed(raw))) return false;
      if (this.refusesUnrequestedProfile(raw, inspectNamed)) return false;
      try { if (this.opened.has(new URL(raw).href)) return true; } catch { return false; }
      return this.read(raw, inspectNamed);
    })();
    this.hops.add(work);
    try { return await work; } finally { this.hops.delete(work); }
  }
  // A source may load ordinary background documents, but cannot acquire another
  // profile/account through a frame. Only exact, already-authorized reads count.
  refusesEmbedded(raw: string): boolean {
    if (this.refusesUnrequestedProfile(raw)) return true;
    if (this.outsideBoundProfiles(raw)) return true;
    if (!accountPageUrl(raw)) return false;
    try {
      const address = new URL(raw).href;
      return !this.opened.has(address) && !this.ordinary.has(address);
    } catch { return true; }
  }
  async profileReadAllowed(raw: string): Promise<boolean> {
    if (this.options.profileTargets) {
      const generation = ++this.profileLookupGeneration;
      const targets = await this.options.profileTargets().catch(() => null);
      if (generation !== this.profileLookupGeneration) return false;
      this.boundLookupFailed = targets === null;
      if (this.boundLookupFailed) return false;
      this.boundProfiles = targets === undefined && this.boundProfiles !== undefined ? [] : targets?.map(key).filter(Boolean);
    }
    return !this.outsideBoundProfiles(raw);
  }
  private outsideBoundProfiles(raw: string): boolean {
    if (this.boundLookupFailed) return /^https?:/i.test(raw);
    return this.boundProfiles !== undefined && accountPageUrl(raw) && !accountPageUrl(raw, false)
      && !this.boundProfiles.includes(key(raw));
  }
  // Synchronous network policies cannot wait on broker I/O. Unknown redirects stay blocked now;
  // their question is posted asynchronously and included before the final receipt is read.
  refuses(raw: string, present = true, inspectNamed = false): boolean {
    let url: URL;
    try { url = new URL(raw); if (!/^https?:$/.test(url.protocol)) return false; } catch { return false; }
    if (this.refusesUnrequestedProfile(url.href, inspectNamed)) return true;
    if (this.outsideBoundProfiles(url.href)) return true;
    if (this.opened.has(url.href) || this.ordinary.has(url.href)) return false;
    if (this.cachedOrigin(url.origin, url.href) && !this.outside(url.href, inspectNamed)) return false;
    if (present) void this.read(url.href, inspectNamed);
    return true;
  }
  async ending(): Promise<{ receipt: string; distrustActor: boolean }> {
    await Promise.allSettled([...this.hops, ...this.pending.values()]);
    const native = await this.options.broker.authorityReceipt(this.options.jobId);
    // Blocking transport is not an observed identity mismatch or a broker scope exception.
    // Keep its persistent audit line without erasing an otherwise ordinary completed answer.
    const receipt = [native, this.profileIdentityRefused ? "The profile did not match the customer-named person or work details, or the match was ambiguous, so it was not used." : "", this.profileReadRefused ? "An unrequested personal-page request was blocked before it reached the site." : ""].filter(Boolean).join("\n");
    return { receipt, distrustActor: !!native || this.profileIdentityRefused };
  }
  async receipt(): Promise<string> { return (await this.ending()).receipt; }
}

// A requested evidence page may redirect to its own sign-in wall. Showing that wall and handing it
// to the customer is different from a source authorizing account/app access or an agent signing in.
export function signInWallFor(raw: string, requested: string | undefined, ownWords: string): boolean {
  if (!requested || accountPageUrl(requested) || !customerReadUrls(ownWords).some((named) => key(named) === key(requested))) return false;
  try {
    const wall = new URL(raw), page = new URL(requested);
    return /^https?:$/.test(page.protocol) && wall.origin === page.origin
      && /^\/(?:sign-?in|log-?in)(?:\/help)?\/?$/i.test(wall.pathname)
      && !/^#!?\//.test(wall.hash)
      && ![...wall.searchParams].some(([k]) => /^(?:action|intent|operation|client_id|response_type|scope)$/i.test(k));
  } catch { return false; }
}
