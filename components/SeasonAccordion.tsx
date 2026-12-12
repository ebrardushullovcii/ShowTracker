import { DisclosureChevron } from "@/components/DisclosureChevron";
import { selectionKeys } from "@/lib/selection-keys";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View, Text, ScrollView, Switch, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { NormalizedEpisode } from "@/lib/api/types";
import { BrandLoader } from "@/components/BrandLoader";
import { SwipeableEpisodeCard } from "@/components/SwipeableEpisodeCard";

interface EpisodeAvailability {
  isReleased: boolean;
  dateLabel: string;
  stateLabel: string;
  stateClassName: string;
}

interface SeasonAccordionProps {
  seasonNumber: number;
  name: string;
  showSummaries: boolean;
  onToggleSummaries: () => void;
  episodeCount?: number;
  episodes?: NormalizedEpisode[];
  isExpanded: boolean;
  isLoading: boolean;
  error?: string | null;
  watchedCount: number;
  releasedCount: number;
  isMarking: boolean;
  pendingEpisodeKeys: Record<string, boolean>;
  watchedEpisodeKeys: Set<string>;
  getEpisodeAvailability: (airDate?: string | null) => EpisodeAvailability;
  onToggle: () => void;
  onMarkSeason: () => void;
  onToggleEpisode: (episode: NormalizedEpisode) => void;
  onEpisodeSwipeAction?: (episode: NormalizedEpisode, action: "watch" | "unwatch" | "rewatch") => void;
  episodeWatchCounts?: Record<string, number>;
  initialEpisodeWindowIndex?: number | null;
}

const LARGE_SEASON_PAGE_SIZE = 100;
const LARGE_SEASON_OVERFLOW_BUFFER = 25;
const LARGE_SEASON_WINDOW_THRESHOLD = LARGE_SEASON_PAGE_SIZE + LARGE_SEASON_OVERFLOW_BUFFER;

function getEpisodePageCount(episodeCount: number) {
  return Math.max(1, Math.ceil(episodeCount / LARGE_SEASON_PAGE_SIZE));
}

function getClampedEpisodePageIndex(episodeCount: number, pageIndex: number) {
  const maxPageIndex = getEpisodePageCount(episodeCount) - 1;
  return Math.max(0, Math.min(pageIndex, maxPageIndex));
}

function getInitialEpisodePageIndex(episodeCount: number, initialIndex?: number | null) {
  if (episodeCount <= 0) {
    return 0;
  }

  if (episodeCount <= LARGE_SEASON_WINDOW_THRESHOLD) {
    return 0;
  }

  const safeInitialIndex =
    typeof initialIndex === "number" && Number.isFinite(initialIndex)
      ? Math.max(0, Math.min(initialIndex, episodeCount - 1))
      : 0;
  return getClampedEpisodePageIndex(episodeCount, Math.floor(safeInitialIndex / LARGE_SEASON_PAGE_SIZE));
}

function getEpisodePageRange(episodeCount: number, pageIndex: number) {
  if (episodeCount <= 0) {
    return { pageIndex: 0, start: 0, end: -1 };
  }

  const safePageIndex = getClampedEpisodePageIndex(episodeCount, pageIndex);
  const start = safePageIndex * LARGE_SEASON_PAGE_SIZE;

  return {
    pageIndex: safePageIndex,
    start,
    end: Math.min(episodeCount - 1, start + LARGE_SEASON_PAGE_SIZE - 1),
  };
}

function formatEpisodeRange(start: number, end: number) {
  return `${start + 1}-${end + 1}`;
}

interface EpisodePageIconButtonProps {
  accessibilityLabel: string;
  disabled: boolean;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
}

function EpisodePageIconButton({ accessibilityLabel, disabled, icon, onPress }: EpisodePageIconButtonProps) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      className="h-11 w-11 items-center justify-center rounded-full bg-bg-elevated"
      style={({ pressed }) => ({
        opacity: disabled ? 0.35 : pressed ? 0.78 : 1,
      })}
    >
      <Ionicons name={icon} size={15} color={disabled ? "#52525b" : "#d4d4d8"} />
    </Pressable>
  );
}

export function SeasonAccordion({
  seasonNumber,
  name,
  showSummaries,
  onToggleSummaries,
  episodeCount,
  episodes = [],
  isExpanded,
  isLoading,
  error,
  watchedCount,
  releasedCount,
  isMarking,
  pendingEpisodeKeys,
  watchedEpisodeKeys,
  getEpisodeAvailability,
  onToggle,
  onMarkSeason,
  onToggleEpisode,
  onEpisodeSwipeAction,
  episodeWatchCounts,
  initialEpisodeWindowIndex,
}: SeasonAccordionProps) {
  // Check if all episodes are watched
  // When episodes are loaded, compare against released count
  // When episodes aren't loaded yet, compare against total episode count
  const isFullyWatched =
    releasedCount > 0
      ? watchedCount >= releasedCount
      : episodeCount != null && episodeCount > 0 && watchedCount >= episodeCount;
  const hasUnreleased = episodes.length > 0 && releasedCount < episodes.length;
  const displayName = name || `Season ${seasonNumber}`;
  const openRow = useRef<(() => void) | null>(null);
  const [episodeWindowPage, setEpisodeWindowPage] = useState(() =>
    getInitialEpisodePageIndex(episodes.length, initialEpisodeWindowIndex)
  );
  const [isEpisodePagePickerOpen, setIsEpisodePagePickerOpen] = useState(false);
  const shouldWindowEpisodes = episodes.length > LARGE_SEASON_WINDOW_THRESHOLD;
  const episodePageCount = shouldWindowEpisodes ? getEpisodePageCount(episodes.length) : 1;
  const safeEpisodeWindowPage = shouldWindowEpisodes
    ? getClampedEpisodePageIndex(episodes.length, episodeWindowPage)
    : 0;
  const episodeWindowRange = useMemo(
    () => getEpisodePageRange(episodes.length, safeEpisodeWindowPage),
    [episodes.length, safeEpisodeWindowPage]
  );
  const episodePageOptions = useMemo(() => {
    if (!shouldWindowEpisodes) {
      return [];
    }

    return Array.from({ length: episodePageCount }, (_, pageIndex) =>
      getEpisodePageRange(episodes.length, pageIndex)
    );
  }, [episodePageCount, episodes.length, shouldWindowEpisodes]);
  const canGoToPreviousEpisodePage = safeEpisodeWindowPage > 0;
  const canGoToNextEpisodePage = safeEpisodeWindowPage < episodePageCount - 1;

  useEffect(() => {
    setEpisodeWindowPage(getInitialEpisodePageIndex(episodes.length, initialEpisodeWindowIndex));
    setIsEpisodePagePickerOpen(false);
  }, [episodes.length, initialEpisodeWindowIndex, isExpanded, seasonNumber]);

  const visibleEpisodes = useMemo(() => {
    if (!shouldWindowEpisodes) {
      return episodes;
    }

    return episodes.slice(episodeWindowRange.start, episodeWindowRange.end + 1);
  }, [episodeWindowRange.end, episodeWindowRange.start, episodes, shouldWindowEpisodes]);

  const selectEpisodePage = (pageIndex: number) => {
    setEpisodeWindowPage(getClampedEpisodePageIndex(episodes.length, pageIndex));
    setIsEpisodePagePickerOpen(false);
  };

  const shiftEpisodeWindow = (direction: "previous" | "next") => {
    setEpisodeWindowPage((currentPage) => {
      const delta = direction === "previous" ? -1 : 1;
      return getClampedEpisodePageIndex(episodes.length, currentPage + delta);
    });
    setIsEpisodePagePickerOpen(false);
  };

  // Button is enabled if episodes haven't been loaded yet, or if there are released episodes
  const canMarkSeason = episodes.length === 0 || releasedCount > 0;

  const markDisabled = isMarking || isLoading || !canMarkSeason;
  return (
    <View className="overflow-hidden rounded-[20px] bg-bg-surface">
      <View className="flex-row items-stretch">
        <Pressable
          onPress={onToggle}
          accessibilityRole="button"
          accessibilityLabel={`${isExpanded ? "Collapse" : "Expand"} ${displayName}, ${watchedCount} watched`}
          aria-expanded={isExpanded}
          accessibilityState={{ expanded: isExpanded }}
          className="min-h-[68px] flex-1 flex-row items-center gap-3 py-3 pl-4 pr-2 active:bg-bg-elevated"
        >
          <View className="flex-1 gap-1">
            <Text className="text-base font-title text-text-primary">{displayName}</Text>
            <Text className="text-[13px] text-text-secondary">
              {episodeCount ? `${episodeCount} episodes` : "Episode count unavailable"}
              {watchedCount > 0 && ` · ${watchedCount} watched`}
              {hasUnreleased && ` · ${episodes.length - releasedCount} upcoming`}
            </Text>
          </View>
          <DisclosureChevron expanded={isExpanded} />
        </Pressable>
        <Pressable
          onPress={onMarkSeason}
          disabled={markDisabled}
          accessibilityRole="button"
          accessibilityLabel={`Mark ${displayName} ${isFullyWatched ? "unwatched" : "watched"}`}
          accessibilityState={{ disabled: markDisabled, busy: isMarking }}
          className="w-[56px] items-center justify-center active:bg-bg-elevated disabled:opacity-60"
        >
          {isMarking ? (
            <BrandLoader micro />
          ) : (
            <Ionicons
              name={isFullyWatched ? "checkmark-circle" : "ellipse-outline"}
              color={isFullyWatched ? "#34d399" : "#a1a1aa"}
              size={28}
            />
          )}
        </Pressable>
      </View>
      {isExpanded && (
        <View className="border-t border-border-default">
          {isLoading ? (
            <View className="flex-row items-center justify-center gap-3 py-8">
              <BrandLoader compact />
              <Text className="text-sm text-text-secondary">Loading episodes...</Text>
            </View>
          ) : error ? (
            <View className="rounded-xl bg-primary/10 p-4">
              <Text className="text-sm text-primary">{error}</Text>
            </View>
          ) : episodes.length === 0 ? (
            <View className="items-center py-8">
              <Text className="text-sm text-text-secondary">Episode list not available yet.</Text>
            </View>
          ) : (
            <View>
              {shouldWindowEpisodes ? (
                <View className="gap-2 p-3">
                  <View className="flex-row flex-wrap items-center justify-between gap-3">
                    <View className="gap-0.5">
                      <Text className="text-xs font-semibold text-text-secondary">
                        Episodes {formatEpisodeRange(episodeWindowRange.start, episodeWindowRange.end)} of{" "}
                        {episodes.length}
                      </Text>
                      <Text className="text-[11px] text-text-muted">
                        Page {safeEpisodeWindowPage + 1} of {episodePageCount}
                      </Text>
                    </View>

                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <EpisodePageIconButton
                        disabled={!canGoToPreviousEpisodePage}
                        icon="play-skip-back"
                        accessibilityLabel="Go to first episode page"
                        onPress={() => selectEpisodePage(0)}
                      />
                      <EpisodePageIconButton
                        disabled={!canGoToPreviousEpisodePage}
                        icon="chevron-back"
                        accessibilityLabel="Go to previous episode page"
                        onPress={() => shiftEpisodeWindow("previous")}
                      />

                      <Pressable
                        onPress={() => setIsEpisodePagePickerOpen((open) => !open)}
                        accessibilityRole="button"
                        accessibilityLabel="Select episode page"
                        accessibilityState={{ expanded: isEpisodePagePickerOpen }}
                        className="min-h-11 min-w-[90px] flex-row items-center justify-between gap-2 rounded-lg border border-border-default bg-bg-surface px-3 py-2"
                        style={({ pressed }) => ({
                          opacity: pressed ? 0.82 : 1,
                        })}
                      >
                        <Text
                          numberOfLines={1}
                          className="flex-1 text-[11px] font-bold uppercase text-text-secondary"
                        >
                          {formatEpisodeRange(episodeWindowRange.start, episodeWindowRange.end)}
                        </Text>
                        <Ionicons
                          name={isEpisodePagePickerOpen ? "chevron-up" : "chevron-down"}
                          size={14}
                          color="#a1a1aa"
                        />
                      </Pressable>

                      <EpisodePageIconButton
                        disabled={!canGoToNextEpisodePage}
                        icon="chevron-forward"
                        accessibilityLabel="Go to next episode page"
                        onPress={() => shiftEpisodeWindow("next")}
                      />
                      <EpisodePageIconButton
                        disabled={!canGoToNextEpisodePage}
                        icon="play-skip-forward"
                        accessibilityLabel="Go to last episode page"
                        onPress={() => selectEpisodePage(episodePageCount - 1)}
                      />
                    </View>
                  </View>

                  {isEpisodePagePickerOpen ? (
                    <View className="overflow-hidden rounded-lg border border-border-default bg-bg-surface">
                      <ScrollView
                        nestedScrollEnabled
                        keyboardShouldPersistTaps="handled"
                        style={{ maxHeight: 260 }}
                      >
                        <View className="gap-1 p-1">
                          {episodePageOptions.map((option) => {
                            const isSelected = option.pageIndex === safeEpisodeWindowPage;
                            const pageEpisodeCount = option.end - option.start + 1;

                            return (
                              <Pressable
                                key={option.pageIndex}
                                onPress={() => selectEpisodePage(option.pageIndex)}
                                accessibilityRole="button"
                                accessibilityLabel={`Show episodes ${formatEpisodeRange(
                                  option.start,
                                  option.end
                                )}`}
                                className={`flex-row items-center gap-3 rounded-md px-3 py-2.5 ${
                                  isSelected ? "bg-primary/15" : "bg-transparent"
                                }`}
                                style={({ pressed }) => ({
                                  opacity: pressed ? 0.82 : 1,
                                })}
                              >
                                <View className="flex-1">
                                  <Text
                                    className={`text-sm font-semibold ${
                                      isSelected ? "text-primary" : "text-text-primary"
                                    }`}
                                  >
                                    Episodes {formatEpisodeRange(option.start, option.end)}
                                  </Text>
                                  <Text className="text-[11px] text-text-muted">
                                    {pageEpisodeCount} episode
                                    {pageEpisodeCount === 1 ? "" : "s"}
                                  </Text>
                                </View>
                                {isSelected ? <Ionicons name="checkmark" size={16} color="#ef4444" /> : null}
                              </Pressable>
                            );
                          })}
                        </View>
                      </ScrollView>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {visibleEpisodes.some((episode) => episode.overview) ? (
                <Pressable
                  className="min-h-[52px] flex-row items-center justify-between gap-3 px-4 py-2 active:bg-bg-elevated"
                  accessibilityRole="switch"
                  {...selectionKeys}
                  aria-checked={showSummaries}
                  accessibilityState={{ checked: showSummaries }}
                  accessibilityLabel="Episode summaries"
                  onPress={onToggleSummaries}
                >
                  <Text className="flex-1 text-[15px] font-medium text-zinc-200">Episode summaries</Text>
                  <View
                    pointerEvents="none"
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    aria-hidden
                  >
                    <Switch
                      value={showSummaries}
                      {...(Platform.OS === "web" ? { disabled: true, activeThumbColor: "#fff" } : {})}
                      focusable={false}
                      trackColor={{ false: "#414148", true: "#dc3645" }}
                      thumbColor="#fff"
                      ios_backgroundColor="#414148"
                    />
                  </View>
                </Pressable>
              ) : null}
              {visibleEpisodes.map((episode) => {
                const key = `${episode.seasonNumber}:${episode.episodeNumber}`;
                const watched = watchedEpisodeKeys.has(key);
                const isUpdating = pendingEpisodeKeys[key] || false;
                const availability = getEpisodeAvailability(episode.airDate);
                const watchCount = episodeWatchCounts?.[key];

                return (
                  <SwipeableEpisodeCard
                    key={episode.id}
                    openRow={openRow}
                    episodeNumber={episode.episodeNumber}
                    seasonNumber={episode.seasonNumber}
                    name={episode.name}
                    overview={showSummaries ? episode.overview : undefined}
                    stillUrl={episode.stillUrl}
                    runtime={episode.runtime}
                    watched={watched}
                    isUpdating={isUpdating}
                    availability={availability}
                    onToggle={() => onToggleEpisode(episode)}
                    onSwipeAction={(action) => onEpisodeSwipeAction?.(episode, action)}
                    watchCount={watchCount}
                  />
                );
              })}
            </View>
          )}
        </View>
      )}
    </View>
  );
}
