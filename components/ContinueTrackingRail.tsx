import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { WatchCheck } from "@/components/WatchCheck";
import { BrandLoader } from "@/components/BrandLoader";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import type { NormalizedEpisode } from "@/lib/api/types";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { EpisodeRewatchState } from "@/lib/tracking/home-rewatch";

export type EpisodeAvailability = {
  isReleased: boolean;
  canMarkEarly?: boolean;
  dateLabel: string;
  stateLabel: string;
  stateClassName: string;
};

export type ContinueTrackingRailItem =
  | {
      kind: "episode";
      episode: NormalizedEpisode;
      watched: boolean;
      isUpdating: boolean;
      watchCount?: number;
      availability: EpisodeAvailability;
      rewatch?: EpisodeRewatchState;
      /** The next one of the rewatch. */
      isNextRewatch?: boolean;
    }
  | {
      kind: "caught-up";
      text: string;
      credit: string;
      progressLabel: string;
      onRewatch?: () => void;
    };

type ContinueTrackingRailProps = {
  title?: string;
  items: ContinueTrackingRailItem[];
  isLoadingMore: boolean;
  canLoadPrevious: boolean;
  canLoadNext: boolean;
  onLoadPrevious: () => void;
  onLoadNext: () => void;
  onToggleEpisode: (episode: NormalizedEpisode) => void;
  onOpenEpisode: (episode: NormalizedEpisode) => void;
  fallbackImageUrl?: string | null;
  initialScrollIndex?: number;
  resetScrollKey: string;
};

const LOAD_MORE_THRESHOLD_PX = 180;
const RAIL_CARD_WIDTH = 192;
const RAIL_CARD_GAP = 12;
const RAIL_CAUGHT_UP_CARD_WIDTH = 256;
const RAIL_SIDE_PADDING = 16;
// Reserve room for two title lines, a date and the watch button.
// The windowed cards must not set the height as they mount and unmount.
const RAIL_CARD_HEIGHT = 242;
/** An airtime can take the date to a second line. */
const RAIL_AIRTIME_HEIGHT = 16;
const RAIL_CARD_TEXT_HEIGHT = 112;
const RAIL_MIN_RENDERED_ITEMS = 10;
const RAIL_OVERSCAN_PX = (RAIL_CARD_WIDTH + RAIL_CARD_GAP) * 4;
const DRAG_CLICK_SUPPRESSION_MS = 120;

function RailBadge({ loading }: { loading: boolean }) {
  const loadingVisible = useDelayedLoading(loading);
  return loadingVisible ? <BrandLoader micro /> : null;
}

function getRailItemKey(item: ContinueTrackingRailItem) {
  if (item.kind === "caught-up") {
    return "caught-up";
  }

  return `${item.episode.seasonNumber}:${item.episode.episodeNumber}`;
}

function getRailItemWidth(item: ContinueTrackingRailItem) {
  return item.kind === "caught-up" ? RAIL_CAUGHT_UP_CARD_WIDTH : RAIL_CARD_WIDTH;
}

function getInitialVirtualRange(initialScrollIndex: number) {
  const start = Math.max(0, initialScrollIndex - Math.floor(RAIL_MIN_RENDERED_ITEMS / 2));
  return {
    start,
    end: start + RAIL_MIN_RENDERED_ITEMS - 1,
  };
}

function clampVirtualRange(
  range: { start: number; end: number },
  itemCount: number
) {
  if (itemCount <= 0) {
    return { start: 0, end: -1 };
  }

  const start = Math.max(0, Math.min(range.start, itemCount - 1));
  const end = Math.max(start, Math.min(range.end, itemCount - 1));
  return { start, end };
}

function areVirtualRangesEqual(
  left: { start: number; end: number },
  right: { start: number; end: number }
) {
  return left.start === right.start && left.end === right.end;
}

function findFirstIntersectingItem(
  offsets: number[],
  widths: number[],
  boundary: number
) {
  let low = 0;
  let high = offsets.length - 1;
  let answer = 0;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (offsets[mid] + widths[mid] >= boundary) {
      answer = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  return answer;
}

function findLastIntersectingItem(offsets: number[], boundary: number) {
  let low = 0;
  let high = offsets.length - 1;
  let answer = offsets.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (offsets[mid] <= boundary) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return answer;
}

function getVisibleRailRange({
  offsetX,
  viewportWidth,
  offsets,
  widths,
}: {
  offsetX: number;
  viewportWidth: number;
  offsets: number[];
  widths: number[];
}) {
  if (offsets.length === 0) {
    return { start: 0, end: -1 };
  }

  const safeViewportWidth = Math.max(viewportWidth, RAIL_CARD_WIDTH);
  const startBoundary = Math.max(0, offsetX - RAIL_OVERSCAN_PX);
  const endBoundary = offsetX + safeViewportWidth + RAIL_OVERSCAN_PX;
  let start = findFirstIntersectingItem(offsets, widths, startBoundary);
  let end = findLastIntersectingItem(offsets, endBoundary);

  while (end - start + 1 < Math.min(RAIL_MIN_RENDERED_ITEMS, offsets.length)) {
    if (start > 0) {
      start -= 1;
    }
    if (end - start + 1 >= Math.min(RAIL_MIN_RENDERED_ITEMS, offsets.length)) {
      break;
    }
    if (end < offsets.length - 1) {
      end += 1;
    } else if (start === 0) {
      break;
    }
  }

  return { start, end };
}

export function ContinueTrackingRail({
  title = "Continue tracking",
  items,
  isLoadingMore,
  canLoadPrevious,
  canLoadNext,
  onLoadPrevious,
  onLoadNext,
  onToggleEpisode,
  onOpenEpisode,
  fallbackImageUrl,
  initialScrollIndex = 0,
  resetScrollKey,
}: ContinueTrackingRailProps) {
  const { width, fontScale } = useWindowDimensions();
  const extraFontScale = Math.max(0, fontScale - 1);
  const isDesktopWeb = Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const scrollViewRef = useRef<ScrollView | null>(null);
  const scrollOffsetXRef = useRef(0);
  const dragStartScrollXRef = useRef(0);
  const previousItemKeysRef = useRef<string[]>([]);
  const hasAutoPositionedRef = useRef(false);
  const isDragClickSuppressedRef = useRef(false);
  const dragClickSuppressionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialScrollIndexRef = useRef(initialScrollIndex);
  const autoPositionRef = useRef(() => {});
  const [railViewportWidth, setRailViewportWidth] = useState(0);
  const [visibleRange, setVisibleRange] = useState(() =>
    getInitialVirtualRange(initialScrollIndex)
  );

  const railMetrics = useMemo(() => {
    const offsets: number[] = [];
    const widths = items.map(getRailItemWidth);
    let cursor = RAIL_SIDE_PADDING;

    for (let index = 0; index < widths.length; index += 1) {
      offsets.push(cursor);
      cursor += widths[index];
      if (index < widths.length - 1) {
        cursor += RAIL_CARD_GAP;
      }
    }

    return {
      offsets,
      widths,
      totalWidth: cursor + RAIL_SIDE_PADDING,
    };
  }, [items]);

  const effectiveViewportWidth = railViewportWidth || Math.min(width, 960);

  const updateVisibleRangeForOffset = useCallback((offsetX: number) => {
    const nextRange = getVisibleRailRange({
      offsetX,
      viewportWidth: effectiveViewportWidth,
      offsets: railMetrics.offsets,
      widths: railMetrics.widths,
    });

    setVisibleRange((currentRange) =>
      areVirtualRangesEqual(currentRange, nextRange) ? currentRange : nextRange
    );
  }, [effectiveViewportWidth, railMetrics.offsets, railMetrics.widths]);

  useEffect(() => {
    initialScrollIndexRef.current = initialScrollIndex;
  }, [initialScrollIndex]);

  useEffect(() => {
    updateVisibleRangeForOffset(scrollOffsetXRef.current);
  }, [updateVisibleRangeForOffset]);

  const shownScrollKeyRef = useRef(resetScrollKey);
  useEffect(() => {
    hasAutoPositionedRef.current = false;
    previousItemKeysRef.current = [];
    isDragClickSuppressedRef.current = false;
    scrollOffsetXRef.current = 0;
    setVisibleRange(getInitialVirtualRange(initialScrollIndexRef.current));
    if (shownScrollKeyRef.current === resetScrollKey) return;
    shownScrollKeyRef.current = resetScrollKey;
    // A rewatch that starts or stops can leave the cards as wide as they were. Then no
    // new size is reported, and nothing else would move the rail to its next episode.
    const frame = requestAnimationFrame(() => autoPositionRef.current());
    return () => cancelAnimationFrame(frame);
  }, [resetScrollKey]);

  useEffect(() => {
    const nextItemKeys = items.map(getRailItemKey);
    const previousItemKeys = previousItemKeysRef.current;
    const previousFirstItemKey = previousItemKeys[0];

    previousItemKeysRef.current = nextItemKeys;

    if (!hasAutoPositionedRef.current || !previousFirstItemKey) {
      return;
    }

    const previousFirstItemIndex = nextItemKeys.indexOf(previousFirstItemKey);
    if (previousFirstItemIndex <= 0) {
      return;
    }

    const offsetDelta = previousFirstItemIndex * (RAIL_CARD_WIDTH + RAIL_CARD_GAP);
    const nextOffset = scrollOffsetXRef.current + offsetDelta;
    scrollViewRef.current?.scrollTo({ x: nextOffset, animated: false });
    scrollOffsetXRef.current = nextOffset;
    updateVisibleRangeForOffset(nextOffset);
  }, [items, updateVisibleRangeForOffset]);

  useEffect(() => {
    return () => {
      if (dragClickSuppressionTimerRef.current) {
        clearTimeout(dragClickSuppressionTimerRef.current);
      }
    };
  }, []);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    scrollOffsetXRef.current = contentOffset.x;
    updateVisibleRangeForOffset(contentOffset.x);

    if (isLoadingMore) {
      return;
    }

    if (contentOffset.x <= LOAD_MORE_THRESHOLD_PX && canLoadPrevious) {
      onLoadPrevious();
      return;
    }

    const distanceFromEnd = contentSize.width - (contentOffset.x + layoutMeasurement.width);
    if (distanceFromEnd <= LOAD_MORE_THRESHOLD_PX && canLoadNext) {
      onLoadNext();
    }
  };

  const panResponder = useMemo(
    () =>
      isDesktopWeb
        ? PanResponder.create({
            onMoveShouldSetPanResponderCapture: (_, gestureState) =>
              Math.abs(gestureState.dx) > 6 && Math.abs(gestureState.dx) > Math.abs(gestureState.dy),
            onPanResponderGrant: () => {
              dragStartScrollXRef.current = scrollOffsetXRef.current;
              isDragClickSuppressedRef.current = true;
              if (dragClickSuppressionTimerRef.current) {
                clearTimeout(dragClickSuppressionTimerRef.current);
                dragClickSuppressionTimerRef.current = null;
              }
            },
            onPanResponderMove: (_, gestureState) => {
              scrollViewRef.current?.scrollTo({
                x: Math.max(0, dragStartScrollXRef.current - gestureState.dx),
                animated: false,
              });
            },
            onPanResponderRelease: () => {
              if (isDragClickSuppressedRef.current) {
                dragClickSuppressionTimerRef.current = setTimeout(() => {
                  isDragClickSuppressedRef.current = false;
                  dragClickSuppressionTimerRef.current = null;
                }, DRAG_CLICK_SUPPRESSION_MS);
              }
            },
            onPanResponderTerminate: () => {
              if (isDragClickSuppressedRef.current) {
                dragClickSuppressionTimerRef.current = setTimeout(() => {
                  isDragClickSuppressedRef.current = false;
                  dragClickSuppressionTimerRef.current = null;
                }, DRAG_CLICK_SUPPRESSION_MS);
              }
            },
          })
        : null,
    [isDesktopWeb]
  );

  if (items.length === 0) {
    return null;
  }

  const hasAirtime = items.some((item) => item.kind === "episode" && !!item.episode.scheduledAt);
  const autoPositionToAnchor = () => {
    if (hasAutoPositionedRef.current || !scrollViewRef.current) {
      return;
    }

    const targetX = Math.max(
      0,
      initialScrollIndex * (RAIL_CARD_WIDTH + RAIL_CARD_GAP) - RAIL_SIDE_PADDING
    );
    scrollViewRef.current?.scrollTo({ x: targetX, animated: false });
    scrollOffsetXRef.current = targetX;
    hasAutoPositionedRef.current = true;
    updateVisibleRangeForOffset(targetX);
  };
  autoPositionRef.current = autoPositionToAnchor;

  const virtualRange = clampVirtualRange(visibleRange, items.length);
  const renderedEntries =
    virtualRange.end >= virtualRange.start
      ? items.slice(virtualRange.start, virtualRange.end + 1)
      : [];
  const leftSpacerWidth =
    renderedEntries.length > 0
      ? railMetrics.offsets[virtualRange.start] ?? RAIL_SIDE_PADDING
      : RAIL_SIDE_PADDING;
  const renderedSegmentEnd =
    renderedEntries.length > 0
      ? (railMetrics.offsets[virtualRange.end] ?? RAIL_SIDE_PADDING) +
        (railMetrics.widths[virtualRange.end] ?? 0)
      : RAIL_SIDE_PADDING;
  const rightSpacerWidth =
    renderedEntries.length > 0
      ? Math.max(RAIL_SIDE_PADDING, railMetrics.totalWidth - renderedSegmentEnd)
      : RAIL_SIDE_PADDING;

  return (
    <View
      className="-mx-page-gutter mb-6 overflow-hidden web:select-none"
      {...(panResponder?.panHandlers ?? {})}
      style={isDesktopWeb ? { cursor: "pointer" } : undefined}
    >
      <View className="mb-3 flex-row items-center justify-between gap-4 px-4">
        <Text accessibilityRole="header" className="text-xl font-bold tracking-tight text-text-primary">{title}</Text>
        <RailBadge loading={isLoadingMore} />
      </View>

      <ScrollView
        ref={scrollViewRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        onLayout={(event) => {
          const nextWidth = event.nativeEvent.layout.width;
          setRailViewportWidth((currentWidth) =>
            Math.abs(currentWidth - nextWidth) > 1 ? nextWidth : currentWidth
          );
        }}
        onScroll={handleScroll}
        onContentSizeChange={autoPositionToAnchor}
        contentContainerStyle={{
          height: RAIL_CARD_HEIGHT + (hasAirtime ? RAIL_AIRTIME_HEIGHT : 0) + RAIL_CARD_TEXT_HEIGHT * extraFontScale,
          paddingBottom: 4,
        }}
      >
        <View pointerEvents="none" style={{ width: leftSpacerWidth }} />

        {renderedEntries.map((item, renderedIndex) => {
          const realIndex = virtualRange.start + renderedIndex;
          const marginRight =
            realIndex < virtualRange.end ? RAIL_CARD_GAP : 0;

          if (item.kind === "caught-up") {
            return (
              <View
                key="caught-up"
                className="justify-between overflow-hidden rounded-2xl bg-emerald-500/10 p-4"
                style={{ width: RAIL_CAUGHT_UP_CARD_WIDTH, flexShrink: 0, marginRight }}
              >
                <View className="flex-row items-center gap-2">
                  <View className="h-9 w-9 items-center justify-center rounded-full bg-emerald-500/20">
                    <Ionicons name="checkmark-done" size={18} color="#34d399" />
                  </View>
                  <Text className="text-xs font-black uppercase tracking-wide text-emerald-500">
                    Caught Up
                  </Text>
                </View>
                <View className="mt-2">
                  <Text className="text-base font-semibold leading-5 text-text-primary" numberOfLines={item.onRewatch ? 2 : 4}>
                    "{item.text}"
                  </Text>
                  <Text className="mt-2 text-xs text-text-secondary" numberOfLines={1}>- {item.credit}</Text>
                  <Text className="mt-2 text-xs font-semibold uppercase tracking-wide text-emerald-500">
                    {item.progressLabel}
                  </Text>
                </View>
                {item.onRewatch ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Rewatch from the start"
                    accessibilityHint="Shows the rewatch on Home. Marks nothing yet"
                    onPress={() => {
                      if (isDesktopWeb && isDragClickSuppressedRef.current) return;
                      item.onRewatch?.();
                    }}
                    className="mt-2 min-h-11 flex-row items-center justify-center gap-2 rounded-xl bg-[#a5b4fc]/15 px-3 active:opacity-70"
                  >
                    <Ionicons name="repeat" size={16} color="#a5b4fc" />
                    <Text className="shrink text-[13px] font-bold text-[#a5b4fc]" numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}>Rewatch from the start</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          }

          const { episode, watched, isUpdating, watchCount, availability, rewatch } = item;
          const times = watchCount && watchCount > 1 ? ` · ${watchCount}×` : "";
          const imageUrl = toHttpsImageUrl(episode.stillUrl ?? fallbackImageUrl ?? undefined);
          const canToggle = availability.isReleased || !!availability.canMarkEarly || watched;
          const statusText = isUpdating
            ? "Saving..."
            : rewatch
              ? rewatch === "pending" ? "Rewatch" : `Rewatched${times}`
            : watched
              ? watchCount && watchCount > 1
                ? `Watched ${watchCount}x`
                : "Watched"
              : availability.isReleased
                ? realIndex === 0
                  ? "Start"
                  : "Watch"
                : availability.canMarkEarly ? "Mark early" : availability.stateLabel;

          const name = episode.name || `Episode ${episode.episodeNumber}`;
          const position = `Season ${episode.seasonNumber}, episode ${episode.episodeNumber}`;
          const spokenStatus = rewatch
            ? `${rewatch === "pending" ? "To rewatch" : "Rewatched"}${times}`
            : watched
            ? `Watched${times}`
            : availability.isReleased ? "Unwatched" : "Upcoming";
          const watchDisabled = isUpdating || !canToggle;
          // Letting go after dragging the rail with a mouse is not a click on a card.
          const press = (act: (episode: NormalizedEpisode) => void) => () => {
            if (isDesktopWeb && isDragClickSuppressedRef.current) return;
            act(episode);
          };

          return (
            <View
              key={`${episode.seasonNumber}:${episode.episodeNumber}`}
              className="overflow-hidden rounded-2xl bg-bg-surface"
              style={{ width: RAIL_CARD_WIDTH, flexShrink: 0, marginRight }}
            >
              <Pressable
                onPress={press(onOpenEpisode)}
                accessibilityRole="button"
                accessibilityLabel={`${position}. ${name}. ${spokenStatus}. ${availability.dateLabel}`}
                accessibilityHint="Opens episode details"
                className="min-h-0 flex-1 active:bg-bg-elevated"
              >
                <View
                  className="relative overflow-hidden bg-bg-elevated"
                  style={{ height: 112 + 16 * extraFontScale }}
                >
                  {imageUrl ? (
                    <Image
                      source={{ uri: imageUrl }}
                      style={StyleSheet.absoluteFill}
                      resizeMode="cover"
                      {...(Platform.OS === "web"
                        ? { loading: "lazy", decoding: "async" }
                        : {})}
                    />
                  ) : null}
                  <View className="absolute inset-0 bg-black/45" />
                  <View className="flex-1 items-start justify-between p-3">
                    <View className="rounded-lg bg-black/70 px-2 py-1">
                      <Text className="text-xs font-black uppercase tracking-wide text-white">
                        S{String(episode.seasonNumber).padStart(2, "0")}E
                        {String(episode.episodeNumber).padStart(2, "0")}
                        {rewatch === "pending" ? times : ""}
                      </Text>
                    </View>
                    <Text className="text-xs font-semibold uppercase tracking-wide text-white/80">
                      {item.isNextRewatch ? "Next up" : rewatch === "pending" ? "To rewatch" : watched ? "Previous" : availability.isReleased ? "Next up" : "Upcoming"}
                    </Text>
                  </View>
                </View>
                <View className="flex-1 gap-1 px-3 py-2.5">
                  <Text className="text-sm font-semibold leading-5 text-text-primary" numberOfLines={2}>
                    {name}
                  </Text>
                  <Text className="text-xs text-text-muted" numberOfLines={episode.scheduledAt ? 2 : 1}>
                    {availability.dateLabel}
                  </Text>
                </View>
              </Pressable>
              <View className="mx-3 h-px bg-white/[0.08]" />
              <Pressable
                onPress={press(onToggleEpisode)}
                disabled={watchDisabled}
                accessibilityRole="button"
                accessibilityLabel={`${statusText}. ${position}`}
                accessibilityState={{ disabled: watchDisabled, busy: isUpdating }}
                accessibilityHint={rewatch === "pending" ? "Mark rewatched" : rewatch ? "Show undo and watch options" : watched ? "Show rewatch and unwatch options" :
                  availability.canMarkEarly ? "Confirm watching before airtime" : canToggle ? "Mark watched" : undefined}
                className="min-h-11 flex-row items-center justify-between gap-2 px-3 active:bg-bg-elevated"
              >
                <Text
                  className={`shrink text-[13px] font-bold ${
                    rewatch
                      ? "text-[#a5b4fc]"
                      : watched
                      ? "text-success"
                      : !canToggle
                        ? "text-text-muted"
                        : availability.isReleased
                          ? "text-red-400"
                          : "text-warning"
                  }`}
                  numberOfLines={1}
                >
                  {statusText}
                </Text>
                <WatchCheck checked={watched && rewatch !== "pending"} rewatch={!!rewatch} upcoming={!availability.isReleased} loading={isUpdating} size={24} />
              </Pressable>
            </View>
          );
        })}

        <View pointerEvents="none" style={{ width: rightSpacerWidth }} />
      </ScrollView>

      {isDesktopWeb ? (
        <Text className="px-4 pt-3 text-xs text-text-muted">
          Click and drag to scrub through episodes.
        </Text>
      ) : null}
    </View>
  );
}
