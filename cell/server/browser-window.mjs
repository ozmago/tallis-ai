// native-pane (decision 17): the cell browser's windows follow the viewer's frame, so the pane shows the
// page itself, 1 to 1, with no black bars and none of the remote browser's own bars.
//
// One CDP call per window does it: Browser.setWindowBounds with the window's top at minus the height of
// its own bars (tab strip, address bar), so the page starts at the screen's top left and is exactly as
// large as the frame. Xvfb refuses a RandR resize, so the screen (SCREEN, the same numbers as the Xvfb
// line in cell/supervisord.conf) is as large as the largest frame and only windows change. A window the
// page opens later (a sign-in popup) gets the same place and size when it appears.
//
// Nothing here reads or changes a page's content. The bars' height is read in an isolated world (the
// page's own script cannot change what that read answers) and is never trusted beyond 0 to MAX_BARS.
export const SCREEN = Object.freeze({ width: 1920, height: 1440 });
// Chromium's own smallest window is 500 px wide; nothing smaller is asked for.
export const MIN_SIZE = Object.freeze({ width: 320, height: 240 });
// pane-cold: the one short line when the cell's browser cannot reach the network (not "The browser did not answer.").
export const OFFLINE_LINE = "No internet in Tallis's browser right now.";
// Chromium's own word for a machine with no network at all; and its words for a page that could not be reached for a
// reason that may be the network (or may be only that site): those count only when the cell's own lookup agrees.
const DISCONNECTED = "net::ERR_INTERNET_DISCONNECTED";
const MAYBE_OFFLINE = /^net::ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ADDRESS_UNREACHABLE|NETWORK_CHANGED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|CONNECTION_TIMED_OUT|TIMED_OUT)$/;
const LOOKUP_MS = 2500;
// A reserved name (RFC 2606) that always exists: no name server answering for it too means the cell's network, not
// one site's.
const ALWAYS_THERE = "example.com";

// pane-cold: does the cell itself fail to look names up because no name server answers (EAI_AGAIN), both the page's
// and a name that always exists, not because the name does not exist (ENOTFOUND)? A slow or other answer is not
// taken as offline (Codex review: one site's trouble is never called "no internet").
export async function dnsOffline(hostname, { lookup = (name) => import("node:dns").then((dns) => dns.promises.lookup(name)), ms = LOOKUP_MS } = {}) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  const noAnswer = (name) => Promise.resolve().then(() => lookup(name)).then(() => false, (error) => error?.code === "EAI_AGAIN");
  try {
    return await Promise.race([Promise.all([noAnswer(hostname), noAnswer(ALWAYS_THERE)]).then((both) => both.every(Boolean)), late]);
  } finally { clearTimeout(timer); }
}
const MAX_BARS = 200;
// A browser window always has some bar of its own (a popup's is about 35 px). A page that says its window
// has none is a tab in the background with old numbers.
const MIN_BARS = 8;
const CALL_TIMEOUT_MS = 3000;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// The size a frame may ask for: whole pixels, within the screen. Null when it is not a size at all.
export function wantedSize(width, height, screen = SCREEN) {
  if (typeof width !== "number" || typeof height !== "number" || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < 1 || height < 1) return null;
  return {
    width: clamp(Math.round(width), MIN_SIZE.width, screen.width),
    height: clamp(Math.round(height), MIN_SIZE.height, screen.height),
  };
}

// A CDP connection to the browser itself (not to one page): send(method, params, sessionId), events, close.
// Every step has a deadline: a browser that accepts the connection and then says nothing is an error.
export async function connectBrowser(cdpPort = 9222, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
  const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the browser's CDP socket did not open in time")), timeoutMs);
      const fail = (why) => () => { clearTimeout(timer); reject(new Error(why)); };
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", fail("the browser's CDP socket did not open"), { once: true });
      socket.addEventListener("close", fail("the browser's CDP socket closed before it opened"), { once: true });
    });
  } catch (error) {
    try { socket.close(); } catch { /* never opened */ }
    throw error;
  }
  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();
  const closers = new Set();
  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    if (message.id) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result ?? {});
      return;
    }
    for (const listener of listeners) { try { listener(message); } catch { /* a listener never breaks the socket */ } }
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error("the browser's CDP socket closed")); }
    pending.clear();
    for (const closer of closers) closer();
  });
  return {
    // `wait`: a longer deadline for one call (a print), else the connection's.
    send(method, params = {}, sessionId = undefined, { wait = timeoutMs } = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, wait);
        timer.unref?.();
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    },
    onEvent(listener) { listeners.add(listener); },
    onClose(closer) { closers.add(closer); },
    close() { try { socket.close(); } catch { /* already closed */ } },
  };
}

// The browser's pages, the one last brought to the front first: Chromium's /json/list sorts by each page's last
// activation (a tab picked, a driver's bringToFront, a tab a link opened). Work in a tab in the background (navigate,
// click, screenshot) does not reorder it.
export async function activationOrder(cdpPort = 9222, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
  const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(timeoutMs) })).json();
  return Array.isArray(list) ? list.filter((target) => target?.type === "page" && typeof target.id === "string").map((target) => target.id) : [];
}

const always = () => true;

export class BrowserWindows {
  // mayFitNew: may a window that just appeared be placed now? (The cell says no while a run works.)
  // order: the page ids, the one last brought to the front first (activationOrder).
  constructor({ cdpPort = 9222, connect = () => connectBrowser(cdpPort), order = () => activationOrder(cdpPort), screen = SCREEN, settleMs = 120, settleTries = 6, newWindowMs = 400, timers = { setTimeout, clearTimeout }, mayFitNew = always, offline = async () => false, localDns = true } = {}) {
    this.connect = connect;
    // pane-cold: offline(hostname): true when the cell's network is down (the pane then says so in one line); the cell
    // passes dnsOffline.
    this.offline = offline;
    this.localDns = localDns;
    this.order = order;
    // browser-tabs: told after the pane changed which tab is in front (the live screen follows at once, not a second later).
    this.tabListeners = new Set();
    this.mayFitNew = mayFitNew;
    this.screen = screen;
    this.settleMs = settleMs;
    this.settleTries = settleTries;
    this.newWindowMs = newWindowMs;
    this.timers = timers;
    this.connection = null;
    this.connecting = null;
    // The size in force: what the last fit asked for. Null until a frame asked (the browser's own start size).
    this.wanted = null;
    // Each window's bars as last read (used when its page does not answer for a moment).
    this.barsByWindow = new Map();
    this.queue = Promise.resolve();
  }

  // One at a time: a fit and a measure never interleave their CDP calls.
  run(work) {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => {});
    return result;
  }

  wait() {
    return new Promise((resolve) => { this.timers.setTimeout(resolve, this.settleMs); });
  }

  async cdp() {
    if (this.connection) return this.connection;
    this.connecting ??= (async () => {
      const connection = await this.connect();
      try {
        connection.onClose?.(() => { if (this.connection === connection) this.connection = null; });
        // A window opened later (a popup) takes the size in force once it exists. Whether it may is asked
        // when the work runs, and again before each window is moved: never on the word of an earlier moment.
        connection.onEvent?.((message) => {
          if (message.method !== "Target.targetCreated" || message.params?.targetInfo?.type !== "page") return;
          if (this.wanted === null) return;
          const timer = this.timers.setTimeout(() => {
            void this.run(async () => {
              if (this.wanted === null || !this.mayFitNew()) return;
              await this.fitAll(this.wanted, this.mayFitNew);
            }).catch(() => {});
          }, this.newWindowMs);
          timer.unref?.();
        });
        await connection.send("Target.setDiscoverTargets", { discover: true });
      } catch (error) {
        connection.close?.();
        throw error;
      }
      this.connection = connection;
      return connection;
    })().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  // Every browser window that holds a page, with its tabs: [{ windowId, bounds, targetIds }], the one with the
  // most tabs first (the main window; a popup has one).
  async windows(cdp) {
    const { targetInfos = [] } = await cdp.send("Target.getTargets");
    const byWindow = new Map();
    for (const target of targetInfos) {
      if (target.type !== "page") continue;
      let found;
      try { found = await cdp.send("Browser.getWindowForTarget", { targetId: target.targetId }); } catch { continue; }
      const entry = byWindow.get(found.windowId) ?? { windowId: found.windowId, bounds: found.bounds, targetIds: [] };
      entry.targetIds.push(target.targetId);
      byWindow.set(found.windowId, entry);
    }
    for (const windowId of this.barsByWindow.keys()) if (!byWindow.has(windowId)) this.barsByWindow.delete(windowId);
    return [...byWindow.values()].sort((a, b) => b.targetIds.length - a.targetIds.length);
  }

  // The height of the window's own bars, in screen pixels, from the page it shows now. Read where the page's
  // script cannot change the answer, and kept within sane limits. Only the tab in front knows the window's
  // real size (a tab in the background keeps old numbers, and says it is visible when a driver holds its
  // focus): it is the page whose outer size is the window's own size and that leaves room for bars. A zoomed
  // page counts its inner size in larger pixels; its outer width over its inner width is that zoom (the
  // window has no side borders), so the page's height in screen pixels is its inner height times it.
  // Null when no page says so (for a moment after a resize, or when no page answers).
  async bars(cdp, window) {
    for (const targetId of window.targetIds) {
      let sessionId = null;
      try {
        ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
        const { frameTree } = await cdp.send("Page.getFrameTree", {}, sessionId);
        const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id }, sessionId);
        const answer = await cdp.send("Runtime.evaluate", { contextId: executionContextId,
          expression: "[innerWidth, innerHeight, outerWidth, outerHeight, screen.width]", returnByValue: true }, sessionId);
        const [innerWidth, innerHeight, outerWidth, outerHeight, screenWidth] = Array.isArray(answer.result?.value) ? answer.result.value : [];
        if (![innerWidth, innerHeight, outerWidth, outerHeight].every((n) => Number.isInteger(n) && n > 0)) continue;
        if (outerWidth !== window.bounds?.width || outerHeight !== window.bounds?.height) continue;
        const zoom = outerWidth / innerWidth;
        if (!(zoom >= 0.2 && zoom <= 5.5)) continue;
        // live-gaps (QW17): a tab a phone holds lays out at the phone's size (the screencast's device override): its inner
        // size and its screen are the phone's, not the window's, so it says nothing of the bars. Its screen, in screen
        // pixels, is not the cell's screen.
        if (Number.isFinite(screenWidth) && Math.abs(Math.round(screenWidth * zoom) - this.screen.width) > 2) continue;
        const top = outerHeight - Math.round(innerHeight * zoom);
        if (top < MIN_BARS) continue;
        return { top: Math.min(top, MAX_BARS) };
      } catch { /* the next page of this window */ } finally {
        if (sessionId) await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      }
    }
    return null;
  }

  // What a viewer shows, in screen pixels. "page": where the window's page is. "window": the part of the
  // whole window that is on the screen, its own bars included (the customer in control needs the address bar).
  rect(bounds, bars, part = "page") {
    const top = part === "window" ? 0 : bars?.top ?? 0;
    const y = Math.max(0, bounds.top + top);
    return { x: Math.max(0, bounds.left), y, width: Math.max(1, bounds.width), height: Math.max(1, bounds.top + bounds.height - y) };
  }

  // size: { width, height, bars }. bars "hidden" (watching): the page is width x height, the window's own
  // bars above the screen's top edge. bars "shown" (the customer in control): the whole window is width x
  // height at the top left, so the page is lower by the bars' height. `may` is asked again before each
  // window is changed: a run that started meanwhile stops the rest. False when it stopped.
  async fitAll(size, may = always) {
    const cdp = await this.cdp();
    let windows = await this.windows(cdp);
    // A maximized or full-screen window takes no bounds and hides its bars: first back to a normal window,
    // then everything is read anew.
    let restored = false;
    for (const window of windows) {
      if (!window.bounds?.windowState || window.bounds.windowState === "normal") continue;
      if (!may()) return false;
      await cdp.send("Browser.setWindowBounds", { windowId: window.windowId, bounds: { windowState: "normal" } });
      this.barsByWindow.delete(window.windowId);
      restored = true;
    }
    if (restored) { await this.wait(); windows = await this.windows(cdp); }
    for (const window of windows) {
      const read = await this.bars(cdp, window);
      if (read !== null) this.barsByWindow.set(window.windowId, read);
      const bars = read ?? this.barsByWindow.get(window.windowId) ?? null;
      // A window whose page does not answer and whose bars were never seen goes into view whole: nothing
      // of it is ever left above the top edge by a guess.
      const hidden = size.bars !== "shown" && bars !== null;
      const bounds = hidden
        ? { left: 0, top: -bars.top, width: size.width, height: size.height + bars.top }
        : { left: 0, top: 0, width: size.width, height: size.height };
      const now = window.bounds ?? {};
      if (now.left === bounds.left && now.top === bounds.top && now.width === bounds.width && now.height === bounds.height) continue;
      if (!may()) return false;
      await cdp.send("Browser.setWindowBounds", { windowId: window.windowId, bounds });
    }
    return true;
  }

  // Where the main window's page (or the window) is now: { page, settled }. After a resize the page in front
  // takes a moment to learn its new size: a few tries. `settled` false means no page confirmed the window's
  // size; the answer is then the window's own numbers with the bars last seen.
  async measureUnlocked(part = "page") {
    const cdp = await this.cdp();
    let main = null;
    for (let attempt = 0; attempt < this.settleTries; attempt += 1) {
      if (attempt > 0) await this.wait();
      [main] = await this.windows(cdp);
      if (!main) throw new Error("the browser has no window");
      const bars = await this.bars(cdp, main);
      if (bars !== null) {
        this.barsByWindow.set(main.windowId, bars);
        return { page: this.rect(main.bounds, bars, part), settled: true };
      }
    }
    return { page: this.rect(main.bounds, this.barsByWindow.get(main.windowId) ?? null, part), settled: false };
  }

  // The main window follows a frame of `width` x `height` (within the screen) at the screen's top left; see
  // fitAll for `bars`. `may` says whether the size may change; it is asked when the work runs (it may have
  // waited behind other work) and before each window is changed. Answers { applied, settled, page }: `page`
  // is what the frame shows, { x, y, width, height } on the screen. Throws when the browser does not answer.
  async fit({ width, height, bars = "hidden", may = always }) {
    const size = wantedSize(width, height, this.screen);
    if (size === null) throw new Error("not a size");
    const part = bars === "shown" ? "window" : "page";
    return this.run(async () => {
      if (!may()) return { applied: false, ...(await this.measureUnlocked(part)) };
      this.wanted = { ...size, bars: bars === "shown" ? "shown" : "hidden" };
      const applied = await this.fitAll(this.wanted, may);
      return { applied, ...(await this.measureUnlocked(part)) };
    });
  }

  // live-gaps (QW17): the bars of each window not yet read, read now. The screencast asks this before it lays a tab out
  // at a phone's size: after that the tab tells nothing of its window's bars, and a fit that never saw them put the
  // whole window, bars too, into the phone's pane (the page came out shorter than the pane: a grey band under it).
  async learnBars() {
    return this.run(async () => {
      const cdp = await this.cdp();
      for (const window of await this.windows(cdp)) {
        if (this.barsByWindow.has(window.windowId)) continue;
        const read = await this.bars(cdp, window);
        if (read !== null) this.barsByWindow.set(window.windowId, read);
      }
    });
  }

  // The customer gave the browser back: the bars go above the top edge again, at the size in force, before
  // a run reads the page anew. Null when there is nothing to hide (no frame asked for a size, the bars are
  // hidden, or `may` says no); else { settled }: whether the page in front confirmed its new size.
  async hideBars({ may = always } = {}) {
    return this.run(async () => {
      if (this.wanted === null || this.wanted.bars !== "shown" || !may()) return null;
      this.wanted = { ...this.wanted, bars: "hidden" };
      if (!(await this.fitAll(this.wanted, may))) return null;
      return { settled: (await this.measureUnlocked("page")).settled };
    });
  }

  // What a frame shows now, with nothing changed: { page, settled }, the page ("page") or the whole window.
  async measure(part = "page") {
    return this.run(() => this.measureUnlocked(part === "window" ? "window" : "page"));
  }

  // ---- pane-direct (decision 24): the pane's own tabs and address line --------------------------------------

  // Each tab that holds a page: { id, title, url, active }, in the browser's own order. `active`: the tab in front of
  // its window, the one of that window the browser brought to the front last (`order`, Chromium's /json/list, which
  // lists pages by when each was last shown). Not "the tab whose page draws frames": once the agent's driver is attached
  // every tab draws and says it is visible (browser-tabs, 2026-10-14). When the order cannot be read, the window's first
  // tab counts. Reads no page content.
  async tabs() {
    return (await this.shown()).tabs;
  }

  // { tabs, front, known }: the tabs as above; `front`, the one tab the live screen shows (the page brought to the front
  // last of all: a sign-in popup while it is open, then the main window's tab again); `known`, whether the browser's
  // order was read. Without it, `front` is the first tab of the window with the most tabs: a guess good enough to show,
  // never to act on (browser-tabs review: nothing is switched or typed into on a guess).
  async shown() {
    const cdp = await this.cdp();
    const { targetInfos = [] } = await cdp.send("Target.getTargets");
    // paste-restart (MG4): a tab between two addresses (its url "" for a moment as a navigation starts) is still a tab.
    // Left out, the tab in front was taken from the others: Tallis's blank tab looked to be in front, and the pane put
    // another tab forward while the customer was signing in on the screen (their keys then went to a blank tab).
    const pages = targetInfos.filter((target) => target.type === "page" && /^((https?|about|chrome-error):|$)/.test(String(target.url ?? "")));
    const [windowOf, order] = await Promise.all([
      // A page whose window cannot be read is a window of its own (never grouped with other unknown ones).
      Promise.all(pages.map((target, index) => cdp.send("Browser.getWindowForTarget", { targetId: target.targetId }).then((found) => found.windowId, () => `unknown-${index}`))),
      this.order().catch(() => null),
    ]);
    const known = Array.isArray(order) && pages.some((target) => order.includes(target.targetId));
    const ranked = known ? order : [];
    const rank = (index) => { const at = ranked.indexOf(pages[index].targetId); return at === -1 ? ranked.length + index : at; };
    const fronts = new Map();
    const counts = new Map();
    for (let index = 0; index < pages.length; index += 1) {
      const shown = fronts.get(windowOf[index]);
      if (shown === undefined || rank(index) < rank(shown)) fronts.set(windowOf[index], index);
      counts.set(windowOf[index], (counts.get(windowOf[index]) ?? 0) + 1);
    }
    let front = null;
    if (known) front = [...fronts.values()].sort((a, b) => rank(a) - rank(b))[0] ?? null;
    else {
      const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      front = main === undefined ? null : fronts.get(main);
    }
    const active = new Set(fronts.values());
    return {
      // live-tab-r1: `opener`, the tab that opened this one (a sign-in popup's page), when the browser says.
      tabs: pages.map((target, index) => ({ id: target.targetId, title: String(target.title ?? "").slice(0, 200), url: String(target.url ?? "").slice(0, 2048), active: active.has(index),
        ...(typeof target.openerId === "string" && target.openerId ? { opener: target.openerId } : {}) })),
      front: front === null ? null : pages[front].targetId,
      known,
    };
  }

  // Calls `listener` after each step here that changed which tab is in front. Answers a function that stops it.
  onTabs(listener) {
    this.tabListeners.add(listener);
    return () => this.tabListeners.delete(listener);
  }

  changed() {
    for (const listener of this.tabListeners) { try { listener(); } catch { /* a listener never breaks the step */ } }
  }

  // The id of the tab the live screen shows (shown().front), or null.
  async front() {
    return (await this.shown()).front;
  }

  // browser-tabs: the tab `id` is the one shown and the pane leaves it out (Tallis's own, blank): the tab of its window
  // shown last before it comes to the front instead. `may` is asked just before. Answers the tabs after it, or null when
  // nothing changed (it is not the one shown, there is no other tab, the browser's order is unknown, or `may` said no).
  // agent-browsers: `skip` names tabs that never come forward this way (other agents' tabs).
  async showOther(id, { may = always, skip = [] } = {}) {
    const cdp = await this.cdp();
    const [{ tabs, front, known }, order, windows] = await Promise.all([this.shown(), this.order().catch(() => null), this.windows(cdp)]);
    if (!known || !Array.isArray(order) || front !== id) return null;
    const window = windows.find((candidate) => candidate.targetIds.includes(id));
    const rank = (tab) => { const at = order.indexOf(tab.id); return at === -1 ? order.length : at; };
    const next = tabs.filter((tab) => tab.id !== id && !skip.includes(tab.id) && window?.targetIds.includes(tab.id)).sort((a, b) => rank(a) - rank(b))[0];
    if (!next || !may()) return null;
    await cdp.send("Target.activateTarget", { targetId: next.id });
    this.changed();
    return this.tabs();
  }

  // The customer's own step in the pane: "go" (a web address), "back", "forward", "reload" on the tab in front;
  // "activate" or "close" one tab. `keep` names tabs that never close (the agent's own). `fresh` names tabs a web
  // address never goes into: "go" there opens it in a new tab (Tallis's own tab while the pane leaves it out). Answers
  // the tabs after it. A refusal is NAV_REFUSED with a `reason` the chat turns into its own words.
  // The caller checks who may (the customer holding the pane, no run driving the browser).
  // `may` is asked again just before the step is sent (a run may have taken the browser meanwhile).
  // magic-link (Codex review): `check(front)`, asked on the tab in front just before "go" (its id and address): false
  // refuses the step (page_changed), so an address checked against one page never opens in another.
  async nav(request, { keep = [], fresh = [], may = always, check = null } = {}) {
    const action = request?.action;
    const url = action === "go" ? webAddress(request.url) : null;
    if (action === "go" && url === null) throw navError("Type a web address, like example.com.", "bad_address");
    // Page.navigate may acknowledge a loader without errorText while tabs turn over after stop/restart.
    // Positive cell-wide DNS evidence must not depend on that acknowledgement or change a tab first.
    if (action === "go" && this.localDns && await this.offline(new URL(url).hostname).catch(() => false)) throw navError(OFFLINE_LINE, "offline");
    const cdp = await this.cdp();
    const allowed = () => { if (!may()) { const error = navError("Your agent is using the browser.", "agent_working"); error.code = "AGENT_WORKING"; throw error; } };
    if (action === "activate" || action === "close") {
      const tabs = await this.tabs();
      const tab = tabs.find((candidate) => candidate.id === request.tabId);
      if (!tab) throw navError("That tab is closed.", "no_tab");
      if (action === "activate") { allowed(); await cdp.send("Target.activateTarget", { targetId: tab.id }); }
      else {
        if (tabs.length < 2) throw navError("The last tab stays open.", "last_tab");
        if (keep.includes(tab.id)) throw navError("This tab is Tallis's own and stays open.", "own_tab");
        allowed();
        await cdp.send("Target.closeTarget", { targetId: tab.id });
      }
      this.changed();
      return this.tabs();
    }
    if (!["go", "back", "forward", "reload"].includes(action)) throw navError("That did not work.", "unknown_action");
    // The tab the live screen shows; never a guess (a plain error: the cell answers 503).
    const shown = await this.shown();
    const front = shown.tabs.find((tab) => tab.id === shown.front);
    if (!front) throw navError("No tab is open.", "no_tab");
    if (!shown.known) throw new Error("the browser's tab order could not be read");
    if (check && !check(front)) throw navError("The page changed. Try again.", "page_changed");
    // Tallis's blank tab in front: the address opens in a new tab (Tallis's tab stays blank), navigated as any other, so
    // Chromium's own answer says whether the page could load (pane-cold).
    let target = front.id;
    if (action === "go" && fresh.includes(front.id)) {
      allowed();
      ({ targetId: target } = await cdp.send("Target.createTarget", { url: "about:blank" }));
      this.changed();
    }
    let sessionId = null;
    let failed = null;
    let sent = false;
    try {
      ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId: target, flatten: true }));
      const history = action === "back" || action === "forward" ? await cdp.send("Page.getNavigationHistory", {}, sessionId) : null;
      allowed();
      sent = true;
      if (action === "go") failed = (await cdp.send("Page.navigate", { url }, sessionId))?.errorText ?? null;
      else if (action === "reload") await cdp.send("Page.reload", {}, sessionId);
      else {
        const { currentIndex, entries = [] } = history;
        const entry = entries[currentIndex + (action === "back" ? -1 : 1)];
        if (entry) await cdp.send("Page.navigateToHistoryEntry", { entryId: entry.id }, sessionId);
      }
    } catch (error) {
      // Codex review: the new tab this step opened is closed again when the step stopped before its address was sent.
      if (!sent && target !== front.id) await cdp.send("Target.closeTarget", { targetId: target }).catch(() => {});
      throw error;
    } finally {
      if (sessionId) await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
    // pane-cold: the page did not load for want of a network (Chromium says the machine has none, or its error may be
    // the network and no name server answers the cell either): one short line, not Chromium's error page alone.
    if (typeof failed === "string" && (failed === DISCONNECTED
      || (MAYBE_OFFLINE.test(failed) && await this.offline(new URL(url).hostname).catch(() => false)))) {
      throw navError(OFFLINE_LINE, "offline");
    }
    return this.tabs();
  }

  // save-files F2: the tab the live screen shows, printed by `print(send)` (packages/browser printTab) on a session of
  // its own; `wait` is the print call's deadline. Answers print's answer with the tab's url and title. Never a guess:
  // no tab, a tab that is not a web page, or an unknown order is refused; `may` is asked just before the print and
  // again after it (a run that took the browser meanwhile: nothing is answered). One print at a time (Codex review).
  pdf(print, { may = always, wait = 35_000 } = {}) {
    this.printing = (this.printing ?? Promise.resolve()).then(() => this.printFront(print, { may, wait }), () => this.printFront(print, { may, wait }));
    return this.printing;
  }

  async printFront(print, { may, wait }) {
    const busy = () => { const error = navError("Your agent is using the browser.", "agent_working"); error.code = "AGENT_WORKING"; return error; };
    const cdp = await this.cdp();
    const shown = await this.shown();
    const front = shown.tabs.find((tab) => tab.id === shown.front);
    if (!front) throw navError("No tab is open.", "no_tab");
    if (!shown.known) throw new Error("the browser's tab order could not be read");
    if (!/^https?:\/\//.test(front.url)) throw navError("Open a page first.", "no_page");
    let sessionId = null;
    try {
      ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId: front.id, flatten: true }));
      if (!may()) throw busy();
      const out = await print((method, params) => cdp.send(method, params, sessionId, { wait }));
      if (!may()) throw busy();
      return { ...out, url: front.url, title: front.title };
    } finally {
      if (sessionId) await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
  }

  close() {
    this.connection?.close();
    this.connection = null;
  }
}

function navError(message, reason) {
  const error = new Error(message);
  error.code = "NAV_REFUSED";
  error.reason = reason;
  return error;
}

// What the address line may open: an http(s) address with a dotted host, as typed or with https:// added. Null for
// anything else (another scheme, spaces, no host): the line then asks for a web address.
export function webAddress(text) {
  const typed = String(text ?? "").trim();
  if (typed === "" || typed.length > 2048 || /\s/.test(typed)) return null;
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname.includes(".") || url.username || url.password) return null;
  return url.href;
}
