import { selectionFeedback } from "@/lib/feedback";
import { Field, FieldGroup } from "@/components/Field";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SheetHeader } from "@/components/SheetHeader";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Image,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  type TextInput,
  type ViewStyle,
  View,
  useWindowDimensions,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { Link, router } from "expo-router";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { PosterCardTitle } from "@/components/PosterCardTitle";
import { CountBadge } from "@/components/CountBadge";
import { PosterQuickActions } from "@/components/PosterQuickActions";
import { PAGE_SCROLL_CONTENT_STYLE } from "@/constants/layout";
import { ScreenWrapper, PageBanner, PageHeading, PageScrollView } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { useStableCount } from "@/hooks/use-stable-display-value";
import { toHttpsImageUrl } from "@/lib/image-url";

type TimeBreakdown = {
  months: number;
  days: number;
  hours: number;
  minutes: number;
};

type RailItem = {
  key: string;
  routeId: string | null;
  title: string;
  posterUrl: string | null | undefined;
  meta?: string;
};

type ProfileLibraryEntry = {
  id: string;
  title: string;
  mediaType: "tv" | "anime" | "movie";
  status: "watching" | "paused" | "dropped" | "completed" | "plan_to_watch";
  posterUrl: string | null;
  backdropUrl: string | null;
  overview?: string | null;
  firstAired: string | null;
  tmdbId: number | null;
  anilistId: number | null;
  malId: number | null;
  tvmazeId?: number | null;
  imdbId?: string | null;
  isAutoTracked?: boolean;
  watchedEpisodes?: number;
  totalEpisodes?: number | null;
  progressPercent?: number | null;
  genres?: string[];
  rating?: number | null;
  remainingEpisodes: number | null;
  lastActivityAt: number;
  relationRootAnilistId?: number | null;
  anilistFormat?: string | null;
  animeSeason?: string | null;
  animeSeasonYear?: number | null;
};

type ProfileStats = {
  totalWatchTimeFormatted?: string;
  totalWatchTimeBreakdown?: TimeBreakdown;
  tvWatchTimeFormatted?: string;
  tvWatchTimeBreakdown?: TimeBreakdown;
  animeWatchTimeFormatted?: string;
  animeWatchTimeBreakdown?: TimeBreakdown;
  movieWatchTimeFormatted?: string;
  movieWatchTimeBreakdown?: TimeBreakdown;
  totalEpisodesWatched?: number;
  tvEpisodes?: number;
  animeEpisodes?: number;
  movieCount?: number;
  currentStreak?: number;
  longestStreak?: number;
  completedShows?: number;
  totalTrackedShows?: number;
  statsRebuiltAt?: number | null;
  statsStale?: boolean;
  statsSource?: "cached";
};

function formatCount(value: number) {
  return value.toLocaleString("en-US");
}

function formatStatus(status: string) {
  const normalized = status.trim().toLowerCase();
  if (normalized === "watching") return "Watching";
  if (normalized === "plan_to_watch") return "Plan to Watch";
  const spaced = normalized.replace(/_/g, " ");
  return spaced.slice(0, 1).toUpperCase() + spaced.slice(1);
}

function getRouteId(args: {
  mediaType: "tv" | "anime" | "movie";
  tmdbId?: number | null;
  anilistId?: number | null;
  malId?: number | null;
  tvmazeId?: number | null;
  imdbId?: string | null;
}) {
  if (typeof args.tmdbId === "number" && (args.mediaType === "tv" || args.mediaType === "movie")) {
    return `tmdb:${args.mediaType}:${args.tmdbId}`;
  }
  if (typeof args.anilistId === "number" && args.mediaType === "anime") {
    return `anilist:anime:${args.anilistId}`;
  }
  if (typeof args.malId === "number" && args.mediaType === "anime") {
    return `jikan:anime:${args.malId}`;
  }
  if (typeof args.tvmazeId === "number" && args.mediaType === "tv") {
    return `tvmaze:tv:${args.tvmazeId}`;
  }
  if (typeof args.imdbId === "string" && args.imdbId.trim()) {
    return `imdb:${args.mediaType}:${args.imdbId.trim().toLowerCase()}`;
  }
  return null;
}

const animeSeasonMonthOffsetByName: Record<string, number> = {
  WINTER: 0,
  SPRING: 3,
  SUMMER: 6,
  FALL: 9,
};

const animeFormatWeightByType: Record<string, number> = {
  TV: 0,
  TV_SHORT: 1,
  MOVIE: 2,
  ONA: 3,
  OVA: 4,
  SPECIAL: 5,
  MUSIC: 6,
};

const mainlineAnimeFormats = new Set(["TV", "TV_SHORT"]);

function getAnimeChronologyValue(
  entry: Pick<ProfileLibraryEntry, "firstAired" | "animeSeason" | "animeSeasonYear">
) {
  const firstAired = entry.firstAired?.trim();
  if (firstAired) {
    const directDateMatch = firstAired.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (directDateMatch) {
      const year = Number.parseInt(directDateMatch[1], 10);
      const month = Number.parseInt(directDateMatch[2], 10) - 1;
      const day = Number.parseInt(directDateMatch[3], 10);
      const asDate = Date.UTC(year, month, day);
      if (Number.isFinite(asDate)) {
        return asDate;
      }
    }
  }

  if (typeof entry.animeSeasonYear === "number") {
    const season = entry.animeSeason?.toUpperCase() ?? "";
    const monthOffset = animeSeasonMonthOffsetByName[season] ?? 0;
    return Date.UTC(entry.animeSeasonYear, monthOffset, 1);
  }

  return Number.MAX_SAFE_INTEGER;
}

function getAnimeFormatWeight(entry: Pick<ProfileLibraryEntry, "anilistFormat">) {
  const format = entry.anilistFormat?.toUpperCase();
  if (!format) {
    return 99;
  }
  return animeFormatWeightByType[format] ?? 99;
}

function isMainlineAnime(entry: Pick<ProfileLibraryEntry, "anilistFormat">) {
  const format = entry.anilistFormat?.toUpperCase();
  if (!format) {
    return true;
  }
  return mainlineAnimeFormats.has(format);
}

function selectPrimaryAnimeEntries(entries: ProfileLibraryEntry[]) {
  const grouped = new Map<string, ProfileLibraryEntry[]>();

  for (const entry of entries) {
    const groupKey =
      typeof entry.relationRootAnilistId === "number"
        ? `root:${entry.relationRootAnilistId}`
        : typeof entry.anilistId === "number"
          ? `anilist:${entry.anilistId}`
          : typeof entry.malId === "number"
            ? `mal:${entry.malId}`
            : `show:${entry.id}`;

    const group = grouped.get(groupKey) ?? [];
    group.push(entry);
    grouped.set(groupKey, group);
  }

  const selected: ProfileLibraryEntry[] = [];

  for (const group of grouped.values()) {
    const mainline = group.filter((entry) => isMainlineAnime(entry));
    const pool = mainline.length > 0 ? mainline : group;
    const sorted = [...pool].sort((a, b) => {
      const chronologyA = getAnimeChronologyValue(a);
      const chronologyB = getAnimeChronologyValue(b);
      if (chronologyA !== chronologyB) {
        return chronologyA - chronologyB;
      }

      const formatA = getAnimeFormatWeight(a);
      const formatB = getAnimeFormatWeight(b);
      if (formatA !== formatB) {
        return formatA - formatB;
      }

      if (a.title !== b.title) {
        return a.title.localeCompare(b.title);
      }

      const idA = a.anilistId ?? a.malId ?? Number.MAX_SAFE_INTEGER;
      const idB = b.anilistId ?? b.malId ?? Number.MAX_SAFE_INTEGER;
      return idA - idB;
    });

    if (sorted[0]) {
      selected.push(sorted[0]);
    }
  }

  return selected.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

function SectionHeader({ title, actionHref }: { title: string; actionHref: string }) {
  return (
    <Link href={actionHref} asChild>
      <Pressable
        accessibilityLabel={"Show all " + title}
        className="mb-2 min-h-11 flex-row items-center justify-between gap-2 active:opacity-60"
      >
        <Text accessibilityRole="header" className="min-w-0 shrink text-xl font-display tracking-tight text-white">
          {title}
        </Text>
        <View className="flex-row items-center gap-1">
          <Text className="text-[15px] font-title text-red-400">Show all</Text>
          <Ionicons name="chevron-forward" size={16} color="#f87171" />
        </View>
      </Pressable>
    </Link>
  );
}

const FAVORITES_GAP = 10;

function Favorites({ title, items, isDesktop }: { title: string; items: RailItem[]; isDesktop: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(0);
  const columns = Math.max(2, Math.floor((width + FAVORITES_GAP) / (isDesktop ? 142 : 106)));
  const canExpand = items.length > columns;
  const open = expanded && canExpand;
  if (!items.length) return null;
  return (
    <View className="mt-6" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <Pressable
        accessibilityRole={canExpand ? "button" : "header"}
        accessibilityLabel={`${title}, ${items.length} ${items.length === 1 ? "title" : "titles"}`}
        accessibilityState={canExpand ? { expanded: open } : undefined}
        aria-expanded={canExpand ? open : undefined}
        disabled={!canExpand}
        onPress={() => setExpanded((value) => !value)}
        className="mb-2 min-h-11 flex-row items-center justify-between gap-2 active:opacity-60"
      >
        <View className="min-w-0 shrink flex-row items-center gap-2">
          <Text className="shrink text-xl font-display tracking-tight text-white">{title}</Text>
          <CountBadge count={items.length} />
        </View>
        {canExpand ? (
          <View className="flex-row items-center gap-1">
            <Text className="text-[15px] font-title text-red-400">{open ? "Show less" : "Show all"}</Text>
            <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color="#f87171" />
          </View>
        ) : null}
      </Pressable>
      <PosterRail
        items={items}
        emptyMessage=""
        isDesktop={isDesktop}
        gridWidth={open ? Math.floor((width - (columns - 1) * FAVORITES_GAP) / columns) : undefined}
      />
    </View>
  );
}

function StatsPanelUnified({ stats, isDesktop }: { stats: ProfileStats; isDesktop: boolean }) {
  const isMobile = !isDesktop;
  const completed = stats.completedShows ?? 0;
  const total = stats.totalTrackedShows ?? 0;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

  const mediaMetrics: {
    icon: keyof typeof Ionicons.glyphMap;
    title: string;
    value: string;
    meta: string;
    count: number;
  }[] = [
    {
      icon: "tv-outline",
      title: "TV",
      value: stats.tvWatchTimeFormatted ?? "0min",
      count: stats.tvEpisodes ?? 0,
      meta: `${formatCount(stats.tvEpisodes ?? 0)} eps`,
    },
    {
      icon: "planet-outline",
      title: "Anime",
      value: stats.animeWatchTimeFormatted ?? "0min",
      count: stats.animeEpisodes ?? 0,
      meta: `${formatCount(stats.animeEpisodes ?? 0)} eps`,
    },
    {
      icon: "film-outline",
      title: "Movies",
      value: stats.movieWatchTimeFormatted ?? "0min",
      count: stats.movieCount ?? 0,
      meta: `${formatCount(stats.movieCount ?? 0)} watched`,
    },
  ];

  return (
    <View
      className={
        isDesktop
          ? "flex-row overflow-hidden rounded-[22px] bg-bg-surface"
          : "overflow-hidden rounded-[22px] bg-bg-surface"
      }
    >
      {isDesktop ? (
        <LinearGradient
          colors={["#35191e", "#23191d", "#18181b"]}
          locations={[0, 0.48, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.72, y: 0.72 }}
          style={{ position: "absolute", inset: 0 }}
        />
      ) : null}
      <View style={isDesktop ? { padding: 24, flex: 1, justifyContent: "center" } : { padding: 18 }}>
        {isMobile ? (
          <LinearGradient
            colors={["#35191e", "#21171b", "#18181b"]}
            style={{ position: "absolute", inset: 0 }}
          />
        ) : null}
        <View className="flex-row items-center gap-2">
          <Ionicons name="time-outline" size={18} color="#f87171" />
          <Text className="text-[13px] font-semibold text-zinc-300">Total watch time</Text>
        </View>
        <Text
          className={`${isMobile ? "text-[32px]" : "text-4xl"} mt-1 font-display tracking-tight text-white`}
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {stats.totalWatchTimeFormatted ?? "0min"}
        </Text>
        <View className="mt-4 flex-row flex-wrap items-center justify-between gap-1">
          <Text className="text-sm text-zinc-300">
            {completed} of {total} finished
          </Text>
          <Text className="text-sm font-bold text-zinc-100">{pct}%</Text>
        </View>
        <View className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <View className="h-full rounded-full bg-primary" style={{ width: `${Math.min(pct, 100)}%` }} />
        </View>
      </View>
      <View style={isDesktop ? { flex: 1, paddingHorizontal: 8, paddingVertical: 8, justifyContent: "center" } : undefined}>
        {mediaMetrics
          .filter((metric) => metric.count > 0 || metric.value !== "0min")
          .map((metric, index) => (
            <View
              key={metric.title}
              className={`mx-4 min-h-14 flex-row flex-wrap items-center gap-x-3 gap-y-1 py-2 ${isMobile || index > 0 ? "border-t border-white/10" : ""}`}
            >
              <View className="flex-row items-center gap-2">
                <Ionicons name={metric.icon} size={17} color="#a1a1aa" />
                <Text className="text-[15px] font-title text-text-primary">{metric.title}</Text>
              </View>
              <Text className="text-[13px] text-text-secondary">{metric.meta}</Text>
              <Text
                className="ml-auto text-[15px] font-title text-white"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {metric.value}
              </Text>
            </View>
          ))}
        <View className={`flex-row flex-wrap items-center justify-between gap-2 ${isDesktop ? "mx-4 min-h-14 border-t border-white/10 py-2" : "bg-white/5 px-4 py-3"}`}>
          <View className="flex-row items-center gap-1.5">
            <Ionicons name="flame" size={16} color="#f87171" />
            <Text className="text-sm text-zinc-300">Current streak</Text>
            <Text className="text-sm font-bold text-white">{stats.currentStreak ?? 0}d</Text>
          </View>
          <Text className="text-sm text-zinc-300">
            Best <Text className="font-bold text-white">{stats.longestStreak ?? 0}d</Text>
          </Text>
        </View>
      </View>
    </View>
  );
}

function PosterRail({
  gridWidth,
  items,
  emptyMessage,
  isDesktop,
}: {
  items: RailItem[];
  gridWidth?: number;
  emptyMessage: string;
  isDesktop: boolean;
}) {
  if (items.length === 0) {
    return <Text className="pb-2 text-sm text-text-secondary">{emptyMessage}</Text>;
  }

  const posterWidth = gridWidth ?? (isDesktop ? 132 : 116);
  const posterHeight = Math.round((posterWidth * 3) / 2);

  const cards = items.map((item) => {
    const card = (
      <Pressable
        className="overflow-hidden rounded-2xl bg-bg-surface"
        style={({ pressed }) => (pressed && item.routeId ? { opacity: 0.92 } : undefined)}
        disabled={!item.routeId}
      >
        <View style={{ width: posterWidth, height: posterHeight }}>
          {toHttpsImageUrl(item.posterUrl) ? (
            <Image
              source={{ uri: toHttpsImageUrl(item.posterUrl) }}
              style={{ width: posterWidth, height: posterHeight }}
              resizeMode="cover"
            />
          ) : (
            <View className="h-full w-full items-center justify-center bg-bg-elevated">
              <Ionicons name="image-outline" size={20} color="#71717a" />
            </View>
          )}

          <LinearGradient
            colors={["transparent", "rgba(9,9,11,0.75)", "rgba(9,9,11,0.97)"]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 94 }}
          />

          <View className="absolute bottom-0 left-0 right-0 px-2 pb-2">
            <PosterCardTitle title={item.title} className="text-white" />
            {item.meta ? (
              <Text className="text-xs text-zinc-200" numberOfLines={1}>
                {item.meta}
              </Text>
            ) : null}
          </View>
        </View>
      </Pressable>
    );

    // Native context menus may add siblings next to the trigger. Keep the
    // poster and its menu in one cell so only posters consume grid gaps.
    return (
      <View key={item.key} style={{ width: posterWidth }}>
        {item.routeId ? (
          <PosterQuickActions routeId={item.routeId} title={item.title} tracked>
            {card}
          </PosterQuickActions>
        ) : card}
      </View>
    );
  });
  if (gridWidth) return <View className="flex-row flex-wrap" style={{ gap: FAVORITES_GAP }}>{cards}</View>;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      className="-mx-page-gutter"
      contentContainerStyle={{ gap: FAVORITES_GAP, paddingHorizontal: 16 }}
    >
      {cards}
    </ScrollView>
  );
}

export default function ProfileScreen() {
  const { width } = useWindowDimensions();
  const isDesktop = Platform.OS === "web" && width >= 1024;

  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [draftUsername, setDraftUsername] = useState("");
  const bioInput = useRef<TextInput>(null);
  const bannerInput = useRef<TextInput>(null);
  const [draftBio, setDraftBio] = useState("");
  const [draftAvatarUrl, setDraftAvatarUrl] = useState("");
  const [draftBannerUrl, setDraftBannerUrl] = useState("");
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);
  const [shouldLoadHeavySections, setShouldLoadHeavySections] = useState(false);
  const [visibleRailCount, setVisibleRailCount] = useState(8);
  const [isLoadingMoreRails, setIsLoadingMoreRails] = useState(false);
  const canLoadMoreFromEdgeRef = useRef(true);
  const loadMoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredLoadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const profileSummary = useQuery(api.stats.getUserProfileSummary);
  const stats = useQuery(api.stats.getUserStats, shouldLoadHeavySections ? {} : "skip");
  const favorites = useQuery(api.stats.getUserFavorites, shouldLoadHeavySections ? { limit: 60 } : "skip");
  const lists = useQuery(api.lists.getUserLists, shouldLoadHeavySections ? {} : "skip");
  const library = useQuery(api.shows.getLibrary, shouldLoadHeavySections ? {} : "skip");
  const upsertUserProfile = useMutation(api.stats.upsertUserProfile);
  const requestUserStatsRebuild = useMutation(api.stats.requestUserStatsRebuild);
  const requestedStatsRebuildRef = useRef<string | null>(null);

  // Stats come from a cache rebuilt in the background. Ask once per missing or stale version;
  // the query updates on its own when the rebuild writes.
  useEffect(() => {
    if (stats === undefined || (stats !== null && !stats.statsStale)) return;
    const version = stats === null ? "missing" : `stale:${stats.statsRebuiltAt}`;
    if (requestedStatsRebuildRef.current === version) return;
    requestedStatsRebuildRef.current = version;
    void requestUserStatsRebuild().catch((error) => {
      console.error("Failed to request a stats rebuild", error);
    });
  }, [requestUserStatsRebuild, stats]);

  const isInitialLoading = profileSummary === undefined;
  const showInitialLoading = useDelayedLoading(isInitialLoading);
  const isHeavySectionsLoading =
    shouldLoadHeavySections &&
    (stats === undefined || favorites === undefined || lists === undefined || library === undefined);
  const profileIdentity = stats ?? profileSummary;

  const favoriteEntries = useMemo(() => favorites ?? [], [favorites]);
  const libraryEntries = useMemo(() => library ?? [], [library]);
  const primaryAnimeLibraryEntries = useMemo(
    () => selectPrimaryAnimeEntries(libraryEntries.filter((entry) => entry.mediaType === "anime")),
    [libraryEntries]
  );

  const heroBackdrop =
    profileIdentity?.bannerUrl ??
    libraryEntries.find((entry) => typeof entry.backdropUrl === "string" && entry.backdropUrl.length > 0)
      ?.backdropUrl ??
    null;
  const heroBackdropUrl = toHttpsImageUrl(heroBackdrop);
  const avatarUrl = toHttpsImageUrl(profileIdentity?.avatarUrl);

  const favoriteTvRailItems = useMemo<RailItem[]>(
    () =>
      favoriteEntries
        .filter((entry) => entry.mediaType === "tv")
        .map((entry) => ({
          key: `fav-tv-${String(entry.id)}`,
          routeId: getRouteId({
            mediaType: entry.mediaType,
            tmdbId: entry.tmdbId,
            anilistId: entry.anilistId,
            malId: entry.malId,
          }),
          title: entry.title,
          posterUrl: entry.posterUrl,
        })),
    [favoriteEntries]
  );

  const favoriteAnimeRailItems = useMemo<RailItem[]>(
    () =>
      favoriteEntries
        .filter((entry) => entry.mediaType === "anime")
        .map((entry) => ({
          key: `fav-anime-${String(entry.id)}`,
          routeId: getRouteId({
            mediaType: entry.mediaType,
            tmdbId: entry.tmdbId,
            anilistId: entry.anilistId,
            malId: entry.malId,
          }),
          title: entry.title,
          posterUrl: entry.posterUrl,
        })),
    [favoriteEntries]
  );

  const favoriteMovieRailItems = useMemo<RailItem[]>(
    () =>
      favoriteEntries
        .filter((entry) => entry.mediaType === "movie")
        .map((entry) => ({
          key: `fav-movie-${String(entry.id)}`,
          routeId: getRouteId({
            mediaType: entry.mediaType,
            tmdbId: entry.tmdbId,
            anilistId: entry.anilistId,
            malId: entry.malId,
          }),
          title: entry.title,
          posterUrl: entry.posterUrl,
        })),
    [favoriteEntries]
  );

  const activeTvRailItems = useMemo<RailItem[]>(
    () =>
      libraryEntries
        .filter((entry) => entry.mediaType === "tv")
        .map((entry) => ({
          key: `active-tv-${entry.id ?? entry.title}`,
          routeId: getRouteId({
            mediaType: entry.mediaType,
            tmdbId: entry.tmdbId,
            anilistId: entry.anilistId,
            malId: entry.malId,
            tvmazeId: entry.tvmazeId,
            imdbId: entry.imdbId,
          }),
          title: entry.title,
          posterUrl: entry.posterUrl,
          meta:
            typeof entry.remainingEpisodes === "number" && entry.remainingEpisodes > 0
              ? `${entry.remainingEpisodes} left`
              : formatStatus(entry.status),
        })),
    [libraryEntries]
  );

  const activeAnimeRailItems = useMemo<RailItem[]>(
    () =>
      primaryAnimeLibraryEntries.map((entry) => ({
        key: `active-anime-${entry.id ?? entry.title}`,
        routeId: getRouteId({
          mediaType: entry.mediaType,
          tmdbId: entry.tmdbId,
          anilistId: entry.anilistId,
          malId: entry.malId,
          tvmazeId: entry.tvmazeId,
          imdbId: entry.imdbId,
        }),
        title: entry.title,
        posterUrl: entry.posterUrl,
        meta:
          typeof entry.remainingEpisodes === "number" && entry.remainingEpisodes > 0
            ? `${entry.remainingEpisodes} left`
            : formatStatus(entry.status),
      })),
    [primaryAnimeLibraryEntries]
  );

  const activeMovieRailItems = useMemo<RailItem[]>(
    () =>
      libraryEntries
        .filter((entry) => entry.mediaType === "movie")
        .map((entry) => ({
          key: `active-movie-${entry.id ?? entry.title}`,
          routeId: getRouteId({
            mediaType: entry.mediaType,
            tmdbId: entry.tmdbId,
            anilistId: entry.anilistId,
            malId: entry.malId,
            tvmazeId: entry.tvmazeId,
            imdbId: entry.imdbId,
          }),
          title: entry.title,
          posterUrl: entry.posterUrl,
          meta: formatStatus(entry.status),
        })),
    [libraryEntries]
  );
  const stableListCount = useStableCount(lists?.length, "profile-lists", isHeavySectionsLoading);
  const railPageSize = isDesktop ? 14 : 8;
  const activeRailVisibleCount = Math.max(visibleRailCount, 40);

  const hasMoreRails =
    (lists?.length ?? 0) > visibleRailCount ||
    activeTvRailItems.length > activeRailVisibleCount ||
    activeAnimeRailItems.length > activeRailVisibleCount ||
    activeMovieRailItems.length > activeRailVisibleCount;

  const visibleLists = useMemo(() => (lists ?? []).slice(0, visibleRailCount), [lists, visibleRailCount]);
  const visibleActiveTvRailItems = useMemo(
    () => activeTvRailItems.slice(0, activeRailVisibleCount),
    [activeTvRailItems, activeRailVisibleCount]
  );
  const visibleActiveAnimeRailItems = useMemo(
    () => activeAnimeRailItems.slice(0, activeRailVisibleCount),
    [activeAnimeRailItems, activeRailVisibleCount]
  );
  const visibleMovieRailItems = useMemo(
    () => activeMovieRailItems.slice(0, activeRailVisibleCount),
    [activeMovieRailItems, activeRailVisibleCount]
  );

  useEffect(() => {
    setVisibleRailCount((current) => Math.max(current, railPageSize));
    setIsLoadingMoreRails(false);
    canLoadMoreFromEdgeRef.current = true;
  }, [railPageSize]);

  useEffect(() => {
    deferredLoadTimerRef.current = setTimeout(() => {
      setShouldLoadHeavySections(true);
    }, 180);

    return () => {
      if (deferredLoadTimerRef.current) {
        clearTimeout(deferredLoadTimerRef.current);
      }
      if (loadMoreTimerRef.current) {
        clearTimeout(loadMoreTimerRef.current);
      }
    };
  }, []);

  const loadMoreRails = useCallback(() => {
    if (!hasMoreRails || isLoadingMoreRails || isInitialLoading || isHeavySectionsLoading) {
      return;
    }

    setIsLoadingMoreRails(true);
    loadMoreTimerRef.current = setTimeout(() => {
      setVisibleRailCount((count) => count + railPageSize);
      setIsLoadingMoreRails(false);
    }, 120);
  }, [hasMoreRails, isHeavySectionsLoading, isInitialLoading, isLoadingMoreRails, railPageSize]);

  const onProfileScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = event.nativeEvent.contentOffset.y;
      const viewportHeight = event.nativeEvent.layoutMeasurement.height;
      const contentHeight = event.nativeEvent.contentSize.height;
      const distanceFromBottom = contentHeight - (y + viewportHeight);

      if (distanceFromBottom > 320) {
        canLoadMoreFromEdgeRef.current = true;
      }

      if (
        distanceFromBottom <= 180 &&
        canLoadMoreFromEdgeRef.current &&
        !isLoadingMoreRails &&
        !isInitialLoading &&
        !isHeavySectionsLoading
      ) {
        canLoadMoreFromEdgeRef.current = false;
        loadMoreRails();
      }
    },
    [isHeavySectionsLoading, isInitialLoading, isLoadingMoreRails, loadMoreRails]
  );

  const openProfileEditor = () => {
    setDraftUsername(profileIdentity?.username ?? "");
    setDraftBio(profileIdentity?.bio ?? "");
    setDraftAvatarUrl(profileIdentity?.avatarUrl ?? "");
    setDraftBannerUrl(profileIdentity?.bannerUrl ?? "");
    setProfileError(null);
    setProfileSuccess(null);
    setIsEditingProfile(true);
  };

  const profileChanged =
    draftUsername !== (profileIdentity?.username ?? "") ||
    draftBio !== (profileIdentity?.bio ?? "") ||
    draftAvatarUrl !== (profileIdentity?.avatarUrl ?? "") ||
    draftBannerUrl !== (profileIdentity?.bannerUrl ?? "");

  const closeProfileEditor = () => {
    if (isSavingProfile) return;
    const discard = () => {
      setIsEditingProfile(false);
      setProfileError(null);
    };
    if (!profileChanged) return discard();
    if (Platform.OS === "web") {
      if (window.confirm("Discard your profile changes?")) discard();
    } else {
      Alert.alert("Discard your profile changes?", undefined, [
        { text: "Keep editing", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: discard },
      ]);
    }
  };

  const handleSaveProfile = async () => {
    const username = draftUsername.trim();
    if (!username) {
      setProfileError("Username is required.");
      return;
    }

    setProfileError(null);
    setProfileSuccess(null);
    setIsSavingProfile(true);

    try {
      await upsertUserProfile({
        username,
        bio: draftBio,
        avatarUrl: draftAvatarUrl,
        bannerUrl: draftBannerUrl,
      });
      selectionFeedback();
      setProfileSuccess("Profile updated.");
      setIsEditingProfile(false);
    } catch (error) {
      console.error("Failed to update profile", error);
      const errorMessage = error instanceof Error ? error.message : String(error ?? "");
      if (errorMessage.includes("Could not find public function")) {
        setProfileError(
          "Profile update is not loaded in Convex yet. Run npx convex dev (or restart it) and try again."
        );
      } else {
        setProfileError("Could not save profile changes.");
      }
    } finally {
      setIsSavingProfile(false);
    }
  };

  if (isInitialLoading) {
    return (
      <ScreenWrapper>
        <View className="flex-1 items-center justify-center">
          {showInitialLoading ? <BrandLoader /> : null}
        </View>
      </ScreenWrapper>
    );
  }

  return (
    <ScreenWrapper
      contentClassName="px-0"
      header={{
        title: "Profile",
        eyebrow: "Account",
        icon: "person-outline",
        iosAction: {
          type: "button",
          label: "Settings",
          icon: { type: "sfSymbol", name: "gearshape" },
          onPress: () => router.push("/profile/settings"),
        },
        rightSlot: (
          <Link href="/profile/settings" asChild>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Settings"
              className="h-11 w-11 items-center justify-center rounded-full bg-bg-surface active:opacity-70"
            >
              <Ionicons name="settings-outline" size={22} color="#fafafa" />
            </Pressable>
          </Link>
        ),
      }}
    >
      <PageScrollView
        className="flex-1"
        style={Platform.OS === "web" && !isDesktop ? { overscrollBehaviorY: "none" } as ViewStyle : undefined}
        contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
        showsVerticalScrollIndicator={false}
        onScroll={onProfileScroll}
      >
        <PageBanner height={198}>
          {heroBackdropUrl ? (
            <View className={isDesktop ? "absolute top-0 h-full w-full max-w-[920px] self-center" : "absolute inset-0"}>
              <Image source={{ uri: heroBackdropUrl }} className="absolute inset-0" resizeMode="cover" />
              {isDesktop ? (
                <LinearGradient
                  colors={["#23171b", "#23171b00", "#23171b00", "#23171b"]}
                  locations={[0, 0.28, 0.72, 1]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={{ flex: 1 }}
                />
              ) : null}
            </View>
          ) : null}
          <LinearGradient
            colors={heroBackdropUrl ? ["#09090bc4", "#09090b22", "#09090b99"] : ["#47151e", "#18181b"]}
            style={{ flex: 1 }}
          />
          {isDesktop ? (
            <View className="absolute inset-x-0 top-4 px-page-gutter">
              <PageHeading />
            </View>
          ) : null}
        </PageBanner>

        <View
          className="-mt-6 rounded-t-[28px] bg-bg-base px-page-gutter"
          style={{ borderCurve: "continuous" }}
        >
          <View className="-mt-8 flex-row items-end justify-between">
            <View className="h-[88px] w-[88px] items-center justify-center overflow-hidden rounded-full border-4 border-bg-base bg-bg-elevated">
              {avatarUrl ? (
                <Image source={{ uri: avatarUrl }} className="h-full w-full" resizeMode="cover" />
              ) : (
                <Ionicons name="person" size={36} color="#a1a1aa" />
              )}
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={openProfileEditor}
              className="min-h-11 flex-row items-center gap-2 rounded-full bg-bg-surface px-4 active:bg-bg-elevated"
            >
              <Ionicons name="pencil" size={15} color="#d4d4d8" />
              <Text className="text-sm font-semibold text-white">Edit profile</Text>
            </Pressable>
          </View>
          <Text className="mt-2 text-2xl font-display tracking-tight text-white">
            {profileIdentity?.username || "ShowTracker User"}
          </Text>
          {profileIdentity?.bio ? (
            <Text className="mt-1 text-[15px] leading-5 text-zinc-300">{profileIdentity.bio}</Text>
          ) : null}

          {!isEditingProfile && profileSuccess ? (
            <Text className="mt-3 text-sm text-success">{profileSuccess}</Text>
          ) : null}

          <View className="mt-5">
            {stats?.statsStale ? (
              <Text className="mb-3 text-xs text-text-muted">Updating with your latest activity...</Text>
            ) : null}
            {stats ? (
              <StatsPanelUnified stats={stats} isDesktop={isDesktop} />
            ) : (
              <View className="items-center justify-center rounded-2xl border border-border-default bg-bg-surface py-8">
                <BrandLoader compact />
                <Text className="mt-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {stats === null ? "Calculating your stats" : "Loading detailed stats"}
                </Text>
              </View>
            )}
          </View>

          {isHeavySectionsLoading ? (
            <View className="mt-6 items-center justify-center rounded-xl border border-border-default bg-bg-surface py-5">
              <BrandLoader compact />
              <Text className="mt-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
                Loading library sections
              </Text>
            </View>
          ) : null}

          <View className="mt-4">
            <View className="mb-2 flex-row items-center justify-between">
              <View className="flex-row items-center gap-2">
                <Text accessibilityRole="header" className="text-xl font-display text-white">Lists</Text>
                {stableListCount ? <CountBadge count={stableListCount} /> : null}
              </View>
              <Link href="/list/create" asChild>
                <Pressable
                  className="min-h-11 flex-row items-center gap-1 active:opacity-60"
                  accessibilityLabel="New list"
                >
                  <Ionicons name="add" size={20} color="#f87171" />
                  <Text className="text-[15px] font-title text-red-400">New list</Text>
                </Pressable>
              </Link>
            </View>
            {lists?.length ? (
              <View className="overflow-hidden rounded-[20px] bg-bg-surface">
                {visibleLists.map((list, index) => (
                  <Link key={String(list.id)} href={`/list/${list.id}`} asChild>
                    <Pressable
                      className={`min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-bg-elevated ${index ? "border-t border-white/10" : ""}`}
                    >
                      <Ionicons name="list-outline" size={21} color="#f87171" />
                      <Text className="min-w-0 flex-1 text-base font-title text-white" numberOfLines={2}>
                        {list.name}
                      </Text>
                      <Text className="text-sm text-text-secondary">{list.itemCount}</Text>
                      <Ionicons name="chevron-forward" size={17} color="#a1a1aa" />
                    </Pressable>
                  </Link>
                ))}
              </View>
            ) : (
              <Text className="text-sm text-text-secondary">
                Group shows and movies into your own collections.
              </Text>
            )}
          </View>

          <Favorites title="Favorite TV" items={favoriteTvRailItems} isDesktop={isDesktop} />
          <Favorites title="Favorite Anime" items={favoriteAnimeRailItems} isDesktop={isDesktop} />
          <Favorites title="Favorite Movies" items={favoriteMovieRailItems} isDesktop={isDesktop} />

          <View className="mt-6">
            <SectionHeader title="TV Shows" actionHref="/library?media=tv" />
            <PosterRail
              items={visibleActiveTvRailItems}
              emptyMessage="Track a TV show to see it here"
              isDesktop={isDesktop}
            />
          </View>

          <View className="mt-6">
            <SectionHeader title="Anime" actionHref="/library?media=anime" />
            <PosterRail
              items={visibleActiveAnimeRailItems}
              emptyMessage="Track an anime to see it here"
              isDesktop={isDesktop}
            />
          </View>

          <View className="mt-6">
            <SectionHeader title="Movies" actionHref="/library?media=movie" />
            <PosterRail
              items={visibleMovieRailItems}
              emptyMessage="Add movies to your library to see them here"
              isDesktop={isDesktop}
            />
          </View>

          {isLoadingMoreRails ? (
            <View className="items-center py-2">
              <BrandLoader compact />
            </View>
          ) : null}
        </View>
      </PageScrollView>

      <Sheet
        visible={isEditingProfile}
        onClose={closeProfileEditor}
        label="Edit profile details"
        dismissible={!isSavingProfile}
        avoidKeyboard
      >
        <SheetHeader
          title="Edit profile"
          onClose={closeProfileEditor}
          closeLabel="Close profile editor"
          actionLabel={isSavingProfile ? "Saving…" : "Save"}
          onAction={handleSaveProfile}
          actionDisabled={isSavingProfile || !profileChanged || !draftUsername.trim()}
        />
        <SheetScrollView
          className="shrink"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          <View className="gap-4 px-dialog-gutter pb-6 pt-2">
            <FieldGroup>
              <Field
                label="Username"
                value={draftUsername}
                onChangeText={setDraftUsername}
                editable={!isSavingProfile}
                maxLength={32}
                placeholder="Your username"
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => bioInput.current?.focus()}
              />
              <Field
                divider
                ref={bioInput}
                label="Bio"
                hint={draftBio.length + "/280"}
                value={draftBio}
                onChangeText={setDraftBio}
                editable={!isSavingProfile}
                maxLength={280}
                placeholder="Short bio"
                multiline
              />
            </FieldGroup>
            <FieldGroup>
              <Field
                label="Avatar URL"
                value={draftAvatarUrl}
                onChangeText={setDraftAvatarUrl}
                editable={!isSavingProfile}
                placeholder="https://…"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => bannerInput.current?.focus()}
              />
              <Field
                divider
                ref={bannerInput}
                label="Banner URL"
                value={draftBannerUrl}
                onChangeText={setDraftBannerUrl}
                editable={!isSavingProfile}
                placeholder="https://…"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="done"
              />
            </FieldGroup>
            {profileError ? (
              <Text accessibilityRole="alert" className="text-sm text-red-400">
                {profileError}
              </Text>
            ) : null}
          </View>
        </SheetScrollView>
      </Sheet>
    </ScreenWrapper>
  );
}
