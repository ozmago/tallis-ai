// One read-only page load: GET only, no cookies, no body sent, a time limit and a size limit, redirects followed by
// hand so each hop is checked again (same rules, same address guard). Never fetch() here: its lookup cannot be guarded.
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";

import { isPublicAddress } from "./address.ts";

export const USER_AGENT_TOKEN = "TallisCheck";
export const USER_AGENT = `Mozilla/5.0 (compatible; ${USER_AGENT_TOKEN}/1; read-only site check)`;

export interface LoadOptions {
  timeoutMs: number;
  maxBytes: number;
  maxRedirects?: number;                     // default 5
  allowAddress?: (address: string) => boolean;   // default: public addresses only (tests allow loopback)
  follow?: (next: URL) => boolean;           // false: stop at this redirect (another site, or a page the caller has)
}

export interface Loaded {
  url: string;                 // the asked address
  finalUrl: string;            // after redirects
  status: number;              // 0 when no answer (refused, timed out, blocked address)
  error?: string;              // why there was no answer
  contentType: string;
  body: string;                // text bodies only, cut at maxBytes
  ms: number;                  // from the first request to the last byte of the final answer
  bytes: number;
  redirects: string[];
}

export class BlockedAddress extends Error {}
export const NOT_FOLLOWED = "redirect not followed";

function guardedLookup(allow: (a: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 4);
      const list = (addresses as unknown as LookupAddress[]).filter((a) => allow(a.address));
      if (!list.length) return callback(new BlockedAddress(`${hostname}: not a public address`), "", 4);
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

function once(url: URL, opts: LoadOptions, allow: (a: string) => boolean, deadline: number): Promise<{ res: IncomingMessage; body: Buffer; cut: boolean }> {
  return new Promise((resolveOnce, rejectOnce) => {
    // A hard deadline, not an idle timeout: a site dripping one byte at a time cannot hold the check past its budget.
    let settled = false;
    const timer = setTimeout(() => req.destroy(new Error("timed out")), Math.max(1, deadline - Date.now()));
    const resolve = (v: { res: IncomingMessage; body: Buffer; cut: boolean }) => { if (!settled) { settled = true; clearTimeout(timer); resolveOnce(v); } };
    const reject = (e: Error) => { if (!settled) { settled = true; clearTimeout(timer); rejectOnce(e); } };
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (/^[\d.]+$|:/.test(literal) && !allow(literal)) return reject(new BlockedAddress(`${literal}: not a public address`));
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method: "GET",
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5", "accept-encoding": "identity" },
      lookup: guardedLookup(allow),
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let cut = false;
      res.on("data", (c: Buffer) => {
        if (cut) return;
        size += c.length;
        chunks.push(c);
        if (size >= opts.maxBytes) { cut = true; res.destroy(); resolve({ res, body: Buffer.concat(chunks).subarray(0, opts.maxBytes), cut }); }
      });
      res.on("end", () => resolve({ res, body: Buffer.concat(chunks), cut }));
      res.on("error", (e) => (cut ? undefined : reject(e)));
      res.on("close", () => { if (!cut && !res.complete) reject(new Error("timed out")); });
    });
    req.on("error", reject);
    req.end();
  });
}

export async function load(address: string, opts: LoadOptions): Promise<Loaded> {
  const allow = opts.allowAddress ?? isPublicAddress;
  const started = Date.now();
  const deadline = started + opts.timeoutMs;
  const redirects: string[] = [];
  let url = new URL(address);
  const result = (fields: Partial<Loaded>): Loaded => ({
    url: address, finalUrl: url.href, status: 0, contentType: "", body: "", ms: Date.now() - started, bytes: 0, redirects, ...fields,
  });
  for (let hop = 0; ; hop++) {
    if (url.protocol !== "http:" && url.protocol !== "https:") return result({ error: "not a web address" });
    if (url.username || url.password) return result({ error: "address carries a password" });
    let got;
    try {
      got = await once(url, opts, allow, deadline);
    } catch (e) {
      return result({ error: e instanceof BlockedAddress ? "blocked address" : (e as Error).message || "no answer" });
    }
    const { res, body } = got;
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (status >= 300 && status < 400 && location) {
      if (hop >= (opts.maxRedirects ?? 5)) return result({ status, error: "too many redirects" });
      let next: URL;
      try { next = new URL(location, url); } catch { return result({ status, error: "bad redirect" }); }
      if (opts.follow && !opts.follow(next)) return result({ status, redirects: [...redirects, next.href], error: NOT_FOLLOWED });
      url = next;
      redirects.push(url.href);
      continue;
    }
    const contentType = String(res.headers["content-type"] ?? "");
    const text = /^(text\/|application\/(xhtml\+xml|xml|json|ld\+json))/i.test(contentType) || !contentType;
    return result({ status, contentType, body: text ? body.toString("utf8") : "", bytes: body.length });
  }
}
