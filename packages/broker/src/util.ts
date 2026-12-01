import { createHash } from "node:crypto";
import type { Sha256 } from "@tallis/contracts";

// Tenant ids name a folder (TALLIS_STATE_DIR/<tenant>/broker), so they keep a strict grammar and
// anything else is refused, never escaped. Jev (0.28, the lane's own call): the plain id over a hash,
// because the lane names this path and one cell holds one tenant.
export const TENANT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
// Record ids become file names. Broker-minted or customer-given, they keep a bounded grammar.
export const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export class BrokerInputError extends Error {
  override name = "BrokerInputError";
}

export function assertTenantId(value: unknown): string {
  if (typeof value !== "string" || !TENANT_ID.test(value)) throw new BrokerInputError("tenant id is not valid");
  return value;
}

export function assertRecordId(value: unknown, what = "record id"): string {
  if (typeof value !== "string" || !RECORD_ID.test(value)) throw new BrokerInputError(`${what} is not valid`);
  return value;
}

export function sha256(value: string): Sha256 {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

// Key-sorted JSON, so a hash or a comparison does not depend on property order.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function sameValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

export const iso = (ms: number): string => new Date(ms).toISOString();
export const DAY_MS = 24 * 60 * 60 * 1000;
