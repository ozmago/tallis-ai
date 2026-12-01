import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, sign as signBytes, timingSafeEqual, verify as verifyBytes } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

function constantTimeEqual(left, right) {
  const leftDigest = createHmac("sha256", "tallis-constant-time-compare").update(left).digest();
  const rightDigest = createHmac("sha256", "tallis-constant-time-compare").update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function isAgentCredential(token, agentCredential) {
  return typeof token === "string"
    && typeof agentCredential === "string"
    && constantTimeEqual(token, agentCredential);
}

// Beta safety: customer sessions signed with Ed25519. The operator tool holds the signing key; the cell holds only
// the verify key ("ed25519:<base64url of the 32-byte public key>", config.json customerSessionVerifyKey). A token is
// "v2.<payload>.<signature>", the signature over "v2.<payload>". With a verify key set, only such tokens pass (no
// HMAC token, whatever key it was signed with); without one, the HMAC session of cell round 5 (until the run scripts
// set a verify key). `revoked(sessionId)`: true for a session logged out on this cell.
const V2 = "v2";
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

export function parseVerifyKey(text) {
  if (typeof text !== "string") return null;
  const match = text.trim().match(/^ed25519:([A-Za-z0-9_-]{43})$/);
  if (!match) return null;
  const raw = Buffer.from(match[1], "base64url");
  if (raw.length !== 32 || raw.toString("base64url") !== match[1]) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

export function verifyKeyText(privateKey) {
  const der = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return `ed25519:${der.subarray(SPKI_ED25519.length).toString("base64url")}`;
}

export function readSigningKey(pem) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("the session signing key must be an Ed25519 private key");
  return key;
}

// A verify key's id (sign-in slice 1): "k-" and the first 16 base64url characters of the SHA-256 of the raw 32-byte
// public key. A session signed by the sign-in control plane names its key by this id (claims.kid); the cell computes
// the same id from the verify keys in its config, so no id is ever configured by hand.
export function keyIdOf(key) {
  const publicKey = key.type === "private" ? createPublicKey(key) : key;
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(SPKI_ED25519.length);
  return `k-${createHash("sha256").update(raw).digest("base64url").slice(0, 16)}`;
}

// lane agent-drivable: a test login for UI agents (Playwright MCP, agent-browser). Its own audience, so a cell that
// does not know it refuses the token outright; only the operator's key signs one (never the sign-in control plane's,
// never the cell's HMAC), and it lasts at most AGENT_TEST_MAX_SECONDS. Its scope is "agent-test": the cell lets it read
// and chat, never answer a card or change anything else (agentTestMay in server.mjs).
export const AGENT_TEST_AUD = "tallis-agent-test";
export const AGENT_TEST_MAX_SECONDS = 2 * 60 * 60;

// The operator tool's session and the sign-in control plane's (never the cell's): the same claims as round 5, signed
// with Ed25519. The control plane adds kid (its key's id) and amr (how the customer signed in).
export function signCustomerSessionV2({ privateKey, tenantId, customerId, ttlSeconds, now = () => Date.now(), sid = randomBytes(16).toString("base64url"), kid, amr, aud = "tallis-customer" }) {
  if (aud === AGENT_TEST_AUD && (kid !== undefined || ttlSeconds > AGENT_TEST_MAX_SECONDS)) throw new Error("a test login is the operator's and lasts at most two hours");
  const issuedAt = Math.floor(now() / 1000);
  const claims = { aud, tenantId, customerId, iat: issuedAt, exp: issuedAt + ttlSeconds, sid };
  if (kid !== undefined) claims.kid = kid;
  if (amr !== undefined) claims.amr = amr;
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = signBytes(null, Buffer.from(`${V2}.${payload}`), privateKey).toString("base64url");
  return { token: `${V2}.${payload}.${signature}`, expiresAt: new Date(claims.exp * 1000).toISOString(), sid };
}

function readClaims(payloadPart, { tenantId, now, agentTest = false }) {
  let claims;
  try {
    const decoded = Buffer.from(payloadPart, "base64url");
    if (decoded.toString("base64url") !== payloadPart) return null;
    claims = JSON.parse(decoded.toString("utf8"));
  } catch {
    return null;
  }
  if (!(claims?.aud === "tallis-customer" || (agentTest && claims?.aud === AGENT_TEST_AUD))
    || claims.tenantId !== tenantId
    || typeof claims.customerId !== "string"
    || claims.customerId.length === 0
    || !Number.isInteger(claims.exp)
    || claims.exp <= Math.floor(now() / 1000)) return null;
  return claims;
}

// The sign-in control plane's verify keys by id (config.json signIn.verifyKeys). Refuses a list that is empty, longer
// than two, or holds a key that does not parse.
export function signInKeyMap(texts) {
  if (!Array.isArray(texts) || texts.length < 1 || texts.length > 2) throw new Error("signIn.verifyKeys must hold one or two keys");
  const keys = new Map();
  for (const text of texts) {
    const key = parseVerifyKey(text);
    if (key === null) throw new Error("signIn.verifyKeys holds a key that is not an ed25519 verify key");
    keys.set(keyIdOf(key), key);
  }
  return keys;
}

const AMR = new Set(["operator_code", "email_code", "passkey"]);

// The key is picked by the payload's kid before the signature is checked: a kid only chooses among keys this cell
// already trusts. With a kid, only a sign-in key with that id; without one, only the operator's key.
function verifyV2(token, { verifyKey, signInKeys, tenantId, now }) {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== V2 || parts.some((part) => part.length === 0)) return null;
  const [, payloadPart, signaturePart] = parts;
  const signature = Buffer.from(signaturePart, "base64url");
  if (signature.length !== 64 || signature.toString("base64url") !== signaturePart) return null;
  let kid;
  try { kid = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"))?.kid; } catch { return null; }
  if (kid !== undefined && typeof kid !== "string") return null;
  const key = kid === undefined ? verifyKey : signInKeys?.get(kid);
  if (!key) return null;
  let ok = false;
  try { ok = verifyBytes(null, Buffer.from(`${V2}.${payloadPart}`), key, signature); } catch { ok = false; }
  if (!ok) return null;
  // A test login only from the operator's key, and never longer than its cap.
  const claims = readClaims(payloadPart, { tenantId, now, agentTest: kid === undefined });
  if (claims?.aud === AGENT_TEST_AUD && !(Number.isInteger(claims.iat) && claims.exp - claims.iat <= AGENT_TEST_MAX_SECONDS)) return null;
  // An operator-signed session always names its login (sid): Log out revokes by it.
  if (claims === null || typeof claims.sid !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(claims.sid)) return null;
  if (!Number.isInteger(claims.iat)) return null;
  if (claims.amr !== undefined && (!Array.isArray(claims.amr) || claims.amr.length === 0 || !claims.amr.every((method) => AMR.has(method)))) return null;
  claims.issuer = kid === undefined ? "operator" : "sign-in";
  return claims;
}

// signInKeys: the sign-in control plane's verify keys by id (signInKeyMap), or null. signInOnly: accept only a session
// the control plane signed (POST /login/handoff).
export function verifyCustomerSession(token, {
  key,
  verifyKey = null,
  signInKeys = null,
  signInOnly = false,
  tenantId,
  now = () => Date.now(),
  revoked = () => false,
}) {
  if (typeof token !== "string") return null;
  let claims;
  if (signInOnly) claims = signInKeys ? verifyV2(token, { verifyKey: null, signInKeys, tenantId, now }) : null;
  else if (token.startsWith(`${V2}.`) && (verifyKey || signInKeys)) claims = verifyV2(token, { verifyKey, signInKeys, tenantId, now });
  else claims = verifyKey ? null : verifyHmac(token, { key, tenantId, now });
  if (!claims) return null;
  const sessionId = typeof claims.sid === "string" && claims.sid.length > 0 ? claims.sid : null;
  if (revoked(sessionId ?? revocationIdOf(token))) return null;
  return {
    tenantId: claims.tenantId,
    customerId: claims.customerId,
    // The login this session came from (POST /login); the live screen is bound to it (review f4).
    sessionId,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
    exp: claims.exp,
    iat: Number.isInteger(claims.iat) ? claims.iat : null,
    amr: Array.isArray(claims.amr) ? claims.amr : null,
    issuer: claims.issuer ?? "cell",
    // agent-drivable: "agent-test" for a test login (reads and chats only), else "full".
    scope: claims.aud === AGENT_TEST_AUD ? "agent-test" : "full",
  };
}

// What Log out revokes: the session's login id, or (an old token without one) the token's hash.
export function revocationIdOf(token) {
  return `t-${createHash("sha256").update(String(token)).digest("base64url")}`;
}

function verifyHmac(token, { key, tenantId, now }) {
  if (typeof key !== "string" || key.length === 0) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || parts.some((part) => part.length === 0)) return null;
  const [payloadPart, signaturePart] = parts;

  let suppliedSignature;
  try {
    suppliedSignature = Buffer.from(signaturePart, "base64url");
  } catch {
    return null;
  }
  if (suppliedSignature.toString("base64url") !== signaturePart) return null;
  const expectedSignature = createHmac("sha256", key).update(payloadPart).digest();
  if (suppliedSignature.length !== expectedSignature.length
    || !timingSafeEqual(suppliedSignature, expectedSignature)) return null;

  return readClaims(payloadPart, { tenantId, now });
}

// The customer session POST /login returns: the same shape verifyCustomerSession reads.
export function signCustomerSession({ key, tenantId, customerId, ttlSeconds, now = () => Date.now() }) {
  const issuedAt = Math.floor(now() / 1000);
  const claims = {
    aud: "tallis-customer",
    tenantId,
    customerId,
    iat: issuedAt,
    exp: issuedAt + ttlSeconds,
    sid: randomBytes(16).toString("base64url"),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", key).update(payload).digest("base64url");
  return { token: `${payload}.${signature}`, expiresAt: new Date(claims.exp * 1000).toISOString(), sid: claims.sid };
}

export function readBearer(request) {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length);
  return token.length > 0 ? token : null;
}

// Sessions logged out on this cell (POST /logout), one file per revoked id in the tenant's data (/data/login/revoked,
// mode 700), each kept until the session's own expiry, so a revoked session stays refused across restarts. Written
// in full and synced before the rename that makes it count.
export class SessionRevocations {
  constructor({ dir, now = () => Date.now() }) {
    if (!dir) throw new Error("SessionRevocations needs a folder");
    this.dir = dir;
    this.now = now;
  }

  fileOf(id) {
    return join(this.dir, `${createHash("sha256").update(`tallis-revoked:${id}`).digest("hex")}.revoked`);
  }

  revoke(id, expSeconds) {
    if (typeof id !== "string" || id.length === 0) throw new Error("a revocation needs a session id");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.prune();
    const file = this.fileOf(id);
    const temporary = `${file}.tmp-${randomBytes(8).toString("hex")}`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ exp: expSeconds })}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
    const dirFd = openSync(this.dir, "r");
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  }

  // A file that cannot be read still revokes: it is only ever written by revoke().
  isRevoked(id) {
    if (typeof id !== "string" || id.length === 0) return false;
    try {
      readFileSync(this.fileOf(id));
      return true;
    } catch (error) {
      return error?.code !== "ENOENT";
    }
  }

  // Revocations whose session has expired are deleted (the session is refused by its expiry anyway).
  prune() {
    let names = [];
    try { names = readdirSync(this.dir); } catch { return; }
    const nowSeconds = Math.floor(this.now() / 1000);
    for (const name of names) {
      if (!name.endsWith(".revoked")) continue;
      try {
        const record = JSON.parse(readFileSync(join(this.dir, name), "utf8"));
        if (Number.isInteger(record.exp) && record.exp < nowSeconds) unlinkSync(join(this.dir, name));
      } catch { /* unreadable: kept */ }
    }
  }
}
