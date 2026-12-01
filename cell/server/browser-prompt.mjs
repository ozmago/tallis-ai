// cell-chromium (QW11, decision 53): Chromium's own prompts on a phone's live screen. The phone sees the page through
// the screencast (CDP), which never shows what the browser itself draws over the page: "Save password?" after a sign-in
// (a phone user could never save one), a site's permission ask, a restore offer after a crash. CDP cannot see or answer
// these (live-gaps, 2026-10-14). The cell's X screen can: what is on the screen where the page is, and is not in the
// page's own picture, is the browser's own drawing. The screencast session (screencast.mjs) shows that part to the phone
// as a picture, and the customer's tap on the picture becomes one click at the same point of the screen, only while the
// prompt is still there under it (checked again right before the click).
//
// Here: the X screen (x-screen.py: a box's pixels, one click), a small PNG reader and writer, and findPrompt.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

// The X screen of the cell (DISPLAY), through x-screen.py. Null where there is no X display (a test without one).
export function xScreen({ display = process.env.DISPLAY, python = "python3", script = fileURLToPath(new URL("./x-screen.py", import.meta.url)), timeoutMs = 3000 } = {}) {
  if (!display) return null;
  const run = (args, encoding) => new Promise((resolve, reject) => {
    execFile(python, [script, ...args.map(String)], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", DISPLAY: display }, encoding, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs },
      (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
  return {
    // { width, height, rgb } of that box of the screen.
    async grab(x, y, width, height) {
      const rgb = await run(["grab", Math.round(x), Math.round(y), Math.round(width), Math.round(height)], "buffer");
      if (rgb.length !== Math.round(width) * Math.round(height) * 3) throw new Error("the screen gave a short picture");
      return { width: Math.round(width), height: Math.round(height), rgb };
    },
    // Review (Codex) 3: `expect` is the colour seen there when the click was allowed ([r, g, b], a 5 x 5 mean); the
    // clicking process reads it again right before the click and clicks only when it is still that (the prompt did not
    // go meanwhile). Answers whether it clicked.
    async click(x, y, expect) {
      try { await run(["click", Math.round(x), Math.round(y), ...expect.map((c) => Math.round(c))], "utf8"); return true; } catch { return false; }
    },
  };
}

// PNG, 8-bit RGB or RGBA, not interlaced (what Chromium's screenshots are) -> { width, height, rgb }.
export function decodePng(buffer) {
  if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let at = 8, width = 0, height = 0, channels = 0;
  const data = [];
  while (at + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(at), type = buffer.toString("latin1", at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      const depth = body[8], color = body[9], interlace = body[12];
      if (depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) throw new Error("a PNG of another kind");
      channels = color === 6 ? 4 : 3;
    } else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (!width || !height || !channels) throw new Error("a PNG with no picture");
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = rows.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? rows.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? out[i - channels] : 0, b = up ? up[i] : 0, c = up && i >= channels ? up[i - channels] : 0;
      let value = line[i];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[i] = value & 255;
    }
  }
  if (channels === 3) return { width, height, rgb: rows };
  const rgb = Buffer.alloc(width * height * 3);
  for (let p = 0, q = 0; p < rows.length; p += 4, q += 3) { rgb[q] = rows[p]; rgb[q + 1] = rows[p + 1]; rgb[q + 2] = rows[p + 2]; }
  return { width, height, rgb };
}

const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (buffer) => { let c = -1; for (const byte of buffer) c = CRC[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, body) => {
  const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, tail]);
};
// { width, height, rgb } -> PNG.
export function encodePng({ width, height, rgb }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// A box of a picture.
// The mean colour of the 5 x 5 pixels around a point of a picture.
export function colourAt(picture, x, y) {
  const sum = [0, 0, 0];
  let n = 0;
  for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
    const px = Math.min(picture.width - 1, Math.max(0, x + dx)), py = Math.min(picture.height - 1, Math.max(0, y + dy)), at = (py * picture.width + px) * 3;
    sum[0] += picture.rgb[at]; sum[1] += picture.rgb[at + 1]; sum[2] += picture.rgb[at + 2]; n += 1;
  }
  return sum.map((c) => c / n);
}

export function crop(picture, { x, y, w, h }) {
  const rgb = Buffer.alloc(w * h * 3);
  for (let row = 0; row < h; row += 1) picture.rgb.copy(rgb, row * w * 3, ((y + row) * picture.width + x) * 3, ((y + row) * picture.width + x + w) * 3);
  return { width: w, height: h, rgb };
}

const BLOCK = 8;
const MAX_SHIFT = 160;          // the browser's own bars over the page inside the grabbed box (an info bar) at most
const STEADY = 12;              // a block that moved more than this between the two grabs is the page moving, not a prompt
const DIFFERENT = 12;           // the screen's block and the page's own differ by more than this (sum of the three colours)
const MIN_W = 96, MIN_H = 64;   // a prompt is at least this large (a scroll bar or a caret is not one)
const MIN_FILL = 0.35;
const SHIFT_TIE = 0.05;          // shifts that agree within 5% of the best are a tie: the smallest wins

const mean = (picture, x, y, w, h) => {
  let r = 0, g = 0, b = 0;
  for (let row = y; row < y + h; row += 1) for (let at = (row * picture.width + x) * 3, end = at + w * 3; at < end; at += 3) { r += picture.rgb[at]; g += picture.rgb[at + 1]; b += picture.rgb[at + 2]; }
  const n = w * h;
  return [r / n, g / n, b / n];
};
const apart = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

// Where the page's own picture sits in the grab, top left: it is drawn at the left, and lower by any bar of the
// browser's own. The shift where the most sampled pixels agree (counted, not a share: a larger shift compares fewer rows,
// and a page of repeating rows must not fit better lower down; the first of equals: a plain page agrees anywhere), or
// null when too few agree anywhere (the screen does not show this page). A prompt may cover half of the page.
function shiftOf(screen, page) {
  const width = Math.min(page.width, screen.width) - 16;     // a scroll bar at the right edge differs
  let best = null, bestAgree = 0, samples = 0;
  const agrees = [];
  for (let dy = 0; dy <= Math.min(MAX_SHIFT, screen.height - 32); dy += 1) {
    let agree = 0, n = 0;
    for (let y = 0; y + dy < screen.height && y < page.height; y += 6) {
      for (let x = 2; x < width; x += 6) {
        const s = ((y + dy) * screen.width + x) * 3, p = (y * page.width + x) * 3;
        if (Math.abs(screen.rgb[s] - page.rgb[p]) + Math.abs(screen.rgb[s + 1] - page.rgb[p + 1]) + Math.abs(screen.rgb[s + 2] - page.rgb[p + 2]) < 24) agree += 1;
        n += 1;
      }
    }
    if (dy === 0) samples = n;
    agrees.push(agree);
    if (agree > bestAgree) { bestAgree = agree; best = dy; }
  }
  if (bestAgree < 0.3 * samples) return null;
  // native-browse (gate:image, 2026-10-18): a page of even rows (a list) agrees almost as well a few rows down while a
  // prompt covers its top (two 38 px rows down won by 1.7%), and the prompt was then cut wrong and its Save not tapped.
  // The page sits at the top of its area unless a bar moves it: the smallest shift within SHIFT_TIE of the best is it.
  return agrees.findIndex((agree) => agree >= bestAgree * (1 - SHIFT_TIE));
}

// `before` and `after`: the screen where the browser window's page area is, grabbed before and after `page` (the page's
// own picture, CSS pixels 1 to 1, as the tab lays out at the phone's size). The browser's own drawing over the page: the
// largest steady region where the screen is not the page, as { x, y, w, h } in the grab, or null.
export function findPrompt({ before, after, page }) {
  if (before.width !== after.width || before.height !== after.height) return null;
  const dy = shiftOf(before, page);
  if (dy === null) return null;
  const cols = Math.floor(before.width / BLOCK), rows = Math.floor(before.height / BLOCK);
  // Outside the page (the window is wider or taller than the phone's page): the window's plain background, read where a
  // prompt never is, the bottom right corner.
  const background = mean(before, before.width - BLOCK, before.height - BLOCK, BLOCK, BLOCK);
  const marked = new Uint8Array(cols * rows);
  for (let by = 0; by < rows; by += 1) {
    for (let bx = 0; bx < cols; bx += 1) {
      const x = bx * BLOCK, y = by * BLOCK;
      if (y < dy + BLOCK) continue;                           // the browser's own bars, and the line or shadow under them: not compared
      const seen = mean(before, x, y, BLOCK, BLOCK);
      if (apart(seen, mean(after, x, y, BLOCK, BLOCK)) > STEADY) continue;
      const inPage = x + BLOCK <= page.width && y - dy + BLOCK <= page.height;
      // native-browse: a block across the page's edge is the page's in its part on the page (a prompt's button near
      // the page's right edge was never marked, so a tap there was never on the prompt).
      const pw = Math.min(BLOCK, page.width - x), ph = Math.min(BLOCK, page.height - (y - dy));
      const edge = !inPage && pw > 0 && ph > 0;
      const own = inPage ? mean(page, x, y - dy, BLOCK, BLOCK) : edge ? mean(page, x, y - dy, pw, ph) : (x >= page.width || y - dy >= page.height) ? background : null;
      if (own && apart(edge ? mean(before, x, y, pw, ph) : seen, own) > DIFFERENT) marked[by * cols + bx] = 1;
    }
  }
  // The largest connected region (a block's eight neighbours, one gap allowed: a prompt's plain inside can match).
  const seenAt = new Uint8Array(cols * rows);
  let found = null;
  for (let start = 0; start < marked.length; start += 1) {
    if (!marked[start] || seenAt[start]) continue;
    const stack = [start];
    seenAt[start] = 1;
    let count = 0, x0 = cols, y0 = rows, x1 = -1, y1 = -1;
    const blocks = [];
    while (stack.length) {
      const at = stack.pop(), bx = at % cols, by = (at - bx) / cols;
      count += 1; blocks.push(at); x0 = Math.min(x0, bx); y0 = Math.min(y0, by); x1 = Math.max(x1, bx); y1 = Math.max(y1, by);
      for (let ny = by - 2; ny <= by + 2; ny += 1) for (let nx = bx - 2; nx <= bx + 2; nx += 1) {
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const next = ny * cols + nx;
        if (marked[next] && !seenAt[next]) { seenAt[next] = 1; stack.push(next); }
      }
    }
    const w = (x1 - x0 + 1) * BLOCK, h = (y1 - y0 + 1) * BLOCK;
    if (w < MIN_W || h < MIN_H || count / ((x1 - x0 + 1) * (y1 - y0 + 1)) < MIN_FILL) continue;
    if (!found || count > found.count) found = { count, blocks, x: x0 * BLOCK, y: y0 * BLOCK, w, h };
  }
  if (!found) return null;
  // The region's edge blocks are only partly the prompt: its whole box, a few pixels larger, within the grab. Review
  // (Codex) 2: the box is what is shown; a click is allowed only where the screen itself is not the page (`covers`: the
  // point's block and the blocks around it belong to the region), never just anywhere inside the box.
  const x = Math.max(0, found.x - 4), y = Math.max(0, found.y - 4);
  const own = new Set(found.blocks);
  const covers = (px, py) => {
    const bx = Math.floor(px / BLOCK), by = Math.floor(py / BLOCK);
    for (let ny = by - 1; ny <= by + 1; ny += 1) for (let nx = bx - 1; nx <= bx + 1; nx += 1) {
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || !own.has(ny * cols + nx)) return false;
    }
    return true;
  };
  return { x, y, w: Math.min(before.width - x, found.w + 8), h: Math.min(before.height - y, found.h + 8), covers };
}
