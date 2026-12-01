








import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { registrableDomain } from "../../packages/browser/src/site-target.ts";

export const USAGE_FILE = join("usage", "services.jsonl");

// The host a URL names, lower case, without "www.". Null for anything that is not http(s) or has no name.
export function serviceHost(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  return host || null;
}

// The site-browser origins as host patterns: a host matches its own name and any subdomain of it.
export function siteHosts(allowedOrigins = []) {
  return [...new Set(allowedOrigins.map(serviceHost).filter(Boolean))];
}

// The service a navigate opens in the site browser: the matching pattern, so every subdomain counts as
// one service. Null when the URL is not on a site-browser origin.
export function siteServiceOf(url, patterns) {
  const host = serviceHost(url);
  if (!host) return null;
  return patterns.find((p) => host === p || host.endsWith(`.${p}`)) ?? null;
}

// A site target's service name: its registrable domain (public suffix list), or a fixture's host.
function siteDomains(origins) {
  return origins.flatMap((origin) => {
    try { const host = new URL(origin).hostname; return [registrableDomain(host) ?? host]; } catch { return []; }
  });
}

export class ServiceUsage {
  constructor({ dataDir, allowedOrigins = [], now = () => Date.now() }) {
    this.path = join(dataDir, USAGE_FILE);
    this.patterns = siteHosts(allowedOrigins);
    this.now = now;
    this.seen = new Set();
  }

  // Called for every agent step; counts a navigate to a site-browser origin once per run. Never throws:
  // a counting failure must not stop a run.
  // `siteOrigins`: the running job's site targets (any-site lane), counted by their registrable domain.
  step(runId, tool, args = {}, siteOrigins = []) {
    try {
      if (tool !== "navigate" || typeof runId !== "string") return;
      const service = siteServiceOf(args.url, [...this.patterns, ...siteDomains(siteOrigins)]);
      if (!service) return;
      const key = `${runId}\u0000${service}`;
      if (this.seen.has(key)) return;
      this.seen.add(key);
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      appendFileSync(this.path, `${JSON.stringify({ at: new Date(this.now()).toISOString(), runId, service, kind: "visit" })}\n`, { mode: 0o600 });
    } catch { /* counts only; never fail a step */ }
  }
}

function readLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "").flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

// Per service over [since, now]: the UTC days it was used on, the runs that used it, and the changes
// (receipts) on it, split by outcome. Sorted by days, then runs. Only host names and numbers.
export function summarizeServices(dataDir, since, now) {
  const inWindow = (at) => Number.isFinite(Date.parse(at)) && Date.parse(at) >= since && Date.parse(at) <= now;
  const rows = new Map();
  const row = (service) => {
    if (!rows.has(service)) rows.set(service, { service, days: new Set(), runs: new Set(), visits: 0, changes: 0, changesDone: 0 });
    return rows.get(service);
  };
  for (const line of readLines(join(dataDir, USAGE_FILE))) {
    if (line.kind !== "visit" || typeof line.service !== "string" || !inWindow(line.at)) continue;
    const r = row(line.service);
    r.visits += 1;
    r.days.add(line.at.slice(0, 10));
    if (typeof line.runId === "string") r.runs.add(line.runId);
  }
  for (const event of readLines(join(dataDir, "conversations", "events.jsonl"))) {
    if (event.type !== "receipt" || !inWindow(event.at)) continue;
    const host = serviceHost(event.receipt?.target);
    if (!host) continue;
    // A receipt on a subdomain of a visited service counts for that service.
    const service = [...rows.keys()].find((p) => host.endsWith(`.${p}`)) ?? host;
    const r = row(service);
    r.changes += 1;
    if (event.receipt.state === "done") r.changesDone += 1;
    r.days.add(event.at.slice(0, 10));
  }
  return [...rows.values()]
    .map((r) => ({ service: r.service, days: r.days.size, runs: r.runs.size, visits: r.visits, changes: r.changes, changesDone: r.changesDone }))
    .sort((a, b) => b.days - a.days || b.runs - a.runs || a.service.localeCompare(b.service));
}
