// Email self-serve (lanes/email-self-serve.md): a cell with no mounted mail_credential gets one hour of its
// tenant's IAM role from the host's MailProvisioner (POST /credentials, with mail_provision_credential), and
// keeps it in this object's memory only: never on disk, in a log line, an event, an error message or anything
// the agent loop reads. It asks again 5 minutes before the end, keeps using a still valid grant while the
// provisioner is away (a restart), and drops it on demand (a handle change: the new sender tag).
import type { MailCredentialsGrant } from "@tallis/contracts";

import type { MailCredential } from "./aws.ts";

// Where grants come from: HttpMailProvisioner.credentials (null: the tenant has no mail yet, 404).
export interface MailCredentialsSource { credentials(): Promise<MailCredentialsGrant | null> }

export const REFRESH_BEFORE_MS = 5 * 60_000;

export class NoMailYet extends Error {
  constructor() { super("the agent has no address yet"); this.name = "NoMailYet"; }
}

const KEY_ID = /^[A-Z0-9]{16,128}$/;
function checkedGrant(grant: unknown): { credential: Required<MailCredential>; expiresAt: number } {
  const g = grant as Partial<MailCredentialsGrant> | null;
  const expiresAt = typeof g?.expiration === "string" ? Date.parse(g.expiration) : NaN;
  if (typeof g?.accessKeyId !== "string" || !KEY_ID.test(g.accessKeyId) || typeof g.secretAccessKey !== "string" || g.secretAccessKey.length < 16
    || typeof g.sessionToken !== "string" || g.sessionToken.length < 16 || !Number.isFinite(expiresAt)) {
    throw new Error("the mail provisioner answered no usable credentials");
  }
  return { credential: { accessKeyId: g.accessKeyId, secretAccessKey: g.secretAccessKey, sessionToken: g.sessionToken }, expiresAt };
}

export class VendedMailCredentials {
  #source: MailCredentialsSource;
  #now: () => number;
  #refreshBeforeMs: number;
  #current: { credential: Required<MailCredential>; expiresAt: number } | null = null;
  #inflight: Promise<Required<MailCredential>> | null = null;
  // Codex SS-5: bumped by invalidate(); a grant asked for before it is never kept or handed out after it.
  #generation = 0;

  constructor({ source, now = () => Date.now(), refreshBeforeMs = REFRESH_BEFORE_MS }: { source: MailCredentialsSource; now?: () => number; refreshBeforeMs?: number }) {
    this.#source = source;
    this.#now = now;
    this.#refreshBeforeMs = refreshBeforeMs;
  }

  // Valid credentials, from memory or a new grant; NoMailYet when the tenant has no mail; any other failure is a
  // plain Error that names no value.
  async get(): Promise<Required<MailCredential>> {
    const now = this.#now();
    const current = this.#current;
    if (current && now < current.expiresAt - this.#refreshBeforeMs) return current.credential;
    const generation = this.#generation;
    if (!this.#inflight) {
      const inflight: Promise<Required<MailCredential>> = this.#refresh(generation).finally(() => { if (this.#inflight === inflight) this.#inflight = null; });
      this.#inflight = inflight;
    }
    try {
      const got = await this.#inflight;
      // Dropped while this call waited (a handle change): ask again, for the new generation.
      if (generation !== this.#generation) return this.get();
      return got;
    } catch (error) {
      // The provisioner is away (a restart): a grant that has not expired still works; the next call asks again.
      const still = this.#current;
      if (still && this.#now() < still.expiresAt) return still.credential;
      throw error;
    }
  }

  async #refresh(generation: number): Promise<Required<MailCredential>> {
    let grant: MailCredentialsGrant | null;
    try { grant = await this.#source.credentials(); } catch { throw new Error("the mail provisioner did not give credentials"); }
    if (grant === null) { this.#current = null; throw new NoMailYet(); }
    const next = checkedGrant(grant);
    if (next.expiresAt <= this.#now()) throw new Error("the mail provisioner answered expired credentials");
    if (generation === this.#generation) this.#current = next;
    return next.credential;
  }

  // A handle change: the role's sender tag changed, so the next call takes a new grant.
  invalidate(): void { this.#current = null; this.#inflight = null; this.#generation += 1; }

  // Whether a grant is held now (tests and the settings view; never the values).
  get held(): boolean { return this.#current !== null && this.#now() < this.#current.expiresAt; }

  // Never printed: JSON.stringify, util.inspect and template strings show no value.
  toJSON(): string { return "[mail credentials]"; }
  toString(): string { return "[mail credentials]"; }
  [Symbol.for("nodejs.util.inspect.custom")](): string { return "[mail credentials]"; }
}
