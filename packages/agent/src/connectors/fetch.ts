// mcp-client lane: the one fetch every connector request uses (the MCP calls, the sign-in discovery, the token and
// revoke calls). An app's address is the customer's or a server's word, so each request goes to a public https
// address only, checked and pinned like webFetch (OpenClaw's SSRF guard): a private, internal or metadata address is
// refused, and the connection goes only to the addresses checked. Redirects are not followed. A fixture cell may
// allow loopback http (tests only). Answers are capped in size.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { resolvePinnedHostname, SsrFBlockedError, type LookupFn } from "../web/openclaw/ssrf.ts";

export const CONNECTOR_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
// A backstop past the SDK's own request timeout (client.ts CONNECTOR_CALL_TIMEOUT_MS, 60 s), never before it.
export const CONNECTOR_TIMEOUT_MS = 75_000;

export class ConnectorAddressError extends Error {
  readonly code = "blocked_address";
  constructor(message: string) { super(message); this.name = "ConnectorAddressError"; }
}

export interface ConnectorFetchOptions {
  allowLoopback?: boolean;         // a fixture cell only
  lookupFn?: LookupFn;             // tests
  maxResponseBytes?: number;
  timeoutMs?: number;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Throws unless the address may be used for a connector: https on a public host, or loopback http in a fixture cell.
export function checkConnectorUrl(raw: string | URL, allowLoopback = false): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ConnectorAddressError("This is not a web address."); }
  if (url.username || url.password) throw new ConnectorAddressError("The address may not carry a user name or password.");
  if (allowLoopback && url.protocol === "http:" && LOOPBACK.has(url.hostname)) return url;
  if (url.protocol !== "https:") throw new ConnectorAddressError("Only https addresses can be connected.");
  return url;
}

function toHeaders(res: IncomingMessage): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) h.append(k, one);
  }
  return h;
}

async function bodyBytes(body: unknown): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  return Buffer.from(await new Response(body as BodyInit).arrayBuffer());
}

export function connectorFetch(opts: ConnectorFetchOptions = {}): typeof fetch {
  const max = opts.maxResponseBytes ?? CONNECTOR_MAX_RESPONSE_BYTES;
  return (async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    const req = input instanceof Request ? input : null;
    const url = checkConnectorUrl(req ? req.url : input instanceof URL ? input.href : String(input), opts.allowLoopback === true);
    const method = (init.method ?? req?.method ?? "GET").toUpperCase();
    const headers = new Headers(req?.headers);
    for (const [k, v] of new Headers(init.headers)) headers.set(k, v);
    const body = await bodyBytes(init.body ?? (req && method !== "GET" && method !== "HEAD" ? await req.arrayBuffer() : undefined));
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? CONNECTOR_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    signal.throwIfAborted();
    const loopback = opts.allowLoopback === true && url.protocol === "http:";
    let lookup: LookupFunction | undefined;
    if (!loopback) {
      try {
        lookup = (await resolvePinnedHostname(url.hostname, { ...(opts.lookupFn ? { lookupFn: opts.lookupFn } : {}), signal })).lookup as unknown as LookupFunction;
      } catch (error) {
        if (error instanceof SsrFBlockedError) throw new ConnectorAddressError("This address points at a private or internal network; only public apps can be connected.");
        throw error;
      }
    }
    const outgoing: Record<string, string> = {};
    for (const [k, v] of headers) outgoing[k] = v;
    if (body) outgoing["content-length"] = String(body.length);
    return await new Promise<Response>((resolve, reject) => {
      const send = loopback ? httpRequest : httpsRequest;
      const r = send(url, { method, headers: outgoing, signal, ...(lookup ? { lookup } : {}) }, (res) => {
        let seen = 0;
        res.on("data", (chunk: Buffer) => {
          seen += chunk.length;
          if (seen > max) res.destroy(new Error("The app's answer is too large."));
        });
        const status = res.statusCode ?? 502;
        const nullBody = status === 204 || status === 304 || method === "HEAD";
        if (nullBody) res.resume();
        resolve(new Response(nullBody ? null : (Readable.toWeb(res) as ReadableStream), { status, statusText: res.statusMessage ?? "", headers: toHeaders(res) }));
      });
      r.on("error", reject);
      if (body) r.end(body); else r.end();
    });
  }) as typeof fetch;
}
