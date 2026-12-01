// Lane post-once (2026-10-14, P0): the one claimed request of an approved outward action reaches the site at most once.
//
// When a site keeps a POST and then closes the connection with no answer, Chromium sends the same POST again by itself
// if that connection was a reused keep-alive one (HttpNetworkTransaction::ShouldResendRequest). The resend happens
// below every interception layer: page.route and CDP Fetch each see one request while the site gets two. No Chromium
// switch, feature or CDP call turns it off or forces a fresh connection (tried: cache, offline and network-state
// emulation, security and storage resets). So the gate sends the claimed request itself, here: one new socket that is
// never pooled, never retried and never redirected, then hands the site's answer to the page (route.fulfill). Any
// failure after the request may have been written is the caller's "unknown"; nothing here tries again.
// (Jev post-once pick: A 0.48, own sender B 0.25, confidence 0.31, own call; Codex: B, for the pinned address.)
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync, inflateRawSync } from "node:zlib";
import { getDomain } from "tldts";

export interface OnceRequest { url: string; method: string; headers: Record<string, string>; body: Buffer | null }
// cut: the status and headers came, then the body stopped; body is then empty.
export interface OnceAnswer { status: number; headers: Record<string, string>; body: Buffer; cut?: true }
// lookup: where the host name may connect (the cell pins it to the public addresses it checked); absent: Node's own.
// written: called once the request has been handed to the socket (before any answer).
export interface OnceOptions { cookie?: string; lookup?: LookupFunction; timeoutMs?: number; written?: () => void; signal?: AbortSignal }

// Set by this sender, or about the connection: never copied from the page's request.
const OWN = new Set(["host", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "content-length", "cookie", "accept-encoding", "te", "upgrade", "expect"]);
// About the body's encoding on the wire: the page gets the decoded body.
const WIRE = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);

export function sendOnce(req: OnceRequest, o: OnceOptions = {}): Promise<OnceAnswer> {
  const u = new URL(req.url);
  if (u.protocol !== "https:" && u.protocol !== "http:") return Promise.reject(new Error(`not a web request: ${u.protocol}`));
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (!k.startsWith(":") && !OWN.has(k.toLowerCase())) headers[k] = v;
  headers["accept-encoding"] = "gzip, deflate, br";
  headers.connection = "close";
  if (o.cookie) headers.cookie = o.cookie;
  if (req.body) headers["content-length"] = String(req.body.length);
  const send = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<OnceAnswer>((resolve, reject) => {
    let done = false;
    // One deadline for the whole answer (Codex review 4: a socket timeout alone never fires on a trickle).
    const deadline = setTimeout(() => r.destroy(new Error("no whole answer in time")), o.timeoutMs ?? 60_000);
    const settle = (answer: OnceAnswer | Error) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      if (answer instanceof Error) reject(answer); else resolve(answer);
    };
    // The status and headers came, then the body stopped (a drop, the deadline, too large): through Chromium the page
    // saw that status and then a failed body. The answer says so (cut), with an empty body: what arrived could read as a
    // whole answer the site never finished (Codex review round 2), and route.fulfill cannot fail a body part way.
    let res: IncomingMessage | undefined;
    const chunks: Buffer[] = [];
    const cut = (e: Error) => {
      if (!res) { settle(e); return; }
      settle({ status: res.statusCode ?? 0, headers: answerHeaders(res.headers), body: Buffer.alloc(0), cut: true });
    };
    // agent: false is one new socket for this request alone: nothing reused, so nothing a stack could resend.
    const r = send(u, { method: req.method, headers, agent: false, ...(o.signal ? { signal: o.signal } : {}), ...(o.lookup ? { lookup: o.lookup } : {}) }, (got) => {
      res = got;
      let size = 0;
      got.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_WIRE) { r.destroy(new Error("the answer is too large")); return; }
        chunks.push(c);
      });
      got.on("error", cut);
      got.on("aborted", () => cut(new Error("the answer was cut off")));
      got.on("end", () => {
        if (!got.complete) { cut(new Error("the answer was cut off")); return; }
        let body: Buffer;
        try { body = decoded(Buffer.concat(chunks), got.headers["content-encoding"]); } catch (e) { cut(e as Error); return; }
        settle({ status: got.statusCode ?? 0, headers: answerHeaders(got.headers), body });
      });
    });
    r.on("error", cut);
    r.end(req.body ?? undefined, () => o.written?.());
  });
}

// What the site may send back (on the wire, and once decoded): an outward step's answer is small.
const MAX_WIRE = 32 * 1024 * 1024;
const MAX_DECODED = 64 * 1024 * 1024;

// Why the body Playwright gives may not be the whole body, or undefined. Playwright joins Chromium's post data entries
// and gives a file the page streams from disk as nothing (checked: a disk file's multipart part arrives empty; a file
// or Blob built in the page, as web.upload sets it, arrives whole). Such a request is not sent at all.
export function bodyIncomplete(method: string, headers: Record<string, string>, body: Buffer | null): string | undefined {
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) return undefined;
  const type = headers["content-type"] ?? "";
  if (!body) return type ? "a body the browser does not show" : undefined;
  const boundary = /^multipart\/form-data;.*\bboundary="?([^";]+)"?/i.exec(type)?.[1];
  if (!boundary) return undefined;
  for (const part of body.toString("latin1").split(`--${boundary}`)) {
    const split = part.indexOf("\r\n\r\n");
    if (split < 0) continue;
    const head = part.slice(0, split);
    const named = /filename="([^"]*)"/i.exec(head)?.[1];
    // An empty file field (filename="") is a form's unchosen file: nothing missing.
    if (named && part.slice(split + 4).replace(/\r\n$/, "") === "") return "a file part with no bytes (a file from disk)";
  }
  return undefined;
}

// The Cookie header the browser would send for this request, from the context's cookies (Codex review 1): a request to
// another site than the tab's top page gets only SameSite=None cookies, and a partitioned cookie only under its own
// top-level site. Not knowable here: a page's fetch with credentials "omit" (it still gets the cookies).
export function cookieHeader(cookies: { name: string; value: string; sameSite?: string; partitionKey?: string }[], url: string, topUrl: string): string {
  const req = schemefulSite(url);
  const top = schemefulSite(topUrl);
  return cookies
    .filter((c) => (req === top || c.sameSite === "None") && (!c.partitionKey || c.partitionKey === top))
    .map((c) => `${c.name}=${c.value}`).join("; ");
}

function schemefulSite(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[(.*)\]$/, "$1");
    return `${u.protocol}//${getDomain(host) ?? host}`;
  } catch { return ""; }
}

// Several Set-Cookie lines stay several: route.fulfill splits a header value on "\n" (checked: both cookies are set).
function answerHeaders(h: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined || WIRE.has(k)) continue;
    out[k] = Array.isArray(v) ? v.join(k === "set-cookie" ? "\n" : ", ") : v;
  }
  return out;
}

function decoded(body: Buffer, encoding: string | undefined): Buffer {
  const e = (encoding ?? "").trim().toLowerCase();
  if (!e || e === "identity" || !body.length) return body;
  const cap = { maxOutputLength: MAX_DECODED };
  if (e === "gzip" || e === "x-gzip") return gunzipSync(body, cap);
  if (e === "br") return brotliDecompressSync(body, cap);
  if (e === "deflate") { try { return inflateSync(body, cap); } catch { return inflateRawSync(body, cap); } }
  throw new Error(`an answer encoded as ${e}`);
}
