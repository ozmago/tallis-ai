// Operator-only control in /run/tallis (0700, owned by the cell server), never a customer/agent HTTP route.
// The host checks the caller's durable hold and live slots; this helper never reads or rewrites a run itself.
import { chmodSync, lstatSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { pathToFileURL } from "node:url";

export const RUNTIME_WAITS_SOCKET = "/run/tallis/runtime-waits.sock";
const ID = /^[a-f0-9-]{36}$/;
const REFUSAL = "obsolete waits could not be ended: busy or unavailable";
export const RUNTIME_WAIT_CODES = Object.freeze(["held_slot", "broker_refused", "broker_unavailable", "invalid_record", "hold_mismatch", "timeout", "active_work", "status_unavailable", "retirement_busy", "end_failed", "control_unavailable", "invalid_response"]);
// Only this fixed vocabulary and counts cross the operator boundary; never forward an error's text or record IDs.
export function runtimeWaitsFailure(counts, stopped = 0) {
  const safe = {};
  for (const key of RUNTIME_WAIT_CODES) if (Number.isSafeInteger(counts?.[key]) && counts[key] > 0) safe[key] = counts[key];
  if (!Object.keys(safe).length) safe.status_unavailable = 1;
  stopped = Number.isSafeInteger(stopped) && stopped >= 0 ? stopped : 0;
  return Object.assign(new Error(`${REFUSAL}: stopped=${stopped} ${Object.entries(safe).map(([k,v]) => `${k}=${v}`).join(" ")}`), { counts: safe, stopped, statusCode: 409 });
}

export async function listenRuntimeWaits(host, path = RUNTIME_WAITS_SOCKET) {
  if (typeof host?.endObsoleteWaits !== "function") return null;
  try {
    const stat = lstatSync(path);
    if (!stat.isSocket() || stat.uid !== process.getuid()) throw new Error(REFUSAL);
    // Only ECONNREFUSED proves a crash left a stale socket. A live owner or any other failure refuses startup.
    await new Promise((resolve, reject) => {
      const probe = createConnection(path);
      const deadline = setTimeout(() => probe.destroy(new Error(REFUSAL)), 1000);
      probe.once("close", () => clearTimeout(deadline));
      probe.once("connect", () => { probe.destroy(); reject(new Error(REFUSAL)); });
      probe.once("error", error => error.code === "ECONNREFUSED" ? resolve() : reject(new Error(REFUSAL)));
    });
    const current = lstatSync(path);
    if (current.ino !== stat.ino || current.dev !== stat.dev) throw new Error(REFUSAL);
    rmSync(path);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const server = createServer(socket => {
    let input = "", answered = false;
    const deadline = setTimeout(() => socket.destroy(), 60_000);
    socket.on("error", () => {});
    socket.once("close", () => clearTimeout(deadline));
    socket.on("data", async chunk => {
      if (answered) return;
      input += chunk;
      if (input.length > 80) { answered = true; socket.destroy(); return; }
      if (!input.endsWith("\n")) return;
      answered = true;
      const id = input.slice(0, -1);
      try {
        if (!ID.test(id)) throw runtimeWaitsFailure({ hold_mismatch: 1 });
        const result = await host.endObsoleteWaits(id);
        if (!Number.isSafeInteger(result?.stopped) || result.stopped < 0) throw runtimeWaitsFailure({ invalid_response: 1 });
        socket.end(JSON.stringify({ stopped: result.stopped }) + "\n");
      } catch (error) {
        const safe = runtimeWaitsFailure(error?.counts, error?.stopped);
        socket.end(JSON.stringify({ error: true, counts: safe.counts, stopped: safe.stopped }) + "\n");
      }
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
  chmodSync(path, 0o600);
  return server;
}

export async function requestEndObsoleteWaits(holdId, path = RUNTIME_WAITS_SOCKET) {
  if (!ID.test(holdId ?? "")) throw runtimeWaitsFailure({ hold_mismatch: 1 });
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let text = "";
    const deadline = setTimeout(() => socket.destroy(runtimeWaitsFailure({ timeout: 1 })), 60_000);
    socket.once("connect", () => socket.write(holdId + "\n"));
    socket.on("data", chunk => { text += chunk; if (text.length > 1024) socket.destroy(runtimeWaitsFailure({ invalid_response: 1 })); });
    socket.once("error", error => reject(runtimeWaitsFailure(error?.counts ?? { control_unavailable: 1 }, error?.stopped)));
    socket.once("close", () => clearTimeout(deadline));
    socket.once("end", () => {
      try {
        const result = JSON.parse(text);
        if (result.error) throw runtimeWaitsFailure(result.counts, result.stopped);
        if (!Number.isSafeInteger(result.stopped) || result.stopped < 0) throw runtimeWaitsFailure({ invalid_response: 1 });
        resolve({ stopped: result.stopped });
      } catch (error) { reject(runtimeWaitsFailure(error?.counts ?? { invalid_response: 1 }, error?.stopped)); }
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error(REFUSAL);
    const result = await requestEndObsoleteWaits(process.argv[2]);
    process.stdout.write(`stopped=${result.stopped}\n`);
  } catch (error) {
    const safe = runtimeWaitsFailure(error?.counts, error?.stopped);
    process.stdout.write(`stopped=${safe.stopped}\n` + Object.entries(safe.counts).map(([k,v]) => `${k}=${v}\n`).join(""));
    process.stderr.write(safe.message + "\n"); process.exitCode = 3;
  }
}
