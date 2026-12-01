// The model gateway: any OpenAI-compatible chat API. A thin fetch loop (Jev: thin_fetch, 0.89):
// one call per turn, exact usage from the provider, no automatic tool execution.
import { readFileSync } from "node:fs";
import type { SecretRef } from "@tallis/contracts";
import type { ModelFailure } from "./end-reasons.ts";

// A user turn may carry pictures (files-2 slice 2): OpenAI-compatible content parts, the text first, then images as
// data URLs. Only for a model whose catalog entry says it takes images.
export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[];
}
// OpenRouter provider routing for a data policy (tested 2026-10-02: the catalog's models answer text and images under
// both). Nothing for another API or for "none".
export type ModelDataPolicy = "zdr" | "deny" | "none";
// round5-fixes item 4 (live round 5: 21% of DeepSeek's input from the cache, 6 providers in 10 runs; Jev 0.6 on an order
// and a pin over session_id stickiness alone): `order`, the catalog's providers for the model (OpenRouter slugs, first the
// cheapest that caches), asked for alone, in that order, with fallbacks among them only.
export function providerPolicy(baseUrl: string, policy: ModelDataPolicy, order: readonly string[] = []): { provider?: Record<string, unknown> } {
  let host = "";
  try { host = new URL(baseUrl).hostname; } catch { return {}; }
  if (host !== "openrouter.ai" && !host.endsWith(".openrouter.ai")) return {};
  const list = [...new Set(order)];
  const routed = list.length ? { only: [...list].sort(), order: list, allow_fallbacks: true } : {};
  if (policy === "zdr") return { provider: { zdr: true, ...routed } };
  if (policy === "deny") return { provider: { data_collection: "deny", ...routed } };
  return order.length ? { provider: routed } : {};
}

// A provider's name as OpenRouter reports it ("DeepInfra") to its slug ("deepinfra").
const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "");
// The one catalog slug a reported name stands for: "Amazon Bedrock" is amazon-bedrock, "Google" google-vertex (act-speed:
// haiku-5.5's runs never kept their provider). Two matches or none: "" (no pin).
export function servedSlug(name: string, providers: readonly string[]): string {
  const n = slugOf(name);
  if (!n) return "";
  const hits = providers.filter((p) => p.replace(/-/g, "") === n || p.split("-")[0] === n);
  return hits.length === 1 ? hits[0]! : "";
}
const SERVED_MAX = 500;

// The words of a message (images left out), for tests and fixtures that read the prompt as text.
export const messageText = (m: ChatMessage): string => (typeof m.content === "string" ? m.content
  : m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n"));

// Whether a tool call may run again after a crash cut it off (pi's tool-durability pattern, decision 11): "safe" for
// reads, "never" for anything that can change a site or wait for the customer. Absent = never. Not sent to the model.
export type Replay = "safe" | "never";

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  replay?: Replay;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;              // JSON text as the model wrote it
}

export interface ModelUsage {
  input: number;                  // prompt tokens, including cached ones
  output: number;
  cachedInput: number;
}

export interface ModelReply {
  toolCalls: ToolCall[];
  text: string;
  usage: ModelUsage | null;       // null => the provider did not report usage
  providerCostUsd?: number;
  provider?: string;
  finishReason?: string;
}

// How a provider attempt failed: "rejected" (a 429 or 5xx answer) or "unknown" (a network error, a timeout, an
// answer cut or in error). Either may have been billed (OpenRouter documents rare charged 429s and partial output);
// the runner charges both at their reservation. [review f10, AGENT-02]
export type AttemptFailure = "rejected" | "unknown";

export interface CompleteInput {
  messages: ChatMessage[];
  tools: ToolDef[];
  maxOutputTokens: number;
  // Called after every failed provider attempt, before any retry: the caller settles that attempt and reserves the
  // next one (one usage reservation per provider attempt, review f10). `more`: another attempt would follow. False
  // stops the retries (the call throws a ModelError). Absent: retries as before.
  onFailedAttempt?: (failure: AttemptFailure, more: boolean) => boolean;
  // Sent as OpenRouter's top-level session_id (the run id; Jev 0.95: body over the x-session-id header): the run's
  // turns stay on one provider and reuse its prompt cache, from the first successful request. At most 256 characters.
  sessionId?: string;
}

export interface ChatModel {
  readonly id: string;
  complete(input: CompleteInput): Promise<ModelReply>;
}

// `failure` says what failed in plain terms for the run's end (end-reasons.ts); absent = "other".
export class ModelError extends Error {
  readonly failure: ModelFailure;
  readonly retryAfterSeconds?: number;
  constructor(message: string, opts: { failure?: ModelFailure; retryAfterSeconds?: number } = {}) {
    super(message);
    this.failure = opts.failure ?? "other";
    if (opts.retryAfterSeconds !== undefined) this.retryAfterSeconds = opts.retryAfterSeconds;
  }
}

// An answer that means "no AI credit" (the account or the key): a 402, a 402 inside the error body, or the key's own
// limit in words ("Key limit exceeded", which OpenRouter may send as a 403). Not OpenRouter's in-flight budget, which
// comes with Retry-After and is waited like a 429 (openrouter.ai/docs/api-reference/errors, read 2026-10-01).
const NO_CREDIT_WORDS = /insufficient (?:credits?|balance|funds)|requires more credits|out of credits?|key limit exceeded|negative (?:credit )?balance/i;
export function creditRefusal(status: number, body: string): boolean {
  if (body.includes("openrouter_in_flight_budget")) return false;
  if (status === 402) return true;
  let error: { code?: unknown; message?: unknown } | undefined;
  try { error = (JSON.parse(body) as { error?: { code?: unknown; message?: unknown } })?.error; } catch { return false; }
  return Number(error?.code) === 402 || (typeof error?.message === "string" && NO_CREDIT_WORDS.test(error.message));
}

// The longest wait for a rejected call (a 429 or 5xx) before the next attempt. A provider that asks for a longer wait
// fails the call at once with that wait in the message, instead of a silent wait of the cap (pi's maxRetryDelayMs).
export const MAX_RETRY_WAIT_MS = 60_000;

// Reads the key at call time from the secret's path (or TALLIS_MODEL_API_KEY). Never logged.
export function keyFrom(ref: SecretRef): () => string {
  return () => {
    const env = process.env.TALLIS_MODEL_API_KEY?.trim();
    if (env) return env;
    const key = readFileSync(ref.path, "utf8").trim();
    if (!key) throw new ModelError(`the model credential at ${ref.name} is empty`);
    return key;
  };
}

// Calls to one model from this process are spaced by minIntervalMs (providers cap requests per minute).
const lastCall = new Map<string, number>();
async function pace(modelId: string, minIntervalMs: number): Promise<void> {
  for (;;) {
    const wait = (lastCall.get(modelId) ?? 0) + minIntervalMs - Date.now();
    if (wait <= 0) { lastCall.set(modelId, Date.now()); return; }
    await new Promise((r) => setTimeout(r, wait));
  }
}

// act-speed (QT8, 2026-10-15): how much a reasoning model thinks before it answers (OpenRouter's reasoning.effort). An
// action turn picks one tool on a short page; gpt-6-luna took 17.6 s a turn at its default and 1.4 s at "none", with
// the same tool chosen (qualify/turn-replay.ts). The catalog's "reasoningEffort" per model; absent = the model's
// default. Sent only to OpenRouter.
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
export const isReasoningEffort = (v: unknown): v is ReasoningEffort => typeof v === "string" && (REASONING_EFFORTS as readonly string[]).includes(v);
export function reasoningField(baseUrl: string, effort: ReasoningEffort | undefined): { reasoning?: { effort: ReasoningEffort } } {
  if (!effort) return {};
  let host = "";
  try { host = new URL(baseUrl).hostname; } catch { return {}; }
  return host === "openrouter.ai" || host.endsWith(".openrouter.ai") ? { reasoning: { effort } } : {};
}

// Where one call goes and the key it carries, read together at each call (cell-hardening merge with model-choice: the
// customer's own key goes to the provider itself, the cell's key to the key proxy; chosen apart, a Remove between the
// two reads would send one to the other).
export type ModelRoute = { via: string; key: string };

export class OpenAICompatibleModel implements ChatModel {
  readonly id: string;
  private readonly baseUrl: string;
  // cell-hardening (st-key-proxy): where the calls go, when not to baseUrl itself: the cell's key proxy, which adds the
  // real key. baseUrl still names the provider (OpenRouter's routing and reasoning fields are sent by its name).
  private readonly route: () => ModelRoute;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;

  // dataPolicy (files security follow-up, 2026-10-02): which OpenRouter providers may serve this customer's turns.
  // "zdr" (the default): only zero-data-retention endpoints; "deny": only providers that neither store nor train on
  // the data; "none": no restriction. Sent only to OpenRouter (another OpenAI-compatible API may refuse the field).
  private readonly dataPolicy: ModelDataPolicy;
  // round5-fixes item 4: the catalog's providers for this model, and which of them served each run (by session id), so a
  // run's later calls ask that one first and reuse its prompt cache. Bounded; the oldest run is forgotten first.
  private readonly providers: readonly string[];
  private readonly served = new Map<string, string>();
  private readonly reasoningEffort: ReasoningEffort | undefined;

  constructor(opts: { baseUrl: string; via?: string; modelId: string; key?: () => string; route?: () => ModelRoute; timeoutMs?: number; minIntervalMs?: number; dataPolicy?: ModelDataPolicy; providers?: readonly string[]; reasoningEffort?: ReasoningEffort }) {
    this.id = opts.modelId;
    this.reasoningEffort = isReasoningEffort(opts.reasoningEffort) ? opts.reasoningEffort : undefined;
    this.dataPolicy = opts.dataPolicy ?? "zdr";
    this.providers = (opts.providers ?? []).filter((p) => typeof p === "string" && /^[a-z0-9-]{1,40}$/.test(p));
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    const via = opts.via ?? opts.baseUrl;
    const key = opts.key;
    if (!opts.route && !key) throw new Error("a model client needs a key or a route");
    this.route = opts.route ?? (() => ({ via, key: key!() }));
    this.timeoutMs = opts.timeoutMs ?? 300000;              // slow strong models need minutes per call [recorded research]
    this.minIntervalMs = opts.minIntervalMs ?? Number(process.env.TALLIS_MODEL_MIN_INTERVAL_MS ?? 0);
  }

  async complete(input: CompleteInput): Promise<ModelReply> {
    const session = input.sessionId?.slice(0, 256);
    const first = session ? this.served.get(session) : undefined;
    const order = first ? [first, ...this.providers.filter((p) => p !== first)] : this.providers;
    const body = {
      model: this.id,
      messages: input.messages,
      tools: input.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })),
      tool_choice: "auto",
      parallel_tool_calls: false,
      max_tokens: input.maxOutputTokens,
      temperature: 0,
      usage: { include: true },
      ...(input.sessionId ? { session_id: input.sessionId.slice(0, 256) } : {}),
      ...providerPolicy(this.baseUrl, this.dataPolicy, order),
      ...reasoningField(this.baseUrl, this.reasoningEffort),
    };
    let lastError = "";
    const tries = 6;
    // A failed attempt is reported (and paid for) before any wait; false from the caller stops here. [review f10]
    // The last attempt failing is the provider's failure, not the budget's (review F1: six 503s read "Job too big").
    const providerFailure = (): ModelFailure => (/^HTTP (429|402)/.test(lastError) ? "busy" : "down");
    const failed = (failure: AttemptFailure, attempt: number): void => {
      const more = attempt + 1 < tries;
      if (input.onFailedAttempt && !input.onFailedAttempt(failure, more)) {
        if (!more) throw new ModelError(`model call failed after ${tries} tries: ${lastError}`, { failure: providerFailure() });
        throw new ModelError(`model call stopped by the run's budget after ${attempt + 1} attempt(s): ${lastError}`, { failure: "budget" });
      }
    };
    for (let attempt = 0; attempt < tries; attempt++) {
      await pace(this.id, this.minIntervalMs);
      let res: Response;
      try {
        const route = this.route();
        res = await fetch(`${route.via.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${route.key}`, "Content-Type": "application/json", "X-Title": "Tallis" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        lastError = `network: ${(error as Error).message}`;
        failed("unknown", attempt);
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      let text: string;
      try {
        text = await res.text();
      } catch (error) {
        // The answer timed out while it streamed (slow strong models): a model failure, retried like a network error,
        // never reported as a browser error. [recorded research 2026-09-27]
        lastError = `model answer timed out: ${(error as Error).message}`;
        failed("unknown", attempt);
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      // No credit (the account or the key) is never retried; OpenRouter's in-flight budget is waited like a 429.
      const inFlight = res.status === 402 && res.headers.has("retry-after") && text.includes("openrouter_in_flight_budget");
      if (!res.ok && !inFlight && creditRefusal(res.status, text)) throw new ModelError(`HTTP ${res.status}: ${text.slice(0, 500)}`, { failure: "credit" });
      // A provider's 408 is a timeout on its side: the turn may have been billed, so it is retried like a network
      // timeout (outcome unknown), within the same bounded tries. [QA QT1]
      if (res.status === 408) {
        lastError = `HTTP 408: ${text.slice(0, 300)}`;
        failed("unknown", attempt);
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      if (res.status === 429 || res.status >= 500 || inFlight) {
        lastError = `HTTP ${res.status}: ${text.slice(0, 300)}`;
        // Wait as the provider asks, or back off.
        const retryAfter = Number(res.headers.get("retry-after"));
        const reset = Number(res.headers.get("x-ratelimit-reset"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000
          : Number.isFinite(reset) && reset > Date.now() ? reset - Date.now()
          : Math.min(30000, 2000 * 2 ** attempt);
        if (waitMs > MAX_RETRY_WAIT_MS) {
          // No attempt follows: the hook settles this one and reserves no next one.
          input.onFailedAttempt?.("rejected", false);
          throw new ModelError(`the provider asked to wait ${Math.ceil(waitMs / 1000)} s (the most is ${MAX_RETRY_WAIT_MS / 1000} s): ${lastError}`, { failure: "busy", retryAfterSeconds: Math.ceil(waitMs / 1000) });
        }
        failed("rejected", attempt);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) throw new ModelError(`HTTP ${res.status}: ${text.slice(0, 500)}`);
      let data: {
        choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] }; finish_reason?: string }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number };
        provider?: string;
        error?: { message?: string; code?: number | string };
      };
      try { data = JSON.parse(text); } catch { throw new ModelError(`not JSON: ${text.slice(0, 200)}`); }
      // OpenRouter may put an error in a 200 answer; a 402 there is out of credit too, never retried (review F8).
      if (data.error && creditRefusal(200, text)) {
        throw new ModelError(`provider error 402: ${String(data.error.message ?? "").slice(0, 300)}`, { failure: "credit" });
      }
      if (data.error) {
        lastError = `provider error: ${data.error.message ?? "unknown"}`;
        failed("unknown", attempt);
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      const choice = data.choices?.[0];
      const u = data.usage;
      const reply: ModelReply = {
        toolCalls: (choice?.message?.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments ?? "{}" })),
        text: choice?.message?.content ?? "",
        usage: u && typeof u.prompt_tokens === "number" && typeof u.completion_tokens === "number"
          ? { input: u.prompt_tokens, output: u.completion_tokens, cachedInput: u.prompt_tokens_details?.cached_tokens ?? 0 }
          : null,
      };
      if (typeof u?.cost === "number") reply.providerCostUsd = u.cost;
      if (data.provider) reply.provider = data.provider;
      const slug = data.provider ? servedSlug(data.provider, this.providers) : "";
      if (session && slug) {
        this.served.delete(session);
        this.served.set(session, slug);
        if (this.served.size > SERVED_MAX) this.served.delete(this.served.keys().next().value!);
      }
      if (choice?.finish_reason) reply.finishReason = choice.finish_reason;
      return reply;
    }
    throw new ModelError(`model call failed after ${tries} tries: ${lastError}`, { failure: providerFailure() });
  }
}
