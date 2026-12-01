// agent-process lane: the cell server's view of the tabs the agent's own process opened (agent-tabs.mjs). The cell server
// keeps its own Playwright connection (it takes the customer's downloads and watches sign-ins, as before) and opens no
// tab of its own; each of the agent's tabs is a "mirror": a BrowserSession whose page is this connection's Page for the
// same browser target, for what the cell does on a tab itself (bring it to the front, list it in the pane, point at it,
// print it, record it). What changes a tab (open, close, reconnect, the customer's use of it) is asked of the agent's
// process by handle.
import { chromium } from "playwright-core";

import { pageGone } from "../../packages/browser/src/session.ts";

const FIND_MS = 10_000;

// The cell server's own connection, made again when the browser restarted.
export function mirrorConnection({ cdpPort, host = "127.0.0.1", downloadsDir = null }) {
  let browser = null;
  let connecting = null;
  const ids = new WeakMap();
  const connect = () => {
    connecting ??= chromium.connectOverCDP(`http://${host}:${cdpPort}`, { timeout: 5000, ...(downloadsDir ? { artifactsDir: downloadsDir } : {}) })
      .then((b) => { browser = b; return b; })
      .finally(() => { connecting = null; });
    return connecting;
  };
  const current = async () => (browser?.isConnected() ? browser : connect());
  const idOf = async (page) => {
    if (ids.has(page)) return ids.get(page);
    const cdp = await page.context().newCDPSession(page);
    let id = null;
    try { id = (await cdp.send("Target.getTargetInfo")).targetInfo?.targetId ?? null; } finally { await cdp.detach().catch(() => {}); }
    ids.set(page, id);
    return id;
  };
  return {
    connect: current,
    browser: () => browser,
    // This connection's Page for a target the agent opened (it may take a moment to be attached here).
    async pageFor(targetId, waitMs = FIND_MS) {
      if (typeof targetId !== "string" || !targetId) throw new Error("no target");
      const until = Date.now() + waitMs;
      for (;;) {
        const b = await current();
        for (const context of b.contexts()) {
          for (const page of context.pages()) {
            if (page.isClosed()) continue;
            if ((await idOf(page).catch(() => null)) === targetId) return page;
          }
        }
        if (Date.now() >= until) throw new Error("the agent's tab is not in the browser");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    close: async () => { await browser?.close().catch(() => {}); },
  };
}

// One of the agent's tabs, as the host uses a BrowserSession (session.ts): page, context, browser, alive, answers,
// ensure, onReconnect, close.
export class MirrorSession {
  constructor({ channel, connection, handle, targetId, page }) {
    this.channel = channel;
    this.connection = connection;
    this.handle = handle;
    this.targetId = targetId;
    this.page = page;
    this.mode = "attach";
    this.listeners = [];
    this.closed = false;
  }

  get context() { return this.page.context(); }
  get browser() { return this.connection.browser(); }

  alive() { return Boolean(this.connection.browser()?.isConnected()) && !pageGone(this.page); }

  async answers(timeoutMs = 3000) {
    if (!this.alive()) return false;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
    try { return await Promise.race([this.page.evaluate(() => 1).then((v) => v === 1, () => false), late]); } finally { clearTimeout(timer); }
  }

  // The agent's process makes sure its tab answers (a new tab or connection when it went); this side follows it.
  async ensure(opts = {}) {
    const { changed, targetId } = await this.channel.call("tabs.ensure", this.handle, opts);
    await this.moved(targetId);
    return changed === true;
  }

  async moved(targetId) {
    if (targetId === this.targetId && !pageGone(this.page)) return false;
    this.page = await this.connection.pageFor(targetId);
    this.targetId = targetId;
    for (const listener of this.listeners) { try { listener(this); } catch { /* a listener never stops a move */ } }
    return true;
  }

  onReconnect(listener) { this.listeners.push(listener); }

  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.channel.call("tabs.close", this.handle).catch(() => false);
  }
}

// All of the agent's tabs the cell server knows, by handle; the host's openJobTab, profileTabs and customer-use hook.
export class MirrorTabs {
  constructor({ channel, connection }) {
    this.channel = channel;
    this.connection = connection;
    this.byHandle = new Map();
    this.openProfiles = new Set();
    this.profileHandles = new Map();   // agentId -> the handles of its own profile's tabs
  }

  async mirror({ handle, targetId }) {
    const known = this.byHandle.get(handle);
    if (known) { await known.moved(targetId); return known; }
    const session = new MirrorSession({ channel: this.channel, connection: this.connection, handle, targetId, page: await this.connection.pageFor(targetId) });
    this.byHandle.set(handle, session);
    const close = session.close.bind(session);
    session.close = async () => { this.byHandle.delete(handle); await close(); };
    return session;
  }

  async home() { return this.mirror(await this.channel.call("tabs.home")); }
  async openJobTab() { return this.mirror(await this.channel.call("tabs.open", { kind: "job" })); }

  // The agent's process noted that a tab's page changed (its reconnect inside a run).
  async moved(handle, targetId) {
    const session = this.byHandle.get(handle);
    if (session) await session.moved(targetId).catch(() => false);
  }

  handleOf(session) {
    if (session instanceof MirrorSession && this.byHandle.get(session.handle) === session) return session.handle;
    throw new Error("not one of the agent's tabs");
  }

  sessionOfPage(page) {
    for (const session of this.byHandle.values()) if (session.page === page) return session;
    return null;
  }

  customerUse(page, on) {
    const session = this.sessionOfPage(page);
    if (session) this.channel.note("tabs.customerUse", session.handle, on === true);
  }

  // session.ts AgentProfiles over the channel; open() answers at once from what this side was told.
  profiles() {
    return {
      tab: async (agentId) => {
        const session = await this.mirror(await this.channel.call("tabs.open", { kind: "profile", agentId }));
        const id = String(agentId);
        this.openProfiles.add(id);
        if (!this.profileHandles.has(id)) this.profileHandles.set(id, new Set());
        this.profileHandles.get(id).add(session.handle);
        return session;
      },
      save: (agentId) => this.channel.call("tabs.profileSave", agentId),
      close: async (agentId, opts = {}) => {
        const id = String(agentId);
        this.openProfiles.delete(id);
        // Its context closes every tab of it (agent-tabs.mjs profileClose): their mirrors go too.
        for (const handle of this.profileHandles.get(id) ?? []) this.byHandle.delete(handle);
        this.profileHandles.delete(id);
        const open = await this.channel.call("tabs.profileClose", agentId, opts);
        if (Array.isArray(open)) this.openProfiles = new Set(open.map(String));
      },
      open: () => [...this.openProfiles],
    };
  }
}
