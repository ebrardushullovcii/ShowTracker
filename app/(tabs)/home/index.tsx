import { TrackedPosterCard, TrackedPosterSkeleton } from "@/components/TrackedPosterCard";
import { CountBadge } from "@/components/CountBadge";
import { SelectionFill } from "@/components/SelectionFill";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import { selectionFeedback } from "@/lib/feedback";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SheetHeader } from "@/components/SheetHeader";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { Link } from "expo-router";
import { useAction, useQuery } from "convex/react";
import { FlashList, type ListRenderItem } from "@shopify/flash-list";
import { api } from "@/convex/_generated/api";
import { SegmentedControl } from "@/components/SegmentedControl";
import { getPosterGridCellStyle, getPosterGridColumnCount, getTrackedCardHeight, PAGE_SCROLL_CONTENT_STYLE, POSTER_GRID_GAP } from "@/constants/layout";
import { ScreenWrapper, PageHeading, PageScrollView, pageGridWidth, pageListProps } from "@/components/ScreenWrapper";
import { WatchlistWidgetSnapshot } from "@/components/WatchlistWidgetSnapshot";
import { BrandLoader } from "@/components/BrandLoader";
import { useHorizontalSectionSwipe } from "@/hooks/use-horizontal-section-swipe";
import {
  useStableDisplayPair,
  useStableDisplayValue,
} from "@/hooks/use-stable-display-value";
import type { MediaType } from "@/lib/api/types";
import { pickCaughtUpSaying } from "@/lib/caught-up-sayings";
import { toHttpsImageUrl } from "@/lib/image-url";
import { parseShowRouteId } from "@/lib/show-route";
import {
  getWatchlistScheduleAttentionCount,
  hasWatchlistActionableEpisode,
  shouldShowActiveWatchlistItem,
  shouldShowWatchingWithOthersItem,
  type WatchlistAirtimeMode,
  type WatchlistScheduleCounts,
} from "@/lib/tracking/home-watchlist-visibility";
import {
  getSectionQueryLimit,
  getSectionPagination,
  isNearScrollEnd,
} from "@/lib/tracking/home-section-pagination";
import { getScheduleDayDistance } from "@/lib/tracking/schedule-day-distance";
import { rewatchPassLabel } from "@/lib/tracking/home-rewatch";

type HomeTab = "watchlist" | "upcoming";
type HomeMediaFilter = "all" | "tv" | "anime";
type HomePausedSectionMode = "auto_paused_only" | "all_paused";

type WatchlistItem = {
  id: string;
  title: string;
  mediaType: MediaType;
  posterUrl: string | null;
  tmdbId: number | null;
  anilistId: number | null;
  malId: number | null;
  tvmazeId?: number | null;
  imdbId?: string | null;
  status: "watching" | "paused" | "dropped" | "completed" | "plan_to_watch";
  isAutoTracked: boolean;
  trackingState: "not_started" | "in_progress" | "upcoming" | "tba";
  remainingEpisodes: number | null;
  watchedEpisodes: number;
  totalEpisodes: number | null;
  autoPausedAt?: number | null;
  lastWatchedAt?: number | null;
  newEpisodeSignalAt?: number | null;
  watchingWithOthers?: boolean;
  watchingWithNames?: string[];
};

type RewatchingItem = {
  id: string;
  title: string;
  mediaType: MediaType;
  posterUrl: string | null;
  completedCount: number;
  totalCount: number;
  nextEpisode: { season: number; episode: number } | null;
  passNumber: number | null;
};

type WatchlistFutureUpcomingCount = WatchlistScheduleCounts & {
  routeId: string;
  nextAirtimeAt?: number;
};

type UpcomingEpisode = {
  routeId: string | null;
  showTitle: string;
  mediaType: "tv" | "anime";
  posterUrl?: string;
  daysUntil: number;
  episode: {
    seasonNumber: number;
    episodeNumber: number;
    name?: string;
    airDate?: string;
  };
};

type UpcomingGroup = {
  date: string;
  episodes: UpcomingEpisode[];
};

const DAY_IN_MS = 1000 * 60 * 60 * 24;
const WATCHLIST_FUTURE_LOOKAHEAD_DAYS = 90;
const WATCHLIST_SCHEDULE_SIGNAL_LOOKBACK_DAYS = 7;
const HOME_SCHEDULE_SIGNAL_SYNC_INTERVAL_MS = 1000 * 60 * 30;
const homeModeOptions = [
  { value: "watchlist" as const, label: "Watchlist" },
  { value: "upcoming" as const, label: "Schedule" },
];
const homeMediaFilterOptions = [
  { value: "all" as const, label: "All" },
  { value: "tv" as const, label: "TV Shows" },
  { value: "anime" as const, label: "Anime" },
];

function parseLocalDate(dateString: string) {
  const match = dateString.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const parsed = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3])
  );

  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getUtcDayIndex(date: Date) {
  return (
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_IN_MS
  );
}

function formatDateForApi(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getUpcomingDistanceLabel(daysUntil: number) {
  if (daysUntil === 0) return "Today";
  if (daysUntil === 1) return "Tomorrow";
  if (daysUntil === -1) return "Yesterday";
  if (daysUntil > 1) return `In ${daysUntil}d`;
  return `${Math.abs(daysUntil)}d ago`;
}

function parseEpisodeAirtime(airDate?: string | null) {
  const trimmed = airDate?.trim();
  if (
    !trimmed ||
    /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ||
    !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)
  ) {
    return null;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatEpisodeAirtime(airDate?: string | null) {
  const parsed = parseEpisodeAirtime(airDate);
  if (!parsed) {
    return null;
  }

  return parsed.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatPausedSinceLabel(timestamp?: number | null) {
  if (typeof timestamp !== "number") {
    return "Auto-paused";
  }

  const pausedAt = new Date(timestamp);
  const now = Date.now();
  const diffDays = Math.max(0, Math.floor((now - pausedAt.getTime()) / DAY_IN_MS));

  if (diffDays < 7) {
    return diffDays <= 1 ? "Paused recently" : `Paused ${diffDays}d ago`;
  }

  if (diffDays < 30) {
    return `Paused ${Math.floor(diffDays / 7)}w ago`;
  }

  return `Paused ${Math.floor(diffDays / 30)}mo ago`;
}


function chunkItems<T>(items: T[], chunkSize: number) {
  if (chunkSize <= 0) {
    return [items];
  }

  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += chunkSize) {
    rows.push(items.slice(index, index + chunkSize));
  }
  return rows;
}

function addDaysToDateString(dateString: string, days: number): string {
  const date = parseLocalDate(dateString);
  if (!date) return dateString;

  date.setDate(date.getDate() + days);
  return formatDateForApi(date);
}

function addDaysToDate(date: Date, days: number) {
  const nextDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  nextDate.setDate(nextDate.getDate() + days);
  return nextDate;
}

function addMonthsToDate(date: Date, months: number) {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

function startOfMonthDate(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function endOfMonthDate(date: Date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

function startOfWeekDate(date: Date) {
  const mondayFirstDayOffset = (date.getDay() + 6) % 7;
  return addDaysToDate(date, -mondayFirstDayOffset);
}

function endOfWeekDate(date: Date) {
  return addDaysToDate(startOfWeekDate(date), 6);
}

function isSameCalendarMonth(left: Date, right: Date) {
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth();
}

function getMonthTitle(date: Date) {
  return date.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
}

function getMonthShortLabel(monthIndex: number) {
  return new Date(2026, monthIndex, 1).toLocaleDateString("en-US", {
    month: "short",
  });
}

function getWeekRangeLabel(weekStart: Date) {
  const weekEnd = addDaysToDate(weekStart, 6);
  const startMonth = weekStart.toLocaleDateString("en-US", { month: "short" });
  const endMonth = weekEnd.toLocaleDateString("en-US", { month: "short" });
  const startDay = weekStart.getDate();
  const endDay = weekEnd.getDate();

  if (startMonth === endMonth) {
    return `${startMonth} ${startDay}-${endDay}`;
  }

  return `${startMonth} ${startDay} - ${endMonth} ${endDay}`;
}

function getShortWeekdayLabel(date: Date) {
  return date.toLocaleDateString("en-US", {
    weekday: "short",
  });
}

function getInclusiveDayCount(startDate: string, endDate: string): number {
  const start = parseLocalDate(startDate);
  const end = parseLocalDate(endDate);
  if (!start || !end) return 1;

  const inclusiveDays = getUtcDayIndex(end) - getUtcDayIndex(start) + 1;
  return Math.max(1, inclusiveDays);
}

function getWatchlistRouteId(item: WatchlistItem) {
  if (parseShowRouteId(item.id)) {
    return item.id;
  }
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

function getEpisodeCodeLabel(episode: UpcomingEpisode["episode"]) {
  return `S${String(episode.seasonNumber).padStart(2, "0")}E${String(
    episode.episodeNumber
  ).padStart(2, "0")}`;
}

function getWatchlistWidgetShow(item: WatchlistItem) {
  const routeId = getWatchlistRouteId(item);
  return routeId ? { ...item, routeId } : null;
}

// Pagination and schedule signals settle in separate renders. Reuse the
// existing image, menu and animation when a card's inputs haven't changed.
const WatchlistCard = memo(function WatchlistCard({
  item,
  minHeight,
  scheduleAttentionCount = 0,
  pausedSince,
}: {
  item: WatchlistItem;
  minHeight: number;
  scheduleAttentionCount?: number;
  pausedSince?: string;
}) {
  const routeId = getWatchlistRouteId(item);
  const safeWatchedEpisodes =
    item.totalEpisodes !== null
      ? Math.min(item.watchedEpisodes, item.totalEpisodes)
      : item.watchedEpisodes;
  const hasRemainingEpisodes =
    typeof item.remainingEpisodes === "number" && item.remainingEpisodes > 0;
  const scheduledAttentionEpisodes = Math.max(
    0,
    Math.floor(scheduleAttentionCount)
  );
  const remainingLabel = hasRemainingEpisodes
    ? `${item.remainingEpisodes} left`
    : scheduledAttentionEpisodes > 0
      ? `${scheduledAttentionEpisodes} left`
      : item.status === "paused"
      ? "Paused"
      : item.status === "plan_to_watch"
        ? item.trackingState === "tba"
          ? "TBA"
          : item.trackingState === "upcoming"
            ? "Upcoming"
            : "Queued"
        : item.remainingEpisodes === null
          ? item.trackingState === "tba"
            ? "TBA"
            : "Upcoming"
          : "Caught up";
  const progressLabel =
    item.totalEpisodes === null
      ? safeWatchedEpisodes > 0
        ? `${safeWatchedEpisodes} watched`
        : "Not started"
      : `${safeWatchedEpisodes}/${item.totalEpisodes} episodes`;
  const statusLabel = item.status
    .replace(/_/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
  const isAutoPaused = item.status === "paused" && typeof item.autoPausedAt === "number";
  const metadataLabel = isAutoPaused
    ? pausedSince ?? formatPausedSinceLabel(item.autoPausedAt)
    : item.watchingWithOthers
      ? "Watching with others"
      : statusLabel;

  const progress = item.totalEpisodes ? safeWatchedEpisodes / item.totalEpisodes : 0;
  const companions = item.watchingWithOthers ? item.watchingWithNames?.join(", ") : undefined;
  const detail = [
    (isAutoPaused || item.status === "dropped" || item.status === "completed") && metadataLabel,
    companions,
    item.isAutoTracked && "Auto",
  ].filter(Boolean).join(" · ");
  return (
    <TrackedPosterCard
      minHeight={minHeight}
      title={item.title}
      routeId={routeId}
      posterUrl={item.posterUrl}
      caption={item.totalEpisodes === null ? progressLabel : `${safeWatchedEpisodes} / ${item.totalEpisodes}`}
      progress={progress}
      remainingLabel={remainingLabel}
      accessibilityLabel={[item.title, remainingLabel, progressLabel, metadataLabel, companions].filter(Boolean).join(", ")}
    >
      {detail ? (
        <View className="mt-1.5 flex-row items-center gap-1">
          {companions ? <Ionicons name="people" size={14} color="#a1a1aa" /> : null}
          <Text className="flex-1 text-[13px] text-zinc-400" numberOfLines={2}>
            {detail}
          </Text>
        </View>
      ) : null}
    </TrackedPosterCard>
  );
});

const RewatchingCard = memo(function RewatchingCard({ item, minHeight }: { item: RewatchingItem; minHeight: number }) {
  const { completedCount, totalCount, nextEpisode } = item;
  const left = `${Math.max(totalCount - completedCount, 0)} left`;
  const next = nextEpisode && getEpisodeCodeLabel({ seasonNumber: nextEpisode.season, episodeNumber: nextEpisode.episode });
  const pass = rewatchPassLabel(item.passNumber);
  return (
    <TrackedPosterCard
      minHeight={minHeight}
      title={item.title}
      routeId={item.id}
      posterUrl={item.posterUrl}
      caption={`${completedCount} / ${totalCount}`}
      progress={totalCount ? completedCount / totalCount : 0}
      tone="rewatch"
      remainingLabel={left}
      accessibilityLabel={[
        item.title, pass, `${completedCount} of ${totalCount} episodes rewatched`, left,
        nextEpisode && `next is season ${nextEpisode.season}, episode ${nextEpisode.episode}`,
      ].filter(Boolean).join(", ")}
    >
      <View className="mt-1.5 flex-row items-center gap-1">
        <Ionicons name="repeat" size={14} color={groupStyles.rewatching.accent} />
        <Text className="flex-1 text-[13px] text-zinc-400" numberOfLines={2}>
          {[next, pass].filter(Boolean).join(" · ")}
        </Text>
      </View>
    </TrackedPosterCard>
  );
});

const groupStyles = {
  rewatching: { icon: "repeat", accent: "#a5b4fc", top: "#262a50", surface: "#16182c" },
  shared: { icon: "people", accent: "#cfbaff", top: "#34284c", surface: "#1d182a" },
  paused: { icon: "pause-circle", accent: "#ffd293", top: "#3c2b1d", surface: "#251d18" },
  queued: { icon: "bookmark", accent: "#9edaff", top: "#183649", surface: "#111e29" },
} as const;

function WatchlistGroup({
  kind,
  title,
  count,
  hasMore,
  loading,
  rows,
  width,
  columns,
  onShowMore,
}: {
  kind: keyof typeof groupStyles;
  title: string;
  count: string;
  hasMore: boolean;
  loading?: boolean;
  rows: (WatchlistItem | RewatchingItem)[][];
  width: number;
  columns: number;
  onShowMore?: () => void;
}) {
  const { icon, accent, top, surface } = groupStyles[kind];
  const inset = width < 340 ? 9 : width < 640 ? 12 : 16;
  const minHeight = getTrackedCardHeight(width - inset * 2, columns);
  return (
    <View
      className="mt-6 overflow-hidden"
      style={{ backgroundColor: surface, padding: inset, borderRadius: 20 + inset, borderCurve: "continuous" }}
    >
      {/* Keep the tint concentrated at the heading even when the backlog grows. */}
      <LinearGradient
        pointerEvents="none"
        colors={[top, surface]}
        style={{ position: "absolute", left: 0, right: 0, top: 0, height: 200 }}
      />
      <View className="mb-3 mt-1 flex-row items-center gap-2 px-1">
        <Ionicons name={icon} size={20} color={accent} />
        <Text
          accessibilityRole="header"
          className="shrink font-display tracking-tight text-white"
          style={{ fontSize: width < 340 ? 18 : 20 }}
        >
          {title}
        </Text>
        <CountBadge count={count} accent={accent} />
      </View>
      <View className="gap-3">
        {rows.map((row, rowIndex) => (
          <View key={rowIndex} className="flex-row gap-3">
            {row.map((item) => (
              <View key={`${item.mediaType}-${item.id}`} style={{ flex: 1 }}>
                {"completedCount" in item ? <RewatchingCard item={item} minHeight={minHeight} /> : <WatchlistCard
                  item={item}
                  minHeight={minHeight}
                  pausedSince={typeof item.autoPausedAt === "number" ? formatPausedSinceLabel(item.autoPausedAt) : undefined}
                />}
              </View>
            ))}
            {Array.from({ length: columns - row.length }, (_, index) => (
              <View key={index} style={{ flex: 1 }} />
            ))}
          </View>
        ))}
      </View>
      {hasMore && onShowMore ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={kind === "rewatching" ? "Show more shows being rewatched" : kind === "shared" ? "Show more shows watched together" : "Show more paused shows"}
          className="mt-3 min-h-11 flex-row items-center justify-center gap-1 rounded-2xl active:opacity-70"
          style={{ backgroundColor: `${accent}14` }}
          onPress={onShowMore}
        >
          <Text className="text-[15px] font-title" style={{ color: accent }}>Show more</Text>
          <Ionicons name="chevron-down" size={16} color={accent} />
        </Pressable>
      ) : loading ? (
        <View className="items-center pt-4">
          <BrandLoader compact />
        </View>
      ) : null}
    </View>
  );
}

function UpcomingEpisodeListItem({
  episode,
  isWeb,
  daysUntil,
}: {
  episode: UpcomingEpisode;
  isWeb: boolean;
  daysUntil: number;
}) {
  const distanceLabel = getUpcomingDistanceLabel(daysUntil);
  const airtimeLabel = formatEpisodeAirtime(episode.episode.airDate);
  const episodeTitle =
    episode.episode.name && episode.episode.name !== episode.showTitle
      ? episode.episode.name
      : `Episode ${episode.episode.episodeNumber}`;
  const content = (
    <View className="min-h-[96px] flex-row items-center gap-3 px-4 py-3.5">
      {episode.posterUrl ? (
        <Image
          source={{ uri: toHttpsImageUrl(episode.posterUrl) }}
          className="h-[76px] w-[52px] rounded-[10px] bg-bg-elevated"
          resizeMode="cover"
        />
      ) : null}
      <View className="flex-1 gap-1">
        <Text className="text-base font-title text-white" numberOfLines={2}>
          {episode.showTitle}
        </Text>
        <Text className="text-[14px] text-zinc-300" numberOfLines={2}>
          {episodeTitle}
        </Text>
        <Text className="text-[13px] text-zinc-400">
          {getEpisodeCodeLabel(episode.episode)} · {episode.mediaType === "anime" ? "Anime" : "TV"}
          {airtimeLabel ? " · " + airtimeLabel : ""}
          {isWeb ? " · " + distanceLabel : ""}
        </Text>
      </View>
      {episode.routeId ? <Ionicons name="chevron-forward" size={18} color="#a1a1aa" /> : null}
    </View>
  );

  if (!episode.routeId) {
    return content;
  }

  return (
    <Link href={{ pathname: "/show/[id]", params: { id: episode.routeId } }} asChild>
      <Pressable
        accessibilityRole="link"
        style={({ pressed }) => (pressed ? { opacity: 0.9, transform: [{ scale: 0.99 }] } : undefined)}
      >
        {content}
      </Pressable>
    </Link>
  );
}

function UpcomingAgendaPanel({
  dateKey,
  episodes,
  todayKey,
  isWeb,
  isLoading,
}: {
  dateKey: string;
  episodes: UpcomingEpisode[];
  todayKey: string;
  isWeb: boolean;
  isLoading?: boolean;
}) {
  const date = parseLocalDate(dateKey) ?? new Date();
  const isToday = dateKey === todayKey;
  const showLoading = useDelayedLoading(Boolean(isLoading));
  // Server daysUntil counts from the UTC day; count from the viewer's local day instead.
  const localDaysUntil = getScheduleDayDistance(todayKey, dateKey);

  const agenda = (
    <View className="overflow-hidden rounded-[20px] bg-bg-surface">
      {isLoading ? (
        <View className="min-h-24 items-center justify-center">
          {showLoading ? <BrandLoader compact /> : null}
        </View>
      ) : episodes.length === 0 ? (
        <View className="items-center justify-center gap-1 px-6 py-10">
          <Text className="text-base font-title text-white">Nothing scheduled</Text>
          <Text className="text-center text-sm text-zinc-400">Choose another day to see what’s coming up.</Text>
        </View>
      ) : (
        episodes.map((episode, index) => (
          <View
            key={`${dateKey}:${episode.routeId ?? episode.showTitle}:${episode.episode.seasonNumber}:${episode.episode.episodeNumber}:${index}`}
            className={index ? "border-t border-white/10" : ""}
          >
            <UpcomingEpisodeListItem
              episode={episode}
              isWeb={isWeb}
              daysUntil={localDaysUntil ?? episode.daysUntil}
            />
          </View>
        ))
      )}
    </View>
  );
  return (
    <View className={isWeb ? "min-h-0 flex-1" : ""}>
      <View className="mb-3 flex-row flex-wrap items-baseline justify-between gap-2">
        <Text accessibilityRole="header" className="text-xl font-display tracking-tight text-white">
          {isToday ? "Today" : date.toLocaleDateString("en-US", { weekday: "long" })}
        </Text>
        <Text className="text-sm text-zinc-400">
          {date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
        </Text>
      </View>
      {isWeb ? <ScrollView className="min-h-0 flex-1" showsVerticalScrollIndicator={false}>{agenda}</ScrollView> : agenda}
    </View>
  );
}

function MonthPickerModal({
  visible,
  pickerYear,
  selectedMonthDate,
  currentMonthDate,
  onClose,
  onChangeYear,
  onSelectMonth,
  onGoToCurrentMonth,
}: {
  visible: boolean;
  pickerYear: number;
  selectedMonthDate: Date;
  currentMonthDate: Date;
  onClose: () => void;
  onChangeYear: (delta: number) => void;
  onSelectMonth: (monthIndex: number) => void;
  onGoToCurrentMonth: () => void;
}) {
  const monthRows = useMemo(
    () =>
      chunkItems(
        Array.from({ length: 12 }, (_, monthIndex) => monthIndex),
        3
      ),
    []
  );

  return (
    <Sheet visible={visible} onClose={onClose} label="Month picker">
      <LinearGradient
        colors={["rgba(255,106,86,0.16)", "rgba(120,36,49,0.08)", "rgba(18,13,16,0.96)"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
      />

      <SheetHeader title="Jump to a month" onClose={onClose} closeLabel="Close month picker" />

      <SheetScrollView className="shrink" contentContainerClassName="p-dialog-gutter">
        <View className="mb-5 flex-row items-center justify-between gap-3">
          <Pressable
            onPress={() => onChangeYear(-1)}
            accessibilityRole="button"
            className="rounded-full border border-white/10 bg-white/5 px-3 py-2"
          >
            <Text className="text-[11px] font-black uppercase tracking-[1.2px] text-zinc-200">Prev Year</Text>
          </Pressable>

          <View className="items-center">
            <Text className="text-[10px] font-black uppercase tracking-[1.6px] text-zinc-500">Browse Year</Text>
            <Text className="mt-1 text-3xl font-display text-white">{pickerYear}</Text>
          </View>

          <Pressable
            onPress={() => onChangeYear(1)}
            accessibilityRole="button"
            className="rounded-full border border-white/10 bg-white/5 px-3 py-2"
          >
            <Text className="text-[11px] font-black uppercase tracking-[1.2px] text-zinc-200">Next Year</Text>
          </Pressable>
        </View>

        <View className="gap-3">
          {monthRows.map((row, rowIndex) => (
            <View key={`month-row-${rowIndex}`} className="flex-row gap-3">
              {row.map((monthIndex) => {
                const isSelected =
                  selectedMonthDate.getFullYear() === pickerYear && selectedMonthDate.getMonth() === monthIndex;
                const isCurrent =
                  currentMonthDate.getFullYear() === pickerYear && currentMonthDate.getMonth() === monthIndex;

                return (
                  <Pressable
                    key={`month-option-${monthIndex}`}
                    onPress={() => onSelectMonth(monthIndex)}
                    accessibilityRole="button"
                    className={`min-h-[86px] flex-1 rounded-[24px] border px-3 py-3 ${
                      isSelected
                        ? "border-[#ff745f] bg-[#2a151a]"
                        : isCurrent
                          ? "border-[#87505a] bg-[#1d1318]"
                          : "border-[#34252c] bg-[#161014]"
                    }`}
                    style={({ pressed }) => ({
                      transform: [{ scale: pressed ? 0.985 : 1 }],
                    })}
                  >
                    <Text
                      className={`text-[10px] font-black uppercase tracking-[1.5px] ${
                        isSelected ? "text-[#ffb0a4]" : "text-zinc-500"
                      }`}
                    >
                      {String(monthIndex + 1).padStart(2, "0")}
                    </Text>
                    <Text className="mt-2 text-lg font-title text-white">{getMonthShortLabel(monthIndex)}</Text>
                    <Text
                      className={`mt-2 text-[11px] font-bold ${
                        isSelected ? "text-[#ffcabf]" : isCurrent ? "text-zinc-200" : "text-zinc-500"
                      }`}
                    >
                      {isSelected ? "Selected month" : isCurrent ? "Current month" : "Open month"}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>

        <View className="mt-5 flex-row items-center justify-between gap-3 rounded-[24px] border border-[#2d1c22] bg-[#171114] px-4 py-3">
          <View className="flex-1">
            <Text className="text-[10px] font-black uppercase tracking-[1.4px] text-zinc-500">Quick Reset</Text>
            <Text className="mt-1 text-sm text-zinc-300">{getMonthTitle(currentMonthDate)}</Text>
          </View>

          <Pressable
            onPress={onGoToCurrentMonth}
            accessibilityRole="button"
            className="rounded-full border border-[#ff6a56]/45 bg-[#35181d] px-4 py-2.5"
          >
            <Text className="text-[11px] font-black uppercase tracking-[1.2px] text-[#ffb0a4]">Current</Text>
          </Pressable>
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

function WebCalendarCell({
  date,
  monthDate,
  todayKey,
  selectedDateKey,
  episodes,
  onSelectDate,
  showArtwork,
}: {
  date: Date;
  monthDate: Date;
  todayKey: string;
  selectedDateKey: string;
  episodes: UpcomingEpisode[];
  onSelectDate: (dateKey: string) => void;
  showArtwork: boolean;
}) {
  const dateKey = formatDateForApi(date);
  const isSelected = dateKey === selectedDateKey;
  const isToday = dateKey === todayKey;
  const preview = episodes.slice(0, 2);
  const label = date.toLocaleDateString("en-US", { dateStyle: "full" });

  return (
    <Pressable
      onPress={() => onSelectDate(dateKey)}
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected }}
      accessibilityLabel={`${label}, ${episodes.length} ${episodes.length === 1 ? "episode" : "episodes"}`}
      className={`min-h-[104px] flex-1 rounded-[16px] p-2 active:opacity-75 ${
        isSelected ? "bg-primary/15" : "bg-bg-surface hover:bg-bg-elevated"
      } ${isSameCalendarMonth(date, monthDate) ? "" : "opacity-50"}`}
    >
      <View className="mb-1 flex-row items-center justify-between">
        <View className="h-7 min-w-7 items-center justify-center">
          {isToday ? <SelectionFill radius={14} /> : null}
          <Text className="text-[15px] font-title text-white">{date.getDate()}</Text>
        </View>
        {episodes.length ? (
          <Text className="pr-1 text-[13px] font-title text-red-300">{episodes.length}</Text>
        ) : null}
      </View>
      {preview.map((episode, index) => (
        <View key={`${episode.routeId ?? episode.showTitle}:${index}`} className="min-h-7 flex-row items-center gap-1.5">
          {showArtwork && episode.posterUrl ? (
            <Image source={{ uri: toHttpsImageUrl(episode.posterUrl) }} className="h-6 w-5 rounded-md" resizeMode="cover" />
          ) : null}
          <Text className="min-w-0 flex-1 text-[13px] font-label text-zinc-200" numberOfLines={1}>
            {episode.showTitle}
          </Text>
        </View>
      ))}
      {episodes.length > preview.length ? (
        <Text className="mt-0.5 text-xs font-label text-zinc-400">+{episodes.length - preview.length} more</Text>
      ) : null}
    </Pressable>
  );
}

function WebUpcomingCalendar({
  monthDate,
  calendarDays,
  episodesByDate,
  selectedDateKey,
  todayKey,
  onSelectDate,
  onGoToPreviousMonth,
  onGoToNextMonth,
  onGoToToday,
  onOpenMonthPicker,
  isWide,
  isLoading,
}: {
  monthDate: Date;
  calendarDays: Date[];
  episodesByDate: Map<string, UpcomingEpisode[]>;
  selectedDateKey: string;
  todayKey: string;
  onSelectDate: (dateKey: string) => void;
  onGoToPreviousMonth: () => void;
  onGoToNextMonth: () => void;
  onGoToToday: () => void;
  onOpenMonthPicker: () => void;
  isWide: boolean;
  isLoading?: boolean;
}) {
  const selectedEpisodes = episodesByDate.get(selectedDateKey) ?? [];
  const showCalendarLoading = useDelayedLoading(Boolean(isLoading));
  const calendarWeeks = useMemo(
    () =>
      Array.from({ length: Math.ceil(calendarDays.length / 7) }, (_, index) =>
        calendarDays.slice(index * 7, index * 7 + 7)
      ),
    [calendarDays]
  );

  return (
    <View className="min-h-0 flex-1 flex-row gap-5 pb-4">
      <View className="min-h-0 flex-1">
        <View className="mb-2 flex-row items-center justify-between gap-4">
          <Pressable
            onPress={onOpenMonthPicker}
            accessibilityRole="button"
            accessibilityLabel={`Choose month, ${getMonthTitle(monthDate)}`}
            className="min-h-11 flex-row items-center gap-2 active:opacity-70"
          >
            <Text className="text-2xl font-display tracking-tight text-white">{getMonthTitle(monthDate)}</Text>
            <Ionicons name="chevron-down" size={18} color="#f87171" />
          </Pressable>
          <View className="flex-row items-center">
            <Pressable
              onPress={onGoToPreviousMonth}
              accessibilityRole="button"
              accessibilityLabel="Previous month"
              className="h-11 w-11 items-center justify-center rounded-full hover:bg-bg-surface active:opacity-70"
            >
              <Ionicons name="chevron-back" size={20} color="#e4e4e7" />
            </Pressable>
            <Pressable onPress={onGoToToday} accessibilityRole="button" className="min-h-11 justify-center px-3 active:opacity-70">
              <Text className="text-[15px] font-title text-red-400">Today</Text>
            </Pressable>
            <Pressable
              onPress={onGoToNextMonth}
              accessibilityRole="button"
              accessibilityLabel="Next month"
              className="h-11 w-11 items-center justify-center rounded-full hover:bg-bg-surface active:opacity-70"
            >
              <Ionicons name="chevron-forward" size={20} color="#e4e4e7" />
            </Pressable>
          </View>
        </View>
        <View className="mb-2 flex-row gap-2">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => (
            <Text key={label} className="flex-1 pl-3 text-[13px] font-title text-zinc-400">{label}</Text>
          ))}
        </View>
        <ScrollView className="min-h-0 flex-1" showsVerticalScrollIndicator={false}>
          <View className="gap-2">
            {calendarWeeks.map((weekDates, weekIndex) => (
              <View key={weekIndex} className="flex-row items-stretch gap-2">
                {weekDates.map((date) => {
                  const dateKey = formatDateForApi(date);
                  return showCalendarLoading ? (
                    <View key={dateKey} className="h-[104px] flex-1 rounded-[16px] bg-bg-surface" />
                  ) : (
                    <WebCalendarCell
                      key={dateKey}
                      date={date}
                      monthDate={monthDate}
                      todayKey={todayKey}
                      selectedDateKey={selectedDateKey}
                      episodes={episodesByDate.get(dateKey) ?? []}
                      onSelectDate={onSelectDate}
                      showArtwork={isWide}
                    />
                  );
                })}
              </View>
            ))}
          </View>
        </ScrollView>
      </View>
      <View className="max-w-[420px] pt-2" style={{ width: "30%" }}>
        <UpcomingAgendaPanel
          dateKey={selectedDateKey}
          episodes={selectedEpisodes}
          todayKey={todayKey}
          isWeb
          isLoading={isLoading}
        />
      </View>
    </View>
  );
}

function ScheduleDay({ date, selected, today, count, onPress }: {
  date: Date; selected: boolean; today: boolean; count: number; onPress: () => void;
}) {
  const reduce = useReducedMotion();
  const selection = useAnimatedStyle(() => ({
    transform: [{ scale: reduce ? 1 : withSpring(selected ? 1 : 0.86, { damping: 13, stiffness: 300, mass: 0.65 }) }],
    opacity: selected ? 1 : 0,
  }));
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}, ${count} releases`}
      accessibilityState={{ selected }}
      className="min-w-0 flex-1 items-center gap-1.5 py-3 active:opacity-70"
    >
      <Animated.View
        pointerEvents="none"
        style={[{ position: "absolute", top: 0, bottom: 0, left: 1, right: 1 }, selection]}
      >
        <SelectionFill radius={18} />
      </Animated.View>
      <Text maxFontSizeMultiplier={1.25} className={`text-xs font-semibold ${selected ? "text-white" : "text-zinc-400"}`}>
        {getShortWeekdayLabel(date)}
      </Text>
      <Text maxFontSizeMultiplier={1.25} className={`text-lg font-title ${today && !selected ? "text-red-400" : "text-white"}`}>
        {date.getDate()}
      </Text>
      <View className={`h-1.5 w-1.5 rounded-full ${count ? selected ? "bg-white" : "bg-red-400" : "bg-transparent"}`} />
    </Pressable>
  );
}

function MobileUpcomingCalendar({
  weekStart,
  selectedDateKey,
  todayKey,
  episodesByDate,
  onSelectDate,
  onGoToPreviousWeek,
  onGoToNextWeek,
  onGoToToday,
  isLoading,
}: {
  weekStart: Date;
  selectedDateKey: string;
  todayKey: string;
  episodesByDate: Map<string, UpcomingEpisode[]>;
  onSelectDate: (dateKey: string) => void;
  onGoToPreviousWeek: () => void;
  onGoToNextWeek: () => void;
  onGoToToday: () => void;
  isLoading?: boolean;
}) {
  const selectedEpisodes = episodesByDate.get(selectedDateKey) ?? [];
  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDaysToDate(weekStart, index)),
    [weekStart]
  );
  const narrow = useWindowDimensions().width < 360;
  return (
    <View className="gap-6">
      <View className="gap-2">
        <View className="flex-row flex-wrap items-center justify-between">
          <Text className="shrink text-lg font-display tracking-tight text-white">
            {getWeekRangeLabel(weekStart)}
          </Text>
          <View className="flex-row items-center">
            <Pressable
              onPress={onGoToPreviousWeek}
              accessibilityRole="button"
              accessibilityLabel="Previous week"
              className="h-11 w-11 items-center justify-center active:opacity-60"
            >
              <Ionicons name="chevron-back" size={21} color="#d4d4d8" />
            </Pressable>
            <Pressable
              onPress={onGoToToday}
              accessibilityRole="button"
              className="min-h-11 justify-center px-1 active:opacity-60"
            >
              <Text className="text-[15px] font-title text-red-400">Today</Text>
            </Pressable>
            <Pressable
              onPress={onGoToNextWeek}
              accessibilityRole="button"
              accessibilityLabel="Next week"
              className="h-11 w-11 items-center justify-center active:opacity-60"
            >
              <Ionicons name="chevron-forward" size={21} color="#d4d4d8" />
            </Pressable>
          </View>
        </View>
        <View className={`flex-row rounded-[22px] bg-bg-surface p-1 ${narrow ? "-mx-4" : ""}`}>
          {weekDates.map((date) => {
            const key = formatDateForApi(date);
            return (
              <ScheduleDay
                key={key}
                date={date}
                selected={key === selectedDateKey}
                today={key === todayKey}
                count={episodesByDate.get(key)?.length ?? 0}
                onPress={() => {
                  if (key !== selectedDateKey) selectionFeedback();
                  onSelectDate(key);
                }}
              />
            );
          })}
        </View>
      </View>

      <UpcomingAgendaPanel
        dateKey={selectedDateKey}
        episodes={selectedEpisodes}
        todayKey={todayKey}
        isWeb={false}
        isLoading={isLoading}
      />
    </View>
  );
}

export function HomeScreen() {
  const [activeTab, setActiveTab] = useState<HomeTab>("watchlist");
  const [mediaFilter, setMediaFilter] = useState<HomeMediaFilter>("all");
  // Watchlist and Schedule use different scrollers. Retain the slider positions
  // across that swap, including while the watchlist changes from skeleton to list.
  const modePosition = useSharedValue(0);
  const mediaPosition = useSharedValue(0);
  const [watchlistVisibleCount, setWatchlistVisibleCount] = useState(0);
  const [pausedVisibleCount, setPausedVisibleCount] = useState(0);
  const [watchingWithOthersVisibleCount, setWatchingWithOthersVisibleCount] = useState(0);
  const [notStartedVisibleCount, setNotStartedVisibleCount] = useState(0);
  const [rewatchingVisibleCount, setRewatchingVisibleCount] = useState(0);
  const [isLoadingMoreWatchlist, setIsLoadingMoreWatchlist] = useState(false);
  const [isMonthPickerVisible, setIsMonthPickerVisible] = useState(false);
  const [monthPickerYear, setMonthPickerYear] = useState(() => new Date().getFullYear());
  const [gridWidth, setGridWidth] = useState(0);
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";

  const [todayDate, setTodayDate] = useState(() => new Date());
  const [watchlistRefreshAt, setWatchlistRefreshAt] = useState<number>();
  const watchlistTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const scheduleNextDayTick = () => {
      const now = new Date();
      const nextDay = new Date(now);
      nextDay.setHours(24, 0, 1, 0);
      timeout = setTimeout(
        () => {
          setTodayDate(new Date());
          scheduleNextDayTick();
        },
        Math.max(1000, nextDay.getTime() - now.getTime())
      );
    };

    scheduleNextDayTick();
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      setTodayDate(new Date());
      if (timeout) clearTimeout(timeout);
      scheduleNextDayTick();
    });

    return () => {
      appState.remove();
      if (timeout) {
        clearTimeout(timeout);
      }
    };
  }, []);
  const todayKey = useMemo(() => formatDateForApi(todayDate), [todayDate]);
  const setHomeMode = useCallback((value: HomeTab) => {
    setActiveTab(value);
  }, []);
  const swipeBetweenViews = !isWeb || width < 768;
  const homeSwipeHandlers = useHorizontalSectionSwipe({
    value: activeTab,
    values: ["watchlist", "upcoming"] as const,
    onValueChange: setHomeMode,
    enabled: swipeBetweenViews,
  });
  const [calendarAnchorDate, setCalendarAnchorDate] = useState(() => todayDate);
  const [selectedDateKey, setSelectedDateKey] = useState(todayKey);
  const watchlistScheduleCountStartDate = useMemo(
    () => addDaysToDateString(todayKey, -WATCHLIST_SCHEDULE_SIGNAL_LOOKBACK_DAYS),
    [todayKey]
  );
  const watchlistScheduleCountEndDate = useMemo(
    () => addDaysToDateString(todayKey, WATCHLIST_FUTURE_LOOKAHEAD_DAYS),
    [todayKey]
  );
  const watchlistFutureCountsQueryKey = `${watchlistScheduleCountStartDate}:${watchlistScheduleCountEndDate}:${mediaFilter}`;
  const effectiveWidth = gridWidth || Math.max(width - 32, 0);
  const usesMonthCalendarLayout = isWeb && effectiveWidth >= 980;
  const columns = !isWeb && effectiveWidth >= 500 ? 3 : getPosterGridColumnCount(effectiveWidth, isWeb);
  const cardHeight = getTrackedCardHeight(effectiveWidth, columns);
  const isCompactHomeLayout = effectiveWidth < 640;
  const watchlistPageSize = Math.max(columns * 3, 6);
  const secondarySectionPageSize = Math.max(columns * 2, 6);
  const watchlistQueryLimit = Math.max(watchlistVisibleCount + watchlistPageSize * 2, watchlistPageSize * 4);
  const pausedQueryLimit = getSectionQueryLimit(pausedVisibleCount, secondarySectionPageSize);
  const watchingWithOthersQueryLimit = getSectionQueryLimit(
    watchingWithOthersVisibleCount,
    secondarySectionPageSize
  );
  const notStartedQueryLimit = getSectionQueryLimit(notStartedVisibleCount, secondarySectionPageSize);
  const rewatchingQueryLimit = getSectionQueryLimit(rewatchingVisibleCount, secondarySectionPageSize);
  const homeFeedMediaFilter = mediaFilter === "all" ? undefined : mediaFilter;
  const syncHomeCachedScheduleSignals = useAction(api.schedule.syncHomeCachedScheduleSignals);

  useEffect(() => {
    if (activeTab !== "watchlist") {
      return;
    }

    let cancelled = false;
    const runSync = () => {
      void syncHomeCachedScheduleSignals({ todayDate: todayKey }).catch((error) => {
        if (!cancelled) {
          console.warn("Failed to sync cached home schedule signals", error);
        }
      });
    };

    runSync();
    const interval = setInterval(runSync, HOME_SCHEDULE_SIGNAL_SYNC_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activeTab, syncHomeCachedScheduleSignals, todayKey]);

  const watchlistLoadMoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [resolvedFutureCountsQueryKey, setResolvedFutureCountsQueryKey] = useState<string | null>(null);

  const currentMonthDate = useMemo(() => startOfMonthDate(calendarAnchorDate), [calendarAnchorDate]);
  const currentWeekStart = useMemo(() => startOfWeekDate(calendarAnchorDate), [calendarAnchorDate]);
  const upcomingRange = useMemo(() => {
    if (usesMonthCalendarLayout) {
      const monthStart = startOfWeekDate(startOfMonthDate(calendarAnchorDate));
      const monthEnd = endOfWeekDate(endOfMonthDate(calendarAnchorDate));
      return {
        startDate: formatDateForApi(monthStart),
        endDate: formatDateForApi(monthEnd),
        days: getInclusiveDayCount(formatDateForApi(monthStart), formatDateForApi(monthEnd)),
      };
    }

    const startDate = addDaysToDate(currentWeekStart, -7);
    const endDate = addDaysToDate(currentWeekStart, 13);
    return {
      startDate: formatDateForApi(startDate),
      endDate: formatDateForApi(endDate),
      days: getInclusiveDayCount(formatDateForApi(startDate), formatDateForApi(endDate)),
    };
  }, [calendarAnchorDate, currentWeekStart, usesMonthCalendarLayout]);

  // Projection-backed section feeds keep Home reads bounded by visible demand.
  const activeFeed = useQuery(
    api.shows.getHomeActiveFeed,
    activeTab === "watchlist"
      ? {
          includeListings: true,
          limit: watchlistQueryLimit,
          mediaFilter: homeFeedMediaFilter,
        }
      : "skip"
  );
  const todayScheduledWatchlistFeed = useQuery(
    api.schedule.getTodayScheduledWatchlistFeed,
    activeTab === "watchlist"
      ? {
          date: todayKey,
          limit: watchlistQueryLimit,
          mediaFilter: homeFeedMediaFilter,
          timeZone: watchlistTimeZone,
        }
      : "skip"
  );
  // On its own beside the other feeds: nothing else on Home waits for it or changes with it.
  const rewatchingFeed = useQuery(
    api.shows.getHomeRewatchingFeed,
    activeTab === "watchlist" ? { limit: rewatchingQueryLimit, mediaFilter: homeFeedMediaFilter } : "skip"
  );
  const pausedFeed = useQuery(
    api.shows.getHomePausedFeed,
    activeTab === "watchlist"
      ? {
          limit: pausedQueryLimit,
          mediaFilter: homeFeedMediaFilter,
        }
      : "skip"
  );
  const watchingWithOthersFeed = useQuery(
    api.shows.getHomeWatchingWithOthersFeed,
    activeTab === "watchlist"
      ? {
          includeListings: true,
          limit: watchingWithOthersQueryLimit,
          mediaFilter: homeFeedMediaFilter,
        }
      : "skip"
  );
  const notStartedFeed = useQuery(
    api.shows.getHomeNotStartedFeed,
    activeTab === "watchlist"
      ? {
          limit: notStartedQueryLimit,
          mediaFilter: homeFeedMediaFilter,
        }
      : "skip"
  );
  const upcoming = useQuery(
    api.schedule.getUpcomingSchedule,
    activeTab === "upcoming"
      ? {
          startDate: upcomingRange.startDate,
          endDate: upcomingRange.endDate,
          mediaFilter: mediaFilter === "all" ? undefined : mediaFilter,
        }
      : "skip"
  );
  const watchlistFutureUpcomingCounts = useQuery(
    api.schedule.getFutureUpcomingCountsForWatchlist,
    activeTab === "watchlist"
      ? {
          startDate: watchlistScheduleCountStartDate,
          endDate: watchlistScheduleCountEndDate,
          mediaFilter: mediaFilter === "all" ? undefined : mediaFilter,
          timeZone: watchlistTimeZone,
          refreshAt: watchlistRefreshAt,
        }
      : "skip"
  );
  const homeSettings = useQuery(api.shows.getUserAnimeHomeSettings);
  const pausedSectionMode =
    (homeSettings?.pausedSectionMode as HomePausedSectionMode | undefined) ?? "auto_paused_only";
  const watchlistAirtimeMode =
    (homeSettings?.watchlistAirtimeMode as WatchlistAirtimeMode | undefined) ?? "same_day";
  const widgetShows = useMemo(() => {
    if (
      Platform.OS !== "ios" ||
      homeFeedMediaFilter !== undefined ||
      !activeFeed ||
      !watchingWithOthersFeed ||
      !todayScheduledWatchlistFeed ||
      !watchlistFutureUpcomingCounts ||
      !homeSettings
    )
      return undefined;

    const countsByRoute = new Map(watchlistFutureUpcomingCounts.map((item) => [item.routeId, item]));
    const shows = new Map<string, NonNullable<ReturnType<typeof getWatchlistWidgetShow>>>();
    for (const item of [...todayScheduledWatchlistFeed, ...watchingWithOthersFeed, ...activeFeed]) {
      const show = getWatchlistWidgetShow(item);
      if (
        !show ||
        item.watchedEpisodes <= 0 ||
        !hasWatchlistActionableEpisode(item, countsByRoute.get(show.routeId), watchlistAirtimeMode)
      )
        continue;
      shows.set(show.routeId, show);
    }
    return Array.from(shows.values()).sort((a, b) => (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0));
  }, [
    activeFeed,
    homeFeedMediaFilter,
    homeSettings,
    todayScheduledWatchlistFeed,
    watchingWithOthersFeed,
    watchlistAirtimeMode,
    watchlistFutureUpcomingCounts,
  ]);
  const widgetFutureRoutes = useMemo(
    () =>
      widgetShows &&
      new Set(
        watchlistFutureUpcomingCounts
          ?.filter(
            (item) => (watchlistAirtimeMode === "after_airtime" ? item.unavailableCount : item.futureCount) > 0
          )
          .map((item) => item.routeId)
      ),
    [watchlistAirtimeMode, watchlistFutureUpcomingCounts, widgetShows]
  );
  useEffect(() => {
    if (activeTab !== "watchlist" || watchlistAirtimeMode !== "after_airtime") return;
    const next = watchlistFutureUpcomingCounts?.reduce(
      (earliest, row) => Math.min(earliest, row.nextAirtimeAt ?? Infinity),
      Infinity
    );
    if (!next || !Number.isFinite(next) || next <= (watchlistRefreshAt ?? 0)) return;
    const timeout = setTimeout(() => setWatchlistRefreshAt(next), Math.max(0, next - Date.now() + 1000));
    return () => clearTimeout(timeout);
  }, [activeTab, watchlistAirtimeMode, watchlistFutureUpcomingCounts, watchlistRefreshAt]);
  const watchlistFeedContextKey = `watchlist:${mediaFilter}`;
  const stableActiveFeed = useStableDisplayValue(activeFeed as WatchlistItem[] | undefined, {
    contextKey: `${watchlistFeedContextKey}:active`,
    isLoading: activeTab !== "watchlist" || activeFeed === undefined,
  });
  const stableTodayScheduledWatchlistFeed = useStableDisplayValue(
    todayScheduledWatchlistFeed as WatchlistItem[] | undefined,
    {
      contextKey: `${watchlistFeedContextKey}:today:${todayKey}`,
      isLoading: activeTab !== "watchlist" || todayScheduledWatchlistFeed === undefined,
    }
  );
  const stableRewatchingFeed = useStableDisplayValue(rewatchingFeed as RewatchingItem[] | undefined, {
    contextKey: `${watchlistFeedContextKey}:rewatching`,
    isLoading: activeTab !== "watchlist" || rewatchingFeed === undefined,
  });
  const rewatchingItems = useMemo(
    () => (stableRewatchingFeed ?? []).filter((item) => mediaFilter === "all" || item.mediaType === mediaFilter),
    [mediaFilter, stableRewatchingFeed]
  );
  const stablePausedFeed = useStableDisplayValue(pausedFeed as WatchlistItem[] | undefined, {
    contextKey: `${watchlistFeedContextKey}:paused`,
    isLoading: activeTab !== "watchlist" || pausedFeed === undefined,
  });
  const stableWatchingWithOthersFeed = useStableDisplayValue(
    watchingWithOthersFeed as WatchlistItem[] | undefined,
    {
      contextKey: `${watchlistFeedContextKey}:watching-with-others`,
      isLoading: activeTab !== "watchlist" || watchingWithOthersFeed === undefined,
    }
  );
  const stableNotStartedFeed = useStableDisplayValue(notStartedFeed as WatchlistItem[] | undefined, {
    contextKey: `${watchlistFeedContextKey}:not-started`,
    isLoading: activeTab !== "watchlist" || notStartedFeed === undefined,
  });
  const stableWatchlistFutureUpcomingCounts = useStableDisplayValue(
    watchlistFutureUpcomingCounts as WatchlistFutureUpcomingCount[] | undefined,
    {
      contextKey: watchlistFutureCountsQueryKey,
      isLoading: activeTab !== "watchlist" || watchlistFutureUpcomingCounts === undefined,
    }
  );

  const activeFeedItems = useMemo(() => {
    const merged = new Map<string, WatchlistItem>();
    const watchingWithOthersRouteIds = new Set(
      ((stableWatchingWithOthersFeed ?? []) as WatchlistItem[]).map((item) => item.id)
    );

    for (const item of (stableActiveFeed ?? []) as WatchlistItem[]) {
      if (watchingWithOthersRouteIds.has(item.id)) continue;
      merged.set(item.id, item);
    }

    for (const item of (stableTodayScheduledWatchlistFeed ?? []) as WatchlistItem[]) {
      if (watchingWithOthersRouteIds.has(item.id)) continue;
      if (!merged.has(item.id)) {
        merged.set(item.id, item);
      }
    }

    return Array.from(merged.values());
  }, [stableActiveFeed, stableTodayScheduledWatchlistFeed, stableWatchingWithOthersFeed]);
  const pausedFeedItems = useMemo(() => (stablePausedFeed ?? []) as WatchlistItem[], [stablePausedFeed]);
  const watchingWithOthersFeedItems = useMemo(
    () => (stableWatchingWithOthersFeed ?? []) as WatchlistItem[],
    [stableWatchingWithOthersFeed]
  );
  const notStartedFeedItems = useMemo(
    () => (stableNotStartedFeed ?? []) as WatchlistItem[],
    [stableNotStartedFeed]
  );
  const watchlistItems = useMemo(
    () => [...activeFeedItems, ...watchingWithOthersFeedItems, ...pausedFeedItems, ...notStartedFeedItems],
    [activeFeedItems, notStartedFeedItems, pausedFeedItems, watchingWithOthersFeedItems]
  );

  const upcomingAvailabilityByRoute = useMemo(() => {
    const counts = new Map<string, WatchlistScheduleCounts>();

    for (const entry of stableWatchlistFutureUpcomingCounts ?? []) {
      counts.set(entry.routeId, {
        availableCount: entry.availableCount ?? 0,
        futureCount: entry.futureCount,
        unavailableCount: entry.unavailableCount ?? entry.futureCount,
      });
    }

    return counts;
  }, [stableWatchlistFutureUpcomingCounts]);

  const getScheduleAttentionCountForItem = useCallback(
    (item: WatchlistItem) =>
      getWatchlistScheduleAttentionCount(upcomingAvailabilityByRoute.get(item.id), watchlistAirtimeMode),
    [upcomingAvailabilityByRoute, watchlistAirtimeMode]
  );

  useLayoutEffect(() => {
    if (activeTab === "watchlist" && activeFeed !== undefined && watchlistFutureUpcomingCounts !== undefined) {
      setResolvedFutureCountsQueryKey(watchlistFutureCountsQueryKey);
    }
  }, [activeTab, activeFeed, watchlistFutureCountsQueryKey, watchlistFutureUpcomingCounts]);

  const filteredWatchlist = useMemo(() => {
    return activeFeedItems.filter((item) => {
      return (
        (mediaFilter === "all" || item.mediaType === mediaFilter) &&
        shouldShowActiveWatchlistItem(item, upcomingAvailabilityByRoute.get(item.id), watchlistAirtimeMode)
      );
    });
  }, [upcomingAvailabilityByRoute, mediaFilter, activeFeedItems, watchlistAirtimeMode]);

  const watchingWithOthersSectionWatchlist = useMemo(
    () =>
      watchingWithOthersFeedItems.filter(
        (item) =>
          shouldShowWatchingWithOthersItem(
            item,
            upcomingAvailabilityByRoute.get(item.id),
            watchlistAirtimeMode
          ) &&
          (mediaFilter === "all" || item.mediaType === mediaFilter)
      ),
    [mediaFilter, upcomingAvailabilityByRoute, watchingWithOthersFeedItems, watchlistAirtimeMode]
  );

  const pausedSectionWatchlist = useMemo(() => {
    return pausedFeedItems
      .filter((item) => {
        if (item.status !== "paused") {
          return false;
        }
        if (mediaFilter !== "all" && item.mediaType !== mediaFilter) {
          return false;
        }
        const isAutoPaused = typeof item.autoPausedAt === "number";
        const hasWatchProgress = typeof item.watchedEpisodes === "number" && item.watchedEpisodes > 0;
        const hasActionableEpisode = hasWatchlistActionableEpisode(
          item,
          upcomingAvailabilityByRoute.get(item.id),
          watchlistAirtimeMode
        );
        if (pausedSectionMode === "all_paused") {
          if (!isAutoPaused) {
            return true;
          }
          return hasWatchProgress && hasActionableEpisode && item.trackingState !== "upcoming";
        }
        if (!isAutoPaused || !hasActionableEpisode || !hasWatchProgress) {
          return false;
        }
        if (item.trackingState === "upcoming") {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const autoPausedDelta =
          Number(typeof b.autoPausedAt === "number") - Number(typeof a.autoPausedAt === "number");
        if (autoPausedDelta !== 0) {
          return autoPausedDelta;
        }

        const pausedAtDelta = (b.autoPausedAt ?? 0) - (a.autoPausedAt ?? 0);
        if (pausedAtDelta !== 0) {
          return pausedAtDelta;
        }

        return (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0);
      });
  }, [mediaFilter, pausedFeedItems, pausedSectionMode, upcomingAvailabilityByRoute, watchlistAirtimeMode]);

  const notStartedSectionWatchlist = useMemo(() => {
    return notStartedFeedItems
      .filter((item) => {
        if (item.status !== "plan_to_watch") {
          return false;
        }
        if (item.watchedEpisodes > 0) {
          return false;
        }
        if (mediaFilter !== "all" && item.mediaType !== mediaFilter) {
          return false;
        }
        return true;
      })
      .sort((a, b) => (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0));
  }, [mediaFilter, notStartedFeedItems]);

  const stableUpcoming = useStableDisplayValue(upcoming as UpcomingGroup[] | undefined, {
    contextKey: `${upcomingRange.startDate}:${upcomingRange.endDate}:${mediaFilter}`,
    isLoading: upcoming === undefined,
  });
  const upcomingGroups = useMemo(() => stableUpcoming ?? [], [stableUpcoming]);
  const episodesByDate = useMemo(() => {
    const nextMap = new Map<string, UpcomingEpisode[]>();
    for (const group of upcomingGroups) {
      nextMap.set(group.date, group.episodes);
    }
    return nextMap;
  }, [upcomingGroups]);

  const isWideCalendar = usesMonthCalendarLayout && effectiveWidth >= 1180;
  const webCalendarDays = useMemo(() => {
    const gridStart = startOfWeekDate(currentMonthDate);
    const gridEnd = endOfWeekDate(endOfMonthDate(currentMonthDate));
    const visibleDayCount = getUtcDayIndex(gridEnd) - getUtcDayIndex(gridStart) + 1;

    return Array.from({ length: visibleDayCount }, (_, index) => addDaysToDate(gridStart, index));
  }, [currentMonthDate]);

  const isWatchlistLoading =
    activeTab === "watchlist" &&
    (stableActiveFeed === undefined ||
      stableWatchingWithOthersFeed === undefined ||
      stablePausedFeed === undefined ||
      stableNotStartedFeed === undefined);
  const hasResolvedFutureCountsForCurrentKey = resolvedFutureCountsQueryKey === watchlistFutureCountsQueryKey;
  const isWatchlistFutureCountsLoading =
    activeTab === "watchlist" &&
    stableActiveFeed !== undefined &&
    (!hasResolvedFutureCountsForCurrentKey || stableWatchlistFutureUpcomingCounts === undefined);
  const upcomingCount = upcomingGroups.reduce((sum, group) => sum + group.episodes.length, 0);
  const visibleWatchlistItems = useMemo(
    () => filteredWatchlist.slice(0, watchlistVisibleCount),
    [filteredWatchlist, watchlistVisibleCount]
  );
  const hasMoreWatchlist =
    watchlistVisibleCount < filteredWatchlist.length || activeFeedItems.length >= watchlistQueryLimit;
  const watchlistSkeletonCount = Math.max(columns * 2, 6);
  const watchlistSkeletonItems = useMemo(
    () => Array.from({ length: watchlistSkeletonCount }, (_, index) => index),
    [watchlistSkeletonCount]
  );
  const watchlistSkeletonRows = useMemo(
    () => chunkItems(watchlistSkeletonItems, columns),
    [columns, watchlistSkeletonItems]
  );
  const watchlistTailSkeletonItems = useMemo(
    () => watchlistSkeletonRows[0] ?? Array.from({ length: columns }, (_, index) => index),
    [columns, watchlistSkeletonRows]
  );
  const isWatchlistFilterSettling =
    activeTab === "watchlist" && activeFeed !== undefined && isWatchlistFutureCountsLoading;
  const isWatchlistVisualLoading = isWatchlistLoading || isWatchlistFilterSettling;
  const showWatchlistPlaceholders = useDelayedLoading(isWatchlistVisualLoading);
  const isUpcomingContentLoading = activeTab === "upcoming" && stableUpcoming === undefined;
  const watchlistSettleContextKey = useMemo(() => {
    if (
      stableActiveFeed === undefined ||
      stableWatchingWithOthersFeed === undefined ||
      stablePausedFeed === undefined ||
      stableNotStartedFeed === undefined
    ) {
      return "";
    }

    const itemSignature = watchlistItems
      .map((item) =>
        [
          item.mediaType,
          item.id,
          item.status,
          item.trackingState,
          item.remainingEpisodes ?? "unknown",
          item.watchedEpisodes,
          item.tmdbId ?? "no-tmdb",
        ].join(":")
      )
      .join("|");

    return `${watchlistFutureCountsQueryKey}:${itemSignature}`;
  }, [
    stableActiveFeed,
    stableNotStartedFeed,
    stablePausedFeed,
    stableWatchingWithOthersFeed,
    watchlistFutureCountsQueryKey,
    watchlistItems,
  ]);
  const [settledWatchlistSnapshot, setSettledWatchlistSnapshot] = useState<{
    key: string;
    items: WatchlistItem[];
  }>({
    key: "",
    items: [],
  });
  const canReuseSettledWatchlist = settledWatchlistSnapshot.key === watchlistSettleContextKey;
  const shouldRenderFullWatchlistSkeleton =
    isWatchlistLoading || (isWatchlistFilterSettling && !canReuseSettledWatchlist);

  const watchlistCount = isWatchlistVisualLoading
    ? watchlistItems.length
    : new Set(
        // A title with a new episode can be rewatched at the same time. It is still one title.
        [
          filteredWatchlist,
          rewatchingItems,
          watchingWithOthersSectionWatchlist,
          pausedSectionWatchlist,
          notStartedSectionWatchlist,
        ].flatMap((items) => items.map((item) => `${item.mediaType}:${item.id}`))
      ).size;
  const activeHomeHeaderPair = useStableDisplayPair(
    {
      label: activeTab === "watchlist" ? "matched" : "episodes",
      value: String(activeTab === "watchlist" ? watchlistCount : upcomingCount),
      contextKey:
        activeTab === "watchlist"
          ? `watchlist:${watchlistSettleContextKey}:${mediaFilter}:${pausedSectionMode}`
          : `upcoming:${selectedDateKey}:${currentMonthDate.toISOString()}`,
    },
    {
      isLoading: activeTab === "watchlist" ? isWatchlistVisualLoading : isUpcomingContentLoading,
      // Once everything is loaded, an empty Watchlist really is empty: its last rewatch can just have ended.
      shouldHold: (pair) =>
        pair.value === "0" &&
        (activeTab !== "watchlist" || isWatchlistVisualLoading || stableRewatchingFeed === undefined),
    }
  );
  const homeHeaderRightLabel = activeHomeHeaderPair
    ? `${activeHomeHeaderPair.value} ${activeHomeHeaderPair.label}`
    : undefined;

  useEffect(() => {
    if (activeTab !== "upcoming" || !usesMonthCalendarLayout) {
      return;
    }

    const selectedDate = parseLocalDate(selectedDateKey);
    if (selectedDate && isSameCalendarMonth(selectedDate, currentMonthDate)) {
      return;
    }

    if (isSameCalendarMonth(todayDate, currentMonthDate)) {
      if (selectedDateKey !== todayKey) {
        setSelectedDateKey(todayKey);
      }
      return;
    }

    const monthStartKey = formatDateForApi(currentMonthDate);
    if (selectedDateKey !== monthStartKey) {
      setSelectedDateKey(monthStartKey);
    }
  }, [activeTab, currentMonthDate, selectedDateKey, todayDate, todayKey, usesMonthCalendarLayout]);

  useEffect(() => {
    if (activeTab !== "upcoming" || usesMonthCalendarLayout) {
      return;
    }

    const selectedDate = parseLocalDate(selectedDateKey);
    if (!selectedDate) {
      if (selectedDateKey !== todayKey) {
        setSelectedDateKey(todayKey);
      }
      return;
    }

    if (getUtcDayIndex(startOfWeekDate(selectedDate)) !== getUtcDayIndex(currentWeekStart)) {
      setCalendarAnchorDate(selectedDate);
    }
  }, [activeTab, currentWeekStart, selectedDateKey, todayKey, usesMonthCalendarLayout]);

  useLayoutEffect(() => {
    setWatchlistVisibleCount((current) => {
      const next = Math.min(filteredWatchlist.length, Math.max(current, watchlistPageSize));
      return next;
    });
    setIsLoadingMoreWatchlist(false);
  }, [filteredWatchlist.length, watchlistPageSize]);

  useEffect(() => {
    setPausedVisibleCount((current) =>
      Math.min(pausedSectionWatchlist.length, Math.max(current, secondarySectionPageSize))
    );
  }, [pausedSectionWatchlist.length, secondarySectionPageSize]);

  useEffect(() => {
    setRewatchingVisibleCount((current) =>
      Math.min(rewatchingItems.length, Math.max(current, secondarySectionPageSize))
    );
  }, [rewatchingItems.length, secondarySectionPageSize]);

  useEffect(() => {
    setWatchingWithOthersVisibleCount((current) =>
      Math.min(watchingWithOthersSectionWatchlist.length, Math.max(current, secondarySectionPageSize))
    );
  }, [secondarySectionPageSize, watchingWithOthersSectionWatchlist.length]);

  useEffect(() => {
    setNotStartedVisibleCount((current) =>
      Math.min(notStartedSectionWatchlist.length, Math.max(current, secondarySectionPageSize))
    );
  }, [notStartedSectionWatchlist.length, secondarySectionPageSize]);

  useEffect(() => {
    if (activeTab !== "watchlist") {
      return;
    }

    if (
      stableActiveFeed === undefined ||
      stableWatchingWithOthersFeed === undefined ||
      stablePausedFeed === undefined ||
      stableNotStartedFeed === undefined
    ) {
      setSettledWatchlistSnapshot({
        key: "",
        items: [],
      });
      return;
    }

    if (!isWatchlistFilterSettling) {
      setSettledWatchlistSnapshot({
        key: watchlistSettleContextKey,
        items: filteredWatchlist,
      });
    }
  }, [
    activeTab,
    filteredWatchlist,
    isWatchlistFilterSettling,
    stableActiveFeed,
    stableNotStartedFeed,
    stablePausedFeed,
    stableWatchingWithOthersFeed,
    watchlistSettleContextKey,
  ]);

  useEffect(() => {
    return () => {
      if (watchlistLoadMoreTimerRef.current) {
        clearTimeout(watchlistLoadMoreTimerRef.current);
      }
    };
  }, []);

  const loadMoreWatchlist = useCallback(() => {
    if (!hasMoreWatchlist || isLoadingMoreWatchlist || isWatchlistLoading) {
      return;
    }

    setIsLoadingMoreWatchlist(true);
    watchlistLoadMoreTimerRef.current = setTimeout(() => {
      setWatchlistVisibleCount((count) => count + watchlistPageSize);
      setIsLoadingMoreWatchlist(false);
    }, 120);
  }, [hasMoreWatchlist, isLoadingMoreWatchlist, isWatchlistLoading, watchlistPageSize]);
  const displayWatchlistItems = useMemo(() => {
    if (!isWatchlistFilterSettling) {
      return visibleWatchlistItems;
    }

    if (!canReuseSettledWatchlist) {
      return [];
    }

    return settledWatchlistSnapshot.items.slice(0, watchlistVisibleCount);
  }, [
    canReuseSettledWatchlist,
    isWatchlistFilterSettling,
    settledWatchlistSnapshot.items,
    visibleWatchlistItems,
    watchlistVisibleCount,
  ]);
  const displayWatchlistRows = useMemo(
    () => chunkItems(displayWatchlistItems, columns),
    [columns, displayWatchlistItems]
  );
  const visiblePausedSectionItems = useMemo(
    () => pausedSectionWatchlist.slice(0, pausedVisibleCount),
    [pausedSectionWatchlist, pausedVisibleCount]
  );
  const visibleWatchingWithOthersSectionItems = useMemo(
    () => watchingWithOthersSectionWatchlist.slice(0, watchingWithOthersVisibleCount),
    [watchingWithOthersSectionWatchlist, watchingWithOthersVisibleCount]
  );
  const visibleNotStartedSectionItems = useMemo(
    () => notStartedSectionWatchlist.slice(0, notStartedVisibleCount),
    [notStartedSectionWatchlist, notStartedVisibleCount]
  );
  const pausedPagination = getSectionPagination({
    visibleCount: pausedVisibleCount,
    sectionLength: pausedSectionWatchlist.length,
    loadedFeedLength: pausedFeedItems.length,
    queryLimit: pausedQueryLimit,
  });
  const notStartedPagination = getSectionPagination({
    visibleCount: notStartedVisibleCount,
    sectionLength: notStartedSectionWatchlist.length,
    loadedFeedLength: notStartedFeedItems.length,
    queryLimit: notStartedQueryLimit,
  });
  const rewatchingPagination = getSectionPagination({
    visibleCount: rewatchingVisibleCount,
    sectionLength: rewatchingItems.length,
    loadedFeedLength: stableRewatchingFeed?.length ?? 0,
    queryLimit: rewatchingQueryLimit,
  });
  const rewatchingRows = useMemo(
    () => chunkItems(rewatchingItems.slice(0, rewatchingVisibleCount), columns),
    [columns, rewatchingItems, rewatchingVisibleCount]
  );
  const sharedPagination = getSectionPagination({
    visibleCount: watchingWithOthersVisibleCount,
    sectionLength: watchingWithOthersSectionWatchlist.length,
    loadedFeedLength: watchingWithOthersFeedItems.length,
    queryLimit: watchingWithOthersQueryLimit,
  });
  const isNotStartedPageLoading =
    activeTab === "watchlist" && notStartedFeed === undefined && stableNotStartedFeed !== undefined;
  const showNotStartedLoader = useDelayedLoading(
    isNotStartedPageLoading && notStartedVisibleCount >= notStartedSectionWatchlist.length
  );
  // Haven't started is the last Home section, so it grows as the reader
  // scrolls instead of asking for a Show more press (ADR-0066).
  // Includes the tab and measured grid so the check re-runs once the scroll
  // view actually mounts, without waiting for a content-size callback.
  const isNotStartedSectionRendered =
    activeTab === "watchlist" &&
    gridWidth > 0 &&
    !isWatchlistVisualLoading &&
    notStartedSectionWatchlist.length > 0;
  const canLoadMoreNotStartedSection = isNotStartedSectionRendered && notStartedPagination.hasMore;
  const homeWatchlistScrollRef = useRef<ScrollView>(null);
  // FlashList's onEndReached measures the main grid, excluding its footer.
  // The last group lives inside that footer, so use the full scroll extent.
  const watchlistMetrics = useRef({ scrollOffset: 0, viewportLength: 0, contentLength: 0 });
  const notStartedLoadPendingRef = useRef(false);
  const loadMoreNotStartedSectionNearScrollEnd = useCallback(
    (event?: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (event) {
        const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
        watchlistMetrics.current = {
          scrollOffset: contentOffset.y,
          viewportLength: layoutMeasurement.height,
          contentLength: contentSize.height,
        };
      }
      if (!canLoadMoreNotStartedSection || isNotStartedPageLoading || notStartedLoadPendingRef.current) {
        return;
      }

      const scrollNode = isWeb ? homeWatchlistScrollRef.current?.getScrollableNode?.() as HTMLElement | null : null;
      const metrics = scrollNode
        ? {
            scrollOffset: scrollNode.scrollTop,
            viewportLength: scrollNode.clientHeight,
            contentLength: scrollNode.scrollHeight,
          }
        : watchlistMetrics.current;
      if (!isNearScrollEnd(metrics)) {
        return;
      }

      notStartedLoadPendingRef.current = true;
      setNotStartedVisibleCount((count) => count + secondarySectionPageSize);
    },
    [canLoadMoreNotStartedSection, isNotStartedPageLoading, isWeb, secondarySectionPageSize]
  );
  const onWatchlistSizeChange = useCallback((_: number, height: number) => {
    watchlistMetrics.current.contentLength = height;
    loadMoreNotStartedSectionNearScrollEnd();
  }, [loadMoreNotStartedSectionNearScrollEnd]);
  useLayoutEffect(() => {
    notStartedLoadPendingRef.current = false;
    // The DOM can be measured immediately. Native sends its new height
    // after layout, so never request a second page from the old height.
    if (isWeb) loadMoreNotStartedSectionNearScrollEnd();
  }, [isWeb, loadMoreNotStartedSectionNearScrollEnd, notStartedSectionWatchlist.length, notStartedVisibleCount]);
  useEffect(() => {
    // The reader may have caught up with a pending request and stopped
    // scrolling. Recheck the last measured position when that request settles.
    if (!isWeb && !isNotStartedPageLoading) loadMoreNotStartedSectionNearScrollEnd();
  }, [isNotStartedPageLoading, isWeb, loadMoreNotStartedSectionNearScrollEnd]);
  useEffect(() => {
    if (activeTab !== "watchlist") {
      watchlistMetrics.current.scrollOffset = 0;
      watchlistMetrics.current.contentLength = 0;
    }
  }, [activeTab]);
  const autoPausedRows = useMemo(
    () => chunkItems(visiblePausedSectionItems, columns),
    [visiblePausedSectionItems, columns]
  );
  const notStartedRows = useMemo(
    () => chunkItems(visibleNotStartedSectionItems, columns),
    [visibleNotStartedSectionItems, columns]
  );
  const watchingWithOthersRows = useMemo(
    () => chunkItems(visibleWatchingWithOthersSectionItems, columns),
    [columns, visibleWatchingWithOthersSectionItems]
  );

  const goToTodayCalendar = useCallback(() => {
    setCalendarAnchorDate(todayDate);
    setSelectedDateKey(todayKey);
  }, [todayDate, todayKey]);

  const openMonthPicker = useCallback(() => {
    setMonthPickerYear(currentMonthDate.getFullYear());
    setIsMonthPickerVisible(true);
  }, [currentMonthDate]);

  const closeMonthPicker = useCallback(() => {
    setIsMonthPickerVisible(false);
  }, []);

  const shiftMonthPickerYear = useCallback((delta: number) => {
    setMonthPickerYear((current) => current + delta);
  }, []);

  const selectMonthFromPicker = useCallback(
    (monthIndex: number) => {
      const nextMonthDate = new Date(monthPickerYear, monthIndex, 1);
      setCalendarAnchorDate(nextMonthDate);
      setSelectedDateKey(formatDateForApi(nextMonthDate));
      setIsMonthPickerVisible(false);
    },
    [monthPickerYear]
  );

  const goToCurrentMonthFromPicker = useCallback(() => {
    setMonthPickerYear(todayDate.getFullYear());
    setCalendarAnchorDate(todayDate);
    setSelectedDateKey(todayKey);
    setIsMonthPickerVisible(false);
  }, [todayDate, todayKey]);

  const goToPreviousMonth = useCallback(() => {
    setCalendarAnchorDate((current) => addMonthsToDate(startOfMonthDate(current), -1));
  }, []);

  const goToNextMonth = useCallback(() => {
    setCalendarAnchorDate((current) => addMonthsToDate(startOfMonthDate(current), 1));
  }, []);

  const goToPreviousWeek = useCallback(() => {
    setCalendarAnchorDate((current) => addDaysToDate(startOfWeekDate(current), -7));
    setSelectedDateKey((current) => addDaysToDateString(current, -7));
  }, []);

  const goToNextWeek = useCallback(() => {
    setCalendarAnchorDate((current) => addDaysToDate(startOfWeekDate(current), 7));
    setSelectedDateKey((current) => addDaysToDateString(current, 7));
  }, []);

  const handleSelectCalendarDate = useCallback(
    (dateKey: string) => {
      const selectedDate = parseLocalDate(dateKey);
      if (selectedDate && usesMonthCalendarLayout && !isSameCalendarMonth(selectedDate, currentMonthDate)) {
        setCalendarAnchorDate(selectedDate);
      }

      setSelectedDateKey(dateKey);
    },
    [currentMonthDate, usesMonthCalendarLayout]
  );

  // Keep a single native list (including its controls) mounted while a
  // category loads. Numbered placeholders never enter a feed or the widget.
  const renderWatchlistItem = useCallback<ListRenderItem<WatchlistItem | number>>(
    ({ item, index }) => {
      return (
        <View style={getPosterGridCellStyle(index, columns)}>
          {typeof item === "number" ? (
            <TrackedPosterSkeleton minHeight={cardHeight} />
          ) : (
            <WatchlistCard
              item={item}
              minHeight={cardHeight}
              scheduleAttentionCount={getScheduleAttentionCountForItem(item)}
            />
          )}
        </View>
      );
    },
    [cardHeight, columns, getScheduleAttentionCountForItem]
  );

  // Random per visit; memoized so it holds steady while Home re-renders.
  const caughtUpSaying = useMemo(() => pickCaughtUpSaying(), []);
  const hasNothingLeftInMainList =
    !isWatchlistVisualLoading && filteredWatchlist.length === 0 && !hasMoreWatchlist;
  // With groups below the active grid, only its Load more button may grow
  // that grid. FlashList can fire onEndReached while reading the last group,
  // which would insert rows above the reader and move their place.
  const hasWatchlistGroups = rewatchingItems.length > 0 || watchingWithOthersSectionWatchlist.length > 0 ||
    pausedSectionWatchlist.length > 0 || notStartedSectionWatchlist.length > 0;
  const hasNothingOnHome = hasNothingLeftInMainList && !hasWatchlistGroups;
  // Unfiltered feeds still hold caught-up shows, so an empty set means nothing is tracked yet.
  const hasNoTrackedShows = watchlistItems.length === 0;
  const caughtUpEyebrow =
    mediaFilter === "anime" ? "Caught up on anime" : mediaFilter === "tv" ? "Caught up on TV" : "All caught up";

  const wideControls = isWeb && effectiveWidth >= 860;
  const homeControls = (
    <View className={wideControls ? "mb-5 flex-row items-center justify-between gap-8" : ""}>
      <SegmentedControl
        tabs
        className={wideControls ? "w-[360px]" : "mb-2"}
        options={homeModeOptions}
        position={modePosition}
        value={activeTab}
        onValueChange={setHomeMode}
        compact={isCompactHomeLayout}
      />

      <SegmentedControl
        className={wideControls ? "w-[400px]" : "mb-3"}
        options={homeMediaFilterOptions}
        position={mediaPosition}
        value={mediaFilter}
        onValueChange={setMediaFilter}
        compact={isCompactHomeLayout}
      />
    </View>
  );

  const watchlistHeader = (
    <View className="pb-2">
      <PageHeading />
      {homeControls}

      {hasNothingOnHome && hasNoTrackedShows ? (
        <View className="mt-2 items-center rounded-[20px] bg-bg-surface px-6 py-10">
          <Text className="text-lg font-title text-text-primary">
            {mediaFilter === "anime" ? "No active anime" : mediaFilter === "tv" ? "No active TV shows" : "No active shows"}
          </Text>
          <Text className="mt-1 text-center text-sm text-text-secondary">
            Start tracking shows to see them here.
          </Text>
        </View>
      ) : hasNothingLeftInMainList ? (
        <View className="mt-2 rounded-[20px] bg-bg-surface px-5 py-5">
          <Text className="text-[10px] font-black uppercase tracking-[1.8px] text-zinc-500">
            {caughtUpEyebrow}
          </Text>
          <Text
            className={`mt-2 font-display text-white ${isCompactHomeLayout ? "text-xl" : "text-2xl"}`}
          >
            {caughtUpSaying.line}
          </Text>
          <Text className="mt-2 text-sm text-zinc-400">
            <Text className="font-bold text-primary">{caughtUpSaying.source}</Text>
            {" · "}New episodes land here as they air.
          </Text>
        </View>
      ) : null}
    </View>
  );

  const watchlistGroups = !isWatchlistVisualLoading ? (
    <>
      {rewatchingItems.length > 0 ? (
        <WatchlistGroup
          kind="rewatching"
          title="Rewatching"
          {...rewatchingPagination}
          rows={rewatchingRows}
          width={effectiveWidth}
          columns={columns}
          onShowMore={() => setRewatchingVisibleCount((count) => count + secondarySectionPageSize)}
        />
      ) : null}
      {watchingWithOthersSectionWatchlist.length > 0 ? (
        <WatchlistGroup
          kind="shared"
          title="Watching with others"
          {...sharedPagination}
          rows={watchingWithOthersRows}
          width={effectiveWidth}
          columns={columns}
          onShowMore={() => setWatchingWithOthersVisibleCount((count) => count + secondarySectionPageSize)}
        />
      ) : null}
      {pausedSectionWatchlist.length > 0 ? (
        <WatchlistGroup
          kind="paused"
          title={pausedSectionMode === "all_paused" ? "Paused" : "Auto-paused"}
          {...pausedPagination}
          rows={autoPausedRows}
          width={effectiveWidth}
          columns={columns}
          onShowMore={() => setPausedVisibleCount((count) => count + secondarySectionPageSize)}
        />
      ) : null}
      {notStartedSectionWatchlist.length > 0 ? (
        <WatchlistGroup
          kind="queued"
          title="Haven’t started"
          {...notStartedPagination}
          loading={showNotStartedLoader}
          rows={notStartedRows}
          width={effectiveWidth}
          columns={columns}
        />
      ) : null}
    </>
  ) : null;

  const watchlistFooter =
    !isWatchlistVisualLoading && hasMoreWatchlist ? (
      <View className="items-center py-4">
        <Pressable
          accessibilityRole="button"
          className="min-h-12 justify-center rounded-full bg-bg-surface px-5 py-2.5"
          disabled={isLoadingMoreWatchlist}
          onPress={loadMoreWatchlist}
          style={({ pressed }) => ({
            opacity: isLoadingMoreWatchlist ? 0.7 : pressed ? 0.9 : 1,
          })}
        >
          {isLoadingMoreWatchlist ? (
            <BrandLoader compact />
          ) : (
            <Text className="text-[15px] font-title text-zinc-200">Load more</Text>
          )}
        </Pressable>
      </View>
    ) : null;
  const watchlistSettlingFooter =
    !isWatchlistLoading && isWatchlistFilterSettling && showWatchlistPlaceholders ? (
      <View className="gap-3 pt-3">
        <View key="watchlist-skeleton-row-0" className="flex-row gap-3">
          {watchlistTailSkeletonItems.map((item) => (
            <View key={`watchlist-skeleton-${item}`} style={{ flex: 1 / columns }}>
              <TrackedPosterSkeleton minHeight={cardHeight} />
            </View>
          ))}
        </View>
      </View>
    ) : null;

  return (
    <ScreenWrapper
      header={{
        title: "Home",
        showBrandMark: true,
        eyebrow: activeTab === "watchlist" ? "Today" : "Calendar",
        icon: activeTab === "watchlist" ? "sparkles-outline" : "calendar-outline",
        rightLabel: homeHeaderRightLabel,
        className: "mb-3",
      }}
    >
      <WatchlistWidgetSnapshot
        day={todayKey}
        timeZone={watchlistTimeZone}
        airtimeMode={watchlistAirtimeMode}
        items={widgetShows}
        futureRoutes={widgetFutureRoutes}
      />
      <View
        style={{
          flex: 1,
          ...(isWeb && swipeBetweenViews ? { touchAction: "pan-y pinch-zoom" } : {}),
        }}
        onLayout={(e) => {
          watchlistMetrics.current.viewportLength = e.nativeEvent.layout.height;
          setGridWidth(pageGridWidth(e.nativeEvent.layout.width));
        }}
        {...homeSwipeHandlers}
      >
        {gridWidth > 0 ? (
          activeTab === "watchlist" ? (
            isWeb && shouldRenderFullWatchlistSkeleton ? (
              <PageScrollView
                // Same ref as the content view below: React reuses this
                // instance, and react-native-web only applies a ScrollView
                // ref when it mounts.
                ref={homeWatchlistScrollRef}
                className="flex-1"
                contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
                showsVerticalScrollIndicator={false}
              >
                {watchlistHeader}

                <View className="gap-3">
                  {watchlistSkeletonRows.map((row, rowIndex) => (
                    <View key={`watchlist-skeleton-row-${rowIndex}`} className="flex-row gap-3">
                      {row.map((item) => (
                        <View key={`watchlist-skeleton-${item}`} style={{ flex: 1 / columns }}>
                          <TrackedPosterSkeleton minHeight={cardHeight} />
                        </View>
                      ))}
                      {row.length < columns
                        ? Array.from({ length: columns - row.length }, (_, fillerIndex) => (
                            <View
                              key={`watchlist-skeleton-row-${rowIndex}-filler-${fillerIndex}`}
                              style={{ flex: 1 / columns }}
                            />
                          ))
                        : null}
                    </View>
                  ))}
                </View>
              </PageScrollView>
            ) : isWeb ? (
              <PageScrollView
                ref={homeWatchlistScrollRef}
                className="flex-1"
                contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
                showsVerticalScrollIndicator={false}
                onScroll={loadMoreNotStartedSectionNearScrollEnd}
                onContentSizeChange={onWatchlistSizeChange}
                scrollEventThrottle={16}
              >
                {watchlistHeader}

                <View className="gap-3">
                  {displayWatchlistRows.map((row, rowIndex) => (
                    <View key={`watchlist-row-${rowIndex}`} className="flex-row gap-3">
                      {row.map((item) => (
                        <View key={`${item.mediaType}-${item.id}`} style={{ flex: 1 / columns }}>
                          <WatchlistCard
                            item={item}
                            minHeight={cardHeight}
                            scheduleAttentionCount={getScheduleAttentionCountForItem(item)}
                          />
                        </View>
                      ))}
                      {row.length < columns
                        ? Array.from({ length: columns - row.length }, (_, fillerIndex) =>
                            isWatchlistFilterSettling &&
                            showWatchlistPlaceholders &&
                            rowIndex === displayWatchlistRows.length - 1 ? (
                              <View
                                key={`watchlist-skeleton-${watchlistTailSkeletonItems[fillerIndex]}`}
                                style={{ flex: 1 / columns }}
                              >
                                <TrackedPosterSkeleton minHeight={cardHeight} />
                              </View>
                            ) : (
                              <View
                                key={`watchlist-row-${rowIndex}-filler-${fillerIndex}`}
                                style={{ flex: 1 / columns }}
                              />
                            )
                          )
                        : null}
                    </View>
                  ))}
                  {isWatchlistFilterSettling &&
                  showWatchlistPlaceholders &&
                  (displayWatchlistRows.length === 0 ||
                    displayWatchlistRows[displayWatchlistRows.length - 1]?.length === columns) ? (
                    <View key="watchlist-skeleton-row-0" className="flex-row gap-3">
                      {watchlistTailSkeletonItems.map((item) => (
                        <View key={`watchlist-skeleton-${item}`} style={{ flex: 1 / columns }}>
                          <TrackedPosterSkeleton minHeight={cardHeight} />
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>

                {watchlistFooter}
                {watchlistGroups}
              </PageScrollView>
            ) : (
              <FlashList<WatchlistItem | number>
                {...pageListProps}
                key={`watchlist-${columns}`}
                maintainVisibleContentPosition={{ disabled: true }}
                data={shouldRenderFullWatchlistSkeleton ? watchlistSkeletonItems : displayWatchlistItems}
                extraData={displayWatchlistItems}
                keyExtractor={(item) => typeof item === "number" ? `loading-${item}` : `${item.mediaType}-${item.id}`}
                renderItem={renderWatchlistItem}
                numColumns={columns}
                ItemSeparatorComponent={() => <View style={{ height: POSTER_GRID_GAP }} />}
                onScroll={loadMoreNotStartedSectionNearScrollEnd}
                onContentSizeChange={onWatchlistSizeChange}
                onEndReached={shouldRenderFullWatchlistSkeleton || hasWatchlistGroups ? undefined : loadMoreWatchlist}
                onEndReachedThreshold={0.4}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
                ListHeaderComponent={watchlistHeader}
                ListFooterComponent={shouldRenderFullWatchlistSkeleton ? null : (
                  <>
                    {isWatchlistFilterSettling ? watchlistSettlingFooter : watchlistFooter}
                    {watchlistGroups}
                  </>
                )}
              />
            )
          ) : usesMonthCalendarLayout ? (
            <View className="flex-1">
              <PageHeading />
              {homeControls}
              <WebUpcomingCalendar
                monthDate={currentMonthDate}
                calendarDays={webCalendarDays}
                episodesByDate={episodesByDate}
                selectedDateKey={selectedDateKey}
                todayKey={todayKey}
                onSelectDate={(dateKey) => handleSelectCalendarDate(dateKey)}
                onGoToPreviousMonth={goToPreviousMonth}
                onGoToNextMonth={goToNextMonth}
                onGoToToday={goToTodayCalendar}
                onOpenMonthPicker={openMonthPicker}
                isWide={isWideCalendar}
                isLoading={isUpcomingContentLoading}
              />
            </View>
          ) : (
            <PageScrollView
              key="schedule"
              className="flex-1"
              contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
              showsVerticalScrollIndicator={false}
            >
              <PageHeading />
              {homeControls}
              <MobileUpcomingCalendar
                weekStart={currentWeekStart}
                selectedDateKey={selectedDateKey}
                todayKey={todayKey}
                episodesByDate={episodesByDate}
                onSelectDate={handleSelectCalendarDate}
                onGoToPreviousWeek={goToPreviousWeek}
                onGoToNextWeek={goToNextWeek}
                onGoToToday={goToTodayCalendar}
                isLoading={isUpcomingContentLoading}
              />
            </PageScrollView>
          )
        ) : (
          <View className="flex-1 items-center justify-center">
            <BrandLoader />
          </View>
        )}
      </View>

      <MonthPickerModal
        visible={isMonthPickerVisible}
        pickerYear={monthPickerYear}
        selectedMonthDate={currentMonthDate}
        currentMonthDate={todayDate}
        onClose={closeMonthPicker}
        onChangeYear={shiftMonthPickerYear}
        onSelectMonth={selectMonthFromPicker}
        onGoToCurrentMonth={goToCurrentMonthFromPicker}
      />
    </ScreenWrapper>
  );
}

export { HomeScreen as default };
