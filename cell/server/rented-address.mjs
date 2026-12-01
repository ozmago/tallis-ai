


















import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, writePrivate } from "./site-connect.mjs";

export const RENTED_CAP_BYTES = 1_000_000_000;
export const RENTED_SECRET = "rented_credential";
const FLUSH_MS = 2000;
const JOBS_KEPT = 500;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

const month = (ms) => new Date(ms).toISOString().slice(0, 7);
const later = (a, b) => typeof a === "string" && (typeof b !== "string" || a > b);

// A private IPv4 address (10/8, 172.16/12, 192.168/16): a relay on the cell's own bridge. Never loopback, link-local
// (the metadata address), CGNAT (the tailnet) or a public address.
function privateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// The relay key, checked: http://<private IPv4>:<port>, the user name "{session}", no password. Null when absent or
// unusable (said once, by field name, never by value). allowLoopback: tests only.
export function readRentedCredential(path, { allowLoopback = false, log = () => {} } = {}) {
  let raw;
  try { raw = readFileSync(path, "utf8"); } catch { return null; }
  let c;
  try { c = JSON.parse(raw); } catch { log("rented address: the key file is not JSON"); return null; }
  if (!c || typeof c !== "object") { log("rented address: the key file is not an object"); return null; }
  if (c.password !== undefined && c.password !== "") {
    log("rented address: the key holds a password; a cell takes only its host relay (hosts/shared-server/relay.mjs)"); return null;
  }
  let url;
  try { url = new URL(String(c.server)); } catch { log("rented address: server is not a URL"); return null; }
  if (url.protocol !== "http:" || !url.port || url.username || url.password || url.pathname !== "/" || url.search) {
    log("rented address: server must be http://<relay address>:<port> with nothing else"); return null;
  }
  if (!privateIpv4(url.hostname) && !(allowLoopback && LOOPBACK.has(url.hostname))) {
    log("rented address: server is not the host relay (a private IPv4 address)"); return null;
  }
  if (c.username !== "{session}") { log("rented address: username must be {session} (the relay adds the provider's)"); return null; }
  return { server: url.origin, username: c.username, password: "" };
}

// The relay's <address>:<port> for the cell's egress rule (cell/entrypoint.sh, as root, before Chromium starts), from the
// first of `paths` that exists; null for any other key, a loopback one included (it needs no rule).
export function relayOf(paths) {
  for (const path of paths) {
    let present = true;
    try { readFileSync(path); } catch { present = false; }
    if (!present) continue;
    const c = readRentedCredential(path);
    if (!c) return null;
    const url = new URL(c.server);
    return privateIpv4(url.hostname) ? `${url.hostname}:${url.port}` : null;
  }
  return null;
}

// One sticky session per job and site: 8 hex letters (IPRoyal wants exactly 8 letters or digits; Decodo takes any).
export function sessionOf(jobId, site) {
  return createHash("sha256").update(`${jobId}\n${site}`).digest("hex").slice(0, 8);
}




export function browseExitOf(config) {
  const v = config?.browseExit === undefined ? "server" : config.browseExit;
  if (v !== "server" && v !== "relay") throw new Error("browseExit must be relay or server");
  return v;
}

// Chromium's flags for a relay-all cell (supervisord.conf's TALLIS_CHROMIUM_PROXY): every request to its relay (loopback
// stays direct, Chromium's own rule: the cell's fixture site and DevTools), and WebRTC never sends UDP around the proxy.
export function chromiumProxyFlags(relay) {
  if (!/^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(String(relay ?? ""))) throw new Error("the relay is <ipv4>:<port>");
  return [`--proxy-server=http://${relay}`, "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"];
}

// The one line a relay-all cell adds to a run's end while its relay has paused browsing for the month (the relay's GB cap).
export const BROWSE_PAUSED_LINE = "Browsing is paused until next month: this month's browsing allowance is used up.";

export class RentedAddress {
  constructor({ secretsDir = "/run/secrets", dataDir = "/data", capBytes = RENTED_CAP_BYTES, signIns = null, allows = null,
    now = () => Date.now(), allowLoopback = false, log = (line) => process.stderr.write(`${line}\n`), country = null, exitCountry = null,
    browseExit = "server", fetchImpl = globalThis.fetch } = {}) {
    this.browseExit = browseExit;
    this.fetchImpl = fetchImpl;


    const cc = (v) => (typeof v === "string" && /^[A-Z]{2}$/.test(v) ? v : null);
    this.place = { country: cc(country), exitCountry: cc(exitCountry) };
    this.keyPath = join(secretsDir, RENTED_SECRET);
    this.path = join(dataDir, "rented", "usage.json");
    this.triesPath = join(dataDir, "rented", "tries.json");
    this.capBytes = Number.isSafeInteger(capBytes) && capBytes > 0 ? capBytes : RENTED_CAP_BYTES;
    this.signIns = signIns;
    this.allows = allows;
    this.now = now;
    this.allowLoopback = allowLoopback;
    const said = new Set();
    this.log = (line) => { if (!said.has(line)) { said.add(line); log(line); } };
    this.usage = this.load();
    this.dirty = false;
    this.flushedAt = 0;
    this.runs = new Map();
  }

  load() {
    const u = readJsonFile(this.path, null);
    const ok = u && typeof u === "object" && typeof u.month === "string" && Number.isSafeInteger(u.bytes) && u.bytes >= 0;
    return ok ? { month: u.month, bytes: u.bytes, jobs: u.jobs && typeof u.jobs === "object" ? { ...u.jobs } : {} } : { month: month(this.now()), bytes: 0, jobs: {} };
  }
  // The month turned: its count starts again (the old month's total is not kept here; the provider bills it).
  current() {
    const m = month(this.now());
    if (this.usage.month !== m) { this.usage = { month: m, bytes: 0, jobs: {} }; this.dirty = true; }
    return this.usage;
  }
  flush(force = false) {
    if (!this.dirty || (!force && this.now() - this.flushedAt < FLUSH_MS)) return;
    const jobs = Object.entries(this.usage.jobs);
    if (jobs.length > JOBS_KEPT) this.usage.jobs = Object.fromEntries(jobs.slice(-JOBS_KEPT));
    try { writePrivate(this.path, `${JSON.stringify(this.usage)}\n`); this.dirty = false; this.flushedAt = this.now(); } catch (error) { this.log(`rented address: usage not saved (${error.code ?? "error"})`); }
  }

  configured() { return readRentedCredential(this.keyPath, { allowLoopback: this.allowLoopback, log: this.log }) !== null; }
  left() { return this.room() > 0; }
  room() { return this.capBytes - this.current().bytes; }
  // True the first time this run tries this site, ever; written to disk before the try. A file that cannot be written
  // is no try (false).
  claim(runId, site) {
    const tries = readJsonFile(this.triesPath, {});
    const all = tries && typeof tries === "object" && !Array.isArray(tries) ? tries : {};
    const sites = Array.isArray(all[runId]) ? all[runId] : [];
    if (sites.includes(site)) return false;
    all[runId] = [...sites, site];
    const runs = Object.keys(all);
    for (const old of runs.slice(0, Math.max(0, runs.length - JOBS_KEPT))) delete all[old];
    try { writePrivate(this.triesPath, `${JSON.stringify(all)}\n`); return true; } catch (error) { this.log(`rented address: a try not saved (${error.code ?? "error"})`); return false; }
  }
  // relay-all: whether the host relay has paused browsing for the month (its GET /status; counts only). False when the cell
  // is not relay-all, has no relay, or the relay does not answer in 2 s (no claim without the relay's word).
  async browsePaused() {
    if (this.browseExit !== "relay") return false;
    const credential = readRentedCredential(this.keyPath, { allowLoopback: this.allowLoopback, log: this.log });
    if (!credential || typeof this.fetchImpl !== "function") return false;
    try {
      const answer = await this.fetchImpl(`${credential.server}/status`, { signal: AbortSignal.timeout(2000) });
      if (!answer.ok) return false;
      return (await answer.json())?.paused === true;
    } catch { return false; }
  }
  // For the health check: this month's bytes and the cap (no site, no job).
  monthUsage() { const u = this.current(); return { month: u.month, bytes: u.bytes, capBytes: this.capBytes }; }

  // A site the customer signs in on, or gave by tap, never goes through a rented address.
  why(site) {
    const e = this.signIns?.read?.()[site];
    if (e && (later(e.handbackAt, e.removedAt) || later(e.signInPageAt, e.removedAt))) return "the browser signs in there";
    const allowed = this.allows?.read?.()[site];
    if (allowed && (allowed.how === "card" || allowed.how === "in-use")) return "the customer gave that site";
    return null;
  }

  // The browser's policy for one run (rented.ts RentedPolicy).
  policyFor(jobId, runId, extraBypass) {
    return {
      allow: (site) => {
        const credential = readRentedCredential(this.keyPath, { allowLoopback: this.allowLoopback, log: this.log });
        if (!credential) return { ok: false, why: "no rented address is set up" };
        if (!this.left()) return { ok: false, why: "this month's allowance is used" };
        const why = this.why(site);
        if (why) return { ok: false, why };
        const session = sessionOf(jobId, site);
        const fill = (s) => s.replaceAll("{session}", session);
        return { ok: true, proxy: { server: credential.server, ...(credential.username ? { username: fill(credential.username) } : {}),
          ...(credential.password ? { password: fill(credential.password) } : {}), ...(extraBypass ? { bypass: extraBypass } : {}) } };
      },
      count: (site, bytes) => this.count(jobId, runId, site, bytes),
      room: () => this.room(),
      claim: (site) => this.claim(runId, site),
    };
  }

  count(jobId, runId, site, bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return this.left();
    const n = Math.ceil(bytes);
    const u = this.current();
    u.bytes += n;
    u.jobs[jobId] = (u.jobs[jobId] ?? 0) + n;
    this.dirty = true;
    const run = this.run(runId);
    run.bytes += n;
    run.sites.add(site);
    this.flush();
    return this.left();
  }

  run(runId) {
    let r = this.runs.get(runId);
    if (!r) { r = { bytes: 0, sites: new Set(), used: new Set(), cap: new Set(), notAllowed: new Map() }; this.runs.set(runId, r); }
    return r;
  }
  // rented.ts's events for one run.
  note(runId, e) {
    const r = this.run(runId);
    if (e.outcome === "used") r.used.add(e.site);
    if (e.outcome === "cap") r.cap.add(e.site);
    if (e.outcome === "not_allowed" && e.why === "this month's allowance is used") r.cap.add(e.site);
    this.log(`rented address: ${e.site} ${e.outcome}${e.why ? ` (${e.why})` : ""}`);
  }
  // The run ended: its line for the end report, and the usage on disk.
  takeRun(runId) {
    const r = this.runs.get(runId);
    this.runs.delete(runId);
    this.flush(true);
    return r ? endLine(r, this.place) : null;
  }
}

// One plain line for the customer: which sites were read through the rented address and how much it moved, or that the
// month's allowance stopped it. Null when the run never needed it. When the connection is not in the customer's country
// (the provider has no exit there), the line says where it was (cell/server/i18n.mjs shows the names in their language).
export function endLine(r, { country = null, exitCountry = null } = {}) {
  const parts = [];
  if (r.used.size) {
    const mb = Math.max(0.1, Math.round(r.bytes / 100_000) / 10);
    parts.push(`${[...r.used].join(" and ")} ${r.used.size > 1 ? "block" : "blocks"} the server Tallis runs on, so I opened ${r.used.size > 1 ? "them" : "it"} through a home internet connection Tallis rents (${mb} MB).`);
    if (country && exitCountry && country !== exitCountry) {
      parts.push(`Tallis has no rented connection in ${countryName(country)}, so this one was in ${countryName(exitCountry)}.`);
    }
  }
  const capped = [...r.cap].filter((s) => !r.used.has(s));
  if (r.cap.size && r.used.size) parts.push("This month's allowance for that connection then ran out.");
  else if (capped.length) parts.push(`${capped.join(" and ")} ${capped.length > 1 ? "block" : "blocks"} the server Tallis runs on, and this month's allowance for the home connection Tallis rents is used up.`);
  return parts.length ? parts.join(" ") : null;
}

const englishNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "code" });
const countryName = (code) => { try { return englishNames.of(code) ?? code; } catch { return code; } };

// node rented-address.mjs relay-of <file>...   prints the relay's <address>:<port> (cell/entrypoint.sh), or nothing.
// node rented-address.mjs browse-exit <config>  prints relay or server (cell/entrypoint.sh); a wrong value exits 64.
// node rented-address.mjs chromium-proxy <relay> prints Chromium's relay-all flags on one line (cell/entrypoint.sh).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href && process.argv[2] === "relay-of") {
  const relay = relayOf(process.argv.slice(3));
  if (relay) process.stdout.write(`${relay}\n`);
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href && process.argv[2] === "chromium-proxy") {
  try { process.stdout.write(`${chromiumProxyFlags(process.argv[3]).join(" ")}\n`); } catch (error) { process.stderr.write(`${error.message}\n`); process.exit(64); }
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href && process.argv[2] === "browse-exit") {
  try { process.stdout.write(`${browseExitOf(JSON.parse(readFileSync(process.argv[3] ?? "", "utf8")))}\n`); } catch (error) {
    process.stderr.write(`cell config: ${error instanceof SyntaxError ? "not JSON" : error.code === "ENOENT" ? "not found" : error.message}\n`);
    process.exit(64);
  }
}
