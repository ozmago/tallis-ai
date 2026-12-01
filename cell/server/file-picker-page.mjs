// live-browser lane (st-file-picker-policy): the control screen's part of our own file picker (file-picker.mjs). When
// a page in the cell's browser opens its file chooser, one short bar at the foot of the screen offers the customer's
// own device picker (a phone's photos and files); their pick goes into the page's file input. Shared by the VNC page
// (server.mjs liveViewHtml) and the screencast page (screencast-page.mjs).
import { FILE_MAX_BYTES } from "./file-picker.mjs";

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// base: the session's path (/live/<id>); t(key): the page's words.
export function filePickerPage({ base, t }) {
  const words = { wanted: t("live.fileWanted"), adding: t("live.fileAdding"), failed: t("live.fileFailed"), tooBig: t("live.fileTooBig") };
  const style = `
    #filebar{position:fixed;left:8px;right:8px;bottom:8px;z-index:5;display:flex;align-items:center;gap:8px;padding:8px 10px;background:#fff;color:#111;border:1px solid #d3d5d0;border-radius:12px;box-shadow:0 2px 10px rgba(0,0,0,.18);font:15px system-ui,sans-serif}
    #filebar[hidden]{display:none}
    #filetext{flex:1;min-width:0;overflow-wrap:anywhere}
    #filebar button{min-height:40px;padding:0 14px;border:1px solid #d3d5d0;border-radius:8px;background:#fff;color:#111;font:inherit}
    #filechoose{background:#1d1d1f!important;color:#fff!important;border-color:#1d1d1f!important}
    #filebar button:disabled{opacity:.5}
    @media (hover:hover) and (pointer:fine){#filebar{left:auto;max-width:420px}#filebar button{min-height:32px}}`;
  const markup = `
  <div id="filebar" role="dialog" aria-live="polite" hidden>
    <span id="filetext">${escapeHtml(words.wanted)}</span>
    <button id="filechoose" type="button">${escapeHtml(t("live.fileChoose"))}</button>
    <button id="filecancel" type="button" aria-label="${escapeHtml(t("live.fileCancel"))}">✕</button>
    <input id="filepick" type="file" hidden>
  </div>`;
  const script = `
    (() => {
      const base = ${JSON.stringify(base)};
      const words = ${JSON.stringify(words)};
      const max = ${FILE_MAX_BYTES};
      const bar = document.getElementById("filebar");
      const text = document.getElementById("filetext");
      const choose = document.getElementById("filechoose");
      const cancel = document.getElementById("filecancel");
      const pick = document.getElementById("filepick");
      let wanted = null;
      let busy = false;
      let done = false;
      let holdUntil = 0;       // a failure line stays a moment before the next look
      const show = (next) => {
        wanted = next;
        if (!next) { bar.hidden = true; return; }
        text.textContent = words.wanted;
        pick.accept = next.accept || "";
        pick.multiple = next.multiple === true;
        bar.hidden = false;
      };
      const poll = async () => {
        if (done) return;
        if (document.visibilityState === "visible" && !busy && Date.now() >= holdUntil) {
          try {
            const answer = await fetch(base + "/file", { credentials: "same-origin", cache: "no-store" });
            if (answer.status === 401 || answer.status === 410) { done = true; show(null); return; }
            if (answer.ok) { const body = await answer.json(); if (!busy && (body.wanted?.id ?? null) !== (wanted?.id ?? null)) show(body.wanted?.id ? body.wanted : null); }
          } catch (e) {}
        }
        setTimeout(poll, 1000);
      };
      const asBase64 = (file) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
        reader.onerror = () => reject(new Error(words.failed));
        reader.readAsDataURL(file);
      });
      const post = (path, body) => fetch(base + path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      choose.addEventListener("click", () => { if (wanted && !busy) { pick.value = ""; pick.click(); } });
      cancel.addEventListener("click", () => {
        const was = wanted;
        show(null);
        if (was) void post("/file/cancel", { wanted: was.id }).catch(() => {});
      });
      pick.addEventListener("change", async () => {
        const was = wanted;
        const files = [...(pick.files || [])];
        if (!was || files.length === 0) return;
        busy = true;
        choose.disabled = true;
        text.textContent = words.adding;
        try {
          if (files.reduce((sum, file) => sum + file.size, 0) > max) throw new Error(words.tooBig);
          const list = await Promise.all(files.map(async (file) => ({ name: file.name, type: file.type, lastModified: file.lastModified, data: await asBase64(file) })));
          const answer = await post("/file", { wanted: was.id, files: list });
          const body = await answer.json().catch(() => ({}));
          if (!answer.ok) throw new Error(body.error || words.failed);
          show(null);
        } catch (error) {
          text.textContent = error?.message || words.failed;
          holdUntil = Date.now() + 4000;
        } finally {
          busy = false;
          choose.disabled = false;
          pick.value = "";
        }
      });
      void poll();
    })();`;
  return { style, markup, script };
}
