// lane voice (contract 7u): the composer's microphone and an answer's speaker button.
//
// Hold the microphone to talk; let go and the words are sent as the request (lane voice-mode: no edit step; Undo on the
// message for a few seconds puts them back in the box). When the chat the note was made in is no longer open, or words
// were typed meanwhile, they land in that chat's box instead, to Send by hand. A quick tap starts a note that
// a second tap on Stop ends (for a keyboard, and for a phone's first microphone question, which ends the hold). The
// microphone shows only while the box is empty, in Send's place (phone first: the row keeps its width).
import { html, nothing } from "lit";
import { icon } from "./view-common";
import { canRecord, canSpeak, MAX_SECONDS, speak, spokenText, stopSpeaking, VoiceNote } from "./voice";
import { t } from "./i18n.ts";

const HOLD_MS = 350;                     // shorter than this is a tap: the note goes on until Stop
export type VoicePhase = "idle" | "starting" | "recording" | "turning";
export interface VoiceView { phase: VoicePhase; held: boolean; seconds: number; error: string }
export interface VoiceActions { onVoiceDown(): void; onVoiceUp(): void; onVoiceStop(): void; onVoiceCancel(): void }

type Host = {
  update(): void;
  transcribe(wav: Blob): Promise<{ text: string }>;
  box(): string;                         // the chat whose box the words go to
  draft(box: string): string;
  setDraft(box: string, text: string): void;
  sendSpoken(text: string): void;        // lane voice-mode: the words go as the request of the chat open now
  quiet(): void;                         // lane voice-mode: a new note stops any spoken answer (and what waits)
};
const errorStatus = (error: unknown): number => Number((error as { status?: unknown })?.status) || 0;

export class VoiceComposer {
  readonly available = canRecord();
  private phase: VoicePhase = "idle";
  private held = false;
  private pressedAt = 0;
  private note: VoiceNote | null = null;
  private error = "";
  private ticker: ReturnType<typeof setInterval> | null = null;
  private box = "";                         // the chat the note is made in
  private readonly host: Host;
  constructor(host: Host) { this.host = host; }

  view(): VoiceView | null {
    return this.available ? { phase: this.phase, held: this.held, seconds: Math.floor(this.note?.seconds ?? 0), error: this.error } : null;
  }
  actions(): VoiceActions {
    return { onVoiceDown: () => { void this.down(); }, onVoiceUp: () => this.up(), onVoiceStop: () => { void this.finish(); }, onVoiceCancel: () => this.cancel() };
  }

  private async down(): Promise<void> {
    if (this.phase !== "idle") return;
    this.host.quiet();
    stopSpeaking();
    this.error = "";
    this.phase = "starting";
    this.held = true;
    this.pressedAt = Date.now();
    this.box = this.host.box();
    const note = new VoiceNote(() => { void this.finish(); });
    this.note = note;
    this.host.update();
    try {
      await note.start();
    } catch (error) {
      if (this.note !== note) return;
      this.note = null;
      this.phase = "idle";
      this.held = false;
      const name = (error as { name?: string })?.name;
      this.error = name === "NotAllowedError" || name === "SecurityError" ? t("voice.allowMic") : t("voice.noMic");
      this.host.update();
      return;
    }
    if (this.note !== note) return;            // cancelled while the browser asked
    this.phase = "recording";
    this.ticker = setInterval(() => this.host.update(), 250);
    // Let go before the microphone was ready (the browser's question took the hold): Stop ends it.
    if (!this.held) this.pressedAt = 0;
    this.host.update();
  }

  private up(): void {
    if (!this.held) return;
    this.held = false;
    if (this.phase === "recording" && this.pressedAt && Date.now() - this.pressedAt >= HOLD_MS) { void this.finish(); return; }
    this.host.update();                         // a tap: the note goes on until Stop
  }

  private cancel(): void {
    this.note?.cancel();
    this.reset();
    this.host.update();
  }

  private reset(): void {
    this.note = null;
    this.phase = "idle";
    this.held = false;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  private async finish(): Promise<void> {
    const note = this.note;
    if (!note || this.phase !== "recording") return;
    const wav = note.stop();
    const box = this.box;
    this.reset();
    if (!wav) { this.host.update(); return; }
    this.phase = "turning";
    this.host.update();
    try {
      const { text } = await this.host.transcribe(new Blob([wav], { type: "audio/wav" }));
      wav.fill(0);
      if (!text.trim()) this.error = t("voice.nothingHeard");
      else {
        const draft = this.host.draft(box);
        if (box === this.host.box() && !draft.trim()) this.host.sendSpoken(text.trim());
        else this.host.setDraft(box, draft.trim() ? `${draft.replace(/\s+$/, "")} ${text.trim()}` : text.trim());
      }
    } catch (error) {
      wav.fill(0);
      const status = errorStatus(error);
      this.error = status === 402 ? t("voice.planUsed") : status === 413 ? t("voice.tooLong", MAX_SECONDS / 60) : t("voice.notText");
    }
    this.phase = "idle";
    this.host.update();
  }
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

// The box's place while a note is made: Cancel, the dot and the time, or the words being written.
export function voiceStrip(voice: VoiceView, actions: VoiceActions) {
  if (voice.phase === "idle") return null;
  const turning = voice.phase === "turning";
  return html`<div class="voice-strip" data-voice-strip=${voice.phase} role="status">
    ${turning ? nothing : html`<button type="button" class="attach-button voice-cancel" data-voice-cancel aria-label=${t("voice.cancelRecording")} title=${t("common.cancel")} @click=${() => actions.onVoiceCancel()}>${icon("x", 18)}</button>`}
    ${turning ? html`<span class="spinner" aria-hidden="true"></span><span>${t("voice.writing")}</span>`
      : html`<span class="voice-dot" aria-hidden="true"></span><span data-voice-time>${clock(voice.seconds)}</span><span class="voice-hint">${voice.held ? t("voice.release") : ""}</span>`}
  </div>`;
}

// The last slot of the composer row: the microphone (hold to talk), or Stop while a tapped note records.
export function voiceButton(voice: VoiceView, actions: VoiceActions, disabled: boolean) {
  if (voice.phase === "recording" && !voice.held) {
    return html`<button type="button" class="send-button voice-stop" data-voice-stop aria-label=${t("voice.stopRecording")} title=${t("voice.stop")} @click=${() => actions.onVoiceStop()}>${icon("square", 16)}</button>`;
  }
  const busy = voice.phase === "turning" || voice.phase === "starting";
  return html`<button type="button" class="send-button voice-mic ${voice.phase === "recording" ? "recording" : ""}" data-voice-mic aria-label=${t("voice.hold")} title=${t("voice.hold")}
    ?disabled=${disabled || voice.phase === "turning"} aria-busy=${busy ? "true" : "false"}
    @pointerdown=${(event: PointerEvent) => { if (event.button !== 0) return; event.preventDefault(); (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId); actions.onVoiceDown(); }}
    @pointerup=${() => actions.onVoiceUp()} @pointercancel=${() => actions.onVoiceUp()}
    @keydown=${(event: KeyboardEvent) => { if ((event.key === "Enter" || event.key === " ") && !event.repeat) { event.preventDefault(); actions.onVoiceDown(); actions.onVoiceUp(); } }}
    @contextmenu=${(event: Event) => event.preventDefault()}>${icon("mic", 19)}</button>`;
}

// lane voice-mode: the composer's switch for spoken answers (to spoken requests only; typed ones are never spoken).
export function speakSwitch(on: boolean, onToggle: () => void) {
  // Two templates, not one with a changing icon: the icon library replaces the <i> once, so a new state needs new nodes.
  if (on) return html`<button type="button" class="speak-switch on" data-speak-switch aria-pressed="true" aria-label=${t("voiceMode.speakOn")} title=${t("voiceMode.speakOn")}
    @click=${() => onToggle()}>${icon("volume-2", 18)}</button>`;
  return html`<button type="button" class="speak-switch" data-speak-switch aria-pressed="false" aria-label=${t("voiceMode.speakOff")} title=${t("voiceMode.speakOff")}
    @click=${() => onToggle()}>${icon("volume-x", 18)}</button>`;
}

// Read aloud: one button under an answer. Tap reads it with the device's own voice; tap again stops.
export function speakButton(text: string) {
  if (!canSpeak()) return nothing;
  return html`<button type="button" class="icon-button speak-answer" data-speak-answer aria-label=${t("voice.readAloud")} title=${t("voice.readAloud")}
    @click=${(event: Event) => {
      const button = event.currentTarget as HTMLButtonElement;
      if (button.dataset.speaking === "yes") { stopSpeaking(); return; }
      const words = spokenText(text);
      if (!words) return;
      speak(words, () => { delete button.dataset.speaking; button.title = t("voice.readAloud"); button.setAttribute("aria-label", t("voice.readAloud")); });
      button.dataset.speaking = "yes";
      button.title = t("voice.stopReading");
      button.setAttribute("aria-label", t("voice.stopReading"));
    }}>${icon("volume-2", 14)}</button>`;
}
