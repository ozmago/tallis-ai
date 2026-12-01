// Decision 98: a native conversation turn, never a synthetic Tallis audited job.
import type { AgentRunner, Job, RunOutcome, RuntimeTurnOptions, RuntimeTurnResult, SuspendedRun } from "@tallis/contracts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createExclusive, readJson, writeJsonDurable } from "../../browser/src/util.ts";
import { OpenClawGateway, OpenClawGatewayError, type GatewayEvent } from "./openclaw-gateway.ts";
import { OpenClawBrowserLease } from "./openclaw-browser-lease.ts";

type RecordOfTurn = {
  runtime: "openclaw"; assurance: "runtime-reported"; tenantId: string; runId: string; jobId: string; job: Job;
  agentId: string; chatId: string; sessionKey: string; startedAt: string; maxDurationMs: number;
  status: "running" | "terminal"; requiresQuiescence: boolean; turn?: RuntimeTurnResult;
};
type End = Pick<RuntimeTurnResult, "state" | "text" | "error">;
type Active = { record: RecordOfTurn; finish: (end: End) => void; expired: AbortController; stop?: Promise<void> };
type Options = {
  stateRoot: string; tenantId: string; gatewayUrl?: string; token: () => string;
  privateTokens?: () => string[];
  watchBrowser?: (onLost: () => void) => Promise<() => void>;
  onStep?: (step: { runId: string; text: string }) => void;
  // live-tab-r1 (R1-1): each tool start of a turn: the tool's name, its action, and the tab id it names (a short id
  // string from its arguments, else none). Never its other arguments, title, results or a page's address.
  onTool?: (tool: { runId: string; name: string; action: string | null; targetId: string | null }) => void;
  onStarted?: (runId: string, jobId: string) => void;
  onControlLost?: () => void;
  pollEveryMs?: number;
};
const hash = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const object = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const messageText = (message: unknown): string => {
  const value = object(message);
  if (value?.role !== "assistant") return "";
  if (typeof value.content === "string") return value.content;
  if (!Array.isArray(value.content)) return "";
  return value.content.map(part => object(part)).filter(part => part?.type === "text" && typeof part.text === "string").map(part => part!.text).join("\n");
};
const failure = (code: NonNullable<RuntimeTurnResult["error"]>["code"]): End => {
  const message = {
    gateway_error: "The assistant could not finish. Send a new message to continue.",
    gateway_unavailable: "The assistant is unavailable. Try again later.",
    disconnected: "The connection was lost. Send a new message to continue.",
    timeout: "The assistant ran out of time. Send a new message to continue.",
    interrupted: "The assistant was interrupted. Send a new message to continue.",
  }[code];
  return { state: "failed", text: message, error: { code, message } };
};
const stopped: End = { state: "stopped", text: "Stopped. Send a new message to continue." };
// Item 4b novice: a takeover's reply sits above the pause card; "send a new message" there contradicted its Continue.
const takenOver: End = { state: "stopped", text: "You took over the browser. Tap Let Tallis continue when you are done." };

// Snapshots may expose a credential a piece at a time. Hold a possible trailing prefix until the next snapshot.
export function publicText(text: string, secrets: string[], final: boolean): string {
  let safe = text;
  for (const secret of secrets.filter(Boolean)) safe = safe.split(secret).join("[private]");
  if (!final) {
    let held = 0;
    for (const secret of secrets.filter(Boolean)) for (let size = Math.min(safe.length, secret.length - 1); size > held; size--) {
      if (safe.endsWith(secret.slice(0, size))) { held = size; break; }
    }
    if (held) safe = safe.slice(0, -held);
  }
  return safe;
}

// bug-native-step-line-no-space: OpenClaw's live chat buffer joins a run's assistant messages with nothing between them
// (resolveMergedAssistantText: prefix + next), so the text before a tool call ran into the answer after it ("…the sign-in
// form.I opened…"). Each tool start ends the text so far (kept as its length and last characters, never a copy of it);
// where the text still has that end there and no space is already there, a paragraph break goes in. Jev "step-line
// separator": a break, all text kept, 0.98 (not only the last answer).
export type TextEnd = { length: number; tail: string };
// progress-r6: the step labels are the Tallis runtime's own (cell/server/agent-host.mjs), so the cell's Spanish catalog has
// them; a tool or action not named here is "Working". Fixed labels only: never a tool's arguments or results.
export const NATIVE_STEP_LABELS = ["Working", "Searching the web", "Reading a web page", "Opening a page", "Reading the page"] as const;
const toolLabel = (name: string, action: unknown): (typeof NATIVE_STEP_LABELS)[number] =>
  name === "web_search" ? "Searching the web" : name === "web_fetch" ? "Reading a web page"
    : name === "browser" && (action === "open" || action === "navigate") ? "Opening a page"
      : name === "browser" && (action === "text" || action === "snapshot" || action === "screenshot") ? "Reading the page" : "Working";
export const textEnd = (text: string): TextEnd => ({ length: text.length, tail: text.slice(-32) });
export function withBreaks(value: string, ends: readonly TextEnd[]): string {
  const at = [...new Set(ends.filter(({ length, tail }) => tail && length < value.length && value.slice(length - tail.length, length) === tail
    && !/\s$/.test(tail) && !/^\s/.test(value.slice(length))).map(end => end.length))].sort((a, b) => b - a);
  let out = value;
  for (const index of at) out = `${out.slice(0, index)}\n\n${out.slice(index)}`;
  return out;
}

export class OpenClawRunner implements AgentRunner {
  private readonly options: Options;
  private readonly gateway: OpenClawGateway;
  private readonly lease: OpenClawBrowserLease;
  private readonly pending = new Map<string, { record: RecordOfTurn; promise: Promise<RuntimeTurnResult> }>();
  private active?: Active;
  private unavailable = false;
  private recovering = false;
  private closed = false;

  constructor(options: Options) {
    if (!options.tenantId || !options.stateRoot) throw new Error("OpenClaw needs tenant identity and private state");
    this.options = options;
    this.gateway = new OpenClawGateway({ url: options.gatewayUrl, token: options.token });
    this.lease = new OpenClawBrowserLease({ gateway: this.gateway, onLost: options.onControlLost, pollEveryMs: options.pollEveryMs,
      statePath: join(options.stateRoot, "conversations", `openclaw-lease-${hash([options.tenantId]).slice(0, 24)}.json`) });
    this.gateway.onDisconnect(error => { this.unavailable = true; this.active?.finish(failure(error.code)); });
  }

  async start(): Promise<RunOutcome> { throw new Error("OpenClaw uses conversation turns, not audited Tallis runs"); }
  async resume(): Promise<RunOutcome> { throw new Error("OpenClaw never replays a suspended Tallis job"); }
  private path(runId: string): string { return join(this.options.stateRoot, "runs", runId, "run.json"); }
  private save(record: RecordOfTurn): void { writeJsonDurable(this.path(record.runId), record); }
  private same(record: RecordOfTurn, job: Job, options: RuntimeTurnOptions): void {
    if (record.tenantId !== this.options.tenantId || record.agentId !== options.agentId || record.chatId !== options.chatId || JSON.stringify(record.job) !== JSON.stringify(job)) throw new Error("The job identity or instructions changed");
  }
  private finishRecord(record: RecordOfTurn, end: End): RuntimeTurnResult {
    const turn: RuntimeTurnResult = { runId: record.runId, jobId: record.job.id, runtime: "openclaw", assurance: "runtime-reported",
      startedAt: record.startedAt, endedAt: new Date().toISOString(), ...end };
    record.status = "terminal"; record.turn = turn;
    if (end.state === "completed") record.requiresQuiescence = false;
    if (record.requiresQuiescence) this.unavailable = true;
    this.save(record);
    return turn;
  }

  async startTurn(job: Job, options: RuntimeTurnOptions): Promise<RuntimeTurnResult> {
    if (!job.id || !job.text.trim() || !options.agentId || !options.chatId || !Number.isSafeInteger(options.maxDurationMs)
      || options.maxDurationMs < 1 || options.maxDurationMs > 86_400_000) throw new Error("The conversation turn needs valid identity, text and a time limit");
    if (job.files?.length) throw new Error("Attachments are not available in this assistant yet. Send the request as text.");
    const runId = `oc_${hash([this.options.tenantId, job.id]).slice(0, 40)}`;
    const inFlight = this.pending.get(runId);
    if (inFlight) { this.same(inFlight.record, job, options); return inFlight.promise; }
    const existing = readJson<RecordOfTurn>(this.path(runId));
    if (existing) {
      this.same(existing, job, options);
      if (existing.turn) return existing.turn;
      throw new Error("The previous turn was interrupted. Recovery must finish before another turn.");
    }
    if (this.closed || this.unavailable || this.recovering) throw new Error("The assistant connection needs recovery before another turn");
    if (this.active || this.lease.mayControl()) throw new Error("The browser is in use. Hand it back before starting another turn.");
    const record: RecordOfTurn = { runtime: "openclaw", assurance: "runtime-reported", tenantId: this.options.tenantId, runId, jobId: job.id, job: structuredClone(job),
      agentId: options.agentId, chatId: options.chatId,
      sessionKey: `agent:main:tallis:${hash([this.options.tenantId, options.agentId, options.chatId])}`,
      startedAt: new Date().toISOString(), maxDurationMs: options.maxDurationMs, status: "running", requiresQuiescence: true };
    mkdirSync(join(this.options.stateRoot, "runs", runId), { recursive: true, mode: 0o700 });
    if (!createExclusive(this.path(runId), JSON.stringify(record))) throw new Error("The turn already exists; do not replay it");
    const promise = this.execute(record, options).finally(() => { this.pending.delete(runId); });
    this.pending.set(runId, { record, promise });
    return promise;
  }

  private async execute(record: RecordOfTurn, options: RuntimeTurnOptions): Promise<RuntimeTurnResult> {
    let finish!: (end: End) => void;
    let settled = false;
    const completion = new Promise<End>(resolve => { finish = end => { if (!settled) { settled = true; resolve(end); } }; });
    const active: Active = { record, finish, expired: new AbortController() };
    this.active = active;
    let secrets: string[];
    try { secrets = [this.options.token(), ...this.options.privateTokens?.() ?? []]; }
    catch {
      record.requiresQuiescence = false; // No gateway request or credential escaped this process.
      this.active = undefined;
      return this.finishRecord(record, failure("gateway_unavailable"));
    }
    let text = "";
    let lastStep = "";
    const toolStarts = new Set<string>();
    const ends: TextEnd[] = [];
    // A break moves nothing masking touched: text that holds (or ends in part of) a private token is shown as masked only.
    const shown = (raw: string, final: boolean) => { const safe = publicText(raw, secrets, final); return safe === raw ? withBreaks(raw, ends) : safe; };
    const step = (value: string) => {
      if (!value || value === lastStep) return;
      lastStep = value; this.options.onStep?.({ runId: record.runId, text: value });
    };
    const onEvent = (event: GatewayEvent) => {
      const payload = object(event.payload);
      if (payload?.runId !== record.runId || payload.sessionKey !== record.sessionKey || active.stop || active.expired.signal.aborted || settled) return;
      if (event.event === "agent") {
        const data = object(payload.data);
        if (payload.stream === "lifecycle" && data?.phase === "start") step("Working");
        if (payload.stream !== "tool" || data?.phase !== "start" || typeof data.name !== "string"
          || typeof data.toolCallId !== "string" || !data.toolCallId || data.toolCallId.length > 256
          || toolStarts.has(data.toolCallId) || toolStarts.size >= 4096) return;
        toolStarts.add(data.toolCallId);
        // progress-r6: the text since the last tool start is finished here: it is one step, once (the piece still
        // streaming and the last piece, the reply, never are; text the runtime rewrote gives none). Masked and held like
        // streamed text (a token is never shown).
        const prev = ends.at(-1), intact = !prev || text.slice(prev.length - prev.tail.length, prev.length) === prev.tail;
        const piece = intact ? publicText(text.slice(prev?.length ?? 0), secrets, false).trim() : "";
        if (piece) step(piece);
        if (text && ends.at(-1)?.length !== text.length) ends.push(textEnd(text));
        // These are operation labels, never native title/meta/arguments/results or a success claim.
        const action = object(data.args)?.action;
        const targetId = object(data.args)?.targetId;
        try {
          this.options.onTool?.({ runId: record.runId, name: data.name.slice(0, 64), action: typeof action === "string" ? action.slice(0, 32) : null,
            targetId: typeof targetId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(targetId) ? targetId : null });
        } catch { /* an observer never changes the turn */ }
        step(toolLabel(data.name, action));
        return;
      }
      if (event.event !== "chat") return;
      const snapshot = messageText(payload.message);
      if (payload.state === "delta") {
        // progress-r6: streamed text is kept, not shown: it becomes a step once finished (at the next tool start).
        text = snapshot || (payload.replace === true ? String(payload.deltaText ?? "") : text + String(payload.deltaText ?? ""));
      } else if (payload.state === "final") {
        if (payload.yielded === true || payload.stopReason === "length") { void this.stopActive(active, failure("gateway_error")); return; }
        const final = shown(snapshot, true).trim();
        finish(final ? { state: "completed", text: final } : failure("gateway_error"));
      } else if (payload.state === "error") finish(failure("gateway_error"));
      else if (payload.state === "aborted") void this.stopActive(active, stopped);
    };
    const remove = this.gateway.onEvent(onEvent);
    const timer = setTimeout(() => { active.expired.abort(); void this.stopActive(active, failure("timeout")); }, options.maxDurationMs);
    let unwatch: (() => void) | undefined;
    try {
      unwatch = await this.options.watchBrowser?.(() => {
        if (settled || active.stop || this.active !== active || this.closed) return;
        const message = "The browser connection was lost. Send a new message to continue.";
        void this.stopActive(active, { state: "failed", text: message, error: { code: "interrupted", message } });
      });
      if (active.stop || active.expired.signal.aborted) throw new OpenClawGatewayError("timeout");
      this.options.onStarted?.(record.runId, record.job.id);
      const ack = object(await this.gateway.request("chat.send", {
        sessionKey: record.sessionKey, message: record.job.text, idempotencyKey: record.runId, deliver: false, timeoutMs: options.maxDurationMs,
      }, options.maxDurationMs, active.expired.signal));
      if (ack?.runId !== record.runId || !["started", "in_flight"].includes(String(ack.status))) throw new OpenClawGatewayError("gateway_error");
      return this.finishRecord(record, await completion);
    } catch (error) {
      if (active.stop) { await active.stop; return this.finishRecord(record, await completion); }
      return this.finishRecord(record, failure(error instanceof OpenClawGatewayError ? error.code : "gateway_error"));
    } finally {
      settled = true; unwatch?.();
      clearTimeout(timer); remove();
      if (this.active === active) this.active = undefined;
    }
  }

  private stopActive(active: Active, end: End): Promise<void> {
    if (active.stop) return active.stop;
    active.expired.abort();
    active.stop = this.lease.take({ runId: active.record.runId, sessionKey: active.record.sessionKey }).then(() => {
      active.record.requiresQuiescence = false;
      active.finish(end);
    }, () => {
      this.unavailable = true;
      active.finish(end.state === "stopped" ? failure("disconnected") : end);
    });
    return active.stop;
  }

  async requestStop(runId: string): Promise<boolean> {
    if (this.active?.record.runId !== runId) return false;
    await this.stopActive(this.active, stopped);
    return this.lease.mayControl();
  }
  async takeBrowser(): Promise<void> {
    if (this.active) await this.stopActive(this.active, takenOver);
    else await this.lease.take();
    if (!this.lease.mayControl()) throw new Error("Browser control could not be confirmed. Try again later.");
  }
  // Stop all with no turn of ours going: fence the gateway (schedule turns drain) without a takeover's end text.
  async fence(): Promise<void> {
    await this.lease.take();
    if (!this.lease.mayControl()) throw new Error("Browser control could not be confirmed. Try again later.");
  }
  mayControlBrowser(): boolean { return this.lease.mayControl(); }
  async releaseBrowser(): Promise<void> {
    const confirmed = this.lease.mayControl();
    await this.lease.release();
    if (confirmed) this.unavailable = false;
  }

  async recover(): Promise<SuspendedRun[]> {
    const runs = join(this.options.stateRoot, "runs");
    const held = this.lease.hasPending();
    const interrupted: RecordOfTurn[] = [];
    for (const entry of existsSync(runs) ? readdirSync(runs, { withFileTypes: true }) : []) {
      if (!entry.isDirectory() || !entry.name.startsWith("oc_")) continue;
      const record = readJson<RecordOfTurn>(this.path(entry.name));
      if (record?.runtime === "openclaw" && record.tenantId === this.options.tenantId && (!record.turn || record.requiresQuiescence)) interrupted.push(record);
    }
    if (interrupted.length || held) {
      this.recovering = true;
      let confirmed = false;
      try {
        // The pinned gateway refuses chat.abort during suspension. A saved fence was written
        // after the foreground abort, so recover that fence instead of sending another abort.
        if (!held) for (const record of interrupted) await this.gateway.request("chat.abort", { runId: record.runId, sessionKey: record.sessionKey });
        await this.lease.take();
        confirmed = true;
      } catch { this.unavailable = true; }
      try {
        for (const record of interrupted) {
          record.requiresQuiescence = !confirmed;
          if (!record.turn) this.finishRecord(record, failure("interrupted"));
          else this.save(record);
        }
      } finally { this.recovering = false; }
    }
    return [];
  }

  close(): void { this.closed = true; this.lease.close(); this.gateway.close(); }
}
