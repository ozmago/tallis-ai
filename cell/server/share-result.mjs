// share-result (parity gap 8): "Look what it did for me." A done job shared with its steps. The cell builds the copy,
// the customer sees that exact page in the chat, and only then does the cell push one frozen copy to the sign-in site
// (apps/signin-web/lib/share.ts) with its notify token. The cell itself stays private: no share page is served here.
//   POST /chat/shares/preview        { jobId } -> { copy, proofId, previewSha }  (nothing leaves the cell)
//   POST /chat/shares                { jobId, previewSha, proof } -> 201 { shareId, url }  (the copy is built again here
//                                    and must be the one the customer saw: else 409)
//   GET  /chat/shares                this cell's links, with how often each was opened (Settings, Your data; the job)
//   POST /chat/shares/<id>/revoke    the sign-in site deletes it, then this cell forgets it
//   GET  /chat/shares/invite         share-invite: { left, url } (the customer's free invite links, 0 when the site cannot
//                                    say; the link the "Done by my Tallis" card would carry, or null)
//   POST /chat/shares/invite         share-invite: { url } the card was shared with: the site keeps it for the counts
// What a copy holds: the request in the customer's words after the redaction pass below, one line per step from a
// closed set of words (a tool's kind and, for an opened site, its host; never a tool's arguments, a result, page text or
// the agent's own words), the result as counts (as on the "Done by my Tallis" card) and the day. Left out always: page
// text, messages, Memory, files, names the run met. The redaction is code, never the model: emails, phones, links,
// handles, numbers, the names this job met (its contacts, approval cards, report and receipt targets) and capitalised
// words that read as names. The customer's own check comes after it, on the preview.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROUTE = /^\/chat\/shares(?:\/preview|\/invite|\/([A-Za-z0-9_-]{22})\/revoke)?$/;
export const isShareRoute = (pathname) => ROUTE.test(pathname);
const JOB_ID = /^job_[A-Za-z0-9_-]{1,64}$/;
const RUN_ID = /^run_[A-Za-z0-9]{1,64}$/;
export const LIMITS = { request: 300, step: 80, steps: 40, result: 6 };
const MAX_LINKS = 50;

// The same words as apps/chat/src/share-card.ts (the card the customer may already share).
const KINDS = {
  "linkedin.connect": { group: "invite", one: "invitation sent", many: "invitations sent", step: "Invitation sent" },
  "linkedin.connect_note": { group: "invite", one: "invitation sent", many: "invitations sent", step: "Invitation sent" },
  "linkedin.message": { group: "message", one: "message sent", many: "messages sent", step: "Message sent" },
  "web.other": { group: "change", one: "change made on a site", many: "changes made on sites", step: "Change made on the site" },
  "web.upload": { group: "upload", one: "file put on a site", many: "files put on sites", step: "File put on the site" },
};

// ------------------------------------------------------------------------------------------------ redaction
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_RE = /[^\s@<>()"']+@[^\s@<>()"']+\.[A-Za-z]{2,}/g;
const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/g;
const HANDLE_RE = /(^|[^\p{L}\p{N}])@[\p{L}\p{N}_.-]{2,}/gu;
// Words a capital letter does not make a name.
const NOT_NAMES = new Set(["I", "I'm", "I'd", "I'll", "I've", "Tallis", "OK", "Ok"]);

// The words of a name the job met, for the whole-word pass (each word of 3 letters or more, and the whole name).
export function namesOf(values) {
  const out = new Set();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const name = value.normalize("NFKC").trim();
    if (name.length < 2 || name.length > 120) continue;
    out.add(name);
    for (const word of name.split(/[^\p{L}\p{N}'’-]+/u)) if (word.length >= 3) out.add(word);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

// A URL's last path words (a profile's slug often is the person's name): "/in/jun-gong/" gives "jun", "gong", "jungong".
export function slugNames(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const last = decodeURIComponent(parts.at(-1) ?? "");
    if (!last || last.length > 80) return [];
    const words = last.split(/[-_.\s]+/).filter((w) => /^\p{L}{3,}$/u.test(w));
    return words.length ? [...words, words.join("")] : [];
  } catch { return []; }
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function redact(text, names = []) {
  let out = String(text ?? "").normalize("NFKC").replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ");
  out = out.replace(URL_RE, "[link]").replace(EMAIL_RE, "[email]").replace(PHONE_RE, "[phone]").replace(HANDLE_RE, "$1[name]");
  for (const name of names) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, "giu"), "[name]");
  // Word by word: numbers (a short count stays), then capitalised words that read as names.
  const tokens = out.split(/(\s+)/);
  let sentenceStart = true;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^\s+$/.test(token) || token === "") continue;
    const core = token.replace(/^[^\p{L}\p{N}[]+|[^\p{L}\p{N}\]]+$/gu, "");
    const lead = token.slice(0, token.indexOf(core));
    const tail = token.slice(token.indexOf(core) + core.length);
    let next = core;
    if (/\d/.test(core) && ((core.match(/\d/g) ?? []).length >= 3 || /\p{L}/u.test(core))) next = "[number]";
    else if (/^\p{Lu}/u.test(core) && !NOT_NAMES.has(core) && /\p{Ll}/u.test(core)) {
      // At the start of a sentence a capital is grammar, unless the next word is capitalised too (a full name).
      const following = tokens.slice(i + 1).find((t) => t.trim() !== "")?.replace(/^[^\p{L}]+/u, "") ?? "";
      if (!sentenceStart || /^\p{Lu}\p{Ll}/u.test(following)) next = "[name]";
    }
    tokens[i] = `${lead}${next}${tail}`;
    sentenceStart = /[.!?:]$/.test(token);
  }
  // "[name] [name]" reads as one name.
  return tokens.join("").replace(/\[name\](?:[\s,]+\[name\])+/g, "[name]").replace(/\s+/g, " ").trim();
}

// ------------------------------------------------------------------------------------------------ steps
const READ_TOOLS = new Set(["snapshot", "readList", "scroll", "siteRead"]);
const WORDS = {
  webSearch: "Searched the web", click: "Clicked on the page", type: "Filled in a field", proposeContact: "Drafted a message",
  showPlan: "Made a plan", askCustomer: "Asked a question", readFile: "Read a file", saveFile: "Saved a file", editFile: "Fixed a file", listFiles: "Looked in the files",
  remember: "Saved a note", addRows: "Updated a table", updateRows: "Updated a table", proposeTable: "Proposed a table",
  accountRead: "Read a connected account", accountChange: "Changed something in a connected account", requestHelp: "Asked for help signing in",
};
// agent-honest item 1: a help request the browser refused ("nobody was asked") asked nobody, so it is no step to show.
const FAILED = /→ (?:not run|error|refused|blocked|cut off|the wait for the customer ran out|the customer stopped|nobody was asked)/i;

// A site's host for "Opened <host>", or null for an address or a local name.
export function hostOf(raw) {
  try {
    const host = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, "");
    if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || /\.(?:local|localhost|test|internal|example|invalid)$/.test(host)) return null;
    return /^[a-z0-9.-]{3,60}$/.test(host) ? host : null;
  } catch { return null; }
}

// The site a host belongs to: its last two labels, or three under a country's co/com/org (a.b.co.uk -> b.co.uk). A
// subdomain may be a person's name (Codex review); the site seldom is, and the customer checks it on the preview.
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu"]);
export function siteOf(host) {
  const labels = host.split(".");
  const n = labels.length >= 3 && labels.at(-1).length === 2 && SECOND_LEVEL.has(labels.at(-2)) ? 3 : 2;
  return labels.slice(-n).join(".");
}

export function capSteps(out) {
  return out.length > LIMITS.steps ? [...out.slice(0, LIMITS.steps - 1), `And ${out.length - LIMITS.steps + 1} more steps`] : out;
}

// One short line per step of the run record's history ("s3 click ref=e1 → ok; ..."), in order, the same line twice in
// a row once. Only the tool's name (and an opened site's host) is read: never its arguments or its result's words.
export function stepLines(history, names = [], { cap = true } = {}) {
  const steps = [];
  const byNumber = new Map();
  for (const line of Array.isArray(history) ? history.map(String) : []) {
    const m = /^s(\d+) ([A-Za-z]+)(.*)$/s.exec(line);
    if (!m) continue;
    let step = byNumber.get(m[1]);
    if (!step) { step = { tool: m[2], lines: [] }; byNumber.set(m[1], step); steps.push(step); }
    step.lines.push(`${m[2]}${m[3]}`);
  }
  const out = [];
  const push = (text) => { if (text && out.at(-1) !== text) out.push(text); };
  for (const step of steps) {
    const first = step.lines[0];
    const last = step.lines.at(-1);
    if (step.tool === "outwardAction") {
      const kind = KINDS[/\bkind=([\w.]+)/.exec(first)?.[1]];
      if (step.lines.some((l) => l.includes("waiting for the customer"))) push("Asked for a yes on a card");
      if (/verified done/i.test(last)) push(`${kind?.step ?? "Done on the site"}, checked on the page`);
      continue;
    }
    if (FAILED.test(last)) continue;
    if (step.tool === "navigate" || step.tool === "webFetch") {
      const raw = step.tool === "navigate" ? /\burl=(\S+)/.exec(first)?.[1] : /^webFetch (\S+)/.exec(first)?.[1];
      const found = raw ? hostOf(raw) : null;
      const host = found ? siteOf(found) : null;
      const safe = host && redact(host, names) === host ? host : null;
      push(safe ? `Opened ${safe}` : "Opened a site");
    } else if (READ_TOOLS.has(step.tool)) push("Read the page");
    else if (WORDS[step.tool]) push(WORDS[step.tool]);
  }
  return cap ? capSteps(out) : out;
}

export function resultLines(receipts) {
  const groups = new Map();
  for (const r of receipts) {
    const words = KINDS[r.kind];
    if (!words) continue;
    const g = groups.get(words.group) ?? { n: 0, ...words };
    g.n++;
    groups.set(words.group, g);
  }
  return [...groups.values()].map((g) => `${g.n} ${g.n === 1 ? g.one : g.many}`).slice(0, LIMITS.result);
}

// ------------------------------------------------------------------------------------------------ the copy
const readJsonFile = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

// The job's copy from what the cell keeps, or null when the job has no done action to show.
export function buildCopy({ stateRoot, events, jobId }) {
  if (!JOB_ID.test(String(jobId)) || typeof stateRoot !== "string") return null;
  const runIds = events.filter((e) => e.type === "run_started" && e.jobId === jobId && RUN_ID.test(String(e.runId))).map((e) => e.runId);
  const receiptEvents = events.filter((e) => e.type === "receipt" && e.receipt?.jobId === jobId && e.receipt.state === "done" && !e.notSent);
  if (!receiptEvents.length || !runIds.length) return null;
  const runSet = new Set(runIds);
  const records = runIds.map((id) => readJsonFile(join(stateRoot, "runs", id, "run.json"))).filter((r) => r && runSet.has(r.runId) && r.jobId === jobId);
  if (!records.length) return null;
  const ended = events.filter((e) => e.type === "run_ended" && runSet.has(e.runId));
  // Every name this job met, from the cell's own structured records (never from page text read now).
  const names = namesOf([
    ...events.filter((e) => e.type === "contact_found" && runSet.has(e.contact?.runId)).map((e) => e.contact.name),
    ...events.filter((e) => e.type === "approval_needed" && runSet.has(e.runId)).flatMap((e) => [e.targetName, e.targetHeadline]),
    ...ended.flatMap((e) => [...(e.report?.done ?? []), ...(e.report?.skipped ?? []), ...(e.report?.unknown ?? [])].map((d) => d.name)),
    ...records.flatMap((r) => (Array.isArray(r.job?.targets) ? r.job.targets.map((t) => (typeof t === "string" ? t : t?.name)) : [])),
  ]);
  const slugs = namesOf([...receiptEvents.map((e) => e.receipt.target), ...events.filter((e) => e.type === "approval_needed" && runSet.has(e.runId)).map((e) => e.target)].flatMap(slugNames));
  const all = [...names, ...slugs].sort((a, b) => b.length - a.length);
  const request = clip(redact(records[0].job?.text ?? "", all), LIMITS.request);
  const joined = records.flatMap((r) => stepLines(r.history, all, { cap: false }));
  const steps = capSteps(joined.filter((s, i) => s !== joined[i - 1])).map((s) => clip(s, LIMITS.step));
  const result = resultLines(receiptEvents.map((e) => e.receipt));
  if (!request || !result.length) return null;
  const doneAt = ended.at(-1)?.at ?? receiptEvents.at(-1).at ?? receiptEvents.at(-1).receipt.at;
  const doneOn = /^\d{4}-\d{2}-\d{2}/.exec(String(doneAt))?.[0] ?? new Date().toISOString().slice(0, 10);
  const proofId = receiptEvents.map((e) => e.proof?.proofId).find((id) => typeof id === "string" && /^prf_[A-Za-z0-9]{1,64}$/.test(id)) ?? null;
  return { copy: { v: 1, request, steps, result, doneOn }, proofId };
}

// What the customer looked at: the copy, and the picture's own bytes (a picture changed under the same id is not the one
// they saw; Codex review).
export const previewSha = (copy, proofId, proofBytes = null) => createHash("sha256")
  .update(JSON.stringify({ copy, proofId, proof: proofBytes ? createHash("sha256").update(proofBytes).digest("hex") : null })).digest("hex");

// ------------------------------------------------------------------------------------------------ this cell's links
// <stateRoot>/shares.json: [{ shareId, url, jobId, createdAt }]. Only ids and the link: the copy itself lives on the
// sign-in site alone.
export class ShareLinks {
  constructor(path) { this.path = path; }
  list() {
    const rows = readJsonFile(this.path);
    return Array.isArray(rows) ? rows.filter((r) => typeof r?.shareId === "string" && typeof r.url === "string") : [];
  }
  save(rows) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(rows), { mode: 0o600 });
    renameSync(temporary, this.path);
  }
  add(row) { this.save([row, ...this.list().filter((r) => r.shareId !== row.shareId)]); }
  remove(shareId) { this.save(this.list().filter((r) => r.shareId !== shareId)); }
}

// The site's list of this tenant's links; null when it did not answer, undefined when this cell cannot ask at all (no
// sign-in site or no notify token yet: then no link can have been made). The site is the truth: a link made there whose
// answer never came back is listed here too, with the job it was made for.
async function remoteLinks(client) {
  const answer = client ? await client.call("GET", "/api/share") : null;
  if (answer === null) return undefined;
  if (answer.status !== 200 || !Array.isArray(answer.body?.shares)) return null;
  return answer.body.shares.filter((s) => typeof s?.shareId === "string" && /^[A-Za-z0-9_-]{22}$/.test(s.shareId) && s.url === `${client.controlPlaneOrigin}/s/${s.shareId}`)
    .map((s) => ({ shareId: s.shareId, url: s.url, jobId: typeof s.jobId === "string" ? s.jobId : null, createdAt: String(s.createdAt ?? ""), opens: Number(s.opens) || 0 }));
}
function reconcile(links, remote) {
  const local = new Map(links.list().map((r) => [r.shareId, r]));
  links.save(remote.map(({ opens, ...r }) => ({ ...r, jobId: local.get(r.shareId)?.jobId ?? r.jobId })));
}

// ------------------------------------------------------------------------------------------------ the routes
// deps: { stateRoot, eventLog, proofs (ProofIndex), client (PushClient: call(method, path, body)), links, readJson, sendJson, now }
export async function shareRoute(request, response, url, deps) {
  const { sendJson } = deps;
  const match = ROUTE.exec(url.pathname);
  const events = () => deps.eventLog?.after(0) ?? [];
  if (!deps.stateRoot || !deps.links) { sendJson(response, 404, { error: "sharing is not on in this cell" }); return; }
  if (url.pathname === "/chat/shares" && request.method === "GET") {
    const remote = await remoteLinks(deps.client);
    if (remote) reconcile(deps.links, remote);
    const opens = new Map((remote ?? []).map((s) => [s.shareId, s.opens]));
    sendJson(response, 200, { shares: deps.links.list().map((r) => ({ ...r, opens: opens.get(r.shareId) ?? 0 })), reached: Boolean(remote) });
    return;
  }
  if (url.pathname === "/chat/shares/invite") {
    // share-invite: the site says how many are left and which link the card would carry. A link that is not a sign-up
    // link on the site's own origin is never shown.
    const prefix = deps.client ? `${deps.client.controlPlaneOrigin}/signup?invite=` : null;
    const tokenOf = (raw) => (prefix && typeof raw === "string" && raw.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(raw.slice(prefix.length)) ? raw.slice(prefix.length) : null);
    if (request.method === "GET") {
      const answer = deps.client ? await deps.client.call("GET", "/api/share/invite") : null;
      const left = answer?.status === 200 && Number.isInteger(answer.body?.left) && answer.body.left > 0 ? answer.body.left : 0;
      const url = left > 0 && tokenOf(answer.body?.url) ? answer.body.url : null;
      sendJson(response, 200, { left, url });
      return;
    }
    if (request.method !== "POST") { sendJson(response, 405, { error: "GET or POST" }); return; }
    const body = await deps.readJson(request).catch(() => null);
    const token = tokenOf(body?.url);
    if (!token) { sendJson(response, 400, { error: "not an invite link" }); return; }
    const answer = await deps.client.call("POST", "/api/share/invite", { token });
    if (answer?.status === 204) { response.writeHead(204, { "cache-control": "no-store" }); response.end(); return; }
    sendJson(response, answer?.status === 404 ? 404 : 502, { error: "not kept" });
    return;
  }
  if (request.method !== "POST") { sendJson(response, 405, { error: "POST only" }); return; }
  if (match?.[1]) {
    const shareId = match[1];
    const known = deps.links.list().some((r) => r.shareId === shareId);
    const answer = deps.client ? await deps.client.call("POST", "/api/share/revoke", { shareId }) : null;
    // 404 on a link this cell knows: the site has it no more (stopped elsewhere, or gone): forgetting it is right too.
    // 404 on one it does not know: not this tenant's link (the site decides by the token), nothing stopped.
    if (answer?.status === 204 || (answer?.status === 404 && known)) { deps.links.remove(shareId); response.writeHead(204, { "cache-control": "no-store" }); response.end(); return; }
    if (answer?.status === 404) { sendJson(response, 404, { error: "no such link" }); return; }
    sendJson(response, 502, { error: "The link could not be stopped. Try again." });
    return;
  }
  const body = await deps.readJson(request).catch(() => null);
  const built = buildCopy({ stateRoot: deps.stateRoot, events: events(), jobId: body?.jobId });
  if (!built) { sendJson(response, 404, { error: "This job has nothing to share." }); return; }
  const proofBytes = built.proofId ? deps.proofs?.image(built.proofId) ?? null : null;
  const proofId = proofBytes ? built.proofId : null;
  const sha = previewSha(built.copy, proofId, proofBytes);
  if (url.pathname === "/chat/shares/preview") { sendJson(response, 200, { copy: built.copy, proofId, previewSha: sha }); return; }
  if (body?.previewSha !== sha) { sendJson(response, 409, { error: "The page changed. Look at it again." }); return; }
  if (!deps.client) { sendJson(response, 503, { error: "Sharing needs the sign-in site." }); return; }
  // One link per job (Codex review): a second Make the link gives the same link.
  const existing = deps.links.list().find((r) => r.jobId === body.jobId);
  if (existing) { sendJson(response, 200, existing); return; }
  if (deps.links.list().length >= MAX_LINKS) { sendJson(response, 429, { error: "Stop sharing an old link first." }); return; }
  const proof = body.proof === true && proofBytes ? Buffer.from(proofBytes).toString("base64") : undefined;
  // "Show what I asked" off: the page has no request at all.
  const copy = body.request === false ? { ...built.copy, request: "" } : built.copy;
  // share-invite: "Your invite is on this page" on (the chat sends invite: true only when the customer left it on).
  const answer = await deps.client.call("POST", "/api/share", { copy, jobId: body.jobId, invite: body.invite === true, ...(proof ? { proof } : {}) });
  if (answer === null) { sendJson(response, 503, { error: "Sign in again to share." }); return; }
  if (answer.status !== 201 || typeof answer.body?.shareId !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(answer.body.shareId) || answer.body.url !== `${deps.client.controlPlaneOrigin}/s/${answer.body.shareId}`) {
    sendJson(response, answer.status === 429 ? 429 : 502, { error: answer.status === 429 ? "Too many links. Stop sharing an old one first." : "The link could not be made. Try again." });
    return;
  }
  const row = { shareId: answer.body.shareId, url: answer.body.url, jobId: body.jobId, createdAt: new Date(deps.now?.() ?? Date.now()).toISOString() };
  deps.links.add(row);
  // outcome-signals lane: the job's work was shared (a count; never stops the link).
  try { deps.onShared?.(body.jobId); } catch { /* a count */ }
  sendJson(response, 201, row);
}

// Delete everything stops every link first (the copies live on the sign-in site, outside this cell's data). The number
// that could not be stopped: the delete waits for them, as it waits for the undo bin's purge.
export async function stopAllShares({ client, links }) {
  if (!links) return 0;
  let failed = 0;
  // The site's own list too (Codex review): a link whose answer was lost on the way back is still stopped.
  const remote = await remoteLinks(client);
  if (remote) reconcile(links, remote);
  else if (remote === null) failed++;
  for (const row of links.list()) {
    const answer = client ? await client.call("POST", "/api/share/revoke", { shareId: row.shareId }) : null;
    if (answer?.status === 204 || answer?.status === 404) links.remove(row.shareId);
    else failed++;
  }
  return failed;
}
