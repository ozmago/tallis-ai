// One OpenRouter model key per tenant, with a monthly spend limit [F07, F09]. Uses OpenRouter's own
// key management API (POST/GET/PATCH/DELETE /api/v1/keys; see README for the docs this follows).
//
// The provisioning (management) key is read from its file at each call and is never printed, logged,
// stored with a tenant or given to a cell. A tenant's key is written once, to its secret file, and
// nowhere else. Jev (0.93): that file lives in a per-tenant secrets folder the host mounts from, not
// in the broker folder that is backed up with the tenant volume.
//
//   TALLIS_STATE_DIR/<tenant>/secrets/model-key.json    the record: OpenRouter's key id (hash), limit
//   TALLIS_STATE_DIR/<tenant>/secrets/model_credential  the key itself (mode 600), mounted by the host
//   TALLIS_STATE_DIR/.locks/keys-<tenant>.lock          one change at a time per tenant (flock) [r2 f4]
//
// A failed create leaves nothing behind (Jev 0.94, r2 review f5). Every create has its own name,
// tallis-<tenant>-g<generation>-<random>, written in a "creating" record before the POST. On any
// failure the record becomes "cleanup_pending" on disk, and the key with that exact name is deleted
// until a list made after a grace period (a late create can still land before it) shows none. Only
// then is the failure reported. If that does not happen in time, the record stays cleanup_pending and
// every later create or delete for the tenant goes on with it first. OpenRouter cannot change a
// key's expiry after it is made, so there is no expiring provisional key (Jev 0.67): a key whose
// create answer was lost has a plaintext nobody holds.
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Iso, SecretRef } from "@tallis/contracts";
import { durableWrite, ensureDirectory, readJson, readPrivate, removeDurable } from "./durable.ts";
import { TenantLock } from "./lock.ts";
import { assertTenantId, BrokerInputError, iso } from "./util.ts";

export const OPENROUTER_API_URL = "https://openrouter.ai/api/v1";
export const PROVISIONING_KEY_PATH = join(homedir(), ".config", "openrouter", "provisioning-key");
// A guard against typos, not a pricing decision.
export const MAX_MONTHLY_LIMIT_USD = 1000;

export interface ModelKeyProvisionerOptions {
  stateDir: string;                // TALLIS_STATE_DIR (absolute)
  apiUrl?: string;                 // default OPENROUTER_API_URL; plain http only on loopback (tests)
  provisioningKeyPath?: string;    // default ~/.config/openrouter/provisioning-key (mode 600)
  timeoutMs?: number;              // per HTTP call; default 15 s
  cleanupGraceMs?: number;         // a create sent this long ago can no longer land; default 60 s
  cleanupTryMs?: number;           // one call keeps cleaning up this long; default 120 s
  retryMs?: number;                // between cleanup rounds; default 2 s
}

export interface ModelKeyRecord {
  tenantId: string;
  name: string;                    // tallis-<tenant>-g<generation>-<random>: one per create
  generation: number;
  state: "creating" | "cleanup_pending" | "active" | "disabled" | "deleted";
  hash?: string;                   // OpenRouter's id for the key; not the key
  limitUsd: number;
  limitReset: "monthly" | null;    // null: the limit never resets (a 7-day trial's key, signup-trial lane)
  at: Iso;                         // for creating and cleanup_pending: when the create began
}

export interface ModelKeyStatus {
  tenantId: string;
  name: string;
  generation: number;
  hashPrefix: string;
  disabled: boolean;
  limitUsd: number | null;         // null: OpenRouter reports no limit
  limitRemainingUsd: number | null;
  limitReset: string | null;
  usageUsd: number;
  usageMonthlyUsd: number;
  tracked: boolean;                // the tenant's record points at this key
}

// One key of the account, for the spend view (keys-and-spend lane): every key, Tallis's own and those made by hand
// (Jev's, the tests', a tester's own). Its label (OpenRouter's masked preview of the key) never leaves this file:
// `matches` compares a key value with the hash or the label and answers yes or no. Money in USD.
export interface AccountKey {
  hash: string;                    // OpenRouter's id for the key; not the key
  hashPrefix: string;
  name: string;
  disabled: boolean;
  limitUsd: number | null;
  limitRemainingUsd: number | null;
  usageDailyUsd: number;
  usageMonthlyUsd: number;
  matches(value: string): boolean;
}
export interface AccountCredits { totalUsd: number; usedUsd: number; remainingUsd: number }

// Errors carry the operation and OpenRouter's status, never a key.
export class ProvisionerError extends Error {
  override name = "ProvisionerError";
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

interface RemoteKey { hash: string; name: string; label: string; disabled: boolean; limit: number | null; limit_remaining: number | null; limit_reset: string | null; usage: number; usage_daily: number; usage_monthly: number }

const KEY_NAME = /^tallis-([a-z0-9][a-z0-9-]{0,62})-g([1-9][0-9]{0,8})-([0-9a-f]{8})$/;
const HASH = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_PAGES = 50;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseKeyName(name: string): { tenantId: string; generation: number } | null {
  const match = KEY_NAME.exec(name);
  return match ? { tenantId: match[1]!, generation: Number(match[2]) } : null;
}

export class ModelKeyProvisioner {
  readonly stateDir: string;
  private readonly apiUrl: string;
  private readonly provisioningKeyPath: string;
  private readonly timeoutMs: number;
  private readonly graceMs: number;
  private readonly tryMs: number;
  private readonly retryMs: number;

  constructor(options: ModelKeyProvisionerOptions) {
    if (!isAbsolute(options.stateDir)) throw new Error("TALLIS_STATE_DIR must be absolute");
    this.stateDir = options.stateDir;
    this.apiUrl = checkApiUrl(options.apiUrl ?? OPENROUTER_API_URL);
    this.provisioningKeyPath = options.provisioningKeyPath ?? PROVISIONING_KEY_PATH;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.graceMs = options.cleanupGraceMs ?? 60_000;
    this.tryMs = options.cleanupTryMs ?? 120_000;
    this.retryMs = options.retryMs ?? 2_000;
  }

  // ---- files -------------------------------------------------------------------------------------
  // Reads never create folders; only writes do.
  private dir(tenantId: string): string { return join(this.stateDir, assertTenantId(tenantId), "secrets"); }
  private ensureDir(tenantId: string): void {
    ensureDirectory(this.stateDir);
    ensureDirectory(join(this.stateDir, assertTenantId(tenantId)));
    ensureDirectory(this.dir(tenantId));
  }
  private secretPath(tenantId: string): string { return join(this.dir(tenantId), "model_credential"); }
  private recordPath(tenantId: string): string { return join(this.dir(tenantId), "model-key.json"); }

  // The key name's tenant and generation must be the record's own [r2 review f6].
  record(tenantId: string): ModelKeyRecord | null {
    const record = readJson<ModelKeyRecord>(this.recordPath(tenantId));
    const named = record ? parseKeyName(record.name) : null;
    if (record && (record.tenantId !== tenantId || named?.tenantId !== tenantId || named.generation !== record.generation)) {
      throw new Error("model key record is not this tenant's");
    }
    return record;
  }
  private writeRecord(record: ModelKeyRecord): void {
    this.ensureDir(record.tenantId);
    durableWrite(this.recordPath(record.tenantId), `${JSON.stringify(record, null, 2)}\n`);
  }

  // What the host mounts at /run/secrets/model_credential. Null when the tenant has no live key.
  credential(tenantId: string): SecretRef | null {
    const record = this.record(tenantId);
    if (!record || (record.state !== "active" && record.state !== "disabled")) return null;
    return { name: "model_credential", path: this.secretPath(tenantId), tenantId, generation: record.generation };
  }

  // One create, disable or delete at a time per tenant, across processes [r2 review f4].
  private locked<T>(tenantId: string, operation: () => Promise<T>): Promise<T> {
    const locks = ensureDirectory(join(ensureDirectory(this.stateDir), ".locks"));
    const waitMs = this.tryMs + this.graceMs + 4 * this.timeoutMs;
    return new TenantLock(locks, { name: `keys-${assertTenantId(tenantId)}.lock`, waitMs }).run(operation);
  }

  // ---- operations --------------------------------------------------------------------------------
  async create(tenantId: string, limitUsd: number, limitReset: "monthly" | null = "monthly"): Promise<SecretRef> {
    assertTenantId(tenantId);
    if (typeof limitUsd !== "number" || !Number.isFinite(limitUsd) || limitUsd <= 0 || limitUsd > MAX_MONTHLY_LIMIT_USD) {
      throw new BrokerInputError(`the monthly limit must be more than 0 and at most ${MAX_MONTHLY_LIMIT_USD} USD`);
    }
    return this.locked(tenantId, async () => {
      await this.finishPending(tenantId);
      const previous = this.record(tenantId);
      if (previous && previous.state !== "deleted") throw new BrokerInputError("this tenant already has a model key; delete it first");
      const generation = (previous?.generation ?? 0) + 1;
      const intent: ModelKeyRecord = {
        tenantId, name: `tallis-${tenantId}-g${generation}-${randomBytes(4).toString("hex")}`, generation, state: "creating",
        limitUsd, limitReset, at: iso(Date.now()),
      };
      this.writeRecord(intent);
      try {
        const body = await this.call("POST", "/keys", { name: intent.name, limit: limitUsd, limit_reset: limitReset, include_byok_in_limit: true }) as { key?: unknown; data?: unknown };
        const data = remoteKey(body?.data);
        // A key without the cap it was asked for is not kept.
        if (typeof body?.key !== "string" || !body.key.trim() || data.name !== intent.name || data.limit !== limitUsd || data.limit_reset !== limitReset) {
          throw new ProvisionerError("OpenRouter's create answer does not show this key with its limit");
        }
        durableWrite(this.secretPath(tenantId), body.key.trim());
        this.writeRecord({ ...intent, state: "active", hash: data.hash, at: iso(Date.now()) });
        return this.credential(tenantId)!;
      } catch (error) {
        await this.cleanUp({ ...intent, state: "cleanup_pending" }, error);
        throw error;
      }
    });
  }

  async usage(tenantId: string): Promise<ModelKeyStatus> {
    const record = this.live(tenantId);
    return status(await this.owned(record), record.tenantId, true);
  }

  async disable(tenantId: string): Promise<void> {
    await this.locked(tenantId, async () => {
      const record = this.live(tenantId);
      await this.owned(record);
      const body = await this.call("PATCH", `/keys/${record.hash}`, { disabled: true }) as { data?: unknown };
      if (remoteKey(body?.data).disabled !== true) throw new ProvisionerError("OpenRouter did not confirm the key is disabled");
      this.writeRecord({ ...record, state: "disabled", at: iso(Date.now()) });
    });
  }

  // A new monthly limit on the tenant's own key (provision-shared lane: the cap follows the plan), or one that never
  // resets (a trial's, signup-trial lane). Kept only when OpenRouter's answer shows it.
  async setLimit(tenantId: string, limitUsd: number, limitReset: "monthly" | null = "monthly"): Promise<void> {
    if (typeof limitUsd !== "number" || !Number.isFinite(limitUsd) || limitUsd <= 0 || limitUsd > MAX_MONTHLY_LIMIT_USD) {
      throw new BrokerInputError(`the monthly limit must be more than 0 and at most ${MAX_MONTHLY_LIMIT_USD} USD`);
    }
    await this.locked(tenantId, async () => {
      const record = this.live(tenantId);
      await this.owned(record);
      const body = await this.call("PATCH", `/keys/${record.hash}`, { limit: limitUsd, limit_reset: limitReset }) as { data?: unknown };
      const key = remoteKey(body?.data);
      if (key.limit !== limitUsd || key.limit_reset !== limitReset) throw new ProvisionerError("OpenRouter did not confirm the new limit");
      this.writeRecord({ ...record, limitUsd, limitReset, at: iso(Date.now()) });
    });
  }

  // The key goes first at OpenRouter, then its file. A key already gone at OpenRouter counts as deleted.
  async delete(tenantId: string): Promise<void> {
    await this.locked(tenantId, async () => {
      if (await this.finishPending(tenantId)) return;
      const record = this.live(tenantId);
      let present = true;
      try { await this.owned(record); }
      catch (error) { if ((error as ProvisionerError).status === 404) present = false; else throw error; }
      if (present) {
        try { await this.call("DELETE", `/keys/${record.hash}`); }
        catch (error) { if ((error as ProvisionerError).status !== 404) throw error; }
      }
      removeDurable(this.secretPath(tenantId));
      this.writeRecord({ ...record, state: "deleted", at: iso(Date.now()) });
    });
  }

  // Tallis keys at OpenRouter (one tenant's, or all), with whether a tenant record tracks each.
  async list(tenantId?: string): Promise<ModelKeyStatus[]> {
    if (tenantId !== undefined) assertTenantId(tenantId);
    const out: ModelKeyStatus[] = [];
    for (const key of await this.remoteKeys()) {
      const named = parseKeyName(key.name);
      if (!named || (tenantId !== undefined && named.tenantId !== tenantId)) continue;
      let tracked = false;
      try { tracked = this.record(named.tenantId)?.hash === key.hash; } catch { tracked = false; }
      out.push(status(key, named.tenantId, tracked));
    }
    return out;
  }

  // Every key of the account (keys-and-spend spend view), with its use today and this month. Read only.
  async accountKeys(): Promise<AccountKey[]> {
    return (await this.remoteKeys()).map((key) => {
      const label = key.label;
      return {
        hash: key.hash, hashPrefix: key.hash.slice(0, 12), name: key.name, disabled: key.disabled,
        limitUsd: key.limit, limitRemainingUsd: key.limit_remaining, usageDailyUsd: key.usage_daily, usageMonthlyUsd: key.usage_monthly,
        matches: (value: string) => keyMatches(key.hash, label, value),
      };
    });
  }

  // The account's credit: bought, used and left (GET /credits; the management key only).
  async credits(): Promise<AccountCredits> {
    const body = await this.call("GET", "/credits") as { data?: { total_credits?: unknown; total_usage?: unknown } };
    const total = Number(body?.data?.total_credits);
    const used = Number(body?.data?.total_usage);
    if (!Number.isFinite(total) || !Number.isFinite(used)) throw new ProvisionerError("OpenRouter's credits could not be read");
    return { totalUsd: total, usedUsd: used, remainingUsd: total - used };
  }

  // ---- internals ---------------------------------------------------------------------------------
  private live(tenantId: string): ModelKeyRecord & { hash: string } {
    const record = this.record(tenantId);
    if (!record || (record.state !== "active" && record.state !== "disabled") || !record.hash || !HASH.test(record.hash)) {
      throw new BrokerInputError("this tenant has no model key");
    }
    return record as ModelKeyRecord & { hash: string };
  }

  // The remote key must carry this tenant's own name: a record pointing at another tenant's key (or
  // any other key) is refused before anything reads or changes it.
  private async owned(record: ModelKeyRecord & { hash: string }): Promise<RemoteKey> {
    const body = await this.call("GET", `/keys/${record.hash}`) as { data?: unknown };
    const key = remoteKey(body?.data);
    if (key.name !== record.name || key.hash !== record.hash) throw new ProvisionerError("the key at OpenRouter is not this tenant's key");
    return key;
  }

  // A create that failed or was killed ("creating" or "cleanup_pending") is cleaned up before anything
  // else happens for the tenant. True if there was one.
  private async finishPending(tenantId: string): Promise<boolean> {
    const record = this.record(tenantId);
    if (record?.state !== "creating" && record?.state !== "cleanup_pending") return false;
    await this.cleanUp({ ...record, state: "cleanup_pending" });
    return true;
  }

  private async cleanUp(pending: ModelKeyRecord, cause?: unknown): Promise<void> {
    this.writeRecord(pending);
    removeDurable(this.secretPath(pending.tenantId));
    const settled = Date.parse(pending.at) + this.graceMs;
    const deadline = Date.now() + this.tryMs;
    for (;;) {
      try {
        const named = (await this.remoteKeys()).filter((key) => key.name === pending.name);
        for (const key of named) {
          try { await this.call("DELETE", `/keys/${key.hash}`); }
          catch (error) { if ((error as ProvisionerError).status !== 404) throw error; }
        }
        if (named.length === 0 && Date.now() >= settled) {
          if (pending.generation > 1) this.writeRecord({ ...pending, state: "deleted", hash: undefined, at: iso(Date.now()) });
          else removeDurable(this.recordPath(pending.tenantId));
          return;
        }
      } catch { /* tried again until the deadline */ }
      if (Date.now() >= deadline) {
        const first = cause instanceof Error ? `${cause.message}; ` : "";
        throw new ProvisionerError(`${first}the key ${pending.name} is not cleaned up yet, so run delete for this tenant later`);
      }
      await sleep(this.retryMs);
    }
  }

  private async remoteKeys(): Promise<RemoteKey[]> {
    const keys: RemoteKey[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.call("GET", `/keys?include_disabled=true&offset=${keys.length}`) as { data?: unknown };
      if (!Array.isArray(body?.data)) throw new ProvisionerError("OpenRouter's key list could not be read");
      if (body.data.length === 0) return keys;
      keys.push(...body.data.map(remoteKey));
    }
    throw new ProvisionerError("OpenRouter's key list is longer than expected");
  }

  private provisioningKey(): string {
    const key = readPrivate(this.provisioningKeyPath)?.trim();
    if (!key) throw new ProvisionerError(`the provisioning key file is missing or empty: ${this.provisioningKeyPath}`);
    return key;
  }

  private async call(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<unknown> {
    const hash = /^\/keys\/([^?]+)$/.exec(path)?.[1];
    if (hash !== undefined && !HASH.test(hash)) throw new ProvisionerError("a key id is not valid");
    const key = this.provisioningKey();
    const what = `${method} ${hash ? "/keys/{id}" : path.split("?")[0]}`;
    let response: Response;
    try {
      response = await fetch(`${this.apiUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = (error as Error)?.name === "TimeoutError" ? "timed out" : "could not reach OpenRouter";
      throw new ProvisionerError(`${what} ${reason}`);
    }
    const text = await response.text().catch(() => "");
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    if (!response.ok) {
      const detail = (parsed as { error?: { message?: unknown } } | null)?.error?.message;
      const said = typeof detail === "string" && detail ? `: ${redact(detail, key).slice(0, 200)}` : "";
      throw new ProvisionerError(`${what} answered ${response.status}${said}`, response.status);
    }
    if (parsed === null && method !== "DELETE") throw new ProvisionerError(`${what} answered with a body that is not JSON`);
    return parsed;
  }
}

// Whether a key value is this key: the hash, when it is the key's SHA-256, or the label, which shows the key's start and
// end ("sk-or-v1-abc...xyz"). A label too short to tell keys apart (under 12 characters before the dots) matches
// nothing. Compared here only; neither the value nor the label is returned.
export function keyMatches(hash: string, label: string, value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  if (/^[0-9a-f]{64}$/.test(hash) && createHash("sha256").update(v).digest("hex") === hash) return true;
  const m = /^(.{12,}?)\.{3}(.+)$/.exec(label);
  return m !== null && v.length > m[1]!.length + m[2]!.length && v.startsWith(m[1]!) && v.endsWith(m[2]!);
}

// Removes anything shaped like an OpenRouter key, and the provisioning key itself, from text that
// came from outside.
export function redact(text: string, ...secrets: string[]): string {
  let out = text.replace(/sk-or-[A-Za-z0-9_-]+/g, "[redacted]");
  for (const secret of secrets) if (secret) out = out.split(secret).join("[redacted]");
  return out;
}

function checkApiUrl(value: string): string {
  const url = new URL(value);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("the OpenRouter API URL must be https (plain http only on this machine, for tests)");
  }
  return value.replace(/\/+$/, "");
}

function remoteKey(value: unknown): RemoteKey {
  const v = value as Record<string, unknown> | null;
  const numberOrNull = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
  if (!v || typeof v.hash !== "string" || !HASH.test(v.hash) || typeof v.name !== "string") {
    throw new ProvisionerError("OpenRouter answered with a key that could not be read");
  }
  return {
    hash: v.hash, name: v.name, label: typeof v.label === "string" ? v.label : "", disabled: v.disabled === true,
    limit: numberOrNull(v.limit), limit_remaining: numberOrNull(v.limit_remaining),
    limit_reset: typeof v.limit_reset === "string" ? v.limit_reset : null,
    usage: numberOrNull(v.usage) ?? 0, usage_daily: numberOrNull(v.usage_daily) ?? 0, usage_monthly: numberOrNull(v.usage_monthly) ?? 0,
  };
}

function status(key: RemoteKey, tenantId: string, tracked: boolean): ModelKeyStatus {
  const generation = parseKeyName(key.name)?.generation ?? 0;
  return {
    tenantId, name: key.name, generation, hashPrefix: key.hash.slice(0, 12), disabled: key.disabled,
    limitUsd: key.limit, limitRemainingUsd: key.limit_remaining, limitReset: key.limit_reset,
    usageUsd: key.usage, usageMonthlyUsd: key.usage_monthly, tracked,
  };
}
