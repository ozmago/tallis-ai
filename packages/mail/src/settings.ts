// The customer's email settings in the cell (contract 7d): the agent's address, the addresses allowed
// to give orders by email, and the pending proofs. Kept in DATA_LAYOUT.mail (settings.json, 0600);
// CellMailConfig is only the seed at the first start.
//
// A new allowed address is added only by inbound proof: the settings show a one-time phrase, and a
// mail from that address containing it (and passing every instruction check except "sender is
// allowed", with an aligned DKIM pass: process.ts) moves it from pending to allowed. Phrases are
// single-use, live 15 minutes, at most 3 are pending, and a phrase appears only in MailSettingsView:
// every other text the cell makes from mail has phrases masked (maskPhrases).
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MailSettingsView } from "@tallis/contracts";

import { normalizeAddress } from "./auth.ts";
import type { MailSettings } from "./process.ts";

export const PHRASE_TTL_MS = 15 * 60_000;
export const MAX_PENDING = 3;
export const MAX_ALLOWED = 5;
// Expired proofs are kept this long after expiry, so a late proof mail is told "expired".
const EXPIRED_KEPT_MS = 24 * 3600_000;
const PHRASE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const PHRASE_PATTERN = /TALLIS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/gi;
export const PHRASE_MASK = "[phrase hidden]";
const PLAIN_ADDRESS = /^[^\s@"<>(),;:\\[\]*?]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export function maskPhrases(text: string): string {
  return text.replace(PHRASE_PATTERN, PHRASE_MASK);
}

export function hashPhrase(phrase: string): string {
  return createHash("sha256").update(phrase.toUpperCase()).digest("hex");
}

export function newPhrase(random: (n: number) => Buffer = randomBytes): string {
  const bytes = random(12);
  const chars = [...bytes].map((b) => PHRASE_ALPHABET[b % PHRASE_ALPHABET.length]).join("");
  return `TALLIS-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

// Whether a text holds this phrase (any case; mail clients may wrap or re-case nothing else).
export function containsPhrase(text: string, phrase: string): boolean {
  return text.toUpperCase().includes(phrase.toUpperCase());
}

// DELETE matches case-insensitively after normalisation (7d): trimmed, NFC, lowercased.
export function addressKey(address: string): string {
  return address.normalize("NFC").trim().toLowerCase();
}

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

// The agent's own domain and tallis.works never give orders and never receive replies (the
// provisioner refuses them too).
export function isTallisAddress(address: string, agentAddress: string | null): boolean {
  const domain = domainOf(address);
  if (domain === "tallis.works" || domain.endsWith(".tallis.works")) return true;
  if (agentAddress) {
    const own = domainOf(agentAddress);
    if (domain === own || domain.endsWith(`.${own}`)) return true;
  }
  return false;
}

export class SettingsError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export interface PendingProof { address: string; phrase: string; expiresAt: string }
// A change to the allowed list that goes through the host's MailProvisioner (email 2d, SYNC-01/R1).
export type RecipientChangeOp =
  | { kind: "remove"; address: string }
  | { kind: "proof"; proof: { address: string; phraseSha256: string; mailId: string; at?: number } };
export interface RecipientChange { list: string[]; op: RecipientChangeOp }
interface Allowed { address: string; addedAt: string; byMail?: string }
interface SettingsFile {
  version: 1;
  address: string | null;
  allowed: Allowed[];
  pending: PendingProof[];
  // The reply recipients the host's MailProvisioner last accepted; null: never synced by the cell.
  synced: string[] | null;
  // The change in flight (email 2d, SYNC-01/R1): stored before the provisioner is called, cleared once
  // the cell's own list holds it. After a crash or an unknown answer the cell finishes it.
  change?: RecipientChange | null;
  // The handle change in flight (email 2d review EMAIL2D-05), the same way.
  handleChange?: string | null;


  notices?: { off?: boolean; to?: string };
}

function writeDurable(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  const fd = openSync(temp, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
  // The rename too (email 2c review f3): after a crash the settings are never older than a 200 answer.
  const dir = openSync(dirname(path), "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

export class MailSettingsStore {
  readonly path: string;
  private now: () => number;
  private random: (n: number) => Buffer;
  private data: SettingsFile;

  // The seed (CellMailConfig) is used only when no settings file exists yet.
  constructor({ path, seed, now = () => Date.now(), random = randomBytes }: {
    path: string; seed: { address: string | null; customerAddresses: string[] }; now?: () => number; random?: (n: number) => Buffer;
  }) {
    this.path = path;
    this.now = now;
    this.random = random;
    if (existsSync(path)) {
      this.data = JSON.parse(readFileSync(path, "utf8")) as SettingsFile;
    } else {
      const at = new Date(now()).toISOString();
      const allowed: Allowed[] = [];
      for (const address of seed.customerAddresses.map(normalizeAddress)) {
        if (!allowed.some((a) => addressKey(a.address) === addressKey(address))) allowed.push({ address, addedAt: at });
      }
      // The seed's addresses are the ones the host's tenant setup gave IAM: in sync from the start.
      this.data = { version: 1, address: seed.address, allowed, pending: [], synced: allowed.map((a) => a.address) };
      this.save();
    }
  }

  private save(): void { writeDurable(this.path, `${JSON.stringify(this.data)}\n`); }

  private live(): PendingProof[] {
    const now = this.now();
    return this.data.pending.filter((p) => Date.parse(p.expiresAt) > now);
  }

  get address(): string | null { return this.data.address; }
  get allowedAddresses(): string[] { return this.data.allowed.map((a) => a.address); }

  // What processMail and the replier read, always the current values.
  liveSettings(): MailSettings {
    const store = this;
    return {
      get address() { return store.address ?? ""; },
      get customerAddresses() { return store.allowedAddresses; },
    };
  }

  // contract 7f: mail "none" until the customer chooses the agent's address (the dialog then shows
  // the handle picker first), "on" from then on.
  view(): MailSettingsView {
    return {
      mail: this.data.address === null ? "none" : "on",
      address: this.data.address,
      allowed: this.data.allowed.map(({ address, addedAt }) => ({ address, addedAt })),
      pending: this.live().map(({ address, phrase, expiresAt }) => ({ address, phrase, expiresAt })),
      notices: { on: this.data.notices?.off !== true, to: this.noticeAddress() },
    };
  }

  // The allowed address notices go to, whether they are on or not: the picked one while it is still
  // allowed, else the first allowed address, else null.
  private noticeAddress(): string | null {
    const picked = this.data.notices?.to;
    const hit = picked === undefined ? undefined : this.data.allowed.find((a) => addressKey(a.address) === addressKey(picked));
    return hit?.address ?? this.data.allowed[0]?.address ?? null;
  }

  get noticesOn(): boolean { return this.data.notices?.off !== true; }

  // Where a notice goes now, or null: notices off, or no allowed address.
  noticeRecipient(): string | null {
    return this.data.notices?.off === true ? null : this.noticeAddress();
  }

  // POST /mail/settings/notices { on, to? }: `to` must be an allowed address. Nothing leaves the cell:
  // IAM already lets it mail every allowed address.
  setNotices(input: unknown): MailSettingsView {
    const body = input as { on?: unknown; to?: unknown } | null;
    if (typeof body !== "object" || body === null || typeof body.on !== "boolean") throw new SettingsError("Say whether notices are on (true or false).");
    let to = this.data.notices?.to;
    if (body.to !== undefined) {
      const hit = typeof body.to === "string" ? this.data.allowed.find((a) => addressKey(a.address) === addressKey(body.to as string)) : undefined;
      if (!hit) throw new SettingsError("Notices can go only to an address in your settings.");
      to = hit.address;
    }
    this.data.notices = { ...(body.on ? {} : { off: true }), ...(to === undefined ? {} : { to }) };
    this.save();
    return this.view();
  }

  setAddress(address: string): void {
    this.data.address = address;
    this.save();
  }

  // Every pending proof, expired ones too (for a clear refusal), for process.ts.
  proofs(): PendingProof[] {
    return this.data.pending.map((p) => ({ ...p }));
  }

  addPending(input: unknown): MailSettingsView {
    if (typeof input !== "string" || input.length > 254 || !PLAIN_ADDRESS.test(input.trim())) {
      throw new SettingsError("That is not a plain email address (like name@example.com).");
    }
    const address = normalizeAddress(input.trim());
    if (isTallisAddress(address, this.data.address)) throw new SettingsError("A Tallis address cannot give orders.");
    const key = addressKey(address);
    if (this.data.allowed.some((a) => addressKey(a.address) === key)) throw new SettingsError("That address is already allowed.", 409);
    const now = this.now();
    const live = this.live().filter((p) => addressKey(p.address) !== key);
    if (live.length >= MAX_PENDING) throw new SettingsError(`At most ${MAX_PENDING} addresses can wait for their proof at once.`, 409);
    if (this.data.allowed.length + live.length >= MAX_ALLOWED) throw new SettingsError(`At most ${MAX_ALLOWED} addresses can give orders.`, 409);
    const kept = this.data.pending.filter((p) => addressKey(p.address) !== key && Date.parse(p.expiresAt) > now - EXPIRED_KEPT_MS);
    this.data.pending = [...kept, { address, phrase: newPhrase(this.random), expiresAt: new Date(now + PHRASE_TTL_MS).toISOString() }];
    this.save();
    return this.view();
  }

  // An allowed or pending address, matched case-insensitively after normalisation. false: not found.
  remove(input: string): boolean {
    const key = addressKey(input);
    const allowed = this.data.allowed.filter((a) => addressKey(a.address) !== key);
    const pending = this.data.pending.filter((p) => addressKey(p.address) !== key);
    if (allowed.length === this.data.allowed.length && pending.length === this.data.pending.length) return false;
    this.data.allowed = allowed;
    this.data.pending = pending;
    this.save();
    return true;
  }

  // The allowed list without this address (matched as DELETE matches), or null when it is not an
  // allowed address (it may still be a pending one). Changes nothing.
  allowedWithout(input: string): string[] | null {
    const key = addressKey(input);
    if (!this.data.allowed.some((a) => addressKey(a.address) === key)) return null;
    return this.allowedAddresses.filter((a) => addressKey(a) !== key);
  }

  // What consumeProof would do, without doing it: "ok" with the list the address would make (so IAM
  // can take it first, email 2c), "already" for a second delivery of the proof mail, or "refused".
  // `at`: when the proof mail arrived and passed its checks (default now), so one that waited for the
  // provisioner is judged by its arrival (email 2c review f7). The pending entry must still be there.
  checkProof({ address, phraseSha256, mailId, at }: { address: string; phraseSha256: string; mailId: string; at?: number }):
    { state: "ok"; allowed: string[] } | { state: "already" | "refused" } {
    const key = addressKey(address);
    if (this.data.allowed.some((a) => addressKey(a.address) === key && a.byMail === mailId)) return { state: "already" };
    const hit = this.hit(key, phraseSha256);
    const when = Number.isFinite(at) ? Math.min(at as number, this.now()) : this.now();
    if (!hit || Date.parse(hit.expiresAt) <= when || this.data.allowed.length >= MAX_ALLOWED) return { state: "refused" };
    const allowed = this.allowedAddresses;
    return { state: "ok", allowed: allowed.some((a) => addressKey(a) === key) ? allowed : [...allowed, hit.address] };
  }

  private hit(key: string, phraseSha256: string): PendingProof | undefined {
    return this.data.pending.find((p) => addressKey(p.address) === key && hashPhrase(p.phrase) === phraseSha256);
  }

  // The proof mail's phrase (by hash) moves its address from pending to allowed, once. A second
  // delivery of the same mail (after a crash) finds it allowed by that mail and is fine.
  consumeProof({ address, phraseSha256, mailId, at }: { address: string; phraseSha256: string; mailId: string; at?: number }): "added" | "already" | "refused" {
    const check = this.checkProof({ address, phraseSha256, mailId, ...(at === undefined ? {} : { at }) });
    if (check.state !== "ok") return check.state;
    const key = addressKey(address);
    const hit = this.hit(key, phraseSha256)!;
    this.data.pending = this.data.pending.filter((p) => p !== hit);
    if (!this.data.allowed.some((a) => addressKey(a.address) === key)) {
      this.data.allowed.push({ address: hit.address, addedAt: new Date(this.now()).toISOString(), byMail: mailId });
    }
    this.save();
    return "added";
  }

  // A proof whose list IAM already took (email 2d review EMAIL2D-03): its address is allowed and its
  // pending entry goes, without checking the entry again (it was checked before the change began). A
  // second commit of the same mail changes nothing.
  commitProof({ address, phraseSha256, mailId }: { address: string; phraseSha256: string; mailId: string }): "added" | "already" {
    const key = addressKey(address);
    if (this.data.allowed.some((a) => addressKey(a.address) === key && a.byMail === mailId)) return "already";
    this.data.pending = this.data.pending.filter((p) => !(addressKey(p.address) === key && hashPhrase(p.phrase) === phraseSha256));
    if (!this.data.allowed.some((a) => addressKey(a.address) === key)) {
      this.data.allowed.push({ address: normalizeAddress(address), addedAt: new Date(this.now()).toISOString(), byMail: mailId });
    }
    this.save();
    return "added";
  }

  // Whether IAM's reply recipients still differ from the allowed list.
  needsSync(): boolean {
    const synced = this.data.synced;
    const allowed = this.allowedAddresses;
    return synced === null || synced.length !== allowed.length || allowed.some((a) => !synced.includes(a));
  }

  markSynced(list: string[]): void {
    this.data.synced = [...list];
    this.save();
  }

  get pendingHandle(): string | null { return this.data.handleChange ?? null; }

  beginHandle(handle: string): void {
    this.data.handleChange = handle;
    this.save();
  }

  // The provisioner confirmed the address: shown, and the change done, in one write.
  endHandle(address: string): void {
    this.data.address = address;
    this.data.handleChange = null;
    this.save();
  }

  dropHandle(): void {
    this.data.handleChange = null;
    this.save();
  }

  get pendingChange(): RecipientChange | null {
    const change = this.data.change;
    return change ? { list: [...change.list], op: structuredClone(change.op) } : null;
  }

  // Before the provisioner is called: the wanted list and the operation, on disk (and IAM may soon
  // differ from the cell's list, so it is unsynced too).
  beginChange(list: string[], op: RecipientChangeOp): void {
    this.data.change = { list: [...list], op: structuredClone(op) };
    this.data.synced = null;
    this.save();
  }

  // The operation is applied: the change is done, and synced when the cell's list is the one IAM took.
  endChange(list: string[]): void {
    const held = this.allowedAddresses;
    this.data.change = null;
    this.data.synced = held.length === list.length && held.every((a) => list.includes(a)) ? [...list] : null;
    this.save();
  }

  // The provisioner refused it (so IAM never took it): nothing of it happens. Still unsynced, so the
  // next sync confirms the cell's own list.
  dropChange(): void {
    this.data.change = null;
    this.data.synced = null;
    this.save();
  }

  // A change whose outcome is unknown (the provisioner did not answer): IAM may hold either list, so
  // the next sync sends the allowed list again (setting the whole list is safe to repeat).
  markUnsynced(): void {
    this.data.synced = null;
    this.save();
  }
}
