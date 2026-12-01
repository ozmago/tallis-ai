// Providers are host configuration, never model tools. No provider or credentials are enabled here.
// Adapters must perform cache-only reads, enforce response-byte limits and never forward cookies.
export interface StoredPage {
  url: string;                     // exact requested public URL, not a search result for a similar page
  text: string;
  title?: string;
  copiedAt?: string | null;         // acquisition timestamp only; never publication or request time
}
export type CopyProvider = (url: string, signal: AbortSignal) => Promise<StoredPage | null>;
export interface CopyProvenance {
  mode: "stored" | "archive";
  copiedAt: string | null;
  retrievedAt: string;
}
export const copyDateLine = (copy: CopyProvenance): string => `${copy.mode === "stored" ? "Stored copy" : "Archive copy"}: ${copy.copiedAt?.slice(0, 10) ?? "date not known"}.`;

export function copyTimestamp(value: unknown, retrievedAt = Date.now()): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const time = Date.parse(value);
  const calendar = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(time) || time > retrievedAt || !Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== day) return null;
  return value;
}

export function isBlockPage(text: string, title?: string): boolean {
  const wall = /^(?:verify (?:that )?you are human|checking your browser|access denied|robot check|just a moment|attention required|unusual traffic|(?:please )?enable javascript and cookies to continue)(?:[.!:\s]|$)/i;
  const clean = (s: string) => s.replace(/^[\s#*_]+/, "").trim();
  return wall.test(clean(title ?? "")) || wall.test(clean(text));
}

// Bounded even when a misbehaving adapter ignores cancellation; observe its eventual rejection.
export async function readCopy(provider: CopyProvider, url: string, timeoutMs: number): Promise<StoredPage | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([provider(url, signal), new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
    })]);
  } catch { return null; }
  finally { if (onAbort) signal.removeEventListener("abort", onAbort); }
}
