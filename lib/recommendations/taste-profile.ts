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

/** A title whose trailer the viewer liked. */
export type LikedRef = FavoriteRef & { likedAt: number };

export type SeedRelation = "favorite" | "watched" | "planned" | "liked";

export type TasteSeed = {
  key: string;
  mediaType: TasteMedia;
  tmdbId?: number;
  anilistId?: number;
  title?: string;
  weight: number;
  relation: SeedRelation;
  // A favourite, or something the viewer told us about on its own or in a short
  // sitting. Everything else is back catalogue whose place in their current
  // taste is a guess.
  confident: boolean;
  // When the viewer last added, watched or liked it.
  at?: number;
  // How far they are with it. Missing for what is not in the library.
  stage?: "planned" | "started" | "finished";
  // A favourite they gave up on all the same.
  dropped?: boolean;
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
// Titles marked one after another belong to one sitting. Working through a
// page of suggestions is a sitting of ten or twenty, and says what the viewer
// likes today. Filling in a library is one of hundreds, and its dates say when
// it was typed in, not when anything was watched. So a date counts for less
// the more titles share its sitting.
const SITTING_GAP_MS = 10 * 60 * 1000;
const SITTING_FULL_VALUE = 6;
const CONFIDENT_SHARE = 0.3;
const RECENCY_HALF_LIFE_DAYS = 120;
const UNDATED_RECENCY = 0.45;
// Next to a film watched, which is 1. A like costs one tap, so it is a hint
// that fades within weeks unless they add or watch the title.
const PLANNED_WEIGHT = 0.55;
const LIKED_WEIGHT = 0.3;
const LIKED_AND_TRACKED_WEIGHT = 0.15;
const LIKED_HALF_LIFE_DAYS = 30;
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

// How much each timestamp says about the viewer's taste right now, 0..1.
function sittingShares(rows: readonly TrackedRow[]) {
  const times = rows
    .map((row) => row.lastWatchedAt)
    .filter((time): time is number => typeof time === "number" && time > 0)
    .sort((a, b) => a - b);
  const shares = new Map<number, number>();
  for (let start = 0; start < times.length; ) {
    let end = start + 1;
    while (end < times.length && times[end] - times[end - 1] <= SITTING_GAP_MS) end++;
    const share = Math.min(1, SITTING_FULL_VALUE / (end - start));
    for (let i = start; i < end; i++) shares.set(times[i], share);
    start = end;
  }
  return shares;
}

function recencyOf(at: number, now: number, share = 1) {
  const age = Math.max(0, now - at) / DAY_MS;
  return Math.max(UNDATED_RECENCY, 0.35 + 1.65 * share * 0.5 ** (age / RECENCY_HALF_LIFE_DAYS));
}

const likeRecency = (at: number, now: number) => 2 * 0.5 ** (Math.max(0, now - at) / DAY_MS / LIKED_HALF_LIFE_DAYS);

function completion(row: TrackedRow) {
  const watched = Math.max(0, row.watchedEpisodesCount);
  if (row.status === "completed") return 1;
  if (row.totalEpisodes && row.totalEpisodes > 0) return Math.min(1, watched / row.totalEpisodes);
  return watched > 0 ? 0.5 : 0;
}

function stageOf(row: TrackedRow): TasteSeed["stage"] {
  if (row.status === "completed" || (row.mediaType === "movie" && row.watchedEpisodesCount > 0)) return "finished";
  return row.status === "plan_to_watch" && row.watchedEpisodesCount <= 0 ? "planned" : "started";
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
  now: number,
  likes: readonly LikedRef[] = []
): TasteProfile {
  const shares = sittingShares(rows);
  const liked = new Map<string, LikedRef>();
  for (const like of likes) {
    const key = rowKey(like);
    if (key) liked.set(key, like);
  }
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
    const at = typeof row.lastWatchedAt === "number" && row.lastWatchedAt > 0 ? row.lastWatchedAt : undefined;
    const share = at === undefined ? 0 : shares.get(at) ?? 0;
    const recency = at === undefined ? UNDATED_RECENCY : recencyOf(at, now, share);
    const like = liked.get(key);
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
      weight = PLANNED_WEIGHT * recency;
    } else {
      const status = row.status === "watching" ? 1.15 : row.status === "paused" ? 0.6 : 1;
      weight = status * engagement(row) * recency;
    }
    if (like) weight += LIKED_AND_TRACKED_WEIGHT * likeRecency(like.likedAt, now);
    if (favorite) {
      relation = "favorite";
      weight = Math.max(weight * FAVORITE_BOOST, FAVORITE_MIN_WEIGHT);
    }
    if (!(weight > 0)) continue;

    const existing = seeds.get(key);
    if (!existing || weight > existing.weight) {
      seeds.set(key, {
        ...base,
        weight,
        relation,
        confident: favorite || like !== undefined || share >= CONFIDENT_SHARE,
        at: Math.max(at ?? 0, like?.likedAt ?? 0) || undefined,
        stage: stageOf(row),
        ...(row.status === "dropped" ? { dropped: true } : null),
      });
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

  // A liked trailer says what they want to see next, tracked or not.
  for (const [key, like] of liked) {
    if (seeds.has(key) || avoid.has(key)) continue;
    seeds.set(key, {
      key,
      mediaType: like.mediaType,
      tmdbId: like.tmdbId ?? undefined,
      anilistId: like.anilistId ?? undefined,
      title: like.title ?? undefined,
      weight: LIKED_WEIGHT * likeRecency(like.likedAt, now),
      relation: "liked",
      confident: true,
      at: like.likedAt,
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
