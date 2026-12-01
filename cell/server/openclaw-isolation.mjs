// In-image proof, run as root on disposable fixtures. Never reads a secret's bytes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function nativeProcessBound(cgroupLimit, processLimits) {
  if (/^[1-9]\d*$/.test(cgroupLimit) && Number.isSafeInteger(Number(cgroupLimit))) return Number(cgroupLimit);
  assert.ok(processLimits.length > 0, "native process limits missing");
  const bounds = processLimits.map(text => {
    const row = /^Max processes[ \t]+(\d+)[ \t]+(\d+)[ \t]+processes[ \t]*$/m.exec(text);
    assert.ok(row && Number(row[1]) > 0 && Number(row[1]) <= Number(row[2]) && Number(row[2]) <= 512,
      "native uid needs an inherited hard process bound at most512 when pids.max is unlimited");
    return Number(row[2]);
  });
  return Math.max(...bounds);
}

export function checkNativeIsolation({ running = false } = {}) {
  assert.equal(process.getuid(), 0, "isolation proof must run inside the cell as root");
  const user = "tallis-openclaw";
  const groups = execFileSync("id", ["-nG", user], { encoding: "utf8" }).trim();
  assert.equal(groups, user, "native exec must have no Tallis or Chromium groups");
  const unreadable = (as, path) => {
    execFileSync("setpriv", [`--reuid=${as}`, `--regid=${as}`, "--init-groups", "sh", "-c", 'test ! -r "$1"', "sh", path], { stdio: "pipe" });
  };
  const privatePaths = ["/etc/tallis", "/run/tallis", "/data/conversations", "/data/runs", "/data/profile", "/data/broker", "/data/model-key",
    "/run/secrets/search_credential", "/run/tallis-keys/search_credential", "/data/key-proxy",
    "/run/secrets/model_credential", "/run/secrets/risk_credential", "/run/secrets/customer_session_key", "/run/tallis-keys/token",
    "/run/tallis-openclaw-server/gateway.token", "/dev/shm/tallis-signature-server/key.pem", "/dev/shm/tallis-signature-agent/key.pem"];
  for (const path of privatePaths) unreadable(user, path);
  if (!running) return { files: "passed", runtime: "not checked" };
  for (const path of ["/run/tallis-openclaw/gateway.token", "/data/openclaw/gbrain.token"]) {
    const stat = statSync(path);
    assert.equal(stat.uid, 10007); assert.equal(stat.mode & 0o777, 0o600);
    unreadable("tallis", path); unreadable("chromium", path);
  }
  const ours = readFileSync("/proc/self/cgroup", "utf8");
  const runtimePids = readdirSync("/proc").filter(name => /^\d+$/.test(name)).filter(pid => {
    try { return /^Uid:\s+10007\s+10007\s+10007\s+10007$/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; }
  });
  assert.ok(runtimePids.length >= 2, "both native services must be present");
  for (const pid of runtimePids) assert.equal(readFileSync(`/proc/${pid}/cgroup`, "utf8"), ours, "native child escaped cell cgroup");
  const limits = Object.fromEntries(["memory.max", "memory.swap.max", "pids.max", "cpu.max"].map(name => [name, readFileSync(`/sys/fs/cgroup/${name}`, "utf8").trim()]));
  assert.ok(/^\d+$/.test(limits["memory.max"]) && Number(limits["memory.max"]) > 0, "memory.max needs a finite cell limit (VM-only bounds need separate host proof)");
  limits.nativeProcessBound = nativeProcessBound(limits["pids.max"], runtimePids.map(pid => readFileSync(`/proc/${pid}/limits`, "utf8")));
  assert.ok(/^\d+$/.test(limits["memory.swap.max"]), "swap needs a finite cell limit");
  assert.match(limits["cpu.max"], /^\d+ \d+$/, "CPU needs a finite cell limit");
  return { files: "passed", runtime: "passed", processes: runtimePids.length, limits };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(checkNativeIsolation({ running: process.argv.includes("--running") }))); }
  catch { console.error("Native isolation was not proven; inspect the disposable cell's file ownership and resource limits."); process.exitCode = 1; }
}
