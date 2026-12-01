// Getting a page. attach() opens a NEW page in an existing Chrome and closes only that page on exit.
// launch() starts Chromium for tests.
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GateController } from "./gate.ts";

export interface BrowserSession {
  page: Page;
  context: BrowserContext;
  browser: Browser;
  mode: "attach" | "launch";
  close(): Promise<void>;
  // ops-hardening (reconnect): the browser is connected and the page is open and has not crashed (a renderer the
  // kernel killed at the cell's memory limit). Cheap, no round trip.
  alive(): boolean;
  // ...and the page answers a script within timeoutMs (a dead or hung renderer does not).
  answers(timeoutMs?: number): Promise<boolean>;
  // A fresh page when this one is gone or does not answer: a new tab in the same browser, or (the browser restarted)
  // a new CDP connection, tried until the browser is back or waitMs passes. page, context and browser change in place;
  // onReconnect listeners run after. One at a time. True when it changed the page, false when the page was fine.
  ensure(opts?: { waitMs?: number; answerMs?: number }): Promise<boolean>;
  onReconnect(listener: (session: BrowserSession) => void): void;
}

// Chromium for tests: TALLIS_CHROMIUM, then Playwright's own download, then the newest cached one.
export function findChromium(): string | undefined {
  if (process.env.TALLIS_CHROMIUM) return process.env.TALLIS_CHROMIUM;
  try {
    const own = chromium.executablePath();
    if (own && existsSync(own)) return own;
  } catch { /* not installed */ }
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cache)) {
    const dirs = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const d of dirs) {
      for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const p = join(cache, d, sub);
        if (existsSync(p)) return p;
      }
    }
  }
  return undefined;
}

// serviceWorkers: "allow" only for tests of a browser whose service workers run (a real Chrome). [review f1]
export async function launch(opts: { headless?: boolean; args?: string[]; serviceWorkers?: "allow" | "block" } = {}): Promise<BrowserSession> {
  const browser = await chromium.launch({ headless: opts.headless ?? true, executablePath: findChromium(), args: opts.args ?? [] });
  const context = await browser.newContext({ serviceWorkers: opts.serviceWorkers ?? "block", viewport: { width: 1280, height: 900 } });
  const page = await GateController.openJobTab(context);
  // A launched browser that is gone does not come back (tests only): ensure() then fails.
  return reconnecting({ page, context, browser, mode: "launch" }, async (s) => {
    if (!s.browser.isConnected()) throw new Error("the launched browser has been closed");
    return { page: await GateController.openJobTab(s.context), context: s.context, browser: s.browser };
  }, async (s) => { await s.browser.close().catch(() => {}); });
}

// Attach to a Chrome that runs with --remote-debugging-port. Never touches other tabs. `downloadsDir` (files-2 slice
// 3): where the browser saves downloads (a folder the browser's user can write and the cell can read); absent =
// Playwright's own temporary folder.
export async function attach(cdpPort: number, host = "127.0.0.1", { downloadsDir, noDefaults = false }: { downloadsDir?: string; noDefaults?: boolean } = {}): Promise<BrowserSession> {
  const connect = async () => {
    const browser = await chromium.connectOverCDP(`http://${host}:${cdpPort}`, { timeout: 5000, ...(noDefaults ? { noDefaults: true } : {}), ...(downloadsDir ? { artifactsDir: downloadsDir } : {}) });
    try {
      const context = browser.contexts()[0] ?? await within(browser.newContext(), 5000, "browser context did not open in time");
      const page = await within(ownPage(context), 5000, "browser tab did not open in time", late => { void late.close().catch(() => {}); });
      return { browser, context, page };
    } catch (error) { void browser.close().catch(() => {}); throw error; }
  };
  const first = await connect();
  return reconnecting({ ...first, mode: "attach" }, (s) => reopenAttached(s, connect, ownPage), async (s) => {
    // A lost page-close acknowledgement must not prevent disconnecting the stale driver connection.
    await within(s.page.close(), 2000, "browser tab did not close in time").catch(() => {});
    // For a CDP-connected browser this disconnects; the Chrome and its other tabs stay as they
    // were (tested in level0.test.ts against a Chromium we launch ourselves).
    await within(s.browser.close(), 2000, "browser connection did not close in time").catch(() => {});
  });
}

// The tab alone went away (closed from the live screen) or hangs: a new tab in the same browser. The browser restarted
// (supervisord): a new connection. native-browse (BUGS MG5, a VM cell): the old connection may still say it is connected
// while everything behind it is closed ("Target page, context or browser has been closed"); then it is let go and a new
// connection is made, instead of trying the dead one until the wait runs out.
const CLOSED_TARGET = /has been closed|Target closed|Browser closed|browser has disconnected/i;
export async function reopenAttached(s: Parts, connect: () => Promise<Parts>, newTab: (context: BrowserContext) => Promise<Page>): Promise<Parts> {
  if (s.browser.isConnected()) {
    try {
      return { browser: s.browser, context: s.context, page: await newTab(s.context) };
    } catch (error) {
      if (!CLOSED_TARGET.test(String((error as Error)?.message ?? ""))) throw error;
      await s.browser.close().catch(() => {});
    }
  }
  return connect();
}

// A new tab of ours. Requests a service worker would answer must still pass our page's gate.
async function ownPage(context: BrowserContext): Promise<Page> {
  const page = await GateController.openJobTab(context);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable").catch(() => {});
  await cdp.send("Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
  return page;
}

// browser-jobs lane (parity gap 7, Jev pages_one_context 0.98): one more job's tab in the same browser and the same
// (default, persistent) context as `base`, so it has the customer's sign-ins. Over CDP a new context would be off the
// record (no sign-ins at all). It follows `base` through a reconnect (a new tab in base's context once base is back);
// close() closes this tab only, never the browser or another tab.
const NO_HOST = () => true;
export async function jobTab(base: BrowserSession, { waitMs = 20_000 }: { waitMs?: number } = {}): Promise<BrowserSession> {
  // Codex BJ-01: the tab is gated from its first moment, every web host refused until its run's tools configure the same
  // gate, so no request of it is ever unrouted or let through before its run.
  const open = async (): Promise<Parts> => {
    if (!base.browser?.isConnected()) await base.ensure({ waitMs });
    const own = base.mode === "attach" ? await ownPage(base.context) : await GateController.openJobTab(base.context);
    try { await GateController.forPage(own, { ownsContext: true, blockedHost: NO_HOST }); } catch (error) { await own.close().catch(() => {}); throw error; }
    return { page: own, context: base.context, browser: base.browser };
  };
  const first = await open();
  return reconnecting({ ...first, mode: base.mode }, async () => open(), async (s) => {
    await GateController.dispose(s.page).catch(() => {});
    await s.page.close().catch(() => {});
  });
}







export interface AgentProfiles {
  // One more tab in the agent's own context (opened, from its saved state, the first time), gated from its first
  // moment as jobTab's; it follows the browser through a restart as jobTab's does.
  tab(agentId: string): Promise<BrowserSession>;
  // Writes the agent's context's storage state now; false when the agent has no open context.
  save(agentId: string): Promise<boolean>;
  // Saves (unless forget) and closes the agent's context and every tab of it; forget also removes its saved state.
  close(agentId: string, opts?: { forget?: boolean }): Promise<void>;
  // The agents with an open context now.
  open(): string[];
}
const PROFILE_ID = /^a[1-9][0-9]{0,2}$/;
// Codex review (part 2): one step at a time per agent (save, close, forget), so a save that was on its way never writes
// sign-ins back after a forget; a closing context leaves the list at once, and a new one waits for the close to end.
export function agentProfiles(base: BrowserSession, { dir, waitMs = 20_000 }: { dir: string; waitMs?: number }): AgentProfiles {
  const contexts = new Map<string, Promise<BrowserContext>>();
  const steps = new Map<string, Promise<unknown>>();
  const fileOf = (agentId: string) => {
    if (!PROFILE_ID.test(agentId)) throw new Error("not an agent id");
    return join(dir, `${agentId}.json`);
  };
  const inTurn = <T>(agentId: string, step: () => Promise<T>): Promise<T> => {
    const before = steps.get(agentId) ?? Promise.resolve();
    const mine = before.then(step, step);
    const settled = mine.then(() => {}, () => {});
    steps.set(agentId, settled);
    void settled.then(() => { if (steps.get(agentId) === settled) steps.delete(agentId); });
    return mine;
  };
  const contextOf = async (agentId: string): Promise<BrowserContext> => {
    const file = fileOf(agentId);
    const known = contexts.get(agentId);
    if (known) {
      const context = await known.catch(() => null);
      if (context && context.browser()?.isConnected()) return context;
      if (contexts.get(agentId) === known) contexts.delete(agentId);
    }
    const opening = (async () => {
      await steps.get(agentId);
      if (!base.browser?.isConnected()) await base.ensure({ waitMs });
      // viewport null: the page is the window's own size (the live screen shows the window, as for the cell's tab).
      return base.browser.newContext({ viewport: null, serviceWorkers: "block", ...(existsSync(file) ? { storageState: file } : {}) });
    })();
    contexts.set(agentId, opening);
    opening.catch(() => { if (contexts.get(agentId) === opening) contexts.delete(agentId); });
    return opening;
  };
  const write = async (context: BrowserContext | null, file: string) => {
    if (!context || !context.browser()?.isConnected()) return false;
    const state = await context.storageState({ indexedDB: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
    renameSync(temporary, file);
    return true;
  };
  return {
    async tab(agentId) {
      const open = async (): Promise<Parts> => {
        const context = await contextOf(agentId);
        const own = await GateController.openJobTab(context);
        try { await GateController.forPage(own, { ownsContext: true, blockedHost: NO_HOST }); } catch (error) { await own.close().catch(() => {}); throw error; }
        return { page: own, context, browser: context.browser() ?? base.browser };
      };
      return reconnecting({ ...(await open()), mode: base.mode }, async () => open(), async (s) => {
        await GateController.dispose(s.page).catch(() => {});
        await s.page.close().catch(() => {});
      });
    },
    // The context as it is when save is asked (Codex review 2: a context opened after it waits for this save, so the
    // save never waits for that one).
    async save(agentId) {
      const file = fileOf(agentId);
      const known = contexts.get(agentId);
      return inTurn(agentId, async () => write(known ? await known.catch(() => null) : null, file));
    },
    async close(agentId, { forget = false } = {}) {
      const file = fileOf(agentId);
      const known = contexts.get(agentId);
      contexts.delete(agentId);
      return inTurn(agentId, async () => {
        const context = known ? await known.catch(() => null) : null;
        if (!forget) await write(context, file).catch(() => false);
        await context?.close().catch(() => {});
        if (forget) rmSync(file, { force: true });
      });
    },
    open: () => [...contexts.keys()],
  };
}

type Parts = { page: Page; context: BrowserContext; browser: Browser };

// Pages whose renderer crashed: still open, never answering again.
const CRASHED = new WeakSet<Page>();
function watchCrash(page: Page): void { page.on("crash", () => CRASHED.add(page)); }
export function pageGone(page: Page): boolean {
  return page.isClosed() || CRASHED.has(page) || !page.context().browser()?.isConnected();
}

// A promise that gives up after ms (review f4: a Playwright call on a dying browser may never settle). onLate gets
// what the promise gives after that, so a late new tab is closed, not left behind.
function within<T>(promise: Promise<T>, ms: number, what: string, onLate?: (value: T) => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let late = false;
  promise.then((value) => { if (late) onLate?.(value); }, () => {});
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => { late = true; reject(new Error(what)); }, Math.max(0, ms)); })])
    .finally(() => clearTimeout(timer));
}

// Exported for tests (fake parts); attach() and launch() are the real ones.
export function reconnecting(start: Parts & { mode: "attach" | "launch" }, reopen: (s: BrowserSession) => Promise<Parts>, closeNow: (s: BrowserSession) => Promise<void>): BrowserSession {
  const listeners: Array<(s: BrowserSession) => void> = [];
  watchCrash(start.page);
  let pending: Promise<boolean> | null = null;
  const session: BrowserSession = {
    ...start,
    close: () => closeNow(session),
    alive: () => session.browser.isConnected() && !pageGone(session.page),
    answers: async (timeoutMs = 3000) => {
      if (!session.alive()) return false;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
      try {
        return await Promise.race([session.page.evaluate(() => 1).then((v) => v === 1, () => false), late]);
      } finally { clearTimeout(timer); }
    },
    ensure: (opts = {}) => {
      pending ??= renew(opts).finally(() => { pending = null; });
      return pending;
    },
    onReconnect: (listener) => { listeners.push(listener); },
  };
  // waitMs bounds the whole reconnect, every Playwright call in it too (review f4): after it, ensure() fails and a
  // late answer never changes the session.
  const renew = async ({ waitMs = 20_000, answerMs = 3000 }: { waitMs?: number; answerMs?: number }): Promise<boolean> => {
    if (session.alive() && await session.answers(answerMs)) return false;
    const until = Date.now() + waitMs;
    const old = session.page;
    // Review f1: the old tab's gate stops watching the context first, or (owning the whole context, as in the cell)
    // it closes the new tab as a window of the old one.
    await within(GateController.dispose(old), until - Date.now(), "the old tab's gate did not let go in time").catch(() => {});
    for (let delay = 250; ; delay = Math.min(delay * 2, 2000)) {
      try {
        const next = await within(reopen(session), until - Date.now(), "the browser did not come back in time",
          (late) => { if (late.page !== old) void late.page.close().catch(() => {}); });
        watchCrash(next.page);
        Object.assign(session, next);
        break;
      } catch (error) {
        if (Date.now() + delay >= until) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    // A hung or crashed tab of ours is closed, so tabs do not pile up (bounded: a dead tab may never answer).
    if (!old.isClosed()) void within(old.close(), 2000, "close").catch(() => {});
    for (const listener of listeners) { try { listener(session); } catch { /* a listener never stops a reconnect */ } }
    return true;
  };
  return session;
}








export const PAGE_STEPS: ReadonlySet<string> = new Set(["navigate", "snapshot", "click", "type", "scroll"]);
const RECOVERABLE_READS: ReadonlySet<string> = new Set(["navigate", "snapshot", "captureFull", "readList", "completeHelp", "readForRecheck"]);
const OBSERVE_AFTER: ReadonlySet<string> = new Set(["click", "type", "scroll"]);
const OUTWARD_STEPS: ReadonlySet<string> = new Set(["outwardAction", "continueOutward"]);
export const REOPENS_MAX = 3;

export async function reconnectingTools<T extends object>(session: BrowserSession, open: (page: Page) => Promise<T>, opts: { waitMs?: number } = {}): Promise<T> {
  await session.ensure(opts);
  let page = session.page;
  let outwardRunning = 0;
  // A driver promise may stay pending after the watchdog replaces Chromium. Observe peer loss independently
  // of that promise; leave healthy customer/authority waits alone, and never detach an outward attempt.
  const attached = <R>(at: Page, action: () => Promise<R>, ms?: number, onLate?: (value: R) => void): Promise<R> => {
    let monitor: ReturnType<typeof setInterval> | undefined, deadline: ReturnType<typeof setTimeout> | undefined, ended = false;
    const work = Promise.resolve().then(action);
    work.then(value => { if (ended) onLate?.(value); }, () => {});
    const lost = new Promise<never>((_, reject) => {
      monitor = setInterval(() => {
        if (outwardRunning === 0 && pageGone(at)) reject(new Error('browser read stopped: Target closed'));
      }, 100);
      if (ms !== undefined) deadline = setTimeout(() => reject(new Error('browser recovery stage timed out')), Math.max(0, ms));
    });
    return Promise.race([work, lost]).finally(() => { ended = true; clearInterval(monitor); clearTimeout(deadline); });
  };
  const makeTools = () => {
    const at = session.page;
    return attached(at, () => open(at), opts.waitMs ?? 20_000,
      late => { try { (late as { release?: () => void }).release?.(); } catch { /* the abandoned factory no longer owns a run */ } });
  };
  let current = await makeTools();
  let reopens = 0;
  const settings = new Map<string, unknown[]>();
  const renew = async (hung = false): Promise<boolean> => {
    if (outwardRunning > 0 || reopens >= REOPENS_MAX || (!hung && !pageGone(page))) return false;
    reopens += 1;
    await session.ensure(opts);
    const old = current as { release?: () => void };
    try { old.release?.(); } catch { /* the old page is gone */ }
    current = await makeTools();
    page = session.page;
    for (const [key, args] of settings) {
      const setter: unknown = Reflect.get(current, key);
      if (typeof setter === "function") setter.apply(current, args);
    }
    return true;
  };
  const restore = async (url: string) => {
    if (!url || url === "about:blank") return;
    // Restore only through the new tools' navigation gate, never page.goto on an unchecked URL.
    const navigate = Reflect.get(current, "navigate", current);
    if (typeof navigate !== "function") throw new Error("The browser read could not be restored");
    const owner = current;
    const result = await attached(page, async () => navigate.call(owner, { url }), opts.waitMs ?? 20_000);
    if (result && typeof result === "object" && "ok" in result && result.ok === false) throw new Error("The browser read could not be restored");
  };
  return new Proxy(current, {
    get(_target, name) {
      const key = String(name);
      const value = Reflect.get(current, name, current);
      if (typeof value !== "function") return value;
      if (["setOperation", "setReadUrlPolicy", "setReadAuthority", "setAuthorityQuestionSink", "setIdentityAuthority", "setClaimObserver"].includes(key)) return (...args: unknown[]) => { settings.set(key, args); return (Reflect.get(current, name, current) as (...a: unknown[]) => unknown).apply(current, args); };
      if (!PAGE_STEPS.has(key) && !RECOVERABLE_READS.has(key) && !OUTWARD_STEPS.has(key)) return value.bind(current);
      return async (...args: unknown[]) => {
        const url = page.url?.() ?? "";
        const replaced = await renew();
        if (replaced && RECOVERABLE_READS.has(key) && key !== "navigate" && key !== "readForRecheck") await restore(url);
        const outward = OUTWARD_STEPS.has(key);
        if (outward) outwardRunning += 1;
        try {
          try {
            const owner = current;
            const call = async () => (Reflect.get(owner, name, owner) as (...a: unknown[]) => unknown).apply(owner, args);
            const result = outward ? await call() : await attached(page, call);
            const refusal = (result as { ok?: boolean; refusal?: { pageUnreadable?: boolean } } | undefined)?.refusal;
            if (OBSERVE_AFTER.has(key) && refusal?.pageUnreadable && !await session.answers(300)) throw new Error("browser read stopped after the action");
            return result;
          } catch (error) {
            // Only reads replay. A click, typing or outward step may already have changed the site.
            if ((!RECOVERABLE_READS.has(key) && !OBSERVE_AFTER.has(key)) || outwardRunning > 0) throw error;
            const timedOut = (error as { code?: string })?.code === "timeout" || /timeout|timed out|read stopped|Target crashed|Page crashed|Target closed|has been closed/i.test(String(error));
            const hung = !pageGone(page) && timedOut && !await session.answers(300);
            const afterUrl = page.url?.() ?? url;
            if (!await renew(hung)) throw error;
            if (OBSERVE_AFTER.has(key)) {
              await restore(afterUrl);
              const capture = Reflect.get(current, "captureFull", current);
              if (typeof capture !== "function") throw error;
              const owner = current;
              const snapshot = await attached(page, async () => capture.call(owner));
              return { ok: false, refusal: { code: "stale_ref", message: "The browser stopped after this step. It was not repeated. Read the page before continuing.", snapshot } };
            }
            if (key !== "navigate" && key !== "readForRecheck") await restore(url);
            // Exactly one replay per call; repeated failure reaches the runner's retained plan path.
            const owner = current;
            return await attached(page, async () => (Reflect.get(owner, name, owner) as (...a: unknown[]) => unknown).apply(owner, args));
          }
        } finally {
          if (outward) outwardRunning -= 1;
        }
      };
    },
    set(_target, name, value) { return Reflect.set(current, name, value, current); },
    has(_target, name) { return Reflect.has(current, name); },
  });
}
