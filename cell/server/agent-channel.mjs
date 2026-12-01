// agent-process lane (backlog ch-agent-process): the narrow channel between the cell server and the agent loop's own
// process (user tallis-agent). One unix socket; each line one JSON message:
//   { t: "call", id, name, args }       a call; the other side answers it once
//   { t: "ok", id, value }              its answer
//   { t: "err", id, error }             its failure (a message and a few known fields, never a stack)
//   { t: "note", name, args }           one way, no answer
// Either side may call the other; each side answers only the names in its own handler table, so the agent's side
// reaches nothing of the cell server but what the server lists (never the customer's broker client).
//
// The agent loop calls many of the cell's stores synchronously (files, brain, tables, the customer's profile, ...). In
// the agent's process a worker thread owns the socket, and the main thread waits for such an answer on Atomics.wait
// (callSync), so the loop's code is the same in both processes. Calls from the cell server to the agent are all async,
// so neither side ever waits on the other while it is itself waited for.
//
// Messages from the other side are data: parsed as JSON (never v8.deserialize), "__proto__" keys dropped, bytes sent
// tagged as { $bytes: base64 }, one line at most MAX_LINE_BYTES.
import { chmodSync, existsSync, lstatSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { MessageChannel, Worker, isMainThread, parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";

export const MAX_LINE_BYTES = 64 * 1024 * 1024;
export const SYNC_WAIT_MS = 60_000;
// The fields of an Error that cross: the cell's own error lines (printLine, line, problems) and a code; strings cut.
const ERROR_FIELDS = ["code", "line", "printLine", "reason", "status"];
const MAX_ERROR_TEXT = 2000;

export class ChannelClosed extends Error {
  constructor(message = "the agent channel is closed") { super(message); this.code = "channel_closed"; }
}

export function encode(message) {
  return `${JSON.stringify(message, function replacer(key, value) {
    const raw = this[key];
    if (raw instanceof Uint8Array) return { $bytes: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("base64") };
    if (typeof value === "function" || typeof value === "symbol") return undefined;
    if (typeof value === "bigint") return String(value);
    return value;
  })}\n`;
}

export function decode(line) {
  return JSON.parse(line, (key, value) => {
    if (key === "__proto__") return undefined;
    if (value && typeof value === "object" && !Array.isArray(value) && typeof value.$bytes === "string" && Object.keys(value).length === 1) {
      return Buffer.from(value.$bytes, "base64");
    }
    return value;
  });
}

const cut = (text) => String(text).slice(0, MAX_ERROR_TEXT);

export function errorOut(error) {
  const out = { message: cut(error?.message ?? error ?? "failed") };
  for (const field of ERROR_FIELDS) {
    const value = error?.[field];
    if (typeof value === "string") out[field] = cut(value);
    else if (typeof value === "number" && Number.isFinite(value)) out[field] = value;
  }
  if (Array.isArray(error?.problems)) out.problems = error.problems.filter((p) => typeof p === "string").slice(0, 50).map(cut);
  return out;
}

export function errorIn(data) {
  const error = new Error(typeof data?.message === "string" ? data.message : "failed");
  for (const field of ERROR_FIELDS) if (typeof data?.[field] === "string" || typeof data?.[field] === "number") error[field] = data[field];
  if (Array.isArray(data?.problems)) error.problems = data.problems.filter((p) => typeof p === "string");
  return error;
}

const noSuchCall = (name) => Object.assign(new Error(`no such call: ${String(name).slice(0, 100)}`), { code: "no_such_call" });

// The handler table's own names only (never an inherited one such as "constructor").
export function tableDispatch(handlers) {
  return (name, args) => {
    if (typeof name !== "string" || !Object.hasOwn(handlers, name) || typeof handlers[name] !== "function") throw noSuchCall(name);
    return handlers[name](...args);
  };
}

// One side of the channel over a connected socket (or any duplex stream with write and "data").
export class Channel {
  // dispatch(name, args): how a call or note from the other side is answered; by default the handler table's names.
  constructor(socket, { handlers = {}, dispatch = null, maxLineBytes = MAX_LINE_BYTES, onClose = null, log = () => {} } = {}) {
    this.socket = socket;
    this.dispatch = dispatch ?? tableDispatch(handlers);
    this.maxLineBytes = maxLineBytes;
    this.log = log;
    this.onClose = onClose;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.buffered = [];
    this.bufferedBytes = 0;
    socket.on("data", (chunk) => this.take(chunk));
    socket.once("close", () => this.close(new ChannelClosed()));
    socket.on("error", () => { /* the close follows */ });
  }

  take(chunk) {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(10, start);
      if (end === -1) break;
      const part = chunk.subarray(start, end);
      const line = this.buffered.length ? Buffer.concat([...this.buffered, part]).toString("utf8") : part.toString("utf8");
      this.buffered = [];
      this.bufferedBytes = 0;
      start = end + 1;
      if (line) this.receive(line);
      if (this.closed) return;
    }
    if (start < chunk.length) {
      this.bufferedBytes += chunk.length - start;
      if (this.bufferedBytes > this.maxLineBytes) {
        this.log("agent channel: a message over the size limit; closed");
        this.socket.destroy();
        this.close(new ChannelClosed("the agent channel got a message over its size limit"));
        return;
      }
      this.buffered.push(chunk.subarray(start));
    }
  }

  receive(line) {
    let message;
    try { message = decode(line); } catch { this.log("agent channel: a line that is not JSON; dropped"); return; }
    if (!message || typeof message !== "object") return;
    if (message.t === "ok" || message.t === "err") {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.t === "ok") waiter.resolve(message.value);
      else waiter.reject(errorIn(message.error));
      return;
    }
    if (message.t !== "call" && message.t !== "note") return;
    const name = typeof message.name === "string" ? message.name : "";
    const args = Array.isArray(message.args) ? message.args : [];
    if (message.t === "note") {
      try { Promise.resolve(this.dispatch(name, args)).catch((error) => this.log(`agent channel: note ${name.slice(0, 100)}: ${error?.message}`)); }
      catch (error) { this.log(`agent channel: note ${name.slice(0, 100)}: ${error?.message}`); }
      return;
    }
    const id = message.id;
    let result;
    try { result = this.dispatch(name, args); } catch (error) { this.send({ t: "err", id, error: errorOut(error) }); return; }
    Promise.resolve(result).then(
      (value) => this.send({ t: "ok", id, value: value === undefined ? null : value }),
      (error) => this.send({ t: "err", id, error: errorOut(error) }),
    );
  }

  send(message) {
    if (this.closed) return false;
    let text;
    try { text = encode(message); } catch (error) {
      if (message.t !== "ok") throw error;
      text = encode({ t: "err", id: message.id, error: { message: `the answer could not be sent: ${error.message}` } });
    }
    this.socket.write(text);
    return true;
  }

  call(name, ...args) {
    if (this.closed) return Promise.reject(new ChannelClosed());
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.send({ t: "call", id, name, args }); } catch (error) { this.pending.delete(id); reject(error); }
    });
  }

  note(name, ...args) {
    try { return this.send({ t: "note", name, args }); } catch { return false; }
  }

  close(reason = new ChannelClosed()) {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) waiter.reject(reason);
    this.pending.clear();
    try { this.socket.end(); } catch { /* already gone */ }
    this.onClose?.(reason);
  }
}

// The cell server's side: connects to the agent process's socket, tried again while it is still starting.
export async function connectChannel({ socketPath, handlers = {}, waitMs = 30_000, retryMs = 200, onClose = null, log }) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const socket = await new Promise((resolve, reject) => {
        const s = createConnection(socketPath);
        s.once("connect", () => { s.off("error", reject); resolve(s); });
        s.once("error", reject);
      });
      return new Channel(socket, { handlers, onClose, log });
    } catch (error) {
      if (!["ENOENT", "ECONNREFUSED"].includes(error?.code) || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}

// The agent process's side: listens on its socket in a worker thread; the main thread gets call, callSync, note and
// handle. One connection at a time (the cell server's); a new one replaces the old, whose waiting calls fail.
export async function listenChannel({ socketPath, mode = 0o660, syncWaitMs = SYNC_WAIT_MS, onDisconnect = null, handlers = {}, log = (line) => process.stderr.write(`${line}\n`) }) {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  const { port1: syncMain, port2: syncWorker } = new MessageChannel();
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { agentChannel: true, socketPath, mode, shared, syncPort: syncWorker },
    transferList: [syncWorker],
  });
  let dispatch = tableDispatch({ ...handlers });
  const pending = new Map();
  let nextId = 1;
  let connected = false;
  const connectWaiters = [];
  const failAll = (error) => { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); };
  const ready = new Promise((resolve, reject) => {
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`the channel worker stopped (${code})`)));
    worker.on("message", function first(message) {
      if (message?.t === "listening") { worker.off("message", first); resolve(); }
      else if (message?.t === "listen_failed") reject(new Error(message.error));
    });
  });
  worker.on("exit", () => { connected = false; failAll(new ChannelClosed()); });
  worker.on("message", (message) => {
    if (!message || typeof message !== "object") return;
    if (message.t === "connected") { connected = true; connectWaiters.splice(0).forEach((resolve) => resolve()); return; }
    if (message.t === "disconnected") { connected = false; failAll(new ChannelClosed()); onDisconnect?.(); return; }
    if (message.t === "log") { log(message.line); return; }
    if (message.t === "ok" || message.t === "err") {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.t === "ok") waiter.resolve(message.value); else waiter.reject(errorIn(message.error));
      return;
    }
    if (message.t !== "call") return;
    const answer = (t, payload) => {
      try { worker.postMessage({ t, id: message.id, ...payload }); }
      catch (error) { worker.postMessage({ t: "err", id: message.id, error: { message: `the answer could not be sent: ${error.message}` } }); }
    };
    let result;
    try { result = dispatch(message.name, message.args); } catch (error) { answer("err", { error: errorOut(error) }); return; }
    Promise.resolve(result).then((value) => answer("ok", { value: value === undefined ? null : value }), (error) => answer("err", { error: errorOut(error) }));
  });
  await ready;
  return {
    handle(table) { dispatch = tableDispatch({ ...table }); },
    connected: () => connected,
    whenConnected: () => (connected ? Promise.resolve() : new Promise((resolve) => connectWaiters.push(resolve))),
    call(name, ...args) {
      if (!connected) return Promise.reject(new ChannelClosed("the cell server is not connected"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { worker.postMessage({ t: "call", id, name, args }); } catch (error) { pending.delete(id); reject(error); }
      });
    },
    note(name, ...args) { try { worker.postMessage({ t: "note", name, args }); return true; } catch { return false; } },
    // Blocks this thread until the cell server answers (or syncWaitMs passes): for the loop's synchronous stores.
    callSync(name, ...args) {
      if (!connected) throw new ChannelClosed("the cell server is not connected");
      const id = nextId++;
      const deadline = Date.now() + syncWaitMs;
      Atomics.store(shared, 0, 0);
      worker.postMessage({ t: "sync", id, name, args });
      for (;;) {
        // An answer to an earlier call that timed out may come first: it is dropped.
        for (let got = receiveMessageOnPort(syncMain); got; got = receiveMessageOnPort(syncMain)) {
          if (got.message?.id !== id) continue;
          if (got.message.t === "ok") return got.message.value;
          throw errorIn(got.message.error);
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`the cell server did not answer ${name} in time`);
        Atomics.wait(shared, 0, 0, left);
        Atomics.store(shared, 0, 0);
      }
    },
    close: () => worker.terminate(),
  };
}

// The worker thread behind listenChannel: the socket, and the calls each way through the main thread.
function runWorker({ socketPath, mode, shared, syncPort }) {
  let current = null;
  let nextInbound = 1;
  const inbound = new Map();
  const say = (line) => parentPort.postMessage({ t: "log", line });
  const answerSync = (message) => {
    syncPort.postMessage(message);
    Atomics.store(shared, 0, 1);
    Atomics.notify(shared, 0);
  };
  const server = createServer((socket) => {
    if (current) { say("agent channel: a new connection replaces the old one"); current.socket.destroy(); }
    const channel = new Channel(socket, {
      log: say,
      // A call from the cell server is answered by the main thread's handlers.
      dispatch: (name, args) => new Promise((resolve, reject) => {
        const id = nextInbound++;
        inbound.set(id, { resolve, reject });
        parentPort.postMessage({ t: "call", id, name, args });
      }),
      onClose: () => { if (current === channel) { current = null; parentPort.postMessage({ t: "disconnected" }); } },
    });
    current = channel;
    parentPort.postMessage({ t: "connected" });
  });
  parentPort.on("message", (message) => {
    if (message.t === "ok" || message.t === "err") {
      const waiter = inbound.get(message.id);
      if (!waiter) return;
      inbound.delete(message.id);
      if (message.t === "ok") waiter.resolve(message.value); else waiter.reject(errorIn(message.error));
      return;
    }
    if (message.t === "note") { current?.note(message.name, ...message.args); return; }
    if (message.t === "call" || message.t === "sync") {
      const reply = message.t === "sync" ? answerSync : (m) => parentPort.postMessage(m);
      if (!current) { reply({ t: "err", id: message.id, error: { message: "the cell server is not connected", code: "channel_closed" } }); return; }
      current.call(message.name, ...message.args).then(
        (value) => reply({ t: "ok", id: message.id, value }),
        (error) => reply({ t: "err", id: message.id, error: errorOut(error) }),
      );
    }
  });
  try {
    if (existsSync(socketPath) && lstatSync(socketPath).isSocket()) unlinkSync(socketPath);
  } catch { /* listen says what is wrong */ }
  server.once("error", (error) => parentPort.postMessage({ t: "listen_failed", error: error.message }));
  server.listen(socketPath, () => {
    try { chmodSync(socketPath, mode); } catch (error) { parentPort.postMessage({ t: "listen_failed", error: error.message }); return; }
    parentPort.postMessage({ t: "listening" });
  });
}

if (!isMainThread && workerData?.agentChannel === true) runWorker(workerData);
