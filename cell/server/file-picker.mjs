// live-browser lane (st-file-picker-policy): our own file picker for the live screen. The cell's Chromium never opens
// its GTK file dialog (managed policy AllowFileSelectionDialogs false: in the narrow pane it was cut, and on a phone it
// showed the cell's own disk). While the customer holds the control screen, every tab's file chooser is caught over
// CDP instead (Page.setInterceptFileChooserDialog), and the screen's page offers the customer's own device picker. The
// files they pick are built inside the page (as Playwright does for a remote browser): Chromium reads nothing from the
// cell's disk. The customer's own action on their own screen: no card (the agent's uploads stay web.upload, decision 25).
import { randomBytes } from "node:crypto";

import { connectBrowser } from "./browser-window.mjs";

export const FILE_MAX_BYTES = 25 * 1024 * 1024;     // all files of one pick together
export const FILE_MAX_COUNT = 10;
export const WANTED_TTL_MS = 10 * 60_000;            // a chooser nobody answered is dropped

// A file name as the page may see it: no path, no control characters, at most 200 characters; never empty.
export function safeName(name) {
  const base = String(name ?? "").split(/[\\/]/).pop().replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, "").trim();
  return Array.from(base).slice(0, 200).join("") || "file";
}

// A media type as the page may see it ("" when it does not look like one).
export function safeType(type) {
  const text = String(type ?? "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$/.test(text) ? text : "";
}

// In the page, on the file input: is it still a connected file input? Then its accept and multiple.
const DESCRIBE = `function () {
  if (!(this instanceof HTMLInputElement) || this.type !== "file" || !this.isConnected || this.disabled) return null;
  return { accept: String(this.accept || "").slice(0, 200), multiple: this.multiple === true };
}`;
// In the page: the files go into the input as the customer's own pick (input, then change), as a real pick does.
const SET_FILES = `function (files) {
  if (!(this instanceof HTMLInputElement) || this.type !== "file" || !this.isConnected || this.disabled) return false;
  const transfer = new DataTransfer();
  for (const file of files) {
    const binary = atob(file.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    transfer.items.add(new File([bytes], file.name, { type: file.type, lastModified: file.lastModified }));
  }
  this.files = transfer.files;
  this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}`;
const CANCEL = `function () { if (this instanceof HTMLInputElement && this.isConnected) this.dispatchEvent(new Event("cancel", { bubbles: true })); return true; }`;

export class FilePicker {
  // may(): does the customer hold the control screen with no run driving the browser? Asked when a chooser opens, when
  // the screen asks, and in the same tick as the files go in. front(): the target id of the tab the live screen shows
  // (null: not known), or null for no such check (tests): an offer is shown and taken only on its own tab (Codex review
  // of this lane: a chooser left on a tab behind must never take a file picked over another).
  // connect(): a browser-level CDP connection (connectBrowser).
  constructor({ cdpPort = 9222, connect = () => connectBrowser(cdpPort), may = () => false, front = null, now = () => Date.now(), log = () => {} } = {}) {
    this.connect = connect;
    this.may = may;
    this.front = front;
    this.now = now;
    this.log = log;
    this.connection = null;
    this.starting = null;
    this.generation = 0;
    this.targets = new Map();  // CDP session id -> its tab's target id
    this.pending = null;       // { id, sessionId, targetId, backendNodeId, accept, multiple, at }
  }

  // Is the offer's tab the one the live screen shows? Always true without a front() check.
  async onItsTab(pending) {
    if (typeof this.front !== "function") return true;
    let shown = null;
    try { shown = await this.front(); } catch { shown = null; }
    return typeof shown === "string" && shown === pending.targetId;
  }

  // The customer's control screen opened: catch every tab's chooser (those there now and those opened later).
  async start() {
    if (this.connection || this.starting) return this.starting;
    const generation = ++this.generation;
    this.starting = (async () => {
      let connection;
      try { connection = await this.connect(); } catch (error) { this.log(`file picker: no browser (${error.message})`); return false; }
      if (generation !== this.generation) { connection.close?.(); return false; }
      this.connection = connection;
      connection.onClose?.(() => { if (this.connection === connection) { this.connection = null; this.pending = null; } });
      connection.onEvent?.((message) => this.onEvent(connection, message));
      try {
        await connection.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "page", exclude: false }] });
      } catch (error) {
        this.log(`file picker: tabs not watched (${error.message})`);
      }
      return true;
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  // The control screen closed: nothing is caught any more (the policy still keeps the GTK dialog shut).
  stop() {
    this.generation += 1;
    this.pending = null;
    this.targets.clear();
    const connection = this.connection;
    this.connection = null;
    connection?.close?.();
  }

  onEvent(connection, message) {
    if (message.method === "Target.attachedToTarget") {
      const sessionId = message.params?.sessionId;
      if (message.params?.targetInfo?.type !== "page" || !sessionId) return;
      this.targets.set(sessionId, message.params.targetInfo.targetId ?? null);
      void (async () => {
        await connection.send("Page.enable", {}, sessionId);
        await connection.send("Page.setInterceptFileChooserDialog", { enabled: true }, sessionId);
      })().catch(() => { /* a tab that closed meanwhile */ });
      return;
    }
    if (message.method === "Target.detachedFromTarget") {
      if (this.pending?.sessionId === message.params?.sessionId) this.pending = null;
      this.targets.delete(message.params?.sessionId);
      return;
    }
    if (message.method === "Page.fileChooserOpened" && message.sessionId) {
      const { backendNodeId, mode } = message.params ?? {};
      if (typeof backendNodeId !== "number") return;
      // A chooser a run opened (its own upload waits on it through Playwright) is never offered to the customer.
      if (!this.may()) return;
      void this.offer(connection, message.sessionId, backendNodeId, mode === "selectMultiple").catch(() => {});
    }
  }

  async offer(connection, sessionId, backendNodeId, multiple) {
    const described = await this.call(connection, sessionId, backendNodeId, DESCRIBE, []);
    if (!described || connection !== this.connection) return;
    this.pending = { id: `file_${randomBytes(9).toString("base64url")}`, sessionId, targetId: this.targets.get(sessionId) ?? null, backendNodeId, accept: described.accept, multiple: multiple || described.multiple, at: this.now() };
  }

  // What the screen's page shows: { id, accept, multiple } while a chooser waits on the tab in front, else null. A run
  // that takes the browser drops the offer; one on a tab behind waits there until that tab is in front again.
  async wanted() {
    const pending = this.pending;
    if (!pending) return null;
    if (this.now() - pending.at > WANTED_TTL_MS || !this.may()) { if (this.pending === pending) this.pending = null; return null; }
    if (!(await this.onItsTab(pending)) || this.pending !== pending) return null;
    return { id: pending.id, accept: pending.accept, multiple: pending.multiple };
  }

  // The customer's pick for chooser `id`: [{ name, type, bytes: Buffer, lastModified? }]. { ok: true } once the page's
  // input holds them; else { ok: false, code } ("gone": no such chooser now; "too_big"; "too_many"; "agent_working";
  // "page_changed": the input went away).
  async put(id, files) {
    const pending = this.pending;
    if (!pending || pending.id !== id || !this.connection) return { ok: false, code: "gone" };
    if (!Array.isArray(files) || files.length === 0) return { ok: false, code: "gone" };
    if (files.length > FILE_MAX_COUNT || (!pending.multiple && files.length > 1)) return { ok: false, code: "too_many" };
    if (files.reduce((sum, file) => sum + file.bytes.length, 0) > FILE_MAX_BYTES) return { ok: false, code: "too_big" };
    if (!this.may()) { this.pending = null; return { ok: false, code: "agent_working" }; }
    // Used up before anything is awaited (Codex review: two posts of one pick must never set the files twice).
    this.pending = null;
    if (!(await this.onItsTab(pending))) return { ok: false, code: "other_tab" };
    const payload = files.map((file) => ({
      name: safeName(file.name), type: safeType(file.type), data: file.bytes.toString("base64"),
      lastModified: Number.isSafeInteger(file.lastModified) && file.lastModified > 0 ? file.lastModified : this.now(),
    }));
    // The last look is in the same tick as the call that sets the files (Codex review: a run that took the browser
    // while the node was resolved gets nothing).
    let refused = false;
    let set = false;
    const still = () => { refused = !this.may() || !this.connection; return !refused; };
    try { set = await this.call(this.connection, pending.sessionId, pending.backendNodeId, SET_FILES, [payload], still); } catch { set = false; }
    if (refused) return { ok: false, code: "agent_working" };
    return set === true ? { ok: true } : { ok: false, code: "page_changed" };
  }

  // The customer closed the picker without a file: the page hears "cancel", as from a real dialog.
  async cancel(id) {
    const pending = this.pending;
    if (!pending || pending.id !== id) return false;
    this.pending = null;
    try { await this.call(this.connection, pending.sessionId, pending.backendNodeId, CANCEL, []); } catch { /* the page went away */ }
    return true;
  }

  // `still()`: asked after the node is resolved, with nothing awaited before the call goes out; false sends nothing.
  async call(connection, sessionId, backendNodeId, fn, args, still = () => true) {
    if (!connection) return null;
    const { object } = await connection.send("DOM.resolveNode", { backendNodeId }, sessionId);
    if (!object?.objectId) return null;
    try {
      if (!still()) return null;
      const answer = await connection.send("Runtime.callFunctionOn", {
        objectId: object.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: false,
      }, sessionId);
      return answer?.exceptionDetails ? null : answer?.result?.value ?? null;
    } finally {
      void connection.send("Runtime.releaseObject", { objectId: object.objectId }, sessionId).catch(() => {});
    }
  }
}
