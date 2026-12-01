// The reply (rule 5): when a job came by email, its run_ended summary goes back to the customer address
// it came from, in the same thread. At most once: the Message-ID is random and the record is on disk
// before the send; a send whose outcome is unknown is never retried, and the chat says so. No agent
// tool reaches this code: only the cell's run_ended handling calls it.
import { randomBytes } from "node:crypto";
import MailComposer from "nodemailer/lib/mail-composer";

import type { MailSender } from "./aws.ts";
import { certainlyNotSent } from "./aws.ts";
import { normalizeAddress } from "./auth.ts";
import type { MailSettings } from "./process.ts";
import type { MailStore, SentRecord } from "./store.ts";

export const MAX_REPLIES_PER_DAY = 20;

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
function base32(bytes: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

// <random 128-bit base32 @domain of the agent's address>, with no tenant data.
export function newMessageId(address: string, random: (n: number) => Buffer = randomBytes): string {
  return `<${base32(random(16))}@${address.split("@").pop()!.toLowerCase()}>`;
}

// A failed send's code (email 2e): the SDK error's name (AccessDenied, MessageRejected, Throttling) or,
// for a network error, its code (ECONNRESET). Never the message: SES's names ARNs and addresses. A
// value that is not a plain code is "Unknown".
const PLAIN_CODE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
export function errorCodeOf(error: unknown): string {
  const e = error as { name?: unknown; Code?: unknown; code?: unknown } | null | undefined;
  const candidates = [e?.name !== "Error" ? e?.name : undefined, e?.Code, e?.code];
  const code = candidates.find((c) => typeof c === "string" && c !== "");
  return typeof code === "string" && PLAIN_CODE.test(code) ? code : "Unknown";
}

export interface ReplyOutcome {
  state: SentRecord["state"] | "skipped";
  note?: string;
  messageId?: string;
  mailId?: string;
  errorCode?: string;              // only when this call's send threw (for the cell log line)
}

export class MailReplier {
  private store: MailStore;
  private sender: MailSender;
  private settings: MailSettings;
  private now: () => number;
  private random: (n: number) => Buffer;
  private maxPerDay: number;
  private noticesToday: () => number;

  // noticesToday: the notices that left or may have left in the last 24 hours (NoticeStore.countedSince);
  // replies and notices together stay within maxPerDay.
  constructor({ store, sender, settings, now = () => Date.now(), random = randomBytes, maxPerDay = MAX_REPLIES_PER_DAY, noticesToday = () => 0 }: {
    store: MailStore; sender: MailSender; settings: MailSettings; now?: () => number; random?: (n: number) => Buffer; maxPerDay?: number;
    noticesToday?: () => number;
  }) {
    this.noticesToday = noticesToday;
    this.store = store;
    this.sender = sender;
    this.settings = settings;
    this.now = now;
    this.random = random;
    this.maxPerDay = maxPerDay;
  }

  // A reply that was being sent when the cell stopped: its outcome is unknown, and it stays unsent.
  recoverPending(): SentRecord[] {
    const recovered: SentRecord[] = [];
    for (const record of this.store.sentRecords()) {
      if (record.state !== "pending") continue;
      const next = { ...record, state: "unknown" as const, note: "The cell stopped while the reply was being sent." };
      this.store.putSent(next);
      recovered.push(next);
    }
    return recovered;
  }

  async replyToRun({ runId, jobId, summary }: { runId: string; jobId: string; summary: string }): Promise<ReplyOutcome> {
    const earlier = this.store.sent(runId);
    if (earlier) return { state: earlier.state, messageId: earlier.messageId, ...(earlier.note ? { note: earlier.note } : {}) };
    const mail = this.store.byJob(jobId);
    const instruction = mail?.instruction;
    if (!mail || !instruction) return { state: "skipped" };
    const at = new Date(this.now()).toISOString();
    const to = instruction.fromAddress;
    const base = { runId, jobId, mailId: mail.mailId, to, at };
    // Only ever one of the customer's own addresses (IAM enforces it too).
    if (!this.settings.customerAddresses.some((c) => normalizeAddress(c) === normalizeAddress(to))) {
      const record: SentRecord = { ...base, messageId: "", state: "refused", note: "The reply address is not one of your addresses." };
      this.store.putSent(record);
      return { state: "refused", note: record.note! };
    }
    if (this.store.sentSince(86_400_000) + this.noticesToday() >= this.maxPerDay) {
      const record: SentRecord = { ...base, messageId: "", state: "refused", note: `I did not email the result: the limit of ${this.maxPerDay} emails a day is reached. It is here in the chat.` };
      this.store.putSent(record);
      return { state: "refused", note: record.note! };
    }
    const messageId = newMessageId(this.settings.address, this.random);
    this.store.putSent({ ...base, messageId, state: "pending" });
    const references = [...instruction.references.filter((r) => r !== instruction.messageId), instruction.messageId];
    const subject = /^re:/i.test(instruction.subject) ? instruction.subject : `Re: ${instruction.subject}`.trim();
    const raw: Buffer = await new MailComposer({
      from: { name: instruction.fromName ? `${instruction.fromName} (via Tallis)` : "Tallis", address: this.settings.address },
      to: to,
      subject,
      messageId,
      date: new Date(this.now()),
      inReplyTo: instruction.messageId,
      references,
      text: `${summary}\n\n-- \nSent by your Tallis assistant. The same result is in your chat.\n`,
      disableFileAccess: true,
      disableUrlAccess: true,
    } as any).compile().build();
    try {
      const { providerId } = await this.sender.sendRaw({ from: this.settings.address, to: [to], raw });
      this.store.putSent({ ...base, messageId, state: "sent", providerId });
      return { state: "sent", messageId };
    } catch (error) {
      const errorCode = errorCodeOf(error);
      const mailId = mail.mailId;
      if (certainlyNotSent(error)) {
        const note = "I could not email the result (the mail service refused it). It is here in the chat.";
        this.store.putSent({ ...base, messageId, state: "failed", note, errorCode });
        return { state: "failed", note, messageId, mailId, errorCode };
      }
      // Unknown: check by Message-ID, never send again.
      const known = await this.sender.lookup?.(messageId).catch(() => "unknown" as const) ?? "unknown";
      if (known === "sent") {
        this.store.putSent({ ...base, messageId, state: "sent" });
        return { state: "sent", messageId };
      }
      const note = known === "not_sent"
        ? "I could not email the result. It is here in the chat."
        : "I am not sure the result email left; I will not send it again. Check your inbox; the result is here in the chat.";
      const state = known === "not_sent" ? "failed" : "unknown";
      this.store.putSent({ ...base, messageId, state, note, errorCode });
      return { state, note, messageId, mailId, errorCode };
    }
  }
}
