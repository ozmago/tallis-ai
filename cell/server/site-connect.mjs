// Connect your shop (wp-skills slice 2): the customer connects their own WooCommerce shop, and optionally
// its WordPress content, from the chat, in one tap each. Read only: every key is checked to read, to belong
// to the site typed, and (the shop key) to be unable to write, before it is kept.
//
// The flow, as the customer sees it:
//   1. The chat's Connections tab, the WooCommerce card: they type the site's address and tap Connect.
//      POST /site/connect (customer route): the cell checks the address (https, public, a WordPress site
//      with WooCommerce's REST routes whose home is that address) and answers a one-time /site/go/<id> on
//      the cell's public origin (config.publicOrigin; only a fixture cell takes the chat's own origin).
//   2. The chat opens /site/go/<id> (public, single use): the cell sets a short-lived HttpOnly cookie that
//      binds this browser to the attempt and sends it to the shop's /wc-auth/v1/authorize (scope read).
//   3. On their shop they sign in if asked and tap Approve. WooCommerce POSTs the new key to
//      POST /site/callback/<state> (public; the state is a one-time 256-bit token tied to the customer's
//      session, at most 10 minutes and never past the session's own end). The cell checks the key (it
//      reads, it is this shop's, it cannot write) before it answers: any refusal answers 403, and
//      WooCommerce then deletes the key itself. A kept key goes to /data/site/store_credential (mode 600,
//      fsynced), never to the chat or the model.
//   4. WooCommerce sends the browser back to the chat (/?shop=return); the panel shows "Connected, read only".
//   5. Optional, "Let Tallis read drafts and comments": POST /site/connect-content, the same hop, the site's
//      own authorize-application.php. WordPress sends the browser to GET /site/app-password/<state> with the
//      password in the query (WordPress's protocol): the cell checks the cookie, then the password (it reads,
//      its user reads drafts and comments and manages nothing else), stores it in /data/site/site_credential
//      and answers a 303 to a clean URL (no-store, no-referrer, no body). The cell logs no URL; the VM's
//      Caddy site has no access log (hosts/common/vm/tallis-vm.sh). A proxy that logs query strings would
//      see the password (review WP2-012): keep /site/app-password/ out of any access log.
//   Fallback: POST /site/manual takes a key (and a password) made by hand, with the same checks.
//   Disconnect: POST /site/disconnect deletes the keys, turns off a key the host mounted (slice 1) for this
//   cell, and answers how to revoke them on the site.
//
// Connections lane (decision 21): the chat's Connections tab shows one card per platform, WooCommerce (the store
// key) and WordPress (the content password). WordPress connects on its own, for a site with no shop; each card
// disconnects on its own. GET /site/connections is the tab's view: each card's status comes from the cell's own
// checks (the connect check, then each read the site tool makes, recorded in /data/site/checks.json) and from the
// broker's site stops, never from the chat. SiteOffers keeps the agent's "Connect ..." cards and "Not now".
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  checkAppPassword, checkStoreKey, ConnectRefusal, credentialFingerprint, discoverSite, normalizeShopAddress, sitePath,
  parseSiteCredential, parseStoreCredential, APP_PASSWORD_PATTERN, KEY_PATTERN, SECRET_PATTERN, WP_LOGIN_PATTERN,
} from "../../packages/agent/src/site-connect/index.ts";
import { html, i18nOf, languageOf, localizeBody } from "./i18n.mjs";

const hostOfAddress = (address) => { try { return new URL(address).host; } catch { return String(address); } };

export const FLOW_COOKIE = "tallis_site_flow";
const TTL_MS = 10 * 60_000;
const APP_NAME = "Tallis";
const sha = (text) => createHash("sha256").update(String(text)).digest("hex");
const token = (bytes) => randomBytes(bytes).toString("base64url");
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

// What to tell the customer to revoke on their site after a disconnect (or a refused password).
export const REVOKE_STORE = "In WordPress: WooCommerce > Settings > Advanced > REST API, then Revoke next to the Tallis key.";
export const REVOKE_CONTENT = "In WordPress: Users > Profile > Application Passwords, then Revoke next to Tallis.";

export class SiteConnectError extends Error {
  constructor(status, message, code = null) { super(message); this.status = status; this.code = code; }
}

// The cell's public origin: https, no path (http only on a loopback address in a fixture cell).
export function checkPublicOrigin(value, { fixture = false } = {}) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const loopbackHttp = fixture && url.protocol === "http:" && LOOPBACK.includes(url.hostname);
  if (url.origin !== value || !(url.protocol === "https:" || loopbackHttp)) return null;
  return url.origin;
}

// One file, whole or not at all: a private temp file, fsynced, renamed over the old one, the folder fsynced.
export function writePrivate(path, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${token(6)}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
  const dir = openSync(dirname(path), "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}
export const readJsonFile = (path, fallback) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; } };

// ------------------------------------------------------------------ connections lane
// The platforms, each with the credential part it stands for: WooCommerce is the store key, WordPress the
// content password. A shop on another platform (Shopify, ...) has no card until Tallis can connect it.
export const SERVICES = ["wordpress", "woocommerce"];
// The connect cards the agent may offer (google-connect: "account", the calendar and files; account-connect.mjs).
export const OFFER_SERVICES = [...SERVICES, "account"];
const PART = { woocommerce: "store", wordpress: "content" };
const NAME = { woocommerce: "WooCommerce", wordpress: "WordPress" };
// What a read's refusal says about the connection (site/tools.ts codes): the site refused the credential, or the
// site could not be checked. Any other answer (a filter the site refused, an id not found) means it works.
const RECONNECT_CODES = new Set(["key_refused", "content_refused"]);
const UNCHECKED_CODES = new Set(["network", "timeout", "site_busy", "not_json", "site_error", "no_store_api", "no_site_api", "site_redirected", "blocked_address", "unreachable"]);

// The latest check of each part, by the site tool's reads and by Retry: { store: { at, fp, code? }, content: ... }.
// Written by the cell only (never the model's words); a code is one of the tool's refusal codes; fp names the
// credential checked (credentialFingerprint), and a check of another credential never counts (review f3).
export function recordSiteCheck(dataDir, part, code = null, now = Date.now(), fingerprint = null) {
  if ((part !== "store" && part !== "content") || typeof fingerprint !== "string" || !fingerprint) return;
  const path = join(dataDir, "site", "checks.json");
  const checks = readJsonFile(path, {});
  checks[part] = { at: new Date(now).toISOString(), fp: fingerprint, ...(code ? { code: String(code).slice(0, 40) } : {}) };
  try { writePrivate(path, `${JSON.stringify(checks)}\n`); } catch { /* a check not recorded is not a failed read */ }
}

// The agent's offers to connect a platform (a "Connect WordPress" card in the chat, lane step 4) and the
// customer's "Not now". One offer per job and platform; "Not now" stops every later offer of that platform (the
// customer can still connect it from the Connections tab). Only a platform this cell can connect and that is not
// connected is offered. Kept in /data/site/offers.json; the chat learns of both through the event log.
// mcp-client lane: an app on the curated list is offered as "app:<id>"; `apps` names those offerable now (connectable and
// not connected), with the app's name for the card.
const APP_SERVICE = /^app:[a-z0-9][a-z0-9-]{0,47}$/;
export class SiteOffers {
  constructor({ dataDir = "/data", eventLog = null, canConnect = () => false, connected = () => ({}), apps = () => [], now = () => Date.now() } = {}) {
    this.path = join(dataDir, "site", "offers.json");
    this.eventLog = eventLog;
    this.canConnect = canConnect;
    this.connected = connected;
    this.apps = apps;
    this.now = now;
  }
  appsNow() { try { return (this.apps() ?? []).filter((a) => APP_SERVICE.test(a?.service)); } catch { return []; } }
  describe(service) { const a = this.appsNow().find((x) => x.service === service); return a ? { name: a.name, about: a.about ?? "" } : null; }
  read() {
    const o = readJsonFile(this.path, {});
    return { dismissed: o && typeof o.dismissed === "object" && o.dismissed ? o.dismissed : {}, offered: Array.isArray(o?.offered) ? o.offered : [] };
  }
  write(o) { writePrivate(this.path, `${JSON.stringify(o)}\n`); }
  dismissed() { const d = this.read().dismissed; return Object.keys(d).filter((s) => (OFFER_SERVICES.includes(s) || APP_SERVICE.test(s)) && typeof d[s] === "string"); }
  // The platforms the agent may offer now. canConnect answers true (both site platforms) or, per platform, a map
  // (google-connect: the account connects on its own, with its own app).
  services() {
    let can = false; let on = {};
    try { can = this.canConnect(); on = this.connected() ?? {}; } catch { return []; }
    const canFor = (s) => (can !== null && typeof can === "object" ? can[s] === true : can === true && SERVICES.includes(s));
    const dismissed = this.dismissed();
    return [...OFFER_SERVICES.filter((s) => canFor(s) && on[s] !== true), ...this.appsNow().map((a) => a.service)].filter((s) => !dismissed.includes(s));
  }
  // One card per job and platform (a second call in the same job, or a replayed call, adds nothing).
  offer({ service, runId = null, jobId = null }) {
    if (!this.services().includes(service)) return false;
    const o = this.read();
    const key = `${jobId ?? runId ?? ""}|${service}`;
    if (o.offered.includes(key)) return true;
    o.offered = [...o.offered, key].slice(-200);
    this.write(o);
    const app = APP_SERVICE.test(service) ? this.describe(service) : null;
    this.eventLog?.append({ type: "connection_offer", service, ...(app ? { name: app.name } : {}), ...(runId ? { runId } : {}), ...(jobId ? { jobId } : {}) });
    return true;
  }
  dismiss(service) {
    if (!OFFER_SERVICES.includes(service) && !APP_SERVICE.test(String(service))) throw new SiteConnectError(400, "Unknown connection.");
    const o = this.read();
    o.dismissed = { ...o.dismissed, [service]: new Date(this.now()).toISOString() };
    this.write(o);
    this.eventLog?.append({ type: "connection_offer_closed", service, answer: "not_now" });
    return { dismissed: this.dismissed() };
  }
  // A platform connected: its open offer cards close.
  connectedNow(service) {
    if (this.read().offered.some((key) => key.endsWith(`|${service}`))) this.eventLog?.append({ type: "connection_offer_closed", service, answer: "connected" });
  }
}

export class SiteConnect {
  constructor({
    dataDir = "/data",
    mountedDir = "/run/secrets",
    fixture = false,               // a fixture cell (config.testFixture): the chat's own origin may be used
    allowLoopbackHttp = false,     // fixture cells only (review WP2-004): the local fixture shop over http
    publicOrigin = null,           // the cell's public https origin (config.publicOrigin)
    now = () => Date.now(),
    eventLog = null,
    sessionAlive = () => true,     // (revocationId) => the session that started an attempt is not logged out
    checkOptions = {},             // tests: transport, lookupFn, probeTransport, timeoutMs
    ttlMs = TTL_MS,
    restriction = () => null,      // (address) => the broker's stop on that site { reason, until }, or null
    undo = null,                   // lane undo (7l): the cell's bin; a Disconnect then keeps the keys there for 24 h
  } = {}) {
    this.dataDir = dataDir;
    this.dir = join(dataDir, "site");
    this.mountedDir = mountedDir;
    this.fixture = fixture === true;
    this.allowLoopbackHttp = this.fixture && allowLoopbackHttp === true;
    this.publicOrigin = publicOrigin === null ? null : checkPublicOrigin(publicOrigin, { fixture: this.fixture });
    // A publicOrigin that is not an https origin turns connecting off (said on stderr), never the whole cell.
    if (publicOrigin !== null && this.publicOrigin === null) process.stderr.write("site connect off: config.publicOrigin is not an https origin\n");
    this.misconfigured = publicOrigin !== null && this.publicOrigin === null;
    this.now = now;
    this.eventLog = eventLog;
    this.sessionAlive = sessionAlive;
    this.ttlMs = ttlMs;
    this.opts = { ...checkOptions, ...(this.allowLoopbackHttp ? { allowLoopbackHttp: true } : {}) };
    this.pending = null;           // one attempt at a time, in memory only (a restart ends it)
    this.generation = 0;           // bumped by Disconnect: a check still running then keeps nothing (WP2-005)
    this.restriction = restriction;
    this.offers = new SiteOffers({ dataDir, eventLog, now, canConnect: () => this.canConnect, connected: () => this.partsConnected() });
    this.undo = undo;
    // The purge deletes the kept keys with the bin's folder: nothing else to free.
    undo?.register("shop", { restore: (entry) => this.restoreDisconnect(entry.data, entry.folder) });
  }

  // Whether this cell can start a connection at all (a public origin, or a fixture cell on the chat's origin).
  get canConnect() { return !!this.publicOrigin || (this.fixture && !this.misconfigured); }
  get checksPath() { return join(this.dir, "checks.json"); }
  // The credentials as the site tool reads them: a file that is empty or fails the checks counts as none
  // (review f1). The store key: the one connected here, else the host's mount unless turned off.
  readCred(path, parse) {
    try { const text = existsSync(path) ? readFileSync(path, "utf8").trim() : ""; return text ? parse(text, this.opts) : null; } catch { return null; }
  }
  storeCred() {
    const own = this.readCred(this.storePath, parseStoreCredential);
    if (own?.consumerKey || existsSync(this.storePath)) return own?.consumerKey ? own : null;
    if (existsSync(this.mountOffPath)) return null;
    const mounted = this.readCred(this.mountedPath, parseStoreCredential);
    return mounted?.consumerKey ? mounted : null;
  }
  contentCred() { return this.readCred(this.contentPath, parseSiteCredential); }
  hasStoreKey() { return this.storeCred() !== null; }
  mountedOn() { return !existsSync(this.storePath) && this.storeCred() !== null; }
  partsConnected() { return { woocommerce: this.hasStoreKey(), wordpress: this.contentCred() !== null }; }

  // ------------------------------------------------------------------ the Connections tab
  // One card per platform. A platform this cell cannot connect is left out unless something of it is here (a
  // key the Tallis team set up still shows, so it can be disconnected).
  connections() {
    const cards = SERVICES.map((service) => this.card(service)).filter((card) => this.canConnect || card.status !== "disconnected");
    return { cards, canConnect: this.canConnect, dismissed: this.offers.dismissed() };
  }

  card(service) {
    const part = PART[service];
    const state = this.readState();
    const checks = readJsonFile(this.checksPath, {});
    const cred = service === "woocommerce" ? this.storeCred() : this.contentCred();
    const has = cred !== null;
    const byOperator = service === "woocommerce" && has && !existsSync(this.storePath);
    // The card names the site its own credential is for (review f4); while connecting, the attempt's.
    const address = cred?.baseUrl ?? state.address ?? null;
    const entry = state[part] ?? null;
    const check = checks[part] ?? null;
    const pending = this.live(this.pending) && this.pending.kind === part;
    const card = { service, status: "disconnected", address: has || pending ? address : null, account: null, checkedAt: null, message: null, byOperator, expiresAt: null };
    if (pending) return { ...card, status: "connecting", expiresAt: new Date(this.pending.expiresAt).toISOString() };
    if (!has) return { ...card, message: entry && entry.state !== "connected" && typeof entry.message === "string" ? entry.message : null };
    const connectedAt = !byOperator && entry?.state === "connected" && typeof entry.at === "string" ? entry.at : null;
    // The check that counts: of this very credential, and not older than its connect (review f3).
    const latest = check && typeof check.at === "string" && check.fp === credentialFingerprint(cred) && (!connectedAt || check.at >= connectedAt) ? check : null;
    const account = service === "wordpress" && typeof entry?.user === "string" ? entry.user : null;
    const stop = address ? this.restriction(address) : null;
    if (stop) return { ...card, status: "restricted", account, checkedAt: latest?.at ?? connectedAt, message: "Your site showed a warning, so Tallis stopped using it for today and retries nothing." };
    if (latest?.code && RECONNECT_CODES.has(latest.code)) {
      return { ...card, status: "reconnect-needed", account, checkedAt: latest.at, message: `Your site refused Tallis's ${service === "woocommerce" ? "key" : "password"} (it may have been revoked). Connect ${NAME[service]} again.` };
    }
    if (latest?.code && UNCHECKED_CODES.has(latest.code)) {
      return { ...card, status: "unable-to-check", account, checkedAt: latest.at, message: "Tallis could not reach your site at its last check." };
    }
    // A credential never checked (a key the host mounted): not Connected until a check says so (review f1).
    if (!latest && !connectedAt) return { ...card, status: "unable-to-check", account, message: "Not checked yet. Tap Retry to check it." };
    return { ...card, status: "connected", account, checkedAt: latest?.at ?? connectedAt };
  }

  get storePath() { return join(this.dir, "store_credential"); }
  get contentPath() { return join(this.dir, "site_credential"); }
  get statePath() { return join(this.dir, "connection.json"); }
  get mountOffPath() { return join(this.dir, "mounted-off"); }
  get mountedPath() { return join(this.mountedDir, "store_credential"); }
  // Where the site tool reads its credentials, at each call: the one connected here, then the host's mount
  // (slice 1) unless the customer disconnected it (review WP2-006).
  secretPaths() {
    return {
      store: () => existsSync(this.mountOffPath) ? [this.storePath] : [this.storePath, this.mountedPath],
      content: () => [this.contentPath],
    };
  }

  // ------------------------------------------------------------------ state (no secret in it)
  readState() {
    try { return JSON.parse(readFileSync(this.statePath, "utf8")); } catch { return { address: null, store: null, content: null }; }
  }
  writeState(state) { writePrivate(this.statePath, `${JSON.stringify(state)}\n`); }
  record(part, entry, address) {
    const state = this.readState();
    if (address !== undefined) state.address = address;
    state[part] = { ...entry, at: new Date(this.now()).toISOString() };
    this.writeState(state);
  }
  tell(text) {
    try { this.eventLog?.append({ type: "agent_message", text }); } catch { /* the chat line is not the commit */ }
  }

  view() {
    const state = this.readState();
    const chatKey = existsSync(this.storePath);
    const mounted = !chatKey && existsSync(this.mountedPath) && !existsSync(this.mountOffPath);
    const pending = this.live(this.pending) ? { kind: this.pending.kind, expiresAt: new Date(this.pending.expiresAt).toISOString() } : null;
    const part = (p, has) => p ? { state: p.state === "connected" && !has ? "disconnected" : p.state, at: p.at, ...(p.message ? { message: p.message } : {}), ...(p.user ? { user: p.user } : {}) } : null;
    return {
      address: state.address ?? null,
      store: part(state.store, chatKey),
      content: part(state.content, existsSync(this.contentPath)),
      contentAvailable: state.contentAvailable === true,
      byOperator: mounted,
      pending,
    };
  }

  live(attempt) { return !!attempt && attempt.expiresAt > this.now(); }

  // One shop per cell: another address only after Disconnect (the old key stays in use until then).
  // Every credential in use counts, the host's mount too (review f4).
  sameShopOnly(base) {
    const state = this.readState();
    const inUse = [this.storeCred()?.baseUrl, this.contentCred()?.baseUrl, (existsSync(this.storePath) || existsSync(this.contentPath)) ? state.address : null];
    if (inUse.some((address) => address && address !== base)) {
      throw new SiteConnectError(409, "Another site is connected. Disconnect it first.");
    }
  }

  // ------------------------------------------------------------------ customer routes
  // Where the shop sends the key and the browser: the configured public origin; a fixture cell may use the
  // chat's own origin (review WP2-003). Anything else: not set up.
  originFor(chatOrigin) {
    if (this.publicOrigin) return this.publicOrigin;
    if (this.misconfigured) throw new SiteConnectError(503, "Connecting a shop is not set up on your computer yet. Ask the Tallis team.");
    if (this.fixture) {
      const origin = checkPublicOrigin(chatOrigin, { fixture: true });
      if (origin) return origin;
      throw new SiteConnectError(400, "Your chat must be open on its https address to connect a shop.");
    }
    throw new SiteConnectError(503, "Connecting a shop is not set up on your computer yet. Ask the Tallis team.");
  }

  async start(customer, { kind, address, origin }) {
    const from = this.originFor(origin);
    let base;
    let facts;
    try {
      if (kind === "store") {
        base = normalizeShopAddress(address, this.opts);
        this.sameShopOnly(base);
        facts = await discoverSite(base, this.opts);
        if (!facts.woocommerce) throw new ConnectRefusal("no_woocommerce", "Tallis found WordPress at that address, but no WooCommerce shop. Check that WooCommerce is active.");
      } else {
        // WordPress on its own (connections lane): the address typed, else the one WooCommerce connected.
        const state = this.readState();
        const typed = typeof address === "string" && address.trim() !== "";
        base = typed ? normalizeShopAddress(address, this.opts) : state.address;
        if (!base) throw new ConnectRefusal("bad_address", "Type your site's address, the one your browser shows on its home page.");
        this.sameShopOnly(base);
        facts = await discoverSite(base, this.opts);
        if (!facts.appPasswordsUrl) throw new ConnectRefusal("no_app_passwords", "Your site does not offer application passwords (a security plugin may turn them off), so Tallis cannot read its drafts and comments.");
      }
    } catch (error) {
      if (error instanceof ConnectRefusal) throw new SiteConnectError(422, error.message, error.code);
      throw error;
    }
    const state = token(32);
    const go = token(24);
    // Never past the session's own end (review WP2-009).
    const sessionEnd = Number.isFinite(customer.exp) ? customer.exp * 1000 : Infinity;
    const attempt = {
      kind, baseUrl: base, siteUrl: facts.siteUrl, stateHash: sha(state), goHash: sha(go), flowHash: null,
      customerId: customer.customerId, revocationId: customer.revocationId ?? null,
      publicId: `t${randomBytes(9).toString("hex")}`, appId: randomUUID(),
      expiresAt: Math.min(this.now() + this.ttlMs, sessionEnd),
    };
    if (kind === "store") {
      const url = new URL(`${base}/wc-auth/v1/authorize`);
      url.searchParams.set("app_name", APP_NAME);
      url.searchParams.set("scope", "read");
      url.searchParams.set("user_id", attempt.publicId);
      url.searchParams.set("return_url", `${from}/?shop=return`);
      url.searchParams.set("callback_url", `${from}/site/callback/${state}`);
      attempt.authorizeUrl = url.href;
    } else {
      const url = new URL(facts.appPasswordsUrl);
      url.searchParams.set("app_name", APP_NAME);
      url.searchParams.set("app_id", attempt.appId);
      url.searchParams.set("success_url", `${from}/site/app-password/${state}`);
      url.searchParams.set("reject_url", `${from}/site/app-password/${state}`);
      attempt.authorizeUrl = url.href;
    }
    this.pending = attempt;
    const s = this.readState();
    if (s.address !== base) this.writeState({ address: base, store: null, content: null, contentAvailable: !!facts.appPasswordsUrl });
    else this.writeState({ ...s, contentAvailable: !!facts.appPasswordsUrl });
    return { go: `${from}/site/go/${go}`, expiresAt: new Date(attempt.expiresAt).toISOString() };
  }

  // The fallback form: a key (and optionally a content password) made by hand, with the same checks.
  async manual(_customer, body) {
    this.pending = null;
    try {
      const base = normalizeShopAddress(body?.address, this.opts);
      this.sameShopOnly(base);
      const facts = await discoverSite(base, this.opts);
      if (!facts.woocommerce) throw new ConnectRefusal("no_woocommerce", "Tallis found WordPress at that address, but no WooCommerce shop. Check that WooCommerce is active.");
      const consumerKey = typeof body?.consumerKey === "string" ? body.consumerKey.trim() : "";
      const consumerSecret = typeof body?.consumerSecret === "string" ? body.consumerSecret.trim() : "";
      if (!KEY_PATTERN.test(consumerKey) || !SECRET_PATTERN.test(consumerSecret)) {
        throw new ConnectRefusal("key_refused", "Paste the Consumer key (it starts with ck_) and the Consumer secret (it starts with cs_), exactly as WooCommerce shows them.");
      }
      const s = this.readState();
      this.writeState({ ...(s.address === base ? s : { content: null }), address: base, store: s.address === base ? s.store : null, contentAvailable: !!facts.appPasswordsUrl });
      await this.keepStoreKey({ baseUrl: base, consumerKey, consumerSecret, scope: "read" });
      const user = typeof body?.user === "string" ? body.user.trim() : "";
      const appPassword = typeof body?.appPassword === "string" ? body.appPassword.replace(/ /g, "") : "";
      if (user || appPassword) {
        if (!WP_LOGIN_PATTERN.test(user) || !APP_PASSWORD_PATTERN.test(appPassword)) {
          this.record("content", { state: "refused", message: "Type the WordPress user name and paste the application password (24 letters and digits) as WordPress shows it." });
        } else {
          await this.keepAppPassword({ baseUrl: base, user, appPassword }).catch(() => {});
        }
      }
    } catch (error) {
      if (error instanceof ConnectRefusal) throw new SiteConnectError(422, error.message, error.code);
      throw error;
    }
    return this.view();
  }

  // Disconnect one platform (connections lane) or, with none named, both. A key the host mounted cannot be
  // deleted from inside the cell: it is turned off for this cell instead.
  disconnect(service = null) {
    if (service !== null && !SERVICES.includes(service)) throw new SiteConnectError(400, "Unknown connection.");
    const services = service === null ? SERVICES : [service];
    const store = services.includes("woocommerce");
    const content = services.includes("wordpress");
    this.generation += 1;
    if (this.pending && ((store && this.pending.kind === "store") || (content && this.pending.kind === "content"))) this.pending = null;
    const had = { store: store && existsSync(this.storePath), content: content && existsSync(this.contentPath) };
    const mounted = store && existsSync(this.mountedPath);
    const mountWasOff = existsSync(this.mountOffPath);
    const state = this.readState();
    const checks = readJsonFile(this.checksPath, {});
    const before = { state: JSON.parse(JSON.stringify(state)), checks: JSON.parse(JSON.stringify(checks)) };
    // lane undo: the bin keeps the record first (review F3), then the keys move into its folder (the site tool no
    // longer finds them; the purge deletes them). A move that fails takes the record back out and changes nothing else.
    const kept = this.undo && (had.store || had.content || (mounted && !mountWasOff)) ? this.undo.reserve() : null;
    const names = [...(had.store || mounted ? ["WooCommerce"] : []), ...(had.content ? ["WordPress"] : [])];
    const deleted = kept ? this.undo.put({ kind: "shop", undoId: kept.undoId, name: `${names.join(" and ") || NAME[service ?? "woocommerce"]}${before.state?.address ? ` on ${hostOfAddress(before.state.address)}` : ""}`,
      data: { store: had.store, content: had.content, mountOff: mounted && !mountWasOff, state: before.state, checks: before.checks, parts: [...(store ? ["store"] : []), ...(content ? ["content"] : [])] } }) : null;
    if (kept) {
      try {
        mkdirSync(kept.folder, { recursive: true, mode: 0o700 });
        if (had.store) renameSync(this.storePath, join(kept.folder, "store_credential"));
        if (had.content) renameSync(this.contentPath, join(kept.folder, "site_credential"));
      } catch (error) {
        if (existsSync(join(kept.folder, "store_credential"))) renameSync(join(kept.folder, "store_credential"), this.storePath);
        this.undo.drop(kept.undoId);
        throw error;
      }
    }
    if (mounted) writePrivate(this.mountOffPath, "1\n");
    if (store) rmSync(this.storePath, { force: true });
    if (content) rmSync(this.contentPath, { force: true });
    for (const [on, part] of [[store, "store"], [content, "content"]]) if (on) { state[part] = null; delete checks[part]; }
    if (existsSync(this.storePath) || existsSync(this.contentPath)) {
      this.writeState(state);
      writePrivate(this.checksPath, `${JSON.stringify(checks)}\n`);
    } else {
      rmSync(this.statePath, { force: true });
      rmSync(this.checksPath, { force: true });
    }
    const what = service === null ? "Your site is" : `${NAME[service]} is`;
    const keys = store && content ? "keys" : store ? "key" : "password";
    this.tell(kept
      ? `${what} disconnected. Tallis stopped using its ${keys} and deletes ${store && content ? "them" : "it"} in 24 hours; revoke ${store && content ? "them" : "it"} on your site too.`
      : `${what} disconnected. Tallis deleted its ${keys}; revoke ${store && content ? "them" : "it"} on your site too.`);
    return {
      disconnected: true,
      ...(deleted ? { deleted } : {}),
      revoke: [...(had.store || mounted ? [REVOKE_STORE] : []), ...(had.content ? [REVOKE_CONTENT] : [])],
      ...(mounted ? { note: "A shop key set up by the Tallis team is turned off in this cell. Ask the Tallis team to remove it too." } : {}),
    };
  }

  // Undo of a Disconnect (lane undo, 7l): the same keys, state and checks come back; a key the host mounted is turned
  // on again. A part connected again since is never replaced (409).
  restoreDisconnect(data, folder) {
    const keptStore = data.store && existsSync(join(folder, "store_credential"));
    const keptContent = data.content && existsSync(join(folder, "site_credential"));
    // Kept but never moved (a crash between the two steps): the keys are still where the site tool reads them.
    if ((data.store || data.content) && !keptStore && !keptContent) return;
    if ((keptStore && existsSync(this.storePath)) || (keptContent && existsSync(this.contentPath)) || this.pending) {
      throw Object.assign(new Error("A shop was connected again since. Disconnect it first to bring this one back."), { statusCode: 409 });
    }
    this.generation += 1;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (keptStore) renameSync(join(folder, "store_credential"), this.storePath);
    if (keptContent) renameSync(join(folder, "site_credential"), this.contentPath);
    if (data.mountOff) rmSync(this.mountOffPath, { force: true });
    const state = this.readState();
    const checks = readJsonFile(this.checksPath, {});
    if (state.address === null || state.address === undefined) state.address = data.state?.address ?? null;
    for (const part of data.parts ?? []) {
      state[part] = data.state?.[part] ?? null;
      if (data.checks?.[part]) checks[part] = data.checks[part]; else delete checks[part];
    }
    this.writeState(state);
    writePrivate(this.checksPath, `${JSON.stringify(checks)}\n`);
    this.tell("Your shop is connected again, as it was.");
  }

  // Cancel a connection still waiting for the site's approval (the approval page's link stops working).
  cancel(service) {
    if (!SERVICES.includes(service)) throw new SiteConnectError(400, "Unknown connection.");
    if (this.pending?.kind === PART[service]) this.pending = null;
    return this.connections();
  }

  // Retry (Unable to check, Reconnect needed): the connect check again, read only, on the kept credential.
  async check(service) {
    if (!SERVICES.includes(service)) throw new SiteConnectError(400, "Unknown connection.");
    const part = PART[service];
    const gen = this.generation;
    let code = null;
    const cred = service === "woocommerce" ? this.storeCred() : this.contentCred();
    if (!cred) throw new SiteConnectError(409, `${NAME[service]} is not connected.`);
    try {
      if (service === "woocommerce") await checkStoreKey(cred, this.opts);
      else await checkAppPassword(cred, this.opts);
    } catch (error) {
      if (error instanceof SiteConnectError) throw error;
      // A refused credential needs a new connect; anything else (the site did not answer) is unchecked.
      const refused = error instanceof ConnectRefusal && !["unreachable", "blocked_address", "site_redirected", "not_wordpress"].includes(error.code);
      code = refused ? (part === "store" ? "key_refused" : "content_refused") : "unreachable";
    }
    if (gen === this.generation) recordSiteCheck(this.dataDir, part, code, this.now(), credentialFingerprint(cred));
    return this.connections();
  }

  // ------------------------------------------------------------------ the checks, then the files
  // The commit, after the checks and with no await in it: nothing is kept if Disconnect ran meanwhile, or the
  // cell now names another shop (review WP2-005). The state is written first, the credential last (the commit
  // point), the chat line after it and never fatal (review WP2-007).
  commit(gen, cred, path, part, entry) {
    if (gen !== this.generation || this.readState().address !== cred.baseUrl) {
      throw new ConnectRefusal("superseded", "The shop was disconnected or changed while Tallis checked the key. Connect again.");
    }
    this.record(part, entry);
    writePrivate(path, `${JSON.stringify(cred)}\n`);
  }

  async keepStoreKey(cred) {
    const gen = this.generation;
    parseStoreCredential(JSON.stringify(cred), this.opts);
    try {
      await checkStoreKey(cred, this.opts);
      this.commit(gen, cred, this.storePath, "store", { state: "connected" });
    } catch (error) {
      const refusal = error instanceof ConnectRefusal ? error : new ConnectRefusal("unreachable", "Tallis could not check the key. Connect again.");
      if (gen === this.generation && refusal.code !== "superseded") this.record("store", { state: "refused", code: refusal.code, message: refusal.message });
      throw refusal;
    }
    rmSync(this.mountOffPath, { force: true });
    this.tell(`WooCommerce on ${new URL(cred.baseUrl).host} is connected, read only. Ask me how your shop is doing, or about an order.`);
    this.offers.connectedNow("woocommerce");
  }

  async keepAppPassword(cred) {
    const gen = this.generation;
    parseSiteCredential(JSON.stringify(cred), this.opts);
    try {
      await checkAppPassword(cred, this.opts);
      this.commit(gen, cred, this.contentPath, "content", { state: "connected", user: cred.user });
    } catch (error) {
      const refusal = error instanceof ConnectRefusal ? error : new ConnectRefusal("unreachable", "Tallis could not check the password. Connect again.");
      const revoke = /Revoke next to Tallis/.test(refusal.message) ? "" : ` Then revoke the password Tallis could not use. ${REVOKE_CONTENT}`;
      if (gen === this.generation && refusal.code !== "superseded") this.record("content", { state: "refused", code: refusal.code, message: `${refusal.message}${revoke}` });
      throw refusal;
    }
    this.tell(`WordPress on ${new URL(cred.baseUrl).host} is connected, read only: Tallis can read its drafts, scheduled posts and waiting comments.`);
    this.offers.connectedNow("wordpress");
  }

  // ------------------------------------------------------------------ public routes
  // The attempt a public route names, or null. Nothing is used up here.
  find(kind, field, value) {
    const a = this.pending;
    if (!a || !this.live(a) || a.kind !== kind || typeof value !== "string" || !TOKEN.test(value) || a[field] !== sha(value)) return null;
    if (a.revocationId && !this.sessionAlive(a.revocationId)) return null;
    return a;
  }

  // GET /site/go/<id>: once; binds this browser with a cookie and sends it to the site's approval page.
  go(id, secureCookie) {
    const a = this.find(this.pending?.kind, "goHash", id);
    if (!a || a.flowHash !== null) return null;
    const flow = token(24);
    a.flowHash = sha(flow);
    const maxAge = Math.max(1, Math.floor((a.expiresAt - this.now()) / 1000));
    return {
      location: a.authorizeUrl,
      cookie: `${FLOW_COOKIE}=${flow}; HttpOnly; SameSite=Lax; Path=/site/; Max-Age=${maxAge}${secureCookie ? "; Secure" : ""}`,
    };
  }

  // POST /site/callback/<state>: WooCommerce's key. Used up by the first POST that names it.
  async wooCallback(state, contentType, body) {
    const a = this.find("store", "stateHash", state);
    if (!a || a.flowHash === null) return { status: 404, body: { error: "unknown or used" } };
    this.pending = null;
    if (!/^application\/json\b/i.test(String(contentType ?? ""))) return { status: 415, body: { error: "application/json only" } };
    let data;
    try { data = JSON.parse(body); } catch { return { status: 400, body: { error: "not JSON" } }; }
    if (!data || typeof data !== "object" || String(data.user_id ?? "") !== a.publicId) return { status: 403, body: { error: "not this attempt" } };
    if (data.key_permissions !== "read") {
      this.record("store", { state: "refused", code: "can_write", message: "Your shop made a key that can change it, and Tallis only takes read keys. Tallis did not keep it. Connect again and do not change the permission." }, a.baseUrl);
      return { status: 403, body: { error: "read keys only" } };
    }
    if (typeof data.consumer_key !== "string" || !KEY_PATTERN.test(data.consumer_key) || typeof data.consumer_secret !== "string" || !SECRET_PATTERN.test(data.consumer_secret)) {
      return { status: 400, body: { error: "not a WooCommerce key" } };
    }
    try {
      await this.keepStoreKey({ baseUrl: a.baseUrl, consumerKey: data.consumer_key, consumerSecret: data.consumer_secret, scope: "read" });
    } catch {
      return { status: 403, body: { error: "the key was not kept" } };
    }
    return { status: 200, body: { ok: true } };
  }

  // GET /site/app-password/<state>?site_url&user_login&password (or ?success=false): WordPress's redirect.
  // Returns where to send the browser; never the password. Only the browser that took the hop uses the
  // attempt up (review WP2-010); site_url must be the site's own install, path included (review WP2-011).
  async appPassword(state, query, flowCookie) {
    const a = this.find("content", "stateHash", state);
    if (!a) return "/?shop=failed";
    if (a.flowHash === null || typeof flowCookie !== "string" || sha(flowCookie) !== a.flowHash) {
      this.record("content", { state: "refused", code: "other_browser", message: "Approve in the same browser where your chat is open." });
      return "/?shop=failed";
    }
    this.pending = null;
    if (query.get("success") === "false") {
      this.record("content", { state: "cancelled", message: "You did not approve. Nothing was kept." });
      return "/?shop=cancelled";
    }
    const password = (query.get("password") ?? "").replace(/ /g, "");
    const user = query.get("user_login") ?? "";
    if (sitePath(query.get("site_url")) !== a.siteUrl || !WP_LOGIN_PATTERN.test(user) || !APP_PASSWORD_PATTERN.test(password)) {
      this.record("content", { state: "refused", code: "other_site", message: `Your site sent something Tallis could not use, so nothing was kept. ${REVOKE_CONTENT}` });
      return "/?shop=failed";
    }
    try {
      await this.keepAppPassword({ baseUrl: a.baseUrl, user, appPassword: password });
    } catch {
      return "/?shop=failed";
    }
    return "/?shop=connected";
  }
}

// ------------------------------------------------------------------ routes (server.mjs)
export const isPublicSiteRoute = (pathname) => /^\/site\/(go|callback|app-password)\/[^/]+$/.test(pathname);
export const isCustomerSiteRoute = (pathname) => pathname.startsWith("/site/") && !isPublicSiteRoute(pathname);

function send(response, status, value) {
  const body = JSON.stringify(localizeBody(response, value));
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  response.end(body);
}
// A redirect that leaves nothing behind: no body, not cached, no referrer to the next page.
function redirect(response, location, extra = {}) {
  response.writeHead(303, { location, "cache-control": "no-store", "referrer-policy": "no-referrer", "content-length": 0, ...extra });
  response.end();
}
// i18n-es: `key` names its words in the catalog; the page speaks the customer's language.
function page(response, status, key) {
  const words = i18nOf(response);
  const lang = languageOf(response);
  const body = `<!doctype html><html lang="${words.pageLang(lang)}"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Tallis</title><p>${html(words.t(lang, key))}</p></html>`;
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "content-length": Buffer.byteLength(body) });
  response.end(body);
}
async function readBody(request, max = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function cookie(request, name) {
  for (const part of String(request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=") || null;
  }
  return null;
}
const secureRequest = (request) => request.socket?.encrypted === true || String(request.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https";

// Public: no customer session (the browser comes back from the shop; the shop posts the key). Errors carry
// no URL, key or password.
export async function publicSiteRoute(request, response, url, site) {
  if (site === null) return send(response, 404, { error: "not found" });
  const [, , what, value] = url.pathname.split("/");
  if (what === "go" && request.method === "GET") {
    const hop = site.go(value, secureRequest(request));
    if (hop === null) return page(response, 410, "site.linkExpired");
    return redirect(response, hop.location, { "set-cookie": hop.cookie });
  }
  if (what === "callback" && request.method === "POST") {
    const body = await readBody(request);
    if (body === null) return send(response, 413, { error: "too large" });
    const out = await site.wooCallback(value, request.headers["content-type"], body);
    return send(response, out.status, out.body);
  }
  if (what === "app-password" && request.method === "GET") {
    const location = await site.appPassword(value, url.searchParams, cookie(request, FLOW_COOKIE));
    return redirect(response, location, location === "/?shop=failed" ? {} : { "set-cookie": `${FLOW_COOKIE}=; HttpOnly; SameSite=Lax; Path=/site/; Max-Age=0` });
  }
  return send(response, 405, { error: "method not allowed" });
}

// Customer routes (the session was checked by the server; the agent's credential was refused there).
export async function customerSiteRoute(request, response, url, site, readJson) {
  if (site === null) return send(response, 404, { error: "shops are not set up in this cell" });
  try {
    if (request.method === "GET" && url.pathname === "/site/connection") return send(response, 200, site.view());
    if (request.method === "POST" && url.pathname === "/site/connect") {
      const body = await readJson(request, 4096);
      return send(response, 200, await site.start(request.customer, { kind: "store", address: body?.address, origin: body?.origin }));
    }
    if (request.method === "POST" && url.pathname === "/site/connect-content") {
      const body = await readJson(request, 4096);
      return send(response, 200, await site.start(request.customer, { kind: "content", address: body?.address, origin: body?.origin }));
    }
    // Connections lane: the tab's view, and each card's own actions.
    if (request.method === "GET" && url.pathname === "/site/connections") return send(response, 200, site.connections());
    if (request.method === "POST" && url.pathname === "/site/cancel") return send(response, 200, site.cancel((await readJson(request, 1024))?.service));
    if (request.method === "POST" && url.pathname === "/site/check") return send(response, 200, await site.check((await readJson(request, 1024))?.service));
    if (request.method === "POST" && url.pathname === "/site/offers/dismiss") {
      site.offers.dismiss((await readJson(request, 1024))?.service);
      return send(response, 200, site.connections());
    }
    if (request.method === "POST" && url.pathname === "/site/manual") {
      const body = await readJson(request, 4096);
      return send(response, 200, await site.manual(request.customer, body));
    }
    if (request.method === "POST" && url.pathname === "/site/disconnect") {
      const service = (await readJson(request, 1024))?.service;
      return send(response, 200, site.disconnect(service === undefined ? null : service));
    }
    return send(response, 404, { error: "not found" });
  } catch (error) {
    if (error instanceof SiteConnectError) return send(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
    if (Number.isInteger(error?.statusCode)) throw error;
    return send(response, 500, { error: "Tallis could not finish this step. Try again." });
  }
}
