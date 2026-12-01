// lane voice-mode (step 1): a request that was spoken is answered aloud, on its own.
//
// Only the jobs this page sent from a voice note are followed (a typed message is never spoken, and nothing replayed
// from history is). For such a job: its first line at once, then the newest progress line each time the voice is free
// (never a backlog: a line that waited is replaced by a newer one), then the result in one or two sentences. A card is
// read out, with the tap it needs: approving is always a tap on the card, never a word (decision 48, at-most-once).
// The switch in the composer turns it off; off means silence. Nothing is kept as audio (decision 53): the words go to
// the speech engine and are gone.
import type { ChatEvent } from "./types.ts";
import { spokenText, speechPieces } from "./voice.ts";
import { runtimeTurnOf } from "./workspace-state.ts";
import { lang, t } from "./i18n.ts";

// The one place a voice is chosen (lane spec 4): the device's own engine now, a better voice later behind the same call.
export interface Speaker {
  speak(text: string, lang: string | null, onEnd: () => void): void;
  stop(): void;
}

export const deviceSpeaker = (): Speaker | null => {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || typeof SpeechSynthesisUtterance !== "function") return null;
  let current: (() => void) | null = null;
  return {
    speak(text, tag, onEnd) {
      const pieces = speechPieces(text);
      const end = () => { if (current === end) { current = null; onEnd(); } };
      current = end;
      pieces.forEach((piece, i) => {
        const utterance = new SpeechSynthesisUtterance(piece);
        if (tag) utterance.lang = tag;
        if (i === pieces.length - 1) utterance.onend = end;
        // A piece that fails drops the rest of this line first, then ends it, so the cancel never reaches the next line
        // (Codex review F4); the dropped pieces' own errors find another line current and do nothing.
        utterance.onerror = () => { if (current !== end) return; current = null; window.speechSynthesis.cancel(); onEnd(); };
        window.speechSynthesis.speak(utterance);
      });
      if (!pieces.length) end();
    },
    stop() { const end = current; current = null; window.speechSynthesis.cancel(); end?.(); },
  };
};

// The result in one or two sentences (the full answer stays on screen).
export function shortResult(markdown: string, most = 280): string {
  const words = spokenText(markdown).replace(/\n+/g, ". ").replace(/\.\s*\./g, ".").trim();
  const sentences = words.match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  let out = "";
  for (const sentence of sentences.slice(0, 2)) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.length > most) break;
    out = next;
  }
  return out || words.slice(0, most);
}

const CARD_KEYS = {
  "linkedin.connect": "chat.action.connect", "linkedin.connect_note": "chat.action.connectNote", "linkedin.message": "chat.action.message",
  "web.other": "chat.action.webOther", "web.upload": "chat.action.webUpload", "mcp.tool": "chat.action.connectedApp", "phone.call": "chat.action.phoneCall",
} as const;

type Line = { text: string; kind: "first" | "progress" | "card" | "result" };

export class VoiceAnswers {
  private readonly jobs = new Set<string>();         // jobs sent by voice from this page
  private readonly runs = new Set<string>();          // their runs
  private readonly jobOfRun = new Map<string, string>();
  private readonly early = new Map<string, ChatEvent[]>(); // a run's events that came before the send's answer named its job
  private readonly heard = new Set<string>();         // runs whose first line was said
  private readonly going = new Set<string>();         // every run started and not ended (a card without a run id)
  private readonly ended = new Set<string>();         // runs that ended: a replayed start never speaks again (Codex F2)
  private queue: Line[] = [];
  private speaking = false;
  on: boolean;
  private readonly speaker: Speaker | null;
  private readonly save: (on: boolean) => void;
  private readonly changed: () => void;

  constructor(speaker: Speaker | null, { on = true, save = () => {}, changed = () => {} }: { on?: boolean; save?: (on: boolean) => void; changed?: () => void } = {}) {
    this.speaker = speaker; this.on = on; this.save = save; this.changed = changed;
  }

  get available(): boolean { return this.speaker !== null; }
  // Something spoken is going on (a line, a line waiting, a spoken request's job): the switch stays in reach (Codex F3).
  get active(): boolean { return this.on && (this.speaking || this.queue.length > 0 || this.runs.size > 0); }

  setOn(on: boolean): void {
    this.on = on;
    this.save(on);
    if (!on) this.stop();
  }

  // A voice note became this job: its answers are spoken from now on (and what of it came already).
  follow(jobId: string): void {
    this.jobs.add(jobId);
    for (const [runId, job] of this.jobOfRun) {
      if (job !== jobId) continue;
      this.runs.add(runId);
      for (const event of this.early.get(runId) ?? []) this.onEvent(event);
      this.early.delete(runId);
    }
  }

  // Undo of a spoken request: it goes quiet.
  forget(jobId: string): void {
    this.jobs.delete(jobId);
    for (const [runId, job] of this.jobOfRun) if (job === jobId) { this.runs.delete(runId); this.heard.delete(runId); }
    this.stop();
  }

  runOf(jobId: string): string | null {
    for (const [runId, job] of this.jobOfRun) if (job === jobId) return runId;
    return null;
  }

  // Stop speaking now (a new voice note, the switch off, Undo).
  stop(): void {
    this.queue = [];
    if (this.speaking) { this.speaking = false; this.speaker?.stop(); }
    this.changed();
  }

  onEvent(event: ChatEvent): void {
    if (event.type === "run_started") {
      if (this.ended.has(event.runId)) return;
      this.jobOfRun.set(event.runId, event.jobId);
      this.going.add(event.runId);
      if (this.jobs.has(event.jobId)) this.runs.add(event.runId);
      else { this.early.set(event.runId, []); this.trimEarly(); }
      return;
    }
    if (event.type === "run_ended" || runtimeTurnOf(event)) { const id = runOf(event); if (id) { this.going.delete(id); this.ended.add(id); } }
    // A card that names no run belongs to the only run going (an older cell); with two going it is not read.
    const runId = runOf(event) ?? (CARDS.has(event.type) && this.going.size === 1 ? [...this.going][0]! : null);
    if (!runId) return;
    if (!this.runs.has(runId)) { this.early.get(runId)?.push(event); return; }
    const line = this.lineOf(event, runId);
    if (line) this.say(line);
    if (event.type === "run_ended" || runtimeTurnOf(event)) { this.runs.delete(runId); this.heard.delete(runId); this.ended.add(runId); this.changed(); }
  }

  private trimEarly(): void {
    while (this.early.size > 20) this.early.delete(this.early.keys().next().value!);
  }

  private lineOf(event: ChatEvent, runId: string): Line | null {
    switch (event.type) {
      case "agent_message": {
        if (runtimeTurnOf(event)) { const text = shortResult(event.text); return text ? { text, kind: "result" } : null; }
        if (event.queue) return null;
        const text = spokenText(event.text).replace(/\s+/g, " ").trim();
        if (!text) return null;
        if (this.heard.has(runId)) return { text, kind: "progress" };
        this.heard.add(runId);
        return { text, kind: "first" };
      }
      case "approval_needed": {
        const key = CARD_KEYS[event.kind as keyof typeof CARD_KEYS];
        const what = key ? t(key) : t("chat.action.other");
        const name = typeof event.targetName === "string" && event.targetName.trim() ? event.targetName.trim() : "";
        return { text: name ? t("voiceMode.cardFor", what, name) : t("voiceMode.card", what), kind: "card" };
      }
      case "help_needed": case "plan_needed": case "site_allow_needed":
        return { text: t("voiceMode.tap"), kind: "card" };
      case "run_ended": {
        const text = shortResult(event.summary);
        return text ? { text, kind: "result" } : null;
      }
      default: return null;
    }
  }

  private say(line: Line): void {
    if (!this.on || !this.speaker) return;
    // Progress waits only as the newest line; a newer line of any kind replaces progress still waiting.
    if (line.kind !== "first") this.queue = this.queue.filter((l) => l.kind !== "progress");
    this.queue.push(line);
    this.next();
  }

  private next(): void {
    if (this.speaking || !this.speaker) return;
    const line = this.queue.shift();
    if (!line) return;
    this.speaking = true;
    this.speaker.speak(line.text, lang() === "es" ? "es-ES" : null, () => {
      if (!this.speaking) return;
      this.speaking = false;
      this.next();
      if (!this.speaking) this.changed();
    });
  }
}

const CARDS = new Set(["approval_needed", "help_needed", "plan_needed", "site_allow_needed"]);
const runOf = (event: ChatEvent): string | null => {
  const runId = (event as { runId?: unknown }).runId;
  return typeof runId === "string" ? runId : null;
};
