// The chats of a big export, one at a time (lane import-elsewhere, slice B; Jev 0.98: our own scanner over a new
// dependency). A ChatGPT or Claude conversations.json is one JSON array of chats; Grok's and Perplexity's files are one
// object with a "conversations" array. The scanner walks the bytes once, tracks strings and depth, and hands back each
// object element of that array as its own text, which JSON.parse reads. An element larger than `maxElementBytes` is
// skipped and counted; nothing else of the file is ever held whole.

const QUOTE = 0x22, BACKSLASH = 0x5c, COLON = 0x3a;
const OPEN_OBJ = 0x7b, CLOSE_OBJ = 0x7d, OPEN_ARR = 0x5b, CLOSE_ARR = 0x5d;
const KEY = Buffer.from('"conversations"');

// For each chunk of `source` (an async iterable of Buffers), yields { text } for every object element of the chats
// array, or { skipped: "too_big" } for one over the cap. Throws when the file is not that shape.
export async function* chatElements(source, { maxElementBytes = 64 * 1024 * 1024 } = {}) {
  let depth = 0;
  let inString = false;
  let escape = false;
  let target = -1;          // the depth of the chats array's elements, once found
  let rootKind = null;      // "array" or "object"
  let keyStart = -1;        // a string at depth 1 that may be a key: its bytes, while short
  let keyBytes = [];
  let lastKey = null;
  let capture = null;       // the chunks of the element being read
  let captureBytes = 0;
  let over = false;
  let found = false;

  for await (const chunk of source) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let from = capture ? 0 : -1;   // where this chunk's part of the element starts
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (inString) {
        if (keyStart >= 0 && keyBytes.length <= KEY.length) keyBytes.push(b);
        if (escape) escape = false;
        else if (b === BACKSLASH) escape = true;
        else if (b === QUOTE) {
          inString = false;
          if (keyStart >= 0) { lastKey = keyBytes.length === KEY.length - 1 && Buffer.from([QUOTE, ...keyBytes]).equals(KEY) ? "conversations" : "other"; keyStart = -1; }
        }
        continue;
      }
      if (b === QUOTE) {
        inString = true;
        if (depth === 1 && rootKind === "object" && !capture) { keyStart = i; keyBytes = []; }
        continue;
      }
      if (b === COLON) continue;
      if (b === OPEN_OBJ || b === OPEN_ARR) {
        if (depth === 0) {
          rootKind = b === OPEN_ARR ? "array" : "object";
          if (rootKind === "array") target = 1;
        } else if (depth === 1 && rootKind === "object" && b === OPEN_ARR && lastKey === "conversations" && target < 0) {
          target = 2;
        }
        if (depth === target && b === OPEN_OBJ && !capture) {
          capture = []; captureBytes = 0; over = false; from = i;
        }
        depth += 1;
        continue;
      }
      if (b === CLOSE_OBJ || b === CLOSE_ARR) {
        depth -= 1;
        if (depth < 0) throw Object.assign(new Error("a damaged file"), { code: "damaged" });
        if (capture && depth === target) {
          if (!over) capture.push(buf.subarray(from, i + 1));
          captureBytes += i + 1 - from;
          found = true;
          if (over || captureBytes > maxElementBytes) yield { skipped: "too_big" };
          else yield { text: Buffer.concat(capture).toString("utf8") };
          capture = null; from = -1;
        } else if (target > 0 && depth === target - 1 && b === CLOSE_ARR) {
          return;   // the end of the chats array: the rest of the file is not read
        }
        continue;
      }
    }
    if (capture && from >= 0) {
      captureBytes += buf.length - from;
      if (captureBytes > maxElementBytes) { over = true; capture = []; }
      else capture.push(buf.subarray(from));
    }
  }
  if (depth !== 0 || inString) throw Object.assign(new Error("a damaged file"), { code: "damaged" });
  if (target < 0) throw Object.assign(new Error("no list of chats in this file"), { code: "unknown_shape" });
  if (!found) return;
}
