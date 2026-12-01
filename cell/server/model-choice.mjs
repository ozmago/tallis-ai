// model-choice lane (2026-10-16, backlog rs2-own-model-key and rv-b11-model-picker). "Let me use the model I like" and
// "let me run Tallis on my own model account".
//
// 1. The models an agent may run on: only those that passed our act and chat evals (packages/agent model-choice.ts).
//    The pick is kept with the agent (agents.mjs); this file only lists the choices.
// 2. The customer's own model key (an OpenRouter key): pasted in Settings, checked with the provider before it is kept,
//    kept in this cell only (/data/model-key/key, mode 600 in a 700 folder, fsynced), never returned to the browser,
//    never in a log, an event, the model's prompt, a backup or an export. Every model call reads it at call time, so a
//    new key or a Remove takes effect at the next call. Zero-data-retention routing stays forced on every request (the
//    model client's provider.zdr); a cell whose data policy is not "zdr" shows one line that says so.
//
// Routes (under /chat/ so the front door passes them):
//   GET    /chat/models     -> { models: { id, name, usage }[], ownKey: { set, zdr, offered } }
//   GET    /chat/model-key  -> { set, zdr, offered }
//   PUT    /chat/model-key  { key } -> 200 { set: true, zdr, offered } | 400 a key that is not one or does not work | 503 not checked
//                                      | 409 a Remove or another key went through while it was checked | 403 not offered
//   DELETE /chat/model-key  -> 200 { set: false, zdr, offered }
//
// ui-simplify U6 (Sally's call, 2026-10-16): the key field leaves the default Settings. It is offered only on a computer
// whose config.json says advanced: true (set by the integrator for a tenant who asks); elsewhere a new key is refused
// (403) and the chat shows no field. A key kept before stays in use and can still be removed.
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { localizeBody } from "./i18n.mjs";
import { writePrivate } from "./site-connect.mjs";

export const MODEL_KEY_DIR = "model-key";
export const BAD_KEY_TEXT = "This is not a model key. Paste the whole key.";
export const KEY_REFUSED_TEXT = "This key does not work. Check it and paste it again.";
export const KEY_UNCHECKED_TEXT = "The key could not be checked. Try again in a minute.";
export const KEY_CHANGED_TEXT = "The key changed while it was checked. Paste it again.";
export const KEY_NOT_OFFERED_TEXT = "Your own model key is not on for this computer.";
const KEY_SHAPE = /^[A-Za-z0-9._-]{20,300}$/;

// The customer's own key, read at each call. A link, a folder or an unreadable file is no key (the cell's own key runs).
export class OwnModelKey {
  constructor({ dataDir = "/data" } = {}) {
    this.path = join(dataDir, MODEL_KEY_DIR, "key");
    // Codex review P2: one more at every set and remove, so a key checked while a Remove (or another key) went through
    // is not kept afterwards.
    this.version = 0;
  }

  read() {
    try {
      const stat = lstatSync(this.path);
      if (!stat.isFile()) return null;
      const key = readFileSync(this.path, "utf8").trim();
      return key || null;
    } catch { return null; }
  }

  isSet() { return this.read() !== null; }

  set(key) { this.version += 1; writePrivate(this.path, `${key}\n`); }

  remove() { this.version += 1; if (existsSync(this.path) || this.isLink()) rmSync(this.path, { force: true }); }

  isLink() { try { return lstatSync(this.path).isSymbolicLink(); } catch { return false; } }
}

// The model key the cell's model clients read at each call: the customer's own when one is kept, else the cell's.
export function modelKeyReader(own, cellKey) {
  return () => own.read() ?? cellKey();
}

// cell-hardening: where each model call goes and the key it carries, read together. The customer's own key goes to the
// provider itself (baseUrl); the cell's key goes to `via` (the cell's key proxy, whose token cellKey() returns), or to
// the provider when there is no proxy. One read of each per call, so a Remove in between never sends one to the other.
export function modelRoute(own, cellKey, { baseUrl, via = baseUrl }) {
  return () => {
    const mine = own.read();
    return mine !== null ? { via: baseUrl, key: mine } : { via, key: cellKey() };
  };
}

// A pasted key, cleaned (spaces and line breaks around it dropped), or null when it cannot be a key.
export function keyShape(value) {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return KEY_SHAPE.test(key) ? key : null;
}

// Asks the provider whether the key works: OpenRouter's GET /key (a key's own details; no model call, nothing spent).
// "ok", "refused" (401 or 403) or "unknown" (anything else: a network error, a timeout, a 5xx).
export async function checkModelKey(key, { baseUrl, fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  let url;
  try { url = `${new URL(String(baseUrl ?? "")).href.replace(/\/+$/, "")}/key`; } catch { return "unknown"; }
  try {
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 || res.status === 403) return "refused";
    if (!res.ok) return "unknown";
    const body = await res.json().catch(() => null);
    return body && typeof body === "object" && body.data && typeof body.data === "object" ? "ok" : "unknown";
  } catch { return "unknown"; }
}

// Whether every model call goes only to zero-data-retention providers: the cell's policy is "zdr" and its model API is
// OpenRouter's (the only one the client sends the routing to).
export function zdrForced(config) {
  const policy = ["zdr", "deny", "none"].includes(config?.modelDataPolicy) ? config.modelDataPolicy : "zdr";
  let host = "";
  try { host = new URL(String(config?.modelBaseUrl ?? "")).hostname; } catch { return false; }
  return policy === "zdr" && (host === "openrouter.ai" || host.endsWith(".openrouter.ai") || config?.testFixture === true);
}

export function isModelChoiceRoute(pathname) {
  return pathname === "/chat/models" || pathname === "/chat/model-key";
}

function send(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(localizeBody(response, value)));
}

// `choices()`: the offered models; `own`: the OwnModelKey; `check(key)`: checkModelKey bound to the cell's API;
// `zdr`: zdrForced(config); `offered`: config.advanced === true (U6).
export async function modelChoiceRoute(request, response, url, { choices, own, check, zdr, offered = false, readJson }) {
  const keyView = () => ({ set: own.isSet(), zdr, offered });
  try {
    if (url.pathname === "/chat/models") {
      if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
      return send(response, 200, { models: choices(), ownKey: keyView() });
    }
    if (request.method === "GET") return send(response, 200, keyView());
    if (request.method === "DELETE") {
      own.remove();
      return send(response, 200, keyView());
    }
    if (request.method === "PUT" || request.method === "POST") {
      if (!offered) return send(response, 403, { error: KEY_NOT_OFFERED_TEXT });
      const body = await readJson(request);
      const key = keyShape(body?.key);
      if (key === null) return send(response, 400, { error: BAD_KEY_TEXT });
      const before = own.version;
      const checked = await check(key);
      if (checked === "refused") return send(response, 400, { error: KEY_REFUSED_TEXT });
      if (checked !== "ok") return send(response, 503, { error: KEY_UNCHECKED_TEXT });
      // A Remove or another key while this one was checked wins: this one is not kept.
      if (own.version !== before) return send(response, 409, { error: KEY_CHANGED_TEXT });
      own.set(key);
      return send(response, 200, keyView());
    }
    return send(response, 405, { error: "method not allowed" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    // Never the error's own words on a 500: they could carry what was posted.
    return send(response, status, { error: status === 500 ? "internal server error" : error.message });
  }
}
