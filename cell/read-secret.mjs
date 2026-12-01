// Host side, used by run-local.sh: writes one secret file to stdout for `podman secret create ... -`,
// checked and read through one descriptor opened without following a link, so the file checked is
// the file podman gets (beta-kit review f5). Never prints anything else; the reason goes to stderr.
//
//   node cell/read-secret.mjs <path> [--not-founder] [--recorded]
//
// Refuses a link, anything but a regular file, a file group or others can read, an empty file, and with
// --not-founder a value equal to the founder's own key (~/.config/openrouter/key). With --recorded (secret-rotation,
// review SR-01) the value must be the one cell/secret-generations.mjs took the generation of (<path>.sha256): a file
// replaced between the two reads would reach the cell at a generation that was never its own.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function refuse(message) {
  process.stderr.write(`secret: ${message}\n`);
  process.exit(64);
}

const [path, ...flags] = process.argv.slice(2);
if (!path || flags.some((flag) => flag !== "--not-founder" && flag !== "--recorded")) refuse("usage: read-secret.mjs <path> [--not-founder] [--recorded]");
let fd;
try {
  fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
} catch (error) {
  refuse(`${path} cannot be opened (${error.code ?? "error"})`);
}
const stat = fstatSync(fd);
if (!stat.isFile()) refuse(`${path} is not a regular file`);
if ((stat.mode & 0o077) !== 0) refuse(`${path} must be private (mode 600)`);
const value = readFileSync(fd);
closeSync(fd);
if (value.toString("utf8").trim() === "") refuse(`${path} is empty`);
if (flags.includes("--not-founder")) {
  let founder = "";
  try { founder = readFileSync(join(homedir(), ".config", "openrouter", "key"), "utf8").trim(); } catch { founder = ""; }
  if (founder && value.toString("utf8").trim() === founder) refuse("the tenant's key is the founder's own key");
}
if (flags.includes("--recorded")) {
  let recorded = "";
  try {
    const hashFd = openSync(`${path}.sha256`, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { recorded = readFileSync(hashFd, "utf8").trim(); } finally { closeSync(hashFd); }
  } catch { recorded = ""; }
  if (recorded !== createHash("sha256").update(value).digest("hex")) {
    refuse(`${path} changed since its generation was taken (start again: the change gets a new generation)`);
  }
}
let offset = 0;
while (offset < value.length) offset += writeSync(1, value, offset);
