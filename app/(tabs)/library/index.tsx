import Animated from "react-native-reanimated";
import { usePressMotion } from "@/hooks/use-press-motion";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  Platform,
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Link, useLocalSearchParams } from "expo-router";
import { useQuery } from "convex/react";
import { FlashList } from "@shopify/flash-list";
import { api } from "@/convex/_generated/api";
import { SegmentedControl } from "@/components/SegmentedControl";
import { FilterControls, type FilterOption } from "@/components/FilterControls";
import { ShareButton } from "@/components/sharing/ShareButton";
import { ShareModal } from "@/components/sharing/ShareModal";
import { toShareShow, type ShareCollection } from "@/lib/sharing/types";
import {
  getPosterGridCellStyle,
  getPosterGridColumnCount,
  PAGE_SCROLL_CONTENT_STYLE,
  POSTER_GRID_GAP,
} from "@/constants/layout";
import { ScreenWrapper, PageHeading, pageListProps } from "@/components/ScreenWrapper";
import { PosterCardTitle } from "@/components/PosterCardTitle";
import { PosterQuickActions } from "@/components/PosterQuickActions";
import { BrandLoader } from "@/components/BrandLoader";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  useStableCount,
  useStableDisplayValue,
} from "@/hooks/use-stable-display-value";
import {
  applyTrackingFilters,
  matchesStatusFilter,
  type TrackingStatusFilter,
} from "@/lib/filters/tracking-filters";
import { toHttpsImageUrl } from "@/lib/image-url";
import { getProgressTone, PROGRESS_TONE_COLORS } from "@/lib/progress-tone";

type LibraryMediaTab = "all" | "tv" | "anime" | "movie";
type LibraryStatusFilter = TrackingStatusFilter;

type LibraryItem = {
  id: string | null;
  title: string;
  mediaType: "tv" | "anime" | "movie";
  status: "watching" | "paused" | "dropped" | "completed" | "plan_to_watch";
  posterUrl: string | null;
  backdropUrl: string | null;
  overview: string | null;
  firstAired: string | null;
  tmdbId: number | null;
  anilistId: number | null;
  malId: number | null;
  tvmazeId: number | null;
  imdbId: string | null;
  watchedEpisodes: number;
  totalEpisodes: number | null;
  remainingEpisodes: number | null;
  progressPercent: number | null;
  lastActivityAt: number;
  genres: string[];
  rating?: number | null;
  episodeRuntime?: number | null;
};

type LibraryDashboardItem = LibraryItem;


const tabOptions = [
  { value: "all" as const, label: "All" },
  { value: "tv" as const, label: "TV Shows" },
  { value: "anime" as const, label: "Anime" },
  { value: "movie" as const, label: "Movies" },
];

const seriesStatusOptions: { value: LibraryStatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "watching", label: "Watching" },
  { value: "plan_to_watch", label: "Planned" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" },
  { value: "dropped", label: "Dropped" },
];

const movieStatusOptions: { value: LibraryStatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "plan_to_watch", label: "Planned" },
  { value: "watched", label: "Watched" },
  { value: "dropped", label: "Dropped" },
];

function getRouteId(item: LibraryItem) {
  if (
    typeof item.tmdbId === "number" &&
    (item.mediaType === "tv" || item.mediaType === "movie")
  ) {
    return `tmdb:${item.mediaType}:${item.tmdbId}`;
  }
  if (typeof item.anilistId === "number" && item.mediaType === "anime") {
    return `anilist:anime:${item.anilistId}`;
  }
  if (typeof item.malId === "number" && item.mediaType === "anime") {
    return `jikan:anime:${item.malId}`;
  }
  if (typeof item.tvmazeId === "number" && item.mediaType === "tv") {
    return `tvmaze:tv:${item.tvmazeId}`;
  }
  if (typeof item.imdbId === "string" && item.imdbId.trim()) {
    return `imdb:${item.mediaType}:${item.imdbId.trim().toLowerCase()}`;
  }
  return null;
}

function getItemKey(item: LibraryItem) {
  return (
    getRouteId(item) ??
    item.id ??
    `${item.mediaType}:${item.title}:${item.firstAired ?? "unknown"}`
  );
}

function formatStatus(status: string) {
  const normalized = status.trim().toLowerCase();
  if (normalized === "watching") return "Watching";
  if (normalized === "plan_to_watch") return "Plan to Watch";
  const spaced = normalized.replaceAll("_", " ");
  return spaced.slice(0, 1).toUpperCase() + spaced.slice(1);
}

function formatLibraryCardStatus(item: Pick<LibraryItem, "mediaType" | "status">) {
  const normalized = item.status.trim().toLowerCase();
  if (item.mediaType === "movie" && normalized === "completed") {
    return "Watched";
  }
  return formatStatus(item.status);
}

function parseMediaTab(value: string | string[] | undefined): LibraryMediaTab | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized === "all" || normalized === "tv" || normalized === "anime" || normalized === "movie") {
    return normalized;
  }
  return null;
}


function LibraryCard({
  item,
  isCompact,
}: {
  item: LibraryDashboardItem;
  isCompact: boolean;
}) {
  const routeId = getRouteId(item);
  const isMovie = item.mediaType === "movie";
  const rawPercent =
    typeof item.progressPercent === "number" ? item.progressPercent : 0;
  const progress = Math.max(0, Math.min(100, rawPercent)) / 100;
  const progressTone = getProgressTone({ progress, status: item.status });

  const posterHeight = isCompact ? 226 : 280;

  const motion = usePressMotion();
  const card = (
    <View className="overflow-hidden rounded-2xl bg-zinc-900">
      <View className="relative overflow-hidden" style={{ height: posterHeight }}>
        {item.posterUrl ? (
          <Image
            source={{ uri: toHttpsImageUrl(item.posterUrl) }}
            className="absolute inset-0"
            resizeMode="cover"
          />
        ) : (
          <View className="flex-1 items-center justify-center bg-zinc-800 px-3">
            <PosterCardTitle title={item.title} className="text-center font-semibold text-zinc-400" />
          </View>
        )}
        <LinearGradient
          pointerEvents="none"
          colors={["transparent", "rgba(0,0,0,0.76)", "rgba(0,0,0,0.97)"]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 124 }}
        />
        {!isMovie && typeof item.remainingEpisodes === "number" && item.remainingEpisodes > 0 ? (
          <View className="absolute right-2 top-2 rounded-lg bg-black/80 px-2 py-1">
            <Text className="text-xs font-bold uppercase tracking-wide text-white">
              {item.remainingEpisodes} left
            </Text>
          </View>
        ) : null}
        <View className="absolute bottom-0 left-0 right-0 px-2.5 pb-2.5">
          <PosterCardTitle title={item.title} className="mb-0.5 font-bold text-white" />
          <Text className="text-xs text-zinc-200" numberOfLines={1}>
            {item.firstAired?.slice(0, 4) ?? "TBA"} · {formatLibraryCardStatus(item)}
          </Text>
          {!isMovie && progress > 0 ? (
            <View className="mt-2 h-1 overflow-hidden rounded-full bg-white/30">
              <View
                className="h-full"
                style={{
                  backgroundColor: PROGRESS_TONE_COLORS[progressTone],
                  width: `${Math.round(progress * 100)}%`,
                }}
              />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );

  if (!routeId) {
    return card;
  }

  const link = (
    <Link href={{ pathname: "/show/[id]", params: { id: routeId } }} asChild>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={[item.title, formatLibraryCardStatus(item)].join(", ")}
        {...motion.handlers}
        style={({ pressed }) => pressed ? { opacity: 0.88 } : undefined}
      >
        <Animated.View style={motion.style}>{card}</Animated.View>
      </Pressable>
    </Link>
  );

  return <PosterQuickActions routeId={routeId} tracked>{link}</PosterQuickActions>;
}

const LIBRARY_YEAR_OPTIONS: FilterOption[] = Array.from({ length: 30 }, (_, index) => {
  const year = String(new Date().getFullYear() - index);
  return { value: year, label: year };
});
const LIBRARY_RATING_OPTIONS: FilterOption[] = ["8", "7", "6", "5"].map((value) => ({ value, label: `${value}+` }));

export default function LibraryScreen() {
  const params = useLocalSearchParams<{ media?: string | string[] }>();
  const [activeTab, setActiveTab] = useState<LibraryMediaTab>("all");
  const [shareCollection, setShareCollection] = useState<ShareCollection | null>(null);
  const [statusFilter, setStatusFilter] = useState<LibraryStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>("");
  const [selectedRating, setSelectedRating] = useState<string>("");
  const [visibleCount, setVisibleCount] = useState(8);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";
  const [gridWidth, setGridWidth] = useState(0);
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 150);
  const libraryQueryArgs = useMemo(
    () => (activeTab === "all" ? {} : { mediaType: activeTab as "tv" | "anime" | "movie" }),
    [activeTab]
  );
  const libraryItems = useQuery(api.shows.getLibrary, libraryQueryArgs);
  const libraryCounts = useQuery(api.shows.getLibraryCounts, {});
  const loadMoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canLoadMoreFromEdgeRef = useRef(true);

  const onGridLayout = useCallback((e: LayoutChangeEvent) => {
    setGridWidth(e.nativeEvent.layout.width);
  }, []);

  useEffect(() => {
    const nextTab = parseMediaTab(params.media);
    if (nextTab) {
      setActiveTab(nextTab);
    }
  }, [params.media]);

  const sourceItems = useMemo(() => {
    if (!libraryItems) return [] as LibraryDashboardItem[];
    return libraryItems as LibraryDashboardItem[];
  }, [libraryItems]);

  // When mediaType is passed server-side, sourceItems is already filtered.
  // Keep a client-side guard for safety during transition.
  const mediaItems = useMemo(
    () => (activeTab === "all" ? sourceItems : sourceItems.filter((item) => item.mediaType === activeTab)),
    [activeTab, sourceItems]
  );

  const statusOptions = useMemo(
    () => (activeTab === "movie" ? movieStatusOptions : seriesStatusOptions),
    [activeTab]
  );

  const availableGenres = useMemo(() => {
    const genres = new Set<string>();
    mediaItems.forEach((item) => {
      item.genres?.forEach((genre) => genres.add(genre));
    });
    return Array.from(genres).sort();
  }, [mediaItems]);
  const genreFilterOptions = useMemo<FilterOption[]>(
    () => availableGenres.map((genre) => ({ value: genre, label: genre })),
    [availableGenres]
  );

  const activeItems = useMemo(() => {
    let items = applyTrackingFilters(mediaItems, {
      media: "all",
      status: statusFilter,
    });

    const normalizedSearch = debouncedSearchQuery.trim().toLowerCase();
    if (normalizedSearch) {
      items = items.filter((item) => {
        const titleMatch = item.title.toLowerCase().includes(normalizedSearch);
        const yearMatch = item.firstAired?.slice(0, 4)?.includes(normalizedSearch);
        return Boolean(titleMatch || yearMatch);
      });
    }

    if (selectedGenres.length > 0) {
      items = items.filter((item) => selectedGenres.some((genre) => item.genres?.includes(genre)));
    }

    if (selectedYear) {
      items = items.filter((item) => item.firstAired?.slice(0, 4) === selectedYear);
    }

    if (selectedRating) {
      const minRating = Number(selectedRating);
      items = items.filter((item) => (item.rating ?? 0) >= minRating);
    }

    return items;
  }, [debouncedSearchQuery, mediaItems, selectedGenres, selectedRating, selectedYear, statusFilter]);

  const toggleGenre = (genre: string) => {
    setSelectedGenres((prev) =>
      prev.includes(genre) ? prev.filter((entry) => entry !== genre) : [...prev, genre]
    );
  };

  const clearFilters = () => {
    setStatusFilter("all");
    setSelectedGenres([]);
    setSelectedYear("");
    setSelectedRating("");
  };

  const hasActiveFilters =
    statusFilter !== "all" || selectedGenres.length > 0 || selectedYear !== "" || selectedRating !== "";
  const isLoading = libraryItems === undefined;
  const showLibraryLoading = useDelayedLoading(isLoading);

  const rawStatusOptionsWithCounts = useMemo(() => {
    // Use backend counts when available to avoid iterating all items client-side.
    if (libraryCounts) {
      const relevantTypes: string[] = activeTab === "all" ? ["tv", "anime", "movie"] : [activeTab];

      const getCountForFilter = (filter: LibraryStatusFilter): number => {
        if (filter === "all") {
          return relevantTypes.reduce(
            (sum, mt) => sum + Object.values(libraryCounts[mt] ?? {}).reduce((s, c) => s + (c as number), 0),
            0
          );
        }
        // Map compound filter names to underlying statuses
        const statusKeys: string[] =
          filter === "active"
            ? ["watching", "plan_to_watch"]
            : filter === "watched"
              ? ["completed"]
              : filter === "not_watched"
                ? ["watching", "paused", "dropped", "plan_to_watch"]
                : [filter];

        return relevantTypes.reduce(
          (sum, mt) => sum + statusKeys.reduce((s, sk) => s + ((libraryCounts[mt]?.[sk] as number) ?? 0), 0),
          0
        );
      };

      return statusOptions.map((option) => ({
        ...option,
        count: getCountForFilter(option.value),
      }));
    }

    // Fallback: compute from loaded items (pre-migration path)
    return statusOptions.map((option) => ({
      ...option,
      count: mediaItems.filter((item) => matchesStatusFilter(item, option.value)).length,
    }));
  }, [activeTab, libraryCounts, mediaItems, statusOptions]);
  const statusOptionsContextKey = `library-status:${activeTab}`;
  const stableStatusOptionsWithCounts = useStableDisplayValue(rawStatusOptionsWithCounts, {
    contextKey: statusOptionsContextKey,
    isLoading: isLoading || libraryCounts === undefined,
    shouldHold: (options) => options.some((option) => option.count === 0),
  });
  const statusOptionsWithCounts =
    stableStatusOptionsWithCounts ??
    (isLoading || libraryCounts === undefined ? statusOptions : rawStatusOptionsWithCounts);

  useEffect(() => {
    if (!statusOptionsWithCounts.some((option) => option.value === statusFilter)) {
      setStatusFilter("all");
    }
  }, [statusFilter, statusOptionsWithCounts]);

  const activeItemsCountContextKey = [
    "library-active",
    activeTab,
    statusFilter,
    debouncedSearchQuery.trim().toLowerCase(),
    selectedGenres.join(","),
    selectedYear,
    selectedRating,
  ].join(":");
  const stableActiveItemsCount =
    useStableCount(activeItems.length, activeItemsCountContextKey, isLoading) ?? activeItems.length;
  const effectiveWidth = gridWidth || width;
  const columns = !isWeb && effectiveWidth >= 500 ? 3 : getPosterGridColumnCount(effectiveWidth, isWeb);
  const isCompactLayout = effectiveWidth < 640;
  const wideControls = isWeb && effectiveWidth >= 920;
  const pageSize = Math.max(columns * 3, 6);
  const hasMore = visibleCount < activeItems.length;

  useEffect(() => {
    setVisibleCount(Math.min(pageSize, activeItems.length));
    setIsLoadingMore(false);
    canLoadMoreFromEdgeRef.current = true;
  }, [
    activeItems.length,
    activeTab,
    pageSize,
    debouncedSearchQuery,
    selectedGenres,
    selectedRating,
    selectedYear,
    statusFilter,
  ]);

  useEffect(() => {
    return () => {
      if (loadMoreTimerRef.current) clearTimeout(loadMoreTimerRef.current);
    };
  }, []);

  const visibleItems = useMemo(() => activeItems.slice(0, visibleCount), [activeItems, visibleCount]);

  const loadMoreItems = useCallback(() => {
    if (!hasMore || isLoadingMore || isLoading) {
      return;
    }
    setIsLoadingMore(true);
    loadMoreTimerRef.current = setTimeout(() => {
      setVisibleCount((prev) => Math.min(prev + pageSize, activeItems.length));
      setIsLoadingMore(false);
    }, 140);
  }, [activeItems.length, hasMore, isLoading, isLoadingMore, pageSize]);

  const onLibraryScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = event.nativeEvent.contentOffset.y;
      const viewportHeight = event.nativeEvent.layoutMeasurement.height;
      const contentHeight = event.nativeEvent.contentSize.height;
      const distanceFromBottom = contentHeight - (y + viewportHeight);

      if (distanceFromBottom > 320) {
        canLoadMoreFromEdgeRef.current = true;
      }

      if (distanceFromBottom <= 180 && canLoadMoreFromEdgeRef.current && !isLoadingMore && !isLoading) {
        canLoadMoreFromEdgeRef.current = false;
        loadMoreItems();
      }
    },
    [isLoading, isLoadingMore, loadMoreItems]
  );

  const renderLibraryItem = useCallback(
    ({ item, index }: { item: LibraryDashboardItem; index: number }) => {
      return (
        <View style={getPosterGridCellStyle(index, columns)}>
          <LibraryCard item={item} isCompact={isCompactLayout} />
        </View>
      );
    },
    [columns, isCompactLayout]
  );

  const headerText =
    activeTab === "all"
      ? { title: "Library", subtitle: "All tracked TV, anime, and movies" }
      : activeTab === "tv"
        ? { title: "TV Library", subtitle: "Your tracked TV shows" }
        : activeTab === "anime"
          ? { title: "Anime Library", subtitle: "Your tracked anime" }
          : { title: "Movie Library", subtitle: "Movies in your queue" };

  return (
    <ScreenWrapper
      header={{
        title: "Library",
        subtitle: headerText.subtitle,
        eyebrow: "Your library",
        icon: "albums-outline",
        rightSlot: (
          <ShareButton
            label="Share library"
            disabled={isLoading || !activeItems.length || searchQuery !== debouncedSearchQuery}
            onPress={() =>
              setShareCollection({
                title: statusFilter === "plan_to_watch" ? "What should we watch next?" : "My shows",
                context: [
                  "Library",
                  activeTab !== "all" && tabOptions.find((o) => o.value === activeTab)?.label,
                  statusFilter !== "all" && statusOptions.find((o) => o.value === statusFilter)?.label,
                  activeItems.length === 1 ? "1 title" : activeItems.length + " titles",
                ]
                  .filter(Boolean)
                  .join(" · "),
                backlog: statusFilter === "plan_to_watch",
                shows: activeItems.map((item) => toShareShow(item, getRouteId(item) ?? getItemKey(item))),
              })
            }
          />
        ),
        className: "mb-4",
      }}
    >
      <View className="flex-1" onLayout={onGridLayout}>
        {gridWidth > 0 ? (
          <FlashList
            {...pageListProps}
            key={activeTab}
            data={visibleItems}
            keyExtractor={getItemKey}
            renderItem={renderLibraryItem}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            keyboardDismissMode="interactive"
            numColumns={columns}
            ItemSeparatorComponent={() => <View style={{ height: POSTER_GRID_GAP }} />}
            onEndReached={() => {
              if (!canLoadMoreFromEdgeRef.current) {
                return;
              }
              canLoadMoreFromEdgeRef.current = false;
              loadMoreItems();
            }}
            onEndReachedThreshold={0.5}
            onScroll={onLibraryScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
            ListHeaderComponent={
              <View className="pb-2">
                <PageHeading />

                <View className={wideControls ? "mb-4 flex-row items-start justify-between gap-6" : ""}>
                  <SegmentedControl
                    underline
                    options={tabOptions}
                    value={activeTab}
                    onValueChange={setActiveTab}
                    className={wideControls ? "w-[480px]" : "mb-3"}
                    compact={isCompactLayout}
                  />

                  <FilterControls
                    className={wideControls ? "w-[380px]" : "mb-2"}
                    search={{
                      value: searchQuery,
                      onChangeText: setSearchQuery,
                      placeholder: "Search by title or year",
                    }}
                    statuses={statusOptionsWithCounts.map((option) => ({
                      ...option,
                      value: option.value === "all" ? "" : option.value,
                      label: option.value === "all" ? "All statuses" : option.label,
                    }))}
                    selectedStatus={statusFilter === "all" ? "" : statusFilter}
                    onSelectStatus={(value) =>
                      setStatusFilter(statusOptions.find((option) => option.value === value)?.value ?? "all")
                    }
                    genres={genreFilterOptions}
                    selectedGenres={selectedGenres}
                    onToggleGenre={toggleGenre}
                    onClearGenres={() => setSelectedGenres([])}
                    years={LIBRARY_YEAR_OPTIONS}
                    selectedYear={selectedYear}
                    onSelectYear={setSelectedYear}
                    ratings={LIBRARY_RATING_OPTIONS}
                    selectedRating={selectedRating}
                    onSelectRating={setSelectedRating}
                    hasActiveFilters={hasActiveFilters}
                    onClearAll={clearFilters}
                    resultLabel={`${stableActiveItemsCount} ${stableActiveItemsCount === 1 ? "title" : "titles"}`}
                  />
                </View>
                {showLibraryLoading ? (
                  <View className="items-center gap-2 rounded-xl border-2 border-border-default bg-bg-surface py-8">
                    <BrandLoader compact />
                    <Text className="text-sm text-text-secondary">Loading your library</Text>
                  </View>
                ) : null}

                {!isLoading && !activeItems.length ? (
                  <View className="rounded-xl border-2 border-border-default bg-bg-surface px-4 py-6">
                    <Text className="text-lg font-bold text-text-primary">No titles for these filters</Text>
                    <Text className="mt-1 text-sm leading-relaxed text-text-secondary">
                      Try adjusting your search, status, or filter selections.
                    </Text>
                  </View>
                ) : null}
              </View>
            }
            ListFooterComponent={
              !isLoading && hasMore ? (
                <View className="items-center py-4">
                  {isLoadingMore ? <BrandLoader compact /> : null}
                  <Text className={`${isLoadingMore ? "mt-2" : ""} text-xs text-text-secondary`}>
                    {isLoadingMore ? "Loading more..." : "Scroll for more"}
                  </Text>
                </View>
              ) : null
            }
          />
        ) : (
          <View className="flex-1 items-center justify-center">
            <BrandLoader />
          </View>
        )}
      </View>
      <ShareModal collection={shareCollection} onClose={() => setShareCollection(null)} />
    </ScreenWrapper>
  );
}
