export type TasteMedia = "tv" | "movie" | "anime";
export type TrackedStatus = "watching" | "paused" | "dropped" | "completed" | "plan_to_watch";

export type TrackedRow = {
  mediaType: TasteMedia;
  tmdbId: number | null;
  anilistId: number | null;
  status: TrackedStatus;
  watchedEpisodesCount: number;
  totalEpisodes: number | null;
  // Absent on a backend that predates taste ranking.
  title?: string | null;
  year?: number | null;
  lastWatchedAt?: number | null;
};

export type FavoriteRef = {
  mediaType: TasteMedia;
  tmdbId?: number | null;
  anilistId?: number | null;
  title?: string | null;
};

export type SeedRelation = "favorite" | "watched" | "planned";

export type TasteSeed = {
  key: string;
  mediaType: TasteMedia;
  tmdbId?: number;
  anilistId?: number;
  title?: string;
  weight: number;
  relation: SeedRelation;
  // A favourite or individually dated activity. Everything else is back
  // catalogue whose place in the viewer's current taste is a guess.
  confident: boolean;
};

export type TasteProfile = {
  seeds: TasteSeed[];
  // Titles given up early: mild evidence against what resembles them.
  avoid: TasteSeed[];
  // Release years the library thins out below: a quarter of it is older than
  // `early`, a tenth older than `floor`.
  era: Record<TasteMedia, { floor: number; early: number } | null>;
};

const DAY_MS = 24 * 60 * 60 * 1000;
// An import or a catch-up session stamps many titles within minutes. Those
// timestamps say when the library was filled in, not when anything was watched.
const BULK_WINDOW_MS = 20 * 60 * 1000;
const BULK_MIN_TITLES = 6;
const RECENCY_HALF_LIFE_DAYS = 120;
const UNDATED_RECENCY = 0.45;
const FAVORITE_BOOST = 2.5;
const FAVORITE_MIN_WEIGHT = 2;
const ERA_MIN_SAMPLES = 10;

export function seedKey(mediaType: TasteMedia, id: number) {
  return `${mediaType}:${id}`;
}

function rowKey(row: { mediaType: TasteMedia; tmdbId?: number | null; anilistId?: number | null }) {
  if (row.mediaType === "anime") {
    return typeof row.anilistId === "number" ? seedKey("anime", row.anilistId) : null;
  }
  return typeof row.tmdbId === "number" ? seedKey(row.mediaType, row.tmdbId) : null;
}

// Timestamps that belong to a burst of library edits.
function bulkTimestamps(rows: readonly TrackedRow[]) {
  const times = rows
    .map((row) => row.lastWatchedAt)
    .filter((time): time is number => typeof time === "number" && time > 0)
    .sort((a, b) => a - b);
  const bulk = new Set<number>();
  let start = 0;
  for (let end = 0; end < times.length; end++) {
    while (times[end] - times[start] > BULK_WINDOW_MS) start++;
    if (end - start + 1 >= BULK_MIN_TITLES) {
      for (let i = start; i <= end; i++) bulk.add(times[i]);
    }
  }
  return bulk;
}

function completion(row: TrackedRow) {
  const watched = Math.max(0, row.watchedEpisodesCount);
  if (row.status === "completed") return 1;
  if (row.totalEpisodes && row.totalEpisodes > 0) return Math.min(1, watched / row.totalEpisodes);
  return watched > 0 ? 0.5 : 0;
}

// Finishing a long series says more than finishing a short one, and both say
// more than sampling a few episodes.
function engagement(row: TrackedRow) {
  if (row.mediaType === "movie") return 1;
  const watched = Math.max(0, row.watchedEpisodesCount, row.status === "completed" ? 1 : 0);
  const depth = Math.min(3, Math.log10(1 + watched));
  return (0.45 + 0.55 * completion(row)) * (0.7 + 0.3 * depth);
}

function percentile(sorted: number[], fraction: number) {
  return sorted[Math.floor(fraction * (sorted.length - 1))];
}

// Recent activity read straight from the watch indexes. The tracked rows are
// capped, so in a very large library the newest activity can be missing from
// them; this puts it back and fills in titles the rows may not carry.
export type RecentActivity = Partial<TrackedRow> & Pick<TrackedRow, "mediaType">;

export function withRecentActivity(rows: readonly TrackedRow[], recent: readonly RecentActivity[]) {
  const merged = new Map<string, TrackedRow>();
  const extra: TrackedRow[] = [];
  for (const row of rows) {
    const key = rowKey(row);
    if (key) merged.set(key, row);
    else extra.push(row);
  }
  for (const item of recent) {
    const key = rowKey(item);
    if (!key) continue;
    const row = merged.get(key);
    merged.set(key, {
      mediaType: item.mediaType,
      tmdbId: item.tmdbId ?? null,
      anilistId: item.anilistId ?? null,
      // The index only lists titles the viewer has started.
      status: row?.status ?? item.status ?? "watching",
      watchedEpisodesCount: row?.watchedEpisodesCount ?? item.watchedEpisodesCount ?? 1,
      totalEpisodes: row?.totalEpisodes ?? item.totalEpisodes ?? null,
      title: row?.title ?? item.title,
      year: row?.year ?? item.year,
      lastWatchedAt: row?.lastWatchedAt ?? item.lastWatchedAt,
    });
  }
  return [...merged.values(), ...extra];
}

export function buildTasteProfile(
  rows: readonly TrackedRow[],
  favorites: readonly FavoriteRef[],
  now: number
): TasteProfile {
  const bulk = bulkTimestamps(rows);
  const favoriteKeys = new Set<string>();
  for (const favorite of favorites) {
    const key = rowKey(favorite);
    if (key) favoriteKeys.add(key);
  }

  const seeds = new Map<string, TasteSeed>();
  const avoid = new Map<string, TasteSeed>();
  const years: Record<TasteMedia, number[]> = { tv: [], movie: [], anime: [] };

  for (const row of rows) {
    const key = rowKey(row);
    if (!key) continue;
    const favorite = favoriteKeys.has(key);
    const dated =
      typeof row.lastWatchedAt === "number" && row.lastWatchedAt > 0 && !bulk.has(row.lastWatchedAt);
    const recency = dated
      ? 0.35 + 1.65 * 0.5 ** (Math.max(0, now - row.lastWatchedAt!) / DAY_MS / RECENCY_HALF_LIFE_DAYS)
      : UNDATED_RECENCY;
    const base = {
      key,
      mediaType: row.mediaType,
      tmdbId: row.tmdbId ?? undefined,
      anilistId: row.anilistId ?? undefined,
      title: row.title ?? undefined,
    };

    let weight: number;
    let relation: SeedRelation = "watched";
    if (row.status === "dropped" && !favorite) {
      // Giving up early is a dislike. Giving up late is ambiguous: liked for a
      // long while, then outgrown. It counts neither for nor against.
      const dislike = 1 - completion(row) / 0.5;
      if (dislike >= 0.3) avoid.set(key, { ...base, weight: dislike, relation, confident: true });
      continue;
    } else if (row.status === "plan_to_watch" && row.watchedEpisodesCount <= 0) {
      relation = "planned";
      weight = 0.55 * recency;
    } else {
      const status = row.status === "watching" ? 1.15 : row.status === "paused" ? 0.6 : 1;
      weight = status * engagement(row) * recency;
    }
    if (favorite) {
      relation = "favorite";
      weight = Math.max(weight * FAVORITE_BOOST, FAVORITE_MIN_WEIGHT);
    }
    if (!(weight > 0)) continue;

    const existing = seeds.get(key);
    if (!existing || weight > existing.weight) {
      seeds.set(key, { ...base, weight, relation, confident: favorite || dated });
    }
    if (typeof row.year === "number" && row.year > 1900) years[row.mediaType].push(row.year);
  }

  // A favourite the viewer never tracked still says what they love.
  for (const favorite of favorites) {
    const key = rowKey(favorite);
    if (!key || seeds.has(key)) continue;
    avoid.delete(key);
    seeds.set(key, {
      key,
      mediaType: favorite.mediaType,
      tmdbId: favorite.tmdbId ?? undefined,
      anilistId: favorite.anilistId ?? undefined,
      title: favorite.title ?? undefined,
      weight: FAVORITE_MIN_WEIGHT,
      relation: "favorite",
      confident: true,
    });
  }

  const byWeight = (a: TasteSeed, b: TasteSeed) => b.weight - a.weight || a.key.localeCompare(b.key);
  const era = { tv: null, movie: null, anime: null } as TasteProfile["era"];
  for (const media of ["tv", "movie", "anime"] as const) {
    const sorted = years[media].sort((a, b) => a - b);
    if (sorted.length >= ERA_MIN_SAMPLES) {
      era[media] = { floor: percentile(sorted, 0.1), early: percentile(sorted, 0.25) };
    }
  }

  return {
    seeds: [...seeds.values()].sort(byWeight),
    avoid: [...avoid.values()].sort(byWeight),
    era,
  };
}
