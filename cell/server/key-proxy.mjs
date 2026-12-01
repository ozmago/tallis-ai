// The cell's key proxy (cell-hardening, st-key-proxy): the only process that reads the tenant's model key and its risk
// key. It runs as its own user (tallis-keys); the cell server, which runs the agent loop and the customer's routes,
// holds only this proxy's token and asks it, on loopback, to make a model call. So a bug in the agent loop or a route
// can spend the key through the calls listed here, but can never read it, print it or send it anywhere else.
//
// What it passes, each to one fixed upstream with the real key added:
//   /model/chat/completions (POST), /model/audio/transcriptions (POST), /model/key (GET)  -> config.modelBaseUrl
//   /model/v1/chat/completions (POST) is the helper-compatible alias of the same completion call.
//   /risk/decisions (POST)                                                               -> OpenRouter's decisions API
// Anything else is 404; a wrong or missing token is 401. Only Content-Type and X-Title go up, only Content-Type and
// Retry-After come back; a redirect from upstream is never followed. Nothing here logs a key, a token or a body.
//
// The token is new at each start (32 random bytes), written to <dir>/token mode 440 in a folder of this user's whose
// group is the cell's (the entrypoint makes it 2750 tallis-keys:tallis), so only the cell's user can read it. The cell
// reads it again at each call, so a proxy restart is picked up at once.
import { randomBytes, randomUUID, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { SearchBudget } from "./search-budget.mjs";
export const NATIVE_SEARCH_DAILY_LIMIT = 150;
import { normalizeBraveCountry, normalizeBraveSearchLang } from "../../packages/agent/src/web/openclaw/brave.ts";
import { openServedLog, servedObserver } from "./native-served.mjs";

export const KEY_PROXY_PORT = 9230;
export const KEY_PROXY_DIR = "/run/tallis-keys";
export const RISK_UPSTREAM = "https://openrouter.ai/api/alpha";
// A voice note is the largest body (a few MB); a turn's JSON is far below.
export const MAX_BODY_BYTES = 32 * 1024 * 1024;
// The slowest strong model answers in minutes (OpenAICompatibleModel waits 300 s); a little more here.
export const UPSTREAM_TIMEOUT_MS = 330_000;

// The cell's side: where its calls go, and the token it sends. Set by supervisord for the cell server only.
export function keyProxyOf(env = process.env) {
  const origin = env.TALLIS_KEY_PROXY;
  const tokenPath = env.TALLIS_KEY_PROXY_TOKEN;
  if (origin === undefined && tokenPath === undefined) return null;
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin ?? "") || !tokenPath) {
    throw new Error("TALLIS_KEY_PROXY must be http://127.0.0.1:<port> and TALLIS_KEY_PROXY_TOKEN a path, both or neither");
  }
  const token = () => {
    const value = readFileSync(tokenPath, "utf8").trim();
    if (!value) throw new Error("the key proxy's token is empty");
    return value;
  };
  // F9 turn: the runner's own token for opening and closing a native turn, beside the proxy's (never given to the runtime).
  const turnToken = () => {
    const value = readFileSync(join(dirname(tokenPath), "turn-token"), "utf8").trim();
    if (!value) throw new Error("the key proxy's turn token is empty");
    return value;
  };
  return { model: `${origin}/model`, risk: `${origin}/risk`, token, tokenPath, search: `${origin}/search`,
    searchToken: () => searchCapability(token()), turn: `${origin}/turn`, turnToken };
}

// The proxy may still be starting when the cell server does (supervisord starts both): wait for its token, then go on.
// No token after waitMs stops the cell server's start (supervisord starts it again).
export async function waitForToken(proxy, { waitMs = 30_000, retryMs = 200 } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { proxy.token(); return; } catch (error) {
      if (Date.now() >= deadline) throw new Error(`the key proxy's token is not there (${error.code ?? error.message})`);
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}

// The upstream for model calls: https, or in a fixture cell a loopback http address (the fixture model).
export function modelUpstream(config) {
  let url;
  try { url = new URL(String(config.modelBaseUrl ?? "")); } catch { throw new Error("config.modelBaseUrl is not a URL"); }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(config.testFixture === true && url.protocol === "http:" && loopback)) {
    throw new Error("config.modelBaseUrl must be https (a loopback http address only in a fixture cell)");
  }
  if (url.username || url.password || url.search || url.hash) throw new Error("config.modelBaseUrl must be a plain base URL");
  return url.href.replace(/\/+$/, "");
}

// A model address the proxy may not send the key to (a dev cell's unwired loopback model, podman-local devSpec) turns
// model calls off, not the cell: the proxy still starts (the risk route works), and every model call is a 503 that names
// why. The key never goes to such an address.
export function proxyRoutes(config, secretsDir) {
  let upstream = null;
  let off = null;
  try { upstream = modelUpstream(config); } catch (error) { off = error.message; }
  return {
    model: { upstream, off, keyPath: join(secretsDir, "model_credential"),
      allow: new Set(["POST /chat/completions", "POST /audio/transcriptions", "GET /key"]) },
    risk: { upstream: RISK_UPSTREAM, keyPath: join(secretsDir, "risk_credential"), allow: new Set(["POST /decisions"]) },
  };
}

// A key file: a regular file, not a link, at least 32 bytes once trimmed (as the cell server checked before).
export function readKeyFile(path, minBytes = 32) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a regular file`);
    const key = readFileSync(fd, "utf8").trim();
    if (Buffer.byteLength(key, "utf8") < minBytes) throw new Error(`${path} must contain at least ${minBytes} bytes`);
    return key;
  } finally { closeSync(fd); }
}

const digest = (value) => createHmac("sha256", "tallis-key-proxy").update(value).digest();
// Domain-separated, one-way authority from the same atomic random generation. A search holder
// cannot recover the model token, and native startup cannot capture mismatched token-file generations.
export function searchCapability(modelToken) {
  if (typeof modelToken !== "string" || modelToken.length < 32) throw new Error("Proxy generation is missing");
  return createHmac("sha256",modelToken).update("tallis/search-capability/v1").digest("base64url");
}
const sameToken = (given, token) => typeof given === "string" && timingSafeEqual(digest(given), digest(token));

// The token file: written next to itself and renamed in, mode 440, in a folder that is this user's and closed to others.
export function writeToken(dir, token = randomBytes(32).toString("base64url"), name = "token") {
  const stat = statSync(dir);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a folder`);
  if ((stat.mode & 0o007) !== 0 || (stat.mode & 0o020) !== 0) throw new Error(`${dir} must be closed to others and not group-writable`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new Error(`${dir} must be this user's`);
  const path = join(dir, name);
  const temp = join(dir, `.${name}-${process.pid}`);
  writeFileSync(temp, `${token}\n`, { mode: 0o440, flag: "w" });
  chmodSync(temp, 0o440);
  renameSync(temp, path);
  return { token, path };
}

// Every copy of each key in a body replaced, byte for byte otherwise (latin1 keeps any byte as it is).
export function withoutKeys(bytes, keys) {
  let text = bytes.toString("latin1");
  let changed = false;
  for (const key of keys) {
    if (key && text.includes(key)) { text = text.split(key).join("[key]"); changed = true; }
  }
  return changed ? Buffer.from(text, "latin1") : bytes;
}

// Only a possible secret prefix waits for the next chunk; ordinary short SSE events pass immediately.
// Keep raw bytes throughout, since a UTF-8 character may itself straddle upstream chunks.
function streamRedactor(keys) {
  const patterns = keys.filter(Boolean).map(key => Buffer.from(key));
  let pending = Buffer.alloc(0);
  return (chunk, final = false) => {
    const clean = withoutKeys(Buffer.concat([pending, chunk]), keys);
    let held = 0;
    if (!final) for (const key of patterns) {
      for (let size = Math.min(key.length - 1, clean.length); size > held; size--) {
        if (clean.subarray(clean.length - size).equals(key.subarray(0, size))) { held = size; break; }
      }
    }
    pending = held ? Buffer.from(clean.subarray(clean.length - held)) : Buffer.alloc(0);
    return clean.subarray(0, clean.length - held);
  };
}

async function writeChunk(response, chunk) {
  if (!chunk.length) return;
  if (response.destroyed) throw new Error("downstream closed");
  if (response.write(chunk)) return;
  await new Promise((resolve, reject) => {
    const cleanup = () => { response.off("drain", drained); response.off("close", closed); response.off("error", closed); };
    const drained = () => { cleanup(); resolve(); };
    const closed = () => { cleanup(); reject(new Error("downstream closed")); };
    response.once("drain", drained); response.once("close", closed); response.once("error", closed);
    if (response.destroyed) closed();
  });
}

async function streamWithoutKeys(upstream, response, keys, signal, served) {
  const redact = streamRedactor(keys);
  const reader = upstream.body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); response.destroy(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) abort();
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      served?.stream(value);
      await writeChunk(response, redact(Buffer.from(value)));
    }
    await writeChunk(response, redact(Buffer.alloc(0), true));
    response.end();
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}




export const NATIVE_COMPLETIONS_AT_ONCE = 4;
export const NATIVE_COMPLETION_WAIT_MS = 30_000;
export class CompletionSlots {
  constructor(limit = NATIVE_COMPLETIONS_AT_ONCE, waitMs = NATIVE_COMPLETION_WAIT_MS) { this.limit = limit; this.waitMs = waitMs; this.busy = 0; this.waiting = []; }
  // -> { release } once a place is free, or { refused: "timeout" | "gone" }.
  take(signal) {
    if (signal?.aborted) return Promise.resolve({ refused: "gone" });
    if (this.busy < this.limit && this.waiting.length === 0) return Promise.resolve({ release: this.place() });
    return new Promise(resolve => {
      const waiter = {};
      const settle = value => { clearTimeout(waiter.timer); signal?.removeEventListener("abort", gone); this.waiting = this.waiting.filter(w => w !== waiter); resolve(value); };
      const gone = () => settle({ refused: "gone" });
      waiter.grant = () => settle({ release: this.place() });
      waiter.timer = setTimeout(() => settle({ refused: "timeout" }), this.waitMs); waiter.timer.unref?.();
      signal?.addEventListener("abort", gone, { once: true });
      this.waiting.push(waiter);
    });
  }
  place() {
    this.busy++;
    let released = false;
    return () => { if (released) return; released = true; this.busy--; while (this.busy < this.limit && this.waiting.length) this.waiting[0].grant(); };
  }
}

// F9 per-turn money stop (integrator 2026-11-05T20:37Z). The runner opens a turn before a native turn starts and closes it
// when the turn ends (one native turn runs at a time in a cell); every native completion that arrives while it is open,
// the parent's and its sub-agents' alike, adds its served cost (OpenRouter's response usage cost). At the ceiling the
// turn's next completions get a plain 429 the turn reports as a blocker. Completions already upstream finish, so a turn
// can pass the ceiling by what those calls cost (at most NATIVE_COMPLETIONS_AT_ONCE of them). An answer without a cost
// adds none. A turn stays the cell's last until the runner opens the next: sub-agents still running after their turn
// ended (seen on the fixture probe, 2026-11-05) keep counting to it, and a capped turn refuses until the customer asks
// again. Before the cell's first turn completions belong to none.
export const NATIVE_TURN_REFUSAL = "This task reached its spend limit for one turn; ask again to continue.";
// F9 key-402: the provider refused a native call for credit (the key's month used up). Internal, like the line above: the
// host shows the month's limit line from the turn's reason.
export const NATIVE_CREDIT_REFUSAL = "The model credit for this cell is used up.";
export const NATIVE_KEY_REFUSAL = "The model provider rejected the credential.";
// OpenRouter's out-of-credit answers: a 402, or an error body with code 402 or naming credits or the key's limit.
export function creditRefusal(status, bytes) {
  if (status === 402) return true;
  if (status < 400) return false;
  let error; try { error = JSON.parse(bytes.toString("utf8"))?.error; } catch { return false; }
  return error?.code === 402 || /insufficient credits|more credits|key limit exceeded|credit limit/i.test(typeof error?.message === "string" ? error.message : "");
}
const TURN_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function turnUsdCapOf(value, name = "TALLIS_NATIVE_TURN_USD_CAP") {
  if (value === undefined || value === "") return null;
  const usd = /^\d{1,3}(\.\d{1,4})?$/.test(value) ? Number(value) : NaN;
  if (!(usd >= 0.01 && usd < 1000)) throw new Error(`${name} must be a USD amount from 0.01 to 999.99, or unset`);
  return usd;
}
// The cell's config.nativeTurnUsdCap (run-local writes it per tenant) wins; without one, the env (tests, probes and
// run-local's fleet default).
export function turnUsdCapFrom(config, env = process.env) {
  if (config.nativeTurnUsdCap === undefined) return turnUsdCapOf(env.TALLIS_NATIVE_TURN_USD_CAP);
  const value = config.nativeTurnUsdCap;
  return turnUsdCapOf(typeof value === "number" && Number.isFinite(value) ? String(value) : "not a number", "config.nativeTurnUsdCap");
}
export class TurnSpend {
  constructor(capUsd = null) { this.capUsd = capUsd; this.last = null; }
  // -> the turn before when it was never ended, or had calls after its end, to be written down again as it stood.
  begin(turnId) {
    const previous = this.last;
    this.last = { turnId, usd: 0, calls: 0, refused: 0, late: 0, ended: false, credit: false, keyRejected: false };
    return previous && (!previous.ended || previous.late) ? previous : null;
  }
  end(turnId) { if (this.last?.turnId !== turnId || this.last.ended) return null; this.last.ended = true; return this.last; }
  current() { return this.last; }
  add(turn, cost) {
    turn.calls++; if (turn.ended) turn.late++;
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) turn.usd += cost;
  }
  reached(turn) { return this.capUsd !== null && turn.usd >= this.capUsd; }
  summary(turn) { return { turnId: turn.turnId, usd: Number(turn.usd.toFixed(6)), calls: turn.calls, refused: turn.refused,
    capUsd: this.capUsd, ...(turn.late ? { late: turn.late } : {}), ...(turn.credit ? { reason: "credit" } : turn.keyRejected ? { reason: "model_key_rejected" } : {}) }; }
}
// The runner's side: begin before a native turn starts, end after it (the turn's total, or null when it was not open).
export function turnClient(proxy, fetchImpl = fetch) {
  const post = async (step, turnId) => {
    const response = await fetchImpl(`${proxy.turn}/${step}`, { method: "POST", signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${proxy.turnToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ turnId }) });
    if (response.status === 204) return null;
    if (!response.ok) throw new Error(`the key proxy refused the turn ${step} (${response.status})`);
    return (await response.json()).turn ?? null;
  };
  return { begin: turnId => post("begin", turnId), end: turnId => post("end", turnId),
    lastCreditRefusal: async () => {
      const response = await fetchImpl(`${proxy.turn}/credit-refusal`, { signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${proxy.turnToken()}` } });
      if (!response.ok) throw new Error(`the key proxy refused the credit reading (${response.status})`);
      const at = (await response.json())?.at;
      return Number.isSafeInteger(at) && at >= 0 ? at : null;
    } };
}

function answer(response, status, error, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  response.end(JSON.stringify({ error }));
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(Object.assign(new Error("too large"), { status: 413 })); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.once("error", reject);
    request.once("end", () => resolve(Buffer.concat(chunks)));
  });
}

// Pinned Brave2026.9.2 web mode emits exactly these six parameters. No destination comes from the caller.
const SEARCH_UPSTREAM = "https://api.search.brave.com/res/v1/web/search";
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
function searchQuery(url) {
  if (url.search.length > 8192 || url.hash) return null;
  const out = new URLSearchParams();
  for (const [key,value] of url.searchParams) {
    if (out.has(key) || /[\x00-\x1f\x7f]/.test(value)) return null;
    const valid = key === "q" ? value.trim().length > 0 && [...value].length <= 400 && Buffer.byteLength(value) <= 1600
      : key === "count" ? /^(?:[1-9]|10)$/.test(value)
      : key === "country" ? /^(?:[A-Z]{2}|ALL)$/.test(value) && normalizeBraveCountry(value) === value
      : key === "search_lang" ? value.length <= 10 && normalizeBraveSearchLang(value) === value
      : key === "ui_lang" ? /^[a-z]{2}-[A-Z]{2}$/.test(value)
      : key === "freshness" ? /^(?:pd|pw|pm|py)$/.test(value) || (() => { const pair=value.split("to"); return pair.length===2 && pair.every(validDate) && pair[0]<=pair[1]; })()
      : false;
    if (!valid) return null;
    out.set(key,value);
  }
  return out.has("q") ? out : null;
}
async function searchBytes(upstream, signal) {
  const max=2*1024*1024, chunks=[];let size=0;
  if (!upstream.body) throw new Error("missing response");
  const reader=upstream.body.getReader(), abort=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener("abort",abort,{once:true});
  try {
    for (;;) {
      signal.throwIfAborted();const {done,value}=await reader.read();signal.throwIfAborted();if(done)break;
      size+=value.byteLength;if(size>max)throw new Error("response too large");chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {signal.removeEventListener("abort",abort);await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function searchWithoutKeys(value, keys, depth = 0) {
  if (depth > 100) throw new Error("search response nesting is too deep");
  const clean = text => keys.reduce((text,key) => text.split(key).join("[key]"),text);
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map(item=>searchWithoutKeys(item,keys,depth+1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name,item])=>[clean(name),searchWithoutKeys(item,keys,depth+1)]));
  return value;
}
async function searchRequest(request,response,url,{dir,routes,token,searchToken,searchBudget,fetchImpl,timeoutMs}) {
  if (request.method!=="GET" || url.pathname!=="/search/res/v1/web/search") return answer(response,404,"not a call this proxy passes");
  const query=searchQuery(url);
  if (!query || request.headers["transfer-encoding"] || (request.headers["content-length"] && request.headers["content-length"]!=="0"))
    return answer(response,400,"Search parameters are not valid. Try a shorter search.");
  let key,keys;
  try {
    key=readKeyFile(join(dir,"search_credential"),1);
    if(!/^[!-~]{1,512}$/.test(key))throw new Error("invalid search credential");
    keys=[key,token,searchToken,...Object.values(routes).map(route=>readKeyFile(route.keyPath))];
  }catch{return answer(response,503,"Search is unavailable. Try again later.");}
  if([...query.values()].some(value=>keys.some(secret=>value.includes(secret))))return answer(response,400,"Search parameters are not valid. Try a different search.");
  let day;try{day=searchBudget.reserve();}catch(error){return answer(response,error.status===429?429:503,error.status===429?"Search limit reached. Try again tomorrow.":"Search is unavailable. Try again later.");}
  const stop=new AbortController(),start=Date.now(),timer=setTimeout(()=>stop.abort(),timeoutMs);let status=502;
  response.once("close",()=>{if(!response.writableFinished)stop.abort();});
  try {
    const upstream=await fetchImpl(`${SEARCH_UPSTREAM}?${query}`,{method:"GET",headers:{"X-Subscription-Token":key,Accept:"application/json"},redirect:"manual",signal:stop.signal});
    if(!upstream.ok) {
      await upstream.body?.cancel();status=upstream.status===429?429:502;
      const retry=upstream.headers.get("retry-after");if(status===429 && /^\d{1,6}$/.test(retry??""))response.setHeader("Retry-After",retry);
      return answer(response,status,status===429?"Search is busy. Try again later.":"Search did not answer. Try again later.");
    }
    const parsed=JSON.parse((await searchBytes(upstream,stop.signal)).toString("utf8"));
    if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("invalid search response");
    const bytes = JSON.stringify(searchWithoutKeys(parsed,keys));
    status=200;response.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
    response.end(bytes);
  }catch{stop.abort();if(!response.headersSent)answer(response,502,"Search did not answer. Try again later.");else response.destroy();}
  finally{clearTimeout(timer);try{searchBudget.finish(day,status,Math.max(0,Date.now()-start));}catch{/* Reservation remains spent; never reset an unreadable counter. */}}
}

// Fixture-owner IO only: return values never replace bytes or grant dispatch/accounting capabilities.
// Timers cannot preempt synchronous CPU work; elapsed time is checked even on immediate resolution.
function boundedEvidence(callback, row, deadline, parent) {
  const stop = new AbortController();
  return new Promise(resolve => {
    let terminal = false, timer;
    const settle = ok => {
      if (terminal) return;
      terminal = true;
      clearTimeout(timer); parent?.removeEventListener("abort", aborted);
      ok = ok && !parent?.aborted && performance.now() < deadline;
      if (!ok) stop.abort();
      resolve(Boolean(ok));
    };
    const aborted = () => settle(false);
    parent?.addEventListener("abort", aborted, { once: true });
    timer = setTimeout(aborted, Math.max(0, deadline - performance.now()));
    if (parent?.aborted || performance.now() >= deadline) return settle(false);
    try { Promise.resolve(callback(row, stop.signal)).then(() => settle(true), () => settle(false)); }
    catch { settle(false); }
  });
}

// Private setup seam, never selected through config/env/HTTP. Proxy turnId is the owner jobId.
// Replacing arm or changing its generation revokes in-flight admission, even for the same jobId.
function evidenceAdmission(owner, turn, turns, response, shutdown, timeoutMs) {
  const arm = owner?.arm, jobId = arm?.jobId, generation = arm?.generation, ownStop = arm?.signal;
  const beforeSend = owner?.beforeSend, finish = owner?.finish;
  const stop = new AbortController(), deadline = performance.now() + timeoutMs;
  let beforeDeadline = Infinity, release, disposed = false;
  const releaseSlot = () => { const held = release; release = null; held?.(); };
  const dispose = () => {
    if (disposed) return;
    disposed = true; clearTimeout(timer); releaseSlot();
    response.off("close", closed); ownStop?.removeEventListener?.("abort", aborted); shutdown.removeEventListener("abort", aborted);
  };
  const aborted = () => stop.abort();
  const closed = () => { if (!response.writableFinished) stop.abort(); dispose(); };
  const timer = setTimeout(aborted, Math.max(0, deadline - performance.now()));
  response.once("close", closed);
  ownStop?.addEventListener?.("abort", aborted, { once: true }); shutdown.addEventListener("abort", aborted, { once: true });
  return {
    stop, attempted: false,
    valid: () => !disposed && turn && turns.current() === turn && !turn.ended && !turn.credit && !turn.keyRejected && !turns.reached(turn)
      && typeof jobId === "string" && TURN_ID.test(jobId) && turn.turnId === jobId
      && owner.arm === arm && arm.jobId === jobId && arm.generation === generation && Number.isSafeInteger(generation) && generation > 0
      && ownStop instanceof AbortSignal && arm.signal === ownStop && !ownStop.aborted && !shutdown.aborted && !stop.signal.aborted
      && typeof beforeSend === "function" && typeof finish === "function"
      && !response.destroyed && !response.writableEnded && performance.now() < Math.min(deadline, beforeDeadline),
    slot: held => { release = held; },
    async before(row) {
      beforeDeadline = performance.now() + 2000;
      const ok = await boundedEvidence(beforeSend, row, beforeDeadline, stop.signal);
      if (!ok) stop.abort();
      return ok;
    },
    // No HTTP side effects here, and response close does not abort this separate cleanup signal.
    finish: row => boundedEvidence(finish, row, performance.now() + 1000),
    refuse() {
      stop.abort(); dispose();
      if (!response.headersSent && !response.writableEnded && !response.destroyed) answer(response, 503, "fixture evidence admission refused");
    },
    dispose,
  };
}

export async function startKeyProxy({
  config,
  secretsDir = "/run/secrets",
  dir = KEY_PROXY_DIR,
  port = KEY_PROXY_PORT,
  host = "127.0.0.1",
  fetchImpl = fetch,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  maxBodyBytes = MAX_BODY_BYTES,
  searchStateDir = "/data/key-proxy",
  searchTimeoutMs = 20_000,
  completionLimit = NATIVE_COMPLETIONS_AT_ONCE,
  completionWaitMs = NATIVE_COMPLETION_WAIT_MS,
  turnUsdCap = null,
  acceptanceEvidence = null,
}) {
  const routes = proxyRoutes(config, secretsDir);
  // Both keys must be there and well formed before the cell takes a call (as the cell server checked at its start).
  for (const route of Object.values(routes)) readKeyFile(route.keyPath);
  const { token, path: tokenPath } = writeToken(dir);
  const servedLog = config.runtime === "openclaw" ? openServedLog(dir) : null;
  const searchToken = config.runtime === "openclaw" ? searchCapability(token) : null;
  const completions = config.runtime === "openclaw" ? new CompletionSlots(completionLimit, completionWaitMs) : null;
  const turns = config.runtime === "openclaw" ? new TurnSpend(turnUsdCap) : null;
  const turnToken = config.runtime === "openclaw" ? writeToken(dir, undefined, "turn-token").token : null;
  let lastCreditRefusal = null;
  const evidenceShutdown = new AbortController();
  const turnRow = (kind, turn, reason) => servedLog.append({ kind, at: new Date().toISOString(), ...(kind === "turn" ? turns.summary(turn)
    : { turnId: turn.turnId, usd: turns.summary(turn).usd, capUsd: turns.capUsd, ...(reason ? { reason } : {}) }) });
  // Integrator 2026-11-04 18:16Z: 150 searches per cell per UTC day ship by default (about USD 0.75 at USD 5 per
  // 1,000). A cell's config overrides it; an explicit 0 keeps search off and an invalid value refuses.
  const searchBudget = new SearchBudget({ dir: searchStateDir,
    limit: config.nativeSearchDailyLimit === undefined ? NATIVE_SEARCH_DAILY_LIMIT : config.nativeSearchDailyLimit });
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://proxy");
      if (url.pathname.startsWith("/search/")) {
        if (!searchToken || !sameToken(request.headers["x-subscription-token"], searchToken)) return answer(response, 401, "not this cell's search token");
        return await searchRequest(request, response, url, { dir, routes, token, searchToken, searchBudget, fetchImpl, timeoutMs: searchTimeoutMs });
      }
      if (url.pathname === "/turn/begin" || url.pathname === "/turn/end" || url.pathname === "/turn/credit-refusal") {
        if (!turnToken || !sameToken(/^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1], turnToken)) return answer(response, 401, "not this cell's turn token");
        if (url.pathname === "/turn/credit-refusal") {
          if (request.method !== "GET" || url.search) return answer(response, 404, "not a call this proxy passes");
          response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          return response.end(JSON.stringify({ at: lastCreditRefusal }));
        }
        if (request.method !== "POST" || url.search) return answer(response, 404, "not a call this proxy passes");
        const turnId = JSON.parse((await readBody(request, 1024)).toString("utf8"))?.turnId;
        if (typeof turnId !== "string" || !TURN_ID.test(turnId)) return answer(response, 400, "a bad request");
        if (url.pathname === "/turn/begin") {
          const previous = turns.begin(turnId);
          if (previous) turnRow("turn", previous);   // a turn never closed (a runner restart) is written down as it stood
          response.writeHead(204, { "Cache-Control": "no-store" }); return response.end();
        }
        const turn = turns.end(turnId);
        if (!turn) { response.writeHead(204, { "Cache-Control": "no-store" }); return response.end(); }
        turnRow("turn", turn);
        response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        return response.end(JSON.stringify({ turn: turns.summary(turn) }));
      }
      if (!sameToken(/^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1], token)) return answer(response, 401, "not this cell's token");
      const [, name, ...rest] = url.pathname.split("/");
      const route = Object.hasOwn(routes, name) ? routes[name] : null;
      const requestedPath = `/${rest.join("/")}`;
      const path = name === "model" && requestedPath === "/v1/chat/completions" ? "/chat/completions" : requestedPath;
      if (!route || url.search || !route.allow.has(`${request.method} ${path}`)) return answer(response, 404, "not a call this proxy passes");
      if (route.off) return answer(response, 503, `model calls are off: ${route.off}`);
      let body = request.method === "POST" ? await readBody(request, maxBodyBytes) : undefined;
      const nativeCompletion = config.runtime === "openclaw" && name === "model" && path === "/chat/completions";
      let effort;
      if (nativeCompletion) {
        // Exec can edit native config or call this proxy directly. Privacy is enforced here,
        // outside that user's authority, for both completion paths and every native caller.
        const value = JSON.parse(body.toString("utf8"));
        const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
        if (!object(value) || (Object.hasOwn(value, "provider") && !object(value.provider)))
          return answer(response, 400, "a bad request");
        value.provider = { ...value.provider, zdr: true, allow_fallbacks: false };
        // F9 turn: OpenRouter's usage accounting, so each answer carries its own cost (accounting only).
        value.usage = { ...(object(value.usage) ? value.usage : {}), include: true };
        // The reasoning effort the call asks for (either spelling), for served.jsonl only; never changed here.
        effort = object(value.reasoning) && Object.hasOwn(value.reasoning, "effort") ? value.reasoning.effort : value.reasoning_effort;
        body = Buffer.from(JSON.stringify(value));
      }
      const turn = nativeCompletion ? turns.current() : null;
      const fixture = nativeCompletion && acceptanceEvidence !== null
        ? evidenceAdmission(acceptanceEvidence, turn, turns, response, evidenceShutdown.signal, timeoutMs) : null;
      const dispatchBytes = fixture ? Buffer.from(body) : body;
      if (fixture && !fixture.valid()) { fixture.refuse(); return; }
      const capped = () => {
        if (!turn || !turns.reached(turn)) return false;
        turn.refused++; turnRow("refused", turn);
        answer(response, 429, NATIVE_TURN_REFUSAL); return true;
      };
      if (capped()) return;
      // F9 key-402: once the provider refused this turn for credit, its later calls (sub-agents') stop here.
      if (turn?.credit) { lastCreditRefusal = Date.now(); turnRow("refused", turn, "credit"); return answer(response, 402, NATIVE_CREDIT_REFUSAL); }
      const rejectedKey = () => {
        if (!turn?.keyRejected) return false;
        turn.refused++; turnRow("refused", turn, "model_key_rejected");
        answer(response, 401, NATIVE_KEY_REFUSAL); return true;
      };
      if (rejectedKey()) return;
      if (nativeCompletion) {
        // F9 (c): wait for a place among the cell's native completions; the place is given back when this answer closes.
        // A caller already gone (closed before this point, or between its place being granted and here) never keeps one.
        const left = fixture?.stop ?? new AbortController(), hangUp = () => left.abort();
        if (response.destroyed) left.abort();
        response.once("close", hangUp);
        const slot = await completions.take(left.signal);
        response.off("close", hangUp);
        if (slot.refused === "gone") { fixture?.refuse(); return; }
        if (slot.refused) return answer(response, 429, "Too many model calls at once in this cell. Try again in a moment.", { "Retry-After": "5" });
        if (fixture) {
          fixture.slot(slot.release);
          if (!fixture.valid()) { fixture.refuse(); return; }
        } else {
          if (left.signal.aborted || response.destroyed) { slot.release(); return; }
          if (capped()) { slot.release(); return; }   // the ceiling may have been reached while this call waited
          if (rejectedKey()) { slot.release(); return; }
          response.once("close", slot.release);
        }
      }
      // Both keys, read once for this call: the route's goes up, and both are taken out of whatever comes back (Codex
      // review 2: read again after the call, a key changed or unreadable meanwhile would slip through). Either one
      // unreadable: no call.
      let keys;
      try { keys = Object.fromEntries(Object.entries(routes).map(([n, r]) => [n, readKeyFile(r.keyPath)])); }
      catch { fixture?.dispose(); return answer(response, 503, "the key cannot be read"); }
      const key = keys[name];
      const requestId = nativeCompletion ? randomUUID() : null;
      const secrets = [...Object.values(keys), token, searchToken, turnToken];
      // Exact fixture payload capture must exclude raw and JSON-escaped direct credential echoes.
      if (fixture && secrets.some(secret => secret && (dispatchBytes.includes(secret) || dispatchBytes.includes(JSON.stringify(secret).slice(1, -1))))) { fixture.refuse(); return; }
      let served = nativeCompletion && !fixture ? servedObserver(servedLog, secrets, { requestId, effort, turnId: turn?.turnId ?? null }) : null;
      let servedRow, transportOutcome = "unknown";
      const observed = fixture ? Object.freeze({ requestId, turnId: turn.turnId, payloadBase64: dispatchBytes.toString("base64"),
        payloadSha256: createHash("sha256").update(dispatchBytes).digest("hex"), payloadBytes: dispatchBytes.length, routeClass: "model-completion" }) : null;
      const headers = { Authorization: `Bearer ${key}` };
      if (request.headers["content-type"]) headers["Content-Type"] = request.headers["content-type"];
      if (nativeCompletion) headers["Content-Type"] = "application/json";
      if (typeof request.headers["x-title"] === "string") headers["X-Title"] = request.headers["x-title"];
      const stop = fixture?.stop ?? new AbortController();
      const timer = fixture ? null : setTimeout(() => stop.abort(), timeoutMs);
      if (!fixture) response.once("close", () => { if (!response.writableFinished) stop.abort(); });
      try {
        if (fixture) {
          if (!fixture.valid()) { fixture.refuse(); return; }
          if (!await fixture.before(observed) || !fixture.valid()) { fixture.refuse(); return; }
          // Only this narrow facade sees the existing sanitized append; finish() still returns cost only.
          served = servedObserver({ append(row) { servedLog.append(row); servedRow = Object.freeze({ ...row }); } }, secrets,
            { requestId, effort, turnId: turn.turnId });
          const intact = dispatchBytes.length === observed.payloadBytes && createHash("sha256").update(dispatchBytes).digest("hex") === observed.payloadSha256;
          // No owner callback/observer/await between this last validation/hash and trusted transport invocation.
          if (!intact || !fixture.valid()) { served = null; fixture.refuse(); return; }
          fixture.attempted = true;
        }
        const upstream = await fetchImpl(`${route.upstream}${path}`, { method: request.method, headers, body: dispatchBytes, redirect: "manual", signal: stop.signal });
        if (upstream.status >= 300 && upstream.status < 400) {
          await upstream.body?.cancel();
          return answer(response, 502, "the upstream answered with a redirect");
        }
        // Only a plain media type and Retry-After can come back; no diagnostic headers carrying a key.
        const out = { "Cache-Control": "no-store" };
        const type = upstream.headers.get("content-type");
        if (type && /^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}(\s*;\s*charset=[a-z0-9_-]{1,32})?$/i.test(type)) out["Content-Type"] = type;
        const retry = upstream.headers.get("retry-after");
        if (retry && (/^\d{1,6}$/.test(retry) || (/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retry) && Number.isFinite(Date.parse(retry))))) out["Retry-After"] = retry;
        if (upstream.body && upstream.status < 400 && /^text\/event-stream(?:\s*;|$)/i.test(out["Content-Type"] ?? "")) {
          response.writeHead(upstream.status, out);
          await streamWithoutKeys(upstream, response, Object.values(keys), stop.signal, served);
        } else {
          const bytes = Buffer.from(await upstream.arrayBuffer());
          served?.json(bytes);
          // Only the actual model upstream's HTTP 401 identifies its credential rejection. Local proxy
          // authorization, 403/429, network errors and other routes must not become key advice.
          if (nativeCompletion && config.modelKeyOwnerManaged === true && upstream.status === 401) {
            if (turn) turn.keyRejected = true;
            return answer(response, 401, NATIVE_KEY_REFUSAL);
          }
          // F9 key-402: one plain line instead of the provider's body; the turn's total says why it ended.
          if (nativeCompletion && !(config.modelKeyOwnerManaged === true && upstream.status >= 500) && creditRefusal(upstream.status, bytes)) {
            lastCreditRefusal = Date.now();
            if (turn) { turn.credit = true; turnRow("refused", turn, "credit"); }
            return answer(response, 402, NATIVE_CREDIT_REFUSAL);
          }
          response.writeHead(upstream.status, out);
          response.end(withoutKeys(bytes, Object.values(keys)));
        }
        if (!stop.signal.aborted && response.writableEnded && (response.writableFinished || !response.destroyed)) transportOutcome = "complete";
      } catch {
        stop.abort();
        if (!response.headersSent) answer(response, 502, "the upstream did not answer");
        else response.destroy();
      } finally {
        clearTimeout(timer);
        const seen = served?.finish();
        if (turn && seen) turns.add(turn, seen.cost);
        if (fixture) {
          fixture.dispose();
          if (fixture.attempted) await fixture.finish(Object.freeze({ ...servedRow, transportOutcome }));
        }
      }
    } catch (error) {
      if (!response.headersSent) answer(response, error?.status === 413 ? 413 : 400, error?.status === 413 ? "the body is too large" : "a bad request");
      else response.destroy();
    }
  });
  server.requestTimeout = timeoutMs + 30_000;
  try { await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); }); }
  catch (error) { servedLog?.close(); throw error; }
  return {
    port: server.address().port,
    tokenPath,
    modelOff: routes.model.off,
    close: () => new Promise((resolve) => { evidenceShutdown.abort(); server.closeAllConnections?.(); server.close(() => { servedLog?.close(); resolve(); }); }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(readFileSync(process.env.TALLIS_CONFIG_PATH ?? "/run/tallis-shared/config.json", "utf8"));
  // Inside the chain, so a bad turn cap stops the start with its one line, like any other start error.
  Promise.resolve().then(() => startKeyProxy({
    config,
    secretsDir: process.env.TALLIS_CELL_SECRETS ?? "/run/secrets",
    dir: process.env.TALLIS_KEY_PROXY_DIR ?? KEY_PROXY_DIR,
    port: Number(process.env.TALLIS_KEY_PROXY_PORT ?? KEY_PROXY_PORT),
    turnUsdCap: turnUsdCapFrom(config),
  })).then((proxy) => {
    process.stdout.write(`key proxy listening on 127.0.0.1:${proxy.port}\n`);
    if (proxy.modelOff) process.stderr.write(`key proxy: model calls are off: ${proxy.modelOff}\n`);
    const stop = () => { void proxy.close().then(() => process.exit(0)); };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  }).catch((error) => {
    process.stderr.write(`key proxy: ${error.message}\n`);
    process.exit(1);
  });
}
