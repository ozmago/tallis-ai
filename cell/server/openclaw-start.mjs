// Trusted startup only. The native executor has no Tallis groups or inherited provider credentials.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, chownSync, closeSync, constants, fchmodSync, fchownSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { keyProxyOf, readKeyFile, searchCapability, waitForToken } from "./key-proxy.mjs";
import { accountClosed, deleteState } from "./your-data.mjs";
import { OPENCLAW_GATEWAY_TOKEN_PATH, runtimeOf } from "./runtime.mjs";
import { nativeMaintenanceAllowsStart, recoverColdStart } from "../openclaw/export/startup.mjs";
import { checkNativeChoice } from "../openclaw/native-model.mjs";
import { nativeTimeZone } from "../openclaw/native-time-zone.mjs";

export function nativeDataActive(root = "/data") {
  return !accountClosed(root) && !["invalid", "deleting"].includes(deleteState(root).state)
    && nativeMaintenanceAllowsStart({ paths: { root: `${root}/native-maintenance` }, dataDir: root });
}

export function assertNodeFloor(version = process.versions.node) {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  if (!parts || parts[0] !== 22 || parts[1] < 22 || (parts[1] === 22 && parts[2] < 3)) throw new Error("OpenClaw requires Node 22.22.3 or newer on the Node 22 line");
}
export function nativeEnvironment({ gatewayToken, modelToken, modelBaseUrl, timeZone }) {
  if (![gatewayToken, modelToken].every(value => typeof value === "string" && value.trim().length >= 32)) throw new Error("Native runtime credentials are missing");
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/model\/v1$/.test(modelBaseUrl)) throw new Error("Native model route must be the local key proxy");
  const zone = nativeTimeZone(timeZone);
  return { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/data/openclaw", LANG: "C.UTF-8", TZ: zone,
    TALLIS_OPENCLAW_ROOT: "/data/openclaw", TALLIS_OPENCLAW_GATEWAY_TOKEN: gatewayToken,
    TALLIS_OPENCLAW_MODEL_BASE_URL: modelBaseUrl, TALLIS_OPENCLAW_MODEL_TOKEN: modelToken, TALLIS_NATIVE_TIME_ZONE: zone };
}
// Decision 104: this cell's model and thinking default (config.json nativeModel, nativeThinking) for bootstrap.mjs, which
// writes them into the runtime config; absent stays absent (the shipped model). A value outside the lists stops the start.
export function nativeModelEnvironment(config) {
  const { model, thinking } = checkNativeChoice({ model: config.nativeModel, thinking: config.nativeThinking });
  return { ...(model ? { TALLIS_NATIVE_MODEL: model } : {}), ...(thinking ? { TALLIS_NATIVE_THINKING: thinking } : {}) };
}
// Separate from the model capability and from the helper-owned journal startup check.
export function nativeSearchEnvironment(proxy, modelToken = proxy.token()) {
  const token = searchCapability(modelToken);
  if (typeof token !== "string" || token.trim().length < 32) throw new Error("Native search capability is missing");
  return { TALLIS_OPENCLAW_SEARCH_TOKEN: token };
}
// Called only by trusted root startup, before the proxy starts. VM secret mounts can stay read-only.
export function stageNativeSearch({ sourcePath = "/run/secrets/search_credential", proxyDir = "/run/tallis-keys", stateDir = "/data/key-proxy", uid = 10003, gid = 10003 } = {}) {
  for (const path of [proxyDir,stateDir,sourcePath]) noSymlinks(path);
  mkdirSync(stateDir,{recursive:true,mode:0o700});chownSync(stateDir,uid,gid);chmodSync(stateDir,0o700);
  const target = `${proxyDir}/search_credential`;noSymlinks(target);
  let key;
  try { key = readKeyFile(sourcePath,1); }
  catch (error) { if (error.code !== "ENOENT") throw error;try{unlinkSync(target);}catch(error){if(error.code!=="ENOENT")throw error;}return; }
  if (!/^[!-~]{1,512}$/.test(key)) throw new Error("Native search credential is invalid");
  writeStagedFile(target,uid,gid,0o400,key);
}
// v1c item 7: root writes a credential where a less-trusted uid may have left something (a FIFO hangs a blocking open
// forever, a hard link writes through to another name). Whatever is there goes first; the file is created anew,
// exclusively, never following a link and never blocking. Something put back meanwhile, or a folder, fails loudly.
export function writeStagedFile(path, uid, gid, mode, data) {
  try { unlinkSync(path); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode);
  try { fchownSync(fd, uid, gid); fchmodSync(fd, mode); writeFileSync(fd, data); } finally { closeSync(fd); }
}
// Enforce before the uid drop. Both services and exec children inherit a hard per-uid bound,
// including inside VMs whose pids cgroup is unlimited. Runtime code cannot raise it.
export const nativeCommand = () => ["/usr/bin/prlimit", "--nproc=512:512", "--", "/usr/bin/setpriv", "--reuid=tallis-openclaw", "--regid=tallis-openclaw", "--clear-groups", "--no-new-privs", "--bounding-set=-all", "--pdeathsig=SIGTERM", "/opt/tallis/cell/openclaw/start.sh"];

// Supervisor retains this trusted monitor; only its child runs tools. Credential rotation stops both services;
// the supervisor starts a fresh helper with the new proxy credential. No conversation is replayed here.
export async function superviseNative({ command, env, readProxyToken, initialProxyToken, signal, pollMs = 1000, quiet = false, cleanup = async () => {} }) {
  if (signal.aborted) return 0;
  const [program, ...args] = command;
  const child = spawn(program, args, { env, stdio: quiet ? "ignore" : "inherit" });
  let rotated = false, stopping = false, timer;
  const done = new Promise(resolveDone => { child.once("error", () => resolveDone(1)); child.once("exit", (code) => resolveDone(code ?? 1)); });
  const stop = () => {
    if (stopping) return; stopping = true;
    child.kill("SIGTERM");
    // The helper gets its full five-second detached-child drain, before this outer bound.
    timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  };
  signal.addEventListener("abort", stop, { once: true });
  const poll = setInterval(() => {
    try { if (readProxyToken() === initialProxyToken) return; } catch { /* loss is also a rotation failure */ }
    rotated = true; stop();
  }, pollMs);
  if (signal.aborted) stop();
  try { const code = await done; return rotated ? 1 : signal.aborted ? 0 : code; }
  finally { clearInterval(poll); clearTimeout(timer); signal.removeEventListener("abort", stop); await cleanup(); }
}

// A killed helper cannot forward TERM to its detached children. This dedicated uid owns only native
// work in this cell. Send as that uid with no capabilities, so PID reuse cannot signal another user.
export async function stopNativeUser() {
  if (process.getuid() !== 0) throw new Error("Native cleanup requires the cell monitor");
  const alive = () => readdirSync("/proc").filter(pid => /^\d+$/.test(pid)).filter(pid => {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      return /^Uid:\s+10007\s+10007\s+10007\s+10007$/m.test(status) && !/^State:\s+Z/m.test(status);
    } catch { return false; }
  });
  for (const [signal, waitMs] of [["TERM", 5000], ["KILL", 1000]]) {
    const pids = alive(); if (!pids.length) return;
    const sent = spawnSync("/usr/bin/setpriv", ["--reuid=tallis-openclaw", "--regid=tallis-openclaw", "--clear-groups", "--no-new-privs", "--bounding-set=-all", "/bin/kill", `-${signal}`, "--", ...pids],
      { env: { PATH: "/usr/bin:/bin" }, stdio: "ignore", timeout: 1000 });
    if (sent.error) throw new Error("Native cleanup could not run");
    const deadline = Date.now() + waitMs;
    while (alive().length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    if (!alive().length) return;
  }
  throw new Error("Native processes did not stop");
}

function noSymlinks(path) {
  for (let part = resolve(path); ; part = dirname(part)) {
    try { if (lstatSync(part).isSymbolicLink()) throw new Error("Native state path must not contain a symlink"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (dirname(part) === part) return;
  }
}
export function stageNativeRuntime() {
  if (process.getuid() !== 0) throw new Error("Only cell startup may stage native credentials");
  // Numeric identities are fixed in the image. No other cell user receives the runtime group.
  for (const [path, uid, gid, mode] of [["/data/openclaw", 10007, 10007, 0o700], ["/run/tallis-openclaw", 10007, 10007, 0o700], [dirname(OPENCLAW_GATEWAY_TOKEN_PATH), 0, 10001, 0o750]]) {
    noSymlinks(path); mkdirSync(path, { recursive: true, mode }); chownSync(path, uid, gid); chmodSync(path, mode);
  }
  stageNativeSearch();
  const token = randomBytes(48).toString("base64url");
  for (const [path, uid, gid, mode] of [[OPENCLAW_GATEWAY_TOKEN_PATH, 10001, 10001, 0o400], ["/run/tallis-openclaw/gateway.token", 10007, 10007, 0o600]])
    writeStagedFile(path, uid, gid, mode, token);
}
async function main() {
  assertNodeFloor();
  const config = JSON.parse(readFileSync(process.env.TALLIS_CONFIG_PATH ?? "/run/tallis/config.json", "utf8"));
  if (runtimeOf(config) !== "openclaw") return 0;
  if (process.argv[2] === "stage") {
    await recoverColdStart();
    if (nativeDataActive()) stageNativeRuntime();
    return 0;
  }
  if (!nativeDataActive()) return 0;
  if (process.getuid() !== 0) throw new Error("Native credential monitor must start as root");
  const proxy = keyProxyOf();
  if (!proxy) throw new Error("Native runtime needs the cell key proxy");
  await waitForToken(proxy);
  if (!nativeDataActive()) return 0;
  const modelToken = proxy.token();
  const env = { ...nativeEnvironment({ gatewayToken: readKeyFile(OPENCLAW_GATEWAY_TOKEN_PATH), modelToken, modelBaseUrl: `${proxy.model}/v1`, timeZone: config.timeZone }), ...nativeSearchEnvironment(proxy, modelToken),
    ...nativeModelEnvironment(config) };
  const stop = new AbortController(), abort = () => stop.abort();
  process.once("SIGTERM", abort); process.once("SIGINT", abort);
  try { return await superviseNative({ command: nativeCommand(), env, readProxyToken: () => nativeDataActive() ? proxy.token() : null, initialProxyToken: modelToken, signal: stop.signal, cleanup: stopNativeUser }); }
  finally { process.off("SIGTERM", abort); process.off("SIGINT", abort); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => { process.exitCode = code; }).catch(() => { console.error("Native runtime could not start. Check its configuration and private credentials."); process.exitCode = 1; });
}
