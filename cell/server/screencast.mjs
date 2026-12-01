





















import { createHash } from "node:crypto";

import { colourAt, crop, decodePng, encodePng, findPrompt } from "./browser-prompt.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 64 * 1024;
const MAX_FRAGMENTS = 64;
const ASSEMBLY_MS = 10_000;
const MAX_CONTROL = 125;
// A viewer that stops reading: the cell holds at most this much for it, then ends the connection (review CS-F8).
const MAX_BUFFERED = 4 * 1024 * 1024;
// Frames wait (instead of being written) while this much is still on its way to the viewer.
const SOFT_BUFFERED = 1024 * 1024;
const MAX_QUEUED = 256;
const TAB_CHECK_MS = 1000;
const QUALITIES = [70, 50, 35];
const SLOW_WAIT_MS = 150;
const STEP_DOWN_GAP_MS = 2000;
// keyboard-cover: a phone's keyboard takes well over this; a browser's address bar folding away takes less (as the chat's).
const KEYBOARD_MIN = 150;
const TAPPED_MS = 3000;
const INTO_VIEW_WINDOW_MS = 5000, INTO_VIEW_MAX = 3;
const STEP_UP_CALM_MS = 3000;
// bug-live-screen-low-res-typing (BUGS FS-7, "I can barely read what I typed"): while the person types (or a box has the
// page's focus) the quality never steps below QUALITIES[TYPING_FLOOR_STEP]; once the keys pause SHARP_AFTER_MS, one still
// of what is seen at SHARP_QUALITY goes to the viewer and a blinking caret's frames do not replace it for SHARP_HOLD_MS.
const TYPING_FLOOR_STEP = 1, TYPING_MS = 3000;
const SHARP_QUALITY = 85, SHARP_AFTER_MS = 400, SHARP_HOLD_MS = 1500, SHARP_QUEUED_MS = 10_000;
const PROBE = "tallis-cast-probe";
const MENU = "tallis-cast-menu";
const WORLD = "tallis-cast";
// The fields' places are read again at most this often while the page paints, and every TAB_CHECK_MS when it does not.
const FIELDS_MS = 200;
// input-bridge (NB1, NB3): after the screencast starts again, a frame this soon, or the tab's picture is sent instead.
const FRESH_MS = 300;
const MAX_FIELDS = 40;
// cell-chromium (C2-4): frames of another site read for their text fields, each time, at most; a frame's field ids are
// its own number times this plus the field's number in that frame.
const MAX_FRAMES = 6;
const FRAME_IDS = 100_000;
// cell-chromium (QW11): the browser's own prompts are looked for while the page paints and this long after (a prompt
// comes a moment after the page it follows), and while one shows; where the window's page is, read again this often.
const PROMPT_LOOK_MS = 5000;
const PROMPT_AREA_MS = 5000;
// A tap on a prompt's picture this near its edge is refused: the edge blocks may be partly the page under it.
const PROMPT_EDGE = 12;

// The server side of a WebSocket (RFC 6455) on an upgraded socket: text and binary messages, ping, close. Messages are
// at most 64 KB in at most 64 fragments assembled within 10 s; control frames at most 125 bytes; a peer that leaves
// more than `maxBuffered` unread is cut off.
export function acceptWebSocket(request, socket, head = Buffer.alloc(0), { maxBuffered = MAX_BUFFERED, now = () => Date.now() } = {}) {
  const key = request.headers["sec-websocket-key"];
  if (typeof key !== "string" || request.headers.upgrade?.toLowerCase() !== "websocket") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return null;
  }
  const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  const messageListeners = new Set();
  const closeListeners = new Set();
  let buffer = head.length ? Buffer.from(head) : Buffer.alloc(0);
  let parts = null;          // the fragmented message being assembled: { type, chunks, bytes, startedAt }
  let closed = false;
  const frame = (opcode, payload) => {
    const length = payload.length;
    const header = length < 126 ? Buffer.from([0x80 | opcode, length])
      : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255])
        : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | opcode; h[1] = 127; h.writeBigUInt64BE(BigInt(length), 2); return h; })();
    return Buffer.concat([header, payload]);
  };
  const finish = () => {
    if (closed) return;
    closed = true;
    for (const listener of closeListeners) { try { listener(); } catch { /* never breaks the close */ } }
  };
  const close = (code = 1000) => {
    if (closed) return;
    const payload = Buffer.alloc(2); payload.writeUInt16BE(code);
    try { socket.end(frame(8, payload)); } catch { /* already gone */ }
    finish();
  };
  const fail = (code) => { close(code); socket.destroy(); };
  const write = (data) => {
    if (closed || socket.destroyed) return false;
    if (socket.writableLength > maxBuffered) { fail(1008); return false; }
    return socket.write(data);
  };
  const read = () => {
    while (!closed) {
      if (buffer.length < 2) return;
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (buffer.length < 10) return; const big = buffer.readBigUInt64BE(2); if (big > BigInt(MAX_MESSAGE)) { fail(1009); return; } length = Number(big); offset = 10; }
      // A client always masks (RFC 6455 5.1); a control frame is whole and short (5.5).
      if (!masked || length > MAX_MESSAGE) { fail(1002); return; }
      if (opcode >= 8 && (!fin || length > MAX_CONTROL)) { fail(1002); return; }
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buffer = buffer.subarray(offset + 4 + length);
      if (opcode === 8) { close(); socket.end(); return; }
      if (opcode === 9) { if (socket.writableLength < SOFT_BUFFERED) write(frame(10, payload)); continue; }
      if (opcode === 10) continue;
      if (opcode === 1 || opcode === 2) {
        if (parts) { fail(1002); return; }         // a new message before the last one ended
        parts = { type: opcode, chunks: [], bytes: 0, startedAt: now() };
      } else if (opcode !== 0 || !parts) { fail(1002); return; }   // a continuation with nothing to continue
      parts.chunks.push(payload);
      parts.bytes += payload.length;
      if (parts.bytes > MAX_MESSAGE || parts.chunks.length > MAX_FRAGMENTS || now() - parts.startedAt > ASSEMBLY_MS) { fail(1009); return; }
      if (!fin) continue;
      const whole = Buffer.concat(parts.chunks);
      const message = parts.type === 1 ? whole.toString("utf8") : whole;
      parts = null;
      for (const listener of messageListeners) { try { listener(message); } catch { /* a listener never breaks the socket */ } }
    }
  };
  socket.on("data", (chunk) => { buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk; read(); });
  socket.on("close", finish);
  socket.on("error", () => socket.destroy());
  if (buffer.length) setImmediate(read);
  return {
    send(data) { return write(typeof data === "string" ? frame(1, Buffer.from(data, "utf8")) : frame(2, data)); },
    get buffered() { return socket.writableLength; },
    onMessage(listener) { messageListeners.add(listener); },
    onClose(listener) { closeListeners.add(listener); },
    close,
  };
}

// Review CS-F2: a socket is tied to a live session only if that session is still the open one once it is attached
// (a session closed between its authorization and here cut its sockets already, and would miss this one).
export function attachWhileOpen(manager, session, id, socket) {
  manager.attachSocket(session, socket);
  if (manager.isOpen(id)) return true;
  socket.destroy();
  return false;
}

// Keys whose CDP event needs a Windows key code (and the text some of them type).
const KEY_CODES = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Shift: 16, Control: 17, Alt: 18, Meta: 91, " ": 32, F4: 115 };
// phone-live-screen: only a letter or a digit is its own code; punctuation has the US keyboard's (a "." sent as 46 was
// Delete, and "." was lost from every typed address). Any other character types its text with no code.
const PUNCTUATION_CODES = { ";": 186, "=": 187, ",": 188, "-": 189, ".": 190, "/": 191, "`": 192, "[": 219, "\\": 220, "]": 221, "'": 222 };
const keyCodeOf = (key) => KEY_CODES[key] ?? PUNCTUATION_CODES[key]
  ?? (typeof key === "string" && /^[A-Za-z0-9]$/.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
const BUTTONS = new Set(["none", "left", "middle", "right"]);
const MOUSE_TYPES = new Set(["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"]);
const num = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const ALT = 1;

// Run in the isolated world (the page's own script cannot change what these see or answer). On the node under the
// pointer, or the focused element: the single-choice native select it belongs to, or null. A select with `multiple` or
// a size above 1 is a list on the page itself (no menu): it takes clicks as they are.
const SELECT_OF = `function () {
  const node = this.nodeType === 1 ? this : this.parentElement;
  const select = node && node.closest("select");
  if (!(select instanceof HTMLSelectElement) || select.multiple || select.size > 1 || select.disabled) return null;
  return select;
}`;
// The options as they stand (label, value, disabled), and whether the select is the focused element in its document.
const SELECT_STATE = `function (focus) {
  if (focus) this.focus();
  const options = Array.prototype.slice.call(this.options, 0, 500).map(function (option) {
    return { label: String(option.label || option.text || "").slice(0, 200), value: String(option.value).slice(0, 200), disabled: Boolean(option.disabled || (option.parentElement && option.parentElement.disabled)) };
  });
  return { selectedIndex: this.selectedIndex, options: options, focused: this.isConnected && this.ownerDocument.activeElement === this };
}`;
const optionsKey = (options) => JSON.stringify(options.map((o) => [o.label, o.value, o.disabled]));

// phone-live-screen: run in the isolated world of the top frame. Every text field in view (in the top document, its open
// shadow roots and its
// same-origin frames): where it is in the page's CSS pixels, its kind (the input's type, "textarea", "editable") and its
// autocomplete and inputmode words, and which one has focus. Never a value, a name or a label: nothing typed or shown in
// a field leaves the page this way.
const FIELDS = `(() => {
  const SKIP = new Set(["hidden", "checkbox", "radio", "submit", "button", "reset", "file", "image", "range", "color"]);
  const out = [];
  let focused = -1;
  // Review C2-2: each box keeps one number for as long as it lives (this world's own map; a page cannot see it), so the
  // viewer knows a new box from one that moved.
  const ids = globalThis.__tallisFieldIds || (globalThis.__tallisFieldIds = { map: new WeakMap(), next: 1 });
  // input-bridge: and back, from a number to its box (a fill names the box it is for); and each form's own number.
  if (!ids.boxes) { ids.boxes = new Map(); ids.forms = new WeakMap(); ids.nextForm = 1; }
  const idOf = (el) => { if (!ids.map.has(el)) { ids.map.set(el, ids.next); ids.boxes.set(ids.next, new WeakRef(el)); ids.next++; } return ids.map.get(el); };
  const formOf = (el) => { const form = el.form; if (!form) return 0; if (!ids.forms.has(form)) ids.forms.set(form, ids.nextForm++); return ids.forms.get(form); };
  const deep =(doc) => { let a = doc.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; };
  const kindOf = (el) => {
    if (el instanceof el.ownerDocument.defaultView.HTMLInputElement) { const t = (el.getAttribute("type") || "text").toLowerCase(); return SKIP.has(t) ? null : t; }
    if (el instanceof el.ownerDocument.defaultView.HTMLTextAreaElement) return "textarea";
    return el.isContentEditable ? "editable" : null;
  };
  const add = (el, ox, oy, view) => {
    if (out.length >= ${MAX_FIELDS} || out.some((f) => f.el === el)) return;
    const kind = kindOf(el);
    if (!kind || el.disabled || el.readOnly) return;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.right <= 0 || r.top >= view.innerHeight || r.left >= view.innerWidth) return;
    const style = view.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return;
    // input-bridge (NB4): whether the box Tab reaches next is a password box, in view or not (a sheet over the phone's
    // screen can leave it out of the list).
    const after = hasNext(el, view);
    out.push({ el, id: idOf(el), x: Math.round(r.left + ox), y: Math.round(r.top + oy), w: Math.round(r.width), h: Math.round(r.height), kind: kind.slice(0, 20),
      ac: String(el.getAttribute("autocomplete") || "").slice(0, 40), mode: String(el.getAttribute("inputmode") || "").slice(0, 20), next: Boolean(after), np: Boolean(after) && kindOf(after) === "password", fm: formOf(el) });
  };
  // native-browse: whether a box has another box after it in its form (a phone's keyboard then says Next and moves there,
  // as a phone's own browser does). Only boxes a person can type in and see.
  // Review (Codex) 2: Next sends Tab, so only where Tab lands on a box: the next element Tab reaches in the form (in the
  // document's order, no tab order of the page's own) must be a box; a button, a link or a select there keeps Go.
  const hasNext = (el, view) => {
    if (!el.form || kindOf(el) === "textarea" || el.tabIndex > 0) return false;
    const doc = el.ownerDocument;
    const walker = doc.createTreeWalker(el.form, view.NodeFilter.SHOW_ELEMENT);
    walker.currentNode = el;
    for (let n = 0, other = walker.nextNode(); other && n < 500; n++, other = walker.nextNode()) {
      if (other.tabIndex > 0) return false;
      const seen = other.getClientRects().length && view.getComputedStyle(other).visibility !== "hidden";
      if (other.tabIndex < 0 || other.disabled || !seen || other.inert) continue;
      return kindOf(other) && !other.readOnly ? other : false;
    }
    return false;
  };
  const visit = (doc, ox, oy, depth) => {
    const view = doc.defaultView;
    if (!view) return;
    // live-paste: the boxes inside open shadow roots too (sign-in widgets made of web components), so a phone's first tap
    // on one opens its keyboard. Closed roots stay unseen (this world cannot open them); a few levels deep at most.
    // Review (Codex): bounded work on a large page: at most 5000 elements looked at for shadow hosts in each read.
    let looked = 0;
    const scan = (root, level) => {
      for (const el of root.querySelectorAll("input, textarea, [contenteditable]")) add(el, ox, oy, view);
      if (level >= 4) return;
      for (const host of root.querySelectorAll("*")) {
        if (++looked > 5000 || out.length >= ${MAX_FIELDS}) return;
        if (host.shadowRoot) scan(host.shadowRoot, level + 1);
      }
    };
    scan(doc, 0);
    const active = deep(doc);
    if (active && active !== doc.body && kindOf(active)) { add(active, ox, oy, view); const at = out.findIndex((f) => f.el === active); if (at >= 0) focused = at; }
    // Focus inside a frame of another site (its document cannot be read from here): the frame itself, kind "frame".
    if (active && (active.tagName === "IFRAME" || active.tagName === "FRAME")) {
      let inner = null;
      try { inner = active.contentDocument; } catch (e) { inner = null; }
      if (!inner) {
        const r = active.getBoundingClientRect();
        out.push({ el: active, id: idOf(active), x: Math.round(r.left + ox), y: Math.round(r.top + oy), w: Math.round(r.width), h: Math.round(r.height), kind: "frame", ac: "", mode: "" });
        focused = out.length - 1;
      }
    }
    if (depth >= 2) return;
    for (const frame of doc.querySelectorAll("iframe, frame")) {
      let inner = null;
      try { inner = frame.contentDocument; } catch (e) { inner = null; }
      if (!inner) continue;
      const r = frame.getBoundingClientRect();
      visit(inner, ox + r.left + frame.clientLeft, oy + r.top + frame.clientTop, depth + 1);
    }
  };
  visit(document, 0, 0, 0);
  // cell-chromium (C2-4): read inside a frame, whether the top document's own read already holds this one (each frame
  // up to the top is of the top's site, at most two deep): then it is not read twice.
  let covered = true;
  for (let w = window, depth = 0; w !== w.top; w = w.parent) { if (!w.frameElement || ++depth > 2) { covered = false; break; } }
  // native-browse: the top page's zoom on a phone (a page with no viewport tag is shown whole, zoomed out): its scale and
  // where the part shown starts, so the fields are placed where they are seen and a tap reaches the page's own pixels.
  const vv = window === window.top && window.visualViewport ? [visualViewport.scale, visualViewport.offsetLeft, visualViewport.offsetTop] : null;
  return { focused, covered, vv, view: [innerWidth, innerHeight], fields: out.map(({ el, ...field }) => field) };
})()`;
// The focused field, back in view after the viewer got shorter (a phone's keyboard opened over the page).
// keyboard-cover (BUGS SH6): with the field, the page's next step (the button that sends its form, else the first button
// after it): both in view above the keyboard when they fit, else the field at the top. Nothing moves when both are seen
// already (the picture never moves under the finger, A2). A field in another site's frame is centred, as before.
export const FOCUSED_INTO_VIEW = `(() => {
  let a = document.activeElement;
  for (let i = 0; a && i < 8; i += 1) {
    const inner = a.shadowRoot && a.shadowRoot.activeElement || (() => { try { return a.contentDocument && a.contentDocument.activeElement; } catch (e) { return null; } })();
    if (!inner) break;
    a = inner;
  }
  if (!a || !(a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) return "none";
  if (a.ownerDocument !== document) { a.scrollIntoView({ block: "center", inline: "nearest" }); return "frame"; }
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  const BUTTONS = "button, input[type=submit], input[type=button], input[type=image], [role=button]";
  const isNext = (el) => el !== a && seen(el) && !el.disabled && !(el.tagName === "BUTTON" && el.type === "reset");
  const after = (el) => Boolean(a.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  let next = null;
  if (a.form) next = [...a.form.elements].find((el) => isNext(el) && el.matches("button:not([type]), button[type=submit], input[type=submit], input[type=image]")) || null;
  for (let box = a.parentElement, i = 0; !next && box && box !== document.documentElement && i < 6; box = box.parentElement, i += 1) {
    next = [...box.querySelectorAll(BUTTONS)].find((el) => after(el) && isNext(el)) || null;
  }
  const vv = window.visualViewport;
  const lo = (vv ? vv.offsetTop : 0) + 8, hi = (vv ? vv.offsetTop + vv.height : innerHeight) - 8;
  // How far to move so the box and its next step show between lo and hi: both when they fit (the least move), else the
  // box at the top (its own step first). 0: seen already.
  let fits = true;
  const need = (top0, bottom0) => {
    const f = a.getBoundingClientRect(), n = next ? next.getBoundingClientRect() : null;
    const top = n ? Math.min(f.top, n.top) : f.top, bottom = n ? Math.max(f.bottom, n.bottom) : f.bottom;
    if (top >= top0 && bottom <= bottom0) return 0;
    fits = bottom - top <= bottom0 - top0;
    return fits ? (bottom > bottom0 ? bottom - bottom0 : top - top0) : f.top - top0;
  };
  // Review (Codex): a sign-in panel that scrolls on its own is moved within its own clip first, then the page.
  let moved = false;
  for (let box = a.parentElement; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
    const y = getComputedStyle(box).overflowY;
    if (!((y === "auto" || y === "scroll") && box.scrollHeight > box.clientHeight + 1)) continue;
    const r = box.getBoundingClientRect();
    const by = need(Math.max(lo, r.top + 8), Math.min(hi, r.bottom - 8));
    if (by) { box.scrollBy({ top: by, behavior: "instant" }); moved = true; }
    break;
  }
  const by = need(lo, hi);
  if (by) { window.scrollBy({ top: by, behavior: "instant" }); moved = true; }
  if (!moved) return "seen";
  return fits ? (next ? "both" : "field") : "field-top";
})()`;
// input-bridge: the phone's own autofill (its password manager, its saved addresses) fills several boxes at once; each
// filled box's text is put into the page's box of that number: that box takes focus with its content selected, the text
// replaces it (Input.insertText, as a keyboard's text does), and focus goes back where it was, its caret too. Run in the
// isolated world of the top frame; answers whether the box is there and takes text. Never reads or returns a value.
const FILL_FOCUS = (id) => `(() => {
  const ids = globalThis.__tallisFieldIds;
  const ref = ids && ids.boxes && ids.boxes.get(${Number(id)});
  const el = ref && ref.deref();
  if (!el || !el.isConnected || el.disabled || el.readOnly) return false;
  const view = el.ownerDocument.defaultView;
  const box = el instanceof view.HTMLInputElement || el instanceof view.HTMLTextAreaElement;
  if (!box && !el.isContentEditable) return false;
  let a = document.activeElement;
  for (let i = 0; a && i < 8; i += 1) {
    const inner = a.shadowRoot && a.shadowRoot.activeElement || (() => { try { return a.contentDocument && a.contentDocument.activeElement; } catch (e) { return null; } })();
    if (!inner) break;
    a = inner;
  }
  let caret = null;
  try { caret = a && typeof a.selectionStart === "number" ? [a.selectionStart, a.selectionEnd, a.selectionDirection] : null; } catch (e) { caret = null; }
  ids.back = a && a !== el && a !== document.body ? { el: new WeakRef(a), caret } : null;
  el.focus({ preventScroll: true });
  const root = el.getRootNode();
  if (el.ownerDocument.activeElement !== el && !(root && root.activeElement === el)) return false;
  if (box) el.select();
  else { const range = el.ownerDocument.createRange(); range.selectNodeContents(el); const sel = view.getSelection(); sel.removeAllRanges(); sel.addRange(range); }
  return true;
})()`;
const FILL_STILL = (id) => `(() => {
  const ids = globalThis.__tallisFieldIds;
  const ref = ids && ids.boxes && ids.boxes.get(${Number(id)});
  const el = ref && ref.deref();
  if (!el || !el.isConnected) return false;
  const root = el.getRootNode();
  return el.ownerDocument.activeElement === el || Boolean(root && root.activeElement === el);
})()`;
const FILL_BACK = `(() => {
  const ids = globalThis.__tallisFieldIds;
  const back = ids && ids.back; if (ids) ids.back = null;
  const el = back && back.el.deref();
  if (!el || !el.isConnected) return;
  el.focus({ preventScroll: true });
  if (back.caret) { try { el.setSelectionRange(back.caret[0], back.caret[1], back.caret[2]); } catch (e) {} }
})()`;
// native-browse: the browser's own client hints (brands and their full versions), for its phone user agent.
const AGENT_HINTS = "navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(['fullVersionList']).then((v) => ({ brands: navigator.userAgentData.brands, full: v.fullVersionList })) : null";
// device-shape: the widest touch screen laid out as itself (a large tablet in landscape); wider ones are drawn scaled.
const MAX_TOUCH_WIDTH = 1600;
const clampInt = (value, low, high) => Math.min(high, Math.max(low, Math.round(value)));
const sameRect = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

// device-shape: the tab of `sessionId` is the desktop browser: its window size, no touch, its own user agent. A phone's
// override outlives the phone's session when the phone could not undo it (the cell server went down, the connection
// broke), and another session's plain clear does not undo it; an override this session sets and then clears does
// (probe, 2026-10-18).
async function desktopShape(cdp, sessionId) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: 0, mobile: false }, sessionId).catch(() => {});
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId).catch(() => {});
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId).catch(() => {});
  await cdp.send("Emulation.setUserAgentOverride", { userAgent: "" }, sessionId).catch(() => {});
}

// device-shape: every tab is the desktop browser again, for a computer that opens the live screen as a picture of the
// screen (vnc.html, no screencast session of its own).
export async function clearPhoneState(connect) {
  const cdp = await connect();
  try {
    const { targetInfos } = await cdp.send("Target.getTargets", {});
    for (const target of targetInfos ?? []) {
      if (target.type !== "page") continue;
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true }).catch(() => ({}));
      if (!sessionId) continue;
      await desktopShape(cdp, sessionId);
      await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
  } finally {
    try { cdp.close(); } catch { /* gone */ }
  }
}

// One viewer's screencast. `connect` opens a CDP connection to the browser (connectBrowser); `tab` answers the id of
// the tab to show; `may` is asked right before every input event, menu pick and dialog answer reaches the browser.
export class ScreencastSession {
  constructor({ socket, connect, tab, may, beforeEmulate = async () => {}, prompts = null, mobileAgent = false, maxKBps = 1200, maxInFlight = 3, now = () => Date.now(),
    timers = { setInterval, clearInterval, setTimeout, clearTimeout } }) {
    this.socket = socket;
    this.connect = connect;
    this.tab = tab;
    this.may = may;
    this.beforeEmulate = beforeEmulate;
    this.maxBytesPerMs = (maxKBps * 1024) / 1000;
    this.burst = maxKBps * 1024;
    this.maxInFlight = maxInFlight;
    this.now = now;
    this.timers = timers;
    this.cdp = null;
    this.targetId = null;
    this.sessionId = null;
    this.size = { width: 800, height: 600 };
    // phone-live-screen: { width, height, deviceScaleFactor } the tab lays out at while a phone views it, else null.
    this.device = null;
    // native-browse: whether a phone viewer's tab also says it is a phone (the cell's "mobile-agent" flag); the override.
    this.mobileAgent = mobileAgent;
    this.view = { s: 1, l: 0, t: 0 };
    this.agentOverride = undefined;
    // Review (Codex) 3: the scale of the frame last sent to the viewer (what the person sees and taps on), and the number
    // of the top document (a field read from an earlier one is dropped).
    this.frameScale = null;
    this.documents = 0;
    this.emulation = Promise.resolve();
    this.emulated = null;          // the tab session the override is on now, if any
    // device-shape: a viewer that said it is a computer (fine pointer), and the tab session it last cleared of another
    // viewer's leftover phone state (Chromium keeps a session's override after that session is gone).
    this.desktop = false;
    this.cleared = null;
    this.fieldsKey = "";
    this.fieldsTimer = null;
    this.focusKey = "";            // keyboard-cover: the focused box last seen, and the tallest phone height at its width
    this.tallest = null;
    this.lastPress = null;         // the person's last press on the page (page pixels), and the box moves made lately
    this.intoViewAt = [];
    this.fieldsAt = 0;
    this.frames = 0;
    this.stopped = false;
    this.tabTimer = null;
    this.switching = Promise.resolve();
    this.inbox = Promise.resolve();
    this.queued = 0;
    // Flow: frames sent and not yet drawn by the viewer; the frame waiting to go; the byte budget; the quality step.
    this.inFlight = 0;
    this.held = null;
    this.heldTimer = null;
    this.tokens = this.burst;
    this.tokensAt = now();
    this.step = 0;
    this.stepAt = 0;
    this.slowAt = 0;
    // The menu and the dialog the viewer is showing (at most one of each); the isolated world of each frame.
    this.select = null;
    this.dialog = null;
    this.swallowRelease = false;
    this.ids = 0;
    this.worlds = new Map();
    // cell-chromium (C2-4): the tab's frames that run in a process of their own (another site): their CDP session ->
    // frame id; and each frame's number for its field ids.
    this.children = new Map();
    this.frameNumbers = new Map();
    // cell-chromium (QW11): { screen: xScreen(), area: async () => where the window's page is on the screen } or null;
    // the prompt the viewer is shown ({ id, rect on the screen, key }); when the page last painted.
    this.prompts = prompts;
    this.prompt = null;
    this.promptWork = Promise.resolve();
    this.promptLooking = false;
    this.promptArea = null;
    this.paintedAt = 0;
    // input-bridge (NB1, NB3): screencast frames seen, and the timer that sends the tab's picture when none comes.
    this.castFrames = 0;
    this.freshTimer = null;
  }

  get quality() { return QUALITIES[this.step]; }

  async start() {
    // Review CS-F3: the viewer may leave while the browser connection opens; nothing is kept for a closed viewer.
    this.socket.onClose(() => this.stop());
    this.socket.onMessage((message) => this.receive(message));
    const cdp = await this.connect();
    if (this.stopped) { try { cdp.close(); } catch { /* gone */ } return; }
    this.cdp = cdp;
    cdp.onEvent((message) => this.onCdp(message));
    cdp.onClose(() => this.stop());
    await this.follow();
    if (this.stopped) return;
    this.tabTimer = this.timers.setInterval(() => { void this.release(); void this.follow(); this.scheduleFields(); void this.checkPrompt(); }, TAB_CHECK_MS);
    this.tabTimer.unref?.();
  }

  // Review CS-F7: a drawn-frame ack is taken at once (it never waits behind input); everything else is handled one at a
  // time, in order (a release never overtakes its press), and a viewer that queues more than MAX_QUEUED is cut off.
  receive(message) {
    if (this.stopped || typeof message !== "string") return;
    if (message === '{"type":"ack"}') { this.inFlight = Math.max(0, this.inFlight - 1); this.trySend(); return; }
    if (this.queued >= MAX_QUEUED) { this.socket.close(1008); this.stop(); return; }
    this.queued += 1;
    this.inbox = this.inbox.then(() => this.onViewer(message)).catch(() => {}).finally(() => { this.queued -= 1; });
  }

  // The tab in front changes (a link opened a tab, the customer picked another): the screencast moves with it.
  follow() {
    this.switching = this.switching.then(async () => {
      if (this.stopped) return;
      let targetId = null;
      try { targetId = await this.tab(); } catch { return; }
      if (this.stopped || !targetId) return;
      // bug-live-screen-frozen-other-tab (BUGS FS-4): a tab made in the background is first in Chromium's order, so it is
      // the cell's front while Chromium still shows the other; a hidden tab paints no frames and the picture froze on the
      // last tab's. The screen shows what it casts: the tab comes to the front in Chromium (which tab is shown only; never
      // a page's content or its focus), under the pane rules (the verifier: never while a run drives, where it could hide
      // the agent's working tab). A tab followed while a run drove comes forward at the first tick after; a failed step
      // is tried again at the next.
      if (targetId !== this.activated && this.may()) {
        try { await this.cdp.send("Target.activateTarget", { targetId }); this.activated = targetId; } catch { /* the next tick */ }
      }
      if (this.stopped || targetId === this.targetId) return;
      await this.detach();
      const { sessionId } = await this.cdp.send("Target.attachToTarget", { targetId, flatten: true });
      if (this.stopped) { await this.cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {}); return; }
      this.targetId = targetId;
      this.sessionId = sessionId;
      // Dialog events come with the Page domain.
      await this.cdp.send("Page.enable", {}, sessionId).catch(() => {});
      // C2-4: a frame of another site runs in its own process, with its own CDP session; attached here to read its fields.
      await this.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "iframe" }] }, sessionId).catch(() => {});
      this.fieldsKey = "";
      this.view = { s: 1, l: 0, t: 0 };
      await this.emulate();
      // Initial size may precede attachment. Arm recovery before cast so even a
      // frame arriving during its reply prevents a second picture.
      this.freshen();
      await this.cast();
      this.socket.send(JSON.stringify({ type: "tab", targetId }));
    }).catch(() => {});
    return this.switching;
  }

  // phone-live-screen: the tab lays out at the phone's size while this viewer holds it (only while the pane rules allow:
  // never under a run). Answers whether it did.
  // Review (Codex) 1, native-browse: setting the phone state up and taking it down run one at a time, so a run that takes
  // the browser while it is being set up never keeps any of it (the rules are asked again once it is set; else undone).
  serialEmulation(work) {
    const next = this.emulation.then(work, work);
    this.emulation = next.catch(() => {});
    return next;
  }

  emulate() { return this.serialEmulation(() => this.emulateNow()); }

  async emulateNow() {
    if (!this.sessionId || this.stopped || !this.may()) return false;
    const sessionId = this.sessionId;
    if (!this.device) {
      // device-shape: a computer takes the tab: the desktop browser, even after a phone that could not undo its own.
      if (this.desktop && this.cleared !== sessionId) {
        this.cleared = sessionId;
        await desktopShape(this.cdp, sessionId);
      }
      return false;
    }
    // live-gaps (QW17): the window's bars are read while the tab is still its own size (BrowserWindows.learnBars).
    if (this.emulated !== sessionId) await this.beforeEmulate().catch(() => {});
    if (sessionId !== this.sessionId || this.stopped || !this.may()) return false;
    // native-browse (direction a): the tab is a phone while a phone holds it: a mobile viewport (the page's own viewport
    // tag is used, as on the phone), touch (pointer: coarse, touch points), so sites lay out their phone pages. With the
    // cell's "mobile-agent" flag the browser also says it is a phone (user agent and its hints). Only on this viewer's
    // session; the agent's own runs keep the desktop browser (cleared in unemulate).
    await this.cdp.send("Emulation.setDeviceMetricsOverride", { ...this.device, mobile: true }, sessionId).catch(() => {});
    this.cleared = null;   // device-shape (review, Codex 5): a computer taking this tab later clears it again
    if (this.emulated !== sessionId) {
      await this.cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId).catch(() => {});
      const agent = this.mobileAgent ? await this.phoneAgent(sessionId) : null;
      if (agent) await this.cdp.send("Emulation.setUserAgentOverride", agent, sessionId).catch(() => {});
    }
    this.emulated = sessionId;
    if (sessionId !== this.sessionId || this.stopped || !this.may()) { this.emulated = null; await this.unemulate(sessionId); return false; }
    return true;
  }

  // The browser's own user agent as a phone's (the same engine and version, an Android phone's platform), with its
  // client hints; null when the browser does not say. Read once per viewer.
  async phoneAgent(sessionId) {
    if (this.agentOverride !== undefined) return this.agentOverride;
    this.agentOverride = null;
    try {
      const { userAgent } = await this.cdp.send("Browser.getVersion", {});
      // In the isolated world: the page cannot change what is read.
      const answer = await this.inWorld(await this.mainFrame(sessionId), sessionId, (contextId) => this.cdp.send("Runtime.evaluate", { contextId, expression: AGENT_HINTS, awaitPromise: true, returnByValue: true }, sessionId));
      const hints = answer?.result?.value;
      if (typeof userAgent !== "string" || !/\) AppleWebKit\//.test(userAgent)) return null;
      const phoneUa = userAgent.replace(/^Mozilla\/5\.0 \([^)]*\)/, "Mozilla/5.0 (Linux; Android 10; K)").replace(/HeadlessChrome\//, "Chrome/").replace(/ Safari\//, " Mobile Safari/");
      const brands = (list) => (Array.isArray(list) ? list : []).slice(0, 6).map((b) => ({ brand: String(b?.brand ?? "").slice(0, 40), version: String(b?.version ?? "").slice(0, 40) }));
      this.agentOverride = { userAgent: phoneUa, platform: "Linux armv81",
        userAgentMetadata: { brands: brands(hints?.brands), fullVersionList: brands(hints?.full), platform: "Android", platformVersion: "10.0.0", architecture: "", model: "K", mobile: true } };
    } catch { /* the desktop agent stays */ }
    return this.agentOverride;
  }

  // The tab is the agent's desktop browser again: its own size, no touch, its own user agent.
  async unemulate(sessionId) {
    await this.cdp?.send("Emulation.clearDeviceMetricsOverride", {}, sessionId).catch(() => {});
    await this.cdp?.send("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId).catch(() => {});
    if (this.agentOverride) await this.cdp?.send("Emulation.setUserAgentOverride", { userAgent: "" }, sessionId).catch(() => {});
  }

  // Review C1-1: the pane rules say no while this viewer is still connected (a run took the browser): the tab is its own
  // size again at once, not only when the viewer leaves. Asked on every tab check and every refused event.
  release() {
    return this.serialEmulation(async () => {
      const sessionId = this.emulated;
      if (!sessionId || this.may()) return;
      this.emulated = null;
      await this.unemulate(sessionId);
    });
  }

  // Where the text fields are now, sent to the viewer when it changed: soon after the page paints, and on the tab timer.
  scheduleFields() {
    if (this.stopped || !this.sessionId || this.fieldsTimer !== null) return;
    const wait = Math.max(0, this.fieldsAt + FIELDS_MS - this.now());
    this.fieldsTimer = this.timers.setTimeout(() => { this.fieldsTimer = null; void this.sendFields(); }, wait);
    this.fieldsTimer.unref?.();
  }

  keyboardUp() { return this.device !== null && this.tallest !== null && this.tallest.width === this.device.width && this.tallest.height - this.device.height >= KEYBOARD_MIN; }

  async focusedIntoView(sessionId) {
    await this.inWorld(await this.mainFrame(sessionId), sessionId, (contextId) =>
      // Review C2-5: a scroll changes the page; the pane rules are asked in the same turn as the call.
      this.may() ? this.cdp.send("Runtime.evaluate", { contextId, expression: FOCUSED_INTO_VIEW }, sessionId) : null).catch(() => {});
  }

  async sendFields() {
    const sessionId = this.sessionId, documents = this.documents;
    if (this.stopped || !sessionId) return;
    this.fieldsAt = this.now();
    let value = null;
    try {
      const answer = await this.inWorld(await this.mainFrame(sessionId), sessionId, (contextId) =>
        this.cdp.send("Runtime.evaluate", { contextId, expression: FIELDS, returnByValue: true }, sessionId));
      value = answer?.result?.value;
    } catch { return; }
    if (this.stopped || sessionId !== this.sessionId || documents !== this.documents || !value || !Array.isArray(value.fields)) return;
    const clean = (list) => list.slice(0, MAX_FIELDS).filter((f) => [f?.x, f?.y, f?.w, f?.h].every(Number.isFinite)).map((f) => ({
      id: Number.isInteger(f.id) ? f.id : 0, x: f.x, y: f.y, w: f.w, h: f.h, kind: String(f.kind ?? "text").slice(0, 20), ac: String(f.ac ?? "").slice(0, 40), mode: String(f.mode ?? "").slice(0, 20), ...(f.next === true ? { next: true } : {}), ...(f.np === true ? { np: true } : {}),
      ...(Number.isInteger(f.fm) && f.fm > 0 && f.fm < FRAME_IDS ? { fm: f.fm } : {}) }));
    let fields = clean(value.fields);
    let focused = Number.isInteger(value.focused) && value.focused < fields.length ? value.focused : -1;
    if (this.device) ({ fields, focused } = await this.withFrameFields(fields, focused, sessionId, clean));
    if (this.stopped || sessionId !== this.sessionId || documents !== this.documents) return;
    const vv = Array.isArray(value.vv) && value.vv.length === 3 && value.vv.every(Number.isFinite) && value.vv[0] > 0.05 && value.vv[0] <= 10 ? value.vv : [1, 0, 0];
    this.view = { s: vv[0], l: vv[1], t: vv[2] };
    const { s, l, t } = this.view;
    if (s !== 1 || l !== 0 || t !== 0) fields = fields.map((f) => ({ ...f, x: Math.round((f.x - l) * s), y: Math.round((f.y - t) * s), w: Math.round(f.w * s), h: Math.round(f.h * s) }));
    // input-bridge (review (Codex) 2): the list names its document; a fill for another document's boxes is dropped.
    // keyboard-cover (SH6): the page moved the focus to another box while the phone's keyboard is up (its next step, the
    // keyboard's Next): that box and its next button are brought into view above the keyboard too.
    // Review (Codex): not when the person's own last tap is on that box (their finger is there: the picture never moves
    // under it, A2), and at most a few moves in a while (a page that moves its focus on a scroll never loops).
    const focusKey = focused >= 0 ? `${documents}:${fields[focused].id}:${fields[focused].kind}` : "";
    if (focusKey !== this.focusKey) {
      const was = this.focusKey, box = focused >= 0 ? fields[focused] : null, press = this.lastPress;
      const tapped = box && press && this.now() - press.at < TAPPED_MS && press.x >= box.x - 4 && press.x <= box.x + box.w + 4 && press.y >= box.y - 4 && press.y <= box.y + box.h + 4;
      this.intoViewAt = this.intoViewAt.filter((at) => this.now() - at < INTO_VIEW_WINDOW_MS);
      this.focusKey = focusKey;
      // The boxes just read are where they were before the move: read them again (the next look, FIELDS_MS on).
      if (was && focusKey && !tapped && this.intoViewAt.length < INTO_VIEW_MAX && this.keyboardUp()) {
        this.intoViewAt.push(this.now());
        await this.focusedIntoView(sessionId);
        this.scheduleFields();
        return;
      }
    }
    const key = JSON.stringify([documents, focused, fields]);
    if (key === this.fieldsKey) return;
    this.fieldsKey = key;
    this.focusedBox = focused >= 0;
    this.socket.send(JSON.stringify({ type: "fields", doc: documents, focused, fields }));
  }

  // C2-4 (review C1-6 left a plain typing bar): the text fields inside the frames of other sites, where the top
  // document cannot look, read in each frame's own isolated world and placed in the page by the frame's box. A box in
  // such a frame is then a box like any other (a tap opens the phone's keyboard for its kind; a password box is a
  // password field, so the phone's password manager fills it). Focus inside a frame (the top read says "frame") is
  // followed into the frame whose box it is; when no read frame holds it, the typing bar stays as the way in.
  async withFrameFields(fields, focused, sessionId, clean) {
    const frames = [];
    try {
      const { frameTree } = await this.cdp.send("Page.getFrameTree", {}, sessionId);
      const walk = (node, depth) => { for (const child of node.childFrames ?? []) { frames.push({ frameId: child.frame.id, session: sessionId }); if (depth < 2) walk(child, depth + 1); } };
      walk(frameTree, 0);
    } catch { return { fields, focused }; }
    for (const [session, frameId] of this.children) frames.push({ frameId, session });
    const read = [];
    for (const frame of frames) {
      if (read.length >= MAX_FRAMES || this.stopped || sessionId !== this.sessionId) break;
      try {
        // Where the frame's content sits in the page (its element lives in the tab's own process).
        const { backendNodeId } = await this.cdp.send("DOM.getFrameOwner", { frameId: frame.frameId }, sessionId);
        const { model } = await this.cdp.send("DOM.getBoxModel", { backendNodeId }, sessionId);
        const [cx, cy, cx2, , , , , cy4] = model.content, [bx, by, bx2, , , by2] = model.border;
        if (model.width < 2 || model.height < 2) continue;
        const answer = await this.inWorld(frame.frameId, frame.session, (contextId) =>
          this.cdp.send("Runtime.evaluate", { contextId, expression: FIELDS, returnByValue: true }, frame.session));
        const value = answer?.result?.value;
        if (!value || value.covered || !Array.isArray(value.fields)) continue;
        if (!this.frameNumbers.has(frame.frameId)) this.frameNumbers.set(frame.frameId, this.frameNumbers.size + 1);
        const base = this.frameNumbers.get(frame.frameId) * FRAME_IDS;
        // Review (Codex) 5: a frame the page scales (a CSS transform) shows its fields at that scale.
        const [vw, vh] = Array.isArray(value.view) ? value.view : [];
        const sx = vw > 0 ? (cx2 - cx) / vw : 1, sy = vh > 0 ? (cy4 - cy) / vh : 1;
        if (!(sx > 0.05 && sx < 20 && sy > 0.05 && sy < 20)) continue;
        const own = clean(value.fields).map((f) => ({ ...f, id: f.id > 0 && f.id < FRAME_IDS ? base + f.id : 0, ...(f.fm ? { fm: base + f.fm } : {}),
          x: Math.round(cx + f.x * sx), y: Math.round(cy + f.y * sy), w: Math.round(f.w * sx), h: Math.round(f.h * sy) }));
        read.push({ box: { x: bx, y: by, w: bx2 - bx, h: by2 - by }, fields: own, focused: Number.isInteger(value.focused) && value.focused < own.length ? value.focused : -1 });
      } catch { /* gone, hidden, or navigating: read again next time */ }
    }
    if (!read.length) return { fields, focused };
    // Follow focus from the top through each frame whose box is the focused "frame" (a frame in a frame included).
    const near = (a, b) => Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.w - b.w) <= 2 && Math.abs(a.h - b.h) <= 2;
    let at = focused >= 0 && fields[focused].kind === "frame" ? fields[focused] : null;
    let focus = at ? at : focused >= 0 ? fields[focused] : null;
    for (let hops = 0; at && hops < read.length; hops += 1) {
      const holder = read.find((r) => near(r.box, at));
      if (!holder) break;
      const inner = holder.focused >= 0 ? holder.fields[holder.focused] : null;
      focus = inner;
      at = inner && inner.kind === "frame" ? inner : null;
    }
    // A frame placeholder another read stands for is dropped; one nothing could read stays (its bar).
    const standsFor = (f) => f.kind === "frame" && read.some((r) => near(r.box, f));
    const all = [...fields, ...read.flatMap((r) => r.fields)].filter((f) => f === focus || !standsFor(f)).slice(0, MAX_FIELDS);
    return { fields: all, focused: focus ? all.indexOf(focus) : -1 };
  }

  // QW11: what the browser draws over the page now, while a phone holds the tab at its size (then the page is drawn 1
  // to 1 at the window's top left): { rect on the screen, picture } or null. The screen is read twice around the page's
  // own picture, so a page that moves meanwhile is not taken for a prompt.
  async seePrompt(sessionId) {
    const device = this.device;
    if (!this.prompts || !device || this.emulated !== sessionId) return null;
    if (!this.promptArea || this.now() - this.promptArea.at > PROMPT_AREA_MS) this.promptArea = { at: this.now(), rect: await this.prompts.area() };
    const area = this.promptArea.rect;
    if (!area) return null;
    const x = Math.max(0, Math.round(area.x)), y = Math.max(0, Math.round(area.y));
    const width = Math.round(area.x + area.width) - x, height = Math.round(area.y + area.height) - y;
    if (width < 64 || height < 64) return null;
    const before = await this.prompts.screen.grab(x, y, width, height);
    // Compare the same visible pixels as X. A page without a viewport tag is zoomed out: device.width
    // layout pixels capture only a magnified corner, which looks like a native prompt over the real page (FS6).
    const { cssVisualViewport: vv } = await this.cdp.send("Page.getLayoutMetrics", {}, sessionId);
    if (!(vv?.clientWidth > 0 && vv?.clientHeight > 0 && vv?.scale > 0)) return null;
    const shot = await this.cdp.send("Page.captureScreenshot", { format: "png", clip: {
      x: num(vv.pageX), y: num(vv.pageY), width: vv.clientWidth, height: vv.clientHeight,
      scale: vv.scale / device.deviceScaleFactor,
    } }, sessionId);
    const after = await this.prompts.screen.grab(x, y, width, height);
    const found = findPrompt({ before, after, page: decodePng(Buffer.from(shot.data, "base64")) });
    if (!found) return null;
    const picture = crop(after, found);
    const key = createHash("sha256").update(picture.rgb).digest("hex");
    // A point of the screen: whether the prompt itself is there, and the colour seen there now.
    const at = (sx, sy) => ({ covers: found.covers(sx - x, sy - y), colour: colourAt(after, sx - x, sy - y) });
    return { rect: { x: x + found.x, y: y + found.y, w: found.w, h: found.h }, picture, key, at };
  }

  // Looked for once a second while the page paints (and a few seconds after), and while a prompt shows; the viewer gets
  // its picture when it comes or changes, and word when it is gone.
  // Review (Codex) 6: the looks and the customer's taps take turns (a tap waits for a look under way, never dropped).
  promptTurn(work) {
    const turn = this.promptWork.then(work).catch(() => {});
    this.promptWork = turn;
    return turn;
  }

  checkPrompt() {
    if (!this.prompts || this.stopped || this.promptLooking) return this.promptWork;
    this.promptLooking = true;
    return this.promptTurn(async () => {
      try { await this.lookForPrompt(); } finally { this.promptLooking = false; }
    });
  }

  async lookForPrompt() {
    const sessionId = this.sessionId;
    if (this.stopped) return;
    if (!sessionId || !this.device || this.emulated !== sessionId || !this.may()) { this.closePrompt(); return; }
    if (!this.prompt && this.now() - this.paintedAt > PROMPT_LOOK_MS) return;
    let found = null;
    try { found = await this.seePrompt(sessionId); } catch { return; }   // the screen or the page did not answer: next time
    if (this.stopped || sessionId !== this.sessionId) return;
    if (!found) { this.closePrompt(); return; }
    this.showPrompt(found);
  }

  // Review (Codex) 1: each picture the viewer is shown has its own id; a tap names the picture it was made on.
  showPrompt(found) {
    const same = this.prompt && this.prompt.key === found.key && sameRect(this.prompt.rect, found.rect);
    if (same) return;
    this.closePrompt();
    this.prompt = { id: ++this.ids, rect: found.rect, key: found.key };
    this.socket.send(JSON.stringify({ type: "prompt", id: this.prompt.id, width: found.rect.w, height: found.rect.h, png: encodePng(found.picture).toString("base64") }));
  }

  closePrompt() {
    if (!this.prompt) return;
    this.socket.send(JSON.stringify({ type: "prompt_closed", id: this.prompt.id }));
    this.prompt = null;
  }

  // The customer's tap on the prompt's picture (its pixels): one click at that point of the screen, only when the prompt
  // is still there, the point well inside it, and the pane rules allow it at that moment.
  // It is the same picture at the same place as the one tapped (else the viewer is shown the new one and nothing is
  // clicked); the point is on the prompt itself, not just in its box; the clicking process sees the same colour there
  // right before it clicks (review (Codex) 3).
  tapPrompt(input, sessionId) {
    return this.promptTurn(async () => {
      const prompt = this.prompt;
      if (!prompt || input.id !== prompt.id) return;
      const px = num(input.x, -1), py = num(input.y, -1);
      if (px < 0 || py < 0 || px >= prompt.rect.w || py >= prompt.rect.h) return;
      const x = Math.round(prompt.rect.x + px), y = Math.round(prompt.rect.y + py);
      let now = null;
      try { now = await this.seePrompt(sessionId); } catch { return; }
      if (this.stopped || sessionId !== this.sessionId) return;
      if (!now) { this.closePrompt(); return; }
      if (now.key !== prompt.key || !sameRect(now.rect, prompt.rect)) { this.showPrompt(now); return; }
      const inside = x >= now.rect.x + PROMPT_EDGE && y >= now.rect.y + PROMPT_EDGE && x < now.rect.x + now.rect.w - PROMPT_EDGE && y < now.rect.y + now.rect.h - PROMPT_EDGE;
      const there = now.at(x, y);
      if (!inside || !there.covers || !this.may()) return;
      if (await this.prompts.screen.click(x, y, there.colour)) this.paintedAt = this.now();
      await this.lookForPrompt();
    });
  }

  async cast() {
    if (!this.sessionId) return;
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: this.quality, maxWidth: this.size.width, maxHeight: this.size.height, everyNthFrame: 1 }, this.sessionId);
  }

  async recast() {
    if (!this.sessionId) return;
    await this.cdp.send("Page.stopScreencast", {}, this.sessionId).catch(() => {});
    this.dropHeld();
    await this.cast().catch(() => {});
    this.freshen();
  }

  // input-bridge (BUGS NB1, NB3 on the founder's phone): Chromium sends a screencast frame only when the page paints. A new size
  // (the phone's keyboard opened or closed) paints the page before the screencast starts again, so no frame came until
  // the next touch: the phone showed a grey screen, or the last frame stretched to the new size with the boxes' places
  // off, so a tap on a box missed it. When no frame comes soon after a new start, the tab's picture as it is now is sent.
  freshen() {
    if (this.freshTimer) this.timers.clearTimeout(this.freshTimer);
    const sessionId = this.sessionId, painted = this.castFrames;
    this.freshTimer = this.timers.setTimeout(() => {
      this.freshTimer = null;
      if (this.stopped || sessionId !== this.sessionId || this.castFrames !== painted) return;
      void this.freshFrame(sessionId, painted).catch(() => {});
    }, FRESH_MS);
    this.freshTimer.unref?.();
  }

  // FS-7: `painted` null takes the still whatever painted since (the sharp still after typing); `quality` its JPEG quality.
  async freshFrame(sessionId, painted, quality = this.quality) {
    const device = this.device, size = this.size;
    const { cssVisualViewport: vv = {}, cssLayoutViewport: lv = {} } = await this.cdp.send("Page.getLayoutMetrics", {}, sessionId);
    if (this.device !== device || this.size !== size) return;
    // Only the part of the page that is seen (the visual viewport), as a screencast frame shows it: a picture of the whole
    // window would be drawn as a thumbnail (NB1 on the founder's phone).
    const clip = num(vv.clientWidth) > 0 && num(vv.clientHeight) > 0 ? { x: num(vv.pageX), y: num(vv.pageY), width: vv.clientWidth, height: vv.clientHeight, scale: 1 } : undefined;
    const shot = await this.cdp.send("Page.captureScreenshot", { format: "jpeg", quality, ...(clip ? { clip } : {}) }, sessionId);
    if (this.stopped || sessionId !== this.sessionId || (painted !== null && this.castFrames !== painted) || this.device !== device || this.size !== size || typeof shot?.data !== "string") return false;
    const width = device?.width ?? Math.round(num(lv.clientWidth, size.width));
    const height = device?.height ?? Math.round(num(lv.clientHeight, size.height));
    const still = { data: shot.data, metadata: { deviceWidth: width, deviceHeight: height, pageScaleFactor: num(vv.scale, 1), offsetTop: 0, scrollOffsetX: num(vv.pageX), scrollOffsetY: num(vv.pageY) },
      frameId: null, sessionId, arrivedAt: this.now(), ...(quality !== this.quality ? { q: quality } : {}) };
    // FS-7 (the verifier: a quality change's still cut the sharp one short): an ordinary still during the hold is kept aside.
    if (quality !== SHARP_QUALITY && this.holding()) { this.deferred = still; return true; }
    if (this.held) this.ackChrome(this.held);
    this.held = still;
    this.trySend();
    return true;
  }

  // FS-7: an input from the viewer (a key, text, a fill): the quality comes up to the typing floor at once, and a sharp
  // still follows once the keys pause.
  typed() {
    const now = this.now();
    this.typedAt = now;
    this.endHold();
    if (this.step > TYPING_FLOOR_STEP) { this.step = TYPING_FLOOR_STEP; this.stepAt = now; void this.recast(); }
    if (this.sharpTimer) this.timers.clearTimeout(this.sharpTimer);
    const sessionId = this.sessionId, at = now;
    this.sharpTimer = this.timers.setTimeout(() => {
      this.sharpTimer = null;
      if (this.stopped || sessionId !== this.sessionId || this.typedAt !== at) return;
      // Held from the moment it is taken: a caret's frame never takes its place before it goes, nor for a while after.
      this.sharpUntil = this.now() + SHARP_AFTER_MS + SHARP_HOLD_MS;
      // The still waits its turn on a slow link: the hold runs from when it goes (trySend, holdFrom), never from when it
      // was taken (the verifier's re-check: behind slow acks it showed for about 1 s); at most SHARP_QUEUED_MS queued.
      this.sharpTaking = true;
      void this.freshFrame(sessionId, null, SHARP_QUALITY).then((queued) => {
        this.sharpTaking = false;
        if (!queued) { this.endHold(); return; }
        if (this.held?.q === SHARP_QUALITY) this.sharpUntil = this.now() + SHARP_QUEUED_MS;
      }, () => { this.sharpTaking = false; this.endHold(); });
    }, SHARP_AFTER_MS);
    this.sharpTimer.unref?.();
  }

  // FS-7: whether frames wait on the sharp still: while it is being taken, while it waits its turn, and its hold after it
  // went. A still that is gone (a new size or tab restarts the stream and drops it: the verifier's last re-check, a 10 s
  // freeze) holds nothing: the hold ends at once and the frame kept aside goes.
  holding() {
    if (!(this.sharpUntil > this.now())) return false;
    if (this.sharpTaking || this.held?.q === SHARP_QUALITY || this.holdTimer) return true;
    this.endHold();
    return false;
  }

  // FS-7: the sharp still went to the viewer: the hold runs SHARP_HOLD_MS from now.
  holdFrom(now) {
    this.sharpUntil = now + SHARP_HOLD_MS;
    if (this.holdTimer) this.timers.clearTimeout(this.holdTimer);
    this.holdTimer = this.timers.setTimeout(() => { this.holdTimer = null; this.endHold(); }, SHARP_HOLD_MS);
    this.holdTimer.unref?.();
  }

  // FS-7: the hold ends (its time, any input, a new page): the newest frame kept aside during it goes now.
  endHold() {
    this.sharpUntil = 0;
    if (this.holdTimer) { this.timers.clearTimeout(this.holdTimer); this.holdTimer = null; }
    const kept = this.deferred;
    this.deferred = null;
    if (!kept || this.stopped || kept.sessionId !== this.sessionId) return;
    if (this.held) this.ackChrome(this.held);
    // As new: it waited on the hold, not on the link (the re-check: else a fast link stepped down after every still).
    this.held = { ...kept, arrivedAt: this.now() };
    this.trySend();
  }

  async detach() {
    this.dropHeld();
    // FS-7 (the verifier's tab-switch case): leaving a tab ends the sharp still's hold; nothing kept from it is sent.
    this.sharpUntil = 0;
    this.deferred = null;
    if (this.holdTimer) { this.timers.clearTimeout(this.holdTimer); this.holdTimer = null; }
    this.closeMenu();
    this.closePrompt();
    this.closeDialog();
    this.worlds.clear();
    this.frameNumbers.clear();
    const children = [...this.children.keys()];
    this.children.clear();
    if (!this.sessionId) return;
    const sessionId = this.sessionId;
    for (const child of children) await this.cdp.send("Target.detachFromTarget", { sessionId: child }).catch(() => {});
    this.sessionId = null;
    this.targetId = null;
    await this.cdp.send("Runtime.releaseObjectGroup", { objectGroup: PROBE }, sessionId).catch(() => {});
    // phone-live-screen: the tab goes back to its own size (Chromium keeps the override after the session detaches).
    await this.serialEmulation(async () => { if (this.emulated === sessionId) { this.emulated = null; await this.unemulate(sessionId); } });
    await this.cdp.send("Page.stopScreencast", {}, sessionId).catch(() => {});
    await this.cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }

  onCdp(message) {
    if (this.stopped || message.sessionId !== this.sessionId) return;
    if (message.method === "Target.attachedToTarget") {
      const { sessionId, targetInfo } = message.params ?? {};
      if (targetInfo?.type === "iframe") this.children.set(sessionId, targetInfo.targetId);
      return;
    }
    if (message.method === "Target.detachedFromTarget") { this.children.delete(message.params?.sessionId); return; }
    // Review (Codex) 3: a new top document: the last one's zoom and field places are no longer it.
    if (message.method === "Page.frameNavigated" && !message.params?.frame?.parentId) {
      this.documents += 1; this.view = { s: 1, l: 0, t: 0 };
      // KC1: discard the previous page's password advice before the new page's first picture.
      this.fieldsKey = "";
      this.socket.send(JSON.stringify({ type: "fields", doc: this.documents, focused: -1, fields: [], pending: true }));
      this.endHold();   // FS-7: a new page is never held behind the last one's still
    }
    if (message.method === "Page.screencastFrame") {
      const { data, metadata, sessionId: frameId } = message.params;
      // FS-7: while the sharp still after typing holds, Chromium's frames (a blinking caret) are taken and kept aside: the
      // newest goes when the hold ends (the verifier: dropped ones froze the picture on a page that had moved on).
      if (this.holding()) {
        this.ackChrome({ frameId, sessionId: message.sessionId });
        this.deferred = { data, metadata, frameId: null, sessionId: message.sessionId, arrivedAt: this.now() };
        this.castFrames = (this.castFrames ?? 0) + 1;
        this.paintedAt = this.now();
        return;
      }
      // A frame still waiting is replaced: it is older than this one. Chromium waits for its ack before the next.
      if (this.held) this.ackChrome(this.held);
      this.held = { data, metadata, frameId, sessionId: message.sessionId, arrivedAt: this.now() };
      this.castFrames = (this.castFrames ?? 0) + 1;
      this.paintedAt = this.now();
      this.trySend();
      this.scheduleFields();
      return;
    }
    if (message.method === "Page.javascriptDialogOpening") {
      const { type, message: text, defaultPrompt } = message.params ?? {};
      this.dialog = { id: ++this.ids, answered: false };
      this.socket.send(JSON.stringify({ type: "dialog", id: this.dialog.id, kind: String(type ?? "alert"), message: String(text ?? "").slice(0, 2000), defaultPrompt: String(defaultPrompt ?? "").slice(0, 2000) }));
      return;
    }
    if (message.method === "Page.javascriptDialogClosed") this.closeDialog();
    if (message.method === "Runtime.executionContextsCleared") this.worlds.clear();
  }

  // `by`: "you" when the customer's answer closed it, else "cell" (the agent's tab dismisses dialogs, as today).
  closeDialog() {
    if (!this.dialog) return;
    this.socket.send(JSON.stringify({ type: "dialog_closed", id: this.dialog.id, by: this.dialog.answered ? "you" : "cell" }));
    this.dialog = null;
  }

  closeMenu(reason = null) {
    if (!this.select) return;
    this.socket.send(JSON.stringify({ type: "select_closed", id: this.select.id, ...(reason ? { reason } : {}) }));
    this.select = null;
    if (this.sessionId) void this.cdp?.send("Runtime.releaseObjectGroup", { objectGroup: MENU }, this.sessionId).catch(() => {});
  }

  ackChrome(frame) {
    if (frame.sessionId !== this.sessionId || frame.frameId == null) return;   // a picture taken here has no ack
    void this.cdp.send("Page.screencastFrameAck", { sessionId: frame.frameId }, frame.sessionId).catch(() => {});
  }

  dropHeld() {
    if (this.heldTimer !== null) { this.timers.clearTimeout(this.heldTimer); this.heldTimer = null; }
    this.held = null;
  }

  later(ms) {
    this.heldTimer = this.timers.setTimeout(() => { this.heldTimer = null; this.trySend(); }, ms);
  }

  // Sends the waiting frame when the viewer has drawn enough of the last ones, the link has taken what was written, and
  // the byte budget allows.
  trySend() {
    const frame = this.held;
    if (!frame || this.stopped || this.heldTimer !== null) return;
    if (this.inFlight >= this.maxInFlight) return;
    if (this.socket.buffered > SOFT_BUFFERED) { this.later(50); return; }
    const bytes = Buffer.from(frame.data, "base64");
    const now = this.now();
    this.tokens = Math.min(this.burst, this.tokens + (now - this.tokensAt) * this.maxBytesPerMs);
    this.tokensAt = now;
    if (this.tokens < Math.min(bytes.length, this.burst)) { this.later(Math.ceil((Math.min(bytes.length, this.burst) - this.tokens) / this.maxBytesPerMs)); return; }
    this.tokens -= bytes.length;
    this.held = null;
    const header = Buffer.from(JSON.stringify({ n: ++this.frames, q: frame.q ?? this.quality, metadata: frame.metadata }), "utf8");
    const length = Buffer.alloc(4); length.writeUInt32BE(header.length);
    this.socket.send(Buffer.concat([length, header, bytes]));
    const scale = Number(frame.metadata?.pageScaleFactor);
    this.frameScale = scale > 0.05 && scale <= 10 ? scale : null;
    this.inFlight += 1;
    this.ackChrome(frame);
    if (frame.q === SHARP_QUALITY) this.holdFrom(now);
    this.adapt(now - frame.arrivedAt, now);
  }

  // The quality follows the link: a frame that waited steps it down (at most every 2 s); 3 s without a wait steps it up.
  adapt(waited, now) {
    if (waited > SLOW_WAIT_MS) {
      this.slowAt = now;
      // FS-7: never below the typing floor while the person types or a box has the page's focus.
      const lowest = now - (this.typedAt ?? 0) < TYPING_MS || this.focusedBox ? TYPING_FLOOR_STEP : QUALITIES.length - 1;
      if (this.step < lowest && now - this.stepAt >= STEP_DOWN_GAP_MS) { this.step += 1; this.stepAt = now; void this.recast(); }
      return;
    }
    if (this.step > 0 && now - this.slowAt >= STEP_UP_CALM_MS && now - this.stepAt >= STEP_UP_CALM_MS) { this.step -= 1; this.stepAt = now; void this.recast(); }
  }

  // Review CS-F1: every call that acts on the page goes through here, and the pane rules are asked in the same turn as
  // the call is written (nothing is awaited between the check and the send), for the tab the action was meant for.
  async act(method, params, sessionId) {
    if (this.stopped || sessionId !== this.sessionId || !this.may()) { this.socket.send(JSON.stringify({ type: "refused" })); void this.release(); return false; }
    await this.cdp.send(method, params, sessionId).catch(() => {});
    return true;
  }

  async onViewer(text) {
    if (this.stopped) return;
    let input;
    try { input = JSON.parse(text); } catch { return; }
    if (!input || typeof input !== "object") return;
    // live-pw (BUGS LS-1): the viewer says a phone keyboard's input on a password box could not be held back (it went the
    // field's way, so that phone may offer to save the password). The input's kind only; never a character.
    if (input.type === "bridge_note") {
      if (input.what === "password_input_not_held" && typeof input.inputType === "string" && /^[A-Za-z]{1,40}$/.test(input.inputType))
        process.stderr.write(`screencast: a password box's input (${input.inputType}) could not be held back on the phone; it went the field's way\n`);
      return;
    }
    // Not input: the size the viewer shows the page at.
    if (input.type === "size") {
      const width = Math.round(num(input.width, 0)), height = Math.round(num(input.height, 0));
      if (width < 64 || height < 64 || width > 4096 || height > 4096) return;
      const boundsChanged = width !== this.size.width || height !== this.size.height;
      const size = this.size = { width, height };
      // phone-live-screen: a phone gives its size in CSS pixels and its pixel ratio; the tab lays out at that size.
      // device-shape: a tablet is a touch screen too, at its own size (portrait or landscape, up to MAX_TOUCH_WIDTH).
      const css = input.phone === true && input.css && typeof input.css === "object" ? input.css : null;
      const cssWidth = num(css?.width, 0), cssHeight = num(css?.height, 0);
      const expanded = this.device !== null && Math.round(cssWidth) === this.device.width && Math.round(cssHeight) > this.device.height;
      if (css && cssWidth >= 64 && cssHeight >= 64) {
        const shorter = this.device !== null && Math.round(cssHeight) < this.device.height;
        this.desktop = false;
        // A turned phone or tablet needs nothing more: Chromium keeps the place on the page when the width changes
        // (device-shape.test.mjs checks it, with and without the page's viewport tag).
        this.device = { width: clampInt(cssWidth, 200, MAX_TOUCH_WIDTH), height: clampInt(cssHeight, 120, 2400), deviceScaleFactor: Math.min(2, Math.max(1, num(input.dpr, 1))) };
        // The tallest seen at this width: shorter by a keyboard's height is a keyboard up (keyboard-cover).
        this.tallest = this.tallest && this.tallest.width === this.device.width ? { width: this.device.width, height: Math.max(this.tallest.height, this.device.height) } : { width: this.device.width, height: this.device.height };
        if (await this.emulate() && shorter && this.sessionId) await this.focusedIntoView(this.sessionId);
      } else if (input.phone !== true) {
        // device-shape: a computer (or a tablet given a mouse) holds the tab: it is a desktop tab again at once.
        this.desktop = true;
        if (this.device !== null) {
          this.device = null;
          await this.serialEmulation(async () => { const was = this.emulated; this.emulated = null; if (was) await this.unemulate(was); });
        }
        await this.emulate();
      }
      // IB1: a keyboard changes the CSS viewport but leaves the canvas/encoder bounds
      // alone. Keep that stream and its queued repaint; restarting here discards the
      // picture made by the metrics change, leaving a keyboard-sized frame on screen.
      if (boundsChanged) await this.recast();
      else if (this.sessionId) this.freshen();
      // A static page may not repaint at all. Do not leave its old, short picture
      // exposed while waiting for the fallback timer after a keyboard closes.
      if (expanded && this.sessionId && this.size === size) void this.freshFrame(this.sessionId, this.castFrames).catch(() => {});
      this.scheduleFields();
      return;
    }
    if (!this.sessionId) return;
    const sessionId = this.sessionId;
    // The pane rules for this event (asked again at the moment each call goes out).
    if (!this.may()) { this.socket.send(JSON.stringify({ type: "refused" })); void this.release(); return; }
    const modifiers = Math.max(0, Math.min(15, Math.trunc(num(input.modifiers))));
    if (input.type === "input_mouse" && MOUSE_TYPES.has(input.eventType)) {
      if (input.eventType !== "mouseMoved") this.endHold();   // FS-7: a tap shows what it did at once
      // native-browse: the viewer's point is where it is seen; CDP input takes the page's own CSS pixels (the probe on
      // 2026-10-18: under a phone's zoomed-out page a tap at the seen point missed the box).
      // Review (Codex) 3: the scale of the frame the person tapped on; the read's offsets only while they are of that scale.
      const v = this.emulated !== sessionId ? { s: 1, l: 0, t: 0 } : this.frameScale && Math.abs(this.frameScale - this.view.s) > 0.01 ? { s: this.frameScale, l: 0, t: 0 } : this.view;
      const x = num(input.x) / v.s + v.l, y = num(input.y) / v.s + v.t;
      const button = BUTTONS.has(input.button) ? input.button : "none";
      if (input.eventType === "mouseReleased" && this.swallowRelease) { this.swallowRelease = false; return; }
      if (input.eventType === "mousePressed") this.lastPress = { x, y, at: this.now() };
      // A press on a select opens no hidden menu: its options go to the viewer instead.
      if (input.eventType === "mousePressed" && button === "left" && await this.offerSelectAt(x, y, sessionId)) { this.swallowRelease = true; return; }
      await this.act("Input.dispatchMouseEvent", {
        type: input.eventType, x, y, modifiers, button, clickCount: Math.max(0, Math.min(3, Math.trunc(num(input.clickCount)))),
        ...(input.eventType === "mouseWheel" ? { deltaX: num(input.deltaX) / v.s, deltaY: num(input.deltaY) / v.s } : {}),
      }, sessionId);
      if (input.eventType !== "mouseMoved") this.scheduleFields();
      return;
    }
    if (input.type === "input_keyboard" && (input.eventType === "keyDown" || input.eventType === "keyUp")) {
      const key = typeof input.key === "string" ? input.key.slice(0, 32) : "";
      // The keys that open a focused select's menu (Space, Enter, F4, Alt+Up/Down) bring its options to the viewer.
      const opens = input.eventType === "keyDown" && (((key === " " || key === "Enter") && modifiers === 0) || key === "F4"
        || ((key === "ArrowDown" || key === "ArrowUp") && (modifiers & ALT)));
      if (opens && await this.offerFocusedSelect(sessionId)) return;
      const typed = input.eventType === "keyDown" ? (key === "Enter" ? "\r" : key.length === 1 ? key : "") : "";
      await this.keyEvent(input.eventType === "keyUp" ? "keyUp" : typed ? "keyDown" : "rawKeyDown", key, typeof input.code === "string" ? input.code.slice(0, 32) : "", typed, modifiers, sessionId);
      this.typed();
      return;
    }
    if (input.type === "input_text" && typeof input.text === "string" && input.text.length <= 4096) {
      await this.act("Input.insertText", { text: input.text }, sessionId);
      this.typed();
      return;
    }
    if (input.type === "field_fill" && Number.isInteger(input.id) && input.id > 0 && input.id < FRAME_IDS && typeof input.text === "string" && input.text.length <= 4096) {
      if (input.doc === this.documents) await this.fill(input.id, input.text, sessionId, input.doc);
      this.typed();
      return;
    }
    if (input.type === "prompt_tap") { await this.tapPrompt(input, sessionId); return; }
    if (input.type === "select_answer") { await this.answerSelect(input, sessionId); return; }
    if (input.type === "select_cancel") { this.closeMenu(); return; }
    if (input.type === "dialog_answer" && this.dialog && input.id === this.dialog.id) {
      // Only the customer's own answer; the dialog card closes when Chromium says the dialog closed.
      const dialog = this.dialog;
      const params = { accept: input.accept === true, ...(typeof input.text === "string" ? { promptText: input.text.slice(0, 2000) } : {}) };
      if (await this.act("Page.handleJavaScriptDialog", params, sessionId)) dialog.answered = true;
    }
  }

  // input-bridge: a box the phone's autofill filled (often not the one in use): its text replaces the box's content.
  // Each step changes the page, so the pane rules are asked in the same turn as each call (review C2-5, CS-F1). Boxes in
  // frames of another site are not filled this way (their focus is their frame's); the phone's field still types there.
  // Review (Codex) 1, 2: before each step the document must still be the one the fill names; right before the text goes,
  // the box must still have focus (a page that moves focus meanwhile gets nothing). The page owns its box and could read
  // what lands there anyway; this keeps the text from landing anywhere else, a frame of another site included.
  async fill(id, text, sessionId, doc) {
    try {
      const frameId = await this.mainFrame(sessionId);
      const ask = (expression) => this.inWorld(frameId, sessionId, (contextId) =>
        this.stopped || sessionId !== this.sessionId || doc !== this.documents || !this.may() ? null : this.cdp.send("Runtime.evaluate", { contextId, expression, returnByValue: true }, sessionId));
      const focused = await ask(FILL_FOCUS(id));
      if (focused?.result?.value !== true) return;
      const still = await ask(FILL_STILL(id));
      if (still?.result?.value !== true || doc !== this.documents) return;
      if (text) await this.act("Input.insertText", { text }, sessionId);
      else if (await this.keyEvent("rawKeyDown", "Delete", "Delete", "", 0, sessionId)) await this.keyEvent("keyUp", "Delete", "Delete", "", 0, sessionId);
      await ask(FILL_BACK);
    } catch { /* the page went away */ }
    this.scheduleFields();
  }

  keyEvent(type, key, code, text, modifiers, sessionId) {
    return this.act("Input.dispatchKeyEvent", { type, key, code, text, unmodifiedText: text, windowsVirtualKeyCode: keyCodeOf(key), modifiers }, sessionId);
  }

  // The isolated world of a frame of the page (made once per frame and document; the page's script never runs in it).
  async world(frameId, sessionId) {
    if (!this.worlds.has(frameId)) {
      const { executionContextId } = await this.cdp.send("Page.createIsolatedWorld", { frameId, worldName: WORLD }, sessionId);
      this.worlds.set(frameId, executionContextId);
    }
    return this.worlds.get(frameId);
  }

  async inWorld(frameId, sessionId, work) {
    try { return await work(await this.world(frameId, sessionId)); } catch {
      this.worlds.delete(frameId);                    // its document changed: once more with a new world
      return work(await this.world(frameId, sessionId));
    }
  }

  // One call in the common case (the point is in the top document): what is there, in the isolated world. A point over
  // a frame is looked up through the frame (DOM.getNodeForLocation), a few calls more.
  async offerSelectAt(x, y, sessionId) {
    try {
      const top = await this.mainFrame(sessionId);
      const { result } = await this.inWorld(top, sessionId, async (contextId) => this.cdp.send("Runtime.evaluate", {
        contextId, objectGroup: PROBE,
        expression: `(() => { const at = document.elementFromPoint(${Number(x)}, ${Number(y)}); if (!at) return null; if (at instanceof HTMLIFrameElement || at instanceof HTMLFrameElement) return "frame"; const s = at.closest("select"); return s instanceof HTMLSelectElement && !s.multiple && s.size <= 1 && !s.disabled ? s : null; })()`,
      }, sessionId));
      if (result?.type === "object" && result.objectId) return await this.offerSelect(result.objectId, sessionId);
      if (result?.value !== "frame") return false;
      const { backendNodeId, frameId } = await this.cdp.send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: false }, sessionId);
      const object = await this.inWorld(frameId, sessionId, async (executionContextId) =>
        (await this.cdp.send("DOM.resolveNode", { backendNodeId, executionContextId, objectGroup: PROBE }, sessionId)).object);
      return await this.offerSelect(object?.objectId, sessionId);
    } catch { return false; } finally {
      void this.cdp.send("Runtime.releaseObjectGroup", { objectGroup: PROBE }, sessionId).catch(() => {});
    }
  }

  // The tab's top frame (it keeps its id across navigations; looked up once per attached tab).
  async mainFrame(sessionId) {
    if (this.topFrame?.sessionId !== sessionId) {
      const { frameTree } = await this.cdp.send("Page.getFrameTree", {}, sessionId);
      this.topFrame = { sessionId, id: frameTree.frame.id };
    }
    return this.topFrame.id;
  }

  async offerFocusedSelect(sessionId) {
    try {
      const result = await this.inWorld(await this.mainFrame(sessionId), sessionId, async (contextId) =>
        (await this.cdp.send("Runtime.evaluate", { expression: "document.activeElement", contextId, objectGroup: PROBE }, sessionId)).result);
      return await this.offerSelect(result?.objectId, sessionId);
    } catch { return false; } finally {
      void this.cdp.send("Runtime.releaseObjectGroup", { objectGroup: PROBE }, sessionId).catch(() => {});
    }
  }

  async offerSelect(nodeObjectId, sessionId) {
    if (!nodeObjectId) return false;
    const { result: select } = await this.cdp.send("Runtime.callFunctionOn", { objectId: nodeObjectId, functionDeclaration: SELECT_OF, objectGroup: MENU }, sessionId);
    if (!select?.objectId) return false;
    const state = await this.selectState(select.objectId, false, sessionId);
    if (!state || this.stopped || sessionId !== this.sessionId) return false;
    this.closeMenu();
    this.select = { id: ++this.ids, objectId: select.objectId, key: optionsKey(state.options), count: state.options.length };
    this.socket.send(JSON.stringify({ type: "select", id: this.select.id, selectedIndex: state.selectedIndex, options: state.options.map((o) => ({ label: o.label, disabled: o.disabled })) }));
    return true;
  }

  async selectState(objectId, focus, sessionId) {
    const { result } = await this.cdp.send("Runtime.callFunctionOn", { objectId, functionDeclaration: SELECT_STATE, arguments: [{ value: focus }], returnByValue: true }, sessionId);
    const state = result?.value;
    return state && Array.isArray(state.options) && Number.isInteger(state.selectedIndex) ? state : null;
  }

  // The customer's pick: the select is focused and moved with real arrow keys until it shows that option (the page sees
  // the same key events and change event a person's keyboard makes). Review CS-F5: the options must still be exactly
  // those the customer saw. Review CS-F4: before each key the select itself must be the focused element.
  async answerSelect(input, sessionId) {
    const menu = this.select;
    if (!menu || input.id !== menu.id) return;
    const index = Math.trunc(num(input.index, -1));
    try {
      let state = await this.selectState(menu.objectId, true, sessionId);
      if (!state || optionsKey(state.options) !== menu.key) { this.closeMenu("changed"); return; }
      if (index < 0 || index >= state.options.length || state.options[index].disabled) return;
      for (let tries = 0; state.selectedIndex !== index && tries < menu.count * 2; tries += 1) {
        if (!state.focused) break;
        const key = state.selectedIndex < index ? "ArrowDown" : "ArrowUp";
        if (!await this.keyEvent("rawKeyDown", key, key, "", 0, sessionId)) break;
        await this.keyEvent("keyUp", key, key, "", 0, sessionId);
        const next = await this.selectState(menu.objectId, false, sessionId);
        if (!next || optionsKey(next.options) !== menu.key || next.selectedIndex === state.selectedIndex) break;  // changed, or did not move
        state = next;
      }
    } catch { /* the page went away */ }
    this.closeMenu();
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.tabTimer !== null) this.timers.clearInterval(this.tabTimer);
    if (this.fieldsTimer !== null) { this.timers.clearTimeout(this.fieldsTimer); this.fieldsTimer = null; }
    if (this.freshTimer) { this.timers.clearTimeout(this.freshTimer); this.freshTimer = null; }
    if (this.sharpTimer) { this.timers.clearTimeout(this.sharpTimer); this.sharpTimer = null; }
    if (this.holdTimer) { this.timers.clearTimeout(this.holdTimer); this.holdTimer = null; }
    if (this.cdp) void this.detach().finally(() => { try { this.cdp.close(); } catch { /* gone */ } });
    this.socket.close();
  }
}
