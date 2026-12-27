import { fromTmdb } from "../recommendations/fetchers";
import type { SourceCandidate } from "../recommendations/session";
import { pickTrailerArt, type TrailerImageSource } from "../trailers/art";
import { detailsBucket, matchesType, showBucket, trailerBucket } from "../trailers/filter";
import { rankTrailerVideos, youtubeWatchUrl, type TrailerVideoSource } from "../trailers/pick";
import { freshVideos, returningSeason, whatReturns, type ReturningRow, type SeasonFacts } from "../trailers/returning";
import {
  trailerScope,
  trailerTitleKey,
  type TrailerFeedItem,
  type TrailerMediaType,
  type TrailerScope,
  type TrailerType,
  type TrailerVideo,
} from "../trailers/types";
import { getCached, setCached } from "./cache";
import { normalizeTmdbShowDetails } from "./normalize";
import { getTmdbCandidateList, getTmdbShowDetails, requestTmdb, type TmdbShowDetails } from "./tmdb";
import type { NormalizedShow } from "./types";

const TRAILER_TTL_MS = 6 * 60 * 60 * 1000;
/** How far into each list of fresh titles the feed reads. */
const FRESH_PAGES = 4;
/** How many of a title's videos are checked with YouTube before giving up on it. */
const MAX_CHECKED_VIDEOS = 3;

/** Stand-ins kept per title for when the first video cannot be embedded. */
const MAX_VIDEOS_PER_TITLE = 5;

const DAY_MS = 86_400_000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

// News, talk, reality and daily soaps fill TMDB's series lists. What they file
// under "trailer" is an episode recap or a channel promo.
const NEVER_A_TRAILER_GENRES = [10763, 10764, 10766, 10767];

type FreshList = {
  mediaType: TrailerMediaType;
  anime?: boolean;
  path: string;
  params?: () => Record<string, string | number>;
  /** Released no longer ago than this. Trending lists carry decades-old series. */
  maxAgeDays?: number;
};

const series = (from: number, to: number, extra: Record<string, string | number> = {}) => () => ({
  "first_air_date.gte": isoDay(from),
  "first_air_date.lte": isoDay(to),
  sort_by: "popularity.desc",
  without_genres: NEVER_A_TRAILER_GENRES.join(","),
  ...extra,
});
const ANIME = { with_genres: 16, with_original_language: "ja" };

const TRENDING: FreshList[] = [
  { mediaType: "movie", path: "/trending/movie/week", maxAgeDays: 200 },
  { mediaType: "tv", path: "/trending/tv/week", maxAgeDays: 300 },
];

// What is announced, and what came out lately. Everything older that is out
// comes from the For You engine, which looks at any year.
const FRESH_LISTS: Record<TrailerScope, FreshList[]> = {
  upcoming: [
    {
      mediaType: "movie",
      path: "/discover/movie",
      params: () => ({
        "primary_release_date.gte": isoDay(1),
        "primary_release_date.lte": isoDay(400),
        sort_by: "popularity.desc",
        include_adult: "false",
      }),
    },
    { mediaType: "tv", path: "/discover/tv", params: series(1, 300) },
    ...TRENDING,
    { mediaType: "tv", path: "/discover/tv", anime: true, params: series(1, 300, ANIME) },
  ],
  out: [
    ...TRENDING,
    { mediaType: "movie", path: "/movie/now_playing", maxAgeDays: 200 },
    { mediaType: "tv", path: "/discover/tv", params: series(-180, 0), maxAgeDays: 180 },
    { mediaType: "tv", path: "/discover/tv", anime: true, params: series(-120, 0, ANIME), maxAgeDays: 120 },
    {
      mediaType: "tv", path: "/discover/tv", anime: true,
      params: () => ({ ...ANIME, "first_air_date.lte": isoDay(0), sort_by: "popularity.desc" }),
    },
  ],
};

/**
 * New or upcoming movies, series and anime people are talking about. A list
 * that fails is skipped for that page; the page only fails when every list does.
 */
export async function loadFreshTitles(
  scope: TrailerScope,
  page: number,
  refresh?: AbortSignal,
  types: readonly TrailerType[] = []
): Promise<{ lists: SourceCandidate[][]; hasMore: boolean }> {
  const lists = FRESH_LISTS[scope].filter((list) => matchesType(types, list.anime ? "anime" : list.mediaType));
  const settled = await Promise.allSettled(
    lists.map(async ({ mediaType, path, params, maxAgeDays }) => {
      const { candidates, hasMore } = await getTmdbCandidateList(mediaType, path, {
        ...params?.(),
        page,
        language: "en-US",
      }, refresh ? { cache: false, signal: refresh } : undefined);
      const oldest = maxAgeDays === undefined ? "" : isoDay(-maxAgeDays - 1);
      const fresh = candidates.filter(
        ({ show, signals }) =>
          // The page is built around artwork. A title with none has no page.
          !!show.posterUrl &&
          !!show.backdropUrl &&
          (show.firstAired ?? "") >= oldest &&
          trailerScope(show.firstAired, Date.now()) === scope &&
          !signals.genreIds.some((genre) => NEVER_A_TRAILER_GENRES.includes(genre))
      );
      return {
        fresh: fresh.map(fromTmdb).filter(({ show, signals }) => matchesType(types, showBucket(show, signals.japaneseAnimation))),
        hasMore,
      };
    })
  );
  const loaded = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  if (!loaded.length) throw new Error("Could not load any list of fresh titles.");
  return {
    lists: loaded.map((list) => list.fresh),
    hasMore: page < FRESH_PAGES && loaded.some((list) => list.hasMore),
  };
}

type TmdbVideosPayload = { results?: TrailerVideoSource[] };
type TmdbTrailerDetails = {
  id: number;
  original_language?: string;
  tagline?: string | null;
  runtime?: number | null;
  episode_run_time?: number[];
  genres?: { id: number; name: string }[];
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  vote_count?: number;
  videos?: TmdbVideosPayload;
  images?: { posters?: TrailerImageSource[]; backdrops?: TrailerImageSource[]; logos?: TrailerImageSource[] };
};

/** A score from a handful of early votes says nothing yet. */
const MIN_VOTES_SHOWN = 50;

async function loadTrailerVideos(mediaType: TrailerMediaType, tmdbId: number, signal?: AbortSignal) {
  const details = await requestTmdb<TmdbTrailerDetails>(`/${mediaType}/${tmdbId}`, {
    append_to_response: "videos,images",
    include_video_language: "en,null",
    include_image_language: "en,null",
    language: "en-US",
  }, { signal });
  // The feed only offers series the viewer has not started.
  const audience = { newcomer: mediaType === "tv" };
  let videos = rankTrailerVideos(details.videos?.results, ["en"], audience);
  const original = details.original_language;
  if (!videos.length && original && original !== "en") {
    // A film that was never cut in English still has a trailer in its own language.
    const local = await requestTmdb<TmdbVideosPayload>(`/${mediaType}/${tmdbId}/videos`, {
      include_video_language: original,
    }, { signal });
    videos = rankTrailerVideos(local.results, [original], audience);
  }
  return { details, videos };
}

export type YoutubeAvailability = "ok" | "blocked" | "gone" | "unknown";

/**
 * Asks YouTube whether a video still exists and may be embedded. Region and
 * age limits are only known to the player, so "ok" is not a promise, and a
 * failed check never condemns a video.
 */
export async function checkYoutubeEmbed(key: string, signal?: AbortSignal): Promise<YoutubeAvailability> {
  const cacheKey = `youtube-embed:${key}`;
  const cached = getCached<YoutubeAvailability>(cacheKey);
  if (cached) return cached;
  try {
    const response = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeWatchUrl(key))}`,
      { signal }
    );
    // 401/403: embedding is switched off. 400/404: the video is gone or private.
    const result: YoutubeAvailability = response.ok
      ? "ok"
      : response.status === 401 || response.status === 403
        ? "blocked"
        : response.status === 400 || response.status === 404
          ? "gone"
          : "unknown";
    if (result !== "unknown") setCached(cacheKey, result, TRAILER_TTL_MS);
    return result;
  } catch {
    return "unknown";
  }
}

async function embeddableVideos(videos: TrailerVideo[], signal?: AbortSignal): Promise<TrailerVideo[]> {
  // Only the head of the list is checked: it is what plays first. The rest
  // stay as stand-ins and are judged by the player if they are ever needed.
  for (let index = 0; index < Math.min(videos.length, MAX_CHECKED_VIDEOS); index += 1) {
    const availability = await checkYoutubeEmbed(videos[index].key, signal);
    if (signal?.aborted) return [];
    if (availability === "ok" || availability === "unknown") {
      return videos.slice(index, index + MAX_VIDEOS_PER_TITLE);
    }
  }
  return [];
}

/** Looks up a title's trailers. Resolves to null when there is nothing to play. */
export async function resolveTrailer(
  show: NormalizedShow,
  signal?: AbortSignal,
  bucket?: TrailerType,
  types: readonly TrailerType[] = []
): Promise<TrailerFeedItem | null> {
  const key = trailerTitleKey(show);
  if (!key || typeof show.tmdbId !== "number") return null;
  const mediaType = show.mediaType as TrailerMediaType;

  const cacheKey = `tmdb-trailer:${key}`;
  const cached = getCached<TrailerFeedItem | "none">(cacheKey);
  if (cached) return cached === "none" || !matchesType(types, trailerBucket(cached)) ? null : cached;

  const { details, videos: ranked } = await loadTrailerVideos(mediaType, show.tmdbId, signal);
  const mediaBucket = detailsBucket(show, details, bucket);
  if (!matchesType(types, mediaBucket) || signal?.aborted) return null;
  const videos = await embeddableVideos(ranked, signal);
  if (signal?.aborted) return null;
  if (!videos.length) {
    setCached(cacheKey, "none", TRAILER_TTL_MS);
    return null;
  }

  const runtime = mediaType === "movie" ? details.runtime : details.episode_run_time?.[0];
  const item: TrailerFeedItem = {
    key,
    mediaBucket,
    routeId: `tmdb:${mediaType}:${show.tmdbId}`,
    show: {
      ...show,
      overview: show.overview || details.overview,
      genres: details.genres?.map((genre) => genre.name) ?? show.genres,
      rating: (details.vote_count ?? 0) >= MIN_VOTES_SHOWN ? details.vote_average : undefined,
    },
    videos,
    foreign: !!details.original_language && details.original_language !== "en",
    art: pickTrailerArt(details.images, details.poster_path),
    tagline: details.tagline?.trim() || undefined,
    runtimeMinutes: typeof runtime === "number" && runtime > 0 ? runtime : undefined,
  };
  setCached(cacheKey, item, TRAILER_TTL_MS);
  return item;
}

/**
 * What `shows.addToWatchlist` stores for a title: the full TMDB details, the
 * same record the title's own page saves when it is tracked from there.
 */
export async function loadWatchlistPayload(show: NormalizedShow) {
  if (typeof show.tmdbId !== "number" || (show.mediaType !== "movie" && show.mediaType !== "tv")) {
    throw new Error("Only TMDB movies and series can be added from a trailer.");
  }
  const details = normalizeTmdbShowDetails(show.mediaType, await getTmdbShowDetails(show.mediaType, show.tmdbId));
  return {
    tmdbId: details.tmdbId,
    imdbId: details.imdbId,
    mediaType: details.mediaType,
    title: details.title,
    overview: details.overview,
    posterUrl: details.posterUrl,
    backdropUrl: details.backdropUrl,
    genres: details.genres,
    status: details.status,
    totalEpisodes: details.totalEpisodes,
    totalSeasons: details.totalSeasons,
    episodeRuntime: details.episodeRuntime,
    rating: details.rating,
    firstAired: details.firstAired,
    lastUpdated: Date.now(),
  };
}

const RETURNING_LIST_PAGES = 3;

/**
 * Series that have been around and have episodes ahead, best known first.
 * Three requests that say where in a library to look for a new season.
 */
export async function loadReturningSoon(): Promise<ReadonlySet<number>> {
  const pages = await Promise.all(
    Array.from({ length: RETURNING_LIST_PAGES }, (_, index) =>
      getTmdbCandidateList("tv", "/discover/tv", {
        "air_date.gte": isoDay(1),
        "air_date.lte": isoDay(300),
        "first_air_date.lte": isoDay(-300),
        sort_by: "vote_count.desc",
        without_genres: NEVER_A_TRAILER_GENRES.join(","),
        page: index + 1,
      })
    )
  );
  return new Set(pages.flatMap((page) => page.candidates.flatMap(({ show }) => (show.tmdbId ? [show.tmdbId] : []))));
}

/**
 * The trailer for the season a viewer of this show has ahead, if one came out
 * lately. Season trailers are filed under the season, not under the series.
 */
export async function loadReturningTrailer(
  row: ReturningRow,
  options?: { cache?: boolean; signal?: AbortSignal },
  types: readonly TrailerType[] = []
): Promise<TrailerFeedItem | null | undefined> {
  const id = row.tmdbId;
  if (id === null) return null;
  const now = Date.now();
  const details = await requestTmdb<TmdbTrailerDetails & SeasonFacts & TmdbShowDetails>(`/tv/${id}`, {
    append_to_response: "images",
    include_image_language: "en,null",
    language: "en-US",
  }, options);
  const mediaBucket = detailsBucket(row, details);
  if (!matchesType(types, mediaBucket) || options?.signal?.aborted) return undefined;
  const returns = whatReturns(details, row.watchedEpisodesCount, now);
  if (!returns) return null;

  const original = details.original_language;
  const languages = ["en", ...(original && original !== "en" ? [original] : [])];
  for (const season of returns.seasons) {
    const listed = await requestTmdb<TmdbVideosPayload>(`/tv/${id}/season/${season.number}/videos`, {
      include_video_language: [...languages, "null"].join(","),
    }, options);
    const videos = await embeddableVideos(rankTrailerVideos(freshVideos(listed.results, now), languages, { strict: true }), options?.signal);
    if (options?.signal?.aborted) return undefined;
    if (!videos.length) continue;
    return {
      key: `tv:${id}`,
      mediaBucket,
      routeId: `tmdb:tv:${id}`,
      show: normalizeTmdbShowDetails("tv", details),
      videos,
      foreign: !!original && original !== "en",
      art: pickTrailerArt(details.images, details.poster_path),
      tagline: details.tagline?.trim() || undefined,
      returning: { season: returningSeason(returns.kind, season.number, videos[0].name), airs: season.airs },
    };
  }
  return null;
}
