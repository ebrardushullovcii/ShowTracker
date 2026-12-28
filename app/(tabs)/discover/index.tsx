import type { RatingFilter } from "@/lib/filters/rating";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Feather, Ionicons } from "@expo/vector-icons";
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
import { FilterControls, type FilterControlsHandle } from "@/components/FilterControls";
import { HeroDetailsButton, HeroSection } from "@/components/HeroSection";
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
import { getCached, setCached } from "@/lib/api/cache";
import { loadDiscoverPages } from "@/lib/api/discover";
import {
  appendUnique,
  CATEGORIES_GRACE_MS,
  DISCOVER_CATEGORIES,
  MAX_SPARSE_TOPUPS_PER_CATEGORY,
  mediaKey,
  nextDiscoverPinnedPrefixOnMerge,
  PRESERVED_DISCOVER_PREFIX,
  selectDiscover,
  selectDiscoverAll,
  sparseDiscoverCategories,
  trackedKey,
  type DiscoverCategory,
  type DiscoverCategoryLists,
  type DiscoverFrontierGuard,
  type DiscoverTab,
} from "@/lib/api/discover-feed";
import { collectAnswers } from "@/lib/search/collect";
import type { NormalizedShow } from "@/lib/api/types";
import { createShowRouteId } from "@/lib/show-route";
import { getFiltersForMediaType } from "@/lib/filters";

type Category = DiscoverCategory;
const categories = DISCOVER_CATEGORIES;
const firstPages = { tv: 1, anime: 1, movie: 1 };
const emptyCounts = (): Record<Category, number> => ({ tv: 0, anime: 0, movie: 0 });
const emptyCommitted = (): DiscoverCategoryLists => ({ tv: [], anime: [], movie: [] });
const FEED_CACHE_MS = 30 * 60_000;

type CategoryState = {
  items: NormalizedShow[];
  pending: boolean;
  error: string | null;
  next: number | null;
};

type Feed = Record<Category, CategoryState> & {
  key: string;
  committed: DiscoverCategoryLists;
  pinnedPrefix: NormalizedShow[];
  topUps: Record<Category, number>;
  arrivals: NormalizedShow[];
  heroes: Partial<Record<DiscoverTab, NormalizedShow>>;
};

function initialFeed(key: string): Feed {
  const cached = getCached<Feed>(key);
  if (cached) {
    // A navigation during the grace window can cache a category before its
    // batch callback commits it. Keep every cached category evenly interleaved.
    const committed: DiscoverCategoryLists = {
      tv: appendUnique(cached.committed.tv, cached.tv.items),
      anime: appendUnique(cached.committed.anime, cached.anime.items),
      movie: appendUnique(cached.committed.movie, cached.movie.items),
    };
    return { ...cached, committed };
  }
  const empty = { items: [], pending: true, error: null, next: null };
  return {
    key,
    tv: empty,
    movie: empty,
    anime: empty,
    committed: emptyCommitted(),
    pinnedPrefix: [],
    topUps: emptyCounts(),
    arrivals: [],
    heroes: {},
  };
}

function pagesByCategory([tv, anime, movie]: Awaited<ReturnType<typeof loadDiscoverPages>>) {
  return {
    tv,
    movie,
    anime: anime && { items: anime.items, page: anime.pageInfo.currentPage, totalPages: anime.pageInfo.lastPage },
  };
}

type TrackedDisplayState = {
  status: string;
  watchedEpisodesCount: number;
  totalEpisodes: number | null;
};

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

export function DiscoverScreen() {
  const [activeTab, setActiveTab] = useState<DiscoverTab>("all");
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";
  const isDesktop = isWeb && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const [gridWidth, setGridWidth] = useState(0);
  const loadMoreRef = useRef<AbortController | null>(null);
  const topUpRef = useRef<AbortController | null>(null);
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
  const [selectedRating, setSelectedRating] = useState<RatingFilter>(null);

  const trackedIds = useQuery(api.shows.getTrackedIds, {});
  const isTrackedLibraryReady = trackedIds !== undefined;
  const trackedStateByKey = useMemo(() => {
    const entries = new Map<string, TrackedDisplayState>();
    for (const item of trackedIds ?? []) {
      const key = trackedKey(item);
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
  const filterControls = useRef<FilterControlsHandle>(null);
  const openFilters = useCallback(() => filterControls.current?.open(), []);
  const activeFilterCount = selectedGenres.length + Number(!!selectedYear) + Number(!!selectedRating);
  const hasActiveFilters = activeFilterCount > 0;
  const filterLabel = hasActiveFilters ? `Filters, ${activeFilterCount} active` : "Filters";

  const clearFilters = useCallback(() => {
    // The initial fetch depends on this array. Replacing an already empty
    // array cleared all three loaded feeds on every category tap.
    setSelectedGenres((genres) => genres.length ? [] : genres);
    setSelectedYear("");
    setSelectedRating(null);
  }, []);

  const toggleGenre = (genre: string) => {
    setSelectedGenres((prev) => (prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]));
  };

  const filters = useMemo(() => hasActiveFilters ? {
    genres: selectedGenres,
    year: selectedYear ? Number(selectedYear) : undefined,
    rating: selectedRating,
  } : undefined, [hasActiveFilters, selectedGenres, selectedYear, selectedRating]);
  const filterKey = "discover:" + JSON.stringify(filters);
  const discoverCountContextKey = filterKey + ":" + activeTab;
  const [feed, setFeed] = useState(() => initialFeed(filterKey));
  const [loadingMore, setLoadingMore] = useState(false);
  // Switch snapshots in the same render, before the previous filter can paint.
  if (feed.key !== filterKey) setFeed(initialFeed(filterKey));

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async (category: Category) => {
      try {
        const pages = pagesByCategory(await loadDiscoverPages(firstPages, filters, signal, category));
        const page = pages[category];
        if (signal.aborted || !page) return [];
        setFeed((prev) => {
          if (prev.key !== filterKey) return prev;
          const current = prev[category];
          const next = current.items.length ? current.next : page.page < page.totalPages ? 2 : null;
          return {
            ...prev,
            arrivals: appendUnique(prev.arrivals, page.items),
            [category]: { items: appendUnique(current.items, page.items), pending: false, error: null, next },
          };
        });
        return page.items;
      } catch (cause) {
        const error = getSectionError(cause, "Could not load " + (category === "tv" ? "TV shows" : category === "movie" ? "movies" : "anime") + ".");
        if (!signal.aborted) setFeed((prev) => ({
          ...prev, [category]: { ...prev[category], error, pending: false, next: prev[category].next ?? 1 },
        }));
        throw cause;
      }
    };
    const start = () => collectAnswers(categories.map(load), {
      graceMs: CATEGORIES_GRACE_MS,
      signal,
      onAnswers: (batch) => setFeed((prev) => {
        if (prev.key !== filterKey) return prev;
        return {
          ...prev,
          committed: {
            tv: appendUnique(prev.committed.tv, batch[0] ?? []),
            anime: appendUnique(prev.committed.anime, batch[1] ?? []),
            movie: appendUnique(prev.committed.movie, batch[2] ?? []),
          },
        };
      }),
    });
    // Coalesce rapid keyboard picks and mode changes without delaying trending.
    const timer = filters?.rating || filters?.year ? setTimeout(start, 220) : undefined;
    if (!timer) start();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [filterKey, filters]);

  const trackedMap = isTrackedLibraryReady ? trackedStateByKey : undefined;
  const locked = feed.heroes[activeTab];
  const frontierGuard = useMemo<DiscoverFrontierGuard>(
    () => ({
      tv: !feed.tv.pending && !feed.tv.error && feed.tv.next !== null && feed.topUps.tv < MAX_SPARSE_TOPUPS_PER_CATEGORY && feed.committed.tv.length > 0,
      anime: !feed.anime.pending && !feed.anime.error && feed.anime.next !== null && feed.topUps.anime < MAX_SPARSE_TOPUPS_PER_CATEGORY && feed.committed.anime.length > 0,
      movie: !feed.movie.pending && !feed.movie.error && feed.movie.next !== null && feed.topUps.movie < MAX_SPARSE_TOPUPS_PER_CATEGORY && feed.committed.movie.length > 0,
    }),
    [feed.anime.error, feed.anime.next, feed.anime.pending, feed.committed.anime.length, feed.committed.movie.length, feed.committed.tv.length, feed.movie.error, feed.movie.next, feed.movie.pending, feed.topUps.anime, feed.topUps.movie, feed.topUps.tv, feed.tv.error, feed.tv.next, feed.tv.pending],
  );
  const { items, hero: heroShow } = useMemo(
    () =>
      activeTab === "all"
        ? selectDiscoverAll(feed.committed, feed.arrivals, trackedMap, locked, feed.pinnedPrefix, frontierGuard)
        : selectDiscover(feed[activeTab].items, feed[activeTab].items, trackedMap, locked),
    [activeTab, feed, frontierGuard, locked, trackedMap],
  );
  const allCommittedCount = feed.committed.tv.length + feed.committed.anime.length + feed.committed.movie.length;
  const hasPendingCategory = categories.some((key) => feed[key].pending);
  useEffect(() => {
    if (feed.key !== filterKey || !feed.arrivals.length) return;
    if (
      activeTab === "all" &&
      hasPendingCategory &&
      items.length > 0 &&
      feed.pinnedPrefix.length === 0
    ) {
      // Pin the top visible cards if a slower provider is still on the way so
      // late arrivals interleave right beneath them instead of shifting row 1.
      setFeed((prev) =>
        prev.key === filterKey && prev.pinnedPrefix.length === 0
          ? { ...prev, pinnedPrefix: items.slice(0, PRESERVED_DISCOVER_PREFIX) }
          : prev,
      );
      return;
    }
    if (heroShow && heroShow !== locked) {
      setFeed((prev) => ({ ...prev, heroes: { ...prev.heroes, [activeTab]: heroShow } }));
    } else setCached(filterKey, feed, FEED_CACHE_MS);
  }, [activeTab, feed, filterKey, hasPendingCategory, heroShow, items, locked]);

  const sources = activeTab === "all" ? categories.map((key) => feed[key]) : [feed[activeTab]];
  const isLoading = !isTrackedLibraryReady ||
    (!items.length && (sources.some((s) => s.pending) || (!!heroShow && !allCommittedCount && activeTab === "all")));
  const error = sources.find((s) => s.error)?.error;
  const hasMore = sources.some((s) => s.next !== null);
  useEffect(() => {
    setLoadingMore(false);
    return () => {
      loadMoreRef.current?.abort();
      loadMoreRef.current = null;
      topUpRef.current?.abort();
      topUpRef.current = null;
    };
  }, [activeTab, filterKey]);

  // If the viewer has already tracked many titles in one category (for example,
  // half of Trending Movies), fetch one extra page for only that sparse slice so
  // the All grid maintains an even 1/3 TV · 1/3 Anime · 1/3 Movies rhythm.
  const sparse = useMemo(
    () =>
      activeTab === "all" && !hasPendingCategory && !loadingMore
        ? sparseDiscoverCategories(
            feed.committed,
            trackedMap,
            { tv: feed.tv.next, anime: feed.anime.next, movie: feed.movie.next },
            feed.topUps,
          )
        : [],
    [activeTab, feed.anime.next, feed.committed, feed.movie.next, feed.topUps, feed.tv.next, hasPendingCategory, loadingMore, trackedMap],
  );
  const sparseKey = sparse.join(",");
  useEffect(() => {
    if (!sparseKey || topUpRef.current || loadMoreRef.current) return;
    const needed = sparseKey.split(",") as Category[];
    const pagesToLoad: Record<Category, number | null> = {
      tv: needed.includes("tv") ? feed.tv.next : null,
      anime: needed.includes("anime") ? feed.anime.next : null,
      movie: needed.includes("movie") ? feed.movie.next : null,
    };
    if (!needed.some((key) => pagesToLoad[key] !== null)) return;
    const controller = new AbortController();
    topUpRef.current = controller;
    const { signal } = controller;
    void loadDiscoverPages(pagesToLoad, filters, signal, "all")
      .then((raw) => {
        if (signal.aborted) return;
        const pages = pagesByCategory(raw);
        setFeed((prev) => {
          if (prev.key !== filterKey) return prev;
          const prevFrontier: DiscoverFrontierGuard = {
            tv: !prev.tv.pending && !prev.tv.error && prev.tv.next !== null && prev.topUps.tv < MAX_SPARSE_TOPUPS_PER_CATEGORY && prev.committed.tv.length > 0,
            anime: !prev.anime.pending && !prev.anime.error && prev.anime.next !== null && prev.topUps.anime < MAX_SPARSE_TOPUPS_PER_CATEGORY && prev.committed.anime.length > 0,
            movie: !prev.movie.pending && !prev.movie.error && prev.movie.next !== null && prev.topUps.movie < MAX_SPARSE_TOPUPS_PER_CATEGORY && prev.committed.movie.length > 0,
          };
          const currentVisible = trackedMap
            ? selectDiscoverAll(prev.committed, prev.arrivals, trackedMap, prev.heroes.all, prev.pinnedPrefix, prevFrontier).items
            : prev.pinnedPrefix;
          const incomingByCategory = {
            tv: pages.tv?.items,
            anime: pages.anime?.items,
            movie: pages.movie?.items,
          };
          const next: Feed = {
            ...prev,
            committed: { ...prev.committed },
            pinnedPrefix: nextDiscoverPinnedPrefixOnMerge(
              prev.committed,
              prev.pinnedPrefix,
              currentVisible,
              incomingByCategory,
              trackedMap,
              { hasPendingCategory: categories.some((key) => prev[key].pending), freezeVisible: false },
            ),
            topUps: { ...prev.topUps },
          };
          for (const key of needed) {
            next.topUps[key] += 1;
            const page = pages[key];
            if (!page) continue;
            next[key] = {
              items: appendUnique(prev[key].items, page.items),
              error: null,
              pending: false,
              next: page.page < page.totalPages ? page.page + 1 : null,
            };
            next.committed[key] = appendUnique(prev.committed[key], page.items);
          }
          return next;
        });
      })
      .catch(() => {})
      .finally(() => {
        if (topUpRef.current === controller) topUpRef.current = null;
      });
  }, [feed.anime.next, feed.movie.next, feed.tv.next, filterKey, filters, sparseKey, trackedMap]);

  const loadMoreItems = useCallback(async () => {
    if (isLoading || !hasMore || loadMoreRef.current || (activeTab === "all" && hasPendingCategory)) return;
    topUpRef.current?.abort();
    topUpRef.current = null;
    const controller = new AbortController();
    loadMoreRef.current = controller;
    const { signal } = controller;
    setLoadingMore(true);
    try {
      const requestedPages = { tv: feed.tv.next, movie: feed.movie.next, anime: feed.anime.next };
      const pages = pagesByCategory(await loadDiscoverPages(
        requestedPages, filters, signal, activeTab
      ));
      if (signal.aborted) return;
      setFeed((prev) => {
        const prevFrontier: DiscoverFrontierGuard = {
          tv: !prev.tv.pending && !prev.tv.error && prev.tv.next !== null && prev.topUps.tv < MAX_SPARSE_TOPUPS_PER_CATEGORY && prev.committed.tv.length > 0,
          anime: !prev.anime.pending && !prev.anime.error && prev.anime.next !== null && prev.topUps.anime < MAX_SPARSE_TOPUPS_PER_CATEGORY && prev.committed.anime.length > 0,
          movie: !prev.movie.pending && !prev.movie.error && prev.movie.next !== null && prev.topUps.movie < MAX_SPARSE_TOPUPS_PER_CATEGORY && prev.committed.movie.length > 0,
        };
        const currentVisible =
          activeTab === "all" && trackedMap
            ? selectDiscoverAll(prev.committed, prev.arrivals, trackedMap, prev.heroes.all, prev.pinnedPrefix, prevFrontier).items
            : prev.pinnedPrefix;
        const incomingByCategory = {
          tv: pages.tv?.items,
          anime: pages.anime?.items,
          movie: pages.movie?.items,
        };
        const next: Feed = {
          ...prev,
          committed: { ...prev.committed },
          pinnedPrefix:
            activeTab === "all"
              ? nextDiscoverPinnedPrefixOnMerge(
                  prev.committed,
                  prev.pinnedPrefix,
                  currentVisible,
                  incomingByCategory,
                  trackedMap,
                  { hasPendingCategory: categories.some((key) => prev[key].pending), freezeVisible: true },
                )
              : prev.pinnedPrefix,
          topUps: emptyCounts(),
        };
        for (const key of categories) {
          const page = pages[key];
          if (!page) {
            if (activeTab === "all" && requestedPages[key] !== null) {
              next[key] = { ...prev[key], error: "Could not load more titles." };
            }
            continue;
          }
          next[key] = {
            items: appendUnique(prev[key].items, page.items), error: null, pending: false,
            next: page.page < page.totalPages ? page.page + 1 : null,
          };
          next.committed[key] = appendUnique(prev.committed[key], page.items);
        }
        return next;
      });
    } catch (cause) {
      if (signal.aborted || activeTab === "all") return;
      const error = getSectionError(cause, "Could not load more titles.");
      setFeed((prev) => ({ ...prev, [activeTab]: { ...prev[activeTab], error } }));
    } finally {
      if (loadMoreRef.current === controller) {
        loadMoreRef.current = null;
        setLoadingMore(false);
      }
    }
  }, [activeTab, feed, filters, hasMore, hasPendingCategory, isLoading, trackedMap]);

  const stableDiscoverCount = useStableCount(
    items.length,
    discoverCountContextKey,
    isLoading
  );

  const resultLabel = stableDiscoverCount == null
    ? undefined
    : stableDiscoverCount + (stableDiscoverCount === 1 ? " title" : " titles");

  const getTrackedStateLabel = useCallback(
    (item: NormalizedShow) => {
      const key = trackedKey(item);
      if (!key) {
        return null;
      }

      const trackedState = trackedStateByKey.get(key);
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
    if (!loadingMore) return null;
    return (
      <View className="items-center py-4">
        <BrandLoader compact />
      </View>
    );
  }, [loadingMore]);

  const showDiscoverLoading = useDelayedLoading(isLoading);
  const renderEmpty = useCallback(() => {
    if (isLoading) {
      if (!hasActiveFilters || !showDiscoverLoading) return null;
      return (
        <View className="items-center gap-2 rounded-xl border-2 border-border-default bg-bg-surface py-8">
          <BrandLoader compact />
          <Text className="text-sm text-text-secondary">Loading filtered titles</Text>
        </View>
      );
    }

    if (error) {
      return (
        <View className="mb-4 rounded-xl border-2 border-primary/30 bg-primary/10 p-4">
          <Text className="text-sm text-primary">{error}</Text>
        </View>
      );
    }

    return (
      <View className="rounded-xl border-2 border-border-default bg-bg-surface px-4 py-5">
        <Text className="text-sm text-text-secondary">
          {selectedRating
            ? "No titles match this rating and your other filters."
            : hasActiveFilters ? "No titles match these filters." : "No discovery data available right now."}
        </Text>
        {selectedRating ? (
          <Pressable accessibilityRole="button" onPress={() => setSelectedRating(null)}
            className="min-h-11 self-start justify-center active:opacity-60">
            <Text className="text-base font-semibold text-red-400">Clear rating</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }, [isLoading, error, showDiscoverLoading, hasActiveFilters, selectedRating]);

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

        <View className={isDesktop ? "mb-4 flex-row items-center justify-between gap-3" : ""}>
          <SegmentedControl
            options={tabOptions}
            value={activeTab}
            onValueChange={(newTab) => {
              setActiveTab(newTab);
              if (hasActiveFilters) clearFilters();
            }}
            className={isDesktop ? "w-[480px] shrink" : "mb-4"}
            compact={isCompactLayout}
          />
          <FilterControls
            className={isDesktop ? "max-w-[60%]" : undefined}
            externalTrigger={isDesktop ? undefined : filterControls}
            resultLabel={isDesktop ? undefined : resultLabel}
            genres={genreOptions}
            selectedGenres={selectedGenres}
            onToggleGenre={toggleGenre}
            onClearGenres={() => setSelectedGenres([])}
            selectedYear={selectedYear}
            onSelectYear={setSelectedYear}
            selectedRating={selectedRating}
            onSelectRating={setSelectedRating}
            hasActiveFilters={hasActiveFilters}
            onClearAll={clearFilters}
          />
        </View>

        {isDesktop && hasActiveFilters ? (
          <Text accessibilityRole="header" className="mb-4 text-xl font-display tracking-tight text-white">
            Filtered results
            {resultLabel ? (
              <Text className="text-sm font-normal text-text-secondary">{"\u2002"}{resultLabel}</Text>
            ) : null}
          </Text>
        ) : null}

        {!hasActiveFilters && !heroShow && isLoading ? (
          <View className="mb-4 overflow-hidden rounded-[22px]" aria-hidden>
            <HeroSection loading mobileHeight={254} />
          </View>
        ) : heroShow && !hasActiveFilters ? (
          <Link href={{ pathname: "/show/[id]", params: { id: createShowRouteId(heroShow) } }} asChild>
            <Pressable
              accessibilityLabel={"View details for " + heroShow.title}
              className="mb-4 overflow-hidden rounded-[22px] active:opacity-90"
            >
              <HeroSection
                eyebrow="Trending now"
                imageUrl={heroShow.backdropUrl ?? heroShow.posterUrl}
                title={heroShow.title}
                subtitle={heroShow.overview ?? undefined}
                mobileHeight={254}
              >
                <HeroDetailsButton />
              </HeroSection>
            </Pressable>
          </Link>
        ) : null}
      </View>
    ),
    [
      heroShow,
      openSearch,
      isLoading,
      clearFilters,
      activeTab,
      hasActiveFilters,
      isDesktop,
      selectedGenres,
      selectedYear,
      selectedRating,
      genreOptions,
      resultLabel,
      isCompactLayout,
    ]
  );

  return (
    <ScreenWrapper
      header={{
        title: "Discover",
        subtitle: "Trending across TV, anime, and movies",
        eyebrow: "Fresh picks",
        icon: "compass-outline",
        iosAction: {
          type: "button",
          label: filterLabel,
          accessibilityLabel: filterLabel,
          icon: { type: "sfSymbol", name: "line.3.horizontal.decrease" },
          onPress: openFilters,
          ...(hasActiveFilters && { tintColor: "#ef4444", badge: { value: activeFilterCount } }),
        },
        rightSlot: !isDesktop && Platform.OS !== "ios" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={filterLabel}
            onPress={openFilters}
            className={`min-h-11 min-w-11 items-center justify-center rounded-full active:bg-bg-elevated ${
              hasActiveFilters ? "border border-primary/40 bg-primary/20" : "bg-bg-surface"
            }`}
          >
            <Ionicons name="options-outline" size={20} color={hasActiveFilters ? "#f87171" : "#fafafa"} />
            {hasActiveFilters ? (
              <View className="absolute -right-1 -top-1 min-h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1">
                <Text className="text-xs font-bold text-white">{activeFilterCount}</Text>
              </View>
            ) : null}
          </Pressable>
        ) : undefined,
        className: "mb-4",
      }}
    >
      <View className="flex-1" onLayout={onGridLayout}>
        <FlashList
          {...pageListProps}
          data={items}
          extraData={items}
          renderItem={renderItem}
          keyExtractor={mediaKey}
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
