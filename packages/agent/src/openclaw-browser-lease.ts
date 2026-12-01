// OpenClaw 2026.9.2 gateway.suspend.* fences tracked runtime work. chat.abort's cancelled
// event is emitted before tools settle, so only a ready suspension grants live browser input.
import { randomUUID } from "node:crypto";
import { readJson, writeJsonDurable } from "../../browser/src/util.ts";
import { OpenClawGateway, OpenClawGatewayError } from "./openclaw-gateway.ts";

type Hold = { requestId: string; suspensionId?: string; validUntil: number };
type Run = { sessionKey: string; runId: string };
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class OpenClawBrowserLease {
  private readonly gateway: OpenClawGateway;
  private readonly onLost: () => void;
  private readonly renewEveryMs: number;
  private readonly pollEveryMs: number;
  private readonly removeDisconnect: () => void;
  private hold?: Hold;
  private readonly statePath?: string;
  private taking?: Promise<void>;
  private renewing?: Promise<void>;
  private releasing?: Promise<void>;
  private renewal?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private allowed = false;
  private closed = false;
  private generation = 0;

  constructor(options: { gateway: OpenClawGateway; onLost?: () => void; renewEveryMs?: number; pollEveryMs?: number; statePath?: string }) {
    this.gateway = options.gateway;
    this.statePath = options.statePath;
    const saved = this.statePath ? readJson<{ requestId: string }>(this.statePath) : null;
    if (saved) {
      if (typeof saved.requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(saved.requestId)) throw new Error("Invalid saved browser lease");
      // Identity is durable; readiness and expiry are re-proven against the live gateway.
      this.hold = { requestId: saved.requestId, validUntil: 0 };
    }
    this.onLost = options.onLost ?? (() => {});
    this.renewEveryMs = options.renewEveryMs ?? 30_000;
    this.pollEveryMs = options.pollEveryMs ?? 500;
    this.removeDisconnect = this.gateway.onDisconnect(() => this.invalidate());
  }

  private invalidate(): void {
    clearTimeout(this.renewal); clearTimeout(this.expiry);
    const wasAllowed = this.allowed;
    this.allowed = false;
    if (wasAllowed) this.onLost(); // Revoke server-side live input synchronously, before a lease can expire.
  }

  hasPending(): boolean { return this.hold !== undefined; }

  mayControl(): boolean {
    if (this.allowed && (!this.hold || Date.now() >= this.hold.validUntil)) this.invalidate();
    return this.allowed && !this.closed;
  }

  private async prepare(hold: Hold, timeoutMs: number): Promise<"ready" | "draining"> {
    const value = object(await this.gateway.request("gateway.suspend.prepare", {
      requestId: hold.requestId, drain: true, terminalPolicy: "preserve",
    }, timeoutMs));
    if (!value || !["ready", "draining"].includes(String(value.status)) || typeof value.suspensionId !== "string" || !value.suspensionId
      || !Number.isFinite(value.expiresAtMs) || Number(value.expiresAtMs) <= Date.now() + 1000
      || (hold.suspensionId !== undefined && hold.validUntil > Date.now() && hold.suspensionId !== value.suspensionId)) throw new OpenClawGatewayError("gateway_error");
    hold.suspensionId = value.suspensionId;
    // Never let a future gateway field omission turn into fabricated idle evidence.
    if (value.status === "ready" && (value.activeCount !== 0 || !Array.isArray(value.blockers) || value.blockers.length !== 0)) throw new OpenClawGatewayError("gateway_error");
    hold.validUntil = Number(value.expiresAtMs) - 1000;
    return value.status as "ready" | "draining";
  }

  private arm(hold: Hold, generation: number): void {
    clearTimeout(this.renewal); clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.invalidate(), Math.max(0, hold.validUntil - Date.now()));
    this.renewal = setTimeout(() => {
      if (this.closed || generation !== this.generation || !this.mayControl()) return;
      this.renewing = this.prepare(hold, Math.min(10_000, Math.max(1, hold.validUntil - Date.now()))).then(status => {
        if (this.closed || generation !== this.generation) return;
        if (status !== "ready" || !this.allowed) { this.invalidate(); return; }
        this.arm(hold, generation);
      }, () => this.invalidate()).finally(() => { this.renewing = undefined; });
    }, Math.min(this.renewEveryMs, Math.max(1, (hold.validUntil - Date.now()) / 2)));
    this.expiry.unref(); this.renewal.unref();
  }

  take(run?: Run, timeoutMs = 30_000): Promise<void> {
    if (this.closed) return Promise.reject(new OpenClawGatewayError("disconnected"));
    if (this.releasing) return this.releasing.then(() => this.take(run, timeoutMs));
    if (this.taking) return this.taking;
    if (this.mayControl()) return Promise.resolve();
    const generation = ++this.generation;
    const hold = this.hold ??= { requestId: randomUUID(), validUntil: 0 };
    const deadline = Date.now() + timeoutMs;
    this.taking = (async () => {
      if (run) {
        const stopped = object(await this.gateway.request("chat.abort", run, Math.max(1, deadline - Date.now())));
        if (stopped?.ok !== true) throw new OpenClawGatewayError("gateway_error");
      }
      // Save after the foreground abort, before prepare: its reply may be lost in a restart.
      if (this.statePath) writeJsonDurable(this.statePath, { requestId: hold.requestId });
      for (;;) {
        if (this.closed || generation !== this.generation) throw new OpenClawGatewayError("disconnected");
        const left = deadline - Date.now();
        if (left <= 0) throw new OpenClawGatewayError("timeout");
        const status = await this.prepare(hold, left);
        if (this.closed || generation !== this.generation) throw new OpenClawGatewayError("disconnected");
        if (status === "ready") { this.allowed = true; this.arm(hold, generation); return; }
        await wait(Math.min(this.pollEveryMs, Math.max(1, deadline - Date.now())));
      }
    })().finally(() => { this.taking = undefined; });
    return this.taking;
  }

  release(): Promise<void> {
    if (this.releasing) return this.releasing;
    ++this.generation;
    this.invalidate();
    this.releasing = (async () => {
      await this.taking?.catch(() => {});
      await this.renewing?.catch(() => {});
      const hold = this.hold;
      if (hold?.suspensionId) {
        const result = object(await this.gateway.request("gateway.suspend.resume", { suspensionId: hold.suspensionId }));
        if (result?.ok !== true || result.status !== "running") throw new OpenClawGatewayError("gateway_error");
      }
      if (this.statePath) writeJsonDurable(this.statePath, null);
      this.hold = undefined;
    })().finally(() => { this.releasing = undefined; });
    return this.releasing;
  }

  close(): void {
    this.closed = true;
    ++this.generation;
    this.invalidate();
    this.removeDisconnect();
  }
}
