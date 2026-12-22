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
