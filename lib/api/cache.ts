type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

const cache = new Map<string, CacheEntry<unknown>>();

/**
 * An entry that has run out is only dropped when someone asks for it again, and
 * most are never asked for again: yesterday's search, a page scrolled past. In an
 * app that stays open for days they add up. So every so often all of them go.
 */
const SWEEP_EVERY_MS = 60 * 1000;
let sweepAt = 0;

function dropExpired(now: number) {
  for (const [key, entry] of cache) {
    if (now > entry.expiresAt) cache.delete(key);
  }
}

export function getCached<T>(key: string): T | undefined {
  const entry = cache.get(key);
  if (!entry) {
    return undefined;
  }
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function setCached<T>(key: string, value: T, ttlMs: number) {
  const now = Date.now();
  cache.set(key, { value, expiresAt: now + ttlMs });
  if (now >= sweepAt || sweepAt - now > SWEEP_EVERY_MS) {
    sweepAt = now + SWEEP_EVERY_MS;
    dropExpired(now);
  }
}

export function clearCache() {
  cache.clear();
  sweepAt = 0;
}

/** How many entries are held, answerable or not. */
export function cachedEntryCount() {
  return cache.size;
}
