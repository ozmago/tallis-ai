// mcp-client lane (decision 62): a call to a tool on an app the customer connected (MCP). The kind mcp.tool always asks:
// one card with the exact call, the at-most-once claim, the result as the receipt. The broker never sees the arguments,
// only their hash (ConnectorRef.argsSha256), and it builds the browser-only fields of the action itself, so a caller can
// never bind an mcp.tool to a page, a person or another call.
import type { ConnectorRef, OutwardActionInput, OutwardBudget, Revalidation, TargetProof } from "@tallis/contracts";
import { BrokerInputError, canonicalJson, sha256 } from "./util.ts";

// The hash an mcp.tool binds: the exact arguments as canonical JSON (sorted keys), the same on every side.
export const connectorArgsSha256 = (args: Record<string, unknown>): string => sha256(canonicalJson(args));

// The cell's id for a connected app (from the curated list, or "custom-<hex>" for one added by address).
export const CONNECTOR_SERVER_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
// MCP tool names (spec 2025-11-25: 1 to 128 of A-Z a-z 0-9 _ - .).
export const CONNECTOR_TOOL = /^[A-Za-z0-9_.-]{1,128}$/;
const HEX64 = /^[a-f0-9]{64}$/;

// A stored policy from before mcp.tool has no budget for it: this one (like web.upload's fallback).
export const MCP_FALLBACK_BUDGET: OutwardBudget = Object.freeze({ perRun: 5, perDay: 30, perWeek: 150, perTarget: 0 });
// At most this many changes a day in one connected app, whatever the policy says.
export const MCP_PER_SERVER_PER_DAY = 30;

export const connectorTarget = (c: Pick<ConnectorRef, "serverId" | "tool">): string => `mcp://${c.serverId}/${c.tool}`;
export const connectorServerOf = (target: string): string | null => /^mcp:\/\/([a-z0-9][a-z0-9-]{0,47})\//.exec(target)?.[1] ?? null;

export function cleanConnector(value: unknown): ConnectorRef {
  const c = value as Partial<ConnectorRef> | null;
  if (!c || typeof c !== "object" || !CONNECTOR_SERVER_ID.test(String(c.serverId)) || !CONNECTOR_TOOL.test(String(c.tool)) || !HEX64.test(String(c.argsSha256))) {
    throw new BrokerInputError("the app call is not valid");
  }
  return { serverId: c.serverId!, tool: c.tool!, argsSha256: c.argsSha256! };
}

// The proof an mcp.tool carries: no page and no person, only the job and the call. targetIndex -1 names no job target.
function connectorProof(jobId: string, c: ConnectorRef): TargetProof {
  const target = connectorTarget(c);
  return {
    jobId, targetIndex: -1, intent: { kind: "site", origin: target },
    observed: { canonicalUrl: target, name: c.tool, snapshotId: `mcp-${c.argsSha256.slice(0, 16)}`, safetySha256: c.argsSha256 },
    match: "none", matchedFacts: [],
  };
}

// What the agent side sends to propose an mcp.tool (the broker rebuilds the same fields from the connector).
export function connectorAction(o: { jobId: string; runId: string; connector: ConnectorRef; reason: string; modelId: string }): OutwardActionInput {
  const c = cleanConnector(o.connector);
  const proof = connectorProof(o.jobId, c);
  return {
    kind: "mcp.tool", jobId: o.jobId, runId: o.runId, targetProof: proof, ref: c.tool, elementFingerprint: c.argsSha256,
    snapshotId: proof.observed.snapshotId, generation: 0, canonicalUrl: connectorTarget(c), reason: o.reason, modelId: o.modelId, connector: c,
  };
}

// What the agent side sends at the claim: the call it is about to make.
export function connectorRevalidation(jobId: string, connector: ConnectorRef): Revalidation {
  const c = cleanConnector(connector);
  const proof = connectorProof(jobId, c);
  return { snapshotId: proof.observed.snapshotId, generation: 0, canonicalUrl: connectorTarget(c), elementFingerprint: c.argsSha256, targetProof: proof, connector: c };
}

// The broker's own copy of an mcp.tool action: only the job, run, call, reason and model are taken from the caller.
export function cleanConnectorAction(action: OutwardActionInput): OutwardActionInput {
  for (const key of ["jobId", "runId", "reason", "modelId"] as const) {
    if (typeof action[key] !== "string" || !action[key]) throw new BrokerInputError(`action ${key} is missing`);
  }
  if (action.text !== undefined || action.textSha256 !== undefined || action.web !== undefined || action.upload !== undefined) {
    throw new BrokerInputError("mcp.tool names one app call and nothing else");
  }
  return connectorAction({ jobId: action.jobId, runId: action.runId, connector: cleanConnector(action.connector), reason: action.reason, modelId: action.modelId });
}
