// The operator tool for customer sessions (beta safety, cell review f2). It runs on the operator's machine, never in
// a cell: it holds the tenant's Ed25519 signing key; the cell holds only the verify key (config.json
// customerSessionVerifyKey), so a cell cannot mint a session.
//
//   node cell/server/session-keys.mjs keygen <signing-key-path>      writes the key (0600, never over one), prints the verify key
//   node cell/server/session-keys.mjs verify-key <signing-key-path>  prints the verify key
//   node cell/server/session-keys.mjs mint <signing-key-path> --tenant <id> [--customer <id>]
//        prints {"code", "customerId", "expiresAt", "store"}: show the code to the customer once; pipe "store" into
//        the cell: podman exec -i --user tallis <cell> node /opt/tallis/cell/server/login-codes.mjs store
//   node cell/server/session-keys.mjs mint-agent-test <signing-key-path> --tenant <id> --url <the cell's chat URL>
//        [--customer <id>] [--minutes <1-120, default 60>] [--out <file, default ~/tallis-codes/<tenant>-agent-test.txt>]
//        lane agent-drivable: a test login for a UI agent (Playwright MCP, agent-browser). Writes the sign-in link
//        <url>/#code=<code> to the file (mode 600, its folder 700) and prints only the sealed "store" record, for the
//        same pipe into login-codes.mjs store. The code lasts 10 minutes and logs in once; the session it opens lasts
//        --minutes and may read and chat, never answer a card (auth.mjs AGENT_TEST_AUD, server.mjs agentTestMay).
//
// The session is signed at mint and sealed under the code; it lasts until the code's last day plus the 30 days a
// session lasts (the customer logs in within the code's 7 days).
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { AGENT_TEST_AUD, AGENT_TEST_MAX_SECONDS, readSigningKey, signCustomerSessionV2, verifyKeyText } from "./auth.mjs";
import { CODE_TTL_MS, SESSION_TTL_SECONDS, newCode, sealSession } from "./login-codes.mjs";

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function keygen(path) {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, pem);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return verifyKeyText(privateKey);
}

export function mintSealedCode({ privateKey, tenantId, customerId = tenantId, now = () => Date.now() }) {
  if (!ID.test(tenantId ?? "")) throw new Error("tenant id must be 1-63 lowercase letters, numbers, or hyphens");
  if (!ID.test(customerId ?? "")) throw new Error("customer id must be 1-63 lowercase letters, numbers, or hyphens");
  const { code, hash, shown } = newCode();
  const expiresAt = new Date(now() + CODE_TTL_MS).toISOString();
  const session = signCustomerSessionV2({ privateKey, tenantId, customerId, ttlSeconds: Math.floor(CODE_TTL_MS / 1000) + SESSION_TTL_SECONDS, now });
  const record = { tenantId, customerId, expiresAt };
  return { code: shown, customerId, expiresAt, store: { hash, record: { ...record, sealed: sealSession(code, record, session.token) } } };
}

// lane agent-drivable: a one-time code (10 minutes) that opens a test-login session (at most two hours), and the link
// that redeems it. The link carries the code in its fragment, which no server or log ever sees.
export const AGENT_TEST_CODE_TTL_MS = 10 * 60 * 1000;
export function mintAgentTestCode({ privateKey, tenantId, customerId = tenantId, url, minutes = 60, now = () => Date.now() }) {
  if (!ID.test(tenantId ?? "")) throw new Error("tenant id must be 1-63 lowercase letters, numbers, or hyphens");
  if (!ID.test(customerId ?? "")) throw new Error("customer id must be 1-63 lowercase letters, numbers, or hyphens");
  if (!Number.isInteger(minutes) || minutes < 1 || minutes * 60 > AGENT_TEST_MAX_SECONDS) throw new Error("--minutes must be 1 to 120");
  let base;
  try { base = new URL(url); } catch { throw new Error("--url must be the cell's chat address"); }
  if (base.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) throw new Error("--url must be https (or a local address)");
  const { code, hash, shown } = newCode();
  const expiresAt = new Date(now() + AGENT_TEST_CODE_TTL_MS).toISOString();
  const session = signCustomerSessionV2({ privateKey, tenantId, customerId, ttlSeconds: minutes * 60, now, aud: AGENT_TEST_AUD });
  const record = { tenantId, customerId, expiresAt };
  const link = `${base.origin}${base.pathname}#code=${shown}`;
  return { link, customerId, expiresAt, sessionExpiresAt: session.expiresAt, store: { hash, record: { ...record, sealed: sealSession(code, record, session.token) } } };
}

// The link's file: in a real folder of this user (not a link), mode 700; the file 600, written in one step and never
// printed (as give-login-code.mjs writes a code).
export function writeLinkFile(path, text) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${dir} must be a real folder, not a link`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new Error(`${dir} is not this user's folder`);
  chmodSync(dir, 0o700);
  rmSync(`${path}.new`, { force: true });
  writeFileSync(`${path}.new`, text, { mode: 0o600, flag: "wx" });
  renameSync(`${path}.new`, path);
  return path;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, path, ...rest] = process.argv.slice(2);
    const flag = (name) => { const at = rest.indexOf(name); return at === -1 ? undefined : rest[at + 1]; };
    if (!path) throw new Error("usage: session-keys.mjs keygen|verify-key|mint|mint-agent-test <signing-key-path> [--tenant <id>] [--customer <id>] [--url <url>] [--minutes <n>] [--out <file>]");
    if (command === "keygen") {
      process.stdout.write(`${keygen(path)}\n`);
    } else if (command === "verify-key") {
      process.stdout.write(`${verifyKeyText(readSigningKey(readFileSync(path, "utf8")))}\n`);
    } else if (command === "mint") {
      const tenantId = flag("--tenant");
      const minted = mintSealedCode({ privateKey: readSigningKey(readFileSync(path, "utf8")), tenantId, customerId: flag("--customer") ?? tenantId });
      process.stdout.write(`${JSON.stringify(minted)}\n`);
    } else if (command === "mint-agent-test") {
      const tenantId = flag("--tenant");
      const minutes = flag("--minutes") === undefined ? 60 : Number(flag("--minutes"));
      const minted = mintAgentTestCode({ privateKey: readSigningKey(readFileSync(path, "utf8")), tenantId, customerId: flag("--customer") ?? tenantId, url: flag("--url"), minutes });
      const out = flag("--out") ?? join(process.env.TALLIS_CODES_DIR ?? join(homedir(), "tallis-codes"), `${tenantId}-agent-test.txt`);
      if (!basename(out)) throw new Error("--out must name a file");
      writeLinkFile(out, `${minted.link}\nthe link works once until ${minted.expiresAt}; its session ends ${minted.sessionExpiresAt}\n`);
      process.stdout.write(`${JSON.stringify(minted.store)}\n`);
    } else {
      throw new Error(`unknown command ${command}`);
    }
  } catch (error) {
    process.stderr.write(`session keys: ${error.message}\n`);
    process.exit(64);
  }
}
