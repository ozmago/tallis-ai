// The broker as its own process: plain HTTP on a unix socket [F17]. Two route families, two
// credentials, no shared method:
//   POST /agent/<method>      Authorization: Bearer <broker_agent_credential>   AgentBroker only
//   POST /customer/<method>   Authorization: Bearer <customer_session_key>      CustomerBrokerAdmin only
// Body {"args": [...]}; answer {"value": ...} or {"error": "..."}. The tenant is the one whose
// provisioned credential matches the bearer secret. Nothing in the path, body or headers names it.
// awaitDecision is one held-open request that the broker's own event answers (Jev 1.0, no polling).
import { connect } from "node:net";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import type { BrokerHost } from "./broker.ts";
import { ensureDirectory } from "./durable.ts";
import { LockTimeoutError } from "./lock.ts";
import { BrokerInputError } from "./util.ts";

// Method name -> most arguments it takes. "hello" answers the tenant id the credential belongs to.
const AGENT_METHODS: Record<string, number> = {
  checkAuthority: 2, authorityReceipt: 1,
  hello: 0, job: 1, policy: 0, propose: 1, awaitDecision: 1, claim: 2, record: 2, stop: 1, status: 0, receipts: 0,
  siteStop: 2, siteStops: 0,             // site-guard lane: latch a site, read the stops (never clear one)
  settleByRecheck: 2,                    // lane recheck: the cell's read-only look again settles an unknown (assertRecheck)
  proposePlan: 1, continuePlan: 1, awaitPlan: 1, plan: 1, // one-tap-job: propose a plan and wait for it (never answer one)
};
const CUSTOMER_METHODS: Record<string, number> = {
  migrateInheritedPreview: 0,
  migrateInheritedInvitationDefaults: 0,
  releaseAuthorityHold: 4,
  answerAuthority: 3,
  hello: 0, registerJob: 1, confirmTarget: 3, answer: 3, resolveAttempt: 3, clearStop: 0, setPreview: 1, receipts: 0,
  addSiteTarget: 3,                      // history lane: the customer's Allow tap adds a site target to a running job
  clearSiteStop: 1, siteStops: 0,        // site-guard lane: the customer's "Try again now", and the stops
  answerPlan: 4,                         // one-tap-job: the customer's one tap on a plan card
};
const MAX_BODY = 1024 * 1024;

// The socket is always mode 600, inside a folder that is mode 700 and ours [r2 review f7]. The
// credential still decides what a caller may do; the modes keep other users from calling at all.
// cell-hardening (dec2): in the cell image the broker runs as its own user and the cell server, another user, calls it.
// With `group`, the folder is the broker's, made by the entrypoint with the cell's group and the set-group-id bit (2750),
// and the socket is mode 660 in that group: the cell's user may call, nobody else (no write to the folder for the group,
// nothing for others). The credential still decides what a caller may do.
export interface BrokerServerOptions {
  socketPath: string;
  group?: boolean;
}
export interface BrokerServer {
  socketPath: string;
  close(): Promise<void>;
}

export async function startBrokerServer(host: BrokerHost, options: BrokerServerOptions): Promise<BrokerServer> {
  const { socketPath, group = false } = options;
  const folder = group ? groupFolder(dirname(socketPath)) : (privateFolder(dirname(socketPath)), null);
  const mode = group ? 0o660 : 0o600;
  await clearStaleSocket(socketPath);
  const server = createServer((req, res) => { void handle(host, req, res); });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => { server.off("error", reject); resolve(); });
  });
  try {
    chmodSync(socketPath, mode);
    const stat = lstatSync(socketPath);
    if (!stat.isSocket() || (stat.mode & 0o777) !== mode) throw new Error(`${socketPath} is not a private socket`);
    if (folder && stat.gid !== folder.gid) throw new Error(`${socketPath} is not in its folder's group`);
  } catch (error) {
    await close(server);
    try { unlinkSync(socketPath); } catch { /* removed by close */ }
    throw error;
  }
  return { socketPath, close: () => close(server) };
}

function close(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

// Made 700 if missing; refused if it is a link, not a folder, not ours, or open to group or others.
function privateFolder(dir: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) { ensureDirectory(dir, 0o700); return; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`the socket's folder ${dir} must be a directory`);
  if ((stat.mode & 0o077) !== 0) throw new Error(`the socket's folder ${dir} must be private (mode 700)`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new Error(`the socket's folder ${dir} must be this user's`);
}

// The shared folder: it must be there (only the entrypoint, as root, can give it the cell's group), be ours, carry the
// set-group-id bit so the socket takes its group, and be closed to others and to group writes.
function groupFolder(dir: string): { gid: number } {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`the socket's folder ${dir} must be a directory`);
  if ((stat.mode & 0o027) !== 0 || (stat.mode & 0o2000) === 0) throw new Error(`the socket's folder ${dir} must be mode 2750`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new Error(`the socket's folder ${dir} must be this user's`);
  return { gid: stat.gid };
}

async function handle(host: BrokerHost, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, body: unknown) => {
    if (res.headersSent) return;
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
    res.end(text);
  };
  try {
    const route = /^\/(agent|customer)\/([A-Za-z]+)$/.exec(req.url ?? "");
    if (req.method !== "POST" || !route) return send(404, { error: "no such route" });
    const [, surface, method] = route as unknown as [string, "agent" | "customer", string];
    const table = surface === "agent" ? AGENT_METHODS : CUSTOMER_METHODS;
    if (!Object.hasOwn(table, method)) return send(404, { error: "no such route" });
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const capability = auth === undefined ? null : surface === "agent" ? host.agentFromSecret(auth) : host.customerFromSecret(auth);
    if (!capability) { req.resume(); return send(401, { error: "credential is not valid" }); }
    const body = await readJson(req);
    const args = (body as { args?: unknown } | null)?.args ?? [];
    if (!Array.isArray(args) || args.length > table[method]!) return send(400, { error: "arguments are not valid" });
    const value = method === "hello"
      ? { tenantId: capability.tenantId }
      : await (capability as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]!(...args);
    send(200, { value: value ?? null });
  } catch (error) {
    if (error instanceof BrokerInputError) return send(400, { error: error.message });
    if (error instanceof LockTimeoutError) return send(503, { error: error.message });
    send(500, { error: "internal error" });
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new BrokerInputError("the request is too large");
    chunks.push(chunk as Buffer);
  }
  if (!size) return null;
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new BrokerInputError("the request is not JSON"); }
}

// A socket file left by a dead server is removed; a live one, or anything that is not a socket, is refused.
async function clearStaleSocket(path: string): Promise<void> {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isSocket()) throw new Error(`${path} exists and is not a socket`);
  const live = await new Promise<boolean>((resolve) => {
    const probe = connect(path);
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", () => resolve(false));
  });
  if (live) throw new Error(`another broker is serving ${path}`);
  unlinkSync(path);
}
