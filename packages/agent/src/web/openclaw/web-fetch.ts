import { isBlockPage } from "../saved-copy.ts";
import type { CopyProvenance } from "../saved-copy.ts";
// Adapted from OpenClaw (MIT, Copyright (c) 2026 OpenClaw Foundation; see NOTICE): src/agents/tools/web-fetch.ts
// (limits, request headers, the content-type branches, the payload wrapping and the cache) and
// src/infra/net/fetch-guard.ts (a redirect loop that checks every hop against the private-address rules
// and connects only to the checked addresses).
// Changes for Tallis: plain node:http(s) with the pinned lookup instead of an undici dispatcher; no proxies,
// no operator headers, no provider fallbacks and no spill files; only ports 80 and 443; hosts the cell's
// site browser serves (the customer's signed-in site) are refused, so the site is read only through the
// browser; the transport and DNS lookup can be injected for tests. Instead of OpenClaw's spill file (the
// full text saved for a read tool), the cache keeps the page's sanitized text (up to MAX_PAGE_TEXT_CHARS)
// and an `offset` reads the next part of it (research-runner lane).
import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Readable } from "node:stream";
import { truncateSanitizedExternalContent } from "./external-content.ts";
import { resolvePinnedHostname, SsrFBlockedError, type LookupFn, type PinnedHostname, normalizeHostname } from "./ssrf.ts";
import { DEFAULT_TIMEOUT_SECONDS, type WebCache } from "./web-cache.ts";
import { createReadabilityWebContentExtractor } from "./web-content-extractor.ts";
import { extractBasicHtmlContent, markdownToText, truncateWebFetchText, type ExtractMode } from "./web-fetch-utils.ts";
import { findInText, renderFound } from "@tallis/browser";

export const DEFAULT_FETCH_MAX_CHARS = 20_000;
export const MIN_FETCH_MAX_CHARS = 100;
export const FIND_MAX_CHARS = 120;            // codex-gap: the words of a find
export const FIND_DEFAULT_MAX_CHARS = 4_000;  // codex-gap: the parts a find returns, when maxChars is not given
export const DEFAULT_FETCH_MAX_RESPONSE_BYTES = 750_000;
export const DEFAULT_FETCH_MAX_REDIRECTS = 3;
// agent-sees lane: a PDF is read whole (a cut PDF cannot be parsed), up to this many bytes, by the cell's sandboxed reader.
export const DEFAULT_PDF_MAX_BYTES = 10 * 1024 * 1024;
// The most page text kept for continuation reads (offset); beyond it the page counts as cut.
export const MAX_PAGE_TEXT_CHARS = 150_000;
const WEB_FETCH_FIELD_MAX_CHARS = 256;
const WEB_FETCH_RESULT_URL_MAX_CHARS = 2_048;
const DEFAULT_FETCH_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const ALLOWED_PORTS = new Set(["", "80", "443"]);


export interface WebFetchPayload {
  copy?: CopyProvenance;
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  extractMode: ExtractMode;
  extractor: string;
  externalContent: { untrusted: true; source: "web_fetch" };
  truncated: boolean;               // more text follows this part (see nextOffset), or the page itself was cut
  offset: number;                   // where this part starts in the page text
  nextOffset?: number;              // where the next part starts; absent when this part reaches the end
  length: number;                   // characters in this part
  rawLength: number;                // characters in the whole page text (kept up to MAX_PAGE_TEXT_CHARS)
  text: string;
  cut: boolean;                     // the page had more than the text kept; no part can read past rawLength
  hash: string;                     // of the whole page text (not shown to the model)
  cached?: boolean;
  find?: string;                    // codex-gap: the words looked for; text then holds the parts that hold them
  matches?: number;                 // codex-gap: how many parts of the page hold some of the words
}

// The page as read once: every continuation of it is sliced from here. Its text is already sanitized.
export interface FetchedPage {
  copy?: CopyProvenance;
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  extractMode: ExtractMode;
  extractor: string;
  text: string;
  cut: boolean;                     // the response or the kept text was cut (the page has more than we hold)
  hash: string;                     // of text: a continuation after a new read can tell the page changed
}

export class WebFetchRefusal extends Error {
  readonly code: "blocked_page" | "invalid_url" | "blocked_address" | "site_host" | "site_stopped" | "unrequested_account_page" | "sign_in_host" | "unsupported_content" | "http_error" | "too_many_redirects" | "empty" | "past_end";
  readonly status?: number;          // http_error: the status the site answered
  constructor(code: WebFetchRefusal["code"], message: string, status?: number) {
    super(message);
    this.name = "WebFetchRefusal";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

// An HTTP status that may answer differently on the next try (busy, rate limited, a server error).
export const isRetryableStatus = (status: number | undefined) => status !== undefined && (status === 408 || status === 425 || status === 429 || status >= 500);

export interface TransportResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

// One GET to one checked host. The pinned lookup is the only DNS the connection uses.
export type WebTransport = (url: URL, pinned: PinnedHostname, opts: { headers: Record<string, string>; signal: AbortSignal }) => Promise<TransportResponse>;

export const pinnedTransport: WebTransport = (url, pinned, opts) =>
  new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: opts.headers,
        lookup: pinned.lookup,
        agent: false,
        signal: opts.signal,
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
    );
    req.on("error", reject);
    req.end();
  });

export interface WebFetchInput {
  url: string;
  extractMode?: ExtractMode;
  maxChars?: number;
  offset?: number;                 // characters of page text to skip (a continuation read)
  find?: string;                   // codex-gap: a few words; the result is the parts of the page that hold them
}

export interface WebFetchDeps {
  refuseUrl?: (url: string) => boolean | Promise<boolean>; // per-run authority, checked before transport, redirects and cache

  siteHosts?: string[];            // hostnames the cell's site browser serves; refused here
  refuseHost?: (hostname: string) => boolean; // keep-going lane: a site stopped for today; refused at every hop and in the cache
  lookupFn?: LookupFn;
  transport?: WebTransport;
  cache?: WebCache<FetchedPage>;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  readPdf?: PdfReader;             // agent-sees lane: the cell's sandboxed PDF reader; absent, a PDF is refused
  maxPdfBytes?: number;
}

// agent-sees lane: the text of one PDF (each page after a "[Page n]" line when the reader marks pages), or why not.
export type PdfReader = (bytes: Buffer) => Promise<{ text: string | null; reason: string | null }>;

/**
 * Sanitize a web_fetch URL parameter that may contain LLM-injected whitespace.
 * Fixes the case where a model emits a space between the scheme and authority.
 */
function sanitizeWebFetchUrl(raw: string): string {
  let end = raw.length;
  while (end > 0 && raw.charCodeAt(end - 1) <= 0x20) {
    end -= 1;
  }
  const trimmed = raw.slice(0, end).replace(/^\s+/, "");
  const repaired = trimmed.replace(/^(https?:\/\/)\s+/i, "$1");
  return repaired.replace(/^(https?:\/\/[^/?#\s]+)\s+$/i, "$1");
}

// A site host covers itself and its subdomains, with a leading www. dropped (www.site and site are one site).
export function siteHostPatterns(origins: string[]): string[] {
  const out = new Set<string>();
  for (const origin of origins) {
    try {
      const host = normalizeHostname(new URL(origin).hostname).replace(/^www\./, "");
      if (host) out.add(host);
    } catch { /* not an origin */ }
  }
  return [...out];
}

// Sign-in slice 1: a host where a customer signs in to Tallis (the control plane, Neon Auth); never read.
export function isSignInHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "auth.tallis.works" || host.endsWith(".auth.tallis.works") || host.split(".").includes("neonauth")
    || host === "myneon.app" || host.endsWith(".myneon.app");
}

export function isSiteHost(hostname: string, patterns: string[]): boolean {
  const host = normalizeHostname(hostname);
  return patterns.some((p) => host === p || host.endsWith(`.${p}`));
}

function checkUrl(raw: string, siteHosts: string[], refuseHost?: (hostname: string) => boolean): URL {
  let url: URL;
  try {
    url = new URL(sanitizeWebFetchUrl(raw));
  } catch {
    throw new WebFetchRefusal("invalid_url", "Invalid URL: give an absolute http:// or https:// URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new WebFetchRefusal("invalid_url", "Invalid URL: must be http or https.");
  }
  if (url.username || url.password) {
    throw new WebFetchRefusal("invalid_url", "Invalid URL: a URL with a user name or password is not fetched.");
  }
  if (!ALLOWED_PORTS.has(url.port)) {
    throw new WebFetchRefusal("invalid_url", "Invalid URL: only the standard ports 80 and 443 are fetched.");
  }
  if (isSiteHost(url.hostname, siteHosts)) {
    throw new WebFetchRefusal("site_host", "This page is on the customer's site: open it with navigate in the site browser instead.");
  }
  if (refuseHost?.(url.hostname)) throw new WebFetchRefusal("site_stopped", "This page is on a site stopped for today; it was not read.");
  // Sign-in slice 1: never a page where a customer signs in to Tallis (the control plane, Neon Auth), also after a
  // redirect (every hop comes back here).
  if (isSignInHost(url.hostname)) {
    throw new WebFetchRefusal("sign_in_host", "This is a Tallis sign-in page; it is never read.");
  }
  url.hash = "";
  return url;
}

function header(h: TransportResponse["headers"], name: string): string | undefined {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
}

function normalizeContentType(value: string | undefined): string {
  const mediaType = value?.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mediaType) ? mediaType : "application/octet-stream";
}

function charsetOf(value: string | undefined): string {
  const match = /(?:^|;)\s*charset\s*=\s*"?([A-Za-z0-9._:-]{1,64})"?/i.exec(value ?? "");
  return match?.[1] ?? "utf-8";
}

// Reads at most maxBytes of the (decompressed) body; the rest is dropped and the result says so.
async function readBody(res: TransportResponse, maxBytes: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  const encoding = header(res.headers, "content-encoding")?.trim().toLowerCase() ?? "";
  let stream: Readable = res.body;
  if (encoding === "gzip" || encoding === "x-gzip") stream = res.body.pipe(createGunzip());
  else if (encoding === "deflate") stream = res.body.pipe(createInflate());
  else if (encoding === "br") stream = res.body.pipe(createBrotliDecompress());
  else if (encoding && encoding !== "identity") throw new WebFetchRefusal("unsupported_content", "The page uses an unsupported compression; it cannot be read here. Try another source.");
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    for await (const chunk of stream) {
      const buf = chunk as Buffer;
      if (total + buf.byteLength > maxBytes) {
        chunks.push(buf.subarray(0, maxBytes - total));
        total = maxBytes;
        truncated = true;
        break;
      }
      chunks.push(buf);
      total += buf.byteLength;
    }
  } finally {
    res.body.destroy();
    if (stream !== res.body) stream.destroy();
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

function decode(bytes: Buffer, contentType: string | undefined): string {
  try {
    return new TextDecoder(charsetOf(contentType)).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

// Control characters other than tab and line breaks carry no text and inflate the serialized result.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const readability = createReadabilityWebContentExtractor();

async function authorityUrl(raw: string, siteHosts: string[], deps: WebFetchDeps): Promise<URL> {
  const url = checkUrl(raw, siteHosts, deps.refuseHost);
  if (await deps.refuseUrl?.(url.href)) throw new WebFetchRefusal("unrequested_account_page", "This page is outside this task's authority; continue with the requested sources or finish with what you have.");
  return url;
}

/** Fetch one public page and return its readable text, wrapped as untrusted content. */
export async function executeWebFetch(input: WebFetchInput, deps: WebFetchDeps = {}): Promise<WebFetchPayload> {
  const siteHosts = deps.siteHosts ?? [];
  const extractMode: ExtractMode = input.extractMode === "text" ? "text" : "markdown";
  const find = typeof input.find === "string" ? input.find.trim().slice(0, FIND_MAX_CHARS) : "";
  const maxChars = Math.max(MIN_FETCH_MAX_CHARS, Math.min(DEFAULT_FETCH_MAX_CHARS, Math.floor(input.maxChars ?? (find ? FIND_DEFAULT_MAX_CHARS : DEFAULT_FETCH_MAX_CHARS))));
  const offset = Number.isFinite(input.offset) ? Math.max(0, Math.floor(input.offset!)) : 0;
  const start = await authorityUrl(input.url, siteHosts, deps);
  const cacheKey = `fetch:${start.href}:${extractMode}`;
  const cached = deps.cache?.read(cacheKey);
  if (cached) {
    await authorityUrl(cached.finalUrl, siteHosts, deps);
    // keep-going lane (review F2): a cached page that had redirected to a site stopped since is not read either.
    let host = "";
    try { host = new URL(cached.finalUrl).hostname; } catch { /* no final address: the start was checked */ }
    if (host && deps.refuseHost?.(host)) throw new WebFetchRefusal("site_stopped", "This page is on a site stopped for today; it was not read.");
    // codex-gap (Codex review 3): a page the browser read ends where webFetch would never read either.
    if (host && (isSiteHost(host, siteHosts) || isSignInHost(host))) throw new WebFetchRefusal("site_host", "This page ended on a site this read never opens.");
    return { ...(find ? foundIn(cached, find, maxChars) : partOf(cached, offset, maxChars)), cached: true };
  }
  const page = await readPage(start, extractMode, siteHosts, deps);
  deps.cache?.write(cacheKey, page);
  return find ? foundIn(page, find, maxChars) : partOf(page, offset, maxChars);
}

// codex-gap (item 3): the cache key of a page as webFetch keys it (the same checks on its address first).
export function fetchCacheKey(raw: string, siteHosts: string[] = [], extractMode: ExtractMode = "markdown"): string {
  return `fetch:${checkUrl(raw, siteHosts).href}:${extractMode}`;
}

// codex-gap (item 3): a page the cell's browser read after the plain read was refused, kept as webFetch keeps a page
// (sanitized once, bounded), so its parts and finds read from it like any other page.
export function browserPage(url: string, read: { finalUrl: string; title?: string; text: string; status?: number }): FetchedPage {
  const title = read.title ? truncateSanitizedExternalContent(read.title.replace(CONTROL_CHARS, ""), WEB_FETCH_FIELD_MAX_CHARS).text : "";
  const kept = truncateSanitizedExternalContent(read.text.replace(CONTROL_CHARS, ""), MAX_PAGE_TEXT_CHARS);
  return {
    url, finalUrl: read.finalUrl.length <= WEB_FETCH_RESULT_URL_MAX_CHARS ? read.finalUrl : url, status: read.status ?? 200, contentType: "text/html",
    ...(title ? { title } : {}), extractMode: "markdown", extractor: "browser", text: kept.text, cut: kept.truncated,
    hash: createHash("sha256").update(kept.text).digest("hex").slice(0, 16),
  };
}

// codex-gap (item 2): the parts of the whole kept page text that hold the words, each with its offset, instead of the
// next part. One read of the page serves every find on it (the cache).
export function foundIn(page: FetchedPage, find: string, maxChars: number): WebFetchPayload {
  const r = findInText(page.text, find, maxChars);
  // A stored fallback may be the only evidence available. A literal find miss must not hide its
  // readable first part; return ordinary bounded pagination instead of claiming the fact is absent.
  if (page.copy && r.matches === 0) return partOf(page, 0, maxChars);
  const text = renderFound(r);
  return {
    ...(page.copy ? { copy: page.copy } : {}),
    url: page.url, finalUrl: page.finalUrl, status: page.status, contentType: page.contentType,
    ...(page.title ? { title: page.title } : {}),
    extractMode: page.extractMode, extractor: page.extractor,
    externalContent: { untrusted: true, source: "web_fetch" },
    truncated: false, offset: 0, length: text.length, rawLength: page.text.length, text, cut: page.cut, hash: page.hash,
    find, matches: r.matches,
  };
}

// One part of a page: maxChars of its text from offset, with where the next part starts.
export function partOf(page: FetchedPage, offset: number, maxChars: number): WebFetchPayload {
  const asked = Math.max(0, Math.floor(offset));
  if (asked > 0 && asked >= page.text.length) {
    throw new WebFetchRefusal("past_end", `The page's text has ${page.text.length} characters; offset ${asked} is past its end, so the page was already read to the end.`);
  }
  let from = asked;
  const code = page.text.charCodeAt(from);
  if (code >= 0xdc00 && code <= 0xdfff) from += 1;          // never start inside a surrogate pair
  const part = truncateSanitizedExternalContent(page.text.slice(from), maxChars);
  const next = part.truncated && part.retainedRawChars > 0 ? from + part.retainedRawChars : undefined;
  return {
    ...(page.copy ? { copy: page.copy } : {}),
    url: page.url,
    finalUrl: page.finalUrl,
    status: page.status,
    contentType: page.contentType,
    ...(page.title ? { title: page.title } : {}),
    extractMode: page.extractMode,
    extractor: page.extractor,
    externalContent: { untrusted: true, source: "web_fetch" },
    truncated: next !== undefined || page.cut,
    offset: from,
    ...(next !== undefined ? { nextOffset: next } : {}),
    length: part.text.length,
    rawLength: page.text.length,
    text: part.text,
    cut: page.cut,
    hash: page.hash,
  };
}

async function readPage(start: URL, extractMode: ExtractMode, siteHosts: string[], deps: WebFetchDeps): Promise<FetchedPage> {
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_SECONDS * 1000);
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
  const transport = deps.transport ?? pinnedTransport;
  const maxRedirects = deps.maxRedirects ?? DEFAULT_FETCH_MAX_REDIRECTS;
  const headers = { Accept: "text/markdown, text/html;q=0.9, */*;q=0.1", "User-Agent": DEFAULT_FETCH_USER_AGENT, "Accept-Language": "en-US,en;q=0.9", "Accept-Encoding": "gzip, deflate, br" };

  let url = start;
  let res: TransportResponse | undefined;
  for (let hop = 0; ; hop++) {
    let pinned: PinnedHostname;
    try {
      pinned = await resolvePinnedHostname(url.hostname, { ...(deps.lookupFn ? { lookupFn: deps.lookupFn } : {}), signal });
    } catch (error) {
      if (error instanceof SsrFBlockedError) throw new WebFetchRefusal("blocked_address", "This URL points at a private or internal address; only public pages are fetched.");
      throw error;
    }
    res = await transport(url, pinned, { headers, signal });
    const location = header(res.headers, "location");
    if (res.status >= 300 && res.status < 400 && location) {
      res.body.destroy();
      if (hop >= maxRedirects) throw new WebFetchRefusal("too_many_redirects", `The page redirected more than ${maxRedirects} times; try the final address directly.`);
      let next: string;
      try { next = new URL(location, url).toString(); } catch { throw new WebFetchRefusal("invalid_url", "The page redirected to an invalid address."); }
      url = await authorityUrl(next, siteHosts, deps);
      continue;
    }
    break;
  }

  if (res.status < 200 || res.status >= 300) {
    res.body.destroy();
    if (res.status === 404) throw new WebFetchRefusal("http_error", "The site answered HTTP 404 on this connection; that does not prove the page is gone. Use another source, or open it on your phone and paste the text here.", res.status);
    throw new WebFetchRefusal("http_error", `The site answered HTTP ${res.status}. ${isRetryableStatus(res.status) ? "It may answer later; try another source first." : "Try another source for this information."}`, res.status);
  }
  const rawContentType = header(res.headers, "content-type");
  const contentType = normalizeContentType(rawContentType);
  const isHtml = contentType === "text/html" || contentType === "application/xhtml+xml";
  const isJson = contentType === "application/json" || contentType.endsWith("+json");
  const isText = contentType.startsWith("text/");
  // agent-sees lane: a PDF by its type, or a file sent as plain bytes whose address ends in .pdf (its first bytes decide).
  const isPdf = contentType === "application/pdf" || contentType === "application/x-pdf"
    || ((contentType === "application/octet-stream" || contentType === "binary/octet-stream") && /\.pdf$/i.test(url.pathname));
  if (isPdf) return readPdfPage(start, url, res, extractMode, deps, signal);
  if (!isHtml && !isJson && !isText) {
    res.body.destroy();
    throw new WebFetchRefusal("unsupported_content", "The page is not text or HTML (a document, image or file); it cannot be read here. Try another source.");
  }
  const body = await readBody(res, deps.maxResponseBytes ?? DEFAULT_FETCH_MAX_RESPONSE_BYTES);
  signal.throwIfAborted();
  const raw = decode(body.bytes, rawContentType);

  let title: string | undefined;
  let extractor = "raw";
  let text = raw;
  if (contentType === "text/markdown") {
    extractor = "markdown";
    if (extractMode === "text") text = markdownToText(raw);
  } else if (isHtml) {
    const readable = await readability.extract({ html: raw, url: url.toString(), extractMode });
    if (readable?.text) {
      text = readable.text;
      title = readable.title;
      extractor = "readability";
    } else {
      const basic = await extractBasicHtmlContent({ html: raw, extractMode });
      if (!basic?.text) throw new WebFetchRefusal("empty", "The page has no readable text (it may need JavaScript). Try another source.");
      text = basic.text;
      title = basic.title;
      extractor = "raw-html";
    }
  } else if (isJson) {
    try {
      text = JSON.stringify(JSON.parse(raw), null, 2);
      extractor = "json";
    } catch { /* keep the raw text */ }
  }

  if (isBlockPage(text, title)) throw new WebFetchRefusal("blocked_page", "The public page showed an access check. Try another source.");
  const warning = body.truncated ? `\n\n[The page was cut after ${body.bytes.byteLength} bytes.]` : "";
  return keptPage(start, url, res.status, contentType, title, extractMode, extractor, `${text}${warning}`, body.truncated);
}

// Sanitized once here and kept whole (up to MAX_PAGE_TEXT_CHARS), so every part is a plain slice of the same
// text; the caller wraps each part in one untrusted-content envelope.
function keptPage(start: URL, url: URL, status: number, contentType: string, title: string | undefined, extractMode: ExtractMode, extractor: string, text: string, bodyCut: boolean): FetchedPage {
  const boundedTitle = title ? truncateSanitizedExternalContent(title.replace(CONTROL_CHARS, ""), WEB_FETCH_FIELD_MAX_CHARS).text : "";
  const kept = truncateSanitizedExternalContent(text.replace(CONTROL_CHARS, ""), MAX_PAGE_TEXT_CHARS);
  const finalUrl = url.toString().length <= WEB_FETCH_RESULT_URL_MAX_CHARS ? url.toString() : start.toString();
  return {
    url: start.toString(),
    finalUrl,
    status,
    contentType,
    ...(boundedTitle ? { title: boundedTitle } : {}),
    extractMode,
    extractor,
    text: kept.text,
    cut: kept.truncated || bodyCut,
    hash: createHash("sha256").update(kept.text).digest("hex").slice(0, 16),
  };
}

// agent-sees lane (rs-webfetch-reads-pdf): a PDF's text from the cell's sandboxed reader (its own process, memory and
// time caps), read whole up to maxPdfBytes. Its text is page text like any other: untrusted, sliced by offset, found by find.
async function readPdfPage(start: URL, url: URL, res: TransportResponse, extractMode: ExtractMode, deps: WebFetchDeps, signal: AbortSignal): Promise<FetchedPage> {
  if (!deps.readPdf) {
    res.body.destroy();
    throw new WebFetchRefusal("unsupported_content", "The page is a PDF; PDFs cannot be read in this cell. Try another source.");
  }
  const max = deps.maxPdfBytes ?? DEFAULT_PDF_MAX_BYTES;
  const length = Number(header(res.headers, "content-length"));
  if (Number.isFinite(length) && length > max) {
    res.body.destroy();
    throw new WebFetchRefusal("unsupported_content", `The PDF is over ${Math.round(max / 1024 / 1024)} MB, too big to read here. Try another source.`);
  }
  const body = await readBody(res, max);
  signal.throwIfAborted();
  if (body.truncated) throw new WebFetchRefusal("unsupported_content", `The PDF is over ${Math.round(max / 1024 / 1024)} MB, too big to read here. Try another source.`);
  if (body.bytes.subarray(0, 1024).indexOf("%PDF-") < 0) throw new WebFetchRefusal("unsupported_content", "The page is not text, HTML or a PDF; it cannot be read here. Try another source.");
  let read: { text: string | null; reason: string | null };
  try { read = await deps.readPdf(body.bytes); } catch { read = { text: null, reason: null }; }
  signal.throwIfAborted();
  if (!read.text?.trim()) throw new WebFetchRefusal("empty", `The PDF could not be read${read.reason ? ` (${read.reason})` : ""}. Try another source.`);
  return keptPage(start, url, res.status, "application/pdf", undefined, extractMode, "pdf", read.text, false);
}
