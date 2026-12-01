// Download everything (2026-10-06): one zip of what the customer keeps in this cell, so leaving Tallis takes one
// click. The chat history (a readable transcript per agent, and the event log as it is), Memory, the brain's pages,
// each table as CSV, every stored file, and the confirmed orders. Streamed: files may reach the tenant cap (1 GB),
// so nothing is held whole in memory, and a stored file goes in as it is (no second compression).
// Left out, and the README says why: sign-ins and connection keys (secrets, never exported), old chats imported from
// another assistant (the customer has the original file), and the run records (internal; the event log has the work).
import { createHash, randomBytes } from "node:crypto";
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";

import { FIRST_AGENT } from "./agents.mjs";
import { localizeBody } from "./i18n.mjs";
import { accountClosed, deleteState } from "./your-data.mjs";
import { requestNativeMaintenance } from "../openclaw/export/client.mjs";
import { openNativeArtifact } from "../openclaw/export/artifact.mjs";

export const EXPORT_PATH = "/chat/export";
// The customer's route (a session): GET streams the zip, POST gives a one-time download link.
export const isExportAllRoute = (pathname) => pathname === EXPORT_PATH;
// The one-time link (no session: the ticket is the key). The browser saves it to disk as it comes, so a 1 GB zip
// never sits in the page's memory (review: a Blob of the whole zip could exhaust the browser).
const TICKET = /^\/chat\/export\/([A-Za-z0-9_-]{43})$/;
export const isExportDownloadRoute = (pathname) => TICKET.test(pathname);
export const TICKET_TTL_MS = 60_000;
// A zip without ZIP64 holds at most 4 GiB; past this the download fails rather than finish a broken zip.
export const MAX_ZIP_BYTES = 4_000_000_000;
// Text goes into the zip this many characters at a time, waiting while the connection is full.
const TEXT_SLICE = 1 << 20;

// One-time download tickets: 32 random bytes, used once, gone after TICKET_TTL_MS. Held in memory only (a restart
// forgets them; the customer taps again).
export class ExportTickets {
  constructor({ now = () => Date.now(), ttlMs = TICKET_TTL_MS } = {}) { this.now = now; this.ttlMs = ttlMs; this.open = new Map(); }
  // `grant` (native cells): the session that asked and the completed export it may fetch.
  mint(grant = null) {
    for (const [ticket, entry] of this.open) if (entry.expires <= this.now()) this.open.delete(ticket);
    const ticket = randomBytes(32).toString("base64url");
    this.open.set(ticket, { expires: this.now() + this.ttlMs, grant });
    return ticket;
  }
  take(ticket) { return this.redeem(ticket) !== null; }
  // The ticket's grant ({} for a plain ticket), or null: used, old or unknown.
  redeem(ticket) {
    const entry = this.open.get(ticket);
    this.open.delete(ticket);
    return entry !== undefined && entry.expires > this.now() ? (entry.grant ?? {}) : null;
  }
}

export const README = `This is everything Tallis kept for you, as plain files you can open anywhere.

chats/        Your conversations. One Markdown file per agent (what you wrote and what Tallis answered),
              and events.jsonl: the whole chat log as it is, one JSON line per event (steps, cards, receipts).
memory/       memory.json: what you told Tallis to remember.
brain/        What Tallis learned on your jobs: one Markdown page per person, company, note or finding.
              Notes apps (Obsidian, gbrain) open them as they are, and another Tallis can import this folder as a zip.
tables/       Each of your tables as a CSV file (Contacts too). Spreadsheets open them.
people/       A readable Markdown timeline and a CSV per person in Contacts.
agents/       agents.json: your saved agent names, jobs, instructions and model choices.
schedules/    routines.json: your saved schedules and check backs.
files/        Every file you uploaded, Tallis made, downloaded or got by email, as it was stored.
              files/index.json lists each file's name, type, size, source and dates.
orders/       orders.json: the orders you confirmed (the last 90 days).
skills/       What you showed Tallis how to do: one folder per skill, its steps in SKILL.md.

Not in this zip:
- Your sign-ins and connection keys. They are secrets, so they never leave the cell. Sign in again where you go next.
- Old chats you imported from another assistant. You still have the file you imported.
`;

// Added to README.txt when the zip carries the assistant's own data (native cells only).
export const NATIVE_README = `
native/       Your assistant's own data: manifest.json lists every part and that the copy is complete.
              files/ has its workspace as stored; memory/ its memory pages, facts and sources;
              native/ its conversations, scheduled tasks and settings, one JSON file per table.
              Its sign-ins and access keys are left out, and the keys it had were replaced.
`;

// A name safe in a zip on every system: no folders, no control or reserved characters, no Windows device name
// (CON, NUL, COM1...), not empty, at most 100 chars.
export function safeName(name, fallback = "file") {
  const clean = String(name ?? "").replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 100);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(clean)) return `_${clean}`;
  return clean || fallback;
}

// The same name twice gets " (2)", " (3)" before its extension.
export function uniqueNames() {
  const used = new Set();
  return (name) => {
    let candidate = name;
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  };
}

const quote = (text) => String(text).split("\n").map((line) => `> ${line}`).join("\n");
const when = (at) => (typeof at === "string" ? at.replace("T", " ").slice(0, 16) : "");

// The conversation of each agent as the customer saw it: their messages (and requests by email), mails that came in,
// Tallis's replies and each job's final answer. Step lines, queue notes and cards stay in events.jsonl only.
// `names`: agent id -> name (hidden agents too). Returns [{ agentId, name, markdown }], first agent first.
export function transcripts(events, names = () => null) {
  const byAgent = new Map();
  const add = (agentId, block) => {
    if (!byAgent.has(agentId)) byAgent.set(agentId, []);
    byAgent.get(agentId).push(block);
  };
  for (const event of events) {
    const agentId = typeof event.agentId === "string" ? event.agentId : FIRST_AGENT;
    if (event.type === "customer_message" && typeof event.text === "string") {
      const files = Array.isArray(event.files) ? event.files.map((f) => f?.name).filter((n) => typeof n === "string") : [];
      add(agentId, `**You**${event.via === "email" ? " (by email)" : ""}, ${when(event.at)}\n\n${quote(event.text)}${files.length ? `\n\nAttached: ${files.join(", ")}` : ""}`);
    } else if (event.type === "email_received") {
      add(agentId, `**Mail came in**, ${when(event.at)}: from ${event.from ?? "unknown"}, "${event.subject ?? ""}"`);
    } else if (event.type === "agent_message" && (event.runId === undefined || (event.runtimeTurn?.runtime === "openclaw"
      && event.runtimeTurn?.assurance === "runtime-reported" && event.runtimeTurn.runId === event.runId)) && event.queue === undefined && typeof event.text === "string") {
      add(agentId, `**Tallis**, ${when(event.at)}\n\n${quote(event.text)}`);
    } else if (event.type === "run_ended" && typeof event.summary === "string") {
      add(agentId, `**Tallis** (${event.state ?? "ended"}), ${when(event.at)}\n\n${quote(event.summary)}`);
    }
  }
  const ids = [...byAgent.keys()].sort((a, b) => (a === FIRST_AGENT ? -1 : b === FIRST_AGENT ? 1 : a.localeCompare(b, "en", { numeric: true })));
  return ids.map((agentId) => {
    const name = names(agentId) ?? (agentId === FIRST_AGENT ? "Agent 1" : agentId);
    return { agentId, name, markdown: `# ${name}\n\n${byAgent.get(agentId).join("\n\n---\n\n")}\n` };
  });
}

class Fatal extends Error {}

// Writes the zip to `response`, waiting while the connection is full. Each store may be null (not set up in this
// cell): its folder is left out. A store that fails is left out too, and listed in errors.txt, so one broken part never
// costs the customer the rest.
// `native`: a completed native export ({ files: [{ path, size, chunks() }], live() }); every file goes in or the download
// fails. live() is asked before each file and at most every 250 ms while one streams: a logout, revoke or delete ends it.
export async function writeExport(response, { eventLog = null, agentNames = () => null, memory = null, brain = null, tables = null, files = null, orders = null, agents = () => null, routines = () => null, people = null, skills = () => null, native = null, now = () => Date.now(), maxBytes = MAX_ZIP_BYTES }) {
  const mtime = new Date(now());
  let failed = null;
  let written = 0;
  const zip = new Zip((error, chunk, final) => {
    if (error) { failed = error; return; }
    written += chunk.length;
    if (written > maxBytes) { failed = new Error("the zip is over 4 GB"); return; }
    if (chunk.length && !response.destroyed) response.write(chunk);
    if (final && !response.destroyed) response.end();
  });
  const drained = () => (response.writableNeedDrain && !response.destroyed
    ? new Promise((resolve) => {
      const done = () => { response.off("drain", done); response.off("close", done); resolve(); };
      response.on("drain", done); response.on("close", done);
    })
    : Promise.resolve());
  // `body`: a string, bytes, or an iterable of strings (pushed a slice at a time, so a big table or chat log never
  // goes through the compressor in one piece).
  const text = async (path, body) => {
    const entry = new ZipDeflate(path, { level: 6 });
    entry.mtime = mtime;
    zip.add(entry);
    if (body instanceof Uint8Array) { entry.push(body, true); await drained(); return; }
    for (const piece of typeof body === "string" ? [body] : body) {
      for (let at = 0; at < piece.length; at += TEXT_SLICE) {
        entry.push(strToU8(piece.slice(at, at + TEXT_SLICE)));
        await drained();
        if (failed || response.destroyed) throw new Fatal("the download was closed");
      }
    }
    entry.push(new Uint8Array(0), true);
    await drained();
  };
  const errors = [];
  // A part that cannot be read is left out. A file that breaks half-way cannot be: its entry is open in the zip, so
  // the whole download fails (Fatal).
  const part = async (label, work) => {
    try { await work(); } catch (error) {
      if (error instanceof Fatal) throw error;
      errors.push(`${label}: could not be read; try again, or contact support.`);
    }
    if (failed || response.destroyed) throw new Fatal("the download was closed");
  };

  await text("README.txt", native ? README + NATIVE_README : README);
  if (eventLog) {
    await part("chats", async () => {
      const events = eventLog.after(0);
      const name = uniqueNames();
      for (const t of transcripts(events, agentNames)) await text(`chats/${name(`${safeName(t.name, t.agentId)}.md`)}`, t.markdown);
      await text("chats/events.jsonl", (function* () { for (const event of events) yield `${JSON.stringify(event)}\n`; })());
    });
  }
  if (memory) await part("memory", () => text("memory/memory.json", JSON.stringify(memory.export(), null, 2)));
  await part("agents", async () => {
    const store = agents();
    if (!store) return;
    // Only saved settings. Runtime state, browser profiles and connection keys never enter the archive.
    const saved = store.agents.map(({ id, name, createdAt, hiddenAt, job, instructions, modelId, ownProfile }) =>
      ({ id, name, createdAt, hiddenAt, job, instructions, modelId, ownProfile }));
    await text("agents/agents.json", JSON.stringify({ agents: saved }, null, 2));
  });
  await part("schedules", async () => {
    const store = routines();
    if (store) await text("schedules/routines.json", JSON.stringify({ routines: store.list() }, null, 2));
  });
  if (people) await part("people", async () => {
    const entries = people.entries();
    const name = uniqueNames();
    for (const row of people.contactRows()) {
      const md = people.markdown(row.rowId, entries);
      const stem = name(safeName(md.name.replace(/\.md$/, ""), "person"));
      await text(`people/${stem}.md`, md.text);
      await text(`people/${stem}.csv`, people.csv(row.rowId, entries).text);
    }
  });
  // show-me-once: the customer's saved skills, as the cell keeps them.
  const shown = skills();
  if (shown) {
    await part("skills", async () => {
      for (const [path, body] of Object.entries(shown.exportFiles())) await text(`skills/${path}`, body);
    });
  }
  if (brain) {
    await part("brain", async () => {
      for (const [path, bytes] of Object.entries(brain.exportFiles())) await text(`brain/${path}`, bytes);
    });
  }
  if (tables) {
    await part("tables", async () => {
      const name = uniqueNames();
      for (const table of tables.list()) {
        const { name: tableName, csv } = tables.exportCsv(table.tableId);
        await text(`tables/${name(`${safeName(tableName, "table")}.csv`)}`, csv);
      }
    });
  }
  if (files) {
    await part("files", async () => {
      const name = uniqueNames();
      name("index.json"); // ours: a customer's own index.json comes as "index (2).json" (review)
      const listed = [];
      for (const file of files.list()) {
        const opened = files.open(file.fileId);
        if (opened === null) { errors.push(`files: ${safeName(file.name)} is missing on the disk and was left out.`); continue; }
        const path = name(safeName(file.name));
        const entry = new ZipPassThrough(`files/${path}`);
        entry.mtime = new Date(file.updatedAt ?? file.createdAt ?? mtime);
        zip.add(entry);
        try {
          for await (const chunk of opened.stream) {
            entry.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
            await drained();
            if (failed || response.destroyed) throw new Error("the download was closed");
          }
        } catch (error) {
          opened.stream.destroy?.();
          throw new Fatal(error?.message ?? "a file broke half-way");
        }
        entry.push(new Uint8Array(0), true);
        listed.push({ ...file, path: `files/${path}` });
      }
      await text("files/index.json", JSON.stringify({ files: listed }, null, 2));
    });
  }
  if (orders) await part("orders", () => text("orders/orders.json", JSON.stringify({ orders: orders.list() }, null, 2)));
  // Never "left out": a native file that cannot be read fails the whole download (a partial copy is not complete).
  let askedAt = 0;
  const allowed = (now = Date.now()) => {
    if (!native.live || now - askedAt < 250) return true;
    askedAt = now;
    return native.live() === true;
  };
  for (const file of native?.files ?? []) {
    askedAt = 0;
    if (!allowed()) throw new Fatal("the download is no longer allowed");
    const entry = new ZipPassThrough(`native/${file.path}`);
    entry.mtime = mtime;
    zip.add(entry);
    try {
      for await (const chunk of file.chunks()) {
        if (!allowed()) throw new Error("the download is no longer allowed");
        entry.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
        await drained();
        if (failed || response.destroyed) throw new Error("the download was closed");
      }
    } catch (error) { throw new Fatal(error?.message ?? "a native file broke half-way"); }
    entry.push(new Uint8Array(0), true);
  }
  if (errors.length) await text("errors.txt", `${errors.join("\n")}\n`);
  zip.end();
  if (failed) throw failed;
}

// The headers of the zip, either way.
function startZip(response, now) {
  const day = new Date(now()).toISOString().slice(0, 10);
  response.writeHead(200, {
    "content-type": "application/zip", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-disposition": `attachment; filename="tallis-everything-${day}.zip"`,
  });
}

async function streamZip(response, stores) {
  startZip(response, stores.now ?? Date.now);
  try {
    await writeExport(response, stores);
  } catch {
    // Once the zip has started, a failure closes the connection: the browser shows a failed download, never a cut zip.
    response.destroy();
  }
}

const sendJson = (response, status, body) => {
  const text = JSON.stringify(localizeBody(response, body));
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text), "cache-control": "no-store" }).end(text);
};

// /chat/export, a customer route (the agent's credential was refused before this). GET: the zip. POST: a one-time link
// to it, { url }, for the chat's button.
const nativeExportUnavailable = (response) => {
  sendJson(response, 503, { error: "A complete export is not available for this assistant. Contact support." });
};
const nativeReady = (stores) => stores.nativeHost && typeof stores.sessionLive === "function" && typeof stores.dataDir === "string";
const dataGoing = (dataDir) => accountClosed(dataDir) || !["none", "done"].includes(deleteState(dataDir).state);

// Native cells: the fixed root helper stops the assistant, copies and checks its store, replaces its keys and leaves
// a completed artifact for 15 minutes; the server never reads the native store itself. The host takes no new work
// meanwhile, and a request still running refuses the export as busy (nothing is replayed).
async function nativeExport(response, stores, native) {
  if (dataGoing(stores.dataDir)) { sendJson(response, 409, { error: "Your data is being deleted, so it cannot be downloaded. Contact support if you did not ask for this." }); return null; }
  try { stores.nativeHost.prepareExport(); }
  catch (error) { sendJson(response, error?.statusCode === 409 ? 409 : 503, { error: error?.message ?? "The assistant is unavailable. Try again in a moment." }); return null; }
  const binding = createHash("sha256").update(randomBytes(32)).digest("hex");
  let state;
  try { state = await native.request("export", { binding }); }
  catch (error) { sendJson(response, error?.statusCode === 409 ? 409 : 503, { error: error?.message ?? "The export did not finish. Try again." }); return null; }
  finally { stores.nativeHost.finishExport(); }
  return { nonce: state.request.nonce, binding, sha256: state.sha256 };
}

// A grant is good while its session still is (not logged out or revoked, not past its end) and the data is still here.
const grantLive = (grant, stores, now) => typeof grant?.nonce === "string" && Number.isSafeInteger(grant.exp) && grant.exp * 1000 > now
  && stores.sessionLive(grant.sessionId, grant.revocationId, grant.iat) === true && !dataGoing(stores.dataDir);

async function streamNative(response, stores, grant, native) {
  let opened;
  try { opened = await native.open(grant); }
  catch { sendJson(response, 410, { error: "This download is no longer available. Tap Download everything again." }); return; }
  const now = stores.now ?? Date.now;
  await streamZip(response, { ...stores, native: { ...opened, live: () => grantLive(grant, stores, now()) } });
}
const sessionEnded = (response) => sendJson(response, 401, { error: "Your session ended while the export was prepared. Sign in and tap Download everything again." });

export async function exportAllRoute(request, response, stores, tickets, native = { request: requestNativeMaintenance, open: openNativeArtifact }) {
  if (stores.runtime === "openclaw") {
    const customer = request.customer;
    if (!nativeReady(stores) || !customer) { nativeExportUnavailable(response); return; }
    if (request.method !== "GET" && !(request.method === "POST" && tickets)) {
      response.setHeader("allow", tickets ? "GET, POST" : "GET"); sendJson(response, 405, { error: "method not allowed" }); return;
    }
    const artifact = await nativeExport(response, stores, native);
    if (!artifact) return;
    const grant = { ...artifact, customerId: customer.customerId ?? null, sessionId: customer.sessionId ?? null,
      revocationId: customer.revocationId ?? null, iat: customer.iat ?? null, exp: customer.exp };
    // The helper can take minutes: the session that asked must still be live now.
    if (!grantLive(grant, stores, (stores.now ?? Date.now)())) { sessionEnded(response); return; }
    if (request.method === "GET") { await streamNative(response, stores, grant, native); return; }
    sendJson(response, 201, { url: `${EXPORT_PATH}/${tickets.mint(grant)}`, expiresInMs: tickets.ttlMs });
    return;
  }
  if (request.method === "GET") { await streamZip(response, stores); return; }
  if (request.method === "POST" && tickets) { sendJson(response, 201, { url: `${EXPORT_PATH}/${tickets.mint()}`, expiresInMs: tickets.ttlMs }); return; }
  response.setHeader("allow", tickets ? "GET, POST" : "GET");
  sendJson(response, 405, { error: "method not allowed" });
}

// /chat/export/<ticket>: no session; the ticket is used up by the first GET, and a wrong, used or old one is 404.
// A native ticket also needs its session still live at download (logged out, revoked or deleting: 404).
export async function exportDownloadRoute(request, response, url, stores, tickets, native = { open: openNativeArtifact }) {
  if (request.method !== "GET") { response.setHeader("allow", "GET"); sendJson(response, 405, { error: "method not allowed" }); return; }
  const ticket = url.pathname.match(TICKET)?.[1];
  const grant = tickets && ticket ? tickets.redeem(ticket) : null;
  if (grant === null) { sendJson(response, 404, { error: "this download link was used or is too old; tap Download everything again" }); return; }
  if (stores.runtime === "openclaw") {
    if (!nativeReady(stores) || grant.nonce === undefined) { nativeExportUnavailable(response); return; }
    if (!grantLive(grant, stores, (stores.now ?? Date.now)())) { sendJson(response, 404, { error: "this download link was used or is too old; tap Download everything again" }); return; }
    await streamNative(response, stores, grant, native);
    return;
  }
  await streamZip(response, stores);
}
