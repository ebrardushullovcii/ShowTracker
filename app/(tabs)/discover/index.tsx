import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Feather } from "@expo/vector-icons";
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
import { Link, router } from "expo-router";
import { api } from "@/convex/_generated/api";
import { SegmentedControl } from "@/components/SegmentedControl";
import { FilterControls } from "@/components/FilterControls";
import { HeroSection } from "@/components/HeroSection";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import {
  getPosterGridCellStyle,
  getPosterGridColumnCount,
  PAGE_SCROLL_CONTENT_STYLE,
  POSTER_GRID_GAP,
} from "@/constants/layout";
import { FadeUnderTitle, ScreenWrapper, PageHeading, pageGridWidth, pageListProps } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { useStableCount } from "@/hooks/use-stable-display-value";
import { getTrendingAniList, searchAniList } from "@/lib/api/anilist";
import { discoverTmdb, getTrendingTmdb, type TmdbFilterParams } from "@/lib/api/tmdb";
import type { NormalizedShow } from "@/lib/api/types";
import { createShowRouteId } from "@/lib/show-route";
import { getFiltersForMediaType } from "@/lib/filters";

type DiscoverTab = "all" | "tv" | "anime" | "movie";

type TabState = {
  items: NormalizedShow[];
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  currentPage: number;
  hasMore: boolean;
};

type TrackedDisplayState = {
  status: string;
  watchedEpisodesCount: number;
  totalEpisodes: number | null;
};

const INITIAL_ITEMS_PER_PAGE = 20;
const LOAD_MORE_THRESHOLD = 0.5;

const tabOptions = [
  { value: "all" as const, label: "All" },
  { value: "tv" as const, label: "TV Shows" },
  { value: "anime" as const, label: "Anime" },
  { value: "movie" as const, label: "Movies" },
];

function getSectionError(reason: unknown, fallback: string) {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === "object" && reason !== null && "status" in reason) {
    return `${fallback} (API ${(reason as { status: number }).status})`;
  }
  return fallback;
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

function filterTrackedItems(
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

function getMediaItemKey(item: NormalizedShow) {
  if ((item.mediaType === "tv" || item.mediaType === "movie") && item.tmdbId) {
    return `tmdb:${item.mediaType}:${item.tmdbId}`;
  }
  if (item.mediaType === "anime" && item.anilistId) {
    return `anilist:anime:${item.anilistId}`;
  }
  if (item.mediaType === "anime" && item.malId) {
    return `jikan:anime:${item.malId}`;
  }
  return `${item.mediaType}:${item.id}`;
}

function appendUniqueItems(existingItems: NormalizedShow[], newItems: NormalizedShow[]) {
  const seenKeys = new Set(existingItems.map(getMediaItemKey));
  const uniqueNewItems = newItems.filter((item) => {
    const key = getMediaItemKey(item);
    if (seenKeys.has(key)) {
      return false;
    }
    seenKeys.add(key);
    return true;
  });

  return [...existingItems, ...uniqueNewItems];
}

function interleaveDiscoverItems(
  tvItems: NormalizedShow[],
  animeItems: NormalizedShow[],
  movieItems: NormalizedShow[]
): NormalizedShow[] {
  const result: NormalizedShow[] = [];
  const maxLen = Math.max(tvItems.length, animeItems.length, movieItems.length);

  for (let i = 0; i < maxLen; i += 1) {
    if (i < tvItems.length) result.push(tvItems[i]);
    if (i < animeItems.length) result.push(animeItems[i]);
    if (i < movieItems.length) result.push(movieItems[i]);
  }

  return result;
}

export function DiscoverScreen() {
  const [activeTab, setActiveTab] = useState<DiscoverTab>("all");
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";
  const isDesktop = isWeb && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const [gridWidth, setGridWidth] = useState(0);
  const loadMoreRequestRef = useRef(0);
  const searchField = useRef<View>(null);
  const openSearch = useCallback(() => {
    // Use the field's current position even when Discover is partway scrolled.
    searchField.current?.measureInWindow((_, y) => {
      router.navigate({ pathname: "/find", params: { from: Math.round(y) } });
    });
  }, []);

  // Filter states
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>("");
  const [selectedRating, setSelectedRating] = useState<string>("");

  const [tvState, setTvState] = useState<TabState>({
    items: [],
    isLoading: true,
    isLoadingMore: false,
    error: null,
    currentPage: 0,
    hasMore: true,
  });
  const [animeState, setAnimeState] = useState<TabState>({
    items: [],
    isLoading: true,
    isLoadingMore: false,
    error: null,
    currentPage: 0,
    hasMore: true,
  });
  const [movieState, setMovieState] = useState<TabState>({
    items: [],
    isLoading: true,
    isLoadingMore: false,
    error: null,
    currentPage: 0,
    hasMore: true,
  });
  const [allItems, setAllItems] = useState<NormalizedShow[]>([]);

  const trackedIds = useQuery(api.shows.getTrackedIds, {});
  const isTrackedLibraryReady = trackedIds !== undefined;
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
    if (isTrackedLibraryReady) {
      trackedStateByKeyRef.current = trackedStateByKey;
    }
  }, [isTrackedLibraryReady, trackedStateByKey]);

  const activeState = useMemo(() => {
    if (activeTab === "all") {
      const isLoading = tvState.isLoading || animeState.isLoading || movieState.isLoading;
      const isLoadingMore = tvState.isLoadingMore || animeState.isLoadingMore || movieState.isLoadingMore;
      const error = tvState.error || animeState.error || movieState.error;
      return {
        items: allItems,
        isLoading,
        isLoadingMore,
        error,
        currentPage: Math.max(tvState.currentPage, animeState.currentPage, movieState.currentPage),
        hasMore: tvState.hasMore || animeState.hasMore || movieState.hasMore,
      };
    }
    if (activeTab === "anime") return animeState;
    if (activeTab === "movie") return movieState;
    return tvState;
  }, [activeTab, allItems, animeState, movieState, tvState]);

  const setActiveState = useCallback(
    (updater: (prev: TabState) => TabState) => {
      if (activeTab === "all") {
        setTvState(updater);
        setAnimeState(updater);
        setMovieState(updater);
      } else if (activeTab === "anime") {
        setAnimeState(updater);
      } else if (activeTab === "movie") {
        setMovieState(updater);
      } else {
        setTvState(updater);
      }
    },
    [activeTab]
  );

  const onGridLayout = useCallback((e: LayoutChangeEvent) => {
    setGridWidth(pageGridWidth(e.nativeEvent.layout.width));
  }, []);

  const effectiveWidth = gridWidth || Math.max(width - 32, 0);
  const columns = getPosterGridColumnCount(effectiveWidth, isWeb);
  const isCompactLayout = effectiveWidth < 640;

  // Get filter options for current tab
  const availableFilters = useMemo(() => getFiltersForMediaType(activeTab), [activeTab]);

  const genreOptions = useMemo(
    () => availableFilters.find((f) => f.id === "genres")?.options || [],
    [availableFilters]
  );
  const yearOptions = useMemo(
    () => availableFilters.find((f) => f.id === "year")?.options || [],
    [availableFilters]
  );
  const ratingOptions = useMemo(
    () => availableFilters.find((f) => f.id === "minRating")?.options || [],
    [availableFilters]
  );

  const hasActiveFilters = useMemo(
    () => selectedGenres.length > 0 || selectedYear !== "" || selectedRating !== "",
    [selectedGenres, selectedYear, selectedRating]
  );

  const clearFilters = useCallback(() => {
    // The initial fetch depends on this array. Replacing an already empty
    // array cleared all three loaded feeds on every category tap.
    setSelectedGenres((genres) => genres.length ? [] : genres);
    setSelectedYear("");
    setSelectedRating("");
  }, []);

  const toggleGenre = (genre: string) => {
    setSelectedGenres((prev) => (prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]));
  };

  useEffect(() => {
    if (!isTrackedLibraryReady) {
      return;
    }

    let isCancelled = false;

    const loadInitialData = async () => {
      const hiddenTrackedItems = trackedStateByKeyRef.current;
      setTvState((prev) => ({ ...prev, items: [], isLoading: true, isLoadingMore: false, error: null }));
      setAnimeState((prev) => ({ ...prev, items: [], isLoading: true, isLoadingMore: false, error: null }));
      setMovieState((prev) => ({ ...prev, items: [], isLoading: true, isLoadingMore: false, error: null }));
      setAllItems([]);
      let loadedTvItems: NormalizedShow[] = [];
      let loadedAnimeItems: NormalizedShow[] = [];
      let loadedMovieItems: NormalizedShow[] = [];

      // TV Shows
      try {
        let tvItems: NormalizedShow[] = [];
        let tvHasMore = true;
        let tvPage = 1;

        if (hasActiveFilters) {
          const filters: TmdbFilterParams = {
            with_genres: selectedGenres.join(","),
            first_air_date_year: selectedYear ? Number(selectedYear) : undefined,
            vote_average_gte: selectedRating ? Number(selectedRating) : undefined,
          };
          const result = await discoverTmdb("tv", 1, filters);
          tvItems = filterTrackedItems(result.items, hiddenTrackedItems);
          tvHasMore = result.page < result.totalPages;
        } else {
          const result = await getTrendingTmdb("tv", "week", 1);
          tvItems = filterTrackedItems(result.items, hiddenTrackedItems);
          tvHasMore = result.page < result.totalPages;
        }

        if (!isCancelled) {
          loadedTvItems = tvItems;
          setTvState({
            items: tvItems,
            isLoading: false,
            isLoadingMore: false,
            error: null,
            currentPage: tvPage,
            hasMore: tvHasMore,
          });
        }
      } catch (error) {
        if (!isCancelled) {
          setTvState({
            items: [],
            isLoading: false,
            isLoadingMore: false,
            error: getSectionError(error, "Could not load TV shows."),
            currentPage: 0,
            hasMore: true,
          });
        }
      }

      // Anime
      try {
        let animeItems: NormalizedShow[] = [];
        let animeHasMore = true;
        let animePage = 1;

        if (hasActiveFilters) {
          const filters = {
            genres: selectedGenres.length > 0 ? selectedGenres : undefined,
            seasonYear: selectedYear ? Number(selectedYear) : undefined,
            minScore: selectedRating ? Number(selectedRating) * 10 : undefined,
          };
          const result = await searchAniList("", 1, INITIAL_ITEMS_PER_PAGE, filters);
          animeItems = filterTrackedItems(result.items, hiddenTrackedItems);
          animeHasMore = result.pageInfo.currentPage < result.pageInfo.lastPage;
        } else {
          const result = await getTrendingAniList(1, INITIAL_ITEMS_PER_PAGE);
          animeItems = filterTrackedItems(result.items, hiddenTrackedItems);
          animeHasMore = result.pageInfo.currentPage < result.pageInfo.lastPage;
        }

        if (!isCancelled) {
          loadedAnimeItems = animeItems;
          setAnimeState({
            items: animeItems,
            isLoading: false,
            isLoadingMore: false,
            error: null,
            currentPage: animePage,
            hasMore: animeHasMore,
          });
        }
      } catch (error) {
        if (!isCancelled) {
          setAnimeState({
            items: [],
            isLoading: false,
            isLoadingMore: false,
            error: getSectionError(error, "Could not load anime."),
            currentPage: 0,
            hasMore: true,
          });
        }
      }

      // Movies
      try {
        let movieItems: NormalizedShow[] = [];
        let movieHasMore = true;
        let moviePage = 1;

        if (hasActiveFilters) {
          const filters: TmdbFilterParams = {
            with_genres: selectedGenres.join(","),
            primary_release_year: selectedYear ? Number(selectedYear) : undefined,
            vote_average_gte: selectedRating ? Number(selectedRating) : undefined,
          };
          const result = await discoverTmdb("movie", 1, filters);
          movieItems = filterTrackedItems(result.items, hiddenTrackedItems);
          movieHasMore = result.page < result.totalPages;
        } else {
          const result = await getTrendingTmdb("movie", "week", 1);
          movieItems = filterTrackedItems(result.items, hiddenTrackedItems);
          movieHasMore = result.page < result.totalPages;
        }

        if (!isCancelled) {
          loadedMovieItems = movieItems;
          setMovieState({
            items: movieItems,
            isLoading: false,
            isLoadingMore: false,
            error: null,
            currentPage: moviePage,
            hasMore: movieHasMore,
          });
        }
      } catch (error) {
        if (!isCancelled) {
          setMovieState({
            items: [],
            isLoading: false,
            isLoadingMore: false,
            error: getSectionError(error, "Could not load movies."),
            currentPage: 0,
            hasMore: true,
          });
        }
      }

      if (!isCancelled) {
        setAllItems(interleaveDiscoverItems(loadedTvItems, loadedAnimeItems, loadedMovieItems));
      }
    };

    void loadInitialData();
    return () => {
      isCancelled = true;
    };
  }, [hasActiveFilters, isTrackedLibraryReady, selectedGenres, selectedRating, selectedYear]);

  useEffect(() => {
    loadMoreRequestRef.current += 1;
    setTvState((prev) => ({ ...prev, isLoadingMore: false }));
    setAnimeState((prev) => ({ ...prev, isLoadingMore: false }));
    setMovieState((prev) => ({ ...prev, isLoadingMore: false }));
  }, [activeTab, selectedGenres, selectedRating, selectedYear]);

  const loadMoreItems = useCallback(async () => {
    if (activeState.isLoading || activeState.isLoadingMore || !activeState.hasMore) {
      return;
    }

    setActiveState((prev) => ({ ...prev, isLoadingMore: true }));
    const requestId = ++loadMoreRequestRef.current;

    const tvNextPage = tvState.currentPage + 1;
    const animeNextPage = animeState.currentPage + 1;
    const movieNextPage = movieState.currentPage + 1;

    try {
      if (activeTab === "all") {
        // Fetch each category independently with error handling for partial success
        let tvResult: { items: NormalizedShow[]; page: number; totalPages: number } | null = null;
        let animeResult: {
          items: NormalizedShow[];
          pageInfo: { currentPage: number; lastPage: number };
        } | null = null;
        let movieResult: { items: NormalizedShow[]; page: number; totalPages: number } | null = null;

        // Only fetch TV if hasMore is true
        if (tvState.hasMore) {
          try {
            tvResult = hasActiveFilters
              ? await discoverTmdb("tv", tvNextPage, {
                  with_genres: selectedGenres.join(","),
                  first_air_date_year: selectedYear ? Number(selectedYear) : undefined,
                  vote_average_gte: selectedRating ? Number(selectedRating) : undefined,
                })
              : await getTrendingTmdb("tv", "week", tvNextPage);
          } catch (err) {
            console.warn("Failed to fetch TV shows:", err);
          }
        }

        // Only fetch Anime if hasMore is true
        if (animeState.hasMore) {
          try {
            animeResult = hasActiveFilters
              ? await searchAniList("", animeNextPage, INITIAL_ITEMS_PER_PAGE, {
                  genres: selectedGenres.length > 0 ? selectedGenres : undefined,
                  seasonYear: selectedYear ? Number(selectedYear) : undefined,
                  minScore: selectedRating ? Number(selectedRating) * 10 : undefined,
                })
              : await getTrendingAniList(animeNextPage, INITIAL_ITEMS_PER_PAGE);
          } catch (err) {
            console.warn("Failed to fetch anime:", err);
          }
        }

        // Only fetch Movies if hasMore is true
        if (movieState.hasMore) {
          try {
            movieResult = hasActiveFilters
              ? await discoverTmdb("movie", movieNextPage, {
                  with_genres: selectedGenres.join(","),
                  primary_release_year: selectedYear ? Number(selectedYear) : undefined,
                  vote_average_gte: selectedRating ? Number(selectedRating) : undefined,
                })
              : await getTrendingTmdb("movie", "week", movieNextPage);
          } catch (err) {
            console.warn("Failed to fetch movies:", err);
          }
        }

        if (requestId !== loadMoreRequestRef.current) {
          return;
        }

        const hiddenTrackedItems = trackedStateByKeyRef.current;
        const newTvItems = filterTrackedItems(tvResult?.items ?? [], hiddenTrackedItems);
        const newAnimeItems = filterTrackedItems(animeResult?.items ?? [], hiddenTrackedItems);
        const newMovieItems = filterTrackedItems(movieResult?.items ?? [], hiddenTrackedItems);

        // Update state for each category that returned results
        if (tvResult) {
          setTvState((prev) => ({
            ...prev,
            items: appendUniqueItems(prev.items, newTvItems),
            currentPage: tvResult.page,
            hasMore: tvResult!.page < tvResult!.totalPages,
          }));
        }

        if (animeResult) {
          setAnimeState((prev) => ({
            ...prev,
            items: appendUniqueItems(prev.items, newAnimeItems),
            currentPage: animeResult.pageInfo.currentPage,
            hasMore: animeResult!.pageInfo.currentPage < animeResult!.pageInfo.lastPage,
          }));
        }

        if (movieResult) {
          setMovieState((prev) => ({
            ...prev,
            items: appendUniqueItems(prev.items, newMovieItems),
            currentPage: movieResult.page,
            hasMore: movieResult!.page < movieResult!.totalPages,
          }));
        }

        setAllItems((prev) =>
          appendUniqueItems(prev, interleaveDiscoverItems(newTvItems, newAnimeItems, newMovieItems))
        );

        setActiveState((prev) => ({
          ...prev,
          isLoadingMore: false,
        }));
      } else if (activeTab === "anime") {
        let result;
        if (hasActiveFilters) {
          const filters = {
            genres: selectedGenres.length > 0 ? selectedGenres : undefined,
            seasonYear: selectedYear ? Number(selectedYear) : undefined,
            minScore: selectedRating ? Number(selectedRating) * 10 : undefined,
          };
          result = await searchAniList("", animeNextPage, INITIAL_ITEMS_PER_PAGE, filters);
        } else {
          result = await getTrendingAniList(animeNextPage, INITIAL_ITEMS_PER_PAGE);
        }
        if (requestId !== loadMoreRequestRef.current) {
          return;
        }
        const newItems = filterTrackedItems(result.items, trackedStateByKeyRef.current);
        setAnimeState((prev) => ({
          ...prev,
          items: appendUniqueItems(prev.items, newItems),
          isLoadingMore: false,
          currentPage: result.pageInfo.currentPage,
          hasMore: result.pageInfo.currentPage < result.pageInfo.lastPage,
        }));
        setAllItems((prev) => appendUniqueItems(prev, newItems));
      } else if (activeTab === "movie") {
        let result;
        if (hasActiveFilters) {
          const filters: TmdbFilterParams = {
            with_genres: selectedGenres.join(","),
            primary_release_year: selectedYear ? Number(selectedYear) : undefined,
            vote_average_gte: selectedRating ? Number(selectedRating) : undefined,
          };
          result = await discoverTmdb("movie", movieNextPage, filters);
        } else {
          result = await getTrendingTmdb("movie", "week", movieNextPage);
        }
        if (requestId !== loadMoreRequestRef.current) {
          return;
        }
        const newItems = filterTrackedItems(result.items, trackedStateByKeyRef.current);
        setMovieState((prev) => ({
          ...prev,
          items: appendUniqueItems(prev.items, newItems),
          isLoadingMore: false,
          currentPage: result.page,
          hasMore: result.page < result.totalPages,
        }));
        setAllItems((prev) => appendUniqueItems(prev, newItems));
      } else {
        let result;
        if (hasActiveFilters) {
          const filters: TmdbFilterParams = {
            with_genres: selectedGenres.join(","),
            first_air_date_year: selectedYear ? Number(selectedYear) : undefined,
            vote_average_gte: selectedRating ? Number(selectedRating) : undefined,
          };
          result = await discoverTmdb("tv", tvNextPage, filters);
        } else {
          result = await getTrendingTmdb("tv", "week", tvNextPage);
        }
        if (requestId !== loadMoreRequestRef.current) {
          return;
        }
        const newItems = filterTrackedItems(result.items, trackedStateByKeyRef.current);
        setTvState((prev) => ({
          ...prev,
          items: appendUniqueItems(prev.items, newItems),
          isLoadingMore: false,
          currentPage: result.page,
          hasMore: result.page < result.totalPages,
        }));
        setAllItems((prev) => appendUniqueItems(prev, newItems));
      }
    } catch (error) {
      setActiveState((prev) => ({
        ...prev,
        isLoadingMore: false,
        error: getSectionError(
          error,
          `Could not load more ${
            activeTab === "anime"
              ? "anime"
              : activeTab === "movie"
                ? "movies"
                : activeTab === "all"
                  ? "content"
                  : "TV shows"
          }.`
        ),
      }));
    }
  }, [
    activeState,
    activeTab,
    animeState.hasMore,
    hasActiveFilters,
    movieState.hasMore,
    selectedGenres,
    selectedRating,
    selectedYear,
    setActiveState,
    setTvState,
    setAnimeState,
    setMovieState,
    tvState.currentPage,
    tvState.hasMore,
    animeState.currentPage,
    movieState.currentPage,
  ]);

  const heroShow = activeState.items[0] ?? null;
  const discoverCountContextKey = [
    "discover",
    activeTab,
    selectedGenres.join(","),
    selectedYear,
    selectedRating,
  ].join(":");
  const stableDiscoverCount = useStableCount(
    activeState.items.length,
    discoverCountContextKey,
    activeState.isLoading
  );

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

  const renderItem = useCallback(
    ({ item, index }: { item: NormalizedShow; index: number }) => (
      <View style={getPosterGridCellStyle(index, columns)}>
        <MediaPosterCard
          show={item}
          routeId={createShowRouteId(item)}
          rank={index < 3 ? index + 1 : undefined}
          stateLabel={getTrackedStateLabel(item)}
          className="w-full"
          posterClassName={isDesktop ? "aspect-[2/3]" : isCompactLayout || isWeb ? "h-56" : "h-64"}
        />
      </View>
    ),
    [columns, getTrackedStateLabel, isCompactLayout, isDesktop, isWeb]
  );

  const renderFooter = useCallback(() => {
    if (!activeState.isLoadingMore) return null;
    return (
      <View className="items-center py-4">
        <BrandLoader compact />
      </View>
    );
  }, [activeState.isLoadingMore]);

  const showDiscoverLoading = useDelayedLoading(activeState.isLoading);
  const renderEmpty = useCallback(() => {
    if (activeState.isLoading) {
      if (!showDiscoverLoading) return null;
      return (
        <View className="items-center gap-2 rounded-xl border-2 border-border-default bg-bg-surface py-8">
          <BrandLoader compact />
          <Text className="text-sm text-text-secondary">Loading trending titles</Text>
        </View>
      );
    }

    if (activeState.error) {
      return (
        <View className="mb-4 rounded-xl border-2 border-primary/30 bg-primary/10 p-4">
          <Text className="text-sm text-primary">{activeState.error}</Text>
        </View>
      );
    }

    return (
      <View className="mt-5 rounded-xl border-2 border-border-default bg-bg-surface px-4 py-5">
        <Text className="text-sm text-text-secondary">No discovery data available right now.</Text>
      </View>
    );
  }, [activeState.isLoading, activeState.error, showDiscoverLoading]);

  const ListHeader = useCallback(
    () => (
      <View>
        <PageHeading />

        {!isDesktop ? (
          <Pressable
            ref={searchField}
            collapsable={false}
            onPress={openSearch}
            accessibilityRole="button"
            accessibilityLabel="Search titles or people"
            className="mb-4 min-h-[50px] flex-row items-center rounded-2xl border border-white/10 bg-bg-surface active:bg-bg-elevated"
          >
            <View className="w-11 items-center"><Feather name="search" size={19} color="#a1a1aa" /></View>
            <View className="flex-1">
              <FadeUnderTitle>
                <Text className="text-base text-zinc-400">Search titles or people…</Text>
              </FadeUnderTitle>
            </View>
          </Pressable>
        ) : null}

        {!hasActiveFilters && !heroShow && activeState.isLoading ? (
          <View className="mb-4 overflow-hidden rounded-[22px]" aria-hidden>
            <HeroSection mobileHeight={254} />
          </View>
        ) : heroShow && !hasActiveFilters ? (
          <Link href={{ pathname: "/show/[id]", params: { id: createShowRouteId(heroShow) } }} asChild>
            <Pressable
              accessibilityLabel={"View details for " + heroShow.title}
              className="mb-4 overflow-hidden rounded-[22px] active:opacity-90"
            >
              <HeroSection
                imageUrl={heroShow.backdropUrl ?? heroShow.posterUrl}
                title={heroShow.title}
                subtitle={heroShow.overview ?? undefined}
                mobileHeight={254}
              >
                <View className="min-h-12 self-start justify-center rounded-full bg-primary px-5 py-3">
                  <Text className="text-[15px] font-title text-white">View details</Text>
                </View>
              </HeroSection>
            </Pressable>
          </Link>
        ) : null}

        <SegmentedControl
          options={tabOptions}
          value={activeTab}
          onValueChange={(newTab) => {
            setActiveTab(newTab);
            if (hasActiveFilters) clearFilters();
          }}
          className={isDesktop ? "mb-2 w-[480px]" : "mb-3"}
          compact={isCompactLayout}
        />

        <View className={isDesktop ? "mb-4 flex-row flex-wrap items-center justify-between gap-3" : ""}>
          {isDesktop ? (
            <Text accessibilityRole="header" className="text-xl font-display tracking-tight text-white">
              {hasActiveFilters ? "Filtered results" : "Trending"}
              <Text className="text-sm font-normal text-text-secondary">
                {"\u2002"}
                {stableDiscoverCount ?? activeState.items.length} titles
              </Text>
            </Text>
          ) : null}
          <FilterControls
            className={isDesktop ? "max-w-[75%]" : "mb-3"}
            heading={isDesktop ? undefined : hasActiveFilters ? "Filtered results" : "Trending"}
            resultLabel={
              !isDesktop && stableDiscoverCount != null
                ? stableDiscoverCount + (stableDiscoverCount === 1 ? " title" : " titles")
                : undefined
            }
            genres={genreOptions}
            selectedGenres={selectedGenres}
            onToggleGenre={toggleGenre}
            onClearGenres={() => setSelectedGenres([])}
            years={yearOptions}
            selectedYear={selectedYear}
            onSelectYear={setSelectedYear}
            ratings={ratingOptions}
            selectedRating={selectedRating}
            onSelectRating={setSelectedRating}
            hasActiveFilters={hasActiveFilters}
            onClearAll={clearFilters}
          />
        </View>
      </View>
    ),
    [
      heroShow,
      openSearch,
      activeState.isLoading,
      clearFilters,
      activeTab,
      activeState.items.length,
      hasActiveFilters,
      isDesktop,
      selectedGenres,
      selectedYear,
      selectedRating,
      genreOptions,
      yearOptions,
      ratingOptions,
      stableDiscoverCount,
      isCompactLayout,
    ]
  );

  return (
    <ScreenWrapper
      header={{
        title: "Discover",
        subtitle: hasActiveFilters ? "Filtered results" : "Trending across TV, anime, and movies",
        eyebrow: hasActiveFilters ? "Filtered" : "Fresh picks",
        icon: "compass-outline",
        rightLabel: stableDiscoverCount ? stableDiscoverCount + " live" : undefined,
        className: "mb-4",
      }}
    >
      <View className="flex-1" onLayout={onGridLayout}>
        <FlashList
          {...pageListProps}
          data={activeState.items}
          extraData={activeState.items}
          renderItem={renderItem}
          keyExtractor={getMediaItemKey}
          key={`discover-grid-${columns}`}
          maintainVisibleContentPosition={{ disabled: true }}
          numColumns={columns}
          showsVerticalScrollIndicator={false}
          ItemSeparatorComponent={() => <View style={{ height: POSTER_GRID_GAP }} />}
          onEndReached={loadMoreItems}
          onEndReachedThreshold={LOAD_MORE_THRESHOLD}
          ListHeaderComponent={ListHeader()}
          ListFooterComponent={renderFooter}
          ListEmptyComponent={renderEmpty}
          contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
        />
      </View>
    </ScreenWrapper>
  );
}

export default DiscoverScreen;
