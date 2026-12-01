













import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";
import type { FullSnapshot, Job, Snapshot, ToolResult } from "@tallis/contracts";
import { siteTargetsOf, type PageTools, type PageToolsOptions, type SiteWarning } from "./tools.ts";
import { siteKeyOf } from "./site-target.ts";

// A proxy for one job and site: an HTTP proxy with its user name and password (sticky session already in them).
// bypass: tests only (a loopback fixture site goes through the test proxy with "<-loopback>").
export interface RentedProxy { server: string; username?: string; password?: string; bypass?: string }
export type RentedAnswer = { ok: true; proxy: RentedProxy } | { ok: false; why: string };

// The cell's side (cell/server/rented-address.mjs): the key, the cap, and who may use it.
export interface RentedPolicy {
  // Whether this site may go through a rented address now (the key is there, the cap is not reached, the customer is
  // not signed in there and did not give it by tap), and the proxy for this job and site.
  allow(site: string): RentedAnswer;
  // Bytes the rented context moved for the site (each request as it ends, or as it is cut). False once the cap is reached.
  count(site: string, bytes: number): boolean;
  // Bytes left this month (0 or less: none). Checked while a response streams in.
  room(): number;
  // Once per run, across the cell's restarts (Codex review 7): true only the first time this run tries the site.
  claim(site: string): boolean;
}

// What happened, for the run's end report and the log (no URL path, no page text).
export type RentedEvent =
  | { site: string; outcome: "used" }                       // the site refused the cell; the rented address read it
  | { site: string; outcome: "refused_too"; why: string }  // refused through the rented address too: the stop stands
  | { site: string; outcome: "not_allowed"; why: string }  // refused, and the cell's rules said no rented address
  | { site: string; outcome: "cap" };                       // the month's cap was reached: the rented tab closed

export interface RentedOptions {
  job: Job;
  browser: () => Browser;                                   // the browser to open the rented context in (the session's)
  // Page tools on the rented tab, with the run's own options and these on top (rented: true is always set here).
  create: (page: Page, extra: Pick<PageToolsOptions, "rented" | "refusalsReturn" | "proxyAuth">) => Promise<PageTools>;
  policy: RentedPolicy;
  neverSites?: string[];                                    // the cell's own sites (its allowed origins' keys): never
  onEvent?: (e: RentedEvent) => void;
}

const NEVER_DOMAINS = ["linkedin.com"];
// 202: amazon.es answers its bot check page with 202 Accepted to every page load (live test round 2, s06; the access
// survey of 2026-10-11 too). A page load answered 202 is never a real page.
const REFUSED_STATUS = new Set([202, 403, 429, 503]);
const REFUSED_KINDS = new Set(["checkpoint", "rate_limit"]);
// The customer's own stop or sign-in, never a refusal of the server's address (Codex review 2).
const ACCOUNT_KINDS = new Set(["restriction", "sign_in"]);
// Never fetched through the rented address: the page is read through its accessibility tree (text, links, alt text), and
// photos are most of a marketplace page's bytes, paid per GB (Jev block_images_media_fonts 0.95).
const HEAVY = new Set(["image", "media", "font"]);

// The one site this job may use a rented address for, or null: exactly one site target, never LinkedIn or the cell's own.
export function rentedSiteOf(job: Job, neverSites: string[] = []): string | null {
  const targets = siteTargetsOf(job);
  if (targets.length !== 1 || job.targets.length !== 1) return null;
  const site = siteKeyOf(targets[0]!.origin);
  if (!site) return null;
  if (NEVER_DOMAINS.some((d) => site === d || site.endsWith(`.${d}`)) || neverSites.includes(site)) return null;
  return site;
}

// The site refused the page load: a refusing status on the main frame, or a security check or rate-limit page.
export function refusedLoad(r: ToolResult<Snapshot>, status: number | undefined): boolean {
  const kind = r.ok ? (r.value as FullSnapshot).safety?.pageKind : undefined;
  if (typeof kind === "string" && ACCOUNT_KINDS.has(kind)) return false;
  if (status !== undefined && REFUSED_STATUS.has(status)) return true;
  return typeof kind === "string" && REFUSED_KINDS.has(kind);
}

// A 503 the tools returned as read (refusalsReturn): a refusal for the model, never a page to go on reading (Codex
// review 3; a 503 is no site warning, so nothing else would stop the run going back).
function unavailable(url: string): ToolResult<Snapshot> {
  return { ok: false, refusal: { code: "blocked_request", message: `${siteKeyOf(url) ?? "The site"} answered HTTP 503 (unavailable) to the server and to the rented address. Nothing was read; use another source.` } };
}

export interface RentedFallback {
  // For the cell's own tab (PageToolsOptions.refusalsReturn): a 503 is returned as read while a fallback is possible.
  refusalsReturn(): boolean;
  // The run's tools: the cell's tab, and the rented tab for the job's site once it was needed.
  wrap(direct: PageTools): PageTools;
}

export function rentedFallback(o: RentedOptions): RentedFallback {
  const site = rentedSiteOf(o.job, o.neverSites ?? []);
  let tried = false;
  let ended = false;
  let rented: { context: BrowserContext; tools: PageTools } | null = null;
  let direct: PageTools | undefined;                         // the cell's own tab (set by wrap)
  let current: PageTools | undefined;                        // the tab the run's page steps go to
  let readUrlPolicy: ((url: string) => boolean) | undefined;
  let embeddedReadUrlPolicy: ((url: string) => boolean) | undefined;
  let pendingOp: string | undefined;                         // setOperation's id, given to the tools that run the step
  const emit = (e: RentedEvent) => { try { o.onEvent?.(e); } catch { /* an event never stops a read */ } };

  // A fresh context through the proxy: no cookie, no storage, no service worker, no WebRTC (it would show the cell's own
  // address). Every request's bytes are counted as it ends; at the cap the context closes.
  async function open(proxy: RentedProxy): Promise<{ context: BrowserContext; tools: PageTools }> {
    const context = await o.browser().newContext({
      proxy: { server: proxy.server, ...(proxy.username ? { username: proxy.username } : {}), ...(proxy.password ? { password: proxy.password } : {}),
        ...(proxy.bypass ? { bypass: proxy.bypass } : {}) },
      serviceWorkers: "block",
      viewport: { width: 1280, height: 800 },
    });
    try {
      await context.addInitScript(() => {
        for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) {
          try { Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false }); } catch { /* already gone */ }
        }
      });
      const count = (bytes: number) => {
        if (!site || bytes <= 0 || !Number.isFinite(bytes)) return;
        if (!o.policy.count(site, bytes) && rented?.context === context) void close("cap");
      };
      context.on("requestfinished", (req) => {
        void req.sizes().then((s) => count(s.requestHeadersSize + s.requestBodySize + s.responseHeadersSize + s.responseBodySize), () => {});
      });
      const page = await context.newPage();
      // Codex review 4: a response is also watched while it streams in (the tab's own requests): what has arrived so far
      // counts against the room left, and the context closes at the cap before the response ends; a response cut or
      // failed counts what arrived (a finished one is counted whole above).
      const cdp: CDPSession = await context.newCDPSession(page);
      const inflight = new Map<string, number>();
      let streaming = 0;
      cdp.on("Network.dataReceived", (e: { requestId: string; dataLength: number; encodedDataLength: number }) => {
        const n = Math.max(e.encodedDataLength, e.dataLength, 0);
        inflight.set(e.requestId, (inflight.get(e.requestId) ?? 0) + n);
        streaming += n;
        if (streaming >= o.policy.room() && rented?.context === context) {
          for (const bytes of inflight.values()) count(bytes);
          inflight.clear();
          streaming = 0;
          void close("cap");
        }
      });
      cdp.on("Network.loadingFinished", (e: { requestId: string }) => { streaming -= inflight.get(e.requestId) ?? 0; inflight.delete(e.requestId); });
      cdp.on("Network.loadingFailed", (e: { requestId: string }) => {
        const bytes = inflight.get(e.requestId) ?? 0;
        inflight.delete(e.requestId);
        streaming -= bytes;
        count(bytes);
      });
      await cdp.send("Network.enable");
      const tools = await o.create(page, { rented: true, refusalsReturn: () => true,
        ...(proxy.username ? { proxyAuth: { username: proxy.username, password: proxy.password ?? "" } } : {}) });
      tools.setReadUrlPolicy(readUrlPolicy, embeddedReadUrlPolicy);
      // Registered after the gate's own route, so it runs first (Playwright runs routes last-registered first); every
      // other request falls back to the gate.
      await page.route("**/*", (route) => (HEAVY.has(route.request().resourceType()) ? route.abort("blockedbyclient") : route.fallback()).catch(() => {}));
      return { context, tools };
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  async function close(why?: "cap"): Promise<void> {
    const r = rented;
    rented = null;
    if (!r) return;
    current = direct;
    if (why === "cap" && site) emit({ site, outcome: "cap" });
    try { r.tools.release(); } catch { /* the tab may be gone */ }
    await r.context.close().catch(() => {});
  }

  // Codex review 6: a rented tab whose page or browser is gone (Chromium restarted) is dropped; the run goes on in the
  // cell's own tab (its reconnect wrapper gets a fresh page there).
  async function live(): Promise<PageTools> {
    if (rented && (rented.tools.page.isClosed() || !rented.context.browser()?.isConnected())) await close();
    return current ?? direct!;
  }

  const op = (t: PageTools): PageTools => {
    if (pendingOp !== undefined) { t.setOperation(pendingOp); pendingOp = undefined; }
    return t;
  };

  async function navigate(input: { url: string }): Promise<ToolResult<Snapshot>> {
    const d = direct!;
    const here = siteKeyOf(input.url);
    await live();
    if (rented && site && here === site) {
      // Codex review 5: the cell's rules again before each page through it (a sign-in since, the cap).
      const still = o.policy.allow(site);
      if (!still.ok) {
        await close(o.policy.room() <= 0 ? "cap" : undefined);
        if (o.policy.room() > 0) emit({ site, outcome: "not_allowed", why: still.why });
      } else {
        const t = rented.tools;
        current = t;
        const again = await op(t).navigate(input);
        return t.lastLoadStatus() === 503 ? unavailable(input.url) : again;
      }
    }
    current = d;
    const r = await op(d).navigate(input);
    const status = d.lastLoadStatus();
    if (!site || here !== site || tried || ended || d.isPaused() || !refusedLoad(r, status)) return status === 503 ? unavailable(input.url) : r;
    return tryRented(input.url, r, status);
  }

  // The integrator (live test round 2, s08): a security check page that a click, a scroll or a read on the cell's own tab
  // landed on (not a page load of navigate) is a refusal too: its address is loaded once through the rented address
  // before the model sees the check (and so before any help card). Only reads: the page's address, by GET.
  async function afterStep(r: unknown): Promise<unknown> {
    const d = direct!;
    if (!site || tried || ended || current !== d || d.isPaused()) return r;
    const latest = d.builder.latest;
    const url = latest?.raw.url;
    const kind = latest?.safety.pageKind;
    if (!url || siteKeyOf(url) !== site || typeof kind !== "string" || !REFUSED_KINDS.has(kind)) return r;
    return tryRented(url, r as ToolResult<Snapshot>, undefined);
  }

  // The one try through the rented address for this run and site (r: the cell's own refused answer).
  async function tryRented(url: string, r: ToolResult<Snapshot>, status: number | undefined): Promise<ToolResult<Snapshot>> {
    const d = direct!;
    const site_ = site!;
    const input = { url };
    const as503 = (x: ToolResult<Snapshot>) => (status === 503 ? unavailable(url) : x);
    tried = true;
    if (!o.policy.claim(site_)) { emit({ site: site_, outcome: "not_allowed", why: "this run already tried it" }); return as503(r); }
    const allow = o.policy.allow(site_);
    if (!allow.ok) { emit({ site: site_, outcome: "not_allowed", why: allow.why }); return as503(r); }
    let opened: { context: BrowserContext; tools: PageTools };
    try {
      opened = await open(allow.proxy);
    } catch (error) {
      emit({ site: site_, outcome: "refused_too", why: `the rented address did not open (${String((error as Error)?.message ?? error).slice(0, 120)})` });
      return as503(r);
    }
    rented = opened;
    let why = "";
    try {
      const again = await opened.tools.navigate(input);
      const warned = opened.tools.takeSiteWarnings();
      if (again.ok && !refusedLoad(again, opened.tools.lastLoadStatus()) && !warned.length && rented === opened) {
        // The site answered the rented address: the cell's own tab leaves the refused page and its warnings go (the
        // refusal was of the server's address, not of the customer). From here on this site's pages load in the rented tab.
        current = opened.tools;
        await d.leaveRefusedPage();
        d.dropSiteWarnings(site_);
        emit({ site: site_, outcome: "used" });
        return again;
      }
      const status = opened.tools.lastLoadStatus();
      why = rented !== opened ? "the month's allowance ran out" : !again.ok ? again.refusal.message.slice(0, 120)
        : status !== undefined && REFUSED_STATUS.has(status) ? `HTTP ${status}` : warned.length ? `HTTP ${warned[0]!.status}` : "a security check page";
    } catch (error) {
      why = String((error as Error)?.message ?? error).slice(0, 120);
    }
    if (rented === opened) await close();
    emit({ site: site_, outcome: "refused_too", why });
    return as503(r);
  }

  return {
    refusalsReturn: () => !!site && !tried && !ended && o.policy.allow(site).ok,
    wrap(tools: PageTools): PageTools {
      if (!site) return tools;
      direct = tools;
      current = tools;
      const own: Record<string, unknown> = {
        navigate,
        setReadUrlPolicy: (refuse: ((url: string) => boolean) | undefined, refuseEmbedded: ((url: string) => boolean) | undefined) => {
          readUrlPolicy = refuse; embeddedReadUrlPolicy = refuseEmbedded;
          tools.setReadUrlPolicy(refuse, refuseEmbedded); rented?.tools.setReadUrlPolicy(refuse, refuseEmbedded);
        },
        setOperation: (id: string) => { pendingOp = id; },
        // The customer takes the screen: the live screen shows the cell's own tab, so that is the one paused.
        pauseForCustomer: () => { current = tools; return tools.pauseForCustomer(); },
        takeSiteWarnings: (): SiteWarning[] => {
          const own = tools.takeSiteWarnings().filter((w) => !(rented && siteKeyOf(w.url) === site));
          return [...own, ...(rented ? rented.tools.takeSiteWarnings() : [])];
        },
        quarantine: async () => { ended = true; await close(); await tools.quarantine(); },
        release: () => { ended = true; void close(); tools.release(); },
      };
      const STEPS = new Set(["snapshot", "click", "type", "scroll", "readList", "outwardAction", "continueOutward", "requestHelp", "completeHelp"]);
      const AFTER_STEPS = new Set(["snapshot", "click", "scroll"]);
      return new Proxy(tools, {
        get(_target, name) {
          const key = String(name);
          if (Object.hasOwn(own, key)) return own[key];
          const t = current ?? tools;
          const value = Reflect.get(t, name, t);
          if (typeof value !== "function") return value;
          if (!STEPS.has(key)) return value.bind(t);
          return async (...args: unknown[]) => {
            const now = await live();
            const r = await (Reflect.get(op(now), name, now) as (...a: unknown[]) => unknown).apply(now, args);
            return AFTER_STEPS.has(key) ? afterStep(r) : r;
          };
        },
        set(_target, name, value) { const t = current ?? tools; return Reflect.set(t, name, value, t); },
        has(_target, name) { return Object.hasOwn(own, String(name)) || Reflect.has(current ?? tools, name); },
      });
    },
  };
}
