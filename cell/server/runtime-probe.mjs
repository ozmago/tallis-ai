// Strict read-only operator probes for changing executors. Missing optional state is empty;
// present unreadable, truncated or malformed state is unknown and must refuse the switch.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The refusal names the read that failed: its path under the volume and a reason (an errno code or a short word), never
// a value read (item 8: "runtime state is unavailable" alone hid the cause on a live VM cell).
const safe = value => String(value).replace(/[^A-Za-z0-9_.:/# -]/g, "?").slice(0, 160);
export class ProbeRefusal extends Error {
  constructor(path, reason) { super(`runtime state is unavailable: ${safe(path || ".")}: ${safe(reason)}`); this.path = path; this.reason = reason; }
}

export function runtimeProbe(root, kind, brokerStatus = undefined) {
  const unknown = (path, reason) => { throw new ProbeRefusal(path, reason); };
  const failed = (path, error) => unknown(path, error?.code ?? "unreadable");
  try { if (!statSync(root).isDirectory()) unknown("", "not a directory"); } catch (error) { if (error instanceof ProbeRefusal) throw error; failed("", error); }
  const optional = (path, work) => { try { return work(); } catch (error) { if (error instanceof ProbeRefusal) throw error; if (error.code === "ENOENT") return null; failed(path, error); } };
  const text = file => optional(file, () => readFileSync(join(root, file), "utf8"));
  const json = (file, required = false) => {
    const raw = text(file);
    if (raw === null) { if (required) unknown(file, "missing"); return null; }
    let value;
    try { value = JSON.parse(raw); } catch { unknown(file, "not JSON"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) unknown(file, "not an object");
    return value;
  };
  const names = dir => optional(dir, () => readdirSync(join(root,dir))) ?? [];
  const events = (text("conversations/events.jsonl") ?? "").split("\n").map((line, index) => {
    if (!line.trim()) return null;
    let event;
    try { event = JSON.parse(line); } catch { unknown(`conversations/events.jsonl#${index + 1}`, "not JSON"); }
    if (!event || typeof event.type !== "string") unknown(`conversations/events.jsonl#${index + 1}`, "no type");
    return event;
  }).filter(Boolean);
  const id = value => String(value).replace(/[^A-Za-z0-9_:.-]/g, "").slice(0,80);
  if (kind === "signed-in") {
    let last = null, first = null;
    for (const event of events) if (event.type === "help_closed" && event.reason === "handed_back") {
      if (typeof event.at !== "string" || !Number.isFinite(Date.parse(event.at))) unknown("conversations/events.jsonl", "help_closed without a time");
      last = Math.max(last ?? 0, Date.parse(event.at));
    }
    const cutoff = json("login/sessions/cutoff.json");
    if (cutoff && !Number.isInteger(cutoff.at)) unknown("login/sessions/cutoff.json", "no time");
    for (const name of names("login/sessions")) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const session = json("login/sessions/"+name,true);
      const at = session.legacy === true ? (cutoff ? cutoff.at*1000 : NaN) : typeof session.createdAt === "string" ? Date.parse(session.createdAt) : NaN;
      if (!Number.isFinite(at)) unknown("login/sessions/"+name, "no time");
      first = Math.min(first ?? at,at);
    }
    return { strict:"yes", first_login:first === null ? "none" : new Date(first).toISOString(), last_sign_in:last === null ? "none" : new Date(last).toISOString() };
  }
  if (kind !== "idle") unknown("", "unknown probe");
  const running = [], suspended = [];
  // Recovery publishes an interrupted run's end without necessarily rewriting run.json. The event is its end,
  // not permission to retry an unknown inFlight action. Real waits and all other record states keep their checks.
  const ended = new Set(events.filter(event => event.type === "run_ended" && typeof event.runId === "string"
    && ["done", "not_done", "stopped", "failed"].includes(event.state)).map(event => event.runId));
  let alreadyEnded = 0, interruptedUnended = 0;
  for (const name of names("runs")) {
    const record = json(join("runs",name,"run.json"),true);
    const where = join("runs",name,"run.json");
    if (typeof record.runId !== "string") unknown(where, "no run id");
    if (!["running","suspended","terminal","ready","interrupted"].includes(record.status)) unknown(where, "unknown status");
    if (record.status === "interrupted" && !Object.hasOwn(record, "suspension")) {
      if (ended.has(record.runId)) { alreadyEnded++; continue; }
      interruptedUnended++;
    }
    if (record.status === "running") running.push(id(record.runId));
    if (["suspended","ready","interrupted"].includes(record.status)) suspended.push(id(record.runId));
    if (record.status === "terminal" && !record.result && !record.turn) unknown(where, "terminal without a result");
  }
  const queue = json("conversations/queue.json");
  if (queue && !Array.isArray(queue.entries)) unknown("conversations/queue.json", "no entries list");
  let attempting = 0;
  // The running cell server cannot read the broker user's private store. Its authenticated status API supplies
  // claims there; the host-side CLI still reads every broker store itself. Unknown status is never zero.
  if (brokerStatus !== undefined) {
    if (!Array.isArray(brokerStatus?.unresolvedAttempts)) unknown("broker", "status unavailable");
    attempting = brokerStatus.unresolvedAttempts.length;
  }
  // Only folders in broker/ are tenant stores: a real cell also keeps plain files there (credential-index.json), which
  // the shipped probe opened as stores and refused every live cell with (item 8: ENOTDIR).
  const folders = dir => (optional(dir, () => readdirSync(join(root,dir), { withFileTypes: true })) ?? []).filter(entry => entry.isDirectory()).map(entry => entry.name);
  for (const tenant of brokerStatus === undefined ? folders("broker") : []) {
    const store = join("broker",tenant,"broker");
    if (optional(store, () => statSync(join(root,store))) === null) continue;
    // Existing broker stores must have both directories; an unreadable one is not zero claims.
    const list = dir => { try { return readdirSync(join(root,dir)); } catch (error) { failed(dir, error); } };
    const settled = new Set(list(join(store,"attempts")).filter(name => name.endsWith(".json")).map(name => {
      json(join(store,"attempts",name),true); return name.slice(0,-5);
    }));
    attempting += list(join(store,"claims")).filter(name => name.endsWith(".claim") && !settled.has(name.slice(0,-6))).length;
  }
  const open = (needed,closed,key) => {
    const ended = new Set(events.filter(event => event.type === closed).map(event => event[key]));
    return [...new Set(events.filter(event => event.type === needed && !ended.has(event[key])).map(event => id(event[key])))];
  };
  return { strict:true,running,suspended,cards:open("approval_needed","approval_closed","proposalId"),help:open("help_needed","help_closed","helpId"),
    ...(alreadyEnded ? { already_ended: alreadyEnded } : {}), ...(interruptedUnended ? { interrupted_unended: interruptedUnended } : {}),
    queued:queue?.entries.length??0,attempting,checks:open("plan_check_needed","plan_check_closed","checkId").length,
    allows:open("site_allow_needed","site_allow_closed","requestId"),runsSince:0,events:events.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const kind = process.argv[2], result = runtimeProbe(process.env.TALLIS_VOLUME_ROOT || "/data",kind);
    if (kind === "idle") process.stdout.write(JSON.stringify(result)+"\n");
    else for (const [key,value] of Object.entries(result)) process.stdout.write(`${key}=${value}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof ProbeRefusal ? error.message : "runtime state is unavailable"}\n`); process.exitCode = 3;
  }
}
