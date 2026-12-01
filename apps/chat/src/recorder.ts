// debug-replay: records this chat page (never the live screen, which is its own page) with rrweb, so the
// Tallis team can replay a tester's session to fix bugs. Only when the cell's config says recordSessions:
// true (GET /recording); the recorder's code is a separate chunk loaded only then. Every input is masked
// (passwords too), mouse moves are not recorded, scrolls and inputs are sampled; events go in batches to
// the customer's own cell (POST /recording), never to an outside service.
import { t } from "./i18n.ts";

export const CONSENT_LINE = () => t("recorder.consent");

export const FLUSH_MS = 10_000;
export const MAX_BATCH_BYTES = 256 * 1024;
// keepalive requests (when the page is hidden or closed) may carry at most 64 KB in all.
const KEEPALIVE_BYTES = 60 * 1024;

export type RecordedEvent = { type: number; timestamp: number; [key: string]: unknown };
export type RecordFn = (options: Record<string, unknown> & { emit: (event: RecordedEvent) => void }) => (() => void) | undefined;
type Sink = { recordingStatus(): Promise<{ on: boolean }>; sendRecording(batch: { session: string; seq: number; events: unknown[] }, keepalive?: boolean): Promise<number> };

export const RECORD_OPTIONS = Object.freeze({
  maskAllInputs: true,
  maskInputOptions: { password: true },
  sampling: {
    mousemove: false,
    mouseInteraction: { MouseUp: false, MouseDown: false, Click: true, ContextMenu: false, DblClick: false, Focus: false, Blur: false, TouchStart: false, TouchEnd: false },
    scroll: 500,
    media: 1000,
    input: "last",
  },
  recordCanvas: false,
  collectFonts: false,
  inlineImages: false,
  recordCrossOriginIframes: false,
  slimDOMOptions: "all",
  blockSelector: "[data-no-record]",
});

// Statuses after which this page records nothing more: the session ended, recording was turned off, or
// the cell's recording space is full.
const FINAL = new Set([401, 403, 404, 507]);

export class RecordingBatcher {
  readonly session: string;
  private events: RecordedEvent[] = [];
  private bytes = 0;
  private seq = 0;
  stopped = false;
  private sink: Pick<Sink, "sendRecording">;
  private maxBatchBytes: number;
  private onFinal: () => void;
  constructor(sink: Pick<Sink, "sendRecording">, session: string, maxBatchBytes = MAX_BATCH_BYTES, onFinal: () => void = () => {}) {
    this.sink = sink; this.session = session; this.maxBatchBytes = maxBatchBytes; this.onFinal = onFinal;
  }

  push(event: RecordedEvent) {
    if (this.stopped) return;
    this.events.push(event);
    this.bytes += JSON.stringify(event).length;
    if (this.bytes >= this.maxBatchBytes) void this.flush();
  }

  // Sends what is buffered as one batch. A lost batch is dropped, never retried: recording is best effort.
  async flush(keepalive = false): Promise<void> {
    if (this.stopped || this.events.length === 0) return;
    const batch = { session: this.session, seq: this.seq++, events: this.events };
    const small = this.bytes <= KEEPALIVE_BYTES;
    this.events = []; this.bytes = 0;
    try {
      const status = await this.sink.sendRecording(batch, keepalive && small);
      if (FINAL.has(status)) this.stop();
    } catch { /* dropped */ }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true; this.events = []; this.bytes = 0;
    this.onFinal();
  }
}

export function newRecordingSession(randomId: () => string = () => crypto.randomUUID()): string {
  return `rec_${randomId().replaceAll("-", "")}`;
}

// Starts recording when the cell says so. Returns the stop function, or null when recording is off.
export async function startRecording(sink: Sink, {
  load = async () => (await import("@rrweb/record")).record as unknown as RecordFn,
  win = globalThis.window as Pick<Window, "addEventListener" | "removeEventListener">,
  doc = globalThis.document as Pick<Document, "visibilityState">,
  flushMs = FLUSH_MS,
  session = newRecordingSession(),
}: { load?: () => Promise<RecordFn>; win?: Pick<Window, "addEventListener" | "removeEventListener">; doc?: Pick<Document, "visibilityState">; flushMs?: number; session?: string } = {}): Promise<(() => void) | null> {
  if (!(await sink.recordingStatus()).on) return null;
  const record = await load();
  let stopRecord: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | null = null;
  const onHidden = () => { if (doc.visibilityState === "hidden") void batcher.flush(true); };
  const onPageHide = () => { void batcher.flush(true); };
  const teardown = () => {
    stopRecord?.(); stopRecord = undefined;
    if (timer !== null) { clearInterval(timer); timer = null; }
    win.removeEventListener("visibilitychange", onHidden); win.removeEventListener("pagehide", onPageHide);
  };
  const batcher = new RecordingBatcher(sink, session, MAX_BATCH_BYTES, teardown);
  stopRecord = record({ ...RECORD_OPTIONS, emit: (event) => batcher.push(event) }) ?? undefined;
  timer = setInterval(() => { void batcher.flush(); }, flushMs);
  win.addEventListener("visibilitychange", onHidden);
  win.addEventListener("pagehide", onPageHide);
  return () => {
    if (batcher.stopped) return;
    stopRecord?.(); stopRecord = undefined;
    void batcher.flush().finally(() => batcher.stop());
  };
}
