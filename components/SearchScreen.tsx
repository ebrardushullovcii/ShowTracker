import { SearchShortcuts } from "@/components/SearchShortcuts";
import { ExpandingSearch } from "@/components/ExpandingSearch";
import { FilterControls } from "@/components/FilterControls";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { router, useNavigation } from "expo-router";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Keyboard, Platform, Text, View, useWindowDimensions, type TextInput } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import {
  getPosterGridCellStyle,
  getPosterGridColumnCount,
  PAGE_SCROLL_CONTENT_STYLE,
  POSTER_GRID_GAP,
} from "@/constants/layout";
import { ScreenWrapper, PageHeading } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PeopleSearch } from "./PeopleSearch";
import { DESKTOP_SIDEBAR_BREAKPOINT, getMainContentWidth } from "@/constants/navigation";
import { useRecentSearches } from "@/hooks/use-recent-searches";
import { useOnTabReselect } from "@/hooks/use-tab-reselect";
import { searchAniList, type AniListFilterParams } from "@/lib/api/anilist";
import { searchJikan } from "@/lib/api/jikan";
import { normalizeStatus } from "@/lib/metadata-utils";
import { searchTmdb, discoverTmdb, type TmdbFilterParams } from "@/lib/api/tmdb";
import type { Person } from "@/lib/people";
import type { NormalizedShow } from "@/lib/api/types";
import { createShowRouteId } from "@/lib/show-route";
import { getFiltersForMediaType } from "@/lib/filters";

type SearchFilter = "all" | "tv" | "anime" | "movie";

const filterOptions = [
  { value: "all" as const, label: "All" },
  { value: "people" as const, label: "People" },
  { value: "tv" as const, label: "TV Shows" },
  { value: "anime" as const, label: "Anime" },
  { value: "movie" as const, label: "Movies" },
];

function mergeUniqueShows(shows: NormalizedShow[]) {
  const seen = new Set<string>();
  const result: NormalizedShow[] = [];
  shows.forEach((show) => {
    const key = `${show.id}:${show.mediaType}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(show);
  });
  return result;
}

function normalizeSearchText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function getSearchTitleScore(show: NormalizedShow, query: string) {
  const normalizedQuery = normalizeSearchText(query);
  const normalizedTitle = normalizeSearchText(show.title);

  if (!normalizedQuery || !normalizedTitle) {
    return 0;
  }

  if (normalizedTitle === normalizedQuery) {
    return 1000;
  }

  if (normalizedTitle.startsWith(normalizedQuery)) {
    return 850;
  }

  const titleTokens = normalizedTitle.split(" ").filter(Boolean);
  const queryTokens = normalizedQuery.split(" ").filter(Boolean);
  const exactTokenMatches = queryTokens.filter((queryToken) => titleTokens.includes(queryToken)).length;
  const prefixTokenMatches = queryTokens.filter((queryToken) =>
    titleTokens.some((titleToken) => titleToken.startsWith(queryToken))
  ).length;

  if (queryTokens.length > 0 && exactTokenMatches === queryTokens.length) {
    return 700;
  }

  if (queryTokens.length > 0 && prefixTokenMatches === queryTokens.length) {
    return 560;
  }

  if (normalizedTitle.includes(normalizedQuery)) {
    return 420;
  }

  if (exactTokenMatches > 0) {
    return 320 + exactTokenMatches * 20;
  }

  if (prefixTokenMatches > 0) {
    return 220 + prefixTokenMatches * 15;
  }

  return 0;
}

function rankSearchResults(shows: NormalizedShow[], query: string) {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) {
    return shows;
  }

  return shows
    .map((show, index) => ({
      show,
      index,
      score: getSearchTitleScore(show, normalizedQuery),
    }))
    .sort((a, b) => {
      if (a.score !== b.score) {
        return b.score - a.score;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.show);
}

function matchesAnimeFilterSet(show: NormalizedShow, filters: AniListFilterParams) {
  if (filters.genres?.length) {
    const showGenres = new Set((show.genres ?? []).map((genre) => genre.toLowerCase()));
    const hasAnyGenre = filters.genres.some((genre) => showGenres.has(genre.toLowerCase()));
    if (!hasAnyGenre) {
      return false;
    }
  }

  if (typeof filters.seasonYear === "number") {
    const yearText = show.firstAired?.slice(0, 4);
    if (!yearText || Number(yearText) !== filters.seasonYear) {
      return false;
    }
  }

  if (typeof filters.minScore === "number") {
    const minimumRating = filters.minScore / 10;
    if ((show.rating ?? 0) < minimumRating) {
      return false;
    }
  }

  if (typeof filters.status === "string" && filters.status.trim()) {
    const expectedStatus = normalizeStatus(filters.status);
    if (!expectedStatus) {
      return false;
    }
    if ((show.status ?? "") !== expectedStatus) {
      return false;
    }
  }

  return true;
}

export function SearchScreen({ fromY }: { fromY?: number }) {
  const [query, setQuery] = useState("");
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";
  const isDesktop = isWeb && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const contentWidth = getMainContentWidth(width, isWeb, true) - 32;
  const [people, setPeople] = useState(false);
  const [filter, setFilter] = useState<SearchFilter>("all");

  // Individual filter states
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>("");
  const [selectedRating, setSelectedRating] = useState<string>("");
  const [selectedStatus, setSelectedStatus] = useState<string>("");

  const input = useRef<TextInput>(null);
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, undefined>>>();
  const focusExpandedField = useCallback(() => {
    if (!isWeb && navigation.isFocused()) input.current?.focus();
  }, [isWeb, navigation]);
  useEffect(() => {
    if (Platform.OS !== "ios" || fromY !== undefined) return;
    // Let UIKit finish presenting the sheet before the keyboard resizes it.
    // Only focus on first presentation, never when returning from a result.
    const unsubscribe = navigation.addListener("transitionEnd", ({ data }) => {
      if (data.closing || !navigation.isFocused()) return;
      unsubscribe();
      input.current?.focus();
    });
    return unsubscribe;
  }, [fromY, navigation]);
  useOnTabReselect(useCallback(() => input.current?.focus(), []));
  const { recent, remember } = useRecentSearches();
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const searchText = query.trim();
  useEffect(() => {
    if (searchText === debouncedQuery) return;
    const timer = setTimeout(() => setDebouncedQuery(searchText), 350);
    return () => clearTimeout(timer);
  }, [searchText, debouncedQuery]);

  const changeQuery = (text: string) => {
    setQuery(text);
    if (!text.trim()) setDebouncedQuery("");
  };
  const submit = (text: string) => {
    const term = text.trim();
    setQuery(term);
    setDebouncedQuery(term);
    remember(term);
    Keyboard.dismiss();
  };
  const onResultOpen = () => remember(debouncedQuery);
  const [preview, setPreview] = useState<Person[]>([]);
  const [results, setResults] = useState<NormalizedShow[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  // Get available filters
  const availableFilters = useMemo(() => getFiltersForMediaType(filter), [filter]);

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
  const statusOptions = useMemo(
    () => availableFilters.find((f) => f.id === "status")?.options || [],
    [availableFilters]
  );

  const hasActiveFilters = useMemo(
    () => selectedGenres.length > 0 || selectedYear !== "" || selectedRating !== "" || selectedStatus !== "",
    [selectedGenres, selectedYear, selectedRating, selectedStatus]
  );

  const clearFilters = () => {
    setSelectedGenres([]);
    setSelectedYear("");
    setSelectedRating("");
    setSelectedStatus("");
  };

  useEffect(() => {
    const normalizedQuery = debouncedQuery;
    const currentRequestId = ++requestIdRef.current;
    setPreview([]);
    if (people) return;

    if (!normalizedQuery && !hasActiveFilters) {
      setResults([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);

    const runSearch = async () => {
      const requests: Promise<NormalizedShow[]>[] = [];

      const tmdbFilters: TmdbFilterParams = {
        with_genres: selectedGenres.join(","),
        first_air_date_year:
          selectedYear && (filter === "tv" || filter === "all") ? Number(selectedYear) : undefined,
        primary_release_year:
          selectedYear && (filter === "movie" || filter === "all") ? Number(selectedYear) : undefined,
        vote_average_gte: selectedRating ? Number(selectedRating) : undefined,
        with_status: filter === "tv" ? selectedStatus : undefined,
      };

      const anilistFilters: AniListFilterParams = {
        genres: selectedGenres.length > 0 ? selectedGenres : undefined,
        seasonYear: selectedYear ? Number(selectedYear) : undefined,
        minScore: selectedRating ? Number(selectedRating) * 10 : undefined,
        status: selectedStatus || undefined,
      };

      if (filter === "all" || filter === "tv" || filter === "movie") {
        const tmdbType: "multi" | "tv" | "movie" = filter === "all" ? "multi" : filter;
        const isFilterOnlySearch = !normalizedQuery && hasActiveFilters;

        if (isFilterOnlySearch) {
          if (tmdbType === "multi") {
            requests.push(
              Promise.all([discoverTmdb("tv", 1, tmdbFilters), discoverTmdb("movie", 1, tmdbFilters)]).then(
                ([tvResults, movieResults]) => [...tvResults.items, ...movieResults.items]
              )
            );
          } else {
            requests.push(discoverTmdb(tmdbType, 1, tmdbFilters).then((r) => r.items));
          }
        } else if (hasActiveFilters && filter !== "all") {
          requests.push(discoverTmdb(filter, 1, tmdbFilters).then((r) => r.items));
        } else {
          requests.push(
            searchTmdb(normalizedQuery, tmdbType, 1, tmdbFilters).then((r) => {
              if (currentRequestId === requestIdRef.current) setPreview(r.people ?? []);
              return r.items;
            })
          );
        }
      }

      if (filter === "all" || filter === "anime") {
        requests.push(
          searchAniList(normalizedQuery || "", 1, 20, anilistFilters)
            .then((r) => r.items.filter((show) => matchesAnimeFilterSet(show, anilistFilters)))
            .catch(async () => {
              const fallback = await searchJikan(normalizedQuery || "", 1);
              return fallback.filter((show) => matchesAnimeFilterSet(show, anilistFilters));
            })
        );
      }

      const settled = await Promise.allSettled(requests);
      if (requestIdRef.current !== currentRequestId) return;

      const fulfilled = settled.filter(
        (e): e is PromiseFulfilledResult<NormalizedShow[]> => e.status === "fulfilled"
      );
      const flat = fulfilled.flatMap((e) => e.value);
      const failedCount = settled.length - fulfilled.length;

      if (!flat.length && failedCount > 0) {
        setResults([]);
        setError("Search is temporarily unavailable. Please try again.");
      } else {
        const deduped = mergeUniqueShows(flat);
        setResults(rankSearchResults(deduped, normalizedQuery));
        setError(failedCount > 0 ? "Some sources unavailable. Showing partial results." : null);
      }
      setIsLoading(false);
    };

    runSearch().catch((err) => {
      if (requestIdRef.current !== currentRequestId) return;
      console.error("Search failed", err);
      setError("Search failed. Please try again.");
      setResults([]);
      setIsLoading(false);
    });
  }, [
    debouncedQuery,
    people,
    filter,
    selectedGenres,
    selectedYear,
    selectedRating,
    selectedStatus,
    hasActiveFilters,
  ]);

  const resultLabel = useMemo(() => {
    if (!debouncedQuery && !hasActiveFilters) return "";
    if (isLoading) return "Searching...";
    if (!results.length) return "";
    return `${results.length} title${results.length === 1 ? "" : "s"}`;
  }, [debouncedQuery, isLoading, results.length, hasActiveFilters]);

  const showShortcuts = !searchText && (people ? recent.length > 0 : !hasActiveFilters);
  const columns = getPosterGridColumnCount(contentWidth, isWeb);
  const isCompactLayout = contentWidth < 640;

  const toggleGenre = (genre: string) => {
    setSelectedGenres((prev) => (prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]));
  };

  const field = (
    <FilterControls
      className={isDesktop ? "min-w-0 flex-1" : "mb-3"}
      search={{
        value: query,
        inputRef: input,
        onChangeText: changeQuery,
        onSubmit: submit,
        autoFocus: isWeb || (fromY === undefined && Platform.OS !== "ios"),
        placeholder: people ? "Search people…" : width < 390 ? "Titles or people…" : "Search titles or people…",
      }}
      hideFilters={people}
      resultLabel={isLoading ? undefined : resultLabel}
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
      statuses={statusOptions}
      selectedStatus={selectedStatus}
      onSelectStatus={setSelectedStatus}
      hasActiveFilters={hasActiveFilters}
      onClearAll={clearFilters}
    />
  );
  const scopes = (
    <SegmentedControl
      options={
        isCompactLayout
          ? filterOptions.map((o) => (o.value === "tv" ? { ...o, label: "TV" } : o))
          : filterOptions
      }
      value={people ? "people" : filter}
      onValueChange={(newFilter) => {
        setPeople(newFilter === "people");
        if (newFilter === "people") return;
        if (newFilter !== filter) clearFilters();
        setFilter(newFilter);
      }}
      className={isDesktop ? "w-[500px]" : "mb-3"}
      compact={isCompactLayout}
    />
  );
  const messages = !people && !showShortcuts && (
    <>
      {resultLabel && (!hasActiveFilters || isLoading) ? (
        <View className="mb-2 flex-row items-center justify-between">
          <Text className="text-sm font-medium text-text-secondary">{resultLabel}</Text>
          {isLoading ? <BrandLoader compact /> : null}
        </View>
      ) : null}

      {error ? (
        <View className="mb-4 rounded-xl border-2 border-warning/30 bg-warning/10 p-3">
          <Text className="text-sm text-warning">{error}</Text>
        </View>
      ) : null}
    </>
  );
  const resultsView = showShortcuts ? (
    <SearchShortcuts desktop={isDesktop} scope={people ? "people" : filter} columns={columns} onSearch={submit} />
  ) : people ? (
    <PeopleSearch query={debouncedQuery} onOpen={onResultOpen} />
  ) : (
    <FlashList
      data={results}
      ListHeaderComponent={
        filter === "all" && !hasActiveFilters && debouncedQuery.length >= 2 ? (
          <PeopleSearch preview={preview} query={debouncedQuery} seeAll={() => setPeople(true)} onOpen={onResultOpen} />
        ) : null
      }
      key={`search-grid-${columns}-${filter}-${debouncedQuery}`}
      numColumns={columns}
      keyExtractor={(item) => `${item.id}-${item.mediaType}`}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      showsVerticalScrollIndicator={false}
      ItemSeparatorComponent={() => <View style={{ height: POSTER_GRID_GAP }} />}
      contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
      renderItem={({ item, index }) => (
        <View style={getPosterGridCellStyle(index, columns)}>
          <MediaPosterCard
            show={item}
            onOpen={onResultOpen}
            routeId={createShowRouteId(item)}
            className="w-full"
            posterClassName={isDesktop ? "aspect-[2/3]" : isCompactLayout ? "h-48" : isWeb ? "h-56" : "h-64"}
          />
        </View>
      )}
      ListEmptyComponent={
        !isLoading && !error && !preview.length && (debouncedQuery || hasActiveFilters) ? (
          <View className="mt-2 px-1 py-3">
            <Text className="text-sm text-text-secondary">No matching titles.</Text>
          </View>
        ) : null
      }
    />
  );

  if (fromY !== undefined) {
    return (
      <ExpandingSearch fromY={fromY} field={field} onExpanded={focusExpandedField}>
        {scopes}
        {messages}
        {resultsView}
      </ExpandingSearch>
    );
  }

  return (
    <ScreenWrapper
      header={{
        title: "Search",
        eyebrow: "Catalog",
        inline: true,
        backHref: isDesktop || Platform.OS === "ios" ? undefined : "/discover",
        iosAction: {
          type: "button",
          label: "Close search",
          icon: { type: "sfSymbol", name: "xmark" },
          // The sheet has a solid dark toolbar. Avoid the glass sampling
          // bright posters underneath it during the presentation.
          hidesSharedBackground: true,
          tintColor: "#fafafa",
          onPress: () => router.canGoBack() ? router.back() : router.replace("/discover"),
        },
        subtitle: "Find shows, anime, movies and the people behind them",
        icon: "search-outline",
        className: "mb-4",
      }}
    >
      <View className="pb-2">
        <PageHeading />
        <View className={isDesktop ? "mb-4 w-full flex-row items-start gap-4" : ""}>
          {field}
          {scopes}
        </View>
        {messages}
      </View>
      {resultsView}
    </ScreenWrapper>
  );
}

export default SearchScreen;
