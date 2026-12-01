// Operator-only runtime switch: fence idle native work without cancelling a task or taking customer control.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { OpenClawGateway } from "../../packages/agent/src/openclaw-gateway.ts";
import { readKeyFile } from "./key-proxy.mjs";
import { OPENCLAW_GATEWAY_TOKEN_PATH, runtimeOf } from "./runtime.mjs";

export async function runtimeMaintenance(gateway, action, requestId) {
  // Identity is the operator's durable update-hold id, never the customer's lease identity.
  // Pinned coordinator: omitting drain atomically refuses busy work and restores admission/cron.
  const value = await gateway.request("gateway.suspend.prepare", { requestId, terminalPolicy: "preserve" });
  if (action === "drop" && ["busy", "conflict"].includes(value?.status)) return { held: "no" };
  if (value?.status !== "ready" || value.activeCount !== 0 || !Array.isArray(value.blockers) || value.blockers.length
    || typeof value.suspensionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.suspensionId)
    || !Number.isFinite(value.expiresAtMs) || value.expiresAtMs < Date.now() + 60_000) throw new Error("native work is not idle or its status is unavailable");
  if (action === "take") return { held: "yes", suspension_id: value.suspensionId, expires_at: value.expiresAtMs };
  const result = await gateway.request("gateway.suspend.resume", { suspensionId: value.suspensionId });
  if (result?.ok !== true || result.status !== "running") throw new Error("native maintenance release was not confirmed");
  return { held: "no" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, requestId, extra] = process.argv.slice(2);
  let gateway;
  try {
    if (!["take", "drop"].includes(action) || !/^[a-f0-9-]{36}$/.test(requestId ?? "") || extra) throw new Error("invalid maintenance command");
    const config = JSON.parse(readFileSync(process.env.TALLIS_CONFIG_PATH ?? "/run/tallis-shared/config.json", "utf8"));
    let result = { held: "no" };
    if (runtimeOf(config) === "openclaw") {
      gateway = new OpenClawGateway({ token: () => readKeyFile(OPENCLAW_GATEWAY_TOKEN_PATH) });
      result = await runtimeMaintenance(gateway, action, requestId);
    }
    for (const [key, value] of Object.entries(result)) process.stdout.write(`${key}=${value}\n`);
  } catch { process.stderr.write("native maintenance: work is not idle or its status is unavailable\n"); process.exitCode = 3; }
  finally { gateway?.close(); }
}
