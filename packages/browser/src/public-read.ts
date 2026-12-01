import { accountPageUrl } from "./read-scope.ts";
// codex-gap lane (item 3, 2026-10-12): a public page that refused the plain read (webFetch: HTTP 403, 429 or 503) is read
// once in the cell's browser before the run gives up on that source. Read only, and apart from everything the customer
// has: a fresh browser context of its own (no cookie, no storage, no service worker, no WebRTC), never the site job's tab
// or profile. Every request it makes, redirects included, is a GET to a public address (the cell's SSRF check on each);
// anything else is aborted, images, media and fonts too. A WebSocket never opens. A security check page is a refusal,
// never something to pass. The context closes on every path. When the cell's own address is refused too and the cell
// allows it (RentedPolicy: the key is there, the cap is not reached, the customer is not signed in there and did not give
// it by tap; once per run and site), the same read goes once through the rented address, counted byte by byte.
// agent-sees lane (rs-see-picture-pages): lookPublicPage is the same read with images and fonts let through, and its
// answer is a capped JPEG of one part of the page (a screen of LOOK_PART_HEIGHT px from the top, parts 1 to
// LOOK_MAX_PARTS) for a model that sees images. Never through the rented address (pictures are heavy, paid per byte).
import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";
import type { RentedPolicy, RentedProxy } from "./rented.ts";
import { optionalRequestSigner } from "./request-signing.ts";
import { siteKeyOf } from "./site-target.ts";
import { readPageState, unfinished, type PageState } from "./page-walls.ts";
import { namesAnAction } from "./gate.ts";

export type PublicReadAnswer =
  | { ok: true; url: string; finalUrl: string; title: string; text: string; via: "cell" | "rented"; status?: number }
  | { ok: false; code: PublicReadRefusal; message: string; status?: number };
export type PublicReadRefusal = "blocked_address" | "refused" | "challenge" | "unreadable" | "timeout";
export type PublicLookAnswer =
  | { ok: true; url: string; finalUrl: string; title: string; picture: string; bytes: number; part: number; parts: number }
  | { ok: false; code: PublicReadRefusal | "too_big"; message: string; status?: number };

export const LOOK_WIDTH = 1280;
export const LOOK_PART_HEIGHT = 1600;
export const LOOK_MAX_PARTS = 3;
export const LOOK_MAX_BYTES = 1_500_000;
const LOOK_SETTLE_MS = 1500;

export interface PublicReadOptions {
  browser: () => Browser | Promise<Browser>;                          // the cell's browser; a new context is opened in it for each read
  isPublic: (url: URL) => Promise<boolean>;        // http(s) on 80/443 to a public address (the cell's SSRF check)
  timeoutMs?: number;                              // the page load (default 20 s); the whole read ends by a watchdog
  maxChars?: number;                               // text kept (default 150,000)
}

export interface PublicReadRequest {
  url: string;
  rented?: RentedPolicy;                           // the cell's rented address for this run, when it has one
  // Hosts this read never contacts (Codex review 3): a site stopped for today, the customer's own sites, sign-in hosts.
  // Checked on every request, redirect hops included, before it leaves.
  refuseHost?: (hostname: string) => boolean;
  // Run-scoped privacy/authority, before every full request URL (including redirects and subrequests).
  refuseUrl?: (url: string) => boolean | Promise<boolean>;
}

const REFUSED_STATUS = new Set([202, 403, 429, 503]);
const HEAVY = new Set(["image", "media", "font"]);
// Static files whose names may read as an action (a library's file name: page-walls) are never checked for action words.
const STATIC = new Set(["script", "stylesheet"]);
const SETTLE_MS = 3000;
const SETTLE_POLL_MS = 300;
const DEFAULT_TIMEOUT_MS = 20_000;
const WATCHDOG_EXTRA_MS = 10_000;
const DEFAULT_MAX_CHARS = 150_000;

const refusal = (code: PublicReadRefusal, message: string, status?: number): PublicReadAnswer =>
  ({ ok: false, code, message, ...(status !== undefined ? { status } : {}) });

// One read at a time per cell (a page costs memory; the reads are rare: one per refused source).
export function publicReader(o: PublicReadOptions): { read(req: PublicReadRequest): Promise<PublicReadAnswer>; look(req: PublicLookRequest): Promise<PublicLookAnswer> } {
  let chain: Promise<unknown> = Promise.resolve();
  const turn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = chain.then(run, run);
    chain = next.catch(() => {});
    return next;
  };
  return { read: (req) => turn(() => readPublicPage(req, o)), look: (req) => turn(() => lookPublicPage(req, o)) };
}

export interface PublicLookRequest { url: string; part?: number; refuseHost?: (hostname: string) => boolean; refuseUrl?: PublicReadRequest['refuseUrl'] }

// agent-sees lane: one part of a public page as a picture, by the read's own rules (a fresh context, GET only, every
// address checked, a security check is a refusal); images and fonts load, media never.
export async function lookPublicPage(req: PublicLookRequest, o: PublicReadOptions): Promise<PublicLookAnswer> {
  let u: URL;
  try { u = new URL(req.url); } catch { return refusal("blocked_address", "not a web address") as PublicLookAnswer; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return refusal("blocked_address", "only plain public http and https pages are read") as PublicLookAnswer;
  u.hash = "";
  const part = Math.max(1, Math.min(LOOK_MAX_PARTS, Math.floor(req.part ?? 1)));
  const r = { url: u.href, ...(req.refuseHost ? { refuseHost: req.refuseHost } : {}), ...(req.refuseUrl ? { refuseUrl: req.refuseUrl } : {}) };
  if (accountPageUrl(u.href)) return refusal("blocked_address", "Anonymous public reads never open account, profile or app-access pages. Use an ordinary evidence page instead.") as PublicLookAnswer;
  if (refused(r, u.hostname) || await refusedUrl(r, u.href)) return refusal("blocked_address", "this read never opens that site") as PublicLookAnswer;
  if (!(await o.isPublic(u).catch(() => false))) return refusal("blocked_address", "the address is not a public one") as PublicLookAnswer;
  const box: { picture?: { data: Buffer; part: number; parts: number } } = {};
  const answer = await attempt(u, o, r, null, { part, out: box });
  if (!answer.ok) return answer;
  if (!box.picture) return { ok: false, code: "too_big", message: `the picture of the page was over ${Math.round(LOOK_MAX_BYTES / 1000)} kB` };
  return { ok: true, url: answer.url, finalUrl: answer.finalUrl, title: answer.title, picture: `data:image/jpeg;base64,${box.picture.data.toString("base64")}`, bytes: box.picture.data.length, part: box.picture.part, parts: box.picture.parts };
}

interface Look { part: number; out: { picture?: { data: Buffer; part: number; parts: number } } }

export async function readPublicPage(req: PublicReadRequest, o: PublicReadOptions): Promise<PublicReadAnswer> {
  let u: URL;
  try { u = new URL(req.url); } catch { return refusal("blocked_address", "not a web address"); }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return refusal("blocked_address", "only plain public http and https pages are read");
  u.hash = "";
  if (refused(req, u.hostname) || await refusedUrl(req, u.href)) return refusal("blocked_address", "this read never opens that site");
  if (!(await o.isPublic(u).catch(() => false))) return refusal("blocked_address", "the address is not a public one");
  if (accountPageUrl(u.href)) return refusal("blocked_address", "Anonymous public reads never open account, profile or app-access pages. Use an ordinary evidence page instead.");
  const first = await attempt(u, o, req, null);
  if (first.ok || first.code === "blocked_address" || first.code === "unreadable" || !req.rented) return first;
  const site = siteKeyOf(u.href);
  if (!site || !req.rented.claim(site)) return first;
  const allow = req.rented.allow(site);
  if (!allow.ok || req.rented.room() <= 0) return first;
  const second = await attempt(u, o, req, { proxy: allow.proxy, policy: req.rented, site });
  if (second.ok) return { ...second, via: "rented" };
  return refusal(second.code === "blocked_address" ? "blocked_address" : first.code, `${first.message}; through the rented address too: ${second.message}`, first.ok ? undefined : first.status);
}

const refused = (req: { refuseHost?: (hostname: string) => boolean }, host: string): boolean => { try { return req.refuseHost?.(host) === true; } catch { return true; } };
const refusedUrl = async (req: Pick<PublicReadRequest, 'refuseUrl'>, url: string): Promise<boolean> => {
  try { return req.refuseUrl ? await req.refuseUrl(url) !== false : false; } catch { return true; }
};

interface Rented { proxy: RentedProxy; policy: RentedPolicy; site: string }

// One try, bounded by a watchdog (Codex review 5): a page whose script never yields would hang page.evaluate (it has no
// timeout); the watchdog closes the context, which ends every pending call, and the read answers "timeout".
async function attempt(u: URL, o: PublicReadOptions, req: PublicReadRequest, rented: Rented | null, look?: Look): Promise<PublicReadAnswer> {
  const box: { context: BrowserContext | null; fired: boolean } = { context: null, fired: false };
  const limit = (o.timeoutMs ?? DEFAULT_TIMEOUT_MS) + SETTLE_MS + WATCHDOG_EXTRA_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchdog = new Promise<PublicReadAnswer>((resolve) => {
    timer = setTimeout(() => { box.fired = true; void box.context?.close().catch(() => {}); resolve(refusal("timeout", "the page did not finish in time")); }, limit);
  });
  try {
    return await Promise.race([attemptIn(u, o, req, rented, box, look), watchdog]);
  } finally {
    clearTimeout(timer);
    await box.context?.close().catch(() => {});
  }
}

async function attemptIn(u: URL, o: PublicReadOptions, req: PublicReadRequest, rented: Rented | null, box: { context: BrowserContext | null; fired: boolean }, look?: Look): Promise<PublicReadAnswer> {
  let blockedMain = false;
  let capped = false;
  try {
    const browser = await o.browser();
    if (box.fired) return refusal("timeout", "the page did not finish in time");
    const context = await browser.newContext({
      serviceWorkers: "block", acceptDownloads: false, viewport: look ? { width: LOOK_WIDTH, height: LOOK_PART_HEIGHT } : { width: 1280, height: 800 },
      ...(rented ? { proxy: { server: rented.proxy.server, ...(rented.proxy.username ? { username: rented.proxy.username } : {}),
        ...(rented.proxy.password ? { password: rented.proxy.password } : {}), ...(rented.proxy.bypass ? { bypass: rented.proxy.bypass } : {}) } } : {}),
    });
    box.context = context;
    // Codex round 2: the watchdog fired while the context was being made (its cleanup already ran): close it here.
    if (box.fired) { await context.close().catch(() => {}); return refusal("timeout", "the page did not finish in time"); }
    const ctx = context;
    await ctx.addInitScript(() => {
      // No WebRTC (it would show the cell's own address) and no workers (their requests are other targets, out of the
      // page's CDP session's reach); a read needs neither.
      for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "Worker", "SharedWorker"]) {
        try { Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false }); } catch { /* already gone */ }
      }
    });
    await ctx.routeWebSocket(() => true, (ws) => { ws.close().catch(() => {}); });
    let page: Page | null = null;
    let firstMain = true;
    // The one rule, for every request: a GET to a public http(s) address on no refused host, never heavy media, never a
    // frame's document (frames are not read; a frame in another process would be out of the page's reach below). Beyond
    // the page's own first load, a request whose address names an action is refused as the gate refuses it (Codex review
    // 2; scripts and stylesheets excepted, as page-walls does). Through the rented address only the approved site's own
    // requests leave (Codex review 4: as rented.ts's tab). The main page's address refused here means the page itself
    // cannot be read (a redirect to a private address or a refused host).
    const allowed = async (method: string, url: string, type: string, main: boolean, document: boolean): Promise<boolean> => {
      let target: URL | null = null;
      try { target = new URL(url); } catch { /* not a URL */ }
      const first = main && firstMain;
      if (main) firstMain = false;
      const ok = !!target && (target.protocol === "http:" || target.protocol === "https:") && !refused(req, target.hostname)
        && !accountPageUrl(target.href)
        && (!rented || siteKeyOf(target.href) === rented.site)
        && (first || STATIC.has(type) || !namesAnAction(target.href, {}, null, "GET"))
        && !(await refusedUrl(req, target.href)) && await o.isPublic(target).catch(() => false);
      if (main && !ok) blockedMain = true;
      const heavy = look ? type === "media" : HEAVY.has(type);
      return ok && method.toUpperCase() === "GET" && !heavy && !(document && !main) && !capped;
    };
    // Playwright's routes see only a request's first hop; CDP below sees every hop. Both apply the same rule.
    await ctx.route("**/*", async (route) => {
      const r = route.request();
      const document = r.resourceType() === "document";
      const main = (() => { try { return document && r.frame() === page?.mainFrame(); } catch { return false; } })();
      // The main frame's loads are decided once, by CDP (it sees them all, in order).
      const ok = main ? true : await allowed(r.method(), r.url(), r.resourceType(), false, document);
      await (ok ? route.fallback() : route.abort("blockedbyclient")).catch(() => {});
    });
    page = await ctx.newPage();
    // Codex round 2: the status of the page as it is when read (a script may move it to an error page after load).
    let mainStatus: number | undefined;
    page.on("response", (r) => { try { if (r.request().isNavigationRequest() && r.frame() === page?.mainFrame()) mainStatus = r.status(); } catch { /* gone */ } });
    // A second page (a pop-up) is closed at once: only this page is read and checked.
    ctx.on("page", (p) => { if (p !== page) void p.close().catch(() => {}); });
    const signer = optionalRequestSigner();
    const cdp: CDPSession = await ctx.newCDPSession(page);
    const tree = await cdp.send("Page.getFrameTree").catch(() => null) as { frameTree: { frame: { id: string } } } | null;
    const mainFrameId = tree?.frameTree.frame.id;
    cdp.on("Fetch.requestPaused", (e: { requestId: string; frameId?: string; resourceType?: string; request: { url: string; method: string; headers?: Record<string, string> } }) => {
      const type = (e.resourceType ?? "Other").toLowerCase();
      const document = type === "document";
      const main = document && (!mainFrameId || e.frameId === undefined || e.frameId === mainFrameId);
      void allowed(e.request.method, e.request.url, type, main, document).then((ok) =>
        cdp.send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId: e.requestId, ...(signer ? { headers: Object.entries(signer.headers(e.request.url, e.request.headers ?? {})).map(([name, value]) => ({ name, value })) } : {}) } : { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {}));
    });
    // With the rented address this session answers the proxy's sign-in (only the proxy's; a site's is cancelled), as the
    // gate does: a second Fetch client would otherwise hold it.
    const proxy = rented?.proxy;
    if (proxy?.username) {
      cdp.on("Fetch.authRequired", (e: { requestId: string; authChallenge?: { source?: string } }) => {
        const answer: { response: "ProvideCredentials" | "CancelAuth"; username?: string; password?: string } = e.authChallenge?.source === "Proxy"
          ? { response: "ProvideCredentials", username: proxy.username ?? "", password: proxy.password ?? "" } : { response: "CancelAuth" };
        cdp.send("Fetch.continueWithAuth", { requestId: e.requestId, authChallengeResponse: answer }).catch(() => {});
      });
    }
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }], ...(proxy?.username ? { handleAuthRequests: true } : {}) });
    if (rented) await countBytes(cdp, page, rented, () => { capped = true; });
    let status: number | undefined;
    try {
      const resp = await page.goto(u.href, { waitUntil: "domcontentloaded", timeout: o.timeoutMs ?? DEFAULT_TIMEOUT_MS });
      status = resp?.status();
    } catch (error) {
      if (blockedMain) return refusal("blocked_address", "the page led to an address this read never opens; nothing there was read");
      if (capped) return refusal("refused", "the rented address's allowance ran out");
      const name = (error as Error)?.name ?? "";
      return name === "TimeoutError" ? refusal("timeout", "the page did not load in time") : refusal("unreadable", "the page could not be loaded");
    }
    if (blockedMain) return refusal("blocked_address", "the page led to an address this read never opens; nothing there was read");
    const state = await settle(page);
    if (mainStatus !== undefined) status = mainStatus;
    if (state?.challenge) return refusal("challenge", "The site showed a security check. Use another source, or open it on your phone and paste the text here.", status);
    if (status !== undefined && REFUSED_STATUS.has(status)) return refusal("refused", `the site answered HTTP ${status}`, status);
    if (status === 404) return refusal("unreadable", "The site answered HTTP 404 on this connection; that does not prove the page is gone. Use another source, or open it on your phone and paste the text here.", status);
    // Codex review 10: an error page (404, 500) is not the page.
    if (status !== undefined && (status < 200 || status >= 300)) return refusal("unreadable", `the site answered HTTP ${status}`, status);
    if (capped) return refusal("refused", "the rented address's allowance ran out");
    const finalUrl = page.url();
    let final: URL | null = null;
    try { final = new URL(finalUrl); } catch { /* checked below */ }
    if (!final || accountPageUrl(final.href) || refused(req, final.hostname) || await refusedUrl(req, final.href) || !(await o.isPublic(final).catch(() => false))) return refusal("blocked_address", "the page ended on an address this read never opens");
    const read = await page.evaluate(() => ({ title: document.title, text: document.body?.innerText ?? "" })).catch(() => null);
    const text = (read?.text ?? "").replace(/\n{3,}/g, "\n\n").trim();
    if (look) {
      const shot = await picture(page, look.part);
      if (shot) look.out.picture = shot;
      return { ok: true, url: u.href, finalUrl, title: (read?.title ?? "").slice(0, 256), text, via: "cell", ...(status !== undefined ? { status } : {}) };
    }
    if (!text) return refusal("unreadable", "the page has no readable text", status);
    return { ok: true, url: u.href, finalUrl, title: (read?.title ?? "").slice(0, 256), text: text.slice(0, o.maxChars ?? DEFAULT_MAX_CHARS), via: "cell", ...(status !== undefined ? { status } : {}) };
  } catch {
    return box.fired ? refusal("timeout", "the page did not finish in time") : refusal("unreadable", "the browser could not open the page");
  }
}

// agent-sees lane: one screen of the page from the top of its part, as a JPEG under LOOK_MAX_BYTES (a lower quality
// when the first is over; null when both are). The images of the part get a moment to load after the scroll.
async function picture(page: Page, part: number): Promise<{ data: Buffer; part: number; parts: number } | null> {
  // The page's images done (loaded or failed), up to a bound; then a short quiet for anything drawn after them.
  const settle = async () => {
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete), null, { timeout: LOOK_SETTLE_MS * 2, polling: 100 }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: LOOK_SETTLE_MS }).catch(() => {});
  };
  // zero-flakes: measured once the images settle (an image with no size attributes is 0 px tall until it loads, so a
  // slow image made a tall page one part, and cut a short page's clip).
  await settle();
  const height = await page.evaluate(() => Math.max(document.documentElement?.scrollHeight ?? 0, document.body?.scrollHeight ?? 0)).catch(() => LOOK_PART_HEIGHT);
  const parts = Math.max(1, Math.min(LOOK_MAX_PARTS, Math.ceil(height / LOOK_PART_HEIGHT)));
  const shown = Math.min(part, parts);
  await page.evaluate((y) => window.scrollTo(0, y), (shown - 1) * LOOK_PART_HEIGHT).catch(() => {});
  // Images the scroll brought in (lazy ones) get their moment too.
  if (shown > 1) await settle();
  // A page shorter than one screen is not padded with blank screen (fewer image tokens).
  const clip = parts === 1 && height > 0 && height < LOOK_PART_HEIGHT ? { clip: { x: 0, y: 0, width: LOOK_WIDTH, height: Math.max(200, height) } } : {};
  for (const quality of [70, 45]) {
    const data = await page.screenshot({ type: "jpeg", quality, animations: "disabled", timeout: 5000, ...clip }).catch(() => null);
    if (data && data.length <= LOOK_MAX_BYTES) return { data, part: shown, parts };
  }
  return null;
}

// A page a script still draws gets a few seconds (page-walls' own signals); then its state as it is.
async function settle(page: Page): Promise<PageState | null> {
  const until = Date.now() + SETTLE_MS;
  let state: PageState | null = null;
  for (;;) {
    state = await readPageState(page).catch(() => null);
    if (!state || state.challenge || !unfinished(state) || Date.now() >= until) return state;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  }
}

// The rented address is paid per byte. One record per request (Codex review 11: never counted twice): what arrived is
// charged as it streams once the room is reached, and the rest when the request ends (its total encoded size) or fails
// (what arrived). At the cap every later request is aborted and the read ends as refused.
async function countBytes(cdp: CDPSession, page: Page, r: Rented, cap: () => void): Promise<void> {
  const count = (bytes: number) => { if (bytes > 0 && Number.isFinite(bytes) && !r.policy.count(r.site, bytes)) cap(); };
  const seen = new Map<string, { arrived: number; charged: number }>();
  const of = (id: string) => { let x = seen.get(id); if (!x) { x = { arrived: 0, charged: 0 }; seen.set(id, x); } return x; };
  let streaming = 0;
  // Codex round 2: what goes out counts too (the request line and headers, as sent), charged when the request ends.
  const sent = new Map<string, number>();
  cdp.on("Network.requestWillBeSent", (e: { requestId: string; request: { url: string; method: string; headers?: Record<string, string> } }) => {
    sent.set(e.requestId, e.request.method.length + e.request.url.length + 12 + Object.entries(e.request.headers ?? {}).reduce((n, [k, v]) => n + k.length + String(v).length + 4, 0));
  });
  const out = (id: string) => { const n = sent.get(id) ?? 0; sent.delete(id); return n; };
  // Wire bytes only (encodedDataLength): a compressed body counts as it travelled, never its decoded size.
  cdp.on("Network.dataReceived", (e: { requestId: string; dataLength: number; encodedDataLength: number }) => {
    const n = Math.max(e.encodedDataLength, 0);
    of(e.requestId).arrived += n;
    streaming += n;
    if (streaming >= r.policy.room()) {
      for (const x of seen.values()) { count(x.arrived - x.charged); x.charged = x.arrived; }
      streaming = 0;
      cap();
      void page.close().catch(() => {});
    }
  });
  cdp.on("Network.loadingFinished", (e: { requestId: string; encodedDataLength?: number }) => {
    const x = of(e.requestId);
    streaming -= x.arrived - x.charged;
    const total = Math.max(e.encodedDataLength ?? 0, x.arrived);
    count(total - x.charged + out(e.requestId));
    seen.delete(e.requestId);
  });
  cdp.on("Network.loadingFailed", (e: { requestId: string }) => {
    const x = of(e.requestId);
    streaming -= x.arrived - x.charged;
    count(x.arrived - x.charged + out(e.requestId));
    seen.delete(e.requestId);
  });
  await cdp.send("Network.enable");
}
