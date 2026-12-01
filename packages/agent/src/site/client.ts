// One GET to the customer's own site (wp-skills slice 1). The only request this folder can make: the
// method is the literal "GET" below and no caller can pass another. The address is the credential's base
// URL plus a path this folder builds; the host is resolved once and checked against the private-address
// rules (OpenClaw's pinned lookup, ../web/openclaw/ssrf.ts), and the connection goes only to the checked
// addresses. Redirects are not followed (a redirect would carry the key to another address). The key is
// sent as basic auth, or in the query string on the one retry after a host stripped the header.
import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";
import { resolvePinnedHostname, SsrFBlockedError, type LookupFn, type PinnedHostname } from "../web/openclaw/ssrf.ts";
import { isLoopbackHost } from "./credential.ts";

export const SITE_TIMEOUT_MS = 20_000;
export const SITE_MAX_RESPONSE_BYTES = 3_000_000;

export interface SiteResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

// The HTTP layer (tests inject one). It has no method parameter: every request is a GET.
export type SiteTransport = (url: URL, pinned: PinnedHostname | null, opts: { headers: Record<string, string>; signal: AbortSignal }) => Promise<SiteResponse>;

export const getTransport: SiteTransport = (url, pinned, opts) =>
  new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: opts.headers,
        ...(pinned ? { lookup: pinned.lookup } : {}),
        agent: false,
        signal: opts.signal,
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
    );
    req.on("error", reject);
    req.end();
  });

export class SiteRequestError extends Error {
  readonly code: "blocked_address" | "site_redirected" | "too_large" | "not_json" | "timeout" | "network";
  constructor(code: SiteRequestError["code"], message: string) { super(message); this.name = "SiteRequestError"; this.code = code; }
}

export interface SiteGetResult { status: number; json: unknown; headers: Record<string, string | string[] | undefined> }

export interface SiteGetOptions {
  transport?: SiteTransport;
  lookupFn?: LookupFn;
  timeoutMs?: number;
  allowLoopbackHttp?: boolean;     // test only: the fixture on this machine
}

const header = (h: SiteResponse["headers"], name: string) => { const v = h[name]; return Array.isArray(v) ? v[0] : v; };

async function readJson(res: SiteResponse): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of res.body) {
      const buf = chunk as Buffer;
      total += buf.byteLength;
      if (total > SITE_MAX_RESPONSE_BYTES) throw new SiteRequestError("too_large", "the site's answer is too large");
      chunks.push(buf);
    }
  } finally {
    res.body.destroy();
  }
  const text = Buffer.concat(chunks).toString("utf8").replace(/^﻿/, "");
  try {
    return JSON.parse(text);
  } catch {
    // Some sites print a notice before the JSON; take the JSON that follows it.
    const at = text.search(/[[{]/);
    if (at > 0) { try { return JSON.parse(text.slice(at)); } catch { /* below */ } }
    throw new SiteRequestError("not_json", "the site did not answer with JSON");
  }
}

// GET url with the given headers. The caller builds url from the credential's base URL.
export async function siteGet(url: URL, headers: Record<string, string>, o: SiteGetOptions = {}): Promise<SiteGetResult> {
  const loopback = o.allowLoopbackHttp === true && isLoopbackHost(url.hostname);
  let pinned: PinnedHostname | null = null;
  const signal = AbortSignal.timeout(o.timeoutMs ?? SITE_TIMEOUT_MS);
  try {
    if (!loopback) pinned = await resolvePinnedHostname(url.hostname, { ...(o.lookupFn ? { lookupFn: o.lookupFn } : {}), signal });
  } catch (error) {
    if (error instanceof SsrFBlockedError) throw new SiteRequestError("blocked_address", "the site's address is a private or internal network address");
    if ((error as Error).name === "TimeoutError" || (error as Error).name === "AbortError") throw new SiteRequestError("timeout", "the site's name did not resolve in time");
    throw new SiteRequestError("network", "the site's name could not be resolved");
  }
  let res: SiteResponse;
  try {
    res = await (o.transport ?? getTransport)(url, pinned, { headers, signal });
  } catch (error) {
    const timedOut = (error as Error).name === "TimeoutError" || (error as Error).name === "AbortError";
    throw new SiteRequestError(timedOut ? "timeout" : "network", timedOut ? "the site did not answer in time" : "the site could not be reached");
  }
  if (res.status >= 300 && res.status < 400) {
    res.body.destroy();
    throw new SiteRequestError("site_redirected", "the site answered with a redirect");
  }
  const type = (header(res.headers, "content-type") ?? "").toLowerCase();
  if (!type.includes("json") && res.status < 300) {
    res.body.destroy();
    throw new SiteRequestError("not_json", "the site did not answer with JSON");
  }
  let json: unknown = null;
  try {
    json = await readJson(res);
  } catch (error) {
    if (res.status < 300 || (error as SiteRequestError).code === "too_large") throw error;
  }
  return { status: res.status, json, headers: res.headers };
}
