// Telegram (lane telegram, 2026-10-14): the customer talks to their Tallis from one Telegram bot. The bot token lives
// only in the relay on the server (apps/telegram); this cell never sees it. The cell keeps:
//   - a one-time link code (Settings > Telegram), good for LINK_CODE_MS, kept as its hash only;
//   - one link token per cell (a newer link replaces the older one), kept as its hash only (/data/telegram, 600).
// The relay reaches the cell over the narrow /telegram/* routes below with that token, and nothing else: it can send a
// message to the agent's current chat, read the events a Telegram chat shows, answer an approval card through the same
// answer as the chat card (the first answer anywhere wins; a second one is refused), fetch a proof picture, and unlink.
// No message text, card text or token is ever logged here.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TELEGRAM_DIR = "/data/telegram";
export const LINK_CODE_MS = 10 * 60_000;
export const MAX_TELEGRAM_TEXT = 4000;
const CODE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // 32 letters and digits, no look-alikes, no "_"
const CODE = /^[a-km-np-z2-9]{20}$/;
const TOKEN = /^tg1\.[A-Za-z0-9_-]{43}$/;
const BOT_NAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
const PROOF = /^\/telegram\/proofs\/(prf_[0-9a-f]{16})\.png$/;

const sha256 = (text) => createHash("sha256").update(text).digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

function readRecord(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    if (!fstatSync(fd).isFile()) return null;
    const value = JSON.parse(readFileSync(fd, "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch { return null; } finally { closeSync(fd); }
}

function writeRecord(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  const fd = openSync(temporary, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
}

// The cell's one link. `bot` is the bot's public user name (config.json telegram.bot), never its token.
export class TelegramLinks {
  constructor({ dir = TELEGRAM_DIR, bot, tenantId, now = () => Date.now(), random = randomBytes } = {}) {
    if (!BOT_NAME.test(String(bot))) throw new Error("telegram.bot is not a Telegram bot user name");
    if (!/^[a-z0-9-]{1,40}$/.test(String(tenantId))) throw new Error("telegram needs a tenant id of [a-z0-9-]");
    Object.assign(this, { dir, bot, tenantId, now, random });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  get codePath() { return join(this.dir, "code.json"); }
  get linkPath() { return join(this.dir, "link.json"); }

  // A new code replaces the one before it. payload is what /start carries (the tenant routes it at the relay).
  mintCode() {
    const bytes = this.random(20);
    const code = Array.from(bytes, (byte) => CODE_ALPHABET[byte % 32]).join("");
    const expiresAt = this.now() + LINK_CODE_MS;
    writeRecord(this.codePath, { codeSha256: sha256(code).toString("hex"), expiresAt });
    const payload = `${this.tenantId}_${code}`;
    return { payload, link: `https://t.me/${this.bot}?start=${payload}`, expiresAt: new Date(expiresAt).toISOString() };
  }

  // Used once: the code is gone before the token is made, so a second try with it fails. A fresh link replaces the old.
  redeem(code) {
    if (typeof code !== "string" || !CODE.test(code)) return null;
    const record = readRecord(this.codePath);
    if (!record || typeof record.codeSha256 !== "string" || !(record.expiresAt > this.now())) return null;
    if (!same(Buffer.from(record.codeSha256, "hex"), sha256(code))) return null;
    rmSync(this.codePath, { force: true });
    const token = `tg1.${this.random(32).toString("base64url")}`;
    writeRecord(this.linkPath, { tokenSha256: sha256(token).toString("hex"), linkedAt: new Date(this.now()).toISOString() });
    return token;
  }

  check(token) {
    if (typeof token !== "string" || !TOKEN.test(token)) return false;
    const record = readRecord(this.linkPath);
    return typeof record?.tokenSha256 === "string" && same(Buffer.from(record.tokenSha256, "hex"), sha256(token));
  }

  status() {
    const record = readRecord(this.linkPath);
    return typeof record?.tokenSha256 === "string" ? { linked: true, linkedAt: record.linkedAt ?? null } : { linked: false };
  }

  unlink() {
    rmSync(this.linkPath, { force: true });
    rmSync(this.codePath, { force: true });
  }
}

// What a Telegram chat is shown, and only the fields it needs to show it.
export function telegramView(event) {
  const base = { seq: event.seq, type: event.type };
  switch (event.type) {
    case "run_started": return { ...base, runId: event.runId, jobId: event.jobId };
    case "agent_message":
      if (event.queue) return { ...base, jobId: event.queue.jobId, queue: { state: event.queue.state, ahead: event.queue.ahead ?? 0 } };
      return typeof event.runId === "string" ? { ...base, runId: event.runId, text: String(event.text) } : null;
    case "approval_needed": {
      const card = { ...base, proposalId: event.proposalId, kind: event.kind, target: event.target, reason: event.reason, expiresAt: event.expiresAt };
      for (const key of ["runId", "text", "targetName", "targetHeadline", "actionSha256", "control", "warning"]) if (typeof event[key] === "string") card[key] = event[key];
      if (Array.isArray(event.fields)) card.fields = event.fields.slice(0, 10).map((f) => ({ label: String(f.label), value: String(f.value) }));
      // untrusted-step1: a field cut here may be the recipient or the amount; the relay offers no Approve then.
      if (Array.isArray(event.fields) && event.fields.length > 10) card.fieldsCut = event.fields.length - 10;
      return card;
    }
    case "approval_closed": return { ...base, proposalId: event.proposalId, answer: event.answer };
    case "plan_needed": return { ...base, runId: event.runId, planId: event.plan?.planId };
    case "site_allow_needed": return { ...base, runId: event.runId, jobId: event.jobId, site: event.site };
    case "plan_check_needed": return { ...base, jobId: event.jobId };
    case "help_needed": return { ...base, helpId: event.helpId, ...(typeof event.runId === "string" ? { runId: event.runId } : {}) };
    case "run_ended": {
      const view = { ...base, runId: event.runId, state: event.state, summary: String(event.summary ?? "") };
      if (Number.isFinite(event.usedPercent)) view.usedPercent = event.usedPercent;
      const proofs = (event.report?.done ?? []).map((d) => d.proofId).filter((id) => typeof id === "string");
      if (proofs.length) view.proofIds = proofs.slice(0, 10);
      return view;
    }
    default: return null;
  }
}

export const isTelegramSettingsRoute = (pathname) => pathname === "/settings/telegram" || pathname === "/settings/telegram/code"
  || pathname === "/settings/telegram/unlink";
export const isTelegramRelayRoute = (pathname) => pathname.startsWith("/telegram/");

// The customer's Settings row (customer session; the server checked it).
export function telegramSettingsRoute(request, response, url, telegram, { sendJson, onUnlink = () => {} }) {
  if (telegram === null) { sendJson(response, 404, { code: "not_set_up", error: "Telegram is not set up for this Tallis." }); return; }
  const key = `${request.method} ${url.pathname}`;
  if (key === "GET /settings/telegram") { sendJson(response, 200, { bot: telegram.bot, ...telegram.status() }); return; }
  if (key === "POST /settings/telegram/code") { sendJson(response, 200, telegram.mintCode()); return; }
  if (key === "POST /settings/telegram/unlink") {
    telegram.unlink();
    onUnlink();
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
    return;
  }
  sendJson(response, 405, { error: "method not allowed" });
}

// The relay's routes. Streams are kept so an unlink (from either side) ends them at once.
export function openTelegramRelay({ telegram, eventLog, agentHost, proofs, readJson, sendJson, streamPingMs = 25_000 }) {
  const streams = new Set();
  const endStreams = () => { for (const stream of streams) stream.end(); streams.clear(); };
  const bearer = (request) => {
    const header = request.headers.authorization;
    return typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : null;
  };

  async function route(request, response, url) {
    if (telegram === null) { sendJson(response, 404, { error: "not found" }); return; }
    if (request.method === "POST" && url.pathname === "/telegram/link") {
      const body = await readJson(request, 1024);
      const token = telegram.redeem(body?.code);
      if (token === null) { sendJson(response, 404, { code: "code_not_valid", error: "This code is used or expired." }); return; }
      endStreams();   // an older link's streams end with it
      // Where the new chat starts reading: now, or just before the oldest card still waiting, so it can be answered there.
      const events = eventLog?.after(0) ?? [];
      const closed = new Set(events.filter((e) => e.type === "approval_closed").map((e) => e.proposalId));
      const open = events.find((e) => e.type === "approval_needed" && !closed.has(e.proposalId) && Date.parse(e.expiresAt) > Date.now());
      sendJson(response, 200, { token, after: open ? open.seq - 1 : (events.at(-1)?.seq ?? 0) });
      return;
    }
    if (!telegram.check(bearer(request))) { sendJson(response, 401, { code: "not_linked", error: "not linked" }); return; }
    // Review F1: checked again once a body is in, so a request begun before an unlink or a newer link cannot finish.
    const stillLinked = () => telegram.check(bearer(request)) || (sendJson(response, 401, { code: "not_linked", error: "not linked" }), false);

    if (request.method === "POST" && url.pathname === "/telegram/unlink") {
      telegram.unlink();
      endStreams();
      response.writeHead(204, { "cache-control": "no-store" });
      response.end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/telegram/events") {
      if (eventLog === null) { sendJson(response, 503, { error: "agent not ready" }); return; }
      const cursor = Number(request.headers["last-event-id"] ?? url.searchParams.get("after") ?? "0");
      if (!Number.isSafeInteger(cursor) || cursor < 0) { sendJson(response, 400, { error: "a non-negative cursor" }); return; }
      response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
      response.flushHeaders();
      const write = (event) => {
        const view = telegramView(event);
        if (view !== null && !response.writableEnded && !response.destroyed) response.write(`id: ${event.seq}\ndata: ${JSON.stringify(view)}\n\n`);
      };
      for (const event of eventLog.after(cursor)) write(event);
      const unsubscribe = eventLog.subscribe(write);
      const ping = setInterval(() => { if (!response.writableEnded && !response.destroyed) response.write(": ping\n\n"); }, streamPingMs);
      ping.unref?.();
      streams.add(response);
      const stop = () => { clearInterval(ping); unsubscribe(); streams.delete(response); };
      response.once("finish", stop);
      response.once("close", stop);
      return;
    }
    if (agentHost === null || !agentHost.ready) { sendJson(response, 503, { error: "agent not ready" }); return; }
    if (request.method === "POST" && url.pathname === "/telegram/message") {
      const body = await readJson(request, 16_384);
      if (!stillLinked()) return;
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (text === "" || text.length > MAX_TELEGRAM_TEXT || typeof body.messageId !== "string" || !/^tg_[0-9-]{1,40}_[0-9]{1,15}$/.test(body.messageId)) {
        sendJson(response, 400, { error: "text and messageId are required" });
        return;
      }
      // The agent's current chat: the newest activity of the first agent (absent chats: its first chat).
      const chatId = agentHost.chats?.list?.("a1")?.[0]?.id;
      sendJson(response, 202, await agentHost.sendChat({ text, clientMessageId: body.messageId, ...(typeof chatId === "string" ? { chatId } : {}) }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/telegram/answer") {
      const body = await readJson(request, 1024);
      if (!stillLinked()) return;
      if (typeof body?.proposalId !== "string" || !["approved", "rejected"].includes(body.answer)) {
        sendJson(response, 400, { error: "proposalId and answer are required" });
        return;
      }
      try {
        await agentHost.answer({ proposalId: body.proposalId, answer: body.answer, ...(typeof body.actionSha256 === "string" ? { actionSha256: body.actionSha256 } : {}) });
      } catch (error) {
        // Already answered (here, in the chat or by its expiry), or a card that no longer shows the action: stale.
        if (error?.statusCode === 409 || error?.statusCode === 400) { sendJson(response, 409, { code: "stale", error: "This card was already answered or has changed." }); return; }
        throw error;
      }
      sendJson(response, 200, { answer: body.answer });
      return;
    }
    const proof = request.method === "GET" ? PROOF.exec(url.pathname) : null;
    if (proof) {
      const bytes = proofs?.image(proof[1]) ?? null;
      if (!bytes) { sendJson(response, 404, { error: "proof not found" }); return; }
      response.writeHead(200, { "content-type": "image/png", "content-length": bytes.length, "cache-control": "private, no-store" });
      response.end(bytes);
      return;
    }
    sendJson(response, 404, { error: "not found" });
  }

  return { route, endStreams, streamCount: () => streams.size };
}
