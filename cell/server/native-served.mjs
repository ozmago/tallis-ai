// Recent native completion observations, not usage accounting. Only response names, time, the proxy's own id for the
// call and the reasoning effort the call asked for (v1c: the acceptance harness joins calls to runs by id).
// /run/tallis-keys is tenant-local, setgid to the server's group and closed to other users.
import { closeSync, constants, fchmodSync, fstatSync, ftruncateSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";

const MAX_LOG_BYTES = 1024 * 1024;
const MAX_EVENT_CHARS = 64 * 1024;

export function openServedLog(dir) {
  const fd = openSync(join(dir, "served.jsonl"), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o640);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid()) throw new Error("invalid native metadata file");
    fchmodSync(fd, 0o640);
  } catch (error) { closeSync(fd); throw error; }
  return {
    append(entry) {
      const line = JSON.stringify(entry) + "\n";
      if (fstatSync(fd).size + Buffer.byteLength(line) > MAX_LOG_BYTES) ftruncateSync(fd, 0);
      writeSync(fd, line);
    },
    close() { closeSync(fd); },
  };
}

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EFFORT = /^[a-z]{1,16}$/;
const TURN_ID = /^[A-Za-z0-9_-]{1,80}$/;
// F9 (a): startedAt is when the call went upstream (the observer is made then), at when its answer ended, so a call can be
// placed before or after a Stop. F9 turn: the turn it belongs to (the runner's id, or null outside a turn) and the cost
// the answer's usage reported (USD, or null when it carried none); finish() gives that cost to the per-turn sum.
export function servedObserver(log, secrets, { requestId = null, effort, turnId = null, now = () => new Date() } = {}) {
  const startedAt = now().toISOString();
  const id = typeof requestId === "string" && REQUEST_ID.test(requestId) ? requestId : null;
  const turn = typeof turnId === "string" && TURN_ID.test(turnId) ? turnId : null;
  let cost = null;
  const asked = effort === undefined || effort === null ? null : typeof effort === "string" && EFFORT.test(effort) ? effort : "unknown";
  let model = "unknown", provider = "unknown", pending = "", discarding = false;
  const decoder = new TextDecoder();
  const name = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9 ._:/+-]{0,159}$/.test(value)
    && !secrets.some(secret => secret && value.includes(secret)) ? value : "unknown";
  const observe = value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    if (Object.hasOwn(value, "model")) model = name(value.model);
    if (Object.hasOwn(value, "provider")) provider = name(value.provider);
    const usd = value.usage !== null && typeof value.usage === "object" ? value.usage.cost : undefined;
    if (typeof usd === "number" && Number.isFinite(usd) && usd >= 0 && usd < 1000) cost = usd;
  };
  const json = text => { try { observe(JSON.parse(text)); } catch {} };
  const event = text => {
    if (text.length > MAX_EVENT_CHARS) return;
    const data = text.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (data && data !== "[DONE]") json(data);
  };
  return {
    json(bytes) { json(bytes.toString("utf8")); },
    stream(bytes) {
      pending += decoder.decode(bytes, { stream: true });
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(pending);
        if (!boundary) break;
        if (!discarding) event(pending.slice(0, boundary.index));
        pending = pending.slice(boundary.index + boundary[0].length); discarding = false;
      }
      if (pending.length > MAX_EVENT_CHARS) { pending = pending.slice(-3); discarding = true; }
    },
    finish() {
      pending += decoder.decode();
      if (!discarding && pending) event(pending);
      log.append({ startedAt, at: now().toISOString(), requestId: id, model, provider, effort: asked, turnId: turn, cost });
      return { cost };
    },
  };
}
