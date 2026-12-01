










import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import MailComposer from "nodemailer/lib/mail-composer";

import type { MailSender } from "./aws.ts";
import { certainlyNotSent } from "./aws.ts";
import { normalizeAddress } from "./auth.ts";
import type { MailSettings } from "./process.ts";
import { MAX_REPLIES_PER_DAY, errorCodeOf, newMessageId } from "./reply.ts";
import { addressKey } from "./settings.ts";

export const MAX_NOTICES_PER_DAY = 10;
export const NOTICE_KIND_GAP_MS = 30 * 60_000;
export const NOTICE_RETENTION_MS = 7 * 86_400_000;





export type NoticeKind = "approval" | "help" | "stop" | "site_stop" | "unknown_outcome" | "finished" | "low_credit" | "site_allow" | "week";
export const NOTICE_KINDS: readonly NoticeKind[] = ["approval", "help", "stop", "site_stop", "unknown_outcome", "finished", "low_credit", "site_allow", "week"];

// What happened to one event's notice. "limited": a limit held it back; "off": the customer turned notices
// off; "no_address": the cell has no agent address or no customer address yet. Only pending, sent and
// unknown count toward the limits (a failed send certainly did not leave).
export type NoticeState = "pending" | "sent" | "failed" | "unknown" | "limited" | "off" | "no_address";

export interface NoticeRecord {
  key: string;
  kind: NoticeKind;
  state: NoticeState;
  at: string;
  to?: string;
  messageId?: string;
  providerId?: string;
  errorCode?: string;              // the provider's error code only, never its message (email 2e)
}

// "skipped" is an outcome only, never stored: the event no longer needed a mail when its turn came.
export interface NoticeOutcome { state: NoticeState | "skipped"; earlier?: boolean; errorCode?: string }
export interface NoticeInput { key: string; kind: NoticeKind; count?: number | (() => number); still?: () => boolean }

// One fixed subject and line per kind. The count is the only variable part.
export function noticeText(kind: NoticeKind, count = 1): { subject: string; line: string } {
  const n = Number.isSafeInteger(count) && count > 0 ? Math.min(count, 99) : 1;
  switch (kind) {
    case "approval": return { subject: "Tallis is waiting for your yes", line: `Tallis is waiting for your yes on ${n} ${n === 1 ? "action" : "actions"}.` };
    case "help": return { subject: "Tallis needs your help", line: "Tallis needs your help in its browser." };
    case "stop": return { subject: "Tallis stopped", line: "Tallis stopped and is waiting for you." };
    case "site_stop": return { subject: "Tallis paused a site", line: "Tallis paused its work on a site for today." };
    case "unknown_outcome": return { subject: "Tallis stopped: please check", line: "Tallis stopped because it could not confirm whether an action went through." };
    case "finished": return { subject: "Tallis finished a job", line: "Tallis finished a job." };
    // history lane (decision 27): an "Allow?" card waits; the mail names no site.
    case "site_allow": return { subject: "Tallis is waiting for your yes", line: "Tallis is asking you to allow a site before it goes on." };
    case "week": return { subject: "Your week with Tallis", line: "Tallis finished jobs for you this week. Open Tallis to see them." };
    case "low_credit": return { subject: "Tallis is low on AI credit", line: "Tallis has less than a fifth of its AI credit left this month. Ask the account owner to top up." };
    default: throw new TypeError("unknown notice kind");
  }
}

// The link to the cell: its public https origin, and nothing else (no path, query, user or fragment), or
// null. Never built from a request's Host header (a forged Host would put another site in the mail).
export function noticeLink(publicOrigin: unknown): string | null {
  if (typeof publicOrigin !== "string" || publicOrigin.length > 300) return null;
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::([1-9][0-9]{0,4}))?\/?$/i.exec(publicOrigin);
  if (!match) return null;
  if (match[2] !== undefined && Number(match[2]) > 65535) return null;
  return `https://${match[1]!.toLowerCase()}${match[2] ? `:${Number(match[2])}` : ""}/`;
}

function writeDurable(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  const fd = openSync(temporary, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
  // The rename too (review N-02): after a host crash a pending record is never lost once the send began.
  const dir = openSync(dirname(path), "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

const COUNTED: ReadonlySet<NoticeState> = new Set(["pending", "sent", "unknown"]);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const KEY = /^[a-z_]{1,32}:[A-Za-z0-9_.:-]{1,200}$/;

// The notices on the tenant's volume (/data/mail/notices): one record per event key.
export class NoticeStore {
  readonly dir: string;
  private now: () => number;

  constructor({ dir, now = () => Date.now() }: { dir: string; now?: () => number }) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private recordPath(key: string) { return join(this.dir, "records", `${sha(key).slice(0, 32)}.json`); }

  get(key: string): NoticeRecord | null {
    const path = this.recordPath(key);
    if (!existsSync(path)) return null;
    try { return JSON.parse(readFileSync(path, "utf8")) as NoticeRecord; } catch { return null; }
  }

  put(record: NoticeRecord): void { writeDurable(this.recordPath(record.key), `${JSON.stringify(record)}\n`); }

  records(): NoticeRecord[] {
    const dir = join(this.dir, "records");
    if (!existsSync(dir)) return [];
    const out: NoticeRecord[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      try { out.push(JSON.parse(readFileSync(join(dir, file), "utf8")) as NoticeRecord); } catch { /* a torn file counts as nothing */ }
    }
    return out;
  }

  // Notices that left or may have left in the last 24 hours (they count inside MAX_REPLIES_PER_DAY).
  countedSince(ms: number): number {
    const since = this.now() - ms;
    return this.records().filter((r) => COUNTED.has(r.state) && Date.parse(r.at) >= since).length;
  }

  // Records older than a week go; a key is only ever reused by the same event, which is long gone by then.
  prune(): void {
    const dir = join(this.dir, "records");
    if (!existsSync(dir)) return;
    const cutoff = this.now() - NOTICE_RETENTION_MS;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      const path = join(dir, file);
      try {
        const record = JSON.parse(readFileSync(path, "utf8")) as NoticeRecord;
        if (Date.parse(record.at) < cutoff && record.state !== "pending") rmSync(path, { force: true });
      } catch { /* left alone */ }
    }
  }
}

export class MailNoticer {
  readonly store: NoticeStore;
  private sender: MailSender;
  private settings: MailSettings;
  private link: string | null;
  private now: () => number;
  private random: (n: number) => Buffer;
  private maxPerDay: number;
  private kindGapMs: number;
  private isOn: () => boolean;
  private pick: () => string | null;
  private repliesToday: () => number;
  private maxTotalPerDay: number;
  // One notice at a time, so two events never both pass a limit that only one of them may use.
  private queue: Promise<unknown> = Promise.resolve();

  // isOn and recipient: the customer's choice (MailSettingsStore.noticesOn, .noticeRecipient). repliesToday:
  // the replies that left or may have left in the last 24 hours (MailStore.sentSince).
  constructor({ store, sender, settings, publicOrigin = null, now = () => Date.now(), random = randomBytes,
    maxPerDay = MAX_NOTICES_PER_DAY, kindGapMs = NOTICE_KIND_GAP_MS, isOn = () => true, recipient = null,
    repliesToday = () => 0, maxTotalPerDay = MAX_REPLIES_PER_DAY }: {
    store: NoticeStore; sender: MailSender; settings: MailSettings; publicOrigin?: string | null; now?: () => number;
    random?: (n: number) => Buffer; maxPerDay?: number; kindGapMs?: number; isOn?: () => boolean;
    recipient?: (() => string | null) | null; repliesToday?: () => number; maxTotalPerDay?: number;
  }) {
    this.isOn = isOn;
    this.pick = recipient ?? (() => this.settings.customerAddresses[0] ?? null);
    this.repliesToday = repliesToday;
    this.maxTotalPerDay = maxTotalPerDay;
    this.store = store;
    this.sender = sender;
    this.settings = settings;
    this.link = noticeLink(publicOrigin);
    this.now = now;
    this.random = random;
    this.maxPerDay = maxPerDay;
    this.kindGapMs = kindGapMs;
  }

  get hasLink(): boolean { return this.link !== null; }

  // The customer's own address: the one they picked in Email settings, else the first they proved. Never
  // anyone else: the answer must be an address in the allowed list right now, which IAM also holds.
  recipient(): string | null {
    const picked = this.pick();
    if (typeof picked !== "string" || picked === "" || picked !== picked.trim()) return null;
    return this.settings.customerAddresses.find((a) => addressKey(a) === addressKey(picked)) ?? null;
  }

  // A notice that was being sent when the cell stopped: unknown, and never sent again.
  recoverPending(): NoticeRecord[] {
    const recovered: NoticeRecord[] = [];
    for (const record of this.store.records()) {
      if (record.state !== "pending") continue;
      const next = { ...record, state: "unknown" as const };
      this.store.put(next);
      recovered.push(next);
    }
    return recovered;
  }

  // count: how many (a number, or read when the mail is built). still: whether the event still needs a
  // mail, asked again right before the send (review N-03: a card closed while the mail waited its turn).
  notify(input: NoticeInput): Promise<NoticeOutcome> {
    const next = this.queue.then(() => this.notifyNow(input));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async compose(from: string, to: string, messageId: string, kind: NoticeKind, count: number, nowMs: number): Promise<Buffer> {
    const { subject, line } = noticeText(kind, count);
    const open = this.link ? `Open Tallis: ${this.link}` : "Open Tallis to see it.";
    return new MailComposer({
      from: { name: "Tallis", address: from },
      to,
      subject,
      messageId,
      date: new Date(nowMs),
      headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
      text: `${line}\n\n${open}\n\n-- \nYou get this because "Email me when Tallis needs me" is on. You can turn it off in Tallis, under Email.\n`,
      disableFileAccess: true,
      disableUrlAccess: true,
    } as any).compile().build();
  }

  private async notifyNow({ key, kind, count = 1, still = () => true }: NoticeInput): Promise<NoticeOutcome> {
    if (!KEY.test(key)) throw new Error("a notice key is kind:id");
    if (!NOTICE_KINDS.includes(kind)) throw new Error("unknown notice kind");
    const earlier = this.store.get(key);
    if (earlier) return { state: earlier.state, earlier: true };
    const nowMs = this.now();
    const base = { key, kind, at: new Date(nowMs).toISOString() };
    // The mail is built first; then every check runs, and nothing is awaited between the last check, the
    // pending record and the send (review N-01): notices turned off, or the address removed, while the mail
    // was being built stop it. A recipient that changed meanwhile gets the mail built again, once.
    let built: { from: string; to: string; messageId: string; raw: Buffer } | null = null;
    for (let round = 0; ; round++) {
      if (!still()) return { state: "skipped" };
      if (!this.isOn()) {
        this.store.put({ ...base, state: "off" });
        return { state: "off" };
      }
      const to = this.recipient();
      const from = this.settings.address;
      if (!to || !from || normalizeAddress(to) === normalizeAddress(from)) {
        this.store.put({ ...base, state: "no_address" });
        return { state: "no_address" };
      }
      this.store.prune();
      const counted = this.store.records().filter((r) => COUNTED.has(r.state));
      const today = counted.filter((r) => Date.parse(r.at) > nowMs - 86_400_000).length;
      const sameKind = counted.some((r) => r.kind === kind && Date.parse(r.at) > nowMs - this.kindGapMs);
      if (today >= this.maxPerDay || sameKind || today + this.repliesToday() >= this.maxTotalPerDay) {
        this.store.put({ ...base, state: "limited" });
        return { state: "limited" };
      }
      if (built && built.to === to && built.from === from) break;
      if (round >= 2) return { state: "skipped" };
      const messageId = newMessageId(from, this.random);
      const n = typeof count === "function" ? count() : count;
      built = { from, to, messageId, raw: await this.compose(from, to, messageId, kind, n, nowMs) };
    }
    const { from, to, messageId, raw } = built;
    this.store.put({ ...base, to, messageId, state: "pending" });
    try {
      const { providerId } = await this.sender.sendRaw({ from, to: [to], raw });
      this.store.put({ ...base, to, messageId, state: "sent", providerId });
      return { state: "sent" };
    } catch (error) {
      const errorCode = errorCodeOf(error);
      if (certainlyNotSent(error)) {
        this.store.put({ ...base, to, messageId, state: "failed", errorCode });
        return { state: "failed", errorCode };
      }
      const known = await this.sender.lookup?.(messageId).catch(() => "unknown" as const) ?? "unknown";
      const state = known === "sent" ? "sent" : known === "not_sent" ? "failed" : "unknown";
      this.store.put({ ...base, to, messageId, state, errorCode });
      return { state, errorCode };
    }
  }
}
