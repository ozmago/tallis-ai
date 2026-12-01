// Host side (cell/login-code.sh, scripts/tester.sh): a one-time login code for a running cell on this
// machine, written only to a private file, never printed (beta-kit, beta safety).
//
//   node cell/give-login-code.mjs <tenant> --state-dir <abs> --engine podman|docker [--customer <id>]
//        [--codes-dir <dir, default ~/tallis-codes>] [--url <the tester's URL, written under the code>]
//
// A cell in strict mode (its tenant has a signing key <state>/<tenant>/secrets/customer_session_signing_key)
// gets a code minted here with that key (session-keys.mjs) and only its sealed record, on stdin
// (login-codes.mjs store). A cell from before strict mode (no signing key: the fixture cell, an old
// founder cell) mints in the cell, and its answer is read here, never shown. Prints the file's path.
import { spawn } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import { readSigningKey } from "./server/auth.mjs";
import { mintSealedCode } from "./server/session-keys.mjs";

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CODE = /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/;

function execIn(engine, container, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(engine, ["exec", ...(input === undefined ? [] : ["-i"]), "--user", "10001", container, "node", ...args],
      { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`the cell answered ${code}: ${err.trim().split("\n")[0] ?? ""}`))));
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

// The code file: in a real folder of this user (not a link), mode 700; the file 600, written in one step.
export function writeCodeFile(dir, name, code, url) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${dir} must be a real folder, not a link`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new Error(`${dir} is not this user's folder`);
  chmodSync(dir, 0o700);
  const path = join(dir, `${name}.txt`);
  rmSync(`${path}.new`, { force: true });
  writeFileSync(`${path}.new`, `${code}\n${url ? `${url}\n` : ""}`, { mode: 0o600, flag: "wx" });
  renameSync(`${path}.new`, path);
  return path;
}

export async function giveLoginCode({ tenant, stateDir, engine, customer = tenant, codesDir = join(homedir(), "tallis-codes"), url }) {
  if (!ID.test(tenant ?? "") || !ID.test(customer ?? "")) throw new Error("tenant and customer ids must be 1-63 lowercase letters, numbers, or hyphens");
  if (engine !== "podman" && engine !== "docker") throw new Error("--engine must be podman or docker");
  const container = `tallis-cell-${tenant}`;
  const keyPath = join(stateDir, tenant, "secrets", "customer_session_signing_key");
  let pem = null;
  try { pem = readFileSync(keyPath, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const name = customer === tenant ? tenant : `${tenant}-${customer}`;
  if (pem !== null) {
    if ((lstatSync(keyPath).mode & 0o077) !== 0) throw new Error(`${keyPath} must be private (mode 600)`);
    const minted = mintSealedCode({ privateKey: readSigningKey(pem), tenantId: tenant, customerId: customer });
    const path = writeCodeFile(codesDir, name, minted.code, url);
    try {
      await execIn(engine, container, ["/opt/tallis/cell/server/login-codes.mjs", "store"], `${JSON.stringify(minted.store)}\n`);
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
    return path;
  }
  const answer = await execIn(engine, container, ["/opt/tallis/cell/server/login-codes.mjs", "mint", "--customer", customer]);
  const code = answer.trim().split("\n").at(-1)?.trim() ?? "";
  if (!CODE.test(code)) throw new Error("the cell did not answer with a login code");
  return writeCodeFile(codesDir, name, code, url);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        "state-dir": { type: "string" }, engine: { type: "string" }, customer: { type: "string" },
        "codes-dir": { type: "string" }, url: { type: "string" },
      },
    });
    const [tenant, ...extra] = positionals;
    if (!tenant || extra.length || !values["state-dir"] || !values.engine) {
      throw new Error("usage: give-login-code.mjs <tenant> --state-dir <dir> --engine podman|docker [--customer <id>] [--codes-dir <dir>] [--url <url>]");
    }
    const path = await giveLoginCode({
      tenant, stateDir: values["state-dir"], engine: values.engine, customer: values.customer ?? tenant,
      codesDir: values["codes-dir"] ?? process.env.TALLIS_CODES_DIR ?? join(homedir(), "tallis-codes"), url: values.url,
    });
    process.stdout.write(`${path}\n`);
  } catch (error) {
    process.stderr.write(`login code: ${error.message}\n`);
    process.exit(64);
  }
}
