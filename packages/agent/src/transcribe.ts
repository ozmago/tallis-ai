// Voice (lane voice, contract 7u): one speech-to-text request through the model gateway, the OpenAI-compatible
// POST {baseUrl}/audio/transcriptions (multipart: model, file, and OpenRouter's provider routing as a JSON field).
// Measured 2026-10-13 on OpenRouter with the capped test key: openai/whisper-large-v3-turbo under "zdr" (Groq or
// DeepInfra) turned 10.8 s of speech into the right words in 1.5 s for $0.00004; a small Whisper in the cell was slower
// and worse (lane report). The data policy is the cell's, as for every model call: a model without a matching provider
// is refused (OpenRouter 404), never served elsewhere.
import { creditRefusal, providerPolicy, type ModelDataPolicy, type ModelRoute } from "./model.ts";

export const DEFAULT_VOICE_MODEL_ID = "openai/whisper-large-v3-turbo";
const TIMEOUT_MS = 15_000;
// Two calls at once, a third at 1.5 s if neither answered (2026-10-13 on a 10 s note, 10 runs each: one call alone 0.8
// to 25 s; two at once and a third at 2.5 s, median 1.4 s, max 4.9 s; a third at 1.5 s, median 1.1 s, max 1.7 s).
// Each call costs about $0.00003 for 10 s of speech.
const SCHEDULE = [0, 0, 1_500];

export interface TranscribeInput {
  baseUrl: string;
  via?: string;                    // the cell's key proxy, when calls go there (baseUrl still names the provider)
  key?: () => string;
  route?: () => ModelRoute;         // where each call goes and its key, read together (model.ts); else via and key
  audio: Uint8Array;               // WAV bytes
  modelId?: string;
  dataPolicy?: ModelDataPolicy;
  // Refuse a gateway on which the data policy cannot be asked for (only OpenRouter takes it): the audio never leaves
  // without it (Codex review 2, F3). Off only for a test gateway.
  requirePolicy?: boolean;
  timeoutMs?: number;
  schedule?: readonly number[];    // when each call starts (ms after the first); at most this many calls
  fetchImpl?: typeof fetch;
}
export interface Transcript {
  text: string;
  usd: number | null;              // the gateway's own cost, times the calls made; null when it does not say
  calls: number;                   // the calls started (each may be billed)
}
// credit: the key or account has no money left; down: the gateway or provider failed (or timed out); refused: the
// gateway refused the request (no provider under the data policy, a bad file).
export class TranscribeError extends Error {
  readonly failure: "credit" | "down" | "refused";
  calls = 1;                       // the calls started before it failed (each may be billed)
  constructor(message: string, failure: "credit" | "down" | "refused") { super(message); this.name = "TranscribeError"; this.failure = failure; }
}

// At most two calls (a transcription changes nothing anywhere, so a second one is safe): the second starts when the
// first fails on the network or with a 5xx, or when the first has not answered after hedgeMs (measured 2026-10-13: every
// ZDR provider answers the 5 s fixture in 0.8 to 2 s mostly, but now and then in 6 to 25 s, and the box is waiting).
// The first answer wins and the other call is cancelled. A used-up key or a refusal ends it at once.
export async function transcribe(input: TranscribeInput): Promise<Transcript> {
  const baseUrl = input.baseUrl.replace(/\/$/, "");
  const fixed = input.via ?? input.baseUrl;
  const key = input.key;
  if (!input.route && !key) throw new Error("transcribe needs a key or a route");
  const routeOf = input.route ?? (() => ({ via: fixed, key: key!() }));
  const fetchImpl = input.fetchImpl ?? fetch;
  const form = new FormData();
  form.set("model", input.modelId ?? DEFAULT_VOICE_MODEL_ID);
  const routing = providerPolicy(baseUrl, input.dataPolicy ?? "zdr");
  if (!routing.provider && input.requirePolicy) {
    const refused = new TranscribeError("this gateway cannot be asked for zero data retention", "refused");
    refused.calls = 0;
    throw refused;
  }
  if (routing.provider) form.set("provider", JSON.stringify(routing.provider));
  form.set("file", new Blob([input.audio as Uint8Array<ArrayBuffer>], { type: "audio/wav" }), "note.wav");
  const timeoutMs = input.timeoutMs ?? TIMEOUT_MS;
  const stops: AbortController[] = [];

  const call = async (): Promise<Transcript> => {
    const stop = new AbortController();
    stops.push(stop);
    let res: Response;
    let text: string;
    try {
      const route = routeOf();
      res = await fetchImpl(`${route.via.replace(/\/$/, "")}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${route.key}`, "X-Title": "Tallis" },
        body: form,
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]),
      });
      text = await res.text();
    } catch (error) {
      throw new TranscribeError(`network: ${(error as Error).message}`, "down");
    }
    if (creditRefusal(res.status, text)) throw new TranscribeError(`HTTP ${res.status}: ${text.slice(0, 300)}`, "credit");
    if (res.status === 429 || res.status >= 500) throw new TranscribeError(`HTTP ${res.status}: ${text.slice(0, 300)}`, "down");
    if (!res.ok) throw new TranscribeError(`HTTP ${res.status}: ${text.slice(0, 300)}`, "refused");
    let data: { text?: unknown; usage?: { cost?: unknown }; error?: { message?: unknown } };
    try { data = JSON.parse(text); } catch { throw new TranscribeError(`not JSON: ${text.slice(0, 200)}`, "down"); }
    if (data.error) throw new TranscribeError(`provider error: ${String(data.error.message ?? "unknown").slice(0, 300)}`, "down");
    if (typeof data.text !== "string") throw new TranscribeError("no text in the answer", "down");
    const usd = Number(data.usage?.cost);
    return { text: data.text.trim(), usd: Number.isFinite(usd) && usd >= 0 ? usd : null, calls: 1 };
  };

  // The first answer settles it. Calls start at the times in `schedule`; a "down" failure starts the next one at once.
  // Any other failure ends it; when every call failed, the first failure stands.
  const schedule = input.schedule ?? SCHEDULE;
  return new Promise<Transcript>((resolve, reject) => {
    let done = false;
    let started = 0;
    let failures = 0;
    let firstError: TranscribeError | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = () => { done = true; for (const t of timers) clearTimeout(t); for (const s of stops) s.abort(); };
    const win = (t: Transcript) => {
      if (done) return;
      finish();
      // Every call started may be billed: each is counted at the winner's price.
      resolve({ text: t.text, usd: t.usd === null ? null : t.usd * started, calls: started });
    };
    const lose = (e: unknown) => {
      if (done) return;
      const error = e instanceof TranscribeError ? e : new TranscribeError(String(e), "down");
      failures += 1;
      firstError ??= error;
      if (error.failure !== "down" || failures === schedule.length) {
        finish();
        const final = error.failure === "down" && firstError ? firstError : error;
        final.calls = started;
        reject(final);
        return;
      }
      next();
    };
    const next = () => {
      if (done || started === schedule.length) return;
      started += 1;
      call().then(win, lose);
    };
    for (const at of schedule) if (at <= 0) next(); else timers.push(setTimeout(next, at));
  });
}
