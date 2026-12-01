// mcp-client lane (decision 62): the generic MCP client. Everything protocol-shaped is the official SDK's
// (@modelcontextprotocol/sdk): Streamable HTTP, discovery (RFC 9728, RFC 8414), the Client ID Metadata Document or
// dynamic registration, PKCE, the resource parameter, refresh. What is ours: where the tokens live (the cell's private
// files, through a ConnectorVault), the one guarded fetch (fetch.ts), revoke, and the limits on what comes back.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth, UnauthorizedError, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

export const CONNECTOR_CALL_TIMEOUT_MS = 60_000;
export const MAX_LISTED_TOOLS = 200;

// One connected app's private files in the cell (mode 600). Never logged, never shown, never sent to the model.
export type VaultItem = "tokens" | "client" | "verifier" | "discovery";
export interface ConnectorVault {
  read(item: VaultItem): unknown;
  write(item: VaultItem, value: unknown): void;
  remove(item: VaultItem): void;
}

export interface ConnectorApp { serverId: string; url: string; name: string }
export interface ConnectorClientConfig {
  redirectUrl: string;             // where the app's consent page sends the browser back (the cell's, or the relay)
  clientMetadataUrl: string | null; // the Client ID Metadata Document (https only); null: dynamic registration
  clientName: string;
  fetch: typeof fetch;             // connectorFetch(): public https only
}

export class ReconnectNeeded extends Error {
  readonly code = "reconnect_needed";
  constructor() { super("The app's connection has ended; connect it again."); this.name = "ReconnectNeeded"; }
}

// The SDK's OAuthClientProvider over the vault. `state` is set only for a connect the customer started; an agent call
// that would need a new consent never opens one (there is no browser): it ends as ReconnectNeeded.
export class VaultOAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | null = null;
  private readonly vault: ConnectorVault;
  private readonly cfg: ConnectorClientConfig;
  private readonly stateValue: string | null;
  constructor(vault: ConnectorVault, cfg: ConnectorClientConfig, stateValue: string | null = null) {
    this.vault = vault;
    this.cfg = cfg;
    this.stateValue = stateValue;
  }
  get redirectUrl(): string { return this.cfg.redirectUrl; }
  get clientMetadataUrl(): string | undefined { return this.cfg.clientMetadataUrl ?? undefined; }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: this.cfg.clientName, redirect_uris: [this.cfg.redirectUrl], grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"], token_endpoint_auth_method: "none",
    };
  }
  state(): string { return this.stateValue ?? ""; }
  clientInformation(): OAuthClientInformationMixed | undefined { return (this.vault.read("client") as OAuthClientInformationMixed | null) ?? undefined; }
  saveClientInformation(info: OAuthClientInformationMixed): void { this.vault.write("client", info); }
  tokens(): OAuthTokens | undefined { return (this.vault.read("tokens") as OAuthTokens | null) ?? undefined; }
  saveTokens(tokens: OAuthTokens): void { this.vault.write("tokens", tokens); }
  redirectToAuthorization(url: URL): void {
    if (this.stateValue === null) throw new ReconnectNeeded();
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string): void { this.vault.write("verifier", verifier); }
  codeVerifier(): string {
    const v = this.vault.read("verifier");
    if (typeof v !== "string" || !v) throw new Error("no sign-in is waiting");
    return v;
  }
  saveDiscoveryState(state: OAuthDiscoveryState): void { this.vault.write("discovery", state); }
  discoveryState(): OAuthDiscoveryState | undefined { return (this.vault.read("discovery") as OAuthDiscoveryState | null) ?? undefined; }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all" || scope === "tokens") this.vault.remove("tokens");
    if (scope === "all" || scope === "client") this.vault.remove("client");
    if (scope === "all" || scope === "verifier") this.vault.remove("verifier");
    if (scope === "all" || scope === "discovery") this.vault.remove("discovery");
  }
}

// The consent page's address for a connect the customer started. Old tokens stay until the new ones arrive.
export async function startConnect(app: ConnectorApp, vault: ConnectorVault, cfg: ConnectorClientConfig, state: string): Promise<string> {
  vault.remove("verifier");
  vault.remove("discovery");
  const provider = new VaultOAuthProvider(vault, cfg, state);
  // A fresh consent, even with tokens kept: the SDK would refresh instead, so it sees no tokens here.
  const keep = vault.read("tokens");
  vault.remove("tokens");
  try {
    const result = await auth(provider, { serverUrl: app.url, fetchFn: cfg.fetch });
    if (result !== "REDIRECT" || !provider.authorizationUrl) throw new Error("the app did not ask for a sign-in");
    return provider.authorizationUrl.href;
  } finally {
    if (keep) vault.write("tokens", keep);
  }
}

// The code the consent page sent back, exchanged with the kept verifier. The issuer, when the app sent one, must be
// the authorization server discovery found (RFC 9207).
export async function finishConnect(app: ConnectorApp, vault: ConnectorVault, cfg: ConnectorClientConfig, code: string, iss: string | null): Promise<void> {
  const discovery = vault.read("discovery") as OAuthDiscoveryState | null;
  const issuer = discovery?.authorizationServerMetadata?.issuer ?? discovery?.authorizationServerUrl;
  if (iss !== null && issuer && iss.replace(/\/$/, "") !== String(issuer).replace(/\/$/, "")) throw new Error("the sign-in came back from another server");
  const provider = new VaultOAuthProvider(vault, cfg, "exchange");
  const result = await auth(provider, { serverUrl: app.url, authorizationCode: code, fetchFn: cfg.fetch });
  vault.remove("verifier");
  if (result !== "AUTHORIZED") throw new Error("the sign-in did not finish");
}

// One session with the app: connect, run, close. A call that needs a new consent ends as ReconnectNeeded.
export async function withApp<T>(app: ConnectorApp, vault: ConnectorVault, cfg: ConnectorClientConfig, run: (client: Client) => Promise<T>): Promise<T> {
  const provider = new VaultOAuthProvider(vault, cfg, null);
  if (!provider.tokens()) throw new ReconnectNeeded();
  const transport = new StreamableHTTPClientTransport(new URL(app.url), { authProvider: provider, fetch: cfg.fetch });
  const client = new Client({ name: "tallis", version: "1.0.0" }, { capabilities: {} });
  try {
    await client.connect(transport, { timeout: CONNECTOR_CALL_TIMEOUT_MS });
    return await run(client);
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ReconnectNeeded || (error as { cause?: unknown })?.cause instanceof ReconnectNeeded) throw new ReconnectNeeded();
    throw error;
  } finally {
    await client.close().catch(() => undefined);
  }
}

export interface ListedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint: boolean;           // the server's own mark (not trusted alone)
}

export async function listTools(client: Client): Promise<ListedTool[]> {
  const out: ListedTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10 && out.length < MAX_LISTED_TOOLS; page++) {
    const r = await client.listTools(cursor ? { cursor } : {}, { timeout: CONNECTOR_CALL_TIMEOUT_MS });
    for (const t of r.tools) {
      if (out.length >= MAX_LISTED_TOOLS) break;
      out.push({
        name: t.name, ...(t.title ? { title: t.title } : {}), ...(t.description ? { description: t.description } : {}),
        inputSchema: t.inputSchema as Record<string, unknown>, readOnlyHint: t.annotations?.readOnlyHint === true,
      });
    }
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return out;
}

export interface CallOutcome {
  kind: "result" | "refused";      // refused: the server answered a protocol error (the tool did not run)
  isError: boolean;
  text: string;                    // the result's text parts and structured content, as the app sent them
  message?: string;                // refused: the server's message
}

const MAX_RESULT_CHARS = 100_000;
export function resultText(result: { content?: unknown; structuredContent?: unknown }): string {
  const parts: string[] = [];
  for (const c of Array.isArray(result.content) ? result.content : []) {
    const item = c as { type?: string; text?: string; resource?: { uri?: string; text?: string }; uri?: string; name?: string };
    if (item.type === "text" && typeof item.text === "string") parts.push(item.text);
    else if (item.type === "resource" && typeof item.resource?.text === "string") parts.push(item.resource.text);
    else if (item.type === "resource_link") parts.push(`[link: ${item.name ?? ""} ${item.uri ?? ""}]`);
    else if (item.type) parts.push(`[${item.type} not shown]`);
  }
  if (result.structuredContent !== undefined && !parts.length) parts.push(JSON.stringify(result.structuredContent));
  const text = parts.join("\n");
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[cut at ${MAX_RESULT_CHARS} characters]` : text;
}

// One tools/call, never retried here. A protocol error (the server refused the call: unknown tool, bad arguments) is
// "refused"; anything else that throws (no answer, a cut connection, a timeout) is left to the caller as unknown.
export async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<CallOutcome> {
  try {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: CONNECTOR_CALL_TIMEOUT_MS });
    return { kind: "result", isError: r.isError === true, text: resultText(r as { content?: unknown; structuredContent?: unknown }) };
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    // JSON-RPC errors the server answered before running the tool: invalid params, method or tool not found.
    if (code === -32602 || code === -32601) return { kind: "refused", isError: true, text: "", message: String((error as Error).message ?? "").slice(0, 300) };
    throw error;
  }
}

// Disconnect: ask the app's authorization server to revoke (RFC 7009), best effort. True when it said yes.
export async function revokeTokens(vault: ConnectorVault, cfg: ConnectorClientConfig): Promise<boolean> {
  const tokens = vault.read("tokens") as OAuthTokens | null;
  const discovery = vault.read("discovery") as OAuthDiscoveryState | null;
  const client = vault.read("client") as OAuthClientInformationMixed | null;
  const endpoint = (discovery?.authorizationServerMetadata as { revocation_endpoint?: unknown } | undefined)?.revocation_endpoint;
  if (!tokens || typeof endpoint !== "string" || !client?.client_id) return false;
  let ok = true;
  for (const [token, hint] of [[tokens.refresh_token, "refresh_token"], [tokens.access_token, "access_token"]] as const) {
    if (!token) continue;
    try {
      const r = await cfg.fetch(endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token, token_type_hint: hint, client_id: client.client_id }) });
      await r.arrayBuffer().catch(() => undefined);
      ok &&= r.ok;
    } catch { ok = false; }
  }
  return ok;
}
