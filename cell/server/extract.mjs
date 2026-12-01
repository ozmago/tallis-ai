// Runs extract-child.mjs for one stored file (files-2 slice 1): a separate Node process as the cell's own user, with
// its own memory cap, a plain environment (no secrets), and a hard kill when its time is up. Never throws: a file that
// fails, times out or answers badly gets { text: null, reason }, and the cell server goes on.
// The child runs under Node's permission model (files security follow-up, 2026-10-02): it may read only its script,
// the two reader packages and the one file, so a parser bug cannot read the cell's keys in /run/secrets, other
// customers' files or the chat; it cannot write, start a process or a worker, load a native addon or run WASI.
// node:sqlite opens files outside the lock (review SEC-01), so it is switched off. (Node 22's model does not limit
// the network; the child's environment holds no key.)
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// maxRssMb: the child's whole resident memory (buffers too, which the heap cap does not count), polled and killed over.
export const EXTRACT_LIMITS = Object.freeze({ timeoutMs: 20_000, maxMemoryMb: 192, maxRssMb: 320, maxText: 2_000_000, maxUnpacked: 16 * 1024 * 1024, maxEntries: 2000, maxPages: 300 });
export const EXTRACT_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
const CHILD = fileURLToPath(new URL("./extract-child.mjs", import.meta.url));
export const READER_PACKAGES = Object.freeze(["fflate", "unpdf"]);

// What the child may read besides the file: its script and each reader package, both the node_modules link the
// resolver walks and the folder it points to (pnpm keeps packages in node_modules/.pnpm).
// The Office helpers both children share (office-xml.mjs, files-edit lane) are readable too.
const SHARED = fileURLToPath(new URL("./office-xml.mjs", import.meta.url));
export function readablePaths(script = CHILD) {
  const paths = [realpathSync(script), realpathSync(SHARED)];
  for (const name of READER_PACKAGES) {
    for (let dir = dirname(script); ; dir = dirname(dir)) {
      const link = join(dir, "node_modules", name);
      if (existsSync(link)) { paths.push(`${link}/*`, `${realpathSync(link)}/*`); break; }
      if (dirname(dir) === dir) break;
    }
  }
  return paths;
}

// The child's Node flags: the memory cap and the permission lock.
export function childFlags(path, { maxMemoryMb, script = CHILD }) {
  return [`--max-old-space-size=${maxMemoryMb}`, "--permission", "--no-experimental-sqlite", ...[...readablePaths(script), realpathSync(path)].map((p) => `--allow-fs-read=${p}`)];
}

// The resident memory of a process, in MB, from /proc (Linux); null where it cannot be read.
function rssMb(pid) {
  try {
    const kb = /VmRSS:\s+(\d+)\s+kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return kb ? Number(kb) / 1024 : null;
  } catch { return null; }
}

// cell-hardening (decision 2): in the cell image the reader is its own user without any network (reader-service.mjs);
// the cell server sets TALLIS_READER_SOCKET and sends it the file's bytes. Without it (tests, the host tools, the
// reader itself: `local`) the child runs here as before.
export const READER_SOCKET = "/run/tallis-reader/reader.sock";
// A stored file is at most 25 MB (files.mjs MAX_FILE_BYTES); a downloaded PDF the same order.
export const READER_MAX_BYTES = 32 * 1024 * 1024;

// One extraction at a time per cell (review F2): many uploads at once wait their turn instead of starting many children.
let running = Promise.resolve();
export function extractText(path, type, options = {}) {
  const socket = options.local === true || options.script ? null : process.env.TALLIS_READER_SOCKET || null;
  const turn = running.then(() => (socket
    ? readViaReader(socket, path, type, { pageMarks: options.limits?.pageMarks === true })
    : extractOnce(path, type, options)));
  running = turn.catch(() => {});
  return turn;
}

// One locked child for one file (the reader here, the editor in edit.mjs): its answer, the one JSON line it printed, or
// why there is none: "time", "memory", "long" (more output than `maxOut` characters) or "error".
export function runLocked({ script, path, input, timeoutMs, maxMemoryMb, maxRssMb, maxOut }) {
  let flags;
  try { flags = childFlags(path, { maxMemoryMb, script }); }
  catch { return Promise.resolve({ failure: "error" }); }
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let watch = null;
    const finish = (value) => { if (!done) { done = true; clearTimeout(timer); clearInterval(watch); resolve(value); } };
    const child = spawn(process.execPath, [...flags, script, path, JSON.stringify(input)], {
      stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish({ failure: "time" }); }, timeoutMs);
    watch = setInterval(() => {
      const mb = child.pid ? rssMb(child.pid) : null;
      if (mb !== null && mb > maxRssMb) { child.kill("SIGKILL"); finish({ failure: "memory" }); }
    }, 50);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.length > maxOut) { child.kill("SIGKILL"); finish({ failure: "long" }); }
    });
    child.on("error", () => finish({ failure: "error" }));
    child.on("close", () => {
      try { finish({ answer: JSON.parse(out.trim()) }); } catch { finish({ failure: "error" }); }
    });
  });
}

const READ_FAILURES = { time: "reading the file took too long", memory: "reading the file needed too much memory", long: "the file's text was too long", error: "the file could not be read" };

async function extractOnce(path, type, { limits = {}, script = CHILD } = {}) {
  const l = { ...EXTRACT_LIMITS, ...limits };
  const input = { type, maxText: l.maxText, maxUnpacked: l.maxUnpacked, maxEntries: l.maxEntries, maxPages: l.maxPages, pageMarks: l.pageMarks === true };
  // The text's own cap, plus room for JSON escapes; anything longer is not this program's answer.
  const run = await runLocked({ script, path, input, timeoutMs: l.timeoutMs, maxMemoryMb: l.maxMemoryMb, maxRssMb: l.maxRssMb, maxOut: l.maxText * 7 + 1000 });
  if (run.failure) return { text: null, reason: READ_FAILURES[run.failure] };
  if (typeof run.answer?.text === "string") return { text: run.answer.text, reason: null };
  return { text: null, reason: typeof run.answer?.error === "string" ? run.answer.error : "the file could not be read" };
}

// The cell server's side: the file's bytes to the reader, its answer back. Never throws: anything wrong is
// { text: null, reason } like a local read. The reader's own time cap ends a read; this waits a little longer.
// A reader that supervisord is starting again (no socket yet, or it refuses) is asked again a few times, so an upload in
// that second still gets its text; a read the reader started is never sent twice.
export async function readViaReader(socketPath, path, type, { pageMarks = false, maxBytes = READER_MAX_BYTES, timeoutMs = EXTRACT_LIMITS.timeoutMs + 10_000, tries = 5, retryMs = 500 } = {}) {
  let bytes;
  try {
    if (statSync(path).size > maxBytes) return { text: null, reason: "the file is too large to read" };
    bytes = readFileSync(path);
  } catch { return { text: null, reason: "the file could not be read" }; }
  // The file may have grown since it was measured (Codex review of the merge): the bytes read count.
  if (bytes.length > maxBytes) return { text: null, reason: "the file is too large to read" };
  for (let attempt = 1; ; attempt++) {
    const result = await askReader(socketPath, bytes, type, pageMarks, timeoutMs);
    if (!result.notThere || attempt >= tries) return { text: result.text, reason: result.reason };
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
}

function askReader(socketPath, bytes, type, pageMarks, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    const query = new URLSearchParams({ type, ...(pageMarks ? { pageMarks: "1" } : {}) });
    const req = request({ socketPath, path: `/extract?${query}`, method: "POST", headers: { "Content-Type": "application/octet-stream", "Content-Length": bytes.length }, timeout: timeoutMs }, (res) => {
      let out = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { out += chunk; });
      res.on("end", () => {
        try {
          const value = JSON.parse(out);
          finish(typeof value.text === "string" ? { text: value.text, reason: null } : { text: null, reason: typeof value.reason === "string" ? value.reason : "the file could not be read" });
        } catch { finish({ text: null, reason: "the file could not be read" }); }
      });
      res.on("error", () => finish({ text: null, reason: "the file could not be read" }));
    });
    req.on("timeout", () => { req.destroy(); finish({ text: null, reason: "reading the file took too long" }); });
    req.on("error", (error) => finish({ text: null, reason: "the file could not be read", notThere: ["ENOENT", "ECONNREFUSED"].includes(error?.code) }));
    req.end(bytes);
  });
}
