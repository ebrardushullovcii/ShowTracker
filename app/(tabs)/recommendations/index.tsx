import { Ionicons } from "@expo/vector-icons";
import { Link } from "expo-router";
import { deviceStorage } from "@/lib/auth/token-storage";
import { freshFirst, readRecent, rememberBatch, rotate, type RecTab } from "@/lib/recommendation-rotation";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { SegmentedControl } from "@/components/SegmentedControl";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import {
  getPosterGridCellStyle,
  getPosterGridColumnCount,
  PAGE_SCROLL_CONTENT_STYLE,
  POSTER_GRID_GAP,
} from "@/constants/layout";
import { ScreenWrapper, PageHeading, pageGridWidth, pageListProps } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import {
  getMovieRecommendations,
  getTvRecommendations,
  getSimilarMovies,
  getSimilarTv,
} from "@/lib/api/tmdb";
import { getAniListRecommendations } from "@/lib/api/anilist";
import type { NormalizedShow } from "@/lib/api/types";
import { createShowRouteId } from "@/lib/show-route";

type TrackedDisplayState = {
  status: string;
  watchedEpisodesCount: number;
  totalEpisodes: number | null;
};

const tabOptions = [
  { value: "all" as const, label: "All" },
  { value: "tv" as const, label: "TV Shows" },
  { value: "anime" as const, label: "Anime" },
  { value: "movie" as const, label: "Movies" },
];

const MAX_TMDB_SEEDS_PER_CATEGORY = 5;
const MAX_ANIME_SEEDS_PER_CATEGORY = 2;
const ANIME_RATE_LIMIT_COOLDOWN_MS = 90_000;
const ANIME_REQUEST_TIMEOUT_MS = 12_000;
const EMPTY_STREAK_THRESHOLD = 3;
const isRecommendationsDebugEnabled =
  __DEV__ && process.env.EXPO_PUBLIC_DEBUG_RECOMMENDATIONS === "1";

function logRecommendationsDebug(event: string, payload: Record<string, unknown>) {
  if (!isRecommendationsDebugEnabled) return;
  console.log(`[ForYou] ${event}`, payload);
}

function isRateLimitError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: number }).status === 429
  );
}

function isTimeoutError(error: unknown) {
  return error instanceof Error && error.message.includes("timed out after");
}

function withTimeout<T>(
  promiseFactory: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string,
  controller?: AbortController
): Promise<T> {
  return new Promise((resolve, reject) => {
    const activeController = controller ?? new AbortController();
    let isSettled = false;

    const settle = (callback: () => void) => {
      if (isSettled) {
        return;
      }
      isSettled = true;
      clearTimeout(timeoutId);
      callback();
    };

    const timeoutId = setTimeout(() => {
      if (!activeController.signal.aborted) {
        activeController.abort();
      }
      settle(() => {
        reject(new Error(`${label} timed out after ${timeoutMs}ms`));
      });
    }, timeoutMs);

    promiseFactory(activeController.signal)
      .then((value) => {
        settle(() => {
          resolve(value);
        });
      })
      .catch((error) => {
        settle(() => {
          reject(error);
        });
      });
  });
}

function isAbortError(error: unknown) {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function toTrackedTmdbKey(mediaType: "tv" | "movie", tmdbId: number) {
  return `${mediaType}:${tmdbId}`;
}

function getTrackedItemKey(item: {
  mediaType: "tv" | "anime" | "movie";
  tmdbId: number | null;
  anilistId: number | null;
}) {
  if ((item.mediaType === "tv" || item.mediaType === "movie") && item.tmdbId !== null) {
    return toTrackedTmdbKey(item.mediaType, item.tmdbId);
  }
  if (item.mediaType === "anime" && item.anilistId !== null) {
    return `anime:${item.anilistId}`;
  }
  return null;
}

function getTrackedShowKey(item: NormalizedShow) {
  if ((item.mediaType === "tv" || item.mediaType === "movie") && typeof item.tmdbId === "number") {
    return toTrackedTmdbKey(item.mediaType, item.tmdbId);
  }
  if (item.mediaType === "anime" && typeof item.anilistId === "number") {
    return `anime:${item.anilistId}`;
  }
  return null;
}

function filterTrackedRecommendations(
  items: NormalizedShow[],
  trackedStateByKey: Map<string, TrackedDisplayState>
) {
  return items.filter((item) => {
    const key = getTrackedShowKey(item);
    return !key || !trackedStateByKey.has(key);
  });
}

function getTrackedLabel(state: TrackedDisplayState) {
  if (state.status === "completed") {
    return "Watched";
  }

  if (state.watchedEpisodesCount > 0) {
    if (state.totalEpisodes === null || state.watchedEpisodesCount >= state.totalEpisodes) {
      return "Watched";
    }
  }

  return "Added";
}

function toRecommendationKey(item: NormalizedShow) {
  if ((item.mediaType === "tv" || item.mediaType === "movie") && item.tmdbId) {
    return `tmdb:${item.mediaType}:${item.tmdbId}`;
  }
  return `${item.mediaType}:${item.id}`;
}

function toAnimeRecommendationKey(item: NormalizedShow) {
  if (item.anilistId) {
    return `anilist:anime:${item.anilistId}`;
  }
  if (item.malId) {
    return `jikan:anime:${item.malId}`;
  }
  return `${item.mediaType}:${item.id}`;
}

function getRecommendationItemKey(item: NormalizedShow) {
  return item.mediaType === "anime"
    ? toAnimeRecommendationKey(item)
    : toRecommendationKey(item);
}

function appendUniqueRecommendations(
  existingItems: NormalizedShow[],
  newItems: NormalizedShow[]
) {
  const seenKeys = new Set(existingItems.map(getRecommendationItemKey));
  const uniqueNewItems = newItems.filter((item) => {
    const key = getRecommendationItemKey(item);
    if (seenKeys.has(key)) {
      return false;
    }
    seenKeys.add(key);
    return true;
  });

  return [...existingItems, ...uniqueNewItems];
}

function interleaveItems(
  tvItems: NormalizedShow[],
  animeItems: NormalizedShow[],
  movieItems: NormalizedShow[]
): NormalizedShow[] {
  if (tvItems.length === 0 && animeItems.length === 0 && movieItems.length === 0) {
    return [];
  }

  const result: NormalizedShow[] = [];
  const maxLen = Math.max(tvItems.length, animeItems.length, movieItems.length);

  for (let i = 0; i < maxLen; i++) {
    if (i < tvItems.length) result.push(tvItems[i]);
    if (i < animeItems.length) result.push(animeItems[i]);
    if (i < movieItems.length) result.push(movieItems[i]);
  }

  return result;
}

type RecommendationSeed = {
  id: string;
  tmdbId?: number | null;
  anilistId?: number | null;
  malId?: number | null;
  mediaType: "tv" | "anime" | "movie";
  title: string;
};

type SeedResultItem = {
  item: NormalizedShow;
  seedMediaType: "tv" | "anime" | "movie";
};

function getRecommendationBucket(item: NormalizedShow) {
  if (item.mediaType === "tv") {
    return "tv" as const;
  }
  if (item.mediaType === "anime") {
    return "anime" as const;
  }
  return "movie" as const;
}

function selectSeeds(
  activeTab: RecTab,
  seedPool: RecommendationSeed[],
  animeCooldownActive: boolean,
  turn: number
) {
  const pool = (type: RecommendationSeed["mediaType"]) =>
    rotate(seedPool.filter(seed => seed.mediaType === type), turn * (type === "anime" ? 2 : 3));
  const availableTvSeeds = pool("tv");
  const availableAnimeSeeds = pool("anime");
  const availableMovieSeeds = pool("movie");

  if (activeTab === "all") {
    const tvSeeds = availableTvSeeds.slice(0, MAX_TMDB_SEEDS_PER_CATEGORY);
    const animeSeeds = animeCooldownActive
      ? []
      : availableAnimeSeeds.slice(0, MAX_ANIME_SEEDS_PER_CATEGORY);
    const movieSeeds = availableMovieSeeds.slice(0, MAX_TMDB_SEEDS_PER_CATEGORY);

    return {
      relevantSeeds: [...tvSeeds, ...animeSeeds, ...movieSeeds],
      selectedMovieSeeds: movieSeeds,
      availableCounts: {
        tv: availableTvSeeds.length,
        anime: availableAnimeSeeds.length,
        movie: availableMovieSeeds.length,
      },
      selectedCounts: {
        tv: tvSeeds.length,
        anime: animeSeeds.length,
        movie: movieSeeds.length,
      },
    };
  }

  const availableForActiveTab = pool(activeTab);
  const maxSeeds =
    activeTab === "anime"
      ? MAX_ANIME_SEEDS_PER_CATEGORY
      : MAX_TMDB_SEEDS_PER_CATEGORY;
  const relevantSeeds =
    activeTab === "anime" && animeCooldownActive
      ? []
      : availableForActiveTab.slice(0, maxSeeds);

  return {
    relevantSeeds,
    selectedMovieSeeds: [] as RecommendationSeed[],
    availableCounts: {
      tv: availableTvSeeds.length,
      anime: availableAnimeSeeds.length,
      movie: availableMovieSeeds.length,
    },
    selectedCounts: {
      tv: activeTab === "tv" ? relevantSeeds.length : 0,
      anime: activeTab === "anime" ? relevantSeeds.length : 0,
      movie: activeTab === "movie" ? relevantSeeds.length : 0,
    },
  };
}

function categorizeAndDedupe(
  seedResults: SeedResultItem[][],
  options: {
    initialSeenTv: Set<string>;
    initialSeenAnime: Set<string>;
    initialSeenMovie: Set<string>;
  }
) {
  const seenTvIds = new Set(options.initialSeenTv);
  const seenAnimeIds = new Set(options.initialSeenAnime);
  const seenMovieIds = new Set(options.initialSeenMovie);

  const tvRecs: NormalizedShow[] = [];
  const animeRecs: NormalizedShow[] = [];
  const movieRecs: NormalizedShow[] = [];

  for (const resultSet of seedResults) {
    for (const { item, seedMediaType } of resultSet) {
      const recommendationBucket = getRecommendationBucket(item);
      if (__DEV__ && recommendationBucket !== seedMediaType) {
        logRecommendationsDebug("cross-media-recommendation", {
          seedMediaType,
          recommendationMediaType: item.mediaType,
          title: item.title,
        });
      }

      if (recommendationBucket === "tv") {
        const tvKey = toRecommendationKey(item);
        if (!seenTvIds.has(tvKey)) {
          seenTvIds.add(tvKey);
          tvRecs.push(item);
        }
        continue;
      }

      if (recommendationBucket === "anime") {
        const animeKey = toAnimeRecommendationKey(item);
        if (!seenAnimeIds.has(animeKey)) {
          seenAnimeIds.add(animeKey);
          animeRecs.push(item);
        }
        continue;
      }

      const movieKey = toRecommendationKey(item);
      if (!seenMovieIds.has(movieKey)) {
        seenMovieIds.add(movieKey);
        movieRecs.push(item);
      }
    }
  }

  return {
    tvRecs,
    animeRecs,
    movieRecs,
    seenSets: {
      tv: seenTvIds,
      anime: seenAnimeIds,
      movie: seenMovieIds,
    },
  };
}

export function RecommendationsScreen() {
  const [activeTab, setActiveTab] = useState<RecTab>("all");
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";
  const [gridWidth, setGridWidth] = useState(0);
  const effectiveWidth = gridWidth || Math.max(width - 32, 0);
  const isCompactLayout = effectiveWidth < 640;
  const columns = getPosterGridColumnCount(effectiveWidth, isWeb);

  const onGridLayout = useCallback((event: LayoutChangeEvent) => {
    setGridWidth(pageGridWidth(event.nativeEvent.layout.width));
  }, []);

  const [recommendations, setRecommendations] = useState<NormalizedShow[]>([]);
  const [allRecommendations, setAllRecommendations] = useState<NormalizedShow[]>([]);
  const [tvRecommendations, setTvRecommendations] = useState<NormalizedShow[]>([]);
  const [animeRecommendations, setAnimeRecommendations] = useState<NormalizedShow[]>([]);
  const [movieRecommendations, setMovieRecommendations] = useState<NormalizedShow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const showRecommendationsLoading = useDelayedLoading(isLoading);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState("");
  const history = useRef(new Map<RecTab, { turn: number; batches: string[][] }>());
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [hasMoreTv, setHasMoreTv] = useState(true);
  const [hasMoreAnime, setHasMoreAnime] = useState(true);
  const [hasMoreMovie, setHasMoreMovie] = useState(true);
  const [isAnimeRateLimited, setIsAnimeRateLimited] = useState(false);
  const effectiveHasMoreAnime = hasMoreAnime && !isAnimeRateLimited;
  const isAnimeRateLimitedRef = useRef(isAnimeRateLimited);
  const tvEmptyStreakRef = useRef(0);
  const animeEmptyStreakRef = useRef(0);
  const movieEmptyStreakRef = useRef(0);
  const tvRecommendationsRef = useRef<NormalizedShow[]>([]);
  const animeRecommendationsRef = useRef<NormalizedShow[]>([]);
  const movieRecommendationsRef = useRef<NormalizedShow[]>([]);
  const currentPageRef = useRef(1);
  const fetchRecommendationsRef = useRef<
    ((page?: number, isLoadMore?: boolean, refresh?: boolean) => Promise<void>) | null
  >(null);

  useEffect(() => {
    isAnimeRateLimitedRef.current = isAnimeRateLimited;
  }, [isAnimeRateLimited]);

  // Reset page and hasMore when switching tabs
  useEffect(() => {
    setRefreshNote("");
    setCurrentPage(1);
    setHasMoreTv(true);
    setHasMoreAnime(true);
    setHasMoreMovie(true);
    tvEmptyStreakRef.current = 0;
    animeEmptyStreakRef.current = 0;
    movieEmptyStreakRef.current = 0;
  }, [activeTab]);

  useEffect(() => {
    if (!isAnimeRateLimited) {
      return;
    }

    const timer = setTimeout(() => {
      setIsAnimeRateLimited(false);
      setHasMoreAnime(true);
      animeEmptyStreakRef.current = 0;
    }, ANIME_RATE_LIMIT_COOLDOWN_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [isAnimeRateLimited]);

  useEffect(() => {
    tvRecommendationsRef.current = tvRecommendations;
  }, [tvRecommendations]);

  useEffect(() => {
    animeRecommendationsRef.current = animeRecommendations;
  }, [animeRecommendations]);

  useEffect(() => {
    movieRecommendationsRef.current = movieRecommendations;
  }, [movieRecommendations]);

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  const hasMoreForActiveTab = useMemo(() => {
    if (activeTab === "all") {
      return hasMoreTv || effectiveHasMoreAnime || hasMoreMovie;
    }
    if (activeTab === "tv") return hasMoreTv;
    if (activeTab === "anime") return effectiveHasMoreAnime;
    if (activeTab === "movie") return hasMoreMovie;
    return false;
  }, [activeTab, effectiveHasMoreAnime, hasMoreTv, hasMoreMovie]);

  const trackedIds = useQuery(api.shows.getTrackedIds, {});
  const isTrackedLibraryLoading = trackedIds === undefined;
  const trackedStateByKey = useMemo(() => {
    const entries = new Map<string, TrackedDisplayState>();
    for (const item of trackedIds ?? []) {
      const key = getTrackedItemKey(item);
      if (key) {
        entries.set(key, {
          status: item.status,
          watchedEpisodesCount: item.watchedEpisodesCount,
          totalEpisodes: item.totalEpisodes,
        });
      }
    }
    return entries;
  }, [trackedIds]);
  const trackedStateByKeyRef = useRef(trackedStateByKey);

  useEffect(() => {
    if (!isTrackedLibraryLoading) {
      trackedStateByKeyRef.current = trackedStateByKey;
    }
  }, [isTrackedLibraryLoading, trackedStateByKey]);

  // Get all recommendation seeds in one backend call and split by media type.
  const recommendationSeeds = useQuery(api.shows.getRecommendationSeedsByMedia, {
    limitPerType: 10,
  });
  const tvSeedShows = recommendationSeeds?.tv;
  const animeSeedShows = recommendationSeeds?.anime;
  const movieSeedShows = recommendationSeeds?.movie;

  const seedShows = useMemo(() => {
    if (activeTab === "tv") return tvSeedShows;
    if (activeTab === "anime") return animeSeedShows;
    if (activeTab === "movie") return movieSeedShows;

    if (tvSeedShows === undefined || animeSeedShows === undefined || movieSeedShows === undefined) {
      return undefined;
    }

    return [...tvSeedShows, ...animeSeedShows, ...movieSeedShows];
  }, [activeTab, animeSeedShows, movieSeedShows, tvSeedShows]);
  const seedShowsRef = useRef<typeof seedShows>(undefined);
  const seedShowsReady = seedShows !== undefined;
  const seedShowsEmpty = seedShows?.length === 0;

  useEffect(() => {
    seedShowsRef.current = seedShows;
  }, [seedShows]);

  useEffect(() => {
    const controller = new AbortController();

    let pending = false;
    setRefreshing(false);
    setIsLoadingMore(false);
    const fetchRecommendations = async (page = 1, isLoadMore = false, refresh = false) => {
      if (pending) return;
      const { signal } = controller;

      if (isTrackedLibraryLoading) {
        if (!signal.aborted) {
          setIsLoading(true);
        }
        return;
      }

      const currentSeedShows = seedShowsRef.current;

      if (currentSeedShows === undefined) {
        if (!signal.aborted) {
          setIsLoading(true);
        }
        return;
      }

      if (currentSeedShows.length === 0) {
        if (!signal.aborted) {
          setRecommendations([]);
          setAllRecommendations([]);
          setTvRecommendations([]);
          setAnimeRecommendations([]);
          setMovieRecommendations([]);
          setError(null);
          setIsLoading(false);
          setHasMoreTv(false);
          setHasMoreAnime(false);
          setHasMoreMovie(false);
        }
        return;
      }

      if (signal.aborted) {
        return;
      }

      pending = true;
      // Persist only a position per device and tab, never library or suggestion IDs.
      const storageKey = `showtracker.forYou.rotation.${activeTab}`;
      if (!history.current.has(activeTab)) {
        const position = Number(await deviceStorage.getItem(storageKey));
        if (signal.aborted) return;
        history.current.set(activeTab, {
          turn: Number.isSafeInteger(position) && position > 0 ? position : 0,
          batches: isWeb ? readRecent(activeTab) : [],
        });
      }
      const previous = history.current.get(activeTab)!;
      const turn = previous.turn + (refresh ? 1 : 0);
      if (refresh) {
        setRefreshing(true);
        setRefreshNote("Refreshing recommendations…");
      } else if (isLoadMore) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
        // Reset state for fresh load
        setAllRecommendations([]);
        setTvRecommendations([]);
        setAnimeRecommendations([]);
        setMovieRecommendations([]);
      }
      setError(null);

      try {
        const initialSeenTv = new Set<string>(
          (isLoadMore ? tvRecommendationsRef.current : []).map((item) => toRecommendationKey(item))
        );
        const initialSeenAnime = new Set<string>(
          (isLoadMore ? animeRecommendationsRef.current : []).map((item) => toAnimeRecommendationKey(item))
        );
        const initialSeenMovie = new Set<string>(
          (isLoadMore ? movieRecommendationsRef.current : []).map((item) => toRecommendationKey(item))
        );

        const animeCooldownActive = isAnimeRateLimitedRef.current;
        const seedSelection = selectSeeds(
          activeTab,
          currentSeedShows as RecommendationSeed[],
          animeCooldownActive,
          turn
        );

        logRecommendationsDebug("seed-selection", {
          activeTab,
          page,
          isLoadMore,
          animeCooldownActive,
          availableSeedCounts: seedSelection.availableCounts,
          selectedSeedCounts: seedSelection.selectedCounts,
          ...(activeTab === "all"
            ? {
                selectedMovieSeedTitles: seedSelection.selectedMovieSeeds.map((seed) => seed.title),
              }
            : {}),
        });

        let failedSeeds = 0;
        const seedResults: SeedResultItem[][] = await Promise.all(
          seedSelection.relevantSeeds.map(async (seed): Promise<SeedResultItem[]> => {
            if (signal.aborted) {
              return [];
            }

            try {
              if (seed.mediaType === "anime" && typeof seed.anilistId === "number") {
                const anilistId = seed.anilistId;
                const requestController = new AbortController();
                const abortFromParent = () => {
                  requestController.abort();
                };
                signal.addEventListener("abort", abortFromParent, { once: true });

                try {
                  const recs = await withTimeout(
                    (timeoutSignal) =>
                      getAniListRecommendations(anilistId, page, 10, {
                        signal: timeoutSignal,
                      }),
                    ANIME_REQUEST_TIMEOUT_MS,
                    `AniList recommendations for ${seed.title}`,
                    requestController
                  );
                  if (signal.aborted) return [];
                  return recs.items.map((item) => ({ item, seedMediaType: "anime" as const }));
                } catch (e) {
                  failedSeeds++;
                  if (isRateLimitError(e) && !signal.aborted) {
                    setIsAnimeRateLimited(true);
                    setHasMoreAnime(false);
                    logRecommendationsDebug("anime-rate-limited", {
                      source: "initial-fetch",
                      activeTab,
                      page,
                      seedTitle: seed.title,
                      cooldownMs: ANIME_RATE_LIMIT_COOLDOWN_MS,
                    });
                  }
                  if (isRecommendationsDebugEnabled && !isRateLimitError(e) && !isTimeoutError(e)) {
                    console.warn("Anime API failed for", seed.title, e);
                  }
                  return [];
                } finally {
                  signal.removeEventListener("abort", abortFromParent);
                }
              }

              if (seed.mediaType === "movie" && typeof seed.tmdbId === "number") {
                try {
                  const [recs, similar] = await Promise.all([
                    getMovieRecommendations(seed.tmdbId, page, { signal }),
                    getSimilarMovies(seed.tmdbId, page, { signal }),
                  ]);
                  if (signal.aborted) return [];
                  return [
                    ...recs,
                    ...similar.filter((s) => !recs.some((r) => r.id === s.id && r.mediaType === s.mediaType)),
                  ].map((item) => ({ item, seedMediaType: "movie" as const }));
                } catch (e) {
                  failedSeeds++;
                  console.warn("Movie API failed for", seed.title, e);
                  return [];
                }
              }

              if (seed.mediaType === "tv" && typeof seed.tmdbId === "number") {
                try {
                  const [recs, similar] = await Promise.all([
                    getTvRecommendations(seed.tmdbId, page, { signal }),
                    getSimilarTv(seed.tmdbId, page, { signal }),
                  ]);
                  if (signal.aborted) return [];
                  return [
                    ...recs,
                    ...similar.filter((s) => !recs.some((r) => r.id === s.id && r.mediaType === s.mediaType)),
                  ].map((item) => ({ item, seedMediaType: "tv" as const }));
                } catch (e) {
                  failedSeeds++;
                  console.warn("TV API failed for", seed.title, e);
                  return [];
                }
              }

              return [];
            } catch (err) {
              if (signal.aborted || isAbortError(err)) {
                return [];
              }
              console.error(`Failed to get recommendations for ${seed.title}:`, err);
              return [];
            }
          })
        );

        if (signal.aborted) {
          return;
        }

        const { tvRecs, animeRecs, movieRecs } = categorizeAndDedupe(seedResults, {
          initialSeenTv,
          initialSeenAnime,
          initialSeenMovie,
        });
        const hiddenTrackedItems = trackedStateByKeyRef.current;
        const eligible = (items: NormalizedShow[]) => {
          const filtered = filterTrackedRecommendations(items, hiddenTrackedItems);
          if (!isLoadMore && previous.batches.length)
            return freshFirst(filtered, previous.batches, getRecommendationItemKey, turn);
          return isLoadMore ? filtered : rotate(filtered, turn);
        };
        const visibleTvRecs = eligible(tvRecs);
        const visibleAnimeRecs = eligible(animeRecs);
        const visibleMovieRecs = eligible(movieRecs);
        const batch = interleaveItems(visibleTvRecs, visibleAnimeRecs, visibleMovieRecs);
        if (refresh && !batch.length) {
          setRefreshNote(
            failedSeeds ? "Couldn’t refresh. Please try again later." : "No other picks available right now."
          );
          return;
        }
        if (refresh) {
          tvEmptyStreakRef.current = animeEmptyStreakRef.current = movieEmptyStreakRef.current = 0;
          void deviceStorage.setItem(storageKey, String(turn));
          setRefreshNote(
            failedSeeds
              ? "Some sources were unavailable. Showing the picks we found."
              : "Refreshed from your watch history."
          );
        }
        if (!isLoadMore && batch.length) {
          history.current.set(activeTab, {
            turn,
            batches: rememberBatch(
              activeTab,
              previous.batches,
              batch.slice(0, 48).map(getRecommendationItemKey)
            ),
          });
        }

        if (!signal.aborted) {
          logRecommendationsDebug("recommendation-results", {
            activeTab,
            page,
            isLoadMore,
            recommendationCounts: {
              tv: tvRecs.length,
              anime: animeRecs.length,
              movie: movieRecs.length,
              visibleTv: visibleTvRecs.length,
              visibleAnime: visibleAnimeRecs.length,
              visibleMovie: visibleMovieRecs.length,
            },
          });

          if (
            activeTab === "all" &&
            seedSelection.selectedMovieSeeds.length > 0 &&
            visibleMovieRecs.length === 0
          ) {
            logRecommendationsDebug("movie-seeds-without-results", {
              page,
              selectedMovieSeedTitles: seedSelection.selectedMovieSeeds.map((seed) => seed.title),
            });
          }

          if (isLoadMore) {
            const newAllRecs = interleaveItems(visibleTvRecs, visibleAnimeRecs, visibleMovieRecs);
            setAllRecommendations((prev) => appendUniqueRecommendations(prev, newAllRecs));
            // Append new items
            setTvRecommendations((prev) => {
              const next = appendUniqueRecommendations(prev, visibleTvRecs);
              tvRecommendationsRef.current = next;
              return next;
            });
            setAnimeRecommendations((prev) => {
              const next = appendUniqueRecommendations(prev, visibleAnimeRecs);
              animeRecommendationsRef.current = next;
              return next;
            });
            setMovieRecommendations((prev) => {
              const next = appendUniqueRecommendations(prev, visibleMovieRecs);
              movieRecommendationsRef.current = next;
              return next;
            });
          } else {
            setAllRecommendations(batch);
            // Replace with new items
            tvRecommendationsRef.current = visibleTvRecs;
            animeRecommendationsRef.current = visibleAnimeRecs;
            movieRecommendationsRef.current = visibleMovieRecs;
            setTvRecommendations(visibleTvRecs);
            setAnimeRecommendations(visibleAnimeRecs);
            setMovieRecommendations(visibleMovieRecs);
          }

          // Update current page
          currentPageRef.current = page;
          setCurrentPage(page);

          // Update empty streak counters only for categories we actually queried.
          if (seedSelection.selectedCounts.tv > 0) {
            tvEmptyStreakRef.current = visibleTvRecs.length === 0 ? tvEmptyStreakRef.current + 1 : 0;
          }
          if (seedSelection.selectedCounts.anime > 0) {
            animeEmptyStreakRef.current = visibleAnimeRecs.length === 0 ? animeEmptyStreakRef.current + 1 : 0;
          }
          if (seedSelection.selectedCounts.movie > 0) {
            movieEmptyStreakRef.current = visibleMovieRecs.length === 0 ? movieEmptyStreakRef.current + 1 : 0;
          }

          const hasMoreTvRecs = tvEmptyStreakRef.current < EMPTY_STREAK_THRESHOLD;
          const hasMoreAnimeRecs = animeEmptyStreakRef.current < EMPTY_STREAK_THRESHOLD;
          const hasMoreMovieRecs = movieEmptyStreakRef.current < EMPTY_STREAK_THRESHOLD;
          setHasMoreTv(hasMoreTvRecs);
          setHasMoreAnime(hasMoreAnimeRecs);
          setHasMoreMovie(hasMoreMovieRecs);
        }
      } catch (err) {
        if (!signal.aborted && !isAbortError(err)) {
          setRefreshNote("");
          setError("Failed to load recommendations. Please try again.");
          console.error(err);
        }
      } finally {
        pending = false;
        if (!signal.aborted) {
          setRefreshing(false);
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
    };

    fetchRecommendationsRef.current = fetchRecommendations;

    // Initial load
    void fetchRecommendations(1, false);

    return () => {
      controller.abort();
      fetchRecommendationsRef.current = null;
    };
  }, [activeTab, isTrackedLibraryLoading, isWeb, seedShowsEmpty, seedShowsReady]);

  // Update displayed recommendations when TV, anime, or movie lists change
  useEffect(() => {
    if (activeTab === "all") {
      setRecommendations(allRecommendations);
    } else if (activeTab === "tv") {
      setRecommendations(tvRecommendations);
    } else if (activeTab === "anime") {
      setRecommendations(animeRecommendations);
    } else if (activeTab === "movie") {
      setRecommendations(movieRecommendations);
    }
  }, [activeTab, allRecommendations, tvRecommendations, animeRecommendations, movieRecommendations]);

  const canRefresh =
    !!seedShows?.length &&
    !isLoading &&
    !refreshing &&
    !isLoadingMore &&
    !(activeTab === "anime" && isAnimeRateLimited);
  const refresh = () => {
    if (canRefresh) void fetchRecommendationsRef.current?.(1, false, true);
  };

  const loadMore = useCallback(() => {
    if (isLoading || isLoadingMore) return;

    if (!hasMoreForActiveTab) {
      logRecommendationsDebug("load-more-skipped", {
        activeTab,
        reason: "no-more-results",
        currentPage: currentPageRef.current,
        hasMoreTv,
        hasMoreAnime,
        hasMoreMovie,
      });
      return;
    }

    if (!seedShows || seedShows.length === 0) {
      logRecommendationsDebug("load-more-skipped", {
        activeTab,
        reason: "no-seeds",
        currentPage: currentPageRef.current,
      });
      return;
    }

    const nextPage = currentPageRef.current + 1;
    if (!fetchRecommendationsRef.current) {
      return;
    }

    void fetchRecommendationsRef.current(nextPage, true);
  }, [
    activeTab,
    hasMoreAnime,
    hasMoreForActiveTab,
    hasMoreMovie,
    hasMoreTv,
    isLoading,
    isLoadingMore,
    seedShows,
  ]);

  const headerTitle = useMemo(() => {
    switch (activeTab) {
      case "movie":
        return "Movie Recommendations";
      case "tv":
        return "TV Show Recommendations";
      case "anime":
        return "Anime Recommendations";
      default:
        return "Recommended For You";
    }
  }, [activeTab]);

  const headerSubtitle = useMemo(() => {
    if (seedShows?.length === 0) {
      return "Watch some shows to get personalized recommendations";
    }
    return `Based on your watch history`;
  }, [seedShows]);

  const getTrackedStateLabel = useCallback(
    (item: NormalizedShow) => {
      const trackedKey = getTrackedShowKey(item);
      if (!trackedKey) {
        return null;
      }

      const trackedState = trackedStateByKey.get(trackedKey);
      if (!trackedState) {
        return null;
      }

      return getTrackedLabel(trackedState);
    },
    [trackedStateByKey]
  );

  return (
    <ScreenWrapper
      header={{
        title: isCompactLayout ? "For You" : headerTitle,
        subtitle: headerSubtitle,
        eyebrow: "Personalized",
        icon: "sparkles-outline",
        iosAction: {
          type: "button",
          label: refreshing ? "Refreshing recommendations" : "Refresh recommendations",
          icon: { type: "sfSymbol", name: "arrow.clockwise" },
          disabled: !canRefresh,
          onPress: refresh,
        },
        rightSlot: (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh recommendations"
            accessibilityState={{ disabled: !canRefresh, busy: refreshing }}
            aria-busy={refreshing}
            disabled={!canRefresh}
            onPress={refresh}
            className="min-h-11 min-w-11 flex-row items-center justify-center gap-2 rounded-full bg-bg-surface px-3 active:bg-bg-elevated"
            style={{ opacity: canRefresh ? 1 : 0.55 }}
          >
            {refreshing ? <BrandLoader micro /> : <Ionicons name="refresh" size={20} color="#fafafa" />}
            {!isCompactLayout && (
              <Text className="text-sm font-semibold text-text-primary">
                {refreshing ? "Refreshing…" : "Refresh"}
              </Text>
            )}
          </Pressable>
        ),
        className: "mb-4",
      }}
    >
      <View className="flex-1" onLayout={onGridLayout}>
        <FlashList
          {...pageListProps}
          data={recommendations}
          maintainVisibleContentPosition={{ disabled: true }}
          refreshing={refreshing}
          onRefresh={!isWeb && seedShows?.length ? refresh : undefined}
          key={`rec-grid-${columns}`}
          numColumns={columns}
          keyExtractor={getRecommendationItemKey}
          showsVerticalScrollIndicator={false}
          ItemSeparatorComponent={() => <View style={{ height: POSTER_GRID_GAP }} />}
          ListHeaderComponent={
            <View className="pb-2">
              <PageHeading />

              <SegmentedControl
                options={tabOptions}
                value={activeTab}
                onValueChange={setActiveTab}
                className={effectiveWidth >= 860 ? "mb-4 w-[480px]" : "mb-4"}
                compact={isCompactLayout}
              />

              {refreshNote ? (
                <Text accessibilityLiveRegion="polite" className="mb-3 text-center text-xs text-text-secondary">
                  {refreshNote}
                </Text>
              ) : null}
              {showRecommendationsLoading && (
                <View className="mb-4 items-center gap-2 rounded-xl border-2 border-border-default bg-bg-surface py-8">
                  <BrandLoader compact />
                  <Text className="text-sm text-text-secondary">Finding shows you'll love...</Text>
                </View>
              )}

              {error && (
                <View className="mb-4 rounded-xl border-2 border-warning/30 bg-warning/10 p-4">
                  <Text className="text-sm text-warning">{error}</Text>
                </View>
              )}

              {isAnimeRateLimited && (
                <View className="mb-4 rounded-xl border-2 border-warning/30 bg-warning/10 p-4">
                  <Text className="text-sm text-warning">
                    Anime recommendations are temporarily rate-limited. TV and movie suggestions will keep
                    loading.
                  </Text>
                </View>
              )}

              {!isLoading && seedShows?.length === 0 && (
                <View className="mb-4 rounded-xl border-2 border-border-default bg-bg-surface px-4 py-8">
                  <Text className="text-lg font-bold text-text-primary">
                    Start Watching to Get Recommendations
                  </Text>
                  <Text className="mt-2 text-sm text-text-secondary">
                    We'll analyze your watch history and suggest shows based on what you like.
                  </Text>
                  <Link href="/discover" className="py-3 font-bold text-primary">
                    Explore Discover
                  </Link>
                </View>
              )}

              {!isLoading && recommendations.length === 0 && seedShows && seedShows.length > 0 && (
                <View className="mb-4 rounded-xl border-2 border-border-default bg-bg-surface px-4 py-8">
                  <Text className="text-lg font-bold text-text-primary">No Recommendations Found</Text>
                  <Text className="mt-2 text-sm text-text-secondary">
                    We couldn't find recommendations for your current watch history. Try watching more shows or
                    switching to a different tab.
                  </Text>
                </View>
              )}
            </View>
          }
          renderItem={({ item, index }) => (
            <View style={getPosterGridCellStyle(index, columns)}>
              <MediaPosterCard
                show={item}
                routeId={createShowRouteId(item)}
                stateLabel={getTrackedStateLabel(item)}
                className="w-full"
                posterClassName={isWeb && effectiveWidth >= 860 ? "aspect-[2/3]" : isCompactLayout ? "h-56" : "h-64"}
              />
            </View>
          )}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          ListFooterComponent={
            isLoadingMore ? (
              <View className="items-center py-4">
                <BrandLoader compact />
                <Text className="mt-2 text-sm text-text-secondary">Loading more...</Text>
              </View>
            ) : null
          }
          ListEmptyComponent={null}
          contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
        />
      </View>
    </ScreenWrapper>
  );
}

export default RecommendationsScreen;
