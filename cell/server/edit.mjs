// Runs office-edit.mjs for one stored xlsx or pptx (files-edit lane), under the reader's lock (extract.mjs runLocked:
// a memory cap, a time limit, Node's permission model, a plain environment), one edit at a time per cell. Never throws:
// it answers { bytes, counts } or { problems } (each a short line the model can act on).
import { fileURLToPath } from "node:url";
import { runLocked } from "./extract.mjs";

export const EDIT_LIMITS = Object.freeze({ timeoutMs: 30_000, maxMemoryMb: 384, maxRssMb: 640, maxUnpacked: 64 * 1024 * 1024, maxEntries: 4000, maxOut: 48 * 1024 * 1024 });
export const EDIT_TYPES = Object.freeze({
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
});
const CHILD = fileURLToPath(new URL("./office-edit.mjs", import.meta.url));
const FAILURES = { time: "editing the file took too long", memory: "editing the file needed too much memory", long: "the edited file is too big", error: "the file could not be edited" };

let running = Promise.resolve();
export function editFile(path, type, edits, options = {}) {
  const turn = running.then(() => editOnce(path, type, edits, options));
  running = turn.catch(() => {});
  return turn;
}

async function editOnce(path, type, edits, { limits = {}, script = CHILD } = {}) {
  const kind = EDIT_TYPES[type];
  if (!kind) return { problems: ["only Excel (xlsx) and PowerPoint (pptx) files can be edited"] };
  const l = { ...EDIT_LIMITS, ...limits };
  const run = await runLocked({ script, path, input: { kind, edits, maxUnpacked: l.maxUnpacked, maxEntries: l.maxEntries }, timeoutMs: l.timeoutMs, maxMemoryMb: l.maxMemoryMb, maxRssMb: l.maxRssMb, maxOut: l.maxOut });
  if (run.failure) return { problems: [FAILURES[run.failure]] };
  const a = run.answer;
  if (typeof a?.bytes === "string" && a.counts && typeof a.counts === "object") return { bytes: Buffer.from(a.bytes, "base64"), counts: a.counts };
  const problems = Array.isArray(a?.problems) ? a.problems.filter((p) => typeof p === "string").slice(0, 20).map((p) => p.slice(0, 300)) : [];
  return { problems: problems.length ? problems : ["the file could not be edited"] };
}
