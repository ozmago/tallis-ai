// The read-only check of a WooCommerce key (wp-skills slice 2; Jev probe_post 0.96). The only request in the
// agent package that is not a GET, kept out of ../site/ (whose code is GET-only by test): one POST with no
// body to a fixed route that does not exist, /wp-json/wc/v3/tallis-read-only-check. WooCommerce checks a
// key's permissions before it looks for the route (WC_REST_Authentication::check_user_permissions on
// rest_pre_dispatch), so:
//   - a read key gets 401 woocommerce_rest_authentication_error ("does not have write permissions");
//   - a key that can write gets 404 rest_no_route;
//   - anything else is "unknown" (the connect refuses the key: fail closed).
// Nothing on the shop can change: the route does not exist and the request carries no body. The address is
// the checked base URL plus that fixed path; the host is resolved once and pinned (OpenClaw's lookup, as in
// ../site/client.ts); redirects are not followed.
import http from "node:http";
import https from "node:https";
import { resolvePinnedHostname, type LookupFn, type PinnedHostname } from "../web/openclaw/ssrf.ts";
import { isLoopbackHost, type StoreCredential } from "../site/credential.ts";
import type { SiteResponse } from "../site/client.ts";

export const PROBE_ROUTE = "wc/v3/tallis-read-only-check";
export type ProbeResult = "read_only" | "can_write" | "unknown";
export type ProbeTransport = (url: URL, pinned: PinnedHostname | null, opts: { headers: Record<string, string>; signal: AbortSignal }) => Promise<SiteResponse>;

const probeTransport: ProbeTransport = (url, pinned, opts) =>
  new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: { ...opts.headers, "content-length": "0" },
        ...(pinned ? { lookup: pinned.lookup } : {}),
        agent: false,
        signal: opts.signal,
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
    );
    req.on("error", reject);
    req.end();
  });

async function smallJson(res: SiteResponse): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of res.body) {
      total += (chunk as Buffer).byteLength;
      if (total > 64 * 1024) return null;
      chunks.push(chunk as Buffer);
    }
  } finally {
    res.body.destroy();
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return null; }
}

export interface ProbeOptions {
  queryAuth: boolean;              // the host strips the Authorization header: the key goes in the query
  transport?: ProbeTransport;      // tests
  lookupFn?: LookupFn;             // tests
  timeoutMs?: number;
  allowLoopbackHttp?: boolean;     // test only: the fixture on this machine
}

export async function probeWriteAccess(cred: StoreCredential, o: ProbeOptions): Promise<ProbeResult> {
  if (!cred.consumerKey || !cred.consumerSecret) return "unknown";
  const url = new URL(`${cred.baseUrl}/wp-json/${PROBE_ROUTE}`);
  const headers: Record<string, string> = { accept: "application/json", "user-agent": "Tallis-connect/1" };
  if (o.queryAuth) {
    url.searchParams.set("consumer_key", cred.consumerKey);
    url.searchParams.set("consumer_secret", cred.consumerSecret);
  } else {
    headers.authorization = `Basic ${Buffer.from(`${cred.consumerKey}:${cred.consumerSecret}`).toString("base64")}`;
  }
  const signal = AbortSignal.timeout(o.timeoutMs ?? 15_000);
  try {
    const loopback = o.allowLoopbackHttp === true && isLoopbackHost(url.hostname);
    const pinned = loopback ? null : await resolvePinnedHostname(url.hostname, { ...(o.lookupFn ? { lookupFn: o.lookupFn } : {}), signal });
    const res = await (o.transport ?? probeTransport)(url, pinned, { headers, signal });
    const json = await smallJson(res) as { code?: unknown } | null;
    const code = json && typeof json.code === "string" ? json.code : "";
    if (res.status === 401 && code === "woocommerce_rest_authentication_error") return "read_only";
    if (res.status === 404 && code === "rest_no_route") return "can_write";
    return "unknown";
  } catch {
    return "unknown";
  }
}
