// Observe browser lifetime only. No page attachment, tab policy, mutation or replay.
import { connectBrowser } from "./browser-window.mjs";

// R7 (2026-11-04): a passive watch of the cell's Chromium during a native turn; it never reads or changes a page. A browser
// that is gone ends the turn once, plainly, instead of nine tool timeouts. F11 (2026-11-05): the cell's browser watchdog
// restarts a hung Chromium and it is back on the same port within seconds, and the pinned OpenClaw drops its cached CDP
// connection on close and reconnects on its next call. So a close is not yet a loss: the watch tries the port again for up
// to returnMs; a browser back in time is watched again with nothing said, and only one that stays gone calls onLost, once.
// An attempt begun inside returnMs that connects after it still counts as back (Codex review, kept): the browser answers,
// so the turn can go on; the overrun is at most one connect timeout (1.5 s).
export async function watchNativeBrowser({ cdpPort = 9222, onLost, connect = () => connectBrowser(cdpPort, { timeoutMs: 1500 }), retryMs = 500, returnMs = 15_000, now = Date.now } = {}) {
  let closed = false, timer, connection, lostAt = null;
  const stop = () => { closed = true; clearTimeout(timer); connection?.close(); connection = null; };
  const retry = () => { if (!closed) { timer = setTimeout(() => { void attach(); }, retryMs); timer.unref?.(); } };
  const attach = async () => {
    let next, armed = false;
    try {
      next = await connect();
      if (closed) { next.close(); return; }
      connection = next;
      next.onClose(() => {
        if (closed || !armed) return;
        armed = false; connection = null; lostAt ??= now();
        retry();
      });
      await next.send("Browser.getVersion");
      if (closed) { next.close(); return; }
      armed = true; lostAt = null;
    } catch {
      // Initial absence is not evidence that a turn lost its pages: retry only this read, for as long as the turn runs;
      // text and memory work can still go on while Chromium is starting. After a close, the same read, up to returnMs.
      next?.close(); if (connection === next) connection = null;
      if (closed) return;
      if (lostAt !== null && now() - lostAt >= returnMs) { stop(); onLost(); return; }
      retry();
    }
  };
  await attach();
  return stop;
}
