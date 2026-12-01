// The connect checks (wp-skills slice 2), run by the cell when the customer connects their shop from the
// chat. Reads go through ../site/client.ts (GET only, the host resolved once and pinned against private and
// internal addresses, no redirects); the one write-access check is ./probe.ts. Every refusal carries a code
// and a sentence for the customer; neither ever holds a key, a secret or a password.
//
//   normalizeShopAddress  what the customer typed -> an https base URL (or a refusal)
//   discoverSite          a WordPress site with WooCommerce's REST routes at that address, whose own home
//                         address is that address; where its Application Password approval page is
//   checkStoreKey         the key reads this site, the site says it is the one typed, and it cannot write
//   checkAppPassword      the password reads this site's content as a user who is not an Administrator
import { siteGet, SiteRequestError, type SiteGetOptions, type SiteGetResult } from "../site/client.ts";
import { isLoopbackHost, parseBaseUrl, StoreCredentialError, type SiteCredential, type StoreCredential } from "../site/credential.ts";
import { probeWriteAccess, type ProbeTransport } from "./probe.ts";

export type ConnectCode =
  | "bad_address" | "blocked_address" | "unreachable" | "site_redirected" | "not_wordpress" | "no_woocommerce"
  | "other_site" | "key_refused" | "key_blocked" | "can_write" | "scope_unknown"
  | "content_refused" | "administrator" | "too_powerful" | "too_weak" | "no_app_passwords" | "superseded";

export class ConnectRefusal extends Error {
  readonly code: ConnectCode;
  constructor(code: ConnectCode, message: string) { super(message); this.name = "ConnectRefusal"; this.code = code; }
}

export interface ConnectCheckOptions extends SiteGetOptions {
  probeTransport?: ProbeTransport;   // tests
}

const getOpts = (o: ConnectCheckOptions): SiteGetOptions => ({
  ...(o.transport ? { transport: o.transport } : {}), ...(o.lookupFn ? { lookupFn: o.lookupFn } : {}),
  timeoutMs: o.timeoutMs ?? 15_000, ...(o.allowLoopbackHttp ? { allowLoopbackHttp: true } : {}),
});
const errCode = (json: unknown): string => (json && typeof json === "object" && typeof (json as { code?: unknown }).code === "string" ? (json as { code: string }).code : "");
const HEADERS = { accept: "application/json", "user-agent": "Tallis-connect/1" };

// The address as the customer typed it: a scheme is added when missing; https only (the fixture's loopback
// http only with the test flag); no user name, password, query, fragment or port other than 443.
export function normalizeShopAddress(input: unknown, o: { allowLoopbackHttp?: boolean } = {}): string {
  const text = typeof input === "string" ? input.trim() : "";
  if (!text || text.length > 300) throw new ConnectRefusal("bad_address", "Type your site's address, the one your browser shows on its home page.");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  try {
    return parseBaseUrl(withScheme, "address", o);
  } catch (error) {
    const why = error instanceof StoreCredentialError ? error.message.replace(/^baseUrl/, "the address") : "the address is not a web address";
    throw new ConnectRefusal("bad_address", `That address cannot be used: ${why}. Type your shop's https address, the one your browser shows on its home page.`);
  }
}

function requestRefusal(error: unknown): ConnectRefusal {
  if (error instanceof SiteRequestError) {
    switch (error.code) {
      case "blocked_address": return new ConnectRefusal("blocked_address", "That address points to a private or internal network, so Tallis does not connect to it. Use your shop's public address.");
      case "site_redirected": return new ConnectRefusal("site_redirected", "Your site sent Tallis to another address. Open your shop in a browser and type the address it shows (with or without www).");
      case "not_json": return new ConnectRefusal("not_wordpress", "Tallis could not find WordPress's data at that address. A security plugin or a maintenance page may be in the way.");
      case "timeout": case "network": case "too_large": return new ConnectRefusal("unreachable", "Tallis could not reach your site. Check the address and try again in a minute.");
    }
  }
  return new ConnectRefusal("unreachable", "Tallis could not reach your site. Check the address and try again in a minute.");
}

async function get(url: URL, headers: Record<string, string>, o: ConnectCheckOptions): Promise<SiteGetResult> {
  try { return await siteGet(url, headers, getOpts(o)); } catch (error) { throw requestRefusal(error); }
}

// The site's own idea of its address, compared with the one typed (scheme, host and path; case of the host
// and a trailing slash ignored).
function sameSite(base: string, other: unknown, o: { allowLoopbackHttp?: boolean }): boolean {
  if (typeof other !== "string" || !other) return false;
  try {
    const a = new URL(base); const b = new URL(other);
    const path = (u: URL) => u.pathname.replace(/\/+$/, "");
    const loopback = o.allowLoopbackHttp === true && isLoopbackHost(a.hostname);
    return a.protocol === b.protocol && a.host.toLowerCase() === b.host.toLowerCase() && path(a) === path(b) && (a.protocol === "https:" || loopback);
  } catch { return false; }
}

export interface SiteFacts {
  baseUrl: string;
  siteUrl: string;                  // where WordPress's own files are (the index's url; the home's install)
  woocommerce: boolean;
  appPasswordsUrl: string | null;   // the site's authorize-application.php, under <siteUrl>/wp-admin/, or null
}

// An address without a trailing slash, for comparing (review WP2-011: bound to the path, not only the origin).
export const sitePath = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try { const u = new URL(value); return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`; } catch { return null; }
};

// A WordPress site with WooCommerce's REST routes whose home is the address typed. The index is read with
// _fields, so a large site's route list is not downloaded.
export async function discoverSite(baseUrl: string, o: ConnectCheckOptions = {}): Promise<SiteFacts> {
  const url = new URL(`${baseUrl}/wp-json/`);
  url.searchParams.set("_fields", "name,url,home,namespaces,authentication");
  const r = await get(url, HEADERS, o);
  if (r.status === 404 || r.status === 401 || r.status === 403 || !r.json || typeof r.json !== "object" || !Array.isArray((r.json as { namespaces?: unknown }).namespaces)) {
    throw new ConnectRefusal("not_wordpress", "Tallis could not find WordPress's data at that address. Check the address; if your site's permalinks are set to Plain, set them to Post name in Settings > Permalinks.");
  }
  if (r.status >= 300) throw new ConnectRefusal("unreachable", "Your site did not answer as expected. Try again in a minute.");
  const index = r.json as { home?: unknown; url?: unknown; namespaces: unknown[]; authentication?: Record<string, { endpoints?: { authorization?: unknown } }> };
  if (!sameSite(baseUrl, index.home, o)) {
    throw new ConnectRefusal("other_site", "Your site says its home address is different from the one you typed. Open your shop in a browser and type the address it shows.");
  }
  const woocommerce = index.namespaces.includes("wc/v3");
  // WordPress's own files: the index's url, on the same origin as the home (else the home itself).
  const installed = sitePath(index.url);
  const siteUrl = installed && new URL(installed).origin === new URL(baseUrl).origin ? installed : baseUrl;
  let appPasswordsUrl: string | null = null;
  const auth = index.authentication?.["application-passwords"]?.endpoints?.authorization;
  if (typeof auth === "string") {
    try {
      const a = new URL(auth);
      const clean = `${a.origin}${a.pathname}`;
      if (!a.username && !a.password && clean === `${siteUrl}/wp-admin/authorize-application.php`) appPasswordsUrl = clean;
    } catch { /* none */ }
  }
  return { baseUrl, siteUrl, woocommerce, appPasswordsUrl };
}

// The key reads the shop, the shop says it is the address typed, and the key cannot write. Returns whether
// the host needs the key in the query (it strips the Authorization header).
export async function checkStoreKey(cred: StoreCredential, o: ConnectCheckOptions = {}): Promise<{ queryAuth: boolean }> {
  if (!cred.consumerKey || !cred.consumerSecret) throw new ConnectRefusal("key_refused", "Tallis did not get a key from your shop. Connect again.");
  const url = new URL(`${cred.baseUrl}/wp-json/wc/v3/system_status`);
  url.searchParams.set("_fields", "environment");
  let queryAuth = false;
  let r = await get(url, { ...HEADERS, authorization: `Basic ${Buffer.from(`${cred.consumerKey}:${cred.consumerSecret}`).toString("base64")}` }, o);
  if (r.status === 401 && errCode(r.json) === "woocommerce_rest_cannot_view") {
    const q = new URL(url);
    q.searchParams.set("consumer_key", cred.consumerKey);
    q.searchParams.set("consumer_secret", cred.consumerSecret);
    r = await get(q, HEADERS, o);
    queryAuth = true;
  }
  if (r.status === 401 || r.status === 403) {
    throw new ConnectRefusal(queryAuth ? "key_blocked" : "key_refused", queryAuth
      ? "Your host blocks the key Tallis needs. Ask your host to pass the Authorization header to WordPress, or contact Tallis."
      : "Your shop refused the key. Connect again; if it keeps failing, make a Read key by hand (see the steps below).");
  }
  if (r.status !== 200 || !r.json || typeof r.json !== "object") throw new ConnectRefusal("unreachable", "Your shop did not answer as expected. Try again in a minute.");
  const env = (r.json as { environment?: { home_url?: unknown; site_url?: unknown } }).environment ?? {};
  if (!sameSite(cred.baseUrl, env.home_url, o)) {
    throw new ConnectRefusal("other_site", "This key belongs to a shop at another address than the one you typed. Connect again from your shop's own address.");
  }
  const scope = await probeWriteAccess(cred, { queryAuth, ...(o.probeTransport ? { transport: o.probeTransport } : {}), ...(o.lookupFn ? { lookupFn: o.lookupFn } : {}), ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}), ...(o.allowLoopbackHttp ? { allowLoopbackHttp: true } : {}) });
  if (scope === "can_write") {
    throw new ConnectRefusal("can_write", "This key can change your shop, and Tallis only takes read keys for now. Tallis did not keep it. In WooCommerce > Settings > Advanced > REST API, revoke it and make one with the permission Read.");
  }
  if (scope !== "read_only") {
    throw new ConnectRefusal("scope_unknown", "Tallis could not confirm that this key only reads, so it did not keep it. Try again in a minute; a security plugin may be in the way.");
  }
  return { queryAuth };
}

// The content password reads this site as a user who is not an Administrator (an Application Password
// carries its user's whole role, so an Administrator's could do anything). Returns the user's roles.
export async function checkAppPassword(cred: SiteCredential, o: ConnectCheckOptions = {}): Promise<{ roles: string[] }> {
  const url = new URL(`${cred.baseUrl}/wp-json/wp/v2/users/me`);
  url.searchParams.set("context", "edit");
  url.searchParams.set("_fields", "id,roles,capabilities");
  const r = await get(url, { ...HEADERS, authorization: `Basic ${Buffer.from(`${cred.user}:${cred.appPassword}`).toString("base64")}` }, o);
  if (r.status === 401 || r.status === 403) {
    throw new ConnectRefusal("content_refused", "Your site refused the password. A security plugin may turn application passwords off; check it, or contact Tallis.");
  }
  if (r.status !== 200 || !r.json || typeof r.json !== "object") throw new ConnectRefusal("unreachable", "Your site did not answer as expected. Try again in a minute.");
  const me = r.json as { roles?: unknown; capabilities?: unknown };
  const roles = Array.isArray(me.roles) ? me.roles.filter((x): x is string => typeof x === "string") : [];
  const caps = me.capabilities && typeof me.capabilities === "object" && !Array.isArray(me.capabilities) ? me.capabilities as Record<string, unknown> : null;
  const revoke = " Then revoke the password Tallis just made: Users > Profile > Application Passwords, Revoke next to Tallis.";
  const editorInstead = " In WordPress, make a user with the role Editor for Tallis, sign in as that user, and connect again.";
  if (roles.includes("administrator") || caps?.manage_options === true || caps?.activate_plugins === true) {
    throw new ConnectRefusal("administrator", `This password belongs to an Administrator, who can change everything on your site, so Tallis did not keep it.${editorInstead}${revoke}`);
  }
  // Review WP2-008: positive evidence only. The user reads drafts and comments (edit_posts,
  // moderate_comments) and can manage nothing else: no users, plugins, themes, settings, updates, and no shop
  // (a Shop Manager's password could change orders and products through the REST API).
  if (!caps || roles.length === 0) throw new ConnectRefusal("unreachable", `Your site did not say what this user may do, so Tallis did not keep the password.${revoke}`);
  const tooMuch = TOO_POWERFUL.filter((c) => caps[c] === true);
  if (tooMuch.length > 0) {
    throw new ConnectRefusal("too_powerful", `This password's user can change more than posts and comments (for example the shop or other users), so Tallis did not keep it.${editorInstead}${revoke}`);
  }
  if (caps.edit_posts !== true || caps.moderate_comments !== true) {
    throw new ConnectRefusal("too_weak", `This password's user cannot see drafts and waiting comments.${editorInstead}${revoke}`);
  }
  return { roles };
}

// Capabilities a content password must not carry (checked on WordPress's own answer for the user).
export const TOO_POWERFUL = [
  "manage_options", "activate_plugins", "install_plugins", "edit_plugins", "delete_plugins", "update_plugins",
  "install_themes", "edit_themes", "switch_themes", "update_core", "edit_users", "create_users", "delete_users",
  "promote_users", "remove_users", "manage_network", "manage_sites", "manage_woocommerce",
];
