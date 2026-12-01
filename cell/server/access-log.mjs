// lane trust (contract 7o): one line in the customer's access log for one operator tool run that entered the cell.
// Root runs it inside the cell (the engine's exec --user 0), with the action and the reason as arguments, never through
// a shell: `node /opt/tallis/cell/server/access-log.mjs <action> <reason>`. The folder and the file are root's (0755,
// 0644), so the cell's own user reads the log (GET /settings/data/access-log) and cannot rewrite it. A folder that is
// not root's, or a link, is refused: someone else made it, and the line would not be safe there.
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, writeSync, constants } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const LOG_DIR = "/data/access-log";
export const LOG_FILE = "log.jsonl";
export const FIELD_MAX = 200;

const clean = (value) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, FIELD_MAX);

export function appendAccess({ action, reason, dir = LOG_DIR, now = () => Date.now(), uid = process.getuid?.() ?? 0 } = {}) {
  const a = clean(action);
  const r = clean(reason) || a;
  if (!a) throw new Error("an action is required");
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const folder = lstatSync(dir);
  if (!folder.isDirectory() || folder.isSymbolicLink() || folder.uid !== uid) throw new Error(`${dir} is not this user's folder`);
  const fd = openSync(join(dir, LOG_FILE), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
  try {
    if (fstatSync(fd).uid !== uid) throw new Error("the log is not this user's file");
    writeSync(fd, `${JSON.stringify({ at: new Date(now()).toISOString(), action: a, reason: r })}\n`);
  } finally { closeSync(fd); }
  return { action: a, reason: r };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    appendAccess({ action: process.argv[2], reason: process.argv[3] });
  } catch (error) {
    process.stderr.write(`access log: ${error.message}\n`);
    process.exitCode = 1;
  }
}
