import { rankTrailerVideos, youtubeWatchUrl, type TrailerVideoSource } from "../trailers/pick";
import { interleaveCandidates } from "../trailers/candidates";
import type { TrailerCandidateSource } from "../trailers/feed";
import { trailerTitleKey, type TrailerFeedItem, type TrailerMediaType, type TrailerVideo } from "../trailers/types";
import { getCached, setCached } from "./cache";
import { normalizeTmdbMedia, normalizeTmdbShowDetails } from "./normalize";
import { getTmdbShowDetails, requestTmdb, type TmdbMedia, type TmdbSearchResult } from "./tmdb";
import type { NormalizedShow } from "./types";

const LIST_TTL_MS = 30 * 60 * 1000;
const TRAILER_TTL_MS = 6 * 60 * 60 * 1000;
/** How far into each catalogue list the feed reads. */
const CATALOGUE_PAGES = 8;
/** How many of a title's videos are checked with YouTube before giving up on it. */
const MAX_CHECKED_VIDEOS = 3;

/** Stand-ins kept per title for when the first video cannot be embedded. */
const MAX_VIDEOS_PER_TITLE = 5;

// News, talk, reality and daily soaps fill TMDB's popular series lists. What
// they file under "trailer" is an episode recap or a channel promo.
const NEVER_A_TRAILER_GENRES = new Set([10763, 10764, 10766, 10767]);

type CatalogueMedia = TmdbMedia & { adult?: boolean; original_language?: string };
type CatalogueList = { path: string; mediaType?: TrailerMediaType };

// The order is the order titles are taken in, one from each list per round.
const CATALOGUE_LISTS: CatalogueList[] = [
  { path: "/trending/all/week" },
  { path: "/movie/now_playing", mediaType: "movie" },
  { path: "/tv/on_the_air", mediaType: "tv" },
  { path: "/movie/upcoming", mediaType: "movie" },
  { path: "/movie/popular", mediaType: "movie" },
  { path: "/tv/popular", mediaType: "tv" },
];

async function loadCatalogueList(list: CatalogueList, page: number): Promise<{ items: NormalizedShow[]; hasMore: boolean }> {
  const cacheKey = `tmdb-trailer-list:${list.path}:${page}`;
  const cached = getCached<{ items: NormalizedShow[]; hasMore: boolean }>(cacheKey);
  if (cached) return cached;

  const data = await requestTmdb<TmdbSearchResult>(list.path, { page, language: "en-US" });
  const items = (data.results as CatalogueMedia[])
    .map((media) => ({ ...media, media_type: list.mediaType ?? media.media_type }))
    .filter((media) =>
      (media.media_type === "movie" || media.media_type === "tv") &&
      !media.adult &&
      // The page is built around artwork. A title with none has no page.
      !!media.poster_path &&
      !!media.backdrop_path &&
      !media.genre_ids?.some((genre) => NEVER_A_TRAILER_GENRES.has(genre))
    )
    .map((media) => normalizeTmdbMedia(media));
  const result = { items, hasMore: page < Math.min(data.total_pages, CATALOGUE_PAGES) };
  setCached(cacheKey, result, LIST_TTL_MS);
  return result;
}

/**
 * The default candidate source: what is trending, in cinemas, on air, coming
 * soon and popular on TMDB, across movies and series. A list that fails is
 * skipped for that page; the page only fails when every list does.
 */
export const catalogueTrailerSource: TrailerCandidateSource = {
  async loadPage(page) {
    const settled = await Promise.allSettled(CATALOGUE_LISTS.map((list) => loadCatalogueList(list, page)));
    const loaded = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    if (!loaded.length) throw new Error("Could not load any trailer list.");
    return {
      items: interleaveCandidates(loaded.map((list) => list.items)),
      hasMore: loaded.some((list) => list.hasMore),
    };
  },
};

type TmdbVideosPayload = { results?: TrailerVideoSource[] };
type TmdbTrailerDetails = {
  id: number;
  original_language?: string;
  tagline?: string | null;
  runtime?: number | null;
  episode_run_time?: number[];
  genres?: { id: number; name: string }[];
  overview?: string;
  videos?: TmdbVideosPayload;
};

async function loadTrailerVideos(mediaType: TrailerMediaType, tmdbId: number) {
  const details = await requestTmdb<TmdbTrailerDetails>(`/${mediaType}/${tmdbId}`, {
    append_to_response: "videos",
    include_video_language: "en,null",
    language: "en-US",
  });
  let videos = rankTrailerVideos(details.videos?.results);
  const original = details.original_language;
  if (!videos.length && original && original !== "en") {
    // A film that was never cut in English still has a trailer in its own language.
    const local = await requestTmdb<TmdbVideosPayload>(`/${mediaType}/${tmdbId}/videos`, {
      include_video_language: original,
    });
    videos = rankTrailerVideos(local.results, [original]);
  }
  return { details, videos };
}

export type YoutubeAvailability = "ok" | "blocked" | "gone" | "unknown";

/**
 * Asks YouTube whether a video still exists and may be embedded. Region and
 * age limits are only known to the player, so "ok" is not a promise, and a
 * failed check never condemns a video.
 */
export async function checkYoutubeEmbed(key: string): Promise<YoutubeAvailability> {
  const cacheKey = `youtube-embed:${key}`;
  const cached = getCached<YoutubeAvailability>(cacheKey);
  if (cached) return cached;
  try {
    const response = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeWatchUrl(key))}`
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

async function embeddableVideos(videos: TrailerVideo[]): Promise<TrailerVideo[]> {
  // Only the head of the list is checked: it is what plays first. The rest
  // stay as stand-ins and are judged by the player if they are ever needed.
  for (let index = 0; index < Math.min(videos.length, MAX_CHECKED_VIDEOS); index += 1) {
    const availability = await checkYoutubeEmbed(videos[index].key);
    if (availability === "ok" || availability === "unknown") {
      return videos.slice(index, index + MAX_VIDEOS_PER_TITLE);
    }
  }
  return [];
}

/** Looks up a title's trailers. Resolves to null when there is nothing to play. */
export async function resolveTrailer(show: NormalizedShow): Promise<TrailerFeedItem | null> {
  const key = trailerTitleKey(show);
  if (!key || typeof show.tmdbId !== "number") return null;
  const mediaType = show.mediaType as TrailerMediaType;

  const cacheKey = `tmdb-trailer:${key}`;
  const cached = getCached<TrailerFeedItem | "none">(cacheKey);
  if (cached) return cached === "none" ? null : cached;

  const { details, videos: ranked } = await loadTrailerVideos(mediaType, show.tmdbId);
  const videos = await embeddableVideos(ranked);
  if (!videos.length) {
    setCached(cacheKey, "none", TRAILER_TTL_MS);
    return null;
  }

  const runtime = mediaType === "movie" ? details.runtime : details.episode_run_time?.[0];
  const item: TrailerFeedItem = {
    key,
    routeId: `tmdb:${mediaType}:${show.tmdbId}`,
    show: {
      ...show,
      overview: show.overview || details.overview,
      genres: details.genres?.map((genre) => genre.name) ?? show.genres,
    },
    videos,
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
