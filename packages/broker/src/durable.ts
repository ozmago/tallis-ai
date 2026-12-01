// Crash-safe file primitives, harvested from tgassistant infra/scaleway/durable-file.mjs.
//
// A record must be on disk and flushed BEFORE the effect it describes. Every write here is: write a
// unique temp file, fsync it, rename over the target, fsync the directory. Rename is atomic, so a
// reader sees the whole previous record or the whole next one, never a torn one.
import { randomUUID } from "node:crypto";
import {
  chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, renameSync, statSync, unlinkSync, writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const DIRECTORY = constants.O_DIRECTORY ?? 0;

export function fsyncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | DIRECTORY | NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// mkdir's mode is masked by the umask, so the mode is applied explicitly after creation. A symlink
// where a managed directory should be is refused rather than followed.
export function ensureDirectory(path: string, mode = 0o700): string {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error(`${path} must not be a symbolic link`);
  if (stat && !stat.isDirectory()) throw new Error(`${path} must be a directory`);
  if (!stat) {
    mkdirSync(path, { recursive: true, mode });
    chmodSync(path, mode);
    fsyncDirectory(dirname(path));
  }
  return path;
}

export function durableWrite(path: string, contents: string, mode = 0o600): void {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, mode);
  try {
    writeSync(fd, contents);
    fsyncSync(fd);
    closeSync(fd);
    chmodSync(temp, mode);
  } catch (error) {
    try { closeSync(fd); } catch { /* already closed */ }
    try { unlinkSync(temp); } catch { /* never created */ }
    throw error;
  }
  try { renameSync(temp, path); fsyncDirectory(dir); }
  catch (error) { try { unlinkSync(temp); } catch { /* renamed */ } throw error; }
}

export function removeDurable(path: string): void {
  try { unlinkSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  fsyncDirectory(dirname(path));
}

// THE CLAIM. One atomic O_EXCL create decides who may act. The file and the directory are fsynced
// before the caller is told it won, so a power loss right after cannot give the right back. EEXIST
// is never a retry: somebody already started this action, and its outcome must be reconciled.
export function createExclusive(path: string, contents: string, mode = 0o600): boolean {
  let fd: number;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, mode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try { writeSync(fd, contents); fsyncSync(fd); } finally { closeSync(fd); }
  chmodSync(path, mode);
  fsyncDirectory(dirname(path));
  return true;
}

// Opens with O_NOFOLLOW and checks the descriptor actually read, so the checks and the read see the
// same inode. A record readable by group or others is refused: someone changed it outside the broker.
// A systemd credential (LoadCredential=, the trial worker on the server): systemd writes it 0440 into the service's own
// credentials folder ($CREDENTIALS_DIRECTORY), which only the service can read. There a group read bit is allowed;
// never a write or execute bit, never anything for others, and the folder itself shuts others out (trial-ops, 2026-10-08).
export function systemdCredential(path: string, mode: number, env: Record<string, string | undefined> = process.env): boolean {
  const dir = env.CREDENTIALS_DIRECTORY;
  if (!dir || !isAbsolute(dir) || dirname(resolve(path)) !== resolve(dir) || (mode & 0o037) !== 0) return false;
  try { return (statSync(dir).mode & 0o007) === 0; } catch { return false; }
}

// A cell secret two of the cell's users read (cell-hardening, decision 2): the broker credentials are the cell server's
// and, by group, the broker's, so they are 0440 in the cell's secret folder (the entrypoint sets the owner and group).
// There the group read bit is allowed when TALLIS_SHARED_SECRETS names that folder; never a write or execute bit and
// never anything for others. A broker record keeps the strict rule (it never sits in that folder).
export function sharedCellSecret(path: string, mode: number, env: Record<string, string | undefined> = process.env): boolean {
  const dir = env.TALLIS_SHARED_SECRETS;
  return Boolean(dir) && isAbsolute(dir!) && dirname(resolve(path)) === resolve(dir!) && (mode & 0o777) === 0o440;
}

export function readPrivate(path: string): string | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | NOFOLLOW); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") throw new Error(`${basename(path)} must not be a symbolic link`);
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${basename(path)} must be a regular file`);
    if ((stat.mode & 0o077) !== 0 && !systemdCredential(path, stat.mode) && !sharedCellSecret(path, stat.mode)) throw new Error(`${basename(path)} must be private (mode 600)`);
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

// Corruption is loud. A skipped unreadable "unknown" attempt would silently re-permit proposals.
export function readJson<T>(path: string): T | null {
  const text = readPrivate(path);
  if (text === null) return null;
  try { return JSON.parse(text) as T; }
  catch { throw new Error(`broker record is corrupt: ${basename(path)}`); }
}

export function listNames(dir: string, suffix: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith(suffix) && !name.startsWith(".")).sort();
}
