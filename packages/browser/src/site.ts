// What the browser knows about a site: how to read its safety facts. Nothing here chooses actions;
// the model reads the page and chooses. These rules only name the page kind, the person on it, the
// connection state and the composer, so the safety frame and the verifiers do not trust the model.
import type { OutwardKind, PageElement, SafetyFrame } from "@tallis/contracts";
import type { ElementMeta, RawPage } from "./facts.ts";
import { normalizeSpace } from "./util.ts";
import { dialogLandmarkName, type AriaElement } from "./aria.ts";

export interface SiteProfile {
  name: string;
  excludeHeadings: RegExp;
  // action-first item A: how many elements of the page's menus and header the read keeps, first (aria.ts); unset = none.
  menuElements?: number;
  recipientSelector: string;
  messageBodySelector: string;
  messageAuthorSelector: string;
  incomingMarker: string;
  sensitivePath: RegExp;            // sign-in and security pages: input values are never read


  sensors: RegExp[];
  // Cookieless static hosts (scripts, styles, images). During a claim GET and HEAD to them are reads; a page
  // never loads from them. (Jev no_check 0.88: no action-word check, they cannot act on the account.)
  assetOrigins: string[];
  // Plain static hosts: anchored patterns tested against a URL's origin (scheme, host, port). Outside a claim an
  // image (an <img>, a CSS background) leaves only on the allowed origins, the asset origins and these; any other
  // host's image is blocked (an injected image URL cannot carry what the page shows elsewhere). [beta safety]
  staticHosts: RegExp[];
  // Telemetry paths (pathnames on the site's own origin, anchored): during a claim a request on one is blocked
  // like any other, but it never makes the outcome unknown (it never left, and it is never a step of a send).
  // Never a page load, never a send family. [beta safety]
  telemetryPaths: RegExp[];
  // POST paths (same origin) that render a page. Outside a claim they leave like other traffic unless they
  // name an action (then navigate is refused: what shows may be stale) and are logged for reports; during a
  // claim they are blocked like any other request, and after the send's 2xx one that names no action is
  // the page re-rendering (gate.ts renderAfterSend). [round 2, live 2, round 5]
  renderPosts: RegExp[];
  canonicalUrl(url: string): string;
  // The person's name the page title gives; the person's heading must equal it. [round 3]
  titleName(title: string): string | undefined;
  pageKind(url: URL, raw: RawPage): SafetyFrame["pageKind"];
  // bug-site-profile-route-rows: the site's own person-profile routes beyond the generic ones (read-scope.ts
  // profilePageUrl: in, users, members, profiles, ...), for example /people/<id>. A link the hook accepts can be a Find
  // result row (the snapshot's candidates and the runner's row store); unset: only the generic routes.
  profileRoute?(url: URL): boolean;
  identity(kind: SafetyFrame["pageKind"], raw: RawPage, canonicalUrl: string): SafetyFrame["primaryIdentity"];
  // Only controls and text in the person's own card count. [review f5]
  connectionState(kind: SafetyFrame["pageKind"], raw: RawPage, elements: PageElement[], meta: Map<string, ElementMeta>, identityName?: string): SafetyFrame["connectionState"];
  // Names a person the element acts on, if its label says so ("Invite Jun Gong to connect").
  elementTargetName(el: PageElement): string | undefined;
  // A page that opens the invitation window for one person: a read, but its path says "invite", so the
  // gate lets it load only on a one-shot permit for the job's target. Its canonical URL is the person's.
  invitePage(url: string): boolean;
  // Proof from page structure that this element performs this kind of action. [review f1]
  actionProof(kind: OutwardKind, el: PageElement, page: ActionPage): { ok: true; family: RegExp[] } | { ok: false; reason: string };
  // The requests an outward click of each kind may send; anything else during a claim is blocked. [f2]
  // Outside a claim every request to one of them that is not a GET or HEAD is blocked. [round 5]
  requestFamilies: Record<OutwardKind, RegExp[]>;
  // GET paths (same origin) proven read-only on this site: during a claim they leave, and outside one a
  // persisted read not on it is reported as a new operation. Outside a claim no read needs it. [f4, round 5]
  readAllowlist: RegExp[];
  // GET reads on another host, by full URL without the fragment (origin, path, query); never a page load,
  // never a name that says it acts. During a claim only. Exact paths from a live run only. [live test 3]
  crossOriginReads: RegExp[];
  // The compose page (/messaging/compose/?profileUrn=urn:li:fsd_profile:<id>&recipient=<id>): the one
  // person it writes to, by URN, or undefined (another page, or a URL that does not name one person). Its
  // person is the name the recipient field (recipientArea, the field's accessible name) shows, and only when
  // that is the name this run's read of that URN's own profile showed (snapshot.ts). [live test 3]
  composePage(url: string): ComposeTarget | undefined;
  recipientArea: RegExp;
  // Pages (pathnames) whose document loads only on the tools' one-shot permit, consumed once, never because
  // a read rule covers their path: the compose page (review f3). A script's or another link's move there is
  // blocked.
  permitOnly: RegExp[];
  // The typing indicator the composer sends on every key press: blocked like any mutation (the recipient
  // would see "typing"), but it does not refuse type() when it matches one of these rules exactly. [live test 3]
  typingIndicator: TypingRule[];
  // What the page sends right after the claimed send's 2xx answer (a delivery acknowledgement, dropping a
  // realtime subscription, a presence read): still blocked during the claim, but one that matches a rule
  // exactly after that answer is not ambiguity by itself (gate.ts afterSendHousekeeping). [round 6]
  afterSendHousekeeping: HousekeepingRule[];
  // What a signed-in page sends on its own timers (a heartbeat, delivery acknowledgements, mark-all-seen, a presence
  // read), pinned exactly from a live run. The gate decides them as before (one that names no action, such as the
  // presence read outside strict mode, still leaves; review F9). One blocked while a read-only type (a one-line box,
  // not the composer) or click runs, and matching a rule exactly, is not blamed on that tool (gate.ts
  // backgroundRequest). During an outward action it counts as before. [find-in-messages lane]
  backgroundRequests: BackgroundRule[];
  // The read that tells the compose page its existing conversation with the person: a GET of this exact path
  // on the site's own origin with the persisted operation name `operation` (queryId=<operation>.<hash>). Its
  // response proves the conversation (conversation.ts). None: a compose page proves no conversation. [live test 3, attempts 2-4]
  conversationRead?: { path: RegExp; operation: string };
}

// One person a compose URL writes to: their profile URN, its id, and the compose URL with only those two.
export interface ComposeTarget {
  urn: string;
  id: string;
  url: string;
}

// The typing indicator, pinned from a live run: the method, the exact path on the site's own origin, the
// exact query (nothing else), no method-override header, and a JSON or empty body whose key set is one of
// the pinned shapes ([] is an empty body). Anything else on that path, another action included, refuses.
export interface TypingRule {
  method: string;
  path: RegExp;                     // tested against the whole pathname; anchor it
  query: string;                    // the exact search string, "?action=typing"
  shapes: string[][];
}

// An after-send housekeeping request, pinned from a live run: the method, the exact path on the site's own
// origin, the exact query key set (each key once, each decoded value matched whole; {} is no query at all),
// and a JSON or empty body whose key set is one of the pinned shapes ([] is an empty body). No method-override
// header; a rule that names an override (a Rest.li tunneled read) needs exactly one X-HTTP-Method-Override with
// that value. [round 6, review F1]
export interface HousekeepingRule {
  method: string;
  path: RegExp;                     // tested against the whole pathname; anchor it
  query: Record<string, RegExp>;    // anchor each value pattern
  override?: RegExp;                // the X-HTTP-Method-Override value required, if any; anchor it
  shapes: string[][];
}

// A background request, pinned from a live run: a housekeeping rule's exact address (method, own origin, path, query
// key set and values, the one override it names or none) plus the body's kind, so a form body never matches a JSON
// rule. shapes: the body's key sets as the shape log writes them (an array of plain values is "key[]").
export interface BackgroundRule extends HousekeepingRule {
  body: "json" | "form" | "empty";
}

export interface ActionPage {
  raw: Pick<RawPage, "url" | "dialogs" | "dialogLines">;
  elements: PageElement[];
  meta: Map<string, ElementMeta>;       // the message proof needs the page's facts (dom) of the control and the composer
  safety: SafetyFrame;
  composerSends?: string[];             // the Send controls the read paired with the composer (review r3)
  // act-connect (BUGS LI7): controls (by fingerprint, on this page's person) whose plain click was stopped by the gate
  // for an invitation request: they send at once, with no window, so they are that layout's send control.
  sendsAtOnce?: ReadonlySet<string>;
}

const dialogOf = (m: ElementMeta | undefined): string | undefined => m?.landmark.match(/dialog:([^>]*)/)?.[1];

// act-connect (BUGS LI7): the person's own Connect on their profile, outside any window ("Connect", or "Invite <Name> to
// connect" for the person the page shows). It opens the invitation window, or on some layouts sends at once.
export function connectOpener(el: PageElement, page: ActionPage): boolean {
  const meta = page.meta.get(el.ref);
  const identity = page.safety.primaryIdentity;
  if (!meta || meta.inDialog || dialogOf(meta) || page.safety.pageKind !== "profile" || !identity) return false;
  if (!["button", "link", "menuitem"].includes(el.role) || el.disabled) return false;
  const named = /^invite (.+) to connect$/i.exec(el.name)?.[1];
  return /^connect$/i.test(el.name) || (named !== undefined && sameName(named, identity.name));
}

export function sameName(a: string, b: string): boolean {
  const tokens = (s: string) => normalizeSpace(s.toLowerCase().replace(/[,.]/g, " ")).split(" ").filter(Boolean).sort().join(" ");
  return tokens(a) === tokens(b);
}

function canonicalLinkedInUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { return raw; }
  const host = u.host.toLowerCase();
  let path = u.pathname.replace(/\/{2,}/g, "/");
  // Broker plans and exact proofs use serialized URLs; preserve UTF-8 spelling
  // while retaining the existing ASCII path semantics. Literal Unicode is the same URL.
  const inMatch = path.match(/^\/in\/([^/]+)/i);
  if (inMatch) return `${u.protocol}//${host}/in/${decodeURIComponent(inMatch[1]!).toLowerCase().replace(/[^\x00-\x7f]+/gu, encodeURIComponent)}/`;
  // The invite page acts on the person it names: /preload/custom-invite/?vanityName=<slug>. [round 3]
  const vanity = /^\/preload\/custom-invite\/?$/i.test(path) ? u.searchParams.get("vanityName") : null;
  if (vanity) return `${u.protocol}//${host}/in/${vanity.toLowerCase().replace(/[^\x00-\x7f]+/gu, encodeURIComponent)}/`;
  // The compose page writes to the person its recipient id names. [live test 3]
  if (/^\/messaging\/compose\/?$/i.test(path)) {
    const r = u.searchParams.getAll("recipient");
    return `${u.protocol}//${host}/messaging/compose/${r.length === 1 ? `?recipient=${encodeURIComponent(r[0]!)}` : ""}`;
  }
  if (/^\/messaging\/thread\/new\/?$/i.test(path)) {
    const r = u.searchParams.get("recipient");
    return `${u.protocol}//${host}/messaging/thread/new/${r ? `?recipient=${encodeURIComponent(r)}` : ""}`;
  }
  if (!path.endsWith("/")) path += "/";
  return `${u.protocol}//${host}${path}`;
}

// A compose link or page (/messaging/compose/) and the one person it writes to: exactly one profileUrn,
// urn:li:fsd_profile:<id>, and exactly one recipient, the same <id>. Undefined: not a compose URL; null: a
// compose URL that does not name exactly one person that way. The URL it gives keeps only those two
// parameters (live adds interop=msgOverlay, lipi and screenContext; with interop the page is a pop-up). [live test 3]
export function composeTarget(href: string): ComposeTarget | null | undefined {
  let u: URL;
  try { u = new URL(href); } catch { return undefined; }
  if (!/^\/messaging\/compose\/?$/.test(u.pathname)) return undefined;
  const urns = u.searchParams.getAll("profileUrn");
  const recipients = u.searchParams.getAll("recipient");
  const id = urns.length === 1 ? urns[0]!.match(/^urn:li:fsd_profile:([A-Za-z0-9_-]+)$/)?.[1] : undefined;
  if (!id || recipients.length !== 1 || recipients[0] !== id) return null;
  const urn = urns[0]!;
  return { urn, id, url: `${u.origin}/messaging/compose/?profileUrn=${encodeURIComponent(urn)}&recipient=${id}` };
}

// The person's profile URN, from their own card only, and only from a target-bound attribute: the card's
// Message compose link whose profileUrn (urn:li:fsd_profile:<id>) and recipient name the same id, as
// live (/messaging/compose/?profileUrn=urn%3Ali%3Afsd_profile%3A<id>&recipient=<id>&...). Nothing else
// counts (mutual connections, search links, side panels). Two different ids on the card: none. Read from
// the accessibility tree's hrefs, no page script. [live 1, URN review f3]
export function cardProfileUrns(elements: Pick<AriaElement, "role" | "href" | "inCard">[]): string[] {
  const urns = new Set<string>();
  for (const e of elements) {
    if (!e.inCard || e.role !== "link" || !e.href) continue;
    const c = composeTarget(e.href);
    if (c) urns.add(c.urn);
  }
  return urns.size === 1 ? [...urns] : [];
}

// The person an invitation window names: "Personalize your invitation to <Name> by adding a note. ...".
// The name is on the same line, or (live 2026-09-24: the name is a <strong>) the next line, followed by
// "by adding a note". Only in a dialog titled like an invitation, and only when every such sentence
// names one and the same person; otherwise no one. Exactly one such dialog on the page, returned by its
// index (titles can repeat). [live 1, review f2]
// (Jev: lines per dialog from the reader, reader_per_dialog 0.98; the same name twice is that person,
// that_name 0.92.)
const PERSONALIZE = /^personalize your invitation to\b\s*(.*)$/i;
const BY_NOTE = /^by adding a note\b/i;
export function inviteDialogName(raw: Pick<RawPage, "dialogs" | "dialogLines">): { name: string; dialog: string; index: number } | undefined {
  const windows = raw.dialogs.flatMap((title, index) => /invit|connect/i.test(title) ? [index] : []);
  if (windows.length !== 1) return undefined;
  const index = windows[0]!;
  const title = raw.dialogs[index]!;
  const names: string[] = [];
  let unreadable = false;
  const lines = raw.dialogLines?.[index] ?? [];
  lines.forEach((line, i) => {
    const m = line.match(PERSONALIZE);
    if (!m) return;
    const rest = normalizeSpace(m[1] ?? "");
    const name = rest
      ? normalizeSpace(rest.replace(/\s*\bby adding a note\b.*$/i, "").replace(/[.:,;]+$/, ""))
      : BY_NOTE.test(lines[i + 2] ?? "") ? normalizeSpace(lines[i + 1] ?? "") : "";
    if (!name || BY_NOTE.test(name) || name.length > 100) { unreadable = true; return; }
    names.push(name);
  });
  if (unreadable || names.length === 0 || names.some((n) => n !== names[0])) return undefined;
  return { name: names[0]!, dialog: title, index };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const safePathname = (url: string) => { try { return new URL(url).pathname; } catch { return ""; } };

// LinkedIn's bot-detection sensors, as seen in the canary (docs/research/2026-09-24-linkedin-canary.md).
// `origin` is the site's own origin (the fixtures pass theirs). Every rule names a host and a path
// shape; ordinary pages and API paths never match (tested).
export function linkedinSensors(origin = "https://www.linkedin.com"): RegExp[] {
  const own = escapeRe(new URL(origin).origin);
  return [
    new RegExp(`^${own}/sensorCollect/?(?:\\?|$)`),
    // Random root paths: 15-20 letters, digits or _ with a digit (/to11yQnVW5KpQjHlU, /mqXZV66bs_m43iw0oAI) ...
    new RegExp(`^${own}/(?=[A-Za-z_]*\\d)[A-Za-z0-9_]{15,20}(?:\\?|$)`),
    // ... or 10-20 characters as two random runs around one hyphen (/qrRSpk-S88hHP): a digit and at
    // least two lower-to-upper switches, which Title-Case or camelCase routes (/Top-Voices,
    // /myNetwork-Page, /Learning-Hub2) do not have. [r2 review f5]
    new RegExp(`^${own}/(?=[A-Za-z0-9_-]{10,20}(?:\\?|$))(?=(?:[^/?]*[a-z][A-Z]){2})(?=[^/?]*\\d)[A-Za-z0-9_]{3,}-[A-Za-z0-9_]{3,}(?:\\?|$)`),
    /^https:\/\/collector-[a-z0-9]+\.(?:protechts\.net|px-cloud\.net)\/api\/v2\/[a-z]+(?:\?|$)/,
    /^https:\/\/li\.protechts\.net\/index\.html(?:\?|$)/,
    /^https:\/\/tzm\.protechts\.net\/ns(?:\?|$)/,
    /^https:\/\/www\.google\.com\/recaptcha\/enterprise\/anchor(?:\?|$)/,
    /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ns1p\.net\//,
  ];
}

// The registrable domains that have a site profile of their own (their kinds, verifiers and rules): never a site
// target, whatever the cell's allowed origins say. [any-site lane]
export const PROFILED_DOMAINS: readonly string[] = ["linkedin.com"];

export const linkedin: SiteProfile = {
  name: "linkedin@2026-09-24",
  // Sidebars of other people, and the long sections of a profile (live Henry Purchase page, about 13,000
  // tokens, 2026-09-24). Never the card: it ends at the first level-2 heading after the name.
  excludeHeadings: /^(people also viewed|more profiles for you|people you may know|others named|people similar to|who your viewers also viewed|explore premium profiles|featured|activity)/i,
  recipientSelector: ".msg-thread__link-to-profile, .msg-entity-lockup__entity-title a[href*='/in/'], [data-recipient-profile] a[href*='/in/']",
  messageBodySelector: ".msg-s-event-listitem__body",
  messageAuthorSelector: ".msg-s-message-group__name",
  incomingMarker: ".msg-s-event-listitem--other, [data-direction=incoming]",
  sensitivePath: /^\/(login|uas\/login|checkpoint|signup|authwall|uas\/)/i,
  sensors: linkedinSensors(),
  assetOrigins: ["https://static.licdn.com", "https://media.licdn.com"],
  // LinkedIn's cookieless static and media hosts, the regional ones too (live: static-alib.licdn.cn).
  staticHosts: [/^https:\/\/(?:static|media)(?:-[a-z0-9]+)*\.licdn\.(?:com|cn)$/],
  // The page-load beacon (live canary 2026-09-24) and the interaction tracker.
  telemetryPaths: [/^\/li\/tscp\/sct$/, /^\/li\/track$/],
  // Seen on the second read-only load (2026-09-24): the new app renders the profile through these.
  renderPosts: [
    /^\/flagship-web\/rsc-action\/actions\/(?:component|app-config|server-request)\/?$/,
    /^\/flagship-web\/feed\/?$/,
  ],
  canonicalUrl: canonicalLinkedInUrl,
  // "Jun Gong | LinkedIn", "(3) Jun Gong | LinkedIn" (unread notifications). Other titles name no one.
  titleName(title) {
    const m = normalizeSpace(title).match(/^(?:\(\d+\+?\)\s*)?(.+?)\s*\|\s*LinkedIn$/);
    return m ? m[1] : undefined;
  },

  pageKind(url, raw) {
    const path = url.pathname;
    const body = raw.bodySample.toLowerCase();
    if (/^\/checkpoint\/challenge\//i.test(path) || /quick security check|let's confirm it's you|let’s confirm it’s you/.test(body)) return "checkpoint";
    if (/^\/checkpoint\/restricted/i.test(path) || /account (has been|is) (temporarily )?restricted/.test(body)) return "restriction";
    if (/weekly invitation limit|you've reached the limit|you’ve reached the limit|too many requests/.test(body)) return "rate_limit";
    if (/^\/(login|uas\/login|checkpoint\/lg|authwall|signup)/i.test(path) || raw.hasPasswordField || /sign in to view .*profile/.test(body)) return "sign_in";
    if (/^\/in\/[^/]+\/?$/i.test(path) || this.invitePage(url.href)) return "profile";
    if (/^\/messaging\//i.test(path)) return "messaging";
    return "other";
  },

  identity(kind, raw, canonicalUrl) {
    // The invite page shows only the window (live 2026-09-24: title "LinkedIn", no heading): its person is
    // the vanityName's profile, named by the window. [live 1]
    if (kind === "profile" && this.invitePage(raw.url)) {
      const named = inviteDialogName(raw);
      return named ? { name: named.name, canonicalUrl } : undefined;
    }
    if (kind === "profile" && raw.identity) {
      // The headline: the card's first text line that is not the degree ("· 2nd") or pronouns.
      const headline = raw.cardLines.find((l) => l.length >= 3 && l !== raw.identity && !/^[·•]?\s*(?:1st|2nd|3rd\+?)(?:\s+degree connection)?$/i.test(l) && !/^\(?(?:he|she|they)\/\w+\)?$/i.test(l));
      return headline ? { name: raw.identity, headline: headline.slice(0, 300), canonicalUrl } : { name: raw.identity, canonicalUrl };
    }
    // The compose page's person comes from its recipient field and this run's saved profiles (snapshot.ts),
    // never from links on the page. [live test 3]
    if (/^\/messaging\/compose\/?$/i.test(safePathname(raw.url))) return undefined;
    if (kind === "messaging" && raw.recipientLinks.length > 0) {
      // Exactly one distinct recipient, or no identity at all (ambiguous).
      const distinct = new Map(raw.recipientLinks.map((l) => [canonicalLinkedInUrl(l.href), l.name]));
      if (distinct.size !== 1) return undefined;
      const [url, name] = [...distinct.entries()][0]!;
      return { name, canonicalUrl: url };
    }
    return undefined;
  },

  connectionState(kind, raw, elements, meta, identityName) {
    if (kind !== "profile" || !identityName) return undefined;
    // On the invite page the window that names the person is open: no invitation yet. [live 1]
    if (this.invitePage(raw.url)) return inviteDialogName(raw) ? "none" : "unknown";
    // Controls only: a focusable box's name is its text, which may say "Pending" or "Connect". [open-conversation]
    const card = elements.filter((e) => meta.get(e.ref)?.inCard && !meta.get(e.ref)?.focusBox);
    const forThem = (e: PageElement) => { const n = this.elementTargetName(e); return n === undefined || sameName(n, identityName); };
    if (card.some((e) => /^pending\b/i.test(e.name) && forThem(e))) return "pending";
    if (card.some((e) => (/^invite .+ to connect$/i.test(e.name) && forThem(e)) || /^connect$/i.test(e.name))) return "none";
    if (/(^|\W)1st(\W|$)/.test(raw.cardText)) return "connected";
    return "unknown";
  },

  elementTargetName(el) {
    const m = el.name.match(/^invite (.+) to connect$/i) ?? el.name.match(/invitation sent to (.+)$/i);
    return m ? m[1] : undefined;
  },

  composePage(url) {
    return composeTarget(url) ?? undefined;
  },

  // The compose page's recipient field (the recording of 2026-09-25: the typeahead combobox "Enter message
  // recipients" beside the selected recipient's chip, button "Remove <Name>").
  recipientArea: /^enter message recipients$/i,
  permitOnly: [/^\/messaging\/compose\/?$/i],

  // Live test 3 (2026-09-25): POST .../voyagerMessagingDashMessengerConversations?action=typing on every key
  // press on the compose page. Its body was not recorded: pinned here are an empty body and a body naming only
  // the conversation (LinkedIn's messaging API names the thread by conversationUrn); another shape refuses
  // type() and shows its key names in the blocked event, to pin it. (Jev pinned_shapes 0.91, own_rule 0.83.)
  typingIndicator: [
    { method: "POST", path: /^\/voyager\/api\/voyagerMessagingDashMessengerConversations$/, query: "?action=typing", shapes: [[], ["conversationUrn"]] },
  ],

  // Live test 3 attempt 7 (2026-09-25 19:10 UTC): the message's send was answered 200, then the page tried these
  // three and the claim blocked them (the outcome went unknown). Paths, queries and methods from that run's
  // evidence; the presence body keys ["ids"] (one Rest.li List string) from the recordings of 2026-09-25, and its
  // X-HTTP-Method-Override header name from the canaries of 2026-09-24 (value not recorded; a Rest.li tunneled
  // read says GET). The acknowledgement's and the DELETE's bodies were not recorded: pinned empty; another body
  // counts, and its key names go into the network evidence to pin it. The DELETE's ids: the one presence topic
  // seen. (Jev presence_override get_only 0.77, ack_body empty_only 0.90; delete_ids_value presence_topic 0.27: my call.)
  afterSendHousekeeping: [
    { method: "POST", path: /^\/voyager\/api\/voyagerMessagingDashMessengerMessageDeliveryAcknowledgements$/, query: { action: /^sendDeliveryAcknowledgement$/ }, shapes: [[]] },
    {
      method: "DELETE", path: /^\/realtime\/realtimeFrontendSubscriptions$/,
      query: { ids: /^List\(\(clientConnectionId:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12},topic:urn:li-realtime:presenceStatusTopic:urn:li:fsd_profile:[A-Za-z0-9_-]+\)\)$/ },
      shapes: [[]],
    },
    { method: "POST", path: /^\/voyager\/api\/messaging\/dash\/presenceStatuses$/, query: {}, override: /^GET$/, shapes: [["ids"]] },
  ],

  // The messaging page's own timers, blocked during a search box type and click in the founder's run of 2026-10-02
  // 21:54 UTC (every line of its shape log out of a tool and blocked; shapes only). Methods, paths, queries, override
  // headers and body key sets exactly as those lines show them. Not an after-send rule: the after-send acknowledgement
  // above stays pinned empty (this lane does not widen what a claim excuses).
  backgroundRequests: [
    {
      method: "POST", path: /^\/realtime\/realtimeFrontendClientConnectivityTracking$/, query: { action: /^sendHeartbeat$/ }, body: "json",
      shapes: [
        ["clientId", "isFirstHeartbeat", "isLastHeartbeat", "mpName", "mpVersion", "realtimeSessionId"],
        ["actorUrn", "clientId", "contextUrns[]", "isFirstHeartbeat", "isLastHeartbeat", "mpName", "mpVersion", "realtimeSessionId"],
      ],
    },
    {
      method: "POST", path: /^\/voyager\/api\/voyagerMessagingDashMessengerMessageDeliveryAcknowledgements$/, query: { action: /^sendDeliveryAcknowledgement$/ }, body: "json",
      shapes: [["clientConsumedAt", "clientId", "deliveryMechanism", "messageUrns[]"]],
    },
    { method: "POST", path: /^\/voyager\/api\/voyagerMessagingDashMessagingBadge$/, query: { action: /^markAllMessagesAsSeen$/ }, body: "json", shapes: [["until"]] },
    { method: "POST", path: /^\/voyager\/api\/messaging\/dash\/presenceStatuses$/, query: {}, override: /^GET$/, body: "form", shapes: [["ids"]] },
  ],

  // Live test 3, attempts 2-4 (2026-09-25): GET /voyager/api/voyagerMessagingGraphQL/graphql
  // ?queryId=messengerConversations.<hash>&variables=(conversationIds:List(<conversation URN>),count:1).
  conversationRead: { path: /^\/voyager\/api\/voyagerMessagingGraphQL\/graphql$/, operation: "messengerConversations" },

  invitePage(url) {
    try {
      const u = new URL(url);
      return /^\/preload\/custom-invite\/?$/i.test(u.pathname) && !!u.searchParams.get("vanityName");
    } catch { return false; }
  },

  // Live endpoints (2026-09-23 knowledge; verify on the read-only canary) plus the fixtures' paths.
  requestFamilies: {
    "linkedin.connect": [/\/voyager\/api\/(growth\/normInvitations|voyagerRelationshipsDashMemberRelationships)\b/i],
    "linkedin.connect_note": [/\/voyager\/api\/(growth\/normInvitations|voyagerRelationshipsDashMemberRelationships)\b/i],
    "linkedin.message": [/\/voyager\/api\/(messaging\/conversations|voyagerMessagingDashMessengerMessages)\b/i],
    "web.other": [],
    "web.upload": [],
    "mcp.tool": [],              // mcp-client lane: an app call never goes through the browser
    "phone.call": [],              // lane phone-calls: never a browser request
  },

  readAllowlist: [
    /^\/$/,
    /^\/(in|company|school|messaging|search|feed|mynetwork|notifications|jobs|groups|events|posts|pulse|authwall)(\/|\?|$)/,
    /^\/checkpoint\/challenge\//,
    /^\/(login|uas\/login)(\/|\?|$)/,
    /^\/voyager\/api\/search\/dash\/clusters(\?|$)/,
    /^\/favicon\.ico$/,
    // Read-only canary on the live site, 2026-09-24 (docs/research/2026-09-24-linkedin-canary.md).
    // Persisted GraphQL reads, by operation name, over GET only.
    /^\/voyager\/api\/(?:[\w.]+\/)?graphql\?(?:.*&)?queryId=(?:voyagerIdentityDashProfiles|voyagerLegoDashPageContents|voyagerFeedDashGlobalNavs|voyagerDashMySettings|voyagerPremiumDashFeatureAccess|voyagerPremiumDashUpsellSlotContent|voyagerJobsDashJobSeekerPreferences|voyagerMessagingDashAffiliatedMailboxes|voyagerMessagingDashAwayStatusV2|voyagerMessagingDashComposeViewContexts|voyagerMessagingDashMessagingSettings|messengerConversations|messengerMailboxCounts|messengerMessages|messengerQuickReplies|messengerSeenReceipts)\.[0-9a-f]+(?:&|$)/,
    // REST reads seen on the same pages.
    /^\/voyager\/api\/(?:me|voyagerGlobalAlerts|premium\/featureAccess|voyagerSegmentsDashChameleonConfig|voyagerIdentityDashNotificationCards|voyagerOrganizationDashPageMailbox\/?|voyagerNotificationsDashBadgingItemCounts|voyagerMessagingDashConversationNudges|voyagerOnboardingDashMemberHandles|identity\/dash\/profiles\/[^/?]+)(?:\?|$)/,
    /^\/(?:psettings\/policy\/notices|preload\/?|realtime\/connect|litms\/allowlist\/voyager-web-global)(?:\?|$)/,
    // The compose page's reads, blocked in live test 3 (2026-09-25): the compose option for one person
    // (urn:li:fsd_composeOption:(<id>,MESSAGING,<context>), raw or percent-encoded), the profiles read that
    // fills in the recipient, and the realtime clock. The badge POST stays blocked (a mutation).
    /^\/voyager\/api\/voyagerMessagingDashComposeOptions\/urn(?::|%3[Aa])li(?::|%3[Aa])fsd_composeOption(?::|%3[Aa])(?:\(|%28)[A-Za-z0-9_-]+(?:,|%2[Cc])MESSAGING(?:,|%2[Cc])(?:[A-Za-z0-9_.-]|:|%3[Aa])+(?:\)|%29)(?:\?|$)/,
    /^\/voyager\/api\/identity\/dash\/profiles(?:\?|$)/,
    /^\/realtime\/realtimeFrontendTimestamp(?:\?|$)/,
    // The page's own render stream (an EventSource GET), seen in the 2026-09-24T10:46Z canary.
    /^\/flagship-web\/rsc-action\/actions\/server-stream-request(?:\?|$)/,
  ],

  crossOriginReads: [
    // Blocked in live test 3 (2026-09-25) on the compose page: LinkedIn's tracking allowlist, a GET.
    // Exactly the observed URL: no query at all. [review f2]
    /^https:\/\/platform\.linkedin\.com\/litms\/allowlist\/voyager-web-global$/,
  ],

  actionProof(kind, el, page) {
    const meta = page.meta.get(el.ref);
    const f = page.safety;
    const no = (reason: string) => ({ ok: false as const, reason });
    if (!meta) return no("the element is not on the page");
    if (kind === "web.other") return { ok: true, family: [] };
    if (!["button", "link", "menuitem"].includes(el.role)) return no(`a ${el.role} cannot send`);
    if (el.disabled) return no("the control is disabled");
    const identity = f.primaryIdentity;
    if (!identity) return no("the page does not show one person");
    if (kind === "linkedin.connect" || kind === "linkedin.connect_note") {
      if (f.pageKind !== "profile") return no("an invitation is sent from the person's profile");
      // act-connect (BUGS LI7): a layout whose Connect sends at once has no window; only that very control, proven by a
      // gated plain click, and only a blank invitation (it carries no note).
      if (kind === "linkedin.connect" && page.sendsAtOnce?.has(el.fingerprint) && connectOpener(el, page)) return { ok: true, family: this.requestFamilies[kind] };
      const dialog = dialogOf(meta);
      if (!dialog || !/invit|connect/i.test(dialog)) return no("the send control must be in the invitation dialog");
      // On the invite page, the window that names the person. [live 1]
      if (this.invitePage(page.raw.url)) {
        const named = inviteDialogName(page.raw);
        if (!named || meta.dialogIndex !== named.index || dialogLandmarkName(named.dialog) !== dialog) return no("the send control must be in the window that names the person");
      }
      const box = page.elements.find((e) => page.meta.get(e.ref)?.textbox && dialogOf(page.meta.get(e.ref)) === dialog);
      const note = (box?.value ?? "").trim();
      if (kind === "linkedin.connect") {
        if (!/^send without a note$/i.test(el.name) && !(/^send( now| invitation)?$/i.test(el.name) && !box)) return no(`"${el.name}" is not the control that sends a blank invitation`);
        if (note) return no("the dialog holds a note; use linkedin.connect_note");
      } else {
        if (!/^send( now| invitation)?$/i.test(el.name)) return no(`"${el.name}" is not the control that sends an invitation with a note`);
        if (!note) return no("the note is empty");
      }
      return { ok: true, family: this.requestFamilies[kind] };
    }
    // linkedin.message: the Send control next to the thread's composer, on the thread's page.
    if (f.pageKind !== "messaging") return no("a message is sent from the thread's page");
    if (!/^send$/i.test(el.name)) return no(`"${el.name}" is not the control that sends a message`);
    const composer = f.activeComposer ? page.meta.get(f.activeComposer.ref) : undefined;
    if (!composer) return no("there is no composer");
    if (!composer.dom || !meta.dom) return no("the page's facts of the Send control or the composer are missing");
    const together = composer.dom.formOwner ? composer.dom.formOwner === meta.dom.formOwner : !meta.dom.formOwner && composer.landmark === meta.landmark;
    if (!together) return no("the Send control is not the composer's");
    if (meta.inDialog !== composer.inDialog) return no("the Send control is not the composer's");
    if (!page.composerSends?.includes(el.ref)) return no("the Send control is not the composer's");
    return { ok: true, family: this.requestFamilies[kind] };
  },
};
