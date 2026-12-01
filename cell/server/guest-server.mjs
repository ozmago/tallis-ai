// guest-job lane (decision 59): the demo cell's own server, in place of the customer's (TALLIS_CELL_ROLE=guest). It has
// no chat, no sign-in, no live screen, no Memory and no customer routes: only the guest desk (guest.mjs), behind the
// control plane, which alone holds the pool key (/run/secrets/guest_pool_key) and the caps per device and address.
//   POST /guest/jobs        { ask }  -> 202 { jobId } | 400 { error: "invalid" } | 503 { error: "busy" }
//   GET  /guest/jobs/<id>            -> 200 { state, steps, answer, links } | 404
//   GET  /health                     -> 200 { ok, busy }
// Every route but /health needs "authorization: Bearer <pool key>"; anything else is 404.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { cellCatalog, cellIsPublic, cellPublicRead, cellResearchModelId, cellWebTools, tenantModelKey } from "./agent-host.mjs";
import { openGuestDesk } from "./guest.mjs";
import { keyProxyOf, waitForToken } from "./key-proxy.mjs";

const MAX_BODY = 4096;
const JOB_PATH = /^\/guest\/jobs\/(g_[0-9a-f]{24})$/;

const digest = (value) => createHash("sha256").update(String(value)).digest();
const sameKey = (given, wanted) => Boolean(wanted) && timingSafeEqual(digest(given), digest(wanted));

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) return null;
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { return null; }
}

// poolKey(): the key the control plane sends, read at each request (a rotated file counts at once).
export function createGuestServer({ desk, poolKey }) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://guest");
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, busy: desk.busy() });
      const auth = String(req.headers.authorization ?? "");
      if (!auth.startsWith("Bearer ") || !sameKey(auth.slice(7), poolKey())) return send(res, 404, { error: "not_found" });
      if (req.method === "POST" && url.pathname === "/guest/jobs") {
        const body = await readJson(req);
        const started = desk.start(body?.ask);
        return started.ok ? send(res, 202, { jobId: started.jobId }) : send(res, started.code === "busy" ? 503 : 400, { error: started.code });
      }
      const job = JOB_PATH.exec(url.pathname);
      if (req.method === "GET" && job) {
        const view = desk.view(job[1]);
        return view ? send(res, 200, view) : send(res, 404, { error: "not_found" });
      }
      return send(res, 404, { error: "not_found" });
    } catch {
      if (!res.headersSent) send(res, 500, { error: "failed" });
      else res.destroy();
    }
  });
}

// The demo cell's start: its config (/run/tallis/config.json), its model and search keys, the cell's Chromium (only
// for pages that refuse the plain read, each in a context of its own), and the desk's folder under /data.
export async function startGuestCell(env = process.env) {
  const config = JSON.parse(readFileSync(env.TALLIS_CONFIG_PATH ?? "/run/tallis/config.json", "utf8"));
  const secretsDir = env.TALLIS_CELL_SECRETS ?? "/run/secrets";
  const [agentPackage, browserPackage] = await Promise.all([
    import("../../packages/agent/src/index.ts"),
    import("../../packages/browser/src/index.ts"),
  ]);
  const { isBlockedHostnameOrIp, resolvePinnedHostname } = await import("../../packages/agent/src/web/openclaw/ssrf.ts");
  const resolvesPublic = async (hostname) => { try { await resolvePinnedHostname(hostname); return true; } catch { return false; } };
  const web = cellWebTools(secretsDir, [], agentPackage);
  if (!web) throw new Error("a demo cell needs its search key (/run/secrets/search_credential)");
  // cell-hardening: in the cell image the model key is the key proxy's alone; this server sends its token there.
  const proxy = keyProxyOf(env);
  if (proxy) await waitForToken(proxy);
  const keyed = proxy ? { via: proxy.model, key: proxy.token } : { key: tenantModelKey(join(secretsDir, "model_credential"), env) };
  const catalog = cellCatalog(config, agentPackage);
  const modelId = cellResearchModelId(config, agentPackage, env) ?? config.modelId;
  const model = new agentPackage.OpenAICompatibleModel({ baseUrl: config.modelBaseUrl, modelId, ...keyed, dataPolicy: "zdr",
    providers: agentPackage.providerOrderFor?.(modelId) ?? [] });
  const session = await browserPackage.attach(Number(config.cdpPort ?? 9222), "127.0.0.1", {});
  const reader = browserPackage.publicReader({ browser: () => session.browser, isPublic: cellIsPublic({ isBlockedHostnameOrIp, resolvesPublic }) });
  const desk = await openGuestDesk({ dir: join(env.TALLIS_CELL_DATA ?? "/data", "guest"), model, web, catalog,
    publicRead: cellPublicRead({ reader }), log: (line) => process.stderr.write(`${line}\n`) });
  const poolKey = () => { try { return readFileSync(join(secretsDir, "guest_pool_key"), "utf8").trim(); } catch { return ""; } };
  return createGuestServer({ desk, poolKey });
}
