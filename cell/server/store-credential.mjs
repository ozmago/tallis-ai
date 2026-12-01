// store_credential (wp-skills slice 1): the customer's own site and store, a JSON file
// { baseUrl, consumerKey, consumerSecret, scope }, mode 600. Host side, used by cell/run-local.sh:
//
//   node cell/server/store-credential.mjs install <source> <dest>   check the file, write dest (mode 600)
//   node cell/server/store-credential.mjs loopback-port <file>      the port of a loopback http:// base
//                                                                     URL (the local fixture), or nothing
//
// The checks are the agent's own (packages/agent/src/site/credential.ts). A loopback http:// base URL is
// the fixture on this machine only (fixtures/wordpress): run-local.sh forwards that one port into the
// cell and marks the config storeLoopback, which is the only way the site tool reads over http. A
// refusal never quotes the key or the secret.
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseStoreCredential } from "../../packages/agent/src/site/credential.ts";

const MAX_BYTES = 4096;

function refuse(message) {
  process.stderr.write(`store credential: ${message}\n`);
  process.exit(64);
}

// One descriptor opened without following a link, so the file checked is the file read.
export function readPrivateFile(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    refuse(error?.code === "ENOENT" ? `the file is missing: ${path}` : `the file cannot be opened (${error?.code ?? "error"}): ${path}`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) refuse(`not a regular file: ${path}`);
    if ((stat.mode & 0o077) !== 0) refuse(`must be private (mode 600), not ${(stat.mode & 0o777).toString(8)}: ${path}`);
    if (stat.size > MAX_BYTES) refuse(`too large: ${path}`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function checkStoreCredential(text) {
  try {
    return parseStoreCredential(text, { allowLoopbackHttp: true });
  } catch (error) {
    refuse(error.message);
  }
}

export function loopbackPort(credential) {
  const url = new URL(credential.baseUrl);
  return url.protocol === "http:" ? url.port || "80" : "";
}

function main(argv) {
  const [command, a, b] = argv;
  if (command === "install" && a && b && argv.length === 3) {
    const credential = checkStoreCredential(readPrivateFile(a));
    mkdirSync(dirname(b), { recursive: true, mode: 0o700 });
    const temp = `${b}.new`;
    rmSync(temp, { force: true });
    writeFileSync(temp, `${JSON.stringify(credential)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temp, b);
    return;
  }
  if (command === "loopback-port" && a && argv.length === 2) {
    process.stdout.write(loopbackPort(checkStoreCredential(readPrivateFile(a))));
    return;
  }
  refuse("usage: store-credential.mjs install <source> <dest> | loopback-port <file>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
