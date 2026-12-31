import { Ionicons } from "@expo/vector-icons";
import { Link } from "expo-router";
import { HeroDetailsButton, HeroSection } from "@/components/HeroSection";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { franchiseReason } from "@/lib/recommendations/franchise";
import { spotlight } from "@/lib/recommendations/spotlight";
import { trackedKey, useForYou } from "@/hooks/use-for-you";
import { LOOKED_AT } from "@/hooks/use-passed-titles";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from "react-native";
import Animated, { FadeInUp, FadeOut } from "react-native-reanimated";
import { FlashList, type FlashListRef, type ViewToken } from "@shopify/flash-list";
import { SegmentedControl } from "@/components/SegmentedControl";
import { MediaPosterCard } from "@/components/MediaPosterCard";
import {
  getPosterGridCellStyle,
  getPosterGridColumnCount,
  PAGE_SCROLL_CONTENT_STYLE,
  POSTER_GRID_GAP,
} from "@/constants/layout";
import { ScreenWrapper, PageHeading, pageGridWidth, pageListProps, usePageTopOffset } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import type { NormalizedShow } from "@/lib/api/types";
import type { ForYouItem, ForYouReason, ForYouTab } from "@/lib/recommendations/session";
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
  if (reason.kind === "franchise") {
    const text = franchiseReason(reason.relation, reason.title);
    return { caption: text, label: text };
  }
  const because =
    reason.relation === "favorite"
      ? `Because ${reason.title} is a favorite`
      : reason.relation === "liked"
        ? `Because you liked the trailer for ${reason.title}`
      : reason.relation === "planned"
        ? `Because ${reason.title} is on your list`
        : `Because you watched ${reason.title}`;
  return { caption: `Like ${reason.title}`, label: because };
}

function getItemKey(item: ForYouItem) {
  return item.key;
}

export function RecommendationsScreen() {
  const [activeTab, setActiveTab] = useState<ForYouTab>("all");
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";
  const isDesktop = isWeb && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const [gridWidth, setGridWidth] = useState(0);
  const effectiveWidth = gridWidth || Math.max(width - 32, 0);
  const isCompactLayout = effectiveWidth < 640;
  const columns = getPosterGridColumnCount(effectiveWidth, isWeb);

  const onGridLayout = useCallback((event: LayoutChangeEvent) => {
    setGridWidth(pageGridWidth(event.nativeEvent.layout.width));
  }, []);

  const list = useRef<FlashListRef<ForYouItem>>(null);
  const topOffset = usePageTopOffset();
  const atTop = useCallback(() => (list.current?.getFirstVisibleIndex() ?? 0) < columns * 2, [columns]);
  const {
    items: recommendations,
    rotation,
    inFront,
    trackedIds,
    hasTaste,
    isLoading,
    refreshing,
    isLoadingMore,
    isAnimeRateLimited,
    error,
    note,
    canRefresh,
    refresh,
    loadMore,
    offered,
    showOffered,
    look,
    open,
  } = useForYou(activeTab, atTop);
  const { heroItem, gridItems } = useMemo(() => spotlight(recommendations), [recommendations]);
  const heroKey = heroItem?.key;
  const eyebrow = describeReason(heroItem?.reason ?? null)?.label ?? "Top pick for you";
  // A FlashList header has no viewability token. Use the same dwell and visibility
  // rules as the cards, including when returning to a partially scrolled page.
  const looked = useRef(new WeakSet<object>());
  const heroBounds = useRef({ y: 0, height: 0 });
  const scrollTop = useRef(0);
  const viewportHeight = useRef(0);
  const [visible, setVisible] = useState(false);
  const updateVisibility = useCallback(() => {
    const { y, height } = heroBounds.current;
    const top = scrollTop.current;
    const pixels = Math.min(y + height, top + viewportHeight.current) - Math.max(y, top);
    setVisible(height > 0 && pixels >= height * LOOKED_AT.itemVisiblePercentThreshold / 100);
  }, []);
  useEffect(() => {
    if (!inFront || !visible || !rotation || !heroKey || looked.current.has(rotation)) return;
    const timer = setTimeout(() => {
      looked.current.add(rotation);
      look([heroKey]);
    }, LOOKED_AT.minimumViewTime);
    return () => clearTimeout(timer);
  }, [heroKey, inFront, look, rotation, visible]);
  const takeOffered = () => {
    showOffered();
    list.current?.scrollToOffset({ offset: topOffset, animated: false });
  };
  const onViewable = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<ForYouItem>[] }) => look(viewableItems.map(({ item }) => item.key)),
    [look]
  );

  const trackedStateByKey = useMemo(() => {
    const entries = new Map<string, TrackedDisplayState>();
    for (const item of trackedIds ?? []) {
      const key = trackedKey(item);
      if (key) entries.set(key, item);
    }
    return entries;
  }, [trackedIds]);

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
      const trackedState = trackedStateByKey.get(trackedKey(item) ?? "");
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
      <View className="flex-1" onLayout={(event) => {
        onGridLayout(event);
        viewportHeight.current = event.nativeEvent.layout.height + topOffset;
        updateVisibility();
      }}>
        <FlashList
          ref={list}
          {...pageListProps}
          onViewableItemsChanged={onViewable}
          viewabilityConfig={LOOKED_AT}
          data={gridItems}
          extraData={gridItems}
          onScroll={(event) => {
            scrollTop.current = event.nativeEvent.contentOffset.y - topOffset;
            updateVisibility();
          }}
          maintainVisibleContentPosition={{ disabled: true }}
          refreshing={refreshing}
          onRefresh={!isWeb && hasTaste ? refresh : undefined}
          key={`rec-grid-${columns}`}
          numColumns={columns}
          keyExtractor={getItemKey}
          showsVerticalScrollIndicator={false}
          ItemSeparatorComponent={() => <View style={{ height: POSTER_GRID_GAP }} />}
          ListHeaderComponent={
            <View>
              <PageHeading />

              <SegmentedControl
                options={tabOptions}
                value={activeTab}
                onValueChange={setActiveTab}
                className={isDesktop ? "mb-4 w-[480px]" : "mb-4"}
                compact={isCompactLayout}
              />

              {note ? (
                <Text accessibilityLiveRegion="polite" className="mb-3 text-center text-xs text-text-secondary">
                  {note}
                </Text>
              ) : null}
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

              {heroItem && hasTaste !== false ? (
                <Link href={{ pathname: "/show/[id]", params: { id: createShowRouteId(heroItem.show) } }} asChild>
                  <Pressable
                    accessibilityLabel={`${eyebrow}. View details for ${heroItem.show.title}`}
                    onPress={() => open(heroItem.key)}
                    onLayout={(event) => {
                      heroBounds.current = event.nativeEvent.layout;
                      updateVisibility();
                    }}
                    className="mb-4 overflow-hidden rounded-[22px] active:opacity-90"
                  >
                    <HeroSection
                      imageUrl={heroItem.show.backdropUrl}
                      eyebrow={eyebrow}
                      eyebrowHighlight={heroItem.reason && heroItem.reason.kind !== "trending" ? heroItem.reason.title : undefined}
                      title={heroItem.show.title}
                      subtitle={heroItem.show.overview ?? undefined}
                      mobileHeight={254}
                    >
                      <HeroDetailsButton />
                    </HeroSection>
                  </Pressable>
                </Link>
              ) : isLoading && !error && hasTaste !== false && !recommendations.length ? (
                <View className="mb-4 overflow-hidden rounded-[22px]" aria-hidden>
                  <HeroSection loading mobileHeight={254} />
                </View>
              ) : null}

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
                  onOpen={() => open(item.key)}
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
        {offered ? (
          <Animated.View
            pointerEvents="box-none"
            entering={FadeInUp.duration(180)}
            exiting={FadeOut.duration(140)}
            style={{ position: "absolute", top: isWeb ? 72 : 12 - topOffset, left: 0, right: 0, alignItems: "center" }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Show new picks"
              onPress={takeOffered}
              className="min-h-11 flex-row items-center gap-2 rounded-full border border-white/10 bg-bg-elevated px-4 active:opacity-80"
            >
              <Ionicons name="arrow-up" size={16} color="#fafafa" />
              <Text className="text-[14px] font-label text-white">New picks</Text>
            </Pressable>
          </Animated.View>
        ) : null}
      </View>
    </ScreenWrapper>
  );
}

export default RecommendationsScreen;
