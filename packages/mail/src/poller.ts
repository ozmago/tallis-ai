// The pull loop: list this tenant's prefix, take each message, check and store it on the tenant's
// volume, hand it on, and only then delete it from S3. A message is deleted from S3 only after its
// record is on disk, so a crash or an offline cell loses nothing: S3 keeps it (3 days) and the next
// tick takes it again (test 16). The mail id comes from the S3 key, so taking it twice is harmless.
import type { MailBucket } from "./aws.ts";
import { processMail, type MailSettings } from "./process.ts";
import type { Resolver } from "./auth.ts";
import { MailStore, mailIdFor, type MailRecord } from "./store.ts";
import type { PendingProof } from "./settings.ts";

export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
export const MAX_PER_HOUR = 60;
export const SES_SETUP_OBJECT = "AMAZON_SES_SETUP_NOTIFICATION";

export interface PollerOptions {
  bucket: MailBucket;
  prefix: string;
  store: MailStore;
  settings: MailSettings;
  resolver?: Resolver;
  now?: () => number;
  // A new record (not a duplicate). Called again on the next tick until it returns true, so an
  // instruction waits while a run is active, and a crash between store and hand-on loses nothing.
  onRecord: (record: MailRecord) => Promise<boolean> | boolean;
  onNote: (text: string) => void;
  maxPerHour?: number;
  maxBytes?: number;
  proofs?: () => PendingProof[];   // 7d: the settings' pending proofs, read for each message
}

export interface TickResult { taken: number; duplicates: number; skipped: number; waiting: number; failed: number }

export class MailPoller {
  private o: PollerOptions;
  private running: Promise<TickResult> | null = null;

  constructor(options: PollerOptions) {
    if (!options.prefix.endsWith("/") || options.prefix.length < 2) throw new Error("the mail prefix must end with /");
    this.o = options;
  }

  // One pass; a second call while one runs joins it.
  tick(): Promise<TickResult> {
    if (!this.running) this.running = this.pass().finally(() => { this.running = null; });
    return this.running;
  }

  private async deliverPending(): Promise<void> {
    for (const record of this.o.store.records()) {
      if (record.dispatch !== "pending") continue;
      if (await this.o.onRecord(record)) this.o.store.update(record.mailId, { dispatch: "done" });
    }
  }

  private async pass(): Promise<TickResult> {
    const { bucket, prefix, store } = this.o;
    const now = this.o.now ?? Date.now;
    const maxBytes = this.o.maxBytes ?? MAX_MESSAGE_BYTES;
    const result: TickResult = { taken: 0, duplicates: 0, skipped: 0, waiting: 0, failed: 0 };
    store.purge();
    await this.deliverPending();
    const objects = (await bucket.list(prefix)).filter((o) => o.key.startsWith(prefix) && o.key.length > prefix.length);
    let budget = (this.o.maxPerHour ?? MAX_PER_HOUR) - store.takenSince(3600_000);
    for (const object of objects) {
      const mailId = mailIdFor(prefix, object.key);
      if (object.key.slice(prefix.length) === SES_SETUP_OBJECT || store.has(mailId)) {
        await bucket.delete(object.key).catch(() => undefined);
        continue;
      }
      if (budget <= 0) { result.waiting++; continue; }
      budget--;
      if (object.size > maxBytes) {
        store.recordSkip();
        await bucket.delete(object.key).catch(() => undefined);
        this.o.onNote(`A mail over ${Math.round(maxBytes / 1024 / 1024)} MB arrived and was deleted unread.`);
        result.skipped++;
        continue;
      }
      try {
        const raw = await bucket.get(object.key);
        if (raw.length > maxBytes) throw new Error("the message grew over the limit");
        const processed = await processMail(raw, object.key, mailId, {
          settings: this.o.settings, store, now, ...(this.o.resolver ? { resolver: this.o.resolver } : {}),
          ...(this.o.proofs ? { proofs: this.o.proofs() } : {}),
        });
        if (processed.duplicate) {
          result.duplicates++;
        } else {
          store.save(processed.record, processed.raw);
          if (processed.messageId) store.markSeen(processed.messageId);
          if (await this.o.onRecord(processed.record)) store.update(mailId, { dispatch: "done" });
          result.taken++;
        }
        await bucket.delete(object.key).catch(() => undefined);
      } catch {
        // Left in S3 for the next tick; the error text may quote the message, so it is not kept.
        result.failed++;
      }
    }
    return result;
  }
}
