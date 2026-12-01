// shop-cart lane: a store's own shopping protocol (UCP, the Universal Commerce Protocol, over MCP). A store that offers
// it publishes a profile at /.well-known/ucp naming an MCP endpoint; its tools search the catalog and build a cart that
// charges nothing and comes back with a checkout link (continue_url). Research: docs/research/2026-10-14-connectors-codex.md
// section 5 rank 7; the spec at ucp.dev (versions 2026-01 and 2026-04-08 profile shapes both read).
// Everything protocol-shaped is the official MCP SDK's; what is ours: the one guarded fetch (public https only, like the
// connectors'), the required `meta` on every call, and short timeouts. No sign-in: the catalog and the cart are public.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { checkConnectorUrl } from "../connectors/fetch.ts";

export const SHOP_CALL_TIMEOUT_MS = 20_000;
export const SHOP_DISCOVER_TIMEOUT_MS = 5_000;
export const CART_CAPABILITY = "dev.ucp.shopping.cart";
export const SHOPPING_SERVICE = "dev.ucp.shopping";
// The catalog tools Tallis uses, independently of whether a store offers baskets.
export const CART_TOOLS = ["create_cart", "update_cart"] as const;
export const CATALOG_TOOLS = ["search_catalog", "lookup_catalog", "get_product"] as const;
export const CATALOG_CAPABILITIES = ["dev.ucp.shopping.catalog.search", "dev.ucp.shopping.catalog.lookup"] as const;

export interface ShopEndpoint { origin: string; endpoint: string; version: string; tools: string[]; humanCheckout?: boolean }

// The MCP endpoint a profile names for the shopping service, or null. Reads the 2026-04-08 shape (services: { name:
// [{ transport, endpoint }] }, capabilities: { name: [...] }) and the 2026-01 one (services: { name: { mcp: { endpoint } } },
// capabilities: [{ name }]). Pure.
export function readProfile(profile: unknown): { endpoint: string; version: string } | null {
  const ucp = (profile as { ucp?: unknown } | null)?.ucp as { version?: unknown; services?: Record<string, unknown>; capabilities?: unknown } | undefined;
  if (!ucp || typeof ucp !== "object") return null;
  const caps = ucp.capabilities;
  const hasCart = Array.isArray(caps)
    ? caps.some((c) => (c as { name?: unknown })?.name === CART_CAPABILITY)
    : !!caps && typeof caps === "object" && CART_CAPABILITY in caps;
  const hasCatalog = CATALOG_CAPABILITIES.some((name) => Array.isArray(caps)
    ? caps.some((c) => (c as { name?: unknown })?.name === name)
    : !!caps && typeof caps === "object" && name in caps);
  if (!hasCart && !hasCatalog) return null;
  const service = ucp.services?.[SHOPPING_SERVICE];
  let endpoint: unknown;
  if (Array.isArray(service)) endpoint = service.find((s) => (s as { transport?: unknown })?.transport === "mcp")?.endpoint;
  else if (service && typeof service === "object") endpoint = (service as { mcp?: { endpoint?: unknown } }).mcp?.endpoint;
  if (typeof endpoint !== "string" || !endpoint) return null;
  return { endpoint, version: typeof ucp.version === "string" ? ucp.version : "" };
}

export class ShopCallRefused extends Error {
  readonly code = "store_refused";
  constructor(message: string) { super(message); this.name = "ShopCallRefused"; }
}

async function withStore<T>(endpoint: string, fetchFn: typeof fetch, timeoutMs: number, run: (client: Client) => Promise<T>): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { fetch: fetchFn });
  const client = new Client({ name: "tallis", version: "1.0.0" }, { capabilities: {} });
  try {
    await client.connect(transport, { timeout: timeoutMs });
    return await run(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

// The store's profile and MCP tools, or null without a supported catalog tool or reachable MCP endpoint. Never throws.
export async function discoverStore(origin: string, o: { fetch: typeof fetch; allowLoopback?: boolean; timeoutMs?: number }): Promise<ShopEndpoint | null> {
  const timeoutMs = o.timeoutMs ?? SHOP_DISCOVER_TIMEOUT_MS;
  try {
    const base = checkConnectorUrl(origin, o.allowLoopback === true);
    const r = await o.fetch(new URL("/.well-known/ucp", base.origin), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) { await r.arrayBuffer().catch(() => undefined); return null; }
    const profile = await r.json();
    const read = readProfile(profile);
    if (!read) return null;
    const endpoint = checkConnectorUrl(new URL(read.endpoint, base.origin), o.allowLoopback === true).href;
    const tools = await withStore(endpoint, o.fetch, timeoutMs, async (client) => (await client.listTools({}, { timeout: timeoutMs })).tools.map((t) => t.name));
    if (!CATALOG_TOOLS.some((t) => tools.includes(t))) return null;
    const caps = profile.ucp?.capabilities;
    // The 2026-08-25 catalog integration is person-only checkout. Preserve the older basket integration.
    const humanCheckout = read.version >= "2026-08-25" && CATALOG_CAPABILITIES.some((name) => Array.isArray(caps)
      ? caps.some((c: { name?: unknown }) => c?.name === name)
      : !!caps && typeof caps === "object" && name in caps);
    return { origin: base.origin, endpoint, version: read.version, tools, ...(humanCheckout ? { humanCheckout: true } : {}) };
  } catch {
    return null;
  }
}

export type ShopCallOutcome =
  | { kind: "result"; value: Record<string, unknown> }   // the store's answer (the UCP envelope), also a business error
  | { kind: "refused"; message: string };                 // the store refused the call before running it

// One tools/call with the protocol's `meta` (the agent's profile, and an idempotency key when given), never retried here.
// A protocol error the store answered is "refused"; a lost answer (timeout, cut connection) throws: its outcome is
// unknown and the caller decides.
export async function callStore(store: ShopEndpoint, tool: string, args: Record<string, unknown>, o: { fetch: typeof fetch; agentProfile: string; idempotencyKey?: string; timeoutMs?: number }): Promise<ShopCallOutcome> {
  const timeoutMs = o.timeoutMs ?? SHOP_CALL_TIMEOUT_MS;
  const meta = { "ucp-agent": { profile: o.agentProfile }, ...(o.idempotencyKey ? { "idempotency-key": o.idempotencyKey } : {}) };
  return withStore(store.endpoint, o.fetch, timeoutMs, async (client) => {
    let r: { content?: unknown; structuredContent?: unknown; isError?: unknown };
    try {
      r = await client.callTool({ name: tool, arguments: { meta, ...args } }, undefined, { timeout: timeoutMs }) as typeof r;
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      // JSON-RPC errors the store answered: bad arguments, unknown tool or method, its own protocol error (UCP -32000/-32001).
      if (code === -32602 || code === -32601 || code === -32000 || code === -32001) return { kind: "refused", message: String((error as Error).message ?? "").slice(0, 300) };
      throw error;
    }
    if (CATALOG_TOOLS.some((name) => name === tool) && r.isError === true) return { kind: "refused", message: JSON.stringify(r.content ?? []).slice(0, 300) };
    const value = valueOf(r);
    if (CATALOG_TOOLS.some((name) => name === tool) && (value.ucp as { status?: unknown } | undefined)?.status === "error") return { kind: "refused", message: JSON.stringify(value.messages ?? []).slice(0, 300) };
    return { kind: "result", value };
  });
}

// The answer's structured content, else the JSON in its first text part, else {}.
function valueOf(r: { content?: unknown; structuredContent?: unknown }): Record<string, unknown> {
  if (r.structuredContent && typeof r.structuredContent === "object") return r.structuredContent as Record<string, unknown>;
  for (const c of Array.isArray(r.content) ? r.content : []) {
    const text = (c as { type?: unknown; text?: unknown }).type === "text" ? (c as { text?: unknown }).text : undefined;
    if (typeof text !== "string") continue;
    try { const v = JSON.parse(text); if (v && typeof v === "object") return v as Record<string, unknown>; } catch { /* not JSON */ }
  }
  return {};
}
