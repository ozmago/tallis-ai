// Browser downloads into the customer's files (files-2 slice 3; OpenClaw's pw-download-capture, the idea copied).
// Chromium saves each download into /data/downloads (attach's downloadsDir). This watcher keeps one only when it
// starts on the run's own page (or a window that page opened) while a run the customer started drives the browser, or
// (save-files F1) on any tab while the person holds the live screen and no run drives it (theirs: no run id); it
// moves it into the file store as source "downloaded" with the site of the page it started on (sniffed, capped and
// named like an upload; never opened or run), removes the browser's copy, and tells the chat (file_added, from the
// store's record). One download at a time. Anything else is cancelled and the folder emptied, with a fixed line in the
// chat (never a file name: it comes from the page): a download outside a run or from another tab, a second one at
// once, one over 25 MB or the tenant's room (checked on every write), one still coming in when its job ends, or one
// that takes over 5 minutes. While a download comes in its size is checked every 25 ms (and on each write where the
// system lets the cell watch the folder), so it can pass its room by a few MB at most before it is stopped.
import { createReadStream, existsSync, readdirSync, rmSync, statSync, watch as watchDir } from "node:fs";
import { join } from "node:path";

import { siteKeyOf } from "../../packages/broker/src/site-stop.ts";
import { MAX_FILE_BYTES } from "./files.mjs";

export const DOWNLOADS_DIR = "/data/downloads";
export const DOWNLOAD_DEADLINE_MS = 5 * 60_000;
export const DOWNLOAD_TEXT = Object.freeze({
  outsideRun: "Tallis keeps downloads from its jobs and from you on the live screen. This download was not kept.",
  oneAtATime: "Tallis keeps one download at a time. A second download was stopped and not kept.",
  tooBig: "A download was over the size limit (25 MB, or the room left in your files), so it was stopped and not kept.",
  runEnded: "A download was still coming in when its job ended, so it was stopped and not kept.",
  tooLong: "A download took more than 5 minutes, so it was stopped and not kept.",
  failed: "A download did not finish, so nothing was kept.",
});

const fileRef = (file) => ({ fileId: file.fileId, name: file.name, contentType: file.contentType, bytes: file.bytes });

// The site a page is on: its registrable domain (the site guard's key), or null for a page that is not a web page.
export function siteOfUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? siteKeyOf(u.origin) : null;
  } catch { return null; }
}

export class DownloadWatcher {
  // context: the attached browser's context; page: the run's own page (the one Tallis drives). run(): the run holding
  // the browser now ({ runId, jobId }) or null. you(): the person holds the live screen and no run drives it (save-files
  // F1). append(event): the chat's event log.
  constructor({ context, page, dir = DOWNLOADS_DIR, files, run, you = () => false, append, pollMs = 200, activePollMs = 25, maxBytes = MAX_FILE_BYTES, deadlineMs = DOWNLOAD_DEADLINE_MS, now = () => Date.now() }) {
    this.activePollMs = activePollMs;
    this.dir = dir;
    this.runPage = page;
    this.files = files;
    this.run = run;
    this.you = you;
    this.append = append;
    this.maxBytes = maxBytes;
    this.deadlineMs = deadlineMs;
    this.now = now;
    this.current = null;             // { download, owner, origin, startedAt, stop } of the one download coming in
    this.pending = new Set();        // promises of downloads being handled (tests wait on them)
    this.popups = new WeakSet();     // windows opened from the run's page, directly or through other popups
    // ops-hardening (review f3): every listener is kept, so close() removes them all (a reconnect makes a new watcher
    // in the same context; the old one must not cancel the new tab's downloads as "outside a job").
    this.listeners = [];
    const on = (emitter, event, fn) => { emitter.on(event, fn); this.listeners.push([emitter, event, fn]); };
    const follow = (p) => on(p, "popup", (popup) => { this.popups.add(popup); follow(popup); });
    if (page) follow(page);
    // Leftovers of a stopped cell are removed first.
    this.clear();
    // Every tab is watched, so a download from any other tab is cancelled instead of left on disk.
    const hook = (p) => on(p, "download", (download) => this.track(this.handle(download, p)));
    for (const p of context.pages()) hook(p);
    on(context, "page", hook);
    // The size is also checked on each write to the folder where inotify is there (it can run out: never relied on).
    try { this.watcher = watchDir(dir, () => this.check()); this.watcher.on("error", () => {}); } catch { this.watcher = null; }
    this.timer = setInterval(() => this.check(), pollMs);
    this.timer.unref?.();
  }

  track(promise) {
    this.pending.add(promise);
    promise.finally(() => this.pending.delete(promise));
  }
  settled() { return Promise.allSettled([...this.pending]); }
  close() {
    clearInterval(this.timer);
    this.watcher?.close();
    for (const [emitter, event, fn] of this.listeners.splice(0)) { try { emitter.off(event, fn); } catch { /* a closed page */ } }
  }

  // The room a download may take now: the file cap or what is left of the tenant's room, whichever is smaller.
  room() {
    const { bytes, maxTenantBytes } = this.files.usage();
    return Math.max(0, Math.min(this.maxBytes, maxTenantBytes - bytes));
  }

  // The one download coming in is stopped when the folder holds more than its room, its job is no longer the run
  // holding the browser, or its time is up.
  check() {
    const current = this.current;
    if (!current || current.stop) return;
    let total = 0;
    try { for (const name of readdirSync(this.dir)) { try { total += statSync(join(this.dir, name)).size; } catch { /* gone */ } } } catch { /* no folder */ }
    const holder = this.run();
    // The person's own download is theirs to the end: a run taking the browser meanwhile does not stop it.
    const reason = total > this.room() ? "tooBig"
      : !current.owner.you && holder?.jobId !== current.owner.jobId ? "runEnded"
      : this.now() - current.startedAt > this.deadlineMs ? "tooLong" : null;
    if (!reason) return;
    current.stop = reason;
    void current.download.cancel().catch(() => {});
  }

  async handle(download, page) {
    // Who and where are fixed when the download starts (review F2, F6).
    // While the person holds the live screen and no run drives it, the download is theirs, on any tab (the run's own,
    // paused or waiting for them, too: Codex review); else it is the run's, from the run's own page only.
    const run = this.run();
    const yours = this.you() === true;
    const owner = yours ? { you: true, runId: null, jobId: null } : run;
    const origin = siteOfUrl(page.url()) ?? siteOfUrl(download.url());
    const refuse = async (text, runId) => {
      await download.cancel().catch(() => {});
      await download.delete().catch(() => {});
      this.append({ type: "agent_message", ...(runId ? { runId } : {}), text });
      return null;
    };
    if (owner === null || (!yours && !this.fromRunPage(page))) return refuse(DOWNLOAD_TEXT.outsideRun);
    if (this.current) return refuse(DOWNLOAD_TEXT.oneAtATime, owner.runId);
    const current = { download, owner, origin, startedAt: this.now(), stop: null };
    const ofRun = owner.runId ? { runId: owner.runId } : {};   // the person's own download has no run
    this.current = current;
    const fast = setInterval(() => this.check(), this.activePollMs);
    let path = null;
    try {
      this.check();
      // Resolves when the download finishes, or when check() cancels it (size, job ended, deadline).
      path = await download.path().catch(() => null);
      const failure = path ? await download.failure().catch(() => "failed") : "failed";
      if (current.stop || !path || failure) {
        this.append({ type: "agent_message", ...ofRun, text: DOWNLOAD_TEXT[current.stop ?? "failed"] });
        return null;
      }
      if (statSync(path).size > this.room()) {
        this.append({ type: "agent_message", ...ofRun, text: DOWNLOAD_TEXT.tooBig });
        return null;
      }
      const file = await this.files.add({
        source: "downloaded", name: download.suggestedFilename(), body: createReadStream(path), declaredBytes: statSync(path).size,
        runId: owner.runId, jobId: owner.jobId, ...(origin ? { origin } : {}),
      });
      this.append({ type: "file_added", file: fileRef(file), source: "downloaded", ...(origin ? { origin } : {}), ...ofRun });
      return file;
    } catch (error) {
      this.append({ type: "agent_message", ...ofRun, text: error?.statusCode === 413 ? DOWNLOAD_TEXT.tooBig : DOWNLOAD_TEXT.failed });
      return null;
    } finally {
      clearInterval(fast);
      this.current = null;
      await download.delete().catch(() => {});
      // One download at a time: with it done, nothing in the folder is wanted (a partial .crdownload included).
      this.clear();
    }
  }

  // The run's own page, or a window opened from it (directly or through other popups).
  fromRunPage(page) { return page === this.runPage || this.popups.has(page); }

  // Removes everything in the downloads folder (at start, and after each download).
  clear() {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) rmSync(join(this.dir, name), { recursive: true, force: true });
  }
}
