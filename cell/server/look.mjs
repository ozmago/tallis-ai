// make-it-yours (decision 57): each cell's own look, its color and mark, picked from the customer's id with no question.
// The customer may later give it a name, another color or mark (the "Make it yours" line after the first finished job).
// Kept in /data/conversations/look.json (Delete everything resets it to the default from the id). No customer text but
// the name the customer typed.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";

import { DATA_ROOT } from "./your-data.mjs";
import { localizeBody } from "./i18n.mjs";
import { COLORS, MARKS, colorOf, contrast, defaultLook, luminance, markOf } from "./look-palette.mjs";

// The colors, marks and default pick live in look-palette.mjs (pure: the sign-in app's invite page shares them).
export { COLORS, MARKS, colorOf, contrast, defaultLook, luminance, markOf };

// What the chat's picker offers (the chat keeps no copy of the lists).
const CHOICES = Object.freeze({ colors: COLORS.map(({ id, hex }) => ({ id, hex })), marks: MARKS.map(({ id, path }) => ({ id, path })) });

export const DEFAULT_NAME = "Tallis";
export const NAME_MAX = 24;

// A name the customer typed: one line, printable, at most NAME_MAX characters. Empty means the plain default.
export function cleanName(value) {
  if (typeof value !== "string") return null;
  // Control and direction-changing characters never reach a page or an image.
  const name = value.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim();
  if ([...name].length > NAME_MAX) return null;
  return name;
}

function lookError(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

export class LookStore {
  constructor({ customerId = "", dir = join(DATA_ROOT, "conversations"), random = () => randomBytes(16).toString("hex") } = {}) {
    this.file = join(dir, "look.json");
    this.random = random;
    this.customerId = customerId;
  }

  read() {
    try {
      const value = JSON.parse(readFileSync(this.file, "utf8"));
      return value && typeof value === "object" ? value : {};
    } catch { return {}; }
  }

  write(value) {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }

  // The id the default comes from: the customer's, else (a local cell with none) a seed this cell keeps.
  seed(state) {
    if (this.customerId) return { seed: this.customerId, state };
    if (typeof state.seed === "string" && state.seed) return { seed: state.seed, state };
    const next = { ...state, seed: this.random() };
    this.write(next);
    return { seed: next.seed, state: next };
  }

  // { name, color, mark, custom, introClosed, changes }: what the chat, the manifest and the share card show.
  get() {
    const { seed, state } = this.seed(this.read());
    const fallback = defaultLook(seed);
    const color = colorOf(state.color) ?? colorOf(fallback.color);
    const mark = markOf(state.mark) ?? markOf(fallback.mark);
    const name = cleanName(state.name) || DEFAULT_NAME;
    return {
      name,
      color: { id: color.id, hex: color.hex, onDark: color.onDark, soft: color.soft },
      mark: { id: mark.id, path: mark.path },
      custom: Boolean(state.name || state.color || state.mark),
      introClosed: state.introClosed === true,
      // Counted (decision 12: activity, not a goal); never shown.
      changes: Number.isInteger(state.changes) ? state.changes : 0,
    };
  }

  // { name?, color?, mark?, introClosed? }. A bad value refuses the whole change (400).
  set(change) {
    if (!change || typeof change !== "object") throw lookError(400, "a look change is an object");
    const state = this.read();
    const next = { ...state };
    let changed = false;
    if ("name" in change) {
      const name = cleanName(change.name);
      if (name === null) throw lookError(400, `a name is one line of at most ${NAME_MAX} characters`);
      if (name && name !== DEFAULT_NAME) next.name = name; else delete next.name;
      changed = true;
    }
    if ("color" in change) {
      if (!colorOf(change.color)) throw lookError(400, "unknown color");
      next.color = change.color;
      changed = true;
    }
    if ("mark" in change) {
      if (!markOf(change.mark)) throw lookError(400, "unknown mark");
      next.mark = change.mark;
      changed = true;
    }
    if ("introClosed" in change) {
      if (change.introClosed !== true) throw lookError(400, "introClosed is only ever true");
      next.introClosed = true;
    }
    if (changed) next.changes = (Number.isInteger(state.changes) ? state.changes : 0) + 1;
    this.write(next);
    return this.get();
  }

  // Remembers the first finished job once the log has one (the log only grows; until then it is looked up again).
  firstDone(eventLog) {
    const state = this.read();
    if (typeof state.firstDoneRunId === "string") return state.firstDoneRunId;
    const runId = firstDoneRunId(eventLog);
    if (runId) this.write({ ...state, firstDoneRunId: runId });
    return runId;
  }

  // Shuffle: another color and mark, never the ones shown now.
  shuffle(pick = (n) => randomBytes(4).readUInt32BE(0) % n) {
    const now = this.get();
    const colors = COLORS.filter((color) => color.id !== now.color.id);
    const marks = MARKS.filter((mark) => mark.id !== now.mark.id);
    return this.set({ color: colors[pick(colors.length)].id, mark: marks[pick(marks.length)].id });
  }
}

// ---- the home-screen icon -------------------------------------------------------------------------------------------
// A PNG of the mark in white on the color, full bleed (the phone rounds the corners; the mark stays inside the maskable
// safe circle). Drawn with 4 by 4 samples a pixel, even-odd scanlines; no image library in the cell.
export const ICON_SIZES = Object.freeze([180, 192, 512]);

const ICON_CACHE = new Map();   // at most colors x marks x sizes; the look changes rarely
export function iconPng(colorId, markId, size) {
  const key = `${colorId}/${markId}/${size}`;
  if (!ICON_CACHE.has(key)) {
    const png = drawIcon(colorId, markId, size);
    if (png === null) return null;
    ICON_CACHE.set(key, png);
  }
  return ICON_CACHE.get(key);
}

function drawIcon(colorId, markId, size) {
  const color = colorOf(colorId);
  const mark = markOf(markId);
  if (!color || !mark || !ICON_SIZES.includes(size)) return null;
  const S = 4;
  const scale = (size * 0.56) / 24;   // the 24-unit mark takes 56% of the side, centered
  const offset = (size - 24 * scale) / 2;
  const edges = [];
  for (const points of mark.polygons) {
    for (let i = 0; i < points.length; i += 1) {
      const [x0, y0] = points[i];
      const [x1, y1] = points[(i + 1) % points.length];
      edges.push([x0 * scale + offset, y0 * scale + offset, x1 * scale + offset, y1 * scale + offset]);
    }
  }
  const cover = new Uint16Array(size * size);
  const row = new Uint8Array(size * S);
  for (let sy = 0; sy < size * S; sy += 1) {
    const y = (sy + 0.5) / S;
    const xs = [];
    for (const [x0, y0, x1, y1] of edges) {
      if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) xs.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
    }
    if (xs.length === 0) continue;
    xs.sort((a, b) => a - b);
    row.fill(0);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil(xs[i] * S - 0.5));
      const to = Math.min(size * S - 1, Math.floor(xs[i + 1] * S - 0.5));
      for (let sx = from; sx <= to; sx += 1) row[sx] = 1;
    }
    const py = Math.floor(sy / S) * size;
    for (let sx = 0; sx < size * S; sx += 1) if (row[sx]) cover[py + Math.floor(sx / S)] += 1;
  }
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.hex.slice(i, i + 2), 16));
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x += 1) {
      const t = cover[y * size + x] / (S * S);
      const at = y * (size * 3 + 1) + 1 + x * 3;
      raw[at] = Math.round(r + (255 - r) * t);
      raw[at + 1] = Math.round(g + (255 - g) * t);
      raw[at + 2] = Math.round(b + (255 - b) * t);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

// The cell's manifest: the same for every visitor of this cell (no name the customer typed: it is public, before sign-in).
export function manifestFor(look) {
  return {
    name: DEFAULT_NAME,
    short_name: DEFAULT_NAME,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f2f3f1",
    theme_color: look.color.hex,
    icons: [
      { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
      { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  };
}

// ---- the routes -----------------------------------------------------------------------------------------------------
// Customer (under /chat/ so both front doors pass it):
//   GET   /chat/look          -> the look (+ firstDoneRunId: where the "Make it yours" line sits, null before)
//   PATCH /chat/look          { name?, color?, mark?, introClosed? } -> the look | 400
//   POST  /chat/look/shuffle  -> the look, another color and mark
// Public (the phone fetches these with no session): /manifest.webmanifest, /assets/icon-192.png, /assets/icon-512.png,
// /assets/apple-touch-icon.png. Only the color and mark; never the name.
export function isLookRoute(pathname) {
  return pathname === "/chat/look" || pathname === "/chat/look/shuffle";
}
const PUBLIC_ICONS = Object.freeze({ "/assets/badge-192.png": 192, "/assets/icon-192.png": 192, "/assets/icon-512.png": 512, "/assets/apple-touch-icon.png": 180 });
export function isLookPublicRoute(pathname) {
  return pathname === "/manifest.webmanifest" || Object.hasOwn(PUBLIC_ICONS, pathname);
}

function send(response, status, value, type = "application/json; charset=utf-8") {
  value = localizeBody(response, value);
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

// The first finished job in the log: the run the "Make it yours" line sits under. Kept once found.
export function firstDoneRunId(eventLog) {
  if (!eventLog || typeof eventLog.after !== "function") return null;
  for (const event of eventLog.after(0)) {
    if (event?.type === "run_ended" && event.state === "done" && typeof event.runId === "string") return event.runId;
  }
  return null;
}

export async function lookRoute(request, response, url, { looks, eventLog = null, readJson, headers = {} }) {
  try {
    if (isLookPublicRoute(url.pathname)) {
      if (request.method !== "GET" && request.method !== "HEAD") return send(response, 405, { error: "method not allowed" });
      const look = looks.get();
      if (url.pathname === "/manifest.webmanifest") {
        response.writeHead(200, { ...headers, "content-type": "application/manifest+json", "cache-control": "no-cache" });
        return response.end(request.method === "HEAD" ? undefined : JSON.stringify(manifestFor(look)));
      }
      // Only an explicitly uncustomized look switches; saved choices and older metadata keep their artwork.
      const png = look.custom === false
        ? readFileSync(new URL(`./identity-assets/${url.pathname.slice("/assets/".length)}`, import.meta.url))
        : iconPng(look.color.id, look.mark.id, PUBLIC_ICONS[url.pathname]);
      response.writeHead(200, { ...headers, "content-type": "image/png", "cache-control": "no-cache" });
      return response.end(request.method === "HEAD" ? undefined : png);
    }
    if (url.pathname === "/chat/look") {
      if (request.method === "GET") {
        const look = looks.get();
        return send(response, 200, { ...look, firstDoneRunId: look.introClosed ? null : looks.firstDone(eventLog), choices: CHOICES });
      }
      if (request.method === "PATCH") return send(response, 200, looks.set(await readJson(request)));
      return send(response, 405, { error: "method not allowed" });
    }
    if (url.pathname === "/chat/look/shuffle") {
      if (request.method === "POST") return send(response, 200, looks.shuffle());
      return send(response, 405, { error: "method not allowed" });
    }
    return send(response, 404, { error: "not found" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    return send(response, status, { error: status === 500 ? "the look could not be read" : error.message });
  }
}
