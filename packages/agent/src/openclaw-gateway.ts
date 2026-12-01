// OpenClaw 2026.9.2 protocol 4: docs/gateway/protocol.md. Internal loopback backend only.
// No reconnect/replay: a disconnected request may already have acted.
import { randomUUID } from "node:crypto";

export class OpenClawGatewayError extends Error {
  readonly code: "gateway_error" | "gateway_unavailable" | "timeout" | "disconnected";
  constructor(code: OpenClawGatewayError["code"]) {
    super({ gateway_error: "The assistant could not finish this request.", gateway_unavailable: "The assistant is unavailable. Try again later.",
      timeout: "The assistant took too long to answer.", disconnected: "The assistant connection was lost." }[code]);
    this.code = code;
  }
}

export type GatewayEvent = { event: string; payload: unknown };
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
const scopes = ["operator.read", "operator.write", "operator.admin"];
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

export class OpenClawGateway {
  private readonly url: string;
  private readonly token: () => string;
  private readonly timeoutMs: number;
  private socket?: WebSocket;
  private connected?: Promise<void>;
  private rejectConnect?: (error: Error) => void;
  private closed?: OpenClawGatewayError;
  private sequence?: number;
  private pending = new Map<string, Pending>();
  private events = new Set<(event: GatewayEvent) => void>();
  private disconnected = new Set<(error: OpenClawGatewayError) => void>();

  constructor(options: { url?: string; token: () => string; timeoutMs?: number }) {
    const url = new URL(options.url ?? "ws://127.0.0.1:18789");
    if (url.protocol !== "ws:" || url.hostname !== "127.0.0.1" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("OpenClaw requires a plain loopback gateway URL");
    }
    this.url = url.href;
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  onEvent(listener: (event: GatewayEvent) => void): () => void { this.events.add(listener); return () => { this.events.delete(listener); }; }
  onDisconnect(listener: (error: OpenClawGatewayError) => void): () => void { this.disconnected.add(listener); return () => { this.disconnected.delete(listener); }; }

  private fail(error: OpenClawGatewayError): void {
    if (this.closed) return;
    this.closed = error;
    this.rejectConnect?.(error);
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
    try { this.socket?.close(); } catch { /* already closed */ }
    for (const listener of this.disconnected) { try { listener(error); } catch { /* other observers still notified */ } }
  }

  private connect(): Promise<void> {
    if (this.closed) return Promise.reject(this.closed);
    if (this.connected) return this.connected;
    this.connected = new Promise<void>((resolve, reject) => {
      this.rejectConnect = reject;
      const timer = setTimeout(() => this.fail(new OpenClawGatewayError("gateway_unavailable")), this.timeoutMs);
      let challenged = false;
      const socket = this.socket = new WebSocket(this.url);
      socket.addEventListener("error", () => { clearTimeout(timer); this.fail(new OpenClawGatewayError("gateway_unavailable")); });
      socket.addEventListener("close", () => { clearTimeout(timer); this.fail(new OpenClawGatewayError("disconnected")); });
      socket.addEventListener("message", event => {
        try {
          if (typeof event.data !== "string" || Buffer.byteLength(event.data) > 8 * 1024 * 1024) throw new Error("invalid frame");
          const frame = object(JSON.parse(event.data));
          if (!frame) throw new Error("invalid frame");
          if (frame.type === "res" && typeof frame.id === "string") {
            const request = this.pending.get(frame.id);
            if (!request) return;
            this.pending.delete(frame.id); clearTimeout(request.timer);
            if (frame.ok === true) request.resolve(frame.payload);
            else request.reject(new OpenClawGatewayError("gateway_error"));
          } else if (frame.type === "event" && typeof frame.event === "string") {
            if (frame.event === "connect.challenge") {
              if (challenged) throw new Error("repeated challenge");
              challenged = true;
              const challenge = object(frame.payload);
              if (!challenge || typeof challenge.nonce !== "string" || !Number.isSafeInteger(challenge.ts) || Number(challenge.ts) < 0) throw new Error("invalid challenge");
              const token = this.token();
              if (!token) throw new Error("missing credential");
              void this.rpc("connect", {
                minProtocol: 4, maxProtocol: 4, client: { id: "gateway-client", mode: "backend", version: "tallis", platform: "linux" },
                role: "operator", scopes, caps: ["tool-events"], auth: { token },
              }, this.timeoutMs).then(value => {
                const hello = object(value); const auth = object(hello?.auth);
                if (hello?.type !== "hello-ok" || hello.protocol !== 4 || !scopes.every(scope => Array.isArray(auth?.scopes) && auth.scopes.includes(scope))) {
                  this.fail(new OpenClawGatewayError("gateway_unavailable"));
                } else { clearTimeout(timer); this.rejectConnect = undefined; resolve(); }
              }, () => { clearTimeout(timer); this.fail(new OpenClawGatewayError("gateway_unavailable")); });
              return;
            }
            if (frame.seq !== undefined) {
              if (!Number.isSafeInteger(frame.seq) || (this.sequence !== undefined && frame.seq !== this.sequence + 1)) throw new Error("event gap");
              this.sequence = Number(frame.seq);
            }
            for (const listener of this.events) listener({ event: frame.event, payload: frame.payload });
          } else throw new Error("invalid frame");
        } catch { clearTimeout(timer); this.fail(new OpenClawGatewayError("disconnected")); }
      });
    });
    return this.connected;
  }

  private rpc(method: string, params: object, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => { this.pending.delete(id); reject(new OpenClawGatewayError("timeout")); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.socket!.send(JSON.stringify({ type: "req", id, method, params })); }
      catch { this.fail(new OpenClawGatewayError("disconnected")); }
    });
  }

  async request(method: string, params: object, timeoutMs = this.timeoutMs, signal?: AbortSignal): Promise<unknown> {
    await this.connect();
    signal?.throwIfAborted(); // A turn that expired during handshake must never be submitted afterward.
    return this.rpc(method, params, timeoutMs);
  }

  close(): void { this.fail(new OpenClawGatewayError("disconnected")); }
}
