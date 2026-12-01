// Decision 98: share durable customer conversations, never Tallis execution policy.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { CellAgentHost, MAX_QUEUED, QUEUE_FULL_TEXT } from "./agent-host.mjs";
import { OpenClawRunner } from "../../packages/agent/src/openclaw-runner.ts";
import { KeyMonthUsage, keyCreditProbe } from "./credit.mjs";
import { ChatEventLog } from "./event-log.mjs";
import { readKeyFile, turnClient } from "./key-proxy.mjs";
import { OPENCLAW_GATEWAY_TOKEN_PATH } from "./runtime.mjs";
import { watchNativeBrowser } from "./openclaw-browser-watch.mjs";
import { OpenClawCron } from "./openclaw-cron.mjs";
import { nativeBridgeUsable } from "../openclaw/export/startup.mjs";
import { readJson, writeJsonDurable } from "../../packages/browser/src/util.ts";
import { limitLine } from "./plan.mjs";

const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const hash = text => createHash("sha256").update(text).digest("hex").slice(0, 32);
const unavailable = "The assistant is unavailable. Send a new message to try again.";
// Only used before an owner-managed cell submits a task. This is a read-only readiness probe, not a retry of a task.
export async function waitForNativeGateway(isCancelled, { fetchImpl = fetch, timeoutMs = 30_000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!isCancelled() && Date.now() < deadline) {
    try {
      const response = await fetchImpl("http://127.0.0.1:18789/healthz", { redirect: "error", signal: AbortSignal.timeout(Math.min(1000, Math.max(1, deadline - Date.now()))) });
      if (response.ok) return !isCancelled();
    } catch { /* Not ready: no task was sent. */ }
    const remaining = deadline - Date.now();
    if (remaining > 0 && !isCancelled()) await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, remaining)));
  }
  return false;
}
const HAND_BACK = "I have finished using the browser. Check the current page and continue from the current state; do not repeat any action already taken.";
// live-tab-r1 (R1-2): a hold the cell starts by itself after a turn that ended on its own sign-in page ends by itself this
// long after the turn, or after the person last closed the live screen, unless they handed back or wrote first.
const AFTER_TURN_HOLD_MS = 5 * 60_000;
// bug-signin-hold-blocks-queue (integrator 2026-11-08): while another task's request waits, an after-turn sign-in hold
// gives the browser up after this long, unless the person has the live screen open with that task's tab in front.
const YIELD_HOLD_MS = 60_000;
const chatKey = (agentId, chatId) => `${agentId}\n${chatId}`;
// live-tab-idstep: the sign-in ask's first sentence, as the workspace's AGENTS.md has the agent end its ask (en, es).
const SIGN_IN_ASKS = ["open browser and sign in there.", "abre navegador e inicia sesión allí."];
const askedToSignIn = (text) => typeof text === "string" && SIGN_IN_ASKS.some((ask) => text.replace(/\s+/g, " ").toLowerCase().includes(ask));

export class OpenClawCellAgentHost extends CellAgentHost {
  constructor({ tenantId, stateRoot, eventLog, gatewayUrl, token, privateTokens, watchBrowser, maxDurationMs = 600_000, pollEveryMs, creditProbe = null, turnSpend = null, waitForGateway = null }) {
    if (!Number.isSafeInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > 1_800_000) throw new Error("Invalid native turn time limit");
    super({ tenantId, stateRoot, eventLog, runner: null, customer: null, agentBroker: null, limits: {}, browserJobs: 1 });
    this.runtime = "openclaw";
    this.monthUsage = new KeyMonthUsage(creditProbe);
    this.turnSpend = turnSpend;
    this.waitForGateway = waitForGateway;
    this.slotKeys = ["browser"]; this.slots = { browser: null };
    this.maxDurationMs = maxDurationMs;
    this.runnerOptions = { tenantId, stateRoot, gatewayUrl, token, privateTokens, pollEveryMs, watchBrowser,
      onStarted: (runId, jobId) => {
        if (this.slots.browser?.jobId === jobId) this.slots.browser.runId = runId;
        this.publishNativeStarted(runId, jobId);
      },
      onStep: step => this.publishNativeStep(step),
      // live-tab-r1 (R1-1): a turn's browser steps: the tab its last browser step named (none: the one it opened, read
      // in front once the turn ends). A turn with no browser step claims no tab.
      onTool: ({ runId, name, targetId }) => { if (name === "browser") this.turnTabs.set(runId, { target: targetId }); },
      onControlLost: () => { void this.onBrowserTake?.(); },
    };
    this.runner = new OpenClawRunner(this.runnerOptions);
    this.cron = new OpenClawCron({ tenantId, stateRoot, eventLog: this.eventLog, gatewayUrl, token, privateTokens,
      resolveOwner: sessionKey => this.cronOwner(sessionKey),
      lastCreditRefusal: () => this.turnSpend?.lastCreditRefusal?.() ?? null,
      monthBlocked: () => this.monthBlocked(),
      onMonthLimit: (blocked, end) => {
        const reset = monthResetsAt(this.monthUsage.now());
        // The metadata read may span renewal. Neither an old result nor an old block can exhaust this month.
        return monthResetsAt(end) === reset && blocked?.which === "month" && blocked.resetsAt === reset ? limitLine(blocked, null) : null;
      },
      onCredit: at => {
        const now = this.monthUsage.now();
        // Retained failures from a previous UTC month cannot exhaust a renewed month's credit.
        if (monthResetsAt(at) !== monthResetsAt(now)) return limitLine({ which: "month", resetsAt: monthResetsAt(at) }, null);
        this.monthUsage.spent();
        return limitLine(this.planStatus(now).blocked ?? { which: "month", resetsAt: monthResetsAt(now) }, null);
      },
      onStarted: (runId, jobId, owner) => this.publishNativeStarted(runId, jobId, owner),
      onStep: step => this.publishNativeStep(step) });
    this.controlHold = readJson(this.controlPath());
    this.controlTaking = null;
    this.handBacks = new Set();
    // live-tab-r1 (R1-1): each chat's own browser tab (CDP target id), the chat the person looks at, and each running
    // turn's browser use. In memory: a restart closes every live screen, and the next browser turn records again.
    this.chatTabs = new Map();
    this.turnTabs = new Map();
    this.viewingChat = null;
    this.afterTurnHoldMs = AFTER_TURN_HOLD_MS;
    this.holdTimer = null;
    this.yieldHoldMs = YIELD_HOLD_MS;
    this.yieldTimer = null;
    // b31: the hold that last gave the browser up for another task, until it is booked back and made again, a message in
    // its chat runs it, or the waiting work is done unbooked. In memory: a restart ends every hold anyway.
    this.yielded = null;
    this.takingBack = null;
    this.reconnect = false;
    this.closed = false;
    this.exporting = false;
  }
  refreshPlanUsage() { return this.monthUsage.refresh(); }
  planStatus(now = Date.now()) {
    const view = super.planStatus(now);
    if (!view.plan) return view;
    // The tenant key includes actor, plugin and scheduled calls; Tallis job estimates remain inapplicable.
    const month = this.monthUsage.view(now);
    // F9 (b): the key's month at 100% blocks new turns until the next UTC month (an unknown reading never does).
    const resetsAt = monthResetsAt(now);
    return { ...view, usageStatus: "unavailable", month: month ? { status: "reported", ...month } : null, week: { percent: null, resetsAt: null }, window: { percent: null, resetsAt: null },
      blocked: month && month.percent >= 100 ? { which: "month", resetsAt } : null, typicalJobsLeft: null, jobsLeft: null, bindingResetsAt: null, bindingWhich: null, plenty: false, left: null };
  }
  controlPath() { return join(this.stateRoot, "conversations", "openclaw-control.json"); }
  saveControl(hold) {
    writeJsonDurable(this.controlPath(), hold); this.controlHold = hold;
    if (!hold?.afterTurn && this.holdTimer) { clearTimeout(this.holdTimer); this.holdTimer = null; }
    if ((!hold?.afterTurn || hold.resumeJobId) && this.yieldTimer) { clearTimeout(this.yieldTimer); this.yieldTimer = null; }
    if (!hold) this.publishControlHold();
  }
  publishControlHold() {
    const hold = this.controlHold;
    if (!hold) {
      const last = this.eventLog.after(0).findLast(event => ["customer_paused", "customer_resumed"].includes(event.type) && event.runId?.startsWith("oc_"));
      if (last?.type === "customer_paused") this.eventLog.append({type:"customer_resumed",runId:last.runId,pauseId:last.pauseId,via:"chat"});
      return;
    }
    if (!hold.runId || !this.runner.mayControlBrowser()) return;
    const last = this.eventLog.after(0).findLast(event => event.runtimeTurn?.runId === hold.runId
      || (["customer_paused", "customer_resumed"].includes(event.type) && event.pauseId === hold.pauseId));
    if (last?.type !== "customer_paused") this.eventLog.append({type:"customer_paused",runId:hold.runId,pauseId:hold.pauseId,agentId:hold.agentId,chatId:hold.chatId});
  }
  browserDriven() { return !this.runner.mayControlBrowser(); }
  pausedId() { return this.controlHold?.pauseId ?? null; }
  // The native browser is shared with cron: an empty Tallis foreground slot is not proof of quiescence.
  async prepareCustomerControl() {
    this.refuseWhileHeld();
    if (this.controlTaking) return this.controlTaking;
    // b31: opening the screen on a yielded task when nothing runs takes that task's own hold back (its card returns),
    // not an anonymous Take over.
    if (this.takingBack) await this.takingBack;
    if (!this.controlHold && !this.slots.browser && this.yielded?.booked) {
      const yielded = this.yielded;
      this.takingBack = this.takeBack(yielded).finally(() => { this.takingBack = null; });
      await this.takingBack;
      if (this.controlHold) { this.publishQueue(); return; }
    }
    const held = this.slots.browser;
    this.cancelStarting();
    if (this.controlHold?.resumeJobId) { const { resumeJobId, ...hold } = this.controlHold; this.saveControl(hold); }
    // live-tab-r1: with no request held, the hold is for the chat the person looks at (it was always a1/c1).
    const viewed = this.viewingChat ?? { agentId: "a1", chatId: "c1" };
    if (!this.controlHold) this.saveControl({ pauseId: this.id("pause"), at: new Date().toISOString(),
      ...(held?.runId ? { runId: held.runId } : {}),
      agentId: held ? this.agentIndex.jobAgent(held.jobId) : viewed.agentId, chatId: held ? this.agentIndex.jobChat(held.jobId) : viewed.chatId });
    this.controlTaking = this.runner.takeBrowser().then(() => this.publishControlHold()).finally(() => { this.controlTaking = null; });
    return this.controlTaking;
  }
  // A request handed to the gateway but not yet given a run id is cancelled before it starts; true when there was one.
  cancelStarting() {
    const held = this.slots.browser;
    const starting = held && !held.runId ? this.queue.find(entry => entry.job.id === held.jobId) : null;
    if (!starting || starting.cancelled) return false;
    starting.cancelled = true;
    this.eventLog.append({ type: "agent_message", text: "Stopped before the request started.", queue: { jobId: held.jobId, state: "cancelled" } });
    this.saveQueue();
    return true;
  }
  // An idle takeover (no run to continue, no request waiting for it) ends once no live screen is open, so native
  // schedules are never left suspended behind a screen nobody holds. Nothing starts and nothing replays. The hold is
  // cleared before the release: a takeover that arrives meanwhile makes its own hold and waits for this release.
  async releaseIdleHold() {
    const hold = this.controlHold;
    // live-tab-r1 (R1-2): an after-turn hold outlives the screen closing: its bound starts again from now.
    if (hold?.afterTurn && !hold.resumeJobId) { this.armHoldBound(); this.armYield(); return false; }
    if (this.closed || !hold || hold.runId || hold.resumeJobId || this.controlTaking || this.slots.browser) return false;
    this.saveControl(null);
    return this.releaseIdle(0);
  }
  // A failed resume is tried again a few times while nothing new holds or uses the browser (a new takeover makes its own
  // hold; its take waits for any release still going). The lease stops renewing at the first try either way.
  idleRetryMs = 5000;
  async releaseIdle(attempt) {
    try { await this.runner.releaseBrowser(); return true; }
    catch {
      this.reconnect = true;
      const free = () => !this.closed && !this.controlHold && !this.controlTaking && !this.slots.browser;
      if (attempt < 4 && free()) setTimeout(() => { if (free()) void this.releaseIdle(attempt + 1); }, this.idleRetryMs * (attempt + 1)).unref?.();
      return false;
    }
  }
  async requestPause() { await this.prepareCustomerControl(); return { state: "paused", pauseId: this.pausedId() }; }
  async resumePause({ via = "pill", pauseId = null, note = "" } = {}) {
    const hold = this.controlHold;
    if (via === "let_go" || !hold || pauseId !== hold.pauseId || !hold.runId) return false;
    const clientMessageId = `native_handback_${hold.pauseId}`;
    if (!note.trim()) this.handBacks.add(clientMessageId);
    try { await this.sendChat({ agentId: hold.agentId, chatId: hold.chatId, clientMessageId, text: note.trim() || HAND_BACK }); }
    finally { this.handBacks.delete(clientMessageId); }
    return true;
  }
  // No Tallis tab or profile is created when a customer changes conversation.
  async viewAgent(agentId, chatId) {
    if (!this.agents.get(agentId) || !this.chats.get(agentId, chatId ?? "c1")) throw failure(404, "There is no chat with this id.");
    this.viewing = agentId;
    this.viewingChat = { agentId, chatId: chatId ?? "c1" };
    return { agentId, chatId: chatId ?? "c1" };
  }
  // live-tab-r1 (R1-1): the tab of the chat the person looks at, or null (no browser turn of its own recorded yet). The
  // cell server brings it to the front only for the one holding the open control screen, never while a turn drives.
  viewedTab() {
    const viewed = this.viewingChat;
    return viewed ? this.chatTabs.get(chatKey(viewed.agentId, viewed.chatId)) ?? null : null;
  }
  // live-tab-r5 (BUGS R1-5): while a turn's own sign-in hold (holdForSignIn) is live for another chat than the one looked
  // at, that chat and its tab: the cell server shows it to a chat with no open tab of its own, naming the task, and its
  // Let Tallis continue resumes this pause (resumePause hands back to the hold's chat, never the one looked at). Not a
  // Take over's hold, not once a message or hand-back is on its way (resumeJobId), and only for this cell's own hold.
  heldView() {
    const hold = this.controlHold, viewed = this.viewingChat;
    if (this.closed || !viewed || !hold?.afterTurn || !hold.runId || hold.resumeJobId) return null;
    if (hold.agentId === viewed.agentId && hold.chatId === viewed.chatId) return null;
    const tab = this.chatTabs.get(chatKey(hold.agentId, hold.chatId));
    return tab ? { tab, agentId: hold.agentId, chatId: hold.chatId, pauseId: hold.pauseId } : null;
  }
  // After a turn that used the browser (the gateway fenced, so no schedule moves a tab meanwhile): the tab it used, recorded
  // for its chat. Its last browser step's own tab id (a unique prefix of one of this browser's pages counts), else the tab
  // in front now (the one its open made); a tab in front that this one opened (a sign-in popup) wins. A tab belongs to
  // one chat: recorded here, it leaves any other. Answers the tab, or null.
  async noteTurnTab(entry, runId) {
    const seen = this.turnTabs.get(runId);
    this.turnTabs.delete(runId);
    if (!seen || typeof this.readShown !== "function") return null;
    const shown = await this.readShown().catch(() => null);
    const tabs = Array.isArray(shown?.tabs) ? shown.tabs : [];
    let tab = null;
    if (seen.target) {
      const exact = tabs.find(candidate => candidate.id === seen.target);
      const prefixed = seen.target.length >= 6 ? tabs.filter(candidate => candidate.id.startsWith(seen.target)) : [];
      tab = exact?.id ?? (prefixed.length === 1 ? prefixed[0].id : null);
    }
    tab ??= shown?.front ?? null;
    const front = tabs.find(candidate => candidate.id === shown?.front);
    // live-tab-f2 (the real-phone check, 2026-11-07: a turn ended with another task's sign-in page in front, which the
    // person had brought forward, and the browser was held for the wrong task): a tab another chat noted (the one a
    // live hold is for among them) is never taken by a later turn, nor a popup it opened; the turn then claims no tab,
    // so no after-turn hold can form for it on another task's page.
    const own = chatKey(entry.agentId ?? "a1", entry.chatId ?? "c1");
    const others = (id) => [...this.chatTabs].some(([key, value]) => key !== own && value === id);
    if (tab && front && front.id !== tab && front.opener === tab && !others(front.id)) tab = front.id;
    if (typeof tab !== "string" || !tab || !tabs.some(candidate => candidate.id === tab)) return null;
    if (others(tab)) return null;
    this.chatTabs.set(own, tab);
    return tab;
  }
  // live-tab-r1 (R1-2): a completed turn that ended with its own tab in front on a sign-in step (a password or code box,
  // a sign-in chooser, a mail or device wait: live-page.mjs, no page text read out, no box focused) leaves the browser to
  // the person: the hold a Take over makes, for that turn's chat (its chat gets Let Tallis continue; the queue waits;
  // schedules stay fenced: the caller fenced the gateway). A hold the person's own screen made for this turn meanwhile
  // becomes this one. It ends by hand-back, by any message, by Stop all, or by itself after its bound.
  // live-tab-idstep (a live miss, 2026-11-08: the agent asked on an identifier-first step the readers did not know, and no
  // hold came, so the Let Tallis continue its ask names was not there): the turn's own ask (the workspace's exact
  // sentence, AGENTS.md, en and es) is a sign as well, on its own tab only. Our own words, never the page's.
  async holdForSignIn(entry, runId, tab, text = "") {
    if (this.closed || this.deleting || this.exporting || typeof this.readSigns !== "function" || !this.runner.mayControlBrowser()) return false;
    const existing = this.controlHold;
    if (existing && (existing.runId !== runId || existing.resumeJobId)) return false;
    if ((await this.readShown?.().catch(() => null))?.front !== tab) return false;
    const signs = await this.readSigns().catch(() => null);
    if ((!signs?.sign && !askedToSignIn(text)) || this.closed) return false;
    const now = this.controlHold;
    if (now && (now.runId !== runId || now.resumeJobId)) return false;
    this.saveControl(now ? { ...now, afterTurn: true }
      : { pauseId: this.id("pause"), at: new Date().toISOString(), runId, agentId: entry.agentId ?? "a1", chatId: entry.chatId ?? "c1", afterTurn: true });
    // launchNative publishes this pause with the terminal, after retiring the turn's slot.
    this.armHoldBound();
    this.armYield();
    return true;
  }
  // b31: a request of another chat than the hold's waits (not starting, not cancelled).
  othersWait(hold = this.controlHold) {
    if (!hold) return false;
    return this.queue.some(entry => !entry.starting && !entry.cancelled
      && ((entry.agentId ?? "a1") !== (hold.agentId ?? "a1") || (entry.chatId ?? "c1") !== (hold.chatId ?? "c1")));
  }
  // b31: an after-turn hold (its turn's own, no message or hand-back on its way) gives the browser up after yieldHoldMs
  // once another task's request waits. Armed when the hold forms with work waiting, when such a request arrives, and again
  // when the live screen closes. A running timer is kept (a second request does not push it back).
  armYield() {
    const hold = this.controlHold;
    // No ping-pong: a turn's hold gives the browser up at most twice (the second time only after it was booked back).
    if (this.closed || !hold?.afterTurn || !hold.runId || hold.resumeJobId || (hold.yields ?? 0) >= 2 || !this.othersWait(hold)) {
      if (this.yieldTimer) { clearTimeout(this.yieldTimer); this.yieldTimer = null; }
      return;
    }
    if (this.yieldTimer) return;
    const pauseId = hold.pauseId;
    this.yieldTimer = setTimeout(() => { this.yieldTimer = null; void this.yieldHold(pauseId); }, this.yieldHoldMs);
    this.yieldTimer.unref?.();
  }
  // The person keeps the hold while the live screen is open with the held task's tab in front; else it ends as the bound
  // ends it (its chat's pause card closes, nothing is sent to its turn) and the waiting work starts.
  async yieldHold(pauseId) {
    const hold = this.controlHold;
    if (this.closed || !hold?.afterTurn || hold.pauseId !== pauseId || hold.resumeJobId || this.controlTaking || this.slots.browser || !this.othersWait(hold)) return false;
    if (this.customerOn) {
      const tab = this.chatTabs.get(chatKey(hold.agentId ?? "a1", hold.chatId ?? "c1"));
      const front = (await this.readShown?.().catch(() => null))?.front ?? null;
      if (tab && front === tab) return false;   // closing the screen arms it again (releaseIdleHold)
    }
    const now = this.controlHold;
    if (this.closed || now?.pauseId !== pauseId || now.resumeJobId || this.controlTaking || this.slots.browser) return false;
    this.saveControl(null);
    this.yielded = { pauseId, runId: now.runId, agentId: now.agentId ?? "a1", chatId: now.chatId ?? "c1", yields: (now.yields ?? 0) + 1, booked: false };
    // Its chat's one line under the ask while another task runs (closed by hold_yield_ended or its hold coming back).
    this.eventLog.append({ type: "hold_yielded", runId: now.runId, pauseId, agentId: this.yielded.agentId, chatId: this.yielded.chatId });
    const released = await this.releaseIdle(0);
    this.publishQueue(); this.scheduleDrain();
    return released;
  }
  // b31 (integrator 17:18:26Z): opening Browser while looking at the task whose hold gave way books it back: once the
  // running turn ends, before any other waiting request, that task's tab comes forward and its hold is made again.
  bookYielded() {
    const yielded = this.yielded, viewed = this.viewingChat;
    if (this.closed || !yielded || !viewed || viewed.agentId !== yielded.agentId || viewed.chatId !== yielded.chatId) return false;
    yielded.booked = true;
    // Nothing running and nothing held: the take-back happens at once (the drain does it, before any waiting request).
    if (!this.slots.browser && !this.controlHold) this.scheduleDrain();
    return true;
  }
  // b31: the work that took the browser is done and the task was not booked back: its line says it can sign in now. The
  // booking stays open until a message in that task, Stop all, or a restart.
  readyYielded() {
    const yielded = this.yielded;
    if (!yielded || yielded.ready) return;
    yielded.ready = true;
    this.eventLog.append({ type: "hold_yielded", runId: yielded.runId, pauseId: yielded.pauseId, ready: true,
      ...(yielded.agentId === "a1" ? {} : { agentId: yielded.agentId }), ...(yielded.chatId === "c1" ? {} : { chatId: yielded.chatId }) });
  }
  dropYielded() {
    const yielded = this.yielded;
    if (!yielded) return;
    this.yielded = null;
    this.eventLog.append({ type: "hold_yield_ended", runId: yielded.runId, pauseId: yielded.pauseId, agentId: yielded.agentId, chatId: yielded.chatId });
  }
  // The take-back: the browser fenced again (nothing runs: the slot is free), the task's own tab in front, its after-turn
  // hold made again with a new pause (its card comes back), counted towards the yield cap. Its tab gone: nothing to take.
  async takeBack(yielded) {
    try {
      const tab = this.chatTabs.get(chatKey(yielded.agentId, yielded.chatId));
      const shown = await this.readShown?.().catch(() => null);
      if (!tab || !shown?.tabs?.some?.(candidate => candidate.id === tab)) { this.dropYielded(); return; }
      if (!this.runner.mayControlBrowser()) await this.runner.fence();
      if (this.closed || this.yielded !== yielded || this.slots.browser || this.controlHold) return;
      await this.bringTab?.(tab).catch(() => false);
      this.yielded = null;
      this.saveControl({ pauseId: this.id("pause"), at: new Date().toISOString(), runId: yielded.runId, agentId: yielded.agentId, chatId: yielded.chatId, afterTurn: true, yields: yielded.yields });
      this.publishControlHold();
      this.armHoldBound();
      this.armYield();
    } catch { this.reconnect = true; this.dropYielded(); }
  }
  // bug-paused-card-no-stop (b31): the paused card's Stop. Ends that pause's hold (a turn's own after-turn hold or a Take
  // over's), sends nothing to any turn, and lets the waiting work go on. False when that pause is not the live one, or a
  // message or hand-back is already on its way for it.
  async endHold({ pauseId } = {}) {
    if (this.controlTaking) await this.controlTaking.catch(() => {});
    const hold = this.controlHold;
    if (this.closed || typeof pauseId !== "string" || !hold || hold.pauseId !== pauseId || hold.resumeJobId || this.slots.browser) return false;
    this.saveControl(null);
    // b31 novice (tablet, laptop): with the card gone the sign-in ask was the last word, so the person could not tell it
    // stopped. One plain line in that task's chat says so (an event with no ids is a1's c1, the chat's convention).
    this.eventLog.append({ type: "agent_message", text: "Stopped by you.",
      ...((hold.agentId ?? "a1") === "a1" ? {} : { agentId: hold.agentId }), ...((hold.chatId ?? "c1") === "c1" ? {} : { chatId: hold.chatId }) });
    await this.onBrowserTake?.();   // the person's input on the live screen ends with the hold
    await this.releaseIdle(0);
    this.publishQueue(); this.scheduleDrain();
    return true;
  }
  armHoldBound() {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    const hold = this.controlHold;
    if (!hold?.afterTurn || this.closed) return;
    this.holdTimer = setTimeout(() => { this.holdTimer = null; void this.endAfterTurnHold(hold.pauseId); }, this.afterTurnHoldMs);
    this.holdTimer.unref?.();
  }
  // The bound: the hold ends (its chat's pause card closes), the gateway runs again and the waiting work starts. Not while
  // a live screen is open (closing it starts the bound again) and not once a message or hand-back has taken it over.
  async afterBrowserTurn(entry, turn) {
    if (this.controlTaking) await this.controlTaking;
    let fenced = this.runner.mayControlBrowser();
    if (!fenced) { try { await this.runner.fence(); fenced = true; } catch { this.reconnect = true; } }
    if (!fenced) { this.turnTabs.delete(turn.runId); return; }
    const tab = await this.noteTurnTab(entry, turn.runId).catch(() => null);
    const held = tab && turn.state === "completed" ? await this.holdForSignIn(entry, turn.runId, tab, turn.text).catch(() => false) : false;
    if (!held && !this.controlHold && !this.controlTaking && !this.closed) await this.runner.releaseBrowser().catch(() => { this.reconnect = true; });
  }
  async endAfterTurnHold(pauseId) {
    const hold = this.controlHold;
    if (this.closed || !hold?.afterTurn || hold.pauseId !== pauseId || hold.resumeJobId || this.controlTaking || this.slots.browser) return false;
    if (this.customerOn) return false;
    this.saveControl(null);
    const released = await this.releaseIdle(0);
    this.publishQueue(); this.scheduleDrain();
    return released;
  }
  closeAgentTab() {}
  frontOwnTab() {}
  leavePlace() {}
  profilesAllowed() { return false; }
  windowMayChange() { return this.runner.mayControlBrowser(); }
  browserBusy() { return "Use the browser to sign out of a site."; }
  reserveBrowser() { return null; } // Legacy sign-out cannot operate the native runtime's shared browser.
  async restBrowser(work) {
    if (!this.runner.mayControlBrowser() || this.slots.browser || this.browserResting || this.deleting) return false;
    this.browserResting = true;
    try { await this.onBrowserTake?.(); await work(); }
    finally { this.browserResting = false; this.scheduleDrain(); }
    return true;
  }
  // Admission only: the fixed root helper stops the native uid (cron included) and wipes its store at the next start.
  // Work in flight refuses as busy; nothing is replayed after a refusal.
  async prepareDeleteAll() {
    this.closeAdmission();
    this.deleting = true;
    for (const entry of [...this.queue]) this.cancelQueued({ jobId: entry.job.id });
  }
  // Export: no new work while the root helper copies a stopped store; the gateway comes back with a fresh token.
  prepareExport() {
    this.closeAdmission();
    this.exporting = true;
  }
  finishExport() {
    this.exporting = false;
    this.reconnect = true;
    this.scheduleDrain();
  }
  // The chat shows Download and Delete everything only when the fixed root helpers can run them now, and the push ask
  // and its Settings row when this cell can push (the server sets canPush: sign-in set up, not a fixture; native-done-ping
  // makes a native turn's end ping like a run's).
  uiCapabilities() {
    const usable = !this.deleting && !this.exporting && nativeBridgeUsable(this.nativeData);
    return { exportData: usable, deleteData: usable, notifications: this.canPush === true };
  }
  closeAdmission() {
    if (!this.ready || this.closed) throw failure(503, unavailable);
    this.refuseWhileHeld();
    if (this.deleting || this.exporting || this.slots.browser || this.controlTaking || this.queue.some(entry => entry.starting))
      throw Object.assign(failure(409, "A request is still running. Stop it or wait until it ends, then try again."), { code: "busy" });
  }

  async initialize() {
    const before = this.nativeRecords();
    const interrupted = before.some(record => !record.turn || record.requiresQuiescence
      || (record.turn.state === "failed" && this.queue.some(entry => entry.job.id === record.jobId)));
    // Cancel durably BEFORE recovery changes records. A crash at any later point cannot auto-submit waiting work.
    if (interrupted) for (const entry of [...this.queue]) {
      if (!before.some(record => record.jobId === entry.job.id)) this.cancelQueued({ jobId: entry.job.id });
    }
    await this.runner.recover();
    const records = this.nativeRecords();
    for (const record of records) {
      this.agentIndex.noteJob(record.jobId, record.agentId, record.chatId);
      this.publishRunStartedForJob(record.jobId);
      if (record.turn) this.publishNativeTurn(record.turn);
    }
    this.reconnect = records.some(record => record.requiresQuiescence);
    // No live screen survives a restart (the server listens only after this), so an idle takeover ends here: no paused
    // run to continue and no queued request waiting on it. Native schedules must not stay suspended until the next message.
    const hold = this.controlHold;
    if (hold && (!hold.runId || hold.afterTurn) && !(hold.resumeJobId && this.queue.some(entry => entry.job.id === hold.resumeJobId))) this.saveControl(null);
    // b31: a yield's booking lives in memory; after a restart its chat's line ("Another task is using the browser") ends too.
    const closed = new Set(this.eventLog.after(0).filter(event => event.type === "hold_yield_ended").map(event => event.pauseId));
    for (const event of this.eventLog.after(0).filter(event => event.type === "hold_yielded")) {
      if (closed.has(event.pauseId)) continue;
      const later = this.eventLog.after(event.seq).some(next => next.type === "customer_paused" && next.runId === event.runId);
      if (!later) this.eventLog.append({ type: "hold_yield_ended", runId: event.runId, pauseId: event.pauseId,
        ...(event.agentId ? { agentId: event.agentId } : {}), ...(event.chatId ? { chatId: event.chatId } : {}) });
      closed.add(event.pauseId);
    }
    // A crash can occur after saving the customer's hold but before the lease is written. Re-establish
    // that hold as well; a pause badge alone must never leave native schedules running behind the screen.
    if (this.controlHold && !this.runner.mayControlBrowser()) {
      try { await this.runner.takeBrowser(); }
      catch { this.reconnect = true; }
    }
    // Observe schedules before lifting an automatic recovery fence. A paused run's hold (or one a queued request waits
    // on) remains; an idle hold ended above, so its suspension releases here like a recovery one.
    await this.cron.start();
    if (this.runner.mayControlBrowser() && !this.controlHold && !this.reconnect) {
      try { await this.onBrowserTake?.(); await this.runner.releaseBrowser(); }
      catch { this.reconnect = true; }
    }
    this.publishControlHold();
    this.repairQueue(); this.ready = true;
    this.publishQueue(); this.scheduleDrain();
  }
  nativeRecords() { return this.runRecords().filter(record => record.runtime === "openclaw" && record.tenantId === this.tenantId); }
  cronOwner(sessionKey) {
    const records = this.nativeRecords().filter(record => record.sessionKey === sessionKey);
    if (!records.length) return null;
    const { agentId, chatId } = records[0];
    const expected = `agent:main:tallis:${createHash("sha256").update(JSON.stringify([this.tenantId, agentId, chatId])).digest("hex")}`;
    if (sessionKey !== expected || records.some(record => record.agentId !== agentId || record.chatId !== chatId)
      || !this.agents.get(agentId) || !this.chats.get(agentId, chatId)) return null;
    return { agentId, chatId };
  }
  publishNativeStarted(runId, jobId, owner) {
    if (this.closed || this.hasEvent(event => event.type === "run_started" && event.runId === runId)) return;
    if (owner) this.agentIndex.noteJob(jobId, owner.agentId, owner.chatId);
    this.eventLog.append({ type: "run_started", runId, jobId, ...owner });
  }
  publishNativeStep({ runId, text, agentId, chatId }) {
    if (!this.closed && text) this.eventLog.append({ type: "agent_message", runId, text,
      ...(agentId && chatId ? { agentId, chatId } : {}) });
  }
  publishNativeTurn(turn) {
    if (this.hasEvent(event => event.type === "agent_message" && event.runtimeTurn?.runId === turn.runId)) return;
    const { text, ...runtimeTurn } = turn;
    this.eventLog.append({ type: "agent_message", runId: turn.runId, text, runtimeTurn });
    this.publishControlHold();
  }
  async admit({ text, clientMessageId, agentId = "a1", chatId = "c1", via = "chat", files = [], pointId, shown, testLogin, routine, exactMessage, followUpOf }) {
    if (!this.ready || this.closed) throw failure(503, unavailable);
    this.refuseWhileHeld();
    if (this.deleting || this.exporting) throw failure(409, "Your data is being exported or deleted. Try again when it finishes.");
    if (testLogin) throw failure(403, "A test sign-in cannot start work in this assistant.");
    if (via !== "chat" || files.length || pointId !== undefined || shown || routine || exactMessage || followUpOf)
      throw failure(400, "This assistant accepts text messages here. Send the request as text.");
    if (typeof text !== "string" || !text.trim() || typeof clientMessageId !== "string" || !clientMessageId) throw failure(400, "A message and its id are required.");
    if (!this.agents.get(agentId) || !this.chats.get(agentId, chatId)) throw failure(404, "There is no chat with this id.");
    const digest = hash(clientMessageId), messageId = `msg_${digest}`, jobId = `job_${digest}`;
    const response = { messageId, jobId };
    const existing = this.nativeRecords().find(record => record.jobId === jobId);
    const queued = this.queue.find(entry => entry.job.id === jobId);
    const message = this.eventLog.after(0).find(event => event.type === "customer_message" && event.messageId === messageId);
    const durable = existing ?? queued ?? message;
    if (durable && ((durable.agentId ?? "a1") !== agentId || (durable.chatId ?? "c1") !== chatId))
      throw failure(409, "This message belongs to another chat. Open its original chat to continue.");
    if (!durable && this.queue.filter(entry => !entry.starting).length >= MAX_QUEUED) throw failure(409, QUEUE_FULL_TEXT);
    const origin = { agentId, chatId };
    if (!existing && !queued && !this.queueCancelled(jobId)) {
      const job = { id: jobId, text, targets: [], source: "customer", createdAt: new Date().toISOString() };
      // Queue first: a crash between the customer's message and execution cannot lose accepted work.
      this.queue.push({ slot: "browser", runtime: "openclaw", job, messageId, text, origin, agentId, chatId });
      this.saveQueue();
    }
    this.agentIndex.noteJob(jobId, agentId, chatId);
    // v1c Q3: the default hand-back is the model's instruction; the chat shows the customer one short line of their own
    // instead (display only: the event keeps the exact text the model got).
    if (this.handBacks.has(clientMessageId) && text === HAND_BACK && !this.hasEvent(event => event.type === "customer_message" && event.messageId === messageId))
      this.eventLog.append({ type: "customer_message", messageId, text, ...origin, handBack: true });
    else this.ensureCustomerMessage({ messageId, text, origin });
    writeJsonDurable(this.dedupePath(clientMessageId), { agentId, chatId, response });
    // A new message ends the person's hold and runs first. live-tab-hold-fix (the real-phone check, 2026-11-07): an
    // after-turn sign-in hold ends only by a message in its own chat; a message in another chat waits its turn behind
    // it (the drain waits while a hold has no resumeJobId), so it never takes the browser from the person signing in.
    const hold = this.controlHold;
    const ends = hold && (!hold.afterTurn || ((hold.agentId ?? "a1") === agentId && (hold.chatId ?? "c1") === chatId));
    if (ends && !existing && !queued) this.saveControl({ ...hold, resumeJobId: jobId });
    // b31: a message in the chat whose hold gave way runs as any message does; its booking (if any) ends.
    if (this.yielded && this.yielded.agentId === agentId && this.yielded.chatId === chatId && !existing && !queued) this.dropYielded();
    this.armYield();
    this.publishQueue(); this.scheduleDrain();
    return response;
  }
  publishQueue() {
    const waiting = this.queue.filter(entry => !entry.starting);
    // live-tab-q (B's waiting line): while a turn's own sign-in hold is live (after its turn, not a Take over's, no
    // hand-back or message on its way), each request of another chat says which chat holds the browser; the chat names it.
    const hold = this.controlHold;
    const holding = hold?.afterTurn && hold.runId && !hold.resumeJobId ? { agentId: hold.agentId, chatId: hold.chatId } : null;
    for (const [index, entry] of waiting.entries()) {
      const ahead = index + (this.slots.browser ? 1 : 0);
      const text = this.controlHold && !this.controlHold.resumeJobId ? "Waiting while you use the browser." : "Waiting for the current request to finish.";
      const heldChat = holding && (holding.agentId !== (entry.agentId ?? "a1") || holding.chatId !== (entry.chatId ?? "c1")) ? holding : null;
      const last = this.eventLog.after(0).findLast(event => event.queue?.jobId === entry.job.id);
      if (last?.queue?.state === "queued" && last.queue.ahead === ahead && last.text === text
        && last.queue.heldChat?.agentId === heldChat?.agentId && last.queue.heldChat?.chatId === heldChat?.chatId) continue;
      this.eventLog.append({ type: "agent_message", text, queue: { jobId: entry.job.id, state: "queued", ahead, ...(heldChat ? { heldChat } : {}) } });
    }
  }
  async drainOnce() {
    if (!this.ready || this.closed || this.deleting || this.exporting || this.browserResting || this.slots.browser || this.controlTaking) return;
    if (this.updateHeld()) { this.retryDrainLater(); return; }
    if (this.controlHold && !this.controlHold.resumeJobId) return;
    if (this.takingBack) return;
    // b31: a booked task takes its hold back before any other waiting request.
    if (!this.controlHold && this.yielded?.booked) {
      const yielded = this.yielded;
      this.takingBack = this.takeBack(yielded).finally(() => { this.takingBack = null; this.publishQueue(); this.scheduleDrain(); });
      return;
    }
    // F9 (b): a used-up month is checked in launchNative, which ends the request with the limit line (never a silent wait).
    const entry = this.controlHold?.resumeJobId ? this.queue.find(entry => entry.job.id === this.controlHold.resumeJobId) : this.queue[0];
    // b31 (integrator 17:45:17Z): the other work done and nothing booked: the yield stays open (its line: you can sign in now).
    if (!entry) { if (this.yielded && !this.controlHold && !this.yielded.ready) this.readyYielded(); return; }
    // Never migrate a pre-existing Tallis queue entry silently into a different executor.
    if (entry.runtime !== "openclaw") { this.cancelQueued({ jobId: entry.job.id }); this.drainAgain = true; return; }
    entry.starting = true; this.slots.browser = { phase: "starting", jobId: entry.job.id };
    void this.launchNative(entry);
  }
  // F9 (b): before a native turn starts. A fresh reading is used as it is; this month's used-up reading gone stale is read
  // again first (an upgrade gives room at once); any other stale or missing reading is refreshed for later, not waited for.
  async monthBlocked() {
    if (!this.monthUsage.fresh()) {
      const last = this.monthUsage.lastOfMonth();
      if (last && last.percent >= 100) await this.refreshPlanUsage().catch(() => {});
      else void this.refreshPlanUsage()?.catch?.(() => {});
    }
    return this.planStatus(this.monthUsage.now()).blocked;
  }
  async launchNative(entry) {
    try {
      const blocked = await this.monthBlocked();
      if (blocked) {
        // A refused hand-back still ends the customer's hold, as a started one does (Codex review: a resume pointer left
        // on the removed request strands every later one): input revoked, the gateway fence lifted, the hold cleared.
        if (this.controlHold?.resumeJobId === entry.job.id) {
          await this.onBrowserTake?.();
          if (this.controlTaking) await this.controlTaking;
          await this.runner.releaseBrowser();
          if (this.controlHold?.resumeJobId === entry.job.id) this.saveControl(null);
        }
        // No turn and no spend: the request ends once, with the reset (the finally below frees the slot and drains on).
        this.eventLog.append({ type: "agent_message", text: limitLine(blocked, null), queue: { jobId: entry.job.id, state: "cancelled" } });
        return;
      }
      if (this.waitForGateway) {
        const ready = await this.waitForGateway(() => entry.cancelled || this.closed || this.deleting);
        const dropResumePointer = () => {
          if (!this.closed && this.controlHold?.resumeJobId === entry.job.id) { const { resumeJobId, ...hold } = this.controlHold; this.saveControl(hold); }
        };
        if (entry.cancelled || this.closed || this.deleting) { dropResumePointer(); return; }
        if (!ready) {
          // No task was submitted. Keep a person's browser hold, but remove the dead resume pointer.
          dropResumePointer();
          this.eventLog.append({ type: "agent_message", text: unavailable, queue: { jobId: entry.job.id, state: "cancelled" } });
          return;
        }
      }
      await this.onBrowserTake?.(); // Revoke every input session before lifting the gateway fence.
      if (this.controlTaking) await this.controlTaking;
      if (entry.cancelled) return;
      if (this.reconnect) {
        this.runner.close(); this.runner = new OpenClawRunner(this.runnerOptions);
        await this.runner.recover(); this.reconnect = false;
      }
      // live-tab-r1 (trust review 8): a request goes on from its chat's own tab (a hand-back's "check the current page"
      // reads that task's page, not the one another task or the person left in front). Input is revoked by now.
      const own = this.chatTabs.get(chatKey(entry.agentId ?? "a1", entry.chatId ?? "c1"));
      if (own) await this.bringTab?.(own).catch(() => false);
      await this.runner.releaseBrowser();
      if (entry.cancelled || this.deleting || this.closed) return;
      this.saveControl(null);
      // F9 turn: the key proxy counts this turn's model spend (its sub-agents' too) and refuses its completions past the
      // ceiling. A proxy that cannot open it leaves this turn uncounted rather than stopping it (its completions go
      // through that same proxy); the total is logged once the turn has ended.
      const counted = this.turnSpend ? await this.turnSpend.begin(entry.job.id).then(() => true, () => false) : false;
      let turn, total = null;
      try { turn = await this.runner.startTurn(entry.job, { agentId: entry.agentId, chatId: entry.chatId, maxDurationMs: this.maxDurationMs }); }
      finally {
        total = counted ? await this.turnSpend.end(entry.job.id).catch(() => null) : null;
        if (total && !this.closed) this.eventLog.append({ type: "native_turn_spend", jobId: entry.job.id, ...(turn?.runId ? { runId: turn.runId } : {}),
          usd: total.usd, calls: total.calls, refused: total.refused, capUsd: total.capUsd });
      }
      if (this.closed) return;
      // F9 turn-cap-b2: a turn the key proxy stopped at its ceiling ends with the spend line, not the generic failure line,
      // and only its own request ends: the reconnect below still aborts and fences it before the next one starts.
      // F9 key-402: a turn the provider refused for credit ends with the month block's own limit line; the month reads used
      // up from that refusal, so each request behind it is refused before it starts, with the same line.
      const outOfCredit = turn.state === "failed" && total?.reason === "credit";
      const keyRejected = turn.state === "failed" && total?.reason === "model_key_rejected";
      const capped = !outOfCredit && !keyRejected && turn.state === "failed" && total?.refused > 0;
      if (outOfCredit) this.monthUsage.spent();
      const now = this.monthUsage.now();
      const line = keyRejected ? "Your model key was rejected. Replace it, then send a new message."
        : outOfCredit ? limitLine(this.planStatus(now).blocked ?? { which: "month", resetsAt: monthResetsAt(now) }, null)
        : capped ? spendingLimitLine(total.capUsd) : null;
      // live-tab-r1: after a turn that used the browser the gateway is fenced first (no schedule turn moves a tab while
      // it is read); the tab it used becomes its chat's (R1-1); a completed turn left on its own sign-in page keeps the
      // fence as the person's hold (R1-2); else the fence is lifted again. All before the finally below starts the next.
      if (turn.runId && this.turnTabs.has(turn.runId) && !this.closed) await this.afterBrowserTurn(entry, turn).catch(() => { this.reconnect = true; });
      else if (turn.runId) this.turnTabs.delete(turn.runId);
      if (turn.state === "failed") {
        this.reconnect = true;
        // Unknown execution may still be acting: never let waiting work follow it automatically.
        if (!line || keyRejected) for (const waiting of [...this.queue]) if (waiting !== entry && !waiting.starting) this.cancelQueued({ jobId: waiting.job.id });
      }
      if (this.closed) return;
      // A terminal makes an open Browser pane request control immediately. Finish browser cleanup and retire this
      // turn's own slot first, with no await before publication, so a booked sign-in can take its own hold back.
      if (this.slots.browser?.jobId === entry.job.id) this.slots.browser = null;
      this.publishNativeTurn(line ? { ...turn, text: line, error: { ...turn.error, message: line } } : turn);
      // A typed task can create/edit a schedule without a delivered cron event. Learn its due time without delaying
      // the existing terminal/hold/queue cleanup; reconciliation is read-only and coalesces with any active scan.
      void this.cron.reconcile();
    } catch {
      if (this.closed) return;
      // Submission failures are durable refusals, not fabricated audited results or automatic retries.
      if (!this.hasEvent(event => event.runtimeTurn?.jobId === entry.job.id))
        this.eventLog.append({ type: "agent_message", text: unavailable, queue: { jobId: entry.job.id, state: "cancelled" } });
      this.reconnect = true;
      for (const waiting of [...this.queue]) if (waiting !== entry && !waiting.starting) this.cancelQueued({ jobId: waiting.job.id });
    } finally {
      if (this.closed) return;
      this.queue = this.queue.filter(candidate => candidate !== entry); this.saveQueue();
      if (this.slots.browser?.jobId === entry.job.id) this.slots.browser = null;
      this.publishQueue(); this.scheduleDrain();
    }
  }
  async stopJob({ runId } = {}) {
    const record = this.nativeRecords().find(record => record.runId === runId);
    if (!record) throw failure(404, "This request is not running.");
    if (record.turn) return { stopped: record.turn.state === "stopped" };
    if (this.slots.browser?.runId !== runId) throw failure(409, "This request is being recovered. Try again shortly.");
    this.refuseWhileHeld();
    // F8 (live acceptance): Stop ends the turn only, with its own line; never the takeover path (no "You took over"
    // words, no hold, no pause card). Stopping fences the gateway; once nobody holds the browser the fence is lifted,
    // so schedules go on. A Take over that came meanwhile keeps its own hold.
    const stopped = await this.runner.requestStop(runId);
    if (stopped && !this.controlHold && !this.controlTaking) await this.releaseIdle(0);
    return { stopped };
  }
  stopRun(input) { return this.stopJob(input); }
  // F8 for Stop all (integrator, 2026-11-05): stop everything, never the takeover path (no browser take, no hold, no
  // "You took over" words). Waiting requests are cancelled, the running turn ends as stopped, and the gateway is fenced
  // so schedule turns drain; the fence is lifted again unless the customer holds the browser. A customer's existing
  // hold stays: Stop all ends the assistant's work, not the customer's own use of the browser.
  async stopAll() {
    this.refuseWhileHeld();
    let cancelled = 0;
    for (const entry of [...this.queue]) if (!entry.starting) { this.cancelQueued({ jobId: entry.job.id }); cancelled++; }
    if (this.cancelStarting()) cancelled++;
    const runId = this.slots.browser?.runId;
    let stopped = false;
    try {
      if (runId) stopped = await this.runner.requestStop(runId);
      if (!this.runner.mayControlBrowser()) await (this.controlTaking ?? this.runner.fence());
    } catch { throw failure(503, "The assistant could not confirm that work stopped. Try Stop again."); }
    // live-tab-r1 (trust review 1): a hold the cell made after a turn is the assistant's, not the customer's: Stop all ends it.
    if (this.controlHold?.afterTurn && !this.controlTaking) this.saveControl(null);
    this.dropYielded();
    if (!this.controlHold && !this.controlTaking) await this.releaseIdle(0);
    return { stopped: stopped ? 1 : 0, cancelled, left: 0 };
  }
  close() {
    this.closed = true; this.ready = false; this.cron.close(); this.runner.close();
    for (const name of ["drainTimer", "screenTimer", "heldTimer", "holdTimer", "yieldTimer"]) clearTimeout(this[name]);
  }
}

// F9 turn-cap-b2 (integrator 2026-11-05T22:31Z): the customer's line for a turn stopped at its spending limit, with the
// limit (USD, no trailing zeros) so it answers "what did it cost me". The proxy's own 429 words stay internal.
// The first moment of the next UTC month, when a used-up key month resets.
function monthResetsAt(now) { const at = new Date(now); return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString(); }
export function spendingLimitLine(capUsd) {
  const amount = typeof capUsd === "number" && Number.isFinite(capUsd) && capUsd > 0 ? ` (USD ${String(Number(capUsd.toFixed(4)))})` : "";
  return `This task reached its spending limit${amount}. Send a new message to continue.`;
}

// Selected before loading any Tallis execution service. A gateway outage leaves chat usable.
export async function openOpenClawHost({ config, tenantId, stateRoot, keyProxy }) {
  const creditProbe = config.testFixture === true || typeof config.modelBaseUrl !== "string" ? null : keyCreditProbe(keyProxy
    ? { keyPath: keyProxy.tokenPath, baseUrl: config.modelBaseUrl, via: keyProxy.model }
    : { keyPath: "/run/secrets/model_credential", baseUrl: config.modelBaseUrl });
  const host = new OpenClawCellAgentHost({ tenantId, stateRoot, creditProbe, turnSpend: keyProxy ? turnClient(keyProxy) : null,
    ...(config.modelKeyOwnerManaged === true ? { waitForGateway: waitForNativeGateway } : {}),
    eventLog: new ChatEventLog({ path: join(stateRoot, "conversations", "events.jsonl") }),
    token: () => readKeyFile(OPENCLAW_GATEWAY_TOKEN_PATH),
    privateTokens: () => keyProxy ? [keyProxy.token(), keyProxy.searchToken()] : [],
    ...(config.testFixture === true ? {} : { watchBrowser: onLost => watchNativeBrowser({ cdpPort: Number(config.cdpPort ?? 9222), onLost }) }),
    ...(config.openclawTurnTimeoutMs === undefined ? {} : { maxDurationMs: config.openclawTurnTimeoutMs }),
  });
  // Read the existing Chromium endpoint; never create a Tallis agent tab or take browser ownership.
  host.browserAnswers = async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${Number(config.cdpPort ?? 9222)}/json/version`, { signal: AbortSignal.timeout(1500) });
      const version = await response.json();
      return response.ok && typeof version.webSocketDebuggerUrl === "string";
    } catch { return false; }
  };
  await host.initialize();
  return host;
}
