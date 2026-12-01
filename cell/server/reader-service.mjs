// The cell's file reader as its own user (cell-hardening, decision 2). PDF and Office files are parsed here, by the
// tallis-reader user, which the egress rule keeps off every network (loopback too: cell/egress.sh), and which can read
// no key, no customer file and no chat: the cell server sends the one file's bytes over this unix socket, the reader
// writes them to its own private folder, runs extract.mjs's child on them (Node's permission model, the memory and time
// caps) and answers the text. So a parser tricked by a file can neither reach the network nor read anything but that
// file.
//
// POST /extract?type=<media type>[&pageMarks=1], the body the file's bytes; the answer { text, reason } (extract.mjs).
// The socket is mode 660 in the reader's 2750 folder whose group is the cell's (the entrypoint makes it).
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { EXTRACT_TYPES, READER_MAX_BYTES, READER_SOCKET, extractText } from "./extract.mjs";

function answer(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.once("error", reject);
    req.once("end", () => resolve(Buffer.concat(chunks)));
  });
}

// The socket's folder: there, this user's, 2750 (the socket takes the folder's group, the cell's).
function groupFolder(dir) {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`the reader's folder ${dir} must be a directory`);
  if ((stat.mode & 0o027) !== 0 || (stat.mode & 0o2000) === 0) throw new Error(`the reader's folder ${dir} must be mode 2750`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new Error(`the reader's folder ${dir} must be this user's`);
  return stat;
}

export async function startReaderService({ socketPath = READER_SOCKET, workDir = join(dirname(socketPath), "work"), maxBytes = READER_MAX_BYTES, extract = (path, type, options) => extractText(path, type, { ...options, local: true }) } = {}) {
  const folder = groupFolder(dirname(socketPath));
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { mode: 0o700 });
  chmodSync(workDir, 0o700);
  try { unlinkSync(socketPath); } catch { /* none left from before */ }
  const server = createServer(async (req, res) => {
    let file = null;
    try {
      const url = new URL(req.url ?? "/", "http://reader");
      const type = url.searchParams.get("type") ?? "";
      if (req.method !== "POST" || url.pathname !== "/extract" || !EXTRACT_TYPES.has(type)) {
        req.resume();
        return answer(res, 404, { text: null, reason: "not a file this reader reads" });
      }
      const bytes = await readBody(req, maxBytes);
      file = join(workDir, `${randomBytes(12).toString("hex")}.bin`);
      writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
      const result = await extract(file, type, { limits: { pageMarks: url.searchParams.get("pageMarks") === "1" } });
      answer(res, 200, { text: typeof result?.text === "string" ? result.text : null, reason: result?.reason ?? null });
    } catch {
      if (!res.headersSent) answer(res, 200, { text: null, reason: "the file could not be read" });
    } finally {
      if (file) rmSync(file, { force: true });
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
  chmodSync(socketPath, 0o660);
  const sock = statSync(socketPath);
  if ((sock.mode & 0o777) !== 0o660 || sock.gid !== folder.gid) {
    server.close();
    throw new Error(`${socketPath} is not in its folder's group`);
  }
  return { socketPath, close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  startReaderService({ socketPath: process.env.TALLIS_READER_SOCKET ?? READER_SOCKET }).then((reader) => {
    process.stdout.write(`file reader listening on ${reader.socketPath}\n`);
    const stop = () => { void reader.close().then(() => process.exit(0)); };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  }).catch((error) => {
    process.stderr.write(`file reader: ${error.message}\n`);
    process.exit(1);
  });
}
