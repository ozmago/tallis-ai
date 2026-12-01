// Connect your calendar and files (google-connect lane): the customer connects their own account from the chat with
// one tap (decision 49); the refresh token lives in this cell only, in /data/account/grant.json (mode 600, fsynced),
// never in the chat, a log, an event or the model. Reads never ask (decision 48).
//
// The flow, as the customer sees it:
//   1. The chat's Connect button (the Connections tab, or the card the agent offered under its answer).
//      POST /account/connect (customer route) answers a one-time /account/go/<id> on the cell's public origin.
//   2. The chat opens /account/go/<id> (public, single use): the cell binds this browser to the attempt with a
//      short-lived HttpOnly cookie and sends it to the provider's consent page (PKCE, offline access, state).
//   3. The customer picks their account and taps Allow. The provider sends the browser to the app's one registered
//      redirect: config.accountRedirect (a relay that only forwards ?code&state to the cell named in the state), else
//      <publicOrigin>/account/back. GET /account/back checks the state, the cookie and the session, exchanges the code
//      here with the PKCE verifier and the mounted client secret, and keeps the refresh token. A code that reaches
//      another cell fails there: no attempt, no verifier.
//   4. The browser goes back to the chat (/?account=connected); the card shows "Connected" with the account's email.
//   Disconnect: POST /account/disconnect revokes the grant at the provider (best effort) and deletes it here.
// The app's client id and secret: /run/secrets/account_app ({ "clientId", "clientSecret" }), mounted by the host.
// Without it the cell cannot connect, and the agent never offers the card.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkPublicOrigin, readJsonFile, writePrivate } from "./site-connect.mjs";
import { accountApis, accountAuthUrl, accountExchange, accountRevoke } from "../../packages/agent/src/account/client.ts";
import { AccountTools } from "../../packages/agent/src/account/tools.ts";
import { accountChangeRoute, isAccountChangeRoute, mayMail } from "./account-changes.mjs";

const CLIENT = { accountApis, accountAuthUrl, accountExchange, accountRevoke };

export const ACCOUNT_FLOW_COOKIE = "tallis_account_flow";
const TTL_MS = 10 * 60_000;
const sha = (text) => createHash("sha256").update(String(text)).digest("hex");
const token = (bytes) => randomBytes(bytes).toString("base64url");
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const NEEDED = ["calendar.events", "drive.file", "gmail.send"];
const NEEDED_WORD = { "calendar.events": "the calendar", "drive.file": "files", "gmail.send": "sending mail" };

export class AccountConnectError extends Error {
  constructor(status, message, code = null) { super(message); this.status = status; this.code = code; }
}

// The app's client, mounted by the host: null when absent or not in the expected shape (said once, never the value).
export function readAccountApp(path, log = (line) => process.stderr.write(`${line}\n`)) {
  if (!existsSync(path)) return null;
  try {
    const app = JSON.parse(readFileSync(path, "utf8"));
    if (typeof app?.clientId === "string" && app.clientId && typeof app?.clientSecret === "string" && app.clientSecret) return { clientId: app.clientId, clientSecret: app.clientSecret };
  } catch { /* said below */ }
  log("account connect off: the mounted account_app is not { clientId, clientSecret }");
  return null;
}

// The relay's redirect: an https URL with a path (http only on a loopback address in a fixture cell).
function checkRedirect(value, fixture) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const loopback = fixture && url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  return (url.protocol === "https:" || loopback) && !url.search && !url.hash ? url.href : null;
}

export class AccountConnect {
  constructor({
    dataDir = "/data",
    app = null,                    // { clientId, clientSecret } from the mount, or null (connecting is off)
    client = CLIENT,               // tests: the provider calls (packages/agent/src/account/client.ts)
    fixture = false,               // a fixture cell: the chat's own origin may be used; rootUrl may point at a fixture
    publicOrigin = null,           // the cell's public https origin (config.publicOrigin)
    redirect = null,               // config.accountRedirect: the app's one registered redirect (the relay)
    rootUrl = null,                // fixture cells only: the account fixture's address
    now = () => Date.now(),
    eventLog = null,
    sessionAlive = () => true,     // (revocationId) => the session that started the attempt is not logged out
    ttlMs = TTL_MS,
  } = {}) {
    this.dir = join(dataDir, "account");
    this.app = app;
    this.client = client;
    this.fixture = fixture === true;
    this.publicOrigin = publicOrigin === null ? null : checkPublicOrigin(publicOrigin, { fixture: this.fixture });
    this.redirect = redirect === null ? null : checkRedirect(redirect, this.fixture);
    if (redirect !== null && this.redirect === null) process.stderr.write("account connect: config.accountRedirect is not an https URL; the cell's own address is used\n");
    this.rootUrl = this.fixture && typeof rootUrl === "string" ? rootUrl : null;
    this.now = now;
    this.eventLog = eventLog;
    this.sessionAlive = sessionAlive;
    this.ttlMs = ttlMs;
    this.pending = null;           // one attempt at a time, in memory only (a restart ends it)
    this.generation = 0;           // bumped by Disconnect: an exchange still running then keeps nothing
    this.apisFor = null;           // { refreshToken, apis }: one client per grant, so its access token is reused
  }

  get grantPath() { return join(this.dir, "grant.json"); }
  get checksPath() { return join(this.dir, "checks.json"); }
  get statePath() { return join(this.dir, "connection.json"); }
  get canConnect() { return !!this.app && (!!this.publicOrigin || this.fixture); }

  grant() {
    const g = readJsonFile(this.grantPath, null);
    return g && typeof g.refreshToken === "string" && g.refreshToken ? g : null;
  }
  connected() { return this.grant() !== null; }

  // The app as the client sees it, with the redirect the provider sends the browser back to.
  appFor(origin) {
    return { clientId: this.app.clientId, clientSecret: this.app.clientSecret, redirectUri: this.redirect ?? `${origin}/account/back`, ...(this.rootUrl ? { rootUrl: this.rootUrl } : {}) };
  }

  // The agent's reads (AccountTools.apis): the APIs for the grant kept now, or null.
  apis() {
    const g = this.grant();
    if (!g || !this.app) { this.apisFor = null; return null; }
    if (this.apisFor?.refreshToken !== g.refreshToken) this.apisFor = { refreshToken: g.refreshToken, apis: this.client.accountApis(this.appFor(this.publicOrigin ?? "http://127.0.0.1"), g.refreshToken) };
    return this.apisFor.apis;
  }

  // Each read's outcome, for the card: null when the account answered, else the tool's code.
  recordCheck(code = null) {
    const g = this.grant();
    if (!g) return;
    try { writePrivate(this.checksPath, `${JSON.stringify({ at: new Date(this.now()).toISOString(), fp: sha(g.refreshToken).slice(0, 16), ...(code ? { code: String(code).slice(0, 40) } : {}) })}\n`); } catch { /* not the read */ }
  }

  // ------------------------------------------------------------------ the card
  card() {
    const g = this.grant();
    const state = readJsonFile(this.statePath, {});
    const pending = this.live(this.pending);
    const base = { service: "account", status: "disconnected", account: null, checkedAt: null, message: null, missing: [], expiresAt: null, canConnect: this.canConnect };
    if (pending) return { ...base, status: "connecting", expiresAt: new Date(this.pending.expiresAt).toISOString() };
    if (!g) return { ...base, message: typeof state.message === "string" ? state.message : null };
    const missing = NEEDED.filter((s) => !(g.scopes ?? []).some((x) => x.endsWith(`/${s}`)));
    const check = readJsonFile(this.checksPath, null);
    const latest = check && check.fp === sha(g.refreshToken).slice(0, 16) && check.at >= g.connectedAt ? check : null;
    const card = { ...base, status: "connected", account: g.email ?? null, checkedAt: latest?.at ?? g.connectedAt, missing };
    if (latest?.code === "reconnect_needed") return { ...card, status: "reconnect-needed", message: "The connection ended. Connect again." };
    if (missing.length) {
      const words = missing.map((s) => NEEDED_WORD[s]);
      const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;
      return { ...card, status: "connected", message: `No permission for ${list}. Connect again to allow ${words.length === 1 ? "it" : "them"}.` };
    }
    return card;
  }

  live(attempt) { return !!attempt && attempt.expiresAt > this.now(); }

  originFor(chatOrigin) {
    if (!this.app) throw new AccountConnectError(503, "Connecting a calendar is not set up on your computer yet.");
    if (this.publicOrigin) return this.publicOrigin;
    if (this.fixture) {
      const origin = checkPublicOrigin(chatOrigin, { fixture: true });
      if (origin) return origin;
      throw new AccountConnectError(400, "Open your chat on its https address to connect.");
    }
    throw new AccountConnectError(503, "Connecting a calendar is not set up on your computer yet.");
  }

  // POST /account/connect: a one-time hop on this cell's origin.
  async start(customer, { origin } = {}) {
    const from = this.originFor(origin);
    const secret = token(32);
    const go = token(24);
    // The state carries this cell's origin for the relay (it forwards only to a cell host); the secret part binds it.
    const state = `${Buffer.from(from).toString("base64url")}.${secret}`;
    const { url, verifier } = await this.client.accountAuthUrl(this.appFor(from), state);
    const sessionEnd = Number.isFinite(customer?.exp) ? customer.exp * 1000 : Infinity;
    this.pending = {
      from, verifier, authorizeUrl: url, stateHash: sha(secret), goHash: sha(go), flowHash: null,
      revocationId: customer?.revocationId ?? null, expiresAt: Math.min(this.now() + this.ttlMs, sessionEnd),
    };
    return { go: `${from}/account/go/${go}`, expiresAt: new Date(this.pending.expiresAt).toISOString() };
  }

  find(field, value) {
    const a = this.pending;
    if (!a || !this.live(a) || typeof value !== "string" || !TOKEN.test(value) || a[field] !== sha(value)) return null;
    if (a.revocationId && !this.sessionAlive(a.revocationId)) return null;
    return a;
  }

  // GET /account/go/<id>: once; binds this browser with a cookie and sends it to the consent page.
  go(id, secureCookie) {
    const a = this.find("goHash", id);
    if (!a || a.flowHash !== null) return null;
    const flow = token(24);
    a.flowHash = sha(flow);
    const maxAge = Math.max(1, Math.floor((a.expiresAt - this.now()) / 1000));
    return { location: a.authorizeUrl, cookie: `${ACCOUNT_FLOW_COOKIE}=${flow}; HttpOnly; SameSite=Lax; Path=/account/; Max-Age=${maxAge}${secureCookie ? "; Secure" : ""}` };
  }

  // GET /account/back?code&state (or ?error): where to send the browser. Only the browser that took the hop uses the
  // attempt up; the code is exchanged here and only the refresh token, the scopes and the email are kept.
  async back(query, flowCookie) {
    const secret = String(query.get("state") ?? "").split(".")[1] ?? "";
    const a = this.find("stateHash", secret);
    if (!a) return "/?account=failed";
    if (a.flowHash === null || typeof flowCookie !== "string" || sha(flowCookie) !== a.flowHash) {
      this.note("Allow in the same browser where your chat is open.");
      return "/?account=failed";
    }
    this.pending = null;
    if (query.get("error")) {
      this.note(query.get("error") === "access_denied" ? "You did not allow it. Nothing was kept." : "The sign-in did not finish. Nothing was kept.");
      return "/?account=cancelled";
    }
    const code = query.get("code") ?? "";
    if (!code || code.length > 2048) { this.note("The sign-in did not finish. Nothing was kept."); return "/?account=failed"; }
    const gen = this.generation;
    let grant;
    try {
      grant = await this.client.accountExchange(this.appFor(a.from), code, a.verifier);
    } catch {
      this.note("The sign-in did not finish. Nothing was kept.");
      return "/?account=failed";
    }
    // A Disconnect, a logout or the attempt's end while the code was exchanged: nothing is kept (review F7).
    if (gen !== this.generation || (a.revocationId && !this.sessionAlive(a.revocationId)) || a.expiresAt <= this.now()) {
      await this.client.accountRevoke(this.appFor(a.from), grant.refreshToken);
      return "/?account=failed";
    }
    const old = this.grant();
    writePrivate(this.grantPath, `${JSON.stringify({ refreshToken: grant.refreshToken, email: grant.email ?? null, scopes: grant.scopes ?? [], connectedAt: new Date(this.now()).toISOString() })}\n`);
    rmSync(this.statePath, { force: true });
    rmSync(this.checksPath, { force: true });
    // A second connect replaces the first grant: the old one is revoked so no stale token stays valid.
    if (old && old.refreshToken !== grant.refreshToken) await this.client.accountRevoke(this.appFor(a.from), old.refreshToken);
    this.tell(`Your calendar and files are connected${grant.email ? ` (${grant.email})` : ""}. Tallis reads them without asking; any change or mail asks you first.`);
    this.eventLog?.append({ type: "connection_offer_closed", service: "account", answer: "connected" });
    return "/?account=connected";
  }

  cancel() {
    this.pending = null;
    return this.card();
  }

  async disconnect() {
    this.generation += 1;
    this.pending = null;
    const g = this.grant();
    let revoked = false;
    if (g && this.app) revoked = await this.client.accountRevoke(this.appFor(this.publicOrigin ?? "http://127.0.0.1"), g.refreshToken);
    rmSync(this.grantPath, { force: true });
    rmSync(this.checksPath, { force: true });
    rmSync(this.statePath, { force: true });
    this.apisFor = null;
    if (g) this.tell(revoked ? "Your calendar and files are disconnected. Tallis deleted its access." : "Your calendar and files are disconnected. Tallis deleted its access; remove Tallis in your account's security settings too.");
    return { disconnected: true, revoked, card: this.card() };
  }

  note(message) { try { writePrivate(this.statePath, `${JSON.stringify({ message, at: new Date(this.now()).toISOString() })}\n`); } catch { /* the card only */ } }
  tell(text) { try { this.eventLog?.append({ type: "agent_message", text }); } catch { /* the chat line is not the commit */ } }
}

// The cell's account: the mounted app (a fixture cell with config.accountRoot uses the fixture's own app instead),
// its connect state and the agent's read tool (null when this cell cannot connect). One per process side: the server
// keeps the routes' attempt; the agent host reads the same grant file at each call.
// `changes`: (connect) => the cell's AccountChanges (the agent host's side only), so accountChange shows its cards.
export function cellAccount({ secretsDir = "/run/secrets", config = {}, dataDir = "/data", timeZone = () => "UTC", eventLog = null, sessionAlive = () => true, changes = null }) {
  const fixture = config.testFixture === true;
  const root = fixture && typeof config.accountRoot === "string" ? config.accountRoot : null;
  const app = root ? { clientId: "fixture-client", clientSecret: "fixture-secret" } : readAccountApp(join(secretsDir, "account_app"));
  const connect = new AccountConnect({
    dataDir, app, fixture, eventLog, sessionAlive, rootUrl: root,
    publicOrigin: typeof config.publicOrigin === "string" ? config.publicOrigin : null,
    redirect: typeof config.accountRedirect === "string" ? config.accountRedirect : null,
  });
  const sink = app && changes ? changes(connect) : null;
  const tools = app ? new AccountTools({ identity: () => { const g = connect.grant(); return g ? { email: g.email ?? "connected account", fingerprint: sha(JSON.stringify([g.email ?? "", g.refreshToken])) } : null; }, apis: () => connect.apis(), timeZone, onCheck: (code) => connect.recordCheck(code), mayMail: () => mayMail(connect.grant()), ...(sink ? { changes: sink } : {}) }) : null;
  return { connect, tools, changes: sink };
}

// ------------------------------------------------------------------ routes (server.mjs)
export const isPublicAccountRoute = (pathname) => /^\/account\/go\/[^/]+$/.test(pathname) || pathname === "/account/back";
export const isCustomerAccountRoute = (pathname) => pathname.startsWith("/account/") && !isPublicAccountRoute(pathname);

function send(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  response.end(body);
}
function redirect(response, location, extra = {}) {
  response.writeHead(303, { location, "cache-control": "no-store", "referrer-policy": "no-referrer", "content-length": 0, ...extra });
  response.end();
}
function cookie(request, name) {
  for (const part of String(request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=") || null;
  }
  return null;
}
const secureRequest = (request) => request.socket?.encrypted === true || String(request.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https";

// Public: no customer session (the browser comes back from the provider). The code is never logged or echoed.
export async function publicAccountRoute(request, response, url, account) {
  if (account === null || request.method !== "GET") return send(response, account === null ? 404 : 405, { error: account === null ? "not found" : "method not allowed" });
  if (url.pathname.startsWith("/account/go/")) {
    const hop = account.go(url.pathname.slice("/account/go/".length), secureRequest(request));
    if (hop === null) return redirect(response, "/?account=expired");
    return redirect(response, hop.location, { "set-cookie": hop.cookie });
  }
  const location = await account.back(url.searchParams, cookie(request, ACCOUNT_FLOW_COOKIE));
  return redirect(response, location, { "set-cookie": `${ACCOUNT_FLOW_COOKIE}=; HttpOnly; SameSite=Lax; Path=/account/; Max-Age=0` });
}

// Customer routes (the session was checked by the server; the agent's credential was refused there). `changes`: the
// agent host's AccountChanges, for a change card's answer.
export async function customerAccountRoute(request, response, url, account, readJson, changes = null) {
  if (isAccountChangeRoute(url.pathname)) return accountChangeRoute(request, response, url, changes, readJson, send);
  if (account === null) return send(response, 404, { error: "not set up in this cell" });
  try {
    if (request.method === "GET" && url.pathname === "/account/connection") return send(response, 200, account.card());
    if (request.method === "POST" && url.pathname === "/account/connect") {
      const body = await readJson(request, 1024);
      return send(response, 200, await account.start(request.customer, { origin: body?.origin }));
    }
    if (request.method === "POST" && url.pathname === "/account/cancel") return send(response, 200, account.cancel());
    if (request.method === "POST" && url.pathname === "/account/disconnect") return send(response, 200, await account.disconnect());
    return send(response, 404, { error: "not found" });
  } catch (error) {
    if (error instanceof AccountConnectError) return send(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
    if (Number.isInteger(error?.statusCode)) throw error;
    return send(response, 500, { error: "Tallis could not finish this step. Try again." });
  }
}
