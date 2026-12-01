// screencast spike: the viewer page (/live/<token>/cast.html). The frames on a canvas, fitted to the pane; the pane's
// input as CDP input in page pixels. It tells the chat that frames it what the VNC page tells it (connected, ended),
// keeps the session alive on input, asks the cell to fit the browser window to the pane (POST .../size, as the VNC page
// does) and offers the full screen (VNC) for what the screencast cannot show: a native select menu, a file picker, a
// dialog.
//
// phone-live-screen (decision 56): on a touch screen the page says so with its size (CSS pixels and pixel ratio), and
// the cell lays the tab out at that size: text reads without zoom. A tap is a click; one finger drags the page (or the
// view, when zoomed in); two fingers scroll the page or, pinched, zoom the view. The cell says where the page's text
// fields are (never what is in them): a tap on one puts a native field over it and focuses it in the same tap, so the
// phone's own keyboard opens, and paste and the phone's password fill work. What is typed there goes to the page as
// keys and text, never anywhere else.
import { html, i18n as cellI18n, js } from "./i18n.mjs";
import { filePickerPage } from "./file-picker-page.mjs";
import { pageLook, pasteMenu } from "./live-page.mjs";

// live-gaps (QW17, QA 2026-10-14): Chromium never makes a window narrower than 500 px. A phone's pane (390 px) asked for
// 390 x H and got a 500 x H window; while the tab is its own size (a run drives it, so the phone's layout is off), that
// picture scaled to the pane's width left a grey band of about a third under the page. A pane narrower than that asks
// for a window of its own shape at 500 px wide instead: the picture, scaled to fit, fills the pane. Runs in the page.
export function castWindowSize(width, height) {
  const least = 500;
  return width >= least ? { width, height } : { width: least, height: Math.round(height * least / width) };
}

// i18n-es: its words in the customer's language (`lang`, from the catalogs `words`); English with none.
export function castViewHtml({ sessionId, fullView, lang = null, words = cellI18n }) {
  const base = `/live/${sessionId}`;
  const w = (key) => words.t(lang, key);
  // live-browser lane: our own file picker bar (a page's file input opens it, never the cell's GTK dialog).
  const picker = filePickerPage({ base, t: w });

  const look = pageLook({ base, w });
  const menu = pasteMenu({ w, type: "pasteText", done: "focusScreen", fallback: "pasteFallback" });
  return `<!doctype html>
<html lang="${words.pageLang(lang)}">
<head>
  <meta charset="utf-8">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${html(w("live.title"))}</title>
  <style>
    html,body{width:100%;height:100%;margin:0;background:#f3f4f1;overflow:hidden;font:15px system-ui,sans-serif}
    body{display:flex;flex-direction:column}
    #screen{flex:1;min-height:0;position:relative;touch-action:none;outline:none}
    #screen canvas{position:absolute;left:0;top:0;width:100%;height:100%}
    #note{padding:10px;background:#333;color:#fff;text-align:center}
    #layer{position:fixed;inset:0;z-index:5;background:rgba(20,20,20,.25);display:flex;align-items:center;justify-content:center}
    #layer[hidden]{display:none}
    #layer .menu{background:#fff;border:1px solid #d3d5d0;border-radius:10px;max-height:70%;width:min(360px,90%);overflow:auto;padding:4px;box-shadow:0 8px 24px rgba(0,0,0,.2)}
    #layer .option{display:block;width:100%;text-align:left;border:0;background:none;padding:10px 12px;font:inherit;border-radius:6px;color:#111}
    #layer .option[aria-selected="true"]{background:#e6f2e6}
    #layer .option:focus,#layer .option:hover{background:#eef0ec;outline:none}
    #layer .option:disabled{color:#999}
    #layer .dialog{background:#fff;border-radius:10px;padding:16px;width:min(420px,90%);box-shadow:0 8px 24px rgba(0,0,0,.2)}
    #layer .dialog p{margin:0 0 12px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:40vh;overflow:auto}
    #layer .dialog input{width:100%;box-sizing:border-box;min-height:36px;font:inherit;margin-bottom:12px}
    #layer .buttons{display:flex;gap:8px;justify-content:flex-end}
    #layer .buttons button{min-width:80px;min-height:36px;border:1px solid #d3d5d0;border-radius:8px;background:#fff;font:inherit}
    #type{position:absolute;z-index:1;box-sizing:border-box;margin:0;padding:0 4px;border:0;border-radius:4px;background:transparent;color:transparent;caret-color:transparent;font:16px system-ui,sans-serif;outline:none;-webkit-text-fill-color:transparent;touch-action:none}
    #type[hidden]{display:none}
    .twin{position:absolute;z-index:0;box-sizing:border-box;margin:0;padding:0;border:0;background:transparent;color:transparent;caret-color:transparent;font:16px system-ui,sans-serif;outline:none;-webkit-text-fill-color:transparent;pointer-events:none}
    #type.pending-focus{outline:2px solid Highlight;outline-offset:-2px}
    .twins{display:contents}
    .twin.on{pointer-events:auto;z-index:1;touch-action:none}
    .twin:autofill,#type:autofill{-webkit-box-shadow:0 0 0 100px transparent inset;transition:background-color 99999s}
    #keys{position:absolute;left:0;top:0;width:1px;height:1px;margin:0;padding:0;border:0;opacity:0;resize:none;overflow:hidden;pointer-events:none}
    #type.bar{left:8px!important;width:calc(100% - 16px)!important;height:44px!important;padding:0 12px;background:#fff;border:1px solid #d3d5d0;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.15);z-index:3}
    #type.bar::placeholder{color:#555;-webkit-text-fill-color:#555}
    /* cell-chromium (QW11): the browser's own prompt over the page, as the cell's screen shows it. */
    #prompt{position:absolute;z-index:4;left:50%;top:8px;transform:translateX(-50%);max-width:calc(100% - 16px);height:auto;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.3);touch-action:manipulation}
    #prompt[hidden]{display:none}
    /* phone-live-screen: the full screen (VNC) view takes no touch typing: not offered on a touch screen. */
    @media (pointer:coarse){#full{display:none}}
    #full{position:absolute;right:8px;bottom:8px;z-index:2;border:1px solid #d3d5d0;border-radius:8px;background:#fff;padding:4px 10px;font:13px system-ui,sans-serif;opacity:.85;color:#111;text-decoration:none}${look.style}${menu.style}${picker.style}
  </style>
</head>
<body>
  <div id="note" role="status" hidden></div>
  <div id="layer" hidden></div>
  <div id="screen" tabindex="0" aria-label="${html(w("live.screen"))}"><canvas id="c"></canvas><textarea id="keys" aria-label="${html(w("live.screen"))}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" tabindex="-1"></textarea><input id="type" hidden aria-label="${html(w("cast.type"))}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"><img id="prompt" hidden alt="${html(w("cast.prompt"))}">${fullView ? `<a id="full" href=${JSON.stringify(fullView)}>${html(w("cast.fullView"))}</a>` : ""}</div>${look.markup}${menu.markup}${picker.markup}
  <script>
    "use strict";
    ${castWindowSize.toString()}
    const box = document.getElementById("screen");
    const canvas = document.getElementById("c");
    const ctx = canvas.getContext("2d");
    const note = document.getElementById("note");
    const framed = (() => { try { return window.parent !== window && window.parent.location.origin === location.origin; } catch (e) { return false; } })();
    if (framed) document.body.dataset.framed = "true";
    document.body.dataset.close = ${JSON.stringify(`${base}/close`)};
    const tell = (state, by) => { try { if (framed) window.parent.postMessage({ source: "tallis-live", state, ...(by ? { by } : {}) }, location.origin); } catch (e) {} };
    let ws = null, over = false, failures = 0, retry = null, lastDialog = null;
    // Where the last frame was drawn (canvas pixels) and how large its page is (CSS pixels of the page).
    let shown = null;
    const fitCanvas = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(box.clientWidth * dpr)), h = Math.max(1, Math.round(box.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      return { w, h };
    };
    const send = (message) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(message)); };
    // live-paste: with a mouse, the keys go to an editable box hidden in the screen, not to the screen itself: a browser
    // gives a paste (Ctrl+V, Cmd+V, its own Paste menu) only to an editable element (Safari), or to the page's body
    // (Firefox). A touch screen keeps the screen focused (an editable box would open the phone's keyboard).
    const keys = document.getElementById("keys");
    const focusKeys = () => { try { keys.focus({ preventScroll: true }); } catch (e) { keys.focus(); } };
    const focusScreen = () => { if (phone()) box.focus(); else focusKeys(); };
    // phone-live-screen: a touch screen asks the tab to lay out at the pane's own size (its CSS pixels and pixel ratio).
    const phone = () => window.matchMedia("(pointer: coarse)").matches;
    // Review C1-5: a phone's keyboard covers the page without resizing it (iOS Safari, Android Chrome by default): the
    // part of the screen box above the keyboard, from the visual viewport of the top page (the chat that frames this one).
    const topWindow = () => { try { return framed && window.frameElement ? window.parent : window; } catch (e) { return window; } };
    // input-bridge (BUGS NB1, NB3, NB4: Brave's password sheet on the founder's phone; on the emulator 483, 408, 148, 124 px): a
    // sheet of the phone's own and its keyboard leave about the same height with the chat around the page (148 and 124
    // px), so the height is always followed; what went wrong after a sheet was a last height never read (see onViewport).
    const visibleHeight = () => {
      const h = box.clientHeight;
      try {
        const top = topWindow(), vv = top.visualViewport;
        if (!vv) return h;
        const boxTop = box.getBoundingClientRect().top + (top === window ? 0 : window.frameElement.getBoundingClientRect().top);
        return Math.min(h, Math.max(120, Math.round(vv.offsetTop + vv.height - boxTop)));
      } catch (e) { return h; }
    };
    // The same size is not sent twice in a row (each one starts the cell's screencast again); a new connection sends it.
    let sizeSaid = "", lastVisibleHeight = 0;
    const sendSize = (again = false) => {
      const { w, h } = fitCanvas();
      const message = { type: "size", width: w, height: h, ...(phone() ? { phone: true, css: { width: box.clientWidth, height: visibleHeight() }, dpr: window.devicePixelRatio || 1 } : {}) };
      if (message.css) lastVisibleHeight = message.css.height;
      const key = JSON.stringify(message);
      document.body.dataset.phone = String(phone());
      if (key === sizeSaid && !again) return;
      sizeSaid = key;
      send(message);
    };
    const end = (by) => {
      if (over) return;
      over = true; clearTimeout(retry);
      try { if (ws) ws.close(); } catch (e) {}
      note.textContent = ${js(w("live.ended"))}; note.hidden = false;
      tell("ended", typeof by === "string" ? by : null);
    };
    window.addEventListener("pagehide", () => { if (over) return; over = true; void fetch(${JSON.stringify(`${base}/close`)}, { method: "POST", credentials: "same-origin", keepalive: true }); });
    // Review CS-F9: "Full screen view" hands this session to the VNC page in the same frame: leaving for it never closes
    // the session (and the tap is not a click on the page under the link).
    const full = document.getElementById("full");
    if (full) {
      full.addEventListener("pointerdown", (e) => e.stopPropagation());
      full.addEventListener("click", () => { over = true; clearTimeout(retry); try { if (ws) ws.close(); } catch (e) {} });
    }
    let frames = 0;
    // Each frame drawn (or that could not be) is acknowledged: the cell sends the next only then (slow links).
    const draw = async (buffer) => {
      try { await paint(buffer); } finally { send({ type: "ack" }); }
    };
    // The last frame, kept to draw again when the view is zoomed or moved. view: the pinch zoom (1 = fitted) and where
    // the zoomed picture sits (canvas pixels).
    let last = null;
    let receivedFrame = 0, paintedFrame = 0;
    const view = { zoom: 1, ox: 0, oy: 0 };
    const draw2d = () => {
      if (!last) return;
      const { w, h } = fitCanvas();
      const { bitmap, pageW, pageH } = last;
      // input-bridge (NB1, NB3): the picture's place comes from the page's own size (the frame's metadata), never from the
      // image's pixels: taps and the standing fields are placed by that same size, so they always match what is drawn.
      const scale = Math.min(w / pageW, h / pageH);
      const bw = pageW * scale, bh = pageH * scale, bx = (w - bw) / 2;
      const dw = Math.round(bw * view.zoom), dh = Math.round(bh * view.zoom);
      view.ox = view.zoom === 1 ? 0 : Math.min(-bx * view.zoom, Math.max(w - (bx + bw) * view.zoom, view.ox));
      view.oy = view.zoom === 1 ? 0 : Math.min(0, Math.max(Math.min(0, h - dh), view.oy));
      const dx = Math.floor(bx * view.zoom + view.ox), dy = Math.floor(view.oy);
      ctx.fillStyle = "#f3f4f1"; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, dx, dy, dw, dh);
      // IB1: the native sheet can expose the canvas before a viewport event reaches us.
      // Pad its covered area too, using only the picture's edge; content and taps stay put.
      if (phone() && view.zoom === 1 && dy + dh < h) {
        ctx.drawImage(bitmap, 0, bitmap.height - 1, bitmap.width, 1, dx, dy + dh, dw, h - dy - dh);
      }
      shown = { dx, dy, dw, dh, pageW, pageH };
      // first-login: where the page is drawn on the canvas, in its CSS pixels ("x,y,w,h"), for the ui walk's taps on the
      // picture (data-page gives the page's own size). A place only, never page content.
      const cr = canvas.getBoundingClientRect(), k = cr.width ? canvas.width / cr.width : 1;
      document.body.dataset.drawn = [dx, dy, dw, dh].map((n) => Math.round((n / k) * 10) / 10).join(",");
      document.body.dataset.zoom = String(Math.round(view.zoom * 100) / 100);
      placeField();
    };
    const paint = async (buffer) => {
      const frame = ++receivedFrame;
      const view = new DataView(buffer);
      const headerLength = view.getUint32(0);
      const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(buffer, 4 + headerLength)], { type: "image/jpeg" }));
      // Decodes may finish out of order. Receipt order is local so reconnects can reset server frame numbers.
      if (frame < paintedFrame) { bitmap.close(); return; }
      paintedFrame = frame;
      const m = header.metadata || {};
      if (last) last.bitmap.close();
      last = { bitmap, pageW: m.deviceWidth || bitmap.width, pageH: m.deviceHeight || bitmap.height };
      field.classList.remove("pending-focus");
      draw2d();
      document.body.dataset.frames = String(++frames);
      document.body.dataset.quality = String(header.q || "");
      document.body.dataset.page = last.pageW + "x" + last.pageH;
    };
    // A select's menu and a page's dialog, which the screencast cannot show: drawn here, answered through the cell.
    const layer = document.getElementById("layer");
    const closeLayer = (kind, id) => { if (layer.dataset.kind === kind && (id === undefined || layer.dataset.id === String(id))) { layer.replaceChildren(); layer.hidden = true; delete layer.dataset.kind; focusScreen(); } };
    // A tap outside the menu, or Escape, closes it with no change. A dialog waits for one of its own buttons.
    layer.addEventListener("click", (e) => { if (e.target === layer && layer.dataset.kind === "select") { send({ type: "select_cancel" }); closeLayer("select"); } });
    layer.addEventListener("keydown", (e) => { if (e.key === "Escape" && layer.dataset.kind === "select") { e.preventDefault(); send({ type: "select_cancel" }); closeLayer("select"); } });
    const showMenu = (m) => {
      layer.replaceChildren(); layer.dataset.kind = "select"; layer.dataset.id = String(m.id);
      const list = document.createElement("div"); list.className = "menu"; list.setAttribute("role", "listbox");
      m.options.forEach((option, index) => {
        const item = document.createElement("button"); item.type = "button"; item.className = "option"; item.textContent = option.label || " ";
        item.disabled = option.disabled; item.setAttribute("role", "option"); item.setAttribute("aria-selected", String(index === m.selectedIndex));
        item.addEventListener("click", () => { send({ type: "select_answer", id: m.id, index }); closeLayer("select", m.id); });
        list.appendChild(item);
      });
      layer.appendChild(list); layer.hidden = false;
      const chosen = list.children[m.selectedIndex]; (chosen || list.firstChild)?.focus();
    };
    const showDialog = (d) => {
      layer.replaceChildren(); layer.dataset.kind = "dialog"; layer.dataset.id = String(d.id);
      const card = document.createElement("div"); card.className = "dialog"; card.setAttribute("role", "alertdialog");
      const text = document.createElement("p"); text.textContent = d.message || ${js(w("cast.asks"))}; card.appendChild(text);
      let field = null;
      if (d.kind === "prompt") { field = document.createElement("input"); field.type = "text"; field.value = d.defaultPrompt || ""; card.appendChild(field); }
      const row = document.createElement("div"); row.className = "buttons";
      const button = (label, accept) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label;
        b.addEventListener("click", () => send({ type: "dialog_answer", id: d.id, accept, ...(field && accept ? { text: field.value } : {}) })); row.appendChild(b); return b; };
      if (d.kind !== "alert") button(d.kind === "beforeunload" ? ${js(w("cast.stay"))} : ${js(w("cast.cancel"))}, false);
      const ok = button(d.kind === "beforeunload" ? ${js(w("cast.leave"))} : ${js(w("cast.ok"))}, true);
      card.appendChild(row); layer.appendChild(card); layer.hidden = false; (field || ok).focus();
    };
    // A point on the pane, in the page's CSS pixels (null outside the picture).
    const pagePoint = (event) => {
      if (!shown) return null;
      // input-bridge (NB1): across and down each by its own ratio (the canvas' box can change height before its pixels do).
      const rect = canvas.getBoundingClientRect(); const kx = canvas.width / rect.width, ky = canvas.height / rect.height;
      const cx = (event.clientX - rect.left) * kx, cy = (event.clientY - rect.top) * ky;
      if (cx < shown.dx || cy < shown.dy || cx > shown.dx + shown.dw || cy > shown.dy + shown.dh) return null;
      return { x: (cx - shown.dx) / shown.dw * shown.pageW, y: (cy - shown.dy) / shown.dh * shown.pageH };
    };
    const modifiers = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    const BUTTON = ["left", "middle", "right"];
    // phone-live-screen: the page's text fields (page pixels, kinds; never their values) and the native field over the one
    // in use. Its value is only what was typed since it took focus; each change goes to the page as keys or text.
    // input-bridge: the native field is the standing one of that box (below), or this one (a box in another site's frame,
    // or a tap before the boxes are known).
    const typeBox = document.getElementById("type");
    let field = typeBox;
    let fields = [], remoteFocus = -1, typing = null, typed = "", backspaceAt = 0, tapped = null, tappedAt = 0, graceTimer = null;
    let nativeFocus = null;
    const TAP_GRACE_MS = 1500;
    let fieldsSeen = false, guessTimer = null;
    const GUESS_MS = 4000;
    const toClient = (f) => {
      if (!shown) return null;
      const rect = canvas.getBoundingClientRect(); const kx = canvas.width / rect.width, ky = canvas.height / rect.height;
      const k = shown.dw / shown.pageW / kx, l = shown.dh / shown.pageH / ky;
      return { left: shown.dx / kx + f.x * k, top: shown.dy / ky + f.y * l, width: f.w * k, height: f.h * l };
    };
    const fieldAt = (p) => fields.find((f) => f.kind !== "frame" && p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h) || null;

    document.__tallisBridgeProbeVersion = 1;
    let diagnosticFieldsAt = 0;
    const bridgeDiagnostic = (phase, e, guard = 0, exception = 0) => {
      if (window.__tallisBridgeDiagnostics !== 1) return;
      try {
        const t = e.touches?.[0] || e.changedTouches?.[0] || e;
        const p = pagePoint(t), f = p && fieldAt(p), r = canvas.getBoundingClientRect();
        const kind = el => el?.tagName === "INPUT" ? 1 : el === canvas ? 3 : 4;
        const rows = document.__bridgeDiagnostic ||= [];
        if (rows.length >= 200) rows.shift();
        rows.push({phase,guard,exception,event:({touchstart:1,touchend:2,pointerup:3})[e.type]||0,
          time:performance.now(),target:kind(e.target),touches:e.touches?.length ?? -1,
          prevented:Number(e.defaultPrevented),point:p ? {x:p.x,y:p.y}:null,
          projection:shown ? {dx:shown.dx,dy:shown.dy,dw:shown.dw,dh:shown.dh,pageW:shown.pageW,pageH:shown.pageH}:null,
          canvas:{x:r.x,y:r.y,w:r.width,h:r.height,pixelsW:canvas.width,pixelsH:canvas.height},
          match:f?.id ?? 0,count:fields.length,doc:fieldsDoc,age:performance.now()-diagnosticFieldsAt,
          fields:fields.map(f=>({id:f.id,x:f.x,y:f.y,w:f.w,h:f.h})),
          active:kind(document.activeElement),twin:Number(document.activeElement?.dataset?.twin||0),typing:typing?.id??0,
          gesture:gesture ? {kind:gesture.kind==="one"?1:2,moved:Number(gesture.moved),long:Number(gesture.long)}:null});
      } catch (_) { /* diagnostics never change the gesture */ }
    };

    // The same box: the cell's number for it (review C2-2), wherever it moved.
    const same = (a, b) => Boolean(a && b && a.id > 0 && a.id === b.id);
    // input-bridge (decision 72): on a computer the page's sign-in boxes (a password, a user name, an email, a one-time
    // code) have their own field, so the browser's own saved passwords (right-click, Passwords) and a password manager's
    // extension see a real field there. Its keys still go as keys (the hidden box's way); a paste or a fill goes as text,
    // and the field is emptied again at once.
    const signInBox = (f) => Boolean(f && f.kind !== "frame" && (f.kind === "password" || f.kind === "email" || /username|email|password|one-time-code/.test(f.ac.toLowerCase())));
    // input-bridge: standing fields. A phone's password manager offers a saved password only for fields that were there
    // before the tap (on the emulator's Chrome: a field made in the tap gets "No saved passwords", one made with the page
    // gets "Use saved password?"), and it fills a whole form at once. So each box of the page (on a computer, each
    // sign-in box) has a field of its own over it from the moment the boxes are known, in a group for each of the page's
    // forms, in the page's order, with the box's kind and autocomplete words: unseen and untouchable (taps go to the
    // picture). A tap on a box focuses its own field in the tap; what the phone's autofill puts in another one goes to its
    // box on the page (field_fill: the box's content replaced). Never kept or logged here.
    const twins = new Map();          // the cell's box number -> its standing field
    const forms = new Map();          // the page's form number -> the form holding its fields
    const FRAME_IDS = 100000, MAX_TWINS = 24;
    const fillTimers = new Map();
    const boxOf = (el) => Number(el.dataset.twin || 0);
    // A fill names the page's document its box numbers are of (review (Codex) 2: after a navigation the numbers start
    // again, and a late fill must not land in the new page's box of the same number).
    let fieldsDoc = 0;
    const sendBoxText = (id, text) => send({ type: "field_fill", id, doc: fieldsDoc, text: text.slice(0, 4096) });
    // Review (Codex) 4, 5: once sent, the standing field is emptied at once (no password stays in this page); an empty
    // standing field has nothing to send (a person never types in one that is not in use).
    const sendFill = (el) => {
      const id = boxOf(el);
      clearTimeout(fillTimers.get(el)); fillTimers.delete(el);
      if (el === field || !id || twins.get(id) !== el || !el.value) return;
      filledAt.set(id, Date.now());
      sendBoxText(id, el.value);
      el.value = "";
    };
    // After the task the autofill runs in: every box it filled is sent, in the page's order.
    const fillBox = (el) => { clearTimeout(fillTimers.get(el)); fillTimers.set(el, setTimeout(() => sendFill(el), 0)); };
    // Review of the emulator's run (Chrome's "Use saved password?" sheet): Chrome presses Enter for its Sign in before
    // the filled boxes' input events have come; every fill not yet sent goes before a key that may send the form.
    const flushFills = () => {
      for (const el of twins.values()) if (el !== field && el.value) sendFill(el);
      if (typing && typing.id > 0 && typing.id < FRAME_IDS && typed === "" && field.value) { sendBoxText(typing.id, field.value); typed = field.value; }
    };
    // The password box right after a box in the same page form (in the page's order), if there is one.
    const passwordAfter = (f) => {
      const at = fields.findIndex((o) => same(o, f));
      const next = at >= 0 ? fields.slice(at + 1).find((o) => (o.fm || 0) === (f.fm || 0) && o.kind !== "frame") : null;
      return next && next.kind === "password" ? next : null;
    };
    // When each box last got a fill from the phone's autofill (a box filled along with the user name needs no second pick).
    const filledAt = new Map();
    const standing = (o) => o.id > 0 && o.id < FRAME_IDS && o.kind !== "frame" && o.kind !== "textarea" && o.kind !== "editable" && (phone() || signInBox(o));
    const formFor = (fm) => {
      let form = forms.get(fm);
      if (!form) {
        // Not a form element: Chrome's "Use saved password?" sends the form after its fill, and that would reload this
        // page. The groups only keep each page form's fields together, in its order (its Sign in is the page's Enter).
        form = document.createElement("div"); form.className = "twins"; form.dataset.fm = String(fm);
        // The page's forms in the page's order (a later one after the others).
        const after = [...forms.entries()].filter(([n]) => n > fm).sort((a, b) => a[0] - b[0])[0];
        box.insertBefore(form, after ? after[1] : null); forms.set(fm, form);
      }
      return form;
    };
    function syncTwins() {
      const want = fields.filter(standing).slice(0, MAX_TWINS);
      const kept = (el) => el === field && document.activeElement === el;
      for (const [id, el] of twins) if (!want.some((o) => o.id === id) && !kept(el)) { el.remove(); twins.delete(id); }
      for (const o of want) {
        let el = twins.get(o.id);
        if (!el) {
          el = document.createElement("input"); el.className = "twin"; el.tabIndex = -1; el.dataset.twin = String(o.id);
          el.setAttribute("aria-label", ${js(w("cast.type"))});
          wire(el);
          twins.set(o.id, el);
          // In the page's order inside its form: before the first field of a later box.
          const form = formFor(o.fm || 0);
          const later = [...form.children].find((other) => fields.findIndex((f) => f.id === boxOf(other)) > fields.indexOf(o));
          form.insertBefore(el, later || null);
        }
        if (el !== field) dressInput(el, o);
        const at = toClient(o);
        if (at) { el.style.left = Math.round(at.left) + "px"; el.style.top = Math.round(at.top) + "px"; el.style.width = Math.max(24, Math.round(at.width)) + "px"; el.style.height = Math.max(24, Math.round(at.height)) + "px"; }
      }
      for (const [fm, form] of forms) if (!form.children.length) { form.remove(); forms.delete(fm); }
      document.body.dataset.twins = String(twins.size);
    }
    function placeField() {
      syncTwins();
      if (field !== typeBox) { typeBox.hidden = true; return; }   // a standing field is placed with the others
      const f = typing || (fields[remoteFocus] || null);
      const at = f && toClient(f);
      if (!at || !phone()) { if (document.activeElement !== field) field.hidden = true; return; }
      field.hidden = false;
      // Review C1-6: a box inside another site's frame is not seen from here; the frame has focus, so a bar to type in
      // shows at the bottom (a tap on it opens the keyboard; what is typed goes to the focused box in that frame).
      field.classList.toggle("bar", f.kind === "frame");
      field.placeholder = f.kind === "frame" ? ${js(w("cast.type"))} : "";
      // Review C2-3: the bar sits just above the phone's keyboard (the part of the screen box still seen).
      if (f.kind === "frame") { field.style.top = Math.max(0, visibleHeight() - 52) + "px"; return; }
      field.style.left = Math.round(at.left) + "px"; field.style.top = Math.round(at.top) + "px";
      field.style.width = Math.max(24, Math.round(at.width)) + "px"; field.style.height = Math.max(24, Math.round(at.height)) + "px";
    }
    // The native field takes the kind of the page's field: the phone shows the right keyboard and offers its saved
    // passwords for a password box. The page's own name for the field is never read.
    const dressInput = (el, f) => {
      const kind = f.kind, ac = f.ac.toLowerCase();
      const password = kind === "password";
      // Only "text" or "password": both let the caret be kept at the end (review C1-2); the keyboard comes from inputmode.
      el.type = password ? "password" : "text";
      el.inputMode = f.mode || ({ number: "decimal", email: "email", tel: "tel", url: "url", search: "search" })[kind] || "";
      // As an attribute: Firefox's property keeps only on and off (a password manager reads the attribute).
      el.setAttribute("autocomplete", password ? (ac.includes("new-password") ? "new-password" : "current-password")
        : ac && ac !== "on" && ac !== "off" ? ac : kind === "email" ? "username" : "off");
      el.autocapitalize = password || kind === "email" || kind === "url" || /user|email|name/.test(ac) ? "off" : "sentences";
    };
    // input-bridge (decision 71): the chat that frames this page says, while a user name or password box is in use on a
    // touch screen, that the keyboard's key has the phone's saved passwords (one line in its strip).
    let keySaid = null;
    const sayKey = (f) => {
      const box = f && phone() && f.kind !== "frame" && (f.kind === "password" || f.kind === "email" || /username|email|password/.test(f.ac.toLowerCase())) ? "sign-in" : null;
      if (box === keySaid) return;
      keySaid = box;
      try { if (framed) window.parent.postMessage({ source: "tallis-live", state: "typing", box }, location.origin); } catch (e) {}
    };
    const dress = (f) => {
      sayKey(f);
      dressInput(field, f);
      const password = f.kind === "password";
      // native-browse (the Android check: the password box sat under the keyboard): a box with another after it in its
      // form says Next, and Next moves the page's focus there (Tab), as a phone's own browser does; the field follows.
      field.enterKeyHint = f.next ? "next" : password ? "go" : "";
      document.body.dataset.next = String(Boolean(f.next));
      document.body.dataset.typing = f.kind;
    };
    // input-bridge (Brave 1.97 on the emulator): a focus made with preventScroll gets no saved-password key above the
    // keyboard, a plain one does. So the field is focused plainly, and any scroll that focus made in this page is put
    // back at once (the picture never moves under the finger, BUGS A2).
    const focusField = () => {
      const se = document.scrollingElement || document.documentElement;
      const was = [box.scrollTop, box.scrollLeft, se.scrollTop, se.scrollLeft];
      field.focus();
      if (box.scrollTop !== was[0] || box.scrollLeft !== was[1]) { box.scrollTop = was[0]; box.scrollLeft = was[1]; }
      if (se.scrollTop !== was[2] || se.scrollLeft !== was[3]) { se.scrollTop = was[2]; se.scrollLeft = was[3]; }
    };
    // The field in use is the box's own standing field (else the plain one); the last one in use is a standing one again.
    const use = (el) => {
      // Typing ends: nothing the phone's autofill put in a standing field stays there.
      if (el === typeBox) { for (const other of twins.values()) { other.value = ""; clearTimeout(fillTimers.get(other)); fillTimers.delete(other); } if (!typing) sayKey(null); }
      if (field === el) return;
      const was = field;
      field = el;
      was.classList.remove("on", "pending-focus"); was.value = "";
      if (was === typeBox) was.hidden = true;
      // The field in use is always the one named "type" (its look, and how the checks find it).
      was.id = was === typeBox ? "type-plain" : "";
      el.id = "type";
      el.classList.add("on");
    };
    // live-pw: the input kinds of a password box already noted to the cell as not held back (once each while it is typed in).
    const notHeld = new Set();
    const startTyping = (f) => {
      notHeld.clear();
      use((f.id > 0 && twins.get(f.id)) || typeBox);
      typing = f; typed = ""; field.value = "";
      dress(f); placeField();
      focusField();
      if (phone()) field.classList.add("pending-focus");
    };
    // keyboard-cover (BUGS A6): right after a copy, while Android's clipboard preview showed, a tap's focus opened no
    // keyboard (once, on the emulator). A moment after the tap the field is focused once more while the tap still counts
    // (a phone opens its keyboard only for a focus soon after a tap) when no keyboard came up: the field that has the focus,
    // or the tapped box's field again when the focus went nowhere (the novice on the emulator: a first tap's field lost it).
    // A screen whose keyboard never comes (a tablet's own keys: two taps in a row with none) is not asked again until a
    // keyboard comes. A key or a letter since the tap is a keyboard there (one that does not shrink the page, a tablet's
    // own keys, the gate's walk): nothing is focused again under the typing.
    const AGAIN_MS = 450, KEYBOARD_PX = 120;
    let againTimer = null, tapNo = 0, noKeys = 0, tallest = { width: 0, height: 0 }, keyedAt = 0;
    for (const name of ["keydown", "beforeinput", "input"]) document.addEventListener(name, () => { keyedAt = Date.now(); }, true);
    const seenHeight = () => { try { const vv = topWindow().visualViewport; return vv ? vv.height : window.innerHeight; } catch (e) { return window.innerHeight; } };
    const keyboardShown = (before) => {
      const h = seenHeight(), width = window.innerWidth;
      if (tallest.width !== width) tallest = { width, height: 0 };
      tallest.height = Math.max(tallest.height, h, before);
      return h < tallest.height - KEYBOARD_PX;
    };
    // The tallest seen is followed from the start (a keyboard already up at the first tap is a keyboard).
    keyboardShown(0);
    try { topWindow().visualViewport?.addEventListener("resize", () => keyboardShown(0)); } catch (e) {}
    const focusAgain = (f) => {
      clearTimeout(againTimer);
      const mine = ++tapNo, before = seenHeight(), tappedNow = Date.now();
      // Already up (the person moves from box to box): nothing to do.
      const upBefore = keyboardShown(before);
      againTimer = setTimeout(() => {
        if (mine !== tapNo || !phone()) return;
        if (upBefore || keyboardShown(before) || keyedAt >= tappedNow) { noKeys = 0; return; }
        if (noKeys >= 2) return;
        const now = document.activeElement;
        if (now === field && typing) { field.blur(); focusField(); }
        else if (!now || now === document.body || now === box || now === keys) startTyping(fields.find((o) => same(o, f)) || f);
        else return;   // the focus is somewhere the person put it (another box, a menu)
        setTimeout(() => { if (mine === tapNo) noKeys = keyboardShown(before) ? 0 : noKeys + 1; }, AGAIN_MS * 2);
      }, AGAIN_MS);
    };
    const stopTyping = () => {
      clearTimeout(againTimer); tapNo += 1;
      clearTimeout(graceTimer);
      typing = null; typed = ""; field.value = ""; delete document.body.dataset.typing;
      field.classList.remove("pending-focus");
      if (document.activeElement === field) field.blur();
      use(typeBox);
      placeField();
    };
    // The page moved its focus to another box while the person types (Next, the page's own step): the field in use stays
    // the focused element (a phone keeps its keyboard), and becomes that box's field; that box's standing field takes the
    // last box's place. Empty (review C1-3: the last box's letters are not this one's).
    const follow = (now) => {
      const other = twins.get(now.id);
      if (field !== typeBox && other && other !== field) {
        const mine = boxOf(field);
        other.dataset.twin = String(mine); field.dataset.twin = String(now.id);
        twins.set(mine, other); twins.set(now.id, field);
        const last = fields.find((o) => o.id === mine);
        if (last) dressInput(other, last);
        other.value = "";
      }
      typed = ""; field.value = "";
      dress(now);
    };
    const press = (k) => { send({ type: "input_keyboard", eventType: "keyDown", key: k, code: "", modifiers: 0 }); send({ type: "input_keyboard", eventType: "keyUp", key: k, code: "", modifiers: 0 }); };
    // live-paste: one paste path for every field (a password, a code split over boxes, a box that refuses a paste, a
    // framework's box, one in a frame or a shadow root): short text goes as typed keys, one character at a time, as a
    // person types it; long text, line breaks and rare characters go as one text input. Never kept or logged here.
    const MAX_TYPED = 64;
    const pasteText = (text) => {
      const chars = Array.from(String(text || ""));
      if (!chars.length) return;
      if (chars.length <= MAX_TYPED && chars.every((c) => c.length === 1 && c >= " " && c !== "\u007f")) { for (const c of chars) press(c); }
      else send({ type: "input_text", text: chars.join("").slice(0, 4096) });
    };
    // Review C1-2: the native field's caret stays at its end. Its value mirrors only what was typed at the page's caret, so
    // an edit in its middle would delete the wrong letters on the page; a tap on the page itself moves the page's caret.
    // A selection that reaches the end is safe (select all, then paste: the end is replaced) and is kept.
    const caretToEnd = () => { const end = field.value.length; if (field.selectionEnd !== end) { try { field.setSelectionRange(end, end); } catch (e) {} } };
    document.addEventListener("selectionchange", () => { if (document.activeElement === field) caretToEnd(); });
    // Each field (the plain one and every standing one) does the same while it is the one in use.
    function wire(el) {
      // What changed since the last input: the removed end goes as Backspace, the new end as one key (a single letter) or
      // as text (paste, a filled password, a corrected word).
      // Review C2-6: counted in characters (code points), not UTF-16 units: one Backspace per character an emoji included.
      el.addEventListener("input", (e) => {
        if (el !== field) { fillBox(el); return; }
        const now = field.value;
        // input-bridge: the phone's autofill (not a key, a paste or the keyboard's word) into the empty native field: the
        // whole text replaces the box's content on the page, as an autofill replaces it.
        if (typed === "" && now && typing && typing.id > 0 && typing.id < FRAME_IDS && (!e.inputType || e.inputType === "insertReplacementText")) {
          sendBoxText(typing.id, now); typed = now;
          if (!phone()) { typed = ""; field.value = ""; }
          // input-bridge (BUGS NB4, Brave on the founder's phone): a picked password fills only the box in use. After a user name
          // is filled, the form's next box when it is a password box takes the focus (as the keyboard's Next does), so one
          // more tap on the key fills it; the phone's keyboard stays up there. A password the manager filled along with it
          // was sent already (its own fill).
          else if (typing.kind !== "password" && typing.next && (typing.np || passwordAfter(typing))) {
            // The password box may be out of the list (a sheet over the screen hid it): then any other box filled in
            // the same pick counts as the password filled along with the user name.
            const box = passwordAfter(typing), mine = typing.id;
            setTimeout(() => {
              if (!typing || typing.kind === "password") return;
              flushFills();
              const recent = (id) => filledAt.get(id) > Date.now() - 1500;
              const filledToo = box ? recent(box.id) : [...filledAt.keys()].some((id) => id !== mine && recent(id));
              if (!filledToo) press("Tab");
            }, 0);
          }
          return;
        }
        const was = Array.from(typed), is = Array.from(now);
        let keep = 0;
        while (keep < was.length && keep < is.length && was[keep] === is[keep]) keep++;
        for (let i = keep; i < was.length; i++) press("Backspace");
        const added = is.slice(keep).join("");
        if (added.length === 1 && added >= " " && added <= "~") press(added);
        else if (added) pasteText(added);
        typed = now;
        if (!phone()) { typed = ""; field.value = ""; }
      });
      el.addEventListener("keydown", (e) => {
        if (el !== field || e.isComposing || !phone()) return;
        if (e.key === "Enter" || e.key === "Tab") flushFills();
        if (e.key === "Enter") { e.preventDefault(); press(typing && typing.next ? "Tab" : "Enter"); typed = ""; field.value = ""; }
        else if (e.key === "Tab") { e.preventDefault(); press("Tab"); typed = ""; field.value = ""; }
        else if (e.key === "Backspace" && field.value === "") { e.preventDefault(); backspaceAt = Date.now(); press("Backspace"); }
      });
      // Some phone keyboards say nothing in keydown: an empty field's delete still reaches the page.
      el.addEventListener("beforeinput", (e) => {
        // live-pw (BUGS LS-1, the real-phone check 2026-11-08: the phone's browser offered "Save password?" for the cell's
        // address): on a password box's twin the person's typing never enters the field, so the phone has no typed
        // password to offer to save. Each input is held back and goes to the page as keys (a paste as text); the field
        // stays empty and the page's own box shows its dots. The manager's fill (no input type, or a replacement) keeps its
        // own path. A keyboard whose input cannot be held back goes the field's way as before, and the cell is told so
        // (the input's kind only, never a character).
        if (el === field && phone() && el.type === "password" && typing && typing.kind === "password" && typing.id > 0 && typing.id < FRAME_IDS) {
          const kind = e.inputType || "";
          if (kind && kind !== "insertReplacementText") {
            // A composing keyboard's text (and any other input it will not let go) stays the field's: the cell is told
            // once per kind while this box is typed in (the verifier of LS-1: a composing keyboard went unnoticed).
            if (!e.cancelable || kind === "insertCompositionText") {
              if ((kind.startsWith("insert") || kind.startsWith("delete")) && !notHeld.has(kind)) { notHeld.add(kind); send({ type: "bridge_note", what: "password_input_not_held", inputType: kind.slice(0, 40) }); }
              return;
            }
            if (kind === "insertText" || kind === "insertFromPaste" || kind === "insertFromDrop") {
              const text = kind === "insertText" ? (e.data || "") : (e.dataTransfer?.getData("text/plain") || e.data || "");
              e.preventDefault(); field.value = ""; typed = "";
              if (text) pasteText(text);
              return;
            }
            if (kind === "insertLineBreak" || kind === "insertParagraph") { e.preventDefault(); flushFills(); press(typing.next ? "Tab" : "Enter"); return; }
            if (kind.startsWith("delete")) { e.preventDefault(); backspaceAt = Date.now(); press(kind.endsWith("Forward") ? "Delete" : "Backspace"); return; }
          }
        }
        if (el === field && phone() && e.inputType === "deleteContentBackward" && field.value === "" && Date.now() - backspaceAt > 100) { e.preventDefault(); press("Backspace"); }
      });
      el.addEventListener("paste", () => clearTimeout(pasteWait));
      // The phone itself focused a standing field (its password sheet gives the focus back after a pick): it is the field
      // in use now, for its own box; what the phone put in it is kept (and sent, if it was not yet).
      el.addEventListener("focus", () => {
        if (el === field || el === typeBox || !phone()) return;
        const f = fields.find((o) => o.id === boxOf(el));
        if (!f) return;
        nativeFocus = { element: el, id: f.id, previous: typing?.id, doc: fieldsDoc };
        clearTimeout(endTimer);
        // A fill in the last field not yet sent goes first (it is not the one in use after this).
        if (field !== typeBox && field.value && typing && typed === "") sendBoxText(typing.id, field.value);
        use(el);
        // What the phone put in it (not yet sent) goes as its fill on the next input, or before Enter or Tab.
        typing = f; typed = "";
        dress(f); placeField();
      });
      for (const name of ["select", "selectionchange", "focus", "pointerup", "keyup"]) el.addEventListener(name, () => { if (el === field) caretToEnd(); });
      // Review (Codex) 3: typing ends a moment after the field in use loses focus, unless focus went to another of these
      // fields (a password manager that fills, then focuses the next box): what it filled is kept and sent.
      el.addEventListener("blur", () => {
        if (el !== field || !typing) return;
        clearTimeout(endTimer);
        endTimer = setTimeout(() => {
          const now = document.activeElement;
          if (!typing || now === field || (now && now.classList && now.classList.contains("twin"))) return;
          flushFills();
          typing = null; typed = ""; field.value = ""; delete document.body.dataset.typing;
          use(typeBox); placeField();
        }, BLUR_END_MS);
      });
    }
    let endTimer = null;
    const BLUR_END_MS = 150;
    wire(typeBox);
    const deskStart = (f) => { tapped = f; tappedAt = Date.now(); startTyping(f); };
    const deskStop = () => { const had = document.activeElement === field; typing = null; typed = ""; field.value = ""; delete document.body.dataset.typing; use(typeBox); if (had) focusKeys(); placeField(); };
    const onFields = (m) => {
      diagnosticFieldsAt = performance.now();
      const changedDocument = Number.isInteger(m.doc) && m.doc !== fieldsDoc;
      // Never replay an old document's delayed focus probe after navigation.
      if (changedDocument) { clearTimeout(graceTimer); tapped = null; }
      fields = m.fields.filter((f) => f && [f.x, f.y, f.w, f.h].every(Number.isFinite)).map((f) => ({ id: Number.isInteger(f.id) ? f.id : 0, x: f.x, y: f.y, w: f.w, h: f.h, kind: String(f.kind || "text"), ac: String(f.ac || ""), mode: String(f.mode || ""), next: f.next === true, np: f.np === true, fm: Number.isInteger(f.fm) ? f.fm : 0 }));
      remoteFocus = Number.isInteger(m.focused) && m.focused < fields.length ? m.focused : -1;
      fieldsDoc = Number.isInteger(m.doc) ? m.doc : 0;
      // A manager's newer native focus owns this element until the page acknowledges it.
      // An older projection of the previous field must not remap that chosen element.
      if (nativeFocus) {
        const chosen = fields.findIndex(f => f.id === nativeFocus.id);
        if (changedDocument || nativeFocus.doc !== fieldsDoc || document.activeElement !== nativeFocus.element || typing?.id !== nativeFocus.id || chosen < 0) nativeFocus = null;
        else if (fields[remoteFocus]?.id === nativeFocus.previous) remoteFocus = chosen;
        else nativeFocus = null;
      }
      // Navigation invalidates old advice before the new field probe has answered.
      // Keep the masked first-tap bridge available until that real answer arrives.
      fieldsSeen = m.pending !== true;
      if (fieldsSeen) clearTimeout(guessTimer);
      document.body.dataset.fields = String(fields.length);
      if (!phone()) {
        // A computer: the native field follows the page's focus onto a sign-in box (Tab, a click, the page's own move),
        // taking the keys from the hidden box; off a sign-in box the hidden box has them again. For a moment after a
        // click, a read taken before it is not followed (as after a tap).
        const now = fields[remoteFocus] || null;
        const early = tapped && tapped.id > 0 && !same(now, tapped) && Date.now() - tappedAt < TAP_GRACE_MS;
        clearTimeout(graceTimer);
        if (early) graceTimer = setTimeout(() => { tapped = null; onFields(m); }, TAP_GRACE_MS - (Date.now() - tappedAt));
        if (signInBox(now) && !early) {
          if (!typing) { if ([keys, box, field, document.body].includes(document.activeElement)) startTyping(now); else syncTwins(); }
          else if (!same(now, typing)) { follow(now); typing = now; }
          else typing = now;
        } else if (typing && !early) deskStop();
        else if (typing) { const moved = fields.find((other) => same(other, typing)); if (moved) typing = moved; }
        placeField();
        return;
      }
      document.body.dataset.remoteFocus = remoteFocus >= 0 ? fields[remoteFocus].kind : "";
      // KC1: advice follows the page focus, even while the keyboard bridge keeps its blur grace.
      sayKey(fields[remoteFocus] || null);
      // A navigation invalidation is not a field probe: keep the native bridge until the answer arrives.
      if (!fieldsSeen) { placeField(); return; }
      if (typing) {
        const now = fields[remoteFocus] || null;
        // zero-flakes (C2-4 under load): a read of the page taken before a tap reached it still names the box focused
        // before; for a moment after the tap, focus elsewhere is not followed (the field jumped back and was emptied).
        // Review (Codex): the cell sends only changes, so the newest list is looked at again when the moment ends (a real
        // move of focus inside it is followed then).
        if (!changedDocument && tapped && tapped.id > 0 && !same(now, tapped) && Date.now() - tappedAt < TAP_GRACE_MS) {
          const moved = fields.find((other) => same(other, typing)); if (moved) typing = moved;
          clearTimeout(graceTimer);
          graceTimer = setTimeout(() => { tapped = null; onFields(m); }, TAP_GRACE_MS - (Date.now() - tappedAt));
          placeField(); return;
        }
        tapped = null; clearTimeout(graceTimer);
        if (now) {
          // The page moved focus on (an email step that opens the password box, Tab to the next box): the native field
          // follows it, empty (review C1-3: the last box's letters are not this one's). The same box (the cell's number
          // for it, review C2-2) that only moved keeps what was typed.
          // A guess field (a tap before the boxes were known) becomes the box's own field once it is known: the person's
          // focus is in it, so it stays the plain one until the next tap.
          if (!same(now, typing)) follow(now);
          typing = now;
        } else if (typing.id === 0) {
          // MO11: the first probe can predate the tap. A provisional masked field waits briefly for its focused probe.
          graceTimer = setTimeout(() => {
            if (typing && typing.id === 0 && fieldsSeen && remoteFocus < 0) stopTyping();
          }, 900);
        } else {
          // IB2: confirmed remote blur closes an established field in this update, before the finished picture.
          stopTyping();
        }
      }
      placeField();
    };
    // cell-chromium (QW11): what the browser itself shows over the page (its "Save password?" after a sign-in), as the
    // cell's screen shows it: the screencast never has it. A tap on the picture is a click on the prompt at that point.
    const promptPicture = document.getElementById("prompt");
    let promptShown = null;
    // helper-19: a projected native suggestion may cover a page field. That field's gesture keeps the usual
    // typing/page-click path; dismiss the picture visibly instead of choosing a native popup action underneath it.
    let promptFieldPointer = null;
    promptPicture.addEventListener("pointerdown", (e) => {
      promptFieldPointer = null;
      const p = pagePoint(e), f = p && fieldAt(p);
      if (e.button === 0 && f && (phone() || signInBox(f))) {
        promptFieldPointer = e.pointerId;
        closePrompt(promptShown?.id);
      } else e.stopPropagation();
    });
    promptPicture.addEventListener("pointerup", (e) => {
      if (e.pointerId !== promptFieldPointer) e.stopPropagation();
    });
    promptPicture.addEventListener("click", (e) => {
      // A picture update between press and release cannot turn this field gesture into a popup click.
      if (promptFieldPointer !== null) { e.preventDefault(); return; }
      const r = promptPicture.getBoundingClientRect();
      if (!promptShown || r.width < 1 || r.height < 1) return;
      send({ type: "prompt_tap", id: promptShown.id, x: Math.round((e.clientX - r.left) / r.width * promptShown.width), y: Math.round((e.clientY - r.top) / r.height * promptShown.height) });
    });
    const showPrompt = (m) => { promptShown = { id: m.id, width: m.width, height: m.height }; promptPicture.src = "data:image/png;base64," + m.png; promptPicture.hidden = false; document.body.dataset.prompt = String(m.id); };
    const closePrompt = (id) => { if (!promptShown || promptShown.id !== id) return; promptShown = null; promptPicture.hidden = true; promptPicture.removeAttribute("src"); delete document.body.dataset.prompt; };
    // Touch: one finger taps (a click) or drags (the page scrolls; zoomed in, the view moves); two fingers scroll the
    // page or, pinched, zoom the view.
    const touches = new Map();
    let gesture = null, moveQueued = null, wheel = null;
    const canvasPoint = (x, y) => { const rect = canvas.getBoundingClientRect(); const dpr = canvas.width / rect.width; return { x: (x - rect.left) * dpr, y: (y - rect.top) * dpr }; };
    const pair = () => { const [a, b] = [...touches.values()]; return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    // Scrolls the page by a finger's move (client pixels), at the point where the gesture began.
    const scrollBy = (dx, dy, at) => {
      if (!shown || !at) return;
      const rect = canvas.getBoundingClientRect(); const dpr = canvas.width / rect.width;
      const kx = shown.pageW / shown.dw * dpr, ky = shown.pageH / shown.dh * dpr;
      if (wheel === null) { wheel = { x: 0, y: 0, at }; requestAnimationFrame(() => { const w = wheel; wheel = null; send({ type: "input_mouse", eventType: "mouseWheel", x: w.at.x, y: w.at.y, deltaX: w.x, deltaY: w.y }); }); }
      wheel.x += dx * kx; wheel.y += dy * ky;
    };
    // BUGS ST1: Paste from a menu at the point, on a long press (a phone) or a right-click (a mouse). A text
    // box under the point is tapped first, so the paste goes there; anything else under it is not pressed.
    const pasteFallback = () => {
      focusScreen();
      if (framed) { try { window.parent.postMessage({ source: "tallis-live", state: "paste-open" }, location.origin); } catch (e) {} }
      else say(${js(w("cast.pasteMissed"))}, 4000);
    };
    const menuAt = (x, y, p) => {
      const f = p && fieldAt(p);
      if (f) {
        send({ type: "input_mouse", eventType: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
        send({ type: "input_mouse", eventType: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
      }
      openPasteMenu(x, y);
    };
    const LONG_PRESS_MS = 550;
    // native-browse (direction c): a flick goes on by itself and slows down, as a phone's own page does; a new touch
    // stops it. The speed is the finger's over its last moves (client pixels a millisecond).
    let fling = null;
    const FLING_MIN = 0.3, FLING_STOP = 0.02, FLING_FRICTION = 0.995;
    const stopFling = () => { if (fling) { cancelAnimationFrame(fling.frame); fling = null; delete document.body.dataset.fling; } };
    const startFling = (g) => {
      const samples = g.samples.filter((p) => g.lastAt - p.t <= 100);
      if (samples.length < 2) return;
      const a = samples[0], b = samples[samples.length - 1], dt = Math.max(1, b.t - a.t);
      let vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
      if (Math.hypot(vx, vy) < FLING_MIN || performance.now() - g.lastAt > 80) return;
      let at = performance.now();
      fling = { frame: 0 }; document.body.dataset.fling = "on";
      const step = (now) => {
        if (!fling) return;
        const ms = Math.min(50, now - at); at = now;
        const keep = Math.pow(FLING_FRICTION, ms);
        vx *= keep; vy *= keep;
        if (Math.hypot(vx, vy) < FLING_STOP) { stopFling(); return; }
        scrollBy(-vx * ms, -vy * ms, g.at);
        fling.frame = requestAnimationFrame(step);
      };
      fling.frame = requestAnimationFrame(step);
    };
    const touchDown = (e) => {
      stopFling();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 1) {
        const g = gesture = { kind: "one", at: pagePoint(e), x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, t: Date.now(), moved: false, long: false, samples: [], lastAt: performance.now() };
        // Not in the phone's own field: its long press is the phone's own menu (Paste there already works).
        // native-browse (BUGS A4): a long press on a page's box is a tap on it (when the finger lifts): the phone's own field
        // takes it, where the phone's own Paste and its keyboard's clipboard work in one step. No menu of ours, no prompt.
        if (e.target !== field && !(g.at && fieldAt(g.at))) g.timer = setTimeout(() => { if (gesture === g && !g.moved && touches.size === 1) { g.long = true; menuAt(g.startX, g.startY, g.at); } }, LONG_PRESS_MS);
      }
      else if (touches.size === 2) { const { mid, dist } = pair(); const c = canvasPoint(mid.x, mid.y); gesture = { kind: "two", mode: null, starts: new Map([...touches].map(([id, p]) => [id, { ...p }])), mid, dist, zoom: view.zoom, base: { x: (c.x - view.ox) / view.zoom, y: (c.y - view.oy) / view.zoom }, at: shown ? pagePoint({ clientX: mid.x, clientY: mid.y }) : null }; }
      else gesture = null;
    };
    const touchMove = (e) => {
      const t = touches.get(e.pointerId); if (!t) return;
      const px = t.x, py = t.y; t.x = e.clientX; t.y = e.clientY;
      if (!gesture) return;
      if (gesture.kind === "one") {
        if (!gesture.moved && Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY) > 8) { gesture.moved = true; clearTimeout(gesture.timer); }
        if (!gesture.moved) return;
        if (view.zoom > 1) { const rect = canvas.getBoundingClientRect(); const dpr = canvas.width / rect.width; view.ox += (e.clientX - px) * dpr; view.oy += (e.clientY - py) * dpr; draw2d(); }
        else {
          scrollBy(px - e.clientX, py - e.clientY, gesture.at);
          gesture.lastAt = performance.now(); gesture.samples.push({ t: gesture.lastAt, x: e.clientX, y: e.clientY });
          if (gesture.samples.length > 12) gesture.samples.shift();
        }
        return;
      }
      if (gesture.kind !== "two" || touches.size !== 2) return;
      const { mid, dist } = pair();
      if (gesture.mode === null) {
        // Decided by how each finger moved since both were down (reviews C1-7, C2-7): both the same way is a scroll;
        // apart or together is a pinch. Each finger's moves arrive one at a time, so it waits for the second finger,
        // unless the first goes far alone (a pinch with one finger held still).
        const [a, b] = [...touches.entries()].map(([id, now]) => { const s = gesture.starts.get(id) || now; return { x: now.x - s.x, y: now.y - s.y }; });
        const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
        if (Math.max(la, lb) < 16 || (Math.min(la, lb) < 8 && Math.max(la, lb) < 48)) return;
        gesture.mode = Math.min(la, lb) >= 8 && (a.x * b.x + a.y * b.y) / (la * lb) > 0.5 ? "scroll" : "zoom";
        gesture.last = gesture.mid;
      }
      if (gesture.mode === "scroll") { scrollBy(gesture.last.x - mid.x, gesture.last.y - mid.y, gesture.at); gesture.last = mid; return; }
      view.zoom = Math.min(4, Math.max(1, gesture.zoom * dist / gesture.dist));
      if (view.zoom < 1.05) view.zoom = 1;
      const c = canvasPoint(mid.x, mid.y);
      view.ox = c.x - gesture.base.x * view.zoom; view.oy = c.y - gesture.base.y * view.zoom;
      draw2d();
    };
    const touchUp = (e) => {
      bridgeDiagnostic(4, e);
      if (!touches.delete(e.pointerId)) return;
      const g = gesture;
      if (touches.size > 0 || !g) { if (touches.size < 2 && g && g.kind === "two") gesture = null; return; }
      gesture = null;
      clearTimeout(g.timer);
      if (g.long) return;   // the long press opened the Paste menu; it is no tap
      if (g.kind === "one" && g.moved && view.zoom === 1) { startFling(g); return; }
      if (g.kind !== "one" || g.moved || (Date.now() - g.t > 800 && !(g.at && fieldAt(g.at)))) return;
      // A tap on the typing bar is not a tap on the page under it.
      if (e.target === field && field.classList.contains("bar")) { const f = typing || fields[remoteFocus]; if (f && (document.activeElement !== field || !typing)) startTyping(f); return; }
      // A stationary tap keeps its press location: opening the keyboard may pan
      // the visual viewport before release without a pointermove.
      const p = g.at || pagePoint(e); if (!p) return;
      clearTimeout(againTimer); tapNo += 1;   // keyboard-cover: a newer tap ends the last one's second focus
      // In the same tap: a text field under the finger gets the native field (the phone's keyboard opens only in a tap).
      const f = fieldAt(p);
      // Review C2-1: a tap on the same box moves the page's caret there, so the native field starts over (empty) too.
      if (f) { if (!same(f, typing) || document.activeElement !== field) startTyping(f); else { typed = ""; field.value = ""; } tapped = f; tappedAt = Date.now(); focusAgain(f); }
      // first-login (BUG MO11): a tap before the cell has said where the boxes are still opens the keyboard in this tap (a
      // phone opens it only in a tap): a plain field at the finger; the list, when it comes, dresses it as the box the
      // page focused, or closes it when none has focus (onFields), or it closes by itself if the list never comes.
      // Codex review: masked (a password box) until the list says what the box is, so a password typed early is never shown.
      else if (!fieldsSeen && phone()) { const guess = { id: 0, x: p.x - 1, y: p.y - 1, w: 2, h: 2, kind: "password", ac: "", mode: "" }; startTyping(guess); focusAgain(guess); tapped = null; guessTimer = setTimeout(() => { if (!fieldsSeen) stopTyping(); }, GUESS_MS); }
      else if (typing) stopTyping();
      send({ type: "input_mouse", eventType: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
      send({ type: "input_mouse", eventType: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
    };
    // iOS may hit the canvas while another native twin holds the keyboard.
    // Transfer focus inside touchstart; a release or timer can lose user activation.
    box.addEventListener("touchstart", (e) => {
      bridgeDiagnostic(2, e);
      try {
        if (e.target !== canvas && !(e.target === promptPicture && promptFieldPointer !== null)) { bridgeDiagnostic(3,e,1); return; }
        if (e.touches.length !== 1) { bridgeDiagnostic(3,e,2); return; }
        const p = pagePoint(e.touches[0]), f = p && fieldAt(p);
        if (!p) { bridgeDiagnostic(3,e,3); return; }
        if (!f) { bridgeDiagnostic(3,e,4); return; }
        e.preventDefault();
        if (!same(f, typing) || document.activeElement !== field) startTyping(f);
        tapped = f; tappedAt = Date.now();
        bridgeDiagnostic(3,e);
      } catch (error) { bridgeDiagnostic(3,e,0,1); throw error; }
    }, { passive: false });
    for (const name of ["touchstart","touchend","pointerup"]) {
      document.addEventListener(name,e=>bridgeDiagnostic(1,e),{capture:true,passive:true});
      document.addEventListener(name,e=>bridgeDiagnostic(5,e),{passive:true});
    }
    box.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") { if (e.target !== field) e.preventDefault(); if (gesture?.timer) clearTimeout(gesture.timer); touchDown(e); return; }
      if (e.button === 2) return;   // a right-click opens the Paste menu (contextmenu), never the cell's own menu
      const p = pagePoint(e);
      // input-bridge: a click on a sign-in box puts the native field over it in the same click (see signInBox).
      const f = p && fieldAt(p);
      if (signInBox(f)) { if (!same(f, typing) || document.activeElement !== field) deskStart(f); else { tapped = f; tappedAt = Date.now(); } }
      else focusKeys();
      if (!p) return;
      e.preventDefault();
      send({ type: "input_mouse", eventType: "mousePressed", x: p.x, y: p.y, button: BUTTON[e.button] || "left", clickCount: e.detail || 1, modifiers: modifiers(e) });
    });
    box.addEventListener("pointerup", (e) => {
      if (e.pointerId === promptFieldPointer) closePrompt(promptShown?.id);
      if (e.pointerType === "touch") { try { touchUp(e); } catch (error) { bridgeDiagnostic(4,e,0,1); throw error; } return; }
      if (e.button === 2) return;
      const p = pagePoint(e); if (!p) return;
      send({ type: "input_mouse", eventType: "mouseReleased", x: p.x, y: p.y, button: BUTTON[e.button] || "left", clickCount: e.detail || 1, modifiers: modifiers(e) });
    });
    box.addEventListener("pointercancel", (e) => { if (touches.delete(e.pointerId) && touches.size === 0) { if (gesture?.timer) clearTimeout(gesture.timer); gesture = null; } });
    // A mouse's right-click, or a phone's own long-press menu outside the phone's field: our Paste menu instead.
    box.addEventListener("contextmenu", (e) => {
      if (e.target === field) return;
      e.preventDefault();
      if (gesture?.long) return;   // the long press already opened it
      menuAt(e.clientX, e.clientY, pagePoint(e));
    });
    box.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") { touchMove(e); return; }
      const p = pagePoint(e); if (!p) return;
      const queued = moveQueued === null;
      moveQueued = { type: "input_mouse", eventType: "mouseMoved", x: p.x, y: p.y, button: "none", modifiers: modifiers(e) };
      if (queued) requestAnimationFrame(() => { send(moveQueued); moveQueued = null; });
    });
    box.addEventListener("wheel", (e) => {
      const p = pagePoint(e); if (!p) return;
      e.preventDefault();
      send({ type: "input_mouse", eventType: "mouseWheel", x: p.x, y: p.y, deltaX: e.deltaX, deltaY: e.deltaY, modifiers: modifiers(e) });
    }, { passive: false });
    // live-paste: a long press in the phone's own field is its menu (Paste): a phone opens it from this event.
    box.addEventListener("contextmenu", (e) => { if (e.target !== field) e.preventDefault(); });
    // live-paste: the paste keys are the platform's (Cmd+V on a Mac, Ctrl+V elsewhere; Shift too), by the key's place
    // as well as its letter (another keyboard layout). They are not sent as keys: the browser pastes into the hidden box
    // and the paste event sends the text. The V's own key up is not sent either (no stray V when Cmd is let go first).
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || "") || /Mac OS X/.test(navigator.userAgent);
    const isPaste = (e) => (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && (e.key === "v" || e.key === "V" || e.code === "KeyV");
    let pasteKeyDown = false, pasteWait = null, composedAt = 0;
    const say = (text, ms) => { note.textContent = text; note.hidden = false; setTimeout(() => { if (note.textContent === text) note.hidden = true; }, ms); };
    const key = (eventType) => (e) => {
      // The native field sends its own (it is inside the screen box).
      if (e.isComposing || e.keyCode === 229 || (e.target === field && phone())) return;
      if (e.target === field) tapped = null;   // a key after the click: the click has landed, follow the page's focus now
      // Review (Codex) 8: Safari sends the Enter that ends a composition after compositionend, not composing: not a key.
      if (e.key === "Enter" && Date.now() - composedAt < 60) { e.preventDefault(); return; }
      if (eventType === "keyDown" && isPaste(e)) {
        pasteKeyDown = true; clearTimeout(pasteWait);
        // A browser that gives no paste here (clipboard refused): the Paste button still types it in.
        pasteWait = setTimeout(() => { document.body.dataset.pasteMissed = String(Number(document.body.dataset.pasteMissed || 0) + 1); say(framed ? ${js(w("cast.pasteMissedFramed"))} : ${js(w("cast.pasteMissed"))}, 4000); }, 700);
        return;
      }
      if (eventType === "keyUp" && pasteKeyDown && (e.key === "v" || e.key === "V" || e.code === "KeyV")) { pasteKeyDown = false; return; }
      if (eventType === "keyDown" && (e.key === "Enter" || e.key === "Tab")) flushFills();
      // The cell's browser runs on Linux, where a letter with Meta held is still typed: a Mac's Cmd goes as Ctrl (Cmd+A
      // selects all there, and no stray letter lands); elsewhere a Meta (Windows key) shortcut is the computer's own.
      let m = modifiers(e), name = e.key, code = e.code;
      if (mac && (e.metaKey || name === "Meta")) { m = (m & ~4) | (e.metaKey ? 2 : 0); if (name === "Meta") { name = "Control"; code = code === "MetaRight" ? "ControlRight" : "ControlLeft"; } }
      else if (!mac && e.metaKey && name.length === 1) return;
      e.preventDefault();
      send({ type: "input_keyboard", eventType, key: name, code, modifiers: m });
    };
    box.addEventListener("keydown", key("keyDown"));
    box.addEventListener("keyup", key("keyUp"));
    // Only a paste meant for the page: the hidden box, the screen, or the body (Firefox's target with no editable focus).
    // A paste into the phone's native field, a dialog's own box or the menu stays theirs.
    document.addEventListener("paste", (e) => {
      if (!(e.target === keys || e.target === box || e.target === document.body || e.target === document.documentElement)) return;
      e.preventDefault(); clearTimeout(pasteWait);
      // A paste late after the line said it did not arrive: it did; the line goes.
      if (note.textContent === ${js(w("cast.pasteMissed"))} || note.textContent === ${js(w("cast.pasteMissedFramed"))}) note.hidden = true;
      const text = e.clipboardData && e.clipboardData.getData("text/plain");
      if (text) { pasteText(text); document.body.dataset.pasted = String(Number(document.body.dataset.pasted || 0) + 1); }
    });
    // A typed letter never stays in the hidden box (keys are sent, not typed there); an input method's word is sent whole.
    keys.addEventListener("compositionend", (e) => { composedAt = Date.now(); if (e.data) send({ type: "input_text", text: e.data.slice(0, 4096) }); keys.value = ""; });
    keys.addEventListener("input", (e) => { if (!e.isComposing) keys.value = ""; });
    // Review (Codex) 2, 7: leaving the hidden box keeps nothing in it, and no paste key is waited on.
    keys.addEventListener("blur", () => { keys.value = ""; pasteKeyDown = false; });
    const connect = () => {
      if (over) return;
      clearTimeout(retry); retry = null;
      ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + ${JSON.stringify(`${base}/cast`)});
      ws.binaryType = "arraybuffer";
      ws.onopen = () => { failures = 0; note.hidden = true; sendSize(true); document.body.dataset.connects = String(Number(document.body.dataset.connects || 0) + 1); tell("connected"); };
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          try {
            const m = JSON.parse(event.data);
            if (m.type === "refused") { note.textContent = ${js(w("cast.agentWorking"))}; note.hidden = false; setTimeout(() => { note.hidden = true; }, 2000); }
            if (m.type === "fields" && Array.isArray(m.fields)) onFields(m);
            if (m.type === "prompt" && typeof m.png === "string" && m.width > 0 && m.height > 0) showPrompt(m);
            if (m.type === "prompt_closed") closePrompt(m.id);
            if (m.type === "select" && Array.isArray(m.options)) showMenu(m);
            if (m.type === "select_closed") {
              closeLayer("select", m.id);
              if (m.reason === "changed") { note.textContent = ${js(w("cast.listChanged"))}; note.hidden = false; setTimeout(() => { note.hidden = true; }, 4000); }
            }
            if (m.type === "dialog") { lastDialog = m; showDialog(m); }
            if (m.type === "dialog_closed") {
              closeLayer("dialog", m.id);
              // Closed by the cell, not by the customer: say what the page asked, briefly.
              if (m.by === "cell" && lastDialog && lastDialog.id === m.id) {
                note.textContent = ${js(w("cast.askedBefore"))} + (lastDialog.message || "").slice(0, 200) + ${js(w("cast.askedAfter"))};
                note.hidden = false; document.body.dataset.dialogNote = String(m.id);
                setTimeout(() => { note.hidden = true; }, 5000);
              }
            }
          } catch (e) {}
          return;
        }
        void draw(event.data);
      };
      ws.onclose = () => {
        ws = null;
        if (over) return;
        failures += 1;
        if (failures > 4) { end(); return; }
        note.textContent = ${js(w("live.reconnecting"))}; note.hidden = false;
        if (document.visibilityState === "visible") retry = setTimeout(connect, 1000 * failures);
        fetch(${JSON.stringify(`${base}/activity`)}, { method: "POST", credentials: "same-origin" }).then(async (r) => {
          if (r.status !== 410 && r.status !== 401) return;
          const b = await r.json().catch(() => null); end(b && b.endedBy);
        }).catch(() => {});
      };
    };
    // native-pane: the browser window follows the pane's size (the same request the VNC page makes).
    let sizeTimer = null;
    const askSize = async () => {
      clearTimeout(sizeTimer);
      const { width, height } = castWindowSize(Math.round(box.clientWidth), Math.round(box.clientHeight));
      if (!over && width > 0 && height > 0) {
        try { await fetch(${JSON.stringify(`${base}/size`)}, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ width, height }) }); } catch (e) {}
      }
      if (!over) sizeTimer = setTimeout(askSize, 20000);
    };
    // device-shape: a turned phone or tablet: the last picture is drawn again at once at the new size (never stretched,
    // never blank) until the cell's frame of the new shape comes; the new size goes at once (50 ms).
    new ResizeObserver(() => { draw2d(); clearTimeout(sizeTimer); sizeTimer = setTimeout(() => { void askSize(); sendSize(); draw2d(); }, 50); }).observe(box);
    // The keyboard opening or closing: the page's height follows what is still seen (the window's own size is unchanged).
    let keyboardTimer = null;
    try {
      const vv = topWindow().visualViewport;
      // input-bridge (NB1, NB3): a sheet of the phone's own closing gives no last viewport event on some phones (the
      // emulator's Brave stayed at the sheet's height): the height is read again once the screen has settled, and when
      // this page or the chat gets the focus back. A size that did not change is not sent again.
      let settleTimers = [];
      const POLL_MS = 700;
      const remeasure = () => {
        if (phone()) {
          if (visibleHeight() > lastVisibleHeight) draw2d();
          sendSize(); placeField();
        }
      };
      const onViewport = () => {
        const height = visibleHeight();
        // IB1: a keyboard or password sheet closing exposes the whole canvas at once.
        // Ask for that larger page now; the debounce otherwise leaves a grey band below
        // the keyboard-sized picture. Shrinking and the final settled read keep their delay.
        if (height > lastVisibleHeight) remeasure();
        clearTimeout(keyboardTimer); for (const t of settleTimers) clearTimeout(t);
        keyboardTimer = setTimeout(remeasure, 150);
        settleTimers = [setTimeout(remeasure, 600), setTimeout(remeasure, 1200)];
      };
      if (vv) { vv.addEventListener("resize", onViewport); vv.addEventListener("scroll", onViewport); }
      // Brave on the emulator closed its keyboard after a password pick with no viewport event for seconds (NB3: the
      // remote page stayed a sliver tall and scrolled, the picture stale, a tap on the other box missed): a phone reads
      // the height again every so often (sendSize sends only a change).
      setInterval(() => { if (!over && document.visibilityState === "visible") remeasure(); }, POLL_MS);
      for (const target of new Set([window, topWindow()])) { target.addEventListener("focus", onViewport); target.document.addEventListener("visibilitychange", onViewport); }
    } catch (e) {}
    // live-browser lane: the customer's input here and the chat's keep-alive (?via=chat) are told apart.
    const lastActivityAt = { page: 0, chat: 0 };
    const recordActivity = (via) => {
      const now = Date.now(); if (now - lastActivityAt[via] < 1000) return; lastActivityAt[via] = now;
      void fetch(${JSON.stringify(`${base}/activity`)} + (via === "chat" ? "?via=chat" : ""), { method: "POST", credentials: "same-origin", keepalive: true });
    };
    for (const name of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) window.addEventListener(name, () => recordActivity("page"), { capture: true, passive: true });
    window.addEventListener("message", (event) => {
      if (event.origin !== location.origin || event.source !== window.parent || !event.data || event.data.source !== "tallis-chat") return;
      if (event.data.type === "activity") recordActivity("chat");
      if (event.data.type === "paste" && typeof event.data.text === "string" && event.data.text.length <= 4096) { pasteText(event.data.text); focusScreen(); }
      if (event.data.type === "focus") focusScreen();
    });
${menu.script}
${look.script}
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && ws === null && failures <= 4) connect(); });
    connect();
    void askSize();
  </script>
  <script>${picker.script}
  </script>
</body>
</html>`;
}
