// The model behind a call: any OpenAI-compatible chat endpoint (our gateway in the cell; the capped test key for the
// live-model check). Model-agnostic: one JSON turn per business line. Zero data retention by default.
import type { CallResult } from "@tallis/contracts";
import type { CallLine } from "./adapter.ts";

export interface CallTurn {
  say?: string;
  agree?: { time: string; party?: number; amount?: number; currency?: string; day?: string } | null;
  badAgree?: true;                 // the model sent an agreement the code cannot read: the whole turn is dropped
  keys?: string | null;
  wait?: boolean;
  end?: Exclude<CallResult, "no_answer" | "voicemail"> | null;
}
export interface CallModel {
  readonly modelId: string;
  next(input: { system: string; transcript: CallLine[]; note?: string }): Promise<CallTurn>;
}

const ENDS = ["booked", "needs_you", "not_available", "later", "wants_person"] as const;

// The model's JSON, checked field by field; anything else is dropped. Null when nothing usable came back.
export function parseTurn(raw: string): CallTurn | null {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>; } catch { return null; }
  if (!o || typeof o !== "object") return null;
  const turn: CallTurn = {};
  if (typeof o.say === "string" && o.say.trim()) turn.say = o.say.trim().slice(0, 600);
  const a = o.agree as Record<string, unknown> | null | undefined;
  if (a !== undefined && a !== null) {
    const ok = typeof a === "object" && typeof a.time === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(a.time.trim())
      && (a.party === undefined || a.party === null || (typeof a.party === "number" && Number.isSafeInteger(a.party)))
      && (a.amount === undefined || a.amount === null || (typeof a.amount === "number" && Number.isFinite(a.amount) && a.amount >= 0))
      && (a.currency === undefined || a.currency === null || (typeof a.currency === "string" && /^[A-Z]{3}$/.test(a.currency)))
      && (a.day === undefined || a.day === null || (typeof a.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a.day)));
    if (!ok) { turn.badAgree = true; return turn; }
    turn.agree = {
      time: (a.time as string).trim().padStart(5, "0"), ...(typeof a.party === "number" ? { party: a.party } : {}),
      ...(typeof a.amount === "number" && a.amount > 0 ? { amount: a.amount } : {}), ...(typeof a.currency === "string" ? { currency: a.currency } : {}),
      ...(typeof a.day === "string" ? { day: a.day } : {}),
    };
  }
  if (typeof o.keys === "string" && /^[0-9*#]{1,8}$/.test(o.keys)) turn.keys = o.keys;
  if (o.wait === true) turn.wait = true;
  if (typeof o.end === "string" && (ENDS as readonly string[]).includes(o.end)) turn.end = o.end as CallTurn["end"];
  return turn;
}

export interface OpenAiCallModelOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;                // default OpenRouter
  dataPolicy?: "zdr" | "none";     // "zdr": only zero-data-retention endpoints (the chat gateway's rule)
  timeoutMs?: number;
}

export class OpenAiCallModel implements CallModel {
  readonly modelId: string;
  private readonly o: Required<Omit<OpenAiCallModelOptions, "model">>;
  constructor(options: OpenAiCallModelOptions) {
    this.modelId = options.model;
    this.o = { apiKey: options.apiKey, baseUrl: options.baseUrl ?? "https://openrouter.ai/api/v1", dataPolicy: options.dataPolicy ?? "zdr", timeoutMs: options.timeoutMs ?? 20_000 };
  }
  async next(input: { system: string; transcript: CallLine[]; note?: string }): Promise<CallTurn> {
    const messages = [
      { role: "system", content: input.system },
      ...input.transcript.map((l) => ({ role: l.who === "tallis" ? "assistant" : "user", content: l.who === "tallis" ? JSON.stringify({ say: l.text }) : l.text })),
      ...(input.note ? [{ role: "system", content: input.note }] : []),
    ];
    if (!input.transcript.some((l) => l.who === "business")) messages.push({ role: "user", content: "(the call was answered; the business is listening)" });
    const res = await fetch(`${this.o.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.o.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        // A live call cannot wait on long thinking: low reasoning effort, and room for it besides the short JSON (a
        // reasoning model that spent a 400-token cap thinking returned no turn: live check 2026-10-14).
        model: this.modelId, messages, temperature: 0.2, max_tokens: 1200, reasoning: { effort: "low", exclude: true }, response_format: { type: "json_object" },
        ...(this.o.dataPolicy === "zdr" ? { provider: { zdr: true } } : {}),
      }),
      signal: AbortSignal.timeout(this.o.timeoutMs),
    });
    if (!res.ok) throw new Error(`call model: HTTP ${res.status}`);
    const body = await res.json() as { choices?: { message?: { content?: string } }[] };
    return parseTurn(body.choices?.[0]?.message?.content ?? "") ?? {};
  }
}
