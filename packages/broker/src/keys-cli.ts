// One OpenRouter model key per tenant, from the command line:
//   node packages/broker/src/keys-cli.ts <create|usage|disable|delete|list> --tenant <id> [--limit-usd N]
// Needs TALLIS_STATE_DIR. Reads the provisioning key from ~/.config/openrouter/provisioning-key
// (or TALLIS_OPENROUTER_PROVISIONING_KEY_FILE); TALLIS_OPENROUTER_API_URL points tests at a fake.
// Prints one JSON line. Never prints a key: the tenant's key goes only to its secret file.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ModelKeyProvisioner, redact } from "./keys.ts";

const USAGE = "usage: keys-cli.ts <create|usage|disable|delete|list> --tenant <id> [--limit-usd N]";

async function main(): Promise<unknown> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { tenant: { type: "string" }, "limit-usd": { type: "string" } },
  });
  const [command, ...rest] = positionals;
  const tenant = values.tenant;
  if (rest.length || !command || !["create", "usage", "disable", "delete", "list"].includes(command)) throw new UsageError(USAGE);
  if (command !== "list" && !tenant) throw new UsageError(`${command} needs --tenant`);
  if (!process.env.TALLIS_STATE_DIR) throw new UsageError("TALLIS_STATE_DIR is not set");
  const keys = new ModelKeyProvisioner({
    stateDir: resolve(process.env.TALLIS_STATE_DIR),
    apiUrl: process.env.TALLIS_OPENROUTER_API_URL || undefined,
    provisioningKeyPath: process.env.TALLIS_OPENROUTER_PROVISIONING_KEY_FILE || undefined,
  });
  switch (command) {
    case "create": {
      const limit = Number(values["limit-usd"]);
      if (values["limit-usd"] === undefined || !Number.isFinite(limit)) throw new UsageError("create needs --limit-usd N");
      const ref = await keys.create(tenant!, limit);
      const record = keys.record(tenant!)!;
      return { created: record.name, tenant: tenant, generation: ref.generation, limitUsd: record.limitUsd, limitReset: record.limitReset, secretFile: ref.path };
    }
    case "usage": return await keys.usage(tenant!);
    case "disable": await keys.disable(tenant!); return { disabled: true, tenant };
    case "delete": await keys.delete(tenant!); return { deleted: true, tenant };
    default: return await keys.list(tenant);
  }
}

class UsageError extends Error {}

main().then(
  (out) => { process.stdout.write(`${JSON.stringify(out)}\n`); },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : "failed";
    process.stderr.write(`keys-cli: ${redact(message)}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  },
);
