// The tenant's mail on its own volume (/data/mail): raw messages, one record per mail, the Message-IDs
// seen, and the replies sent. Files are private (0600 in 0700 folders) and written durably (write,
// fsync, rename), like the chat event log. Raw mail is deleted after 30 days (rule 6).
import { createHash } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { CustomerMailView, MailKind } from "@tallis/contracts";
import type { AttachmentRef } from "./attachments.ts";

export const RAW_RETENTION_DAYS = 30;

export interface InstructionPart {
  text: string;                    // the customer's own words: the job's message
  data: string;                    // quoted and forwarded parts for the agent, masked, URLs as ids
  fromAddress: string;             // the customer address it came from (signed)
  fromName: string;
  subject: string;
  messageId: string;               // with angle brackets
  references: string[];
  // files-2 slice 4: the attachments that are the customer's own files (references only; the bytes stay in the raw
  // mail), and how many were not kept (a forward's, over 10, over 25 MB).
  attachments?: AttachmentRef[];
  attachmentsSkipped?: number;
}

export interface MailRecord {
  mailId: string;
  s3Key: string;
  receivedAt: string;
  kind: MailKind | "instruction";
  view: CustomerMailView;          // codes NOT masked: the customer's view only
  agentText: string;               // masked, URLs as ids: the only text the agent may ever get
  links: string[];                 // the ids' URLs, for a later broker rule; never shown to the agent
  eventFrom: string;               // the sender's address(es), masked like the subject
  eventSubject: string;            // masked, one line
  note: string;                    // masked, one line
  instruction?: InstructionPart;
  proof?: { address: string; phraseSha256: string };   // 7d: a proof mail that passed its checks
  threadJobId?: string;            // the job whose reply this mail answers (In-Reply-To/References)
  dispatch: "pending" | "done";
  jobId?: string;
  attachmentsNoted?: boolean;      // files-2 slice 4: the chat was told some attachments were not kept (once)
  attachmentsNotKept?: number;     // and how many, for the emailed result
}

export interface SentRecord {
  runId: string;
  jobId: string;
  mailId: string;
  messageId: string;
  to: string;
  state: "pending" | "sent" | "failed" | "unknown" | "refused";
  at: string;
  providerId?: string;
  note?: string;
  // A send that threw: the provider's error code only (e.g. AccessDenied), never its message (email 2e).
  errorCode?: string;
}

function writeDurable(path: string, data: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, data, { mode: 0o600 });
  const fd = openSync(temporary, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
}

function readJson<T>(path: string): T | null {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as T : null;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const MAIL_ID = /^mail_[0-9a-f]{24}$/;

export function mailIdFor(prefix: string, key: string): string {
  return `mail_${sha(`${prefix}\0${key}`).slice(0, 24)}`;
}

export function normalizeMessageId(messageId: string): string {
  const inner = messageId.trim().replace(/^<|>$/g, "").trim();
  return `<${inner}>`;
}

export class MailStore {
  readonly dir: string;
  readonly now: () => number;

  constructor({ dir, now = () => Date.now() }: { dir: string; now?: () => number }) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private recordPath(mailId: string) { return join(this.dir, "records", `${mailId}.json`); }
  private rawPath(mailId: string) { return join(this.dir, "raw", `${mailId}.eml`); }

  has(mailId: string): boolean {
    return MAIL_ID.test(mailId) && existsSync(this.recordPath(mailId));
  }

  // The raw mail (files-2 slice 4: its attachments are read from it when the cell stores them), or null once removed.
  raw(mailId: string): Buffer | null {
    try { return readFileSync(this.rawPath(mailId)); } catch { return null; }
  }

  get(mailId: string): MailRecord | null {
    return MAIL_ID.test(mailId) ? readJson<MailRecord>(this.recordPath(mailId)) : null;
  }

  // The raw message first, then the record: a record always has its raw mail.
  save(record: MailRecord, raw: Buffer): void {
    writeDurable(this.rawPath(record.mailId), raw);
    writeDurable(this.recordPath(record.mailId), `${JSON.stringify(record)}\n`);
  }

  update(mailId: string, change: Partial<MailRecord>): MailRecord {
    const record = this.get(mailId);
    if (!record) throw new Error("no such mail");
    const next = { ...record, ...change };
    writeDurable(this.recordPath(mailId), `${JSON.stringify(next)}\n`);
    return next;
  }

  records(): MailRecord[] {
    const dir = join(this.dir, "records");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
      .map((f) => readJson<MailRecord>(join(dir, f))).filter((r): r is MailRecord => r !== null);
  }

  byJob(jobId: string): MailRecord | null {
    return this.records().find((r) => r.jobId === jobId && r.instruction) ?? null;
  }

  // Inbound mails taken in the last hour (rule 6: 60 an hour; the rest wait in S3).
  takenSince(ms: number): number {
    const since = this.now() - ms;
    return this.records().filter((r) => Date.parse(r.receivedAt) >= since).length
      + this.skips().filter((at) => at >= since).length;
  }

  // Oversized mails deleted unread count toward the hour too, so a flood of them cannot spin the loop.
  recordSkip(): void {
    const path = join(this.dir, "skipped.json");
    const list = [...this.skips().filter((at) => at >= this.now() - 86_400_000), this.now()];
    writeDurable(path, JSON.stringify(list));
  }

  private skips(): number[] {
    return readJson<number[]>(join(this.dir, "skipped.json")) ?? [];
  }

  // Message-IDs are kept as hashes: a second mail with one is dropped (rule 1, test 5).
  seen(messageId: string): boolean {
    return existsSync(join(this.dir, "seen", sha(normalizeMessageId(messageId))));
  }

  markSeen(messageId: string): void {
    writeDurable(join(this.dir, "seen", sha(normalizeMessageId(messageId))), "");
  }

  // ---- replies --------------------------------------------------------------------------------
  private sentPath(runId: string) { return join(this.dir, "sent", `${sha(runId).slice(0, 32)}.json`); }

  sent(runId: string): SentRecord | null { return readJson<SentRecord>(this.sentPath(runId)); }

  putSent(record: SentRecord): void { writeDurable(this.sentPath(record.runId), `${JSON.stringify(record)}\n`); }

  sentRecords(): SentRecord[] {
    const dir = join(this.dir, "sent");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".json"))
      .map((f) => readJson<SentRecord>(join(dir, f))).filter((r): r is SentRecord => r !== null);
  }

  // Replies that left or may have left in the last 24 hours (rule 5: at most 20 a day).
  sentSince(ms: number): number {
    const since = this.now() - ms;
    return this.sentRecords().filter((r) => r.state !== "refused" && r.state !== "failed" && Date.parse(r.at) >= since).length;
  }

  // The job a reply of ours belongs to, from a mail's In-Reply-To and References (test 20).
  threadJob(ids: string[]): string | null {
    const wanted = new Set(ids.map(normalizeMessageId));
    if (wanted.size === 0) return null;
    const hit = this.sentRecords().find((r) => wanted.has(normalizeMessageId(r.messageId)));
    return hit?.jobId ?? null;
  }

  // ---- retention ------------------------------------------------------------------------------
  // Raw mail and its record go after 30 days (the chat keeps its events; the Message-ID hashes stay).
  purge(): number {
    const cutoff = this.now() - RAW_RETENTION_DAYS * 86_400_000;
    let removed = 0;
    for (const record of this.records()) {
      if (Date.parse(record.receivedAt) >= cutoff) continue;
      rmSync(this.rawPath(record.mailId), { force: true });
      rmSync(this.recordPath(record.mailId), { force: true });
      removed++;
    }
    return removed;
  }

  // The tenant is destroyed: all of its mail goes (test 21). The handle's tombstone lives with the host.
  destroy(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
