import type { CopyProvider } from "./saved-copy.ts";

// One JSON adapter, provider-specific details supplied only as host configuration. Credentials are read
// per call, never stored in config files. Configure cache-only parameters; no adapter is enabled by default.
export interface JsonCopyConfig {
  endpoint: string;
  headers: () => Record<string, string>;
  body: unknown;                   // JSON template; the exact string "$url" is replaced recursively
  resultPath: string[];
  urlPath: string[];
  textPath: string[];
  titlePath?: string[];
  copiedAtPath?: string[];         // omit unless the provider documents a copy acquisition timestamp
  fetchImpl?: typeof fetch;
}
function at(value: unknown, path: string[]): unknown {
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
function template(value: unknown, url: string): unknown {
  if (value === "$url") return url;
  if (Array.isArray(value)) return value.map((x) => template(x, url));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, template(v, url)]));
  return value;
}
export function jsonCopyProvider(config: JsonCopyConfig): CopyProvider {
  const endpoint = new URL(config.endpoint);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error("copy endpoint must be a credential-free HTTPS URL");
  return async (url, signal) => {
    const response = await (config.fetchImpl ?? fetch)(endpoint, { method: "POST", redirect: "error", signal,
      headers: { ...config.headers(), "content-type": "application/json" }, body: JSON.stringify(template(config.body, url)) });
    if (!response.ok || !response.body) { await response.body?.cancel(); return null; }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const read = await reader.read();
        if (read.done) break;
        size += read.value.byteLength;
        if (size > 512_000) { await reader.cancel(); return null; }
        chunks.push(read.value);
      }
    } finally { reader.releaseLock(); }
    const result = at(JSON.parse(Buffer.concat(chunks).toString("utf8")), config.resultPath);
    const resultUrl = at(result, config.urlPath);
    const text = at(result, config.textPath);
    const title = config.titlePath ? at(result, config.titlePath) : undefined;
    const copiedAt = config.copiedAtPath ? at(result, config.copiedAtPath) : undefined;
    if (resultUrl !== url || typeof text !== "string") return null;
    return { url, text, ...(typeof title === "string" ? { title } : {}), ...(typeof copiedAt === "string" ? { copiedAt } : {}) };
  };
}
