import { Ionicons } from "@expo/vector-icons";
import { Link } from "expo-router";
import { deviceStorage } from "@/lib/auth/token-storage";
import { readRecent, rememberBatch, type RecTab } from "@/lib/recommendation-rotation";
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
import type { NormalizedShow } from "@/lib/api/types";
import { forYouFetchers } from "@/lib/recommendations/fetchers";
import {
  createForYouSession,
  type ForYouItem,
  type ForYouReason,
} from "@/lib/recommendations/session";
import { buildTasteProfile, withRecentActivity, type TasteProfile } from "@/lib/recommendations/taste-profile";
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

const ANIME_RATE_LIMIT_COOLDOWN_MS = 90_000;
const RECENT_SEEDS_PER_TYPE = 30;
const FAVORITES_LIMIT = 60;
const isRecommendationsDebugEnabled =
  __DEV__ && process.env.EXPO_PUBLIC_DEBUG_RECOMMENDATIONS === "1";

function logRecommendationsDebug(event: string, payload: Record<string, unknown>) {
  if (!isRecommendationsDebugEnabled) return;
  console.log(`[ForYou] ${event}`, payload);
}

function getTrackedItemKey(item: {
  mediaType: "tv" | "anime" | "movie";
  tmdbId?: number | null;
  anilistId?: number | null;
}) {
  if ((item.mediaType === "tv" || item.mediaType === "movie") && typeof item.tmdbId === "number") {
    return `${item.mediaType}:${item.tmdbId}`;
  }
  if (item.mediaType === "anime" && typeof item.anilistId === "number") {
    return `anime:${item.anilistId}`;
  }
  return null;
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

// The card is narrow, so it names the title this pick follows from and the
// screen reader gets the full sentence.
function describeReason(reason: ForYouReason | null) {
  if (!reason) return null;
  if (reason.kind === "trending") {
    return { caption: "Trending now", label: "Trending now and close to your taste" };
  }
  const because =
    reason.relation === "favorite"
      ? `Because ${reason.title} is a favorite`
      : reason.relation === "planned"
        ? `Because ${reason.title} is on your list`
        : `Because you watched ${reason.title}`;
  return { caption: `Like ${reason.title}`, label: because };
}

function getItemKey(item: ForYouItem) {
  return item.key;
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

  const [recommendations, setRecommendations] = useState<ForYouItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const showRecommendationsLoading = useDelayedLoading(isLoading);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState("");
  const history = useRef(new Map<RecTab, { turn: number; batches: string[][] }>());
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [isAnimeRateLimited, setIsAnimeRateLimited] = useState(false);
  const isAnimeRateLimitedRef = useRef(isAnimeRateLimited);
  const loadRef = useRef<((mode: "more" | "refresh") => Promise<void>) | null>(null);

  useEffect(() => {
    isAnimeRateLimitedRef.current = isAnimeRateLimited;
  }, [isAnimeRateLimited]);

  useEffect(() => {
    setRefreshNote("");
  }, [activeTab]);

  useEffect(() => {
    if (!isAnimeRateLimited) {
      return;
    }

    const timer = setTimeout(() => {
      setIsAnimeRateLimited(false);
      setHasMore(true);
    }, ANIME_RATE_LIMIT_COOLDOWN_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [isAnimeRateLimited]);

  const trackedIds = useQuery(api.shows.getTrackedIds, {});
  // Newest activity straight from the watch indexes. It keeps very large
  // libraries current, where the tracked rows above stop at their limit.
  const recentActivity = useQuery(api.shows.getRecommendationSeedsByMedia, {
    limitPerType: RECENT_SEEDS_PER_TYPE,
  });
  const favorites = useQuery(api.stats.getUserFavorites, { limit: FAVORITES_LIMIT });
  const isLibraryLoading =
    trackedIds === undefined || recentActivity === undefined || favorites === undefined;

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
    if (!isLibraryLoading) {
      trackedStateByKeyRef.current = trackedStateByKey;
    }
  }, [isLibraryLoading, trackedStateByKey]);

  const profile = useMemo<TasteProfile | undefined>(() => {
    if (trackedIds === undefined || recentActivity === undefined || favorites === undefined) {
      return undefined;
    }
    const recent = [...recentActivity.tv, ...recentActivity.anime, ...recentActivity.movie];
    return buildTasteProfile(withRecentActivity(trackedIds, recent), favorites, Date.now());
  }, [favorites, recentActivity, trackedIds]);
  const profileRef = useRef(profile);
  const hasTaste = profile ? profile.seeds.length > 0 : undefined;

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let session: ReturnType<typeof createForYouSession> | null = null;
    setRefreshing(false);
    setIsLoadingMore(false);

    const isTracked = (show: NormalizedShow) => {
      const key = getTrackedItemKey(show);
      return key !== null && trackedStateByKeyRef.current.has(key);
    };

    const load = async (mode: "first" | "more" | "refresh") => {
      if (pending) return;
      const currentProfile = profileRef.current;

      if (hasTaste === undefined || !currentProfile) {
        setIsLoading(true);
        return;
      }

      if (!hasTaste) {
        setRecommendations([]);
        setError(null);
        setIsLoading(false);
        setHasMore(false);
        return;
      }

      if (mode === "more" && !session) return;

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
      const turn = previous.turn + (mode === "refresh" ? 1 : 0);
      if (mode === "refresh") {
        setRefreshing(true);
        setRefreshNote("Refreshing recommendations…");
      } else if (mode === "more") {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
        setRecommendations([]);
      }
      setError(null);

      try {
        const activeSession =
          mode === "more" && session
            ? session
            : createForYouSession({
                profile: currentProfile,
                tab: activeTab,
                turn,
                now: Date.now(),
                fetchers: forYouFetchers,
                isTracked,
                // A refresh should lead with something new. A plain return
                // to the page shows the same picks again.
                recentlyShown: mode === "refresh" ? previous.batches : [],
                animeAllowed: () => !isAnimeRateLimitedRef.current,
              });
        const round = await activeSession.nextRound(signal);
        if (signal.aborted) return;

        logRecommendationsDebug("round", {
          activeTab,
          mode,
          turn,
          items: round.items.length,
          failedSources: round.failedSources,
          done: round.done,
        });

        if (round.animeRateLimited) {
          setIsAnimeRateLimited(true);
        }
        if (mode === "refresh" && !round.items.length) {
          setRefreshNote(
            round.failedSources
              ? "Couldn’t refresh. Please try again later."
              : "No other picks available right now."
          );
          return;
        }

        session = activeSession;
        if (mode === "refresh") {
          void deviceStorage.setItem(storageKey, String(turn));
          setRefreshNote(
            round.failedSources
              ? "Some sources were unavailable. Showing the picks we found."
              : "Refreshed from your watch history."
          );
        }
        if (mode !== "more" && round.items.length) {
          history.current.set(activeTab, {
            turn,
            batches: rememberBatch(activeTab, previous.batches, round.items.slice(0, 48).map(getItemKey)),
          });
        }

        setHasMore(!round.done);
        if (mode === "more") {
          setRecommendations((current) => {
            const seen = new Set(current.map(getItemKey));
            return [...current, ...round.items.filter((item) => !seen.has(item.key))];
          });
        } else {
          setRecommendations(round.items);
          if (!round.items.length && round.failedSources) {
            setError("Failed to load recommendations. Please try again.");
          }
        }
      } catch (err) {
        if (!signal.aborted) {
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

    loadRef.current = load;
    void load("first");

    return () => {
      controller.abort();
      loadRef.current = null;
    };
    // The library changes with every episode marked. Picks are rebuilt when
    // the viewer asks or the tab changes, not underneath them as they browse.
  }, [activeTab, hasTaste, isWeb]);

  const canRefresh =
    hasTaste === true &&
    !isLoading &&
    !refreshing &&
    !isLoadingMore &&
    !(activeTab === "anime" && isAnimeRateLimited);
  const refresh = () => {
    if (canRefresh) void loadRef.current?.("refresh");
  };

  const loadMore = useCallback(() => {
    if (isLoading || isLoadingMore || refreshing || !hasMore || !hasTaste) return;
    void loadRef.current?.("more");
  }, [hasMore, hasTaste, isLoading, isLoadingMore, refreshing]);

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

  const headerSubtitle =
    hasTaste === false
      ? "Watch some shows to get personalized recommendations"
      : "Based on your watch history";

  const getTrackedStateLabel = useCallback(
    (item: NormalizedShow) => {
      const trackedKey = getTrackedItemKey(item);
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
          onRefresh={!isWeb && hasTaste ? refresh : undefined}
          key={`rec-grid-${columns}`}
          numColumns={columns}
          keyExtractor={getItemKey}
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

              {!isLoading && hasTaste === false && (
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

              {!isLoading && !error && recommendations.length === 0 && hasTaste === true && (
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
          renderItem={({ item, index }) => {
            const reason = describeReason(item.reason);
            return (
              <View style={getPosterGridCellStyle(index, columns)}>
                <MediaPosterCard
                  show={item.show}
                  routeId={createShowRouteId(item.show)}
                  stateLabel={getTrackedStateLabel(item.show)}
                  caption={reason?.caption}
                  captionAccessibilityLabel={reason?.label}
                  className="w-full"
                  posterClassName={isWeb && effectiveWidth >= 860 ? "aspect-[2/3]" : isCompactLayout ? "h-56" : "h-64"}
                />
              </View>
            );
          }}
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
