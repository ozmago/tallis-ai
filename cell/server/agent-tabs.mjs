// agent-process lane: the tabs the agent's own process drives. Each tab's gate (GateController: every request of the page
// goes through it) lives in the Playwright connection that set it, so the process whose runs drive a tab opens it: the
// agent's own tab (Agent 1's, "home"), one more tab per extra browser job, and the tabs of an agent's own profile. The
// cell server asks for them by handle and sees each through its own connection (mirror-tabs.mjs), read only.
//
// The agent's connection is made with noDefaults: it leaves the browser's default context as it is (no download
// behaviour, no emulation of its own there), so the cell server's connection stays the one that takes the customer's
// downloads, as before. Contexts this process makes (an agent's own profile) save their downloads in downloadsDir.
import { randomBytes } from "node:crypto";

import { agentProfiles, jobTab, attach } from "../../packages/browser/src/session.ts";
import { setCustomerUse } from "../../packages/browser/src/tools.ts";

export const HOME_TAB = "home";

// The agent's connection leaves the default context's downloads/emulation settings to the cell server.
export async function attachAgentBrowser(cdpPort, { host = "127.0.0.1", downloadsDir = null } = {}) {
  return attach(cdpPort, host, { noDefaults: true, ...(downloadsDir ? { downloadsDir } : {}) });
}

export async function targetIdOf(page) {
  const cdp = await page.context().newCDPSession(page);
  try { return (await cdp.send("Target.getTargetInfo")).targetInfo?.targetId ?? null; } finally { await cdp.detach().catch(() => {}); }
}

export class AgentTabs {
  // base: the agent's own BrowserSession (attachAgentBrowser); onMoved(handle, targetId): a tab's page changed (a reconnect).
  constructor({ base, profilesDir = null, onMoved = () => {} }) {
    this.base = base;
    this.onMoved = onMoved;
    this.sessions = new Map();
    this.profileHandles = new Map();   // agentId -> the handles of its own profile's tabs
    this.profiles = profilesDir ? agentProfiles(base, { dir: profilesDir }) : null;
    this.register(base, HOME_TAB);
  }

  register(session, handle = `tab_${randomBytes(9).toString("hex")}`) {
    this.sessions.set(handle, session);
    session.onReconnect(() => {
      if (this.sessions.get(handle) !== session) return;
      void targetIdOf(session.page).then((targetId) => this.onMoved(handle, targetId), () => {});
    });
    return handle;
  }

  session(handle) {
    const session = typeof handle === "string" ? this.sessions.get(handle) : undefined;
    if (!session) throw Object.assign(new Error("no such tab"), { code: "no_such_tab" });
    return session;
  }

  async describe(handle) {
    const session = this.session(handle);
    await session.ensure();
    return { handle, targetId: await targetIdOf(session.page) };
  }

  // kind "job": one more tab in the customer's profile (jobTab); "profile": a tab of an agent's own profile.
  async open({ kind, agentId } = {}) {
    if (kind === "job") return this.describe(this.register(await jobTab(this.base)));
    if (kind !== "profile") throw new Error("not a kind of tab");
    if (!this.profiles) throw new Error("this cell has no agent profiles");
    const id = String(agentId);
    const handle = this.register(await this.profiles.tab(id));
    if (!this.profileHandles.has(id)) this.profileHandles.set(id, new Set());
    this.profileHandles.get(id).add(handle);
    return this.describe(handle);
  }

  async close(handle) {
    if (handle === HOME_TAB) throw new Error("the agent's own tab is never closed by the cell");
    const session = this.sessions.get(handle);
    if (!session) return false;
    this.sessions.delete(handle);
    for (const handles of this.profileHandles.values()) handles.delete(handle);
    await Promise.resolve(session.close()).catch(() => {});
    return true;
  }

  async ensure(handle, opts = {}) {
    const session = this.session(handle);
    const changed = await session.ensure(opts);
    return { changed, targetId: await targetIdOf(session.page) };
  }

  customerUse(handle, on) {
    setCustomerUse(this.session(handle).page, on === true);
    return true;
  }

  profileSave(agentId) { return this.profiles ? this.profiles.save(String(agentId)) : false; }
  async profileClose(agentId, opts = {}) {
    if (!this.profiles) return [];
    const id = String(agentId);
    await this.profiles.close(id, { forget: opts?.forget === true });
    // Its context closed every tab of it: their handles go too (Codex review).
    for (const handle of this.profileHandles.get(id) ?? []) this.sessions.delete(handle);
    this.profileHandles.delete(id);
    return this.profiles.open();
  }
  profileOpen() { return this.profiles ? this.profiles.open() : []; }

  // The handlers the cell server calls (agent-process.mjs adds them to the channel's table).
  handlers() {
    return {
      "tabs.home": () => this.describe(HOME_TAB),
      "tabs.open": (spec) => this.open(spec),
      "tabs.close": (handle) => this.close(handle),
      "tabs.ensure": (handle, opts) => this.ensure(handle, opts),
      "tabs.customerUse": (handle, on) => this.customerUse(handle, on),
      "tabs.profileSave": (agentId) => this.profileSave(agentId),
      "tabs.profileClose": (agentId, opts) => this.profileClose(agentId, opts),
      "tabs.profileOpen": () => this.profileOpen(),
    };
  }
}
