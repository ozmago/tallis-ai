// The customer's files (lane files): what the customer gives Tallis (source "uploaded") and what
// Tallis makes for them (source "made"), in the tenant's own cell at DATA_LAYOUT.files (/data/files):
//   index.json          one entry per file (no file text): id, name, type, size, sha256, source, run, times
//   blobs/<fileId>      the bytes, mode 600 in a 700 folder
//   text/<fileId>.txt   the text of a PDF or Office file (files-2 slice 1), extracted once in a child process
// The index is written whole (temporary file, fsync, rename, like memory.mjs). A blob is streamed to a temporary
// file, its caps checked while the bytes arrive, then fsynced and renamed before the index names it, so a crash
// leaves either no file or a whole one; temporary files left by a crash are removed when the store opens.
// Delete is real: the blob and the entry go (a nightly backup keeps its copy for its own 30 days).
// A file's text reaches the agent only through readFile (packages/agent/src/files), inside the untrusted
// markers; it never goes into an event, a job, a receipt, the risk check or Jev. Search reads it here, in the cell.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { diskFiles } from "./memory.mjs";
import { EXTRACT_TYPES, extractText } from "./extract.mjs";
import { EDIT_TYPES, editFile } from "./edit.mjs";
import { localizeBody } from "./i18n.mjs";

export const FILES_DIR = "/data/files";
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_TENANT_BYTES = 1024 * 1024 * 1024;
export const MAX_FILES = 2000;
export const MAX_NAME = 120;
// How much of a text file search reads (and readFile shows per part).
export const SEARCH_TEXT_BYTES = 64 * 1024;
// files-2 slice 2: images a model may be shown (the agent's IMAGE_TYPES and IMAGE_MAX_BYTES).
export const MODEL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const IMAGE_URL_MAX_BYTES = 5 * 1024 * 1024;
const FILE_ID = /^file_[a-f0-9]{24}$/;

function failure(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

function fsyncPath(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// Copies a request's bytes into `out`, calling `check` on each chunk before it is written. A chunk `check` refuses
// is never written; the request's remaining bytes are then read and dropped (not kept), so the server can still
// answer 413 on the same connection before closing it.
function pump(body, out, check) {
  return new Promise((resolve, reject) => {
    // Review F1: an upload cut off while it waited behind another write already fired its aborted and close events.
    if (body.destroyed || body.aborted || body.readableAborted) { reject(failure(400, "The upload was cut off. Try again.")); return; }
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      body.removeListener("data", onData);
      body.removeListener("end", onEnd);
      body.removeListener("error", onError);
      out.removeListener("error", onError);
      if (error) {
        body.on("error", () => {});
        body.resume();
        reject(error);
      } else resolve();
    };
    const onData = (chunk) => {
      try { check(chunk); } catch (error) { finish(error); return; }
      if (!out.write(chunk)) {
        body.pause();
        out.once("drain", () => { if (!done) body.resume(); });
      }
    };
    const onEnd = () => finish();
    const onError = (error) => finish(error ?? new Error("upload failed"));
    const cut = () => finish(failure(400, "The upload was cut off. Try again."));
    body.on("data", onData);
    body.once("end", onEnd);
    body.once("error", onError);
    body.once("aborted", cut);
    // A stream closed before its end (a client gone) never ends: no upload waits on it.
    body.once("close", () => { if (!body.readableEnded) cut(); });
    out.once("error", onError);
  });
}

export const isFileId = (id) => typeof id === "string" && FILE_ID.test(id);

// A name the customer or the agent gave, made safe to store and show: no folders, no control or direction
// characters, no leading dots, at most MAX_NAME characters (the extension kept). Never empty.
// A rename inside /data; across file systems (a test's temporary folders) a copy, then the old one goes.
function moveFile(from, to) {
  try { renameSync(from, to); } catch (error) {
    if (error?.code !== "EXDEV") throw error;
    copyFileSync(from, to);
    rmSync(from, { force: true });
  }
}

export function cleanName(name, fallback = "file") {
  let clean = typeof name === "string" ? name.normalize("NFC") : "";
  clean = clean.split(/[\\/]/).pop() ?? "";
  clean = clean.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();
  clean = clean.replace(/^\.+/, "").trim();
  if (clean === "") clean = fallback;
  const chars = Array.from(clean);
  if (chars.length > MAX_NAME) {
    const dot = clean.lastIndexOf(".");
    const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : "";
    clean = Array.from(clean.slice(0, clean.length - ext.length)).slice(0, MAX_NAME - Array.from(ext).length).join("") + ext;
  }
  return clean;
}

const extOf = (name) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

const TEXT_TYPES = { csv: "text/csv", md: "text/markdown", markdown: "text/markdown", json: "application/json", html: "text/html", htm: "text/html", svg: "image/svg+xml", xml: "application/xml", tsv: "text/tab-separated-values" };
const OFFICE_TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function validUtf8(bytes) {
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return true; } catch { return false; }
}

// The type from the first bytes, never from the browser's word. The name's extension only picks among types the
// bytes allow (a text file named .csv is text/csv; a PNG named .csv is still a PNG).
export function sniffType(head, name) {
  const b = head;
  const starts = (...sig) => sig.every((value, index) => b[index] === value);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  const ext = extOf(name);
  if (starts(0x50, 0x4b, 0x03, 0x04)) return OFFICE_TYPES[ext] ?? "application/zip";
  if (b.length === 0) return "text/plain";
  // Text: no NUL byte and valid UTF-8 in the head (a character cut at the head's end is allowed).
  if (!b.includes(0)) {
    let end = b.length;
    for (let back = 1; back <= 3 && end - back >= 0; back += 1) {
      if (validUtf8(b.subarray(0, end))) break;
      end = b.length - back;
    }
    if (validUtf8(b.subarray(0, end))) {
      const lead = new TextDecoder().decode(b.subarray(0, Math.min(end, 512))).trimStart().toLowerCase();
      if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/.test(lead) || ext === "svg") return "image/svg+xml";
      if (lead.startsWith("<!doctype html") || lead.startsWith("<html")) return "text/html";
      return TEXT_TYPES[ext] ?? "text/plain";
    }
  }
  return "application/octet-stream";
}

// Kinds for the gallery's filters, and which files have text the agent and search can read.
export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const isTextType = (type) => type.startsWith("text/") || type === "application/json" || type === "application/xml" || type === "image/svg+xml";
export function kindOf(type) {
  if (IMAGE_TYPES.has(type) || type === "image/svg+xml") return "image";
  if (type === "application/pdf" || isTextType(type) || Object.values(OFFICE_TYPES).includes(type)) return "document";
  return "other";
}

export class FileStore {
  // `extract(path, type)` gives { text, reason } (extract.mjs); `edit(path, type, edits)` gives { bytes, counts } or
  // { problems } (edit.mjs). A test may pass its own.
  constructor({ dir = FILES_DIR, now = () => Date.now(), maxFileBytes = MAX_FILE_BYTES, maxTenantBytes = MAX_TENANT_BYTES, maxFiles = MAX_FILES, extract = extractText, edit = editFile } = {}) {
    this.dir = dir;
    this.blobs = join(dir, "blobs");
    this.texts = join(dir, "text");
    this.extract = extract;
    this.edit = edit;
    this.now = now;
    this.limits = { maxFileBytes, maxTenantBytes, maxFiles };
    this.index = diskFiles(dir);
    this.index.cleanup();
    if (existsSync(this.blobs)) {
      for (const name of readdirSync(this.blobs)) if (name.endsWith(".part")) rmSync(join(this.blobs, name), { force: true });
    }
    if (existsSync(this.texts)) {
      for (const name of readdirSync(this.texts)) if (name.endsWith(".tmp")) rmSync(join(this.texts, name), { force: true });
    }
    // One write at a time (uploads, saves, renames, deletes), so two uploads never both pass the tenant cap.
    this.queue = Promise.resolve();
    // Lower-cased search text of text files, by id and sha256 (read once, at most SEARCH_TEXT_BYTES).
    this.textCache = new Map();
  }
  iso() { return new Date(this.now()).toISOString(); }
  entries() {
    const stored = this.index.read("index.json");
    return Array.isArray(stored?.files) ? stored.files : [];
  }
  saveIndex(files) { this.index.write("index.json", { files }); }
  serial(work) {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }

  usage() {
    const files = this.entries();
    // A document's extracted text counts too (review F6): it takes room on the cell's disk like the file.
    return { files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes + (file.textBytes ?? 0), 0), ...this.limits };
  }

  get(fileId) {
    if (!isFileId(fileId)) return null;
    return this.entries().find((file) => file.fileId === fileId) ?? null;
  }
  blobPath(fileId) { return join(this.blobs, fileId); }

  // Stores one file from a stream of bytes (an upload) or a Buffer (a made file). `declaredBytes` (the request's
  // Content-Length, when given) is refused before any byte is read; the caps are checked again on every chunk.
  // A refused or broken upload leaves no blob and no entry.
  // `origin` (files-2 slices 3 and 4): where a downloaded file came from (the page's site) or "email".
  // `key` (files-2 slice 4): a file added again with the same key is the one already stored, never a second copy (a
  // mail delivered twice after a crash stores its attachments once).
  add({ source, name, body, declaredBytes = null, runId = null, jobId = null, origin = null, key = null }) {
    return this.serial(async () => {
      const { maxFileBytes, maxTenantBytes, maxFiles } = this.limits;
      const files = this.entries();
      const same = key === null ? null : files.find((file) => file.key === key);
      if (same) return { ...same };
      if (files.length >= maxFiles) throw failure(413, `Your files are full (${maxFiles} files). Delete some to add more.`);
      const used = files.reduce((sum, file) => sum + file.bytes + (file.textBytes ?? 0), 0);
      const room = Math.min(maxFileBytes, maxTenantBytes - used);
      const tooBig = () => (room < maxFileBytes
        ? failure(413, "Your files are full (1 GB). Delete some to add more.")
        : failure(413, `A file can be at most ${Math.round(maxFileBytes / 1024 / 1024)} MB.`));
      if (declaredBytes !== null && declaredBytes > room) throw tooBig();
      mkdirSync(this.blobs, { recursive: true, mode: 0o700 });
      const fileId = `file_${randomBytes(12).toString("hex")}`;
      const part = join(this.blobs, `${fileId}.part`);
      const hash = createHash("sha256");
      let bytes = 0;
      let head = Buffer.alloc(0);
      try {
        if (Buffer.isBuffer(body)) {
          if (body.length > room) throw tooBig();
          writeFileSync(part, body, { mode: 0o600, flag: "wx" });
          hash.update(body);
          bytes = body.length;
          head = body.subarray(0, 4096);
        } else {
          const out = createWriteStream(part, { mode: 0o600, flags: "wx" });
          await new Promise((resolve, reject) => { out.once("open", resolve); out.once("error", reject); });
          try {
            await pump(body, out, (chunk) => {
              bytes += chunk.length;
              if (bytes > room) throw tooBig();
              hash.update(chunk);
              if (head.length < 4096) head = Buffer.concat([head, chunk.subarray(0, 4096 - head.length)]);
            });
          } finally {
            await new Promise((resolve) => out.end(resolve));
          }
          if (declaredBytes !== null && bytes !== declaredBytes) throw failure(400, "The upload was cut off. Try again.");
        }
        fsyncPath(part);
        renameSync(part, this.blobPath(fileId));
        fsyncPath(this.blobs);
      } catch (error) {
        rmSync(part, { force: true });
        throw error;
      }
      const clean = cleanName(name);
      const at = this.iso();
      const entry = {
        fileId, name: clean, contentType: sniffType(head, clean), bytes, sha256: hash.digest("hex"), source,
        runId, jobId, createdAt: at, updatedAt: at, ...(origin ? { origin: String(origin).slice(0, 260) } : {}), ...(key ? { key: String(key) } : {}),
      };
      // A PDF or Office file's text is read right after it is stored (below); until then its text is pending.
      if (EXTRACT_TYPES.has(entry.contentType)) entry.text = "pending";
      try {
        this.saveIndex([...this.entries(), entry]);
      } catch (error) {
        // Review F4: the index may have landed (renamed) before a later step (the folder's fsync) threw. Then the file
        // is stored: its blob stays. Only an index that does not name it lets the blob go.
        if (this.entries().some((file) => file.fileId === fileId)) return { ...entry };
        rmSync(this.blobPath(fileId), { force: true });
        throw error;
      }
      return { ...entry };
    }).then((entry) => (entry.text === "pending" ? this.readTextOf(entry) : entry));
  }

  // files-edit lane: a fixed copy of an xlsx or pptx. The edits are applied to a copy in the edit child; the copy is
  // stored as a new made file (its name keeps the original's extension) and the original is never written. A copy
  // that cannot be made throws 422 with `problems`, one short line each; nothing is stored then.
  async editCopy(fileId, edits, { name = "", runId = null, jobId = null } = {}) {
    const file = this.get(fileId);
    if (file === null) throw failure(404, "file not found");
    if (!Object.hasOwn(EDIT_TYPES, file.contentType)) throw Object.assign(failure(422, "only Excel (xlsx) and PowerPoint (pptx) files can be edited"), { problems: ["only Excel (xlsx) and PowerPoint (pptx) files can be edited"] });
    const result = await this.edit(this.blobPath(fileId), file.contentType, edits);
    if (!Buffer.isBuffer(result?.bytes)) {
      const problems = Array.isArray(result?.problems) && result.problems.length ? result.problems : ["the file could not be edited"];
      throw Object.assign(failure(422, problems[0]), { problems });
    }
    const ext = extOf(file.name) || EDIT_TYPES[file.contentType];
    const base = cleanName(String(name ?? "").replace(/\.[a-z0-9]{1,5}$/i, ""), "").replace(/\.+$/, "") || `${file.name.slice(0, file.name.length - (extOf(file.name) ? ext.length + 1 : 0))} (edited)`;
    // A copy never takes the original's own name (live probe: the model named it as the original).
    const same = `${base}.${ext}`.toLowerCase() === file.name.toLowerCase();
    const made = await this.add({ source: "made", name: `${base}${same ? " (edited)" : ""}.${ext}`, body: result.bytes, runId, jobId });
    return { file: made, counts: result.counts ?? {} };
  }

  textPath(fileId) { return join(this.texts, `${fileId}.txt`); }

  // Extracts a PDF or Office file's text into its sidecar (outside the write queue: it may take seconds), then records
  // the outcome in the index. Never throws: a file whose text cannot be read is kept, with the reason.
  async readTextOf(entry) {
    let result;
    try { result = await this.extract(this.blobPath(entry.fileId), entry.contentType); } catch { result = { text: null, reason: "the file could not be read" }; }
    const text = typeof result?.text === "string" && result.text.trim() !== "" ? result.text : null;
    // The sidecar is written inside the write queue, after checking the file still exists (review F3: a delete that
    // came first never sees its text come back), and its bytes count against the tenant's room (review F6).
    return this.serial(async () => {
      const files = this.entries();
      const index = files.findIndex((file) => file.fileId === entry.fileId);
      if (index < 0) return { ...entry, text: "none" };
      let reason = String(result?.reason ?? "no text could be read");
      let textBytes = 0;
      if (text !== null) {
        textBytes = Buffer.byteLength(text, "utf8");
        const used = files.reduce((sum, file) => sum + file.bytes + (file.textBytes ?? 0), 0);
        if (used + textBytes > this.limits.maxTenantBytes) { reason = "your files are full, so its text was not kept"; textBytes = 0; }
        else if (!this.writeSidecar(entry.fileId, text)) { reason = "its text could not be saved"; textBytes = 0; }
      }
      const updated = { ...files[index], text: textBytes > 0 ? "ready" : "none" };
      delete updated.textReason;
      delete updated.textBytes;
      if (textBytes > 0) updated.textBytes = textBytes; else updated.textReason = reason;
      files[index] = updated;
      try {
        this.saveIndex(files);
      } catch {
        // The index may not name the text now: no sidecar is left without its entry saying so.
        if (!this.entries().some((file) => file.fileId === entry.fileId && file.text === "ready")) rmSync(this.textPath(entry.fileId), { force: true });
        return { ...entry, text: "pending" };
      }
      this.textCache.delete(entry.fileId);
      return { ...updated };
    });
  }

  // Writes a sidecar whole (temporary file, fsync, rename); a failed write leaves no temporary file (review F4).
  writeSidecar(fileId, text) {
    const temporary = `${this.textPath(fileId)}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      mkdirSync(this.texts, { recursive: true, mode: 0o700 });
      writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
      fsyncPath(temporary);
      renameSync(temporary, this.textPath(fileId));
      fsyncPath(this.texts);
      return true;
    } catch {
      rmSync(temporary, { force: true });
      return false;
    }
  }

  // After a restart: files whose text was being read when the cell stopped are read again, one at a time. Never
  // throws (review F5): a file it cannot finish stays pending for the next start.
  async resumeText() {
    for (const file of this.entries().filter((f) => f.text === "pending")) {
      try { await this.readTextOf(file); } catch { /* the next start tries again */ }
    }
  }

  rename(fileId, name) {
    return this.serial(async () => {
      const files = this.entries();
      const index = files.findIndex((file) => file.fileId === fileId);
      if (!isFileId(fileId) || index < 0) throw failure(404, "file not found");
      if (typeof name !== "string" || name.trim() === "") throw failure(400, "name is required");
      const old = files[index];
      let clean = cleanName(name);
      // A rename keeps the file's extension when the new name has none (the type comes from the bytes).
      if (extOf(clean) === "" && extOf(old.name) !== "") clean = `${clean}.${extOf(old.name)}`;
      const updated = { ...old, name: clean, updatedAt: this.iso() };
      files[index] = updated;
      this.saveIndex(files);
      return { ...updated };
    });
  }

  // keepIn (lane undo, 7l): a folder the bytes and the text move into instead of being deleted, so restore() can put
  // them back. Answers the entry and its place.
  remove(fileId, { keepIn = null } = {}) {
    return this.serial(async () => {
      const files = this.entries();
      const index = isFileId(fileId) ? files.findIndex((file) => file.fileId === fileId) : -1;
      if (index < 0) throw failure(404, "file not found");
      const entry = files[index];
      // The entry goes first: a crash after it leaves an unnamed blob (removed below at next open), never an entry
      // without bytes.
      this.saveIndex(files.filter((file) => file.fileId !== fileId));
      if (keepIn) {
        mkdirSync(keepIn, { recursive: true, mode: 0o700 });
        for (const [from, name] of [[this.blobPath(fileId), "blob"], [this.textPath(fileId), "text"]]) if (existsSync(from)) moveFile(from, join(keepIn, name));
        fsyncPath(keepIn);
      }
      rmSync(this.blobPath(fileId), { force: true });
      rmSync(this.textPath(fileId), { force: true });
      if (existsSync(this.texts)) for (const name of readdirSync(this.texts)) if (name.startsWith(`${fileId}.txt.`)) rmSync(join(this.texts, name), { force: true });
      if (existsSync(this.blobs)) fsyncPath(this.blobs);
      this.textCache.delete(fileId);
      return { entry: { ...entry }, index };
    });
  }

  // Undo of a delete (7l): the bytes come back from `folder`, then the same entry in its place. 409 when the file
  // no longer fits the cell's room or count.
  restore({ entry, index } = {}, folder) {
    return this.serial(async () => {
      if (!entry || !isFileId(entry.fileId)) throw failure(400, "nothing to restore");
      const files = this.entries();
      if (files.some((file) => file.fileId === entry.fileId)) return { ...entry };
      if (!existsSync(join(folder, "blob"))) throw failure(409, "This file can no longer come back.");
      const { maxTenantBytes, maxFiles } = this.limits;
      const used = files.reduce((sum, file) => sum + file.bytes + (file.textBytes ?? 0), 0);
      if (files.length >= maxFiles || used + entry.bytes + (entry.textBytes ?? 0) > maxTenantBytes) throw failure(409, "Your files are full. Delete some to bring this one back.");
      mkdirSync(this.blobs, { recursive: true, mode: 0o700 });
      moveFile(join(folder, "blob"), this.blobPath(entry.fileId));
      if (existsSync(join(folder, "text"))) { mkdirSync(this.texts, { recursive: true, mode: 0o700 }); moveFile(join(folder, "text"), this.textPath(entry.fileId)); }
      fsyncPath(this.blobs);
      files.splice(Math.max(0, Math.min(Number.isInteger(index) ? index : files.length, files.length)), 0, { ...entry });
      this.saveIndex(files);
      return { ...entry };
    });
  }

  // Blobs and text sidecars no entry names (a crash between the index write and their removal) are removed.
  sweep() {
    const named = new Set(this.entries().map((file) => file.fileId));
    let removed = 0;
    if (existsSync(this.blobs)) {
      for (const name of readdirSync(this.blobs)) {
        if (!named.has(name)) { rmSync(join(this.blobs, name), { force: true }); removed += 1; }
      }
    }
    if (existsSync(this.texts)) {
      for (const name of readdirSync(this.texts)) {
        if (!named.has(name.replace(/\.txt$/, ""))) { rmSync(join(this.texts, name), { force: true }); removed += 1; }
      }
    }
    return removed;
  }

  // `max` bytes of a file's text from `offset` (UTF-8; a character cut at the end is dropped): a text file's own
  // bytes, or a PDF or Office file's extracted text. Null for a file with no text.
  readText(fileId, { offset = 0, max = SEARCH_TEXT_BYTES } = {}) {
    const file = this.get(fileId);
    if (file === null) return null;
    const path = isTextType(file.contentType) ? this.blobPath(fileId) : file.text === "ready" ? this.textPath(fileId) : null;
    if (path === null || !existsSync(path)) return null;
    const total = statSync(path).size;
    const start = Math.max(0, Math.min(offset, total));
    const length = Math.max(0, Math.min(max, total - start));
    const buffer = Buffer.alloc(length);
    if (length > 0) {
      const fd = openSync(path, "r");
      try { readSync(fd, buffer, 0, length, start); } finally { closeSync(fd); }
    }
    let text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
    if (start + length < total && text.endsWith("\ufffd")) text = text.replace(/\ufffd+$/, "");
    return { text, offset: start, length, total, nextOffset: start + length < total ? start + Buffer.byteLength(text) : null };
  }

  // An image's bytes as a data URL for a model (files-2 slice 2): PNG, JPEG, WebP or GIF by the sniffed type, at most
  // IMAGE_URL_MAX_BYTES and checked against the stored size; null for anything else.
  readImage(fileId) {
    const file = this.get(fileId);
    if (file === null || !MODEL_IMAGE_TYPES.has(file.contentType) || file.bytes > IMAGE_URL_MAX_BYTES) return null;
    let bytes;
    try { bytes = readFileSync(this.blobPath(fileId)); } catch { return null; }
    if (bytes.length !== file.bytes) return null;
    return { url: `data:${file.contentType};base64,${bytes.toString("base64")}`, contentType: file.contentType, bytes: bytes.length };
  }

  // files-2 slice 5: the file is still stored as approved (its recorded hash and its bytes on disk, by size); no bytes read.
  sameFile(fileId, sha256) {
    const file = this.get(fileId);
    if (file === null || file.sha256 !== sha256) return false;
    try { return statSync(this.blobPath(fileId)).size === file.bytes; } catch { return false; }
  }

  // ...and its bytes, read whole and hashed: null unless they are exactly the approved file.
  bytesFor(fileId, sha256) {
    const file = this.get(fileId);
    if (file === null || file.sha256 !== sha256) return null;
    let buffer;
    try { buffer = readFileSync(this.blobPath(fileId)); } catch { return null; }
    if (createHash("sha256").update(buffer).digest("hex") !== sha256) return null;
    return { name: file.name, contentType: file.contentType, buffer };
  }

  searchText(file) {
    const cached = this.textCache.get(file.fileId);
    if (cached && cached.sha256 === file.sha256) return cached.text;
    const text = (this.readText(file.fileId)?.text ?? "").toLowerCase();
    this.textCache.set(file.fileId, { sha256: file.sha256, text });
    return text;
  }

  // GET /files: newest first, filtered by source and kind, and by every word of `q` in the name, the type or (for
  // text files) the first 64 KB of the text.
  list({ q = "", source = "", kind = "" } = {}) {
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const files = this.entries()
      .filter((file) => !source || file.source === source)
      .filter((file) => !kind || kindOf(file.contentType) === kind)
      .filter((file) => {
        if (words.length === 0) return true;
        const label = `${file.name} ${file.contentType} ${kindOf(file.contentType)}`.toLowerCase();
        const missing = words.filter((word) => !label.includes(word));
        if (missing.length === 0) return true;
        if (!isTextType(file.contentType) && file.text !== "ready") return false;
        const text = this.searchText(file);
        return missing.every((word) => text.includes(word));
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return files.map((file) => view(file));
  }

  open(fileId) {
    const file = this.get(fileId);
    if (file === null) return null;
    const path = this.blobPath(fileId);
    if (!existsSync(path) || statSync(path).size !== file.bytes) return null;
    return { file, stream: createReadStream(path) };
  }
}

// What the chat sees of a file: never its text.
export function view(file) {
  return {
    fileId: file.fileId, name: file.name, contentType: file.contentType, kind: kindOf(file.contentType), bytes: file.bytes,
    sha256: file.sha256, source: file.source, runId: file.runId ?? null, createdAt: file.createdAt, updatedAt: file.updatedAt,
    ...(file.origin ? { origin: file.origin } : {}),
  };
}

// Types a browser may show in place: images by their sniffed magic bytes, and PDF. Everything else (HTML, SVG, text,
// office files) is only ever downloaded, so nothing a customer stores runs as a page on the cell's origin.
const INLINE_TYPES = new Set([...IMAGE_TYPES, "application/pdf"]);

function sendJson(response, status, value) {
  value = localizeBody(response, value);
  const body = JSON.stringify(value);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  response.end(body);
}

function contentDisposition(kind, name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export const isFilesRoute = (pathname) => pathname === "/files" || pathname.startsWith("/files/");

// The customer's routes (the agent's credential was refused before this). `readJson` is the server's.
//   POST   /files                 raw bytes; X-File-Name (URI-encoded) -> 201 FileView
//   GET    /files?q=&source=&kind= -> { files: FileView[], usage }
//   GET    /files/<fileId>        the bytes (attachment unless an image or PDF; never a page)
//   PATCH  /files/<fileId>        { name } -> FileView
//   DELETE /files/<fileId>        -> 204
export async function filesRoute(request, response, url, { files, readJson, del = null }) {
  if (files === null) {
    sendJson(response, 503, { error: "files are not set up in this cell" });
    return;
  }
  const method = request.method;
  const path = url.pathname;
  if (path === "/files" && method === "GET") {
    const source = url.searchParams.get("source") ?? "";
    const kind = url.searchParams.get("kind") ?? "";
    if (source && !["uploaded", "made", "downloaded", "email"].includes(source)) { sendJson(response, 400, { error: "source is uploaded, made, downloaded or email" }); return; }
    if (kind && !["image", "document", "other"].includes(kind)) { sendJson(response, 400, { error: "kind is image, document or other" }); return; }
    const q = (url.searchParams.get("q") ?? "").slice(0, 200);
    const { files: count, bytes, maxFileBytes, maxTenantBytes, maxFiles } = files.usage();
    sendJson(response, 200, { files: files.list({ q, source, kind }), usage: { files: count, bytes, maxFiles, maxBytes: maxTenantBytes, maxFileBytes } });
    return;
  }
  if (path === "/files" && method === "POST") {
    let name = "file";
    try { name = decodeURIComponent(String(request.headers["x-file-name"] ?? "file")); } catch { /* the raw header, cleaned below */ }
    const length = request.headers["content-length"];
    const declaredBytes = length === undefined ? null : Number(length);
    if (declaredBytes !== null && (!Number.isSafeInteger(declaredBytes) || declaredBytes < 0)) { sendJson(response, 400, { error: "bad content-length" }); return; }
    try {
      const file = await files.add({ source: "uploaded", name, body: request, declaredBytes });
      sendJson(response, 201, view(file));
    } catch (error) {
      // A refused upload: answer at once and close the connection, so the browser stops sending.
      if (error.statusCode === 413) response.setHeader("connection", "close");
      throw error;
    }
    return;
  }
  const match = path.match(/^\/files\/(file_[a-f0-9]{24})$/);
  if (!match) { sendJson(response, 404, { error: "not found" }); return; }
  const fileId = match[1];
  if (method === "GET") {
    const opened = files.open(fileId);
    if (opened === null) { sendJson(response, 404, { error: "file not found" }); return; }
    const inline = INLINE_TYPES.has(opened.file.contentType);
    response.writeHead(200, {
      "content-type": inline ? opened.file.contentType : "application/octet-stream",
      "content-length": opened.file.bytes,
      "content-disposition": contentDisposition(inline ? "inline" : "attachment", opened.file.name),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    });
    opened.stream.pipe(response);
    return;
  }
  if (method === "PATCH") {
    const body = await readJson(request, 4096);
    sendJson(response, 200, view(await files.rename(fileId, body?.name)));
    return;
  }
  if (method === "DELETE") {
    // lane undo (7l): 200 with { deleted } when the cell keeps an Undo; 204 as before when it does not.
    if (del?.file) { sendJson(response, 200, { deleted: await del.file(fileId) }); return; }
    await files.remove(fileId);
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
    return;
  }
  sendJson(response, 405, { error: "method not allowed" });
}
