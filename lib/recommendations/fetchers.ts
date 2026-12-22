import { getAniListRecommendations } from "../api/anilist";
import {
  getTmdbAcclaimedCandidates,
  getTmdbSeedRecommendations,
  getTmdbTrendingCandidates,
  type TmdbCandidate,
  type TmdbCandidateSignals,
} from "../api/tmdb";
import { anilistGenreKeys, ANIMATION, tmdbGenreKeys } from "./genres";
import type { ForYouFetchers, SourceCandidate } from "./session";

const ANIME_REQUEST_TIMEOUT_MS = 12_000;
const ANIME_PAGE_SIZE = 10;

// Anime as viewers mean it: Japanese animation. Western cartoons and
// animation from elsewhere stay with TV.
function japaneseAnimation(signals: TmdbCandidateSignals) {
  if (!signals.genreIds.includes(16)) return false;
  return signals.originalLanguage ? signals.originalLanguage === "ja" : Boolean(signals.originCountry?.includes("JP"));
}

export function fromTmdb({ show, signals }: TmdbCandidate): SourceCandidate {
  return {
    show,
    signals: {
      genres: tmdbGenreKeys(signals.genreIds),
      voteAverage: signals.voteAverage,
      voteCount: signals.voteCount,
      japaneseAnimation: japaneseAnimation(signals),
    },
  };
}

// The anime provider can hang without failing. Give up so the rest of the
// page is not held back by it.
async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, parent: AbortSignal | undefined, label: string) {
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
          reject(new Error(`${label} timed out after ${ANIME_REQUEST_TIMEOUT_MS}ms`));
        }, ANIME_REQUEST_TIMEOUT_MS);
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
            japaneseAnimation: seed.mediaType === "tv" && japaneseAnimation(result.seed),
          }
        : null,
      candidates: result.candidates.map(fromTmdb),
      hasMore: page < result.totalPages,
    };
  },
  async trending(mediaType, signal) {
    return (await getTmdbTrendingCandidates(mediaType, { signal })).map(fromTmdb);
  },
  async acclaimed(bucket, page, signal) {
    return (await getTmdbAcclaimedCandidates(bucket, page, { signal })).map(fromTmdb);
  },
};
