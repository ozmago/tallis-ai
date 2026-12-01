// The sessions this cell has let in (sign-in slice 1, docs/research/2026-09-29-customer-sign-in.md). One file per
// session in the tenant's data (/data/login/sessions, mode 700), named by the SHA-256 of its sid. A customer route
// accepts a session only if it is registered here, so the cell knows every device and can end them itself: the device
// list and "log out others" live in the cell, never in the sign-in control plane.
//
// A session is registered when it comes in: POST /login (the operator's code) and POST /login/handoff (the control
// plane). Registering creates the file exclusively, so one handoff lets a session in once. Sessions issued before this
// cell first ran with a registry (the cutoff, written once) register on their first use, so testers who were signed
// in before stay signed in.
//
//   node session-registry.mjs revoke-all      (in the cell, as tallis: cell/sessions.sh revoke-all <tenant>)
import { createHash, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { SessionRevocations } from "./auth.mjs";

const SID = /^[A-Za-z0-9_-]{16,64}$/;

export class SessionRegistry {
  constructor({ dir, now = () => Date.now() }) {
    if (!dir) throw new Error("SessionRegistry needs a folder");
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.cutoffSeconds = this.readOrWriteCutoff();
  }

  // The first start with a registry, in seconds. Written once, exclusively; a later start reads it.
  readOrWriteCutoff() {
    const file = join(this.dir, "cutoff.json");
    try {
      const fd = openSync(file, "wx", 0o600);
      try {
        writeSync(fd, `${JSON.stringify({ at: Math.floor(this.now() / 1000) })}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    const at = JSON.parse(readFileSync(file, "utf8"))?.at;
    if (!Number.isInteger(at)) throw new Error("the session registry's cutoff is not readable");
    return at;
  }

  // Sessions issued at or before this second are refused (revoke-all), registered or not: a pre-cutoff session that
  // never came back is covered too. 0 when revoke-all never ran.
  revokedBefore() {
    try {
      const at = JSON.parse(readFileSync(join(this.dir, "revoked-before.json"), "utf8"))?.at;
      return Number.isInteger(at) ? at : Number.MAX_SAFE_INTEGER;
    } catch (error) {
      return error?.code === "ENOENT" ? 0 : Number.MAX_SAFE_INTEGER;
    }
  }

  revokeBefore(seconds) {
    const file = join(this.dir, "revoked-before.json");
    const temporary = `${file}.tmp-${randomBytes(8).toString("hex")}`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ at: seconds })}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
    const dirFd = openSync(this.dir, "r");
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  }

  fileOf(sid) {
    return join(this.dir, `${createHash("sha256").update(`tallis-session:${sid}`).digest("hex")}.json`);
  }

  // True when the session was new and is now registered; false when it was registered before (a replay).
  register({ sid, customerId, iat, exp, device = "Unknown device", amr = null, issuer, legacy = false }) {
    if (typeof sid !== "string" || !SID.test(sid)) throw new Error("a registered session needs a valid sid");
    if (typeof customerId !== "string" || customerId.length === 0) throw new Error("a registered session needs a customer");
    if (!Number.isInteger(exp)) throw new Error("a registered session needs its expiry");
    this.prune();
    const entry = {
      sid, customerId, exp,
      iat: Number.isInteger(iat) ? iat : null,
      createdAt: new Date(this.now()).toISOString(),
      device: String(device).slice(0, 80),
      amr: Array.isArray(amr) ? amr : null,
      issuer: String(issuer ?? "cell"),
      ...(legacy ? { legacy: true } : {}),
    };
    const file = this.fileOf(sid);
    const temporary = `${file}.tmp-${randomBytes(8).toString("hex")}`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(entry)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, file);
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      throw error;
    } finally {
      unlinkSync(temporary);
    }
    const dirFd = openSync(this.dir, "r");
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    return true;
  }

  get(sid) {
    if (typeof sid !== "string" || !SID.test(sid)) return null;
    try {
      const entry = JSON.parse(readFileSync(this.fileOf(sid), "utf8"));
      return entry?.sid === sid ? entry : null;
    } catch {
      return null;
    }
  }

  // Every session not yet expired, oldest first; only one customer's when a customer id is given.
  list(customerId) {
    const nowSeconds = Math.floor(this.now() / 1000);
    const entries = [];
    for (const name of readdirSync(this.dir)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      try {
        const entry = JSON.parse(readFileSync(join(this.dir, name), "utf8"));
        if (entry.exp <= nowSeconds) continue;
        if (customerId !== undefined && entry.customerId !== customerId) continue;
        entries.push(entry);
      } catch { /* unreadable: not listed */ }
    }
    return entries.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  // Entries whose session has expired are deleted: the session is refused by its expiry anyway.
  prune() {
    const nowSeconds = Math.floor(this.now() / 1000);
    for (const name of readdirSync(this.dir)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      try {
        const entry = JSON.parse(readFileSync(join(this.dir, name), "utf8"));
        if (Number.isInteger(entry.exp) && entry.exp < nowSeconds) unlinkSync(join(this.dir, name));
      } catch { /* unreadable: kept */ }
    }
  }
}

// A coarse device label from a User-Agent: the browser and the system, never the version or anything finer.
export function deviceLabel(userAgent) {
  const agent = typeof userAgent === "string" ? userAgent : "";
  const browser = /Edg\//.test(agent) ? "Edge"
    : /Firefox\//.test(agent) ? "Firefox"
    : /(Chrome|CriOS)\//.test(agent) ? "Chrome"
    : /Safari\//.test(agent) ? "Safari"
    : "Browser";
  const system = /Android/.test(agent) ? "Android"
    : /iPhone/.test(agent) ? "iPhone"
    : /iPad/.test(agent) ? "iPad"
    : /Windows/.test(agent) ? "Windows"
    : /Mac OS X|Macintosh/.test(agent) ? "Mac"
    : /Linux/.test(agent) ? "Linux"
    : "unknown system";
  return `${browser} on ${system}`;
}

// Ends every session of this cell (the operator, after an account recovery). A running cell server notices within its
// sweep interval and ends the open event streams and live screen of each.
// The watermark sits 30 s ahead (review AUTH-007): the handoff accepts a control plane's clock up to 30 s fast, so a
// session signed just before the revoke-all by such a clock is covered too. A new sign-in works after those 30 s.
export const CLOCK_SKEW_SECONDS = 30;

export function revokeAll({ registry, revocations, now = () => Date.now() }) {
  registry.revokeBefore(Math.floor(now() / 1000) + CLOCK_SKEW_SECONDS);
  let count = 0;
  for (const entry of registry.list()) {
    if (revocations.isRevoked(entry.sid)) continue;
    revocations.revoke(entry.sid, entry.exp);
    count += 1;
  }
  return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command] = process.argv.slice(2);
    if (command !== "revoke-all") throw new Error("usage: session-registry.mjs revoke-all");
    const loginDir = process.env.TALLIS_LOGIN_DIR ?? "/data/login";
    const count = revokeAll({
      registry: new SessionRegistry({ dir: join(loginDir, "sessions") }),
      revocations: new SessionRevocations({ dir: join(loginDir, "revoked") }),
    });
    process.stdout.write(`revoked ${count} session(s)\n`);
  } catch (error) {
    process.stderr.write(`sessions: ${error.message}\n`);
    process.exit(64);
  }
}
