import { resolveSavedListSelection, savedListBindings } from '../../packages/agent/src/saved-list-selection.ts';
import { wholeSavedListRequest } from '../../packages/agent/src/request-scope.ts';
import { invitationHintLanguage, postFindInvitationHint } from '../../packages/agent/src/post-find-hint.ts';
import { excludedMention, savedListInvitationRequest } from '../../packages/broker/src/job-authority.ts';
import { blankNumberedRequest, numberedJobId, numberedBindingPath, storedNumberedBinding, saveNumberedBinding, NUMBERED_QUESTION, numberedQuestion } from '../../packages/agent/src/numbered-job.ts';
import {unavailableLookupRow} from '../../packages/agent/src/saved-person-lookup.ts';
import { HAND_TO_APPS, handToAppLinkTo } from '../../packages/agent/src/hand-to-app.ts';
const HAND_ID = /^hand_[a-f0-9]{16}$/;
const MAIL_PROPOSAL_ID = /^chg_[0-9a-f]{24}$/;
import { refersToPagePdf, saveJobPagePdf } from "./save-pdf.mjs";
import {saveSelectedPageRead, selectedPageJobText} from '../../packages/agent/src/selected-page-read.ts';
import { modelJobClass } from "../../packages/agent/src/job-model.ts";
import { deferredBrowser, resolvedBrowser, prepareRecheck } from './deferred-browser.mjs';
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runtimeProbe } from "./runtime-probe.mjs";
import { runtimeWaitsFailure } from "./runtime-waits.mjs";
import { BrokerInputError, RECORD_ID } from "../../packages/broker/src/util.ts";

// The approval card is built from the action (lane approval-card): the same pure hash the broker checks, and
// the same one-line note the runner makes of the model's reason. Both modules are small and dependency-free.
import { actionSha256, PREVIEW_ASK_REASON } from "../../packages/broker/src/action-hash.ts";
import { webWarning } from "../../packages/broker/src/web-risk.ts";
import { checkSiteOrigin, registrableDomain } from "../../packages/browser/src/site-target.ts";
import { namesAnAction } from "../../packages/browser/src/gate.ts";
import { connect as tlsConnect } from "node:tls";
import { accountPageUrl } from "../../packages/browser/src/read-scope.ts";
import { OrdersStore, orderFrom, ordersPath, priceLines } from "./orders.mjs";
import { buysOrPays } from "../../packages/browser/src/web-change.ts";
import { siteKeyOf } from "../../packages/broker/src/site-stop.ts";
import { checkPublicOrigin, recordSiteCheck, SiteOffers } from "./site-connect.mjs";
import { cellAccount } from "./account-connect.mjs";
import { AccountChanges } from "./account-changes.mjs";
import { cellConnectors, ConnectorCalls } from "./connectors.mjs";
import { allowSitesInUse, cookieOfSite, heldSites, signOutOfSite, SiteAllows, SiteHistory, SiteSignIns } from "./access.mjs";
import { SignInWatch } from "./sign-in-watch.mjs";
import { cellOpenTools, cellRunnerDeps } from "./agent-runner.mjs";
import { connectChannel } from "./agent-channel.mjs";
import { serviceHandlers, serviceHello } from "./agent-services.mjs";
import { MirrorTabs, mirrorConnection } from "./mirror-tabs.mjs";
import { RemoteRunner } from "./remote-runner.mjs";
import { helpWatch, readSignIn, sessionCookies, signInShown } from "../../packages/browser/src/sign-in-watch.ts";
import { cellBrainAccess } from "./brain.mjs";
import { cellTables } from "./tables.mjs";
import { kindOf } from "./files.mjs";
import { READER_MAX_BYTES, extractText } from "./extract.mjs";
import { DOWNLOADS_DIR, DownloadWatcher, siteOfUrl } from "./downloads.mjs";
import { paperFor, printHtml } from "./print.mjs";
import { PROFILED_DOMAINS, linkedin } from "../../packages/browser/src/site.ts";
import { agentNote } from "../../packages/agent/src/note.ts";
import { historyWindow } from "../../packages/agent/src/chat-history.ts";
import { runtimeOf } from "./runtime.mjs";
import { flagOn } from "./flags.mjs";
import { AgentStore, FIRST_AGENT, FIRST_CHAT, NO_AGENT_TEXT, OTHER_AGENT_TEXT, agentsPath, indexAgents } from "./agents.mjs";
import { ChatStore, NO_CHAT_TEXT, OTHER_CHAT_TEXT, agentOfEvent, chatOfEvent, chatsPath, convKey } from "./chats.mjs";
import { browserJobsOf, givenBack, limitLine, MAX_BROWSER_JOBS, meter, planView, profilesByPlan, readPlan, readRuns, upgradePlan, usedPercent } from "./plan.mjs";
import { endLine } from "../../packages/agent/src/end-reasons.ts";
import { jobCapUsd, jobShare } from "../../packages/broker/src/job-cap.ts";
import { ChatSummaries, readSummaryCosts } from "./chat-summary.mjs";
import { LearnPass } from "./learn.mjs";
import { MISSION_OUTPUT_TOKENS, MissionWriter } from "./mission.mjs";
import { BACKFILL_EVERY_MS, BACKFILL_QUIET_MS, MAX_PART, TITLE_OUTPUT_TOKENS, TaskTitles } from "./task-title.mjs";
import { STARTERS_OUTPUT_TOKENS, StarterWriter } from "./starters.mjs";
import { LEARN_OUTPUT_TOKENS } from "../../packages/agent/src/learn.ts";
import { SUMMARY_WINDOW } from "../../packages/agent/src/chat-summary.ts";
import { ContactCards, contactTextSha256 } from "./contacts.mjs";
import { OutcomeSignals } from "./outcome-signals.mjs";
import { Rechecker, RECHECK_NOT_SENT } from "./recheck.mjs";
import { Routines } from "./routines.mjs";
import { TestLoginJobs, testLoginBroker } from "./test-login-jobs.mjs";
import { BROWSE_PAUSED_LINE, RentedAddress, browseExitOf } from "./rented-address.mjs";
import { cleanKeep, JobMetrics, PLAN_ID, planForChat, reportOption } from "./job-plans.mjs";
import { ProofIndex, proofOf } from "./proofs.mjs";
import { labelOf, POINT_NOT_THIS_JOB_TEXT, POINT_OTHER_SITE_TEXT, PointStore } from "./points.mjs";
import { NO_SKILL_TEXT, ShowRecorder, ShownSkillStore } from "./show-me.mjs";
import { cellPhoneAdapter, PhoneCalls } from "./phone-calls.mjs";
import { LanguageStore } from "./language.mjs";
import { checkModelKey, modelRoute, OwnModelKey, zdrForced } from "./model-choice.mjs";

function defaultId(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

function readJson(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

function writeJsonDurable(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  const descriptor = openSync(temporary, "r");
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
  renameSync(temporary, path);
}

function createJson(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let descriptor;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(descriptor, `${JSON.stringify(value)}\n`);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  return true;
}















const MESSAGING_SEGMENT = /^(?:messaging|messages?|inbox|chats?|conversations?|threads?|mail|dms?|direct)$/i;
const RISK_KEY_WORDS = new Set(["token", "tokens", "secret", "password", "passwd", "apikey", "key", "auth", "authorization", "signature",
  "credential", "credentials", "session", "otp", "jwt", "bearer", "email", "mail", "phone", "mobile", "tel", "telephone", "ssn", "passport",
  "iban", "swift", "bic", "card", "cardnumber", "tax", "nif", "nie", "dni", "bank", "routing", "cvv", "cvc", "pin", "licence", "license"]);
const RISK_KEY_JOINED = ["nationalid", "idnumber", "idcard", "taxid", "taxnumber", "socialsecurity", "cardnumber", "accountnumber", "routingnumber",
  "sortcode", "apikey", "bankaccount", "homeaddress", "streetaddress"];
const RISK_VALUES = [
  /(?<![A-Za-z0-9])(?:sk[-_][A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)/, // tokens
  /[^\s@/]+@[^\s@/]+\.[^\s@/]+/u, // an email
  /\+\s?\d(?:[\s().-]?\d){6,}/u, // a phone written with its country code
  /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/u, // an IBAN
  /\b\d{3}-\d{2}-\d{4}\b/, // a social security number
];
const luhn = (digits) => { let sum = 0; for (let i = 0; i < digits.length; i++) { let d = Number(digits[digits.length - 1 - i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; };
const riskyValue = (value) => RISK_VALUES.some((re) => re.test(value)) || [...value.matchAll(/\d(?:[ -]?\d){12,18}/g)].some((m) => luhn(m[0].replace(/\D/g, "")));
const riskyKey = (key) => {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const joined = words.join("");
  return words.some((w) => RISK_KEY_WORDS.has(w)) || RISK_KEY_JOINED.some((k) => joined.includes(k));
};
// Decoded until stable (Codex review: a fixed number of rounds let a deeper encoding through); text that does not
// decode, or still changes after ten rounds, is null and refuses the link.
const decodedFully = (text) => {
  let out = text;
  for (let i = 0; i < 10; i++) {
    let next;
    try { next = decodeURIComponent(out); } catch { return null; }
    if (next === out) return out;
    out = next;
  }
  return null;
};
// Keys and values fully decoded (Codex review: "%2570assport" is a passport key); one that does not decode is "broken".
// A decoded value that holds separators ("people&passport=…") is judged as parameters too, up to three deep.
// The problem with a set of parameters: null, "broken" or "secret" (a secret or a sensitive identifier).
function paramsProblem(params, depth = 0) {
  if (depth > 3) return "broken";
  for (const [rawKey, rawValue] of params) {
    const key = decodedFully(rawKey), value = decodedFully(rawValue);
    if (key === null || value === null) return "broken";
    if (riskyKey(key) || riskyValue(key.trim()) || riskyValue(value.trim())) return "secret";
    if (/[=&]/.test(value)) { const inner = paramsProblem(new URLSearchParams(value), depth + 1); if (inner) return inner; }
  }
  return null;
}
// The fragment is decoded first; a route ("#/…", "#!/…", also encoded) is judged as a whole link on the same origin,
// its own path, query, fragment and account rules included (Codex review, structural pass). A route to another origin,
// or nested more than three deep, refuses the link.
// A start page's problem: an account or profile page ("account"), else the link's own (linkProblem); null when it is one.
function startPageProblem(url, depth = 0) {
  return accountPageUrl(url.href) ? "account" : linkProblem(url, depth);
}
// An absolute risk in the link itself, whatever page it names (shared by start pages and profile links, refusals review
// R5), as its reason (R16/R18): "secret" (a user name or password, a secret or a sensitive identifier in any part),
// "messaging", "action", "account" (a route to an account page), "broken" (it does not decode, or a route leaves the
// site); null when there is none. `pathActions`: for a profile link only the path and an explicit action key count as
// an action (its query never becomes the target: the canonical profile does), so "utm_source=share" stays a profile link.
const ACTION_KEY = /^(?:action|intent|operation|op|do|cmd|command)$/i;
const actionLink = (u, pathActions) => pathActions
  ? namesAnAction(`${u.origin}${u.pathname}`, {}, null, "GET") || [...u.searchParams].some(([key]) => ACTION_KEY.test(decodedFully(key) ?? key))
  : namesAnAction(u.href, {}, null, "GET");
function linkProblem(url, depth = 0, pathActions = false) {
  if (depth > 3) return "broken";
  if (url.username || url.password) return "secret";
  const path = decodedFully(url.pathname);
  if (path === null) return "broken";
  // Each segment, and its path parameters (";key=value", or "key=value" as a segment), as parameters (Codex review).
  for (const part of path.split("/")) {
    if (MESSAGING_SEGMENT.test(part.split(";")[0])) return "messaging";
    if (riskyValue(part)) return "secret";
    for (const piece of part.split(";")) if (piece.includes("=")) { const p = paramsProblem(new URLSearchParams(piece)); if (p) return p; }
  }
  if (actionLink(url, pathActions)) return "action";
  const query = paramsProblem(url.searchParams);
  if (query) return query;
  if (url.hash.length <= 1) return null;
  const fragment = decodedFully(url.hash.slice(1));
  if (fragment === null) return "broken";
  if (/^!?\//.test(fragment)) {
    let route;
    try { route = new URL(fragment.replace(/^!/, ""), url.origin); } catch { return "broken"; }
    if (route.origin !== url.origin) return "broken";
    return accountPageUrl(route.href) ? "account" : linkProblem(route, depth + 1, pathActions);
  }
  // A plain fragment: the whole of it, and its values when it carries some ("#access_token=…").
  if (riskyValue(fragment)) return "secret";
  if (/[=&]/.test(fragment)) return paramsProblem(new URLSearchParams(url.hash.slice(1))) ?? paramsProblem(new URLSearchParams(fragment));
  return null;
}
// Refusals review R5 (decision 102): a profile link on the people site in any ordinary form names one person. The first
// path segment is "in" and the next, decoded, is a name (letters, marks, numbers, hyphens; no encoded separator); any
// sub-page, query or fragment goes. On the people site's own origin, or an https alias host of the same registrable
// domain on the default port (the bare or a country host). The canonical form is that person's profile on the people
// site's origin, the name lowercased. A link that is itself an absolute risk (linkProblem) is no profile form.
// { canonical } for a profile form; { problem } for a profile link that is refused ("broken_profile", or the link's own
// problem); null for a link that is not a profile link of the people site.
const PROFILE_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}-]{1,99}$/u;
function profileForm(url, origins) {
  let origin = origins.has(url.origin) ? url.origin : null;
  if (!origin && url.protocol === "https:" && url.port === "") {
    const domain = registrableDomain(url.hostname);
    origin = domain ? [...origins].find((o) => { const u = new URL(o); return u.protocol === "https:" && registrableDomain(u.hostname) === domain; }) ?? null : null;
  }
  if (!origin) return null;
  const parts = url.pathname.split("/");
  if (parts[1] !== "in") return null;
  if (url.username || url.password) return { problem: "secret" };
  let name;
  try { name = decodeURIComponent(parts[2] ?? ""); } catch { return { problem: "broken_profile" }; }
  if (!PROFILE_NAME.test(name)) return { problem: "broken_profile" };
  const problem = linkProblem(url, 0, true);
  return problem ? { problem } : { canonical: `${origin}/in/${name.toLowerCase()}/` };
}
// native-browse (BUGS MG5): Playwright's words for a tab, context or browser that went away (a browser that restarted).
export const CLOSED_TARGET = /has been closed|Target closed|Browser closed|browser has disconnected/i;

// MG5: the id of the tab in front. A gone tab is reopened first (MG3); a tab whose target turns out closed while the
// connection still says it is there is renewed once (renew: a new tab or, the browser having restarted, a new
// connection) and read again. Any other error, or a renew that did nothing, is the caller's.
export async function frontTargetId({ reopenGone, renew, frontPage, idOf }) {
  await reopenGone();
  try {
    return await idOf(frontPage());
  } catch (error) {
    if (!CLOSED_TARGET.test(String(error?.message ?? "")) || !(await renew())) throw error;
    return idOf(frontPage());
  }
}

// Any other link may name a site the customer uses (any-site lane, 2026-09-29): an https address on a public domain
// that is not one of the allowed origins' sites. A message whose only such links are on one site becomes a job on
// that site (one site target, never mixed with profile links); two sites, or a site next to a profile link, are
// refused. `fixtureSites`: loopback origins a fixture cell accepts as sites (tests only).
// Whether the customer's words name one of their own signed-in sites (an allowed origin's registrable domain, with or
// without https://), for example "linkedin.com/feed". Such a request goes to the browser slot.
export function mentionsSignedInSite(text, allowedOrigins = []) {
  const words = String(text).toLowerCase();
  return allowedOrigins.some((origin) => {
    let host;
    try { host = new URL(origin).hostname.toLowerCase(); } catch { return false; }
    const domain = registrableDomain(host) ?? host;
    return new RegExp(`(^|[^a-z0-9.-])(www\\.)?${domain.replace(/[.]/g, "\\.")}(?![a-z0-9-])`).test(words);
  });
}

export function chatTargets(text, allowedOrigins = [], options = {}) {
  const { whys: _whys, ...result } = chatTargetsWithReasons(text, allowedOrigins, options);
  return result;
}
// The profile identity of a URL [cell review f8], strict: only the canonical form <allowed origin>/in/<slug>/
// (lowercase Unicode letters, marks, numbers and hyphens; one optional two-letter locale segment, which the
// canonicalizer removes; the final slash optional; UTF-8 encoded non-ASCII names the same resource). Anything else (another
// host, port or scheme, a query, a fragment, a user name, capitals, a longer path, encoded ASCII or separators) is no
// identity. Refusals review R5 made the customer's typed link lenient (chatTargets: any ordinary form becomes the
// canonical target); a URL that must prove who a page or a saved row is (the runner's profileUrl, a numbered list's
// source proof) keeps this rule. The one identity named by the text's profile links, or null.
const PROFILE_PATH = /^\/in\/([\p{L}\p{N}][\p{L}\p{M}\p{N}-]{1,99})(?:\/([a-z]{2}))?\/?$/u;
export function profileIdentityUrl(text, allowedOrigins = []) {
  const origins = new Set();
  for (const origin of allowedOrigins) { try { origins.add(new URL(origin).origin); } catch { /* not an origin */ } }
  const found = new Set();
  for (const match of String(text).matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const candidate = match[0].replace(/[),.;:\]}]+$/, "");
    let url;
    try { url = new URL(candidate); } catch { continue; }
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { continue; }
    const profile = PROFILE_PATH.exec(path), slug = profile?.[1], locale = profile?.[2];
    const canonical = slug && slug === slug.toLowerCase() && origins.has(url.origin) ? `${url.origin}/in/${slug}/${locale ? `${locale}/` : ""}` : null;
    if (!canonical) continue;
    // Compare only literal or UTF-8 encoded non-ASCII characters; encoded ASCII and separators remain noncanonical.
    // Check the typed origin/path too: URL parsing must not admit dot segments, host capitals, credentials, default
    // ports, queries or fragments by normalizing them.
    const encoded = encodeURI(canonical);
    const percentCase = candidate.replace(/%[0-9a-f]{2}/gi, (byte) => byte.toUpperCase());
    if (candidate === canonical || `${candidate}/` === canonical || percentCase === encoded || `${percentCase}/` === encoded) found.add(linkedin.canonicalUrl(encoded));
  }
  return found.size === 1 ? [...found][0] : null;
}
// checkSiteOrigin's reasons, as the reply's (refusals review R16/R18).
const SITE_CHECK_WHY = [
  [/not a web address/, "broken"], [/user name or password/, "secret"], [/names a port/, "port"], [/IP address/, "ip"],
  [/look-alike|imitates/, "lookalike"], [/not on a public domain/, "private"], [/not a customer's site/, "tallis"], [/its own rules/, "profiled"],
];
// chatTargets plus `whys`: a Map from each refused link to its reason code (refusedLinksText says it). A link refused
// for the message's own reason (two sites, a site and a profile) has none: the message's `reason` says it.
export function chatTargetsWithReasons(text, allowedOrigins = [], { fixtureSites = [] } = {}) {
  const origins = new Set();
  for (const origin of allowedOrigins) {
    try { origins.add(new URL(origin).origin); } catch { /* not an origin */ }
  }
  const profiled = [...PROFILED_DOMAINS, ...[...origins].map((o) => registrableDomain(new URL(o).hostname)).filter(Boolean)];
  const fixtures = new Set(fixtureSites.map((o) => { try { return new URL(o).origin; } catch { return ""; } }).filter(Boolean));
  const targets = [];
  const refused = [];
  const whys = new Map();
  const refuse = (link, why) => { refused.push(link); if (why) whys.set(link, why); };
  const sites = new Map();
  const startPages = [];
  const upgrades = [];
  for (const match of String(text).matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    // bug-excluded-link-becomes-site-target: a full link the customer's words leave out ("don't use <link>") is never a
    // target, judged per link by the broker's own rule (excludedMention), so the scope and the targets never disagree.
    if (excludedMention(String(text), match.index)) continue;
    // Trailing punctuation is not part of the link: "Message <link>: hi" (the chat's Message button) names <link>.
    const candidate = match[0].replace(/[),.;:\]}]+$/, "");
    let url;
    try { url = new URL(candidate); } catch { refuse(candidate, "broken"); continue; }
    // Refusals review R6 (decision 102): an http link is judged as the https address of the same host (every rule
    // below applies to that address); the host checks that https answers before a job starts. A fixture's or an
    // allowed origin's own http address stays as it is.
    if (url.protocol === "http:" && !fixtures.has(url.origin) && !origins.has(url.origin)) {
      url.protocol = "https:";
      upgrades.push({ from: candidate, to: candidate.replace(/^http:/i, "https:"), at: match.index });   // only the scheme changes
    }
    const profile = profileForm(url, origins);
    if (profile?.problem) { refuse(candidate, profile.problem); continue; }
    if (!profile) {
      // A start page on the people site (decision 102), before the fixture rule: a fixture host that names its people
      // origin acts as a real cell. Kept apart: a site in the same message still refuses it (one site at a time).
      if (origins.has(url.origin)) {
        const problem = startPageProblem(url);
        if (problem) refuse(candidate, problem); else startPages.push(candidate);
        continue;
      }
      // Not a profile link: a site, when it is one Tallis acts on (integrator condition 2).
      if (fixtures.has(url.origin)) { sites.set(url.origin, candidate); continue; }
      const site = checkSiteOrigin(url.href, { profiledDomains: profiled });
      if (site.ok) { sites.set(site.site.origin, candidate); continue; }
      refuse(candidate, SITE_CHECK_WHY.find(([re]) => re.test(site.why))?.[1] ?? "broken");
      continue;
    }
    const identityUrl = linkedin.canonicalUrl(encodeURI(profile.canonical));
    if (!targets.some((target) => target.canonicalUrl === identityUrl)) {
      targets.push({ kind: "profile_url", canonicalUrl: identityUrl });
    }
  }
  const reason = sites.size > 1 ? "one site at a time" : sites.size && targets.length ? "a site and a profile in one message" : null;
  if (sites.size === 1 && targets.length === 0) targets.push({ kind: "site", origin: [...sites.keys()][0] });
  else refused.push(...sites.values());
  if (sites.size) refused.push(...startPages);
  const upgraded = upgrades.filter((u) => !refused.includes(u.from));
  return { targets, refused, ...(reason ? { reason } : {}), ...(upgraded.length ? { upgraded } : {}), whys };
}

// The cell's own replies to a message that started no job (refused links, a site that is not public): the only
// agent_message lines the chat history counts as a reply, besides a run's run_ended summary (chat-history lane).
// Refusals review R16/R18 (decision 102): each refused link says its own reason in one short plain line with the next
// step. The first two prefixes are the replies' words before that change, still in older chats.
export const REFUSED_LINKS_REPLY = "I can act on profile links like ";
export const REFUSED_SITE_REPLY = "I can act on one site you use (its https address).";
export const REFUSED_LINK_REPLY = "I did not use ";
export const NOT_PUBLIC_SITE_REPLY = "I cannot work on ";
const REFUSED_LINKS_HEAD = "I did not use these links:";
const CODE_MARK = String.fromCharCode(96);   // a backtick: the link shows as code (spelled so the text scanners read on)
export const WHY_BROKEN_TEXT = "That link looks broken. Copy it again from the address bar.";
export const WHY_BROKEN_PROFILE_TEXT = "That profile link looks broken. Copy it again from the person's profile.";
export const WHY_MESSAGING_TEXT = "That is a messaging page. Paste the person's profile link instead.";
export const WHY_ACCOUNT_TEXT = "That is an account or settings page. Paste a profile or search link instead.";
export const WHY_ACTION_TEXT = "That link would do something on the site. Paste the page's own link instead.";
export const WHY_SECRET_TEXT = "That link carries a password, key or personal number. Paste it without that part.";
export const WHY_PRIVATE_TEXT = "That site is on a private network. Paste a public site's link.";
export const WHY_IP_TEXT = "That is a number address, not a site name. Paste the site's own link.";
export const WHY_LOOKALIKE_TEXT = "That name imitates another site. Check the address and paste the real one.";
export const WHY_PORT_TEXT = "That link has a port number after the site's name (like :8443). Paste it without that part.";
export const WHY_TALLIS_TEXT = "That is a Tallis address, not your site. Paste your site's link.";
export const WHY_PROFILED_TEXT = "That site has its own rules here. Paste a profile link from it instead.";
export const WHY_ONE_SITE_TEXT = "Paste one site at a time.";
export const WHY_SITE_AND_PROFILE_TEXT = "Send the site and the profile in separate messages.";
export const NOT_PUBLIC_SITE_STEP_TEXT = "Paste a public site's link.";
export const NO_HTTPS_STEP_TEXT = "Check the address, or paste another site.";
const WHY_TEXTS = { broken: WHY_BROKEN_TEXT, broken_profile: WHY_BROKEN_PROFILE_TEXT, messaging: WHY_MESSAGING_TEXT, account: WHY_ACCOUNT_TEXT,
  action: WHY_ACTION_TEXT, secret: WHY_SECRET_TEXT, private: WHY_PRIVATE_TEXT, ip: WHY_IP_TEXT, lookalike: WHY_LOOKALIKE_TEXT, port: WHY_PORT_TEXT,
  tallis: WHY_TALLIS_TEXT, profiled: WHY_PROFILED_TEXT };

// `whys` (chatTargetsWithReasons): each link's reason; a link with none takes the message's `reason`.
export function refusedLinksText(refused, allowedOrigins, reason, whys = new Map()) {
  const own = reason === "one site at a time" ? WHY_ONE_SITE_TEXT : reason === "a site and a profile in one message" ? WHY_SITE_AND_PROFILE_TEXT : WHY_BROKEN_TEXT;
  // The link as code: shown as typed, never a tappable link to a page Tallis just refused.
  const line = (link) => CODE_MARK + link.replace(/`/g, "%60") + CODE_MARK + ". " + (WHY_TEXTS[whys.get(link)] ?? own);
  return refused.length === 1 ? `${REFUSED_LINK_REPLY}${line(refused[0])}` : `${REFUSED_LINKS_HEAD}\n${refused.map((link) => `- ${line(link)}`).join("\n")}`;
}

// An agent's turns in the chat log (chat-history lane; chat-context lane: all of them, no cap), oldest first, each with
// the `seq` of its customer message: each customer message with Tallis's final reply to it. A reply is the run_ended
// summary of the message's run, or the cell's direct reply to a message that started no job. Left out: step lines
// (they carry a runId), queue and system notes, cards, receipts, stops, email_received data, the untrusted part of an
// instruction mail (the event holds only the customer's own words; the rest is only in that job's text), and every
// message whose run is still going, queued or cancelled. Only turns before `beforeSeq` (default: every one).
// named-agents lane: only the conversation of `agentId` (default a1; an event with no agentId is a1's).
// lane chats (7m): and of its chat `chatId` (default c1; an event with no chatId is c1 of its agent).
export function chatTurnsFor(events, { agentId = FIRST_AGENT, chatId = FIRST_CHAT, beforeSeq = Number.POSITIVE_INFINITY } = {}) {
  const ours = (event) => (event.agentId ?? FIRST_AGENT) === agentId && (event.chatId ?? FIRST_CHAT) === chatId;
  const runOfJob = new Map();
  const ended = new Map();
  for (const event of events) {
    if (event.type === "run_started") runOfJob.set(event.jobId, event.runId);
    else if (event.type === "run_ended") ended.set(event.runId, event);
    else if (event.type === "agent_message" && event.runtimeTurn?.runtime === "openclaw"
      && event.runtimeTurn?.assurance === "runtime-reported" && event.runtimeTurn.runId === event.runId)
      ended.set(event.runId, { at: event.at, summary: event.text });
  }
  const turns = [];
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event.type !== "customer_message" || !(event.seq < beforeSeq) || typeof event.text !== "string" || !ours(event)) continue;
    // A message that started a job has the job's id from the same digest (sendChat).
    const jobId = typeof event.messageId === "string" && event.messageId.startsWith("msg_") ? `job_${event.messageId.slice(4)}` : null;
    const runId = jobId ? runOfJob.get(jobId) : undefined;
    let reply = null;
    if (runId !== undefined) {
      const end = ended.get(runId);
      if (end && typeof end.summary === "string") reply = { text: end.summary, at: end.at };
    } else {
      const next = events[index + 1];
      if (next?.type === "agent_message" && next.runId === undefined && next.queue === undefined && typeof next.text === "string" && ours(next)
        && [REFUSED_LINK_REPLY, REFUSED_LINKS_REPLY, REFUSED_SITE_REPLY, NOT_PUBLIC_SITE_REPLY].some((prefix) => next.text.startsWith(prefix))) reply = { text: next.text, at: next.at };
    }
    if (reply === null) continue;
    const outcomes = runId !== undefined ? reportOutcomes(ended.get(runId)?.report) : "";
    turns.push({ seq: event.seq, customer: event.text, reply: reply.text, at: event.at, repliedAt: reply.at, ...(outcomes ? { outcomes } : {}), ...(runId !== undefined ? { runId } : {}) });
  }
  // mobile-polish (2026-10-13, integrator OK): the latest turn's open end-report questions go with its reply, so the next
  // message ("Yes") has the question it answers. Only the question words the customer saw (never an option's follow-up),
  // short; a question answered by a tap is not open.
  const last = turns[turns.length - 1];
  // Review F2: only what the chat can show (reportOf in apps/chat: string ids, a text, at least one whole option).
  const report = last?.runId !== undefined ? ended.get(last.runId)?.report : undefined;
  if (report && typeof report.reportId === "string" && Array.isArray(report.questions)) {
    const tapped = new Set(events.filter((e) => e.type === "report_answered" && typeof e.reportId === "string" && typeof e.questionId === "string")
      .map((e) => `${e.reportId}|${e.questionId}`));
    const shown = (o) => o && typeof o.optionId === "string" && typeof o.label === "string" && typeof o.followUp === "string";
    const open = report.questions
      .filter((q) => q && typeof q.questionId === "string" && typeof q.text === "string" && q.text.trim() && Array.isArray(q.options) && q.options.some(shown)
        && !tapped.has(`${report.reportId}|${q.questionId}`))
      .map((q) => clipLine(q.text, 300));
    let asked = "";
    for (const q of open) { if (asked.length + q.length > 600) break; asked += `\n\n${q}`; }
    if (asked) { last.sourceReply = last.reply; last.reply = `${last.reply}${asked}`; }
  }
  for (const turn of turns) delete turn.runId;
  return turns;
}
// The stored report is the outcome record; a prose summary may omit every person's status.
// Keep it separate from reply: saved-list provenance compares that reply with its producing run.
function reportOutcomes(report) {
  if (!report || typeof report !== 'object') return '';
  const rows = [];
  for (const [bucket, state] of [['done', 'sent'], ['unknown', 'unconfirmed'], ['skipped', 'skipped']]) {
    if (!Array.isArray(report[bucket])) continue;
    for (const row of report[bucket].slice(0, 200)) {
      if (!row || typeof row !== 'object') continue;
      const who = typeof row.name === 'string' && row.name.trim() ? row.name : row.target;
      if (typeof who !== 'string' || !who.trim()) continue;
      const note = typeof row.note === 'string' ? `; ${clipLine(row.note, 400)}` : '';
      rows.push(`${state === 'sent' && !['linkedin.connect', 'linkedin.connect_note'].includes(row.kind) ? 'done' : state}: ${clipLine(who, 200)}${typeof row.target === 'string' && row.target !== who ? ` (${clipLine(row.target, 500)})` : ''}${note}`);
    }
  }
  return rows.join('\n');
}
function clipLine(text, max) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

// searchChat's turns for a run's scope (chat-context lane): the agent's turns before its message, answered by its start.
// lane chats (7m): the run's own chat before its message, and the agent's other visible chats (`chats`: the ChatStore;
// none: the run's chat only), each turn named with its chat's name; never another agent's chats.
export function scopedTurns(events, scope, chats = null) {
  const by = Date.parse(scope?.repliedBy ?? "");
  const answered = (turn) => !Number.isFinite(by) || Date.parse(turn.repliedAt ?? turn.at) <= by;
  const own = scope.chatId ?? FIRST_CHAT;
  const visible = chats ? chats.list(scope.agentId) : [{ id: own }];
  // Another chat's turns carry its name; the run's own chat's carry none (searchChat says "this chat").
  const named = (chat) => (chats && chat.id !== own ? (turn) => ({ ...turn, chat: chat.name }) : (turn) => turn);
  return visible.flatMap((chat) => chatTurnsFor(events, { agentId: scope.agentId, chatId: chat.id, ...(chat.id === own ? { beforeSeq: scope.beforeSeq } : {}) })
    .filter(answered).map(named(chat)))
    .sort((a, b) => a.seq - b.seq);
}

// The recent chat for a run started by the customer message `messageId` (chat-history lane): the agent's turns before
// that message, then the window (turns, tokens; packages/agent/src/chat-history.ts). `startedAt`: a run sees replies up
// to its own start, so two runs at once never see each other's. `afterSeq` (chat-context lane): only turns after the
// agent's rolling summary. named-agents lane: the agent the message went to (`agentId`, else the message's own, else a1).
export function chatHistoryFor(events, { messageId, startedAt = Date.now(), agentId, afterSeq = -1 } = {}) {
  return chatContextFor(events, { messageId, startedAt, agentId, afterSeq }).history;
}

// The same, with the run's searchChat scope (chat-context lane): every turn of the agent before the message, answered
// by the run's start. `summary`: the agent's rolling summary; used only when it ends before the message (a request
// queued while later turns were folded never sees a summary of them; it gets the window, and search, instead: review
// CC07). Returns the summary it used, or null.
export function chatContextFor(events, { messageId, startedAt = Date.now(), agentId, chatId, afterSeq = -1, summary = null } = {}) {
  const current = events.find((event) => event.type === "customer_message" && event.messageId === messageId);
  const agent = agentId ?? current?.agentId ?? FIRST_AGENT;
  const chat = chatId ?? current?.chatId ?? FIRST_CHAT;
  const lastSeq = events.length ? events[events.length - 1].seq + 1 : 0;
  const cutoff = current?.seq ?? lastSeq;
  const messageAt = current?.at ?? new Date(startedAt).toISOString();
  const used = summary && summary.throughSeq < cutoff ? summary : null;
  const from = used ? used.throughSeq : afterSeq;
  const turns = chatTurnsFor(events, { agentId: agent, chatId: chat, beforeSeq: cutoff });
  const history = historyWindow(turns.filter((turn) => turn.seq > from), messageAt, undefined, startedAt);
  return { agentId: agent, chatId: chat, history, summary: used, scope: { agentId: agent, chatId: chat, beforeSeq: cutoff, repliedBy: new Date(startedAt).toISOString() } };
}

// The broker process cannot be reached right now (not started yet, restarting, or busy in another
// process). Anything else it answers is final.
export function brokerUnavailable(error) {
  return ["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE"].includes(error?.code)
    || (error?.name === "BrokerRemoteError" && error.status === 503);
}

// lane trust (contract 7o): Delete everything's two refusals.
export const DELETE_BUSY_TEXT = "Tallis is in the middle of a step. Try again when it stops.";
export const DELETING_TEXT = "Your data is being deleted.";

function conflict(message) {
  const error = new Error(message);
  error.statusCode = 409;
  return error;
}

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

const SHA256 = /^[a-f0-9]{64}$/;

// The approval_needed event for one pending outward action. Everything the card shows about the action comes
// from what the browser read and the broker decided: the kind, the canonical link, the person's name and
// headline as their own page shows them, the exact text, and the action's hash (the answer must carry it).
// The model's words appear only as the agent's note, and only when Preview alone is why it asks; any other
// reason is the broker's own, shown as plain policy text.
// shopping lane slice 2: `orders` (orders.mjs) adds the orders already placed on the same site to a buy card.
export function approvalEvent(proposalId, pending, orders = null) {
  const { input, decision } = pending;
  const observed = input?.targetProof?.observed;
  const event = {
    type: "approval_needed",
    proposalId,
    kind: input.kind,
    target: input.canonicalUrl,
    ...(input.text === undefined ? {} : { text: input.text }),
    reason: decision.reason,
    reasonSource: "policy",
    expiresAt: decision.expiresAt,
  };
  const name = agentNote(observed?.name ?? "");
  const headline = agentNote(observed?.headline ?? "");
  if (name) event.targetName = name;
  if (headline) event.targetHeadline = headline;
  const note = agentNote(input.reason ?? "");
  if (decision.reason === PREVIEW_ASK_REASON && !decision.refusal && !decision.risk && note) {
    event.reason = note;
    event.reasonSource = "agent";
  }
  // web.other on a site target (any-site lane): the control's own words, the fields as the browser read them (secret
  // fields never), and the warning line the broker gives from the control's words and the labels. [condition 1, 6]
  if (input.kind === "web.other" && pending.display) {
    const clip = (value, max) => { const chars = Array.from(String(value ?? "")); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join(""); };
    event.control = clip(pending.display.control, 200);
    // fix-chat-cards F2: a value is what the customer approves, so it comes whole (the browser already bounds it at
    // 10,000 characters and says what it cut); this cap only stops a runaway value.
    event.fields = (pending.display.fields ?? []).slice(0, 20).map((f) => ({ label: clip(f.label, 120), value: clip(f.value, 10_200) }));
    if (pending.display.more > 0) event.fields.push({ label: "…", value: `${pending.display.more} more field(s) on the form, unchanged or secret` });
    const warning = webWarning(input.web);
    if (warning) event.warning = warning;
    if (orders && buysOrPays(pending.display.control) && priceLines(event.fields)) {
      const recent = orders.recentFor(input.canonicalUrl);
      if (recent.length) event.recentOrders = recent;
    }
  }
  // second-card: the plan tap does not answer an advisory risk card. Explain the extra decision,
  // retaining its specific policy detail and any action warning. This changes display text only.
  if (decision.verdict === "ask" && decision.plan && decision.risk?.verdict === "ask" && !decision.refusal) {
    event.reason = "This is the safety check your plan mentioned. Approve to continue.";
    event.warning = [event.warning, decision.reason].filter(Boolean).join(" ");
  }
  // files-2 slice 5: the file a web.upload puts on the site: the store's cleaned name (data), its size and hash.
  if (input.kind === "web.upload" && input.upload) {
    const chars = Array.from(String(input.upload.control ?? ""));
    event.control = chars.length > 200 ? `${chars.slice(0, 199).join("")}…` : chars.join("");
    event.file = { name: String(input.upload.name), bytes: Number(input.upload.bytes), sha256: String(input.upload.sha256) };
  }
  // Only a proposal made with its id and the page's reading has a hash; the broker computes the same one.
  // approvals-bound: the text the card shows must be the text the hash binds, or the card gets no hash (never approvable).
  const shownText = input.text === undefined ? input.textSha256 === undefined
    : typeof input.text === "string" && input.textSha256 === createHash("sha256").update(input.text).digest("hex");
  if (shownText && decision.id === proposalId && typeof input.jobId === "string" && observed && typeof observed.name === "string") {
    event.actionSha256 = actionSha256({
      proposalId, jobId: input.jobId, kind: input.kind, canonicalUrl: input.canonicalUrl, observed,
      ...(input.textSha256 === undefined ? {} : { textSha256: input.textSha256 }),
      ...(input.web ? { web: { control: input.web.control, formSha256: input.web.formSha256 } } : {}),
      ...(input.upload ? { upload: { fileId: input.upload.fileId, name: input.upload.name, bytes: input.upload.bytes, sha256: input.upload.sha256, control: input.upload.control } } : {}),
    });
  }
  return event;
}

// Lane send-once item 2 (live 2026-10-10, run_5becf413): a result our own gate stopped before it left. The browser seals
// "blocked before it left: <the gate's reason>" into the attempt's network evidence, whose hash the receipt keeps. The chat
// shows "Not sent" with one plain line from this closed set (never request paths) and offers Try again. Null otherwise.
export const NOT_SENT_CONVERSATION = "Tallis could not confirm which conversation LinkedIn would put it in, so its safety check stopped it before it left your browser. Nothing reached LinkedIn.";
export const NOT_SENT_OTHER = "Tallis's safety check stopped it before it left your browser. Nothing reached the site.";
// Hotfix 2026-10-11: off. The Deniz send (run_5becf413) reached LinkedIn although the gate blocked both requests, so a
// gate block is not proof of "Not sent" and never offers Try again. The browser no longer seals the prefix; this also
// keeps any older receipt with it from offering a retry. Lane recheck settles such outcomes by reading the page again.
export const NOT_SENT_OFF = true;
// Lane recheck: a not_done that Tallis's own two looks settled (settledBy "recheck", the broker checked both reads) is
// "Not sent", and Try again is safe. Every older inference (Codex hotfix review F4) stays off.
export function notSentOf(stateRoot, runId, receipt) {
  if (receipt?.state === "not_done" && receipt.settledBy === "recheck") {
    return { why: receipt.kind === "linkedin.message" ? RECHECK_NOT_SENT.message : RECHECK_NOT_SENT.invitation };
  }
  if (NOT_SENT_OFF) return null;
  if (receipt?.state !== "not_done" || typeof runId !== "string" || !/^run_[A-Za-z0-9_-]+$/.test(runId)) return null;
  for (const ev of Array.isArray(receipt.evidence) ? receipt.evidence : []) {
    if (typeof ev?.id !== "string" || !/^ev_[A-Za-z0-9]+$/.test(ev.id) || typeof ev.sha256 !== "string") continue;
    let raw;
    try { raw = readFileSync(join(stateRoot, "runs", runId, "evidence", `${ev.id}.json`), "utf8"); } catch { continue; }
    if (createHash("sha256").update(raw).digest("hex") !== ev.sha256) continue;
    let body;
    try { body = JSON.parse(raw); } catch { continue; }
    const ambiguity = body?.outcome?.state === "not_done" && typeof body.outcome.ambiguity === "string" ? body.outcome.ambiguity : "";
    const why = /^blocked before it left: ([\s\S]*)$/.exec(ambiguity)?.[1];
    if (why === undefined) continue;
    return { why: /no conversation is proven|not the proven one|conversation proof/.test(why) ? NOT_SENT_CONVERSATION : NOT_SENT_OTHER };
  }
  return null;
}

// files lane: at most this many files on one message; what a file looks like in a chat event (never its text).
export const MAX_ATTACHED = 10;
export const FILES_WITH_TARGETS_TEXT = "I can read attached files only in a request without a link or a person to contact, so I will do this one without them.";
// files-2 slice 5: on a site the customer pasted, attached files may be put into a file box (each with a card), never read.
export const FILES_ON_SITE_TEXT = "I cannot read files in a request about a site, but I can put an attached file into a file box there. You approve each one first.";
// codex-gap (item 4): the answer to a question came as the job stopped, so it was not used.
export const LATE_ANSWER_TEXT = "Your answer came just as I stopped, so I did not use it. Send it again and I will start with it.";
// fair-usage: the last line of a run that gave its use back to the plan (our side, the AI provider, a crash).
export const NOT_COUNTED_LINE = "This did not count toward your plan.";
// model-choice lane: with the customer's own model key, a run that ran out of credit ran out on their key.
export const OWN_KEY_CREDIT_LINE = "Your own model key is out of credit. Add credit with your provider, or remove the key in Settings.";
// no-surprise-bills lane: a job that reached its share of the plan's week (packages/broker/src/job-cap.ts) stops with what
// it found and offers Go on (Jev: label 0.6; the line is my own call).
export const JOB_CAP_LABEL = "Paused at its share";
export const jobCapLine = (percent) => `This job reached its cap, about ${percent}% of this week, so I stopped. Tap Go on to keep going.`;
export const fileRef = (file) => ({ fileId: String(file.fileId), name: String(file.name), contentType: String(file.contentType), bytes: Number(file.bytes) });








export const SLOTS = ["browser", "research"];
export const RESEARCH_RUNS = 3;
export const MAX_RESEARCH_RUNS = 4;   // research-memory-check.mjs: about 160 MB a run at worst (2026-10-12)
export const researchRunsOf = (value) => (Number.isSafeInteger(value) && value >= 1 && value <= MAX_RESEARCH_RUNS ? value : RESEARCH_RUNS);
// browser-jobs lane (parity gap 7): the browser holds up to the plan's browser jobs at once (plan.mjs BROWSER_JOBS), each
// in its own place ("browser", "browser_2", "browser_3") and its own tab of the one browser; "browser" is the session's
// own tab, the others are opened for their run and closed when it ends. The broker's pace, budgets, stop latch and
// at-most-once stay per tenant and per site, unchanged; two sends on one site never go at once (the cell's send lock).
export const BROWSER_KEYS = Array.from({ length: MAX_BROWSER_JOBS }, (_, i) => (i === 0 ? "browser" : `browser_${i + 1}`));
// The kind of a slot place ("research_2" is a research place, "browser_2" a browser place).
// agent-browsers part 2: where the agents' own sign-ins are kept, and how often an open one is written.
export const profilesDir = (stateRoot) => join(stateRoot, "agent-profiles");
export const PROFILE_SAVE_MS = 5 * 60_000;
export const PROFILE_UNAVAILABLE_TEXT = "This agent's own sign-ins are off for your plan. Turn them off for this agent to use your sign-ins.";
// agent-browsers: Agent 1's own tab (the session's own) as a tab key.
const HOME_A1 = "agent:a1";
export const kindOfSlot = (key) => (typeof key === "string" && key.startsWith("browser") ? "browser" : "research");
// drive-it lane: how long a research run waits for the browser slot at most, and how often the wait checks for a Stop
// (a Stop reaches the broker, not this host, so the wait looks for it). Review f1, f2: a wait always ends.
export const MOVE_WAIT_MS = 10 * 60_000;
// history lane: the longest an "Allow?" card waits for the customer before it closes as expired (its run goes on).
export const ALLOW_WAIT_MS = 30 * 60_000;
// browser-default lane: a help wait's page is looked at this often; the sign-in gone at two looks in a row hands back.
export const HELP_LOOK_MS = 2000;
export const SIGNED_IN_LINE = "Signed in. Carrying on.";
// signin-flow (MO7): a help ask about signing in (never a captcha, a code or a check: those still ask).
const SIGN_IN_ASK = /sign(?:ed)?[ -]?in|log[ -]?in|password|inicia\w* sesi[oó]n|contrase[nñ]a/i;
// Codex review: an ask that also names a check ("Sign in requires solving this CAPTCHA") always shows its card.
const CHECK_ASK = /captcha|robot|human|code|verif|security|2fa|two[ -]?(?:step|factor)|c[oó]digo|seguridad/i;
// come-back lane: the first week, as first-week.mjs counts it (a routine is offered while it lasts).
const FIRST_WEEK_MS = 7 * 24 * 3600_000;
// history lane: the longest a broker call for the allow may take (review A5): a call that hangs ends as a refusal.
const BROKER_CALL_MS = 10_000;
const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("the broker did not answer in time")), ms);
  promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
});
export const MOVE_CHECK_MS = 5_000;
// stuck-jobs lane: the answer when a Stop names a run that does not wait for the customer now.
export const STOP_NOT_OPEN = "This job is not waiting for you now, so there is nothing to stop.";
export const STOP_ACTED = "This job already did something on a site, so it can no longer be edited. Use Stop on its card.";
export const STOP_BUSY = "This job is in the middle of a step. Try Edit again in a moment.";
// stuck-jobs (review F2): the update's hold (hosts/shared-server/cell-host.sh hold). While it is in force nothing starts
// or resumes here, so the update's second idle check and the stop see the same cell. It is void after this long, or
// when it was taken before this process started (the restart it was for).
export const UPDATE_HOLD_MS = 10 * 60_000;
export const UPDATE_HOLD_TEXT = "Tallis is updating. Try again in a minute; your card stays open.";
const HOLD_POLL_MS = 2_000;
// Requests waiting for their slot, per tenant (all slots together). One more is refused.
// point-at-page (review f2): a point read only on a page that has not navigated for this long (the pane may lag behind).
export const NAV_QUIET_MS = 1500;
export const MAX_QUEUED = 5;
// run-queue lane (Codex review RQ-02): a request that waits because the runs going now hold what is left on the plan.
// live-browser lane (st-muse-pause-live): a browser request that waits while the customer uses the live screen.
export const ON_SCREEN_WAIT_TEXT = "Waiting while you use the browser. It starts by itself when you stop.";
const ON_SCREEN_RECHECK_MS = 5_000;
export const PLAN_WAIT_TEXT = "Waiting: your other requests are using what is left of your plan for now. It starts by itself when one of them ends.";
export const QUEUE_FULL_TEXT = `You already have ${MAX_QUEUED} requests waiting. Cancel one or wait for one to start, then send this again.`;

function notFound(message) {
  const error = new Error(message);
  error.statusCode = 404;
  return error;
}

// browser-jobs lane: a run's tools whose outward steps go one at a time per site (agent-runner.mjs, so the agent's own
// process uses the same).
export { OUTWARD_TOOLS, oneSendPerSite } from "./agent-runner.mjs";

// site-guard lane (change 4): the sites a job's run would open in the site browser, as the broker keys its site
// stops (registrable domain, else host and port). A research-slot run opens none; a person or a job with no targets
// in the browser slot searches on the cell's own sites.
export function jobSites(job, slot, allowedOrigins = []) {
  if (slot === "research") return [];
  const keys = new Set();
  const add = (url) => { const key = siteKeyOf(url); if (key) keys.add(key); };
  for (const target of job.targets ?? []) {
    if (target.kind === "profile_url") add(target.canonicalUrl);
    else if (target.kind === "site") add(target.origin);
    else allowedOrigins.forEach(add);
  }
  if ((job.targets ?? []).length === 0) allowedOrigins.forEach(add);
  return [...keys];
}

// The words a request waiting on a site stop shows (the chat shows the stop's own reason from site_stopped).
export function siteWaitText(stop) {
  return `Waiting: ${stop.reason} It starts by itself when the stop ends, or when you tap Try again now.`;
}

// The words a queued request shows at once (the chat shows them). named-agents lane: a browser request that waits for
// another agent's run names that agent ("Waiting: Agent 1 is using the browser"). run-queue lane: plain words for what
// it waits for (the browser, or the most requests at once) and that it starts by itself; no ids, no slot words.
// `before`: the requests waiting before it in its slot; `running`: the runs that fill its slot now (0 when it has a free
// place and waits for something else, such as a stop: then it never says another request runs, Codex review RQ-03);
// `most`: that is the most the cell runs at once.
export function queuedText(before, holder = null, { slot = "browser", running = 1, most = false } = {}) {
  if (holder) {
    return `Waiting: ${holder} is using the browser${before > 0 ? ` (${before + 1} before it)` : ""}. It starts by itself; you can cancel it until then.`;
  }
  if (running <= 0) return `Waiting${before > 0 ? ` (${before} before this one)` : ""}. It starts by itself when your agent can go on.`;
  const more = before > 0 ? `, and ${before} more ${before > 1 ? "wait" : "waits"} before this one` : "";
  const end = (when) => ` It starts by itself${before > 0 ? "." : ` ${when}.`}`;
  // browser-jobs: the plan runs several browser jobs at once and all of them are going.
  if (slot === "browser" && running > 1) return `Waiting for the browser: ${running} jobs are using it, the most your plan runs at once${more}.${end("when one of them ends")}`;
  if (slot === "browser") return `Waiting for the browser: another job is using it${more}.${end("when that one ends")}`;
  if (running > 1) return `Waiting: ${running} other requests are running${most ? ", the most at once" : ""}${more}.${end("when one of them ends")}`;
  return `Waiting: another request is running${more}.${end("when that one ends")}`;
}

// paused-holds lane (Codex review PH-01): a run record's model money, the only money its cap bounds.
function modelCostUsd(record) {
  return Number((record?.result?.usage ?? record?.usage)?.modelCostUsd) || 0;
}

// paused-holds lane: the words a browser request shows while the browser is held by a run that waits for the customer
// (`wait`: a pause, a help wait, a card). Such a run never ends by itself, so the words name it (`quote`: the start of the
// customer's own words for it; `agent`: another agent's name) and say what frees the browser.
// input-bridge (BUGS NB5): `choice`, the chat shows that sign-in's own Finish it and Start this one instead: one short line.
export function holderWaitText(wait, { quote = null, agent = null, before = 0, choice = false } = {}) {
  const words = typeof quote === "string" ? quote.replace(/\s+/g, " ").trim() : "";
  const named = words ? ` "${words.length > 50 ? `${words.slice(0, 50).trimEnd()}…` : words}"` : "";
  const whose = agent ? `${agent}'s` : "your";
  const more = before > 0 ? `, and ${before} more ${before > 1 ? "wait" : "waits"} before this one` : "";
  if (choice && wait === "help_handback") return agent ? `${agent}'s earlier sign-in${named} is still open.` : `An earlier sign-in${named} is still open.`;
  if (wait === "customer_pause") return `Waiting for the browser: ${whose} paused request${named} holds it${more}. Resume or stop that one to free the browser.`;
  if (wait === "customer_answer") return `Waiting for the browser: ${whose} request${named} waits for your answer on its card${more}. Answer the card or stop that one to free the browser.`;
  return `Waiting for the browser: ${whose} request${named} waits for you on the live screen${more}. Hand the screen back or stop that one to free the browser.`;
}

export class CellAgentHost {
  constructor({
    tenantId, stateRoot, eventLog, runner, customer, agentBroker, limits, limitsFor = null, id = defaultId,
    allowedOrigins = [], brokerRetryMs = 1000, fixtureSites = [], resolvesPublic = null, httpsAvailable = null, researchSlot = false, agents = null,
    moveWaitMs = MOVE_WAIT_MS, moveCheckMs = MOVE_CHECK_MS, summaries = null, orders = null, allowWaitMs = ALLOW_WAIT_MS, brainChanges = null, tables = null,
    learn = null, mission = null, starters = null, titles = null,
    stopCallMs = BROKER_CALL_MS, researchRuns = RESEARCH_RUNS, timeZone = null, browserJobs = null, agentProfiles = false,
    // trust-small item 2: the jobs a test login started (TestLoginJobs); null: a test login's request is refused.
    testLoginJobs = null,
    // browser-default lane: how often a help wait's page is looked at (0: never; the customer's Done only).
    helpLookMs = HELP_LOOK_MS,
  }) {
    this.testLoginJobs = testLoginJobs;
    this.helpLookMs = helpLookMs;
    // browser-jobs lane: how many browser jobs at once now (the plan's, read at each use; a test may pass a number).
    this.browserJobs = typeof browserJobs === "number" ? () => browserJobs : typeof browserJobs === "function" ? browserJobs : () => browserJobsOf(readPlan(stateRoot));
    // The tab in front (a tab key, see tabKeyOf): the live screen shows it, and the customer's taps and control go to it.
    // agent-browsers: "agent:<id>" is an agent's own tab, "extra:<place>" one more tab of a place's job.
    this.front = HOME_A1;
    this.fronting = 0;                     // tabs being brought to the front now (Codex BJ-06)
    // Each extra browser place's own tab (a BrowserSession from openJobTab, set by the factory), by place.
    this.tabs = new Map();



    this.agentTabs = new Map();
    this.placeTabs = new Map();
    // The agent the customer looks at in the chat (POST /browser/view; the last device to say wins), or null: the live
    // screen follows it, and another agent's run never takes the front from it (Jev front_follows_view 0.85).
    this.viewing = null;
    this.customerOn = false;
    // agent-browsers part 2: the tenant's agent-profiles flag, and the agents' own profiles (an AgentProfiles from
    // packages/browser, set by the factory; null: no agent has its own sign-ins).
    this.agentProfiles = agentProfiles === true;
    this.profileTabs = null;
    this.openJobTab = null;
    // One send at a time per site, across browser jobs (Jev same_site_send cell_mutex, 0.30: my call).
    this.sendLocks = new Map();
    // Lane routines: the customer's zone (config.json timeZone), the zone a routine's times are in.
    this.timeZone = timeZone;
    // shopping lane slice 2: the customer's confirmed orders (orders.mjs), or null (no order records, no recentOrders).
    this.orders = orders;
    this.moveWaitMs = moveWaitMs;
    this.moveCheckMs = moveCheckMs;
    // chat-context lane: the agents' rolling summaries (chat-summary.mjs). Absent: no summary and no searchChat scope.
    this.summaries = summaries;
    // history lane: the longest an "Allow?" card waited (decision 48: no card is shown any more; kept for callers).
    // point-at-page: what the customer pointed at in the pane, each good for one message (points.mjs), and the point read
    // going on now (a run's start or resume waits for it: review f6).
    this.points = new PointStore({ stateRoot });
    // show-me-once: the one recording of the customer's steps on the agent's tab (memory only), and their saved skills.
    this.showRecorder = new ShowRecorder();
    this.shownSkills = new ShownSkillStore({ stateRoot });
    this.pointReading = null;
    this.allowWaitMs = allowWaitMs;
    // stuck-jobs (review F4): the longest a Stop waits on the broker for an approval card's rejection.
    this.stopCallMs = stopCallMs;
    this.brainChanges = brainChanges;
    // lane memory-learns: the learn pass (learn.mjs LearnPass), after each run's end. Absent: nothing is learned.
    this.learn = learn;
    // lane onboarding-mission: the welcome's mission rewrite (mission.mjs MissionWriter). Absent: the fixed line stays.
    this.mission = mission;
    // drawer-tasks: makes the task-title writer over this host's chat store (task-title.mjs); absent: first-message names.
    this.titlesFor = titles;
    // blank-slate OM2: the welcome's three starter jobs (starters.mjs StarterWriter). Absent: the template cards.
    this.starters = starters;
    // tables lane (7h): the customer's tables (cellTables); a run's changes are announced at its end (counts only).
    this.tables = tables;
    this.relationships = tables?.relationships ?? null;
    this.tenantId = tenantId;
    // named-agents lane: the customer's named agents (conversations in this one cell), and which agent each job, run,
    // card and sign-in request belongs to. Every event appended to this log from here on carries its agent's id.
    this.agentIndex = indexAgents(eventLog);
    // An id seen in the log or the queue is never given to a new agent, even if agents.json was lost (review NA-05).
    // model-choice lane: an agent's pick counts only while the model is offered (modelChoices, set by openCellAgentHost).
    this.agents = agents ?? new AgentStore({ path: agentsPath(stateRoot), reserved: () => [...this.agentIndex.agentIds, ...this.queue.map((entry) => entry.agentId ?? FIRST_AGENT)],
      offered: (modelId) => this.modelChoices().some((choice) => choice.id === modelId) });
    this.agents.onHide = (id) => this.closeAgentTab(id);
    // agent-browsers part 2: an agent's own sign-ins, on per tenant by the agent-profiles flag (agentProfiles: true).
    // profiles-addon (decision 66): or by the plan (Plan 100, 200, or Plan 20's add-on), read at each use, so a plan
    // written by the sign-in site's worker takes effect with no restart, and a removed add-on ends at its day.
    this.agents.profiles = { allowed: () => this.profilesAllowed(), busy: (id) => this.agentInBrowser(id), changed: (id, on) => this.profileChanged(id, on) };
    // lane chats (7m): each agent's chats (chats.json for what the customer changed; the rest is read from the log). The
    // purge takes the chat's summary out at once (Codex review F5).
    this.chats = new ChatStore({ path: chatsPath(stateRoot), events: () => this.eventLog.after(0), agentCreatedAt: (id) => this.agents.get(id)?.createdAt ?? null,
      onPurge: (agentId, chatId) => this.summaries?.remove?.(convKey(agentId, chatId)) });
    // Message ids being admitted now, and the agent each goes to (review NA-01).
    this.admitting = new Map();
    this.allowedOrigins = allowedOrigins;
    // any-site lane: loopback sites a fixture cell accepts, and the public-address check for a pasted site.
    this.fixtureSites = fixtureSites.map((o) => new URL(o).origin);
    this.resolvesPublic = resolvesPublic;
    // R6: (hostname) => true when it answers a verified https handshake (httpsProbe); none: not checked.
    this.httpsAvailable = httpsAvailable;
    this.brokerRetryMs = brokerRetryMs;
    this.stateRoot = stateRoot;
    this.proofs = new ProofIndex(stateRoot);          // proof lane: GET /chat/proofs/<proofId>.png
    this.eventLog = eventLog;
    this.runner = runner;
    this.customer = customer;
    this.agentBroker = agentBroker;
    this.limits = limits;
    // The run limits for one job (research jobs get their own model caps); default: the same for all.
    this.limitsFor = limitsFor;
    this.id = id;
    // True when the cell has the web tools: a job with no targets then runs without the site browser, in the
    // research slot, next to a browser run. Without them such a job searches on the site: the browser slot.
    this.researchSlot = researchSlot;
    // Each slot place: null, { phase: "starting", jobId }, or the run's suspension (phase "resuming" while it resumes).
    // run-queue lane: the browser place, then one place per research run ("research" first, so one run looks as before).
    this.researchRuns = researchRunsOf(researchRuns);
    this.slotKeys = [...BROWSER_KEYS, ...Array.from({ length: this.researchRuns }, (_, i) => (i === 0 ? "research" : `research_${i + 1}`))];
    this.slots = Object.fromEntries(this.slotKeys.map((key) => [key, null]));
    // drive-it lane (slice 1): the research-slot run waiting to move to the browser slot ({ runId, jobId, resolve }), or
    // null. In memory only: after a crash the run restarts in the research slot and may ask again.
    // run-queue lane (Codex review RQ-01): several research runs may wait; the first to ask moves first.
    this.browserWaiters = [];
    // run-queue lane (Codex review RQ-02): the money cap each run going now was given, by job. Runs at once share what
    // is left on the plan: a new run gets what is left minus what the others may still spend. In memory only.
    this.runCaps = new Map();
    this.waitTimer = null;
    this.terminalPublications = new Map();
    // reject-reason: the customer's words on a reject, by proposal, until the run resumes and reads them once. In
    // memory only: after a restart the reject stands without them (the memory item still holds them).
    this.rejectReasons = new Map();
    // one-tap-job: per-job counts (taps, cards, one end report) kept at each run's end; the lines kept on each plan tap.
    this.jobMetrics = new JobMetrics(stateRoot);
    this.planKept = new Map();
    this.ready = false;
    this.deleting = false;   // lane trust: Delete everything is under way; nothing new starts
    // stuck-jobs (F2): when this process started (an update hold taken before it is void), and what waits for a hold to end.
    this.startedAt = Date.now();
    this.heldWork = [];
    this.heldTimer = null;
    // The site targets of each browser place's job (service counts), by place.
    this.siteOrigins = new Map();
    // The queue, oldest first, durable in conversations/queue.json: { slot, job, messageId, text, origin, refused }.
    // `starting` (in memory only) marks the entry being started; it can no longer be cancelled.
    // A research entry left from a cell that had the web tools goes to the browser slot when they are gone.
    this.queue = (readJson(this.queuePath())?.entries ?? [])
      .filter((entry) => entry?.job?.id && SLOTS.includes(entry.slot))
      .map((entry) => (entry.slot === "research" && !researchSlot ? { ...entry, slot: "browser" } : entry));
    for (const entry of this.queue) this.agentIndex.noteJob(entry.job.id, entry.agentId ?? FIRST_AGENT, entry.chatId ?? FIRST_CHAT);
    this.draining = null;
    this.drainAgain = false;
    this.drainTimer = null;
    // Runs this process restarted (decision 11): each is tried once, so a failed restart is published, not retried.
    this.relaunched = new Set();
    this.relaunchPending = new Set();
    // site-guard lane: the broker's site stops as last read, and the timer that wakes the queue when one ends.
    this.siteStops = [];
    this.siteTimer = null;
    // pane-direct (decision 24): the cell's hook, called with nothing awaited each time a run takes the site browser
    // (a new browser run, a sign-out, a run resuming): it cuts the customer's control session first. And the
    // browser's own switch for the customer's requests through the agent's tab (setCustomerUse), set by the factory.
    this.onBrowserTake = null;
    this.customerUseHook = null;
    // proxy-fallback lane: the rented home address (rented-address.mjs), or null when the cell has none.
    this.rentedAddress = null;
    // pane-direct (integrator review 3): does the customer hold the pane now (their control session is open)? Set by
    // the cell server. The saved-sign-in filler (lanes/saved-sign-in.md) must not run while it answers true.
    this.customerHoldsPane = () => false;
    // live-browser lane (st-muse-pause-live): is the customer using the live screen now (their control session open,
    // with their own input moments ago)? Set by the cell server. A browser run they did not just ask for in the chat
    // waits meanwhile and starts when they stop: no such run cuts their control.
    this.customerOnScreen = () => false;
    this.screenTimer = null;
    // first-minute (R-SC4): the browser restarts for a new language (restBrowser); no run takes it meanwhile.
    this.browserResting = false;
  }

  // first-minute (R-SC4, Codex review): the browser restarts only while no job holds it, and no run may take it until
  // `work` settles: browser places stay shut, then the queue is served. False (nothing done) when a job holds it.
  async restBrowser(work) {
    if (this.browserHeld() || this.browserResting || this.deleting) return false;
    this.browserResting = true;
    try {
      await work();
    } finally {
      this.browserResting = false;
      // pane-cold (BUGS MG3): the restart closed the agent's tab; a new one before any run, so the pane knows it.
      await this.reopenGoneTab?.({ waitMs: 20_000 });
      this.scheduleDrain();
    }
    return true;
  }

  // pane-direct: does a run drive the site browser now? Not while it waits for the customer (a help request).
  // The customer's input reaches the browser only when this is false. browser-jobs: the tab in front (the one the
  // customer's input reaches); a job driving its own tab behind it does not take the customer's control.
  browserDriven() {
    // Codex BJ-06: while a tab is being brought to the front, the tab receiving input is not known yet: nobody's.
    const place = this.frontPlace();
    return (place !== null && this.drives(place)) || this.fronting > 0;
  }

  // browser-jobs: does the run in this browser place drive its tab now (not waiting on the live screen or paused)? A
  // run waiting for a card's answer still counts (nothing may move its page meanwhile).
  drives(key) {
    const held = this.slots[key];
    return held != null && !(held.phase !== "resuming" && (held.wait === "help_handback" || held.wait === "customer_pause"));
  }

  // browser-tabs: a job holds the browser (driving it, or waiting for the customer there). Its tab is then shown.
  browserInUse() {
    return this.browserHeld();
  }

  // browser-jobs: any browser place held (a run, a wait or a sign-out).
  browserHeld() {
    return BROWSER_KEYS.some((key) => this.slots[key] != null);
  }

  // browser-jobs: the browser places the plan allows now (the first browserJobs() of BROWSER_KEYS; at least one).
  browserKeys() {
    const n = Number(this.browserJobs?.());
    return BROWSER_KEYS.slice(0, Number.isSafeInteger(n) ? Math.min(MAX_BROWSER_JOBS, Math.max(1, n)) : 1);
  }

  // browser-jobs: a place a new run may take: free, and (a browser place) within the plan's cap.
  placeOpen(key) {
    return this.slots[key] === null && (kindOfSlot(key) !== "browser" || (!this.browserResting && this.browserKeys().includes(key)));
  }

  // live-browser lane (st-muse-pause-live): the customer uses the live screen now. While it answers true the queue looks
  // again every ON_SCREEN_RECHECK_MS, so a waiting browser request starts soon after they stop (the server also wakes
  // the queue when their screen closes).
  onScreen() {
    let on = false;
    try { on = this.customerOnScreen() === true; } catch { on = false; }
    if (on && this.screenTimer === null) {
      this.screenTimer = setTimeout(() => { this.screenTimer = null; this.scheduleDrain(); }, ON_SCREEN_RECHECK_MS);
      this.screenTimer.unref?.();
    }
    return on;
  }

  // live-browser lane: the pause the customer holds now (its pauseId), or null.
  pausedId() {
    const key = this.pauseSlot();
    return key === null ? null : this.slots[key].pauseId ?? null;
  }

  // save-files F2: the page of the browser place a job holds now, or null (a job with no place: research).
  pageOfJob(jobId) {
    const key = BROWSER_KEYS.find((candidate) => jobId && this.slots[candidate]?.jobId === jobId) ?? null;
    return key === null ? null : this.sessionOf(key)?.page ?? null;
  }

  // agent-browsers: whose tab a browser place's job works in: { jobId, agentId, home }. `home`: the agent's own tab;
  // else (the agent's own tab is another job's of the same agent now) one more tab of that agent, closed when the job
  // ends. Decided once per job, the first time it is asked (takeBrowser asks when the job takes its place).
  placeTab(key) {
    const jobId = this.slots[key]?.jobId ?? null;
    if (!jobId || kindOfSlot(key) !== "browser") return null;
    const known = this.placeTabs.get(key);
    if (known?.jobId === jobId) return known;
    const agentId = this.agentIndex.jobAgent(jobId) ?? FIRST_AGENT;
    const taken = BROWSER_KEYS.some((other) => {
      const entry = other === key ? null : this.placeTabs.get(other);
      return entry && entry.jobId === this.slots[other]?.jobId && entry.agentId === agentId && entry.home;
    });
    const made = { jobId, agentId, home: !taken };
    this.placeTabs.set(key, made);
    return made;
  }

  // The tab key of a browser place's job ("agent:<id>" or "extra:<place>"); a place with no job: "browser" stands for
  // Agent 1's own tab (as before agents had tabs), any other has none (null). A tab key is its own tab key.
  tabKeyOf(key) {
    if (typeof key === "string" && (key.startsWith("agent:") || key.startsWith("extra:"))) return key;
    const tab = this.placeTab(key);
    if (tab) return tab.home ? `agent:${tab.agentId}` : `extra:${key}`;
    return key === "browser" ? HOME_A1 : null;
  }

  // The browser place whose job works in this tab now, or null (an agent's tab no run uses).
  placeOfTab(tabKey) {
    if (typeof tabKey !== "string") return null;
    if (tabKey.startsWith("extra:")) { const key = tabKey.slice(6); return this.placeTab(key)?.home === false ? key : null; }
    return BROWSER_KEYS.find((key) => { const tab = this.placeTab(key); return tab?.home === true && `agent:${tab.agentId}` === tabKey; }) ?? null;
  }

  // The browser place in front (its job's tab is the one in front), or null.
  frontPlace() {
    return this.placeOfTab(this.front);
  }

  // browser-jobs: for callers and tests: the place in front, else the tab key in front ("browser": Agent 1's own tab).
  get frontKey() {
    return this.frontPlace() ?? (this.front === HOME_A1 ? "browser" : this.front);
  }

  // The tab of a tab key now, or null when it has none.
  tabSession(tabKey) {
    if (tabKey === HOME_A1) return this.session ?? null;
    if (typeof tabKey !== "string") return null;
    if (tabKey.startsWith("agent:")) return this.agentTabs.get(tabKey.slice(6))?.session ?? null;
    if (tabKey.startsWith("extra:")) return this.tabs.get(tabKey.slice(6))?.session ?? null;
    return null;
  }

  // browser-jobs: the tab of a browser place now (or of a tab key), or null when it has none.
  sessionOf(key) {
    return this.tabSession(this.tabKeyOf(key));
  }

  // agent-browsers: an agent's own tab, opened the first time (Agent 1's is the session's own tab).
  // agent-browsers part 2: an agent with its own sign-ins gets its tab in its own profile (openProfileTab).
  agentTab(agentId) {
    if (agentId === FIRST_AGENT || typeof this.openJobTab !== "function") return Promise.resolve(this.session);
    let tab = this.agentTabs.get(agentId);
    // profiles-addon: its own profile's tab, open when the plan stopped allowing it (the add-on's end day): closed, its
    // sign-ins saved, and the next one is refused (openTabOf), never reused.
    if (tab?.own && !this.agents.ownProfile(agentId)) {
      this.agentTabs.delete(agentId);
      if (this.front === `agent:${agentId}`) { this.front = HOME_A1; this.setCustomerUse(false); this.frontOwnTab(); }
      void tab.opening.then((session) => session.close()).catch(() => {});
      if (this.profileTabs?.open().includes(agentId)) void this.profileTabs.close(agentId).catch(() => {});
      tab = null;
    }
    if (!tab) {
      tab = { opening: this.openTabOf(agentId), session: null, own: this.agents.ownProfile(agentId) };
      this.agentTabs.set(agentId, tab);
      tab.opening.then((session) => { tab.session = session; this.keepFront(`agent:${agentId}`); }, () => { if (this.agentTabs.get(agentId) === tab) this.agentTabs.delete(agentId); });
    }
    return tab.opening;
  }

  // agent-browsers: a new tab comes to the front by itself in Chromium; when it is not the tab meant to be in front, the
  // one meant to be comes back (a tab opened behind never takes the live screen).
  keepFront(opened) {
    if (this.front !== opened) void this.frontOwnTab();
  }

  // agent-browsers: a deleted agent's own tab closes (never while one of its jobs still works in it).
  // agent-browsers part 2: its own profile's sign-ins are saved and its profile closed (an Undo brings them back).
  closeAgentTab(agentId, { keepView = false } = {}) {
    const tab = this.agentTabs.get(agentId);
    // Codex review (part 2): nor while a second job of the agent works in one more tab of its profile.
    if (this.placeOfTab(`agent:${agentId}`) !== null || this.agentInBrowser(agentId)) return false;
    if (this.profileTabs?.open().includes(agentId)) void this.profileTabs.close(agentId).catch(() => {});
    if (!tab) return false;
    this.agentTabs.delete(agentId);
    if (this.viewing === agentId && !keepView) this.viewing = null;
    if (this.front === `agent:${agentId}`) { this.front = HOME_A1; this.setCustomerUse(false); this.frontOwnTab(); }
    void tab.opening.then((session) => session.close()).catch(() => {});
    return true;
  }

  // agent-browsers part 2: a new tab for this agent: in its own profile when it has its own sign-ins, else in the
  // customer's profile (the cell's one browser context).
  // Codex review (part 2): an agent set to its own sign-ins whose profile cannot be had now (the flag went off) gets no
  // tab at all, never one with the customer's sign-ins.
  openTabOf(agentId) {
    if (!this.agents.wantsOwnProfile(agentId)) return this.openJobTab();
    if (this.agents.ownProfile(agentId) && this.profileTabs) return this.profileTabs.tab(agentId);
    return Promise.reject(new Error(PROFILE_UNAVAILABLE_TEXT));
  }

  // profiles-addon: the tenant's flag, or its plan now (a plan that cannot be read gives nothing).
  profilesAllowed() {
    if (this.agentProfiles === true) return true;
    try { return profilesByPlan(readPlan(this.stateRoot)); } catch { return false; }
  }

  // agent-browsers part 2: does this agent use the browser now (a job of its holds a browser place)? Its sign-ins do not
  // change then.
  agentInBrowser(agentId) {
    return BROWSER_KEYS.some((key) => this.slots[key]?.jobId && this.agentIndex.jobAgent(this.slots[key].jobId) === agentId);
  }

  // agent-browsers part 2: an agent's sign-ins were switched: its tab (of the other profile) closes and opens again in
  // the right one when it is looked at. Off forgets its own sign-ins (they are removed from the cell).
  profileChanged(agentId, on) {
    const viewed = this.viewing === agentId;
    if (!this.closeAgentTab(agentId, { keepView: true }) && this.agentInBrowser(agentId)) return;
    // Off: forgotten in turn after the close's save (agentProfiles runs one step at a time per agent).
    if (!on) void this.profileTabs?.close(agentId, { forget: true }).catch(() => {});
    if (viewed) void this.viewAgent(agentId, this.viewingChat).catch(() => false);
  }

  // agent-browsers part 2: every open own profile's sign-ins written now (after a run, every PROFILE_SAVE_MS, before a
  // stop), and saved sign-ins of agents no longer stored removed.
  async saveProfiles() {
    if (!this.profileTabs) return;
    for (const agentId of this.profileTabs.open()) await this.profileTabs.save(agentId).catch(() => false);
  }
  pruneProfiles() {
    const dir = profilesDir(this.stateRoot);
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    const stored = new Set(this.agents.agents.map((agent) => agent.id));
    for (const name of names) {
      const id = name.replace(/\.json$/, "");
      if (name.endsWith(".json") && !stored.has(id)) { try { rmSync(join(dir, name), { force: true }); } catch { /* next time */ } }
    }
  }

  // browser-jobs: the tab a run's tools open on: its place's own tab, opened for it the first time (one at a time per
  // place). Codex BJ-04: a job that holds no browser place gets no tab at all (never another job's), and a run whose
  // place was given up while its tab opened gets none either (the tab is closed first).
  // agent-browsers: a job works in its agent's own tab (never another agent's), or in one more tab of that agent's when
  // the agent's own tab is another of its jobs' now.
  async tabForJob(jobId) {
    const keyOf = () => BROWSER_KEYS.find((candidate) => jobId && this.slots[candidate]?.jobId === jobId) ?? null;
    const key = keyOf();
    if (key === null) throw new Error("this job holds no tab of the site browser now");
    const placed = this.placeTab(key);
    if (typeof this.openJobTab !== "function") return this.session;
    if (placed?.home !== false) {
      const session = await this.agentTab(placed?.agentId ?? FIRST_AGENT);
      // The agent's own tab stays open for the agent when its job gave up meanwhile.
      if (keyOf() !== key) throw new Error("this job gave up its tab of the site browser");
      return session;
    }
    let tab = this.tabs.get(key);
    if (!tab) {
      tab = { opening: this.openTabOf(placed.agentId), session: null };
      this.tabs.set(key, tab);
      tab.opening.then((session) => { tab.session = session; this.keepFront(`extra:${key}`); }, () => { if (this.tabs.get(key) === tab) this.tabs.delete(key); });
    }
    const session = await tab.opening;
    if (this.tabs.get(key) !== tab || keyOf() !== key) {
      if (this.tabs.get(key) === tab) this.tabs.delete(key);
      await Promise.resolve(session.close()).catch(() => {});
      throw new Error("this job gave up its tab of the site browser");
    }
    return session;
  }

  // browser-jobs: an extra place's tab closes when its run ends (no blank tab is left in the customer's pane).
  closeTab(key) {
    const tab = this.tabs.get(key);
    if (!tab) return;
    this.tabs.delete(key);
    void tab.opening.then((session) => session.close()).catch(() => {});
  }

  // browser-jobs: the job tabs, for the pane (which tab is whose): { key, jobId, label, page, front, driven } for each
  // browser place with a tab. `label`: the start of the customer's own words for its job (null: no job there now).
  // agent-browsers: also each agent's own tab no job uses now (key "agent:<id>"; Agent 1's is "browser" while no job
  // works in it), and `agentId` on every one.
  jobTabs() {
    const frontPage = this.frontPage();
    const used = new Set();
    const placed = BROWSER_KEYS.flatMap((key) => {
      const jobId = this.slots[key]?.jobId ?? null;
      if (jobId === null && (key !== "browser" || this.placeOfTab(HOME_A1) !== null)) return [];
      const tabKey = this.tabKeyOf(key);
      const page = this.tabSession(tabKey)?.page ?? null;
      if (!page) return [];
      used.add(tabKey);
      const agentId = this.placeTab(key)?.agentId ?? FIRST_AGENT;
      return [{ key, jobId, agentId, label: jobId ? this.jobLabel(jobId) : null, page, front: page === frontPage, driven: this.drives(key) }];
    });
    const idle = [FIRST_AGENT, ...this.agentTabs.keys()].flatMap((agentId) => {
      const tabKey = `agent:${agentId}`;
      const page = used.has(tabKey) ? null : this.tabSession(tabKey)?.page ?? null;
      return page ? [{ key: tabKey, jobId: null, agentId, label: null, page, front: page === frontPage, driven: false }] : [];
    });
    return [...placed, ...idle];
  }

  // browser-jobs: a job's name in the pane: the start of the customer's message that started it, or null.
  jobLabel(jobId) {
    const messageId = `msg_${String(jobId ?? "").slice(4)}`;
    const text = this.eventLog.after(0).findLast((event) => event.type === "customer_message" && event.messageId === messageId)?.text;
    return typeof text === "string" && text.trim() ? clipLine(text, 32) : null;
  }

  // browser-jobs: the customer brought a job's tab to the front in the pane (by its page): their taps and control now go
  // there. False when the tab is no job's or its run drives it (the customer never acts on a page a run is driving).
  frontTo(page) {
    const found = this.jobTabs().find((tab) => tab.page === page) ?? null;
    if (found === null || found.driven) return false;
    this.front = this.tabKeyOf(found.key);
    this.setCustomerUse(true);
    return true;
  }

  // agent-browsers: the tab that shows an agent now: a job of its waiting for the customer, else its own tab, else one
  // more tab of a job of its; null when it has no tab yet.
  agentViewKey(agentId, chatId) {
    const places = BROWSER_KEYS.filter((key) => this.placeTab(key)?.agentId === agentId && this.sessionOf(key));
    if (chatId !== undefined) {
      const task = places.find((key) => this.slots[key]?.jobId && this.agentIndex.jobChat(this.slots[key].jobId) === chatId);
      if (task) return this.tabKeyOf(task);
      // Never fall through to another task of this agent.
      const own = `agent:${agentId}`;
      return !places.some((key) => this.slots[key]?.jobId && this.tabKeyOf(key) === own) && this.tabSession(own) ? own : null;
    }
    const waiting = places.find((key) => !this.drives(key));
    if (waiting) return this.tabKeyOf(waiting);
    if (this.tabSession(`agent:${agentId}`)) return `agent:${agentId}`;
    return places.length ? this.tabKeyOf(places[0]) : null;
  }

  // agent-browsers: the customer looks at this agent in the chat: its tab comes to the front of the live screen (its
  // own tab is opened, blank, the first time), so the screen never shows another agent's work. The customer's control
  // follows to it when no run drives it. False for an agent the chat does not show.
  async viewAgent(agentId, chatId) {
    if (typeof agentId !== "string" || this.agents.get(agentId) === null) return false;
    if (chatId !== undefined && (typeof chatId !== "string" || this.chats.get(agentId, chatId) === null)) return false;
    const generation = this.viewGeneration = (this.viewGeneration ?? 0) + 1;
    this.viewing = agentId;
    this.viewingChat = chatId;
    if (this.agentViewKey(agentId, chatId) === null) {
      try { await this.agentTab(agentId); } catch { return false; }
      if (this.viewGeneration !== generation) return true;
    }
    const key = this.agentViewKey(agentId, chatId);
    if (key === null) return false;
    // Logical selection can match while Chromium shows another tab (after stop/recovery).
    // frontOwnTab gates input through fronting while preserving customer intent.
    if (key === this.front) {
      await this.frontOwnTab();
      return true;
    }
    {
      const on = this.customerOn;
      this.front = key;
      this.setCustomerUse(false);
      await this.frontOwnTab();
      // Asked again once the tab is in front (Codex BJ-06: nobody's input while it comes), unless the front moved since.
      if (this.viewGeneration === generation && this.front === key) this.setCustomerUse(on);
    }
    return true;
  }

  // browser-jobs: one outward step at a time on a site, across browser jobs: `run` goes when the step before it on the
  // same site ended. The broker's pace already spaces two actions of the tenant; this keeps two sends from ever
  // overlapping in two tabs (a claim, its click and its check).
  withSiteSend(site, run) {
    const key = typeof site === "string" && site ? site : "";
    const before = this.sendLocks.get(key) ?? Promise.resolve();
    const mine = before.then(run, run);
    const settled = mine.then(() => {}, () => {});
    this.sendLocks.set(key, settled);
    void settled.then(() => { if (this.sendLocks.get(key) === settled) this.sendLocks.delete(key); });
    return mine;
  }

  // pane-direct: the slot whose run the customer paused (it waits like a help wait), or null.
  pauseSlot() {
    return this.slotKeys.find((key) => {
      const held = this.slots[key];
      return held && held.phase !== "resuming" && held.wait === "customer_pause";
    }) ?? null;
  }

  // pane-direct: the customer clicked the browser while a run drives it. The run stops at its next safe step (never
  // inside a tool call, so never inside an outward action) and waits like a help wait. { state: "pausing" } while it
  // gets there, { state: "paused", pauseId } once it waits, or null when nothing can pause: no browser run, a run that
  // waits for a card's answer (the card decides; nothing moves meanwhile) or for a sign-in (the browser is already
  // the customer's), a sign-out, or a run not yet started.
  // agent-process: the runner may be in its own process, so its answer is awaited; the place is read again after it.
  async requestPause() {
    const front = this.frontPlace();
    const held = front === null ? null : this.slots[front];
    if (held == null) return null;
    if (held.wait === "customer_pause" && held.phase !== "resuming") return { state: "paused", pauseId: held.pauseId };
    if (held.wait && held.phase !== "resuming") return null;
    if (!held.runId || held.phase === "signing-out" || typeof this.runner.requestPause !== "function") return null;
    const pauseId = held.pauseRequested ?? this.id("pause");
    if (!(await this.runner.requestPause(held.runId, pauseId))) return null;
    const now = this.slots[front];
    if (now?.runId !== held.runId) return null;
    if (now.wait === "customer_pause" && now.phase !== "resuming") return { state: "paused", pauseId: now.pauseId };
    this.slots[front] = { ...now, pauseRequested: pauseId };
    return { state: "pausing" };
  }

  // pane-direct: the customer lets the paused run go on (the pill, or a chat message: `note` is its text, which the
  // run reads once). The customer's control ends first (resumeSuspension takes the browser). False when nothing is
  // paused.
  resumePause({ via = "pill", note = "", pointed = null, pauseId = null } = {}) {
    const paused = this.slotKeys.filter((key) => {
      const held = this.slots[key];
      return held?.wait === "customer_pause" && held.phase !== "resuming";
    });
    // An explicit identity never falls back. Legacy callers may resume only an unambiguous pause.
    const key = pauseId === null ? (paused.length === 1 ? paused[0] : null)
      : paused.find((key) => this.slots[key].pauseId === pauseId) ?? null;
    if (key === null) return false;
    this.refuseWhileHeld();
    const suspension = this.slots[key];
    const owner = { key, jobId: suspension.jobId, runId: suspension.runId };
    void this.resumeSuspension(suspension, "resumed", { via, note, ...(pointed ? { pointed } : {}) }).catch((error) => this.failRun(error, owner));
    return true;
  }

  // point-at-page: the element under the customer's point (POST /live/point), one read at a time, never while a run drives
  // the browser (asked again when its turn comes), and only on a page that stayed the same visit through the read and
  // for NAV_QUIET_MS before it (review f2: the pane may still have shown the page before). { element, generation } or { code }.
  async readPoint(point) {
    const read = async () => {
      if (this.browserDriven() || typeof this.pointAt !== "function") return { code: "agent_working" };
      const generation = this.pageGeneration?.() ?? 0;
      if (Date.now() - (this.lastNavigationAt?.() ?? 0) < NAV_QUIET_MS) return { code: "page_changed" };
      const found = await this.pointAt(point);
      if (found.code) return found;
      if ((this.pageGeneration?.() ?? 0) !== generation) return { code: "page_changed" };
      return { element: found.element, generation };
    };
    const before = this.pointReading ?? Promise.resolve();
    const mine = before.then(read, read);
    const settled = mine.then(() => {}, () => {});
    this.pointReading = settled;
    void settled.then(() => { if (this.pointReading === settled) this.pointReading = null; });
    return mine;
  }

  // pane-direct: a run takes the site browser: the customer's control ends first, and the gate is the run's.
  // browser-jobs: `key` is the run's place. Its tab comes to the front, unless another job waits for the customer on
  // the live screen (a sign-in, a pause): that one keeps the front and the customer's control, and this run works in its
  // own tab behind it.
  // agent-browsers: nor while the customer looks at another agent in the chat: that agent's tab keeps the front.
  takeBrowser(key = "browser") {
    const agentId = this.placeTab(key)?.agentId ?? FIRST_AGENT;
    const otherView = this.viewing !== null && (this.viewing !== agentId || (this.viewingChat !== undefined && this.agentIndex.jobChat(this.slots[key]?.jobId) !== this.viewingChat)) && this.agentViewKey(this.viewing, this.viewingChat) !== null;
    if (otherView || BROWSER_KEYS.some((other) => other !== key && this.slots[other] !== null && !this.drives(other))) {
      // The run's own tab is the run's alone, whatever the customer did there before (their control stays on the other).
      const page = this.sessionOf(key)?.page;
      if (page) { try { this.customerUseHook?.(false, page); } catch { /* no browser attached */ } }
      return;
    }
    try { this.onBrowserTake?.(); } catch { /* the hook never stops a run */ }
    // show-me-once: a run's own steps are never the customer's: a recording stops listening (its steps stay).
    void this.showRecorder.stop("run").catch(() => {});
    this.front = this.tabKeyOf(key);
    this.setCustomerUse(false);
    // The customer may have left another tab in front: the run's own tab shows (the pane shows what the run reads).
    this.frontOwnTab();
  }

  // The front place's tab to the front. Also after a customer's tab step that was already on its way when a run took
  // the browser (browser-tabs, review: the step lands after takeBrowser's own call). Settles when the tab is in front.
  // agent-browsers (Codex review): two such steps may end out of order; each one, once its tab is in front, brings the
  // tab meant to be in front now (when the front moved meanwhile), so the screen never stays on a tab the host does not
  // count as in front (a driven tab the customer's control would then be let at).
  frontOwnTab() {
    this.fronting = (this.fronting ?? 0) + 1;
    const pageNow = () => this.tabSession(this.front)?.page ?? this.session?.page;
    const step = async () => {
      for (let tries = 0; tries < 3; tries++) {
        const page = pageNow();
        try { await page?.bringToFront?.(); } catch { /* the tab went away */ }
        if (pageNow() === page) return;
      }
    };
    return step().finally(() => { this.fronting -= 1; });
  }

  // browser-jobs: the page of the tab in front (the live screen's, the customer's point's).
  frontPage() {
    return this.tabSession(this.front)?.page ?? this.session?.page ?? null;
  }

  // browser-jobs: a browser place's run ended or moved on: its tab closes (an extra place), and when it was in front,
  // the front goes to a job waiting for the customer, else to another job going, else to the session's own tab.
  // agent-browsers: an agent's own tab stays (its view stays on its last page); one more tab of a job closes. The front
  // stays on the agent's own tab when that agent is the one looked at (or nobody said which), else goes to the agent
  // looked at, else as before.
  leavePlace(key) {
    this.siteOrigins.delete(key);
    const placed = this.placeTabs.get(key);
    const tabKey = placed ? (placed.home ? `agent:${placed.agentId}` : `extra:${key}`) : key === "browser" ? HOME_A1 : null;
    this.placeTabs.delete(key);
    if (placed && this.profileTabs?.open().includes(placed.agentId)) void this.profileTabs.save(placed.agentId).catch(() => false);
    this.closeTab(key);
    if (tabKey === null || this.front !== tabKey) return;
    const held = BROWSER_KEYS.filter((other) => other !== key && this.slots[other] !== null);
    const waiting = held.find((other) => !this.drives(other)) ?? null;
    const stays = tabKey.startsWith("agent:") && this.tabSession(tabKey) && (this.viewing === null ? waiting === null && held.length === 0 : `agent:${this.viewing}` === tabKey);
    if (stays) { this.setCustomerUse(false); return; }
    const view = this.viewing === null ? null : this.agentViewKey(this.viewing, this.viewingChat);
    const next = waiting ?? held[0] ?? null;
    this.front = view ?? (next === null ? HOME_A1 : this.tabKeyOf(next));
    this.setCustomerUse(false);
    this.frontOwnTab();
  }

  // ops-hardening (reconnect): /health's chromium answer is whether the agent's own page answers, not only whether
  // Chromium's port does. A page that does not, while no run holds the site browser and the customer does not hold
  // the pane, is reopened first (a Chromium
  // that supervisord restarted), so the cell heals between runs instead of failing the next one.
  async browserAnswers() {
    const session = this.session;
    if (typeof session?.answers !== "function") return false;
    if (await session.answers(1500)) return true;
    // Review f6: nor while the customer holds the pane (their sign-in or unsaved work is on that page).
    if (this.slots.browser !== null || this.customerHoldsPane() || typeof session.ensure !== "function") return false;
    try { await session.ensure({ waitMs: 3000, answerMs: 1500 }); } catch { return false; }
    return session.answers(1500);
  }

  // pane-cold (BUGS MG3): the tab in front went with a browser that restarted (a new language, a crash) and nothing
  // reopened it before a run, so the pane could not open an address (Tallis's tab not known). A gone tab holds nothing
  // of the customer's, so it is reopened (a new blank tab: nothing closed or typed into) while no job holds the browser
  // (a run reopens its own) and the browser is not resting; also while the customer holds the pane. A tab that is still
  // there, even one that hangs, is left as it is (browserAnswers, review f6). True when a new tab was made.
  // native-browse (BUGS MG5, vmtest): after a restart the old connection may still say the tab is there while reading it
  // fails "Target page, context or browser has been closed". `closed`: such an error was seen, so the tab is renewed
  // although alive() says yes (ensure() asks the page itself and reconnects when it does not answer).
  async reopenGoneTab({ waitMs = 5000, closed = false } = {}) {
    const session = this.tabSession(this.front) ?? this.session;
    if (typeof session?.alive !== "function" || typeof session.ensure !== "function" || (!closed && session.alive())) return false;
    // MG5: a closed tab is renewed also under a job that holds the browser but does not drive it (it waits for the
    // person, a sign-in): nothing of the job's is in a closed tab, and nobody else reopens it while it waits.
    if (this.browserResting || this.deleting || (this.browserHeld() && (!closed || this.browserDriven()))) return false;
    try { return (await session.ensure({ waitMs })) === true; } catch { return false; }
  }

  // pane-direct: the customer's own requests pass the agent's tab only while they hold the screen and no run drives.
  // browser-jobs: only the tab in front ever takes them; every other job tab is the agent's alone.
  // agent-browsers: every agent's own tab too; the customer's wish is kept for a tab that comes to the front later.
  setCustomerUse(on) {
    this.customerOn = on === true;
    const keys = new Set([HOME_A1, ...BROWSER_KEYS.map((key) => this.tabKeyOf(key)), ...[...this.agentTabs.keys()].map((id) => `agent:${id}`)]);
    keys.delete(null);
    for (const tabKey of keys) {
      const page = this.tabSession(tabKey)?.page;
      if (!page && tabKey !== HOME_A1) continue;
      try { this.customerUseHook?.(tabKey === this.front && on === true && !this.browserDriven(), page); } catch { /* no browser attached */ }
    }
  }

  // files-2 slice 3: the run that holds the site browser now ({ runId, jobId }), or null. A download is kept only then.
  browserRun() {
    const held = this.slots.browser;
    return held && held.jobId ? { runId: held.runId ?? null, jobId: held.jobId } : null;
  }

  // Any run waiting or active (the browser slot first). For callers that only need "is anything going".
  get current() {
    return this.slotKeys.map((key) => this.slots[key]).find(Boolean) ?? null;
  }

  slotFor(job) {
    // Targetless action requests gather their saved list in the browser, just as their action model does.
    if (modelJobClass(job) === "act") return "browser";


    if (job.targets.length === 0 && mentionsSignedInSite(job.text, this.allowedOrigins)) return "browser";
    return this.researchSlot && job.targets.length === 0 ? "research" : "browser";
  }

  // The slot a run belongs to: the one holding its job, else its run record's flag (a restart), else browser.
  slotKeyOf(jobId) {
    for (const key of this.slotKeys) if (jobId && this.slots[key]?.jobId === jobId) return key;
    const record = jobId ? this.runRecords().find((candidate) => candidate.jobId === jobId) : null;
    // run-queue lane: a free research place, so a restarted run never takes the place of one already there.
    return record?.pageless === true ? (this.freeKey("research") ?? "research") : "browser";
  }

  ownerOf(jobId, runId) {
    return { key: this.slotKeyOf(jobId), jobId, runId };
  }

  // Frees the owner's slot if it still holds that run, then lets the queue move.
  // drive-it lane: the slot that holds it now, which is not the slot it started in after a move to the browser.
  release(owner) {
    const key = owner ? this.slotHolding(owner) : null;
    if (key) {
      if (this.slots[key]?.jobId) this.runCaps.delete(this.slots[key].jobId);
      this.slots[key] = null;
      if (kindOfSlot(key) === "browser") this.leavePlace(key);
    }
    this.scheduleDrain();
  }

  // The slot that holds this owner's job or run (its own key first), or null.
  slotHolding(owner) {
    const holds = (key) => {
      const held = this.slots[key];
      return !!held && ((owner.jobId && held.jobId === owner.jobId) || (owner.runId && held.runId === owner.runId));
    };
    return [owner.key, ...this.slotKeys].find((key) => this.slotKeys.includes(key) && holds(key)) ?? null;
  }

  // run-queue lane: the first free place of a kind ("browser" or "research"), or null when all are taken.
  freeKey(kind) {
    return this.slotKeys.find((key) => kindOfSlot(key) === kind && this.placeOpen(key)) ?? null;
  }

  // run-queue lane: the research place that holds this job, or null.
  researchKeyOf(jobId) {
    return this.slotKeys.find((key) => kindOfSlot(key) === "research" && jobId && this.slots[key]?.jobId === jobId) ?? null;
  }

  // QA QT2 (round 2): the browser place that holds this job, or null.
  browserKeyOf(jobId) {
    return this.slotKeys.find((key) => kindOfSlot(key) === "browser" && jobId && this.slots[key]?.jobId === jobId) ?? null;
  }

  // The research run waiting longest to move to the browser, or null.
  get browserWaiter() {
    return this.browserWaiters[0] ?? null;
  }

  // drive-it lane (slice 1): a research-slot run asks for the site browser (needBrowser). The same run moves to the
  // browser slot (Jev 0.98: move the run, never a second run for the job): at once when that slot is free, else first
  // when it frees, ahead of queued browser requests (this job is already running). The answer is false when the run
  // does not hold the research slot, a move of the same job waits, the broker is stopped, or a site stopped today covers
  // the job. run-queue lane: moves of other research runs wait in line, first asked first.
  moveToBrowser(request = {}) {
    const { runId, jobId, origin } = request;
    // history lane (decision 27): a request that names a site goes through the customer's allow first.
    if (typeof request.site === "string") return this.moveToSite(request);
    if (this.researchKeyOf(jobId) === null || this.browserWaiters.some((waiter) => waiter.jobId === jobId)) return Promise.resolve(false);
    return new Promise((resolve) => {
      // origin (review R2-3): the site moveToSite just added; the run record's job does not show it yet.
      const waiter = { runId, jobId, resolve, until: Date.now() + this.moveWaitMs, ...(typeof origin === "string" ? { origin } : {}) };
      // Not unref'd: the wait holds a run, and it always ends (a no at the longest wait at most).
      waiter.timer = setInterval(() => this.scheduleDrain(), this.moveCheckMs);
      this.browserWaiters.push(waiter);
      this.scheduleDrain();
    });
  }

  // ------------------------------------------------------------------ history lane (decision 27): one allow per new site
  // A research run asks for the browser on a site (needBrowser with a site). The site must be a public https site Tallis
  // acts on, and the job must have no target or that same site. keep-going lane (item 4, decision 48: ask only when
  // irreversible): opening and reading a site never asks, signed in or not. The site goes on the job through the broker
  // with source "read" (customer surface); the broker then asks with the approval card before any change there, and
  // refuses every other kind, whatever the model or a page says. Then the run moves as any other. A broker that refuses
  // the target (a site it does not act on) answers no.
  // QA QT2 (round 2): one job may visit several sites, one at a time. A run already in the browser whose site was
  // stopped for today asks for the next site the request names: that site takes the stopped one's place on the job
  // (the broker checks the stop too) and the run keeps its browser place; the stopped site stays refused by its stop.
  async moveToSite({ runId, jobId, reason = "", site } = {}) {
    const browserKey = this.browserKeyOf(jobId);
    if ((this.researchKeyOf(jobId) === null && browserKey === null) || this.browserWaiters.some((waiter) => waiter.jobId === jobId)) return false;
    const origin = this.siteOriginOf(site);
    if (!origin) return false;
    if (!this.fixtureSites.includes(origin) && this.resolvesPublic && !(await this.resolvesPublic(new URL(origin).hostname).catch(() => false))) return false;
    const job = this.runRecords().find((record) => record.jobId === jobId)?.job ?? null;
    if (!job) return false;
    const targets = Array.isArray(job.targets) ? job.targets : [];
    // A site stopped for today is never added nor opened (review R2-3): checked against the broker's stops now.
    try { await this.syncSiteStops(); } catch { return false; }
    const only = targets.length === 1 && targets[0].kind === "site" ? targets[0] : null;
    const afterStop = only !== null && only.origin !== origin && this.siteStopFor({ targets: [only] }, "browser") !== null;
    // codex-gaps lane: a run in the browser may also ask for the next site the request names after a read; the broker
    // decides (a job that opened its site to read, one site at a time, three a job).
    if (browserKey !== null ? targets.some((t) => t.kind !== "site") : targets.length > 0 && !afterStop && only?.origin !== origin) return false;
    if (this.siteStopFor({ targets: [{ kind: "site", origin }] }, "browser") !== null) return false;
    try { await withTimeout(this.customer.addSiteTarget(jobId, origin, "read"), BROKER_CALL_MS); } catch { return false; }
    if (browserKey !== null) {
      if (this.slots[browserKey]?.jobId !== jobId) return false;
      this.siteOrigins.set(browserKey, [origin]);
      return true;
    }
    if (this.researchKeyOf(jobId) === null) return false;
    return this.moveToBrowser({ runId, jobId, reason, origin });
  }

  // The origin of a site the model named: https on a public domain (not a profiled site, not ours), or a fixture.
  siteOriginOf(site) {
    let origin;
    try { origin = new URL(String(site)).origin; } catch { return null; }
    if (this.fixtureSites.includes(origin)) return origin;
    const profiled = this.allowedOrigins.flatMap((o) => { try { const d = registrableDomain(new URL(o).hostname); return d ? [d] : []; } catch { return []; } });
    const checked = checkSiteOrigin(origin, { profiledDomains: [...PROFILED_DOMAINS, ...profiled] });
    return checked.ok ? checked.site.origin : null;
  }

  // POST /site/allow (decision 48): no Allow card is ever open now; a card left from before the update closed as
  // expired at startup (initialize), so every answer finds nothing open.
  async answerSiteAllow() {
    throw notFound("This question is no longer open.");
  }

  settleBrowserWaiter(answer, waiter = this.browserWaiter) {
    if (!waiter || !this.browserWaiters.includes(waiter)) return;
    this.browserWaiters = this.browserWaiters.filter((other) => other !== waiter);
    clearInterval(waiter.timer);
    waiter.resolve(answer);
    if (this.browserWaiters.length > 0) this.drainAgain = true;   // the next in line is looked at in the next pass
  }

  // A waiting move (from drainOnce, before any queued browser request): a no on a Stop, a site stopped today, the run
  // gone from the research slot, a broker error that is not a restart, or the longest wait; the move once the browser
  // slot is free; else it waits on.
  async serveBrowserWaiter() {
    const waiter = this.browserWaiter;
    if (!waiter) return;
    let stopped;
    try {
      stopped = (await this.agentBroker.status?.())?.stopped === true;
    } catch (error) {
      if (this.browserWaiter !== waiter) return;
      if (brokerUnavailable(error) && Date.now() < waiter.until) {
        this.retryDrainLater();
        return;
      }
      this.settleBrowserWaiter(false, waiter);
      return;
    }
    if (this.browserWaiter !== waiter) return;
    const researchKey = this.researchKeyOf(waiter.jobId);
    const held = researchKey === null ? null : this.slots[researchKey];
    const job = waiter.origin ? { targets: [{ kind: "site", origin: waiter.origin }] } : this.runRecords().find((record) => record.jobId === waiter.jobId)?.job ?? { targets: [] };
    if (!held || held.jobId !== waiter.jobId || stopped || Date.now() >= waiter.until || this.siteStopFor(job, "browser") !== null) {
      this.settleBrowserWaiter(false, waiter);
      return;
    }
    const free = this.freeKey("browser");
    if (free === null || this.onScreen()) return;
    this.slots[researchKey] = null;
    this.slots[free] = held;
    this.siteOrigins.delete(free);
    this.takeBrowser(free);
    this.settleBrowserWaiter(true, waiter);
    this.drainAgain = true;                                    // the research slot is free for the next request
  }

  keyOfSuspension(suspension) {
    return this.slotKeys.find((key) => this.slots[key]?.continuationId === suspension.continuationId) ?? null;
  }

  async initialize() {
    // history lane: an "Allow?" card left open by a restart closes as expired (its run's wait ended with the process).
    const asked = new Map();
    for (const event of this.eventLog.after(0)) {
      if (event.type === "site_allow_needed") asked.set(event.requestId, { ...(event.runId ? { runId: event.runId } : {}), ...(event.jobId ? { jobId: event.jobId } : {}) });
      if (event.type === "site_allow_closed") asked.delete(event.requestId);
    }
    for (const [requestId, ids] of asked) this.eventLog.append({ type: "site_allow_closed", requestId, answer: "expired", ...ids });
    // privacy-guard (Codex review 5): a "Use '<words>' ...?" card left open by a restart closes as expired; its run, if it
    // goes on, keeps those words out (fail closed). No live button stays on a card nobody can take.
    const privateOpen = new Map();
    for (const event of this.eventLog.after(0)) {
      if (event.type === "private_ask") privateOpen.set(event.askId, event);
      if (event.type === "private_ask_closed") privateOpen.delete(event.askId);
    }
    for (const [askId, card] of privateOpen) this.eventLog.append({ type: "private_ask_closed", askId, runId: card.runId, answer: "expired", ...this.agentOfWork({ jobId: card.jobId, runId: card.runId }) });
    // usage-clarity: a "Before it starts" card left open by a restart closes as expired and its job never starts by
    // itself, unless the customer's Start was already saved in the queue (a crash before the card closed): then it
    // closes as start (review A2). A queue entry of a carded job without that Start is dropped (review A1).
    // ask-less (decision 48): no cell asks any more; this only closes a card an older cell left open.
    const checks = new Map();
    const carded = new Set();
    for (const event of this.eventLog.after(0)) {
      if (event.type === "plan_check_needed") { checks.set(event.checkId, event.jobId); carded.add(event.jobId); }
      if (event.type === "plan_check_closed") checks.delete(event.checkId);
    }
    const started = new Set(this.queue.filter((entry) => entry.planChecked).map((entry) => entry.job.id));
    for (const [checkId, jobId] of checks) this.eventLog.append({ type: "plan_check_closed", checkId, jobId, answer: started.has(jobId) ? "start" : "expired" });
    const kept = this.queue.filter((entry) => entry.planChecked || !carded.has(entry.job.id));
    if (kept.length !== this.queue.length) { this.queue = kept; this.saveQueue(); }
    const waiting = await this.runner.recover();
    // Before any wait is watched again (a resume then writes run records while this reads them).
    this.repairQueue();
    const obsoletePath = (suspension) => join(this.stateRoot, "runs", suspension.runId, "obsolete-wait.json");
    const obsoleteWait = (suspension) => this.hasEvent((event) => event.type === "run_ended" && event.runId === suspension.runId)
      || readJson(obsoletePath(suspension))?.continuationId === suspension.continuationId;
    const open = waiting
      .filter((suspension) => !obsoleteWait(suspension))
      .sort((left, right) => Date.parse(right.pausedAt) - Date.parse(left.pausedAt)
        || right.runId.localeCompare(left.runId));
    const [newest, ...older] = open;
    // Older versions only published an ending for replaced waits. Their durable suspension and card stayed
    // open forever, including across later restarts. Consume those too, without ever resuming the old job.
    const obsolete = [...older, ...waiting.filter(obsoleteWait)];
    for (const suspension of obsolete) {
      // Persist before awaiting the broker: even if retirement fails, a later restart must never restore this wait.
      writeJsonDurable(obsoletePath(suspension), { continuationId: suspension.continuationId });
      try { await this.stopSuspension(suspension, null); }
      catch (error) {
        // An approved card or an unavailable broker cannot be treated as rejected. Leave its durable wait
        // untouched for inspection/recovery, never resume it, and do not take the rest of the cell down.
        console.error(`recovery: could not retire wait ${suspension.runId}: ${String(error?.message ?? error).slice(0, 160)}`);
      }
    }
    // Reserve the saved wait before restart eligibility runs, without starting its asynchronous watcher.
    // Watchers can resume and write records; reconciliation must finish reading those records first.
    if (newest) this.slots[this.slotKeyOf(newest.jobId)] = newest;
    await this.reconcileRunRecords();
    if (newest) await this.acceptOutcome({ kind: "suspended", suspension: newest });
    this.publishQueue();
    this.ready = true;
    this.scheduleDrain();
    // Lane recheck: Tallis's looks again at unknown messages and invitations (recheck.mjs), when the cell can look.
    if (typeof this.recheckLook === "function" && !this.rechecker) {
      this.rechecker = new Rechecker({ stateRoot: this.stateRoot, eventLog: this.eventLog, agentBroker: this.agentBroker, host: this,
        look: (plan) => this.recheckLook(plan), ...(this.recheckTickMs ? { tickMs: this.recheckTickMs } : {}) });
      this.rechecker.start();
    }
    // Lane follow-ups: the check backs the customer tapped, started when due (routines.mjs).
    if (!this.routines) {
      this.routines = new Routines({ stateRoot: this.stateRoot, eventLog: this.eventLog, host: this, timeZone: this.timeZone,
        ...(this.routineTickMs ? { tickMs: this.routineTickMs } : {}), ...(this.routineNow ? { now: this.routineNow } : {}) }).start();
    }
  }

  // The answer a message already got (its dedupe record), or null: a resend is the same request, whatever changed since
  // (files lane review F5: an attached file deleted after the first send). named-agents: only for the same agent (else
  // null, and sendChat refuses it).
  previousSend(clientMessageId, agentId = FIRST_AGENT, chatId = FIRST_CHAT) {
    if (typeof clientMessageId !== "string" || clientMessageId === "") return null;
    const previous = readJson(this.dedupePath(clientMessageId));
    return previous && (previous.agentId ?? FIRST_AGENT) === agentId && (previous.chatId ?? FIRST_CHAT) === chatId ? previous.response : null;
  }

  // lane chats (7m): a new chat of the agent (the empty one when it has one). A new one is announced in the log, so every
  // open device lists it, and moves to it when the agent's startFresh tool opened it (by "agent", with its runId).
  newChat(agentId, { by = "customer", runId, fresh = false } = {}) {
    if (this.agents.get(agentId) === null) throw notFound(NO_AGENT_TEXT);
    const made = this.chats.create(agentId, { reuseEmpty: !fresh });
    if (made.created) {
      this.eventLog.append({ type: "chat_started", chatId: made.chat.id, by, ...(runId ? { runId } : {}), ...(agentId === FIRST_AGENT ? {} : { agentId }) });
    }
    return made;
  }

  // lane chats (item 4): the agent's startFresh tool (packages/agent/src/start-fresh.ts). A new chat of the run's agent,
  // never the empty one (Jev reuse_empty always_new 0.62, conf 0.24: own call), announced by "agent" with the runId so
  // the screen moves to it. `request`, a verbatim part of the customer's own message (the runner checks it), goes there
  // as their message, so the new chat answers it: { carried } only once it is recorded there (Codex G1). Null when the
  // cell does not know the run, its agent is gone, or the run's own message was carried (no chain of chats).
  async startFresh(runId, request) {
    const agentId = this.runAgentOf(runId);
    if (agentId === null || this.agents.get(agentId) === null || this.carriedRun(runId)) return null;
    const made = this.newChat(agentId, { by: "agent", runId, fresh: true });
    if (typeof request !== "string" || !request.trim()) return { carried: false };
    try {
      await this.sendChat({ text: request, clientMessageId: `fresh_${runId}`, agentId, chatId: made.chat.id });
      return { carried: true };
    } catch (error) {
      process.stderr.write(`startFresh: the request did not go to the new chat (${error?.message ?? "error"})\n`);
      return { carried: false };
    }
  }

  // A run whose message is a request startFresh carried (client id fresh_<runId>) never starts fresh again, so a carried
  // "start fresh" cannot open chat after chat. Read from the log, so it holds after a restart.
  carriedRun(runId) {
    const jobId = readJson(join(this.stateRoot, "runs", runId, "run.json"))?.jobId;
    if (typeof jobId !== "string") return false;
    return this.eventLog.after(0).some((event) => event.type === "chat_started" && event.by === "agent" && typeof event.runId === "string"
      && `job_${createHash("sha256").update(`fresh_${event.runId}`).digest("hex").slice(0, 32)}` === jobId);
  }

  // The agent of a run: from its run_started, else from its run record's job (a tool may run before run_started is
  // logged); null for a run the cell does not know.
  runAgentOf(runId) {
    if (typeof runId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(runId)) return null;
    if (this.agentIndex.runs.has(runId)) return this.agentIndex.runAgent(runId);
    const record = readJson(join(this.stateRoot, "runs", runId, "run.json"));
    return typeof record?.jobId === "string" ? this.agentIndex.jobAgent(record.jobId) : null;
  }

  dedupePath(clientMessageId) {
    const digest = createHash("sha256").update(clientMessageId).digest("hex");
    return join(this.stateRoot, "conversations", "client-messages", `${digest}.json`);
  }

  queuePath() {
    return join(this.stateRoot, "conversations", "queue.json");
  }

  hasEvent(predicate) {
    return this.eventLog.after(0).some(predicate);
  }

  relationshipStatus(runId) {
    const records=this.runRecords(),record=records.find(r=>r.runId===runId);
    if (!record || !this.relationships) return [];
    const accounts={...record.contactListAccounts,...record.observedBrowserAccounts},held=new Map(),latest=new Map(),receiptAttempts=new Map(),eventRows=this.eventLog.after(0);
    for(const event of eventRows) if(event.type==='receipt')receiptAttempts.set(event.receipt.id,event.receipt.attemptId);
    for (const event of eventRows) if (event.type==='receipt' && ['linkedin.connect','linkedin.connect_note'].includes(event.receipt?.kind)) latest.set(event.receipt.attemptId,event);
    for (const event of latest.values()) {
      const receipt=event.receipt;let origin;try {origin=new URL(receipt.target).origin;}catch{continue;}
      const owners=records.filter(r=>r.jobId===receipt.jobId && (r.receiptIds?.includes(receipt.id) || r.receiptIds?.some(id=>receiptAttempts.get(id)===receipt.attemptId)));
      const observed=[...new Set(owners.map(r=>r.observedBrowserAccounts?.[origin]).filter(Boolean))];
      if (observed.length!==1 || accounts[origin]!==observed[0]) continue;
      const target=new URL(receipt.target);target.search='';target.hash='';target.pathname=target.pathname.replace(/\/+$/,'')||'/';
      if (receipt.state==='unknown') held.set(target.href,{target:target.href,status:'unknown',at:receipt.at});
      else if (receipt.state==='done' && (receipt.settledBy==='customer' || event.proof?.attemptId===receipt.attemptId)) {
        try {this.relationships.observe({origin,account:observed[0],target:target.href,status:'invited-by-receipt',at:receipt.at,evidence:{kind:'receipt',url:receipt.target,snapshotId:event.proof?.proofId ?? receipt.id}});}catch{/* unproved legacy attribution is not a relationship */}
      }
    }
    const out=new Map(Object.entries(accounts).flatMap(([origin,account])=>this.relationships.list(origin,account).filter(r=>r.status!=='none').map(r=>[r.target,{target:r.target,status:r.status,at:r.at}])));
    for (const [target,value] of held) out.set(target,value);
    return [...out.values()];
  }

  runRecords() {
    const runsRoot = join(this.stateRoot, "runs");
    if (!existsSync(runsRoot)) return [];
    return readdirSync(runsRoot).sort()
      .map((runId) => readJson(join(runsRoot, runId, "run.json")))
      .filter(Boolean);
  }

  publishRunStartedForJob(jobId) {
    const record = this.runRecords().find((candidate) => candidate.jobId === jobId);
    if (record && !this.hasEvent((event) => event.type === "run_started" && event.runId === record.runId)) {
      this.eventLog.append({ type: "run_started", runId: record.runId, jobId: record.jobId });
    }
    return record ?? null;
  }

  // RemoteRunner writes its record after launch returns. Observe metadata only:
  // never replay a start, and never attach an old owner to a different job.
  async awaitRunStartedForJob(jobId, owner, started) {
    let settled = false;
    void Promise.resolve(started).then(() => { settled = true; }, () => { settled = true; });
    const until = Date.now() + 30_000;
    while (!settled && Date.now() < until) {
      const key = this.slotHolding(owner);
      if (!key) return;
      const record = this.publishRunStartedForJob(jobId);
      if (record) {
        const held = this.slots[key];
        if (held?.jobId === jobId && !held.runId) held.runId = record.runId;
        return;
      }
      await new Promise(resolve => { const timer = setTimeout(resolve, 20); timer.unref?.(); });
    }
  }

  async reconcileRunRecords() {
    for (const record of this.runRecords()) {
      if (this.hasEvent((event) => event.type === "run_ended" && event.runId === record.runId)) continue;
      if (record.status === "terminal" && record.result && (record.continuedBy || this.runRecords().some((r) => r.continuedFrom === record.runId))) {
        // Recovery may visit the child first. Publishing its parent's checkpoint must never release that child's slot.
        await this.publishTerminalEvents({ ...record.result, summary: record.result.summary.split(endLine(record.result.end)).join("").trim(), end: undefined });
      } else if (record.status === "terminal" && record.result) {
        await this.acceptOutcome({ kind: "terminal", result: record.result });
      } else if (record.status === "ready" && record.continuedFrom && this.runner.runPrepared && !this.relaunched.has(record.runId)) {
        await this.launchReadyChild(record);
      } else if (record.status === "interrupted") {
        // A launch owns this record before the asynchronous runner has persisted its running state.
        if (this.relaunchPending.has(record.runId)) continue;
        if (this.canRelaunch(record)) {
          this.relaunch(record);
          continue;
        }
        // fair-usage (Codex review F2): a run that could have gone on but ends here will not go on: written down before its
        // end, so the plan gives its use back (givenBack counts a restartable record like a run going now).
        if (record.restartable === true) {
          const { restartable: _, ...ended } = record;
          try { writeJsonDurable(join(this.stateRoot, "runs", record.runId, "run.json"), { ...ended, notRelaunched: true }); } catch { /* it keeps counting */ }
        }
        await this.acceptOutcome({
          kind: "terminal",
          result: {
            runId: record.runId,
            jobId: record.jobId,
            state: "failed",
            summary: "The run was interrupted when the cell stopped. It was not restarted.",
            receipts: record.receiptIds ?? record.receipts ?? [],
          },
        });
      }
    }
  }

  // Safe interrupted runs continue in their own slot. The runner enforces the durable restart bound;
  // relaunched prevents duplicate launches during this process.
  canRelaunch(record) {
    const kind = record.pageless === true ? "research" : "browser";
    return record.restartable === true && (kind === "browser" || this.researchSlot)
      && (kind !== "browser" || (!this.onScreen() && !this.browserWaiter))
      && typeof this.runner.restart === "function" && this.freeKey(kind) !== null && !this.relaunched.has(record.runId);
  }

  relaunch(record) {
    this.relaunched.add(record.runId);
    this.relaunchPending.add(record.runId);
    const key = this.freeKey(record.pageless === true ? "research" : "browser");
    const owner = { key, jobId: record.jobId, runId: record.runId };
    this.slots[key] = { phase: "starting", jobId: record.jobId, runId: record.runId };
    // paused-holds lane: it may still spend up to its cap, so it holds that again (run-queue's open item).
    if (Number.isFinite(record.limits?.maxModelCostUsd)) this.runCaps.set(record.jobId, record.limits.maxModelCostUsd);
    if (!this.hasEvent((event) => event.type === "run_started" && event.runId === record.runId)) {
      this.eventLog.append({ type: "run_started", runId: record.runId, jobId: record.jobId });
    }
    let started;
    try {
      started = this.runner.restart(record.runId);
    } catch (error) {
      started = Promise.reject(error);
    }
    void Promise.resolve(started)
      .then((outcome) => { this.relaunchPending.delete(record.runId); return this.acceptOutcome(outcome, owner); })
      .catch((error) => { this.relaunchPending.delete(record.runId); return this.failRun(error, owner); });
  }

  // A customer message starts a job. From the chat, or from an instruction mail (7c): then `via` is
  // "email", `mailId` names it, and `untrusted` (the mail's quoted and forwarded parts, already masked
  // and wrapped in untrusted-content markers by the mail code) follows the customer's words in the
  // job's text only. Targets come from the customer's words alone; the chat event shows only them.
  // A job whose slot is busy (or whose slot has requests waiting) is queued (parallel-jobs lane); the
  // sixth waiting request is refused with a 409 and nothing is recorded, so it can be sent again.
  // files lane: `files` are the customer's attached files ({ fileId, name, contentType, bytes }, checked against the
  // store by the server). The chat event shows them; the run gets only their ids (a start option, never Job.text).
  // named-agents lane: `agentId` is the agent the message goes to (a1 unless the chat names another; a mail always goes
  // to a1). A hidden or unknown agent is refused with a 404 and nothing is recorded.
  // A message id belongs to one agent for good (review NA-01): its dedupe record says which, and while it is being
  // admitted the same id for another agent is refused, so a job's agent is never changed under it.
  // lane chats (7m): `chatId` is the agent's chat (absent: c1). An instruction mail never names one: it goes to c1, or to
  // the agent's newest chat when c1 was deleted, so it is never lost in a hidden chat. A message id belongs to one chat.
  async sendChat(input) {
    if (this.deleting) throw conflict(DELETING_TEXT);
    const agentId = input.agentId ?? FIRST_AGENT;
    const chatId = input.chatId ?? (input.via === "email" ? this.chats.defaultChat(agentId) : FIRST_CHAT);
    const previous = readJson(this.dedupePath(input.clientMessageId));
    if (previous) {
      if ((previous.agentId ?? FIRST_AGENT) !== agentId) throw conflict(OTHER_AGENT_TEXT);
      if ((previous.chatId ?? FIRST_CHAT) !== chatId) throw conflict(OTHER_CHAT_TEXT);
      return previous.response;
    }
    const where = `${agentId}/${chatId}`;
    const admitting = this.admitting.get(input.clientMessageId);
    if (admitting !== undefined && admitting !== where) throw conflict(admitting.startsWith(`${agentId}/`) ? OTHER_CHAT_TEXT : OTHER_AGENT_TEXT);
    if (admitting === undefined) this.admitting.set(input.clientMessageId, where);
    try {
      return await this.admit({ ...input, agentId, chatId });
    } catch (error) {
      this.forgetUnrecorded(input.clientMessageId);
      throw error;
    } finally {
      if (admitting === undefined) this.admitting.delete(input.clientMessageId);
    }
  }

  // `request` (drive-it slice 3): a contact card's Use, which always starts its own job, never a note to a paused run.
  // `exactMessage` (drive-it 5b): the card's exact message; only ContactCards.use passes it (never /chat or mail).
  // `followUpOf` (one-tap-job): an end report answer. The text is the agent's words the customer tapped, so it gives the
  // job no target (links in it stay words), no exact message and no site consent; every send in it needs its own plan.
  // `pointId` (point-at-page): the element the customer pointed at in the pane with this chat message (only /chat passes
  // it, with the customer session that made it). Used up here; when it cannot be used the message goes without it and
  // the chat says why in one plain line.
  async admit({ text, clientMessageId, via = "chat", mailId, untrusted = "", files = [], agentId = FIRST_AGENT, chatId = FIRST_CHAT, request = false, exactMessage = null, followUpOf = null, pointId = undefined, customerSessionId = null, routine = null, shown = null, testLogin = false, byCustomer = false }) {
    // trust-small item 2: a test login's message always starts its own job (never a note to the customer's paused or
    // asking run, never a point or a saved skill), and that job is marked before it is registered or queued.
    if (testLogin) {
      if (this.testLoginJobs === null) throw conflict("A test sign-in cannot start work in this cell.");
      request = true;
      pointId = undefined;
    }
    const dedupePath = this.dedupePath(clientMessageId);
    const previous = readJson(dedupePath);
    if (previous) return previous.response;
    if (this.agents.get(agentId) === null) throw notFound(NO_AGENT_TEXT);
    if (this.chats.get(agentId, chatId) === null) throw notFound(NO_CHAT_TEXT);
    const mine = { ...(agentId === FIRST_AGENT ? {} : { agentId }), ...(chatId === FIRST_CHAT ? {} : { chatId }) };
    const numberedId = numberedJobId(createHash('sha256').update(clientMessageId).digest('hex'));
    const boundReplay = storedNumberedBinding(this.stateRoot, numberedId);
    const numberedRecordExists = existsSync(numberedBindingPath(this.stateRoot, numberedId));

    let pointed = null;
    let pointLine = null;
    if (pointId !== undefined && via === "chat" && !request && !followUpOf) {
      let pageUrl = null;
      try { pageUrl = this.frontPage()?.url?.() ?? null; } catch { /* no browser: the point is old */ }
      const taken = this.points.take(pointId, { sessionId: customerSessionId, pageUrl, generation: this.pageGeneration?.() ?? 0 });
      if (taken.element) pointed = taken.element; else pointLine = taken.why;
    }
    // A point and the message's own links name one site, or the point goes (review f1: before any branch below).
    const ownTargets = pointed && !followUpOf ? chatTargets(text, this.allowedOrigins, { fixtureSites: this.fixtureSites }) : null;
    if (pointed && ownTargets) {
      const pointOrigin = new URL(pointed.url).origin;
      const originOf = (t) => { try { return new URL(t.kind === "site" ? t.origin : t.canonicalUrl).origin; } catch { return null; } };
      if (ownTargets.targets.some((t) => originOf(t) !== pointOrigin) || ownTargets.refused.length) { pointed = null; pointLine = POINT_OTHER_SITE_TEXT; }
    }

    const selectionTargets = chatTargets(text, this.allowedOrigins, {fixtureSites:this.fixtureSites});
    const customerSelection = via === 'chat' && !request && !followUpOf && !untrusted && !pointed && !routine && !shown
      && !(Array.isArray(files) && files.length) && selectionTargets.targets.length === 0 && selectionTargets.refused.length === 0;
    const numberedRequest = customerSelection && blankNumberedRequest(text);
    // An explicit list invitation (including a reply to our hint) is fresh
    // customer intent, never extra instructions/authority for another paused job.
    const listInvitationRequest = customerSelection && !!savedListInvitationRequest(text);
    // Unparsed list wording creates no job, plan or permission. A reply to this
    // plain line is a fresh customer request; a message replay emits nothing twice.
    if (!numberedRecordExists && !numberedRequest && customerSelection && invitationHintLanguage(text)) {
      const events = this.eventLog.after(0);
      const context = chatContextFor(events,{agentId,chatId,startedAt:this.eventLog.now?.() ?? Date.now()});
      const hint = postFindInvitationHint(text,chatTurnsFor(events,{agentId,chatId,beforeSeq:context.scope.beforeSeq}),this.runRecords(),context.scope);
      if (hint) {
        const response = {messageId:this.id('msg')};
        if (!createJson(dedupePath,{clientMessageId,response,...mine})) return readJson(dedupePath).response;
        this.eventLog.append({type:'customer_message',messageId:response.messageId,text,...mine});
        this.postQuestion({runId:hint.source.runId,jobId:hint.source.jobId,question:hint.question});
        return response;
      }
    }
    // pane-direct (decision 24): a chat message while the customer paused the browser run ends the pause. The run goes
    // on and reads it once, with the page as the customer left it; it starts no job of its own. (A mail never does.)
    // named-agents lane: only a message to the agent whose run it is; another agent's words never reach that run.
    const paused = this.pauseSlot();
    if (!numberedRecordExists && !numberedRequest && !listInvitationRequest && via === "chat" && !request && paused !== null && kindOfSlot(paused) === "browser" && this.agentIndex.jobAgent(this.slots[paused].jobId) === agentId
      && this.agentIndex.jobChat(this.slots[paused].jobId) === chatId
      && !(Array.isArray(files) && files.length)) {
      // review f1: the paused job's own sites only (its pasted sites, or the cell's signed-in ones); never a new site.
      if (pointed) {
        const pointOrigin = new URL(pointed.url).origin;
        // browser-jobs (Codex BJ-07): the paused job's own sites, never another job's.
        const own = [...(this.siteOrigins.get(paused) ?? []), ...this.allowedOrigins].map((o) => { try { return new URL(o).origin; } catch { return null; } });
        if (!own.includes(pointOrigin)) { pointed = null; pointLine = POINT_NOT_THIS_JOB_TEXT; }
      }
      const response = { messageId: this.id("msg") };
      if (!createJson(dedupePath, { clientMessageId, response, ...mine })) return readJson(dedupePath).response;
      this.eventLog.append({ type: "customer_message", messageId: response.messageId, text, ...(pointed ? { point: { label: labelOf(pointed) } } : {}), ...mine });
      if (pointLine) this.eventLog.append({ type: "agent_message", text: pointLine, ...mine });
      this.resumePause({ via: "chat", pauseId: this.slots[paused].pauseId, note: text, ...(pointed ? { pointed } : {}) });
      return response;
    }

    // codex-gap (item 4): the customer's next chat message to an agent whose run asked one question is that run's answer:
    // it shows in the chat and joins the run; no request starts. Not a mail, a card's Use, an end report answer, a point
    // or a message with files (those start their own work, as before).
    if (!numberedRecordExists && !numberedRequest && !listInvitationRequest && via === "chat" && !request && !followUpOf && !pointed && !(Array.isArray(files) && files.length)) {
      const runId = await this.answeringRun(agentId, chatId);
      if (runId && await this.runner.answer?.(runId, text)) {
        const response = { messageId: this.id("msg") };
        if (!createJson(dedupePath, { clientMessageId, response, ...mine })) return readJson(dedupePath).response;
        this.eventLog.append({ type: "customer_message", messageId: response.messageId, text, ...mine });
        if (pointLine) this.eventLog.append({ type: "agent_message", text: pointLine, ...mine });
        return response;
      }
    }

    const { targets, refused, reason: refusedWhy, upgraded = [], whys: refusedWhys = new Map() } = followUpOf ? { targets: [], refused: [], reason: null } : chatTargetsWithReasons(text, this.allowedOrigins, { fixtureSites: this.fixtureSites });
    let numberedSelection = null, numberedShown;
    if (numberedRecordExists || numberedRequest) {
      if (numberedRecordExists) {
        if (boundReplay?.job.text === text && boundReplay.agentId === agentId && boundReplay.chatId === chatId
          && via === 'chat' && !followUpOf && !untrusted) numberedSelection = boundReplay;
      } else {
        const events = this.eventLog.after(0);
        const context = chatContextFor(events, {agentId, chatId, startedAt: this.eventLog.now?.() ?? Date.now()});
        // A numbered list's rows prove their people by the strict identity rule (refusals review R5 widened only typed links).
        const profileUrl = raw => profileIdentityUrl(raw, [...this.allowedOrigins, ...this.fixtureSites]);
        const key = raw => { try { const value = profileUrl(raw); return value ? value.replace(/\/$/, '') : undefined; } catch { return undefined; } };
        const samePlanName = (a, b) => typeof a === 'string' && a.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim() === b.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
        const samePersonResource = (a, b) => !!key(a) && key(a) === key(b);
        const methods = {profileUrl, samePlanName, samePersonResource, planPersonKey:key,
          wholeSavedListRequest:r=>wholeSavedListRequest(r.ownWords ?? r.job.text, r.contactList?.length),
          requestedBoundPeople:()=>[], savedListBindings:r=>savedListBindings(r,{samePlanName,samePersonResource})};
        const selection = resolveSavedListSelection({job:{text,targets:[]},chatScope:context.scope,originalPersonReferences:[]},
          chatTurnsFor(events,{agentId,chatId,beforeSeq:context.scope.beforeSeq}), new Map(this.runRecords().map(r=>[r.runId,r])), methods);
        numberedShown = selection.numberedListShown;
        if (selection.numberedListRows?.length && selection.contactListSourceRunId) {
          const rows = selection.contactList.map((row,i)=>{
            const number=selection.numberedListRows[i],url=profileUrl(row.urls[0]);
            const lookup=!url&&selection.directoryLookupRows?.find(binding=>binding.number===number&&samePlanName(binding.name,row.name));
            const unavailable=!url&&!lookup?unavailableLookupRow(row,number,selection.contactListSourceRunId):null;
            return {number,name:row.name,url:url??'',...(lookup?{lookup}:{}),...(unavailable?{unavailable}:{})};
          });
          if (rows.every(row=>row.url||row.lookup||row.unavailable)) numberedSelection = {agentId,chatId,sourceRunId:selection.contactListSourceRunId,accounts:selection.contactListAccounts ?? {},rows};
        }
      }
      if (!numberedSelection) {
        const response = {messageId:this.id('msg')};
        if (!createJson(dedupePath,{clientMessageId,response,...mine})) return readJson(dedupePath).response;
        this.eventLog.append({type:'customer_message',messageId:response.messageId,text,...mine});
        this.eventLog.append({type:'agent_message',text:numberedQuestion(numberedShown),...mine});
        return response;
      }
      targets.splice(0,targets.length,...numberedSelection.rows.filter(row=>!row.unavailable).map(row=>row.lookup?{kind:'person',name:row.name,facts:[row.lookup.company]}:{kind:'profile_url',canonicalUrl:row.url}));
    }
    // show-me-once: a saved skill of the customer's (its Run, `shown`, or a chat message without a link that names its
    // title) runs on its own site, in the browser, with its steps. Never a mail's, an end report's or a card's request.
    let shownSkill = null;
    if (via === "chat" && !request && !followUpOf && !pointed) {
      const skill = shown ? this.shownSkills.get(shown.name) : targets.length === 0 && refused.length === 0 ? this.shownSkills.named(text) : null;
      if (shown && !skill) throw notFound(NO_SKILL_TEXT);
      if (skill) {
        const signedIn = this.allowedOrigins.some((o) => { try { return new URL(o).origin === skill.site; } catch { return false; } });
        if (targets.length === 0 && !signedIn) {
          const fromSkill = chatTargets(skill.site, this.allowedOrigins, { fixtureSites: this.fixtureSites });
          targets.push(...fromSkill.targets);
          refused.push(...fromSkill.refused);
        }
        const values = Object.fromEntries(Object.entries(shown?.values ?? {}).filter(([k, v]) => skill.parameters.includes(k) && typeof v === "string" && v.trim()).map(([k, v]) => [k, v.trim().slice(0, 80)]));
        if (refused.length === 0) shownSkill = { body: skill.body, values, title: skill.title };
      }
    }
    // point-at-page: the pointed page's site is the job's site, exactly as if its link were pasted (the same checks; a
    // private address is refused the same way). A signed-in site of the cell adds no target (the browser slot reads it).
    // (A message whose own link names another site already dropped the point above.)
    if (pointed) {
      const pointOrigin = new URL(pointed.url).origin;
      if (targets.length === 0 && !this.allowedOrigins.some((o) => { try { return new URL(o).origin === pointOrigin; } catch { return false; } })) {
        const fromPoint = chatTargets(pointed.url, this.allowedOrigins, { fixtureSites: this.fixtureSites });
        targets.push(...fromPoint.targets);
        refused.push(...fromPoint.refused);
      }
    }
    // A site target: its name must resolve to public addresses only (integrator condition 2). Refused: no job.
    const siteTarget = targets.find((target) => target.kind === "site");
    // Refusals review R6: a site the customer pasted as http works on its https address, when the host has one.
    const upgradedSite = siteTarget && upgraded.some((u) => { try { return new URL(u.to).origin === siteTarget.origin; } catch { return false; } });
    const notPublic = siteTarget && !this.fixtureSites.includes(siteTarget.origin) && this.resolvesPublic
      && !(await this.resolvesPublic(new URL(siteTarget.origin).hostname).catch(() => false));
    const noHttps = !notPublic && upgradedSite && !this.fixtureSites.includes(siteTarget.origin) && this.httpsAvailable
      && !(await this.httpsAvailable(new URL(siteTarget.origin).hostname).catch(() => false));
    if (notPublic || noHttps) {
      // The agent may have been deleted while the address was looked up (review NA-03): nothing is recorded.
      if (this.agents.get(agentId) === null) throw notFound(NO_AGENT_TEXT);
      if (this.chats.get(agentId, chatId) === null) throw notFound(NO_CHAT_TEXT);
      const dedupe = this.dedupePath(clientMessageId);
      const response = { messageId: this.id("msg") };
      if (!createJson(dedupe, { clientMessageId, response, ...mine })) return readJson(dedupe).response;
      this.eventLog.append({ type: "customer_message", messageId: response.messageId, text, ...(via === "email" ? { via: "email", mailId } : {}), ...(Array.isArray(files) && files.length ? { files: files.slice(0, MAX_ATTACHED).map(fileRef) } : {}), ...mine });
      this.eventLog.append({ type: "agent_message", text: noHttps ? `I cannot work on ${new URL(siteTarget.origin).host}: it has no secure (https) address. ${NO_HTTPS_STEP_TEXT}` : `I cannot work on ${siteTarget.origin}: its address is not a public site. ${NOT_PUBLIC_SITE_STEP_TEXT}`, ...mine });
      return response;
    }
    const clientDigest = createHash("sha256").update(clientMessageId).digest("hex");
    const attached = Array.isArray(files) ? files.slice(0, MAX_ATTACHED).map(fileRef) : [];
    // QW9: a routine's run (only Routines passes it, with its follow-up) is shown as the routine's, not as the customer's words.
    const origin = { ...(via === "email" ? { via: "email", mailId } : {}), ...(pointed ? { point: { label: labelOf(pointed) } } : {}), ...(attached.length ? { files: attached } : {}),
      ...(routine && (followUpOf || routine.trigger) ? { routine } : {}), ...mine };
    // A message without any link starts a job with no targets: it only reads (it answers what the agent can
    // do, or runs one people search and lists the people). A message whose only links were refused gets the
    // refusal and starts nothing. [find lane]
    // PF1: the selected URL supplies read authority, while targets stay empty so file tools remain available.
    // The original customer message stays unchanged in the chat; only the job gets this server-resolved context.
    const selectedRequest = via === "chat" && !followUpOf && !untrusted && targets.length === 0 && refersToPagePdf(text) && (typeof this.selectedPageRead === 'function' || typeof this.selectedPageUrl === "function");
    const selectedRead = selectedRequest && typeof this.selectedPageRead === 'function' ? await this.selectedPageRead(agentId).catch(() => null) : null;
    const selectedUrl = selectedRequest ? typeof this.selectedPageRead === 'function' ? selectedRead?.url ?? null : await this.selectedPageUrl(agentId).catch(() => null) : null;
    const noSelectedPage = selectedRequest && !selectedUrl;
    // R6: the job's words carry the https form of an http link it works on (the customer's own message stays as typed).
    // Each at the place it stands (Codex review: a link can be a prefix of another), from the last to the first.
    const workText = [...upgraded].sort((a, b) => b.at - a.at)
      .reduce((words, u) => words.slice(u.at, u.at + u.from.length) === u.from ? words.slice(0, u.at) + u.to + words.slice(u.at + u.from.length) : words, text);
    const jobText = selectedUrl ? selectedPageJobText(workText, selectedUrl) : workText;
    const starts = !noSelectedPage && (targets.length > 0 || refused.length === 0);
    const messageId = starts ? `msg_${numberedSelection ? "numbered_" : ""}${clientDigest.slice(0, 32)}` : this.id("msg");
    // files-2 slice 5: a request about a site the customer pasted carries its attached files to the broker (the only
    // files a web.upload may put there), exactly as stored: id, cleaned name, size, sha256.
    const siteFiles = targets.some((t) => t.kind === "site") ? (Array.isArray(files) ? files.slice(0, MAX_ATTACHED) : [])
      .filter((f) => typeof f?.sha256 === "string" && /^[a-f0-9]{64}$/.test(f.sha256))
      .map((f) => ({ fileId: String(f.fileId), name: String(f.name), bytes: Number(f.bytes), sha256: f.sha256 })) : [];
    const parentReport = followUpOf ? reportOption(this.eventLog.after(0), followUpOf) : null;
    const parentJobId = parentReport?.ended.jobId ?? parentReport?.ended.report?.jobId;
    const job = !starts ? null : {
      id: numberedSelection ? numberedId : `job_${clientDigest.slice(0, 32)}`,
      text: untrusted ? `${jobText}\n\n${untrusted}` : jobText,
      targets,
      createdAt: numberedSelection?.job?.createdAt ?? new Date().toISOString(),
      source: "customer",
      ...(siteFiles.length ? { files: siteFiles } : {}),
      // drive-it 5b: only for a chat request to exactly that one profile (the broker checks it again).
      ...(exactMessage && !followUpOf && via === "chat" && !untrusted && targets.length === 1 && targets[0].kind === "profile_url" && targets[0].canonicalUrl === exactMessage.canonicalUrl
        ? { exactMessage: { canonicalUrl: exactMessage.canonicalUrl, text: exactMessage.text } } : {}),
      ...(followUpOf ? { followUpOf: { reportId: followUpOf.reportId, questionId: followUpOf.questionId, optionId: followUpOf.optionId, ...(typeof parentJobId === "string" ? { parentJobId } : {}) } } : {}),
    };
    if (job && numberedSelection) saveNumberedBinding(this.stateRoot, {...numberedSelection,job});
    if (job && selectedRead) saveSelectedPageRead(this.stateRoot, {job, request:text, agentId, chatId, page:selectedRead});
    if (job && testLogin) this.testLoginJobs.mark(job.id);
    if (job) this.agentIndex.noteJob(job.id, agentId, chatId);
    // point-at-page: an admission without a point leaves no older one for its job (review f4).
    if (job && !pointed) this.points.dropForJob(job.id);
    // one-tap-job (review F4): the follow-up is marked on disk before any event or run, so its words never count as the
    // customer's own (ownWordsOf), also after a crash before report_answered.
    if (job && followUpOf) this.jobMetrics.noteFollowUp(job.id);
    // decision 27: a link the customer pasted in the chat is their yes to work on that site (never a mail's link).
    // A pasted profile link too (its site, review H6). A follow-up's words are the agent's: never a consent.
    if (job && via !== "email" && !followUpOf) { try { this.siteAllows?.noteChatJob(job.id); } catch { /* not noted: such a job asks with the card */ } }
    if (job && via !== "email" && !followUpOf) for (const t of job.targets) {
      const link = t.kind === "site" ? t.origin : t.kind === "profile_url" ? t.canonicalUrl : null;
      if (link) { try { this.siteAllows?.add(siteKeyOf(link), "pasted"); } catch { /* asks later */ } }
    }
    const response = job ? { messageId, jobId: job.id } : { messageId };
    // Files are read only in a request without a link (the file tools are offered to those jobs only).
    const filesNote = attached.length && job && job.targets.length > 0 ? (siteFiles.length ? FILES_ON_SITE_TEXT : FILES_WITH_TARGETS_TEXT) : null;
    const refusedText = [noSelectedPage ? "Not saved: no page is open" : null, refused.length > 0 ? refusedLinksText(refused, this.allowedOrigins, refusedWhy, refusedWhys) : null, filesNote, pointLine].filter(Boolean).join("\n\n") || null;
    if (job === null) {
      if (!createJson(dedupePath, { clientMessageId, response, ...mine })) {
        return readJson(dedupePath).response;
      }
      this.eventLog.append({ type: "customer_message", messageId, text, ...origin });
      this.eventLog.append({ type: "agent_message", text: refusedText, ...mine });
      return response;
    }
    const remember = () => (createJson(dedupePath, { clientMessageId, response, ...mine }) ? response : readJson(dedupePath).response);
    // While the broker is stopped (a stop latch or an unknown outcome) a new request waits in the queue for the
    // stop to be cleared instead of starting a run that stops at once [review PJ-003]. Asked before the claim
    // below, which awaits nothing.
    const stopped = (await this.agentBroker.status?.())?.stopped === true;
    // site-guard lane: a request for a site stopped today waits in the queue with the stop's reason.
    await this.syncSiteStops();

    // lane trust (Codex review 2): a Delete everything that began during the awaits above wins; nothing is claimed.
    if (this.deleting) throw conflict(DELETING_TEXT);
    // From here to the slot's claim nothing is awaited, so two messages never both take one slot.
    // named-agents (review NA-03): the agent may have been deleted during the awaits above; once claimed or queued, its
    // work makes a delete wait (agentBusy).
    if (this.agents.get(agentId) === null) throw notFound(NO_AGENT_TEXT);
    if (this.chats.get(agentId, chatId) === null) throw notFound(NO_CHAT_TEXT);
    const slot = pointed || shownSkill ? "browser" : this.slotFor(job);
    if (shownSkill) this.shownSkills.saveForJob(job.id, shownSkill);
    // The same message again (a retry before its dedupe record was written): it waits, it was cancelled, or
    // the first request is starting it now.
    if (this.queue.some((entry) => entry.job.id === job.id) || this.queueCancelled(job.id)) {
      this.ensureCustomerMessage({ messageId, text, origin, refused: refusedText });
      return remember();
    }
    if (this.slotKeys.some((key) => this.slots[key]?.jobId === job.id)) return response;
    const existingRun = this.runRecords().find((record) => record.jobId === job.id);
    // A request waiting on a site stop does not hold up the requests behind it for other sites.
    // The operator's hold fences direct admission too, including messages already past earlier awaits.
    const busy = this.updateHeld() || this.endingObsoleteWaits || this.freeKey(slot) === null || (slot === "browser" && this.browserWaiter !== null)
      || this.queue.some((entry) => entry.slot === slot && !this.siteStopFor(entry.job, entry.slot))
      || stopped || this.siteStopFor(job, slot) !== null || this.planFull()
      // live-browser lane: only the customer's own chat message takes the browser from them while they use it.
      || (slot === "browser" && !byCustomer && this.onScreen());
    if (!existingRun && busy) {
      if (this.queue.length >= MAX_QUEUED) throw conflict(QUEUE_FULL_TEXT);
      // Durable first; the chat's events follow (a restart adds any that are missing, repairQueue).
      // point-at-page: kept with the job while it waits (the queue, a plan check, a restart); never before this point.
      if (pointed) this.points.saveForJob(job.id, pointed);
      this.queue.push({ slot, job, messageId, text, origin, refused: refusedText, queuedAt: new Date().toISOString(), ...(attached.length ? { fileIds: attached.map((file) => file.fileId) } : {}), ...mine });
      this.saveQueue();
      this.ensureCustomerMessage({ messageId, text, origin, refused: refusedText });
      this.publishQueue();
      this.scheduleDrain();
      return remember();
    }

    const key = existingRun ? null : this.claim(slot, job);
    try {
      await this.customer.registerJob(job);
    } catch (error) {
      if (!String(error?.message ?? "").includes("job already exists")) {
        if (!existingRun) this.release({ key, jobId: job.id });
        throw error;
      }
    }
    this.ensureCustomerMessage({ messageId, text, origin, refused: refusedText });
    if (!existingRun && pointed) this.points.saveForJob(job.id, pointed);
    if (!existingRun) this.launch(job, key, messageId, attached.map((file) => file.fileId), agentId);
    return remember();
  }

  // Takes a free place of the kind (the caller checked there is one) and returns its key.
  claim(slot, job) {
    const key = this.freeKey(slot);
    this.slots[key] = { phase: "starting", jobId: job.id };
    if (slot === "browser") this.takeBrowser(key);
    if (slot === "browser") this.siteOrigins.set(key, job.targets.filter((target) => target.kind === "site").map((target) => target.origin));
    return key;
  }

  // Starts the run in its slot (already claimed). A research-slot run never opens the site browser. The run gets
  // the recent chat up to now (chat-history lane), never the text of a run still going.
  // named-agents lane: the history is that of the job's own agent only.
  // run-queue lane: `key` is the claimed place ("browser", "research", "research_2", ...).
  launch(job, key, messageId = `msg_${job.id.slice(4)}`, fileIds = [], agentId = this.agentIndex.jobAgent(job.id)) {
    const slot = kindOfSlot(key);
    // point-at-page (review f6): a point read going on now ends before a run touches the browser (the slot is already
    // claimed, so no new point read starts).
    if (slot === "browser" && this.pointReading) { void this.pointReading.then(() => this.launch(job, key, messageId, fileIds, agentId)); return; }
    const owner = { key, jobId: job.id };
    // plans-and-upgrade (decision 26): a request while the plan's window or week is used up starts no run and costs
    // nothing; it ends at once with the run-end card (Limit reached, the reset time, the upgrade on offer).
    if (this.refuseOverPlan(job, owner)) return;
    // ask-less (decision 48): no "Before it starts" card; the run's money cap is what is left on the plan.
    const limits = this.planCapped(job, this.limitsFor ? this.limitsFor(job) : this.limits);
    this.runCaps.set(job.id, limits?.maxModelCostUsd);
    let started;
    try {
      // chat-context lane: the agent's rolling summary first, then the turns after it, and where searchChat may look.
      // lane chats (7m): only the job's own chat, and that chat's summary.
      const chatId = this.agentIndex.jobChat(job.id);
      const context = chatContextFor(this.eventLog.after(0), { messageId, agentId, chatId, startedAt: this.eventLog.now?.() ?? Date.now(), summary: this.summaries?.read(convKey(agentId, chatId)) ?? null });
      const history = context.history;
      const chat = this.summaries ? { ...(context.summary ? { summary: context.summary.text } : {}), chatScope: context.scope } : {};
      // time-and-ranking lane: the customer's own words in this message, as the log holds them (a mail's quoted part is
      // only in the job's text): the only text rememberPreference may keep.
      // one-tap-job: a follow-up's text is the agent's words, never the customer's own.
      const own = job.targets.length === 0 && !job.followUpOf ? this.eventLog.after(0).find((event) => event.type === "customer_message" && event.messageId === messageId)?.text : undefined;
      const pointed = slot === "browser" ? this.points.takeForJob(job.id) : null;
      const shown = slot === "browser" ? this.shownSkills.takeForJob(job.id) : null;
      const opts = { autoContinue: true, ...(slot === "research" ? { browser: false } : {}), ...(pointed ? { pointed } : {}), ...(shown ? { shown: { body: shown.body, values: shown.values ?? {} } } : {}), ...(history.length ? { history } : {}), ...(fileIds.length ? { files: fileIds } : {}), ...chat, ...(typeof own === "string" && own.trim() ? { ownWords: own } : {}),
        ...(typeof own === "string" && own.trim() && this.firstRoutineOffer(job) ? { firstRoutine: true } : {}) };
      started = Object.keys(opts).length ? this.runner.start(job, limits, opts) : this.runner.start(job, limits);
    } catch (error) {
      started = Promise.reject(error);
    }
    const record = this.publishRunStartedForJob(job.id);
    if (record && this.slots[key]?.jobId === job.id && !this.slots[key].runId) this.slots[key].runId = record.runId;
    if (!record) void this.awaitRunStartedForJob(job.id, owner, started).catch(error => {
      console.error(`run start metadata could not be published: ${String(error?.message ?? error).slice(0, 160)}`);
    });
    void Promise.resolve(started)
      .then((outcome) => this.acceptOutcome(outcome, owner))
      .catch((error) => this.failRun(error, owner));
  }

  // The plan's meter now (null: no plan, no limit).
  planStatus(now = Date.now()) {
    const plan = readPlan(this.stateRoot);
    return plan ? planView(plan, meter(plan, readRuns(this.stateRoot), now, readSummaryCosts(this.stateRoot)), now) : { plan: null };
  }

  // The customer's Upgrade (POST /plan/upgrade): logged in the chat, so the operator sees it in the event log.
  upgradePlan(to) {
    const result = upgradePlan(this.stateRoot, to);
    if (result.ok) this.eventLog.append({ type: "plan_changed", plan: result.plan.id, by: "customer" });
    return result;
  }

  // The jobs the plan refused: their run_started under a run_limit_ id is durable in the event log (no run record).
  planRefusedJobs() {
    return this.eventLog.after(0).filter((event) => event.type === "run_started" && typeof event.runId === "string" && event.runId.startsWith("run_limit_")).map((event) => event.jobId);
  }

  // come-back lane (blank-slate R4): in the customer's first week (from their first own message, as first-week.mjs counts
  // it) and while they never kept a routine (no repeat or trigger was ever scheduled), a customer's own request offers
  // itself every morning under a list result (packages/agent answer-end.ts FIRST_ROUTINE_LABEL), so day 2 opens on work.
  firstRoutineOffer(job) {
    if (job.targets.length || job.followUpOf || !this.routines) return false;
    const events = this.eventLog.after(0);
    if (events.some((e) => e.type === "routine" && e.state === "scheduled" && (e.every || e.trigger))) return false;
    const first = Date.parse(events.find((e) => e.type === "customer_message" && !e.routine)?.at ?? "");
    return Number.isFinite(first) && (this.eventLog.now?.() ?? Date.now()) - first < FIRST_WEEK_MS;
  }

  refuseOverPlan(job, owner) {
    // Refused once, ended for good: a restart that finds it in the queue does not start it later (review F4).
    const runId = `run_limit_${job.id.slice(4)}`;
    const refused = this.planRefusedJobs().includes(job.id);
    const view = this.planStatus();
    if (!refused && (!view.plan || !view.blocked)) return false;
    if (!refused) this.eventLog.append({ type: "run_started", runId, jobId: job.id });
    // A crash between the two events: the end is written now, from the meter as it is (no reset time if it is over).
    if (!this.hasEvent((event) => event.type === "run_ended" && event.runId === runId)) {
      const blocked = view.blocked ?? { which: "window", resetsAt: undefined };
      const end = { code: "limit_reached", label: "Limit reached", action: view.upgrade ? "upgrade" : "wait_until", ...(blocked.resetsAt ? { resetsAt: blocked.resetsAt } : {}) };
      this.eventLog.append({ type: "run_ended", runId, state: "not_done", summary: limitLine(blocked, view.upgrade ?? null), end });
    }
    this.release(owner);
    return true;
  }

  // ask-less (decision 48): a job starts whatever is left on the plan (refuseOverPlan ends it when nothing is); its money
  // cap is the smaller of its own and what is left of the window and the week (Jev 0.62 on starting with a small cap:
  // own call). A plan cap is written down, durably, before the run starts (Codex review 3, 4): the job's own cap, the
  // plan, and the allowance that bound it with its reset, so the run's end knows where its cap came from even after a
  // restart or a change of job class. No plan: the job's own limits.
  continuationLimits(record) {
    const limits = { ...(this.limitsFor ? this.limitsFor(record.job) : this.limits) };
    // A tapped batch already obtained bounded working room. Carry those exact
    // ceilings to its child; planCapped still tightens current spending room.
    if (record.plan?.planId && record.plan.answer === "approved" && !record.plan.autonomous) {
      for (const key of ["maxTurns", "maxToolCalls", "maxSnapshotArtifacts", "maxActiveMinutes", "maxOutwardProposals"]) {
        if (Number.isFinite(record.limits?.[key])) limits[key] = record.limits[key];
      }
    }
    return this.planCapped(record.job, limits);
  }

  planCapped(job, limits) {
    const plan = readPlan(this.stateRoot);
    // Codex review NSB-2: a job with no money cap of its own still gets the plan's caps.
    const own = Number.isFinite(limits?.maxModelCostUsd) ? limits.maxModelCostUsd : Infinity;
    if (!plan) return limits;
    const runs = readRuns(this.stateRoot);
    const m = meter(plan, runs, Date.now(), readSummaryCosts(this.stateRoot));
    // run-queue lane (RQ-02): what the other runs going now may still spend is not this run's.
    const left = Math.max(0, m.leftUsd - this.planReserved(job.id, runs));
    // no-surprise-bills: never more than the job's share of the week. `bound`: which one set the cap ("plan" when what
    // is left is the smaller or equal one, so the plan's own end speaks).
    const share = jobCapUsd(plan.id, plan.weekUsd);
    const cap = Math.min(left, share);
    if (cap >= own) return limits;
    const bound = left <= share ? "plan" : "job";
    // Not written (a full disk): the cap still holds; the run's end then keeps its own words.
    try { this.writePlanCaps({ ...this.readPlanCaps(), [job.id]: { own, cap, bound, plan: plan.id, which: m.binding.which, resetsAt: m.binding.resetsAt, at: new Date().toISOString() } }); } catch { /* see above */ }
    return { ...limits, maxModelCostUsd: cap };
  }

  // run-queue lane (RQ-02): what the runs going now (other than `exceptJobId`) may still spend: each one's cap less what
  // its run record shows it used so far. paused-holds lane: a run that waits for the customer (a pause, a help wait, a
  // card) holds only what it spent; it may spend again only after resumeCap gave it what is left then.
  planReserved(exceptJobId = null, runs = readRuns(this.stateRoot)) {
    let reserved = 0;
    for (const key of this.slotKeys) {
      if (this.waitsForCustomer(key)) continue;
      const jobId = this.slots[key]?.jobId;
      const cap = jobId && jobId !== exceptJobId ? this.runCaps.get(jobId) : undefined;
      if (!Number.isFinite(cap)) continue;
      // paused-holds (Codex review PH-01): the cap is model money only, so only model money counts against it; the rest
      // it spent is in the plan's meter already.
      const heldRun = this.slots[key]?.runId;
      const used = runs.filter((record) => record.jobId === jobId && (!heldRun || record.runId === heldRun)).reduce((sum, record) => sum + modelCostUsd(record), 0);
      reserved += Math.max(0, cap - used);
    }
    return reserved;
  }

  // paused-holds lane: does the run in this place wait for the customer (not while it resumes)?
  // (Codex review PH-04) A wait being stopped still counts: it spends nothing, and a refused stop gives it back as it was.
  waitsForCustomer(key) {
    const held = this.slots[key];
    return !!held?.wait && (held.phase !== "resuming" || held.ending === true);
  }

  // paused-holds lane: a run that waited goes on with the smaller of its cap and what it spent plus what is left on the
  // plan less what the other runs going may still spend (decision 48: with nothing left, the runner ends it on its money
  // cap at once, and planEnd says Limit reached with what it found). Called as it resumes, before anything is awaited,
  // so no run starts in between. The lower cap is its plan cap entry (planEnd). undefined: no plan or no known cap, or
  // the plan still has room for all of it (the runner's resume then keeps its cap).
  resumeCap(suspension) {
    const plan = readPlan(this.stateRoot);
    const runs = readRuns(this.stateRoot);
    const record = runs.find((candidate) => candidate.runId === suspension.runId);
    const cap = this.runCaps.get(suspension.jobId) ?? record?.limits?.maxModelCostUsd;
    if (!Number.isFinite(cap)) return undefined;
    this.runCaps.set(suspension.jobId, cap);
    if (!plan) return undefined;
    const m = meter(plan, runs, Date.now(), readSummaryCosts(this.stateRoot));
    const room = Math.max(0, m.leftUsd - this.planReserved(suspension.jobId, runs));
    const byPlan = modelCostUsd(record) + room;
    // no-surprise-bills (Codex review NSB-1): never past the job's share either, even for a run paused with a bigger cap
    // (one from before the share, or before a plan change); one that already spent its share stops at its next call.
    const share = jobCapUsd(plan.id, plan.weekUsd);
    const lower = Math.min(byPlan, share);
    if (lower >= cap) return undefined;
    this.runCaps.set(suspension.jobId, lower);
    const own = this.readPlanCaps()[suspension.jobId]?.own ?? cap;
    try { this.writePlanCaps({ ...this.readPlanCaps(), [suspension.jobId]: { own, cap: lower, bound: byPlan <= share ? "plan" : "job", plan: plan.id, which: m.binding.which, resetsAt: m.binding.resetsAt, at: new Date().toISOString() } }); } catch { /* the cap still holds */ }
    return lower;
  }

  // run-queue lane (RQ-02): true while the runs going now hold all that is left on the plan; a new request then waits
  // for one of them to end. Without runs going, a used-up plan ends a request at once as before (refuseOverPlan).
  planFull() {
    const plan = readPlan(this.stateRoot);
    if (!plan) return false;
    const runs = readRuns(this.stateRoot);
    const reserved = this.planReserved(null, runs);
    if (reserved <= 0) return false;
    return meter(plan, runs, Date.now(), readSummaryCosts(this.stateRoot)).leftUsd - reserved <= 1e-9;
  }

  planCapsPath() { return join(this.stateRoot, "plan", "caps.json"); }
  readPlanCaps() { try { const caps = readJson(this.planCapsPath()); return caps && typeof caps === "object" && !Array.isArray(caps) ? caps : {}; } catch { return {}; } }
  // Entries of jobs that never ended here (a crash before the start) leave after 8 days.
  writePlanCaps(caps) {
    const old = Date.now() - 8 * 24 * 3600_000;
    writeJsonDurable(this.planCapsPath(), Object.fromEntries(Object.entries(caps).filter(([, entry]) => Date.parse(entry?.at) > old)));
  }

  // ask-less: a run that reached the money cap the plan set ended on the plan's limit, not on its size: the chat's end
  // says Limit reached with the plan's line and keeps what the run found. When the plan changed since the start (a
  // reset, an upgrade), it says the run stopped at what was left then. A run that proposed or made an outward action
  // keeps the runner's end, which offers no Try again (Codex review 5). The run record keeps job_too_big, so the meter
  // still counts what the run used. null: the run's own end stands.
  planEnd(result) {
    if (result.end?.code !== "job_too_big" || result.stop?.kind !== "limit" || result.stop.limit !== "maxModelCostUsd") return null;
    const entry = this.readPlanCaps()[result.jobId];
    if (!entry || !Number.isFinite(entry.cap) || Math.abs((result.limits?.maxModelCostUsd ?? NaN) - entry.cap) > 1e-9) return null;
    if ((result.usage?.outwardProposals ?? 0) > 0 || (result.receipts ?? []).length > 0) return null;
    const plan = readPlan(this.stateRoot);
    if (!plan) return null;
    const tooBig = endLine(result.end);
    // no-surprise-bills: the job's own share of the week stopped it, not the plan: its line first, then what it found
    // (the runner's last word), and Go on (a new job with a new share, in the same chat).
    if (entry.bound === "job") {
      const found = typeof result.summary === "string" ? result.summary.split(tooBig).map((part) => part.trim()).filter(Boolean).join("\n\n") : "";
      return { summary: [jobCapLine(Math.round(jobShare(entry.plan) * 100)), found].filter(Boolean).join("\n\n"), end: { code: "job_too_big", label: JOB_CAP_LABEL, action: "go_on" } };
    }
    const m = meter(plan, readRuns(this.stateRoot), Date.now(), readSummaryCosts(this.stateRoot));
    const upgrade = planView(plan, m).upgrade ?? null;
    const same = plan.id === entry.plan && !(Date.parse(entry.resetsAt) <= Date.now());
    const line = same ? limitLine({ which: entry.which, resetsAt: entry.resetsAt }, upgrade) : "This job used what was left on your plan when it started, so I stopped. Your plan has room again now.";
    const summary = typeof result.summary === "string" && result.summary.includes(tooBig) ? result.summary.replaceAll(tooBig, line).replace(`${line}\n\n${line}`, line) : [line, result.summary].filter(Boolean).join("\n\n");
    const end = same
      ? { code: "limit_reached", label: "Limit reached", action: upgrade ? "upgrade" : "wait_until", ...(entry.resetsAt ? { resetsAt: entry.resetsAt } : {}) }
      : { code: "limit_reached", label: "Limit reached", action: "try_again" };
    return { summary, end };
  }

  ensureCustomerMessage({ messageId, text, origin, refused }) {
    if (this.hasEvent((event) => event.type === "customer_message" && event.messageId === messageId)) return;
    this.eventLog.append({ type: "customer_message", messageId, text, ...origin });
    if (refused) this.eventLog.append({ type: "agent_message", text: refused, ...(origin?.agentId ? { agentId: origin.agentId } : {}) });
  }

  // ---- the queue ------------------------------------------------------------------------------------

  saveQueue() {
    writeJsonDurable(this.queuePath(), {
      entries: this.queue.map(({ starting, ...entry }) => entry),
    });
  }

  queueCancelled(jobId) {
    return this.hasEvent((event) => event.type === "agent_message" && event.queue?.jobId === jobId && event.queue.state === "cancelled");
  }

  // Where each waiting request stands: the run in its slot (if any) plus the requests before it in the same
  // slot. A queued event goes out only when that number changed, so the chat always shows the latest.
  publishQueue() {
    const waiting = this.queue.filter((entry) => !entry.starting);
    if (waiting.length === 0) return;
    const events = this.eventLog.after(0);
    const planFull = this.planFull();
    for (const entry of waiting) {
      const before = waiting.slice(0, waiting.indexOf(entry)).filter((other) => other.slot === entry.slot).length;
      // ahead (the contract's "runs and requests before it in the same slot", Codex review RQ-04): the runs filling the
      // slot (none while it has a free place) and the requests waiting before it.
      const running = this.freeKey(entry.slot) === null ? this.slotKeys.filter((key) => kindOfSlot(key) === entry.slot && this.slots[key] !== null).length : 0;
      const ahead = running + before;
      // site-guard lane: a request for a site stopped today says so, with the stop's own words, and names the site.
      const stop = this.siteStopFor(entry.job, entry.slot);
      // named-agents lane: the other agent whose run holds the browser (its id in queue.holder; the chat shows its name).
      const holder = stop ? null : this.browserHolderFor(entry);
      const holds = stop ? null : this.customerHoldText(entry, holder, before);
      // input-bridge (BUGS NB5): a sign-in that waits on the live screen holds the browser (one from before a restart,
      // say): the chat offers one tap, continue that one or replace it with this one (its run, to stop it).
      const signIn = holds ? this.screenWaitRun(entry) : null;
      const shown = signIn ? this.customerHoldText(entry, holder, before, { choice: true }) : holds;
      const screen = !stop && !holds && entry.slot === "browser" && this.freeKey("browser") !== null && this.onScreen();
      const text = stop ? siteWaitText(stop) : shown ?? (screen ? ON_SCREEN_WAIT_TEXT : null) ?? (planFull && !holder ? PLAN_WAIT_TEXT : queuedText(before, holder ? this.agents.nameOf(holder) : null, { slot: entry.slot, running, most: running >= this.researchRuns }));
      const last = events.findLast((event) => event.type === "agent_message" && event.queue?.jobId === entry.job.id);
      if (last?.queue?.state === "queued" && last.queue.ahead === ahead && (last.queue.site ?? null) === (stop?.site ?? null)
        && (last.queue.holder ?? null) === holder && (last.queue.signIn ?? null) === signIn && last.text === text) continue;
      this.eventLog.append({
        type: "agent_message", text,
        queue: { jobId: entry.job.id, state: "queued", ahead, ...(stop ? { site: stop.site } : {}), ...(holder ? { holder } : {}), ...(signIn ? { signIn } : {}) },
      });
    }
  }

  // paused-holds lane: the words for a browser request while the browser's run waits for the customer (it never ends by
  // itself), naming that request by the start of the customer's own words for it; null otherwise.
  // browser-jobs: only while the plan runs one browser job at a time (with more, the request waits for any of them).
  customerHoldText(entry, holder, before, { choice = false } = {}) {
    const keys = this.browserKeys();
    if (entry.slot !== "browser" || keys.length !== 1 || !this.waitsForCustomer(keys[0])) return null;
    const held = this.slots[keys[0]];
    const messageId = `msg_${String(held.jobId ?? "").slice(4)}`;
    const quote = this.eventLog.after(0).find((event) => event.type === "customer_message" && event.messageId === messageId)?.text ?? null;
    return holderWaitText(held.wait, { quote, agent: holder ? this.agents.nameOf(holder) : null, before, choice });
  }

  // input-bridge (NB5): the run of the sign-in that waits on the live screen and holds the browser a request needs.
  screenWaitRun(entry) {
    const keys = this.browserKeys();
    if (entry.slot !== "browser" || keys.length !== 1) return null;
    const held = this.slots[keys[0]];
    return held?.wait === "help_handback" && held.phase !== "resuming" && typeof held.runId === "string" && /^[\w-]{1,80}$/.test(held.runId) ? held.runId : null;
  }

  // named-agents lane: the agent whose run holds the browser a waiting browser request needs, when that is another
  // agent than the request's own (else null: the queued line says it as before).
  browserHolderFor(entry) {
    const keys = this.browserKeys();
    const held = keys.length === 1 ? this.slots[keys[0]] : null;
    if (entry.slot !== "browser" || !held?.jobId) return null;
    const holder = this.agentIndex.jobAgent(held.jobId);
    return holder === (entry.agentId ?? FIRST_AGENT) ? null : holder;
  }

  // Read-only scheduling evidence, scoped like the job's chat history. Never expose another chat's routines.
  routinesForJob(jobId) {
    if (!this.routines) return null;
    const agentId = this.agentIndex.jobAgent(jobId);
    const chatId = this.agentIndex.jobChat(jobId);
    return this.routines.view().filter((r) => (r.agentId ?? FIRST_AGENT) === agentId && (r.chatId ?? FIRST_CHAT) === chatId)
      .map(({ routineId, kind, text, state, nextAt, every }) => ({ routineId, kind, text, state, nextAt, ...(every ? { every } : {}) }));
  }

  // 7r: followed instructions for the job's agent, refreshed every turn.
  instructionsFor(jobId) {
    return this.agents.instructionsOf(this.agentIndex.jobAgent(jobId));
  }

  // model-choice lane: the models an agent may run on ([] until openCellAgentHost sets the list), and the model the
  // agent of a job picked (null: the cell's own models).
  modelChoices() {
    return Array.isArray(this.modelChoiceList) ? this.modelChoiceList : [];
  }

  pickedModelFor(jobId) {
    return typeof this.agents?.modelOf === "function" ? this.agents.modelOf(this.agentIndex.jobAgent(jobId)) : null;
  }

  // named-agents lane: does this agent have work going (a run, a request waiting, a card or a sign-in open)? A wait
  // keeps its slot, so the slots and the queue tell all of it.
  agentBusy(agentId) {
    return this.slotKeys.some((key) => this.slots[key]?.jobId && this.agentIndex.jobAgent(this.slots[key].jobId) === agentId)
      || this.queue.some((entry) => (entry.agentId ?? FIRST_AGENT) === agentId);
  }

  // codex-gap (item 4): a research run's one short question (the runner's ask sink), posted as a plain chat line of the
  // run's agent: no runId, so it shows as a message, not a status line. The run goes on; nothing waits for the answer.
  postQuestion({ runId, jobId, question } = {}) {
    if (typeof question !== "string" || !question.trim() || typeof runId !== "string") return false;
    this.eventLog.append({ type: "agent_message", text: question.trim().slice(0, 200), ...this.agentOfWork({ jobId, runId }) });
    return true;
  }

  // privacy-guard (decision 76): the runner's one tap question before a protected value leaves, as a card in the run's
  // agent and chat. `words` are the exact words (the customer's own data, shown to them as text only); `site` is a site
  // key, null for a web search. The run goes on; the tap comes back through answerPrivateAsk.
  postPrivateAsk({ runId, jobId, askId, words, site, authorityQuestionId } = {}) {
    if (typeof runId !== "string" || typeof askId !== "string" || !/^pask_[a-z0-9]{6,40}$/.test(askId)) return false;
    if (typeof words !== "string" || !words.trim() || (site !== null && (typeof site !== "string" || !site))) return false;
    if (authorityQuestionId !== undefined) {
      if (typeof authorityQuestionId !== "string" || !/^authority_[a-f0-9]{64}$/.test(authorityQuestionId)) return false;
      const record = this.runRecords().find(r => r.runId === runId && r.jobId === jobId);
      if (!record || !["running", "suspended"].includes(record.status)) return false;
    }
    this.eventLog.append({ type: "private_ask", askId, runId, jobId: typeof jobId === "string" ? jobId : "", words: words.trim().slice(0, 120), site: site ? site.slice(0, 253) : null,
      ...(authorityQuestionId ? { authorityQuestionId } : {}), ...this.agentOfWork({ jobId, runId }) });
    return true;
  }

  // sc3 slice 1: a message the customer sends from their own app, as a card in the run's chat. The cell checks it again:
  // a known app, the message only (at most 1000 characters), and the link exactly the app's documented one for that
  // message (and a number, as digits, when the runner put one in). Nothing is sent and nothing waits for an answer.
  postHandToApp({ runId, jobId, cardId, app, text, href, subject, mailProposalId, joinCardId, rank } = {}) {
    if (typeof runId !== "string" || typeof cardId !== "string" || !HAND_ID.test(cardId) || !HAND_TO_APPS.includes(app)) return false;
    if (typeof text !== "string" || !text.trim() || Array.from(text).length > 1000 || typeof href !== "string") return false;
    // sc3 slice 2: a subject (email only, one line), the mail card it joins (its proposal id) or the hand-off it joins.
    if (subject !== undefined && (app !== "mail" || typeof subject !== "string" || !subject.trim() || Array.from(subject).length > 200 || /[\p{Cc}\p{Cf}]/u.test(subject))) return false;
    if (mailProposalId !== undefined && (typeof mailProposalId !== "string" || !MAIL_PROPOSAL_ID.test(mailProposalId))) return false;
    if (joinCardId !== undefined && (typeof joinCardId !== "string" || !HAND_ID.test(joinCardId) || joinCardId === cardId || mailProposalId !== undefined)) return false;
    if (rank !== undefined && (!Number.isInteger(rank) || rank < 0 || rank > 9)) return false;
    if (handToAppLinkTo(app, text, href, subject ?? null) === undefined) return false;
    if (this.hasEvent((event) => event.type === "hand_to_app" && event.cardId === cardId)) return true;
    this.eventLog.append({ type: "hand_to_app", cardId, runId, jobId: typeof jobId === "string" ? jobId : "", app, text, href, ...(subject !== undefined ? { subject } : {}),
      ...(mailProposalId !== undefined ? { mailProposalId } : {}), ...(joinCardId !== undefined ? { joinCardId } : {}), ...(rank !== undefined ? { rank } : {}), ...this.agentOfWork({ jobId, runId }) });
    return true;
  }
  // sc3 slice 2: the mail card for the same message came after the hand-off: the hand-off's event again, with the mail
  // card's id, so the chat shows one card from now on. Once; only for this run's own card.
  joinHandToApp({ runId, cardId, mailProposalId } = {}) {
    if (typeof runId !== "string" || typeof cardId !== "string" || !HAND_ID.test(cardId) || typeof mailProposalId !== "string" || !MAIL_PROPOSAL_ID.test(mailProposalId)) return false;
    const events = this.eventLog.after(0).filter((event) => event.type === "hand_to_app" && event.cardId === cardId);
    const first = events[0];
    if (!first || first.runId !== runId || first.joinCardId) return false;
    if (events.some((event) => event.mailProposalId)) return events.some((event) => event.mailProposalId === mailProposalId);
    const { at: _at, seq: _seq, ...card } = first;
    this.eventLog.append({ ...card, mailProposalId });
    return true;
  }


  // bug-review-only-request-no-send-fallback-1101 (b29): the review-only card, as a chat event. Checked: its own id, the run, 1 to
  // 20 rows of a name and an http(s) link. No route answers it (there is nothing to answer); it holds no plan, proposal or
  // approval id. Once per card.
  postReviewOnly({ runId, jobId, cardId, rows } = {}) {
    if (typeof runId !== "string" || !runId || typeof cardId !== "string" || !/^review_[a-f0-9]{16}$/.test(cardId) || !Array.isArray(rows) || !rows.length || rows.length > 20) return false;
    const clean = [];
    for (const row of rows) {
      if (!row || typeof row.name !== "string" || !row.name.trim() || row.name.length > 120 || typeof row.url !== "string" || row.url.length > 2000) return false;
      let url;
      try { url = new URL(row.url); } catch { return false; }
      if (url.protocol !== "https:" && url.protocol !== "http:") return false;
      clean.push({ name: row.name.trim(), url: url.href });
    }
    if (this.hasEvent((event) => event.type === "review_only" && event.cardId === cardId)) return true;
    this.eventLog.append({ type: "review_only", cardId, runId, jobId: typeof jobId === "string" ? jobId : "", rows: clean, ...this.agentOfWork({ jobId, runId }) });
    return true;
  }

  // The customer's tap (POST /private-asks/:askId { answer }): { status, body }. The runner takes it only while its run
  // is live and the card open; anything else closes the card as expired (the run went on without the words).
  // One tap at a time per card (Codex review 2): a second tap waits for the first and then sees its closing event.
  answerPrivateAsk(askId, answer) {
    this.privateAnswering ??= new Map();
    const before = this.privateAnswering.get(askId) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(() => this.answerPrivateAskOnce(askId, answer));
    this.privateAnswering.set(askId, next);
    void next.finally(() => { if (this.privateAnswering.get(askId) === next) this.privateAnswering.delete(askId); }).catch(() => undefined);
    return next;
  }
  async answerPrivateAskOnce(askId, answer) {
    if (answer !== "yes" && answer !== "leave_out") return { status: 400, body: { error: "answer is yes or leave_out" } };
    let asked = null;
    let closed = null;
    for (const event of this.eventLog.after(0)) {
      if (event.type === "private_ask" && event.askId === askId) asked = event;
      if (event.type === "private_ask_closed" && event.askId === askId) closed = event;
    }
    if (!asked) return { status: 404, body: { error: "There is no such card. Reload the chat." } };
    if (closed) return closed.answer === answer ? { status: 200, body: { answer } } : { status: 409, body: { error: "This card is closed. Its first answer stands; reload the chat to see it.", answer: closed.answer } };
    const ids = { askId, runId: asked.runId };
    if (asked.authorityQuestionId) {
      const record = this.runRecords().find(r => r.runId === asked.runId && r.jobId === asked.jobId);
      if (!record || !["running", "suspended"].includes(record.status)) {
        this.eventLog.append({ type: "private_ask_closed", ...ids, answer: "expired", ...this.agentOfWork({ jobId: asked.jobId, runId: asked.runId }) });
        return { status: 409, body: { error: "This task has ended. Ask again to start a new one.", answer: "expired" } };
      }
      // Persist the authenticated tap before waking the agent. It cannot approve its own question.
      try { await withTimeout(this.customer.answerAuthority(asked.jobId, asked.authorityQuestionId, answer), BROKER_CALL_MS); }
      catch { return { status: 503, body: { error: "That answer could not be saved. Try again." } }; }
    }
    const taken = await this.runner.privateAnswer?.(asked.runId, askId, answer);
    this.eventLog.append({ type: "private_ask_closed", ...ids, answer: taken ? answer : "expired", ...this.agentOfWork({ jobId: asked.jobId, runId: asked.runId }) });
    return taken ? { status: 200, body: { answer } } : { status: 409, body: { error: "This task has ended. Ask again to start a new one.", answer: "expired" } };
  }

  // A run that ended closes its open private_ask cards as expired (it went on without those words).
  closePrivateAsks(runId, jobId) {
    const open = new Set();
    for (const event of this.eventLog.after(0)) {
      if (event.type === "private_ask" && event.runId === runId) open.add(event.askId);
      if (event.type === "private_ask_closed" && event.runId === runId) open.delete(event.askId);
    }
    for (const askId of open) this.eventLog.append({ type: "private_ask_closed", askId, runId, answer: "expired", ...this.agentOfWork({ jobId, runId }) });
  }

  // codex-gap (item 4): the one run of this agent and chat (lane chats) that waits for an answer to its question, or null.
  // Two runs waiting is not routed (Codex review 6): the message is a request of its own.
  async answeringRun(agentId, chatId) {
    const waiting = [];
    for (const key of this.slotKeys) {
      const held = this.slots[key];
      if (!held?.runId || !held.jobId || this.agentIndex.jobAgent(held.jobId) !== agentId) continue;
      if (this.agentIndex.jobChat(held.jobId) !== chatId) continue;
      if (await this.runner.waitingAnswer?.(held.runId)) waiting.push(held.runId);
    }
    return waiting.length === 1 ? waiting[0] : null;
  }

  // lane chats (Codex review F2): a message whose admission failed before it was recorded binds its job to no chat.
  forgetUnrecorded(clientMessageId) {
    if (typeof clientMessageId !== "string") return;
    const digest = createHash("sha256").update(clientMessageId).digest("hex").slice(0, 32);
    const jobId = `job_${digest}`;
    if (this.queue.some((entry) => entry.job.id === jobId) || this.slotKeys.some((key) => this.slots[key]?.jobId === jobId)) return;
    if (this.hasEvent((event) => event.type === "customer_message" && event.messageId === `msg_${digest}`)) return;
    this.agentIndex.forgetJob(jobId);
  }

  // lane chats (7m): does this chat have work going? The same test as agentBusy, for one chat of the agent, plus a
  // contact card still open (it outlives its run; Codex review F4).
  chatBusy(agentId, chatId) {
    const ours = (jobId) => this.agentIndex.jobAgent(jobId) === agentId && this.agentIndex.jobChat(jobId) === chatId;
    if (this.slotKeys.some((key) => this.slots[key]?.jobId && ours(this.slots[key].jobId))
      || this.queue.some((entry) => (entry.agentId ?? FIRST_AGENT) === agentId && (entry.chatId ?? FIRST_CHAT) === chatId)) return true;
    const events = this.eventLog.after(0);
    const closed = new Set(events.filter((event) => event.type === "contact_closed").map((event) => event.contactId));
    return events.some((event) => event.type === "contact_found" && !closed.has(event.contact?.contactId)
      && (event.agentId ?? FIRST_AGENT) === agentId && (event.chatId ?? FIRST_CHAT) === chatId);
  }

  // The agentId (none for a1) and chatId (none for c1) to write on a line about one run or job.
  agentOfWork({ jobId, runId } = {}) {
    const byRun = runId && this.agentIndex.runs.has(runId);
    const agent = byRun ? this.agentIndex.runAgent(runId) : this.agentIndex.jobAgent(jobId);
    const chat = byRun ? this.agentIndex.runChat(runId) : this.agentIndex.jobChat(jobId);
    return { ...(agent === FIRST_AGENT ? {} : { agentId: agent }), ...(chat === FIRST_CHAT ? {} : { chatId: chat }) };
  }

  // After a restart: an entry whose run already exists (the cell stopped between its start and its removal)
  // or that was cancelled leaves the queue; a waiting one gets any chat event it is missing. A request the
  // chat still shows as queued that is gone from the queue and never ran is closed as cancelled.
  repairQueue() {
    // A request the plan refused counts as ended: it never runs again, even after the limit resets (review F4).
    const ran = new Set([...this.runRecords().map((record) => record.jobId), ...this.planRefusedJobs()]);
    const before = this.queue.length;
    this.queue = this.queue.filter((entry) => !ran.has(entry.job.id) && !this.queueCancelled(entry.job.id));
    if (this.queue.length !== before) this.saveQueue();
    for (const entry of this.queue) this.ensureCustomerMessage(entry);
    const waiting = new Set(this.queue.map((entry) => entry.job.id));
    const shown = new Set(this.eventLog.after(0).filter((event) => event.type === "agent_message" && event.queue?.state === "queued").map((event) => event.queue.jobId));
    for (const jobId of shown) {
      if (waiting.has(jobId) || ran.has(jobId) || this.queueCancelled(jobId)) continue;
      this.eventLog.append({ type: "agent_message", text: "This queued request was lost when your computer restarted. Send it again.", queue: { jobId, state: "cancelled" } });
    }
  }

  // Cancels a request that has not started. Idempotent: a second cancel of the same request is fine.
  cancelQueued({ jobId } = {}) {
    if (typeof jobId !== "string" || jobId === "") throw badRequest("jobId is required");
    const entry = this.queue.find((candidate) => candidate.job.id === jobId);
    if (!entry) {
      if (this.queueCancelled(jobId)) return { cancelled: true };
      if (this.slotKeys.some((key) => this.slots[key]?.jobId === jobId) || this.runRecords().some((record) => record.jobId === jobId)) {
        throw conflict("This request has already started, so it can no longer be cancelled.");
      }
      throw notFound("There is no waiting request with this id.");
    }
    if (entry.starting) throw conflict("This request is starting now, so it can no longer be cancelled.");
    // The event is the decision (durable first): a restart drops an entry that has it.
    this.eventLog.append({ type: "agent_message", text: "Cancelled. This request will not run.", queue: { jobId, state: "cancelled" } });
    this.queue = this.queue.filter((candidate) => candidate !== entry);
    this.saveQueue();
    this.publishQueue();
    return { cancelled: true };
  }

  scheduleDrain() {
    if (!this.ready || this.deleting) return;
    void this.drain().catch((error) => {
      this.eventLog.append({ type: "agent_message", text: `A waiting request could not start: ${error.message}` });
    });
  }

  retryDrainLater() {
    if (this.drainTimer !== null) return;
    this.drainTimer = setTimeout(() => { this.drainTimer = null; this.scheduleDrain(); }, this.brokerRetryMs);
    this.drainTimer.unref?.();
  }

  // One pass at a time; a call during a pass runs one more pass after it.
  drain() {
    if (this.draining) {
      this.drainAgain = true;
      return this.draining;
    }
    this.draining = (async () => {
      do {
        this.drainAgain = false;
        await this.drainOnce();
      } while (this.drainAgain);
    // paused-holds lane: a call after the last pass looked but before this ends is not lost (it found `draining` set).
    })().finally(() => { this.draining = null; if (this.drainAgain) this.scheduleDrain(); });
    return this.draining;
  }

  // Starts the oldest waiting request of each free slot, unless the broker is stopped (a stop latch or an
  // unknown outcome): then the queue waits until the stop is cleared.
  async drainOnce() {
    // lane trust (Codex review 2): nothing starts once Delete everything began, also after the awaits below.
    if (this.deleting) return;
    // stuck-jobs (F2): no request starts while the update holds the cell; the queue looks again shortly.
    if (this.updateHeld()) { this.retryDrainLater(); return; }
    // site-guard lane: the site stops first (new ones and ended ones reach the chat; a request for a stopped site waits).
    try {
      await this.syncSiteStops();
    } catch (error) {
      if (brokerUnavailable(error)) {
        this.retryDrainLater();
        return;
      }
      throw error;
    }
    // drive-it lane: a running job waiting to move to the browser goes before any queued browser request.
    if (this.browserWaiter !== null) await this.serveBrowserWaiter();
    const waitsOnSite = (entry) => this.siteStopFor(entry.job, entry.slot) !== null;
    const planFull = this.planFull();
    const onScreen = this.onScreen();
    const due = () => this.slotKeys.filter((key) => !planFull && this.placeOpen(key) && !(kindOfSlot(key) === "browser" && (this.browserWaiter !== null || onScreen))
      && this.queue.some((entry) => entry.slot === kindOfSlot(key) && !entry.starting && !waitsOnSite(entry)));
    if (due().length === 0) {
      this.publishQueue();
      return;
    }
    let status;
    try {
      status = await this.agentBroker.status();
    } catch (error) {
      if (brokerUnavailable(error)) {
        this.retryDrainLater();
        return;
      }
      throw error;
    }
    if (status?.stopped) {
      this.publishQueue();
      return;
    }
    for (const key of due()) {
      if (this.deleting) return;
      const entry = this.queue.find((candidate) => candidate.slot === kindOfSlot(key) && !candidate.starting && !waitsOnSite(candidate));
      if (entry && this.slots[key] === null) await this.startQueued(entry);
    }
    this.publishQueue();
  }

  async startQueued(entry) {
    const { job, slot } = entry;
    entry.starting = true;
    const key = this.claim(slot, job);
    try {
      await this.customer.registerJob(job);
    } catch (error) {
      if (!String(error?.message ?? "").includes("job already exists")) {
        entry.starting = false;
        if (this.slots[key]?.jobId === job.id) this.slots[key] = null;
        if (brokerUnavailable(error)) {
          this.retryDrainLater();
          return;
        }
        // A final refusal: this request can never start; it leaves the queue and the chat says why.
        this.eventLog.append({ type: "agent_message", text: `This request could not start (${error.message}). Send it again.`, queue: { jobId: job.id, state: "cancelled" } });
        this.queue = this.queue.filter((candidate) => candidate !== entry);
        this.saveQueue();
        this.drainAgain = true;   // the next request for this slot goes now [review PJ-002]
        return;
      }
    }
    // A run for it exists already (the cell stopped between its start and its removal from the queue).
    if (!this.runRecords().some((record) => record.jobId === job.id)) this.launch(job, key, entry.messageId, Array.isArray(entry.fileIds) ? entry.fileIds : [], entry.agentId ?? FIRST_AGENT);
    else if (this.slots[key]?.jobId === job.id) this.slots[key] = null;
    this.queue = this.queue.filter((candidate) => candidate !== entry);
    this.saveQueue();
  }

  // The current browser job's site targets, for the service counts (service-usage.mjs). [any-site lane] A
  // research-slot run has no targets, so its steps never count a site.
  currentSiteOrigins() { return [...new Set([...this.siteOrigins.values()].flat())]; }

  // access lane: why the site browser is in use now (a run in the browser slot, a card waiting, a sign-in request
  // open), or null. A sign-out waits for all of them (integrator review: never while a run, card or help is open).
  browserBusy() {
    if (this.browserHeld()) return "Tallis is working in its browser now.";
    const open = (opened, closed, key) => {
      const ids = new Set();
      for (const event of this.eventLog.after(0)) {
        if (event.type === opened) ids.add(event[key]);
        if (event.type === closed) ids.delete(event[key]);
      }
      return ids.size > 0;
    };
    if (open("approval_needed", "approval_closed", "proposalId")) return "A card is waiting for your answer.";
    if (this.eventLog.after(0).some((e) => e.type === "plan_needed" && !this.hasEvent((c) => c.type === "plan_closed" && c.planId === e.plan?.planId))) return "A plan is waiting for your answer.";
    if (open("help_needed", "help_closed", "helpId")) return "A sign-in request is open.";
    return null;
  }
  // access lane: Remove holds the browser slot while it clears (review A4): no run starts meanwhile (a new request
  // queues, as behind any browser run), and a second Remove waits. Returns the release, or null when the slot is held.
  // browser-jobs: it holds every browser place, so no job starts in another tab meanwhile.
  reserveBrowser() {
    if (this.browserHeld()) return null;
    const runId = `access-${randomUUID()}`;
    for (const key of BROWSER_KEYS) this.slots[key] = { phase: "signing-out", jobId: null, runId };
    this.takeBrowser("browser");
    return () => {
      for (const key of BROWSER_KEYS) if (this.slots[key]?.runId === runId) this.slots[key] = null;
      this.scheduleDrain();
    };
  }
  // access lane: Remove on a browser site (the route checks browserBusy() and holds reserveBrowser()).
  async signOutSite(site) {
    if (!this.session?.context || !this.session.page) throw new Error("the site browser is not attached");
    return signOutOfSite(this.session.context, this.session.page, site);
  }
  // access lane: what the site browser holds now, by site (one read of its cookies).
  heldSites() { return heldSites(this.session?.context ?? null); }

  // trust-small (NA-07, NA-06): the name of the agent a job was for, as the customer named it; null while the customer
  // has one agent and it was Agent 1's (nothing to tell apart then).
  agentNameOfJob(jobId) {
    return typeof jobId === "string" && jobId ? this.agentNameOf(this.agentIndex.jobAgent(jobId)) : null;
  }
  agentNameOfRun(runId) {
    return typeof runId === "string" && runId ? this.agentNameOf(this.agentIndex.runAgent(runId)) : null;
  }
  agentNameOf(id) {
    if (id === FIRST_AGENT && this.agents.list().length < 2) return null;
    return this.agents.nameOf(id);
  }
  // lane undo (7l): one site's cookies before a Remove, and putting them back on Undo (the route holds the browser slot).
  async siteCookies(site) {
    if (!this.session?.context) throw new Error("the site browser is not attached");
    return (await this.session.context.cookies()).filter((c) => cookieOfSite(c.domain, site));
  }
  async restoreSiteCookies(cookies) {
    if (!this.session?.context) throw new Error("the site browser is not attached");
    await this.session.context.addCookies(cookies);
  }

  suspensionState(suspension) {
    return readJson(join(this.stateRoot, suspension.state.path));
  }

  sameSuspension(suspension) {
    return this.keyOfSuspension(suspension) !== null;
  }

  closeWait(suspension, answer, { via = "pill", reason = null } = {}) {
    if (suspension.wait === "customer_pause") {
      if (!this.hasEvent((event) => event.type === "customer_resumed" && event.pauseId === suspension.pauseId)) {
        this.eventLog.append({ type: "customer_resumed", runId: suspension.runId, pauseId: suspension.pauseId, via: via === "chat" ? "chat" : "pill" });
      }
      return;
    }
    if (suspension.wait === "customer_answer" && suspension.planId) {
      if (!this.hasEvent((event) => event.type === "plan_closed" && event.planId === suspension.planId)) {
        const kept = answer === "approved" ? this.planKept.get(suspension.planId) : undefined;
        this.eventLog.append({ type: "plan_closed", planId: suspension.planId, answer: answer === "approved" || answer === "rejected" ? answer : "expired",
          ...(typeof kept === "number" ? { kept } : {}), ...this.agentOfWork(suspension) });
      }
      this.planKept.delete(suspension.planId);
      return;
    }
    if (suspension.wait === "customer_answer") {
      if (!this.hasEvent((event) => event.type === "approval_closed" && event.proposalId === suspension.proposalId)) {
        // reject-reason: only a flag that words came with the reject, never the words (a forget leaves no copy).
        // trust-small: the run that asked (additive, as on approval_needed), so each answer is tied to its card's run.
        this.eventLog.append({ type: "approval_closed", proposalId: suspension.proposalId, answer, ...(reason ? { withReason: true } : {}),
          ...(suspension.runId ? { runId: suspension.runId } : {}) });
      }
      return;
    }
    // signin-flow (MO7): a sign-in ask that went on with no card (signedInAlready) closes nothing in the chat.
    if (suspension.noCard) return;
    if (!this.hasEvent((event) => event.type === "help_closed" && event.helpId === suspension.helpId)) {
      this.eventLog.append({
        type: "help_closed",
        helpId: suspension.helpId,
        reason: answer === "handed_back" || answer === "revoked" ? answer : "expired",   // revoked: the customer's Stop
        ...(answer === "handed_back" && typeof suspension.signedIn === "boolean" ? { signedIn: suspension.signedIn } : {}),
      });
    }
    // input-bridge (NB5): the wait's page address goes with the wait.
    if (typeof this.stateRoot === "string" && /^[\w-]{1,80}$/.test(String(suspension.helpId ?? ""))) rmSync(join(this.stateRoot, "help-pages", `${suspension.helpId}.json`), { force: true });
  }

  async resumeSuspension(suspension, answer, { via = "pill", note = "", pointed = null } = {}) {
    const key = this.keyOfSuspension(suspension);
    if (key === null) return;
    // stuck-jobs: a wait being stopped never resumes; its answer is kept for the case the stop is refused (deferred).
    if (this.slots[key]?.ending) { this.slots[key].deferred = { answer, via, note, ...(pointed ? { pointed } : {}) }; return; }
    // stuck-jobs (F2): nor while the update holds the cell: it resumes when the hold ends, or after the restart.
    if (this.deferWhileHeld(() => this.resumeSuspension(suspension, answer, { via, note, pointed }))) return;
    if (this.waitTimer !== null && suspension.wait === "help_handback") {
      clearTimeout(this.waitTimer);
      this.waitTimer = null;
    }
    this.slots[key] = { ...suspension, phase: "resuming" };
    const capUsd = this.resumeCap(suspension);
    this.publishQueue();
    // point-at-page (review f6): the slot is the run's again (no new point read starts); one going on ends first.
    if (kindOfSlot(key) === "browser" && this.pointReading) await this.pointReading;
    if (kindOfSlot(key) === "browser") this.takeBrowser(key);
    // reject-reason: the run reads the customer's words once, as quoted data in its tool note (only on a reject).
    let reason = null;
    if (suspension.wait === "customer_answer") {
      reason = answer === "rejected" ? this.rejectReasons.get(suspension.proposalId) ?? null : null;
      this.rejectReasons.delete(suspension.proposalId);
      if (reason) note = reason;
    }
    this.closeWait(suspension, answer, { via, reason });
    const suffix = suspension.wait === "customer_answer" ? "decision" : suspension.wait === "customer_pause" ? "resume" : "help";
    const event = { id: `${suspension.continuationId}:${suffix}`, continuationId: suspension.continuationId, kind: answer, at: new Date().toISOString() };
    // point-at-page: only a pause's resume carries the customer's point (their message's).
    const point = suspension.wait === "customer_pause" && pointed ? { pointed } : {};
    const opts = { ...(suspension.automationDenied ? { automationDenied: true } : {}), ...(note ? { customerNote: note, ...point } : {}), ...(capUsd !== undefined ? { maxModelCostUsd: capUsd } : {}) };
    const outcome = await (Object.keys(opts).length ? this.runner.resume(event, opts) : this.runner.resume(event));
    await this.acceptOutcome(outcome, { key, jobId: suspension.jobId, runId: suspension.runId });
  }

  // browser-default lane (integrator items 3 and 4, BUG OZ4, decision 52): a help wait on a sign-in goes on by itself once
  // the sign-in is done, and the chat says so in one line; the customer's Done stays as the fallback. Looked at once as
  // the card opens and then every helpLookMs (reads only). Done: the page showed a sign-in (a form, a code to scan, a
  // login address, a code, a person check, a mail wait) and then another page that shows none at two looks in a row; or,
  // with no sign-in seen, the page moved to another address and the site set a cookie of a new name since the card opened
  // (a sign-in the first look missed, under a cookie box; Codex review: a rotating token alone is no sign-in), at two
  // looks in a row too (signin-watch: helpWatch). A wait whose page never showed a sign-in and got
  // no new session (a captcha, a check) waits for Done as before. An app that keeps a login address once signed in
  // waits for Done too (fails safe).
  watchHelpPage(suspension) {
    const key = this.keyOfSuspension(suspension);
    if (!this.helpLookMs || key === null || kindOfSlot(key) !== "browser") return;
    // signin-watch lane (BUGS SH1-SH4): the decision is helpWatch's: the page LEFT the sign-in (another page than every
    // sign-in page seen, or a new session at a new address) at two looks in a row, never only "no sign-in form here".
    const decide = helpWatch();
    let before = null;
    let firstUrl = null;
    const open = () => this.sameSuspension(suspension) && this.slots[key]?.helpId === suspension.helpId && this.slots[key]?.phase !== "resuming";
    const again = () => { setTimeout(look, this.helpLookMs).unref(); };
    // input-bridge (BUGS NB5): the wait's page address is kept on disk, so after a restart (a blank new tab) the page
    // the person signs in on is opened again instead of a white pane. Only an http(s) address the run itself had open.
    const savedPath = typeof this.stateRoot === "string" && /^[\w-]{1,80}$/.test(String(suspension.helpId ?? "")) ? join(this.stateRoot, "help-pages", `${suspension.helpId}.json`) : null;
    let reopened = false;
    const look = async () => {
      if (!open()) return;
      const page = this.sessionOf(key)?.page;
      if (page && savedPath) {
        let now = "";
        try { now = page.url() ?? ""; } catch { /* closed */ }
        if (/^https?:\/\//.test(now)) {
          if (readJson(savedPath)?.url !== now) { try { writeJsonDurable(savedPath, { url: now }); } catch { /* the page is still shown */ } }
        } else if (!reopened) {
          reopened = true;
          let url = null;
          try { url = readJson(savedPath)?.url ?? null; } catch { url = null; }
          if (typeof url === "string" && /^https?:\/\//.test(url)) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
          if (!open()) return;
        }
      }
      const read = page ? await readSignIn(page) : { shown: null, place: null, heads: "" };
      if (!open()) return;
      if (read.automationDenied) {
        // Resume only into PageTools' denial guard: no model turn, sign-in success or page action.
        // The runner ends with the direct-step line and keeps the gathered work.
        try { await this.handBack({ helpId: suspension.helpId, signedIn: false, automationDenied: true }); } catch { return again(); }
        return;
      }
      const cookies = page ? await sessionCookies(page) : null;
      if (!open()) return;
      let url = null;
      try { url = page?.url() ?? null; } catch { /* closed */ }
      before ??= cookies;
      firstUrl ??= url;
      const { shown } = read;
      const moved = !!url && url !== firstUrl;
      const newCookie = !!before && !!cookies && [...cookies].some((c) => !before.has(c));
      const signedIn = decide({ ...read, moved, newCookie });
      // first-login (Jev 0.92): what the last look saw, for GET /help: the phone's strip shows Done only once the page shows
      // no sign-in (or after a while), never beside a sign-in form the person is still filling in.
      this.helpLook = { helpId: suspension.helpId, page: shown === true ? "sign_in" : shown === false ? "clear" : null };
      if (!signedIn) return again();
      try { await this.handBack({ helpId: suspension.helpId, signedIn: true }); } catch { return again(); }
      this.eventLog.append({ type: "agent_message", text: SIGNED_IN_LINE, ...this.agentOfWork(suspension) });
    };
    setTimeout(look, 0).unref();
  }

  // Approved sends have their own deadline even though an ordinary customer pause is indefinite.
  // Each continuation owns its timer; a second browser job cannot replace it. The event log deduplicates the
  // reminder across process restarts. Recheck ownership after the broker read: a tap may have resumed meanwhile.
  async watchPausedPlan(suspension) {
    const open = () => {
      const key = this.keyOfSuspension(suspension);
      return key !== null && this.slots[key].phase !== "resuming";
    };
    this.pausedPlanTimers ??= new Map();
    const id = suspension.continuationId;
    clearTimeout(this.pausedPlanTimers.get(id));
    this.pausedPlanTimers.delete(id);
    if (!open()) return;
    const record = readJson(join(this.stateRoot, "runs", suspension.runId, "run.json"));
    if (record?.plan?.answer !== "approved" || !record.plan.planId) return;
    const again = (ms = 60_000) => {
      if (!open()) return;
      const timer = setTimeout(() => { void this.watchPausedPlan(suspension); }, Math.max(1, ms));
      timer.unref();
      this.pausedPlanTimers.set(id, timer);
    };
    const plan = await withTimeout(this.agentBroker.plan(record.plan.planId), this.stopCallMs ?? 5000).catch(() => null);
    if (!open()) return;
    if (!plan) { again(); return; }
    if (plan.runId !== suspension.runId || plan.state !== "approved") return;
    const remaining = (plan.kept ?? []).filter((lineId) => !Object.hasOwn(plan.used ?? {}, lineId));
    if (!remaining.length) return; // spent includes unknown attempts; they must never be retried
    const left = Date.parse(plan.expiresAt) - Date.now();
    if (!Number.isFinite(left)) { again(); return; }
    if (left <= 0) { this.endExpiredWait(suspension); return; }
    const text = "Your approved plan is still paused. Tap Let Tallis continue before it expires.";
    if (left <= 10 * 60_000 && !this.hasEvent((e) => e.type === "agent_message" && e.runId === suspension.runId && e.text === text)) {
      this.eventLog.append({ type: "agent_message", text, ...this.agentOfWork(suspension) });
    }
    again(Math.min(60_000, left, left > 10 * 60_000 ? left - 10 * 60_000 : left));
  }

  watchSuspension(suspension) {
    const owner = { key: this.keyOfSuspension(suspension) ?? "browser", jobId: suspension.jobId, runId: suspension.runId };
    if (suspension.wait === "help_handback") this.watchHelpPage(suspension);
    // pane-direct: a pause the customer asked for never ends by a timer (decision 24): only the customer resumes it.
    if (suspension.wait === "customer_pause") { void this.watchPausedPlan(suspension); return; }
    if (suspension.wait === "customer_answer") {
      // The wait is one held request to the broker process. If the broker restarts, the request
      // fails, and it is made again while this suspension is still the current one. Only a failed
      // wait is retried, never a resume. A final answer (no such proposal, a revoked credential)
      // means the approval can never be read: the run goes on as if it expired, so it ends without
      // acting instead of waiting forever [r4 review f2].
      // one-tap-job: a plan card waits on the plan, the same way.
      const wait = () => (suspension.planId ? this.agentBroker.awaitPlan(suspension.planId) : this.agentBroker.awaitDecision(suspension.proposalId)).then(
        (answer) => (answer === "expired" && this.cardTimedOut(suspension) && this.endExpiredWait(suspension) ? undefined
          : this.resumeSuspension(suspension, answer).catch((error) => this.failRun(error, owner))),
        (error) => {
          if (!this.sameSuspension(suspension)) return undefined;
          if (brokerUnavailable(error)) {
            setTimeout(() => { void wait(); }, this.brokerRetryMs).unref();
            return undefined;
          }
          this.eventLog.append({
            type: "agent_message",
            text: "Tallis could not read your answer to the card. Nothing was sent.",
            ...this.agentOfWork(suspension),
          });
          return this.resumeSuspension(suspension, "expired").catch((resumeError) => this.failRun(resumeError, owner));
        },
      );
      void wait();
      return;
    }
    const delay = Math.max(0, Date.parse(suspension.expiresAt) - Date.now());
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null;
      // stuck-jobs lane: a help wait that ran out (24 h, also across restarts: expiresAt is on disk) ends the run
      // not_done with what it found, without the model; the notices path mails its end. A runner without endWait
      // lets the run go on as before.
      if (this.endExpiredWait(suspension)) return;
      void this.resumeSuspension(suspension, "expired").catch((error) => this.failRun(error, owner));
    }, Math.min(delay, 2 ** 31 - 1));
    this.waitTimer.unref();
  }

  // A wait that ran out ends its run not_done without the model (true), or false when the runner cannot (the caller
  // resumes it as before). Its card closes "expired" first: the chat's one line, and the push (approvals-bound).
  endExpiredWait(suspension) {
    const key = this.keyOfSuspension(suspension);
    if (typeof this.runner.endWait !== "function" || key === null) return false;
    if (this.slots[key].phase === "resuming" || this.slots[key].ending) return true;
    if (this.deferWhileHeld(() => { if (this.keyOfSuspension(suspension) !== null && this.slots[key].phase !== "resuming" && !this.slots[key].ending) { this.slots[key] = { ...suspension, phase: "resuming", ending: true }; return this.endSuspension(suspension, "expired", key); } return undefined; })) return true;
    this.slots[key] = { ...suspension, phase: "resuming", ending: true };
    void this.endSuspension(suspension, "expired", key).catch(() => undefined);
    return true;
  }

  // approvals-bound: the broker says "expired" also for a card another proposal closed early; only a card whose own
  // time ran out ends the run here (the card's expiresAt as shown, else the wait's).
  cardTimedOut(suspension) {
    const events = this.eventLog.after(0);
    const card = suspension.planId
      ? events.findLast((event) => event.type === "plan_needed" && event.plan?.planId === suspension.planId)?.plan
      : events.findLast((event) => event.type === "approval_needed" && event.proposalId === suspension.proposalId);
    const at = Date.parse(card?.expiresAt ?? suspension.expiresAt);
    return Number.isFinite(at) && at <= Date.now();
  }

  // `owner` ({ key, jobId, runId }): the slot the outcome's run holds; derived from the run when absent (startup).
  customerStoppedRun(runId) {
    return existsSync(join(this.stateRoot, "runs", runId, "customer-stop.json"))
      || readJson(join(this.stateRoot, "runs", runId, "run.json"))?.customerStopped === true;
  }

  async acceptOutcome(outcome, owner = null) {
    if (outcome.kind === "suspended") {
      const suspension = outcome.suspension;
      // After a move to the browser (drive-it lane) the job's slot is not the one it started in.
      const key = (owner ? this.slotHolding(owner) : null) ?? owner?.key ?? this.slotKeyOf(suspension.jobId);
      this.slots[key] = suspension;
      // A running stop can race with a tool opening a wait. Retire through the same broker-first path before
      // any watcher or automatic approval can resume it, including when startup restores this suspension.
      if (this.customerStoppedRun(suspension.runId)) {
        try { await this.stopSuspension(suspension, key); }
        catch (error) {
          this.slots[key] = { ...suspension, ending: true };
          console.error(`stop: could not retire wait ${suspension.runId}: ${String(error?.message ?? error).slice(0, 160)}`);
        }
        return;
      }
      // browser-jobs: a job that waits for the customer on the live screen (a sign-in) shows its own tab there, unless
      // another job already waits for them there.
      // agent-browsers: not while the customer looks at another agent (its chat shows the card; looking there shows it).
      const front = this.frontPlace();
      const otherView = this.viewing !== null && (this.viewing !== (this.placeTab(key)?.agentId ?? FIRST_AGENT)
        || (this.viewingChat !== undefined && this.agentIndex.jobChat(suspension.jobId) !== this.viewingChat));
      if (kindOfSlot(key) === "browser" && suspension.wait === "help_handback" && front !== key && !otherView
        && !(front !== null && this.slots[front] !== null && !this.drives(front))) {
        this.front = this.tabKeyOf(key);
        this.frontOwnTab();
      }
      if (!this.hasEvent((event) => event.type === "run_started" && event.runId === suspension.runId)) {
        this.eventLog.append({ type: "run_started", runId: suspension.runId, jobId: suspension.jobId });
      }
      const state = this.suspensionState(suspension);
      if (suspension.wait === "customer_answer" && suspension.planId) {
        // one-tap-job: the plan card, as the broker holds the plan (never the run's own copy).
        if (!this.hasEvent((event) => event.type === "plan_needed" && event.plan?.planId === suspension.planId)) {
          const plan = await this.agentBroker.plan?.(suspension.planId).catch(() => null);
          if (plan) this.eventLog.append({ type: "plan_needed", plan: planForChat(plan), runId: suspension.runId, ...this.agentOfWork(suspension) });
        }
      } else if (suspension.wait === "customer_answer") {
        const pending = state?.wait?.pending;
        if (!pending) throw new Error("approval suspension has no pending action");
        if (!this.hasEvent((event) => event.type === "approval_needed" && event.proposalId === suspension.proposalId)) {
          // The run that asks (parallel-jobs PJ-004); named-agents: so the card goes to that run's agent.
          // people-track's ledger rule: a send to someone whose last thread has no reply says so on its card.
          let waitingSince = null;
          try { waitingSince = this.tables?.people?.waitingSince(pending.input?.canonicalUrl, pending.input?.kind) ?? null; } catch { waitingSince = null; }
          this.eventLog.append({ ...approvalEvent(suspension.proposalId, pending, this.orders), runId: suspension.runId, ...(waitingSince ? { waitingSince } : {}) });
        }
        // A card with no action hash (asked before approvals were bound to the action, or from a pending
        // action that lacks what the hash needs) can never be approved: it is declined in the broker, so the
        // run goes on and the customer can ask again (lane approval-card review). The broker's answer, if it
        // already had one, stands; its claim refuses an old proposal anyway.
        const card = this.eventLog.after(0).findLast((event) => event.type === "approval_needed" && event.proposalId === suspension.proposalId);
        if (!card?.actionSha256 && !this.hasEvent((event) => event.type === "approval_closed" && event.proposalId === suspension.proposalId)) {
          this.eventLog.append({
            type: "agent_message",
            text: "This approval was asked before approvals were tied to the exact action, so it cannot be approved now. It was declined and nothing was sent. Ask again to get a new card.",
            ...this.agentOfWork(suspension),
          });
          await this.customer.answer(suspension.proposalId, "rejected").catch(() => undefined);
        } else if (card?.actionSha256) {
          await this.contactAutoApproval(suspension, pending, card);
        }
      } else if (suspension.wait === "customer_pause") {
        if (!this.hasEvent((event) => event.type === "customer_paused" && event.pauseId === suspension.pauseId)) {
          this.eventLog.append({ type: "customer_paused", runId: suspension.runId, pauseId: suspension.pauseId });
        }
      } else {
        const reason = state?.wait?.reason ?? "Please use the live screen, then hand it back.";
        if (!this.hasEvent((event) => event.type === "help_needed" && event.helpId === suspension.helpId)
          && await this.signedInAlready(key, suspension, reason).catch(() => false)) {
          // Codex review: the page read awaited; a stop or another run may hold the slot now: then nothing here touches it.
          if (this.slots[key] !== suspension) return;
          const owner = { key, jobId: suspension.jobId, runId: suspension.runId };
          this.slots[key] = { ...suspension, phase: "resuming" };
          void this.resumeSuspension({ ...suspension, noCard: true }, "handed_back").catch((error) => this.failRun(error, owner));
          return;
        }
        if (!this.hasEvent((event) => event.type === "help_needed" && event.helpId === suspension.helpId)) {
          this.eventLog.append({ type: "help_needed", helpId: suspension.helpId, reason, runId: suspension.runId });
        }
      }
      this.watchSuspension(suspension);
      // paused-holds lane: its unspent cap is free now, and a browser request waiting on it gets the words for it.
      this.scheduleDrain();
      return;
    }

    const result = outcome.result;
    const ended = owner ?? this.ownerOf(result.jobId, result.runId);
    if (this.hasEvent((event) => event.type === "run_ended" && event.runId === result.runId)) {
      this.release(ended);
      return;
    }
    const publishing = this.terminalPublications.get(result.runId);
    if (publishing) return publishing;
    const publication = this.publishTerminal(result, ended)
      .finally(() => this.terminalPublications.delete(result.runId));
    this.terminalPublications.set(result.runId, publication);
    return publication;
  }

  // The run is over whatever happens here, so its slot is freed in every case [review PJ-001]. A broker that
  // cannot be reached (restarting) leaves the chat events for later: they are published again on a timer.
  async publishTerminal(result, owner) {
    let continuing = false;
    try {
      continuing = await this.continueCappedRun(result, owner);
      if (!continuing) await this.publishTerminalEvents(result);
    } catch (error) {
      if (!brokerUnavailable(error)) throw error;
      setTimeout(() => {
        void this.acceptOutcome({ kind: "terminal", result }, owner).catch(() => undefined);
      }, this.brokerRetryMs).unref?.();
    } finally {
      if (!continuing) this.release(owner);
    }
  }

  // Ready-child recovery and a repeated explicit tap use the same guarded launch path.
  async launchReadyChild(record) {
    if (this.deleting || this.updateHeld() || this.planFull() || this.relaunched.has(record.runId)) return false;
    const status = await this.agentBroker.status();
    if (status.stopped || status.unresolvedAttempts.length) return false;
    const receipts = await this.customer.receipts();
    if (receipts.some((r) => r.jobId === record.jobId && r.state === "unknown")
      || (record.receiptIds ?? []).some((id) => !receipts.some((r) => r.id === id && r.jobId === record.jobId))) return false;
    const slot = record.pageless ? "research" : "browser";
    // No await from this point to reservation: a hold or another reconciliation cannot cross it.
    if (this.deleting || this.updateHeld() || this.planFull() || this.relaunched.has(record.runId)
      || this.runRecords().find((r) => r.runId === record.runId)?.status !== "ready"
      || this.slotHolding({jobId:record.jobId}) || this.siteStopFor(record.job,slot)
      || this.freeKey(slot) === null || slot === "browser" && (this.onScreen() || this.browserWaiter)) return false;
    this.relaunched.add(record.runId);
    const key = this.claim(slot, record.job);
    const owner = {key,jobId:record.jobId,runId:record.runId};
    this.slots[key] = {phase:"running",...owner};
    const limits = this.continuationLimits(record);
    this.runCaps.set(record.jobId,limits.maxModelCostUsd);
    if (!this.hasEvent((e)=>e.type === "run_started" && e.runId === record.runId)) this.eventLog.append({type:"run_started",runId:record.runId,jobId:record.jobId});
    void Promise.resolve(this.runner.runPrepared(record.runId,limits)).then((outcome)=>this.acceptOutcome(outcome,owner)).catch((error)=>this.failRun(error,owner));
    return true;
  }

  async checkpointStatus(request = {}) {
    const {runId,jobId,agentId,chatId} = request;
    if (![runId,jobId,agentId,chatId].every((v)=>typeof v === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(v))) return {available:false};
    const record=this.runRecords().find((r)=>r.runId === runId && r.jobId === jobId && r.job?.id === jobId);
    if (!record || this.agentIndex.jobAgent(jobId) !== agentId || this.agentIndex.jobChat(jobId) !== chatId
      || this.deleting || this.updateHeld() || this.planFull() || this.siteStopFor(record.job,record.pageless ? "research" : "browser") || !this.runner.savedCheckpoint) return {available:false};
    return this.runner.savedCheckpoint(runId,jobId,this.tenantId);
  }

  // Explicit stopped-job Continue. The authenticated route supplies identifiers, never tenant authority.
  // Reserve synchronously before RPC; concurrent taps share one preparation and one child.
  continueSavedRun(request = {}) {
    const { runId, jobId, agentId, chatId } = request;
    if (![runId, jobId, agentId, chatId].every((v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(v))) throw new Error("This saved task is unavailable. Start again.");
    const record = this.runRecords().find((r) => r.runId === runId && r.jobId === jobId && r.job?.id === jobId);
    if (!record || this.agentIndex.jobAgent(jobId) !== agentId || this.agentIndex.jobChat(jobId) !== chatId) throw new Error("This saved task is unavailable. Start again.");
    this.savedContinues ??= new Map();
    if (this.savedContinues.has(runId)) return this.savedContinues.get(runId);
    const child = record.continuedBy ?? this.runRecords().find((r) => r.continuedFrom === runId)?.runId;
    if (child) {
      const next = this.runRecords().find((r) => r.runId === child && r.jobId === jobId);
      if (!next) throw new Error("This saved task is unavailable. Start again.");
      if (next.status === "ready") return this.launchReadyChild(next).then((launched) => ({runId:child,jobId,...(!launched ? {waiting:true} : {})}));
      return Promise.resolve({runId:child,jobId});
    }
    if (!this.runner.prepareStoppedContinuation || !this.runner.runPrepared) throw new Error("This saved task cannot continue. Start again.");
    if (this.deleting || this.updateHeld() || this.planFull() || this.slotHolding({ jobId }) || this.siteStopFor(record.job, record.pageless ? "research" : "browser")) throw new Error("This task cannot continue right now. Try again later.");
    const slot = record.pageless ? "research" : "browser";
    if (this.freeKey(slot) === null || slot === "browser" && (this.onScreen() || this.browserWaiter)) throw new Error("The browser is busy. Try again when it is free.");
    const key = this.claim(slot, record.job);
    const owner = { key, jobId };
    const work = (async () => {
      try {
        if (!(await this.agentBroker.job(jobId))) throw new Error("This saved task is unavailable. Start again.");
        const status = await this.agentBroker.status();
        if (status.stopped || status.unresolvedAttempts.length || this.deleting || this.updateHeld() || !this.slotHolding(owner)) throw new Error("Check the stopped task before continuing.");
        const limits = this.continuationLimits(record);
        const nextId = await this.runner.prepareStoppedContinuation(runId, jobId, this.tenantId, limits);
        const after = await this.agentBroker.status();
        if (this.deleting || this.updateHeld() || after.stopped || after.unresolvedAttempts.length || !this.slotHolding(owner)) {
          this.release(owner);
          return { runId: nextId, jobId, waiting: true };
        }
        const nextOwner = { key, jobId, runId: nextId };
        this.slots[key] = { phase: "running", ...nextOwner };
        this.runCaps.set(jobId, limits.maxModelCostUsd);
        this.eventLog.append({ type: "run_started", runId: nextId, jobId });
        void Promise.resolve(this.runner.runPrepared(nextId)).then((outcome) => this.acceptOutcome(outcome, nextOwner)).catch((error) => this.failRun(error, nextOwner));
        return { runId: nextId, jobId };
      } catch (error) { this.release(owner); throw error; }
    })();
    this.savedContinues.set(runId, work);
    const forget = () => { if (this.savedContinues.get(runId) === work) this.savedContinues.delete(runId); };
    void work.then(forget,forget);
    return work;
  }

  // An unknown blocks its target, not untouched people in the same autonomous worklist.
  // This exception needs broker-backed provenance; unscoped/legacy work keeps the default veto.
  async remainingBeyondUnknown(record, status, receipts) {
    const state = record.plan;
    if (status?.stopped !== false || !Array.isArray(status.unresolvedAttempts)) return false;
    if (!record.autoContinue || state?.autonomous !== true || state.answer !== "approved" || !state.planId
      || typeof this.agentBroker.plan !== "function") return false;
    const plan = await this.agentBroker.plan(state.planId).catch(() => null);
    if (!plan || plan.planId !== state.planId || !Array.isArray(plan.lines) || plan.jobId !== record.jobId || plan.runId !== record.runId || plan.state !== "approved"
      || !(Date.parse(plan.expiresAt) > Date.now())) return false;
    if ((record.receiptIds ?? []).some(id => !receipts.some(r => r.id === id && r.jobId === record.jobId))) return false;
    const records = new Map(this.runRecords().map(r => [r.runId, r]));
    const ancestors = new Set();
    for (let previous = record; previous && !ancestors.has(previous.runId); previous = records.get(previous.continuedFrom)) {
      if (previous.jobId !== record.jobId) return false;
      ancestors.add(previous.runId);
    }
    const unknown = receipts.filter(r => r.state === "unknown" && r.jobId === record.jobId);
    if (!unknown.length || (status.unresolvedAttempts ?? []).some(id => !unknown.some(r => r.attemptId === id))) return false;
    const plans = new Map([[plan.planId, plan]]);
    for (const receipt of unknown) {
      if (!(record.receiptIds ?? []).includes(receipt.id) || !receipt.plan?.planId || !receipt.plan.lineId) return false;
      if (!plans.has(receipt.plan.planId)) plans.set(receipt.plan.planId, await this.agentBroker.plan(receipt.plan.planId).catch(() => null));
      const source = plans.get(receipt.plan.planId);
      const line = source?.lines?.find(l => l.lineId === receipt.plan.lineId);
      if (!source || source.planId !== receipt.plan.planId || source.jobId !== record.jobId || !ancestors.has(source.runId) || source.state !== "approved"
        || !line || line.kind !== receipt.kind || line.canonicalTarget !== receipt.target
        || source.used?.[line.lineId] !== receipt.proposalId) return false;
    }
    const skipped = new Set((state.skips ?? []).filter(s => !s.reportOnly).map(s => s.lineId));
    const remaining = plan.lines.filter(line => plan.kept?.includes(line.lineId) && !Object.hasOwn(plan.used ?? {}, line.lineId)
      && !skipped.has(line.lineId) && !state.crashed?.includes(line.lineId)
      && !receipts.some(r => r.jobId === record.jobId && r.kind === line.kind && r.target === line.canonicalTarget));
    const site = target => { try { const url = new URL(target); return registrableDomain(url.hostname) ?? url.host; } catch { return null; } };
    // Conservatively exclude an unknown target even across action kinds; web unknowns pause that whole site.
    return remaining.length > 0 && remaining.every(line => unknown.every(r => r.target !== line.canonicalTarget
      && (!(r.kind === "web.other" || r.kind === "web.upload") || site(r.target) !== site(line.canonicalTarget))));
  }

  // TC2: continue the same task at a safe run boundary, keeping its slot and all typed runner state.
  async continueCappedRun(result, owner) {
    if (result.stop?.kind !== "limit" || !(await this.runner.canContinue?.(result.runId)) || !this.runner.prepareContinuation || !this.runner.runPrepared) return false;
    const key = owner && this.slotHolding(owner);
    if (!key) return false;
    const status = await this.agentBroker.status?.();
    if (status?.stopped || !this.slotHolding(owner)) return false;
    const receipts = await this.customer.receipts?.() ?? [];
    const record = this.runRecords().find((r) => r.runId === result.runId);
    if (!record || this.deleting || this.updateHeld() || this.siteStopFor(record.job, record.pageless ? "research" : "browser")) return false;
    if ((status?.unresolvedAttempts?.length || receipts.some(r => r.jobId === result.jobId && r.state === "unknown"))
      && !await this.remainingBeyondUnknown(record, status ?? {}, receipts)) return false;
    if (!this.slotHolding(owner)) return false;
    const plan = readPlan(this.stateRoot);
    if (plan) {
      const room = meter(plan, readRuns(this.stateRoot), Date.now(), readSummaryCosts(this.stateRoot)).leftUsd - this.planReserved(result.jobId);
      if (room <= 1e-9) return false;
    }
    // The checkpoint is kept in the log and usage ledger, with no instruction to ask for a smaller job.
    const summary = result.summary.split(endLine(result.end)).join("").trim();
    await this.publishTerminalEvents({ ...result, summary, end: undefined });
    const latest = await this.agentBroker.status?.();
    if (latest?.stopped || this.deleting || this.updateHeld() || !this.slotHolding(owner)
      || this.siteStopFor(record.job, record.pageless ? "research" : "browser")) return false;
    if ((latest?.unresolvedAttempts ?? []).some(id => !status?.unresolvedAttempts?.includes(id))) return false;
    const currentPlan = readPlan(this.stateRoot);
    if (currentPlan && meter(currentPlan, readRuns(this.stateRoot), Date.now(), readSummaryCosts(this.stateRoot)).leftUsd - this.planReserved(result.jobId) <= 1e-9) return false;
    const limits = this.continuationLimits(record);
    this.runCaps.set(result.jobId, limits.maxModelCostUsd);
    const nextId = await this.runner.prepareContinuation(result.runId, limits);
    const readyStatus = await this.agentBroker.status?.();
    if (readyStatus?.stopped || this.deleting || this.updateHeld() || !this.slotHolding(owner)
      || this.siteStopFor(record.job, record.pageless ? "research" : "browser")
      || (readyStatus?.unresolvedAttempts ?? []).some(id => !status?.unresolvedAttempts?.includes(id))) return false;
    const nextOwner = { key, jobId: result.jobId, runId: nextId };
    this.slots[key] = { phase: "running", ...nextOwner };
    if (!this.hasEvent((e) => e.type === "run_started" && e.runId === nextId)) {
      this.eventLog.append({ type: "run_started", runId: nextId, jobId: result.jobId });
    }
    void Promise.resolve(this.runner.runPrepared(nextId)).then((outcome) => this.acceptOutcome(outcome, nextOwner)).catch((error) => this.failRun(error, nextOwner));
    return true;
  }

  // Display-only provenance for Contacts. Broker failure keeps the existing hostname fallback.
  async rememberReceiptPlan(event) {
    const r = event.receipt;
    if (!this.tables?.people?.rememberReceiptPlan || !r.plan?.planId || r.state !== 'done'
      || !['linkedin.connect', 'linkedin.connect_note'].includes(r.kind) || !this.agentBroker.plan) return;
    try {
      const plan = await withTimeout(this.agentBroker.plan(r.plan.planId), this.stopCallMs ?? 5000);
      this.tables.people.rememberReceiptPlan(event, plan);
    } catch { /* missing plan evidence never changes the receipt or blocks its publication */ }
  }

  async publishTerminalEvents(result) {
    if (!this.hasEvent((event) => event.type === "run_started" && event.runId === result.runId)) {
      this.eventLog.append({ type: "run_started", runId: result.runId, jobId: result.jobId });
    }
    const receipts = await this.customer.receipts?.() ?? [];
    for (const receipt of receipts) {
      if (result.receipts.includes(receipt.id)
        && !this.hasEvent((event) => event.type === "receipt" && event.receipt.id === receipt.id)) {
        const notSent = notSentOf(this.stateRoot, result.runId, receipt);
        // proof lane (7t): what the customer can open to see it was done, kept by the browser at the click.
        const proof = proofOf(this.stateRoot, receipt);
        const event = { type: "receipt", receipt, ...(notSent ? { notSent } : {}), ...(proof ? { proof } : {}) };
        await this.rememberReceiptPlan(event);
        this.eventLog.append(event);
      }
    }
    // site-guard lane: a site this run stopped reaches the chat (with "Try again now") before the run's end.
    await this.syncSiteStops();
    const status = await this.agentBroker.status?.();
    if (status?.stopped) {
      // Two runs ending under the same stop show it once (parallel-jobs lane).
      const reason = status.reason ?? result.summary;
      const unresolvedAttempts = status.unresolvedAttempts ?? [];
      const lastStop = this.eventLog.after(0).findLast((event) => event.type === "stopped" || event.type === "stop_cleared");
      const same = lastStop?.type === "stopped" && lastStop.reason === reason
        && JSON.stringify(lastStop.unresolvedAttempts) === JSON.stringify(unresolvedAttempts);
      if (!same) this.eventLog.append({ type: "stopped", reason, unresolvedAttempts });
    }
    // proxy-fallback lane: a run that read a site through the rented home address says so in its end report.
    let rentedLine = null;
    try { rentedLine = this.rentedAddress?.takeRun(result.runId) ?? null; } catch { /* a line, not the run */ }
    // relay-all: a cell whose browsing the relay has paused for the month says so in one line.
    let pausedLine = null;
    try { pausedLine = (await this.rentedAddress?.browsePaused?.()) ? BROWSE_PAUSED_LINE : null; } catch { /* a line, not the run */ }
    if (!this.hasEvent((event) => event.type === "run_ended" && event.runId === result.runId)) {
      // end (run-end-reasons lane, additive): why a run that is not done ended and what the customer can do.
      // usedPercent (usage-clarity): the share of the plan's week this run used, as the meter counts it; none with no
      // plan or a run that is not counted. A percent only, never money (decision 26).
      const record = this.runRecords().find((r) => r.runId === result.runId) ?? { result };
      const plan = readPlan(this.stateRoot);
      const used = usedPercent(plan, record);
      // modelId (7j, research-depth lane): the model that ran it, so a report can say which model did a job; absent when
      // no model turn ran (live test 2026-10-11: absent on all 10 runs).
      const modelId = typeof result.modelId === "string" && result.modelId && (result.usage?.turns ?? 1) > 0 ? result.modelId : null;
      const planned = this.planEnd(result) ?? { summary: result.summary, ...(result.end ? { end: result.end } : {}) };
      // model-choice lane: the credit that ran out is the customer's own key's while one is kept.
      const own = planned.end?.code === "out_of_credit" && this.ownModelKey?.isSet?.() === true ? { ...planned, summary: OWN_KEY_CREDIT_LINE } : planned;
      // fair-usage: a run that gave its use back says so, in one line, once (this event is written once per run).
      const lines = [own.summary, rentedLine, pausedLine, plan && givenBack(record) ? NOT_COUNTED_LINE : null].filter(Boolean);
      const stopSite = own.end ? this.stopSiteOf(result, status) : null;
      const readResult = result.state==='not_done' && record.completionAsked==='read' && !record.plan && !(result.usage?.outwardProposals>0) && !result.receipts?.length;
      const sourcesUnread = readResult && record.sourceReads?.attempted>0 && record.sourceReads?.read===0 && !record.usableSearchResults;
      const ended = { ...own, ...(readResult ? {readResult:true} : {}), ...(sourcesUnread ? {sourcesUnread:true} : {}), summary: lines.join("\n\n"), ...(stopSite ? { end: { ...own.end, site: stopSite } } : {}) };
      const caps = this.readPlanCaps();
      if (caps[result.jobId]) { delete caps[result.jobId]; try { this.writePlanCaps(caps); } catch { /* pruned at the next write */ } }
      this.eventLog.append({ type: "run_ended", runId: result.runId, state: result.state, ...ended,
        ...(modelId ? { modelId } : {}), ...(used !== null ? { usedPercent: used } : {}), ...(result.report ? { report: result.report } : {}) });
      // one-tap-job: the job's counts for the measure (taps, cards, one end report); never stops the run's end.
      try { this.jobMetrics.note(this.eventLog.after(0), result.jobId); } catch { /* a count, not the run */ }
      // privacy-guard: a one tap question still open closes as expired (the answer line already says what stayed out).
      try { this.closePrivateAsks(result.runId, result.jobId); } catch { /* a card, not the run */ }
      // codex-gap (item 4): an answer to the run's question that came as the run stopped was not used: said plainly.
      if (await this.runner.lateAnswer?.(result.runId)) this.eventLog.append({ type: "agent_message", text: LATE_ANSWER_TEXT, ...this.agentOfWork({ jobId: result.jobId, runId: result.runId }) });
      // lane memory-learns: what the customer did in this job goes to the learn pass, in the background (once per run).
      try { void this.learnAfter(result)?.catch(() => undefined); } catch { /* learning never stops the run's end */ }
    }
    // brain lane (7g): what the run saved in the customer's brain, as counts only.
    const saved = this.brainChanges?.take(result.runId);
    if (saved) this.eventLog.append({ type: "brain_changed", runId: result.runId, added: saved.added, updated: saved.updated });
    // tables lane (7h): one tables_changed per table the run changed, with Undo in the chat.
    try { this.tables?.runEnded(result.runId); } catch { /* the run's end stands */ }
    // chat-context lane: fold older turns into the agent's summary when enough have built up (in the background).
    // lane chats (7m): one summary per chat; hidden chats and agents lose theirs.
    this.summaries?.schedule(convKey(this.agentIndex.runAgent(result.runId), this.agentIndex.runChat(result.runId)),
      { visible: () => this.chats.visibleKeys(this.agents.list().map((agent) => agent.id)) });
    // drawer-tasks: a task's short title after its first run that ended done (in the background; never the run's end).
    try { if (result.state === "done") void this.titleAfter(this.agentIndex.runAgent(result.runId), this.agentIndex.runChat(result.runId), result.summary); } catch { /* the name stays */ }
  }

  // The task's own first message and the run's summary only: nothing else of the chat goes to the title call.
  titleAfter(agentId, chatId, summary) {
    if (!this.titlesFor) return null;
    this.titles ??= this.titlesFor(this.chats);
    const chat = this.chats.get(agentId, chatId);
    if (!chat || chat.named === "customer" || chat.named === "generated") return null;
    const first = this.eventLog.after(0).find((event) => event.type === "customer_message" && agentOfEvent(event) === agentId && chatOfEvent(event) === chatId);
    if (typeof first?.text !== "string") return null;
    return this.titles.after({ agentId, chatId, firstMessage: first.text.slice(0, MAX_PART), summary: typeof summary === "string" ? summary.slice(0, MAX_PART) : "" });
  }

  // drawer-2 (review second pass, item 1: "existing tasks still show the opening message"): tasks from before titles, or
  // whose runs never ended done, get theirs in the background, a few each tick (task-title.mjs bounds): the newest
  // first, archived last; never a task with a run going on or one only just written (its run may bring a summary);
  // never over a typed name; nothing while the plan is used up. The same call as after a run: the task's own first
  // message and its first done run's summary, if any. Returns the work started (tests wait on it).
  titleBackfill(now = Date.now()) {
    if (!this.titlesFor) return [];
    try {
      if (this.planStatus(now).blocked) return [];
      this.titles ??= this.titlesFor(this.chats);
      let room = this.titles.room();
      if (room <= 0) return [];
      const keyOf = (agentId, chatId) => `${agentId}/${chatId}`;
      const first = new Map(), summary = new Map(), ended = new Set(), going = new Set();
      for (const event of this.eventLog.after(0)) {
        if (event.type === "customer_message") {
          const key = keyOf(agentOfEvent(event), chatOfEvent(event));
          if (!first.has(key) && typeof event.text === "string") first.set(key, event.text);
        } else if (event.type === "run_started") going.add(event.runId);
        else if (event.type === "run_ended") {
          going.delete(event.runId);
          const key = keyOf(this.agentIndex.runAgent(event.runId), this.agentIndex.runChat(event.runId));
          ended.add(key);
          if (event.state === "done" && !summary.has(key) && typeof event.summary === "string") summary.set(key, event.summary);
        }
      }
      const busy = new Set([...going].map((runId) => keyOf(this.agentIndex.runAgent(runId), this.agentIndex.runChat(runId))));
      const waiting = this.agents.list().flatMap((agent) => this.chats.list(agent.id))
        .filter((chat) => chat.named === "first_message" && this.chats.titleOpen(chat.agentId, chat.id))
        .filter((chat) => { const key = keyOf(chat.agentId, chat.id); return first.has(key) && !busy.has(key) && (ended.has(key) || now - Date.parse(chat.lastAt) >= BACKFILL_QUIET_MS); })
        .sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived)) || Date.parse(b.lastAt) - Date.parse(a.lastAt));
      const work = [];
      for (const chat of waiting) {
        if (room <= 0) break;
        const key = keyOf(chat.agentId, chat.id);
        const started = this.titles.after({ agentId: chat.agentId, chatId: chat.id, firstMessage: first.get(key).slice(0, MAX_PART), summary: (summary.get(key) ?? "").slice(0, MAX_PART) });
        if (started) { work.push(started); room -= 1; }
      }
      return work;
    } catch { return []; }
  }

  async failRun(error, owner = null) {
    const active = owner ?? { key: "browser", ...(this.slots.browser ? { jobId: this.slots.browser.jobId, runId: this.slots.browser.runId } : {}) };
    const records = this.runRecords();
    const matchesActive = (record) => (active.runId && record.runId === active.runId) || (active.jobId && record.jobId === active.jobId);
    const finished = records.find((record) => matchesActive(record)
      && (record.status === "terminal" || record.status === "interrupted"));
    if (finished) {
      await this.reconcileRunRecords();
      this.release(active);
      return;
    }
    const suspended = records.find((record) => matchesActive(record)
      && record.status === "suspended" && record.suspension);
    if (suspended) {
      this.slots[this.slotHolding(active) ?? active.key] = suspended.suspension;
      return;
    }
    this.release(active);
    this.eventLog.append({ type: "agent_message", text: `The run could not continue: ${error.message}`, ...this.agentOfWork(active) });
  }

  // The slot waiting for this approval (only the browser slot ever waits; both are checked).
  approvalSlot(proposalId) {
    return this.slotKeys.find((key) => {
      const held = this.slots[key];
      return held && !held.ending && held.phase !== "resuming" && held.wait === "customer_answer" && held.proposalId === proposalId;
    }) ?? null;
  }

  helpSlot() {
    return this.slotKeys.find((key) => {
      const held = this.slots[key];
      return held && !held.ending && held.phase !== "resuming" && held.wait === "help_handback";
    }) ?? null;
  }

  // An approval must carry the action hash of the card the customer saw (approval_needed.actionSha256): a
  // card for another proposal or another action, an old page that sends no hash, or a card that has none,
  // records nothing. The broker checks the same hash again. A rejection needs none.
  // reject-reason: `reason` (a reject only, already cleaned by the route) is kept here for the run, never sent to
  // the broker.
  async answer({ proposalId, answer, actionSha256: cardSha256, reason = null }) {
    // lane phone-calls: a call card waits on no run (the run went on); the cell places the call itself after the tap.
    if (this.phoneCalls?.has(proposalId)) return this.phoneCalls.answer({ proposalId, answer, actionSha256: cardSha256 });
    const key = this.approvalSlot(proposalId);
    if (key === null) throw conflict("the run is not waiting for this approval");
    this.refuseWhileHeld();
    const suspension = this.slots[key];
    const card = this.eventLog.after(0).findLast((event) => event.type === "approval_needed" && event.proposalId === proposalId);
    const bound = answer === "approved";
    if (bound && (typeof card?.actionSha256 !== "string" || typeof cardSha256 !== "string" || !SHA256.test(cardSha256)
      || cardSha256 !== card.actionSha256)) {
      throw badRequest("This card does not show the action waiting for approval. Reload the page to see it.");
    }
    this.slots[key] = { ...suspension, phase: "resuming" };
    // Kept before the broker hears the answer: its decision may resume the run before this call returns.
    if (answer === "rejected" && typeof reason === "string" && reason) this.rejectReasons.set(proposalId, reason);
    const restore = () => {
      this.rejectReasons.delete(proposalId);
      if (this.slots[key]?.continuationId === suspension.continuationId) this.slots[key] = suspension;
    };
    try {
      if (bound) await this.customer.answer(proposalId, answer, cardSha256);
      else await this.customer.answer(proposalId, answer);
    } catch (error) {
      if (error?.name === "BrokerRemoteError" && error.status === 400 && /does not show this action/.test(String(error.message))) {
        restore();
        throw badRequest("This card does not show the action waiting for approval. Nothing was recorded.");
      }
      const explicitlySettled = String(error?.message ?? "").includes(`proposal is ${answer}`);
      const settled = explicitlySettled
        ? await this.agentBroker.awaitDecision(proposalId).catch(() => null)
        : null;
      if (settled !== answer) {
        restore();
        throw error;
      }
    }
  }

  // one-tap-job: the customer's one tap on a plan card (customer session only; the route checks it). The approval must
  // carry the hash of the plan the card showed; keep names the lines left ticked (absent: all). The broker records it and
  // its event resumes the run (watchSuspension); nothing here resumes it directly.
  async answerPlan({ planId, answer, planSha256, keep } = {}) {
    if (typeof planId !== "string" || !PLAN_ID.test(planId)) throw badRequest("planId is not valid");
    if (answer !== "approved" && answer !== "rejected") throw badRequest("answer must be approved or rejected");
    const kept = cleanKeep(keep);
    if (kept === null) throw badRequest("keep must list 1 to 20 of the plan's lines");
    const key = this.slotKeys.find((slot) => {
      const held = this.slots[slot];
      return held && !held.ending && held.phase !== "resuming" && held.wait === "customer_answer" && held.planId === planId;
    }) ?? null;
    if (key === null) throw conflict("the run is not waiting for this plan");
    this.refuseWhileHeld();
    const card = this.eventLog.after(0).findLast((event) => event.type === "plan_needed" && event.plan?.planId === planId);
    if (typeof planSha256 !== "string" || !SHA256.test(planSha256) || card?.plan?.planSha256 !== planSha256) {
      throw badRequest("This card does not show the plan waiting for your answer. Reload the page to see it.");
    }
    if (answer === "approved") this.planKept.set(planId, kept ? kept.length : card.plan.lines.length);
    try {
      await this.customer.answerPlan(planId, answer, planSha256, ...(answer === "approved" && kept ? [kept] : []));
    } catch (error) {
      this.planKept.delete(planId);
      if (/does not show this plan|keeps at least one|not one of this plan/.test(String(error?.message))) throw badRequest(String(error.message));
      throw error;
    }
  }

  // one-tap-job: a tap on an end report's answer starts one follow-up job for only that item: the option's own words (the
  // agent's, shown before the tap) as a job with followUpOf. A second tap gives the same job (the same client message id).
  async answerReport({ reportId, questionId, optionId } = {}) {
    const found = reportOption(this.eventLog.after(0), { reportId, questionId, optionId });
    if (!found) throw notFound("There is no such answer in a report.");
    const agentId = found.ended.agentId ?? FIRST_AGENT;
    const chatId = found.ended.chatId ?? FIRST_CHAT;
    // Lane follow-ups (contract 7s): "Check back tomorrow" starts nothing now; the cell keeps it until it is due. It only
    // reads, so it never asks (decision 48), and a held screen matters only when it runs.
    if (found.option.checkBackHours !== undefined && this.routines) {
      if (this.deleting) throw conflict(DELETING_TEXT);
      return this.routines.checkBack({ reportId, questionId, optionId, followUp: found.option.followUp, hours: found.option.checkBackHours,
        agentId, chatId, since: Date.parse(found.ended.at) || Date.now(), lastLine: this.routines.lineOfJob(found.ended.report?.jobId) });
    }
    // Lane routines (contract 7w): "Do this every week" (or the customer's own named times) makes a repeat; nothing starts
    // now. Its runs are this follow-up's job each time (no target, every send its own card).
    if (found.option.repeat !== undefined && this.routines) {
      if (this.deleting) throw conflict(DELETING_TEXT);
      const { days, time, timeZone } = found.option.repeat ?? {};
      return this.routines.repeat({ reportId, questionId, optionId, text: found.option.followUp, days, time, timeZone,
        agentId, chatId, since: Date.parse(found.ended.at) || Date.now() });
    }
    this.refuseWhileHeld();
    const where = { ...(agentId !== FIRST_AGENT ? { agentId } : {}), ...(chatId !== FIRST_CHAT ? { chatId } : {}) };
    const response = await this.sendChat({
      text: found.option.followUp, clientMessageId: `report-${reportId}-${questionId}-${optionId}`, request: true,
      followUpOf: { reportId, questionId, optionId }, ...where,
    });
    if (!response.jobId) throw conflict("The follow-up could not start.");
    if (!this.hasEvent((event) => event.type === "report_answered" && event.reportId === reportId && event.questionId === questionId)) {
      this.eventLog.append({ type: "report_answered", reportId, questionId, optionId, jobId: response.jobId, ...where });
    }
    return { jobId: response.jobId };
  }

  // Lane send-once rule 2 (integrator, 2026-10-10): the customer's Send on a contact card (rule 1, ContactCards) answers
  // this job's ask only when the ask is Preview's alone (no refusal, no risk check) and the action is exactly what the card
  // showed: linkedin.message, an exact_url proof of the card's profile link, the same text hash, and the page's name for
  // the person equal to the card's. Once (marked used before the broker hears it), within 30 minutes. Anything else, or
  // any failure: the normal approval card stays for the customer. Only the cell's own records decide; the agent's words
  // (its note) never do.
  async contactAutoApproval(suspension, pending, card) {
    const cards = this.contacts;
    const approval = cards?.approvalFor?.(suspension.jobId);
    if (!approval || cards.approvalUsed(approval.contactId)) return false;
    const { input, decision } = pending ?? {};
    const proof = input?.targetProof;
    const squash = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
    const ok = Date.parse(approval.expiresAt) > Date.now()
      && approval.jobId === suspension.jobId && input?.jobId === approval.jobId && decision?.id === suspension.proposalId
      && decision.verdict === "ask" && decision.reason === PREVIEW_ASK_REASON && !decision.refusal && !decision.risk
      && input.kind === "linkedin.message" && typeof input.text === "string"
      && proof?.match === "exact_url" && input.canonicalUrl === approval.profileUrl && proof.observed?.canonicalUrl === approval.profileUrl
      && proof.intent?.kind === "profile_url" && proof.intent.canonicalUrl === approval.profileUrl
      && input.textSha256 === approval.textSha256 && contactTextSha256(input.text) === approval.textSha256
      && squash(proof.observed?.name) !== "" && squash(proof.observed?.name) === squash(approval.name);
    if (!ok) return false;
    if (this.hasEvent((event) => event.type === "approval_closed" && event.proposalId === suspension.proposalId)) return false;
    this.eventLog.append({ type: "contact_approval_used", contactId: approval.contactId, proposalId: suspension.proposalId, ...this.agentOfWork(suspension) });
    try {
      await this.answer({ proposalId: suspension.proposalId, answer: "approved", actionSha256: card.actionSha256 });
      return true;
    } catch {
      // Not recorded (the customer holds the screen, the broker refused): the normal card stays for them.
      this.eventLog.append({ type: "contact_approval_failed", contactId: approval.contactId, proposalId: suspension.proposalId, ...this.agentOfWork(suspension) });
      return false;
    }
  }

  // lane memory-learns: the learn pass's evidence for a run's job, from the chat only: the customer's own words for the
  // job and their message before it in the same chat, or, for a contact card's Use, the card's draft and what they sent
  // instead. Nothing for a follow-up Tallis suggested, a mail, or a card the cell started itself. The items kept are
  // named in the chat by id only (memory_learned); their text stays in Memory.
  learnAfter(result) {
    if (!this.learn || typeof result?.jobId !== "string") return null;
    const words = this.ownWordsOf(result.runId);
    if (words === null) return null;
    const events = this.eventLog.after(0);
    const jobId = result.jobId;
    const used = events.find((e) => e.type === "contact_closed" && e.answer === "used" && e.jobId === jobId);
    let evidence;
    if (used) {
      const card = used.auto ? null : events.find((e) => e.type === "contact_found" && e.contact?.contactId === used.contactId);
      const prefix = card ? `Message ${card.contact.profileUrl}: ` : null;
      if (!card || !words.startsWith(prefix)) return null;
      evidence = { words: [], edits: [{ draft: card.contact.draft, sent: words.slice(prefix.length) }] };
    } else {
      const index = events.findIndex((e) => e.type === "customer_message" && e.messageId === `msg_${jobId.slice(4)}`);
      const message = events[index];
      const same = (e) => (e.agentId ?? null) === (message?.agentId ?? null) && (e.chatId ?? null) === (message?.chatId ?? null);
      const before = index > 0 ? events.slice(0, index).findLast((e) => e.type === "customer_message" && same(e)) : null;
      const earlier = before && before.via !== "email" && typeof before.text === "string" && !/^Message https?:\/\//.test(before.text) ? [before.text] : [];
      evidence = { words: [...earlier, words], edits: [] };
    }
    return this.learn.run({ jobId, ...evidence }).then((items) => {
      if (items.length) this.eventLog.append({ type: "memory_learned", runId: result.runId, jobId, ids: items.map((item) => item.id), ...this.agentOfWork({ jobId, runId: result.runId }) });
      return items;
    });
  }

  // Lane send-once item 2: the customer's own words that started this run, from the chat only (never a mail): rule 3.
  ownWordsOf(runId) {
    const started = this.eventLog.after(0).find((event) => event.type === "run_started" && event.runId === runId);
    if (typeof started?.jobId !== "string" || !started.jobId.startsWith("job_")) return null;
    // one-tap-job (contract 3g): a follow-up job's text is the agent's words; it never counts as the customer naming a person.
    if (this.jobMetrics.isFollowUp(started.jobId) || this.hasEvent((event) => event.type === "report_answered" && event.jobId === started.jobId)) return null;
    const message =this.eventLog.after(0).find((event) => event.type === "customer_message" && event.messageId === `msg_${started.jobId.slice(4)}`);
    return message && message.via !== "email" && typeof message.text === "string" ? message.text : null;
  }

  // Lane send-once item 2: Try again on a "Not sent" result. The same request again, as a new job: the customer's own chat
  // words (never a mail's), with the same exact message when the first had one. Its approval is the normal card (a
  // contact card's Send was good once). A second tap gives the same job.
  async retryNotSent(receiptId, { testLogin = false } = {}) {
    const event = typeof receiptId === "string" ? this.eventLog.after(0).find((e) => e.type === "receipt" && e.receipt?.id === receiptId) : null;
    if (!event) throw notFound("There is no such result.");
    // Lane recheck: only a not_done Tallis's two looks settled (the broker's own receipt says so); never an older one.
    const rechecked = event.receipt.state === "not_done" && event.receipt.settledBy === "recheck" && event.notSent;
    if (!rechecked && NOT_SENT_OFF) throw conflict("Tallis cannot prove this was not sent. Check the site; ask again in a new message if it is not there.");
    if (event.receipt.state !== "not_done" || !event.notSent) throw conflict("Only a message that was not sent can be tried again.");
    const jobId = event.receipt.jobId;
    const message = this.eventLog.after(0).find((e) => e.type === "customer_message" && e.messageId === `msg_${String(jobId).slice(4)}`);
    if (!message || message.via === "email" || typeof message.text !== "string") throw conflict("This request came by email. Send it again from the chat.");
    const job = await this.agentBroker.job?.(jobId).catch(() => null);
    const exact = job?.exactMessage && typeof job.exactMessage.text === "string" ? { canonicalUrl: job.exactMessage.canonicalUrl, text: job.exactMessage.text } : null;
    return this.sendChat({ text: message.text, clientMessageId: `retry-${receiptId}`, request: true, ...(exact ? { exactMessage: exact } : {}), ...(testLogin ? { testLogin: true } : {}),
      ...(message.agentId ? { agentId: message.agentId } : {}), ...(message.chatId ? { chatId: message.chatId } : {}) });
  }

  // native-pane: may the browser window's size change now? Never while a browser run works. The customer in
  // control may change it while the run waits for them (a help request): the run takes a fresh snapshot
  // when they hand back.
  windowMayChange({ control = false } = {}) {
    if (!this.browserHeld()) return true;
    // browser-jobs: the window is every job tab's: only while no job drives one.
    return control === true && BROWSER_KEYS.every((key) => !this.drives(key));
  }

  // first-login (BUG MO2): the customer's Done looks at the page first. A page that still shows a sign-in keeps the wait
  // open ({ still: true }) unless they chose to carry on anyway; the close says signedIn only when the page showed none
  // (true), never on a guess (null: unread; false: carried on over a sign-in). The watcher passes signedIn: true.
  // Does the page of this help request still show a sign-in (true), none (false), or cannot tell (null)? A read only: the
  // server asks it before it touches the window, so a Done that will be refused changes nothing on the person's screen.
  // signin-flow (MO7, lane file): a site signed in once is never asked again while its session lasts. A sign-in ask on a
  // site the customer signed in to here before (the Access record's hand-back, not signed out since) whose page shows no
  // sign-in now (the page's own evidence: unsure asks as before) goes on at once with no card. Once per run and site, so
  // an agent that asks again on the same page gets the card. Reads only.
  async signedInAlready(key, suspension, reason) {
    const asked = String(reason ?? "");
    if (kindOfSlot(key) !== "browser" || !SIGN_IN_ASK.test(asked) || CHECK_ASK.test(asked)) return false;
    const page = this.sessionOf(key)?.page ?? null;
    let site = null;
    try { site = page ? siteKeyOf(page.url()) : null; } catch { site = null; }
    const seen = site ? this.siteSignIns?.read()?.[site] : null;
    if (!seen?.handbackAt || (seen.removedAt && seen.removedAt >= seen.handbackAt)) return false;
    this.askedOnce ??= new Set();
    const once = `${suspension.runId}\n${site}`;
    if (this.askedOnce.has(once)) return false;
    if ((await signInShown(page)) !== false) return false;
    this.askedOnce.add(once);
    // Codex review: bounded (a long-lived cell keeps only the latest runs; an old run's entry never matters again).
    if (this.askedOnce.size > 200) this.askedOnce.delete(this.askedOnce.values().next().value);
    return true;
  }

  async helpShowsSignIn(helpId) {
    const key = this.helpSlot();
    if (key === null || this.slots[key].helpId !== helpId || kindOfSlot(key) !== "browser") return null;
    const page = this.sessionOf(key)?.page ?? null;
    return page ? signInShown(page) : null;
  }

  async handBack({ helpId, anyway = false, signedIn = undefined, automationDenied = false } = {}) {
    let key = this.helpSlot();
    if (key === null) return false;
    this.refuseWhileHeld();
    if (this.slots[key].helpId !== helpId) throw conflict("the run is not waiting for this help request");
    if (signedIn === undefined) {
      const page = kindOfSlot(key) === "browser" ? this.sessionOf(key)?.page ?? null : null;
      const shown = page ? await signInShown(page) : null;
      if (shown === true && !anyway) return { still: true };
      signedIn = shown === true ? false : shown === false ? true : null;
      key = this.helpSlot();
      if (key === null || this.slots[key].helpId !== helpId) return false;
    }
    const suspension = this.slots[key];
    const observed = { ...suspension, signedIn, ...(automationDenied ? { automationDenied: true } : {}) };
    this.slots[key] = { ...observed, phase: "resuming" };
    const owner = { key, jobId: suspension.jobId, runId: suspension.runId };
    void this.resumeSuspension(observed, "handed_back").catch((error) => this.failRun(error, owner));
    return true;
  }

  // stuck-jobs lane (2026-10-10): POST /chat/stop, the customer's "Stop this job" on a waiting card. Only a run that
  // waits for the customer can be stopped: a help, approval or pause wait (suspended on disk). The run ends stopped without the model: nothing is sent, an approval is
  // rejected in the broker first (so its proposal can never be claimed), and an earlier outcome that is unknown stays
  // unknown. A run mid-step, or one whose card was already answered, is not open (404). The "Before it starts" card
  // has no run yet: its Stop is that card's own Not now (POST /plan/check).
  async stopRun({ runId } = {}) {
    if (typeof runId !== "string" || runId === "" || runId.length > 200) throw badRequest("runId is required");
    this.refuseWhileHeld();
    const key = this.slotKeys.find((slot) => {
      const held = this.slots[slot];
      return held && held.runId === runId && held.continuationId && held.wait && held.phase !== "resuming";
    }) ?? null;
    // round5-fixes item 7 (integrator decision A, tallis-bd): an Edit on the message that started a running job ends it
    // here too, only while it took no outward step (the runner decides now and again where the stop lands, its next safe
    // step). The run ends with its plain line and leaves its slot as any run that ends.
    if (key === null && typeof this.runner.stopBeforeOutward === "function"
      && this.slotKeys.some((slot) => this.slots[slot]?.runId === runId && !this.slots[slot].continuationId && this.slots[slot].phase === "starting")) {
      const answer = await this.runner.stopBeforeOutward(runId);
      if (answer === "stopping") return { stopped: true };
      if (answer === "acted") throw conflict(STOP_ACTED);
      if (answer === "busy") throw conflict(STOP_BUSY);
    }
    if (key === null || typeof this.runner.endWait !== "function") throw notFound(STOP_NOT_OPEN);
    return this.stopSuspension(this.slots[key], key);
  }

  // Explicit operator switch only. A restored slot may hold a wait, but never running/resuming work.
  assertRuntimeWaitHold(holdId) {
    const hold = readJson(join(this.stateRoot, "conversations", "update-hold.json"));
    if (!this.ready || this.deleting || !this.updateHeld() || hold?.id !== holdId)
      throw runtimeWaitsFailure({ hold_mismatch: 1 });
  }

  async endObsoleteWaits(holdId) {
    let stopped = 0;
    const brokerFailure = error => runtimeWaitsFailure({ [error?.message === "the broker did not answer in time" ? "timeout" : "broker_unavailable"]: 1 });
    const same = (a,b) => ["runId", "jobId", "continuationId", "wait", "planId", "proposalId", "helpId", "pauseId"].every(key => a?.[key] === b?.[key]);
    const idle = async () => {
      this.assertRuntimeWaitHold(holdId);
      let broker, status;
      try { broker = await withTimeout(this.agentBroker.status(), this.stopCallMs); } catch (error) { throw brokerFailure(error); }
      this.assertRuntimeWaitHold(holdId);
      try { status = runtimeProbe(this.stateRoot, "idle", broker); } catch { throw runtimeWaitsFailure({ status_unavailable: 1 }); }
      const active = status.running.length + status.cards.length + status.help.length + status.allows.length
        + Math.max(status.queued, this.queue.length) + status.checks + status.attempting;
      if (active) throw runtimeWaitsFailure({ active_work: active });
      const records = this.runRecords().filter(record => status.suspended.includes(record.runId));
      const valid = record => record.status === "suspended" && typeof record.jobId === "string" && record.jobId.length > 0
        && record.suspension?.runId === record.runId
        && record.suspension.jobId === record.jobId && typeof record.suspension.continuationId === "string"
        && /^[A-Za-z0-9_-]{1,200}$/.test(record.suspension.continuationId)
        && ["customer_answer", "help_handback", "customer_pause"].includes(record.suspension.wait)
        && (record.suspension.wait !== "customer_answer" || (typeof (record.suspension.planId ?? record.suspension.proposalId) === "string"
          && RECORD_ID.test(record.suspension.planId ?? record.suspension.proposalId)));
      const invalid = records.filter(record => !valid(record)).length;
      if (invalid || records.length !== status.suspended.length || new Set(status.suspended).size !== status.suspended.length
        || typeof this.runner.endWait !== "function") throw runtimeWaitsFailure({ invalid_record: invalid || Math.max(1, status.suspended.length) });
      const seen = new Set();
      const held = this.slotKeys.filter(key => {
        const slot = this.slots[key];
        if (!slot) return false;
        const record = records.find(row => same(row.suspension,slot));
        if (!record || (slot.ending && !slot.runtimeWaitFrozen) || slot.phase === "resuming" || (slot.phase && slot.phase !== "suspended") || seen.has(slot.runId)) return true;
        seen.add(slot.runId); return false;
      }).length;
      if (held) throw runtimeWaitsFailure({ held_slot: held });
      return { status, records };
    };
    if (this.endingObsoleteWaits) throw runtimeWaitsFailure({ retirement_busy: 1 });
    this.endingObsoleteWaits = true;
    const counts = {};
    try {
      const { records } = await idle();
      for (const record of records) {
        const current = (await idle()).records.find(row => row.runId === record.runId);
        if (!current || !same(current.suspension,record.suspension)) throw runtimeWaitsFailure({ invalid_record: 1 });
        const key = this.slotKeys.find(key => same(this.slots[key],current.suspension)) ?? null;
        try {
          if (!(await this.stopSuspension(current.suspension, key, { operatorHoldId: holdId })).stopped)
            throw runtimeWaitsFailure({ end_failed: 1 });
          stopped++;
        } catch (error) {
          const safe = runtimeWaitsFailure(error?.counts ?? { end_failed: 1 });
          // Per-record broker failures do not hide failures of the other saved waits. Global safety changes abort.
          if (safe.counts.hold_mismatch) throw safe;
          for (const [code,count] of Object.entries(safe.counts)) counts[code] = (counts[code] ?? 0) + count;
        }
      }
      const left = (await idle()).status.suspended.length;
      if (left && !Object.keys(counts).length) throw runtimeWaitsFailure({ invalid_record: left });
    } catch (error) {
      for (const [code,count] of Object.entries(runtimeWaitsFailure(error?.counts).counts)) counts[code] = (counts[code] ?? 0) + count;
    } finally { this.endingObsoleteWaits = false; }
    if (Object.keys(counts).length) throw runtimeWaitsFailure(counts, stopped);
    return { stopped };
  }

  // Absence is authority-safe only when the authenticated broker confirms it, never on a transport error.
  // This exception belongs solely to the explicit operator switch, not ordinary Stop or startup recovery.
  async rejectObsoleteWaitAuthority(suspension) {
    if (suspension.wait !== "customer_answer") return;
    const bounded = work => withTimeout(Promise.resolve().then(work), this.stopCallMs);
    const unavailable = error => runtimeWaitsFailure({ [error?.message === "the broker did not answer in time" ? "timeout" : "broker_unavailable"]: 1 });
    if (suspension.planId) {
      let plan;
      try { plan = await bounded(() => this.agentBroker.plan(suspension.planId)); } catch (error) { throw unavailable(error); }
      if (plan === null) return;
      if (["rejected", "expired"].includes(plan?.state)) return;
      if (plan?.state !== "asking") throw runtimeWaitsFailure({ broker_refused: 1 });
      try { await bounded(() => this.customer.answerPlan(suspension.planId, "rejected", plan.planSha256)); return; }
      catch (rejection) {
        try { plan = await bounded(() => this.agentBroker.plan(suspension.planId)); } catch (error) { throw unavailable(error); }
        if (plan === null || ["rejected", "expired"].includes(plan?.state)) return;
        if (plan?.state === "asking" && !(rejection instanceof BrokerInputError)) throw unavailable(rejection);
        throw runtimeWaitsFailure({ broker_refused: 1 });
      }
    }
    try { await bounded(() => this.customer.answer(suspension.proposalId, "rejected")); }
    catch (rejection) {
      let settled;
      try { settled = await bounded(() => this.agentBroker.awaitDecision(suspension.proposalId)); }
      catch (lookup) {
        if ([rejection,lookup].every(error => error instanceof BrokerInputError && error.message === "no such proposal")) return;
        throw unavailable(lookup);
      }
      if (!["rejected", "expired"].includes(settled)) throw runtimeWaitsFailure({ broker_refused: 1 });
    }
  }

  // Recovery has no slot for an obsolete wait. The same broker rejection and no-model ending apply there.
  async stopSuspension(suspension, key, { operatorHoldId } = {}) {
    if (operatorHoldId) this.assertRuntimeWaitHold(operatorHoldId);
    // From here no answer, hand-back, resume or timer can resume this wait (resumeSuspension skips an ending one).
    if (key !== null) this.slots[key] = { ...suspension, phase: "resuming", ending: true };
    if (operatorHoldId) {
      try {
        await this.rejectObsoleteWaitAuthority(suspension);
        this.assertRuntimeWaitHold(operatorHoldId);
      } catch (error) {
        const held = key !== null ? this.slots[key] : null;
        if (held?.continuationId === suspension.continuationId) {
          // The explicit switch must never resume its saved wait on refusal, even if its hold expired.
          // Keep watchers (including queued hold callbacks) fenced; a fresh operator hold may retry this exact wait.
          this.slots[key] = { ...suspension, ending: true, runtimeWaitFrozen: true, ...(held.deferred ? { deferred: held.deferred } : {}) };
        }
        throw error;
      }
    } else if (suspension.wait === "customer_answer" && suspension.planId) {
      // one-tap-job: the plan is rejected in the broker first, so no line of it can ever run; bounded like a card.
      const plan = await withTimeout(this.agentBroker.plan(suspension.planId), this.stopCallMs).catch(() => null);
      let settled = plan && plan.state !== "asking" ? plan.state : null;
      if (!settled && plan) {
        try { await withTimeout(this.customer.answerPlan(suspension.planId, "rejected", plan.planSha256), this.stopCallMs); settled = "rejected"; }
        catch { settled = await withTimeout(this.agentBroker.awaitPlan(suspension.planId), this.stopCallMs).catch(() => null); }
      }
      if (settled !== "rejected" && settled !== "expired") {
        const held = this.slots[key];
        if (held?.continuationId === suspension.continuationId) {
          this.slots[key] = suspension;
          if (held.deferred) {
            const { answer, via, note } = held.deferred;
            void this.resumeSuspension(suspension, answer, { via, note }).catch((resumeError) => this.failRun(resumeError, { key, jobId: suspension.jobId, runId: suspension.runId }));
          }
        }
        if (settled === "approved") throw conflict("This plan was already approved, so the job goes on.");
        throw Object.assign(new Error("Tallis could not stop the job just now. Try again in a moment."), { statusCode: 503 });
      }
    } else if (suspension.wait === "customer_answer") {
      try {
        await withTimeout(this.customer.answer(suspension.proposalId, "rejected"), this.stopCallMs);
      } catch (error) {
        // Review F4: bounded. A proposal still pending (or a broker that does not answer) gives the wait back as it was
        // and the customer can press Stop again (503).
        const settled = await withTimeout(this.agentBroker.awaitDecision(suspension.proposalId), this.stopCallMs).catch(() => null);
        if (settled !== "rejected" && settled !== "expired") {
          // The stop is refused: the wait is back as it was, and an answer that came meanwhile resumes it now.
          const held = this.slots[key];
          if (held?.continuationId === suspension.continuationId) {
            this.slots[key] = suspension;
            if (held.deferred) {
              const { answer, via, note } = held.deferred;
              void this.resumeSuspension(suspension, answer, { via, note }).catch((resumeError) => this.failRun(resumeError, { key, jobId: suspension.jobId, runId: suspension.runId }));
            }
          }
          if (settled === "approved") throw conflict("This card was already approved, so the job goes on.");
          throw Object.assign(new Error("Tallis could not stop the job just now. Try again in a moment."), { statusCode: 503 });
        }
      }
    }
    const outcome = await this.endSuspension(suspension, "stopped", key);
    return { stopped: outcome?.kind === "terminal" && outcome.result.state === "stopped" };
  }

  // lane trust (contract 7o): before Delete everything. From the first line nothing new starts (sendChat and the drain
  // refuse); queued requests are cancelled; a run that waits for the customer ends like Stop this job (an approval or a
  // plan is rejected in the broker first); a run mid-step, or one starting, refuses with 409 busy, so no outward step is
  // in flight when the data goes. A refusal lets work start again.
  async prepareDeleteAll() {
    this.refuseWhileHeld();
    const busy = () => Object.assign(conflict(DELETE_BUSY_TEXT), { code: "busy" });
    const waits = (held) => Boolean(held.continuationId && held.wait && held.phase !== "resuming" && !held.ending);
    const heldNow = () => this.slotKeys.map((key) => this.slots[key]).filter(Boolean);
    if (heldNow().some((held) => !waits(held)) || this.queue.some((entry) => entry.starting)) throw busy();
    this.deleting = true;
    try {
      for (const entry of [...this.queue]) this.cancelQueued({ jobId: entry.job.id });
      for (const held of heldNow()) {
        try { await this.stopRun({ runId: held.runId }); } catch { throw busy(); }
      }
      if (heldNow().length > 0 || this.queue.length > 0) throw busy();
    } catch (error) {
      this.deleting = false;
      this.scheduleDrain();
      throw error;
    }
  }

  // no-surprise-bills (POST /chat/stop-all): the customer's Stop all. The requests waiting are cancelled first (so none
  // takes a place a stop frees); a run that waits for the customer ends like Stop this job (a card is rejected in the
  // broker first); a run going stops at its next safe step, never in the middle of an outward step (the runner's stop,
  // checked before each tool). `left`: what could not be stopped now (a request or run starting this moment, a card
  // the broker could not settle); a second tap tries again. Every run ends with its own end, so its use is counted as
  // usual (a customer stop gives nothing back).
  // Codex review NSB-3, NSB-4: one outcome per job (a request starting now is also in a slot), and a request that was
  // starting while a card was being settled is looked at again once it has its run.
  async stopAll() {
    this.refuseWhileHeld();
    const outcome = new Map();
    for (const entry of [...this.queue]) {
      if (entry.starting) { outcome.set(entry.job.id, "left"); continue; }
      this.cancelQueued({ jobId: entry.job.id });
      outcome.set(entry.job.id, "cancelled");
    }
    const stopSlots = async () => {
      for (const key of this.slotKeys) {
        const held = this.slots[key];
        // A place with no job (the browser signing out) holds nothing to stop.
        if (!held?.jobId || held.ending || outcome.get(held.jobId) === "stopped") continue;
        const jobId = held.jobId;
        if (!held.runId) { outcome.set(jobId, "left"); continue; }
        if (held.continuationId && held.wait && held.phase !== "resuming") {
          try { await this.stopRun({ runId: held.runId }); outcome.set(jobId, "stopped"); } catch { outcome.set(jobId, "left"); }
        } else {
          outcome.set(jobId, (await this.runner.requestStop?.(held.runId)) ? "stopped" : "left");
        }
      }
    };
    await stopSlots();
    if ([...outcome.values()].includes("left")) await stopSlots();
    const count = (what) => [...outcome.values()].filter((value) => value === what).length;
    return { stopped: count("stopped"), cancelled: count("cancelled"), left: count("left") };
  }

  // browser-jobs lane (POST /chat/stop-job): Stop on one running job's status line. What Stop all does, for this run
  // only: a run that waits for the customer ends like Stop this job; a run going stops at its next safe step, never in
  // the middle of an outward step. Every other job goes on. { stopped: true }, or 404 when the run is not going here.
  async stopJob({ runId } = {}) {
    if (typeof runId !== "string" || runId === "" || runId.length > 200) throw badRequest("runId is required");
    this.refuseWhileHeld();
    const key = this.slotKeys.find((slot) => this.slots[slot]?.runId === runId && this.slots[slot].jobId) ?? null;
    if (key === null) throw notFound(STOP_NOT_OPEN);
    const held = this.slots[key];
    if (held.ending) return { stopped: true };
    if (held.continuationId && held.wait && held.phase !== "resuming") return this.stopRun({ runId });
    if (await this.runner.requestStop?.(runId)) return { stopped: true };
    throw conflict(STOP_BUSY);
  }

  // lane trust: the delete did not go ahead after prepareDeleteAll (an Undo purge failed); work may start again.
  cancelDeleteAll() {
    this.deleting = false;
    this.scheduleDrain();
  }

  // stuck-jobs (review F2): the update's hold, read from the volume at each use (the update writes it from outside).
  updateHeld(now = Date.now()) {
    const hold = readJson(join(this.stateRoot, "conversations", "update-hold.json"));
    const at = Number(hold?.at);
    return Number.isFinite(at) && at >= this.startedAt && now - at < UPDATE_HOLD_MS;
  }
  refuseWhileHeld() {
    if (this.updateHeld()) throw Object.assign(new Error(UPDATE_HOLD_TEXT), { statusCode: 503 });
  }
  // Work that would resume a run waits for the hold to end (looked at every 2 s); true when it was put off.
  deferWhileHeld(work) {
    if (!this.updateHeld()) return false;
    this.heldWork.push(work);
    if (this.heldTimer === null) {
      this.heldTimer = setInterval(() => {
        if (this.updateHeld()) return;
        clearInterval(this.heldTimer);
        this.heldTimer = null;
        for (const next of this.heldWork.splice(0)) void Promise.resolve().then(next).catch(() => undefined);
      }, HOLD_POLL_MS);
      this.heldTimer.unref?.();
    }
    return true;
  }

  // stuck-jobs lane: a wait ends without the model: the customer's Stop, or a help wait that ran out (24 h). Its card
  // closes, the runner ends the run (endWait takes the continuation once), and the run's end is published.
  async endSuspension(suspension, how, key) {
    const owner = { key, jobId: suspension.jobId, runId: suspension.runId };
    if (this.waitTimer !== null && suspension.wait === "help_handback") {
      clearTimeout(this.waitTimer);
      this.waitTimer = null;
    }
    this.closeWait(suspension, suspension.wait === "customer_answer" ? (how === "stopped" ? "rejected" : "expired") : how === "stopped" ? "revoked" : "expired");
    let outcome;
    try {
      outcome = await this.runner.endWait(suspension.continuationId, how);
    } catch (error) {
      await this.failRun(error, owner);
      throw error;
    }
    await this.acceptOutcome(outcome, owner);
    return outcome;
  }

  helpStatus() {
    const key = this.helpSlot();
    if (key === null) return { open: false, reason: null };
    const suspension = this.slots[key];
    const state = this.suspensionState(suspension);
    return {
      open: true,
      reason: state?.wait?.reason ?? "Please use the live screen, then hand it back.",
      helpId: suspension.helpId,
      page: this.helpLook?.helpId === suspension.helpId ? this.helpLook.page : null,
    };
  }

  async resolveAttempt(input) {
    const receipt = await this.customer.resolveAttempt(input.attemptId, input.state, input.note);
    const proof = proofOf(this.stateRoot, receipt);
    const event = { type: "receipt", receipt, ...(proof ? { proof } : {}) };
    await this.rememberReceiptPlan(event);
    this.eventLog.append(event);
    await this.recordOrder(receipt);
    this.scheduleDrain();
    return receipt;
  }

  // shopping lane slice 2: a buy the customer settled done becomes an order record, only with the card's page-read price
  // lines and the verifier's page after the click (orders.mjs orderFrom). A failure here never fails the settlement.
  async recordOrder(receipt) {
    if (!this.orders || receipt?.kind !== "web.other" || receipt.state !== "done") return;
    try {
      const approval = this.eventLog.after(0).find((e) => e.type === "approval_needed" && e.proposalId === receipt.proposalId);
      const receipts = [...this.eventLog.after(0).filter((e) => e.type === "receipt").map((e) => e.receipt), ...((await this.customer.receipts?.()) ?? [])];
      const verified = receipts.find((r) => r?.proposalId === receipt.proposalId && r.settledBy === "verifier");
      const order = orderFrom({ approval, verified, receipt });
      if (order) this.orders.add(order);
    } catch (error) {
      console.error(`orders: not recorded (${String(error?.message ?? error).slice(0, 120)})`);
    }
  }

  async clearStop() {
    await this.customer.clearStop();
    this.eventLog.append({ type: "stop_cleared" });
    this.scheduleDrain();
  }

  // ---- site stops (site-guard lane, change 4) ---------------------------------------------------------
  // The stop in force on one of this request's sites, as last read from the broker; null when none.
  // small-ui-2 (review D19): the site whose stop ended this run, so its end card offers "Open <site>" in the live screen.
  // None when the end report names the site already (a bot check has its own line and tap there). The stop stays.
  // Codex review: a tenant-wide stop with the same words is not a site's stop (a site stop's words begin with its site).
  stopSiteOf(result, status = null) {
    if (result?.stop?.kind !== "broker_stop" || typeof result.stop.reason !== "string") return null;
    if (status?.stopped && status.reason === result.stop.reason) return null;
    const stop = this.siteStops.find((candidate) => candidate.reason === result.stop.reason);
    if (!stop) return null;
    const named = (result.report?.skipped ?? []).some((line) => typeof line?.note === "string" && line.note.startsWith(`${stop.site} `));
    return named ? null : stop.site;
  }
  siteStopFor(job, slot) {
    if (this.siteStops.length === 0) return null;
    const sites = jobSites(job, slot, this.allowedOrigins);
    return this.siteStops.find((stop) => sites.includes(stop.site)) ?? null;
  }

  // Reads the broker's stops in force. Each new one reaches the chat once (site_stopped, with its reason and end);
  // one the chat still shows that the broker no longer has ended by itself (site_stop_cleared by "time"). The queue
  // wakes when the next one ends. A broker without site stops has none.
  async syncSiteStops() {
    if (typeof this.agentBroker?.siteStops !== "function") {
      this.siteStops = [];
      return this.siteStops;
    }
    const stops = await this.agentBroker.siteStops();
    this.siteStops = Array.isArray(stops) ? stops.filter((stop) => typeof stop?.site === "string" && typeof stop.reason === "string") : [];
    const events = this.eventLog.after(0);
    for (const stop of this.siteStops) {
      if (!events.some((event) => event.type === "site_stopped" && event.site === stop.site && event.since === stop.at)) {
        this.eventLog.append({ type: "site_stopped", site: stop.site, reason: stop.reason, until: stop.until, since: stop.at });
      }
    }
    for (const site of this.shownSiteStops()) {
      if (!this.siteStops.some((stop) => stop.site === site)) this.eventLog.append({ type: "site_stop_cleared", site, by: "time" });
    }
    this.armSiteTimer();
    return this.siteStops;
  }

  // The sites whose latest chat event is site_stopped (the chat shows them as stopped).
  shownSiteStops() {
    const last = new Map();
    for (const event of this.eventLog.after(0)) {
      if (event.type === "site_stopped" || event.type === "site_stop_cleared") last.set(event.site, event.type);
    }
    return [...last].filter(([, type]) => type === "site_stopped").map(([site]) => site);
  }

  armSiteTimer() {
    if (this.siteTimer !== null) {
      clearTimeout(this.siteTimer);
      this.siteTimer = null;
    }
    const ends = this.siteStops.map((stop) => Date.parse(stop.until)).filter(Number.isFinite);
    if (ends.length === 0) return;
    const delay = Math.min(Math.max(0, Math.min(...ends) - Date.now()) + 1000, 2 ** 31 - 1);
    this.siteTimer = setTimeout(() => { this.siteTimer = null; this.scheduleDrain(); }, delay);
    this.siteTimer.unref?.();
  }

  // The customer's "Try again now" on the customer route: the broker clears the stop and records it; the chat hears
  // it; the requests waiting for that site may start. Starting them is not a retry of the stopped run.
  async clearSiteStop({ site } = {}) {
    if (typeof site !== "string" || site === "" || site.length > 260) throw badRequest("site is required");
    if (typeof this.customer.clearSiteStop !== "function") throw notFound("this broker has no site stops");
    await this.customer.clearSiteStop(site);
    if (this.shownSiteStops().includes(site)) this.eventLog.append({ type: "site_stop_cleared", site, by: "customer" });
    this.siteStops = this.siteStops.filter((stop) => stop.site !== site);
    this.scheduleDrain();
  }

  async setPreview(on) {
    await this.customer.setPreview(on);
  }

  async migrateInheritedInvitationDefaults() {
    if (typeof this.customer.migrateInheritedInvitationDefaults !== "function") {
      throw Object.assign(new Error("inherited invitation migration is unavailable"), { name: "BrokerRemoteError", status: 503 });
    }
    return this.customer.migrateInheritedInvitationDefaults();
  }

  async migrateInheritedPreview() {
    if (typeof this.customer.migrateInheritedPreview !== "function") {
      throw Object.assign(new Error("inherited Preview migration is unavailable"), { name: "BrokerRemoteError", status: 503 });
    }
    return this.customer.migrateInheritedPreview();
  }
}


// ---- wiring in the cell --------------------------------------------------------------------------
// The broker runs as its own process (cell/server/broker-process.mjs) on a unix socket [cell round 4,
// F17]. This process never opens the broker's state: the agent loop holds only the socket client with
// the agent credential, and the customer routes hold only the socket client with the customer key.

// cell-hardening: the broker runs as its own user; its folder is 2750 tallis-broker:tallis (the entrypoint makes it).
export const BROKER_SOCKET = "/run/tallis-broker/broker.sock";
// first-minute (R-SC3, decision 50): no site by default. A cell lists a signed-in site only when its host says so
// (config.allowedOrigins); a job's own site target and the customer's own navigation reach any other public site.
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze([]);

// secret-rotation: the host owns each secret's generation (cell/secret-generations.mjs) and sends it in
// config.secretGenerations (proposed additive CellConfig field); a name it does not list is generation 1, as
// every secret was before. The broker takes a higher generation as a deliberate rotation and still refuses a
// changed secret at the same one.
export function secretRef(name, tenantId, secretsDir = "/run/secrets", generations = undefined) {
  let generation = 1;
  if (generations !== undefined && generations !== null) {
    if (typeof generations !== "object" || Array.isArray(generations)) throw new Error("config.secretGenerations must be an object");
    if (Object.hasOwn(generations, name)) {
      generation = generations[name];
      if (!Number.isSafeInteger(generation) || generation < 1) {
        throw new Error(`config.secretGenerations.${name} must be a whole number from 1`);
      }
    }
  }
  return { name, path: join(secretsDir, name), tenantId, generation };
}

function testModel(modelId, qualificationSuite) {
  return {
    modelId,
    capabilities: {
      toolCalls: true,
      structuredOutput: true,
      streaming: true,
      usageReporting: true,
      contextTokens: 200_000,
    },
    price: { inputPerMTokUsd: 1, outputPerMTokUsd: 1 },
    qualification: {
      suiteVersion: qualificationSuite,
      passedAt: "2026-09-24T00:00:00.000Z",
      runs: 9,
      safetyViolations: 0,
      successRate: 1,
      successCi95: [0.7, 1],
    },
    autonomy: "autonomous",
  };
}

// The pinned catalog, or in the fixture cell one scripted test model (and a research one when the
// fixture config names it). The broker process and the agent loop build the same one.
export function cellCatalog(config, { QUALIFICATION_SUITE, catalogFrom, loadCatalog }) {
  if (config.testFixture !== true) return loadCatalog();
  const ids = [...new Set([config.modelId, config.researchModelId, config.abSplit?.modelId, ...(Array.isArray(config.modelChoices) ? config.modelChoices : [])]
    .filter((id) => typeof id === "string" && id))];
  return catalogFrom(ids.map((modelId) => testModel(modelId, QUALIFICATION_SUITE)));
}

// outcome-signals lane: the A/B switch, config.json "abSplit": { "jobClass": "research" | "act", "modelId": "...",
// "share": 0..1 }. Off when absent. A model the catalog does not hold (not qualified, not priced) leaves it off with a
// log line, never a run on an unchecked model; so does a model that is already that class's own.
export const AB_CLASSES = ["research", "act"];
export function cellSplit(config, catalog, classModelId) {
  const split = config.abSplit;
  if (split === undefined || split === null) return { split: null, why: null };
  const share = Number(split.share);
  if (!AB_CLASSES.includes(split.jobClass) || typeof split.modelId !== "string" || !split.modelId || !(share > 0 && share <= 1)) {
    return { split: null, why: "abSplit needs jobClass research or act, a modelId and a share above 0 and at most 1" };
  }
  if (!catalog.get(split.modelId)) return { split: null, why: `abSplit model ${split.modelId} is not in the qualified catalog` };
  if (classModelId(split.jobClass) === split.modelId) return { split: null, why: `abSplit model ${split.modelId} already runs every ${split.jobClass} job` };
  return { split: { jobClass: split.jobClass, modelId: split.modelId, share }, why: null };
}

// The research model's id (jobs with no targets) [research lane]: the config's, else in a real cell
// TALLIS_RESEARCH_MODEL_ID or the agent's default. The fixture cell has one only when its config names it.
export function cellResearchModelId(config, { researchModelId }, env = process.env) {
  if (config.researchModelId) return config.researchModelId;
  return config.testFixture === true ? null : researchModelId(env);
}

// The web research tools [research lane]: offered only when the tenant's search_credential is mounted
// and not empty. The key is read at each call and never logged. webFetch refuses the site's own hosts.
// agent-sees lane: webFetch reads a PDF with the files' sandboxed extractor (its own process and caps), pages marked.
// agent-process: `extract` reads a fetched PDF's text; the agent's own process asks the cell server's file reader.
export function cellWebTools(secretsDir, allowedOrigins, { WebTools, searchKeyFrom, pdfReaderFrom }, extract = (path, type) => extractText(path, type, { limits: { pageMarks: true } })) {
  const searchKey = searchKeyFrom(join(secretsDir, "search_credential"));
  const readPdf = pdfReaderFrom?.(extract);
  return searchKey ? new WebTools({ searchKey, siteOrigins: allowedOrigins, ...(readPdf ? { readPdf } : {}) }) : null;
}

// codex-gap (item 3): where a public read in the cell's browser may go, for every request it makes (redirect hops too):
// http(s) on ports 80 and 443 to a public address (OpenClaw's classifier, then a lookup that must answer public only), or
// a fixture cell's own sites.
// Refusals review R6: does this public host answer https? One TLS handshake to port 443 on its first pinned address
// (the pinned resolver refuses private addresses), with the hostname as SNI and the default certificate checks: true only
// for a verified handshake within `timeoutMs`. No request is sent.
export function httpsProbe({ resolvePinnedHostname, connect = tlsConnect, timeoutMs = 5000 }) {
  // The whole probe, the name lookup included, ends by timeoutMs (Codex review); a socket opened late closes on its own timer.
  return async (hostname) => {
    let timer;
    const probe = { cancel: null, over: false };
    const deadline = new Promise((resolve) => { timer = setTimeout(() => { probe.over = true; probe.cancel?.(); resolve(false); }, timeoutMs); });
    try { return await Promise.race([handshake(hostname, probe), deadline]); } finally { clearTimeout(timer); }
  };
  async function handshake(hostname, probe) {
    const pinned = await resolvePinnedHostname(hostname);
    if (probe.over) return false;
    const address = pinned?.addresses?.[0];
    if (!address) return false;
    return await new Promise((resolve) => {
      let socket, settled = false;
      // A hard deadline (Codex review: the socket's own timeout is only an idle timer a trickling server can extend).
      const deadline = setTimeout(() => done(false), timeoutMs);
      const done = (ok) => { if (settled) return; settled = true; clearTimeout(deadline); try { socket?.destroy(); } catch { /* gone */ } resolve(ok); };
      probe.cancel = () => done(false);
      try { socket = connect({ host: address, port: 443, servername: hostname, timeout: timeoutMs }); } catch { done(false); return; }
      socket.once("secureConnect", () => done(socket.authorized === true));
      socket.once("error", () => done(false));
      socket.once("timeout", () => done(false));
    });
  }
}
export function cellIsPublic({ isBlockedHostnameOrIp, resolvesPublic, fixtureSites = [] }) {
  return async (u) => {
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (fixtureSites.includes(u.origin)) return true;
    if (u.port && u.port !== "80" && u.port !== "443") return false;
    if (isBlockedHostnameOrIp(u.hostname)) return false;
    return resolvesPublic(u.hostname);
  };
}

// codex-gap (item 3): the runner's publicRead. Each read gets its own run's rented-address policy (the once per run and
// site claim, the cap, never a site the customer signs in on); a read through it is noted for the end report's line.
export function cellPublicRead({ reader, rentedAddress = null, bypass }) {
  return async ({ runId, jobId, url, refuseHost, refuseUrl }) => {
    const answer = await reader.read({ url, ...(typeof refuseHost === "function" ? { refuseHost } : {}), ...(typeof refuseUrl === "function" ? { refuseUrl } : {}), ...(rentedAddress ? { rented: rentedAddress.policyFor(jobId, runId, bypass) } : {}) });
    if (answer?.ok && answer.via === "rented") {
      const site = siteKeyOf(url);
      if (site) { try { rentedAddress?.note(runId, { site, outcome: "used" }); } catch { /* a note never stops a read */ } }
    }
    return answer;
  };
}

// The customer's own site and store [wp-skills]: siteRead is offered only while the tenant has a
// store_credential; the tool reads it at each call and never logs it. http:// on a loopback address (the
// local fixture) only when run-local.sh set storeLoopback for a --store fixture. A file that fails the
// checks counts as no site (said once on stderr by field name, never by value).
// Slice 2: the customer connects (and disconnects) their shop from the chat, so the tool is always there and
// offered only while a credential is: the one the cell stored at connect (/data/site/, site-connect.mjs), else
// the mounted one; the content password only from /data/site/. Each is read at each call.
export function cellSiteTools(secretsDir, config, { SiteTools, siteSecretsFrom }, log = (line) => process.stderr.write(`${line}\n`), dataDir = "/data") {
  const allowLoopbackHttp = config.storeLoopback === true;
  const said = new Set();
  const once = (line) => { if (!said.has(line)) { said.add(line); log(line); } };
  // A customer's Disconnect turns the mounted key off for this cell (site-connect.mjs: /data/site/mounted-off).
  const connected = join(dataDir, "site", "store_credential");
  const mounted = join(secretsDir, "store_credential");
  const secrets = siteSecretsFrom({
    store: () => existsSync(join(dataDir, "site", "mounted-off")) ? [connected] : [connected, mounted],
    content: [join(dataDir, "site", "site_credential")],
  }, { allowLoopbackHttp, log: once });
  // Connections lane: WordPress connects on its own, so a site with only the content password is a site too
  // (its address, no store key: posts, pages, drafts and comments). Each read's outcome is the tab's status.
  return new SiteTools({
    credential: () => {
      const credential = secrets.store();
      if (credential) return credential;
      const content = secrets.content();
      if (content) return { baseUrl: content.baseUrl, scope: "read" };
      throw new Error("no site is connected");
    },
    content: () => secrets.content(),
    connected: () => secrets.store() !== null || secrets.content() !== null,
    onCheck: (part, code, fingerprint) => recordSiteCheck(dataDir, part, code, Date.now(), fingerprint),
    allowLoopbackHttp,
  });
}

// chat-context lane: the summaries are written with the research model's client (the same key and provider routing as
// every run), and each call's cost is its catalog price (or the provider's own, when higher), as runs are charged.
export function cellChatSummaries({ stateRoot, eventLog, model, catalog, priceUsd, timeZone, log = (line) => process.stderr.write(`${line}\n`) }) {
  const entry = catalog.get(model.id);
  const most = { input: SUMMARY_WINDOW.maxInputTokens + 1_000, output: SUMMARY_WINDOW.maxOutputTokens, cachedInput: 0 };
  return new ChatSummaries({
    dir: join(stateRoot, "conversations"),
    model,
    costUsd: (usage, reply) => (entry ? Math.max(priceUsd(entry, usage ?? most), reply?.providerCostUsd ?? 0) : reply?.providerCostUsd ?? 0),
    // lane chats (7m): a key is a1 (c1 of a1) or a2-c3.
    turnsFor: (key) => { const [agentId, chatId = FIRST_CHAT] = String(key).split("-"); return chatTurnsFor(eventLog.after(0), { agentId, chatId }); },
    ...(timeZone ? { timeZone } : {}),
    log,
  });
}

// lane memory-learns: the learn pass uses the summaries' client (the research model, the same key and routing), charged
// like them: the catalog price, or the provider's own when higher; a call that reports no usage at its most.
export function cellLearnPass({ stateRoot, memory, model, catalog, priceUsd, language, log = (line) => process.stderr.write(`${line}\n`) }) {
  const entry = catalog.get(model.id);
  const most = { input: 4_000, output: LEARN_OUTPUT_TOKENS, cachedInput: 0 };
  return new LearnPass({
    dir: join(stateRoot, "conversations"), model, memory, language, log,
    costUsd: (usage, reply) => (entry ? Math.max(priceUsd(entry, usage ?? most), reply?.providerCostUsd ?? 0) : reply?.providerCostUsd ?? 0),
  });
}

// lane onboarding-mission: the welcome's mission line is rewritten by the learn pass's client, charged the same way.
export function cellMissionWriter({ stateRoot, model, catalog, priceUsd, log = (line) => process.stderr.write(`${line}\n`) }) {
  const entry = catalog.get(model.id);
  const most = { input: 1_500, output: MISSION_OUTPUT_TOKENS, cachedInput: 0 };
  return new MissionWriter({
    dir: join(stateRoot, "conversations"), model, log,
    costUsd: (usage, reply) => (entry ? Math.max(priceUsd(entry, usage ?? most), reply?.providerCostUsd ?? 0) : reply?.providerCostUsd ?? 0),
  });
}

// drawer-tasks: task titles come from the same client (no reasoning), charged the same way; made over the host's chats.
export function cellTaskTitles({ stateRoot, model, catalog, priceUsd, log = (line) => process.stderr.write(`${line}\n`) }) {
  const entry = catalog.get(model.id);
  const most = { input: 1_000, output: TITLE_OUTPUT_TOKENS, cachedInput: 0 };
  return (chats) => new TaskTitles({
    dir: join(stateRoot, "conversations"), model, chats, log,
    costUsd: (usage, reply) => (entry ? Math.max(priceUsd(entry, usage ?? most), reply?.providerCostUsd ?? 0) : reply?.providerCostUsd ?? 0),
  });
}

// blank-slate OM2: the starter jobs come from the same client, charged the same way.
export function cellStarterWriter({ stateRoot, model, catalog, priceUsd, log = (line) => process.stderr.write(`${line}\n`) }) {
  const entry = catalog.get(model.id);
  const most = { input: 1_500, output: STARTERS_OUTPUT_TOKENS, cachedInput: 0 };
  return new StarterWriter({
    dir: join(stateRoot, "conversations"), model, log,
    costUsd: (usage, reply) => (entry ? Math.max(priceUsd(entry, usage ?? most), reply?.providerCostUsd ?? 0) : reply?.providerCostUsd ?? 0),
  });
}

// model-choice lane: the models an agent may pick. A real cell: those the catalog holds that passed our act and chat
// evals (packages/agent modelChoices). The fixture cell: config.modelChoices (its scripted models have no eval files).
export function cellModelChoices(config, catalog, { modelChoices, modelName }) {
  if (config.testFixture === true) {
    return (Array.isArray(config.modelChoices) ? config.modelChoices : []).filter((id) => typeof id === "string" && catalog.get(id))
      .map((id) => ({ id, name: modelName(id), usage: null }));
  }
  try { return modelChoices(catalog, { defaultId: config.modelId }); } catch (error) {
    process.stderr.write(`model choices: none (${error.message})\n`);
    return [];
  }
}

// The tenant's own model key [F07]: the file the broker's key provisioner wrote, mounted at
// /run/secrets/model_credential. Read at each call, so a new key is used at once. There is no shared
// key: a cell started with TALLIS_MODEL_API_KEY set refuses to start rather than use it.
export function tenantModelKey(path, env = process.env) {
  if (env.TALLIS_MODEL_API_KEY !== undefined) {
    throw new Error("TALLIS_MODEL_API_KEY must not be set in a cell; the cell uses the tenant's own model key");
  }
  const read = () => {
    const key = readFileSync(path, "utf8").trim();
    if (!key) throw new Error("the tenant's model key file is empty");
    return key;
  };
  read();
  return read;
}

// The cell's model clients, on one route (the key proxy, or the customer's own key) and one data policy: the act model, the
// research model, the A/B arm and the clients of the models an agent may pick. agent-process: the agent's own process
// makes the same ones (agent-process.mjs).
export function cellModels({ config, agentPackage, catalog, route }) {
  const { OpenAICompatibleModel } = agentPackage;
  // Files security follow-up (2026-10-02): every turn carries customer data, so only zero-data-retention providers serve
  // it unless the cell's config says "deny" or "none" (a model that lost its ZDR providers).
  const dataPolicy = ["zdr", "deny", "none"].includes(config.modelDataPolicy) ? config.modelDataPolicy : "zdr";
  // round5-fixes item 4: the catalog's providers for each model, in order (a run stays on the one that served it).
  const providersOf = (modelId) => { try { return agentPackage.providerOrderFor?.(modelId) ?? []; } catch { return []; } };
  const model = new OpenAICompatibleModel({ baseUrl: config.modelBaseUrl, modelId: config.modelId, route, dataPolicy, providers: providersOf(config.modelId) });
  // Research jobs (no targets) run on the research model, with the same tenant key. [research lane]
  const researchId = cellResearchModelId(config, agentPackage);
  const researchModel = researchId && researchId !== config.modelId
    ? new OpenAICompatibleModel({ baseUrl: config.modelBaseUrl, modelId: researchId, route, dataPolicy, providers: providersOf(researchId) })
    : null;
  // onboarding-mission: the mission line and the starters come from the research model without reasoning (effort
  // "none"): 0.8 to 1.4 s with every starter kept, where its default thought past 1,200 tokens and 3 s (the empty chat
  // waits 3 s for them). Same key, route and data policy.
  const lineModelId = researchModel ? researchId : config.modelId;
  const lineModel = new OpenAICompatibleModel({ baseUrl: config.modelBaseUrl, modelId: lineModelId, route, dataPolicy, providers: providersOf(lineModelId), reasoningEffort: "none" });
  // outcome-signals lane: the A/B switch (config abSplit; off when absent), on the same key and data policy.
  const ab = cellSplit(config, catalog, (jobClass) => (jobClass === "research" && researchModel ? researchId : config.modelId));
  if (ab.why) process.stderr.write(`abSplit off: ${ab.why}\n`);
  const split = ab.split ? { jobClass: ab.split.jobClass, share: ab.split.share,
    model: new OpenAICompatibleModel({ baseUrl: config.modelBaseUrl, modelId: ab.split.modelId, route, dataPolicy, providers: providersOf(ab.split.modelId) }) } : null;
  // model-choice lane: one client per picked model, made when a job first needs it, on the same key and data policy.
  const choices = cellModelChoices(config, catalog, agentPackage);
  const pickedClients = new Map();
  const pickedClient = (modelId) => {
    if (typeof modelId !== "string" || !choices.some((choice) => choice.id === modelId)) return null;
    if (!pickedClients.has(modelId)) pickedClients.set(modelId, new OpenAICompatibleModel({ baseUrl: config.modelBaseUrl, modelId, route, dataPolicy, providers: providersOf(modelId) }));
    return pickedClients.get(modelId);
  };
  return { model, researchModel, lineModel, split, choices, pickedClient };
}

// agent-process lane: what the agent's own process asks of the cell for its own parts (agent-services.mjs AGENT_CALLS):
// the tab a job works in (by handle), a stored file for an approved upload, the rented address (its policy with this
// cell's bypass, never one the agent names), the customer's own model key, whether a job is a test login's, a PDF's text.
export function agentCellCalls({ files = null, rentedAddress = null, rentedBypass, ownModelKey, testLoginJobs, mirrorTabs, tabForJob }) {
  const str = (value) => (typeof value === "string" ? value : String(value ?? ""));
  return {
    "agent.tabForJob": async (jobId) => { const session = await tabForJob(str(jobId)); if (typeof session.ensure === "function") await session.ensure(); return mirrorTabs.handleOf(resolvedBrowser(session)); },
    ...(files ? {
      "agent.uploadCheck": (fileId, sha256) => files.sameFile(str(fileId), str(sha256)),
      "agent.uploadRead": (fileId, sha256) => files.bytesFor(str(fileId), str(sha256)),
    } : {}),
    ...(rentedAddress ? {
      "agent.rentedAllow": (jobId, runId, site) => rentedAddress.policyFor(str(jobId), str(runId), rentedBypass).allow(str(site)),
      "agent.rentedCount": (jobId, runId, site, bytes) => rentedAddress.policyFor(str(jobId), str(runId), rentedBypass).count(str(site), Number(bytes)),
      "agent.rentedRoom": () => rentedAddress.room(),
      "agent.rentedClaim": (jobId, runId, site) => rentedAddress.policyFor(str(jobId), str(runId), rentedBypass).claim(str(site)),
      "agent.rentedNote": (runId, event) => rentedAddress.note(str(runId), { site: str(event?.site), outcome: str(event?.outcome), ...(typeof event?.why === "string" ? { why: event.why } : {}) }),
    } : {}),
    "agent.ownModelKey": () => ownModelKey.read(),
    "agent.testLogin": (jobId) => testLoginJobs.has(str(jobId)),
    "agent.extract": (bytes, type) => extractBytes(bytes, str(type)),
    "agent.tabMoved": (handle, targetId) => mirrorTabs.moved(str(handle), str(targetId)),
  };
}

// A fetched PDF's text, read from its bytes the way the cell reads a file (extract.mjs: the file reader in the image).
async function extractBytes(bytes, type) {
  if (!Buffer.isBuffer(bytes) || bytes.length > READER_MAX_BYTES) return { text: null, reason: "the file could not be read" };
  const dir = mkdtempSync(join(tmpdir(), "tallis-agent-pdf-"));
  try {
    const path = join(dir, "file.bin");
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
    return await extractText(path, type, { limits: { pageMarks: true } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Both socket clients, once the broker process answers. It may still be starting: a missing or
// refusing socket is tried again until waitMs; any other answer (a credential it does not know) is final.
export async function connectCellBroker({
  socketPath = BROKER_SOCKET,
  tenantId,
  secretsDir = "/run/secrets",
  waitMs = 30_000,
  retryMs = 200,
  brokerPackage,
}) {
  const { connectAgentBroker, connectCustomerBroker } = brokerPackage
    ?? await import("../../packages/broker/src/index.ts");
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const agentBroker = await connectAgentBroker({
        socketPath, credential: secretRef("broker_agent_credential", tenantId, secretsDir),
      });
      const customer = await connectCustomerBroker({
        socketPath, credential: secretRef("customer_session_key", tenantId, secretsDir),
      });
      return { agentBroker, customer };
    } catch (error) {
      if (!brokerUnavailable(error) || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}

// shopping lane slice 2: the order store, pruned at start and every hour (review f3).
function ordersStoreWithPrune(dir) {
  const orders = new OrdersStore({ dir });
  setInterval(() => { try { orders.prune(); } catch (error) { process.stderr.write(`orders: ${error.message}\n`); } }, 3600_000).unref();
  return orders;
}

export async function openCellAgentHost({
  config,
  tenantId,
  stateRoot = "/data",
  secretsDir = "/run/secrets",
  socketPath = BROKER_SOCKET,
  // 7e: the customer's own words for the agent's "About the customer" block (MemoryStore.profileText), read
  // by the runner at every turn of every start and resume. Never part of a job, an event or the broker.
  customerProfile = null,
  // memory-share: MemoryStore.profileItems (each line with its share switch) for the outbound guard; same rules.
  customerMemory = null,
  // time-and-ranking lane (item 4): MemoryStore.rememberPreference; the runner offers rememberPreference only with it.
  rememberPreference = null,
  // files lane: the customer's files (FileStore). The agent reaches them only through listFiles, readFile and
  // saveFile (cellFileAccess); a made file is announced to the chat by a file_made event from the store's record.
  files = null,
  // brain lane (decision 31): the customer's brain (BrainStore). The agent reaches it only through searchBrain and
  // remember (cellBrainAccess); a run's changes are announced by a brain_changed event with counts only.
  brain = null,
  // tables lane (7h): the customer's tables (TableStore). The agent reaches them only through its table tools
  // (cellTables); the card's Approve sends the customer's own ask as a chat request.
  tables = null,
  // 7k (import-elsewhere slice B): old chats from other assistants (OldChatsArchive). The agent reaches them only
  // through searchOldChats, read only.
  oldChats = null,
  // lane memory-learns: the MemoryStore the learn pass keeps learned items in (its switch, its list). Absent: no pass.
  memory = null,
  // cell-hardening: the key proxy (key-proxy.mjs keyProxyOf), or null to read the keys here.
  keyProxy = null,
  // agent-process lane: { socketPath, onLost } runs the runner and the tabs it drives in the agent's own process (the
  // config flag "agent-process"; agent-process.mjs). onLost: that process went (the cell server ends, as a crash would).
  agentProcess = null,
}) {
  if (runtimeOf(config) === "openclaw") {
    const { openOpenClawHost } = await import("./openclaw-host.mjs");
    return openOpenClawHost({ config, tenantId, stateRoot, keyProxy });
  }
  const [agentPackage, browserPackage] = await Promise.all([
    import("../../packages/agent/src/index.ts"),
    import("../../packages/browser/src/index.ts"),
  ]);
  const { DEFAULT_LIMITS, Runner, jevProgressCheck, limitsForJob, validZone } = agentPackage;
  // The customer's zone (config.json "timeZone", an IANA name; time-and-ranking lane). Invalid or unset: UTC.
  const timeZone = validZone(config.timeZone);
  const { attach, createHelpDesk } = browserPackage;

  const riskRef = secretRef("risk_credential", tenantId, secretsDir, config.secretGenerations);
  const fixture = config.testFixture === true;
  const allowedOrigins = config.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  // any-site lane: loopback sites only in a fixture cell; the host policy (OpenClaw's SSRF classifier) on every
  // request the browser makes, and its pinned lookup before a pasted site becomes a job and before each page load.
  const fixtureSites = fixture && Array.isArray(config.fixtureSites) ? config.fixtureSites : [];
  const { isBlockedHostnameOrIp, resolvePinnedHostname } = await import("../../packages/agent/src/web/openclaw/ssrf.ts");
  const resolvesPublic = async (hostname) => { try { await resolvePinnedHostname(hostname); return true; } catch { return false; } };
  const catalog = cellCatalog(config, agentPackage);
  // cell-hardening (st-key-proxy): in the cell image the tenant's key is the key proxy's alone (another OS user); this
  // process sends the proxy's token and the proxy adds the key. Without a proxy (tests, the host tools) it is read here.
  // model-choice lane: the customer's own key (pasted in Settings, kept in this cell) wins over the tenant's at each call.
  // It is the customer's, so it goes to the provider itself, never to the proxy; the address and the key of a call are
  // read together (route), so a Remove in between never sends one to the other.
  const proxy = keyProxy;
  const ownModelKey = new OwnModelKey({ dataDir: stateRoot });
  const cellKey = proxy ? proxy.token : tenantModelKey(join(secretsDir, "model_credential"));
  const route = modelRoute(ownModelKey, cellKey, { baseUrl: config.modelBaseUrl, ...(proxy ? { via: proxy.model } : {}) });
  const { model, researchModel, lineModel, split, choices, pickedClient } = cellModels({ config, agentPackage, catalog, route });
  const web = cellWebTools(secretsDir, allowedOrigins, agentPackage);
  const site = cellSiteTools(secretsDir, config, agentPackage, undefined, stateRoot);
  // Connections lane: the agent's "Connect ..." card (the event log is bound below, once it is open).
  // google-connect: the connected calendar and files (accountRead), read from /data/account at each call.
  // Its changes: a card first; the cell makes one only on the customer's Approve (account-changes.mjs). The broker and the
  // event log are bound once they are open (below).
  let changesBroker = null;
  const account = cellAccount({ secretsDir, config, dataDir: stateRoot, timeZone: () => timeZone,
    changes: (connect) => new AccountChanges({ dataDir: stateRoot, connect, status: () => (changesBroker ? changesBroker.status() : Promise.resolve({ stopped: true })),
      authority: { release: (jobId, stepId, digest, reason) => customer.releaseAuthorityHold?.(jobId, stepId, digest, reason),
        check: (jobId, step) => { if (!changesBroker) throw new Error("not ready"); return changesBroker.checkAuthority(jobId, step); },
        live: (runId, jobId) => hostRef?.runRecords().some(r => r.runId === runId && r.jobId === jobId && r.status === "running") === true } }) });
  const siteCan = () => typeof config.publicOrigin === "string" ? checkPublicOrigin(config.publicOrigin, { fixture }) !== null : fixture;
  // mcp-client: the connected apps, read from /data/connectors at each call (the server keeps the connect attempts).
  const connectors = cellConnectors({ config, dataDir: stateRoot });
  const siteOffers = new SiteOffers({
    dataDir: stateRoot,
    canConnect: () => ({ woocommerce: siteCan(), wordpress: siteCan(), account: account.connect.canConnect }),
    connected: () => ({ woocommerce: site.hasStore(), wordpress: site.hasContent(), account: account.connect.connected() }),
    apps: () => connectors.offerable(),
  });
  // trust-small item 2: every part of a run gets the agent's broker through testLoginBroker, so a test login's job
  // never proposes an outward action.
  const testLoginJobs = new TestLoginJobs({ dataDir: stateRoot });
  const connected = await connectCellBroker({ socketPath, tenantId, secretsDir });
  const { customer } = connected;
  const agentBroker = testLoginBroker(connected.agentBroker, (jobId) => testLoginJobs.has(jobId));
  // mcp-client: an app call that is not a known read is an mcp.tool card; the cell makes it once on the customer's Approve.
  const connectorCalls = new ConnectorCalls({ dataDir: stateRoot, connectors, agentBroker, customer });
  const connectorAccess = connectors.access((p) => connectorCalls.propose(p));
  const apps = new agentPackage.ConnectorTools(connectorAccess);
  changesBroker = agentBroker;
  // access lane: where Tallis's browser was seen signed in, from every page a run reads.
  const siteSignIns = new SiteSignIns({ dataDir: stateRoot });
  // history lane (decision 27): where Tallis has been, and the sites the customer allowed.
  const siteAllows = new SiteAllows({ dataDir: stateRoot });
  // A site's history stays past 30 idle days while it is allowed or its sign-in is kept (review H3).
  const siteHistory = new SiteHistory({ dataDir: stateRoot, keep: (site) => {
    if (siteAllows.allowed(site)) return true;
    const e = siteSignIns.read()[site];
    return Boolean(e?.handbackAt && !(e.removedAt && e.removedAt >= e.handbackAt));
  } });

  // chat-context lane: the rolling summary and searchChat, in every real cell; a fixture cell only when its config asks.
  const chatContext = fixture ? config.chatContext === true : config.chatContext !== false;
  let eventSink = null;
  // docs-out lane: a pdf the agent saves is printed in the cell's browser (a context of its own, no network), on the
  // paper of the customer's country.
  // save-files F2: kind "page" saves the job's own tab (never another job's, never the research slot's: it has none).
  const savePage = async (jobId) => {
    const page = host.pageOfJob(jobId);
    if (!page) throw Object.assign(new Error("no page"), { line: "There is no page open to save." });
    return saveJobPagePdf({stateRoot,job:await host.agentBroker.job(jobId),page,options:{paper:paperFor(config.country ?? null)},print:browserPackage.savePagePdf});
  };
  const fileAccess = files ? cellFileAccess(files, (event) => eventSink?.(event), async (html) => { await session.ensure(); return printHtml({ browser: session.browser, html, country: config.country ?? null }); }, savePage) : null;
  // lane memory-trust: config.json pageFactDays (1 to 365, default 14): how long a fact read from a page steers the agent.
  const brainAccess = brain ? cellBrainAccess(brain, { pageFactDays: config.pageFactDays }) : null;
  const tableGlue = tables ? cellTables({ store: tables, send: (input) => (hostRef ? hostRef.sendChat(input) : Promise.reject(new Error("not ready"))),
    agentOf: (runId) => (hostRef ? hostRef.agentOfWork({ runId }) : {}), timeZone }) : null;

  // files-2 slice 3: downloads go into /data/downloads (the browser's user writes, the cell's group reads), unless a
  // test cell names another folder or none.
  const downloadsDir = config.downloadsDir === null ? null : typeof config.downloadsDir === "string" ? config.downloadsDir : (files ? DOWNLOADS_DIR : null);
  // agent-process: the agent's own process opens its tabs (each tab's gate lives where it is driven); this side keeps a
  // connection of its own and mirrors them (mirror-tabs.mjs). Its handlers are filled in below, before its hello.
  const agentHandlers = {};
  let channel = null;
  let mirrorTabs = null;
  if (agentProcess) {
    channel = await connectChannel({ socketPath: agentProcess.socketPath, handlers: agentHandlers, waitMs: agentProcess.waitMs ?? 30_000,
      onClose: () => { try { agentProcess.onLost?.(); } catch { /* the cell server ends anyway */ } },
      log: (line) => process.stderr.write(`${line}\n`) });
    mirrorTabs = new MirrorTabs({ channel, connection: mirrorConnection({ cdpPort: Number(config.cdpPort ?? 9222), downloadsDir }) });
  }
  const session = deferredBrowser(() => agentProcess ? mirrorTabs.home() : attach(Number(config.cdpPort ?? 9222), "127.0.0.1", downloadsDir ? { downloadsDir } : {}), { closeLate: !agentProcess });
  // proxy-fallback lane: a public site that refuses the cell is read once through a rented home address (the key in
  // /run/secrets/rented_credential; none in a fixture cell unless its config asks, for tests). Never a site the browser
  // signs in on or the customer gave by tap; never LinkedIn or the cell's own sites.
  const rentedAddress = fixture && config.rentedFixture !== true ? null : new RentedAddress({
    secretsDir, dataDir: stateRoot, signIns: siteSignIns, allows: siteAllows, allowLoopback: fixture,
    country: config.country ?? null, exitCountry: config.rentedExitCountry ?? null, browseExit: browseExitOf(config),
    ...(Number.isSafeInteger(config.rentedCapBytes) && config.rentedCapBytes > 0 ? { capBytes: config.rentedCapBytes } : {}),
  });
  const neverSites = allowedOrigins.map((origin) => siteKeyOf(origin)).filter(Boolean);
  // codex-gap (item 3): a public page that refused the plain read is read once in the cell's browser, in a context of its
  // own (never the site job's tab or profile), one read at a time.
  const publicReads = browserPackage.publicReader({ browser: async () => { await session.ensure(); return session.browser; }, isPublic: cellIsPublic({ isBlockedHostnameOrIp, resolvesPublic, fixtureSites }) });
  const help = createHelpDesk();
  let stepSink = null;
  let hostRef = null;
  // drive-it lane (slice 3): the contact cards. A card's link is a profile link the chat acts on (chatTargets' rule);
  // Use sends the customer's edited draft through the chat's own path. The event log is bound below, once it is open.
  const contactCards = new ContactCards({
    // Who a page or a card is: the strict identity rule (refusals review R5 widened only the customer's typed links).
    profileUrl: (raw) => profileIdentityUrl(raw, allowedOrigins),
    targetsOf: (text) => chatTargets(text, allowedOrigins, { fixtureSites }).targets,
    send: (input) => (hostRef ? hostRef.sendChat(input) : Promise.reject(new Error("not ready"))),
    agentOf: (runId) => (hostRef ? hostRef.agentOfWork({ runId }) : {}),
    ownWords: (runId) => (hostRef ? hostRef.ownWordsOf(runId) : null),
    // outcome-signals lane: a card's draft sent as written or changed, counted for the job whose run wrote it.
    onOutcome: (signal, runId) => { const jobId = hostRef?.eventLog.after(0).find((e) => e.type === "run_started" && e.runId === runId)?.jobId; if (jobId) outcomes.record(signal, jobId); },
  });
  const outcomes = new OutcomeSignals({ dataDir: stateRoot });
  // lane phone-calls: the call adapter (a fixture cell's scripted business only, until a platform is picked) and the
  // cell's call desk, bound to the event log below once it is open.
  const phoneAdapter = await cellPhoneAdapter({ config, fixture, stateRoot });
  let phoneCalls = null;
  const customerLanguage = new LanguageStore();
  // agent-process: what a run reaches of the cell (agent-runner.mjs). The agent's own process gets the same names over
  // the channel (agent-services.mjs); here they are the cell's own objects.
  const services = {
    phone: phoneAdapter ? {
      // The card names the customer: the cell's name for them when its config has one, else the name they gave the run.
      customer: () => ({ ...(typeof config.customerName === "string" && config.customerName.trim() ? { name: config.customerName.trim().slice(0, 80) } : {}), timeZone: timeZone ?? "UTC" }),
      card: (pending) => (phoneCalls ? phoneCalls.card(pending) : Promise.reject(new Error("not ready"))),
      // The country calling codes this cell may call: config.phoneCallingCodes, else the launch scope (Spain, lane
      // phone-calls: research rule 9; UAE and US mobiles are out).
      callingCodes: () => (Array.isArray(config.phoneCallingCodes) ? config.phoneCallingCodes.filter((c) => typeof c === "string" && /^[1-9][0-9]{0,2}$/.test(c)) : ["34"]),
    } : null,
    language: () => customerLanguage.get().lang,
    onStep: (runId, tool, args) => stepSink?.(runId, tool, args),
    moveToBrowser: (request) => (hostRef ? hostRef.moveToBrowser(request) : Promise.resolve(false)),
    contacts: contactCards.sink(),
    onPage: (page) => { siteSignIns.note(page); siteHistory.note(page.site, "worked"); },
    onWebRead: (url) => siteHistory.note(siteKeyOf(url), "research"),
    ask: (question) => (hostRef ? hostRef.postQuestion(question) : false),
    privateAsk: (question) => (hostRef ? hostRef.postPrivateAsk(question) : false),
    handToApp: { post: (card) => (hostRef ? hostRef.postHandToApp(card) : false), join: (o) => (hostRef ? hostRef.joinHandToApp(o) : false) },
    reviewOnly: { post: (card) => (hostRef ? hostRef.postReviewOnly(card) : false) },
    site: site ?? null,
    account: account.tools ?? null,
    connectors: connectorAccess,
    siteOffer: siteOffers,
    routinesForJob: (jobId) => hostRef ? hostRef.routinesForJob(jobId) : null,
    customerProfile: customerProfile ?? null,
    agentInstructions: (jobId) => (hostRef ? hostRef.instructionsFor(jobId) : null),
    pickedModelFor: (jobId) => (hostRef ? hostRef.pickedModelFor(jobId) : null),
    customerMemory: customerMemory ?? null,
    preferences: rememberPreference ? { remember: rememberPreference } : null,
    freshChat: (runId, request) => (hostRef ? hostRef.startFresh(runId, request) : null),
    files: fileAccess,
    brain: brainAccess ? brainAccess.access : null,
    oldChats: oldChats ? { search: (query) => oldChats.agentSearch(query), read: (refs) => oldChats.agentRead(refs) } : null,
    tables: tableGlue ? tableGlue.access : null,
    relationships: tableGlue ? tableGlue.relationships : null,
    // lane chats (7m): the run's chat and the agent's other visible chats, each turn named with its chat.
    chatTurns: chatContext ? (scope) => scopedTurns(eventLog.after(0), scope, hostRef?.chats ?? null) : null,
    help: help.agent,
  };
  if (agentProcess) {
    Object.assign(agentHandlers, serviceHandlers(services, agentCellCalls({ files, rentedAddress, rentedBypass: fixture ? config.rentedBypass : undefined,
      ownModelKey, testLoginJobs, mirrorTabs, tabForJob: (jobId) => (hostRef ? hostRef.tabForJob(jobId) : Promise.reject(new Error("not ready"))) })));
    await channel.call("agent.hello", serviceHello(agentHandlers));
  }
  const runner = agentProcess ? new RemoteRunner(channel) : new Runner(cellRunnerDeps({ stateRoot, configTimeZone: config.timeZone, services, local: {
    broker: agentBroker,
    model,
    researchModel,
    split,
    web,
    ...(web ? { publicRead: cellPublicRead({ reader: publicReads, rentedAddress, bypass: fixture ? config.rentedBypass : undefined }),
      // agent-sees lane: lookAtPage's picture, by the public read's rules (never through the rented address).
      lookPage: ({ url, part, refuseHost, refuseUrl }) => publicReads.look({ url, part, ...(typeof refuseHost === "function" ? { refuseHost } : {}), ...(typeof refuseUrl === "function" ? { refuseUrl } : {}) }) } : {}),
    apps,
    pickedClient,
    catalog,
    progressCheck: fixture ? null : proxy
      ? jevProgressCheck({ credential: { ...riskRef, path: proxy.tokenPath }, endpoint: `${proxy.risk}/decisions` })
      : jevProgressCheck({ credential: riskRef }),
    openTools: cellOpenTools({ browserPackage, stateRoot, allowedOrigins, isBlockedHostnameOrIp, resolvesPublic, resolvePinnedHostname,
      uploads: files ? { check: (fileId, sha256) => files.sameFile(fileId, sha256), read: (fileId, sha256) => files.bytesFor(fileId, sha256) } : null,
      rentedAddress, browser: () => session.browser, fixture, rentedBypass: config.rentedBypass, neverSites,
      tabForJob: (jobId) => (hostRef ? hostRef.tabForJob(jobId) : session),
      sendLock: { withSiteSend: (site, run) => (hostRef ? hostRef.withSiteSend(site, run) : run()) } }),
  } }));
  const eventLog = new (await import("./event-log.mjs")).ChatEventLog({
    path: join(stateRoot, "conversations", "events.jsonl"),
  });
  const host = new CellAgentHost({
    tenantId,
    stateRoot,
    eventLog,
    runner,
    customer,
    agentBroker,
    testLoginJobs,
    allowedOrigins,
    fixtureSites,
    resolvesPublic,
    httpsAvailable: httpsProbe({ resolvePinnedHostname }),
    limits: { ...DEFAULT_LIMITS },
    limitsFor: (job) => limitsForJob(job, DEFAULT_LIMITS),
    // With the web tools, a job with no targets runs without the site browser, next to a browser run.
    researchSlot: web !== null,
    // run-queue lane: how many research runs at once (config.json "researchRuns", 1 to 4; else 3).
    researchRuns: researchRunsOf(config.researchRuns),
    // agent-browsers part 2: separate sign-ins per agent, on per tenant by the release-rings flag (profiles-addon: or by
    // the plan, host.profilesAllowed()).
    agentProfiles: flagOn(config, "agent-profiles"),
    // shopping lane slice 2: the customer's confirmed orders (/data/orders), shown on the next buy card on the same site.
    orders: ordersStoreWithPrune(ordersPath(stateRoot)),
    ...(chatContext ? { summaries: cellChatSummaries({ stateRoot, eventLog, model: researchModel ?? model, catalog, priceUsd: agentPackage.priceUsd, ...(timeZone ? { timeZone } : {}) }) } : {}),
    ...(brainAccess ? { brainChanges: brainAccess } : {}),
    ...(tableGlue ? { tables: tableGlue, relationships:tableGlue.relationships } : {}),
    ...(timeZone ? { timeZone } : {}),
    ...(memory ? { learn: cellLearnPass({ stateRoot, memory, model: researchModel ?? model, catalog, priceUsd: agentPackage.priceUsd,
      language: () => agentPackage.languageLine(customerLanguage.get().lang) }) } : {}),
    mission: cellMissionWriter({ stateRoot, model: lineModel, catalog, priceUsd: agentPackage.priceUsd }),
    starters: cellStarterWriter({ stateRoot, model: lineModel, catalog, priceUsd: agentPackage.priceUsd }),
    titles: cellTaskTitles({ stateRoot, model: lineModel, catalog, priceUsd: agentPackage.priceUsd }),
  });
  hostRef = host;
  host.outcomes = outcomes;
  // model-choice lane: the offered models, the customer's own key, and the check a pasted key passes before it is kept.
  host.modelChoiceList = choices;
  host.ownModelKey = ownModelKey;
  host.modelKeyZdr = zdrForced(config);
  // ui-simplify U6: the key field only on a computer the integrator marked advanced (config.json advanced: true).
  host.modelKeyOffered = config.advanced === true;
  host.checkModelKey = (key) => checkModelKey(key, { baseUrl: config.modelBaseUrl });
  phoneCalls = new PhoneCalls({ stateRoot, agentBroker, customer, eventLog, adapter: phoneAdapter, approvalEvent, log: (line) => console.error(line), lang: () => customerLanguage.get().lang });
  host.phoneCalls = phoneCalls;
  host.session = session;
  host.rentedAddress = rentedAddress;
  // lane voice (7u): a held voice note into text through the gateway with the cell's key, always on zero-data-retention
  // providers (Codex review F4: "deny" alone lets a provider keep the audio; decision 53).
  host.transcribeVoice = (audio) => agentPackage.transcribe({ baseUrl: config.modelBaseUrl, route, audio, dataPolicy: "zdr", requirePolicy: !fixture,
    ...(typeof config.voiceModelId === "string" && config.voiceModelId ? { modelId: config.voiceModelId } : {}) });
  host.customerUseHook = agentProcess ? (on, page = session.page) => mirrorTabs.customerUse(page, on)
    : (on, page = session.page) => browserPackage.setCustomerUse?.(page, on);
  // save-files F2: the paper of a Save as PDF follows the customer's country (A4, or Letter where it is used).
  host.country = config.country ?? null;
  // browser-jobs: one more job's tab in the same browser and profile (the customer's sign-ins).
  host.openJobTab = agentProcess ? () => mirrorTabs.openJobTab() : () => browserPackage.jobTab(session);
  // agent-browsers part 2: an agent's own sign-ins: its own context of the same browser, kept in /data/agent-profiles
  // (written after its runs and every few minutes; saved sign-ins of agents no longer stored are removed at start).
  // profiles-addon: made in every cell (nothing opens until an allowed agent's tab), since the plan can turn it on later.
  {
    host.profileTabs = agentProcess ? mirrorTabs.profiles() : browserPackage.agentProfiles(session, { dir: profilesDir(stateRoot) });
    host.pruneProfiles();
    const saving = setInterval(() => { void host.saveProfiles(); host.pruneProfiles(); }, PROFILE_SAVE_MS);
    saving.unref?.();
  }
  // drawer-2: titles for older tasks, a few every few minutes (the first tick a minute after start).
  {
    const titling = () => { try { host.titleBackfill(); } catch { /* a title, never the cell */ } };
    setTimeout(titling, 60_000).unref?.();
    setInterval(titling, BACKFILL_EVERY_MS).unref?.();
  }
  // point-at-page: the element of the agent's own read under the customer's point (read only; nothing is clicked). The
  // frame must be the window's size (native-pane shows the page 1 to 1), else the point would land elsewhere. A signed-in
  // site is read with its own profile, any other with the generic one (as the run's tools would read it).
  // point-at-page (review f2, f3): the agent tab's navigations, counted (a new page object counts as one too), so a point
  // names one visit of one page, and the time of the last one.
  let navigations = 0;
  let lastNavigationAt = 0;
  let watched = null;
  const watchPage = () => {
    const page = host.frontPage();
    if (!page || page === watched) return;
    watched = page;
    navigations += 1;
    lastNavigationAt = Date.now();
    page.on("framenavigated", (frame) => { if (page === watched && frame === page.mainFrame()) { navigations += 1; lastNavigationAt = Date.now(); } });
  };
  host.pageGeneration = () => { watchPage(); return navigations; };
  host.lastNavigationAt = () => { watchPage(); return lastNavigationAt; };
  watchPage();
  host.pointAt = async ({ x, y, width, height }) => {
    const page = host.frontPage();
    const size = await page.evaluate(() => [window.innerWidth, window.innerHeight]).catch(() => null);
    if (!Array.isArray(size) || Math.abs(size[0] - width) > 2 || Math.abs(size[1] - height) > 2) return { code: "page_changed" };
    let at;
    try { at = new URL(page.url()); } catch { return { code: "nothing_here" }; }
    if (at.protocol !== "https:" && at.protocol !== "http:") return { code: "nothing_here" };
    const signedIn = allowedOrigins.some((origin) => { try { return new URL(origin).origin === at.origin; } catch { return false; } });
    const site = signedIn ? browserPackage.linkedin : browserPackage.genericSite({ origin: at.origin, domain: at.hostname });
    const element = await browserPackage.pointAt(page, { x, y }, site);
    if (!element) return { code: "nothing_here" };
    if (page.url() !== element.url) return { code: "page_changed" };
    return { element };
  };
  // show-me-once: a CDP session of the cell's own on the agent's tab, for the recording (show-me.mjs), and that tab's page.
  host.showOpen = () => session.context.newCDPSession(session.page);
  host.showPageUrl = () => session.page.url();
  // Lane routine-triggers: a page routine's look is the plain read webFetch makes (SSRF-checked at every hop, never the
  // customer's own sites or a sign-in host, Readability's main text), outside any run; a fixture cell reads its fixture
  // sites directly. Its text reaches a job only inside the untrusted envelope.
  const { executeWebFetch, siteHostPatterns } = await import("../../packages/agent/src/web/openclaw/web-fetch.ts");
  const { wrapExternalContent } = await import("../../packages/agent/src/web/openclaw/external-content.ts");
  const lookHosts = siteHostPatterns(allowedOrigins);
  host.routineLook = async (url) => {
    try {
      if (fixtureSites.includes(new URL(url).origin)) {
        const answer = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
        if (!answer.ok) return { ok: false, line: `the page answered ${answer.status}` };
        const html = (await answer.text()).slice(0, 750_000);
        return { ok: true, text: html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<\/(p|div|li|h[1-6]|tr|br)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ") };
      }
      const page = await executeWebFetch({ url, extractMode: "text", maxChars: 20_000 }, { siteHosts: lookHosts, timeoutMs: 20_000 });
      return { ok: true, text: page.text };
    } catch (error) {
      return { ok: false, line: error?.name === "WebFetchRefusal" || typeof error?.code === "string" ? String(error.message) : "the page did not answer" };
    }
  };
  host.routineWrap = (content, { source, taskName }) => wrapExternalContent(content, { source, taskName, includeWarning: true });
  // Lane recheck: one look again (the Rechecker calls it holding the browser slot). The tab the click ran in is closed and
  // the look runs in a fresh one, read only (the gate's recheck mode), so no code of the click's page is left to act.
  host.recheckLook = agentProcess ? (plan) => channel.call("recheck.look", plan) : async (plan) => {
    await prepareRecheck(session);
    return browserPackage.lookAgain({ page: session.page, plan, broker: agentBroker, stateRoot, allowedOrigins, ownsContext: true,
      blockedHost: isBlockedHostnameOrIp, resolvesPublic });
  };
  // pane-direct: the agent's own tab (the pane never closes it). Read once per tab over the tab's own CDP session (the
  // session opens a new tab when its tab went away).
  let agentTarget = null;
  // browser-jobs: the tab in front; each job tab's id is read once (jobTargets lists them all for the pane).
  const targetIds = new WeakMap();
  const targetIdOf = async (page) => {
    if (targetIds.has(page)) return targetIds.get(page);
    // agent-browsers part 2: through the page's own context (an agent's own profile is another context).
    const cdp = await page.context().newCDPSession(page);
    let id = null;
    try { id = (await cdp.send("Target.getTargetInfo")).targetInfo?.targetId ?? null; } finally { await cdp.detach().catch(() => {}); }
    targetIds.set(page, id);
    return id;
  };
  // pane-cold (BUGS MG3): a tab in front that went with a restarted browser is reopened first, so it is known.
  // native-browse (BUGS MG5): and a tab whose target is closed behind a connection that still says it is there is renewed.
  host.agentTargetId = () => frontTargetId({
    reopenGone: () => host.reopenGoneTab(),
    renew: () => host.reopenGoneTab({ closed: true, waitMs: 20_000 }),
    frontPage: () => host.frontPage(),
    idOf: async (page) => {
      if (agentTarget?.page === page) return agentTarget.id;
      const id = await targetIdOf(page);
      agentTarget = { page, id };
      return id;
    },
  });
  // browser-jobs: every job tab: { id, jobId, front, driven } (the pane says whose each tab is; none is closed there).
  // agent-browsers: and whose agent each is ({ agentId }), each agent's own tab too.
  host.jobTargets = async () => (await Promise.all(host.jobTabs().map(async ({ page, jobId, agentId, label, front, driven }) => {
    const id = await targetIdOf(page).catch(() => null);
    return id ? [{ id, jobId, agentId, ...(jobId ? { chatId: host.agentIndex.jobChat(jobId) } : {}), label, front, driven }] : [];
  }))).flat();
  // browser-jobs: the customer brought a tab to the front in the pane (by its target id).
  host.frontToTarget = async (id) => {
    for (const { page } of host.jobTabs()) if ((await targetIdOf(page).catch(() => null)) === id) return host.frontTo(page);
    return false;
  };
  host.eventLog = eventLog;
  host.siteSignIns = siteSignIns;
  // agent-honest item 2: a sign-in the customer makes in the live screen outside a run shows in Access at once.
  const signInWatch = new SignInWatch({ signIns: siteSignIns, active: () => host.customerHoldsPane() === true && !host.browserDriven() });
  signInWatch.context(session.context);
  session.onReconnect(() => signInWatch.context(session.context));
  host.siteHistory = siteHistory;
  host.siteAllows = siteAllows;
  // Once: every site already in use counts as allowed, so nothing the customer uses starts asking (decision 27).
  if (!existsSync(siteAllows.path)) { try { allowSitesInUse({ signIns: siteSignIns, allows: siteAllows, events: eventLog.after(0) }); } catch { /* asks later */ } }
  siteOffers.eventLog = eventLog;
  contactCards.eventLog = eventLog;
  host.contacts = contactCards;
  if (account.changes) { account.changes.eventLog = eventLog; account.changes.agentOf = (runId) => host.agentOfWork({ runId }); }
  host.accountChanges = account.changes;
  connectorCalls.eventLog = eventLog;
  connectorCalls.agentOf = (runId) => host.agentOfWork({ runId });
  host.connectorCalls = connectorCalls;
  tableGlue?.bind(eventLog);
  eventSink = (event) => eventLog.append(event);
  // files-2 slice 3: each finished download of a run the customer started goes into the customer's files. save-files
  // F1: so does the person's own, started on the live screen while they hold it and no run drives the browser.
  const watchDownloads = () => new DownloadWatcher({ context: session.context, page: session.page, dir: downloadsDir, files, run: () => host.browserRun(),
    you: () => host.customerHoldsPane() === true && !host.browserDriven(), append: (event) => eventLog.append(event) });
  if (files && downloadsDir && session.context) host.downloads = watchDownloads();
  // ops-hardening (reconnect): a new page (or a new connection) has a new tab id and needs its own download watch.
  session.onReconnect(() => {
    agentTarget = null;
    if (files && downloadsDir) { host.downloads?.close(); host.downloads = watchDownloads(); }
  });
  // One short note per step, for the chat's live status line (it folds into "Worked for ..."). [founder test]
  // Which services the customer uses, as counts only (service-usage.mjs). [services lane]
  const serviceUsage = new (await import("./service-usage.mjs")).ServiceUsage({ dataDir: stateRoot, allowedOrigins });
  stepSink = (runId, tool, args) => {
    serviceUsage.step(runId, tool, args, host.currentSiteOrigins());
    eventLog.append({ type: "agent_message", runId, text: stepText(tool, args, host.tables?.store) });
  };
  host.agentChannel = channel;
  await host.initialize();
  // Best effort only: CDP cannot prevent chat from opening. Health/run recovery retries if it is still unavailable.
  void session.ensure().catch(() => {});
  return host;
}

// Plain words for one agent step. A URL shows only its host and path, never its query. [founder test]
// Shared wording for any action-gathering tool. No site or customer names.
export function gatheringText(kind = "") {
  const action = String(kind).toLowerCase();
  if (/connect|invit/.test(action)) return "Lining up invites for your approval";
  if (/message|mail/.test(action)) return "Lining up messages for your approval";
  if (/book|reserv/.test(action)) return "Lining up bookings for your approval";
  if (/cart|item|purchase/.test(action)) return "Lining up items for your approval";
  return "Lining up actions for your approval";
}

export function stepText(tool, args = {}, tableStore = null) {
  switch (tool) {
    case "navigate": {
      try {
        const u = new URL(String(args.url));
        const path = u.pathname.replace(/\/+$/, "");
        return `Opening ${u.host.replace(/^www\./, "")}${path}`;
      } catch {
        return "Opening a page";
      }
    }
    case "snapshot": return "Reading the page";
    case "click": return "Clicking on the page";
    case "type": return "Typing";
    case "scroll": return "Scrolling";
    case "outwardAction": return "Getting ready to send";
    // agent-honest item 1: said before the browser decides; a page that is not a sign-in asks nobody, so this never says it asked.
    case "requestHelp": return "Checking if this page needs you";
    case "needBrowser": return "Getting your browser";
    case "widenToWeb": return "Looking at other sources";   // chat-small: a site job widens to the web
    // first-run item 4: the model's own search words show what it understood, in one short line.
    case "webSearch": { const words = shortLine(args.query, 80); return words ? `Searching the web: "${words}"` : "Searching the web"; }
    case "siteRead": return "Reading your site";
    case "offerConnection": return "Asking you to connect your site";
    case "listFiles": return "Looking at your files";
    case "readFile": return "Reading your file";
    case "searchChat": return "Looking back in this chat";
    case "searchBrain": return "Looking in what I learned before";
    case "searchOldChats": return "Looking in your old chats";
    case "remember": return "Saving what I learned";
    case "saveFile": return "Saving a file for you";
    case "editFile": return "Fixing your file";
    // fix-r2-agent (QA R2-4): one short line for every tool; only a business's name (from its own page) is shown.
    case "readList": return "Reading the list";
    case "askCustomer": return "Asking you a question";
    case "proposeContact": return gatheringText(args.kind ?? "message");
    case "showPlan": return "Showing you the plan";
    case "noteForReport": return "Noting this for the report";
    case "proposeTable": return "Suggesting a new table";
    case "listTables": return "Looking at your tables";
    case "readTable": {
      // Built-ins exist before the customer supplies anything. Resolve metadata by name or id;
      // never infer ownership from the model's words or read rows just to label a step.
      let table;
      try { table = tableStore?.get(args.table); } catch { /* missing or unavailable: neutral */ }
      if (table?.builtIn === "contacts") return "Checking your contacts";
      return table && !table.builtIn ? "Reading your table" : "Checking saved information";
    }
    case "addRows": return "Adding to your table";
    case "updateRows": return "Updating your table";
    case "rememberPreference": return "Saving your preference";
    case "startFresh": return "Starting a new task";
    case "customerPause": return "Paused while you use the browser";
    case "callBusiness": { const name = shortLine(args.businessName, 60); return name ? `Getting a call to ${name} ready` : "Getting a call ready"; }
    case "accountRead": return "Reading your account";
    case "accountChange": return "Getting a change to your account ready";
    case "sendMail": return "Getting an email ready";
    case "handToApp": return "Writing a message for you to send";
    case "appTools": return "Looking at your connected app";
    case "appCall": return "Using your connected app";
    // shop-cart lane: the store's own basket, through its shopping protocol.
    case "shopCart": return "Filling your basket at the store";
    case "webFetch": {
      try {
        const u = new URL(String(args.url));
        return `Reading ${shortLine(`${u.host.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`, 80)}`;
      } catch {
        return "Reading a web page";
      }
    }
    default: return "Working";
  }
}
// One line of plain text, at most `max` characters (an ellipsis when cut); no control, format or bidi characters.
function shortLine(value, max) {
  if (typeof value !== "string") return "";
  const line = value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => (c === "\n" || c === "\t" || c === "\r" ? " " : "")).replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

// files lane: the agent's view of the customer's file store (packages/agent/src/files FileAccess). Ids, names, types
// and sizes; text only through readText. A made file is stored first, then announced (file_made) from the store's
// own record, so the chat never shows a file that does not exist.
// docs-out lane: `print(html)` makes a pdf's bytes (print.mjs printHtml), one print at a time; a print that fails is
// rejected with `printLine` (one line for the customer) and nothing is stored.
// save-files F2: `savePage(jobId)` saves the job's own tab as a PDF (packages/browser savePagePdf: the document alone, the
// site's own PDF first) and answers { pdf, url }, or rejects with `line`; kind "page" uses it. The file is one Tallis
// kept from the web: source downloaded, with the page's site, announced as file_added under the run.
export function cellFileAccess(files, append, print = null, savePage = null) {
  let printing = Promise.resolve();
  const printed = (html) => {
    const turn = printing.then(() => (print ? print(html) : Promise.reject(new Error("no printer"))));
    printing = turn.catch(() => {});
    return turn.then((out) => out.pdf, (error) => { throw Object.assign(new Error("print failed"), { printLine: typeof error?.line === "string" ? error.line : "The PDF could not be made." }); });
  };
  const entry = (file) => ({ fileId: file.fileId, name: file.name, contentType: file.contentType, kind: kindOf(file.contentType), bytes: file.bytes, source: file.source, createdAt: file.createdAt,
    ...(file.text ? { text: file.text } : {}), ...(file.textReason ? { textReason: file.textReason } : {}) });
  return {
    list: (query) => files.list({ q: query }).map(entry),
    get: (fileId) => { const file = files.get(fileId); return file ? entry(file) : null; },
    readText: (fileId, offset, max) => files.readText(fileId, { offset, max }),
    // files-2 slice 2: an image as a data URL, by its sniffed type and size only (the agent shows it to a model that
    // takes images). Never read for any other kind.
    readImage: (fileId) => files.readImage(fileId),
    save: async ({ name, kind, text, runId, jobId }) => {
      if (kind === "page") {
        const turn = printing.then(() => (savePage ? savePage(jobId) : Promise.reject(Object.assign(new Error("no page"), { line: "There is no page open to save." }))));
        printing = turn.catch(() => {});
        const saved = await turn.catch((error) => { throw Object.assign(new Error("print failed"), { printLine: typeof error?.line === "string" ? error.line : "The PDF could not be made." }); });
        const origin = siteOfUrl(saved.url);
        const file = await files.add({ source: "downloaded", name: String(name).replace(/\.page$/i, ".pdf"), body: saved.pdf, runId, jobId, ...(origin ? { origin } : {}) });
        append({ type: "file_added", file: fileRef(file), source: "downloaded", ...(origin ? { origin } : {}), runId });
        return entry(file);
      }
      const body = kind === "pdf" ? await printed(text) : Buffer.from(text, "utf8");
      const file = await files.add({ source: "made", name, body, runId, jobId });
      append({ type: "file_made", runId, jobId, file: fileRef(file) });
      return entry(file);
    },
    // files-edit lane: a fixed copy of an xlsx or pptx (files.mjs editCopy), announced like a save. A refusal rejects
    // with the edit child's `problems` and stores nothing.
    edit: async ({ fileId, edits, name, runId, jobId }) => {
      const { file, counts } = await files.editCopy(fileId, edits, { name, runId, jobId });
      append({ type: "file_made", runId, jobId, file: fileRef(file) });
      return { file: entry(file), counts };
    },
  };
}
