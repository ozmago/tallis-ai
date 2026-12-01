// One-time login codes [cell round 5]. An operator mints a code for the cell's tenant; the customer
// types it once at POST /login and gets a customer session. Only the code's SHA-256 is stored, one
// file per code in /data/login (mode 700, the tallis user). Minting creates the file exclusively; a
// login burns it by an atomic rename before it reads it, so a code logs in once even when two logins
// race, or a mint in another process (podman exec) runs at the same time.
//
// Mint (on the laptop, the cell running):   cell/login-code.sh <tenant> [customer-id]
// which runs, inside the cell, as tallis:   node /opt/tallis/cell/server/login-codes.mjs mint
//
// Beta safety: a cell with a verify key (config.json customerSessionVerifyKey) cannot sign sessions. The operator
// tool (session-keys.mjs mint, on the operator's machine with the signing key) signs the session when it mints the
// code and seals it under a key derived from the code; the cell stores that record (login-codes.mjs store, the
// record on stdin) and POST /login opens it with the code. Such a cell refuses the in-cell mint.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const CODE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
// Crockford base32: no I, L, O or U, so a code read aloud or retyped is not misread.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12; // 60 bits
const CUSTOMER_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

// Upper case, separators dropped, the look-alikes read as the digits they resemble.
export function normalizeCode(input) {
  if (typeof input !== "string" || input.length > 64) return null;
  const code = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (code.length !== CODE_LENGTH) return null;
  for (const character of code) if (!ALPHABET.includes(character)) return null;
  return code;
}

function hashOf(code) {
  return createHash("sha256").update(`tallis-login-code:${code}`).digest("hex");
}

// A fresh code, its hash (the record's file name) and the form shown to the customer.
export function newCode() {
  let code = "";
  for (const byte of randomBytes(CODE_LENGTH)) code += ALPHABET[byte & 31];
  return { code, hash: hashOf(code), shown: `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}` };
}

// The session sealed under the code (AES-256-GCM, the key from the code; the record's tenant, customer and expiry
// bound as associated data): only the code opens it. [beta safety]
const sealKey = (code) => createHash("sha256").update(`tallis-login-seal:${code}`).digest();
const sealAad = (record) => Buffer.from(`${record.tenantId}|${record.customerId}|${record.expiresAt}`);

export function sealSession(code, record, token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(code), iv);
  cipher.setAAD(sealAad(record));
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64url"), data: data.toString("base64url"), tag: cipher.getAuthTag().toString("base64url") };
}

function openSession(code, record) {
  const sealed = record?.sealed;
  if (!sealed || typeof sealed.iv !== "string" || typeof sealed.data !== "string" || typeof sealed.tag !== "string") return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", sealKey(code), Buffer.from(sealed.iv, "base64url"));
    decipher.setAAD(sealAad(record));
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(sealed.data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export class LoginCodes {
  constructor({ dir, tenantId, now = () => Date.now() }) {
    if (!dir || !tenantId) throw new Error("LoginCodes needs a folder and a tenant");
    this.dir = dir;
    this.tenantId = tenantId;
    this.now = now;
  }

  mint({ customerId = this.tenantId } = {}) {
    if (!CUSTOMER_ID.test(customerId)) throw new Error("customer id must be 1-63 lowercase letters, numbers, or hyphens");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.prune();
    const { hash, shown } = newCode();
    const expiresAt = new Date(this.now() + CODE_TTL_MS).toISOString();
    this.write(hash, { tenantId: this.tenantId, customerId, expiresAt });
    return { code: shown, customerId, expiresAt };
  }

  // A record the operator tool minted (session-keys.mjs mint): its hash names the file; the session inside is
  // sealed under the code. Only this tenant's, not expired, never over an existing code. [beta safety]
  store({ hash, record } = {}) {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) throw new Error("the record's name is not a code hash");
    if (record?.tenantId !== this.tenantId) throw new Error("the record is for another tenant");
    if (typeof record.customerId !== "string" || !CUSTOMER_ID.test(record.customerId)) throw new Error("the record's customer id is not valid");
    if (!(Date.parse(record.expiresAt) > this.now())) throw new Error("the record has expired");
    const sealed = record.sealed;
    if (!sealed || typeof sealed.iv !== "string" || typeof sealed.data !== "string" || typeof sealed.tag !== "string") {
      throw new Error("the record holds no sealed session");
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.prune();
    this.write(hash, { tenantId: record.tenantId, customerId: record.customerId, expiresAt: record.expiresAt, sealed: { iv: sealed.iv, data: sealed.data, tag: sealed.tag } });
    return { customerId: record.customerId, expiresAt: record.expiresAt };
  }

  // Written in full under a private name, then linked into place: a .code file is never seen half-written (review
  // f1), and never replaces another (the link fails).
  write(hash, record) {
    const temporary = join(this.dir, `${hash}.tmp-${randomBytes(8).toString("hex")}`);
    writeFileSync(temporary, `${JSON.stringify(record)}\n`, { flag: "wx", mode: 0o600 });
    try {
      linkSync(temporary, join(this.dir, `${hash}.code`));
    } finally {
      unlinkSync(temporary);
    }
  }

  // The customer the code was minted for, or null. The code is burnt whether or not it has expired. A record the
  // operator tool minted also gives its session (opened with the code); one that does not open is refused.
  redeem(input) {
    const code = normalizeCode(input);
    if (code === null) return null;
    const hash = hashOf(code);
    const live = join(this.dir, `${hash}.code`);
    const burnt = join(this.dir, `${hash}.burnt`);
    try {
      renameSync(live, burnt);
    } catch {
      return null;
    }
    let record;
    try {
      record = JSON.parse(readFileSync(burnt, "utf8"));
    } catch {
      record = null;
    } finally {
      try { unlinkSync(burnt); } catch { /* already gone */ }
    }
    if (record?.tenantId !== this.tenantId
      || typeof record.customerId !== "string" || !CUSTOMER_ID.test(record.customerId)
      || !(Date.parse(record.expiresAt) > this.now())) return null;
    if (record.sealed === undefined) return { customerId: record.customerId };
    const session = openSession(code, record);
    return session === null ? null : { customerId: record.customerId, session };
  }

  // Expired codes are deleted when a new one is minted. Only a record read in full and expired is
  // deleted; anything else is left alone (review f1).
  prune() {
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(".code")) continue;
      let expired = false;
      try {
        const record = JSON.parse(readFileSync(join(this.dir, name), "utf8"));
        expired = Date.parse(record.expiresAt) <= this.now();
      } catch { /* unreadable: not ours to judge */ }
      if (!expired) continue;
      try { unlinkSync(join(this.dir, name)); } catch { /* raced with a login */ }
    }
  }
}

// Wrong codes slow logins from the client that sent them (review f2: one bucket for the whole cell
// let anyone keep the customer from logging in). The first few are free, then each further wrong
// code doubles that client's wait, up to 15 minutes; while it waits, its login is refused without
// looking at the code. A client's count starts again an hour after its last wrong code. Clients
// spreading guesses over many addresses still face 60-bit codes that expire in 7 days.
export class LoginLimiter {
  constructor({ now = () => Date.now(), freeFailures = 5, baseMs = 2_000, maxMs = 15 * 60_000, resetMs = 60 * 60_000, maxClients = 10_000 } = {}) {
    Object.assign(this, { now, freeFailures, baseMs, maxMs, resetMs, maxClients });
    this.clients = new Map();
  }

  entry(client) {
    const now = this.now();
    let entry = this.clients.get(client);
    if (entry && now - entry.lastFailureAt >= this.resetMs && now >= entry.lockedUntil) {
      this.clients.delete(client);
      entry = undefined;
    }
    return entry;
  }

  check(client = "") {
    const now = this.now();
    const entry = this.entry(client);
    if (entry && now < entry.lockedUntil) return { ok: false, retryAfterSeconds: Math.ceil((entry.lockedUntil - now) / 1000) };
    return { ok: true };
  }

  fail(client = "") {
    const now = this.now();
    const entry = this.entry(client) ?? { failures: 0, lastFailureAt: 0, lockedUntil: 0 };
    entry.failures += 1;
    entry.lastFailureAt = now;
    const over = entry.failures - this.freeFailures;
    if (over > 0) entry.lockedUntil = now + Math.min(this.baseMs * 2 ** (over - 1), this.maxMs);
    // Most recent last; the oldest entry goes when the map is full.
    this.clients.delete(client);
    this.clients.set(client, entry);
    if (this.clients.size > this.maxClients) this.clients.delete(this.clients.keys().next().value);
  }

  succeed(client = "") {
    this.clients.delete(client);
  }
}

// The client a login comes from (beta safety: never a header a client can set). A direct client is its socket's
// address, whatever it sends. Only a trusted proxy's connection (loopback by default: Tailscale Funnel's tailscaled;
// a host's reverse proxy on another address only when config.json trustedProxies names it, review CELL-01) is read
// further: the rightmost X-Forwarded-For entry, the one that proxy added. A proxy that sent no valid one is keyed on
// its own address (review CELL-02: never its port, which a client could renew by reconnecting).
const DEFAULT_TRUSTED_PROXIES = ["127.0.0.0/8", "::1/128"];

const plainAddress = (address) => (typeof address === "string" ? address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "") : "");

export function trustedProxies(cidrs = DEFAULT_TRUSTED_PROXIES) {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address, bits] = String(cidr).split("/");
    const family = isIP(address);
    if (!family || !/^\d{1,3}$/.test(bits ?? "")) throw new Error(`trusted proxy ${cidr} is not a CIDR range`);
    list.addSubnet(address, Number(bits), family === 6 ? "ipv6" : "ipv4");
  }
  return (address) => {
    const family = isIP(address);
    return family !== 0 && list.check(address, family === 6 ? "ipv6" : "ipv4");
  };
}

const defaultTrusted = trustedProxies();

export function loginClient(request, { trusted = defaultTrusted } = {}) {
  const peer = plainAddress(request.socket?.remoteAddress);
  if (!trusted(peer)) return peer;
  const forwarded = request.headers["x-forwarded-for"];
  const last = plainAddress(typeof forwarded === "string" ? forwarded.split(",").at(-1).trim() : "");
  return isIP(last) ? last : peer;
}

function cellVerifyKeyConfigured() {
  try {
    const config = JSON.parse(readFileSync(process.env.TALLIS_CONFIG_PATH ?? "/run/tallis/config.json", "utf8"));
    return typeof config?.customerSessionVerifyKey === "string" && config.customerSessionVerifyKey.length > 0;
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    if (command !== "mint" && command !== "store") throw new Error("usage: login-codes.mjs mint [--customer <id>] | store < record.json");
    const tenantId = process.env.TALLIS_TENANT_ID ?? "";
    if (!CUSTOMER_ID.test(tenantId)) throw new Error("TALLIS_TENANT_ID is missing or invalid");
    const codes = new LoginCodes({ dir: process.env.TALLIS_LOGIN_DIR ?? "/data/login", tenantId });
    if (command === "store") {
      const stored = codes.store(JSON.parse(readFileSync(0, "utf8")));
      process.stdout.write(`stored a login code for ${stored.customerId} (tenant ${tenantId}), valid once until ${stored.expiresAt}\n`);
    } else {
      // A cell that verifies operator-signed sessions cannot sign one: its codes come from the operator tool.
      if (cellVerifyKeyConfigured()) throw new Error("this cell takes only operator-signed codes: mint with session-keys.mjs mint on the operator machine, then store it here");
      const at = rest.indexOf("--customer");
      const customerId = at === -1 ? undefined : rest[at + 1];
      const minted = codes.mint(customerId === undefined ? {} : { customerId });
      process.stdout.write(`login code for ${minted.customerId} (tenant ${tenantId}), valid once until ${minted.expiresAt}:\n${minted.code}\n`);
    }
  } catch (error) {
    process.stderr.write(`login code: ${error.message}\n`);
    process.exit(64);
  }
}
