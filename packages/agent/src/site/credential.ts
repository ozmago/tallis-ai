// The customer's own site and store (wp-skills slice 1): the store_credential secret. A JSON file
// { baseUrl, consumerKey, consumerSecret, scope }, mode 600, mounted at /run/secrets/store_credential, or
// (slice 2) stored by the cell when the customer connects their shop from the chat (/data/site/). Only the
// site tool's code reads it (at each call, so a new key is used at once); it never reaches the prompt, a
// history line, an error or a log. Without a key pair the site part (published posts and pages) can still
// be read; this version takes only a read key (scope "read").
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export interface StoreCredential {
  baseUrl: string;                 // normalized: scheme, host, optional port and path, no trailing slash
  consumerKey?: string;            // ck_..., with consumerSecret; absent = no store reads
  consumerSecret?: string;
  scope: "read";
}

export interface CredentialOptions {
  // Test only (the fixture on this machine): an http:// base URL on a loopback address is allowed, on
  // any port. Never set for a customer's site.
  allowLoopbackHttp?: boolean;
}

export class StoreCredentialError extends Error {
  constructor(message: string) { super(message); this.name = "StoreCredentialError"; }
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
export const isLoopbackHost = (hostname: string) => LOOPBACK.has(hostname.toLowerCase());
export const KEY_PATTERN = /^ck_[A-Za-z0-9]{32,64}$/;
export const SECRET_PATTERN = /^cs_[A-Za-z0-9]{32,64}$/;

// The base URL both credentials carry: https (or, test only, http on a loopback address), no user name,
// password, query or fragment, the standard port; normalized without a trailing slash. Messages name the
// field, never its value.
export function parseBaseUrl(value: unknown, name: string, opts: CredentialOptions = {}): string {
  if (typeof value !== "string") throw new StoreCredentialError(`${name} needs baseUrl`);
  let url: URL;
  try { url = new URL(value); } catch { throw new StoreCredentialError("baseUrl is not a URL"); }
  const loopbackHttp = url.protocol === "http:" && opts.allowLoopbackHttp === true && isLoopbackHost(url.hostname);
  if (url.protocol !== "https:" && !loopbackHttp) throw new StoreCredentialError("baseUrl must be https://");
  if (url.username || url.password) throw new StoreCredentialError("baseUrl must not carry a user name or password");
  if (url.search || url.hash) throw new StoreCredentialError("baseUrl must not have a query or fragment");
  if (url.port && url.port !== "443" && !loopbackHttp) throw new StoreCredentialError("baseUrl must use the standard https port");
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

// Checks one credential. Messages name the field, never its value.
export function parseStoreCredential(text: string, opts: CredentialOptions = {}): StoreCredential {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new StoreCredentialError("store_credential is not JSON"); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new StoreCredentialError("store_credential is not an object");
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!["baseUrl", "consumerKey", "consumerSecret", "scope"].includes(k)) throw new StoreCredentialError("store_credential has an unknown field (only baseUrl, consumerKey, consumerSecret and scope are allowed)");
  }
  const base = parseBaseUrl(o.baseUrl, "store_credential", opts);
  const hasKey = o.consumerKey !== undefined || o.consumerSecret !== undefined;
  if (hasKey && (typeof o.consumerKey !== "string" || !KEY_PATTERN.test(o.consumerKey))) throw new StoreCredentialError("consumerKey is not a WooCommerce key (ck_...)");
  if (hasKey && (typeof o.consumerSecret !== "string" || !SECRET_PATTERN.test(o.consumerSecret))) throw new StoreCredentialError("consumerSecret is not a WooCommerce secret (cs_...)");
  if (o.scope !== "read") throw new StoreCredentialError("scope must be \"read\" (this version reads only)");
  return { baseUrl: base, ...(hasKey ? { consumerKey: o.consumerKey as string, consumerSecret: o.consumerSecret as string } : {}), scope: "read" };
}

// The secret file, or null when it is missing or empty (then the site tool is not offered). An invalid
// file throws, naming the field (never its value). The returned reader reads and checks it at each call.
export function storeCredentialFrom(path: string, opts: CredentialOptions = {}): (() => StoreCredential) | null {
  const read = () => readFileSync(path, "utf8").trim();
  try {
    if (!existsSync(path) || !read()) return null;
  } catch {
    return null;
  }
  parseStoreCredential(read(), opts);
  return () => {
    const text = read();
    if (!text) throw new StoreCredentialError("the store_credential file is empty");
    return parseStoreCredential(text, opts);
  };
}

// ------------------------------------------------------------------ site_credential (wp-skills slice 2)
// The site's content: a WordPress Application Password { baseUrl, user, appPassword } of a user who is not
// an Administrator (checked at connect), for reads of drafts, scheduled posts and waiting comments. Only the
// site tool's code reads it, with the store credential's base URL; it never reaches the prompt or a log.
export interface SiteCredential {
  baseUrl: string;
  user: string;                    // the WordPress user login
  appPassword: string;             // 24 letters and digits (WordPress shows it in groups of 4; spaces dropped)
}
export const APP_PASSWORD_PATTERN = /^[A-Za-z0-9]{24}$/;
export const WP_LOGIN_PATTERN = /^[A-Za-z0-9 _.@-]{1,60}$/;

export function parseSiteCredential(text: string, opts: CredentialOptions = {}): SiteCredential {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new StoreCredentialError("site_credential is not JSON"); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new StoreCredentialError("site_credential is not an object");
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!["baseUrl", "user", "appPassword"].includes(k)) throw new StoreCredentialError("site_credential has an unknown field (only baseUrl, user and appPassword are allowed)");
  }
  const base = parseBaseUrl(o.baseUrl, "site_credential", opts);
  if (typeof o.user !== "string" || !WP_LOGIN_PATTERN.test(o.user)) throw new StoreCredentialError("user is not a WordPress user name");
  const password = typeof o.appPassword === "string" ? o.appPassword.replace(/ /g, "") : "";
  if (!APP_PASSWORD_PATTERN.test(password)) throw new StoreCredentialError("appPassword is not a WordPress application password");
  return { baseUrl: base, user: o.user, appPassword: password };
}

// The credentials a cell has: each from the first of its files that exists and is not empty (the one the
// cell stored at connect, then the host's secret mount). Read at each call, so a new or removed key counts
// at once. A file that fails the checks counts as absent (the reason goes to log, by field name only).
// A list, or a function giving the list at each read (a disconnect can turn a mounted key off).
export interface SiteSecretPaths { store: string[] | (() => string[]); content: string[] | (() => string[]) }
export interface SiteSecrets {
  store(): StoreCredential | null;
  content(): SiteCredential | null;
}
export function siteSecretsFrom(paths: SiteSecretPaths, opts: CredentialOptions & { log?: (line: string) => void } = {}): SiteSecrets {
  const first = <T>(list: string[], parse: (text: string) => T): T | null => {
    for (const path of list) {
      let text = "";
      try { text = existsSync(path) ? readFileSync(path, "utf8").trim() : ""; } catch { text = ""; }
      if (!text) continue;
      try { return parse(text); } catch (error) {
        opts.log?.(`site credential ignored: ${error instanceof StoreCredentialError ? error.message : "it cannot be read"}`);
        return null;
      }
    }
    return null;
  };
  return {
    store: () => first(typeof paths.store === "function" ? paths.store() : paths.store, (t) => parseStoreCredential(t, opts)),
    content: () => first(typeof paths.content === "function" ? paths.content() : paths.content, (t) => parseSiteCredential(t, opts)),
  };
}

// Connections lane (review f3): which credential a check was made with, so a check of an older key never counts for a
// newer one. A short one-way hash of the site and the secret; it cannot give the secret back.
export function credentialFingerprint(c: StoreCredential | SiteCredential): string {
  const secret = "appPassword" in c ? `${c.baseUrl}|${c.user}|${c.appPassword}` : `${c.baseUrl}|${c.consumerKey ?? ""}|${c.consumerSecret ?? ""}`;
  return createHash("sha256").update(secret).digest("hex").slice(0, 16);
}
