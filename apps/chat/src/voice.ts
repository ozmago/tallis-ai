// lane voice (contract 7u): hold to talk, and read aloud.
//
// Hold to talk: the microphone's sound is taken as plain samples (Web Audio; MediaRecorder's formats differ between
// phones), turned into 16 kHz mono 16-bit WAV here, and sent to the customer's own cell, which answers its words. The
// recording lives in this page's memory until it is sent, and is dropped then (decision 53). A note stops by itself
// at MAX_SECONDS.
//
// Read aloud: the device's own speech engine (speechSynthesis). Nothing leaves the device; one answer at a time.

import { lang } from "./i18n.ts";

export const MAX_SECONDS = 120;           // contract 7u VOICE_MAX_SECONDS
export const RATE = 16_000;

// Linear resampling to 16 kHz (speech needs nothing above 8 kHz; the gateway resamples to 16 kHz anyway).
export function downsample(samples: Float32Array, fromRate: number, toRate = RATE): Float32Array {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    // The mean of the source samples this one covers: a cheap low-pass against aliasing.
    const start = Math.floor(i * ratio), end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j]!;
    out[i] = sum / (end - start);
  }
  return out;
}

// 16-bit PCM WAV, mono.
export function encodeWav(samples: Float32Array, rate = RATE): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return bytes;
}

export const canRecord = (): boolean => typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia)
  && typeof (globalThis as { AudioContext?: unknown }).AudioContext === "function";

// One voice note. start() asks for the microphone (the browser asks the customer the first time); stop() gives the
// WAV; cancel() drops it. Either ends the microphone at once.
export class VoiceNote {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private node: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private length = 0;
  private ended = false;
  private readonly onFull: () => void;
  constructor(onFull: () => void) { this.onFull = onFull; }

  // Call it from the press itself: the AudioContext is made and resumed before the first wait, inside the tap (Safari
  // on a phone keeps a context made later suspended).
  async start(): Promise<void> {
    const context = new AudioContext();
    this.context = context;
    const resumed = context.resume().catch(() => {});
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      this.release();
      throw error;
    }
    if (this.ended) { for (const t of stream.getTracks()) t.stop(); return; }
    this.stream = stream;
    // Any failure from here on lets the microphone go before it is reported (Codex review F7).
    try {
      await resumed;
      if (this.ended) return;
      const source = context.createMediaStreamSource(stream);
      // ScriptProcessorNode is old but works on every phone browser, and needs no module (an AudioWorklet's module
      // would need its own script file under this page's CSP).
      const node = context.createScriptProcessor(4096, 1, 1);
      this.node = node;
      const limit = MAX_SECONDS * context.sampleRate;
      node.onaudioprocess = (event) => {
        if (this.ended) return;
        const input = event.inputBuffer.getChannelData(0);
        const room = limit - this.length;
        this.chunks.push(new Float32Array(input.subarray(0, Math.max(0, Math.min(input.length, room)))));
        this.length += Math.min(input.length, room);
        if (this.length >= limit) this.onFull();
      };
      source.connect(node);
      node.connect(context.destination);       // a processor runs only while connected; it writes silence
    } catch (error) {
      this.release();
      throw error;
    }
  }

  get seconds(): number { return this.context ? this.length / this.context.sampleRate : 0; }

  stop(): Uint8Array<ArrayBuffer> | null {
    const rate = this.context?.sampleRate ?? RATE;
    const all = new Float32Array(this.length);
    let at = 0;
    for (const c of this.chunks) { all.set(c, at); at += c.length; }
    this.release();
    return all.length ? encodeWav(downsample(all, rate)) : null;
  }

  cancel(): void { this.release(); }

  private release(): void {
    this.ended = true;
    if (this.node) this.node.onaudioprocess = null;
    try { this.node?.disconnect(); } catch { /* already gone */ }
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    void this.context?.close().catch(() => {});
    this.stream = null; this.context = null; this.node = null;
    for (const c of this.chunks) c.fill(0);
    this.chunks = []; this.length = 0;
  }
}

// What is read aloud: the answer's words without the marks (links read as their words, bare addresses left out).
export function spokenText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<?https?:\/\/[^\s)>]+>?/g, "")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+])\s+/gm, "")
    .replace(/^\s*\|?[-:| ]+\|[-:| ]*$/gm, "")
    .replace(/[ \t]*\|[ \t]*/g, ", ")
    .replace(/^, |, $/gm, "")
    .replace(/(\*\*|__|\*|`|~~)/g, "")
    .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, "$1$2")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

// Read aloud. speak() stops whatever is reading and reads this text; stopSpeaking() stops. onEnd runs when it ends.
// In Spanish the voice is a Spanish one (Spain first); English keeps the device's default voice.
const speechLang = (): string | null => (lang() === "es" ? "es-ES" : null);
export const canSpeak = (): boolean => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function";
let speakingEnd: (() => void) | null = null;
// Sentences in pieces of at most 200 characters: Chrome stops a long utterance after about 15 s without a word.
export function speechPieces(text: string, most = 200): string[] {
  const pieces: string[] = [];
  for (const sentence of text.match(/[^.!?\n]+[.!?]*\s*|\n+/g) ?? []) {
    const words = sentence.trim();
    if (!words) continue;
    const last = pieces.at(-1);
    if (last !== undefined && last.length + 1 + words.length <= most) pieces[pieces.length - 1] = `${last} ${words}`;
    else for (let at = 0; at < words.length; at += most) pieces.push(words.slice(at, at + most));
  }
  return pieces;
}
// lane voice-mode: what else must go quiet when an answer is read on a tap (the spoken answers to a spoken request).
export const readAloudHooks: { before: (() => void) | null } = { before: null };
export function speak(text: string, onEnd: () => void): void {
  readAloudHooks.before?.();
  stopSpeaking();
  const pieces = speechPieces(text);
  const end = () => { if (speakingEnd === end) { speakingEnd = null; onEnd(); } };
  speakingEnd = end;
  pieces.forEach((piece, i) => {
    const utterance = new SpeechSynthesisUtterance(piece);
    const tag = speechLang();
    if (tag) utterance.lang = tag;
    if (i === pieces.length - 1) utterance.onend = end;
    // A piece that fails ends the whole reading: the pieces after it are dropped too (Codex review 2, F4).
    utterance.onerror = () => { if (speakingEnd === end) { end(); window.speechSynthesis.cancel(); } };
    window.speechSynthesis.speak(utterance);
  });
  if (!pieces.length) end();
}
export function stopSpeaking(): void {
  const end = speakingEnd;
  if (canSpeak()) window.speechSynthesis.cancel();
  end?.();                                  // once: end() clears itself, also when cancel() already ended it
}
