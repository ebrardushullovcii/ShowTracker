// Tab-local only. Never write title IDs to persistent storage or native SecureStore.
const prefix = "showtracker.forYou.recent.";
export type RecTab = "all" | "tv" | "anime" | "movie";

export function readRecent(tab: RecTab): string[][] {
  try {
    const batches: unknown = JSON.parse(sessionStorage.getItem(prefix + tab) ?? "[]");
    if (Array.isArray(batches) && batches.length <= 3 && batches.every((batch) =>
      Array.isArray(batch) && batch.length <= 48 && batch.every((id) => typeof id === "string")
    )) return batches;
  } catch {
    // Storage can be blocked or contain an old format.
  }
  return [];
}

export function rememberBatch(tab: RecTab, previous: string[][], ids: string[]) {
  const batches = [...previous.slice(-2), ids.slice(0, 48)];
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.setItem(prefix + tab, JSON.stringify(batches));
  } catch {
    // The current screen retains its in-memory history.
  }
  return batches;
}

export function clearRecent() {
  try {
    for (const tab of ["all", "tv", "anime", "movie"]) sessionStorage.removeItem(prefix + tab);
  } catch {
    // Signing out must work even when browser storage is blocked.
  }
}

export function rotate<T>(items: T[], offset: number) {
  if (!items.length) return [];
  const start = offset % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

// Surface titles outside the last few batches first. If the pool is exhausted,
// recycle the oldest suggestions first, changing the lead even for a single seed.
export function freshFirst<T>(items: T[], recent: string[][], key: (item: T) => string, turn: number) {
  const lastSeen = new Map<string, number>();
  recent.forEach((batch, i) => batch.forEach((id) => lastSeen.set(id, i + 1)));
  return rotate(items, turn).sort((a, b) => (lastSeen.get(key(a)) ?? 0) - (lastSeen.get(key(b)) ?? 0));
}
