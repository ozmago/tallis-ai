// Connected apps (mcp-client lane, decision 62): the customer connects an app's own MCP server from the chat with one
// tap (decision 49), or adds one by address under Settings. The tokens live in this cell only, in
// /data/connectors/<serverId>/ (mode 600, fsynced), never in the chat, a log, an event or the model. Reads run freely
// (decision 48); every other call is an mcp.tool card through the broker (ConnectorCalls below).
//
// The flow, as the customer sees it (the same shape as account-connect.mjs):
//   1. "Connect <app>" (the agent's offer card, or Connections). POST /connectors/connect { serverId, origin } answers a
//      one-time /connectors/go/<id> on the cell's public origin. "Add by address": POST /connectors/add { address }.
//   2. The chat opens /connectors/go/<id> (public, single use): the cell binds this browser with a short-lived HttpOnly
//      cookie and sends it to the app's consent page (the SDK's discovery, PKCE, resource, state).
//   3. The customer taps Allow. The app sends the browser to config.connectorRedirect (a relay that forwards only
//      ?code&state&iss to the cell named in the state), else <publicOrigin>/connectors/back. The cell checks the state,
//      the cookie and the session, exchanges the code with the kept verifier, and keeps the tokens.
//   4. The browser goes back to the chat (/?connector=connected); the job goes on from the chat.
//   Disconnect: POST /connectors/disconnect { serverId } revokes at the app (best effort) and deletes the tokens here.
// An attempt works in its own folder (/data/connectors/pending/<serverId>): a connection that works is replaced only by
// one that finished, and the old tokens are then revoked.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkPublicOrigin, readJsonFile, writePrivate } from "./site-connect.mjs";
import { callTool, checkConnectorUrl, connectorAccess, connectorFetch, curatedApps, finishConnect, ReconnectNeeded, revokeTokens, startConnect, withApp }
  from "../../packages/agent/src/index.ts";
import { AUTHORITY_REFUSED, authorityAction, cardSha256For, connectorAction, connectorArgsSha256, connectorRevalidation } from "../../packages/broker/src/index.ts";

export const CONNECTOR_FLOW_COOKIE = "tallis_connector_flow";
const TTL_MS = 10 * 60_000;
const SERVER_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const VAULT_ITEMS = ["tokens", "client", "verifier", "discovery"];
const MAX_CUSTOM = 10;
const sha = (text) => createHash("sha256").update(String(text)).digest("hex");
const token = (bytes) => randomBytes(bytes).toString("base64url");

export class ConnectorError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// One app's private files (the ConnectorVault of packages/agent/src/connectors/client.ts).
// `guard` (the agent's side): a write is refused unless the connection it read is still the one kept (review F5: a
// refresh in flight never brings tokens back after a Disconnect or a new connect); the refused tokens go to `stale`.
export function fileVault(dir, { guard = null, stale = null } = {}) {
  const path = (item) => {
    if (!VAULT_ITEMS.includes(item)) throw new Error("not a vault item");
    return join(dir, `${item}.json`);
  };
  return {
    dir,
    read: (item) => readJsonFile(path(item), null),
    write: (item, value) => {
      if (guard && !guard()) {
        if (item === "tokens") { try { stale?.(value); } catch { /* best effort */ } }
        throw new Error("this connection ended");
      }
      writePrivate(path(item), `${JSON.stringify(value)}\n`);
    },
    remove: (item) => rmSync(path(item), { force: true }),
  };
}

function checkRedirect(value, fixture) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const loopback = fixture && url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  return (url.protocol === "https:" || loopback) && !url.search && !url.hash ? url.href : null;
}

export class CellConnectors {
  constructor({
    dataDir = "/data",
    fixture = false,               // a fixture cell: loopback apps, the chat's own origin
    publicOrigin = null,           // config.publicOrigin
    redirect = null,               // config.connectorRedirect: the relay registered in the metadata document
    clientMetadataUrl = null,      // config.connectorClientId: the Client ID Metadata Document (https); else registration
    apps = null,                   // the curated list (tests and fixture cells may pass their own)
    now = () => Date.now(),
    eventLog = null,
    sessionAlive = () => true,
    ttlMs = TTL_MS,
    fetchOptions = {},             // tests: lookupFn
  } = {}) {
    this.dir = join(dataDir, "connectors");
    this.fixture = fixture === true;
    this.publicOrigin = publicOrigin === null ? null : checkPublicOrigin(publicOrigin, { fixture: this.fixture });
    this.redirect = redirect === null ? null : checkRedirect(redirect, this.fixture);
    this.clientMetadataUrl = typeof clientMetadataUrl === "string" && clientMetadataUrl.startsWith("https://") ? clientMetadataUrl : null;
    this.curated = (apps ?? curatedApps()).filter((a) => SERVER_ID.test(a.id));
    this.now = now;
    this.eventLog = eventLog;
    this.sessionAlive = sessionAlive;
    this.ttlMs = ttlMs;
    this.fetch = connectorFetch({ allowLoopback: this.fixture, ...fetchOptions });
    this.pending = null;           // one attempt at a time, in memory only (a restart ends it)
    this.generation = 0;           // bumped by Disconnect: an exchange still running then keeps nothing
  }

  get canConnect() { return !!this.publicOrigin || this.fixture; }
  get customPath() { return join(this.dir, "custom.json"); }
  vault(serverId) { return fileVault(join(this.dir, serverId)); }
  // Each attempt has its own folder (review F4): a later Connect never touches an exchange still running.
  attemptVault(attempt) { return fileVault(join(this.dir, "pending", attempt)); }
  dropAttempts(serverId) {
    const dir = join(this.dir, "pending");
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) if (name.startsWith(`${serverId}.`)) rmSync(join(dir, name), { recursive: true, force: true });
  }
  metaPath(serverId) { return join(this.dir, serverId, "meta.json"); }

  custom() {
    const list = readJsonFile(this.customPath, []);
    return Array.isArray(list) ? list.filter((a) => a && SERVER_ID.test(a.id) && typeof a.url === "string") : [];
  }
  // Every app this cell knows: the curated list, then the ones added by address.
  catalog() {
    return [
      ...this.curated.map((a) => ({ id: a.id, name: a.name, url: a.url, about: a.about ?? "", readTools: a.readTools ?? [], custom: false })),
      ...this.custom().map((a) => ({ id: a.id, name: a.name, url: a.url, about: "", readTools: [], custom: true })),
    ];
  }
  find(serverId) {
    const app = SERVER_ID.test(String(serverId)) ? this.catalog().find((a) => a.id === serverId) : null;
    if (!app) throw new ConnectorError(404, "There is no such app.");
    return app;
  }
  connected(serverId) {
    const t = this.vault(serverId).read("tokens");
    return !!(t && (typeof t.refresh_token === "string" || typeof t.access_token === "string"));
  }
  appView(a) { return { serverId: a.id, url: a.url, name: a.name, about: a.about }; }

  cfg(origin) {
    return { redirectUrl: this.redirect ?? `${origin}/connectors/back`, clientMetadataUrl: this.clientMetadataUrl, clientName: "Tallis", fetch: this.fetch };
  }

  // ------------------------------------------------------------------ the Connections list
  view() {
    const pending = this.live(this.pending) ? this.pending : null;
    return {
      canConnect: this.canConnect,
      apps: this.catalog().map((a) => {
        const meta = readJsonFile(this.metaPath(a.id), {});
        const on = this.connected(a.id);
        const status = pending?.serverId === a.id ? "connecting" : !on ? "disconnected" : meta.code === "reconnect_needed" ? "reconnect-needed" : "connected";
        return {
          serverId: a.id, name: a.name, about: a.about, custom: a.custom, status,
          ...(a.custom ? { address: new URL(a.url).host } : {}),
          connectedAt: on ? meta.connectedAt ?? null : null, checkedAt: on ? meta.checkedAt ?? null : null,
          message: status === "reconnect-needed" ? "The connection ended. Connect again." : (!on && typeof meta.message === "string" ? meta.message : null),
        };
      }),
    };
  }

  recordCheck(serverId, code = null) {
    if (!SERVER_ID.test(String(serverId)) || !this.connected(serverId)) return;
    const meta = readJsonFile(this.metaPath(serverId), {});
    try { writePrivate(this.metaPath(serverId), `${JSON.stringify({ ...meta, checkedAt: new Date(this.now()).toISOString(), ...(code ? { code: String(code).slice(0, 40) } : { code: undefined }) })}\n`); } catch { /* the card only */ }
  }

  live(attempt) { return !!attempt && attempt.expiresAt > this.now(); }

  originFor(chatOrigin) {
    if (this.publicOrigin) return this.publicOrigin;
    if (this.fixture) {
      const origin = checkPublicOrigin(chatOrigin, { fixture: true });
      if (origin) return origin;
      throw new ConnectorError(400, "Open your chat on its https address to connect.");
    }
    throw new ConnectorError(503, "Connecting apps is not set up in this cell yet.");
  }

  // POST /connectors/connect: a one-time hop on this cell's origin.
  async start(customer, { serverId, origin } = {}) {
    const app = this.find(serverId);
    const from = this.originFor(origin);
    const secret = token(32);
    const go = token(24);
    // The state carries this cell's origin for the relay (it forwards only to a cell host); the secret part binds it.
    const state = `${Buffer.from(from).toString("base64url")}.${secret}`;
    if (this.pending) rmSync(this.attemptVault(this.pending.attempt).dir, { recursive: true, force: true });
    this.pending = null;
    const attempt = `${app.id}.${token(9)}`;
    const vault = this.attemptVault(attempt);
    let authorizeUrl;
    try {
      authorizeUrl = await startConnect(this.appView(app), vault, this.cfg(from), state);
    } catch (error) {
      rmSync(vault.dir, { recursive: true, force: true });
      throw new ConnectorError(502, error?.code === "blocked_address" ? "This address is not a public app Tallis can connect." : `${app.name} did not answer as an app Tallis can connect.`);
    }
    const sessionEnd = Number.isFinite(customer?.exp) ? customer.exp * 1000 : Infinity;
    this.pending = {
      serverId: app.id, attempt, from, authorizeUrl, stateHash: sha(secret), goHash: sha(go), flowHash: null,
      revocationId: customer?.revocationId ?? null, expiresAt: Math.min(this.now() + this.ttlMs, sessionEnd),
    };
    return { go: `${from}/connectors/go/${go}`, expiresAt: new Date(this.pending.expiresAt).toISOString() };
  }

  // POST /connectors/add { address, origin }: an app by its MCP address (https; a fixture cell may use loopback).
  async add(customer, { address, origin } = {}) {
    let url;
    try { url = checkConnectorUrl(String(address ?? "").trim(), this.fixture); } catch (error) { throw new ConnectorError(400, error.message); }
    if (url.hash) throw new ConnectorError(400, "The address may not have a # part.");
    const id = `custom-${sha(url.href).slice(0, 8)}`;
    const list = this.custom();
    if (!list.some((a) => a.id === id)) {
      if (list.length >= MAX_CUSTOM) throw new ConnectorError(409, `At most ${MAX_CUSTOM} apps can be added by address.`);
      writePrivate(this.customPath, `${JSON.stringify([...list, { id, name: url.host, url: url.href, addedAt: new Date(this.now()).toISOString() }])}\n`);
    }
    return { serverId: id, ...(await this.start(customer, { serverId: id, origin })) };
  }

  findAttempt(field, value) {
    const a = this.pending;
    if (!a || !this.live(a) || typeof value !== "string" || !TOKEN.test(value) || a[field] !== sha(value)) return null;
    if (a.revocationId && !this.sessionAlive(a.revocationId)) return null;
    return a;
  }

  // GET /connectors/go/<id>: once; binds this browser with a cookie and sends it to the consent page.
  go(id, secureCookie) {
    const a = this.findAttempt("goHash", id);
    if (!a || a.flowHash !== null) return null;
    const flow = token(24);
    a.flowHash = sha(flow);
    const maxAge = Math.max(1, Math.floor((a.expiresAt - this.now()) / 1000));
    return { location: a.authorizeUrl, cookie: `${CONNECTOR_FLOW_COOKIE}=${flow}; HttpOnly; SameSite=Lax; Path=/connectors/; Max-Age=${maxAge}${secureCookie ? "; Secure" : ""}` };
  }

  // GET /connectors/back?code&state&iss (or ?error): where to send the browser. Only the browser that took the hop uses
  // the attempt up; the code is exchanged here.
  async back(query, flowCookie) {
    const secret = String(query.get("state") ?? "").split(".")[1] ?? "";
    const a = this.findAttempt("stateHash", secret);
    if (!a) return "/?connector=failed";
    const app = this.catalog().find((x) => x.id === a.serverId);
    if (a.flowHash === null || typeof flowCookie !== "string" || sha(flowCookie) !== a.flowHash || !app) {
      this.note(a.serverId, "Allow in the same browser where your chat is open.");
      return "/?connector=failed";
    }
    this.pending = null;
    const vault = this.attemptVault(a.attempt);
    const drop = () => rmSync(vault.dir, { recursive: true, force: true });
    if (query.get("error")) {
      drop();
      this.note(app.id, query.get("error") === "access_denied" ? "You did not allow it. Nothing was kept." : "The sign-in did not finish. Nothing was kept.");
      return "/?connector=cancelled";
    }
    const code = query.get("code") ?? "";
    if (!code || code.length > 2048) { drop(); this.note(app.id, "The sign-in did not finish. Nothing was kept."); return "/?connector=failed"; }
    const gen = this.generation;
    try {
      await finishConnect(this.appView(app), vault, this.cfg(a.from), code, query.get("iss"));
    } catch {
      drop();
      this.note(app.id, "The sign-in did not finish. Nothing was kept.");
      return "/?connector=failed";
    }
    // A Disconnect, a logout or the attempt's end while the code was exchanged: nothing is kept.
    if (gen !== this.generation || (a.revocationId && !this.sessionAlive(a.revocationId)) || a.expiresAt <= this.now()) {
      await revokeTokens(vault, this.cfg(a.from)).catch(() => false);
      drop();
      return "/?connector=failed";
    }
    // The new connection replaces the old one whole; the old tokens are then revoked so none stays valid.
    const live = this.vault(app.id);
    const old = { tokens: live.read("tokens"), client: live.read("client"), discovery: live.read("discovery") };
    // A new connection id first: an agent refresh of the old connection still in flight can no longer save (review F5).
    writePrivate(this.metaPath(app.id), `${JSON.stringify({ connectedAt: new Date(this.now()).toISOString(), connectionId: token(12) })}\n`);
    for (const item of ["tokens", "client", "discovery"]) {
      const value = vault.read(item);
      if (value === null) live.remove(item); else live.write(item, value);
    }
    drop();
    if (old.tokens && JSON.stringify(old.tokens) !== JSON.stringify(live.read("tokens"))) {
      const was = this.attemptVault(`${app.id}.old-${token(6)}`);
      for (const [k, v] of Object.entries(old)) if (v !== null) was.write(k, v);
      await revokeTokens(was, this.cfg(a.from)).catch(() => false);
      rmSync(was.dir, { recursive: true, force: true });
    }
    this.tell(`${app.name} is connected. Tallis reads it without asking; any change asks you first.`);
    this.eventLog?.append({ type: "connection_offer_closed", service: `app:${app.id}`, answer: "connected" });
    return `/?connector=connected&app=${app.id}`;
  }

  cancel() {
    if (this.pending) rmSync(this.attemptVault(this.pending.attempt).dir, { recursive: true, force: true });
    this.pending = null;
    this.generation += 1;            // an exchange already running keeps nothing (review F4)
    return this.view();
  }

  async disconnect(serverId) {
    const app = this.find(serverId);
    this.generation += 1;
    if (this.pending?.serverId === app.id) this.pending = null;
    const vault = this.vault(app.id);
    const had = this.connected(app.id);
    // The connection id goes first: a refresh in flight can no longer save its tokens (review F5).
    rmSync(this.metaPath(app.id), { force: true });
    const revoked = had ? await revokeTokens(vault, this.cfg(this.publicOrigin ?? "http://127.0.0.1")).catch(() => false) : false;
    rmSync(vault.dir, { recursive: true, force: true });
    this.dropAttempts(app.id);
    if (app.custom) writePrivate(this.customPath, `${JSON.stringify(this.custom().filter((a) => a.id !== app.id))}\n`);
    if (had) this.tell(revoked ? `${app.name} is disconnected. Tallis deleted its access.` : `${app.name} is disconnected. Tallis deleted its access; remove Tallis in ${app.name}'s settings too.`);
    return { disconnected: true, revoked, view: this.view() };
  }

  note(serverId, message) {
    if (!SERVER_ID.test(String(serverId))) return;
    try { writePrivate(this.metaPath(serverId), `${JSON.stringify({ ...readJsonFile(this.metaPath(serverId), {}), message, at: new Date(this.now()).toISOString() })}\n`); } catch { /* the card only */ }
  }
  tell(text) { try { this.eventLog?.append({ type: "agent_message", text }); } catch { /* the chat line is not the commit */ } }

  // ------------------------------------------------------------------ the agent's side
  // The apps connected now, each with its vault and our list's reads (packages/agent/src/connectors/access.ts).
  connectedApps() {
    return this.catalog().filter((a) => this.connected(a.id)).map((a) => ({ app: this.appView(a), vault: this.guardedVault(a.id), readTools: a.readTools }));
  }
  // The agent's vault for the connection kept now: its writes stop when that connection ends; tokens a refresh brought
  // after the end are revoked at the app, best effort.
  guardedVault(serverId) {
    const plain = this.vault(serverId);
    const id = readJsonFile(this.metaPath(serverId), {}).connectionId ?? null;
    const client = plain.read("client");
    const discovery = plain.read("discovery");
    const guard = () => readJsonFile(this.metaPath(serverId), {}).connectionId === id && existsSync(plain.dir);
    const stale = (tokens) => {
      const held = new Map([["tokens", tokens], ["client", client], ["discovery", discovery]]);
      void revokeTokens({ read: (k) => held.get(k) ?? null, write: () => {}, remove: () => {} }, this.agentCfg()).catch(() => false);
    };
    return fileVault(plain.dir, { guard, stale });
  }
  agentCfg() { return this.cfg(this.publicOrigin ?? "http://127.0.0.1"); }
  access(propose) {
    return connectorAccess({ connected: () => this.connectedApps(), cfg: () => this.agentCfg(), propose, onCheck: (id, code) => this.recordCheck(id, code) });
  }
  // offerConnection: curated apps this cell can connect, not connected now.
  offerable() { return this.canConnect ? this.curated.filter((a) => !this.connected(a.id)).map((a) => ({ service: `app:${a.id}`, name: a.name, about: a.about ?? "" })) : []; }
}

// ------------------------------------------------------------------ the calls (cards)
// A call that is not a known read: the broker's mcp.tool. The card shows the exact call; on Approve this cell answers the
// broker, claims (once, O_EXCL in the broker), makes the one call, and records the outcome (the receipt). Never retried:
// a call whose outcome is not known stays unknown until the customer says whether it happened.
// Kept in /data/connectors/calls/<proposalId>.json (mode 600): the call's words and arguments, never a token.
const CALL_ID = /^p-[0-9a-f-]{36}$/;
const LINE_CHARS = 300;

// Every field, whole (review F2: the customer sees all that will be sent; appCall caps the arguments at 20,000 characters).
function argLines(args) {
  const out = Object.entries(args ?? {}).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  return out.length ? out : ["(no details)"];
}

export class ConnectorCalls {
  constructor({ dataDir = "/data", connectors, agentBroker, customer, eventLog = null, agentOf = () => ({}), now = () => Date.now() } = {}) {
    this.dir = join(dataDir, "connectors", "calls");
    this.connectors = connectors;
    this.agentBroker = agentBroker;
    this.customer = customer;
    this.eventLog = eventLog;
    this.agentOf = agentOf;
    this.now = now;
    this.answering = new Map();
    this.recover();
  }

  path(id) { return join(this.dir, `${id}.json`); }
  read(id) { return CALL_ID.test(String(id)) ? readJsonFile(this.path(id), null) : null; }
  write(rec) { writePrivate(this.path(rec.callId), `${JSON.stringify(rec)}\n`); }

  // A process that died while a call was made: unknown, never retried (the broker settles its attempt the same way).
  recover() {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const rec = readJsonFile(join(this.dir, name), null);
      if (rec?.state !== "attempting") continue;
      Object.assign(rec, { state: "unknown", line: "Tallis stopped while it made this call. Check it in the app; Tallis will not try again.", settledAt: new Date(this.now()).toISOString() });
      this.write(rec);
      this.close(rec);
    }
  }

  // ConnectorAccess.propose: the broker decides; an "ask" keeps the call and shows its card. The run goes on at once.
  async propose({ runId, jobId, serverId, tool, args, description = "", reason, modelId }) {
    const app = this.connectors.catalog().find((a) => a.id === serverId);
    if (!app || !this.connectors.connected(serverId)) return { refused: "That app is not connected now." };
    const connector = { serverId, tool, argsSha256: connectorArgsSha256(args) };
    const input = connectorAction({ jobId, runId, connector, reason: String(reason).slice(0, 300), modelId });
    let decision;
    try { decision = await this.agentBroker.propose(input); } catch (error) { return { refused: `The card could not be made (${String(error?.message ?? error).slice(0, 120)}).` }; }
    if (decision.verdict === "refuse" && decision.reason === AUTHORITY_REFUSED) {
      const step = authorityAction(input);
      const result = await this.agentBroker.checkAuthority(jobId, step);
      return { refused: decision.reason, authority: { result, step } };
    }
    if (decision.verdict !== "ask") return { refused: decision.verdict === "refuse" ? decision.reason : "An app call must ask the customer." };
    const rec = {
      callId: decision.id, runId, jobId, serverId, appName: app.name, tool, args, connector,
      description: String(description).slice(0, 200), reason: input.reason,
      cardSha256: cardSha256For(decision.id, input), state: "open", createdAt: new Date(this.now()).toISOString(), expiresAt: decision.expiresAt,
    };
    this.write(rec);
    this.eventLog?.append({ type: "connector_call_proposed", call: this.card(rec), ...this.agentOf(runId) });
    return { proposalId: rec.callId };
  }

  // What the chat shows: the app, the tool and every argument in plain words.
  card(rec) {
    return {
      callId: rec.callId, runId: rec.runId, app: rec.serverId, appName: rec.appName, tool: rec.tool,
      ...(rec.description ? { what: rec.description } : {}), reason: rec.reason, lines: argLines(rec.args), cardSha256: rec.cardSha256, expiresAt: rec.expiresAt,
    };
  }
  result(rec) { return { callId: rec.callId, state: rec.state, ...(rec.line ? { line: rec.line } : {}) }; }
  close(rec) { this.eventLog?.append({ type: "connector_call_closed", ...this.result(rec), ...this.agentOf(rec.runId) }); }
  settle(rec, state, line, extra = {}) {
    Object.assign(rec, { state, line, settledAt: new Date(this.now()).toISOString(), ...extra });
    this.write(rec);
    this.close(rec);
    return this.result(rec);
  }

  // POST /connectors/calls/<id>/answer { answer: "approved" | "rejected", cardSha256 }: one answer per card.
  async answer(id, body = {}) {
    const running = this.answering.get(id);
    if (running) return running;
    const pending = this.answerOnce(id, body).finally(() => this.answering.delete(id));
    this.answering.set(id, pending);
    return pending;
  }

  async answerOnce(id, body) {
    const rec = this.read(id);
    if (!rec) throw new ConnectorError(404, "There is no such card.");
    if (rec.state !== "open") return this.result(rec);       // answered before: the same answer again
    if (Date.parse(rec.expiresAt) <= this.now()) return this.settle(rec, "expired", "The card expired. Nothing was changed.");
    if (body.answer === "rejected") {
      await this.customer.answer(rec.callId, "rejected").catch(() => undefined);
      return this.settle(rec, "rejected", "Not approved. Nothing was changed.");
    }
    if (body.answer !== "approved") throw new ConnectorError(400, "Answer approved or rejected.");
    if (body.cardSha256 !== rec.cardSha256 || connectorArgsSha256(rec.args) !== rec.connector.argsSha256) throw new ConnectorError(409, "This card changed. Nothing was changed.");
    try {
      await this.customer.answer(rec.callId, "approved", rec.cardSha256);
    } catch (error) {
      const said = String(error?.message ?? "");
      if (!/proposal is approved/.test(said)) return this.settle(rec, "not_done", /expired/.test(said) ? "The card expired. Nothing was changed." : "The card could not be approved. Nothing was changed.");
    }
    if (!this.connectors.connected(rec.serverId)) return this.settle(rec, "not_done", `${rec.appName} is not connected now. Nothing was changed.`);
    const claim = await this.agentBroker.claim(rec.callId, connectorRevalidation(rec.jobId, rec.connector)).catch(() => ({ ok: false, reason: "not_approved" }));
    if (!claim.ok) {
      if (claim.reason === "already_claimed") return this.result(this.read(id) ?? rec);
      return this.settle(rec, "not_done", claim.reason === "stopped" ? "Tallis is stopped. Nothing was changed." : "This card can no longer run. Nothing was changed.");
    }
    // Durable before the call: a crash from here on leaves "unknown", never a second call.
    Object.assign(rec, { state: "attempting", attemptId: claim.attempt.id, claimedAt: new Date(this.now()).toISOString() });
    this.write(rec);
    const app = this.connectors.connectedApps().find((c) => c.app.serverId === rec.serverId);
    let outcome;
    try {
      if (!app) throw new ReconnectNeeded();
      const r = await withApp(app.app, app.vault, this.connectors.agentCfg(), (client) => callTool(client, rec.tool, rec.args));
      if (r.kind === "refused") outcome = { state: "not_done", line: `${rec.appName} did not take the call${r.message ? ` (${r.message.slice(0, 200)})` : ""}. Nothing was changed.` };
      else if (r.isError) outcome = { state: "unknown", toolError: true, text: r.text, line: `${rec.appName} said it did not work: ${r.text.slice(0, LINE_CHARS)}. Check it in ${rec.appName}; Tallis will not try again.` };
      else outcome = { state: "done", toolError: false, text: r.text, line: `Done in ${rec.appName}.${r.text ? ` ${rec.appName} said: ${r.text.slice(0, LINE_CHARS)}` : ""}` };
    } catch (error) {
      // No session, an ended connection or a refused address: the call never reached the tool.
      if (error instanceof ReconnectNeeded) outcome = { state: "not_done", line: `${rec.appName}'s connection has ended. Connect it again. Nothing was changed.` };
      else if (error?.code === "blocked_address") outcome = { state: "not_done", line: `${rec.appName}'s address is not a public address. Nothing was changed.` };
      else outcome = { state: "unknown", line: `${rec.appName} did not answer, so Tallis cannot tell if it happened. Check it in ${rec.appName}; Tallis will not try again.` };
    }
    if (outcome.state === "not_done" && /connection has ended/.test(outcome.line)) this.connectors.recordCheck(rec.serverId, "reconnect_needed");
    const evidence = outcome.text === undefined ? [] : [{
      id: `ev-${rec.callId.slice(2, 26)}`, kind: "network", capturedAt: new Date(this.now()).toISOString(),
      artifact: { id: `art-${rec.callId.slice(2, 26)}`, path: `connectors/calls/${rec.callId}.json`, sha256: sha(outcome.text), bytes: Buffer.byteLength(outcome.text) },
      facts: { argsSha256: rec.connector.argsSha256, resultSha256: sha(outcome.text), toolError: outcome.toolError === true },
    }];
    await this.agentBroker.record(claim.attempt.id, { state: outcome.state, evidence, verifier: "mcp.result@1", ...(outcome.state === "unknown" ? { ambiguity: "the app's answer does not show the change happened" } : {}) }).catch(() => undefined);
    return this.settle(rec, outcome.state, outcome.line);
  }

  // POST /connectors/calls/<id>/settle { happened }: the customer says whether an unknown call happened. It ends the pause
  // on that tool; nothing is called again.
  async settleUnknown(id, body = {}) {
    const rec = this.read(id);
    if (!rec) throw new ConnectorError(404, "There is no such card.");
    if (rec.state !== "unknown" || !rec.attemptId) throw new ConnectorError(409, "This card is not waiting for that.");
    if (typeof body.happened !== "boolean") throw new ConnectorError(400, "Say whether it happened.");
    await this.customer.resolveAttempt(rec.attemptId, body.happened ? "done" : "not_done", "the customer checked the app");
    return this.settle(rec, body.happened ? "done" : "not_done", body.happened ? `You said it happened in ${rec.appName}.` : `You said it did not happen in ${rec.appName}.`);
  }
}

// ------------------------------------------------------------------ routes (server.mjs)
export const isPublicConnectorRoute = (pathname) => /^\/connectors\/go\/[^/]+$/.test(pathname) || pathname === "/connectors/back";
export const isCustomerConnectorRoute = (pathname) => (pathname === "/connectors" || pathname.startsWith("/connectors/")) && !isPublicConnectorRoute(pathname);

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

// Public: no customer session (the browser comes back from the app). The code is never logged or echoed.
export async function publicConnectorRoute(request, response, url, connectors) {
  if (connectors === null || request.method !== "GET") return send(response, connectors === null ? 404 : 405, { error: connectors === null ? "not found" : "method not allowed" });
  if (url.pathname.startsWith("/connectors/go/")) {
    const hop = connectors.go(url.pathname.slice("/connectors/go/".length), secureRequest(request));
    if (hop === null) return redirect(response, "/?connector=expired");
    return redirect(response, hop.location, { "set-cookie": hop.cookie });
  }
  const location = await connectors.back(url.searchParams, cookie(request, CONNECTOR_FLOW_COOKIE));
  return redirect(response, location, { "set-cookie": `${CONNECTOR_FLOW_COOKIE}=; HttpOnly; SameSite=Lax; Path=/connectors/; Max-Age=0` });
}

// Customer routes (the session was checked by the server; the agent's credential was refused there). `calls`: the agent
// host's ConnectorCalls, for a card's answer.
export async function customerConnectorRoute(request, response, url, connectors, readJson, calls = null) {
  try {
    const call = /^\/connectors\/calls\/([^/]+)\/(answer|settle)$/.exec(url.pathname);
    if (call) {
      if (calls === null) return send(response, 404, { error: "not set up in this cell" });
      if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
      const body = (await readJson(request, 1024)) ?? {};
      return send(response, 200, call[2] === "answer" ? await calls.answer(call[1], body) : await calls.settleUnknown(call[1], body));
    }
    if (connectors === null) return send(response, 404, { error: "not set up in this cell" });
    if (request.method === "GET" && url.pathname === "/connectors") return send(response, 200, connectors.view());
    if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
    const body = (await readJson(request, 4096)) ?? {};
    if (url.pathname === "/connectors/connect") return send(response, 200, await connectors.start(request.customer, { serverId: body.serverId, origin: body.origin }));
    if (url.pathname === "/connectors/add") return send(response, 200, await connectors.add(request.customer, { address: body.address, origin: body.origin }));
    if (url.pathname === "/connectors/cancel") return send(response, 200, connectors.cancel());
    if (url.pathname === "/connectors/disconnect") return send(response, 200, await connectors.disconnect(body.serverId));
    return send(response, 404, { error: "not found" });
  } catch (error) {
    if (error instanceof ConnectorError) return send(response, error.status, { error: error.message });
    if (Number.isInteger(error?.statusCode)) throw error;
    return send(response, 500, { error: "Tallis could not finish this step. Try again." });
  }
}

// The cell's connectors from its config (a fixture cell may name its own app list: config.connectorApps).
export function cellConnectors({ config = {}, dataDir = "/data", eventLog = null, sessionAlive = () => true }) {
  const fixture = config.testFixture === true;
  return new CellConnectors({
    dataDir, fixture, eventLog, sessionAlive,
    publicOrigin: typeof config.publicOrigin === "string" ? config.publicOrigin : null,
    redirect: typeof config.connectorRedirect === "string" ? config.connectorRedirect : null,
    clientMetadataUrl: typeof config.connectorClientId === "string" ? config.connectorClientId : null,
    ...(fixture && Array.isArray(config.connectorApps) ? { apps: config.connectorApps } : {}),
  });
}
