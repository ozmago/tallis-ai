// A zip read from disk, entry by entry (lane import-elsewhere, slice B): a chat export can be 500 MB, so the cell never
// holds it whole. The central directory is read from the end of the file; each entry is streamed from its offset and
// inflated with a cap on what comes out, so an entry that unpacks huge stops at the cap (as brain.mjs entryBytes).
// Stored and deflated entries only; encrypted entries, links and ZIP64 archives are refused.
import { createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";

function failure(status, message, code) {
  return Object.assign(new Error(message), { statusCode: status, code });
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

// The entries of the zip at `path`: name, sizes, method, flags, where its local header is, and whether it is a link.
// The directory itself is capped too (review f1: a forged size must not allocate the whole file).
export async function zipFileEntries(path, { maxEntries = 100_000, maxDirBytes = 64 * 1024 * 1024 } = {}) {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    if (size < 22) throw failure(400, "not a zip file", "not_zip");
    const tailLength = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailLength);
    await fh.read(tail, 0, tailLength, size - tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD) { eocd = i; break; }
    if (eocd < 0) throw failure(400, "not a zip file", "not_zip");
    const count = tail.readUInt16LE(eocd + 10);
    const dirSize = tail.readUInt32LE(eocd + 12);
    const dirOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) throw failure(400, "this zip is too large to read", "zip64");
    if (count > maxEntries) throw failure(413, "this zip has too many files", "too_many");
    if (dirOffset + dirSize > size) throw failure(400, "a damaged zip file", "damaged");
    if (dirSize > maxDirBytes) throw failure(413, "this zip has too many files", "too_many");
    const dir = Buffer.alloc(dirSize);
    await fh.read(dir, 0, dirSize, dirOffset);
    const entries = [];
    let at = 0;
    for (let n = 0; n < count; n++) {
      if (at + 46 > dir.length || dir.readUInt32LE(at) !== CENTRAL) throw failure(400, "a damaged zip file", "damaged");
      const madeBy = dir.readUInt16LE(at + 4) >> 8;
      const flags = dir.readUInt16LE(at + 8);
      const method = dir.readUInt16LE(at + 10);
      const compressedSize = dir.readUInt32LE(at + 20);
      const size = dir.readUInt32LE(at + 24);
      const nameLen = dir.readUInt16LE(at + 28);
      const extraLen = dir.readUInt16LE(at + 30);
      const commentLen = dir.readUInt16LE(at + 32);
      const external = dir.readUInt32LE(at + 38);
      const localOffset = dir.readUInt32LE(at + 42);
      const name = dir.subarray(at + 46, at + 46 + nameLen).toString("utf8");
      const mode = (external >>> 16) & 0o170000;
      entries.push({ name, link: madeBy === 3 && mode === 0o120000, flags, method, compressedSize, size, localOffset });
      at += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    await fh.close();
  }
}

// A safe name inside the zip: no absolute or Windows path, no "..", no control characters.
export function safeEntryName(name) {
  if (typeof name !== "string" || !name || name.length > 1024) return false;
  if (/[\x00-\x1f\\]/.test(name) || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return !name.split("/").some((p) => p === ".." || p === ".");
}

// A byte counter that stops the stream once more than `max` bytes came out, or once a budget shared by every entry of
// one import runs out (review f3: many entries that each stay under the cap still cannot inflate without end).
function capped(max, budget) {
  let seen = 0;
  return new Transform({
    transform(chunk, _enc, done) {
      seen += chunk.length;
      if (budget) budget.left -= chunk.length;
      if (seen > max || (budget && budget.left < 0)) { done(failure(413, "a file in the zip is too large", "too_big")); return; }
      done(null, chunk);
    },
  });
}

// One entry's bytes as a stream, at most `max` bytes unpacked. The local header must match the directory.
export async function entryStream(path, entry, max, budget = null) {
  if (entry.flags & 0x1) throw failure(400, "an encrypted file in the zip", "encrypted");
  if (entry.link) throw failure(400, "a link in the zip", "link");
  if (entry.method !== 0 && entry.method !== 8) throw failure(400, "a file in the zip packed in an unknown way", "method");
  const fh = await open(path, "r");
  let header;
  try {
    const head = Buffer.alloc(30);
    await fh.read(head, 0, 30, entry.localOffset);
    if (head.readUInt32LE(0) !== LOCAL) throw failure(400, "a damaged zip file", "damaged");
    const nameLen = head.readUInt16LE(26);
    const extraLen = head.readUInt16LE(28);
    const name = Buffer.alloc(nameLen);
    await fh.read(name, 0, nameLen, entry.localOffset + 30);
    if (name.toString("utf8") !== entry.name) throw failure(400, "a damaged zip file", "damaged");
    header = 30 + nameLen + extraLen;
  } finally {
    await fh.close();
  }
  const start = entry.localOffset + header;
  if (entry.compressedSize === 0) return Readable.from([]);
  const raw = createReadStream(path, { start, end: start + entry.compressedSize - 1 });
  const limit = capped(max, budget);
  // Whoever stops reading (the end of the chats list, a cancel, a cap) closes the whole chain, so no reader is left
  // paused with the file open (review f6).
  if (entry.method === 0) {
    raw.on("error", (error) => limit.destroy(error));
    limit.on("close", () => raw.destroy());
    return raw.pipe(limit);
  }
  const inflate = createInflateRaw();
  raw.on("error", (error) => inflate.destroy(error));
  inflate.on("error", (error) => limit.destroy(error.code === "Z_DATA_ERROR" ? failure(400, "a damaged zip file", "damaged") : error));
  limit.on("close", () => { inflate.destroy(); raw.destroy(); });
  return raw.pipe(inflate).pipe(limit);
}

// One entry written to a file (a zip inside the zip, as ChatGPT's privacy-portal export sends), at most `max` bytes.
export async function extractEntry(path, entry, target, max) {
  const stream = await entryStream(path, entry, max);
  await pipeline(stream, createWriteStream(target, { mode: 0o600 }));
}
