// Pinned OpenClaw 2026.9.2: creator owner is immutable; execution sessionKey is not provenance.
// Reconnect can deliver retained results, never replay scheduled work. The only configuration write
// removes redundant channel delivery from creator-bound isolated jobs, with an SDK revision precondition.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { OpenClawGateway } from "../../packages/agent/src/openclaw-gateway.ts";
import { publicText, textEnd } from "../../packages/agent/src/openclaw-runner.ts";
import { readJson, writeJsonDurable } from "../../packages/browser/src/util.ts";
import { needsCronChatDelivery } from "../openclaw/cron-delivery.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const id = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(value);
const instant = value => {
  const time = typeof value === "string" ? Date.parse(value) : value;
  return Number.isSafeInteger(time) && time >= 0 && time <= 8.64e15 ? time : null;
};
const terminal = ["completed", "failed", "cancelled", "timed_out"];
const MAX_PAGES = 50, MAX_BINDINGS = 10_000, MAX_FAILURES = 200, MAX_ACTIVE = 200;
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : null;
// Match the typed native runner's fixed operation labels. No titles, arguments or results become a status.
const toolLabel = (name, action) => name === "web_search" ? "Searching the web" : name === "web_fetch" ? "Reading a web page"
  : name === "browser" && ["open", "navigate"].includes(action) ? "Opening a page"
    : name === "browser" && ["text", "snapshot", "screenshot"].includes(action) ? "Reading the page" : "Working";

export class OpenClawCron {
  constructor({ tenantId, stateRoot, eventLog, resolveOwner, gatewayUrl, token, privateTokens = () => [], makeGateway,
    intervalMs = 30_000, onStarted, onStep, lastCreditRefusal, onCredit, monthBlocked, onMonthLimit, now = Date.now, timers = globalThis }) {
    this.tenantId = tenantId; this.eventLog = eventLog; this.resolveOwner = resolveOwner;
    this.privateTokens = () => [...privateTokens(), ...(token ? [token()] : [])];
    this.makeGateway = makeGateway ?? (() => new OpenClawGateway({ url: gatewayUrl, token }));
    this.path = join(stateRoot, "conversations", "openclaw-cron.json");
    this.state = readJson(this.path) ?? { tenantId, bindings: [], undeliverable: [] };
    if (this.state.tenantId !== tenantId || !Array.isArray(this.state.bindings) || !Array.isArray(this.state.undeliverable))
      throw new Error("Invalid native schedule ownership store");
    if (!Array.isArray(this.state.failures)) this.state.failures = [];
    this.onStarted = onStarted; this.onStep = onStep; this.active = new Map(); this.subscribedGateway = null;
    this.lastCreditRefusal = lastCreditRefusal; this.onCredit = onCredit;
    this.monthBlocked = monthBlocked; this.onMonthLimit = onMonthLimit;
    this.intervalMs = intervalMs; this.closed = false; this.dirty = false; this.gateway = null;
    this.now = now; this.timers = timers; this.wakeups = []; this.inventoryReady = false; this.readFailed = false;
    this.receiptPending = new Map((Array.isArray(this.state.pendingReceipts) ? this.state.pendingReceipts : [])
      .filter(task => id(task?.id) && id(task.sourceId) && instant(task.startedAt) !== null).map(task => [task.id, task]));
  }
  save() { writeJsonDurable(this.path, this.state); }
  issue(taskId, reason) {
    const identity = hash([this.tenantId, taskId]);
    const old = this.state.undeliverable.find(row => row.identity === identity);
    if (old?.reason === reason) return;
    this.state.undeliverable = this.state.undeliverable.filter(row => row.identity !== identity).slice(-499);
    this.state.undeliverable.push({ identity, reason, at: new Date(this.now()).toISOString() }); this.save();
  }
  remember(job) {
    if (!id(job?.id) || instant(job.createdAtMs) === null) return;
    const sessionKey = typeof job.owner?.sessionKey === "string" && job.owner.sessionKey.length <= 256 ? job.owner.sessionKey : null;
    const ownerDigest = hash(sessionKey), owner = sessionKey ? this.resolveOwner(sessionKey) : null;
    const old = this.state.bindings.find(row => row.jobId === job.id && row.createdAtMs === job.createdAtMs);
    if (old) {
      if (old.ownerDigest !== ownerDigest && !old.quarantined) { old.quarantined = true; this.save(); }
      else if (!old.sessionKey && owner && !old.quarantined) { Object.assign(old, owner, { sessionKey }); this.save(); }
      return;
    }
    if (this.state.bindings.length >= MAX_BINDINGS) {
      for (const row of this.state.bindings) if (row.jobId === job.id) row.quarantined = true;
      this.save(); this.issue(job.id, "owner_capacity"); return;
    }
    // Keep an unknown creation as a tombstone too: a reused job id must not fall back to its old owner.
    this.state.bindings.push({ jobId: job.id, createdAtMs: job.createdAtMs, ownerDigest,
      ...(owner ? { sessionKey, agentId: owner.agentId, chatId: owner.chatId } : {}) }); this.save();
  }
  connection() {
    if (this.gateway) return this.gateway;
    const gateway = this.makeGateway(); this.gateway = gateway;
    gateway.onDisconnect(() => { if (this.gateway === gateway) { this.gateway = null; this.schedule(1000); } });
    gateway.onEvent(event => {
      if (this.closed || this.gateway !== gateway) return;
      try {
        if (event.event !== "cron") { this.progress(event); return; }
        const p = event.payload;
        if (p?.job && p.jobId === p.job.id) this.remember(p.job);
        this.dirty = true; this.schedule(20);
      } catch { this.schedule(1000); }
    });
    return gateway;
  }
  wakeDelay() {
    if (this.dirty) return 20;
    if (!this.gateway || this.active.size) return 1000;
    const now = this.now(); let next = Infinity;
    for (const wake of this.wakeups) {
      // queuedAtMs is hidden by the public SDK. An owned due slot remains pending until fresh state settles it.
      if (wake.running || wake.at !== null && wake.at <= now) return 1000;
      if (wake.at !== null) next = Math.min(next, wake.at);
    }
    // A provisional observation end is not the original result. Keep the existing slow receipt recovery
    // until that result arrives; this is unsettled known work, not polling an empty schedule inventory.
    if (this.receiptPending.size || this.pendingStarts(true).size) next = Math.min(next, now + this.intervalMs);
    if (!this.inventoryReady || this.readFailed || this.deliveryPending) next = Math.min(next, now + this.intervalMs);
    return next === Infinity ? null : Math.max(1, next - now);
  }
  schedule(delay = this.wakeDelay()) {
    this.timers.clearTimeout(this.timer); this.timer = null;
    if (this.closed) return;
    if (delay === null) return; // No owned due work: no recurring idle polling.
    const maxDelay = 2 ** 31 - 1;
    this.timer = this.timers.setTimeout(() => {
      // A far-future timestamp must not overflow Node's timer into a one-millisecond polling loop.
      if (delay > maxDelay) this.schedule();
      else void this.reconcile();
    }, Math.min(delay, maxDelay)); this.timer.unref();
  }
  start() { return this.reconcile(); }
  reconcile() {
    if (this.closed) return Promise.resolve();
    if (this.reading) { this.dirty = true; return this.reading; }
    this.dirty = false;
    this.reading = this.scan().then(() => { this.readFailed = false; })
      .catch(() => { this.readFailed = true; if (!this.closed) this.issue("observer", "read_unavailable"); })
      .catch(() => { /* An unavailable state disk must never turn into unhandled background work. */ })
      .finally(() => { this.reading = null; this.schedule(); });
    return this.reading;
  }
  async scan() {
    const gateway = this.connection();
    const deadline = this.now() + 20_000;
    const read = async (method, params) => {
      if (this.closed || this.gateway !== gateway || this.now() >= deadline) throw new Error("Observer retired or scan budget reached");
      const result = await gateway.request(method, params, Math.min(5000, deadline - this.now()));
      if (this.closed || this.gateway !== gateway) throw new Error("Observer retired");
      return result;
    };
    // Snapshot revisions can change during pagination. Commit only a complete, consistent inventory.
    let inventory;
    for (let attempt = 0; attempt < 2 && !inventory; attempt++) {
      try {
        let offset = 0, revision; const jobs = [];
        for (let page = 0; page < MAX_PAGES; page++) {
          const value = await read("cron.list", { includeDisabled: true, compact: false, includeDeliveryPreviews: false,
            limit: 200, offset, sortBy: "updatedAtMs", sortDir: "asc" });
          if (!Array.isArray(value?.jobs) || value.jobs.length > 200 || typeof value.snapshotRevision !== "string"
            || (revision !== undefined && revision !== value.snapshotRevision)) throw new Error("Inconsistent cron inventory");
          revision = value.snapshotRevision; jobs.push(...value.jobs);
          if (value.hasMore === false) { inventory = jobs; break; }
          if (value.hasMore !== true || !Number.isSafeInteger(value.nextOffset) || value.nextOffset <= offset) throw new Error("Invalid cron page");
          offset = value.nextOffset;
        }
      } catch { /* Retry this read-only snapshot once; never discard saved owners. */ }
    }
    if (!inventory) throw new Error("Cron inventory unavailable");
    for (const job of inventory) this.remember(job);
    // An event's atomic write may have failed after updating memory. Persist again before any successful
    // scan/delivery, even if the next inventory is identical or that one-shot has already disappeared.
    this.save();
    // Derive wakeups only from a complete inventory and the same immutable ownership proof as delivery.
    this.wakeups = [];
    for (const job of inventory) {
      const running = instant(job.state?.runningAtMs);
      if (job.enabled !== true && !(running !== null && running > 0)) continue;
      const binding = this.state.bindings.find(row => row.jobId === job.id && row.createdAtMs === job.createdAtMs);
      const owner = binding?.sessionKey && !binding.quarantined ? this.resolveOwner(binding.sessionKey) : null;
      if (!owner || owner.agentId !== binding.agentId || owner.chatId !== binding.chatId) continue;
      const next = job.enabled === true ? instant(job.state?.nextRunAtMs) : null;
      this.wakeups.push({ at: next !== null && next > 0 ? next : null, running: running !== null && running > 0 });
    }
    this.inventoryReady = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        let cursor;
        const receiptPending = new Map([...this.receiptPending].filter(([taskId, task]) => !this.delivered(taskId) && this.ownerOf(task)));
        const keepReceipt = task => receiptPending.set(task.id, { id: task.id, sourceId: task.sourceId, startedAt: task.startedAt });
        const cursors = new Set(), seen = new Set();
        for (let page = 0; page < MAX_PAGES; page++) {
          // Include queued records too: absence from a running-only filter is not a lost observation.
          const value = await read("tasks.list", { sortBy: "endedAt", limit: 100, ...(cursor ? { cursor } : {}) });
          if (!Array.isArray(value?.tasks) || value.tasks.length > 100) throw new Error("Invalid task page");
          for (const task of value.tasks) {
            if (id(task?.id)) seen.add(task.id);
            if (task?.runtime !== "cron" || !["running", ...terminal].includes(task.status) || !id(task.id)) continue;
            if (this.delivered(task.id)) { await this.retire(task.id, read, gateway); continue; }
            const detail = await read("tasks.get", { taskId: task.id });
            const current = detail?.task;
            if (!current || ["id", "runtime", "sourceId", "status", "startedAt", "endedAt", ...(task.status === "running" ? ["runId", "childSessionKey"] : [])].some(key => current[key] !== task[key])) {
              if (this.ownerOf(task)) keepReceipt(task); // Retry unsettled reads without trusting mismatched detail.
              this.issue(task.id, "task_changed"); continue;
            }
            if (current.status === "running") await this.observe(current, read, gateway);
            else {
              await this.retire(current.id, read, gateway);
              let creditAt = null, monthBlock = null;
              if (current.status === "failed" && this.ownerOf(current)) {
                try { creditAt = await this.lastCreditRefusal?.(); } catch { /* the month block may still explain the failure */ }
                try { monthBlock = await this.monthBlocked?.(); } catch { /* unavailable metadata keeps the original sentence */ }
              }
              this.deliver(current, creditAt, monthBlock);
              if (!this.delivered(current.id) && this.ownerOf(current)) keepReceipt(current);
              else receiptPending.delete(current.id);
              const start = this.pendingStarts().get(current.id);
              if (start) this.interrupt(start); // Terminal metadata could not supply the original reply; it may recover later.
            }
          }
          if (value.nextCursor === undefined) {
            // A complete revision-bound inventory can prove that no retained task is visible, not that its execution
            // stopped. Close only the observation, durably, including starts inherited across a cell restart.
            for (const [taskId, start] of this.pendingStarts()) if (!seen.has(taskId)) this.interrupt(start);
            for (const taskId of this.active.keys()) if (!seen.has(taskId)) await this.retire(taskId, read, gateway);
            this.receiptPending = receiptPending;
            // Pruning is not delivery. Retain only minimal owner-checkable identities across reconnect/restart;
            // these schedule read retries, never resurrect a live row or replay native work.
            this.state.pendingReceipts = [...receiptPending.values()]; this.save();
            await this.repairDelivery(inventory, read);
            return;
          }
          if (typeof value.nextCursor !== "string" || !value.nextCursor || value.nextCursor.length > 512 || cursors.has(value.nextCursor)) throw new Error("Invalid task cursor");
          cursor = value.nextCursor; cursors.add(cursor);
        }
        this.issue("observer", "task_page_limit"); throw new Error("Task inventory incomplete");
      } catch { if (attempt === 1) throw new Error("Task reconciliation unavailable"); }
    }
  }
  async repairDelivery(inventory, read) {
    const candidates = [...new Map(inventory.filter(job => needsCronChatDelivery(job) && this.deliveryOwner(job))
      .map(job => [job.id, job])).values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    this.deliveryPending = candidates.length > 1;
    // Observation always gets the scan budget first. One broken configuration must not starve other jobs.
    const job = candidates.find(job => job.id > (this.deliveryCursor ?? "")) ?? candidates[0];
    if (!job) return;
    this.deliveryCursor = job.id;
    try {
      // Re-read the definition, not scheduler state, before a compare-and-swap. Never change a reused id,
      // contradictory owner, deleted chat, explicit external destination or current-session job.
      const current = await read("cron.get", { id: job.id });
      if (current?.id !== job.id || current.createdAtMs !== job.createdAtMs) return;
      this.remember(current);
      if (!needsCronChatDelivery(current) || !this.deliveryOwner(current)) return;
      if (typeof current.configRevision !== "string" || !current.configRevision || current.configRevision.length > 200)
        throw new Error("Missing cron configuration revision");
      await read("cron.update", { id: current.id, expectedConfigRevision: current.configRevision, patch: { delivery: { mode: "none" } } });
    } catch {
      // A lost reply is not permission to replay a write. A later scan re-reads the authoritative definition;
      // this never runs the job, changes its schedule or reclassifies an already-admitted failed execution.
      this.deliveryPending = true; this.issue(job.id, "delivery_configuration_unavailable");
    }
  }
  ownerOf(task) {
    const start = instant(task.startedAt);
    if (start === null || start > this.now() + 60_000) return null;
    const binding = this.state.bindings.filter(row => row.jobId === task.sourceId && row.createdAtMs <= start)
      .sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
    const owner = binding?.sessionKey && !binding.quarantined ? this.resolveOwner(binding.sessionKey) : null;
    return owner && owner.agentId === binding.agentId && owner.chatId === binding.chatId ? owner : null;
  }
  deliveryOwner(job) {
    const binding = this.state.bindings.find(row => row.jobId === job.id && row.createdAtMs === job.createdAtMs);
    if (!binding?.sessionKey || binding.quarantined || binding.ownerDigest !== hash(job.owner?.sessionKey)) return null;
    const owner = this.resolveOwner(binding.sessionKey);
    return owner && owner.agentId === binding.agentId && owner.chatId === binding.chatId ? owner : null;
  }
  async retire(taskId, read, gateway) {
    const row = this.active.get(taskId); this.active.delete(taskId);
    if (row?.subscriptionGateway !== gateway) return;
    try {
      const value = await read("sessions.messages.unsubscribe", { key: row.task.childSessionKey });
      if (value?.subscribed !== false || value.key !== row.task.childSessionKey) throw new Error("Invalid session retirement");
    } catch {
      // Closing the observer connection retires all its subscriptions, without touching native execution.
      if (this.gateway === gateway) { this.gateway = null; this.subscribedGateway = null; gateway.close(); }
      throw new Error("Session observation retirement unavailable");
    }
  }
  async observe(task, read, gateway) {
    const owner = this.ownerOf(task);
    if (!owner) { await this.retire(task.id, read, gateway); return; }
    let row = this.active.get(task.id);
    if (row && (row.task.sourceId !== task.sourceId || row.task.startedAt !== task.startedAt
      || row.owner.agentId !== owner.agentId || row.owner.chatId !== owner.chatId
      || (row.executionId && row.task.childSessionKey !== task.childSessionKey))) {
      row.invalid = true; this.issue(task.id, "execution_changed"); return;
    }
    if (!row) {
      if (this.active.size >= MAX_ACTIVE) { this.issue(task.id, "active_capacity"); return; }
      const runId = this.runId(task.id);
      row = { task: { id: task.id, sourceId: task.sourceId, startedAt: task.startedAt }, owner, runId,
        tools: new Set(), text: "", ends: [], lastStep: this.eventLog.after(0).findLast(event =>
          event.type === "agent_message" && event.runId === runId && !event.runtimeTurn)?.text ?? "" };
      const lifecycle = this.eventLog.after(0).findLast(event => event.runId === runId && (event.type === "run_started" || event.runtimeTurn));
      if (lifecycle?.runtimeTurn?.error?.code === "interrupted") {
        // Only freshly checked task detail + immutable owner may reopen an interrupted observation. Late tool events cannot.
        this.eventLog.append({ type: "run_started", runId, jobId: task.id, ...owner }); row.lastStep = "";
      } else if (!lifecycle) {
        if (this.onStarted) this.onStarted(runId, task.id, owner);
        else this.eventLog.append({ type: "run_started", runId, jobId: task.id, ...owner });
      }
      this.active.set(task.id, row);
    }
    if (row.invalid) return;
    if (!row.lastStep) this.step(row, "Working");
    // Cron creates its ledger task before it has an execution session. Working needs only its immutable owner;
    // operation/text progress additionally needs the exact execution pair, looked up rather than guessed from runId.
    if (typeof task.childSessionKey !== "string" || !task.childSessionKey || task.childSessionKey.length > 256) return;
    row.task.childSessionKey = task.childSessionKey;
    let subscribing = false;
    try {
      const description = await read("sessions.describe", { key: task.childSessionKey });
      const session = description?.session;
      if (session?.key !== task.childSessionKey || !id(session.sessionId)) return;
      if (row.executionId && row.executionId !== session.sessionId) { row.invalid = true; this.issue(task.id, "execution_changed"); return; }
      row.executionId = session.sessionId;
      if (this.subscribedGateway !== gateway) {
        subscribing = true;
        const value = await read("sessions.subscribe", {});
        if (value?.subscribed !== true) throw new Error("Session events unavailable");
        this.subscribedGateway = gateway; subscribing = false;
      }
      if (row.subscriptionGateway !== gateway) {
        subscribing = true;
        const value = await read("sessions.messages.subscribe", { key: task.childSessionKey });
        if (value?.subscribed !== true || value.key !== task.childSessionKey) throw new Error("Session messages unavailable");
        row.subscriptionGateway = gateway; subscribing = false;
      }
    } catch {
      // An ACK failure does not prove that no subscription was installed. Retire the observer connection so even
      // a just-finished/pruned task cannot leak a session subscription; native work and its leases are untouched.
      if (subscribing && this.gateway === gateway) { this.gateway = null; this.subscribedGateway = null; gateway.close(); }
      this.issue(task.id, "progress_unavailable");
    }
  }
  step(row, text) {
    if (!text || row.lastStep === text) return;
    if (this.eventLog.after(0).findLast(event => event.type === "agent_message" && event.runId === row.runId)?.text === text) {
      row.lastStep = text; return;
    }
    if (this.onStep) this.onStep({ runId: row.runId, text, ...row.owner });
    else this.eventLog.append({ type: "agent_message", runId: row.runId, text, ...row.owner });
    row.lastStep = text;
  }
  progress(event) {
    const payload = object(event.payload);
    if (!["agent", "session.tool", "chat"].includes(event.event) || !payload) return;
    for (const row of this.active.values()) {
      if (row.invalid || !row.executionId || payload.runId !== row.executionId || (payload.sessionId !== undefined && payload.sessionId !== row.executionId)
        || payload.sessionKey !== row.task.childSessionKey
        || this.delivered(row.task.id)) continue;
      const owner = this.ownerOf(row.task);
      if (!owner || owner.agentId !== row.owner.agentId || owner.chatId !== row.owner.chatId) continue;
      if (event.event === "chat") {
        // Only complete pre-tool pieces are steps; streaming fragments and the final answer are not.
        if (payload.state !== "delta") return;
        const message = object(payload.message);
        const snapshot = message?.role === "assistant" ? (typeof message.content === "string" ? message.content
          : Array.isArray(message.content) ? message.content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n") : "") : "";
        row.text = (snapshot || (payload.replace === true ? String(payload.deltaText ?? "") : row.text + String(payload.deltaText ?? ""))).slice(0, 16_000);
        return;
      }
      const data = object(payload.data);
      if (payload.stream !== "tool" || data?.phase !== "start" || typeof data.name !== "string"
        || typeof data.toolCallId !== "string" || !data.toolCallId || data.toolCallId.length > 256
        || row.tools.has(data.toolCallId) || row.tools.size >= 4096) return;
      row.tools.add(data.toolCallId);
      const previous = row.ends.at(-1), intact = !previous || row.text.slice(previous.length - previous.tail.length, previous.length) === previous.tail;
      const piece = intact ? publicText(row.text.slice(previous?.length ?? 0), this.privateTokens(), false).trim() : "";
      if (piece) this.step(row, piece);
      if (row.text && row.ends.at(-1)?.length !== row.text.length) row.ends.push(textEnd(row.text));
      this.step(row, toolLabel(data.name, object(data.args)?.action));
      return;
    }
  }
  runId(taskId) { return `oc_cron_${hash([this.tenantId, taskId])}`; }
  pendingStarts(includeInterrupted = false) {
    const pending = new Map();
    for (const event of this.eventLog.after(0)) {
      // AgentIndex omits a1/c1 from durable events. Replay must use the same defaults as live chat routing.
      const agentId = event.agentId === undefined ? "a1" : event.agentId, chatId = event.chatId === undefined ? "c1" : event.chatId;
      if (event.type === "run_started" && id(event.jobId) && event.runId === this.runId(event.jobId)
        && id(agentId) && id(chatId) && instant(event.at) !== null) pending.set(event.jobId, { ...event, agentId, chatId });
      else if (event.type === "agent_message" && event.runtimeTurn?.runtime === "openclaw"
        && event.runtimeTurn.assurance === "runtime-reported" && event.runtimeTurn.runId === event.runId
        && event.runId === this.runId(event.runtimeTurn.jobId)
        && (!includeInterrupted || event.runtimeTurn.error?.code !== "interrupted")) pending.delete(event.runtimeTurn.jobId);
    }
    return pending;
  }
  interrupt(start) {
    const text = "The connection was lost. Send a new message to continue.";
    try { this.eventLog.append({ type: "agent_message", runId: start.runId, agentId: start.agentId, chatId: start.chatId, text,
      runtimeTurn: { runId: start.runId, jobId: start.jobId, runtime: "openclaw", assurance: "runtime-reported", state: "failed",
        startedAt: start.at, endedAt: new Date(this.now()).toISOString(), error: { code: "interrupted", message: text } } }); }
    finally { if (!this.pendingStarts().has(start.jobId)) this.dirty = true; }
  }
  delivered(taskId) {
    return this.eventLog.after(0).some(event => event.type === "agent_message" && event.runtimeTurn?.runtime === "openclaw"
      && event.runtimeTurn.assurance === "runtime-reported" && event.runtimeTurn.jobId === taskId
      && event.runtimeTurn.runId === this.runId(taskId) && event.runtimeTurn.error?.code !== "interrupted");
  }
  deliver(task, creditAt = null, monthBlock = null) {
    if (this.closed || this.delivered(task.id)) return;
    const start = instant(task.startedAt), end = instant(task.endedAt);
    if (start === null || end === null || start > end || end > this.now() + 60_000) { this.issue(task.id, "invalid_time"); return; }
    const binding = this.state.bindings.filter(row => row.jobId === task.sourceId && row.createdAtMs <= start)
      .sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
    const owner = binding?.sessionKey && !binding.quarantined ? this.resolveOwner(binding.sessionKey) : null;
    if (!owner || owner.agentId !== binding.agentId || owner.chatId !== binding.chatId) { this.issue(task.id, "missing_owner"); return; }
    let state, text, limitReached = false;
    if (task.status === "completed" && task.terminalOutcome !== "blocked") {
      // Quiet trigger evaluations succeed without creating an agent session or a reply. These are the
      // public tasks.get facts; internal trigger detail and cron receipts are not exposed by that API.
      const quiet = task.deliveryStatus === "not_applicable" && task.childSessionKey == null
        && [task.result, task.terminalSummary, task.error].every(value => value == null || value === "");
      if (quiet) { state = "completed"; text = ""; }
      else {
        if (typeof task.terminalSummary !== "string" || !task.terminalSummary.trim() || typeof task.result !== "string" || !task.result.trim()) {
          this.issue(task.id, "no_terminal_result"); return;
        }
        state = "completed"; text = publicText(task.result, this.privateTokens(), true).slice(0, 4000);
      }
    } else if (task.status === "cancelled") { state = "stopped"; text = "Your scheduled request was stopped."; }
    else { state = "failed"; text = task.status === "timed_out" ? "Your scheduled request ran out of time." : "Your scheduled request could not finish."; }
    // A refusal belongs to the cell key. No task/history join or diagnostic sentence is evidence for credit.
    // Delivery rechecks time, owner and receipt after the asynchronous local proxy read above.
    if (task.status === "failed" && Number.isSafeInteger(creditAt) && creditAt >= start && creditAt <= end && this.onCredit) {
      text = this.onCredit(creditAt); limitReached = true;
    } else if (task.status === "failed" && this.onMonthLimit) {
      const line = this.onMonthLimit(monthBlock, end);
      if (line !== null && line !== undefined) { text = line; limitReached = true; }
    }
    const runId = this.runId(task.id);
    // v1c Q2: a failed schedule is kept (its id and end only) for the cell's /health runs.ourSide, before the receipt: a
    // crash between the two delivers again and finds it kept already.
    if (state === "failed" && !this.state.failures.some(row => row.runId === runId)) {
      this.state.failures = [...this.state.failures.slice(-(MAX_FAILURES - 1)), { runId, endedAt: new Date(end).toISOString() }]; this.save();
    }
    // The message IS the receipt. A listener may throw after append fsyncs; the next scan checks history again.
    try { this.eventLog.append({ type: "agent_message", agentId: owner.agentId, chatId: owner.chatId, runId, text,
      runtimeTurn: { runId, jobId: task.id, runtime: "openclaw", assurance: "runtime-reported", state,
        startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString(),
        ...(limitReached ? { error: { code: "limit_reached", message: text } } : {}) } }); }
    // A finishing task may have changed schedules after this scan's cron.list. Refresh once even if a listener throws.
    finally { if (this.delivered(task.id)) this.dirty = true; }
  }
  close() { this.active.clear(); this.closed = true; this.timers.clearTimeout(this.timer); const gateway = this.gateway; this.gateway = null; gateway?.close(); }
}
