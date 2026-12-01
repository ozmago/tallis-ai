// config.json signIn (sign-in slice 1 and 2): the control plane whose sessions POST /login/handoff takes. Not a secret:
// an origin and public verify keys. run-local.sh --sign-in <file> checks and keeps it for every later start.
//
//   node sign-in-config.mjs check <file> [operator-verify-key]   prints the checked JSON, or refuses (exit 64)
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { keyIdOf, parseVerifyKey, signInKeyMap } from "./auth.mjs";

// The sign-in control plane's origin: https, or http on loopback for tests.
export function checkControlPlaneOrigin(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("signIn.controlPlaneOrigin is not a URL"); }
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  if (!(parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback))) throw new Error("signIn.controlPlaneOrigin must be https");
  if (parsed.origin !== value) throw new Error("signIn.controlPlaneOrigin must be an origin (no path, no trailing slash)");
  return parsed.origin;
}

// Exactly { controlPlaneOrigin, verifyKeys }, checked; never a key the operator also signs with (review AUTH-001).
export function checkSignInConfig(value, operatorVerifyKey = null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("the sign-in config is not a JSON object");
  const extra = Object.keys(value).filter((key) => key !== "controlPlaneOrigin" && key !== "verifyKeys");
  if (extra.length) throw new Error(`the sign-in config has unknown fields: ${extra.join(", ")}`);
  const keys = signInKeyMap(value.verifyKeys);
  const operator = operatorVerifyKey ? parseVerifyKey(operatorVerifyKey) : null;
  if (operator && keys.has(keyIdOf(operator))) throw new Error("a sign-in key is the operator's own verify key: keep the two roles apart");
  return { controlPlaneOrigin: checkControlPlaneOrigin(value.controlPlaneOrigin), verifyKeys: [...value.verifyKeys] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, file, operatorVerifyKey] = process.argv.slice(2);
    if (command !== "check" || !file) throw new Error("usage: sign-in-config.mjs check <file> [operator-verify-key]");
    let parsed;
    try { parsed = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error("the sign-in config is not readable JSON"); }
    process.stdout.write(`${JSON.stringify(checkSignInConfig(parsed, operatorVerifyKey || null))}\n`);
  } catch (error) {
    process.stderr.write(`sign-in config: ${error.message}\n`);
    process.exit(64);
  }
}
