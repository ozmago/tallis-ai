// Voice (lane voice, contract 7u): POST /chat/transcribe turns the customer's held voice note into text for the box.
//
// - The chat sends 16 kHz mono 16-bit WAV (it resamples in the browser, so every phone sends the same thing); the cell
//   checks the header, refuses a note over VOICE_MAX_SECONDS, and asks the gateway through the agent host's
//   transcribeVoice (the cell's own model key; zero-data-retention providers only, whatever the cell's policy for other
//   calls: Codex review F4).
// - Decision 53: the audio is never written to disk. It is read into memory, sent, and its buffer is zeroed as soon as
//   the gateway answers (or fails). The words go back to the customer only: no event, no job, no broker, no Jev.
// - Money: a used-up plan is refused before any call, and one note at a time per cell (429 busy: Codex review F2, so
//   parallel notes cannot pass one plan check together). Each note's cost is one line in
//   conversations/summary-usage.jsonl ({ at, kind: "voice", usd, seconds }, no words), which the plan meter counts:
//   the gateway's own cost for every call started, or the measured price when it does not say or the calls failed
//   (a failed call may still be billed: Codex review F3).
// - A body over the limit, or one that takes longer than VOICE_READ_MS, is cut off at once (Codex review F5); what was
//   read is zeroed however the read ends (F6).
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { SUMMARY_USAGE_FILE } from "./chat-summary.mjs";

export const VOICE_ROUTE = "/chat/transcribe";
export const VOICE_MAX_SECONDS = 120;            // contract 7u (the test holds them equal)
export const isVoiceRoute = (pathname) => pathname === VOICE_ROUTE;
// 16 kHz mono 16-bit: 32,000 bytes a second, the header and a little room for extra chunks.
export const VOICE_MAX_BYTES = 44 + VOICE_MAX_SECONDS * 32_000 + 4096;
// The price of one call for a second of speech when the gateway does not say (measured 2026-10-13: $0.000018 for 5.4 s
// with whisper-large-v3-turbo; rounded up).
export const VOICE_USD_PER_SECOND = 0.000004;
export const VOICE_READ_MS = 30_000;
const working = new WeakSet();                   // agent hosts with a note being turned into text

// The length of a PCM WAV note (16-bit, 1 or 2 channels, 8 to 48 kHz), or null when it is not one or is empty.
export function wavInfo(bytes) {
  if (!bytes || bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE") return null;
  let byteRate = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString("latin1", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > bytes.length) return null;
      const format = bytes.readUInt16LE(body), channels = bytes.readUInt16LE(body + 2), rate = bytes.readUInt32LE(body + 4), bits = bytes.readUInt16LE(body + 14);
      if (format !== 1 || bits !== 16 || channels < 1 || channels > 2 || rate < 8000 || rate > 48000) return null;
      byteRate = rate * channels * 2;
    } else if (id === "data") {
      if (!byteRate) return null;
      const data = Math.min(size, bytes.length - body);
      const seconds = Math.round((data / byteRate) * 10) / 10;
      return seconds > 0 ? { seconds } : null;
    }
    at = body + size + (size % 2);
  }
  return null;
}

// The body into memory, at most VOICE_MAX_BYTES and VOICE_READ_MS; the pieces read are zeroed however it ends.
async function readAudio(request) {
  const chunks = [];
  let size = 0;
  const deadline = setTimeout(() => request.destroy(new Error("the upload took too long")), VOICE_READ_MS);
  try {
    for await (const chunk of request) {
      size += chunk.length;
      chunks.push(chunk);
      if (size > VOICE_MAX_BYTES) return { audio: null, over: true };
    }
    return { audio: Buffer.concat(chunks), over: false };
  } finally {
    clearTimeout(deadline);
    for (const chunk of chunks) chunk.fill(0);
  }
}

// A refusal before the whole body is read: the answer, then the connection ends, so nothing more is taken in.
function refuse(request, response, send, status, value) {
  response.setHeader("connection", "close");
  response.once("finish", () => request.destroy());
  send(response, status, value);
}

export function chargeVoice(stateRoot, { usd, seconds }, now = Date.now) {
  const dir = join(stateRoot, "conversations");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendFileSync(join(dir, SUMMARY_USAGE_FILE), `${JSON.stringify({ at: new Date(now()).toISOString(), kind: "voice", usd, seconds })}\n`, { mode: 0o600 });
}

// deps: host (ready, stateRoot, planStatus(), transcribeVoice(audio)), send(response, status, value), now, warn, and
// charge({ usd, seconds }) (default: the usage line under host.stateRoot; the chat's mock passes its own).
export async function voiceRoute(request, response, { host, send, now = Date.now, warn = () => {}, charge = (cost) => chargeVoice(host.stateRoot, cost, now) }) {
  if (request.method !== "POST") { refuse(request, response, send, 405, { error: "method not allowed" }); return; }
  const type = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "audio/wav" && type !== "audio/x-wav" && type !== "audio/wave") { refuse(request, response, send, 400, { code: "bad_audio" }); return; }
  if (!host?.ready || typeof host.transcribeVoice !== "function") { refuse(request, response, send, 503, { error: "the agent is not ready" }); return; }
  if (host.planStatus?.()?.blocked) { refuse(request, response, send, 402, { code: "plan_limit" }); return; }
  if (working.has(host)) { refuse(request, response, send, 429, { code: "busy" }); return; }
  working.add(host);
  let audio = null;
  try {
    const read = await readAudio(request);
    audio = read.audio;
    if (read.over) { refuse(request, response, send, 413, { code: "too_long" }); return; }
    const info = wavInfo(audio);
    if (!info) { send(response, 400, { code: "bad_audio" }); return; }
    if (info.seconds > VOICE_MAX_SECONDS) { send(response, 413, { code: "too_long" }); return; }
    // The upload may take a while: the plan is asked again just before the call (Codex review 2, F2).
    if (host.planStatus?.()?.blocked) { send(response, 402, { code: "plan_limit" }); return; }
    const estimate = (calls) => Math.round(info.seconds * VOICE_USD_PER_SECOND * calls * 1e9) / 1e9;
    let heard;
    try {
      heard = await host.transcribeVoice(audio);
    } catch (error) {
      // Every call started may be billed, except the one a used-up key or a refusal answered (Codex review 2, F1).
      const calls = Number.isInteger(error?.calls) ? error.calls : 1;
      const billed = error?.failure === "down" ? calls : Math.max(0, calls - 1);
      if (billed > 0) charge({ usd: estimate(billed), seconds: info.seconds });
      warn(`voice: the transcription failed (${error?.failure ?? "error"})`);
      send(response, 502, { code: "unavailable" });
      return;
    }
    charge({ usd: Number.isFinite(heard.usd) ? heard.usd : estimate(Math.max(1, heard.calls ?? 1)), seconds: info.seconds });
    send(response, 200, { text: heard.text, seconds: info.seconds });
  } finally {
    audio?.fill(0);
    working.delete(host);
  }
}
