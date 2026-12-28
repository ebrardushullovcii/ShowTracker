import type { MediaType, NormalizedShow } from "./types";

export const CATEGORIES_GRACE_MS = 600;
export const DISCOVER_CATEGORIES = ["tv", "anime", "movie"] as const;
export type DiscoverCategory = (typeof DISCOVER_CATEGORIES)[number];
export type DiscoverTab = "all" | MediaType;

/** Cards kept in place when a slow category arrives after the first grid paint. */
export const PRESERVED_DISCOVER_PREFIX = 3;
/** Top up a category on All when tracked items leave it below this share of the fullest sibling. */
const SPARSE_CATEGORY_RATIO = 0.75;
export const MAX_SPARSE_TOPUPS_PER_CATEGORY = 2;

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
  const count = Math.max(0, ...sources.map((items) => items.length));
  for (let i = 0; i < count; i++) {
    for (const source of sources) if (source[i]) result.push(source[i]);
  }
  return result;
}

export type DiscoverCategoryLists = Record<DiscoverCategory, NormalizedShow[]>;

export type DiscoverFrontierGuard = Partial<Record<DiscoverCategory, boolean>>;

/**
 * Keeps the already-visible prefix stable when a late category arrives or more
 * pages load, while filtering tracked titles per category *before* interleaving
 * and compensating for any category deficit in the initial 3-card prefix so TV,
 * Anime, and Movies maintain an exact 1/3 split.
 *
 * When `holdFrontierFor` marks settled categories that still have more provider
 * pages available, stops emitting once any guarded category runs out in the
 * current batch so faster/topped-up categories never dangle a long single-category
 * tail before sibling pages arrive.
 */
export function selectDiscoverAll(
  committed: DiscoverCategoryLists,
  arrivals: NormalizedShow[],
  tracked: ReadonlyMap<string, unknown> | undefined,
  lockedHero?: NormalizedShow,
  pinnedPrefix: readonly NormalizedShow[] = [],
  holdFrontierFor?: DiscoverFrontierGuard,
) {
  if (!tracked) return { items: [], hero: undefined };
  const eligible = (item: NormalizedShow) => !tracked.has(trackedKey(item) ?? "");
  const pinned = pinnedPrefix.filter(eligible);
  const pinnedKeys = new Set(pinned.map(mediaKey));
  const emittedCounts: Record<DiscoverCategory, number> = { tv: 0, anime: 0, movie: 0 };
  for (const item of pinned) emittedCounts[item.mediaType] += 1;

  const queues: Record<DiscoverCategory, NormalizedShow[]> = {
    tv: committed.tv.filter((item) => eligible(item) && !pinnedKeys.has(mediaKey(item))),
    anime: committed.anime.filter((item) => eligible(item) && !pinnedKeys.has(mediaKey(item))),
    movie: committed.movie.filter((item) => eligible(item) && !pinnedKeys.has(mediaKey(item))),
  };
  // On initial paint (pinned === 0), ignore guarded categories with 0 eligible
  // items so a heavily tracked first page does not blank the whole grid while
  // sparse top-up fetches page 2. Once cards are already on screen, honor every
  // guarded category so surplus from a topped-up sibling stays buffered cleanly.
  const guardedCategories = DISCOVER_CATEGORIES.filter(
    (category) => holdFrontierFor?.[category] && (pinned.length > 0 || queues[category].length > 0),
  );
  let balancedTail: NormalizedShow[];

  if (pinned.length <= PRESERVED_DISCOVER_PREFIX) {
    // Initial grace-period pin (1-3 cards): compensate for any missing category
    // in the top 3 so TV, Anime, and Movies reach an exact 2/2/2 tie by slot 6,
    // stopping cleanly at the shared balanced frontier across guarded categories.
    const frontierCap = guardedCategories.length
      ? Math.min(...guardedCategories.map((category) => emittedCounts[category] + queues[category].length))
      : Infinity;
    const cursors: Record<DiscoverCategory, number> = { tv: 0, anime: 0, movie: 0 };
    balancedTail = [];
    while (true) {
      let nextCategory: DiscoverCategory | null = null;
      for (const category of DISCOVER_CATEGORIES) {
        if (cursors[category] >= queues[category].length) continue;
        if (emittedCounts[category] >= frontierCap) continue;
        if (nextCategory === null || emittedCounts[category] < emittedCounts[nextCategory]) {
          nextCategory = category;
        }
      }
      if (nextCategory === null) break;
      balancedTail.push(queues[nextCategory][cursors[nextCategory]]);
      cursors[nextCategory] += 1;
      emittedCounts[nextCategory] += 1;
    }
  } else {
    // Pagination freeze: keep all already-visible cards in place and mix the
    // newly loaded page in strict 1/3 round-robin (starting with the least-
    // represented category so we never clump many consecutive items from one
    // category while catching up a historical shortfall).
    const order = [...DISCOVER_CATEGORIES].sort((a, b) => emittedCounts[a] - emittedCounts[b]);
    const cap = guardedCategories.length
      ? Math.min(...guardedCategories.map((category) => queues[category].length))
      : Infinity;
    const bounded = order.map((category) =>
      Number.isFinite(cap) ? queues[category].slice(0, cap) : queues[category],
    );
    balancedTail = interleave(...bounded);
  }

  const items = appendUnique(pinned, balancedTail);
  const hero = lockedHero && eligible(lockedHero) ? lockedHero : arrivals.find(eligible) ?? items[0];
  return { items, hero };
}

/**
 * Decides the next `pinnedPrefix` when `loadMore` or automatic replenishment
 * merges new pages on All. Normally freezes all currently visible cards on
 * load-more so pagination shifts 0 cards, EXCEPT when a category previously had
 * 0 eligible (untracked) titles and just received eligible titles — in which
 * case only the top 3 cards stay pinned so that category enters immediately at
 * slot 4 instead of waiting behind 40 old cards.
 */
export function nextDiscoverPinnedPrefixOnMerge(
  prevCommitted: DiscoverCategoryLists,
  prevPinnedPrefix: readonly NormalizedShow[],
  currentVisible: readonly NormalizedShow[],
  incomingPages: Partial<Record<DiscoverCategory, readonly NormalizedShow[]>>,
  tracked: ReadonlyMap<string, unknown> | undefined,
  options: { hasPendingCategory: boolean; freezeVisible: boolean },
): NormalizedShow[] {
  if (options.hasPendingCategory) return [...prevPinnedPrefix];
  const eligible = (item: NormalizedShow) => !tracked?.has(trackedKey(item) ?? "");
  const recoveredEmptyCategory = DISCOVER_CATEGORIES.some(
    (category) =>
      !prevCommitted[category].some(eligible) &&
      (incomingPages[category]?.some(eligible) ?? false),
  );
  if (recoveredEmptyCategory) {
    return prevPinnedPrefix.length > 0
      ? [...prevPinnedPrefix.slice(0, PRESERVED_DISCOVER_PREFIX)]
      : currentVisible.slice(0, PRESERVED_DISCOVER_PREFIX);
  }
  if (!options.freezeVisible) return [...prevPinnedPrefix];
  return currentVisible.length > 0 ? [...currentVisible] : [...prevPinnedPrefix];
}

/**
 * Returns categories that have substantially fewer untracked items than their
 * siblings on the All tab (e.g. when a viewer has already watched half of the
 * trending movies) and still have another provider page available.
 */
export function sparseDiscoverCategories(
  committed: DiscoverCategoryLists,
  tracked: ReadonlyMap<string, unknown> | undefined,
  nextPages: Record<DiscoverCategory, number | null>,
  topUpsUsed: Record<DiscoverCategory, number>,
): DiscoverCategory[] {
  if (!tracked) return [];
  const eligible = (item: NormalizedShow) => !tracked.has(trackedKey(item) ?? "");
  const counts = {
    tv: committed.tv.filter(eligible).length,
    anime: committed.anime.filter(eligible).length,
    movie: committed.movie.filter(eligible).length,
  };
  const highest = Math.max(counts.tv, counts.anime, counts.movie);
  if (highest === 0) return [];
  const threshold = Math.floor(highest * SPARSE_CATEGORY_RATIO);
  return DISCOVER_CATEGORIES.filter(
    (category) =>
      nextPages[category] !== null &&
      topUpsUsed[category] < MAX_SPARSE_TOPUPS_PER_CATEGORY &&
      counts[category] < threshold,
  );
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
