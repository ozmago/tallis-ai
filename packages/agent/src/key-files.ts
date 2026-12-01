



import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { keyFrom, ModelError } from "./model.ts";

export const testsKeyFile = (): string => process.env.TALLIS_TESTS_KEY_FILE || join(homedir(), ".config", "tallis", "keys", "tests.openrouter");
export const sharedKeyFile = (): string => join(homedir(), ".config", "openrouter", "key");

// The tests key when its file exists. Only a missing file falls back (review K7): a link, a file that is not private
// or one that cannot be read is refused, never skipped, so the shared budget is never spent without anyone noticing.
export function testsKeyPath(): { path: string; which: "tests" | "shared" } {
  const tests = testsKeyFile();
  let stat;
  try { stat = lstatSync(tests); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { path: sharedKeyFile(), which: "shared" };
    throw new Error(`the tests key file cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"}): ${tests}`);
  }
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error(`the tests key file must be a private regular file (mode 600): ${tests}`);
  return { path: tests, which: "tests" };
}

// The key reader for evals (review K6): the tests key file wins over TALLIS_MODEL_API_KEY; without that file it is
// the old reader (the variable, else the shared file).
export function testsKey(): () => string {
  const { path, which } = testsKeyPath();
  if (which === "shared") return keyFrom({ name: "model_credential", path, tenantId: "qualification", generation: 1 });
  return () => {
    const key = readFileSync(path, "utf8").trim();
    if (!key) throw new ModelError(`the tests key file is empty: ${path}`);
    return key;
  };
}

// The source a run spends, in words: a path or the variable's name.
export function testsKeySource(): string {
  const { path, which } = testsKeyPath();
  if (which === "tests") return path;
  if (process.env.TALLIS_MODEL_API_KEY?.trim()) return "$TALLIS_MODEL_API_KEY (no tests key file)";
  return `${path} (the old shared key; put a tests key in ~/.config/tallis/keys/tests.openrouter)`;
}

let said = false;
// One line per process on stderr: which key the run spends.
export function sayTestsKey(write: (line: string) => void = (line) => process.stderr.write(`${line}\n`)): void {
  if (said) return;
  said = true;
  write(`model key: ${testsKeySource()}`);
}
