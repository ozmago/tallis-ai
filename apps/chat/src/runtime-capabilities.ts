import type {ChatRow} from "./types.ts";

// One authenticated runtime boundary. Each backend can enable its control here when it actually ships.
// Unknown bootstrap stays minimal; legacy cells that omit runtime are parsed as Tallis by the bridge.
export function runtimeCapabilities(runtime: "tallis" | "openclaw" | null, enabled: Record<string, unknown> = {}) {
  const tallis = runtime === "tallis";
  const on = (key: string) => tallis || (runtime === "openclaw" && enabled[key] === true);
  return {legacyTools:on("legacyTools"),legacyCards:on("legacyCards"),attachments:on("attachments"),
    voiceInput:on("voiceInput"),teaching:on("teaching"),separateProfiles:on("separateProfiles"),
    exportData:on("exportData"),deleteData:on("deleteData"),
    // Push notices fire on Tallis run ends and cards, and on a native turn's end (native-done-ping); a native cell turns it
    // on only when it can push (sign-in set up).
    notifications:on("notifications")};
}
// The rows a native screen keeps: the conversation, native work and the queue. Saved history is never changed.
export function nativeRows(rows: ChatRow[]): ChatRow[] {
  return rows.filter(row => row.kind === "customer" || row.kind === "agent" || row.kind === "queued"
    || (row.kind === "work" && row.runId.startsWith("oc_"))
    // b31: a native task's sign-in hold that gave the browser to another task: its one line.
    || (row.kind === "hold_yielded" && row.runId.startsWith("oc_")));
}
export function runtimeRows(rows: ChatRow[], capabilities: ReturnType<typeof runtimeCapabilities>): ChatRow[] {
  if (capabilities.legacyCards) return rows;
  return nativeRows(rows).map(row => row.kind === "customer" && !capabilities.attachments ? {...row,files:[]} : row);
}
