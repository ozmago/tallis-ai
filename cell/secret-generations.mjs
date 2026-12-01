// Host side, used by run-local.sh [secret-rotation lane, 2026-09-30]: the host owns each secret's generation.
// The broker refuses a changed secret at the same generation ("a new secret needs a new generation") and a
// lower one; it takes a higher one and revokes the old. So a deliberate change on the host (a new model key)
// must reach the cell as generation N+1, and a secret changed inside the cell, with no new generation from
// here, is still refused.
//
//   node cell/secret-generations.mjs <secrets-dir> <new-cell 0|1> <name>...
//
// For each name keeps <name>.generation (a whole number) and <name>.sha256 (the hash of the value it was
// given last; never the value), both mode 600 in the secrets folder, and bumps the generation when the hash
// differs. Prints one JSON object { <name>: <generation> } on stdout (the config's secretGenerations) and one
// line per bump on stderr (name and number only). Never prints a value or a hash. run-local.sh then mounts
// each secret only if it still has the recorded hash (read-secret.mjs --recorded, review SR-01).
//
// A secret with no .generation file yet: 1 for a new cell (no volume, so no broker state), 2 for a cell whose
// volume already exists (its broker may hold generation 1 for an older value: the one-off migration of cells
// started before this lane). A .sha256 without its .generation is refused: a lost generation is restored, never
// guessed (a guess below the broker's own is refused by it anyway). A .generation without its .sha256 bumps.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const SECRET_NAMES = new Set([
  "model_credential", "risk_credential", "broker_agent_credential", "customer_session_key", "search_credential",
  "mail_credential", "mail_provision_credential", "store_credential", "site_credential", "founder_inbox_pass",
  "rented_credential",
]);
const MAX_GENERATION = 1_000_000;

export class GenerationRefusal extends Error {}
const refuse = (message) => { throw new GenerationRefusal(message); };

// One no-follow read of a private regular file; null when it does not exist.
function readPrivate(io, path, what) {
  let fd;
  try {
    fd = io.openSync(path, io.constants.O_RDONLY | io.constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    refuse(`${what} cannot be opened (${error.code ?? "error"})`);
  }
  try {
    const stat = io.fstatSync(fd);
    if (!stat.isFile()) refuse(`${what} is not a regular file`);
    if ((stat.mode & 0o077) !== 0) refuse(`${what} must be private (mode 600)`);
    return io.readFileSync(fd);
  } finally {
    io.closeSync(fd);
  }
}

// Durable (review SR-02): the file's data reaches the disk before the rename, and the rename before the
// folder is synced, so after a power cut the host never holds a generation below one the broker already took.
function writeDurable(io, dir, path, text) {
  const part = `${path}.part`;
  io.rmSync(part, { force: true });
  const fd = io.openSync(part, io.constants.O_WRONLY | io.constants.O_CREAT | io.constants.O_EXCL | io.constants.O_NOFOLLOW, 0o600);
  try {
    io.writeFileSync(fd, text);
    io.fsyncSync(fd);
  } finally {
    io.closeSync(fd);
  }
  io.renameSync(part, path);
  const dirFd = io.openSync(dir, io.constants.O_RDONLY | io.constants.O_DIRECTORY);
  try { io.fsyncSync(dirFd); } finally { io.closeSync(dirFd); }
}

// Returns { generations: { name: n }, notes: ["<name>: <why>, generation <n>"] }; throws GenerationRefusal.
export function recordGenerations(dir, newCell, names, io = fs) {
  if (typeof dir !== "string" || !dir || typeof newCell !== "boolean" || !Array.isArray(names) || names.length === 0) {
    refuse("usage: secret-generations.mjs <secrets-dir> <new-cell 0|1> <name>...");
  }
  const generations = {};
  const notes = [];
  for (const name of names) {
    if (!SECRET_NAMES.has(name)) refuse(`${name} is not a secret name`);
    if (Object.hasOwn(generations, name)) continue;
    const value = readPrivate(io, join(dir, name), name);
    if (value === null || value.toString("utf8").trim() === "") refuse(`${name} is missing or empty`);
    const hash = createHash("sha256").update(value).digest("hex");
    const generationPath = join(dir, `${name}.generation`);
    const hashPath = join(dir, `${name}.sha256`);
    const storedGeneration = readPrivate(io, generationPath, `${name}.generation`);
    const storedHash = readPrivate(io, hashPath, `${name}.sha256`);
    let generation;
    let note = "";
    if (storedGeneration === null) {
      if (storedHash !== null) {
        refuse(`${name}.generation is missing but ${name}.sha256 is not: restore the generation file (a guess could go back)`);
      }
      generation = newCell ? 1 : 2;
      if (generation > 1) note = "first start with generations (the cell's broker may hold 1)";
    } else {
      const text = storedGeneration.toString("utf8").trim();
      if (!/^[1-9][0-9]{0,6}$/.test(text) || Number(text) > MAX_GENERATION) refuse(`${name}.generation is not a whole number from 1`);
      generation = Number(text);
      const last = storedHash === null ? null : storedHash.toString("utf8").trim();
      if (last !== null && !/^[a-f0-9]{64}$/.test(last)) refuse(`${name}.sha256 is not a sha256`);
      if (last !== hash) {
        if (generation >= MAX_GENERATION) refuse(`${name}.generation cannot go higher`);
        generation += 1;
        note = "new value";
      }
    }
    // The generation first, then the hash: a stop between the two bumps once more next time (harmless), never
    // records a new hash under the old generation (which the broker would refuse). Unchanged files are left alone.
    if (storedGeneration === null || storedGeneration.toString("utf8") !== `${generation}\n`) writeDurable(io, dir, generationPath, `${generation}\n`);
    if (storedHash === null || storedHash.toString("utf8") !== `${hash}\n`) writeDurable(io, dir, hashPath, `${hash}\n`);
    generations[name] = generation;
    if (note) notes.push(`${name}: ${note}, generation ${generation}`);
  }
  return { generations, notes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, newCell, ...names] = process.argv.slice(2);
  try {
    if (newCell !== "0" && newCell !== "1") refuse("usage: secret-generations.mjs <secrets-dir> <new-cell 0|1> <name>...");
    const { generations, notes } = recordGenerations(dir, newCell === "1", names);
    for (const note of notes) process.stderr.write(`secret ${note}\n`);
    process.stdout.write(`${JSON.stringify(generations)}\n`);
  } catch (error) {
    process.stderr.write(`secret generations: ${error instanceof GenerationRefusal ? error.message : `failed (${error.code ?? "error"})`}\n`);
    process.exit(64);
  }
}
