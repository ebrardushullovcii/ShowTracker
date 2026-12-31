import { getAniListRecommendations } from "../api/anilist";
import { getTmdbCollection } from "../api/collections";
import {
  getTmdbAcclaimedCandidates,
  getTmdbSeedRecommendations,
  getTmdbTrendingCandidates,
  type TmdbCandidate,
} from "../api/tmdb";
import { anilistGenreKeys, ANIMATION, isJapaneseAnimation, tmdbGenreKeys } from "./genres";
import type { ForYouFetchers, SourceCandidate } from "./session";

const ANIME_REQUEST_TIMEOUT_MS = 12_000;
const ANIME_PAGE_SIZE = 10;
/** The rest of a film's series is an addition. A page does not wait long for it. */
const SERIES_TIMEOUT_MS = 4_000;

export function fromTmdb({ show, signals }: TmdbCandidate): SourceCandidate {
  return {
    show,
    signals: {
      genres: tmdbGenreKeys(signals.genreIds),
      voteAverage: signals.voteAverage,
      voteCount: signals.voteCount,
      japaneseAnimation: isJapaneseAnimation(signals),
    },
  };
}

// A provider can hang without failing. Give up so the rest of the page is not
// held back by it.
async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  parent: AbortSignal | undefined,
  label: string,
  timeoutMs = ANIME_REQUEST_TIMEOUT_MS
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent?.addEventListener("abort", abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
  }
}

export const forYouFetchers: ForYouFetchers = {
  async seedRecommendations(seed, page, signal) {
    if (seed.mediaType === "anime") {
      if (typeof seed.anilistId !== "number") return { seed: null, candidates: [], hasMore: false };
      const anilistId = seed.anilistId;
      const result = await withTimeout(
        (timeoutSignal) => getAniListRecommendations(anilistId, page, ANIME_PAGE_SIZE, { signal: timeoutSignal }),
        signal,
        "Anime recommendations"
      );
      return {
        seed: page === 1 ? { title: seed.title, genres: [ANIMATION], voteAverage: 0, voteCount: 0, japaneseAnimation: true } : null,
        candidates: result.items.map((show) => ({
          show,
          signals: {
            genres: anilistGenreKeys(show.genres),
            voteAverage: show.rating ?? 0,
            voteCount: null,
            japaneseAnimation: true,
          },
        })),
        hasMore: result.pageInfo.currentPage < result.pageInfo.lastPage,
      };
    }

    if (typeof seed.tmdbId !== "number") return { seed: null, candidates: [], hasMore: false };
    const result = await getTmdbSeedRecommendations(seed.mediaType, seed.tmdbId, page, { signal });
    return {
      seed: result.seed
        ? {
            title: result.seed.title || undefined,
            genres: tmdbGenreKeys(result.seed.genreIds),
            voteAverage: result.seed.voteAverage,
            voteCount: result.seed.voteCount,
            japaneseAnimation: seed.mediaType === "tv" && isJapaneseAnimation(result.seed),
          }
        : null,
      collectionId: result.seed?.collectionId,
      candidates: result.candidates.map(fromTmdb),
      hasMore: page < result.totalPages,
    };
  },
  async movieSeries(collectionId, signal) {
    const movies = await withTimeout(
      (timeoutSignal) => getTmdbCollection(collectionId, timeoutSignal),
      signal,
      "Movie series",
      SERIES_TIMEOUT_MS
    );
    return movies.map(fromTmdb);
  },
  async trending(mediaType, signal) {
    return (await getTmdbTrendingCandidates(mediaType, { signal })).map(fromTmdb);
  },
  async acclaimed(bucket, page, signal) {
    return (await getTmdbAcclaimedCandidates(bucket, page, { signal })).map(fromTmdb);
  },
};
