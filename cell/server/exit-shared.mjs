// Decision 119: shared and own exits both allow sign-in. Exit changes preserve all browser storage.
// Keep the entrypoint and marker name compatible with existing images; old markers are ignored, never followed.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MARKER = ".exit-shared";

export function exitSharedStart(config, _volume = "/data") {
  return config?.exitShared === true ? "shared" : "own";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
    process.stdout.write(`${exitSharedStart(config)}\n`);
  } catch (error) {
    process.stderr.write(`exit-shared: ${error.message}\n`);
    process.exitCode = 1;
  }
}
