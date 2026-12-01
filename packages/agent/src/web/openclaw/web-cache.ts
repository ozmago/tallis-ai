// Copied from OpenClaw (MIT, Copyright (c) 2026 OpenClaw Foundation; see NOTICE): src/agents/tools/web-shared.ts
// (the cache) and src/infra/map-size.ts.
// Changes for Tallis: a cache is an object held by one cell's web tools instead of a module-level map, and
// the clock can be injected for tests.

export type CacheEntry<T> = {
  value: T;
  expiresAt: number;
  insertedAt: number;
};

export const DEFAULT_TIMEOUT_SECONDS = 30;
export const DEFAULT_CACHE_TTL_MINUTES = 15;
const DEFAULT_CACHE_MAX_ENTRIES = 100;

export function pruneMapToMaxSize<K, V>(map: Map<K, V>, maxSize: number): void {
  const limit = Math.max(0, Math.floor(maxSize));
  if (limit <= 0) {
    map.clear();
    return;
  }
  while (map.size > limit) {
    const oldest = map.keys().next();
    if (oldest.done) {
      break;
    }
    map.delete(oldest.value);
  }
}

export class WebCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly now: () => number;
  readonly ttlMs: number;

  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_CACHE_TTL_MINUTES * 60_000;
    this.now = opts.now ?? Date.now;
  }

  read(key: string): T | null {
    const entry = this.entries.get(key);
    if (!entry || this.ttlMs <= 0) {
      return null;
    }
    const now = this.now();
    if (now >= entry.expiresAt) {
      this.entries.delete(key);
      return null;
    }
    return now - entry.insertedAt < this.ttlMs ? entry.value : null;
  }

  write(key: string, value: T): void {
    if (this.ttlMs <= 0) {
      return;
    }
    const now = this.now();
    pruneMapToMaxSize(this.entries, DEFAULT_CACHE_MAX_ENTRIES - 1);
    this.entries.set(key, { value, expiresAt: now + this.ttlMs, insertedAt: now });
  }
}

/** Builds a normalized cache key from provider-specific search dimensions. */
export function buildSearchCacheKey(parts: Array<string | number | boolean | undefined>): string {
  return parts.map((part) => (part === undefined ? "default" : String(part))).join(":").trim();
}
