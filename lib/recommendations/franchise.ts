import type { NormalizedShow } from "../api/types";
import { trackedTitleStates, type TrackedTitle } from "../trailers/candidates";
import { isJapaneseAnimation, tmdbGenreKeys } from "./genres";
import type { FranchiseMatch } from "./session";

// Verified relations between titles: revivals, spin-offs, films that carry a
// series on. They are kept by hand and by script on the backend
// (convex/franchises.ts) and join the ordinary picks here.

export type FranchiseRelation =
  | "spinoff"
  | "revival"
  | "sequel"
  | "prequel"
  | "continuation_movie"
  | "special_movie"
  | "more_seasons"
  | "remake"
  | "original"
  | "related_movie"
  // Another film of the same TMDB collection. Never stored: found while ranking.
  | "same_series";

export type FranchiseItem = {
  mediaType: "tv" | "movie";
  tmdbId: number;
  title: string;
  /** What this title is to the one it is listed under. */
  relation: FranchiseRelation;
  posterUrl?: string;
  backdropUrl?: string;
  firstAired?: string;
  overview?: string;
  genres?: string[];
  genreIds?: number[];
  rating?: number;
  voteCount?: number;
  originalLanguage?: string;
  originCountry?: string[];
};

export type FranchiseLink = { sourceKey: string; sourceTitle: string; item: FranchiseItem };

const REASONS: Record<FranchiseRelation, (title: string) => string> = {
  spinoff: (title) => `Spin-off of ${title}`,
  revival: (title) => `Revival of ${title}`,
  sequel: (title) => `Sequel to ${title}`,
  prequel: (title) => `Prequel to ${title}`,
  continuation_movie: (title) => `Continues ${title}`,
  special_movie: (title) => `Special from ${title}`,
  more_seasons: (title) => `More seasons of ${title}`,
  remake: (title) => `Remake of ${title}`,
  original: (title) => `The original behind ${title}`,
  related_movie: (title) => `Movie from ${title}`,
  // Not "sequel": release order is not story order, as Star Wars viewers know.
  same_series: (title) => `Same series as ${title}`,
};

export function isFranchiseRelation(relation: string): relation is FranchiseRelation {
  return Object.prototype.hasOwnProperty.call(REASONS, relation);
}

/** Why a franchise title is suggested, naming the title of theirs it belongs to. */
export const franchiseReason = (relation: FranchiseRelation, title: string) => REASONS[relation](title);

export type RelationTone = "revival" | "spinoff" | "movie" | "neutral";

const LABELS: Record<FranchiseRelation, { label: string; tone: RelationTone }> = {
  spinoff: { label: "Spin-off", tone: "spinoff" },
  revival: { label: "Revival", tone: "revival" },
  sequel: { label: "Sequel", tone: "revival" },
  prequel: { label: "Prequel", tone: "spinoff" },
  continuation_movie: { label: "Sequel Movie", tone: "movie" },
  special_movie: { label: "Special", tone: "movie" },
  more_seasons: { label: "More Seasons", tone: "revival" },
  remake: { label: "Remake", tone: "neutral" },
  original: { label: "Original", tone: "neutral" },
  related_movie: { label: "Movie", tone: "movie" },
  same_series: { label: "Movie", tone: "movie" },
};

export const franchiseLabel = (relation: FranchiseRelation) => LABELS[relation];

/** The story goes on in this one, rather than next to it. */
export function continuesStory(relation: FranchiseRelation) {
  return relation === "sequel" || relation === "revival" || relation === "continuation_movie" || relation === "more_seasons";
}

/**
 * A title as it reads under its own series, where a narrow card would cut it
 * off before the part that tells it apart: "My Hero Academia: Heroes Rising"
 * is "Heroes Rising" there.
 */
export function titleWithin(title: string, series: string) {
  if (!series || !title.toLowerCase().startsWith(series.toLowerCase())) return title;
  const rest = /^(?::\s*|\s+[-–—]\s+)(\S.{2,})$/.exec(title.slice(series.length));
  return rest ? rest[1] : title;
}

export function franchiseShow(item: FranchiseItem): NormalizedShow {
  return {
    id: `tmdb:${item.tmdbId}`,
    mediaType: item.mediaType,
    tmdbId: item.tmdbId,
    title: item.title,
    posterUrl: item.posterUrl,
    backdropUrl: item.backdropUrl,
    firstAired: item.firstAired || undefined,
    overview: item.overview,
    genres: item.genres,
    rating: item.rating,
  };
}

const sameName = (title: string, year: string | number | null | undefined) =>
  `${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")}:${year ?? ""}`;

/**
 * The franchise titles worth suggesting to this viewer. Leaves out what the
 * library holds, also where it is tracked as anime under another provider's
 * id, and whatever only follows from a title they dropped. `seen` are trailers
 * they have watched lately, keyed like feed items.
 */
export function franchiseMatches(
  links: readonly FranchiseLink[],
  library: readonly (TrackedTitle & { title?: string | null; year?: number | null })[],
  seen?: ReadonlySet<string>
): FranchiseMatch[] {
  const states = trackedTitleStates(library);
  const dropped = new Set(
    library.flatMap(({ status, mediaType, tmdbId }) =>
      status === "dropped" && tmdbId !== null ? [`${mediaType === "anime" ? "tv" : mediaType}:${tmdbId}`] : []
    )
  );
  const anime = new Set(
    library.flatMap(({ mediaType, title, year }) => (mediaType === "anime" && title && year ? [sameName(title, year)] : []))
  );
  const matches = new Map<string, FranchiseMatch>();
  for (const { sourceKey, sourceTitle, item } of links) {
    const key = `${item.mediaType}:${item.tmdbId}`;
    // On the watchlist it may still turn up among new titles, where it needs its reason.
    const state = states.get(key);
    if (matches.has(key) || dropped.has(sourceKey) || (state && state !== "watchlist")) continue;
    if (anime.has(sameName(item.title, item.firstAired?.slice(0, 4)))) continue;
    matches.set(key, {
      sourceKey,
      title: sourceTitle,
      relation: item.relation,
      rested: !seen?.has(key),
      candidate: {
        show: franchiseShow(item),
        signals: {
          genres: tmdbGenreKeys(item.genreIds),
          voteAverage: item.rating ?? 0,
          voteCount: item.voteCount ?? 0,
          japaneseAnimation: isJapaneseAnimation(item),
        },
      },
    });
  }
  return [...matches.values()];
}

/**
 * Everything to show under a movie: its verified relations and the rest of its
 * series, once each, in the order they came out. What has no date comes last.
 */
export function withCollection(items: readonly FranchiseItem[], collection: readonly FranchiseItem[], currentId: number) {
  const merged = new Map<string, FranchiseItem>();
  for (const item of [...items, ...collection]) {
    const key = `${item.mediaType}:${item.tmdbId}`;
    if (key !== `movie:${currentId}` && !merged.has(key)) merged.set(key, item);
  }
  return [...merged.values()].sort((a, b) => (a.firstAired || "9999").localeCompare(b.firstAired || "9999"));
}
