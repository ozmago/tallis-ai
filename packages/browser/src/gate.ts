// The network effect gate. [F05] Every request from our page passes through here. Outside an outward
// claim the page's own traffic leaves, and only a request that names an action (actionOutside: one
// vocabulary over its path, query, action-like headers and body), matches a site's pinned send family, or
// loads a page it may not load is aborted (decision 7, round 5). During a claim it stays strict: proven
// reads leave, the one claimed request leaves once, bound to its target, and anything else is aborted and
// recorded against that attempt. Mutation-capable clicks are refused before they reach the gate.
import type { BrowserContext, CDPSession, Page, Route, Request, WebSocketRoute } from "playwright-core";
import { isIP, type LookupFunction } from "node:net";
import type { NetworkEffectGate, NetworkRequestInfo, OutwardKind, RequestEffect } from "@tallis/contracts";
import type { BackgroundRule, HousekeepingRule, TypingRule } from "./site.ts";
import { failClosedHosts, onSite, underDomain, type BlockedHost, type SiteScope } from "./site-target.ts";
import { composerHashInput } from "./snapshot.ts";
import { bodyIncomplete, cookieHeader, sendOnce } from "./send-once.ts";
import type { GateSight, ShapePhase, ShapeSink } from "./shapes.ts";
import { optionalRequestSigner } from "./request-signing.ts";
import { accountAreaUrl, accountPageUrl } from "./read-scope.ts";

// Parse a GraphQL document's operation type. Returns null when there is no document to parse
// (a persisted query by id), never a guess.
export function graphqlOperationType(doc: string): "query" | "mutation" | "subscription" | null {
  const stripped = doc.replace(/#[^\n]*/g, " ").trim();
  if (!stripped) return null;
  if (stripped.startsWith("{")) return "query";
  const m = stripped.match(/^(query|mutation|subscription)\b/);
  if (m) return m[1] as "query" | "mutation" | "subscription";
  // A document may start with fragments; take the first operation definition.
  const op = stripped.match(/(?:^|\})\s*(query|mutation|subscription)\b/);
  return op ? (op[1] as "query" | "mutation" | "subscription") : null;
}

function operationsIn(body: unknown): string[] {
  const docs: string[] = [];
  const visit = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === "object" && typeof (v as { query?: unknown }).query === "string") docs.push((v as { query: string }).query);
  };
  visit(body);
  return docs;
}

// Worst operation type in a request (mutation > subscription > query), or null when none parse.
// Undefined means "not a GraphQL request".
export function graphqlOperationOf(method: string, url: string, postData: string | null): NetworkRequestInfo["graphqlOperation"] | undefined {
  let docs: string[] = [];
  try {
    const u = new URL(url);
    const q = u.searchParams.get("query");
    if (q) docs.push(q);
  } catch { /* not a URL */ }
  if (postData && method !== "GET") {
    try { docs = docs.concat(operationsIn(JSON.parse(postData))); } catch { /* not JSON */ }
  }
  if (docs.length === 0) return /graphql/i.test(url) ? null : undefined;
  const types = docs.map(graphqlOperationType);
  if (types.includes("mutation")) return "mutation";
  if (types.includes("subscription")) return "subscription";
  if (types.includes(null)) return null;
  return "query";
}

// Tokens in a GET URL that name an action. A GET whose path or query says it acts is not trusted.
const ACTION_WORDS = "logout|signout|unsubscribe|delete|remove|withdraw|accept|decline|confirm|invite|follow|unfollow|like|share|repost|send|post|publish|submit|pay|buy|join|subscribe|react|comment|upload|save|block|report|endorse";
const ACTION_TOKEN = new RegExp(`(?:^|[/_\\-?&=.])(${ACTION_WORDS})(?=$|[/_\\-?&=.])`, "i");
// In a name (an operation, an action header): the same verbs plus the ones mutations are named by.
// Not connect, message, reply or set: nouns in read names too (Jev base_only 0.69, confidence 0.53: my call).
const NAME_ACTION_WORDS = new Set([...ACTION_WORDS.split("|"), "create", "update", "mark", "add", "edit", "cancel", "dismiss", "ignore", "hide", "mute", "archive"]);
const STATIC = new Set(["image", "stylesheet", "font", "media", "script", "texttrack", "manifest"]);

// Words of a name: camelCase, PascalCase, snake_case, kebab-case and dotted names split apart.
export function nameWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

// True when a name holds an action word as a whole word ("voyagerGrowthDashSendInvite", "mark_seen").
export function namesAction(name: string): boolean {
  return nameWords(name).some((w) => NAME_ACTION_WORDS.has(w));
}

// The one vocabulary that decides, outside a claim, whether a request names an action (round 5): the URL
// action words (send, invite, follow, like, share, post, react, comment, delete, remove, withdraw, accept,
// ...) plus "invitee" and "reply", as whole words, the same in the path, the query, action-like headers and every
// JSON key and string. Not the name verbs (create, update, add, edit, hide, ...): live rendering POSTs carry
// state keys such as shouldHideProfileCards. Not connect or message: nouns of reads (realtime/connect,
// messengerMessages); their sends are the pinned families. (Jev verbs_exact 0.49 at confidence 0.23: my call.)
// On a request that can change something (not GET, HEAD or OPTIONS) a word also counts in its common
// inflections (POST /feed/comments, /feed/reactions, /messaging/quickReplies, followingStates: review f1);
// a GET's words must match exactly (reads such as voyagerFeedDashProfileUpdates and /posts/ stay reads).
const VOCABULARY = new Set([...ACTION_WORDS.split("|"), "invitee", "reply"]);
function stems(w: string): string[] {
  const out = [w];
  for (const base of [w, w.replace(/s$/, "")]) {
    out.push(base, base.replace(/es$/, ""), base.replace(/ies$/, "y"), base.replace(/ing$/, ""), base.replace(/ing$/, "e"), base.replace(/ed$/, ""),
      base.replace(/d$/, ""), base.replace(/ation$/, "e"), base.replace(/ion$/, ""));
  }
  return out;
}
const actionWord = (w: string, inflected: boolean): boolean => (inflected ? stems(w) : [w]).some((x) => x.length > 1 && VOCABULARY.has(x));

// Words of a text for the vocabulary: split on everything but letters and digits, then camelCase. An opaque
// token (12 characters or more with at least three letter-only words of one or two letters, making 40% of them
// or more: base64 and URN ids) has no words, so a random LinkedIn id reads as an action about once in 200,000
// (simulated); a real name keeps its words ("voyagerGrowthDashSendInviteV2", "sendToMember2024").
export function actionWords(text: string): string[] {
  const out: string[] = [];
  for (const token of text.split(/[^A-Za-z0-9]+/)) {
    if (!token) continue;
    const words = nameWords(token);
    const letters = words.filter((w) => !/\d/.test(w));
    const short = letters.filter((w) => w.length <= 2).length;
    if (token.length >= 12 && short >= 3 && short >= 0.4 * letters.length) continue;
    out.push(...words);
  }
  return out;
}
export const namesActionText = (text: string, inflected = false): boolean => actionWords(decoded(text)).some((w) => actionWord(w, inflected));

// Percent-decoded until it stops changing (a double-encoded /api/%2573end reads as /api/send), at most 4 times.
function decoded(s: string): string {
  let v = s;
  for (let i = 0; i < 4; i++) { let d: string; try { d = decodeURIComponent(v); } catch { return v; } if (d === v) return v; v = d; }
  return v;
}
// The pathname a server may act on: percent-decoded until stable, repeated slashes collapsed (review f2).
export function canonicalPath(url: string): string | undefined {
  try { return decoded(new URL(url).pathname).replace(/\/{2,}/g, "/"); } catch { return undefined; }
}
// The URL with that pathname, for rules written against the whole URL (the send families).
function canonicalHref(url: string): string {
  try { const u = new URL(url); return `${u.origin}${canonicalPath(url)}${u.search}`; } catch { return url; }
}
// A rule on the raw URL or on its canonical form. [review f2]
export const matchesUrl = (rules: RegExp[], url: string): boolean => rules.some((r) => r.test(url) || r.test(canonicalHref(url)));
// Headers whose value is a name of what the request does (x-li-rsc-action, x-operation-name, ...).
const ACTION_HEADER = /action|operation|mutation/i;

// Every JSON key and string at any depth, or every form key and value (each repeated key too: review f3), or
// the raw text (multipart, plain text), all percent-decoded: does one name an action? A body too deep or too
// large to read whole counts as naming one (it cannot be proven otherwise).
function bodyNamesAction(postData: string, inflected: boolean): boolean {
  let body: unknown;
  try { body = JSON.parse(postData); } catch {
    if (/^[\w.%+\-\[\]]+=[^&]*(&[\w.%+\-\[\]]+=[^&]*)*$/.test(postData)) body = [...new URLSearchParams(postData)].flat();
    else return postData.length > 200_000 || namesActionText(postData, inflected);
  }
  let nodes = 0;
  const walk = (v: unknown, depth: number): boolean => {
    if (++nodes > 20_000 || depth > 32) return true;
    if (typeof v === "string") return namesActionText(v, inflected);
    if (Array.isArray(v)) return v.some((x) => walk(x, depth + 1));
    if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).some(([k, x]) => namesActionText(k, inflected) || walk(x, depth + 1));
    return false;
  };
  return walk(body, 0);
}

// Round 5: does this request name an action? Its path (percent-decoded), every query key and value, a Rest.li
// action (?action=..., the same as X-RestLi-Method: action), a method-override or X-RestLi-Method header
// that is not a read, an action-like header's value, and its body's keys and strings. `method`: words count in
// their inflections unless it is a GET, HEAD or OPTIONS.
export function namesAnAction(url: string, headers: Record<string, string>, postData: string | null, method = "POST"): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return true; }
  const inflected = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  if (namesActionText(u.pathname, inflected)) return true;
  for (const [k, v] of u.searchParams) if (/^action$/i.test(decoded(k)) || namesActionText(k, inflected) || namesActionText(v, inflected)) return true;
  if (effectfulOverride(headers)) return true;
  for (const [k, v] of Object.entries(headers)) if (ACTION_HEADER.test(k) && namesActionText(String(v), inflected)) return true;
  return !!postData && bodyNamesAction(postData, inflected);
}

// consent-gate lane (2026-10-16): outside a claim, a request that grants access never leaves. On a request that can change
// something (not GET, HEAD or OPTIONS): a grant word in the path, a query key or value, an action-like header or a body key
// (not a body string: that is the customer's or the page's text), in its inflections. On a GET: only a query key that is
// exactly a grant word ("?approve=1"), or such a value under a key that says what to do ("?decision=allow"; never
// "?q=allow", a search; nor "consent": the consent page's own "prompt=consent").
// Not "connect", "member" or "token": nouns of reads. (Jev network_words nonget 0.70 at confidence 0.55: my call.)
const GRANT_NET = new Set(["authorize", "authorise", "authorization", "authorisation", "approve", "approval", "grant", "consent", "permit", "install",
  "installation", "webhook", "allow", "collaborator"]);
const GRANT_BODY = new Set(["authorize", "authorise", "approve", "grant", "consent", "webhook"]);
const GRANT_GET = new Set(["approve", "approved", "allow", "allowed", "grant", "granted", "authorize", "authorized", "authorise", "authorised"]);
const GRANT_GET_KEYS = new Set(["action", "decision", "do", "op", "operation", "cmd", "command", "choice", "answer", "response", "result", "consent", "submit", "user_oauth_approval", "approval", "authorize"]);
const grantWord = (set: Set<string>) => (text: string): boolean => actionWords(decoded(text)).some((w) => stems(w).some((x) => x.length > 1 && set.has(x)));
const netGrant = grantWord(GRANT_NET);
const bodyGrant = grantWord(GRANT_BODY);
export function namesAGrant(url: string, headers: Record<string, string>, postData: string | null, method = "POST"): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return true; }
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) {
    // A value counts only under a key that says what to do (a search for "allow" is a read: Codex review F8).
    for (const [k, v] of u.searchParams) {
      const key = decoded(k).toLowerCase();
      if (GRANT_GET.has(key) || (GRANT_GET_KEYS.has(key) && GRANT_GET.has(decoded(v).toLowerCase()))) return true;
    }
    return false;
  }
  if (netGrant(u.pathname)) return true;
  for (const [k, v] of u.searchParams) if (netGrant(k) || netGrant(v)) return true;
  for (const [k, v] of Object.entries(headers)) if (ACTION_HEADER.test(k) && netGrant(String(v))) return true;
  if (!postData) return false;
  let body: unknown;
  try { body = JSON.parse(postData); } catch {
    if (/^[\w.%+\-\[\]]+=[^&]*(&[\w.%+\-\[\]]+=[^&]*)*$/.test(postData)) return [...new URLSearchParams(postData).keys()].some(bodyGrant);
    return false;
  }
  let nodes = 0;
  const walk = (v: unknown, depth: number): boolean => {
    if (++nodes > 20_000 || depth > 32) return true;
    if (Array.isArray(v)) return v.some((x) => walk(x, depth + 1));
    if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).some(([k, x]) => bodyGrant(k) || walk(x, depth + 1));
    return false;
  };
  return walk(body, 0);
}

// mail-browser (integrator, 2026-10-15; decision 48): opening a page that only shows a reply form is reading. A GET page
// load (no body, no method override, no action-named header, no ?action=) whose only action word, as a whole word in
// the path or any query key or value, is "reply" (a webmail's /compose?reply=..., /reply/...). Only the submit that
// sends counts as an outward action, and it still needs its card.
export function opensReplyForm(url: string, headers: Record<string, string>, postData: string | null, method: string, resourceType: string): boolean {
  if (method.toUpperCase() !== "GET" || postData || resourceType !== "document" || effectfulOverride(headers)) return false;
  if (Object.entries(headers).some(([k, v]) => ACTION_HEADER.test(k) && namesActionText(String(v)))) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  const parts = [u.pathname];
  for (const [k, v] of u.searchParams) {
    if (/^action$/i.test(decoded(k))) return false;
    parts.push(k, v);
  }
  const words = parts.flatMap((p) => actionWords(decoded(p)).filter((w) => actionWord(w, false)));
  return words.length > 0 && words.every((w) => w === "reply");
}

// live-gaps (L4, live 2026-10-14): a search box reads as you type, and its GET carries what was typed; a word of a name
// or a topic ("share", "join", "post") read as an action and refused the typing. The URL with the typed text taken out of
// every query value where it stands as whole words (percent-decoded as namesAnAction reads it; case and runs of spaces
// ignored): the path and the keys stay, and a part of a word is never taken ("del" leaves "delete"). Undefined, so
// nothing is excused, when the typed text is only action words (typing "delete" never excuses ?do=delete), a query key
// repeats, or the URL does not parse. (Codex review L4-1, L4-2.)
const WORD_CHAR = /[\p{L}\p{N}]/u;
const TYPED_GRACE_MS = 2000;
export function withoutTyped(url: string, typed: string): string | undefined {
  const t = typed.replace(/\s+/g, " ").trim().toLowerCase();
  if (!t || actionWords(t).every((w) => actionWord(w, true))) return undefined;
  let u: URL;
  try { u = new URL(url); } catch { return undefined; }
  const keys = [...u.searchParams.keys()];
  if (new Set(keys).size !== keys.length) return undefined;
  const strip = (value: string): string => {
    const d = decoded(value).replace(/\s+/g, " ");
    const lower = d.toLowerCase();
    let out = "";
    let i = 0;
    for (let j = lower.indexOf(t); j >= 0; j = lower.indexOf(t, j + 1)) {
      if (j < i || WORD_CHAR.test(lower[j - 1] ?? "") || WORD_CHAR.test(lower[j + t.length] ?? "")) continue;
      out += `${d.slice(i, j)} `;
      i = j + t.length;
    }
    return out + d.slice(i);
  };
  const query = new URLSearchParams();
  for (const [k, v] of u.searchParams) query.append(k, strip(v));
  u.search = query.toString();
  return u.href;
}

// page-walls lane (live test round 3: a shop's own scripts and stylesheets were blocked because their file names hold a
// library's name, "react-dom", that reads as an action, so its result list never drew): a script, stylesheet or font
// loaded by GET names no action by its file name (the last path segment, a plain file name with a static extension), or
// by the file names of a combo list's items ("/g/??lib/react-dom.js,lib/post-card.css": each item a plain file path with
// a static extension, nothing else). The folders of the path and of each item, every other query key and value and the
// headers still count,
// and a JSONP call (a callback key) never passes: /api/delete/account.js and /api/like.js?action=like stay blocked.
// (Jev 0.41 vs keep 0.51 at confidence 0.27: my call, on the integrator's evidence; Codex review: directories and combo
// delimiters.)
const STATIC_FILE_NAME = /^[A-Za-z0-9][\w.@~+-]*\.(?:m?js|css|woff2?|ttf|otf|eot|map)$/i;
const COMBO_ITEM = /^[\w.@~+-]+(?:\/[\w.@~+-]+)*\.(?:m?js|css|woff2?|ttf|otf|eot|map)$/i;
const JSONP_KEY = /^(?:callback|jsonp|jsoncallback|cb)$/i;
const STATIC_TYPES = new Set(["script", "stylesheet", "font"]);
export function staticFileRequest(info: NetworkRequestInfo, headers: Record<string, string>): boolean {
  if (info.method.toUpperCase() !== "GET" || !STATIC_TYPES.has(info.resourceType) || effectfulOverride(headers)) return false;
  let u: URL;
  try { u = new URL(info.url); } catch { return false; }
  const path = canonicalPath(info.url) ?? u.pathname;
  let query = u.search.slice(1);
  let dirs: string;
  if (query.startsWith("?")) {
    // A combo list: every item a plain file path (decoded: no query or fragment delimiter hides in it); what follows the
    // list's own "?" is an ordinary query. The path before the list still counts.
    const [list, ...after] = query.slice(1).split("?");
    let items: string[];
    try { items = decodeURIComponent(list ?? "").split(","); } catch { return false; }
    // No "." or ".." segment (round 4: "..", once folders were joined, removed an item's action folder).
    if (!items.length || !items.every((item) => COMBO_ITEM.test(item.trim()) && !item.trim().split("/").some((seg) => seg === "." || seg === ".."))) return false;
    query = after.join("?");
    // Each item's folders count as the path's do, each item on its own (integrator's Codex round 3:
    // /g/??api/delete/account.js); only its file name is excused.
    for (const item of items) {
      const folders = item.trim().split("/").slice(0, -1).join("/");
      if (folders && namesAnAction(`${u.origin}/${folders}/`, {}, null, "GET")) return false;
    }
    dirs = path;
  } else {
    const segments = path.split("/");
    if (!STATIC_FILE_NAME.test(segments.pop() ?? "")) return false;
    dirs = `${segments.join("/")}/`;
  }
  const params = new URLSearchParams(query);
  for (const key of params.keys()) if (JSONP_KEY.test(decoded(key))) return false;
  return !namesAnAction(`${u.origin}${dirs}${query ? `?${query}` : ""}`, headers, null, "GET");
}

// The operation name of a persisted GraphQL read: queryId=<name>.<hash>. Undefined when there is none.
export function persistedOperationName(url: string): string | undefined {
  try {
    const q = new URL(url).searchParams.get("queryId");
    return q?.match(/^([A-Za-z_][A-Za-z0-9_]*)\.[0-9a-f]{6,}$/)?.[1];
  } catch { return undefined; }
}

// Read-only is proven, not assumed [review f4]: a GET passes only when it names no action, and it is
// a parsed GraphQL query, a static resource, or a path on the site's read allowlist (same origin).
// Round 2: a GET or HEAD to a named asset origin is a read (never a page load), and a persisted
// GraphQL read on the site's own origin passes by its operation name unless the name holds an action
// word (Jev c_hybrid 0.77). Anything else, including a persisted GraphQL GET with no name, is unknown.
// Live test 3: a few reads on another host (crossOriginReads), by full URL, GET or HEAD, never a page load.
// Round 5: this is the claim's reading (and a window of ours): outside a claim, actionOutside decides. A static
// resource (an <img>, a script) is a read only on the site's own origins; on any other host it is unknown.
export function effectGate(opts: { readAllowlist?: RegExp[]; allowedOrigins?: string[]; assetOrigins?: string[]; crossOriginReads?: RegExp[] } = {}): NetworkEffectGate {
  const allow = opts.readAllowlist ?? [];
  const foreign = opts.crossOriginReads ?? [];
  const origins = new Set((opts.allowedOrigins ?? []).map((o) => new URL(o).origin));
  const assets = new Set((opts.assetOrigins ?? []).map((o) => new URL(o).origin));
  return {
    name: "http-semantics+graphql+read-allowlist+assets+persisted-names",
    version: "3",
    classify(r: NetworkRequestInfo): RequestEffect {
      const method = r.method.toUpperCase();
      if (r.resourceType === "websocket" || (r.resourceType === "eventsource" && method !== "GET")) return "unknown";
      if (r.graphqlOperation === "mutation") return "mutation";
      if (r.graphqlOperation === "subscription") return "unknown";
      if (method === "OPTIONS") return "read_only";                     // a CORS preflight carries no effect
      if (method === "GET" || method === "HEAD") {
        let u: URL;
        try { u = new URL(r.url); } catch { return "unknown"; }
        if (assets.has(u.origin) && r.resourceType !== "document") return "read_only";
        const target = `${u.pathname}${u.search}`;
        if (ACTION_TOKEN.test(target)) return "unknown";
        const op = persistedOperationName(r.url);
        if (op && namesAction(op)) return "unknown";
        if (r.resourceType !== "document" && !origins.has(u.origin) && foreign.some((a) => a.test(`${u.origin}${target}`))) return "read_only";
        const listed = (origins.size === 0 || origins.has(u.origin)) && allow.some((a) => a.test(target));
        if (r.graphqlOperation === null) return listed || (op !== undefined && origins.has(u.origin)) ? "read_only" : "unknown";
        if (r.graphqlOperation === "query") return "read_only";
        if (STATIC.has(r.resourceType) && (origins.size === 0 || origins.has(u.origin))) return "read_only";
        return listed ? "read_only" : "unknown";
      }
      if (method === "POST" && r.graphqlOperation === "query") return "read_only";
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) return "mutation";
      return "unknown";
    },
  };
}

// Sign-in slice 1: the hosts where a customer signs in to Tallis itself. The agent's browser never reaches them, in any
// mode, the customer's live view included: a prompt-injected agent with the customer's webmail open could otherwise ask
// for a sign-in code, read it and sign in as its customer (the customer session approves the agent's sends).
// auth.tallis.works (the control plane), Neon Auth's own endpoints (*.neonauth.*) and Neon's shared auth mail host.
export function isSignInHost(url: string): boolean {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, ""); } catch { return false; }
  return host === "auth.tallis.works" || host.endsWith(".auth.tallis.works")
    || host.split(".").includes("neonauth")
    || host === "myneon.app" || host.endsWith(".myneon.app");
}

// Without a site allowlist only parsed queries and static resources are read-only.
export const httpEffectGate: NetworkEffectGate = effectGate();

export interface GatedRequest extends NetworkRequestInfo {
  effect: RequestEffect;
  at: string;
  status?: number;
  attemptId?: string;
  blockedFor?: BlockReason;         // outside a claim: why it was blocked [round 5]
  // ...and on one of the site's named telemetry paths (site.telemetryPaths, own origin, never a page load or a send
  // family): it never left and never makes the outcome unknown. [beta safety]
  telemetry?: boolean;
  afterClaim?: boolean;             // the target's profile loaded for the verifier after the claim [live 1 review f4]
  mainFrame?: boolean;              // the page's own document (a main-frame load): refuses navigate [live 1 review f2]
  unrelated?: boolean;              // blocked during a claim: not the claimed action's request
  // ...and a GET or HEAD that names no action (claimQuiet()): it never left and does not make the outcome
  // unknown (extension probes, the restriction read, another host's image). [round 5, replaces pinned probes] Also any
  // request to a non-web scheme blocked during a claim (refuseNonWeb). [open-conversation r5]
  quiet?: boolean;
  // ...and a rendering POST (site.renderPosts) that names no action, blocked after the claimed request's 2xx
  // answer: the page re-rendering after the send. Not ambiguity by itself; the verifier decides. [live 2]
  renderAfterSend?: boolean;
  // ...and a pinned after-send housekeeping request (site.afterSendHousekeeping), blocked after the claimed
  // request's 2xx answer: not ambiguity by itself; the verifier decides. [round 6]
  afterSend?: boolean;
  bodyShape?: { bodyKind: string; keys: string[] };  // ...a request like a housekeeping rule but off its shape: plain key names only [round 6]
  failed?: boolean;                 // the claimed request that left failed after its answer began (requestfailed) [review F2]
  rendering?: RenderBlock;          // blocked outside a claim, and a rendering POST: navigate is refused
  renderSignature?: RenderSignature; // its shape: key names and identifiers, never other values
  operation?: string;               // a persisted GraphQL operation name
  headerNames?: string[];           // names only, never values
  learnKeys?: string[];             // a learn-mode candidate that was refused: its body's key names
  boundTo?: string;                 // the claimed message's request: the recipient URN or conversation id it named [review f1]
  conversationUrn?: string;         // ...and the conversation URN the compose page's read proved, when it named that [live test 3, attempts 2-4]
  unbound?: string;                 // a claimed kind's request blocked as not bound to the target: the rule that refused it (never a body) [live test 3]
  typing?: boolean;                 // blocked, and the pinned typing indicator while type() ran: refuses no type [live test 3]
  // Blocked outside a claim, and one of the site's pinned background requests (site.backgroundRequests): a read-only
  // type (not into the composer) or click is not refused by it. [find-in-messages lane]
  background?: boolean;
  // Blocked outside a claim only because strict mode covers a site target's domain (a script's save, an autosave):
  // it never left. type() is not refused by it (Jev no_refusal 0.83); a click is. [any-site lane]
  strict?: boolean;
  readDuringClaim?: boolean;        // a GET or HEAD that left during a web.other claim (ClaimScope.readsPass) [any-site lane]
  // Lane recheck (Codex hotfix review F3): a sensor request that left during the claim, kept in the attempt's evidence. It
  // left, so "not sent" can never rest on it; it is not the action's request, so it never makes a proven send unknown.
  sensor?: boolean;
  // ...a request decided after the claim ended and before the outcome was recorded (the after-read): kept in the evidence.
  afterRead?: boolean;
  leftAfter?: boolean;              // ...and it left (an effectful method, or a sensor)
  lateSend?: boolean;               // ...or during a recheck: a request of the claimed kind's send family (a late retry)
  recheck?: boolean;                // blocked during a read-only recheck (lane recheck)
  redirectTo?: string;              // ...a redirect the recheck did not follow: where it pointed (review F3)
}

export interface ClaimScope {
  attemptId: string;
  families: RegExp[];               // the only mutation requests the claimed click may send
  max: number;                      // how many of them (one action, one request)
  // Integrator only (level0 --learn-family): the first POST to the site's own origin that is bound to
  // the claimed kind and target is the claimed request, whatever its path, so the live family can be
  // pinned. Still one, and one per run (the tools spend the budget). [r2 review f2, f3]
  learn?: LearnScope;
  // Connect claims (learn mode or pinned family): the target's profile URNs. A request to the invitation
  // endpoint, or any body with invitee.inviteeUnion.memberProfile, leaves only when that field is
  // exactly one of them; none known, none leaves. [URN review f1]
  inviteeUrns?: string[];
  // Message claims (learn mode or pinned family): the request leaves only when it names the target. [review f1]
  message?: MessageTarget;
  // web.other on a site target: a GET or HEAD that names no action (claimQuiet) leaves during the claim, as it
  // could outside one (a token refresh or a re-render read the save needs). (Jev let_leave 0.98) [any-site lane]
  readsPass?: boolean;
}

// Who a message may go to: the target's profile URNs (a new conversation's recipients) and the id of the
// thread the tools proved is with the target (an existing conversation). [review f1] On the compose page, the
// conversation URN its messengerConversations read proved is the target's, matched exactly. And what it may
// say: the approved text (normalised like the claim's hash). [live test 3, attempts 2-4]
export interface MessageTarget {
  recipientUrns: string[];
  conversationId?: string;
  conversationUrn?: string;
  conversationWhy?: string;         // on a compose page with no proven conversation: why (for the refusal's reason)
  // With conversationUrn: at the send, after the reads already answered are read, why the proof no longer holds
  // (undefined: it holds). [review F3]
  recheck?: () => Promise<string | undefined>;
  text?: string;
}

export interface LearnScope {
  kind: OutwardKind;
  targetTokens: string[];           // the target's slug and the profile URNs of their own card
  text?: string;                    // the exact text of a note or a message
}

export interface GateHooks {
  onClaimedMutation?: (r: GatedRequest) => void;       // a mutation left during a claim (crash tests)
  onClaimedResponse?: (r: GatedRequest) => void;
  onNewOperation?: (name: string) => void;             // a persisted read passed by name, not by the list
}

// Words that name an action other than an invitation, in a path, query or key name.
const OTHER_ACTIONS = new Set(["follow", "follows", "unfollow", "like", "likes", "react", "reaction", "reactions", "comment", "comments", "share", "repost",
  "block", "report", "remove", "withdraw", "delete", "ignore", "decline", "accept", "endorse", "endorsement", "subscribe", "unsubscribe"]);

function stringValues(postData: string | null): string[] {
  if (!postData) return [];
  let body: unknown;
  try { body = JSON.parse(postData); } catch {
    try { return [...new URLSearchParams(postData).values(), postData]; } catch { return [postData]; }
  }
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || out.length > 500) return;
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === "object") Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk(body, 0);
  return out;
}

// live-browser lane: the strings a request holds under a key naming the invitee (invitee, inviteeUnion, inviteeVanityName,
// ...): at any depth below such a key in a JSON body, the values of such form keys, and the values of such query keys.
function inviteeValues(u: URL, postData: string | null): string[] {
  const names = (k: string) => nameWords(decodedText(k)).some((w) => w === "invitee" || w === "invitees");
  const out: string[] = [];
  for (const [k, v] of u.searchParams) if (names(k)) out.push(decodedText(v));
  if (!postData) return out;
  let body: unknown;
  try { body = JSON.parse(postData); } catch {
    try { for (const [k, v] of new URLSearchParams(postData)) if (names(k)) out.push(v); } catch { /* neither */ }
    return out;
  }
  const walk = (v: unknown, under: boolean, depth: number) => {
    if (depth > 8 || out.length > 500) return;
    if (typeof v === "string") { if (under) out.push(v); return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, under, depth + 1)); return; }
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, under || names(k), depth + 1);
  };
  walk(body, false, 0);
  return out;
}
function decodedText(s: string): string { try { return decodeURIComponent(s); } catch { return s; } }

// LinkedIn's invitation request (live 1, 2026-09-24): POST voyagerRelationshipsDashMemberRelationships, its
// body naming the person only in invitee.inviteeUnion.memberProfile. [URN review f1, f2]
export const RELATIONSHIPS_INVITE = /\/voyager\/api\/voyagerRelationshipsDashMemberRelationships\b/i;

function memberProfileOf(postData: string | null): { present: boolean; value?: unknown } {
  if (!postData) return { present: false };
  let body: unknown;
  try { body = JSON.parse(postData); } catch { return { present: false }; }
  const union = (body as { invitee?: { inviteeUnion?: unknown } } | null)?.invitee?.inviteeUnion;
  if (!union || typeof union !== "object" || !("memberProfile" in union)) return { present: false };
  return { present: true, value: (union as { memberProfile: unknown }).memberProfile };
}

// In memory: is this request bound to the target by invitee.inviteeUnion.memberProfile? undefined when
// the rule does not apply (neither the invitation endpoint nor a body with that field); otherwise true
// only when the field is a string equal to one of the target's URNs. [URN review f1, f2]
export function inviteeBound(urns: string[], url: string, postData: string | null): boolean | undefined {
  let path: string;
  try { path = new URL(url).pathname; } catch { return false; }
  const m = memberProfileOf(postData);
  if (!m.present && !RELATIONSHIPS_INVITE.test(path)) return undefined;
  return typeof m.value === "string" && urns.includes(m.value);
}

// The id of a conversation value: "urn:li:msg_conversation:(urn:li:fsd_profile:ME,2-abc==)" -> "2-abc==",
// "urn:li:messagingThread:2-abc==" -> "2-abc==", else the value itself.
function conversationIdOf(v: string): string {
  const pair = v.match(/,([^,()\s]+)\)\s*$/);
  if (pair) return pair[1]!;
  const urn = v.match(/^urn:li:\w+:([^:()\s]+)$/);
  return urn ? urn[1]! : v;
}

// In memory only (the body is never logged): is this message request bound to the target? Every string
// under a key naming a recipient (hostRecipientUrns, recipients, ...) must be one of the target's URNs,
// every string under a key naming a conversation (conversationUrn, ...) must be the proven thread's id or
// exactly the conversation URN the compose page's read proved, and at least one of them must be there. With
// an approved text, every string under a key named text (message.body.text) must be that text, normalised as
// its hash was, and there must be one (Jev all_message_claims 0.92). Anything else (no JSON body, neither
// key, someone else, other words) is not bound, and the request stays blocked. `to` names what bound it, and
// `conversation` the conversation URN, for the evidence. [review f1; live test 3, attempts 2-4]
export function messageBound(t: MessageTarget, postData: string | null): { ok: boolean; to?: string; conversation?: string; why?: string } {
  const no = (why: string) => ({ ok: false, why });
  let body: unknown;
  try { body = JSON.parse(postData ?? ""); } catch { return no("the body is not JSON"); }
  const recipients: string[] = [];
  const conversations: string[] = [];
  const texts: string[] = [];
  const mailboxes: string[] = [];
  // Too deep, too many values, or a value that is not a string under a recipient, conversation, mailbox or
  // text key: not bound (fails closed, nothing is skipped). [review f4]
  let overflow = false;
  let nodes = 0;
  const leaves = (v: unknown, into: string[], depth: number): void => {
    if (overflow) return;
    if (depth > 16 || ++nodes > 5_000 || into.length >= 200) { overflow = true; return; }
    if (typeof v === "string") into.push(v);
    else if (Array.isArray(v)) v.forEach((x) => leaves(x, into, depth + 1));
    else if (v && typeof v === "object") Object.values(v).forEach((x) => leaves(x, into, depth + 1));
    else overflow = true;
  };
  const walk = (v: unknown, depth: number): void => {
    if (overflow) return;
    if (depth > 16 || ++nodes > 5_000) { overflow = true; return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (/recipient/i.test(k)) leaves(x, recipients, depth + 1);
      else if (/conversation/i.test(k)) leaves(x, conversations, depth + 1);
      else if (/mailbox/i.test(k)) leaves(x, mailboxes, depth + 1);
      else {
        if (/^text$/i.test(k)) { if (typeof x === "string") texts.push(x); else overflow = true; }
        walk(x, depth + 1);
      }
    }
  };
  walk(body, 0);
  if (overflow) return no("the body is too deep, too large, or has a value that is not a string under a recipient, conversation, mailbox or text key");
  if (!recipients.length && !conversations.length) return no("the body names no recipient and no conversation");
  if (!recipients.every((r) => t.recipientUrns.includes(r))) return no("a recipient is not the target");
  const proven = (c: string) => (!!t.conversationUrn && c === t.conversationUrn) || (!!t.conversationId && conversationIdOf(c) === t.conversationId);
  if (conversations.length && !conversations.every(proven)) {
    return no(t.conversationUrn || t.conversationId ? "the conversation is not the proven one" : `no conversation is proven${t.conversationWhy ? ` (${t.conversationWhy})` : ""}`);
  }
  // A no-break space reads as a space here (an editor may send one where its composer's read shows a space).
  const same = (x: string) => composerHashInput(x.replace(/\u00a0/g, " ")) === composerHashInput(t.text!.replace(/\u00a0/g, " "));
  if (t.text !== undefined && !texts.length) return no("the body has no text");
  if (t.text !== undefined && !texts.every(same)) return no("the text is not the approved text");
  // Into the proven conversation only from its owner's mailbox: the send names it (mailboxUrn), and every
  // mailbox it names is the viewer in the conversation URN. Whenever the proven URN is named, recipients or
  // not. [review f1; live test 3]
  const byUrn = !!t.conversationUrn && conversations.includes(t.conversationUrn);
  if (byUrn) {
    const owner = t.conversationUrn!.match(/^urn:li:msg_conversation:\((urn:li:fsd_profile:[A-Za-z0-9_-]+),/)?.[1];
    if (!owner || !mailboxes.length) return no("the send into the proven conversation names no mailbox");
    if (!mailboxes.every((m) => m === owner)) return no("the mailbox is not the conversation's viewer");
    // ...and live's exact fields, not a decoy elsewhere with the right key name. [review F1]
    const b = body as { mailboxUrn?: unknown; message?: { conversationUrn?: unknown; body?: { text?: unknown } } } | null;
    const message = b?.message;
    if (!b || !message || message.conversationUrn !== t.conversationUrn) return no("message.conversationUrn is not the proven conversation");
    if (b.mailboxUrn !== owner) return no("body.mailboxUrn is not the conversation's viewer");
    const text = message.body?.text;
    if (t.text !== undefined && (typeof text !== "string" || !same(text))) return no("message.body.text is not the approved text");
  }
  if (recipients.length) return { ok: true, to: `recipient ${recipients[0]}` };
  if (!byUrn || !conversations.every((c) => c === t.conversationUrn)) return { ok: true, to: `conversation ${t.conversationId}` };
  return { ok: true, to: `conversation ${t.conversationUrn}`, conversation: t.conversationUrn };
}

// In memory only (the body is never logged): does this POST perform the claimed kind on the claimed
// target? Invitations name an invitation (path, query or key names) and the target (its slug as a whole
// word, or its card's profile URN exactly as invitee.inviteeUnion.memberProfile: URN review f2; Jev
// slug_or_card_urn 0.97), and a note carries its exact text. A message
// names messaging and carries its exact text (its body names the thread, not the person).
export function learnMatches(scope: LearnScope, url: string, postData: string | null): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  const keys = renderSignature({}, postData).keys.join(" ");
  const where = `${u.pathname} ${u.search} ${keys}`;
  const values = stringValues(postData);
  const hasText = (t?: string) => !!t && t.trim().length > 0 && values.some((v) => v.includes(t));
  if (scope.kind === "linkedin.message") return /messag|conversation/i.test(where) && hasText(scope.text);
  if (scope.kind !== "linkedin.connect" && scope.kind !== "linkedin.connect_note") return false;
  if (!/invit|relationship|connect/i.test(where)) return false;
  if (nameWords(where).some((w) => OTHER_ACTIONS.has(w))) return false;      // a follow, a withdrawal, ...
  // A URN binds only through invitee.inviteeUnion.memberProfile, exactly; on the invitation endpoint, or
  // with that field in the body, nothing else counts. Elsewhere the slug, as a whole word, in the invitee field. [URN review f2]
  const bound = inviteeBound(scope.targetTokens.filter((t) => t.startsWith("urn:")), url, postData);
  // live-browser lane (browser round 5 left: learn mode bound a connect loosely): the slug counts only in the
  // invitation's own field (a key naming the invitee, in the body or the query), never anywhere in the request (a
  // tracking value or a list of suggested people can hold the target's slug too).
  const hay = inviteeValues(u, postData);
  const names = bound ?? scope.targetTokens.some((t) => !t.startsWith("urn:")
    && hay.some((h) => new RegExp(`(?:^|[^A-Za-z0-9-])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^A-Za-z0-9-])`, "i").test(h)));
  if (!names) return false;
  return scope.kind === "linkedin.connect" || hasText(scope.text);
}

// A rendering POST that passed during a page load: method, host, path, header names and its signature.
export interface RenderedPost {
  method: string;
  host: string;
  path: string;
  headerNames: string[];
  signature: RenderSignature;
  at: string;
}

// A rendering POST is blocked only when it names an action (round 5); the name stays for the reports.
export type RenderBlock = "names_action";
// Why a request was blocked outside a claim (round 5).
// strict_site: a request that could change something, to a site target's registrable domain, outside a claim
// (any-site lane). private_address: a loopback, private or local host (integrator condition 2), at any time.
// non_web_scheme: a request to a scheme other than http, https, ws and wss (open-conversation round 5).
export type BlockReason = "names_action" | "send_family" | "graphql_mutation" | "page_load" | "websocket" | "off_site_image" | "strict_site" | "private_address" | "after_upload"
  | "read_scope"
  | "non_web_scheme"
  | "recheck"                        // lane recheck: not a read, during the read-only recheck
  | "rented";                        // proxy-fallback: not a read, on a tab of a rented-address context

// A URL of a scheme other than http, https, ws and wss (chrome-extension:, file:, ...). Open-conversation round 5 (live
// 2026-10-06): a page script's fetch of an extension that is not installed reaches the gate as chrome-extension://invalid/.
export function nonWebScheme(url: string): boolean {
  try { return !/^(?:https?|wss?):$/.test(new URL(url).protocol); } catch { return false; }
}

// The shape of a rendering POST, enough to pin it and nothing more (Jev keys_and_identifiers 0.88):
// the body's key paths, and the values of identifier fields and headers only when they look like code
// identifiers. Every other value (people, text, ids) is left out.
export interface RenderSignature {
  bodyKind: "json" | "form" | "empty" | "other";
  keys: string[];
  names: Record<string, string>;
  truncated?: boolean;
}

const NAME_KEY = /^(?:component|componentName|componentId|componentKey|operation|operationName|operationId|action|actionName|actionId|actionType|queryId|screen|screenName|route|routeName|pageKey|type|\$type)$/i;
const NAME_HEADER = /action|component|operation/i;
const IDENTIFIER = /^[A-Za-z0-9_.:$\/-]{1,120}$/;
const identifier = (v: unknown) => (typeof v === "string" && IDENTIFIER.test(v) ? v : "<value>");

export function renderSignature(headers: Record<string, string>, postData: string | null): RenderSignature {
  const sig: RenderSignature = { bodyKind: "empty", keys: [], names: {} };
  for (const [k, v] of Object.entries(headers)) if (NAME_HEADER.test(k)) sig.names[`header:${k.toLowerCase()}`] = identifier(v);
  if (!postData) return sig;
  let body: unknown;
  try { body = JSON.parse(postData); sig.bodyKind = "json"; } catch {
    const form = /^[\w.%+\-\[\]]+=[^&]*(&[\w.%+\-\[\]]+=[^&]*)*$/.test(postData) ? new URLSearchParams(postData) : null;
    if (!form) { sig.bodyKind = "other"; return sig; }
    sig.bodyKind = "form";
    body = Object.fromEntries(form);
  }
  const keys = new Set<string>();
  const walk = (v: unknown, path: string, depth: number) => {
    if (keys.size > 200 || depth > 6) { sig.truncated = true; return; }
    if (Array.isArray(v)) {
      if (v.length === 0 || v.every((x) => x === null || typeof x !== "object")) { keys.add(`${path}[]`); return; }
      for (const x of v) walk(x, `${path}[]`, depth + 1);
      return;
    }
    if (v && typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>);
      if (entries.length === 0) { keys.add(path || "{}"); return; }
      for (const [k, x] of entries) {
        const kp = path ? `${path}.${k}` : k;
        if (x && typeof x === "object") walk(x, kp, depth + 1);
        else { keys.add(kp); if (NAME_KEY.test(k)) sig.names[kp] = identifier(x); }
      }
      return;
    }
    keys.add(path || "(value)");
  };
  walk(body, "", 0);
  sig.keys = [...keys].sort();
  return sig;
}

// Headers that change what a request does: method overrides, and Rest.li's method header (LinkedIn's
// X-RestLi-Method can say action, create, update or delete on a GET). [live 2]
const METHOD_OVERRIDE = /^x-(?:http-)?method(?:-override)?$|^x-restli-method$/i;
// Before any request is a read: a method-override or X-RestLi-Method header whose value is not one of Rest.li's
// read methods (action, create, update, delete, ...) turns it into an effect, on any path. [review f1]
const READ_OVERRIDES = /^(get|batch_get|finder|get_all)$/i;
export function effectfulOverride(headers: Record<string, string>): boolean {
  return Object.entries(headers).some(([k, v]) => METHOD_OVERRIDE.test(k) && !READ_OVERRIDES.test(String(v).trim()));
}

// The send into a proven conversation, pinned to live's request (the evidence of live test 3): POST, exactly
// /voyager/api/voyagerMessagingDashMessengerMessages?action=createMessage on the site's own origin, and no
// method-override header of any value. undefined when it is that; else why not. [review F5]
export const PROVEN_SEND = { path: "/voyager/api/voyagerMessagingDashMessengerMessages", search: "?action=createMessage" };
export function provenSendShape(method: string, url: string, headers: Record<string, string>, originOk: (url: string) => boolean = () => true): string | undefined {
  const want = `not POST ${PROVEN_SEND.path}${PROVEN_SEND.search}`;
  let u: URL;
  try { u = new URL(url); } catch { return `${want} (no URL)`; }
  if (method.toUpperCase() !== "POST") return `${want} (the method)`;
  if (!originOk(url)) return `${want} (the origin)`;
  if (u.pathname !== PROVEN_SEND.path) return `${want} (the path)`;
  if (u.search !== PROVEN_SEND.search) return `${want} (the query)`;
  if (Object.keys(headers).some((k) => METHOD_OVERRIDE.test(k))) return `${want} (a method-override header)`;
  return undefined;
}

// The effect the gate gives a request, headers included: the gate's own reading of it, then a read that a
// header turns into an effect is not a read (review f1), and a document of a page that loads only on the
// tools' one-shot permit (permitOnly, tested against its pathname) is never a read by itself (review f3).
export function requestEffect(gate: NetworkEffectGate, info: NetworkRequestInfo, headers: Record<string, string>, permitOnly: RegExp[] = []): RequestEffect {
  const effect = gate.classify(info);
  if (effect !== "read_only") return effect;
  if (effectfulOverride(headers)) return "unknown";
  if (info.resourceType === "document" && permitOnly.length) {
    let path = "";
    try { path = new URL(info.url).pathname; } catch { return "unknown"; }
    if (permitOnly.some((r) => r.test(path) || r.test(canonicalPath(info.url) ?? path))) return "unknown";
  }
  return effect;
}

// Outbound-action words: the name vocabulary plus the verbs and nouns of outreach, in their common
// inflections ("invitation", "sending", "messages", "reaction", "connection"). [review f2]
const OUTBOUND_WORDS = new Set([...NAME_ACTION_WORDS, "connect", "message", "reply", "invitee"]);
function outboundWord(w: string): boolean {
  const stems = [w, w.replace(/s$/, ""), w.replace(/es$/, ""), w.replace(/ing$/, ""), w.replace(/ing$/, "e"), w.replace(/ed$/, ""), w.replace(/d$/, ""),
    w.replace(/ation$/, "e"), w.replace(/ions?$/, "")];
  return stems.some((x) => x.length > 1 && OUTBOUND_WORDS.has(x));
}
export const namesOutbound = (s: string): boolean => nameWords(s).some(outboundWord);
// Headers only the browser sets (a page script cannot): the user agent says "like Gecko". [review f2]
const BROWSER_HEADER = /^(?:user-agent|sec-ch-ua(?:-.*)?|sec-fetch-.*)$/i;
// Keys of a GraphQL request whose operation type cannot be read (a persisted, opaque one). [review f3]
const GRAPHQL_KEY = /^(?:query|variables|extensions|persistedQuery|queryId|query_id|queryName|operationName|documentId|doc_id|sha256Hash)$/i;

// A rendering POST blocked during a claim after the claimed request's 2xx answer that names no action: on the
// site's own origin and one of its rendering paths; no outbound-action word in its path, any query key or
// value, any header value but the browser's own, or any JSON key or string at any depth (review f2); no
// GraphQL at all unless a parsed query (null, opaque persisted, mutation and subscription: no; review f3); no
// method-override header; a JSON or empty body that is not truncated. [live 2] (Jev all_render_posts 0.98,
// after_response 0.99.)
export function renderAfterSend(renderPosts: RegExp[], allowedOrigins: Set<string>, info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null): RenderSignature | undefined {
  if (info.method.toUpperCase() !== "POST") return undefined;
  if (info.graphqlOperation !== undefined && info.graphqlOperation !== "query") return undefined;
  let u: URL;
  try { u = new URL(info.url); } catch { return undefined; }
  if (!allowedOrigins.has(u.origin) || !renderPosts.some((r) => r.test(u.pathname))) return undefined;
  if (Object.keys(headers).some((h) => METHOD_OVERRIDE.test(h))) return undefined;
  if (namesAnAction(info.url, headers, postData) || namesOutbound(decoded(u.pathname))) return undefined;
  for (const [k, v] of u.searchParams) if (namesOutbound(k) || namesOutbound(v) || GRAPHQL_KEY.test(k)) return undefined;
  for (const [k, v] of Object.entries(headers)) if (!BROWSER_HEADER.test(k) && namesOutbound(v)) return undefined;
  const sig = renderSignature(headers, postData);
  if (sig.truncated || (sig.bodyKind !== "json" && sig.bodyKind !== "empty")) return undefined;
  if (!postData) return sig;
  let body: unknown;
  try { body = JSON.parse(postData); } catch { return undefined; }
  const harmless = (v: unknown, depth: number): boolean => {
    if (depth > 8) return false;
    if (typeof v === "string") return !namesOutbound(v);
    if (Array.isArray(v)) return v.every((x) => harmless(x, depth + 1));
    if (v && typeof v === "object") {
      return Object.entries(v as Record<string, unknown>).every(([k, x]) => !namesOutbound(k) && !GRAPHQL_KEY.test(k) && harmless(x, depth + 1));
    }
    return true;
  };
  return harmless(body, 0) ? sig : undefined;
}

// A GET or HEAD blocked during a claim that names no action: it never left and does not make the outcome
// unknown (round 5; it replaces the pinned probes, so none are needed). No body, never a page load or a
// stream, no GraphQL mutation or subscription, no method-override header of any value, not a send family,
// and no action named by either vocabulary: the round 5 one (namesAnAction: path, query, action-like headers)
// or the stricter claim one (namesOutbound: connect, message, reply and inflections too) in its decoded path
// and query. So an extension probe, the restriction read or another host's image stays quiet; a camel-case
// invitation path, ?operationName=ConnectMember, an encoded /api/%73end or a method override still makes the
// outcome unknown. [live 1 attempt 5, review P1]
export function claimQuiet(families: RegExp[], info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null, mainFrame: boolean): boolean {
  const method = info.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  if (mainFrame || postData || ["document", "websocket", "eventsource"].includes(info.resourceType)) return false;
  if (info.graphqlOperation === "mutation" || info.graphqlOperation === "subscription") return false;
  if (Object.keys(headers).some((h) => METHOD_OVERRIDE.test(h))) return false;
  if (matchesUrl(families, info.url) || namesAnAction(info.url, headers, null, method)) return false;
  let u: URL;
  try { u = new URL(info.url); } catch { return false; }
  if (namesOutbound(decoded(u.pathname))) return false;
  for (const [k, v] of u.searchParams) if (namesOutbound(k) || namesOutbound(v)) return false;
  return true;
}

// A request on one of the site's named telemetry paths (site.telemetryPaths): the site's own origin, the raw and
// the canonical pathname both on one rule, never a page load or a stream, never a send family, no method-override
// header of any value, and nothing in it names an action (namesAnAction: path, query, action-like headers, body keys
// and strings; review BROWSER-01). During a claim it is still blocked; it never makes the outcome unknown (it never
// left, and it is never a step of a send). [beta safety]
export function telemetryRequest(paths: RegExp[], families: RegExp[], allowedOrigins: Set<string>, info: NetworkRequestInfo, mainFrame: boolean,
  headers: Record<string, string> = {}, postData: string | null = null): boolean {
  if (!paths.length || mainFrame || ["document", "websocket", "eventsource"].includes(info.resourceType)) return false;
  if (info.graphqlOperation !== undefined) return false;
  if (matchesUrl(families, info.url)) return false;
  if (Object.keys(headers).some((h) => METHOD_OVERRIDE.test(h))) return false;
  if (namesAnAction(info.url, headers, postData, info.method)) return false;
  let u: URL;
  try { u = new URL(info.url); } catch { return false; }
  if (!allowedOrigins.has(u.origin)) return false;
  const path = canonicalPath(info.url) ?? u.pathname;
  return paths.some((r) => r.test(u.pathname) && r.test(path));
}

// The typing indicator (site.typingIndicator), matched exactly: the rule's method, the site's own origin, the
// exact path and the exact query (nothing more), no method-override header of any value, no GraphQL, and a
// JSON or empty body whose key set is one of the rule's pinned shapes. It is still blocked; this only says
// it does not refuse type(). [live test 3]
export function typingIndicator(rules: TypingRule[], allowedOrigins: Set<string>, info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null): boolean {
  let u: URL;
  try { u = new URL(info.url); } catch { return false; }
  if (!allowedOrigins.has(u.origin) || info.graphqlOperation !== undefined) return false;
  if (Object.keys(headers).some((h) => METHOD_OVERRIDE.test(h))) return false;
  const sig = renderSignature({}, postData);
  if (sig.truncated || (sig.bodyKind !== "json" && sig.bodyKind !== "empty")) return false;
  const keys = [...sig.keys].sort().join("\n");
  const method = info.method.toUpperCase();
  return rules.some((r) => r.method === method && r.path.test(u.pathname) && u.search === r.query
    && r.shapes.some((shape) => [...shape].sort().join("\n") === keys));
}

// An after-send housekeeping request (site.afterSendHousekeeping), matched exactly: the rule's method, the site's
// own origin, the exact path, the exact query key set (each key once, each decoded value matched whole; no
// query when the rule names none), no GraphQL, never a page load or a stream, no method-override header but the
// one X-HTTP-Method-Override value the rule allows, and a JSON or empty body, not truncated, whose key set is
// one of the rule's shapes. It is still blocked; the gate marks it only after the claimed request's 2xx. [round 6]
export function afterSendHousekeeping(rules: HousekeepingRule[], allowedOrigins: Set<string>, info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null, mainFrame = false): boolean {
  const req = pinnedRequest(allowedOrigins, info, headers, postData, mainFrame);
  if (!req || (req.sig.bodyKind !== "json" && req.sig.bodyKind !== "empty")) return false;
  return rules.some((r) => pinnedFits(r, req));
}

// What both pinned matchers read of a request (in memory only): its URL, method, override headers and body signature.
// Undefined when no pinned rule may fit it: another origin, GraphQL, a page load or a stream, a body cut short.
interface PinnedRequest { u: URL; method: string; overrides: [string, string][]; sig: RenderSignature; keys: string }
function pinnedRequest(allowedOrigins: Set<string>, info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null, mainFrame: boolean): PinnedRequest | undefined {
  let u: URL;
  try { u = new URL(info.url); } catch { return undefined; }
  if (!allowedOrigins.has(u.origin) || info.graphqlOperation !== undefined) return undefined;
  if (mainFrame || ["document", "websocket", "eventsource"].includes(info.resourceType)) return undefined;
  const sig = renderSignature({}, postData);
  if (sig.truncated) return undefined;
  const overrides = Object.entries(headers).filter(([h]) => METHOD_OVERRIDE.test(h)).map(([h, v]) => [h, String(v)] as [string, string]);
  return { u, method: info.method.toUpperCase(), overrides, sig, keys: [...sig.keys].sort().join("\n") };
}

// A pinned rule's exact address and one of its body key sets: the method, the path, the exact query key set (each key
// once, each decoded value matched whole; no query when the rule names none), and the one override header it names or
// none at all.
function pinnedFits(r: HousekeepingRule, q: PinnedRequest): boolean {
  if (r.method !== q.method || !r.path.test(q.u.pathname)) return false;
  const want = Object.keys(r.query);
  const queryKeys = [...q.u.searchParams.keys()];
  if (want.length === 0 ? q.u.search !== "" : queryKeys.length !== want.length || new Set(queryKeys).size !== want.length) return false;
  if (!want.every((k) => q.u.searchParams.has(k) && r.query[k]!.test(q.u.searchParams.get(k)!))) return false;
  // A rule that names an override needs exactly that one header (without it a POST on a Rest.li collection is a
  // create); a rule that names none allows none. [review F1]
  if (r.override) {
    if (q.overrides.length !== 1 || q.overrides[0]![0].toLowerCase() !== "x-http-method-override" || !r.override.test(q.overrides[0]![1].trim())) return false;
  } else if (q.overrides.length) return false;
  return r.shapes.some((shape) => [...shape].sort().join("\n") === q.keys);
}

// A background request (site.backgroundRequests): a pinned rule's exact address, its body kind (JSON, form or empty)
// and one of its key sets. It is still blocked; it only says a read-only type or click is not to blame for it.
// [find-in-messages lane]
// No header may name an action, an operation or a mutation (review F2: x-li-rsc-action, x-operation-name), and the body
// must be flat (flatBody).
export function backgroundRequest(rules: BackgroundRule[], allowedOrigins: Set<string>, info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null, mainFrame = false): boolean {
  if (Object.keys(headers).some((h) => ACTION_HEADER.test(h))) return false;
  const req = pinnedRequest(allowedOrigins, info, headers, postData, mainFrame);
  if (!req || !["json", "form", "empty"].includes(req.sig.bodyKind) || !flatBody(postData, req.sig.bodyKind)) return false;
  return rules.some((r) => r.body === req.sig.bodyKind && pinnedFits(r, req));
}

// A body the key-set signature reads exactly (review F3): a JSON object whose keys are plain names and whose values are
// scalars or arrays of scalars (no nesting, no key written like "messageUrns[]" beside the real array), or a form whose
// keys are plain names, each once. Live's background bodies are all this flat.
const FLAT_KEY = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
function flatBody(postData: string | null, kind: RenderSignature["bodyKind"]): boolean {
  if (kind === "empty") return !postData;
  if (!postData) return false;
  const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
  if (kind === "form") {
    const keys = [...new URLSearchParams(postData).keys()];
    return keys.length > 0 && keys.every((k) => FLAT_KEY.test(k)) && new Set(keys).size === keys.length;
  }
  let body: unknown;
  try { body = JSON.parse(postData); } catch { return false; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  return Object.entries(body as Record<string, unknown>).every(([k, v]) => FLAT_KEY.test(k) && (scalar(v) || (Array.isArray(v) && v.every(scalar))));
}

// Everything of a housekeeping rule but the body and headers: the method, the site's own origin, the path and the
// exact query. A blocked request like that keeps its body's shape for the evidence, to pin a body no live run has
// recorded. [round 6, review F3]
export function nearHousekeeping(rules: HousekeepingRule[], allowedOrigins: Set<string>, info: NetworkRequestInfo): boolean {
  let u: URL;
  try { u = new URL(info.url); } catch { return false; }
  if (!allowedOrigins.has(u.origin)) return false;
  const method = info.method.toUpperCase();
  const queryKeys = [...u.searchParams.keys()];
  return rules.some((r) => {
    if (r.method !== method || !r.path.test(u.pathname)) return false;
    const want = Object.keys(r.query);
    if (want.length === 0) return u.search === "";
    return queryKeys.length === want.length && new Set(queryKeys).size === want.length && want.every((k) => u.searchParams.has(k) && r.query[k]!.test(u.searchParams.get(k)!));
  });
}

// A body's shape for the evidence: its kind and key paths, each key that is not a plain code identifier (a name, a
// URN, text) replaced by <key>, so no value, person or message text is ever written. [review F3]
const PLAIN_KEY = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
export function bodyShape(postData: string | null): { bodyKind: RenderSignature["bodyKind"]; keys: string[] } {
  const sig = renderSignature({}, postData);
  const redact = (path: string) => path === "{}" || path === "(value)" ? path
    : path.split(".").map((seg) => { const [, name = "", arr = ""] = seg.match(/^(.*?)((?:\[\])*)$/) ?? []; return `${PLAIN_KEY.test(name) ? name : "<key>"}${arr}`; }).join(".");
  return { bodyKind: sig.bodyKind, keys: [...new Set(sig.keys.map(redact))].sort() };
}

// Everything a run configures on the tab's one gate (any-site lane: one gate per tab, reconfigured for each run,
// so a run's sites leave the allowed set when the next run, or the release at a run's end, configures it). The
// same fields the constructor always took, plus the job's site targets and the host policy.
export interface GateConfig {
  refuseReadUrl?: (url: string) => boolean; // immutable research authority for agent documents and self-account data
  refuseEmbeddedReadUrl?: (url: string) => boolean; // pure identity boundary; never posts questions

  gate?: NetworkEffectGate; sensors?: RegExp[]; hooks?: GateHooks; allowedOrigins?: string[]; ownsContext?: boolean;
  readAllowlist?: RegExp[]; renderPosts?: RegExp[]; sendFamilies?: RegExp[]; typingIndicator?: TypingRule[]; permitOnly?: RegExp[];
  afterSendHousekeeping?: HousekeepingRule[]; assetOrigins?: string[]; staticHosts?: RegExp[]; telemetryPaths?: RegExp[];
  backgroundRequests?: BackgroundRule[];
  // Site targets of the running job: page loads may go anywhere on their registrable domain, and strict mode covers it.
  sites?: SiteScope[];
  // Hosts no request may reach. The cell passes OpenClaw's classifier for every job; without one, a job with site
  // targets blocks every IP literal and local name not on allowedOrigins, and other jobs block none. [condition 2]
  blockedHost?: BlockedHost;
  // A site's host name resolves only to public addresses (the cell passes a check with OpenClaw's pinned lookup).
  // Checked before each page load on a site and cached for a minute; absent: not checked (tests, fixtures).
  resolvesPublic?: (hostname: string) => Promise<boolean>;
  // Where the claimed request's host name may connect when the gate sends it itself (send-once.ts): the cell passes
  // OpenClaw's pinned lookup (only the public addresses it checked); absent: Node's own lookup (tests, fixtures).
  pinnedLookup?: (hostname: string) => Promise<LookupFunction>;
  // One shape line per request it decides, in the run's folder (shapes.ts; egress-learn lane). Never changes a decision.
  shapes?: ShapeSink;
  // proxy-fallback lane: a tab of a rented-address context. Any second Fetch client (this gate's document guard) keeps
  // Playwright from answering the proxy's own password question (net::ERR_INVALID_AUTH_CREDENTIALS, proven in
  // rented.test.ts), so the guard answers it: the proxy's question with these, a site's own login question never (a
  // rented tab signs in nowhere). Kept from the tab's first configuration only, in memory, never logged.
  proxyAuth?: { username: string; password: string };
}

// The gate installed on each tab, by page: every run reconfigures it instead of stacking another. [any-site lane]
const TAB_GATES = new WeakMap<Page, GateController>();
// browser-jobs lane (parity gap 7): several job tabs in the one context, each with its own gate. A job tab is never a
// window of another job's tab (closed as its popup, or routed by its gate), and a tab being opened as a job tab now is
// waited for before a gate decides who owns a new page (the context's "page" event comes before newPage resolves).
const JOB_TABS = new WeakSet<Page>();
const OPENING = new WeakMap<BrowserContext, Set<Promise<unknown>>>();
const CONTEXT_GATES = new WeakMap<BrowserContext, GateController[]>();

const SW_GUARDED = new WeakSet<object>();
const DOCUMENT_REQUESTS = { urlPattern: "*", resourceType: "Document", requestStage: "Request" } as const;
// Lane recheck item 4: run in each dedicated worker of a gated tab before its own script: no WebSocket there.
// ...and no worker of its own (a nested worker could otherwise open a socket before its own hold took effect under load;
// Jev nested A_block_nested 0.98). The recursive hold stays as a second layer.
export const WORKER_PRELUDE = `(() => { const off = (name) => function () { throw new DOMException(name + " is off in workers on this tab", "SecurityError"); };
  for (const name of ["WebSocket", "Worker", "SharedWorker"]) { try { Object.defineProperty(self, name, { value: off(name), writable: false, configurable: false }); } catch (e) {} } })()`;

export class GateController {
  private readonly requestSigner = optionalRequestSigner();
  // The tab's gate: installed once, then reconfigured for each run. (Jev one_per_tab 0.57, confidence low: my call.)
  static async forPage(page: Page, config: GateConfig): Promise<GateController> {
    const existing = TAB_GATES.get(page);
    if (existing) { existing.configure(config); return existing; }
    const gate = new GateController(config);
    TAB_GATES.set(page, gate);
    await gate.install(page);
    return gate;
  }

  // pane-direct: the tab's gate if one was ever installed (none before the first run: nothing is gated then).
  static existing(page: Page): GateController | undefined { return TAB_GATES.get(page); }

  // browser-jobs: a new tab of ours for one job (the session's own tab, or one more job's). Every gate in the context
  // leaves it alone: it gets its own gate when its run opens its tools.
  static async openJobTab(context: BrowserContext): Promise<Page> {
    const opening = context.newPage();
    let set = OPENING.get(context);
    if (!set) { set = new Set(); OPENING.set(context, set); }
    set.add(opening);
    try {
      const page = await opening;
      JOB_TABS.add(page);
      return page;
    } finally { set.delete(opening); }
  }
  static isJobTab(page: Page): boolean { return JOB_TABS.has(page); }
  // Job tabs being opened in this context now have settled (opened or failed).
  private static async jobTabsSettled(context: BrowserContext): Promise<void> {
    const set = OPENING.get(context);
    if (set?.size) await Promise.allSettled([...set]);
  }

  // ops-hardening (reconnect): the tab is being replaced (closed, or its renderer crashed). Its gate stops watching the
  // context, so the new tab is not taken for a window of the old one (closed as a popup) or routed by the old gate.
  static async dispose(page: Page): Promise<void> {
    const gate = TAB_GATES.get(page);
    if (!gate) return;
    TAB_GATES.delete(page);
    for (const undo of gate.disposers.splice(0)) await Promise.resolve().then(undo).catch(() => {});
  }

  // browser-jobs: the gate that takes a page or request of no job tab's (a window whose opener is not known, a new
  // window's first request, the customer's own new tab): the first gate in the context with a window of its own
  // pending, else the oldest gate that owns the context. Exactly one, so such a request is never let through unrouted.
  private ownerUnknown(context: BrowserContext): boolean {
    const gates = CONTEXT_GATES.get(context) ?? [];
    return gates.length > 1 && gates.filter((g) => g.pendingPopups.size > 0).length !== 1;
  }
  private orphanOwner(context: BrowserContext): boolean {
    const gates = CONTEXT_GATES.get(context) ?? [];
    const owner = gates.find((g) => g.pendingPopups.size > 0) ?? gates.find((g) => g.ownsContext);
    return owner === this || (owner === undefined && (this.ownsContext || this.pendingPopups.size > 0));
  }
  private readonly disposers: Array<() => unknown> = [];

  gate: NetworkEffectGate;
  private claim: ClaimScope | null = null;
  private claimRevoked = false;
  private readonly claimCancellation = new AbortController();

  // Cancellation permanently fences this tab, including work suspended before transport.
  revokeClaim(): void {
    this.claimRevoked = true;
    this.epoch += 1;
    this.claimCancellation.abort();
  }

  private async continueRoute(route: Route): Promise<boolean> {
    if (this.claimRevoked) { await route.abort("blockedbyclient").catch(() => {}); return false; }
    await route.continue().catch(() => {});
    return true;
  }
  private claimAllowed = 0;
  private claimSent: GatedRequest | undefined;       // the claimed request that left (at most one)
  // ...its own Playwright request and record: only that request's answer stamps it, and its failure marks the record
  // even after the claim ended (reset when the next claim begins). [review F2]
  private claimSentReq: Request | undefined;
  private claimSentRec: GatedRequest | undefined;
  private opBlocked: GatedRequest[] = [];
  private claimed: GatedRequest[] = [];
  readonly blockedLog: GatedRequest[] = [];
  private sensors: RegExp[] = [];
  readonly sensorLog: GatedRequest[] = [];
  private hooks: GateHooks = {};
  private inflight = 0;
  private lastActivity = Date.now();

  private allowedOrigins = new Set<string>();
  private assetOrigins = new Set<string>();
  private staticHosts: RegExp[] = [];
  private telemetryPaths: RegExp[] = [];
  private ownsContext = false;
  private customer = false;
  private refuseReadUrl?: (url: string) => boolean;
  private refuseEmbeddedReadUrl?: (url: string) => boolean;
  private page?: Page;
  private readonly owned = new Set<Page>();
  readonly popupsClosed: string[] = [];
  private readAllowlist: RegExp[] = [];
  private renderPosts: RegExp[] = [];
  private sendFamilies: RegExp[] = [];
  private typingRules: TypingRule[] = [];
  private housekeeping: HousekeepingRule[] = [];
  private background: BackgroundRule[] = [];
  private opTool?: string;          // the tool whose op window is open (beginOp), for the shape log [find-in-messages lane]
  private opSeq = 0;                // which op window that is (counted by beginOp), for the shape log [open-conversation r2]
  private permitOnly: RegExp[] = [];
  private sites: SiteScope[] = [];
  private blockedHost: BlockedHost = failClosedHosts;
  private resolvesPublic?: (hostname: string) => Promise<boolean>;
  private pinnedLookup?: (hostname: string) => Promise<LookupFunction>;
  private readonly publicCache = new Map<string, { ok: boolean; at: number }>();
  private typing = false;           // type() is running: the typing indicator does not refuse it [live test 3]
  private typed?: { text: string; origin: string; until: number }; // live-gaps L4: a one-line search text (withoutTyped)
  private permit?: string;          // one page load the tools allowed after checking its target [round 3]
  // The verifier's exact load (beginExactLoad): its URL, whether its one main-frame request was seen, its
  // document request ids, and whether a cache or a service worker answered. [review f1, f4]
  private exact?: { href: string; used: boolean; cached: boolean; documents: Set<string> };
  readonly renderLog: RenderedPost[] = [];           // rendering POSTs that left outside a claim (reports only)
  readonly newOperations: string[] = [];             // persisted reads not on the read list (reports only)

  constructor(opts: GateConfig = {}) {
    this.gate = opts.gate ?? httpEffectGate;
    if (opts.proxyAuth) this.proxyAuth = { ...opts.proxyAuth };
    this.configure(opts);
  }
  private readonly proxyAuth?: { username: string; password: string };

  // A run's configuration replaces the last one whole: nothing of an earlier run's sites or rules stays. Never
  // during a claim (a run reconfigures only when it opens its tools, or releases them at its end).
  configure(opts: GateConfig): void {
    if (this.claimRevoked) return;
    if (this.claim) throw new Error("the gate cannot be reconfigured during a claim");
    this.gate = opts.gate ?? httpEffectGate;
    this.refuseReadUrl = opts.refuseReadUrl;
    this.refuseEmbeddedReadUrl = opts.refuseEmbeddedReadUrl;
    this.sensors = opts.sensors ?? [];
    this.hooks = opts.hooks ?? {};
    this.allowedOrigins = new Set((opts.allowedOrigins ?? []).map((o) => new URL(o).origin));
    this.assetOrigins = new Set((opts.assetOrigins ?? []).map((o) => new URL(o).origin));
    this.staticHosts = opts.staticHosts ?? [];
    this.telemetryPaths = opts.telemetryPaths ?? [];
    this.ownsContext = opts.ownsContext ?? false;
    this.readAllowlist = opts.readAllowlist ?? [];
    this.renderPosts = opts.renderPosts ?? [];
    this.sendFamilies = opts.sendFamilies ?? [];
    this.typingRules = opts.typingIndicator ?? [];
    this.housekeeping = opts.afterSendHousekeeping ?? [];
    this.background = opts.backgroundRequests ?? [];
    this.permitOnly = opts.permitOnly ?? [];
    this.sites = [...(opts.sites ?? [])];
    // The cell always passes a host policy; without one, a site job fails closed and other jobs keep the old rules
    // (the LinkedIn fixtures load from several loopback origins).
    this.blockedHost = opts.blockedHost ?? (this.sites.length ? failClosedHosts : () => false);
    this.resolvesPublic = opts.resolvesPublic;
    this.pinnedLookup = opts.pinnedLookup;
    this.shapes = opts.shapes;
    this.publicCache.clear();
    this.permit = undefined;
    // Everything a run observed belongs to that run (review f12): logs, dedupe lists, the op window. The epoch lets a
    // page-load check that waited on DNS see that the configuration it was checked against is gone (review f6).
    this.epoch += 1;
    this.blockedLog.length = 0;
    this.sensorLog.length = 0;
    this.renderLog.length = 0;
    this.newOperations.length = 0;
    this.popupsClosed.length = 0;
    this.signInHostsRefused.length = 0;
    this.opBlocked = [];
    this.opTool = undefined;
    this.typing = false;
    this.typed = undefined;
  }
  private epoch = 0;
  private shapes?: ShapeSink;

  // The phase a request is decided in, for its shape line: outside a claim, during it, or after the one claimed
  // request's own 2xx answer (the same test the claim's after-send marks use).
  private phase(): ShapePhase {
    if (!this.claim) return "outside";
    const s = this.claimAllowed === 1 && !this.claimSent?.failed ? this.claimSent?.status ?? 0 : 0;
    return s >= 200 && s < 300 ? "after_2xx" : "during";
  }

  // The request's shape line (egress-learn lane). Written after the decision is made and before it is carried out; a
  // failure here never changes it. It names the tool that was running: an outward action during a claim, else the tool
  // whose op window is open (find-in-messages lane: the request a search box made was unknown).
  // send-once (Codex review F1, F2): every request that left with a method that can carry a change (not GET, HEAD or
  // OPTIONS: a read that names an action never leaves, outside a claim or in it), every WebSocket frame passed on, sensors
  // and the customer's own traffic too, at any time. The tools compare it across a claim and its after-read: "not sent"
  // needs it unchanged. A count only, never what left.
  private effectfulLeft = 0;
  leftCount(): number { return this.effectfulLeft; }
  private noteLeft(method: string): void {
    if (!["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) this.effectfulLeft += 1;
  }

  private see(rec: GatedRequest, headers: Record<string, string>, postData: string | null, decision: GateSight["decision"], why?: string): void {
    if (decision === "left") {
      this.noteLeft(rec.method);
      // Lane recheck (review F3): a request that can carry a change, or a sensor, left in the after-read window.
      if (this.afterReadScope && (why === "sensor" || why === "customer" || !["GET", "HEAD", "OPTIONS"].includes(rec.method.toUpperCase()))) this.watched(rec, true);
    }
    if (!this.shapes) return;
    const tool = this.claim ? "outwardAction" : this.opTool;
    const op = !this.claim && this.opTool ? { op: this.opSeq } : {};
    try { this.shapes.see({ rec, headers, postData, decision, phase: this.phase(), ...(why ? { why } : {}), ...(tool ? { tool } : {}), ...op }); } catch { /* never the gate's concern */ }
  }

  // The job's site targets as the gate holds them now (tests read it).
  siteScopes(): SiteScope[] { return [...this.sites]; }

  // A host no request may reach: blocked by the host policy unless it is an explicitly allowed origin (the
  // fixtures' loopback origins) or a fixture site's exact origin. [integrator condition 2]
  private privateHost(url: string): boolean {
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    if (!/^(?:https?|wss?):$/.test(u.protocol)) return false;
    const origin = u.protocol === "ws:" ? `http://${u.host}` : u.protocol === "wss:" ? `https://${u.host}` : u.origin;
    if (this.allowedOrigins.has(origin) || this.sites.some((s) => s.fixture && s.origin === origin)) return false;
    return this.blockedHost(u.hostname);
  }

  // On a site target's registrable domain (any scheme or port: strict mode covers the whole site). [condition 4]
  private strictHost(url: string): boolean {
    if (!this.sites.length) return false;
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    return this.sites.some((s) => s.fixture ? u.host === s.domain : underDomain(u.hostname, s.domain));
  }

  // A page may load on a site target: https on its domain (a fixture: its exact origin).
  private siteLoad(url: string): boolean { return this.sites.some((s) => onSite(url, s)); }

  // Every address a host name resolves to is public (cached for a minute). Explicitly allowed origins and fixture
  // sites are not looked up; an IP literal was already classified by privateHost. [condition 2]
  private async publicSite(url: string): Promise<boolean> {
    if (!this.resolvesPublic) return true;
    let host: string;
    let origin: string;
    try { const u = new URL(url); host = u.hostname; origin = u.origin; } catch { return false; }
    // The cell's own configured origins are not looked up; a site target's are, every time (its pasted origin too).
    if ((!this.sites.length && this.allowedOrigins.has(origin)) || isIP(host.replace(/^\[(.*)\]$/, "$1"))) return true;
    const hit = this.publicCache.get(host);
    if (hit && Date.now() - hit.at < 60_000) return hit.ok;
    const ok = await this.resolvesPublic(host).catch(() => false);
    this.publicCache.set(host, { ok, at: Date.now() });
    return ok;
  }

  // The window in which a blocked typing indicator is marked (GatedRequest.typing): type() only.
  // live-gaps L4: `searchText`, the one line typed into a box that is not a message composer. While the type runs and
  // TYPED_GRACE_MS after (a debounced search), a GET to the page's own origin whose only action words are that text's is
  // the box's own read (typedRead). A composer's text is never excused. (Codex review L4-1: a bounded window.)
  beginTyping(searchText?: string): void {
    this.typing = true;
    let origin = "";
    try { origin = new URL(this.page?.url() ?? "").origin; } catch { /* no page */ }
    this.typed = searchText?.trim() && origin ? { text: searchText, origin, until: Infinity } : undefined;
  }
  endTyping(): void { this.typing = false; if (this.typed) this.typed.until = Date.now() + TYPED_GRACE_MS; }

  // One main-frame GET page load of exactly this URL passes once, even if its path holds an action word
  // (the target's invite page, /preload/custom-invite/?vanityName=<slug>). The tools grant it only after
  // checking the page's person is the job's target, for one navigate; every other such load stays
  // blocked. Undefined withdraws it. (Jev one_shot_permit 0.85)
  permitPageLoad(url: string | undefined): void {
    try { this.permit = url ? new URL(url).href : undefined; } catch { this.permit = undefined; }
  }

  private permitted(req: Request, info: NetworkRequestInfo): boolean {
    if (!this.permit || this.claim || info.method.toUpperCase() !== "GET" || !GateController.mainFrameLoad(req)) return false;
    let href: string;
    try { href = new URL(info.url).href; } catch { return false; }
    if (href !== this.permit) return false;
    this.permit = undefined;
    return true;
  }

  // While the customer has the screen (a help request), their requests pass: they sign in, solve
  // checks, and so on. Automation is refused meanwhile.
  setCustomerControl(on: boolean): void { this.customer = on; }





  private isSensor(info: NetworkRequestInfo, mainFrameLoad: boolean): boolean {
    if (mainFrameLoad || !['GET', 'POST'].includes(info.method.toUpperCase())) return false;
    return this.sensors.some((r) => r.test(info.url));
  }

  private static mainFrameLoad(req: Request): boolean {
    if (!req.isNavigationRequest()) return false;
    try { return req.frame().parentFrame() === null; } catch { return true; }
  }

  // Outside a claim (round 5, decision 7): why this request may not leave, or undefined when it is the page's
  // own traffic. A GraphQL mutation or subscription; a request to one of the site's pinned send families that
  // is not a GET or HEAD (the invitation and message sends); a page load (a document) that is not a GET or is
  // a permit-only page; or a request that names an action (namesAnAction: path, query, method-override and
  // action-like headers, body keys and strings). Everything else leaves, on any host. (The CDP document guard
  // keeps page loads on the allowed origins.) Families and permit-only pages match the raw or the canonical
  // path (percent-decoded, slashes collapsed: review f2). Beta safety: an image leaves only on the allowed
  // origins, the asset origins and the site's plain static hosts (staticImageHost), never on any other host.
  private actionOutside(info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null): BlockReason | undefined {
    const method = info.method.toUpperCase();
    if (info.graphqlOperation === "mutation" || info.graphqlOperation === "subscription") return "graphql_mutation";
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && matchesUrl(this.sendFamilies, info.url)) return "send_family";
    if (info.resourceType === "document") {
      if (method !== "GET") return "page_load";
      let path = "";
      try { path = new URL(info.url).pathname; } catch { return "page_load"; }
      if (this.permitOnly.some((r) => r.test(path) || r.test(canonicalPath(info.url) ?? path))) return "page_load";
    }
    if (namesAnAction(info.url, headers, postData, method) && !this.listedRead(info, headers, postData) && !(postData === null && staticFileRequest(info, headers)) && !this.typedRead(info, headers, postData) && !opensReplyForm(info.url, headers, postData, method, info.resourceType)) return "names_action";
    // consent-gate lane: a request that grants access (namesAGrant), whatever else it is.
    if (namesAGrant(info.url, headers, postData, method)) return "names_action";
    if (info.resourceType === "image" && !this.staticImageHost(info.url)) return "off_site_image";
    return undefined;
  }

  // live-gaps L4: a GET (no body, not a page load) that names an action only by the words just typed into a search box.
  private typedRead(info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null): boolean {
    const typed = this.typed;
    if (!typed || Date.now() > typed.until || info.method.toUpperCase() !== "GET" || postData || info.resourceType === "document") return false;
    try { if (new URL(info.url).origin !== typed.origin) return false; } catch { return false; }
    const rest = withoutTyped(info.url, typed.text);
    return !!rest && !namesAnAction(rest, headers, null, "GET");
  }

  // The page's own read of a URL its site lists (open-conversation r7, live run_b3383bb6efcf466d: opening a thread reads
  // voyagerMessagingDashComposeViewContexts, a listed persisted query whose query named an action): a persisted GraphQL
  // read (queryId=<name>.<hash>, a name with no action word) on an allowed origin and the read allowlist, a GET, not a page
  // load, with no body and no repeated query key (the list may match one queryId while the server acts on the other:
  // review R7-02). Only its queryId and variables values are excused (the read's own name and arguments); its path, every
  // other query key and value, a method override and an action-like header still count, so a broad listed prefix
  // (/feed/?do=delete) passes nothing (review R7-01). (Jev listed_scope B 0.9; GET only 0.31: my call; R7-01 fix 0.81.)
  private listedRead(info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null): boolean {
    if (info.method.toUpperCase() !== "GET" || info.resourceType === "document" || postData || !this.listed(info.url)) return false;
    const op = persistedOperationName(info.url);
    if (!op || namesAction(op)) return false;
    let u: URL;
    try { u = new URL(info.url); } catch { return false; }
    const keys = [...u.searchParams.keys()].map((k) => decoded(k).toLowerCase());
    if (new Set(keys).size !== keys.length) return false;
    const rest = new URLSearchParams([...u.searchParams].filter(([k]) => !["queryid", "variables"].includes(decoded(k).toLowerCase())));
    return !namesAnAction(`${u.origin}${u.pathname}?${rest}`, headers, null, "GET");
  }

  // An image's host outside a claim: the site's own origins (any, when none are set), its asset origins, or one
  // of its plain static hosts (an anchored pattern on the origin). [beta safety]
  private staticImageHost(url: string): boolean {
    if (this.originAllowed(url) || this.strictHost(url)) return true;       // a site target's own domain too [any-site lane]
    let origin: string;
    try { origin = new URL(url).origin; } catch { return false; }
    return this.assetOrigins.has(origin) || this.staticHosts.some((r) => r.test(origin));
  }


  private isRenderPost(info: NetworkRequestInfo): boolean {
    if (info.method.toUpperCase() !== "POST") return false;
    try { const u = new URL(info.url); return this.allowedOrigins.has(u.origin) && this.renderPosts.some((r) => r.test(u.pathname)); } catch { return false; }
  }

  private listed(url: string): boolean {
    try { const u = new URL(url); return this.allowedOrigins.has(u.origin) && this.readAllowlist.some((a) => a.test(`${u.pathname}${u.search}`)); } catch { return false; }
  }

  private originAllowed(url: string): boolean {
    if (this.allowedOrigins.size === 0) return true;
    try { return this.allowedOrigins.has(new URL(url).origin); } catch { return false; }
  }

  // Windows are ours only through an explicit opener, never through timing [r2 review f4]: Chrome
  // names the opener when it creates a window (Target.targetCreated, before the window's first request,
  // which arrives with no page), and Playwright names it once the page exists. In a context that is all
  // ours (a cell), every window is ours. (Jev target_opener 0.68, confidence 0.52: my call.)
  private readonly ourTargets = new Set<string>();       // our tab and the windows it (or they) opened
  private readonly pendingPopups = new Set<string>();    // windows of ours whose page does not exist yet
  private readonly openerOf = new WeakMap<Page, boolean>();

  private async ownsPage(p: Page): Promise<boolean> {
    if (p === this.page || this.owned.has(p)) return true;
    // browser-jobs: another job's tab, or a window of it, is never ours, also in a context that is all ours.
    await GateController.jobTabsSettled(p.context());
    if (JOB_TABS.has(p) || (TAB_GATES.has(p) && TAB_GATES.get(p) !== this)) return false;
    const known = this.openerOf.get(p);
    if (known !== undefined) return known;
    const o = await p.opener().catch(() => null);
    // A window of another gate's tab (or of one of its windows) is that gate's; any other page in a context that is all
    // ours (no opener, or an opener no gate holds) is the orphan owner's.
    const theirs = o !== null && ((JOB_TABS.has(o) && o !== this.page)
      || (CONTEXT_GATES.get(p.context()) ?? []).some((g) => g !== this && (g.page === o || g.owned.has(o))));
    const ours = o !== null && (o === this.page || this.owned.has(o)) ? true : !theirs && this.ownsContext && this.orphanOwner(p.context());
    this.openerOf.set(p, ours);
    return ours;
  }

  private async watchTargets(page: Page): Promise<void> {
    const browser = page.context().browser();
    if (!browser || !this.cdp) return;
    const self = await this.cdp.send("Target.getTargetInfo").catch(() => null) as { targetInfo: { targetId: string } } | null;
    if (!self) return;
    this.ourTargets.add(self.targetInfo.targetId);
    const bcdp = await browser.newBrowserCDPSession();
    this.disposers.push(() => bcdp.detach());
    bcdp.on("Target.targetCreated", (e: { targetInfo: { targetId: string; type: string; openerId?: string } }) => {
      const t = e.targetInfo;
      if (t.type === "page" && t.openerId && this.ourTargets.has(t.openerId)) { this.ourTargets.add(t.targetId); this.pendingPopups.add(t.targetId); }
    });
    bcdp.on("Target.targetDestroyed", (e: { targetId: string }) => { this.pendingPopups.delete(e.targetId); });
    await bcdp.send("Target.setDiscoverTargets", { discover: true });
  }

  // A blocked request: in the run's log, in the claim's attempt or the open op window, and in the shape log. Its shape
  // line is written here, so no path that blocks can leave a tool's request unnamed (open-conversation round 4: a socket
  // refused for its host was in the click's op window with no line).
  private record(rec: GatedRequest, headers: Record<string, string> = {}, postData: string | null = null, why?: string): void {
    this.blockedLog.push(rec);
    if (this.claim) { rec.attemptId = this.claim.attemptId; rec.unrelated = true; this.claimed.push(rec); }
    else this.opBlocked.push(rec);
    this.watched(rec, false);
    this.see(rec, headers, postData, "blocked", why);
  }

  // ---- lane recheck: the after-read window and the read-only recheck ----------------------------------------------
  // Codex hotfix review F3: from the claim's end until its outcome is recorded, what the gate blocks, and what leaves with
  // a method that can carry a change (or as a sensor), joins the attempt's evidence. A request of the claimed kind's
  // family is a late retry: the outcome cannot be done or not done on the click's evidence alone.
  private afterReadScope: { attemptId: string; families: RegExp[]; seen: GatedRequest[] } | null = null;
  // The read-only recheck: only reads leave (a GET, HEAD or OPTIONS that names no action, and a rendering POST the strict
  // renderAfterSend check passes; Jev render_posts vetted_render 0.98); every other request and every socket frame is
  // blocked and kept here. The customer's control does not apply while it runs.
  private recheckScope: { families: RegExp[]; seen: GatedRequest[] } | null = null;
  beginAfterRead(attemptId: string, families: RegExp[]): void { this.afterReadScope = { attemptId, families: [...families], seen: [] }; }
  endAfterRead(): GatedRequest[] { const s = this.afterReadScope?.seen ?? []; this.afterReadScope = null; return s; }
  // ...what it saw so far, while it goes on watching (Codex review F7: the watch lasts through the broker's record).
  takeAfterRead(): GatedRequest[] { const a = this.afterReadScope; if (!a) return []; const s = a.seen; a.seen = []; return s; }
  // Codex review F3: during a recheck no redirect is followed (Playwright routes only a request's first hop): every
  // answer is paused at the response, and a 3xx is failed and kept (gate's document guard session, all resource types).
  async beginRecheck(families: RegExp[]): Promise<void> {
    this.recheckScope = { families: [...families], seen: [] };
    await this.cdp?.send("Fetch.enable", { patterns: [DOCUMENT_REQUESTS, { urlPattern: "*", requestStage: "Request" }, { urlPattern: "*", requestStage: "Response" }], ...this.authHandling() }).catch(() => {});
  }
  recheckSeen(): GatedRequest[] { return [...(this.recheckScope?.seen ?? [])]; }
  async endRecheck(): Promise<GatedRequest[]> {
    const s = this.recheckScope?.seen ?? [];
    this.recheckScope = null;
    await this.cdp?.send("Fetch.enable", { patterns: this.guardPatterns(), ...this.authHandling() }).catch(() => {});
    return s;
  }
  get rechecking(): boolean { return this.recheckScope !== null; }
  private authHandling(): { handleAuthRequests?: true } { return this.proxyAuth ? { handleAuthRequests: true } : {}; }
  // proxy-fallback (Codex review 1): a rented tab's guard sees every request, not only page loads, so one a page sends
  // while it unloads (keepalive, sendBeacon: no Playwright route sees it) is decided here too: only GET, HEAD and OPTIONS.
  private guardPatterns(): { urlPattern: string; resourceType?: "Document" | "XHR" | "Fetch"; requestStage: "Request" }[] {
    return this.proxyAuth || this.requestSigner ? [DOCUMENT_REQUESTS, { urlPattern: "*", requestStage: "Request" }]
      : [DOCUMENT_REQUESTS, { urlPattern: "*", resourceType: "XHR", requestStage: "Request" }, { urlPattern: "*", resourceType: "Fetch", requestStage: "Request" }];
  }
  private sendFamily(families: RegExp[], rec: GatedRequest): boolean {
    return !["GET", "HEAD", "OPTIONS"].includes(rec.method.toUpperCase()) && families.some((f) => f.test(rec.url) || (!!rec.redirectTo && f.test(rec.redirectTo)));
  }
  private watched(rec: GatedRequest, left: boolean): void {
    const a = this.afterReadScope;
    if (a && !this.claim) {
      const copy: GatedRequest = { ...rec, attemptId: a.attemptId, afterRead: true, ...(left ? { leftAfter: true } : {}) };
      if (this.sendFamily(a.families, rec)) copy.lateSend = true;
      a.seen.push(copy);
    }
    const r = this.recheckScope;
    if (r && !left) {
      rec.recheck = true;
      if (this.sendFamily(r.families, rec)) rec.lateSend = true;
      r.seen.push(rec);
    }
  }
  // Review F3: a sensor that leaves during a claim joins the attempt's evidence, marked (it left; it is not the send).
  private claimSensor(sensor: GatedRequest): void {
    if (this.claim) this.claimed.push({ ...sensor, attemptId: this.claim.attemptId, sensor: true });
  }
  // During a recheck: may this request leave? Only a read.
  private recheckRead(info: NetworkRequestInfo, headers: Record<string, string>, postData: string | null): boolean {
    if (effectfulOverride(headers)) return false;
    const method = info.method.toUpperCase();
    // Codex review F2: a GET passes only as a page load (the document guard vets those) or a proven read (the claim's
    // classifier: read_only); one the classifier calls unknown (an opaque persisted operation) is blocked.
    if (["GET", "HEAD", "OPTIONS"].includes(method)) {
      return !postData && !this.actionOutside(info, headers, postData)
        && (info.resourceType === "document" || requestEffect(this.gate, info, headers, this.permitOnly) === "read_only");
    }
    return !!renderAfterSend(this.renderPosts, this.allowedOrigins, info, headers, postData);
  }
  // ...the route's decision for it: true when the request was handled (left or blocked) here.
  private async recheckRoute(route: Route, req: Request, info: NetworkRequestInfo): Promise<boolean> {
    if (!this.recheckScope) return false;
    const headers = req.headers();
    const postData = req.postData();
    const rec: GatedRequest = { ...info, effect: "unknown", at: new Date().toISOString() };
    if (GateController.mainFrameLoad(req)) rec.mainFrame = true;
    // The one page load the tools allowed after checking its person (a compose page of the job's target), by GET only.
    const permit = info.method.toUpperCase() === "GET" && !effectfulOverride(headers) && this.permitted(req, info);
    if (permit || this.recheckRead(info, headers, postData)) {
      this.see({ ...rec, effect: "read_only" }, headers, postData, "left", "recheck_read");
      await this.continueRoute(route);
      return true;
    }
    rec.blockedFor = "recheck";
    if (this.isRenderPost(info)) { rec.rendering = "names_action"; rec.renderSignature = renderSignature(headers, postData); }
    this.record(rec, headers, postData);
    await route.abort("blockedbyclient").catch(() => {});
    return true;
  }

  async install(page: Page): Promise<void> {
    this.page = page;
    const context = page.context();
    await page.route("**/*", (route) => this.onRoute(route));
    await this.installDocumentGuard(page);
    await this.installWorkerGuard(page);
    await this.watchTargets(page);
    const gates = CONTEXT_GATES.get(context) ?? [];
    CONTEXT_GATES.set(context, [...gates, this]);
    this.disposers.push(() => CONTEXT_GATES.set(context, (CONTEXT_GATES.get(context) ?? []).filter((g) => g !== this)));
    const contextRoute = (route: Route) => this.onContextRoute(route, context);
    await context.route("**/*", contextRoute);
    this.disposers.push(() => context.unroute("**/*", contextRoute));
    const newPage = (p: Page) => this.onNewPage(p);
    context.on("page", newPage);
    this.disposers.push(() => context.off("page", newPage));
    await page.routeWebSocket(/.*/, (ws) => { void this.onWebSocket(ws); });
    // browser-jobs: a tab that closed lets go of the context (no closed tab's gate is the owner of other pages).
    page.once("close", () => { if (TAB_GATES.get(page) === this) void GateController.dispose(page); });
    page.on("request", () => { this.inflight++; this.lastActivity = Date.now(); });
    const done = () => { this.inflight = Math.max(0, this.inflight - 1); this.lastActivity = Date.now(); };
    page.on("requestfinished", done);
    page.on("requestfailed", done);
    // The claimed request is stamped only by its own answer, and marked failed when it fails after that answer
    // began (a 2xx whose body never arrived). Other claimed records (reads) by URL and method, never the claimed
    // one. [review F2]
    page.on("requestfailed", (req) => {
      if (!this.claimSentRec || req !== this.claimSentReq) return;
      this.claimSentRec.failed = true;
      // ...and its shape line, so a replay knows the send was not ok after all (egress-learn review F8).
      this.see(this.claimSentRec, {}, null, "left", "claimed_failed");
    });
    page.on("response", (res) => {
      const req = res.request();
      const hit = this.claimSentReq && req === this.claimSentReq
        ? (this.claimSent === this.claimSentRec && this.claimSent?.status === undefined ? this.claimSent : undefined)
        : this.claimed.find((c) => c !== this.claimSentRec && c.url === res.url() && c.method === req.method() && c.status === undefined);
      if (hit) {
        hit.status = res.status();
        if (hit.effect !== "read_only") this.hooks.onClaimedResponse?.(hit);
      }
    });
  }

  private info(req: Request): NetworkRequestInfo {
    const method = req.method();
    const url = req.url();
    const info: NetworkRequestInfo = { method, url, resourceType: req.resourceType() };
    const op = graphqlOperationOf(method, url, req.postData());
    if (op !== undefined) info.graphqlOperation = op;
    return info;
  }

  // Lane recheck item 4 (Codex hotfix review note 7, proven by gate-holes.test.ts): a WebSocket a dedicated worker opens
  // is not routed by Playwright, so its frames reached the site unseen, during a claim too. Each worker of this tab is
  // held at its start (CDP auto-attach), gets no WebSocket, and only then runs: a worker opens no socket at all. Its
  // fetch and XHR still pass the tab's routes. A worker that could not be prepared is still released (never left hung).
  private async installWorkerGuard(page: Page): Promise<void> {
    let cdp: CDPSession;
    try { cdp = await page.context().newCDPSession(page); } catch { return; }
    let id = 0;
    type Answer = { result?: { exceptionDetails?: unknown }; error?: unknown };
    type Send = (method: string, params?: Record<string, unknown>) => Promise<Answer>;
    // Each attached target's own sender (non-flat: a nested worker's commands go through its parent's session); each
    // command's answer comes back wrapped as its target's message (unwrap), or not within 2 s.
    const senders = new Map<string, Send>();
    const pending = new Map<number, (a: Answer) => void>();
    const via = (parent: Send | null, sessionId: string): Send => (method, params = {}) => {
      const mine = ++id;
      const answer = new Promise<Answer>((resolve) => {
        pending.set(mine, resolve);
        setTimeout(() => { if (pending.delete(mine)) resolve({ error: "no answer" }); }, 2000).unref?.();
      });
      const message = JSON.stringify({ id: mine, method, params });
      void (parent ? parent("Target.sendMessageToTarget", { sessionId, message }) : cdp.send("Target.sendMessageToTarget", { sessionId, message })).catch(() => {});
      return answer;
    };
    // A worker is held at its start: it gets the guard for its own workers too (Codex review F4: nested workers), then no
    // WebSocket (the prelude is tried until it ran: a worker just held may not take it at once), then it runs. Any other
    // target held at its start is only released.
    const attached = (parent: Send | null, e: { sessionId: string; targetInfo: { type: string } }) => {
      const send = via(parent, e.sessionId);
      senders.set(e.sessionId, send);
      void (async () => {
        if (e.targetInfo.type === "worker") {
          await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
          for (let i = 0; i < 40; i++) {
            const a = await send("Runtime.evaluate", { expression: WORKER_PRELUDE });
            if (!a.error && !a.result?.exceptionDetails) break;
            await new Promise((r) => setTimeout(r, 25));
          }
        }
        await send("Runtime.runIfWaitingForDebugger");
      })();
    };
    cdp.on("Target.attachedToTarget", (e: { sessionId: string; targetInfo: { type: string } }) => attached(null, e));
    // A nested worker's attach comes wrapped in its parent's messages (once per level).
    const unwrap = (sessionId: string, raw: string) => {
      let m: { id?: number; result?: Answer["result"]; error?: unknown; method?: string; params?: { sessionId?: string; message?: string; targetInfo?: { type: string } } };
      try { m = JSON.parse(raw); } catch { return; }
      if (typeof m.id === "number") { const done = pending.get(m.id); pending.delete(m.id); done?.({ result: m.result, error: m.error }); return; }
      const parent = senders.get(sessionId);
      if (!parent || !m.params) return;
      if (m.method === "Target.attachedToTarget" && m.params.sessionId && m.params.targetInfo) attached(parent, { sessionId: m.params.sessionId, targetInfo: m.params.targetInfo });
      else if (m.method === "Target.receivedMessageFromTarget" && m.params.sessionId && typeof m.params.message === "string") unwrap(m.params.sessionId, m.params.message);
      else if (m.method === "Target.detachedFromTarget" && m.params.sessionId) senders.delete(m.params.sessionId);
    };
    cdp.on("Target.receivedMessageFromTarget", (e: { sessionId: string; message: string }) => unwrap(e.sessionId, e.message));
    cdp.on("Target.detachedFromTarget", (e: { sessionId: string }) => { senders.delete(e.sessionId); });
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: false }).catch(() => {});
    // Never awaited: a closed or crashed tab's session may never answer a detach (the replacement tab must not wait on it).
    this.disposers.push(() => { void cdp.detach().catch(() => {}); });
    if (this.ownsContext) await this.installServiceWorkerGuard(page);
  }

  // ...and a service worker's WebSocket, which no route sees either (proven the same way). Service workers belong to the
  // browser, not the tab, so this runs only when the whole browser is ours (the cell): every service worker, running or
  // new, gets no WebSocket. One guard per browser.
  private async installServiceWorkerGuard(page: Page): Promise<void> {
    const browser = page.context().browser();
    if (!browser || SW_GUARDED.has(browser)) return;
    let cdp: CDPSession;
    try { cdp = await browser.newBrowserCDPSession(); } catch { return; }
    SW_GUARDED.add(browser);
    const workers = new Set(["service_worker", "shared_worker"]);
    let id = 0;
    const send = (sessionId: string, method: string, params: Record<string, unknown> = {}) =>
      cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: ++id, method, params }) }).catch(() => {});
    const attach = async (t: { targetId: string; type: string }) => {
      if (!workers.has(t.type)) return;
      const r = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: false }).catch(() => null) as { sessionId?: string } | null;
      if (!r?.sessionId) return;
      await send(r.sessionId, "Runtime.evaluate", { expression: WORKER_PRELUDE });
      await send(r.sessionId, "Runtime.runIfWaitingForDebugger");
    };
    cdp.on("Target.targetCreated", (e: { targetInfo: { targetId: string; type: string } }) => { void attach(e.targetInfo); });
    await cdp.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
    // The service workers already running are prepared before the gate is in place.
    const { targetInfos = [] } = await cdp.send("Target.getTargets").catch(() => ({ targetInfos: [] })) as { targetInfos?: { targetId: string; type: string }[] };
    await Promise.all(targetInfos.map(attach));
  }

  // Page loads (main frame and frames) through CDP, which also sees every redirect hop: a document
  // on another origin never loads, whether typed, clicked or redirected to. [review f3]
  private cdp?: CDPSession;
  private async installDocumentGuard(page: Page): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    this.cdp = cdp;
    const tree = await cdp.send("Page.getFrameTree").catch(() => null) as { frameTree: { frame: { id: string } } } | null;
    const mainFrameId = tree?.frameTree.frame.id;
    cdp.on("Fetch.requestPaused", (e: { requestId: string; frameId?: string; request: { url: string; urlFragment?: string; method: string; headers?: Record<string, string> }; resourceType?: string; responseStatusCode?: number; responseHeaders?: { name: string; value: string }[] }) => {
      if (this.claimRevoked) { void cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {}); return; }
      // Lane recheck (Codex review F3): an answer paused at the response stage (only while a recheck runs): a redirect is
      // never followed; everything else goes on as it came.
      if (e.responseStatusCode !== undefined) {
        const status = e.responseStatusCode;
        if (this.recheckScope && status >= 300 && status < 400) {
          const to = e.responseHeaders?.find((h) => h.name.toLowerCase() === "location")?.value ?? "";
          this.record({ method: e.request.method, url: e.request.url, resourceType: (e.resourceType ?? "other").toLowerCase(), effect: "unknown", at: new Date().toISOString(), blockedFor: "recheck",
            ...(to ? { redirectTo: to.slice(0, 300) } : {}) });
          cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
          return;
        }
        cdp.send("Fetch.continueResponse", { requestId: e.requestId }).catch(() => cdp.send(this.claimRevoked ? "Fetch.failRequest" : "Fetch.continueRequest", { requestId: e.requestId, ...(this.claimRevoked ? { errorReason: "BlockedByClient" } : {}) }).catch(() => {}));
        return;
      }
      // Reuse the gate's interception: CDP sees each redirect hop. Headers affect this hop only.
      // No policy decision, retry, request body or tenant identity is added by signing.
      const continueRequest = () => {
        if (this.claimRevoked) { void cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {}); return; }
        const headers = !this.customer && this.requestSigner
          ? Object.entries(this.requestSigner.headers(e.request.url, e.request.headers ?? {})).map(([name, value]) => ({ name, value }))
          : undefined;
        return cdp.send("Fetch.continueRequest", { requestId: e.requestId, ...(headers ? { headers } : {}) }).catch(() => {});
      };
      // Lane recheck (Codex review F5, proven): a request a page sends while it unloads (pagehide, keepalive) never reaches
      // Playwright's routes, but this session sees it. During a recheck every request that is not a page load is also
      // decided here by the same rule (only reads); a request the routes see too is decided twice, the same way.
      // proxy-fallback (Codex review 1): a rented tab only reads, whatever sends it: a page load or a request alike.
      if (this.proxyAuth && !["GET", "HEAD", "OPTIONS"].includes(e.request.method.toUpperCase())) {
        this.record({ method: e.request.method, url: e.request.url, resourceType: (e.resourceType ?? "other").toLowerCase(), effect: "unknown", at: new Date().toISOString(), blockedFor: "rented" });
        cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        return;
      }
      // CDP separates the fragment from the URL. Keep the full read target for
      // account/profile navigation, including redirects, page scripts and frames.
      const documentUrl = e.request.url + (e.request.urlFragment ?? "");
      if ((e.resourceType ?? "Document") !== "Document") {
        // A source cannot bypass account-data authority by fetching it into the
        // current document. Ordinary assets and evidence requests keep their policy.
        if (!this.customer && ["GET", "HEAD"].includes(e.request.method.toUpperCase()) && ["XHR", "Fetch"].includes(e.resourceType ?? "") && accountAreaUrl(documentUrl) && this.refuseReadUrl?.(documentUrl)) {
          this.record({ method: e.request.method, url: documentUrl, resourceType: (e.resourceType ?? "other").toLowerCase(), effect: "unknown", at: new Date().toISOString(), blockedFor: "read_scope" });
          cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
          return;
        }
        if (!this.recheckScope) { continueRequest(); return; }
        const r = e.request as { url: string; method: string; headers?: Record<string, string>; postData?: string };
        const info: NetworkRequestInfo = { method: r.method, url: r.url, resourceType: (e.resourceType ?? "other").toLowerCase() };
        const op = graphqlOperationOf(r.method, r.url, r.postData ?? null);
        if (op !== undefined) info.graphqlOperation = op;
        const headers = Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
        if (this.recheckRead(info, headers, r.postData ?? null)) { continueRequest(); return; }
        this.record({ ...info, effect: "unknown", at: new Date().toISOString(), blockedFor: "recheck" }, headers, r.postData ?? null);
        cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        return;
      }
      const main = !mainFrameId || e.frameId === undefined || e.frameId === mainFrameId;
      // Background documents never create questions. Identity-bearing frames still need exact read
      // permission: an origin-wide page permission must not expose another person's private profile.
      // Older callers without a pure frame policy fail closed for identity routes, without invoking
      // their potentially question-producing main policy. All existing egress checks still follow.
      const refuseDocument = main ? this.refuseReadUrl
        : this.refuseEmbeddedReadUrl ?? (this.refuseReadUrl ? accountPageUrl : undefined);
      if (!this.customer && refuseDocument?.(documentUrl)) {
        this.record({ method: e.request.method, url: documentUrl, resourceType: "document", effect: "unknown", at: new Date().toISOString(), blockedFor: "read_scope", ...(main ? { mainFrame: true } : {}) });
        cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        return;
      }
      // The verifier's exact load: only its first main-frame request, a GET of exactly that URL, leaves; every
      // later main-frame document (a redirect hop, a script's move) is aborted and recorded. [review f4]
      // Sign-in slice 1: never a document on a sign-in host, in any mode.
      if (isSignInHost(e.request.url)) {
        this.signInRefused({ method: e.request.method, url: e.request.url, resourceType: "document", effect: "unknown", at: new Date().toISOString(), ...(main ? { mainFrame: true } : {}) });
        cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        return;
      }
      // Lane recheck: during the read-only recheck a document loads only by GET (a form's POST never leaves).
      if (this.recheckScope && e.request.method.toUpperCase() !== "GET") {
        this.record({ method: e.request.method, url: e.request.url, resourceType: "document", effect: "unknown", at: new Date().toISOString(), blockedFor: "recheck", ...(main ? { mainFrame: true } : {}) });
        cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        return;
      }
      const customer = this.customer && !this.recheckScope;
      const exact = this.exact;
      if (exact && main && !customer) {
        let href = "";
        try { href = new URL(e.request.url).href; } catch { /* not a URL */ }
        const first = !exact.used && e.request.method.toUpperCase() === "GET" && href === exact.href;
        exact.used = true;
        const doc: GatedRequest = { method: e.request.method, url: e.request.url, resourceType: "document", effect: first ? "read_only" : "unknown", at: new Date().toISOString(), mainFrame: true };
        if (first) { this.see(doc, {}, null, "left", "exact_load"); continueRequest(); return; }
        this.record(doc, {}, null, "exact_load");
        cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        return;
      }
      const sensorFrame = !!mainFrameId && e.frameId !== undefined && e.frameId !== mainFrameId && this.isSensor({ method: e.request.method, url: e.request.url, resourceType: "document" }, false);
      // A loopback, private or local host never loads, not even for the customer. [integrator condition 2]
      if (this.privateHost(e.request.url)) {
        const doc: GatedRequest = { method: e.request.method, url: e.request.url, resourceType: "document", effect: "unknown", at: new Date().toISOString(), blockedFor: "private_address", ...(main ? { mainFrame: true } : {}) };
        this.record(doc);
        cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        return;
      }
      // A site job's pages (its pasted origin too) take the DNS check below, never this fast path. [review f5, f6]
      if (customer || (!this.sites.length && this.originAllowed(e.request.url)) || sensorFrame) {
        // The customer's own page loads get a shape line too (names only; lane recheck).
        this.see({ method: e.request.method, url: e.request.url, resourceType: "document", effect: customer ? "unknown" : "read_only", at: new Date().toISOString(), ...(main ? { mainFrame: true } : {}) }, {}, null, "left", customer ? "customer" : sensorFrame ? "sensor" : "page_load");
        continueRequest();
        return;
      }
      // A page on a site target's domain loads when its name resolves only to public addresses. [any-site lane]
      if (this.siteLoad(e.request.url)) {
        const url = e.request.url;
        const epoch = this.epoch;
        void this.publicSite(url).then((ok) => {
          // Still the same run's configuration, and still its site: otherwise the load was for a site that left. [review f6]
          const doc: GatedRequest = { method: e.request.method, url, resourceType: "document", effect: "unknown", at: new Date().toISOString(), ...(main ? { mainFrame: true } : {}) };
          if (ok && this.epoch === epoch && this.siteLoad(url)) { this.see({ ...doc, effect: "read_only" }, {}, null, "left", "page_load"); continueRequest(); return; }
          doc.blockedFor = "private_address";
          this.record(doc);
          cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        });
        return;
      }
      const rec: GatedRequest = { method: e.request.method, url: e.request.url, resourceType: "document", effect: "unknown", at: new Date().toISOString() };
      if (main) rec.mainFrame = true;   // an unknown frame counts as the page
      this.record(rec, {}, null, "page_load");
      cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {});
    });
    // During the exact load: a document answered by the HTTP cache, the prefetch cache or a service worker. [review f1]
    cdp.on("Network.requestWillBeSent", (e: { requestId: string; type?: string }) => {
      if (this.exact && e.type === "Document") this.exact.documents.add(e.requestId);
    });
    cdp.on("Network.requestServedFromCache", (e: { requestId: string }) => {
      if (this.exact?.documents.has(e.requestId)) this.exact.cached = true;
    });
    cdp.on("Network.responseReceived", (e: { requestId: string; type?: string; response: { fromDiskCache?: boolean; fromPrefetchCache?: boolean; fromServiceWorker?: boolean } }) => {
      if (!this.exact || (e.type !== "Document" && !this.exact.documents.has(e.requestId))) return;
      if (e.response.fromDiskCache || e.response.fromPrefetchCache || e.response.fromServiceWorker) this.exact.cached = true;
    });
    const auth = this.proxyAuth;
    if (auth) {
      cdp.on("Fetch.authRequired", (e: { requestId: string; authChallenge?: { source?: string } }) => {
        const answer: { response: "ProvideCredentials" | "CancelAuth"; username?: string; password?: string } = e.authChallenge?.source === "Proxy"
          ? { response: "ProvideCredentials", username: auth.username, password: auth.password } : { response: "CancelAuth" };
        cdp.send("Fetch.continueWithAuth", { requestId: e.requestId, authChallengeResponse: answer }).catch(() => {});
      });
    }
    await cdp.send("Fetch.enable", { patterns: this.guardPatterns(), ...this.authHandling() });
  }

  // One page load for the verifier, after a claim [review f1, f4]: the HTTP cache is disabled and service
  // workers bypassed on the guard's session until endExactLoad; only the first main-frame GET of exactly
  // this URL leaves (redirect hops and any later main-frame document are aborted). False when the cache
  // and service workers could not be turned off: then nothing is loaded.
  async beginExactLoad(url: string): Promise<boolean> {
    const cdp = this.cdp;
    if (!cdp) return false;
    let href: string;
    try { href = new URL(url).href; } catch { return false; }
    this.exact = { href, used: false, cached: false, documents: new Set() };
    try {
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await cdp.send("Network.setBypassServiceWorker", { bypass: true });
      return true;
    } catch {
      await this.endExactLoad();
      return false;
    }
  }

  // Ends the exact load and restores the guard session's cache and service-worker settings. cached: the
  // page's document came from a cache or a service worker (the load does not count).
  async endExactLoad(): Promise<{ cached: boolean; used: boolean }> {
    const exact = this.exact;
    this.exact = undefined;
    const cdp = this.cdp;
    if (cdp) {
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
      await cdp.send("Network.setBypassServiceWorker", { bypass: false }).catch(() => {});
      await cdp.send("Network.disable").catch(() => {});
    }
    return { cached: exact?.cached ?? false, used: exact?.used ?? false };
  }

  // Requests of other pages in the context. Ours: popups our page opened (their first request has no
  // frame yet). Not ours: the founder's own tabs, which are passed on untouched.
  private async onContextRoute(route: Route, _context: BrowserContext): Promise<void> {
    const req = route.request();
    let page: Page | null = null;
    try { page = req.frame().page(); } catch { page = null; }
    // A request with no page is a new window's first one: ours only while a window of ours is pending.
    const ours = page ? await this.ownsPage(page) : this.orphanOwner(_context);
    if (!ours) { await route.fallback().catch(() => {}); return; }
    // browser-jobs (Codex BJ-02): a request with no page whose window no single job's tab opened (several gates in the
    // context and not exactly one with a window pending, as a service worker's) is refused and recorded in no run's
    // evidence: it is no job's, and another job's claim must never carry it.
    if (!page && this.ownerUnknown(_context)) { await route.abort("blockedbyclient").catch(() => {}); return; }
    if (page && page !== this.page) this.owned.add(page);
    if (isSignInHost(req.url())) { await this.refuseSignInHost(route); return; }
    if (GateController.nonWebRequest(req)) { await this.refuseNonWeb(route); return; }
    if (this.privateHost(req.url()) || !(await this.publicSite(req.url()))) {
      const rec: GatedRequest = { ...this.info(req), effect: "unknown", at: new Date().toISOString(), blockedFor: "private_address" };
      this.record(rec, req.headers(), req.postData());
      await route.abort("blockedbyclient").catch(() => {});
      return;
    }
    const info = this.info(req);
    // Lane recheck: the read-only recheck decides first, the customer's control included.
    if (await this.recheckRoute(route, req, info)) return;
    // The customer's own requests pass; each gets its shape line (names only), so what left can be proven later
    // (lane recheck: the Deniz send left while the customer held the pane, and the log had nothing).
    if (this.customer) { this.see({ ...info, effect: "unknown", at: new Date().toISOString() }, req.headers(), req.postData(), "left", "customer"); await this.continueRoute(route); return; }
    if (await this.afterUploadBlocked(route, info)) return;
    // An effectful method override is checked before every pass-through (review r1).
    const overridden = effectfulOverride(req.headers());
    if (page && !overridden && this.isSensor(info, GateController.mainFrameLoad(req))) {
      const sensor: GatedRequest = { ...info, effect: "unknown", at: new Date().toISOString() };
      this.sensorLog.push(sensor);
      this.claimSensor(sensor);
      this.see(sensor, req.headers(), req.postData(), "left", "sensor");
      await this.continueRoute(route);
      return;
    }
    const effect = requestEffect(this.gate, info, req.headers(), this.permitOnly);
    const offSite = req.isNavigationRequest() && !this.originAllowed(info.url) && !this.siteLoad(info.url);
    if (effect === "read_only" && !offSite && page) {
      this.see({ ...info, effect, at: new Date().toISOString() }, req.headers(), req.postData(), "left", "popup_read");
      await this.continueRoute(route);
      return;
    }
    // A new window's first request, or anything off-site or effectful from a window of ours: blocked.
    const popup: GatedRequest = { ...info, effect: effect === "read_only" ? "unknown" : effect, at: new Date().toISOString() };
    // One of the site's pinned background requests sent with no page of ours (a service worker's heartbeat; live
    // 2026-10-06): still blocked, and, as from the page, not blamed on the running tool. [open-conversation r6]
    // (Jev 0.46: my call.)
    if (!this.claim && backgroundRequest(this.background, this.allowedOrigins, info, req.headers(), req.postData())) popup.background = true;
    this.record(popup, req.headers(), req.postData(), "popup");
    await route.abort("blockedbyclient").catch(() => {});
  }

  private onNewPage(p: Page): void {
    if (p === this.page) return;
    // A window our page (or a window of ours) opened is ours: gated, then closed. Never by timing.
    this.ownsPage(p).then(async (ours) => {
      if (!ours) return;
      this.owned.add(p);
      // pane-direct: while the customer uses the tab, what a page opens in a new tab opens in the tab that opened it
      // instead. The browser keeps one tab of ours, so no tab is left for a run to find later.
      if (this.customer) { await this.openInOpener(p); return; }
      this.popupsClosed.push(p.url());
      p.close().catch(() => {});
    }).catch(() => {});
  }

  private async openInOpener(p: Page): Promise<void> {
    const web = (url: string) => /^https?:\/\//i.test(url);
    let url = p.url();
    if (!web(url)) url = await p.waitForURL((u) => u.protocol === "https:" || u.protocol === "http:", { timeout: 3000 }).then(() => p.url(), () => "");
    const opener = await p.opener().catch(() => null);
    this.popupsClosed.push(url || p.url());
    await p.close().catch(() => {});
    // Still the customer's, and an address of the web: the tab that opened it goes there (a page's own new tab with
    // no web address, or one opened when a run took the browser meanwhile, only closes).
    if (web(url) && this.customer) { const there = opener ?? this.page; if (there) await there.goto(url).catch(() => {}); }
  }

  // No effect since round 5 (rendering POSTs no longer wait for a page load); scripts/canary.ts still calls them.
  beginInteraction(): void { /* nothing */ }
  endInteraction(): void { /* nothing */ }

  // Sign-in slice 1: a request to a sign-in host is aborted and recorded, in every mode. It is not an action of the
  // page's site, so it never makes a claim's outcome unknown.
  private async refuseSignInHost(route: Route): Promise<void> {
    const req = route.request();
    this.signInRefused({ ...this.info(req), effect: "unknown", at: new Date().toISOString() }, req.headers(), req.postData());
    await route.abort("blockedbyclient").catch(() => {});
  }

  // ...kept in signInHostsRefused only, never in a tool's op window or a claim, and given its shape line while a run has
  // the browser (the customer's own traffic has none), so the shape log misses no request it blocked (round 4 review f2).
  private signInRefused(rec: GatedRequest, headers: Record<string, string> = {}, postData: string | null = null): void {
    this.signInHostsRefused.push(rec.url);
    if (!this.customer) this.see(rec, headers, postData, "blocked", "sign_in_host");
  }

  readonly signInHostsRefused: string[] = [];

  // Open-conversation round 5 (live 2026-10-06: every conversation click was refused for the page's own fetches of
  // extensions that are not installed): a request, not a page load, to a non-web scheme is aborted and kept in the run's
  // log with its shape line. It is not a request to any site, so no tool answers for it (never in an op window; Jev
  // outside_lists 0.95) and it never makes a claim's outcome unknown: during a claim it stays in the attempt's evidence,
  // marked quiet, as live 1 attempt 5's probes were.
  private async refuseNonWeb(route: Route): Promise<void> {
    const req = route.request();
    const rec: GatedRequest = { ...this.info(req), effect: "unknown", at: new Date().toISOString(), blockedFor: "non_web_scheme" };
    this.blockedLog.push(rec);
    if (this.claim) { rec.attemptId = this.claim.attemptId; rec.unrelated = true; rec.quiet = true; this.claimed.push(rec); }
    if (!this.customer) this.see(rec, req.headers(), req.postData(), "blocked");
    await route.abort("blockedbyclient").catch(() => {});
  }
  private static nonWebRequest(req: Request): boolean { return req.resourceType() !== "document" && nonWebScheme(req.url()); }

  // Lane post-once: the claimed request leaves once. Chromium would resend it by itself on a new connection when the
  // site keeps it and drops a reused connection with no answer (send-once.ts); so the gate sends it on a socket of its
  // own and gives the page the site's answer. No answer (a drop, a reset, a timeout) aborts it: the page sees a network
  // error, the record is failed, and the outcome stays unknown; it is never sent again. A body Playwright cannot give
  // byte for byte (a file the page streams from disk; web.upload's file is built in the page and arrives whole) is not
  // sent at all: through Chromium it could be sent twice (Codex review 2, 3).
  // `left` runs once the request has left (the crash tests' "during_click").
  private async sendClaimed(route: Route, req: Request, left: () => void): Promise<void> {
    if (this.claimRevoked) { await route.abort("blockedbyclient").catch(() => {}); return; }
    const body = req.postDataBuffer();
    const headers = req.headers();
    if (bodyIncomplete(req.method(), headers, body)) {
      await route.abort("blockedbyclient").catch(() => {});
      return;
    }
    const host = new URL(req.url()).hostname;
    const literal = isIP(host.replace(/^\[(.*)\]$/, "$1")) !== 0;
    // Node never looks a host name up by itself: Chromium may map names elsewhere (a test world's
    // --host-resolver-rules), and only the cell's pinned lookup is checked. With neither, Chromium sends it, as before.
    if (!literal && !this.pinnedLookup) {
      if (await this.continueRoute(route)) left();
      return;
    }
    try {
      const lookup = !literal && this.pinnedLookup ? await this.pinnedLookup(host) : undefined;
      if (this.claimRevoked) { await route.abort("blockedbyclient").catch(() => {}); return; }
      const cookie = this.page ? cookieHeader(await this.page.context().cookies(req.url()), req.url(), this.page.url()) : "";
      if (this.claimRevoked) { await route.abort("blockedbyclient").catch(() => {}); return; }
      const answer = await sendOnce({ url: req.url(), method: req.method(), headers: this.requestSigner?.headers(req.url(), headers) ?? headers, body }, { ...(cookie ? { cookie } : {}), ...(lookup ? { lookup } : {}), written: left, signal: this.claimCancellation.signal });
      // A status, then a body that stopped: the page gets the status and no body (it cannot read one, as it could not
      // through Chromium), and the claimed request is failed, as the requestfailed handler marks it.
      if (answer.cut && this.claimSentRec && this.claimSentReq === req) {
        this.claimSentRec.failed = true;
        this.see(this.claimSentRec, {}, null, "left", "claimed_failed");
      }
      await route.fulfill({ status: answer.status, headers: answer.headers, body: answer.body }).catch(() => {});
    } catch {
      await route.abort("connectionreset").catch(() => {});
    }
  }

  private async onRoute(route: Route): Promise<void> {
    if (this.claimRevoked) { await route.abort("blockedbyclient").catch(() => {}); return; }
    const req = route.request();
    const info = this.info(req);
    if (isSignInHost(req.url())) { await this.refuseSignInHost(route); return; }
    if (GateController.nonWebRequest(req)) { await this.refuseNonWeb(route); return; }
    // A loopback, private or local host (by its literal, or by what its name resolves to): never, not even while the
    // customer has the screen. [integrator condition 2]
    if (this.privateHost(info.url) || !(await this.publicSite(info.url))) {
      const rec: GatedRequest = { ...info, effect: "unknown", at: new Date().toISOString(), blockedFor: "private_address" };
      if (GateController.mainFrameLoad(req)) rec.mainFrame = true;
      this.record(rec, req.headers(), req.postData());
      await route.abort("blockedbyclient").catch(() => {});
      return;
    }
    if (await this.recheckRoute(route, req, info)) return;
    if (this.customer) { this.see({ ...info, effect: "unknown", at: new Date().toISOString() }, req.headers(), req.postData(), "left", "customer"); await this.continueRoute(route); return; }
    const headers = req.headers();
    const postData = req.postData();
    // An effectful method-override or X-RestLi-Method header is checked before every pass-through: a sensor and
    // the one-shot permit never pass with one (the claim's own rules decide during a claim, where only the one
    // bound request of the kind may leave). [review r1]
    const overridden = effectfulOverride(headers);
    // files-2 slice 5 (review F1): once a file may be in a box, before any pass-through (a sensor, a permit, a read the
    // claim lets leave): only the site the file was put on.
    if (await this.afterUploadBlocked(route, info)) return;
    if (!overridden && this.isSensor(info, GateController.mainFrameLoad(req))) {
      const sensor: GatedRequest = { ...info, effect: "unknown", at: new Date().toISOString() };
      this.sensorLog.push(sensor);
      this.claimSensor(sensor);
      this.see(sensor, headers, postData, "left", "sensor");
      await this.continueRoute(route);
      return;
    }
    if (!overridden && this.permitted(req, info)) {
      this.see({ ...info, effect: "read_only", at: new Date().toISOString(), mainFrame: true }, headers, postData, "left", "permit");
      await this.continueRoute(route);
      return;
    }
    const effect = requestEffect(this.gate, info, headers, this.permitOnly);
    const rec: GatedRequest = { ...info, effect, at: new Date().toISOString(), headerNames: Object.keys(headers) };
    if (GateController.mainFrameLoad(req)) rec.mainFrame = true;
    const operation = persistedOperationName(info.url);
    if (operation) rec.operation = operation;
    if (this.claim) {
      // Only the claimed action's own request may leave, once. Everything else that could change
      // something is aborted and makes the attempt "unknown". [review f2] Rendering POSTs too.
      const claim = this.claim;
      rec.attemptId = claim.attemptId;
      this.claimed.push(rec);
      const method = info.method.toUpperCase();
      // A site claim: only a bodyless GET, HEAD or OPTIONS is a read here; a POST (a GraphQL "query" too) goes through
      // the site's family and the 4-request cap like any other request. (review f2) [any-site lane]
      const readHere = effect === "read_only" && (!claim.readsPass || (["GET", "HEAD", "OPTIONS"].includes(method) && !postData));
      if (readHere) { this.see(rec, headers, postData, "left", "read"); await this.continueRoute(route); return; }
      if (effect === "read_only") rec.effect = "unknown";              // counted like any request that may act
      // web.other on a site target: a read that names no action leaves, as it could outside the claim. [any-site lane]
      if (claim.readsPass && claimQuiet([], info, headers, postData, !!rec.mainFrame)) {
        rec.effect = "read_only";
        rec.readDuringClaim = true;
        this.see(rec, headers, postData, "left");
        await this.continueRoute(route);
        return;
      }
      const learn = claim.learn;
      const candidate = !!learn && method === "POST" && this.allowedOrigins.size > 0 && this.originAllowed(info.url);
      let messageTo = claim.message ? messageBound(claim.message, postData) : undefined;
      // Into a proven conversation: only live's exact request (review F5), and only while the proof still holds
      // at the send, after every conversation read already answered is read (review F3).
      if (messageTo?.ok && messageTo.conversation) {
        const shape = provenSendShape(method, info.url, headers, (u) => this.originAllowed(u));
        if (shape) messageTo = { ok: false, why: shape };
        else if (claim.message?.recheck) {
          const why = await claim.message.recheck().catch(() => "the conversation proof could not be rechecked");
          if (why) messageTo = { ok: false, why };
          else if (this.claim !== claim) messageTo = { ok: false, why: "the claim ended while the proof was rechecked" };
        }
      }
      const bound = claim.inviteeUrns ? inviteeBound(claim.inviteeUrns, info.url, postData) : messageTo?.ok;
      const familyHit = learn
        ? candidate && learnMatches(learn, info.url, postData)
        : claim.families.some((f) => f.test(info.url)) && method !== "GET";
      const inFamily = familyHit && bound !== false;
      // The claimed kind's request, refused as not bound to the target: keep the rule that refused it, so a live
      // failure names it (in memory and the evidence's reason; never the body). [live test 3]
      if (familyHit && bound === false) rec.unbound = messageTo?.why ?? "the invitee is not the target";
      if (!this.claimRevoked && inFamily && this.claim === claim && this.claimAllowed < claim.max) {
        this.claimAllowed += 1;
        if (messageTo?.to) rec.boundTo = messageTo.to;
        if (messageTo?.conversation) rec.conversationUrn = messageTo.conversation;
        this.claimSent = rec;
        this.claimSentReq = req;
        this.claimSentRec = rec;
        this.see(rec, headers, postData, "left", "claimed");
        await this.sendClaimed(route, req, () => this.hooks.onClaimedMutation?.(rec));
        return;
      }
      // Every other request is blocked and counts, except a GET or HEAD that names no action (claimQuiet: probes,
      // another host's image), a request on a named telemetry path (beta safety) and a re-render after the send (below).
      rec.unrelated = true;
      if (claimQuiet(this.sendFamilies, info, headers, postData, !!rec.mainFrame)) rec.quiet = true;
      // A request on a named telemetry path never left and is never a step of the send: not ambiguity. [beta safety]
      else if (telemetryRequest(this.telemetryPaths, this.sendFamilies, this.allowedOrigins, info, !!rec.mainFrame, headers, postData)) rec.telemetry = true;
      // After the one claimed request came back 2xx, a rendering POST that names no action is the page
      // re-rendering: still blocked, marked, and the verifier's proof decides. Before that answer, it counts. [live 2]
      const sentStatus = this.claimAllowed === 1 && !this.claimSent?.failed ? this.claimSent?.status ?? 0 : 0;
      if (!rec.quiet && sentStatus >= 200 && sentStatus < 300) {
        const sig = renderAfterSend(this.renderPosts, this.allowedOrigins, info, headers, postData);
        if (sig) { rec.renderAfterSend = true; rec.renderSignature = sig; }
        // A pinned after-send housekeeping request (delivery acknowledgement, realtime unsubscribe, presence
        // read): still blocked, marked, and the verifier's proof decides. Before that answer, it counts. [round 6]
        else if (afterSendHousekeeping(this.housekeeping, this.allowedOrigins, info, headers, postData, !!rec.mainFrame)) rec.afterSend = true;
      }
      // A request like a housekeeping rule but for its body or headers shows its body's shape (plain key names only,
      // never values) in the evidence, to pin a body no live run has recorded yet. [round 6, review F3]
      if (!rec.afterSend && nearHousekeeping(this.housekeeping, this.allowedOrigins, info)) rec.bodyShape = bodyShape(postData);
      if (candidate) rec.learnKeys = renderSignature({}, postData).keys;
      this.blockedLog.push(rec);
      this.see(rec, headers, postData, "blocked");
      await route.abort("blockedbyclient").catch(() => {});
      return;
    }
    // Outside a claim: the page's own traffic leaves; a request that names an action does not. [round 5] On a site
    // target's domain nothing that could change something leaves (strict mode). [any-site lane]
    const why = overridden ? "names_action" : this.actionOutside(info, headers, postData) ?? this.strictOutside(info);
    const render = this.isRenderPost(info);
    if (!why) {
      if (operation && !this.listed(info.url) && !this.newOperations.includes(operation)) {
        this.newOperations.push(operation);                  // every new operation name is logged
        this.hooks.onNewOperation?.(operation);
      }
      if (render) {
        const u = new URL(info.url);
        this.renderLog.push({ method: info.method, host: u.host, path: u.pathname, headerNames: rec.headerNames ?? [], signature: renderSignature(headers, postData), at: rec.at });
      }
      this.see(rec, headers, postData, "left");
      await this.continueRoute(route);
      return;
    }
    rec.blockedFor = why;
    if (rec.effect === "read_only") rec.effect = "unknown";
    // A blocked rendering POST builds the page: navigate is refused (what shows may be out of date). Its shape
    // (key names and identifiers, never other values) goes into the report. [live 1 review f1]
    if (render) { rec.rendering = "names_action"; rec.renderSignature = renderSignature(headers, postData); }
    // The typing indicator while type() runs: still blocked (the recipient must never see "typing"). Any
    // request on its path shows its shape (key names), to pin it. [live test 3]
    if (this.typingRules.some((r) => { try { return r.path.test(new URL(info.url).pathname); } catch { return false; } })) {
      rec.renderSignature ??= renderSignature(headers, postData);
      if (this.typing && typingIndicator(this.typingRules, this.allowedOrigins, info, headers, postData)) rec.typing = true;
    }
    // One of the site's pinned background requests (a heartbeat, an acknowledgement): still blocked; the tools decide
    // whether the running tool is to blame. [find-in-messages lane]
    if (backgroundRequest(this.background, this.allowedOrigins, info, headers, postData, !!rec.mainFrame)) rec.background = true;
    // Any request that could change something, to a site target's domain: the site's own save or autosave (strict
    // mode), whichever rule named it first. type() is not refused by it; a click is. [any-site lane]
    if (why === "strict_site" || (this.sites.length > 0 && !["GET", "HEAD", "OPTIONS"].includes(info.method.toUpperCase()) && why !== "graphql_mutation")) rec.strict = true;
    this.record(rec, headers, postData);
    await route.abort("blockedbyclient").catch(() => {});
  }

  // Strict mode (any-site lane): outside a claim, a request that is not GET, HEAD or OPTIONS to a site target's
  // registrable domain never leaves, whatever it names. (A GraphQL mutation or an effectful override is already
  // refused above, on a GET too.)
  // In a job with a site target, the same holds for every other host too (review f1): a site page's script may not
  // POST or PUT anywhere outside a claim.
  private strictOutside(info: NetworkRequestInfo): BlockReason | undefined {
    // files-2 slice 5 (review F1): once a customer's file is in a page's file box, page scripts can read it; until that
    // document is gone, nothing leaves for any host outside the site the file was put on (a GET either: its URL could
    // carry the bytes). The site itself gets reads only (strict mode below); its form is sent only by a later claim.
    if (this.uploadLatch && !this.uploadLatch.some((re) => re.test(info.url))) return "after_upload";
    if (!this.sites.length) return undefined;
    return ["GET", "HEAD", "OPTIONS"].includes(info.method.toUpperCase()) ? undefined : "strict_site";
  }

  private async onWebSocket(ws: WebSocketRoute): Promise<void> {
    // Review AUTH-008: a sign-in host never gets a socket either, in any mode; closed before any connection.
    if (isSignInHost(ws.url().replace(/^ws(s?):/i, "http$1:"))) {
      this.signInRefused({ method: "WS_CONNECT", url: ws.url(), resourceType: "websocket", effect: "unknown", at: new Date().toISOString() });
      ws.close({ code: 1008, reason: "blocked" }).catch(() => {});
      return;
    }
    // A loopback, private or local host, by its literal or by what its name resolves to: no connection at all.
    // [integrator condition 2, review f5]
    const wsHttp = ws.url().replace(/^ws(s?):/i, "http$1:");
    if (this.privateHost(ws.url()) || !(await this.publicSite(wsHttp))) {
      this.record({ method: "WS_CONNECT", url: ws.url(), resourceType: "websocket", effect: "unknown", at: new Date().toISOString(), blockedFor: "private_address" });
      void ws.close({ code: 1008, reason: "blocked" }).catch(() => {});
      return;
    }
    if (this.claimRevoked) { await ws.close({ code: 1008, reason: "blocked" }).catch(() => {}); return; }
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      if (this.claimRevoked) return;
      // Lane recheck: during the read-only recheck no frame leaves, whoever holds the screen.
      if (this.recheckScope) {
        this.record({ method: "WS_SEND", url: ws.url(), resourceType: "websocket", effect: "unknown", at: new Date().toISOString(), blockedFor: "recheck" });
        return;
      }
      if (this.customer) { this.see({ method: "WS_SEND", url: ws.url(), resourceType: "websocket", effect: "unknown", at: new Date().toISOString() }, {}, null, "left", "customer"); server.send(message); return; }
      // Strict mode: in a site job no frame leaves outside a claim, to any host (a frame can carry a change).
      // (Jev block_all 0.88; review f1) [any-site lane]
      if (!this.claim && this.sites.length > 0) {
        this.record({ method: "WS_SEND", url: ws.url(), resourceType: "websocket", effect: "unknown", at: new Date().toISOString(), blockedFor: "strict_site", strict: true });
        return;
      }
      // Outside a claim a frame that names no action leaves, like the page's other traffic [round 5]; during a
      // claim no frame leaves.
      const text = typeof message === "string" ? message : message.toString("utf8");
      if (!this.claim && text.length <= 200_000 && !namesActionText(text, true)) {
        // Codex review F7: a frame that passes is seen like any request that left (its shape line; the after-read evidence).
        this.see({ method: "WS_SEND", url: ws.url(), resourceType: "websocket", effect: "unknown", at: new Date().toISOString() }, {}, null, "left", "frame");
        server.send(message);
        return;
      }
      const rec: GatedRequest = { method: "WS_SEND", url: ws.url(), resourceType: "websocket", effect: "unknown", at: new Date().toISOString() };
      if (!this.claim) rec.blockedFor = "websocket";
      this.record(rec);
    });
    server.onMessage((message) => ws.send(message));
  }


  // A tool's op window: what it blocks is the tool's to answer for. `tool` names it in the shape log.
  beginOp(tool?: string): void { this.opBlocked = []; this.opTool = tool; this.opSeq += 1; }
  closeOp(): void { this.opTool = undefined; }
  pendingBlocked(): number { return this.opBlocked.length; }
  endOp(): GatedRequest[] { const b = this.opBlocked; this.opBlocked = []; this.opTool = undefined; return b; }

  // files-2 slice 5: the latch above, set by the tools after a file is set; cleared when the page's document is replaced.
  private uploadLatch: RegExp[] | null = null;
  latchAfterUpload(families: RegExp[]): void { this.uploadLatch = [...families]; }
  clearUploadLatch(): void { this.uploadLatch = null; }
  get uploadLatched(): boolean { return this.uploadLatch !== null; }
  // Blocks (and records) a request to a host outside the latched site; true when it did.
  private async afterUploadBlocked(route: Route, info: NetworkRequestInfo): Promise<boolean> {
    if (!this.uploadLatch || this.uploadLatch.some((re) => re.test(info.url))) return false;
    const rec: GatedRequest = { ...info, effect: "unknown", at: new Date().toISOString(), blockedFor: "after_upload" };
    // Lane recheck (Codex hotfix review F2): during a claim it joins the attempt's evidence like any other block.
    this.record(rec);
    await route.abort("blockedbyclient").catch(() => {});
    return true;
  }

  beginClaim(scope: ClaimScope): void {
    if (this.claimRevoked) return;
    this.claim = scope; this.claimAllowed = 0; this.claimSent = undefined; this.claimSentReq = undefined; this.claimSentRec = undefined; this.claimed = [];
  }
  endClaim(): GatedRequest[] { this.claim = null; this.claimSent = undefined; const c = this.claimed; this.claimed = []; return c; }
  claimedSoFar(): GatedRequest[] { return [...this.claimed]; }

  // Wait until no request has been in flight for quietMs, or maxMs passes.
  async settle(quietMs = 250, maxMs = 3000): Promise<void> {
    // Quiet is measured from the later of "now" and the last request, so a debounced request
    // (an autosave 100 ms after typing) still lands inside the operation.
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const quietSince = Math.max(start, this.lastActivity);
      if (this.inflight === 0 && Date.now() - quietSince >= quietMs) return;
      await new Promise((r) => setTimeout(r, 40));
    }
  }
}
