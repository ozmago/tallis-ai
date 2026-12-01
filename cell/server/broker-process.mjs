// The tenant's broker as its own process [cell round 4, F17]. One per cell, so one per tenant: the
// agent's held awaitDecision and the customer's answer reach the same process. It alone opens the
// broker's state (/data/broker) and serves it on a unix socket. cell-hardening (decision 2): in the image it runs as its
// own user (tallis-broker), the socket mode 660 in a 2750 folder whose group is the cell server's; Chromium and the
// other users cannot reach it, and the cell server cannot open the broker's records. Supervisord starts
// it before the cell server, whose agent loop and customer routes then use the two socket clients.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { BROKER_SOCKET, DEFAULT_ALLOWED_ORIGINS, cellCatalog, secretRef } from "./agent-host.mjs";
import { registrableDomain } from "../../packages/browser/src/site-target.ts";
import { PROFILED_DOMAINS } from "../../packages/browser/src/site.ts";

// Sites with their own profile (and the cell's allowed origins' domains): never a site target.
export function siteProfilesOf(origins) {
  return [...new Set([...PROFILED_DOMAINS, ...origins.flatMap((origin) => { try { const d = registrableDomain(new URL(origin).hostname); return d ? [d] : []; } catch { return []; } })])];
}

// secret-rotation review SR-03: the broker still refuses a secret whose generation from the host is not above its
// own for a new value, but says which secret, both generations and what the operator can do. Names and numbers
// only: never a value or a hash.
export function generationRefusal(error, refs, recordsPath) {
  if (!/a credential generation cannot go back|a new secret needs a new generation/.test(error?.message ?? "")) return error;
  let records = {};
  try { records = JSON.parse(readFileSync(recordsPath, "utf8")); } catch { return error; }
  const lines = [];
  for (const ref of refs) {
    const record = records[ref.name];
    if (!record || !Number.isSafeInteger(record.generation)) continue;
    let same = false;
    try { same = createHash("sha256").update(readFileSync(ref.path, "utf8").trim()).digest("hex") === record.sha256; } catch { same = false; }
    const file = `secrets/${ref.name}.generation`;
    if (ref.generation < record.generation) {
      lines.push(same
        ? `${ref.name}: the host gave generation ${ref.generation}, this cell's broker holds ${record.generation} for the same value; set ${file} on the host to ${record.generation}`
        : `${ref.name}: the host gave generation ${ref.generation} for a new value, this cell's broker holds ${record.generation}; only if the change is deliberate, set ${file} on the host to ${record.generation + 1}`);
    } else if (ref.generation === record.generation && !same) {
      lines.push(`${ref.name}: the value changed with no new generation from the host (generation ${record.generation}): not a deliberate rotation; start the cell with cell/run-local.sh, which gives a changed secret a new generation`);
    }
  }
  return lines.length ? new Error(`${error.message}: ${lines.join("; ")}`) : error;
}

export async function startCellBroker({
  config,
  tenantId,
  stateRoot = "/data",
  secretsDir = "/run/secrets",
  socketPath = BROKER_SOCKET,
  // cell-hardening: in the image the broker is its own user and the cell server reaches its socket by group.
  group = false,
}) {
  const [brokerPackage, agentPackage, { defaultPolicy }] = await Promise.all([
    import("../../packages/broker/src/index.ts"),
    import("../../packages/agent/src/index.ts"),
    import("../../packages/browser/src/fake-broker.ts"),
  ]);
  const { BrokerHost, JevRiskCheck, startBrokerServer } = brokerPackage;
  const catalog = cellCatalog(config, agentPackage);
  // secret-rotation: each at the generation the host gave it (config.secretGenerations; absent: 1).
  const generations = config.secretGenerations;
  const agentRef = secretRef("broker_agent_credential", tenantId, secretsDir, generations);
  const customerRef = secretRef("customer_session_key", tenantId, secretsDir, generations);
  const riskRef = secretRef("risk_credential", tenantId, secretsDir, generations);
  const risk = config.testFixture === true ? null : new JevRiskCheck({ credential: riskRef });
  const host = BrokerHost.open({
    stateDir: join(stateRoot, "broker"),
    modelAutonomy: (modelId) => catalog.autonomy(modelId),
    riskFor: (id) => (id === tenantId ? risk : null),
    // Only the broker's own validated price receipts may feed authority. Never Outcome.evidence,
    // config/page fields, or an agent-provided price. An empty store cannot invent a first quote.
    requireLivePurchaseRead: true,
    livePurchaseRead: (id, action) => id === tenantId ? host.purchaseEvidence(id, action) : null,
    // any-site lane: loopback site targets only in a fixture cell; the cell's own sites keep their own kinds.
    fixtureSites: config.testFixture === true,
    siteProfiles: siteProfilesOf(config.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS),
    // site-guard lane: a site stop lasts until midnight in the customer's time zone (config.json "timeZone", an IANA
    // name such as "Europe/Madrid"); absent or unknown, 24 hours.
    ...(typeof config.timeZone === "string" ? { siteStopTimeZone: config.timeZone } : {}),
  });
  try {
    host.provisionTenant(tenantId, [agentRef, customerRef, riskRef]);
  } catch (error) {
    throw generationRefusal(error, [agentRef, customerRef, riskRef], join(stateRoot, "broker", tenantId, "broker", "credentials.json"));
  }
  if ((await host.agent(agentRef).policy()).generation === 0) {
    host.setPolicy(tenantId, defaultPolicy({
      generation: 1,
      mode: "autonomous",
      preview: config.preview !== false,
      paceSeconds: Number.isSafeInteger(config.paceSeconds) ? config.paceSeconds : 120,
    }), { inheritedInvitationDefault: true });
  }
  const invitationMigration = await host.migrateInheritedInvitationDefaults(tenantId);
  process.stdout.write(`${invitationMigration.receipt}\n`);
  return startBrokerServer(host, { socketPath, group });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(readFileSync(process.env.TALLIS_CONFIG_PATH ?? "/run/tallis/config.json", "utf8"));
  const tenantId = process.env.TALLIS_TENANT_ID ?? "";
  startCellBroker({
    config,
    tenantId,
    stateRoot: process.env.TALLIS_CELL_DATA ?? "/data",
    secretsDir: process.env.TALLIS_CELL_SECRETS ?? "/run/secrets",
    socketPath: process.env.TALLIS_BROKER_SOCKET ?? BROKER_SOCKET,
    group: process.env.TALLIS_BROKER_GROUP === "1",
  }).then((server) => {
    process.stdout.write(`broker listening on ${server.socketPath}\n`);
    const stop = () => { void server.close().then(() => process.exit(0)); };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  }).catch((error) => {
    process.stderr.write(`broker: ${error.message}\n`);
    process.exit(1);
  });
}
