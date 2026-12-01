// Lane show-me-once (2026-10-14): "an agent that can watch you work and then do your job without instructions" (SF notes
// plan, C). The customer taps "Show Tallis how" on the live screen and does the task once; the cell records the steps
// (the page, the action, the field's label or the control's name, a typed value); Done drafts a skill of theirs
// (packages/agent shown-skill.ts, by code); they edit and save it; a later request runs it with the same cards.
//
// Recording. Only on the agent's own tab, while the customer holds the live screen and no run drives the browser (the
// cell checks; a run taking the browser stops it). The cell adds a listener to that tab over a CDP session of its own,
// in an isolated world the page's scripts cannot reach: a binding (Runtime.addBinding, for that world only) and a script
// for each new document (Page.addScriptToEvaluateOnNewDocument), both removed when it stops, so nothing stays in the page.
// Only the customer's own input counts (isTrusted): a page script's synthetic click is not a step.
//
// Never recorded: the value of a password, one-time code or card field, or of a field named like one. The value never
// leaves the page (the step says only that the customer typed there, secret: true). Any other value the customer may
// mark private in the list: it is dropped at once and the draft makes it a parameter given each time.
//
// The recording lives in memory only, at most MAX_STEPS steps and MAX_MS long; Done turns it into the draft and drops it
// (nothing of it is kept unless the customer saves the draft). A restart forgets it.
//
// Saved skills are the customer's own, in their cell: /data/memory/skills/<name>/SKILL.md (DATA_LAYOUT memory: carried by
// a backup and a cell move), at most MAX_SKILLS, each checked again on every read.
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { draftFromSteps, parseShownSkill, shownSkillText, skillNameOf, ShownSkillError } from "../../packages/agent/src/shown-skill.ts";
import { widens } from "../../packages/agent/src/instructions.ts";

export const MAX_STEPS = 60;
export const MAX_MS = 30 * 60_000;
export const MAX_SKILLS = 20;
export const RECORDING_LINE = "Tallis records your steps, not your passwords.";
export const NOT_RECORDING_TEXT = "Nothing is being recorded.";
export const NO_SKILL_TEXT = "There is no such skill.";
export const WIDENS_TEXT = "Tallis always asks before a change. Take out:";
const WORLD = "tallis-show";
const BINDING = "__tallisShowStep";
const ACTIONS = new Set(["click", "type", "choose", "press"]);
const LABEL_MAX = 200;
const VALUE_MAX = 200;

const failure = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });

// The listener in the page, in the cell's isolated world. It sends one JSON step per customer action; a secret field's
// value is never read. A field is secret by its type, its autocomplete, its name or id, or its label (Codex review 1).
// The page's address goes without its query and fragment (a code may ride there), and a label or value that holds any
// secret field's current value is dropped (a page can copy a password into a label; Codex review 2). Main frame only.
export const RECORDER_SOURCE = `(() => {
  if (window.top !== window || window.__tallisShowOff) return;
  const here = () => location.origin + location.pathname;
  // Labels and values are compared with the secrets whole, and cut only when sent (Codex review R2).
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, 2000);
  const SECRET_AC = /password|one-time-code|cc-/i;
  const SECRET_WORDS = /pass(word|wd|code)?|pwd|otp|one.?time|verification.?code|security.?code|auth.?code|2fa|cvc|cvv|csc|card.?(num|number|no)|credit.?card|iban|\\bpin\\b|\\bssn\\b|social.?security/i;
  // Every secret value seen while recording is remembered (a page may clear the field after copying it: Codex review R2).
  const seen = new Set();
  const secretValues = () => { for (const el of document.querySelectorAll("input,textarea")) if (secret(el) && String(el.value || "").length >= 3) seen.add(String(el.value)); return [...seen]; };
  const holdsSecret = (text) => { const t = String(text || ""); return t !== "" && secretValues().some((v) => t.includes(v)); };
  // A stable token per field in this document, so Private follows the field even when its label changes.
  const ids = new WeakMap(); let nextId = 0;
  const fieldId = (el) => { if (!ids.has(el)) ids.set(el, "f" + (++nextId)); return ids.get(el); };
  const send = (step) => {
    const out = { ...step, url: here() };
    if (holdsSecret(out.label)) out.label = "";
    if (typeof out.value === "string" && holdsSecret(out.value)) { delete out.value; out.secret = true; }
    out.label = String(out.label || "").slice(0, 120);
    if (typeof out.value === "string") out.value = out.value.slice(0, 200);
    try { ${BINDING}(JSON.stringify(out)); } catch (_) {}
  };
  const onInput = (e) => { if (e.isTrusted && secret(e.target) && String(e.target.value || "").length >= 3) seen.add(String(e.target.value)); };
  function secret(el) {
    if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName)) return false;
    return el.type === "password" || SECRET_AC.test(el.autocomplete || el.getAttribute("autocomplete") || "")
      || SECRET_WORDS.test((el.name || "") + " " + (el.id || "") + " " + labelText(el));
  }
  function labelText(el) {
    const parts = [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title")];
    const by = el.getAttribute("aria-labelledby");
    if (by) for (const id of by.split(/\\s+/)) { const n = document.getElementById(id); if (n) parts.push(n.textContent); }
    if (el.labels) for (const l of el.labels) parts.push(l.textContent);
    const wrap = el.closest("label"); if (wrap) parts.push(wrap.textContent);
    return parts.filter(Boolean).join(" ").slice(0, 400);
  }
  const textOf = (node) => { const c = node.cloneNode(true); c.querySelectorAll("input,select,textarea,button,script,style").forEach((n) => n.remove()); return clean(c.textContent); };
  const nameOf = (el) => {
    const aria = clean(el.getAttribute("aria-label")); if (aria) return aria;
    const by = el.getAttribute("aria-labelledby");
    if (by) { const t = clean(by.split(/\\s+/).map((id) => { const n = document.getElementById(id); return n ? textOf(n) : ""; }).join(" ")); if (t) return t; }
    if (el.labels && el.labels.length) { const t = textOf(el.labels[0]); if (t) return t; }
    const wrap = el.closest("label"); if (wrap) { const t = textOf(wrap); if (t) return t; }
    for (const a of ["placeholder", "title", "alt"]) { const t = clean(el.getAttribute(a)); if (t) return t; }
    if (el.tagName === "INPUT" && /^(submit|button|reset)$/i.test(el.type)) return clean(el.value);
    if (!/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) { const t = clean(el.innerText || el.textContent); if (t) return t; const img = el.querySelector && el.querySelector("img[alt]"); if (img) return clean(img.alt); }
    return clean(el.getAttribute("name") || el.id);
  };
  const field = (el) => el && ((el.tagName === "INPUT" && !/^(submit|button|reset|checkbox|radio|image|file|hidden|range|color)$/i.test(el.type)) || el.tagName === "TEXTAREA" || el.isContentEditable);
  const roleOf = (el) => el.getAttribute("role") || (el.tagName === "A" ? "link" : el.tagName === "BUTTON" || (el.tagName === "INPUT" && /^(submit|button|reset|image)$/i.test(el.type)) ? "button"
    : el.tagName === "INPUT" && /^(checkbox|radio)$/i.test(el.type) ? el.type.toLowerCase() : el.tagName === "SUMMARY" ? "button" : "control");
  const sent = new WeakMap();
  const typed = (el) => {
    if (secret(el)) { if (!sent.has(el)) { sent.set(el, true); send({ action: "type", label: nameOf(el), secret: true, field: fieldId(el) }); } return; }
    const value = String(el.isContentEditable ? el.innerText : el.value);
    if (sent.get(el) === value) return;
    sent.set(el, value);
    send({ action: "type", label: nameOf(el), value, field: fieldId(el) });
  };
  const onClick = (e) => {
    if (!e.isTrusted) return;
    const el = e.target instanceof Element ? e.target.closest("a[href],button,input,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch]") : null;
    if (!el || field(el) || el.tagName === "SELECT") return;
    send({ action: "click", label: nameOf(el), role: roleOf(el) });
  };
  const onChange = (e) => {
    if (!e.isTrusted) return;
    const el = e.target;
    if (el.tagName === "SELECT") { const o = el.selectedOptions && el.selectedOptions[0]; send({ action: "choose", label: nameOf(el), value: o ? clean(o.text) : "", field: fieldId(el) }); return; }
    if (field(el)) typed(el);
  };
  const onKey = (e) => {
    if (!e.isTrusted || e.key !== "Enter" || !field(e.target) || e.target.tagName === "TEXTAREA") return;
    typed(e.target);
    send({ action: "press", label: nameOf(e.target), key: "Enter" });
  };
  document.addEventListener("click", onClick, true);
  document.addEventListener("change", onChange, true);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("input", onInput, true);
  window.__tallisShowOff = () => { document.removeEventListener("input", onInput, true); document.removeEventListener("click", onClick, true); document.removeEventListener("change", onChange, true); document.removeEventListener("keydown", onKey, true); delete window.__tallisShowOff; };
})();`;

const oneLine = (text, max) => String(text ?? "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
// A page address as a step keeps it: origin and path only (no user, password, query or fragment: Codex review 2).
const webUrl = (url) => { try { const u = new URL(String(url)); return u.protocol === "https:" || u.protocol === "http:" ? `${u.origin}${u.pathname}` : null; } catch { return null; } };

// One step from the page, checked: anything else is dropped. A secret step never keeps a value.
export function cleanStep(payload) {
  let raw;
  try { raw = typeof payload === "string" ? JSON.parse(payload) : payload; } catch { return null; }
  if (!raw || typeof raw !== "object" || !ACTIONS.has(raw.action)) return null;
  const url = webUrl(raw.url);
  if (!url) return null;
  const step = { url, action: raw.action, label: oneLine(raw.label, LABEL_MAX) };
  if (typeof raw.role === "string") step.role = oneLine(raw.role, 20).toLowerCase();
  if (raw.action === "press") step.key = raw.key === "Enter" ? "Enter" : "Enter";
  if (typeof raw.field === "string" && /^f\d{1,6}$/.test(raw.field)) step.field = raw.field;
  if (raw.secret === true) step.secret = true;
  else if ((raw.action === "type" || raw.action === "choose") && typeof raw.value === "string") step.value = oneLine(raw.value, VALUE_MAX);
  return step;
}

// One field of one page: its token in that document when the page gave one (Codex review R2), else its label.
const fieldKey = (step) => `${step.url}\n${step.field ?? `label:${step.label}`}`;
// Setup and cleanup never wait on the browser forever (Codex review R2).
const STEP_MS = 5000;
const inTime = (promise, ms = STEP_MS) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure(503, "the browser did not answer")), ms); timer.unref?.(); })]).finally(() => clearTimeout(timer));
};

// The one recording of the cell. `open()`: a CDP session on the agent's tab ({ send, on, off, detach }).
export class ShowRecorder {
  constructor({ now = () => Date.now(), timers = { setTimeout, clearTimeout } } = {}) {
    this.now = now;
    this.timers = timers;
    this.current = null;
  }

  // What the list under the screen shows: { recording, steps, max, line } (only to the session that started it).
  view(sessionId = null) {
    const rec = this.current;
    if (!rec || rec.sessionId !== (sessionId ?? null)) return { recording: false, steps: [], max: MAX_STEPS };
    return { recording: rec.listening, steps: rec.steps.map((s, n) => ({ n, ...s })), max: MAX_STEPS, line: RECORDING_LINE, startedAt: new Date(rec.startedAt).toISOString() };
  }

  // One start at a time (Codex review 4): the setup is one promise, a stop meanwhile waits for it and then removes
  // everything it added, and a start that was stopped during its setup answers 409.
  async start({ open, url, sessionId = null }) {
    const first = webUrl(url);
    if (!first) throw failure(409, "Open a web page first.", "nothing_here");
    if (this.starting) throw failure(409, "It is starting. Try again in a moment.", "starting");
    this.starting = true;
    try {
      if (this.current) await this.stop("again");
      this.current = null;
      const rec = { sessionId: sessionId ?? null, startedAt: this.now(), steps: [{ url: first, action: "open", label: "" }], listening: true, cdp: null, scriptId: null, timer: null, ready: null, privateFields: new Set() };
      this.current = rec;
      rec.ready = (async () => {
        const cdp = await inTime(Promise.resolve().then(open));
        rec.cdp = cdp;
        rec.onBinding = (event) => { if (event?.name === BINDING) this.add(rec, event.payload); };
        cdp.on("Runtime.bindingCalled", rec.onBinding);
        if (!rec.listening) return;
        await inTime(cdp.send("Runtime.enable"));
        await inTime(cdp.send("Page.enable"));
        await inTime(cdp.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD }));
        if (!rec.listening) return;
        rec.scriptId = (await inTime(cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER_SOURCE, worldName: WORLD }))).identifier;
        if (!rec.listening) return;
        const tree = await inTime(cdp.send("Page.getFrameTree"));
        const world = await inTime(cdp.send("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: WORLD }));
        await inTime(cdp.send("Runtime.evaluate", { expression: RECORDER_SOURCE, contextId: world.executionContextId }));
      })();
      try { await rec.ready; } catch (error) {
        await this.stop("failed");
        if (this.current === rec) this.current = null;
        throw error?.statusCode ? error : failure(503, "the browser did not answer");
      }
      if (!rec.listening || this.current !== rec) throw failure(409, "Recording stopped before it began.", "stopped");
      rec.timer = this.timers.setTimeout(() => { void this.stop("time"); }, MAX_MS);
      rec.timer?.unref?.();
      return this.view(sessionId);
    } finally {
      this.starting = false;
    }
  }

  add(rec, payload) {
    if (rec !== this.current || !rec.listening) return;
    const step = cleanStep(payload);
    if (!step) return;
    if ((step.action === "type" || step.action === "choose") && rec.privateFields.has(fieldKey(step))) { delete step.value; step.private = true; }
    rec.steps.push(step);
    if (rec.steps.length >= MAX_STEPS) void this.stop("full");
  }

  // pane-direct: the customer opened a page with the pane's address line.
  noteOpen(url) {
    const rec = this.current;
    const at = webUrl(url);
    if (!rec?.listening || !at) return;
    rec.steps.push({ url: at, action: "open", label: "" });
    if (rec.steps.length >= MAX_STEPS) void this.stop("full");
  }

  // Stops listening (a run took the browser, the time is up, Done, Cancel); the steps stay until Done or Cancel.
  // One cleanup per recording: a second stop while it runs waits for the same one (Codex review R2: overlapping stops).
  stop(reason = "stop") {
    const rec = this.current;
    if (!rec) return Promise.resolve();
    if (rec.stopping) return rec.stopping;
    rec.listening = false;
    rec.stoppedBy = reason;
    if (rec.timer) this.timers.clearTimeout(rec.timer);
    rec.stopping = (async () => {
      const quiet = (p) => inTime(Promise.resolve(p)).catch(() => {});
      await quiet(rec.ready);
      const cdp = rec.cdp;
      if (!cdp) return;
      try { cdp.off?.("Runtime.bindingCalled", rec.onBinding); } catch { /* gone */ }
      if (rec.scriptId) await quiet(cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: rec.scriptId }));
      await quiet(cdp.send("Runtime.removeBinding", { name: BINDING }));
      try {
        const tree = await inTime(cdp.send("Page.getFrameTree"));
        const world = await inTime(cdp.send("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: WORLD }));
        await quiet(cdp.send("Runtime.evaluate", { expression: "window.__tallisShowOff && window.__tallisShowOff()", contextId: world.executionContextId }));
      } catch { /* the page went away */ }
      await quiet(cdp.detach?.());
    })();
    return rec.stopping;
  }

  owned(sessionId) {
    const rec = this.current;
    if (!rec || rec.sessionId !== (sessionId ?? null)) throw failure(409, NOT_RECORDING_TEXT, "not_recording");
    return rec;
  }

  // The customer marks a typed step private: its value is dropped now.
  setPrivate(n, sessionId = null) {
    const rec = this.owned(sessionId);
    const step = Number.isInteger(n) ? rec.steps[n] : undefined;
    if (!step || (step.action !== "type" && step.action !== "choose")) throw failure(400, "There is no such step.");
    // The field stays private: this step, its earlier ones and every later one (Codex review 3).
    const key = fieldKey(step);
    rec.privateFields.add(key);
    for (const other of rec.steps) if ((other.action === "type" || other.action === "choose") && fieldKey(other) === key) { delete other.value; other.private = true; }
    return this.view(sessionId);
  }

  // Done: the draft for the editor; the recording is dropped.
  async done(title = "", sessionId = null) {
    const rec = this.owned(sessionId);
    await this.stop("done");
    this.current = null;
    if (rec.steps.length < 2) throw failure(409, "Do the task on the page first, then tap Done.", "no_steps");
    return draftFromSteps(rec.steps, title);
  }

  async cancel(sessionId = null) {
    this.owned(sessionId);
    await this.stop("cancel");
    this.current = null;
  }
}

// The customer's saved skills.
export const shownSkillsDir = (stateRoot) => join(stateRoot, "memory", "skills");

export class ShownSkillStore {
  constructor({ stateRoot }) {
    this.dir = shownSkillsDir(stateRoot);
    this.jobsDir = join(stateRoot, "memory", "skills-jobs");
  }

  names() {
    try { return readdirSync(this.dir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(e.name)).map((e) => e.name).sort(); } catch { return []; }
  }

  get(name) {
    if (typeof name !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return null;
    try { return parseShownSkill(readFileSync(join(this.dir, name, "SKILL.md"), "utf8"), name); } catch { return null; }
  }

  list() {
    return this.names().map((name) => this.get(name)).filter(Boolean).map(viewOf);
  }

  // Saves the customer's edit of a draft (or of a saved skill, `replace`: its name). Every line is checked: a line that
  // would skip a card, act without OK, spend past limits or retry a send is refused and named (decision 48 stays).
  save(draft, { replace = null } = {}) {
    const lines = [draft?.title, draft?.when, ...(Array.isArray(draft?.steps) ? draft.steps : [])].filter((l) => typeof l === "string");
    const bad = lines.filter((line) => widens(line));
    if (bad.length) throw failure(400, `${WIDENS_TEXT} "${oneLine(bad[0], 80)}"`, "widens");
    let text;
    try { text = shownSkillText(draft); } catch (error) {
      if (error instanceof ShownSkillError) throw failure(400, error.message, "format");
      throw error;
    }
    const name = skillNameOf(draft.title);
    const exists = this.names().includes(name);
    if (exists && replace !== name) throw failure(409, "You already have one with this name.", "exists");
    if (!exists && this.names().length >= MAX_SKILLS) throw failure(409, `You have ${MAX_SKILLS} already. Delete one first.`, "full");
    const folder = join(this.dir, name);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeAtomic(join(folder, "SKILL.md"), text);
    if (replace && replace !== name) this.remove(replace);
    return viewOf(parseShownSkill(text, name));
  }

  remove(name) {
    if (!this.get(name) && !this.names().includes(name)) return false;
    rmSync(join(this.dir, name), { recursive: true, force: true });
    return true;
  }

  // Download everything: each saved skill's SKILL.md, by "<name>/SKILL.md" (only those that still read as skills).
  exportFiles() {
    const out = {};
    for (const name of this.names()) {
      if (!this.get(name)) continue;
      try { out[`${name}/SKILL.md`] = readFileSync(join(this.dir, name, "SKILL.md"), "utf8"); } catch { /* gone meanwhile */ }
    }
    return out;
  }

  // The skill a job runs with, from its admission to its launch (like points.mjs: on disk, so a queued job keeps it).
  saveForJob(jobId, shown) {
    if (!/^job_[A-Za-z0-9_-]+$/.test(jobId)) return;
    mkdirSync(this.jobsDir, { recursive: true, mode: 0o700 });
    writeAtomic(join(this.jobsDir, `${jobId}.json`), JSON.stringify(shown));
  }

  takeForJob(jobId) {
    if (!/^job_[A-Za-z0-9_-]+$/.test(String(jobId))) return null;
    const path = join(this.jobsDir, `${jobId}.json`);
    let shown = null;
    try { shown = JSON.parse(readFileSync(path, "utf8")); } catch { /* none */ }
    try { unlinkSync(path); } catch { /* none */ }
    return shown && typeof shown.body === "string" ? shown : null;
  }

  // The saved skill a chat message names by its title (the longest title found in the words), or null.
  named(text) {
    const words = ` ${oneLine(text, 4000).toLowerCase()} `;
    let best = null;
    for (const skill of this.names().map((n) => this.get(n)).filter(Boolean)) {
      const title = oneLine(skill.title, 200).toLowerCase();
      if (title.length >= 3 && words.includes(title) && (!best || title.length > best.title.length)) best = skill;
    }
    return best;
  }
}

function writeAtomic(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  const fd = openSync(tmp, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

function viewOf(skill) {
  return { name: skill.name, title: skill.title, when: skill.when, site: skill.site, steps: skill.steps, examples: skill.examples, parameters: skill.parameters };
}

// The words a Run puts in the chat (the customer's request): the skill's title, its site, and the values they gave.
export function runText(skill, values = {}) {
  const given = Object.entries(values).filter(([k, v]) => skill.parameters.includes(k) && typeof v === "string" && v.trim()).map(([k, v]) => `${k}: ${oneLine(v, 80)}`);
  return `${skill.title} on ${skill.site}${given.length ? ` (${given.join(", ")})` : ""}`;
}

export function isShowRoute(pathname) {
  return pathname === "/chat/show" || pathname.startsWith("/chat/show/") || pathname === "/chat/skills" || pathname.startsWith("/chat/skills/");
}

// The routes (customer routes under /chat/, so the front door passes them):
//   GET  /chat/show                   the recording now (this session's)
//   POST /chat/show/start             start recording the agent's tab (the customer holds the live screen, no run drives)
//   POST /chat/show/private {n}       drop the value of step n
//   POST /chat/show/done {title}      the draft; the recording is dropped
//   POST /chat/show/cancel            drop the recording
//   GET  /chat/skills                 the saved skills
//   POST /chat/skills {draft, replace?}          save (checked)
//   POST /chat/skills/<name>/delete
//   POST /chat/skills/<name>/run {values, clientMessageId, agentId?, chatId?}   start it as a request in the chat
// `mayRecord()`: null when the customer may record now, else { status, error, code }.
export async function showRoute(request, response, url, { recorder, store, sessionId = null, readJson, mayRecord, open, pageUrl, admit }) {
  const send = (status, value) => {
    response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
  };
  const path = url.pathname;
  const post = request.method === "POST";
  try {
    if (path === "/chat/show" && request.method === "GET") return send(200, recorder.view(sessionId));
    if (path === "/chat/show/start" && post) {
      const why = await mayRecord();
      if (why) return send(why.status, { error: why.error, ...(why.code ? { code: why.code } : {}) });
      return send(200, await recorder.start({ open, url: pageUrl(), sessionId }));
    }
    if (path === "/chat/show/private" && post) {
      const body = await readJson(request, 256);
      return send(200, recorder.setPrivate(body?.n, sessionId));
    }
    if (path === "/chat/show/done" && post) {
      const body = await readJson(request, 1024);
      return send(200, { draft: await recorder.done(typeof body?.title === "string" ? body.title : "", sessionId) });
    }
    if (path === "/chat/show/cancel" && post) {
      await recorder.cancel(sessionId);
      return send(200, recorder.view(sessionId));
    }
    if (path === "/chat/skills" && request.method === "GET") return send(200, { skills: store.list() });
    if (path === "/chat/skills" && post) {
      const body = await readJson(request, 32 * 1024);
      const replace = typeof body?.replace === "string" ? body.replace : null;
      return send(200, { skill: store.save(body?.draft ?? {}, { replace }) });
    }
    const one = /^\/chat\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(delete|run)$/.exec(path);
    if (one && post) {
      if (one[2] === "delete") return store.remove(one[1]) ? send(200, { deleted: one[1] }) : send(404, { error: NO_SKILL_TEXT });
      const skill = store.get(one[1]);
      if (!skill) return send(404, { error: NO_SKILL_TEXT });
      const body = await readJson(request, 8 * 1024);
      if (typeof body?.clientMessageId !== "string" || !body.clientMessageId.trim()) return send(400, { error: "clientMessageId is required" });
      const values = body.values && typeof body.values === "object" ? Object.fromEntries(Object.entries(body.values).filter(([, v]) => typeof v === "string")) : {};
      const answer = await admit({ text: runText(skill, values), clientMessageId: body.clientMessageId, shown: { name: skill.name, values },
        ...(typeof body.agentId === "string" ? { agentId: body.agentId } : {}), ...(typeof body.chatId === "string" ? { chatId: body.chatId } : {}) });
      return send(202, answer);
    }
    return send(405, { error: "method not allowed" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    return send(status, { error: status === 500 ? "internal server error" : error.message, ...(error?.code && status !== 500 ? { code: error.code } : {}) });
  }
}
