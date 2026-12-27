import type { MediaType, NormalizedShow } from "./types";

export const CATEGORIES_GRACE_MS = 300;
export type DiscoverTab = "all" | MediaType;

export function trackedKey(item: { mediaType: MediaType; tmdbId?: number | null; anilistId?: number | null }) {
  const id = item.mediaType === "anime" ? item.anilistId : item.tmdbId;
  return id == null ? null : `${item.mediaType}:${id}`;
}

export function mediaKey(item: NormalizedShow) {
  return trackedKey(item) ?? (item.malId ? `mal:${item.malId}` : `${item.mediaType}:${item.id}`);
}

export function appendUnique(existing: NormalizedShow[], incoming: NormalizedShow[]) {
  const seen = new Set(existing.map(mediaKey));
  const result = [...existing];
  for (const item of incoming) {
    const key = mediaKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

export function interleave(...sources: NormalizedShow[][]) {
  const result: NormalizedShow[] = [];
  const count = Math.max(...sources.map((items) => items.length));
  for (let i = 0; i < count; i++) {
    for (const source of sources) if (source[i]) result.push(source[i]);
  }
  return result;
}

// Arrivals are append-only and independent of the ranked batches. The first
// eligible arrival stays first even when another source leads the ranked grid.
export function selectDiscover(
  ranked: NormalizedShow[],
  arrivals: NormalizedShow[],
  tracked: ReadonlyMap<string, unknown> | undefined,
  locked?: NormalizedShow,
) {
  if (!tracked) return { items: [], hero: undefined };
  const eligible = (item: NormalizedShow) => !tracked.has(trackedKey(item) ?? "");
  const items = ranked.filter(eligible);
  const hero = locked && eligible(locked) ? locked : arrivals.find(eligible) ?? items[0];
  return { items, hero };
}
