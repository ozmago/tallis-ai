// lane phone-calls: Tallis calls a business for you. Three views, phone first (decisions 52, 56):
//   the card: who, the number, the brief in short labelled lines, one Call button (decision 48);
//   the live line: Calling / Ringing / Talking / On hold 2:10 / Ended, with End call, and what is said folded;
//   the result: one line, with what they said folded (an unknown keeps the row's own two answers).
// The card's words are the brief the broker binds (approval_needed.text, its canonical JSON): data, shown as text only.
import { html, nothing } from "lit";
import type { ChatRow } from "./types";
import { locale, t } from "./i18n.ts";

export type CallState = "calling" | "ringing" | "talking" | "on_hold" | "ended";
export interface CallView {
  attemptId: string; proposalId: string; businessName: string; state: CallState; sinceMs: number;
  result?: string; endReason?: string; outcome?: "done" | "not_done" | "unknown";
  agreed?: { time: string; party?: number }; lines: { who: "tallis" | "business"; text: string }[];
}
export interface CardBrief {
  goal: string; window: { day: string; from: string; to: string; timeZone: string }; party?: number; name: string;
  contact?: { phone?: string; email?: string }; moneyLimit?: { amount: number; currency: string }; never: string[]; language: string;
}
export type CallActions = {
  callFor?(proposalId: string): CallView | null;
  callOf?(attemptId: string): CallView | null;
  onEndCall?(attemptId: string): void;
  endingCall?(attemptId: string): boolean;
  transcriptOf?(attemptId: string): { lines: CallView["lines"] } | "loading" | "error" | null;
  onTranscript?(attemptId: string): void;
};

// The brief from the card's text; null when it is not one (an older cell, or a broken card: no Call button then).
export function briefOfCard(text: string | null): CardBrief | null {
  if (!text) return null;
  try {
    const b = JSON.parse(text) as CardBrief;
    if (!b || typeof b.goal !== "string" || typeof b.name !== "string" || !b.window || typeof b.window.day !== "string" || !Array.isArray(b.never)) return null;
    return b;
  } catch { return null; }
}

export const dayWords = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString(locale() ?? "en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
};
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const stateWords = (call: CallView): string => call.state === "on_hold" ? t("call.state.onHold", clock(call.sinceMs))
  : t(({ calling: "call.state.calling", ringing: "call.state.ringing", talking: "call.state.talking", ended: "call.state.ended" } as const)[call.state]);

type ApprovalRow = Extract<ChatRow, { kind: "approval" }>;
type CardActions = CallActions & { blocked: boolean; onAnswer(proposalId: string, answer: "approved" | "rejected"): void };

export function callCard(item: ApprovalRow, actions: CardActions) {
  const brief = briefOfCard(item.text);
  const number = item.target.startsWith("tel:") ? item.target.slice(4) : item.target;
  const expired = Date.now() >= Date.parse(item.expiresAt);
  const disabled = actions.blocked || item.sending !== null || item.sent || expired || !brief;
  const live = actions.callFor?.(item.proposalId) ?? null;
  const rows: [string, string][] = brief ? [
    [t("call.goal"), brief.goal],
    [t("call.when"), `${dayWords(brief.window.day)}, ${brief.window.from}–${brief.window.to}`],
    ...(brief.party !== undefined ? [[t("call.people"), String(brief.party)] as [string, string]] : []),
    [t("call.name"), brief.name],
    [t("call.money"), brief.moneyLimit ? t("call.moneyUpTo", brief.moneyLimit.currency, brief.moneyLimit.amount) : t("call.moneyNone")],
    ...(brief.contact ? [[t("call.shares"), [brief.contact.phone, brief.contact.email].filter(Boolean).join(", ")] as [string, string]] : []),
    ...(brief.never.length ? [[t("call.never"), brief.never.join(" · ")] as [string, string]] : []),
  ] : [];
  return html`<article class="approval-card call-card ${item.answer ? "closed" : ""}" data-proposal=${item.proposalId} data-call-card>
    <h3 class="card-title" data-call-title>${t("call.title", item.targetName ?? t("call.thisBusiness"))}</h3>
    <p class="call-number" data-call-number>${number}</p>
    ${brief ? html`<dl class="call-brief" data-call-brief>${rows.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>` : html`<p class="decision warn">${t("call.unreadable")}</p>`}
    ${live ? liveLine(live, actions) : item.answer ? html`<p class="decision ${item.answer === "approved" ? "ok" : "warn"}" data-call-answer>${t(item.answer === "approved" ? "call.answer.approved" : item.answer === "rejected" ? "call.answer.rejected" : "call.answer.expired")}</p>` : html`
      <p class="card-note" data-call-note>${t("call.note")}</p>
      <div class="approval-actions"><button class="button secondary" data-answer="rejected" ?disabled=${disabled} @click=${() => actions.onAnswer(item.proposalId, "rejected")}>${t("call.no")}</button><button class="button primary" data-answer="approved" ?disabled=${disabled} @click=${() => actions.onAnswer(item.proposalId, "approved")}>${t("call.call")}</button></div>
      ${item.sending ? html`<p class="decision" role="status">${t("call.sending")}</p>` : nothing}
      ${item.error ? html`<p class="decision warn" role="alert">${item.error}</p>` : nothing}
      ${expired ? html`<p class="decision warn">${t("call.expired")}</p>` : nothing}`}
  </article>`;
}

// One line that changes, End call while it goes on, and what is said folded under it.
export function liveLine(call: CallView, actions: CallActions) {
  const going = call.state !== "ended";
  const words = stateWords(call);
  const ending = actions.endingCall?.(call.attemptId) ?? false;
  return html`<div class="call-live ${going ? "going" : "ended"}" role="status" data-call-live=${call.state}>
      <span class="call-dot" aria-hidden="true"></span><strong data-call-state>${words}</strong>
      ${going ? html`<button type="button" class="button secondary small" data-end-call ?disabled=${ending} @click=${() => actions.onEndCall?.(call.attemptId)}>${t(ending ? "call.ending" : "call.end")}</button>` : nothing}
    </div>
    ${call.lines.length ? html`<details class="call-lines" data-call-lines><summary>${t("call.showLive")}</summary>${linesList(call.lines)}</details>` : nothing}`;
}

const linesList = (lines: CallView["lines"]) => html`<ol class="call-transcript">${lines.map((l) => html`<li class=${l.who}><span class="who">${t(l.who === "tallis" ? "call.who.tallis" : "call.who.business")}</span> ${l.text}</li>`)}</ol>`;

// The page's side of the calls: GET /chat/calls once a second while a call may be going on (after a Call tap or an
// approved call card), until every call it knows has ended and a receipt has come; End call; a transcript on demand.
export class CallDesk {
  private calls = new Map<string, CallView>();
  private transcripts = new Map<string, { lines: CallView["lines"] } | "loading" | "error">();
  private ending = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private quiet = 0;
  private readonly o: {
    list(): Promise<CallView[]>; end(attemptId: string): Promise<unknown>; transcript(attemptId: string): Promise<{ lines: CallView["lines"] }>;
    update(): void; everyMs?: number;
  };
  constructor(o: CallDesk["o"]) { this.o = o; }

  watch() {
    this.quiet = 0;
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => { void this.poll(); }, this.o.everyMs ?? 1000);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  private async poll() {
    try {
      const list = await this.o.list();
      for (const c of list) this.calls.set(c.attemptId, c);
      // Stop a few polls after nothing goes on (a call the cell has not started yet shows up within them).
      this.quiet = list.some((c) => c.state !== "ended") ? 0 : this.quiet + 1;
      if (this.quiet >= 5) this.stop();
      this.o.update();
    } catch { /* the next poll tries again */ }
  }

  actions(): CallActions {
    return {
      callFor: (proposalId) => [...this.calls.values()].find((c) => c.proposalId === proposalId) ?? null,
      callOf: (attemptId) => this.calls.get(attemptId) ?? null,
      endingCall: (attemptId) => this.ending.has(attemptId),
      onEndCall: (attemptId) => {
        if (this.ending.has(attemptId)) return;
        this.ending.add(attemptId); this.o.update();
        void this.o.end(attemptId).catch(() => undefined).finally(() => { this.ending.delete(attemptId); this.watch(); });
      },
      transcriptOf: (attemptId) => this.transcripts.get(attemptId) ?? null,
      onTranscript: (attemptId) => {
        if (this.transcripts.has(attemptId)) return;
        this.transcripts.set(attemptId, "loading"); this.o.update();
        void this.o.transcript(attemptId).then((t) => { this.transcripts.set(attemptId, { lines: t.lines }); }, () => { this.transcripts.set(attemptId, "error"); }).finally(() => this.o.update());
      },
    };
  }
}

// The result row: one line; what they said, folded (fetched when opened).
export function callReceipt(item: Extract<ChatRow, { kind: "receipt" }>, actions: CallActions, unknown: unknown) {
  const r = item.receipt;
  const live = actions.callOf?.(r.attemptId) ?? null;
  const result = r.call?.result ?? live?.result ?? "";
  const why = ({ no_answer: "call.why.noAnswer", voicemail: "call.why.voicemail", not_available: "call.why.notAvailable", needs_you: "call.why.needsYou",
    wants_person: r.call?.endReason === "do_not_call" ? "call.why.doNotCall" : "call.why.wantsPerson", later: "call.why.later" } as const)[result as "later"] ?? "call.why.other";
  const head = r.state === "done"
    ? (live?.agreed ? `${t("call.bookedAt", live.agreed.time)}${live.agreed.party ? ` · ${t("call.partyOf", live.agreed.party)}` : ""}` : t("call.booked"))
    : r.state === "unknown" ? t("call.unsure") : t("call.notBooked", t(why));
  const said = actions.transcriptOf?.(r.attemptId) ?? null;
  return html`<article class="outcome call-outcome ${r.state === "done" ? "succeeded" : r.state === "unknown" ? "unknown" : "failed"}" data-receipt=${r.id} data-call-receipt=${r.state}>
    <strong data-call-head>${head}</strong>
    <details class="call-lines" data-call-transcript @toggle=${(e: Event) => { if ((e.currentTarget as HTMLDetailsElement).open && !said) actions.onTranscript?.(r.attemptId); }}>
      <summary>${t("call.showDone")}</summary>
      ${said === "loading" || said === null ? html`<p class="card-note">${t("call.loading")}</p>` : said === "error" ? html`<p class="decision warn">${t("call.loadFailed")}</p>` : linesList(said.lines)}
    </details>
    ${unknown}
  </article>`;
}
