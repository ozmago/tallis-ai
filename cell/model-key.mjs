// Host side, used by run-local.sh: the tenant's own model key, as the broker's key provisioner left it
// [cell round 4, F07]. Prints the key file's path (never the key) when the tenant's record is active
// and the file is a private regular file that is not empty; otherwise exits 64 with the reason.
//
//   node cell/model-key.mjs <absolute TALLIS_STATE_DIR> <tenant>
//
// Make the key first: TALLIS_STATE_DIR=... node packages/broker/src/keys-cli.ts create --tenant <id> --limit-usd N
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { ModelKeyProvisioner } from "../packages/broker/src/index.ts";

export function provisionedModelKey(stateDir, tenantId) {
  const keys = new ModelKeyProvisioner({ stateDir });
  const record = keys.record(tenantId);
  if (record?.state !== "active") {
    throw new Error(`tenant ${tenantId} has no active model key (state: ${record?.state ?? "none"}); `
      + "create one with packages/broker/src/keys-cli.ts create");
  }
  const { path } = keys.credential(tenantId);
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    throw new Error(`the tenant's model key file cannot be opened (${error.code ?? "error"})`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      throw new Error("the tenant's model key file must be a private regular file (mode 600)");
    }
    if (!readFileSync(fd, "utf8").trim()) throw new Error("the tenant's model key file is empty");
  } finally {
    closeSync(fd);
  }
  return path;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [stateDir, tenantId] = process.argv.slice(2);
    if (!stateDir || !tenantId) throw new Error("usage: model-key.mjs <state dir> <tenant>");
    process.stdout.write(`${provisionedModelKey(stateDir, tenantId)}\n`);
  } catch (error) {
    process.stderr.write(`model key: ${error.message}\n`);
    process.exit(64);
  }
}
