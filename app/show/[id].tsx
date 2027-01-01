import { useDrawerBottomInset } from "@/components/DialogBackdrop";
import { EpisodeListingPanel } from "@/components/EpisodeListingPanel";
import { dueListings, receiptFor } from "@/lib/tracking/release-matching";
import { includeVerifiedSeasons, includeVerifiedShow, mergeVerifiedSeason } from "@/lib/tracking/listing-checklist";
import { IncompleteClearError, runFranchiseClear } from "@/lib/clear-until-done";
import { applyConfirmedRelease } from "@/lib/tracking/confirmed-release";
import { changedLoadedSeasons } from "@/lib/tracking/changed-seasons";
import { applySeasonAirtimes, canIncludeInBulk, countEligibleWatched, countsInDetail, datedEpisodes, detailAvailability, localReleaseDay, localWatchHoldEnd, omittedTimedWatches, watchExclusions } from "@/lib/tracking/detail-release";
import { confirmedRange, isEpisodeAtOrAfter, parseEpisodeKey } from "@/lib/tracking/episode-order";
import {
  isSeasonCompletedWithBackfill,
  parseEpisodeAirDate,
} from "@/lib/show-detail-helpers";
import { findUnloadedRailSeason } from "@/lib/tracking/rail-season";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import {
  AppState,
  Platform,
  Pressable,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Link, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useAction, useConvex, useConvexAuth, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@/convex/_generated/api";
import { PAGE_SCROLL_CONTENT_STYLE } from "@/constants/layout";
import { ScreenWrapper } from "@/components/ScreenWrapper";
import { BrandLoader } from "@/components/BrandLoader";
import { getProgressTone } from "@/lib/progress-tone";
import { Badge } from "@/components/Badge";
import { ProgressBar } from "@/components/ProgressBar";
import { OverlayDetailFrame } from "@/components/OverlayDetailFrame";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { TrackingOptions } from "@/components/TrackingOptions";
import { SheetHeader } from "@/components/SheetHeader";
import { selectionFeedback } from "@/lib/feedback";
import { DetailTitleBar, useDetailTitle } from "@/components/DetailTitle";
import { WatchCheck } from "@/components/WatchCheck";
import { TITLE_BAR_HEIGHT } from "@/components/ScrollEdge";
import { ShowHeader } from "@/components/ShowHeader";
import { DetailTrailerButton, TrailerViewer } from "@/components/trailers/TrailerViewer";
import { useTitleTrailer } from "@/hooks/use-title-trailer";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { ShowActionBar } from "@/components/ShowActionBar";
import { Pulse } from "@/components/Pulse";
import { libraryAction } from "@/lib/library-action";
import { showNotice } from "@/components/Notice";
import { ShareModal } from "@/components/sharing/ShareModal";
import { toShareShow, type ShareCollection } from "@/lib/sharing/types";
import { useBroughtBackElsewhere, useLibraryChanges } from "@/hooks/use-library-changes";
import { useAverageRuntime } from "@/hooks/use-average-runtime";
import { DEFAULTS } from "@/lib/metadata-utils";
import { confirmTrackingChange } from "@/lib/tracking-feedback";
import { countRewatchScope, readRewatchRun, rewatchPassLabel, seasonsAround, skippedInRewatch, type RewatchStart } from "@/lib/tracking/home-rewatch";
import type { EpisodeSwipeAction, SwipeWatchSnapshot } from "@/components/SwipeableEpisodeCard";
import { SeasonAccordion } from "@/components/SeasonAccordion";
import {
  ContinueTrackingRail,
  type ContinueTrackingRailItem,
} from "@/components/ContinueTrackingRail";
import { RelatedHeading, RelatedPosterCard, RelatedRail, RelatedTitlesSection } from "@/components/RelatedTitlesSection";
import { AddToListModal } from "@/components/AddToListModal";
import { EpisodeDrawer } from "@/components/episode/EpisodeDrawer";
import { SheetDepthContext } from "@/components/sheetLayout";
import { ShowDetailsTabs } from "@/components/ShowDetailsTabs";
import { ArtViewer, type ArtSession } from "@/components/media/ArtViewer";
import { MediaTab } from "@/components/media/MediaTab";
import type { SceneProgress } from "@/components/media/StillsPanel";
import { episodeKeyOf, episodeNeighbors, isSavedAsWatched, type ProgressStatus } from "@/lib/episodes/details";
import { hasMedia } from "@/lib/media/select";
import type { GalleryVideo } from "@/lib/media/types";
import type { TrailerFeedItem } from "@/lib/trailers/types";
import {
  getAniListAnimeRelations,
  getAniListCredits,
  getAniListMediaById,
  getAniListMediaByMalId,
  type AniListRelatedShow,
} from "@/lib/api/anilist";
import {
  EMPTY_SHOW_CREDITS,
  normalizeTmdbCredits,
  type ShowCredits,
} from "@/lib/api/credits";
import {
  getJikanAnime,
  getJikanAnimeEpisodes,
  getJikanAnimeEpisodesPage,
} from "@/lib/api/jikan";
import {
  normalizeTmdbSeason,
  normalizeTmdbShowDetails,
  normalizeTvMazeSeasons,
  normalizeTvMazeShow,
} from "@/lib/api/normalize";
import {
  findTmdbByImdbId,
  getTmdbSeasonDetails,
  getTmdbShowDetails,
} from "@/lib/api/tmdb";
import {
  getTvMazeCredits,
  getTvMazeShow,
  getTvMazeShowEpisodes,
  lookupTvMazeShowByImdb,
} from "@/lib/api/tvmaze";
import type {
  NormalizedEpisode,
  NormalizedSeason,
  NormalizedShow,
} from "@/lib/api/types";
import type { RelationTone } from "@/lib/recommendations/franchise";
import type { UserTrackingStatus } from "@/lib/filters/tracking-filters";
import { createShowRouteId, parseShowRouteId } from "@/lib/show-route";
import { SeasonUnavailableError, findPreviousUnwatchedEpisodes, loadSeasonKeysTogether, shareInFlight } from "@/lib/show-seasons";
import { isTrackingStatusSelectionUnchanged } from "@/lib/watching-with-others";
import { Ionicons } from "@expo/vector-icons";

type SeasonLoadState = Record<number, boolean>;
type SeasonErrorState = Record<number, string | null>;
type EpisodePendingState = Record<string, boolean>;
type SeasonActionState = Record<number, boolean>;
type SeasonWatchedKeyErrorState = Record<number, string | null>;
type ShowTrackingStatus = UserTrackingStatus;

type RelatedAnimeEntry = {
  title: string;
  posterUrl: string | null;
  firstAired: string | null;
  anilistId: number | null;
  malId: number | null;
  anilistFormat: string | null;
  status: "watching" | "paused" | "dropped" | "completed" | "plan_to_watch" | null;
  isInWatchlist: boolean;
  isAutoTracked: boolean;
  animeSeason: string | null;
  animeSeasonYear: number | null;
  relationType: string | null;
};

type NextSeasonPrompt = {
  completedSeasonNumber: number;
  completedSeasonName: string;
  nextTitle: string;
  nextRouteId: string;
};

type PreviousEpisodesPrompt = {
  episode: NormalizedEpisode;
  missingEpisodes: NormalizedEpisode[];
  completedSeasonName: string;
  shouldPromptNextSeason: boolean;
  /** The earlier ones were skipped in the rewatch on Home. They were all watched before. */
  rewatch?: { startedAt: number };
};

type AnimeHomeRelationMode = "core_only" | "all_relations";
type AnimeCompletionBehavior =
  | "ask_every_time"
  | "auto_open_next"
  | "auto_pause_others_keep_next";

const TERMINAL_SHOW_LIFECYCLE_STATUSES = new Set([
  "ended",
  "finished",
  "finished airing",
  "completed",
  "complete",
  "released",
  "canceled",
  "cancelled",
]);
const FULL_JIKAN_EPISODE_PAGE_BUDGET = 100;
const FIRST_EPISODE_PAGE = 1;
const FRANCHISE_AUTO_SYNC_FRESH_MS = 1000 * 60 * 60 * 24 * 30;
const CAUGHT_UP_LINES = [
  { text: "And now my watch is ended.", credit: "Game of Thrones" },
  { text: "That's all. The rest is confetti.", credit: "Nell Crain" },
  { text: "Then our business here is finished.", credit: "Gus Fring" },
  { text: "That's it.", credit: "Gus Fring" },
  { text: "Just like that.", credit: "Gus Fring" },
  { text: "It's finished, okay?", credit: "Emmit Stussy" },
  { text: "I'm done.", credit: "Walter White" },
  { text: "Because of you, there will be a tomorrow.", credit: "Wu" },
  { text: "And if we did it once, we can do it again!", credit: "Goliath" },
  { text: "They're final, yet festival.", credit: "Lexi Carter" },
  { text: "All's well that ends well.", credit: "Star Trek" },
  { text: "The work is done.", credit: "The Lord of the Rings" },
  { text: "There and back again.", credit: "Bilbo Baggins" },
  { text: "We're all stories in the end.", credit: "The Doctor" },
  { text: "Everybody lives!", credit: "The Doctor" },
  { text: "It is over.", credit: "Obi-Wan Kenobi" },
  { text: "We did it.", credit: "Dora" },
  { text: "Mission accomplished.", credit: "Kim Possible" },
  { text: "The deed is done.", credit: "Macbeth" },
  { text: "All good things...", credit: "Star Trek" },
];

function shouldRefreshFullAnimeEpisodes(
  page1HasNext: boolean,
  totalEpisodes: number | null | undefined,
  loadedEpisodes: NormalizedEpisode[]
) {
  return (
    page1HasNext ||
    (typeof totalEpisodes === "number" && loadedEpisodes.length < totalEpisodes)
  );
}

function isValidAnimeHomeRelationMode(value: unknown): value is AnimeHomeRelationMode {
  return value === "core_only" || value === "all_relations";
}

function isValidAnimeCompletionBehavior(value: unknown): value is AnimeCompletionBehavior {
  return (
    value === "ask_every_time" ||
    value === "auto_open_next" ||
    value === "auto_pause_others_keep_next"
  );
}

function shouldAutoCompleteShow(
  show: Pick<NormalizedShow, "mediaType" | "status" | "totalEpisodes">,
  watchedEpisodes: number
) {
  if (show.mediaType === "movie") {
    return watchedEpisodes > 0;
  }

  if (
    typeof show.totalEpisodes !== "number" ||
    !Number.isFinite(show.totalEpisodes) ||
    show.totalEpisodes <= 0
  ) {
    return false;
  }

  if (watchedEpisodes < show.totalEpisodes) {
    return false;
  }

  const normalizedStatus = show.status?.trim().toLowerCase();
  return normalizedStatus ? TERMINAL_SHOW_LIFECYCLE_STATUSES.has(normalizedStatus) : false;
}

function hashString(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function getCaughtUpLine(showId: string, date = new Date()) {
  const dayKey = date.toISOString().slice(0, 10);
  const index = hashString(`${showId}:${dayKey}`) % CAUGHT_UP_LINES.length;
  return CAUGHT_UP_LINES[index];
}

function normalizePositiveEpisodeCount(value?: number | null) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return Math.floor(value);
}

const ANIME_SETTINGS_UPDATE_TIMEOUT_MS = 12000;

type WatchActionTarget =
  | { kind: "movie"; title: string; subtitle: string }
  | {
      kind: "episode";
      title: string;
      subtitle: string;
      episode: NormalizedEpisode;
      laterWatchedCount: number;
      keepEpisodeKeys: string[];
      // The checked episodes this dialog was opened for.
      confirmedEpisodeKeys: string[];
      // Opened from the Unwatch swipe, so Rewatch is not offered.
      unwatchOnly: boolean;
      // The watch state when this sheet opened, so stale actions cannot touch a newer watch.
      expectedWatchCount?: number;
      expectedWatchedAt?: number;
    }
  | {
      kind: "season";
      title: string;
      subtitle: string;
      season: NormalizedSeason;
      releasedEpisodes: NormalizedEpisode[];
      keepEpisodeKeys: string[];
      rewatchGuard?: { onlyPendingInRewatch: true; expectedStartedAt: number };
    }
  | {
      kind: "show";
      listingWatches?: { tvmazeId: number; episodeId: number; watchedAt: number }[];
      title: string;
      subtitle: string;
      releasedEpisodes: NormalizedEpisode[];
      keepEpisodeKeys: string[];
      rewatchGuard?: { onlyPendingInRewatch: true; expectedStartedAt: number };
    };

const seriesTrackingStatusOptions: {
  value: ShowTrackingStatus;
  label: string;
  description: string;
}[] = [
  {
    value: "watching",
    label: "Watching",
    description: "Actively progressing through episodes",
  },
  {
    value: "plan_to_watch",
    label: "Haven't started",
    description: "On Home until you watch the first episode",
  },
  {
    value: "paused",
    label: "Paused",
    description: "On hold for now",
  },
  {
    value: "dropped",
    label: "Dropped",
    description: "No longer watching",
  },
  {
    value: "completed",
    label: "Completed",
    description: "Finished the entire title",
  },
];

const movieTrackingStatusOptions: {
  value: ShowTrackingStatus;
  label: string;
  description: string;
}[] = [
  {
    value: "plan_to_watch",
    label: "Planned",
    description: "Saved for later",
  },
  {
    value: "completed",
    label: "Watched",
    description: "Already watched this movie",
  },
  {
    value: "dropped",
    label: "Dropped",
    description: "No longer in your movie queue",
  },
];

function createSeasonPlaceholders(
  count: number,
  seasonSummaries?: {
    season_number: number;
    name?: string;
    episode_count?: number;
  }[]
) {
  if (seasonSummaries?.length) {
    const normalized = seasonSummaries
      .filter((season) => season.season_number > 0)
      .sort((a, b) => a.season_number - b.season_number)
      .map((season) => ({
        seasonNumber: season.season_number,
        name: season.name ?? `Season ${season.season_number}`,
        episodeCount: season.episode_count,
      })) as NormalizedSeason[];

    if (normalized.length) {
      return normalized;
    }
  }

  return Array.from({ length: count }, (_, index) => ({
    seasonNumber: index + 1,
    name: `Season ${index + 1}`,
  })) as NormalizedSeason[];
}

function createAnimeSeason(
  totalEpisodes?: number,
  episodes?: NormalizedEpisode[],
  fallbackStillUrl?: string
) {
  if (episodes?.length) {
    return [
      {
        seasonNumber: 1,
        name: "Episodes",
        episodeCount: episodes.length,
        episodes: episodes.map((episode) => ({
          ...episode,
          stillUrl: episode.stillUrl ?? fallbackStillUrl,
        })),
      },
    ] as NormalizedSeason[];
  }

  const episodeCount = Math.max(1, Math.min(totalEpisodes ?? 12, 120));
  return [
    {
      seasonNumber: 1,
      name: "Episodes",
      episodeCount,
      episodes: Array.from({ length: episodeCount }, (_, index) => ({
        id: `anime-episode:${index + 1}`,
        seasonNumber: 1,
        episodeNumber: index + 1,
        name: `Episode ${index + 1}`,
        stillUrl: fallbackStillUrl,
      })),
    },
  ] as NormalizedSeason[];
}

function createTvMazeSeasonPlaceholders(totalSeasons?: number) {
  const seasonCount = Math.max(1, Math.min(totalSeasons ?? 1, 80));
  return Array.from({ length: seasonCount }, (_, index) => ({
    seasonNumber: index + 1,
    name: `Season ${index + 1}`,
  })) as NormalizedSeason[];
}

function buildShowPayload(show: NormalizedShow) {
  return {
    tmdbId: show.tmdbId,
    anilistId: show.anilistId,
    malId: show.malId,
    tvmazeId: show.tvmazeId,
    imdbId: show.imdbId,
    mediaType: show.mediaType,
    title: show.title,
    overview: show.overview,
    posterUrl: show.posterUrl,
    backdropUrl: show.backdropUrl,
    genres: show.genres,
    status: show.status,
    totalEpisodes: show.totalEpisodes,
    totalSeasons: show.totalSeasons,
    // Counted as watch time for an episode whose own length nobody knows.
    episodeRuntime:
      show.episodeRuntime ?? (show.mediaType === "movie" ? DEFAULTS.MOVIE_RUNTIME_MINUTES : DEFAULTS.EPISODE_RUNTIME_MINUTES),
    rating: show.rating,
    firstAired: show.firstAired,
    anilistFormat: show.anilistFormat,
    animeSeason: show.animeSeason,
    animeSeasonYear: show.animeSeasonYear,
    rootAnilistId: show.rootAnilistId,
    relatedAnilistIds: show.relatedAnilistIds,
    lastRelationSyncAt: show.lastRelationSyncAt,
    lastUpdated: Date.now(),
  };
}

function buildShowLookupArgs(show: NormalizedShow | null) {
  if (!show) return "skip" as const;

  const lookupArgs: {
    tmdbId?: number;
    anilistId?: number;
    malId?: number;
    tvmazeId?: number;
    mediaType: "tv" | "anime" | "movie";
  } = {
    mediaType: show.mediaType,
  };

  if (typeof show.tmdbId === "number") {
    lookupArgs.tmdbId = show.tmdbId;
  }
  if (typeof show.anilistId === "number") {
    lookupArgs.anilistId = show.anilistId;
  }
  if (typeof show.malId === "number") {
    lookupArgs.malId = show.malId;
  }
  if (typeof show.tvmazeId === "number") {
    lookupArgs.tvmazeId = show.tvmazeId;
  }

  if (
    typeof lookupArgs.tmdbId !== "number" &&
    typeof lookupArgs.anilistId !== "number" &&
    typeof lookupArgs.malId !== "number" &&
    typeof lookupArgs.tvmazeId !== "number"
  ) {
    return "skip" as const;
  }

  return lookupArgs;
}

function buildTrackingArgs(show: NormalizedShow | null) {
  if (!show) return "skip" as const;

  const lookupArgs: {
    tmdbId?: number;
    anilistId?: number;
    malId?: number;
    tvmazeId?: number;
  } = {};

  if (typeof show.tmdbId === "number") {
    lookupArgs.tmdbId = show.tmdbId;
  }
  if (typeof show.anilistId === "number") {
    lookupArgs.anilistId = show.anilistId;
  }
  if (typeof show.malId === "number") {
    lookupArgs.malId = show.malId;
  }
  if (typeof show.tvmazeId === "number") {
    lookupArgs.tvmazeId = show.tvmazeId;
  }

  if (Object.keys(lookupArgs).length === 0) {
    return "skip" as const;
  }

  return lookupArgs;
}

function buildRelatedAnimeKey(entry: {
  anilistId: number | null;
  malId: number | null;
  title: string;
}) {
  if (typeof entry.anilistId === "number") {
    return `anilist:${entry.anilistId}`;
  }
  if (typeof entry.malId === "number") {
    return `jikan:${entry.malId}`;
  }
  return `title:${entry.title.toLowerCase()}`;
}

function getRelatedAnimeRouteId(entry: RelatedAnimeEntry) {
  if (typeof entry.anilistId === "number") {
    return createShowRouteId({
      id: `anilist:${entry.anilistId}`,
      mediaType: "anime",
      title: entry.title,
      anilistId: entry.anilistId,
      malId: entry.malId ?? undefined,
      firstAired: entry.firstAired ?? undefined,
      posterUrl: entry.posterUrl ?? undefined,
    });
  }
  if (typeof entry.malId === "number") {
    return `jikan:anime:${entry.malId}`;
  }
  return null;
}

function formatRelationTypeLabel(relationType?: string | null) {
  if (!relationType) {
    return null;
  }
  return relationType
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter: string) => letter.toUpperCase());
}

function formatAnimeSeasonLabel(season?: string | null, year?: number | null) {
  if (!season && !year) {
    return null;
  }
  const formattedSeason = season
    ? season.charAt(0).toUpperCase() + season.slice(1).toLowerCase()
    : null;
  if (formattedSeason && year) {
    return `${formattedSeason} ${year}`;
  }
  if (formattedSeason) {
    return formattedSeason;
  }
  return year ? String(year) : null;
}

const SIDE_RELATION_TYPES = new Set([
  "SIDE_STORY",
  "SPIN_OFF",
  "ALTERNATIVE",
  "SUMMARY",
  "CHARACTER",
  "ADAPTATION",
  "CONTAINS",
  "OTHER",
]);

const PREQUEL_RELATION_TYPES = new Set(["PREQUEL", "PARENT"]);
const SEQUEL_RELATION_TYPES = new Set(["SEQUEL"]);
const CORE_STORY_FORMATS = new Set(["TV", "TV_SHORT"]);

const ANIME_FORMAT_WEIGHT: Record<string, number> = {
  TV: 0,
  TV_SHORT: 1,
  MOVIE: 2,
  ONA: 3,
  OVA: 4,
  SPECIAL: 5,
  MUSIC: 6,
};

const ANIME_SEASON_TO_MONTH: Record<string, number> = {
  WINTER: 0,
  SPRING: 3,
  SUMMER: 6,
  FALL: 9,
};

function normalizeRelationType(value?: string | null) {
  return value?.toUpperCase() ?? null;
}

function normalizeAnimeFormat(value?: string | null) {
  return value?.toUpperCase() ?? null;
}

function getRelatedTimelineBucket(entry: RelatedAnimeEntry) {
  const relationType = normalizeRelationType(entry.relationType);
  if (!relationType) {
    return 1;
  }
  if (PREQUEL_RELATION_TYPES.has(relationType)) {
    return 0;
  }
  if (SEQUEL_RELATION_TYPES.has(relationType)) {
    return 2;
  }
  if (SIDE_RELATION_TYPES.has(relationType)) {
    return 4;
  }
  return 3;
}

function relatedAnimeTone(entry: RelatedAnimeEntry): RelationTone {
  const relationType = normalizeRelationType(entry.relationType);
  if (relationType && SEQUEL_RELATION_TYPES.has(relationType)) return "revival";
  return relationType && PREQUEL_RELATION_TYPES.has(relationType) ? "neutral" : "spinoff";
}

function isMainlineRelatedEntry(entry: RelatedAnimeEntry) {
  const relationType = normalizeRelationType(entry.relationType);
  if (relationType && SIDE_RELATION_TYPES.has(relationType)) {
    return false;
  }
  if (
    relationType &&
    (PREQUEL_RELATION_TYPES.has(relationType) || SEQUEL_RELATION_TYPES.has(relationType))
  ) {
    return true;
  }

  const format = normalizeAnimeFormat(entry.anilistFormat);
  return !format || CORE_STORY_FORMATS.has(format);
}

function isSeasonProgressionCandidate(entry: RelatedAnimeEntry) {
  const format = normalizeAnimeFormat(entry.anilistFormat);
  if (!format) {
    return true;
  }
  return format === "TV" || format === "TV_SHORT";
}

function getRelatedChronologyValue(entry: RelatedAnimeEntry) {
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

    const parsed = new Date(firstAired).getTime();
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  if (typeof entry.animeSeasonYear === "number") {
    const season = entry.animeSeason?.toUpperCase() ?? "";
    const monthOffset = ANIME_SEASON_TO_MONTH[season] ?? 0;
    return Date.UTC(entry.animeSeasonYear, monthOffset, 1);
  }

  return Number.MAX_SAFE_INTEGER;
}

function getRelatedFormatWeight(entry: RelatedAnimeEntry) {
  const format = normalizeAnimeFormat(entry.anilistFormat);
  if (!format) {
    return 99;
  }
  return ANIME_FORMAT_WEIGHT[format] ?? 99;
}

function compareRelatedAnimeEntries(a: RelatedAnimeEntry, b: RelatedAnimeEntry) {
  const laneA = isMainlineRelatedEntry(a) ? 0 : 1;
  const laneB = isMainlineRelatedEntry(b) ? 0 : 1;
  if (laneA !== laneB) {
    return laneA - laneB;
  }

  const chronologyA = getRelatedChronologyValue(a);
  const chronologyB = getRelatedChronologyValue(b);
  if (chronologyA !== chronologyB) {
    return chronologyA - chronologyB;
  }

  const bucketA = getRelatedTimelineBucket(a);
  const bucketB = getRelatedTimelineBucket(b);
  if (bucketA !== bucketB) {
    return bucketA - bucketB;
  }

  const formatA = getRelatedFormatWeight(a);
  const formatB = getRelatedFormatWeight(b);
  if (formatA !== formatB) {
    return formatA - formatB;
  }

  if (a.title !== b.title) {
    return a.title.localeCompare(b.title);
  }

  const idA = a.anilistId ?? a.malId ?? Number.MAX_SAFE_INTEGER;
  const idB = b.anilistId ?? b.malId ?? Number.MAX_SAFE_INTEGER;
  return idA - idB;
}

function countWatchedEpisodesForSeason(
  seasonNumber: number,
  watchedEpisodeKeys: Set<string>
) {
  let count = 0;
  const seasonPrefix = `${seasonNumber}:`;
  for (const key of watchedEpisodeKeys) {
    if (key.startsWith(seasonPrefix)) count++;
  }
  return count;
}

function sortEpisodesByPosition(a: NormalizedEpisode, b: NormalizedEpisode) {
  return a.seasonNumber === b.seasonNumber
    ? a.episodeNumber - b.episodeNumber
    : a.seasonNumber - b.seasonNumber;
}

function getEpisodePositionKey(episode: NormalizedEpisode) {
  return `${episode.seasonNumber}:${episode.episodeNumber}`;
}

function formatTrackingStatus(status?: string | null) {
  if (!status) return null;
  return status
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter: string) => letter.toUpperCase());
}

function isTrackingStatus(value?: string | null): value is ShowTrackingStatus {
  return (
    value === "watching" ||
    value === "paused" ||
    value === "dropped" ||
    value === "completed" ||
    value === "plan_to_watch"
  );
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

function decodeHtmlEntities(value: string) {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|apos|gt|lt|nbsp|quot);/g,
    (entity, token: string) => {
      if (token.startsWith("#x")) {
        const codePoint = Number.parseInt(token.slice(2), 16);
        return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : entity;
      }
      if (token.startsWith("#")) {
        const codePoint = Number.parseInt(token.slice(1), 10);
        return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : entity;
      }
      return NAMED_HTML_ENTITIES[token] ?? entity;
    }
  );
}

function cleanRichText(value?: string | null) {
  if (!value) return "";
  const withLineBreaks = value
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*p\s*>/gi, "\n\n")
    .replace(/<\s*li\s*>/gi, "• ")
    .replace(/<\s*\/\s*li\s*>/gi, "\n")
    .replace(/<\s*\/?\s*(ul|ol)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(withLineBreaks)
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function ShowDetailScreen() {
  const router = useRouter();
  const { id, posterAction, episode: episodeParam } =
    useLocalSearchParams<{ id: string; posterAction?: string; episode?: string }>();
  const parsedId = useMemo(() => parseShowRouteId(id), [id]);
  const { width } = useWindowDimensions();
  const { isAuthenticated } = useConvexAuth();
  const isDesktop = Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  // Freeze this screen's presentation. Pushing a person must not reparent the
  // existing title and discard its selected tab and scroll position.
  const navigation = useNavigation();
  const [isOverlayDetailRoute] = useState(() => (navigation.getState()?.index ?? 0) > 0);
  // A shortcut should return to the originating poster. Keep its presentation
  // stable after the one-shot action is removed from the navigation params.
  const [shortcut] = useState(() =>
    isOverlayDetailRoute && (posterAction === "list" || posterAction === "share" || posterAction === "tracking")
      ? posterAction
      : null
  );
  const [shortcutOpen, setShortcutOpen] = useState(true);
  const pendingNextSeasonRouteRef = useRef<string | null>(null);
  // The season prompt waits until the catch-up drawer has fully gone, so two native modals never overlap.
  const [isCatchUpSheetMounted, setIsCatchUpSheetMounted] = useState(false);
  const drawerBottomInset = useDrawerBottomInset(isOverlayDetailRoute);
  const closeOverlayDetailRoute = useCallback(() => {
    if (router.canDismiss()) {
      router.dismiss();
      return;
    }

    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace("/home");
  }, [router]);

  const [providerShow, setShow] = useState<NormalizedShow | null>(null);
  const [rawSeasons, setSeasons] = useState<NormalizedSeason[]>([]);
  const [showSummaries, setShowSummaries] = useState(false);
  const [expandedSeasons, setExpandedSeasons] = useState<Record<number, boolean>>({});
  const [expandedSeasonsInitialized, setExpandedSeasonsInitialized] = useState(false);
  const [seasonLoading, setSeasonLoading] = useState<SeasonLoadState>({});
  const [seasonErrors, setSeasonErrors] = useState<SeasonErrorState>({});
  const [pendingOverrides, setPendingOverrides] = useState<Record<string, boolean>>({});
  const [pendingEpisodeKeys, setPendingEpisodeKeys] = useState<EpisodePendingState>({});
  const [seasonActionLoading, setSeasonActionLoading] = useState<SeasonActionState>({});
  const [lookedUpSeason, setLookedUpSeason] = useState<number | null>(null);
  const [isRailLoadingMore, setIsRailLoadingMore] = useState(false);
  const [seasonWatchedKeyErrors, setSeasonWatchedKeyErrors] =
    useState<SeasonWatchedKeyErrorState>({});
  const [isRepairingTracking, setIsRepairingTracking] = useState(false);
  const [isStatusMenuVisible, setIsStatusMenuVisible] = useState(shortcut === "tracking");
  const [credits, setCredits] = useState<ShowCredits | null>(null);
  const [isLoadingCredits, setIsLoadingCredits] = useState(false);
  const [isMarkingShow, setIsMarkingShow] = useState(false);
  const [trackingFailure, setTrackingFailure] = useState<{ message: string; episodeKey?: string } | null>(null);
  const trackingError = trackingFailure?.message ?? null;
  /** With the key of an episode, its drawer shows the message as well. No other one does. */
  const setTrackingError = useCallback((message: string | null, episodeKey?: string) => {
    setTrackingFailure(message === null ? null : { message, episodeKey });
  }, []);
  const [trackingNotice, setTrackingNotice] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isAddToListModalVisible, setIsAddToListModalVisible] = useState(false);
  const [isTrailerViewerVisible, setIsTrailerViewerVisible] = useState(false);
  /** A video from the Media tab. Without one the viewer plays the title's trailer. */
  const [mediaVideo, setMediaVideo] = useState<TrailerFeedItem | null>(null);
  const [artSession, setArtSession] = useState<ArtSession | null>(null);
  /** The episode whose details lie over the page. */
  const [openEpisode, setOpenEpisode] = useState<NormalizedEpisode | null>(null);
  // Browser Back can reconstruct this page from its URL, so on the web the open episode is in there.
  const episodeToRestore = useRef(Platform.OS === "web" ? episodeParam : undefined);
  const rememberEpisode = useCallback((episode?: string) => {
    episodeToRestore.current = undefined;
    if (Platform.OS === "web") router.setParams({ episode });
  }, [router]);
  const closeEpisode = useCallback(() => {
    setOpenEpisode(null);
    rememberEpisode(undefined);
  }, [rememberEpisode]);
  const showEpisode = useCallback((episode: NormalizedEpisode) => {
    setOpenEpisode(episode);
    rememberEpisode(episodeKeyOf(episode));
  }, [rememberEpisode]);
  const closeArtViewer = useCallback(() => setArtSession(null), []);
  const closeTrailerViewer = useCallback(() => {
    setIsTrailerViewerVisible(false);
    setMediaVideo(null);
  }, []);
  const titleTrailer = useTitleTrailer(providerShow, parsedId, !shortcut);
  useEffect(() => {
    setIsTrailerViewerVisible(false);
    setArtSession(null);
    setOpenEpisode(null);
  }, [id]);
  /** TMDB's language code, so posters and videos in the title's own language are asked for too. */
  const [originalLanguage, setOriginalLanguage] = useState<string>();
  const openMediaVideo = useCallback((video: GalleryVideo) => {
    if (!providerShow) return;
    setMediaVideo({
      key: `media:${video.key}`,
      routeId: id ?? providerShow.id,
      show: providerShow,
      videos: [{ key: video.key, name: video.name, kind: video.type === "Teaser" ? "teaser" : "trailer", official: video.official }],
      art: { poster: providerShow.posterUrl },
      runtimeMinutes: providerShow.episodeRuntime,
    });
    setIsTrailerViewerVisible(true);
  }, [id, providerShow]);
  const [shareCollection, setShareCollection] = useState<ShareCollection | null>(null);
  const [movieWatchCount, setMovieWatchCount] = useState<number | null>(null);
  const [episodeWatchCounts, setEpisodeWatchCounts] = useState<Record<string, number>>({});
  const [episodeWatchedAt, setEpisodeWatchedAt] = useState<Record<string, number>>({});
  const [hasRailInitialized, setHasRailInitialized] = useState(false);
  const [seasonWatchedKeys, setSeasonWatchedKeys] = useState<Record<number, Set<string>>>({});
  const [optimisticTrackingStatus, setOptimisticTrackingStatus] = useState<ShowTrackingStatus | null>(null);
  const [optimisticIsInWatchlist, setOptimisticIsInWatchlist] = useState<boolean | null>(null);
  const [watchActionTarget, setWatchActionTarget] = useState<WatchActionTarget | null>(null);
  const [earlyMark, setEarlyMark] = useState<NormalizedEpisode | null>(null);
  const [clockCheck, setClockCheck] = useState(0);
  const [isWatchActionRunning, setIsWatchActionRunning] = useState(false);
  const [nextSeasonPrompt, setNextSeasonPrompt] = useState<NextSeasonPrompt | null>(null);
  const [previousEpisodesPrompt, setPreviousEpisodesPrompt] =
    useState<PreviousEpisodesPrompt | null>(null);
  const [isPreviousEpisodesPromptRunning, setIsPreviousEpisodesPromptRunning] =
    useState(false);
  const [isNavigatingToNextSeason, setIsNavigatingToNextSeason] = useState(false);
  const [isPausingRelatedEntries, setIsPausingRelatedEntries] = useState(false);
  const [isUpdatingAnimeSettings, setIsUpdatingAnimeSettings] = useState(false);
  const [isSyncingRelatedAnime, setIsSyncingRelatedAnime] = useState(false);
  const [isFranchiseSettingsModalVisible, setIsFranchiseSettingsModalVisible] =
    useState(false);
  const animeSettingsUpdateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animeSettingsOpIdRef = useRef(0);
  const widthRef = useRef(width);
  const expandedSeasonsRef = useRef(expandedSeasons);
  const seasonWatchedKeysRef = useRef(seasonWatchedKeys);
  const pendingOverridesRef = useRef(pendingOverrides);
  const isInWatchlistRef = useRef(false);
  const seasonWatchedKeyErrorsRef = useRef(seasonWatchedKeyErrors);
  const loadingSeasonsRef = useRef<Set<number>>(new Set());
  const inFlightSeasonsRef = useRef<Set<string>>(new Set());
  const seasonRequestsRef = useRef(new Map<string, Promise<NormalizedSeason | null>>());
  const railAutoPrefetchKeyRef = useRef<string | null>(null);
  const seasonLoadGenerationRef = useRef(0);
  const prevInWatchlistRef = useRef<boolean | null>(null);
  const metadataRefreshKeyRef = useRef<string | null>(null);
  const relationAutoSyncKeyRef = useRef<string | null>(null);
  /** Adding an anime looks up its other seasons itself. */
  const isAddingAnimeRef = useRef(false);
  const [apiRelatedAnime, setApiRelatedAnime] = useState<AniListRelatedShow[]>([]);

  const resetLocalTrackingProgress = useCallback(() => {
    seasonLoadGenerationRef.current += 1;
    loadingSeasonsRef.current.clear();
    // A slow request from before must not stand in the way of the next one.
    for (const key of [...inFlightSeasonsRef.current]) if (key.startsWith("watched:")) inFlightSeasonsRef.current.delete(key);
    railAutoPrefetchKeyRef.current = null;
    setPendingOverrides({});
    setPendingEpisodeKeys({});
    setSeasonActionLoading({});
    setSeasonWatchedKeys({});
    setSeasonWatchedKeyErrors({});
    setEpisodeWatchCounts({});
    setEpisodeWatchedAt({});
    setHasRailInitialized(false);
    setMovieWatchCount(null);
    setOptimisticTrackingStatus(null);
    setOptimisticIsInWatchlist(null);
    setWatchActionTarget(null);
    setEarlyMark(null);
    setNextSeasonPrompt(null);
    setPreviousEpisodesPrompt(null);
    setIsWatchActionRunning(false);
  }, []);

  // While a title is being brought back, the server would still say that nothing was watched.
  const bringingBackRef = useRef<Promise<boolean> | null>(null);
  const [watchedKeysLoad, setWatchedKeysLoad] = useState(0);
  const reloadLocalTrackingProgress = useCallback(() => {
    resetLocalTrackingProgress();
    setWatchedKeysLoad((count) => count + 1);
  }, [resetLocalTrackingProgress]);
  useBroughtBackElsewhere(seasonWatchedKeysRef, reloadLocalTrackingProgress);
  /** Raised by every change of the status and by a removal. Something slow that started before one of them gives way. */
  const statusTurnRef = useRef(0);

  useEffect(() => {
    widthRef.current = width;
  }, [width]);

  const libraryChanges = useLibraryChanges();
  const repairTrackingForShow = useMutation(api.shows.repairTrackingForShow);
  const refreshTrackedShowMetadata = useAction(api.shows.refreshTrackedShowMetadata);
  const addAnimeToWatchlistWithRelations = useAction(
    api.shows.addAnimeToWatchlistWithRelations
  );
  const convex = useConvex();
  const getWatchedEpisodesForSeasonAction = useAction(
    api.shows.getWatchedEpisodesForSeasonAction
  );
  const toggleEpisodeWatched = useMutation(api.shows.toggleEpisodeWatched);
  const batchMarkEpisodesWatched = useMutation(api.shows.batchMarkEpisodesWatched);
  const batchRewatchEpisodes = useMutation(api.shows.batchRewatchEpisodes);
  const startHomeRewatch = useMutation(api.shows.startHomeRewatch);
  const stopHomeRewatch = useMutation(api.shows.stopHomeRewatch);
  const undoEpisodeRewatch = useMutation(api.shows.undoEpisodeRewatch);
  const [isRewatchChanging, setIsRewatchChanging] = useState(false);
  const markSeasonWatched = useMutation(api.shows.markSeasonWatched);
  const unmarkSeasonWatched = useMutation(api.shows.unmarkSeasonWatched);
  const unmarkEpisodesWatchedFrom = useMutation(api.shows.unmarkEpisodesWatchedFrom);
  const clearShowWatched = useMutation(api.shows.clearShowWatched);
  const clearRelatedAnimeWatched = useMutation(api.shows.clearRelatedAnimeWatched);
  const pauseOtherRelatedAnimeEntries = useMutation(
    api.shows.pauseOtherRelatedAnimeEntries
  );
  const setAnimeFranchiseRelationMode = useMutation(
    api.shows.setAnimeFranchiseRelationMode
  );
  const syncAnimeRelationsForRoot = useAction(api.shows.syncAnimeRelationsForRoot);
  const pruneAnimeFranchiseToCoreRelations = useAction(
    api.shows.pruneAnimeFranchiseToCoreRelations
  );
  const toggleMovieWatched = useMutation(api.shows.toggleMovieWatched);

  const trackingArgs = useMemo(() => buildTrackingArgs(providerShow), [providerShow]);
  // Asked beside the provider, so the status is usually there with the page. Once
  // the title has loaded, the queries below ask for the same and share the answer.
  const earlyTrackingArgs = isAuthenticated && parsedId?.source === "tmdb" ? { tmdbId: parsedId.externalId } : "skip";
  useQuery(api.shows.getUserShowTracking, earlyTrackingArgs);
  useQuery(api.shows.getMovieWatchHistory, parsedId?.mediaType === "movie" ? earlyTrackingArgs : "skip");
  const tracking = useQuery(api.shows.getUserShowTracking,
    error && !providerShow && parsedId?.source === "tmdb" && parsedId.mediaType === "tv"
      ? { tmdbId: parsedId.externalId } : trackingArgs);
  const verified = parsedId?.source === "tmdb" && parsedId.mediaType === "tv" &&
    tracking?.verifiedChecklist?.tmdbId === parsedId.externalId ? tracking.verifiedChecklist : undefined;
  const show = useMemo(() => includeVerifiedShow(providerShow, verified), [providerShow, verified]);
  const showLookupArgs = useMemo(() => buildShowLookupArgs(show), [show]);
  const listing = parsedId?.source === "tmdb" && parsedId.mediaType === "tv" &&
    tracking?.listing?.window.group.tmdbId === parsedId.externalId ? tracking.listing : undefined;
  const nowForListings = Math.max(Date.now(), clockCheck);
  const releasedListings = dueListings(listing?.window, tracking?.airtimes?.postponed, nowForListings);
  const watchedListings = listing ? releasedListings.flatMap(e => {
    const receipt = receiptFor(listing.receipts, listing.window.group, e);
    return receipt ? [{ tvmazeId: receipt.tvmazeId, episodeId: e.id, watchedAt: receipt.watchedAt }] : [];
  }) : [];
  const openListing = useRef<number | null>(null);
  useEffect(() => {
    if (!tracking) return;
    const previous = openListing.current;
    openListing.current = listing?.window.group.tmdbId ?? null;
    if (!listing && previous && tracking.inWatchlist &&
        parsedId?.source === "tmdb" && parsedId.externalId === previous) {
      reloadLocalTrackingProgress();
    }
  }, [listing, tracking, parsedId, reloadLocalTrackingProgress]);
  const confirmedRelease = tracking && "confirmedRelease" in tracking ? tracking.confirmedRelease : null;
  const timing = tracking?.airtimes && tracking.airtimes.tmdbId === show?.tmdbId && show?.mediaType === "tv"
    ? tracking.airtimes : null;
  useEffect(() => {
    if (!timing && !listing) return;
    const now = Date.now();
    const upcoming = timing ? [...timing.slots, ...timing.earlyWatches].map(localWatchHoldEnd) : [];
    if (listing) {
      for (const e of listing.window.group.episodes) {
        upcoming.push(e.availableAt, Date.parse(e.day) - 14 * 3600000);
      }
    }
    const next = Math.min(...upcoming.concat(timing?.postponed?.map(p => p.date) ?? []).filter(at => at > now));
    if (!Number.isFinite(next)) return;
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    const tick = () => setClockCheck(Date.now());
    const timer = setTimeout(tick, Math.min(next, midnight.getTime()) - now + 50);
    const subscription = AppState.addEventListener("change", state => { if (state === "active") tick(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [timing, clockCheck, listing]);
  const applyDates = useCallback((episodes: NormalizedEpisode[]) => {
    const now = Math.max(Date.now(), clockCheck);
    return applySeasonAirtimes(episodes.map(e => applyConfirmedRelease(e, confirmedRelease, now)), timing, now);
  }, [confirmedRelease, timing, clockCheck]);
  const seasons = useMemo(() => includeVerifiedSeasons(rawSeasons, verified).map(season => ({
    ...season,
    episodes: season.episodes && applyDates(season.episodes),
  })), [rawSeasons, applyDates, verified]);
  const averageRuntime = useAverageRuntime(
    parsedId?.source === "tmdb" && parsedId.mediaType === "tv" ? parsedId.externalId : null,
    rawSeasons,
    show?.episodeRuntime
  );
  // Keep episode data live before the first Track or watched action.
  const episodeArgs = show?.mediaType === "movie" ? "skip" : trackingArgs;
  const watchedSeasonProgress = useQuery(
    api.shows.getWatchedSeasonProgress,
    episodeArgs
  );
  const canTrackShow = trackingArgs !== "skip";
  const trackingLoaded = tracking !== undefined || !canTrackShow;
  const isInWatchlist = trackingLoaded && tracking?.inWatchlist === true;
  
  // The rewatch on Home, if there is one. Which episodes are done is only asked for then.
  const hasRewatch = isInWatchlist && tracking?.homeRewatchActive === true;
  const rewatchProgress = useQuery(api.shows.getActiveRewatchProgress, hasRewatch ? trackingArgs : "skip");
  const rewatchRun = useMemo(
    () => (hasRewatch && rewatchProgress ? readRewatchRun(rewatchProgress) : null),
    [hasRewatch, rewatchProgress]
  );
  const canStartRewatch = isInWatchlist && !hasRewatch && tracking?.canStartHomeRewatch === true;

  // Use optimistic action-bar state if set, otherwise fall back to query result.
  const activeTrackingStatus: ShowTrackingStatus = optimisticTrackingStatus ?? (
    isTrackingStatus(tracking?.status)
      ? tracking.status
      : "plan_to_watch"
  );
  const displayIsInWatchlist = optimisticIsInWatchlist ?? isInWatchlist;
  const heroLibraryAction = libraryAction({
    trackingLoaded,
    inLibrary: isInWatchlist,
    optimisticInLibrary: optimisticIsInWatchlist,
  });
  const displayTrackingStatus = optimisticTrackingStatus ?? tracking?.status;

  // Reset optimistic state once the subscribed tracking query catches up.
  useEffect(() => {
    if (
      optimisticTrackingStatus !== null &&
      tracking?.status === optimisticTrackingStatus
    ) {
      setOptimisticTrackingStatus(null);
    }
    if (
      optimisticIsInWatchlist !== null &&
      tracking?.inWatchlist === optimisticIsInWatchlist
    ) {
      setOptimisticIsInWatchlist(null);
    }
  }, [
    optimisticIsInWatchlist,
    optimisticTrackingStatus,
    tracking?.inWatchlist,
    tracking?.status,
  ]);

  useEffect(() => {
    const currentInWatchlist =
      typeof tracking?.inWatchlist === "boolean" ? tracking.inWatchlist : null;

    if (prevInWatchlistRef.current === true && currentInWatchlist === false) {
      resetLocalTrackingProgress();
    }

    prevInWatchlistRef.current = currentInWatchlist;
  }, [resetLocalTrackingProgress, tracking?.inWatchlist]);

  useEffect(() => {
    if (!isUpdatingAnimeSettings) {
      if (animeSettingsUpdateTimeoutRef.current) {
        clearTimeout(animeSettingsUpdateTimeoutRef.current);
        animeSettingsUpdateTimeoutRef.current = null;
      }
      return;
    }

    if (animeSettingsUpdateTimeoutRef.current) {
      clearTimeout(animeSettingsUpdateTimeoutRef.current);
    }

    animeSettingsUpdateTimeoutRef.current = setTimeout(() => {
      setIsUpdatingAnimeSettings(false);
      setTrackingError("Anime settings update timed out. Please try again.");
    }, ANIME_SETTINGS_UPDATE_TIMEOUT_MS);

    return () => {
      if (animeSettingsUpdateTimeoutRef.current) {
        clearTimeout(animeSettingsUpdateTimeoutRef.current);
        animeSettingsUpdateTimeoutRef.current = null;
      }
    };
  }, [isUpdatingAnimeSettings, setTrackingError]);

  const trackingStatusOptions = useMemo(
    () =>
      show?.mediaType === "movie"
        ? movieTrackingStatusOptions
        : seriesTrackingStatusOptions,
    [show?.mediaType]
  );

  const activeTrackingStatusForMenu = useMemo<ShowTrackingStatus>(() => {
    const isCurrentStatusInMenu = trackingStatusOptions.some(
      (option) => option.value === activeTrackingStatus
    );
    if (isCurrentStatusInMenu) {
      return activeTrackingStatus;
    }

    if (show?.mediaType === "movie") {
      return "plan_to_watch";
    }

    return activeTrackingStatus;
  }, [activeTrackingStatus, show?.mediaType, trackingStatusOptions]);

  const relationRootAnilistId = useMemo(() => {
    if (!show || show.mediaType !== "anime") {
      return null;
    }

    const trackedRoot =
      tracking &&
      typeof tracking === "object" &&
      "relationRootAnilistId" in tracking &&
      typeof tracking.relationRootAnilistId === "number"
        ? tracking.relationRootAnilistId
        : null;

    if (typeof show.rootAnilistId === "number") {
      return show.rootAnilistId;
    }
    if (typeof trackedRoot === "number") {
      return trackedRoot;
    }
    if (typeof show.anilistId === "number") {
      return show.anilistId;
    }
    return null;
  }, [show, tracking]);

  const animeFranchiseSettings = useQuery(
    api.shows.getAnimeFranchiseHomeSettings,
    typeof relationRootAnilistId === "number"
      ? { relationRootAnilistId }
      : "skip"
  );

  const globalAnimeRelationMode = isValidAnimeHomeRelationMode(
    animeFranchiseSettings?.globalRelationMode
  )
    ? animeFranchiseSettings.globalRelationMode
    : "core_only";
  const franchiseAnimeRelationMode =
    animeFranchiseSettings?.franchiseRelationMode === null
      ? null
      : isValidAnimeHomeRelationMode(animeFranchiseSettings?.franchiseRelationMode)
        ? animeFranchiseSettings.franchiseRelationMode
        : null;
  const effectiveAnimeRelationMode = isValidAnimeHomeRelationMode(
    animeFranchiseSettings?.effectiveRelationMode
  )
    ? animeFranchiseSettings.effectiveRelationMode
    : globalAnimeRelationMode;
  const animeCompletionBehavior = isValidAnimeCompletionBehavior(
    animeFranchiseSettings?.completionBehavior
  )
    ? animeFranchiseSettings.completionBehavior
    : "ask_every_time";
  const animeFranchiseLastRelationSyncAt =
    typeof animeFranchiseSettings?.lastRelationSyncAt === "number"
      ? animeFranchiseSettings.lastRelationSyncAt
      : null;

  const relatedAnimeTrackingArgs = useMemo(() => {
    if (!show || show.mediaType !== "anime") {
      return "skip" as const;
    }
    if (typeof show.anilistId === "number") {
      return { anilistId: show.anilistId };
    }
    if (typeof show.malId === "number") {
      return { malId: show.malId };
    }
    return "skip" as const;
  }, [show]);

  const trackedRelatedAnime = useQuery(
    api.shows.getRelatedAnimeForShow,
    relatedAnimeTrackingArgs
  );

  const relatedAnimeLookupId =
    show?.mediaType === "anime" && typeof show.anilistId === "number"
      ? show.anilistId
      : null;
  
  // Fetch movie watch history for movies
  const movieWatchHistory = useQuery(
    api.shows.getMovieWatchHistory,
    show?.mediaType === "movie" ? trackingArgs : "skip"
  );

  // Fetch episode watch counts for rewatch functionality
  const episodeWatchCountsData = useQuery(
    api.shows.getEpisodeWatchCounts,
    episodeArgs
  );

  // Build watched keys from loaded season data + optimistic overrides
  const watchedEpisodeKeys = useMemo(() => {
    const result = new Set<string>();
    // Add keys from all loaded seasons
    for (const keys of Object.values(seasonWatchedKeys)) {
      for (const key of keys) {
        result.add(key);
      }
    }
    // Apply optimistic overrides
    for (const [key, isWatched] of Object.entries(pendingOverrides)) {
      if (isWatched) result.add(key);
      else result.delete(key);
    }
    return result;
  }, [seasonWatchedKeys, pendingOverrides]);

  // Keep the actual checkmarks visible. A confirmed early watch must not
  // cover an older missing episode in the progress bar or season action.
  const protectedWatches = useMemo(() => {
    const now = Math.max(Date.now(), clockCheck);
    return timing?.earlyWatches.filter(slot => localWatchHoldEnd(slot) > now) ?? [];
  }, [timing, clockCheck]);
  const heldEarly = useMemo(() => protectedWatches.filter(slot => !timing || !slot.dateOnly ||
    localReleaseDay(timing.tmdbId, slot.season, slot.episode, slot.at) > Math.max(Date.now(), clockCheck)),
    [timing, clockCheck, protectedWatches]);
  const pendingDates = useMemo(() => timing?.postponed?.filter(p =>
    localReleaseDay(timing.tmdbId, p.season, p.episode, p.date) > Math.max(Date.now(), clockCheck)) ?? [],
    [timing, clockCheck]);
  // An older server never returns this marker and needs no new arguments.
  const bulkRemovalOptions = timing?.earlyWatches.some(slot => slot.dateOnly)
    ? { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {};
  const markOptions = timing?.postponed?.length
    ? { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {};
  const heldKeys = useMemo(() => {
    const keys = new Set(protectedWatches.map(s => s.season + ":" + s.episode));
    const now = new Date(Math.max(Date.now(), clockCheck));
    // Another device may mark an episode while this menu stays open.
    // Protect it even when its season has not been expanded here.
    for (const slot of pendingDates) keys.add(slot.season + ":" + slot.episode);
    for (const slot of timing?.slots ?? []) {
      if (slot.at > now.getTime()) keys.add(slot.season + ":" + slot.episode);
      const entries = seasons.find(s => s.seasonNumber === slot.season)?.episodes;
      if (!entries) continue;
      const row = entries.find(e => e.episodeNumber === slot.episode);
      if (!row || !canIncludeInBulk(row, now)) keys.add(slot.season + ":" + slot.episode);
    }
    return keys;
  }, [protectedWatches, pendingDates, timing, seasons, clockCheck]);
  const preCounted = useMemo(() => heldEarly.filter(s => !s.dateOnly && s.position !== undefined &&
    s.position <= (timing?.released ?? 0)), [heldEarly, timing?.released]);
  const uncredited = useMemo(() => [...(tracking?.progressAliases ?? []),
    ...heldEarly.filter(s => timing?.afterAirtime || !preCounted.includes(s))],
    [tracking?.progressAliases, heldEarly, timing?.afterAirtime, preCounted]);
  const progressKeys = useMemo(() => {
    if (!uncredited.length) return watchedEpisodeKeys;
    const result = new Set(watchedEpisodeKeys);
    for (const slot of uncredited) result.delete(`${slot.season}:${slot.episode}`);
    return result;
  }, [watchedEpisodeKeys, uncredited]);
  const watchedSeasonCountMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const entry of watchedSeasonProgress ?? []) {
      const pending = uncredited.filter(s => s.season === entry.season).length;
      map.set(entry.season, Math.max(0, entry.watchedEpisodes - pending));
    }
    return map;
  }, [watchedSeasonProgress, uncredited]);
  const hasLoadedWatchedSeasonProgress = watchedSeasonProgress !== undefined;

  // Which episodes were watched, for the stills in the Media tab. Seasons are normally
  // loaded as they are opened, so the others are asked for when that tab wants them.
  const [mediaProgressFailed, setMediaProgressFailed] = useState(false);
  const missingWatched = (isInWatchlist ? watchedSeasonProgress ?? [] : [])
    .filter((entry) => entry.watchedEpisodes > 0 && !seasonWatchedKeys[entry.season])
    .map((entry) => entry.season);
  const missingWatchedKey = `${watchedKeysLoad}:${missingWatched.join(",")}`;
  const missingWatchedRef = useRef(missingWatched);
  missingWatchedRef.current = missingWatched;
  const mediaProgressLoad = useRef(0);
  const loadMediaProgress = useCallback(async () => {
    const turn = (mediaProgressLoad.current += 1);
    setMediaProgressFailed(false);
    if (trackingArgs === "skip" || !missingWatchedRef.current.length) return;
    await bringingBackRef.current?.catch(() => false);
    const generation = seasonLoadGenerationRef.current;
    try {
      const loaded = await loadSeasonKeysTogether({
        seasons: missingWatchedRef.current,
        askTogether: (numbers) => convex.query(api.shows.getWatchedEpisodesForSeasons, { ...trackingArgs, seasons: numbers }),
        askOne: (season) => getWatchedEpisodesForSeasonAction({ ...trackingArgs, season }),
      });
      if (turn !== mediaProgressLoad.current) return;
      if (generation !== seasonLoadGenerationRef.current) {
        // Progress was reset meanwhile, so this says nothing any more.
        setMediaProgressFailed(true);
        return;
      }
      setSeasonWatchedKeys((prev) => ({ ...Object.fromEntries(loaded), ...prev }));
      setSeasonWatchedKeyErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([season]) => !loaded.has(Number(season)))));
    } catch (loadError) {
      console.warn("Could not load watched episodes for stills", loadError);
      if (turn === mediaProgressLoad.current) setMediaProgressFailed(true);
    }
  }, [convex, getWatchedEpisodesForSeasonAction, trackingArgs]);
  const mediaProgress = useMemo<SceneProgress>(() => ({
    status: !canTrackShow ? "ready"
      : !trackingLoaded || !hasLoadedWatchedSeasonProgress ? "loading"
      : missingWatchedKey.endsWith(":") ? "ready"
      : mediaProgressFailed ? "failed" : "loading",
    watched: { seen: progressKeys, marked: watchedEpisodeKeys, oneSeason: show?.mediaType === "anime" },
    missing: missingWatchedKey,
    load: loadMediaProgress,
  }), [canTrackShow, hasLoadedWatchedSeasonProgress, loadMediaProgress, mediaProgressFailed, missingWatchedKey, progressKeys, show?.mediaType, trackingLoaded, watchedEpisodeKeys]);
  // The rows in the list of episodes go by the same dates.
  const prepareMediaSeason = useCallback((season: NormalizedSeason) =>
    show?.mediaType === "tv" ? applyDates(mergeVerifiedSeason(season, verified).episodes ?? []) : season.episodes ?? [],
  [applyDates, show?.mediaType, verified]);

  const getSeasonWatchedCount = useCallback(
    (seasonNumber: number) => {
      const hasLoadedSeasonKeys = seasonWatchedKeys[seasonNumber] !== undefined;
      const hasSeasonWatchedKeyError = seasonWatchedKeyErrors[seasonNumber] !== undefined;
      const hasPendingOverridesForSeason = Object.keys(pendingOverrides).some((key) =>
        key.startsWith(`${seasonNumber}:`)
      );

      if ((hasLoadedSeasonKeys && !hasSeasonWatchedKeyError) || hasPendingOverridesForSeason) {
        return countWatchedEpisodesForSeason(seasonNumber, progressKeys);
      }

      return watchedSeasonCountMap.get(seasonNumber) ?? 0;
    },
    [pendingOverrides, seasonWatchedKeyErrors, seasonWatchedKeys, progressKeys, watchedSeasonCountMap]
  );

  // A confirmed early mark can already count in the provider's total,
  // but it can never complete the set of episodes a bulk action touches.
  const bulkWatchedCount = (season: number, eligible: NormalizedEpisode[]) => {
    if (eligible.length && seasonWatchedKeys[season] !== undefined && !seasonWatchedKeyErrors[season]) {
      return countEligibleWatched(eligible, watchedEpisodeKeys);
    }
    const countedEarly = timing?.afterAirtime ? 0 : preCounted.filter(s => s.season === season).length;
    return Math.max(0, getSeasonWatchedCount(season) - countedEarly);
  };

  const totalWatchedEpisodesCount = useMemo(() => {
    const watchedFromTracking =
      typeof tracking?.watchedEpisodes === "number" ? tracking.watchedEpisodes : 0;
    const loadedSeasonNumbers = Object.keys(seasonWatchedKeys).map((value) => Number(value));
    const hasLoadedAllKnownSeasons =
      seasons.length > 0 && loadedSeasonNumbers.length >= seasons.length;

    if (hasLoadedAllKnownSeasons) {
      return progressKeys.size;
    }

    if (!hasLoadedWatchedSeasonProgress) {
      return Math.max(watchedFromTracking - uncredited.length, progressKeys.size);
    }

    let totalFromProgress = 0;
    for (const count of watchedSeasonCountMap.values()) {
      totalFromProgress += count;
    }

    for (const seasonNumber of loadedSeasonNumbers) {
      const baselineSeasonCount = watchedSeasonCountMap.get(seasonNumber) ?? 0;
      const loadedSeasonCount = countWatchedEpisodesForSeason(seasonNumber, progressKeys);
      totalFromProgress += loadedSeasonCount - baselineSeasonCount;
    }

    return Math.max(totalFromProgress, 0);
  }, [
    hasLoadedWatchedSeasonProgress,
    seasons.length,
    seasonWatchedKeys,
    progressKeys,
    uncredited.length,
    watchedSeasonCountMap,
    tracking?.watchedEpisodes,
  ]);

  // Clear optimistic overrides once all pending operations complete
  useEffect(() => {
    const hasPending = Object.values(pendingEpisodeKeys).some(Boolean) ||
      Object.values(seasonActionLoading).some(Boolean) ||
      isWatchActionRunning;
    if (!hasPending) {
      setPendingOverrides({});
    }
  }, [pendingEpisodeKeys, seasonActionLoading, isWatchActionRunning]);

  // Sync movie watch history. Before painting: the buttons appear with it.
  useLayoutEffect(() => {
    if (movieWatchHistory) {
      setMovieWatchCount(movieWatchHistory.watchCount);
    } else if (show?.mediaType === "movie") {
      setMovieWatchCount(null);
    }
  }, [movieWatchHistory, show?.mediaType]);

  // Sync episode watch counts
  useEffect(() => {
    if (episodeWatchCountsData && episodeWatchCountsData.length > 0) {
      const counts: Record<string, number> = {};
      const watchedAtMap: Record<string, number> = {};
      for (const entry of episodeWatchCountsData) {
        const key = `${entry.season}:${entry.episode}`;
        counts[key] = entry.count;
        if (typeof entry.lastWatchedAt === "number") {
          watchedAtMap[key] = entry.lastWatchedAt;
        }
      }
      setEpisodeWatchCounts(counts);
      setEpisodeWatchedAt(watchedAtMap);
      return;
    }

    setEpisodeWatchCounts({});
    setEpisodeWatchedAt({});
  }, [episodeWatchCountsData]);

  useEffect(() => {
    expandedSeasonsRef.current = expandedSeasons;
  }, [expandedSeasons]);

  useLayoutEffect(() => {
    seasonWatchedKeysRef.current = seasonWatchedKeys;
    pendingOverridesRef.current = pendingOverrides;
    isInWatchlistRef.current = isInWatchlist;
  }, [seasonWatchedKeys, pendingOverrides, isInWatchlist]);

  const previousProgress = useRef<{
    id: string; rows: NonNullable<typeof watchedSeasonProgress>;
  } | null>(null);
  useEffect(() => {
    if (!isInWatchlist || !show?.id || !watchedSeasonProgress) {
      previousProgress.current = null;
      return;
    }
    if (bringingBackRef.current || isWatchActionRunning || isMarkingShow ||
        Object.values(pendingEpisodeKeys).some(Boolean) || Object.values(seasonActionLoading).some(Boolean)) return;
    const previous = previousProgress.current;
    previousProgress.current = { id: show.id, rows: watchedSeasonProgress };
    if (previous?.id !== show.id || previous.rows === watchedSeasonProgress) return;
    const changed = changedLoadedSeasons(previous.rows, watchedSeasonProgress, seasonWatchedKeysRef.current);
    if (!changed.length) return;
    setSeasonWatchedKeys(loaded => {
      const next = { ...loaded };
      for (const season of changed) delete next[season];
      return next;
    });
    // Existing expanded/rail loaders fetch the real keys with their usual
    // generation and route guards. Do not add a per-episode subscription.
    setWatchedKeysLoad(n => n + 1);
  }, [isInWatchlist, show?.id, watchedSeasonProgress, isWatchActionRunning,
    isMarkingShow, pendingEpisodeKeys, seasonActionLoading]);

  useEffect(() => {
    seasonWatchedKeyErrorsRef.current = seasonWatchedKeyErrors;
  }, [seasonWatchedKeyErrors]);

  useEffect(() => {
    if (!trackingNotice) {
      return;
    }

    const timer = setTimeout(() => {
      setTrackingNotice(null);
    }, 2500);

    return () => {
      clearTimeout(timer);
    };
  }, [trackingNotice]);

  const loadWatchedKeysForSeason = useCallback(
    async (seasonNumber: number) => {
      if (trackingArgs === "skip" || !getWatchedEpisodesForSeasonAction || !isInWatchlist) {
        return;
      }
      const inFlightKey = `watched:${seasonNumber}`;
      if (bringingBackRef.current) return;
      if (seasonWatchedKeysRef.current[seasonNumber]) return;
      if (loadingSeasonsRef.current.has(seasonNumber)) return;
      if (inFlightSeasonsRef.current.has(inFlightKey)) return;

      loadingSeasonsRef.current.add(seasonNumber);
      inFlightSeasonsRef.current.add(inFlightKey);
      const loadGeneration = seasonLoadGenerationRef.current;
      setSeasonWatchedKeyErrors((prev) => {
        if (prev[seasonNumber] === undefined) {
          return prev;
        }
        const next = { ...prev };
        delete next[seasonNumber];
        return next;
      });

      try {
        const keys = await getWatchedEpisodesForSeasonAction({
          ...trackingArgs,
          season: seasonNumber,
        });

        if (seasonLoadGenerationRef.current !== loadGeneration) {
          return;
        }
        if (seasonWatchedKeysRef.current[seasonNumber]) {
          return;
        }

        setSeasonWatchedKeys((prev) => {
          if (prev[seasonNumber]) {
            return prev;
          }

          return {
            ...prev,
            [seasonNumber]: new Set(keys),
          };
        });
        setSeasonWatchedKeyErrors((prev) => {
          if (prev[seasonNumber] === undefined) {
            return prev;
          }
          const next = { ...prev };
          delete next[seasonNumber];
          return next;
        });
      } catch (error) {
        console.error("Failed to load watched episodes for season", seasonNumber, error);
        setSeasonWatchedKeyErrors((prev) => ({
          ...prev,
          [seasonNumber]: error instanceof Error ? error.message : String(error),
        }));
      } finally {
        loadingSeasonsRef.current.delete(seasonNumber);
        inFlightSeasonsRef.current.delete(inFlightKey);
      }
    },
    [getWatchedEpisodesForSeasonAction, isInWatchlist, trackingArgs]
  );

  // Load watched episodes for expanded seasons
  useEffect(() => {
    if (trackingArgs === "skip" || !getWatchedEpisodesForSeasonAction || !isInWatchlist) {
      return;
    }

    const expandedSeasonNumbers = Object.entries(expandedSeasons)
      .filter(([, isExpanded]) => isExpanded)
      .map(([seasonNum]) => Number(seasonNum));

    for (const seasonNumber of expandedSeasonNumbers) {
      void loadWatchedKeysForSeason(seasonNumber);
    }
  }, [expandedSeasons, getWatchedEpisodesForSeasonAction, isInWatchlist, loadWatchedKeysForSeason, trackingArgs, watchedKeysLoad]);

  useEffect(() => {
    if (typeof relatedAnimeLookupId !== "number") {
      setApiRelatedAnime([]);
      return;
    }

    let isCancelled = false;

    void getAniListAnimeRelations(relatedAnimeLookupId)
      .then((graph) => {
        if (isCancelled) return;
        setApiRelatedAnime(graph?.relations ?? []);
      })
      .catch((relationError) => {
        if (isCancelled) return;
        console.warn("Failed to load related anime", relationError);
        setApiRelatedAnime([]);
      });

    return () => {
      isCancelled = true;
    };
  }, [relatedAnimeLookupId]);

  useEffect(() => {
    if (
      !show ||
      show.mediaType !== "anime" ||
      !isInWatchlist ||
      isAddingAnimeRef.current ||
      typeof relationRootAnilistId !== "number" ||
      animeFranchiseSettings === undefined
    ) {
      return;
    }

    const syncKey = `${relationRootAnilistId}:${animeFranchiseLastRelationSyncAt ?? "never"}`;
    if (relationAutoSyncKeyRef.current === syncKey) {
      return;
    }

    if (
      animeFranchiseLastRelationSyncAt !== null &&
      Date.now() - animeFranchiseLastRelationSyncAt < FRANCHISE_AUTO_SYNC_FRESH_MS
    ) {
      relationAutoSyncKeyRef.current = syncKey;
      return;
    }

    relationAutoSyncKeyRef.current = syncKey;
    void syncAnimeRelationsForRoot({ relationRootAnilistId, force: false }).catch((syncError) => {
      console.warn("Background franchise relation sync failed", syncError);
      relationAutoSyncKeyRef.current = null;
    });
  }, [
    animeFranchiseLastRelationSyncAt,
    animeFranchiseSettings,
    isInWatchlist,
    relationRootAnilistId,
    show,
    syncAnimeRelationsForRoot,
  ]);

  const relatedAnime = useMemo(() => {
    if (!show || show.mediaType !== "anime") {
      return [] as RelatedAnimeEntry[];
    }

    const currentKeys = new Set<string>();
    if (typeof show.anilistId === "number") {
      currentKeys.add(`anilist:${show.anilistId}`);
    }
    if (typeof show.malId === "number") {
      currentKeys.add(`jikan:${show.malId}`);
    }

    const combined = new Map<string, RelatedAnimeEntry>();

    for (const trackedEntry of trackedRelatedAnime ?? []) {
      const key = buildRelatedAnimeKey({
        anilistId: trackedEntry.anilistId,
        malId: trackedEntry.malId,
        title: trackedEntry.title,
      });
      if (currentKeys.has(key)) {
        continue;
      }

      combined.set(key, {
        title: trackedEntry.title,
        posterUrl: trackedEntry.posterUrl,
        firstAired: trackedEntry.firstAired,
        anilistId: trackedEntry.anilistId,
        malId: trackedEntry.malId,
        anilistFormat: trackedEntry.anilistFormat,
        status: trackedEntry.status,
        isInWatchlist: trackedEntry.isInWatchlist,
        isAutoTracked: trackedEntry.isAutoTracked,
        animeSeason: trackedEntry.animeSeason,
        animeSeasonYear: trackedEntry.animeSeasonYear,
        relationType: null,
      });
    }

    for (const relation of apiRelatedAnime) {
      const key = buildRelatedAnimeKey({
        anilistId: relation.anilistId ?? null,
        malId: relation.show.malId ?? null,
        title: relation.show.title,
      });
      if (currentKeys.has(key)) {
        continue;
      }

      const existing = combined.get(key);
      combined.set(key, {
        title: existing?.title ?? relation.show.title,
        posterUrl: existing?.posterUrl ?? relation.show.posterUrl ?? null,
        firstAired: existing?.firstAired ?? relation.show.firstAired ?? null,
        anilistId:
          existing?.anilistId ??
          relation.anilistId ??
          relation.show.anilistId ??
          null,
        malId: existing?.malId ?? relation.show.malId ?? null,
        anilistFormat:
          existing?.anilistFormat ?? relation.show.anilistFormat ?? null,
        status: existing?.status ?? null,
        isInWatchlist: existing?.isInWatchlist ?? false,
        isAutoTracked: existing?.isAutoTracked ?? false,
        animeSeason: existing?.animeSeason ?? relation.show.animeSeason ?? null,
        animeSeasonYear: existing?.animeSeasonYear ?? relation.show.animeSeasonYear ?? null,
        relationType: relation.relationType ?? existing?.relationType ?? null,
      });
    }

    return Array.from(combined.values()).sort(compareRelatedAnimeEntries);
  }, [apiRelatedAnime, show, trackedRelatedAnime]);

  const currentAnimeEntry = useMemo<RelatedAnimeEntry | null>(() => {
    if (!show || show.mediaType !== "anime") {
      return null;
    }

    return {
      title: show.title,
      posterUrl: show.posterUrl ?? null,
      firstAired: show.firstAired ?? null,
      anilistId: show.anilistId ?? null,
      malId: show.malId ?? null,
      anilistFormat: show.anilistFormat ?? null,
      status: tracking?.status ?? null,
      isInWatchlist: tracking?.inWatchlist ?? false,
      isAutoTracked: false,
      animeSeason: show.animeSeason ?? null,
      animeSeasonYear: show.animeSeasonYear ?? null,
      relationType: null,
    };
  }, [show, tracking?.inWatchlist, tracking?.status]);

  const franchiseTimeline = useMemo(() => {
    if (!currentAnimeEntry) {
      return [] as RelatedAnimeEntry[];
    }

    const entries = new Map<string, RelatedAnimeEntry>();
    entries.set(buildRelatedAnimeKey(currentAnimeEntry), currentAnimeEntry);

    for (const entry of relatedAnime) {
      entries.set(buildRelatedAnimeKey(entry), entry);
    }

    return Array.from(entries.values()).sort(compareRelatedAnimeEntries);
  }, [currentAnimeEntry, relatedAnime]);

  const nextMainlineRelatedEntry = useMemo(() => {
    if (!currentAnimeEntry || franchiseTimeline.length === 0) {
      return null;
    }

    const currentKey = buildRelatedAnimeKey(currentAnimeEntry);
    const mainlineEntries = franchiseTimeline.filter((entry) =>
      isMainlineRelatedEntry(entry)
    );

    const seasonEntries = mainlineEntries.filter((entry) =>
      isSeasonProgressionCandidate(entry)
    );

    const orderedEntries = seasonEntries.length > 0 ? seasonEntries : mainlineEntries;

    const currentIndex = orderedEntries.findIndex(
      (entry) => buildRelatedAnimeKey(entry) === currentKey
    );

    if (currentIndex >= 0) {
      return orderedEntries[currentIndex + 1] ?? null;
    }

    const currentChronology = getRelatedChronologyValue(currentAnimeEntry);
    return (
      orderedEntries.find(
        (entry) => getRelatedChronologyValue(entry) > currentChronology
      ) ?? null
    );
  }, [currentAnimeEntry, franchiseTimeline]);

  const getSeasonByNumber = useCallback(
    (seasonNumber: number) =>
      seasons.find((season) => season.seasonNumber === seasonNumber) ?? null,
    [seasons]
  );

  const getReleasedEpisodesForSeason = useCallback(
    (seasonNumber: number) => {
      const season = getSeasonByNumber(seasonNumber);
      if (!season) {
        return [] as NormalizedEpisode[];
      }
      return (season.episodes ?? []).filter(episode => canIncludeInBulk(episode));
    },
    [getSeasonByNumber]
  );

  const maybePromptMoveToNextSeason = useCallback(
    async (seasonNumber: number, seasonName?: string) => {
      if (!show || show.mediaType !== "anime") {
        return;
      }

      if (!nextMainlineRelatedEntry) {
        return;
      }

      const nextRouteId = getRelatedAnimeRouteId(nextMainlineRelatedEntry);
      if (!nextRouteId) {
        return;
      }

      const completedSeasonName =
        seasonName?.trim() ||
        getSeasonByNumber(seasonNumber)?.name?.trim() ||
        `Season ${seasonNumber}`;

      if (animeCompletionBehavior === "auto_open_next") {
        try {
          router.push({ pathname: "/show/[id]", params: { id: nextRouteId } });
        } catch (navigationError) {
          console.error("Failed to auto-open next season", navigationError);
          setTrackingError("Could not open the next season.");
        }
        return;
      }

      if (
        animeCompletionBehavior === "auto_pause_others_keep_next" &&
        showLookupArgs !== "skip"
      ) {
        const keepNext = {
          anilistId: nextMainlineRelatedEntry.anilistId ?? undefined,
          malId: nextMainlineRelatedEntry.malId ?? undefined,
          mediaType: "anime" as const,
        };

        try {
          await pauseOtherRelatedAnimeEntries({
            show: showLookupArgs,
            keepNext,
          });
          setTrackingNotice("Paused related franchise titles and kept next season active.");
        } catch (pauseError) {
          console.error("Failed to auto-pause related seasons", pauseError);
          setTrackingError("Could not apply franchise pause preference.");
        }
        return;
      }

      setNextSeasonPrompt({
        completedSeasonNumber: seasonNumber,
        completedSeasonName,
        nextTitle: nextMainlineRelatedEntry.title,
        nextRouteId,
      });
    },
    [
      setTrackingError,
      animeCompletionBehavior,
      getSeasonByNumber,
      nextMainlineRelatedEntry,
      pauseOtherRelatedAnimeEntries,
      router,
      show,
      showLookupArgs,
    ]
  );

  /** The episodes of a season, loaded if need be. Null when they could not be, which says nothing about how many there are. */
  const resolveSeasonEpisodes = useCallback(async (season: NormalizedSeason) => {
    if (season.episodes !== undefined) return season.episodes;
    if (!parsedId || parsedId.source !== "tmdb" || parsedId.mediaType !== "tv") return null;
    const { externalId } = parsedId;
    const { seasonNumber } = season;

    // Catch up can ask for a season while it is being loaded ahead. It has to wait for the same answer.
    const loaded = await shareInFlight(seasonRequestsRef.current, `${externalId}:${seasonNumber}`, async () => {
      setSeasonLoading((prev) => ({ ...prev, [seasonNumber]: true }));
      setSeasonErrors((prev) => ({ ...prev, [seasonNumber]: null }));
      try {
        const normalizedSeason = normalizeTmdbSeason(await getTmdbSeasonDetails(externalId, seasonNumber), externalId);
        const { episodes } = normalizedSeason;
        if (episodes === undefined) {
          throw new Error("Season response is missing episodes.");
        }
        setSeasons((prev) =>
          prev.map((entry) => entry.seasonNumber === seasonNumber ? {
            ...entry,
            ...normalizedSeason,
            episodes,
            episodeCount: normalizedSeason.episodeCount ?? entry.episodeCount ?? episodes.length,
          } : entry)
        );
        return normalizedSeason;
      } catch (seasonError) {
        console.error("Failed to load season details", seasonError);
        setSeasonErrors((prev) => ({
          ...prev,
          [seasonNumber]: "Could not load episodes for this season.",
        }));
        return null;
      } finally {
        setSeasonLoading((prev) => ({ ...prev, [seasonNumber]: false }));
      }
    });
    // By the dates known to whoever asked, not to whoever asked first.
    return loaded && applyDates(mergeVerifiedSeason(loaded, verified).episodes ?? []);
  }, [parsedId, applyDates, verified]);

  const canLoadSeasons = parsedId?.source === "tmdb" && parsedId.mediaType === "tv";
  const besideEpisode = useMemo(
    () => (openEpisode ? episodeNeighbors(seasons, openEpisode, canLoadSeasons) : { previous: null, next: null }),
    [canLoadSeasons, openEpisode, seasons]
  );
  const loadSeasonByNumber = useCallback((seasonNumber: number) => {
    const season = getSeasonByNumber(seasonNumber);
    if (season) void resolveSeasonEpisodes(season);
  }, [getSeasonByNumber, resolveSeasonEpisodes]);
  // At either end of a season the one beyond is loaded ahead, so stepping on is instant.
  useEffect(() => {
    for (const beside of [besideEpisode.previous, besideEpisode.next]) {
      if (beside?.kind === "season" && !seasonErrors[beside.seasonNumber]) loadSeasonByNumber(beside.seasonNumber);
    }
  }, [besideEpisode, loadSeasonByNumber, seasonErrors]);

  useEffect(() => {
    const wanted = parseEpisodeKey(episodeToRestore.current ?? "");
    const season = wanted && getSeasonByNumber(wanted.season);
    if (!season) return;
    if (!season.episodes) {
      if (canLoadSeasons && !seasonErrors[season.seasonNumber]) loadSeasonByNumber(season.seasonNumber);
      return;
    }
    episodeToRestore.current = undefined;
    const found = season.episodes.find((entry) => entry.episodeNumber === wanted.episode);
    if (found) setOpenEpisode(found);
  }, [canLoadSeasons, getSeasonByNumber, loadSeasonByNumber, seasonErrors]);

  // Auto-expand earliest season with unwatched episodes. When every season is
  // watched, keep the list collapsed and load only the last season so the quick
  // rail opens at the end of the show instead of inside season 1.
  // Wait for tracking data so we know which episodes are watched
  const seasonProgressLoaded = watchedSeasonProgress !== undefined || episodeArgs === "skip";
  const rewatchSeason = rewatchRun?.next?.season ?? null;

  useEffect(() => {
    if (
      seasons.length === 0 ||
      expandedSeasonsInitialized ||
      !trackingLoaded ||
      !seasonProgressLoaded ||
      (hasRewatch && rewatchProgress === undefined)
    ) {
      return;
    }
    // During a rewatch every season is watched. The effect below opens the one it is in.
    if (rewatchSeason !== null && getSeasonByNumber(rewatchSeason)) {
      setExpandedSeasonsInitialized(true);
      return;
    }

    // Sort seasons by season number (earliest first)
    const sortedSeasons = [...seasons].sort((a, b) => a.seasonNumber - b.seasonNumber);
    const getKnownEpisodeCount = (season: NormalizedSeason) => {
      const seasonEpisodeCount =
        season.episodeCount ?? season.episodes?.length ?? null;
      return typeof seasonEpisodeCount === "number" && seasonEpisodeCount > 0
        ? seasonEpisodeCount
        : null;
    };
    const countedSeasons = sortedSeasons.filter(
      (season) => getKnownEpisodeCount(season) !== null
    );

    const seasonWithUnwatched = countedSeasons.find(
      (season) =>
        getSeasonWatchedCount(season.seasonNumber) < (getKnownEpisodeCount(season) ?? 0)
    );
    const isEverySeasonWatched = !seasonWithUnwatched && countedSeasons.length > 0;

    const seasonToExpand = isEverySeasonWatched
      ? null
      : (seasonWithUnwatched?.seasonNumber ?? sortedSeasons[0]?.seasonNumber ?? null);
    const seasonToLoad = isEverySeasonWatched
      ? countedSeasons[countedSeasons.length - 1]
      : sortedSeasons.find((s) => s.seasonNumber === seasonToExpand);

    if (seasonToExpand !== null) {
      setExpandedSeasons({ [seasonToExpand]: true });
    }

    // Load episodes for the expanded season, or the last season for the rail
    if (seasonToLoad && !seasonToLoad.episodes && !seasonLoading[seasonToLoad.seasonNumber]) {
      void resolveSeasonEpisodes(seasonToLoad);
    }
    setExpandedSeasonsInitialized(true);
  }, [
    seasons,
    trackingLoaded,
    seasonProgressLoaded,
    getSeasonWatchedCount,
    seasonLoading,
    resolveSeasonEpisodes,
    expandedSeasonsInitialized,
    getSeasonByNumber,
    hasRewatch,
    rewatchProgress,
    rewatchSeason,
  ]);

  // Opens the season a rewatch is in, once for each rewatch. After that the viewer decides.
  const openedRewatchRef = useRef<string | null>(null);
  const rewatchStartedAt = rewatchRun?.startedAt ?? tracking?.homeRewatchStartedAt ?? null;
  useEffect(() => {
    if (!expandedSeasonsInitialized || rewatchSeason === null || !getSeasonByNumber(rewatchSeason)) return;
    const rewatch = `${id}:${rewatchStartedAt}`;
    if (openedRewatchRef.current === rewatch) return;
    openedRewatchRef.current = rewatch;
    setExpandedSeasons((prev) => ({ ...prev, [rewatchSeason]: true }));
  }, [expandedSeasonsInitialized, getSeasonByNumber, id, rewatchSeason, rewatchStartedAt]);
  // The rail needs the episodes of the season that comes next, also when the last one ends.
  useEffect(() => {
    if (rewatchSeason === null || !canLoadSeasons || seasonErrors[rewatchSeason]) return;
    if (getSeasonByNumber(rewatchSeason)?.episodes === undefined) loadSeasonByNumber(rewatchSeason);
  }, [canLoadSeasons, getSeasonByNumber, loadSeasonByNumber, rewatchSeason, seasonErrors]);

  useEffect(() => {
    if (!parsedId) {
      setError("Invalid show ID.");
      setIsLoading(false);
      return;
    }

    let isCancelled = false;

    // Credits are secondary content, so they never block or fail the page.
    const loadCreditsInBackground = (loadCredits: () => Promise<ShowCredits>) => {
      setIsLoadingCredits(true);
      void loadCredits()
        .then((nextCredits) => {
          if (!isCancelled) setCredits(nextCredits);
        })
        .catch((creditsError) => {
          if (!isCancelled) {
            console.warn("Could not load show credits", creditsError);
            setCredits(EMPTY_SHOW_CREDITS);
          }
        })
        .finally(() => {
          if (!isCancelled) setIsLoadingCredits(false);
        });
    };

    const loadShow = async () => {
      setIsLoading(true);
      setError(null);
      setTrackingError(null);
      setShow(null);
      setOriginalLanguage(undefined);
      setCredits(null);
      setIsLoadingCredits(false);
      setSeasons([]);
      setExpandedSeasons({});
      setExpandedSeasonsInitialized(false);
      setSeasonLoading({});
      setSeasonErrors({});
      setPendingOverrides({});
      setPendingEpisodeKeys({});
      setSeasonActionLoading({});
      setIsRailLoadingMore(false);
      setEpisodeWatchCounts({});
      setHasRailInitialized(false);
      setIsMarkingShow(false);
      setMovieWatchCount(null);
      setWatchActionTarget(null);
      setEarlyMark(null);
      setIsWatchActionRunning(false);
      setNextSeasonPrompt(null);
      setPreviousEpisodesPrompt(null);
      setIsPreviousEpisodesPromptRunning(false);
      setIsNavigatingToNextSeason(false);

      try {
        if (parsedId.source === "tmdb") {
          const tmdbMediaType = parsedId.mediaType === "movie" ? "movie" : "tv";
          const details = await getTmdbShowDetails(tmdbMediaType, parsedId.externalId, {
            includeCredits: true,
          });
          if (isCancelled) return;

          const normalized = normalizeTmdbShowDetails(tmdbMediaType, details);
          setShow(normalized);
          setOriginalLanguage((details as { original_language?: string }).original_language);
          setCredits(normalizeTmdbCredits(tmdbMediaType, details));

          if (parsedId.mediaType === "tv") {
            setSeasons(
              createSeasonPlaceholders(normalized.totalSeasons ?? 0, details.seasons)
            );
          }
          return;
        }

        if (parsedId.source === "tvmaze") {
          const [tvMazeShow, tvMazeEpisodes] = await Promise.all([
            getTvMazeShow(parsedId.externalId),
            getTvMazeShowEpisodes(parsedId.externalId).catch((episodeError) => {
              console.warn("Could not load TVMaze episodes", episodeError);
              return [] as Awaited<ReturnType<typeof getTvMazeShowEpisodes>>;
            }),
          ]);
          if (isCancelled) return;

          const normalized = normalizeTvMazeShow(tvMazeShow, tvMazeEpisodes);
          setShow(normalized);
          loadCreditsInBackground(() => getTvMazeCredits(parsedId.externalId));
          const normalizedSeasons = normalizeTvMazeSeasons(
            tvMazeEpisodes,
            normalized.posterUrl
          );
          setSeasons(
            normalizedSeasons.length > 0
              ? normalizedSeasons
              : createTvMazeSeasonPlaceholders(normalized.totalSeasons)
          );
          return;
        }

        if (parsedId.source === "imdb") {
          const tmdbResult = await findTmdbByImdbId(parsedId.externalId);
          const tmdbMatch = tmdbResult?.items.find(
            (item) => item.mediaType === parsedId.mediaType
          );

          if (tmdbMatch?.tmdbId) {
            const tmdbMediaType = tmdbMatch.mediaType === "movie" ? "movie" : "tv";
            const details = await getTmdbShowDetails(tmdbMediaType, tmdbMatch.tmdbId, {
              includeCredits: true,
            });
            if (isCancelled) return;

            const normalized = normalizeTmdbShowDetails(tmdbMediaType, details);
            setShow(normalized);
            setOriginalLanguage((details as { original_language?: string }).original_language);
            setCredits(normalizeTmdbCredits(tmdbMediaType, details));

            if (tmdbMatch.mediaType === "tv") {
              setSeasons(
                createSeasonPlaceholders(normalized.totalSeasons ?? 0, details.seasons)
              );
            }
            return;
          }

          if (parsedId.mediaType === "tv") {
            const tvMazeShow = await lookupTvMazeShowByImdb(parsedId.externalId);
            const tvMazeEpisodes = await getTvMazeShowEpisodes(tvMazeShow.id).catch(
              (episodeError) => {
                console.warn("Could not load TVMaze episodes for IMDb route", episodeError);
                return [] as Awaited<ReturnType<typeof getTvMazeShowEpisodes>>;
              }
            );
            if (isCancelled) return;

            const normalized = normalizeTvMazeShow(tvMazeShow, tvMazeEpisodes);
            setShow(normalized);
            loadCreditsInBackground(() => getTvMazeCredits(tvMazeShow.id));
            const normalizedSeasons = normalizeTvMazeSeasons(
              tvMazeEpisodes,
              normalized.posterUrl
            );
            setSeasons(
              normalizedSeasons.length > 0
                ? normalizedSeasons
                : createTvMazeSeasonPlaceholders(normalized.totalSeasons)
            );
            return;
          }

          throw new Error("Show not found for IMDb route.");
        }

        if (parsedId.source === "anilist") {
          let normalized: NormalizedShow | null = null;
          try {
            normalized = await getAniListMediaById(parsedId.externalId);
          } catch (anilistError) {
            console.warn("Failed to load from AniList (CORS or network error):", anilistError);
          }
          if (isCancelled) return;
          if (!normalized) {
            throw new Error("Anime not found. AniList may be unavailable.");
          }

          // Episode metadata is optional. Show the title and cast even if Jikan is slow.
          setShow(normalized);
          loadCreditsInBackground(() => getAniListCredits(parsedId.externalId));
          if (normalized.totalEpisodes) {
            setSeasons(createAnimeSeason(normalized.totalEpisodes, [], normalized.backdropUrl ?? normalized.posterUrl));
          }
          setIsLoading(false);

          let animeEpisodes: NormalizedEpisode[] = [];
          let animePage1HasNext = false;
          if (typeof normalized.malId === "number") {
            try {
              const page1 = await getJikanAnimeEpisodesPage(
                normalized.malId,
                FIRST_EPISODE_PAGE
              );
              animeEpisodes = page1.episodes;
              animePage1HasNext = page1.hasNextPage;
            } catch (episodeError) {
              console.warn("Could not load Jikan episodes for AniList anime", episodeError);
            }
          }

          if (isCancelled) return;
          if (animeEpisodes.length || !normalized.totalEpisodes) {
            setSeasons(createAnimeSeason(normalized.totalEpisodes, animeEpisodes, normalized.backdropUrl ?? normalized.posterUrl));
          }

          if (
            typeof normalized.malId === "number" &&
            shouldRefreshFullAnimeEpisodes(
              animePage1HasNext,
              normalized.totalEpisodes,
              animeEpisodes
            )
          ) {
            void getJikanAnimeEpisodes(
              normalized.malId,
              FULL_JIKAN_EPISODE_PAGE_BUDGET
            )
              .then((fullEpisodes) => {
                if (isCancelled || fullEpisodes.length === 0) {
                  return;
                }

                setSeasons(
                  createAnimeSeason(
                    normalized.totalEpisodes,
                    fullEpisodes,
                    normalized.backdropUrl ?? normalized.posterUrl
                  )
                );
              })
              .catch((episodeError) => {
                if (!isCancelled) {
                  console.warn("Could not refresh full Jikan episodes for AniList anime", episodeError);
                }
              });
          }
          return;
        }

        const [jikanShow, jikanPage1] = await Promise.all([
          getJikanAnime(parsedId.externalId),
          getJikanAnimeEpisodesPage(
            parsedId.externalId,
            FIRST_EPISODE_PAGE
          ).catch(() => ({
            episodes: [] as NormalizedEpisode[],
            hasNextPage: false,
          })),
        ]);
        if (isCancelled) return;
        const jikanEpisodes = jikanPage1.episodes;

        let resolvedShow = jikanShow;
        try {
          const mappedAniList = await getAniListMediaByMalId(parsedId.externalId);
          if (mappedAniList) {
            resolvedShow = {
              ...jikanShow,
              ...mappedAniList,
              malId: parsedId.externalId,
              title: mappedAniList.title ?? jikanShow.title,
              overview: mappedAniList.overview ?? jikanShow.overview,
              posterUrl: mappedAniList.posterUrl ?? jikanShow.posterUrl,
              backdropUrl: mappedAniList.backdropUrl ?? jikanShow.backdropUrl,
              firstAired: mappedAniList.firstAired ?? jikanShow.firstAired,
              totalEpisodes: mappedAniList.totalEpisodes ?? jikanShow.totalEpisodes,
              episodeRuntime: mappedAniList.episodeRuntime ?? jikanShow.episodeRuntime,
            };
          }
        } catch (mappingError) {
          console.warn("Could not map Jikan anime to AniList", mappingError);
        }

        setShow(resolvedShow);
        const mappedAnilistId = resolvedShow.anilistId;
        if (typeof mappedAnilistId === "number") {
          loadCreditsInBackground(() => getAniListCredits(mappedAnilistId));
        }
        setSeasons(
          createAnimeSeason(
            resolvedShow.totalEpisodes,
            jikanEpisodes,
            resolvedShow.backdropUrl ?? resolvedShow.posterUrl
          )
        );

        if (
          shouldRefreshFullAnimeEpisodes(
            jikanPage1.hasNextPage,
            resolvedShow.totalEpisodes,
            jikanEpisodes
          )
        ) {
          void getJikanAnimeEpisodes(
            parsedId.externalId,
            FULL_JIKAN_EPISODE_PAGE_BUDGET
          )
            .then((fullEpisodes) => {
              if (isCancelled || fullEpisodes.length === 0) {
                return;
              }

              setSeasons(
                createAnimeSeason(
                  resolvedShow.totalEpisodes,
                  fullEpisodes,
                  resolvedShow.backdropUrl ?? resolvedShow.posterUrl
                )
              );
            })
            .catch((episodeError) => {
              if (!isCancelled) {
                console.warn("Could not refresh full Jikan episodes for MAL anime", episodeError);
              }
            });
        }
      } catch (loadError) {
        if (isCancelled) return;
        console.error("Failed to load show detail", loadError);
        setError("Could not load show details right now.");
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    };

    void loadShow();
    return () => { isCancelled = true; };
  }, [parsedId, setTrackingError]);

  useEffect(() => {
    if (!isAuthenticated || !trackingLoaded || !isInWatchlist || showLookupArgs === "skip") {
      return;
    }

    const refreshKey = JSON.stringify(showLookupArgs);
    if (metadataRefreshKeyRef.current === refreshKey) {
      return;
    }

    metadataRefreshKeyRef.current = refreshKey;
    void refreshTrackedShowMetadata(showLookupArgs).catch((refreshError) => {
      console.warn("Background tracked show metadata refresh failed", refreshError);
      metadataRefreshKeyRef.current = null;
    });
  }, [
    isAuthenticated,
    isInWatchlist,
    refreshTrackedShowMetadata,
    showLookupArgs,
    trackingLoaded,
  ]);

  const handleRemoveFromWatchlist = async () => {
    if (!show) return;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }
    if (!trackingLoaded) {
      setTrackingError("Tracking is still loading. Please try again.");
      return;
    }
    if (!isInWatchlist) return;

    const payload = buildShowPayload(show);
    const before = { tracking, progress: watchedSeasonProgress };
    const ticks = seasonWatchedKeys;
    const counts = episodeWatchCounts;
    const watchedAt = episodeWatchedAt;
    const movieCount = movieWatchCount;
    statusTurnRef.current += 1;
    movieTurn.current += 1;
    setOptimisticTrackingStatus(null);
    setOptimisticIsInWatchlist(null);
    setTrackingError(null);
    setIsStatusMenuVisible(false);
    selectionFeedback();
    showNotice({
      message: "Removed from Library",
      action: {
        label: "Undo",
        failed: "Couldn't bring it back",
        run: async () => {
          // This page still knows which episodes were watched. The rest is loaded once it is saved.
          seasonLoadGenerationRef.current += 1;
          setSeasonWatchedKeys(ticks);
          setEpisodeWatchCounts(counts);
          setEpisodeWatchedAt(watchedAt);
          setMovieWatchCount(movieCount);
          let undone = false;
          try {
            bringingBackRef.current = libraryChanges.undoRemove({ show: payload }, before, seasonWatchedKeysRef);
            undone = await bringingBackRef.current;
          } finally {
            bringingBackRef.current = null;
            if (undone) setWatchedKeysLoad((count) => count + 1);
            else resetLocalTrackingProgress();
          }
          return undone;
        },
      },
    });
    try {
      await libraryChanges.remove({ show: payload });
    } catch (mutationError) {
      console.error("Failed to remove show from watchlist", mutationError);
      showNotice({ message: "Couldn't remove it. Try again." });
    }
  };

  const handleToggleFavorite = async () => {
    if (!show) return;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }
    if (!trackingLoaded) {
      setTrackingError("Tracking is still loading. Please try again.");
      return;
    }

    setTrackingError(null);
    selectionFeedback();
    try {
      await libraryChanges.setFavorite({
        show: buildShowPayload(show),
        isFavorite: !(tracking?.isFavorite ?? false),
      });
    } catch (mutationError) {
      console.error("Failed to update favorite status", mutationError);
      showNotice({ message: "Couldn't update your favorites. Try again." });
    }
  };

  const handleRepairTracking = async () => {
    if (!show) return;
    if (!canTrackShow || showLookupArgs === "skip") {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }
    if (!trackingLoaded) {
      setTrackingError("Tracking is still loading. Please try again.");
      return;
    }
    if (!isInWatchlist) {
      setTrackingError("Track this title before refreshing tracking.");
      return;
    }
    if (isRepairingTracking) {
      return;
    }

    setIsRepairingTracking(true);
    setTrackingError(null);
    setTrackingNotice(null);

    try {
      const result = await repairTrackingForShow(showLookupArgs);
      if (result.reason === "not_tracked") {
        setTrackingError("Track this title before refreshing tracking.");
        return;
      }
      if (result.reason !== "ok") {
        setTrackingError("Could not refresh tracking for this title.");
        return;
      }

      setTrackingNotice("Tracking refreshed.");
    } catch (mutationError) {
      console.error("Failed to repair tracking for show", mutationError);
      setTrackingError("Could not refresh tracking for this title.");
    } finally {
      setIsRepairingTracking(false);
    }
  };

  const handleSetTrackingStatus = async (
    nextStatus: ShowTrackingStatus,
    companionOptions?: { watchingWithOthers?: boolean; watchingWithNames?: string[] }
  ) => {
    if (!show) return false;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return false;
    }
    if (!trackingLoaded) {
      setTrackingError("Tracking is still loading. Please try again.");
      return false;
    }
    const wasEditing = isStatusMenuVisible;
    setTrackingError(null);
    setIsStatusMenuVisible(false);
    if (
      isInWatchlist &&
      isTrackingStatusSelectionUnchanged(
        tracking?.status,
        nextStatus,
        tracking?.watchingWithOthers === true ||
          (tracking?.watchingWithNames?.length ?? 0) > 0
      ) &&
      companionOptions === undefined
    ) {
      return true;
    }

    const payload = buildShowPayload(show);
    if (!isInWatchlist || wasEditing) confirmTrackingChange();
    // The status is on screen at once and saved behind it. A new anime is added
    // together with its other seasons first, which takes a moment.
    const isNewAnime = !isInWatchlist && show.mediaType === "anime";
    const turn = ++statusTurnRef.current;
    setOptimisticTrackingStatus(isNewAnime ? nextStatus : null);
    setOptimisticIsInWatchlist(isNewAnime ? true : null);
    try {
      if (isNewAnime) {
        isAddingAnimeRef.current = true;
        try {
          await addAnimeToWatchlistWithRelations(payload);
        } finally {
          isAddingAnimeRef.current = false;
        }
        // They picked another status meanwhile, or removed it again. That is what counts.
        if (turn !== statusTurnRef.current) return true;
      }
      await libraryChanges.setStatus({
        show: payload,
        status: nextStatus,
        watchingWithOthers: companionOptions?.watchingWithOthers,
        watchingWithNames: companionOptions?.watchingWithNames,
      });
      return true;
    } catch (mutationError) {
      console.error("Failed to update watch status", mutationError);
      showNotice({ message: "Couldn't save the status. Try again." });
      return false;
    } finally {
      if (isNewAnime && turn === statusTurnRef.current) {
        setOptimisticTrackingStatus(null);
        setOptimisticIsInWatchlist(null);
      }
    }
  };

  const openTrackingEditor = () => {
    setTrackingError(null);
    setIsStatusMenuVisible(true);
  };

  const singleShowShare = useMemo(() => show ? {
    title: show.title,
    context: "Single show",
    shows: [toShareShow(show, show.id)],
  } : null, [show]);
  const openShowShare = () => setShareCollection(singleShowShare);

  const handleOpenStatusMenu = () => {
    if (!isInWatchlist && show?.mediaType !== "movie") {
      void handleSetTrackingStatus("plan_to_watch");
      return;
    }
    openTrackingEditor();
  };

  useEffect(() => {
    if (posterAction) router.setParams({ posterAction: undefined });
  }, [posterAction, router]);

  const handleAddToWatchlist = () => {
    if (!show) return;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }
    if (!trackingLoaded) {
      setTrackingError("Tracking is still loading. Please try again.");
      return;
    }
    if (isInWatchlist) {
      return;
    }
    setTrackingError(null);
    void handleSetTrackingStatus("plan_to_watch");
  };

  const handleToggleLibrary = () => {
    if (isInWatchlist) {
      void handleRemoveFromWatchlist();
      return;
    }

    handleAddToWatchlist();
  };

  const runEpisodeToggle = async (
    episode: NormalizedEpisode,
    action: "toggle" | "rewatch",
    rewatchOptions?: {
      showOnHome?: boolean;
      onlyPendingInRewatch?: boolean;
      expectedStartedAt?: number;
      expectedWatchCount?: number;
      expectedWatchedAt?: number;
    }
  ) => {
    if (!show) return;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.", episodeKeyOf(episode));
      return;
    }

    const key = episodeKeyOf(episode);
    if (pendingEpisodeKeys[key]) return;

    const wasWatched = watchedEpisodeKeys.has(key);

    if (action === "toggle") {
      setPendingOverrides((prev) => ({ ...prev, [key]: !wasWatched }));
    }

    setPendingEpisodeKeys((prev) => ({ ...prev, [key]: true }));
    setTrackingError(null);

    try {
      const result = await toggleEpisodeWatched({
        show: buildShowPayload(show),
        ...markOptions,
        season: episode.seasonNumber,
        episode: episode.episodeNumber,
        runtime: episode.runtime,
        action,
        ...rewatchOptions,
        ...(rewatchOptions?.showOnHome && { seasonLimits }),
        watched: action === "toggle" ? !wasWatched : undefined,
        ...(action === "toggle" && !wasWatched && episode.scheduledAt && episode.scheduledAt > Date.now()
          ? {
            confirmedEarlyAt: episode.scheduledAt,
            confirmedDatedEpisodes: datedEpisodes(getSeasonByNumber(episode.seasonNumber)?.episodes ?? [], Date.now(), episode),
            confirmedSeasonSizes: seasons.filter(s => s.seasonNumber > 0)
              .sort((a, b) => a.seasonNumber - b.seasonNumber)
              .map((s, i) => s.seasonNumber === i + 1 ? (s.episodeCount ?? s.episodes?.length ?? 0) : 0),
          } : {}),
      });
      if (action === "rewatch" ? result.isRewatch : !wasWatched) confirmTrackingChange();

      if (action === "rewatch" && result.watched && result.watchCount) {
        setEpisodeWatchCounts((prev) => ({
          ...prev,
          [key]: result.watchCount,
        }));
        if (result.watchedAt !== undefined) {
          const watchedAt = result.watchedAt;
          setEpisodeWatchedAt((prev) => ({
            ...prev,
            [key]: watchedAt,
          }));
        }
      }

      if (action === "toggle") {
        if (wasWatched && result.watched) {
          setPendingOverrides((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          setTrackingError("Your watch history changed on another device. Review it and try again.", key);
          return result;
        }
        if (wasWatched) {
          setEpisodeWatchCounts((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          setEpisodeWatchedAt((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          // Also update seasonWatchedKeys to remove the unwatched episode
          const seasonNum = episode.seasonNumber;
          setSeasonWatchedKeys((prev) => {
            const seasonKeys = prev[seasonNum];
            if (!seasonKeys) return prev;
            const newSeasonKeys = new Set(seasonKeys);
            newSeasonKeys.delete(key);
            return { ...prev, [seasonNum]: newSeasonKeys };
          });
          // Update tracking status if unwatching causes status to drop from completed
          if (
            activeTrackingStatus === "completed" &&
            show?.totalEpisodes &&
            totalWatchedEpisodesCount - 1 < show.totalEpisodes
          ) {
            setOptimisticTrackingStatus("watching");
          }
        } else {
          setEpisodeWatchCounts((prev) => ({
            ...prev,
            [key]: 1,
          }));
          // Also update seasonWatchedKeys to add the watched episode
          const seasonNum = episode.seasonNumber;
          setSeasonWatchedKeys((prev) => {
            const seasonKeys = prev[seasonNum] ?? new Set<string>();
            const newSeasonKeys = new Set(seasonKeys);
            newSeasonKeys.add(key);
            return { ...prev, [seasonNum]: newSeasonKeys };
          });
        }
      }
      selectionFeedback();
      return result;
    } catch (mutationError) {
      console.error("Failed to update episode", mutationError);
      if (action === "toggle") {
        setPendingOverrides((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
      setTrackingError("Could not update episode status.", key);
      throw mutationError;
    } finally {
      setPendingEpisodeKeys((prev) => ({ ...prev, [key]: false }));
    }
  };

  // How many episodes each season is said to have. Anime has a single list, which can be half loaded.
  const seasonLimits = show?.mediaType === "tv" ? seasons.flatMap((season) => {
    const maxEpisode = Math.max(season.episodeCount ?? 0, ...(season.episodes ?? []).map((entry) => entry.episodeNumber));
    // Also the ones of unknown size: a season left out here is left out of the rewatch.
    return season.seasonNumber > 0 ? [{ season: season.seasonNumber, maxEpisode: season.episodeCount ? maxEpisode : 0 }] : [];
  }) : [];

  /** How many episodes a rewatch from here on would take in. */
  const rewatchScope = (from: { season: number; episode: number }) => countRewatchScope({
    from,
    excluded: new Set([...heldKeys, ...(tracking?.progressAliases ?? []).map((slot) => `${slot.season}:${slot.episode}`)]),
    seasons: seasons.map(({ seasonNumber }) => ({
      season: seasonNumber,
      keys: seasonWatchedKeys[seasonNumber] && !seasonWatchedKeyErrors[seasonNumber]
        ? Array.from(watchedEpisodeKeys).filter((key) => key.startsWith(`${seasonNumber}:`)) : undefined,
      watchedCount: getSeasonWatchedCount(seasonNumber),
      maxEpisode: seasonLimits.find((limit) => limit.season === seasonNumber)?.maxEpisode,
    })),
  });

  const shortCode = (episode: { seasonNumber: number; episodeNumber: number }) =>
    show?.mediaType === "anime" ? `E${episode.episodeNumber}` : `S${episode.seasonNumber} E${episode.episodeNumber}`;

  const startRewatch = async (start: RewatchStart = {}) => {
    if (!show || isRewatchChanging) return false;
    setIsRewatchChanging(true);
    setTrackingError(null);
    try {
      const { active, reason } = await startHomeRewatch({ show: buildShowPayload(show), ...start, seasonLimits });
      if (!active) {
        setTrackingError(reason === "not_caught_up"
          ? "Watch the episodes that are still waiting first. Then a rewatch can go on Home."
          : "There is nothing to rewatch from here.");
        return false;
      }
      confirmTrackingChange();
      selectionFeedback();
      showNotice({ message: "On Home under Rewatching" });
      return true;
    } catch (mutationError) {
      console.error("Failed to start the rewatch", mutationError);
      setTrackingError("Could not start the rewatch. Please try again.");
      return false;
    } finally {
      setIsRewatchChanging(false);
    }
  };

  const stopRewatch = async () => {
    if (!show || isRewatchChanging || rewatchStartedAt === null) return false;
    setIsRewatchChanging(true);
    setTrackingError(null);
    try {
      const { stopped } = await stopHomeRewatch({ show: buildShowPayload(show), expectedStartedAt: rewatchStartedAt });
      if (!stopped) {
        setTrackingError("This rewatch was already changed on another device.");
        return false;
      }
      selectionFeedback();
      showNotice({ message: "Off Home. Your watches stay counted" });
      return true;
    } catch (mutationError) {
      console.error("Failed to stop the rewatch", mutationError);
      setTrackingError("Could not stop the rewatch. Please try again.");
      return false;
    } finally {
      setIsRewatchChanging(false);
    }
  };

  /** Takes back the last watch of an episode, and nothing from before it. */
  const undoRewatch = async (episode: NormalizedEpisode, expectedWatchCount: number | undefined, expectedWatchedAt?: number) => {
    if (!show) return false;
    const key = episodeKeyOf(episode);
    setPendingEpisodeKeys((prev) => ({ ...prev, [key]: true }));
    setTrackingError(null);
    try {
      const { undone, watchCount, watchedAt } = await undoEpisodeRewatch({
        show: buildShowPayload(show),
        season: episode.seasonNumber,
        episode: episode.episodeNumber,
        expectedWatchCount,
        expectedWatchedAt,
      });
      if (undone) {
        setEpisodeWatchCounts((prev) => {
          const next = { ...prev };
          if (watchCount > 1) next[key] = watchCount;
          else delete next[key];
          return next;
        });
        setEpisodeWatchedAt((prev) => {
          const next = { ...prev };
          if (watchCount > 1 && watchedAt !== undefined) next[key] = watchedAt;
          else delete next[key];
          return next;
        });
        selectionFeedback();
      }
      return undone;
    } catch (mutationError) {
      console.error("Failed to undo the rewatch", mutationError);
      return false;
    } finally {
      setPendingEpisodeKeys((prev) => ({ ...prev, [key]: false }));
    }
  };

  const undoRewatchFromPage = async (
    episode: NormalizedEpisode,
    expected?: { watchCount?: number; watchedAt?: number }
  ) => {
    const key = episodeKeyOf(episode);
    if (pendingEpisodeKeys[key]) return;
    // When a menu or open swipe captured a watch snapshot, never fall back to a
    // newer live watch that arrived while the control stayed open.
    const expectedCount = expected ? expected.watchCount : episodeWatchCounts[key];
    const expectedAt = expected ? expected.watchedAt : episodeWatchedAt[key];
    if (!expectedCount || expectedCount <= 1 || expectedAt === undefined) {
      setTrackingError("Could not undo that rewatch. Please try again.", key);
      return;
    }
    if (!(await undoRewatch(episode, expectedCount, expectedAt))) {
      setTrackingError("Could not undo that rewatch. Please try again.", key);
    }
  };

  /** One tap in the rewatch on Home. A second tap, or another device, adds nothing. */
  const markRewatched = async (episode: NormalizedEpisode, expectedStartedAt: number) => {
    const isLast = !!rewatchRun && rewatchRun.completedCount + 1 >= rewatchRun.totalCount;
    const result = await runEpisodeToggle(episode, "rewatch", { onlyPendingInRewatch: true, expectedStartedAt });
    if (!result?.isRewatch) return;
    showNotice({
      message: isLast ? "Rewatch finished" : `Rewatched ${shortCode(episode)}`,
      action: { label: "Undo", failed: "Couldn't undo that", run: () => undoRewatch(episode, result.watchCount, result.watchedAt) },
    });
  };

  const markRewatchedTogether = async (episodes: NormalizedEpisode[], expectedStartedAt: number) => {
    if (!show) return false;
    const keys = episodes.map(episodeKeyOf);
    const setPending = (pending: boolean) =>
      setPendingEpisodeKeys((prev) => ({ ...prev, ...Object.fromEntries(keys.map((key) => [key, pending])) }));
    setPending(true);
    setTrackingError(null);
    try {
      const { updatedCount } = await batchRewatchEpisodes({
        show: buildShowPayload(show),
        ...markOptions,
        onlyPendingInRewatch: true,
        expectedStartedAt,
        episodes: episodes.map((entry) => ({ season: entry.seasonNumber, episode: entry.episodeNumber, runtime: entry.runtime })),
      });
      confirmTrackingChange();
      selectionFeedback();
      const finished = rewatchRun?.startedAt === expectedStartedAt &&
        rewatchRun.completedCount + updatedCount >= rewatchRun.totalCount;
      if (updatedCount) {
        showNotice({ message: finished ? "Rewatch finished" : `Rewatched ${updatedCount} episode${updatedCount === 1 ? "" : "s"}` });
      }
      return true;
    } catch (mutationError) {
      console.error("Failed to mark episodes rewatched", mutationError);
      setTrackingError("Could not update episode status.", keys[keys.length - 1]);
      return false;
    } finally {
      setPending(false);
    }
  };

  /** The check of an episode still to do in the rewatch. */
  const handleRewatchTap = async (episode: NormalizedEpisode, expectedStartedAt?: number) => {
    if (!rewatchRun || pendingEpisodeKeys[episodeKeyOf(episode)]) return;
    if (expectedStartedAt !== undefined && expectedStartedAt !== rewatchRun.startedAt) return;
    const { startedAt } = rewatchRun;
    const skipped = skippedInRewatch(rewatchRun, { season: episode.seasonNumber, episode: episode.episodeNumber },
      (key) => !!pendingEpisodeKeys[key]);
    if (!skipped.length) {
      await markRewatched(episode, startedAt).catch(() => {});
      return;
    }
    setTrackingError(null);
    setIsCatchUpSheetMounted(true);
    setPreviousEpisodesPrompt({
      episode,
      // Their seasons may not be loaded. Saving needs no more than the numbers.
      missingEpisodes: skipped.map((entry) =>
        getSeasonByNumber(entry.season)?.episodes?.find((found) => found.episodeNumber === entry.episode) ??
        { id: `rewatch:${entry.season}:${entry.episode}`, seasonNumber: entry.season, episodeNumber: entry.episode }),
      completedSeasonName: "",
      shouldPromptNextSeason: false,
      // The sheet can stay open while another device starts a new one.
      rewatch: { startedAt },
    });
  };

  const markEpisodesWatchedBatch = async (
    episodes: NormalizedEpisode[],
    options?: {
      completedSeasonNumber?: number;
      completedSeasonName?: string;
      shouldPromptNextSeason?: boolean;
    }
  ) => {
    // The one that was asked for comes last. The others are catching up to it.
    const askedFor = episodes.length ? episodeKeyOf(episodes[episodes.length - 1]) : undefined;
    if (!show || !canTrackShow) {
      setTrackingError("This title cannot be tracked yet.", askedFor);
      return false;
    }

    const uniqueEpisodes = Array.from(
      new Map(
        episodes.map((entry) => [`${entry.seasonNumber}:${entry.episodeNumber}`, entry])
      ).values()
    );
    if (!uniqueEpisodes.length) {
      return true;
    }

    const episodeKeys = uniqueEpisodes.map(
      (entry) => `${entry.seasonNumber}:${entry.episodeNumber}`
    );
    const seasonNumbers = Array.from(
      new Set(uniqueEpisodes.map((entry) => entry.seasonNumber))
    );
    setTrackingError(null);
    setPendingOverrides((prev) => {
      const next = { ...prev };
      for (const key of episodeKeys) {
        next[key] = true;
      }
      return next;
    });
    setPendingEpisodeKeys((prev) => {
      const next = { ...prev };
      for (const key of episodeKeys) {
        next[key] = true;
      }
      return next;
    });
    setSeasonActionLoading((prev) => {
      const next = { ...prev };
      for (const seasonNumber of seasonNumbers) {
        next[seasonNumber] = true;
      }
      return next;
    });

    try {
      const result = await batchMarkEpisodesWatched({
        show: buildShowPayload(show),
        ...markOptions,
        episodes: uniqueEpisodes.map((entry) => ({
          season: entry.seasonNumber,
          episode: entry.episodeNumber,
          runtime: entry.runtime,
        })),
      });

      setEpisodeWatchCounts((prev) => {
        const next = { ...prev };
        for (const key of episodeKeys) {
          next[key] = next[key] ?? 1;
        }
        return next;
      });
      setSeasonWatchedKeys((prev) => {
        const next = { ...prev };
        for (const entry of uniqueEpisodes) {
          const seasonKeys = next[entry.seasonNumber] ?? new Set<string>();
          const updatedSeasonKeys = new Set(seasonKeys);
          updatedSeasonKeys.add(`${entry.seasonNumber}:${entry.episodeNumber}`);
          next[entry.seasonNumber] = updatedSeasonKeys;
        }
        return next;
      });

      if (isTrackingStatus(result.status)) {
        setOptimisticTrackingStatus(result.status);
      }

      if (
        options?.shouldPromptNextSeason &&
        typeof options.completedSeasonNumber === "number"
      ) {
        void maybePromptMoveToNextSeason(
          options.completedSeasonNumber,
          options.completedSeasonName
        );
      }

      selectionFeedback();
      return true;
    } catch (mutationError) {
      console.error("Failed to mark episodes watched", mutationError);
      setPendingOverrides((prev) => {
        const next = { ...prev };
        for (const key of episodeKeys) {
          delete next[key];
        }
        return next;
      });
      setTrackingError("Could not update episode status.", askedFor);
      return false;
    } finally {
      setPendingEpisodeKeys((prev) => {
        const next = { ...prev };
        for (const key of episodeKeys) {
          next[key] = false;
        }
        return next;
      });
      setSeasonActionLoading((prev) => {
        const next = { ...prev };
        for (const seasonNumber of seasonNumbers) {
          next[seasonNumber] = false;
        }
        return next;
      });
    }
  };

  const getPreviousUnwatchedEpisodes = useCallback(
    async (targetEpisode: NormalizedEpisode) => {
      const generation = seasonLoadGenerationRef.current;
      const relevantSeasons = seasons
        .filter((season) => season.seasonNumber <= targetEpisode.seasonNumber)
        .sort((a, b) => a.seasonNumber - b.seasonNumber);

      // During Undo the server can still return the empty, removed library.
      const wasBringingBack = Boolean(bringingBackRef.current);
      if (bringingBackRef.current && !(await bringingBackRef.current.catch(() => false))) return null;
      const inWatchlistNow = wasBringingBack || isInWatchlistRef.current;
      const loaded = trackingArgs !== "skip" && inWatchlistNow
        ? await loadSeasonKeysTogether({
            seasons: relevantSeasons
              .map((season) => season.seasonNumber)
              .filter((number) => !seasonWatchedKeysRef.current[number]),
            askTogether: (numbers) =>
              convex.query(api.shows.getWatchedEpisodesForSeasons, { ...trackingArgs, seasons: numbers }),
            askOne: (season) => getWatchedEpisodesForSeasonAction({ ...trackingArgs, season }),
          })
        : new Map<number, Set<string>>();

      if (generation !== seasonLoadGenerationRef.current || bringingBackRef.current) return null;
      if (loaded.size) {
        setSeasonWatchedKeys((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [number, keys] of loaded) {
            if (!next[number]) {
              next[number] = keys;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }

      const result = await findPreviousUnwatchedEpisodes({
        seasons: relevantSeasons,
        target: targetEpisode,
        loaded,
        currentKeys: () => seasonWatchedKeysRef.current,
        pendingOverrides: () => pendingOverridesRef.current,
        resolveSeasonEpisodes,
        isReleased: (episode) => canIncludeInBulk(episode),
      });
      return generation === seasonLoadGenerationRef.current && !bringingBackRef.current ? result : null;
    },
    [convex, getWatchedEpisodesForSeasonAction, resolveSeasonEpisodes, seasons, trackingArgs]
  );

  // Loaded seasons count exact keys; later seasons that are not loaded use their progress counts.
  const countLaterWatchedEpisodes = (anchor: NormalizedEpisode) => {
    if (heldKeys.has(getEpisodePositionKey(anchor))) return 0;
    let count = 0;
    for (const key of watchedEpisodeKeys) {
      if (heldKeys.has(key)) continue;
      const position = parseEpisodeKey(key);
      if (
        position && (
          (position.season === anchor.seasonNumber && position.episode > anchor.episodeNumber) ||
          (position.season > anchor.seasonNumber && seasonWatchedKeys[position.season] !== undefined &&
            !seasonWatchedKeyErrors[position.season])
        )
      ) {
        count++;
      }
    }
    for (const season of seasons) {
      if (season.seasonNumber > anchor.seasonNumber &&
          (seasonWatchedKeys[season.seasonNumber] === undefined || seasonWatchedKeyErrors[season.seasonNumber])) {
        count += getSeasonWatchedCount(season.seasonNumber);
        // The range action also removes historical split coordinates,
        // even though progress counts the corresponding story only once.
        count += tracking?.progressAliases?.filter(s => s.season === season.seasonNumber).length ?? 0;
        if (!timing?.afterAirtime) count -= preCounted.filter(s => s.season === season.seasonNumber).length;
      }
    }
    return count;
  };

  const openEpisodeWatchActions = async (
    episode: NormalizedEpisode,
    laterWatchedCount: number,
    unwatchOnly: boolean
  ) => {
    // The server only removes a watch from an early listing if it is on the
    // confirmed list, so include the seasons that are still collapsed.
    const confirmed = new Set(watchedEpisodeKeys);
    if (laterWatchedCount > 0 && trackingArgs !== "skip" && Boolean(tracking?.listing || tracking?.verifiedChecklist)) {
      const generation = seasonLoadGenerationRef.current;
      try {
        const loaded = await loadSeasonKeysTogether({
          seasons: seasons.map(s => s.seasonNumber).filter(number => number > episode.seasonNumber &&
            (seasonWatchedKeys[number] === undefined || seasonWatchedKeyErrors[number])),
          askTogether: numbers => convex.query(api.shows.getWatchedEpisodesForSeasons, { ...trackingArgs, seasons: numbers }),
          askOne: season => getWatchedEpisodesForSeasonAction({ ...trackingArgs, season }),
        });
        for (const keys of loaded.values()) for (const key of keys) confirmed.add(key);
      } catch {
        setTrackingError("Could not load your watched episodes. Please try again.", episodeKeyOf(episode));
        return;
      }
      if (generation !== seasonLoadGenerationRef.current) return;
    }
    const key = episodeKeyOf(episode);
    let expectedWatchCount = episodeWatchCountsData !== undefined ? (episodeWatchCounts[key] ?? 1) : undefined;
    let expectedWatchedAt: number | undefined = episodeWatchedAt[key];
    if (isInWatchlist && episodeWatchCountsData === undefined && trackingArgs !== "skip") {
      const generation = seasonLoadGenerationRef.current;
      try {
        const counts = await convex.query(api.shows.getEpisodeWatchCounts, trackingArgs);
        if (generation !== seasonLoadGenerationRef.current) return;
        const match = counts.find(
          (entry) => entry.season === episode.seasonNumber && entry.episode === episode.episodeNumber
        );
        expectedWatchCount = match?.count ?? 1;
        expectedWatchedAt = match?.lastWatchedAt;
      } catch {
        setTrackingError("Could not load your watch history. Please try again.", key);
        return;
      }
    }
    setWatchActionTarget({
      kind: "episode",
      title: episode.name ?? `Episode ${episode.episodeNumber}`,
      subtitle: `S${String(episode.seasonNumber).padStart(2, "0")}E${String(episode.episodeNumber).padStart(2, "0")}`,
      episode,
      laterWatchedCount,
      keepEpisodeKeys: Array.from(heldKeys),
      confirmedEpisodeKeys: confirmedRange(confirmed, heldKeys,
        { season: episode.seasonNumber, episode: episode.episodeNumber }),
      unwatchOnly,
      expectedWatchCount,
      expectedWatchedAt,
    });
  };

  const handleToggleEpisodeWatched = async (episode: NormalizedEpisode) => {
    const key = `${episode.seasonNumber}:${episode.episodeNumber}`;
    const wasWatched = watchedEpisodeKeys.has(key);
    const seasonEntry = getSeasonByNumber(episode.seasonNumber);
    const releasedEpisodes = getReleasedEpisodesForSeason(episode.seasonNumber);

    if (wasWatched) {
      if (rewatchRun?.states.get(key) === "pending") {
        await handleRewatchTap(episode);
        return;
      }
      await openEpisodeWatchActions(episode, countLaterWatchedEpisodes(episode), false);
      return;
    }

    if (episode.scheduledAt && episode.scheduledAt > Date.now()) {
      if (!episode.inferredAirtime) setEarlyMark(episode);
      return;
    }

    let previousCheck: Awaited<ReturnType<typeof getPreviousUnwatchedEpisodes>>;
    try {
      previousCheck = await getPreviousUnwatchedEpisodes(episode);
    } catch (checkError) {
      console.warn("Could not check earlier episodes", checkError);
      setTrackingError(
        checkError instanceof SeasonUnavailableError
          ? `Could not load season ${checkError.seasonNumber} to check earlier episodes. Please try again.`
          : "Could not check earlier episodes. Please try again.",
        key
      );
      return;
    }
    if (!previousCheck || previousCheck.targetAlreadyWatched) return;
    const { prior: missingPreviousEpisodes, watchedKeys: latestWatchedKeys } = previousCheck;
    if (missingPreviousEpisodes.length > 0) {
      const seasonJustCompletedWithBackfill = isSeasonCompletedWithBackfill(
        releasedEpisodes,
        key,
        latestWatchedKeys,
        missingPreviousEpisodes
      );

      setTrackingError(null);
      setIsCatchUpSheetMounted(true);
      setPreviousEpisodesPrompt({
        episode,
        missingEpisodes: missingPreviousEpisodes,
        completedSeasonName: seasonEntry?.name ?? `Season ${episode.seasonNumber}`,
        shouldPromptNextSeason: seasonJustCompletedWithBackfill,
      });
      return;
    }

    try {
      const watchedLatest = releasedEpisodes.filter((entry) =>
        latestWatchedKeys.has(`${entry.seasonNumber}:${entry.episodeNumber}`)
      ).length;
      const seasonJustCompleted =
        releasedEpisodes.length > 0 &&
        watchedLatest < releasedEpisodes.length &&
        watchedLatest + 1 >= releasedEpisodes.length;
      await markEpisodesWatchedBatch([episode], {
        completedSeasonNumber: episode.seasonNumber,
        completedSeasonName: seasonEntry?.name ?? `Season ${episode.seasonNumber}`,
        shouldPromptNextSeason: seasonJustCompleted,
      });

    } catch {
      // Error already handled in markEpisodesWatchedBatch.
    }
  };

  const handlePreviousEpisodesPromptChoice = async (choice: "current" | "all") => {
    if (!previousEpisodesPrompt || isPreviousEpisodesPromptRunning) {
      return;
    }

    setIsPreviousEpisodesPromptRunning(true);
    if (previousEpisodesPrompt.rewatch) {
      const { episode, missingEpisodes, rewatch: { startedAt } } = previousEpisodesPrompt;
      try {
        if (choice === "current") await markRewatched(episode, startedAt);
        else if (!(await markRewatchedTogether([...missingEpisodes, episode], startedAt))) return;
        setPreviousEpisodesPrompt(null);
      } catch {
        // markRewatched has said what went wrong.
      } finally {
        setIsPreviousEpisodesPromptRunning(false);
      }
      return;
    }
    const releasedEpisodesForSeason = getReleasedEpisodesForSeason(
      previousEpisodesPrompt.episode.seasonNumber
    );
    const watchedReleasedEpisodesCount = releasedEpisodesForSeason.filter((entry) =>
      watchedEpisodeKeys.has(`${entry.seasonNumber}:${entry.episodeNumber}`)
    ).length;
    const currentChoiceCompletesSeason =
      releasedEpisodesForSeason.length > 0 &&
      watchedReleasedEpisodesCount < releasedEpisodesForSeason.length &&
      watchedReleasedEpisodesCount + 1 >= releasedEpisodesForSeason.length;
    const episodesToMark =
      choice === "all"
        ? [...previousEpisodesPrompt.missingEpisodes, previousEpisodesPrompt.episode]
        : [previousEpisodesPrompt.episode];

    try {
      const didSucceed = await markEpisodesWatchedBatch(episodesToMark, {
        completedSeasonNumber: previousEpisodesPrompt.episode.seasonNumber,
        completedSeasonName: previousEpisodesPrompt.completedSeasonName,
        shouldPromptNextSeason:
          choice === "all"
            ? previousEpisodesPrompt.shouldPromptNextSeason
            : currentChoiceCompletesSeason,
      });

      if (didSucceed) {
        setPreviousEpisodesPrompt(null);
      }
    } finally {
      setIsPreviousEpisodesPromptRunning(false);
    }
  };

  const handleMarkSeasonWatched = async (season: NormalizedSeason) => {
    if (!show) return;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }
    if (seasonActionLoading[season.seasonNumber] || isMarkingShow) return;

    setLookedUpSeason(season.seasonNumber);
    const episodes = await resolveSeasonEpisodes(season);
    setLookedUpSeason(null);
    if (!episodes?.length) {
      setTrackingError("Episode list is not available for this season yet.");
      return;
    }

    const releasedEpisodes = episodes.filter(episode => canIncludeInBulk(episode));
    if (!releasedEpisodes.length) {
      setTrackingError("This season has no released episodes yet.");
      return;
    }

    const seasonWatchedCount = bulkWatchedCount(season.seasonNumber, releasedEpisodes);
    const isSeasonFullyWatched = seasonWatchedCount >= releasedEpisodes.length;

    if (isSeasonFullyWatched) {
      const seasonInRewatch = hasRewatch && (rewatchRun === null || rewatchRun.seasons.has(season.seasonNumber));
      setWatchActionTarget({
        kind: "season",
        title: season.name || `Season ${season.seasonNumber}`,
        subtitle: `${releasedEpisodes.length} released episodes`,
        season,
        releasedEpisodes,
        keepEpisodeKeys: omittedTimedWatches(timing, releasedEpisodes, season.seasonNumber),
        ...(seasonInRewatch && rewatchStartedAt !== null && {
          rewatchGuard: { onlyPendingInRewatch: true, expectedStartedAt: rewatchStartedAt },
        }),
      });
      return;
    }

    const episodeKeys = releasedEpisodes.map(
      (ep) => `${ep.seasonNumber}:${ep.episodeNumber}`
    );

    setSeasonActionLoading((prev) => ({ ...prev, [season.seasonNumber]: true }));
    setTrackingError(null);

    // Apply optimistic override
    setPendingOverrides((prev) => {
      const next = { ...prev };
      for (const k of episodeKeys) {
        next[k] = true;
      }
      return next;
    });

    try {
      await markSeasonWatched({
        show: buildShowPayload(show),
        ...markOptions,
        season: season.seasonNumber,
        episodes: releasedEpisodes.map((episode) => ({
          episode: episode.episodeNumber,
          runtime: episode.runtime,
        })),
      });

      // Update seasonWatchedKeys to add all watched episodes
      setSeasonWatchedKeys((prev) => {
        const seasonKeys = prev[season.seasonNumber] ?? new Set<string>();
        const newSeasonKeys = new Set(seasonKeys);
        for (const k of episodeKeys) {
          newSeasonKeys.add(k);
        }
        return { ...prev, [season.seasonNumber]: newSeasonKeys };
      });

      void maybePromptMoveToNextSeason(
        season.seasonNumber,
        season.name || `Season ${season.seasonNumber}`
      );
    } catch (mutationError) {
      console.error("Failed to toggle season watched", mutationError);
      setPendingOverrides((prev) => {
        const next = { ...prev };
        for (const k of episodeKeys) {
          delete next[k];
        }
        return next;
      });
      setTrackingError("Could not update season status.");
    } finally {
      setSeasonActionLoading((prev) => ({
        ...prev,
        [season.seasonNumber]: false,
      }));
    }
  };

  const handleMarkShowWatched = async () => {
    if (!show) return;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }
    if (!seasons.length || isMarkingShow) return;

    setIsMarkingShow(true);
    setTrackingError(null);

    const seasonPayloads: { seasonNumber: number; episodes: NormalizedEpisode[] }[] = [];
    const allEpisodeKeys: string[] = [];

    try {
      for (const season of seasons) {
        const episodes = await resolveSeasonEpisodes(season);
        if (!episodes && parsedId?.source === "tmdb") {
          setTrackingError(`Could not load season ${season.seasonNumber}. Please try again.`);
          setIsMarkingShow(false);
          return;
        }
        if (!episodes?.length) continue;
        const releasedEpisodes = episodes.filter(episode => canIncludeInBulk(episode));
        if (!releasedEpisodes.length) continue;
        seasonPayloads.push({
          seasonNumber: season.seasonNumber,
          episodes: releasedEpisodes,
        });
      }

      if (!seasonPayloads.length) {
        setTrackingError("Episode list is not available for this show yet.");
        setIsMarkingShow(false);
        return;
      }

      // Collect all episode keys for the current season payloads
      for (const payload of seasonPayloads) {
        for (const episode of payload.episodes) {
          allEpisodeKeys.push(`${episode.seasonNumber}:${episode.episodeNumber}`);
        }
      }

      const releasedEpisodeCount = allEpisodeKeys.length;
      const watchedCountInPayloads = seasonPayloads.reduce(
        (sum, payload) =>
          sum + Math.min(bulkWatchedCount(payload.seasonNumber, payload.episodes), payload.episodes.length),
        0
      );
      const showActionEpisodeCount = watchableEpisodeCount ?? releasedEpisodeCount;
      const isFullyWatched =
        !heldEarly.length && !timing?.postponed?.length && showActionEpisodeCount > 0
          ? totalWatchedEpisodesCount >= showActionEpisodeCount
          : watchedCountInPayloads >= releasedEpisodeCount;

      if (isFullyWatched) {
        const releasedEpisodes = seasonPayloads.flatMap((payload) => payload.episodes);
        setWatchActionTarget({
          kind: "show",
          title: show.title,
          subtitle: `${releasedEpisodeCount} released episodes`,
          listingWatches: watchedListings,
          releasedEpisodes,
          keepEpisodeKeys: omittedTimedWatches(timing, releasedEpisodes),
          ...(hasRewatch && rewatchStartedAt !== null && {
            rewatchGuard: { onlyPendingInRewatch: true, expectedStartedAt: rewatchStartedAt },
          }),
        });
        return;
      }

      setSeasonActionLoading((prev) => {
        const next = { ...prev };
        for (const payload of seasonPayloads) {
          next[payload.seasonNumber] = true;
        }
        return next;
      });

      // Apply optimistic override using the previously collected keys.
      setPendingOverrides((prev) => {
        const next = { ...prev };
        for (const k of allEpisodeKeys) {
          next[k] = true;
        }
        return next;
      });

      const result = await batchMarkEpisodesWatched({
        show: buildShowPayload(show),
        ...markOptions,
        episodes: seasonPayloads.flatMap((payload) =>
          payload.episodes.map((episode) => ({
            season: episode.seasonNumber,
            episode: episode.episodeNumber,
            runtime: episode.runtime,
          }))
        ),
      });

      setSeasonWatchedKeys((prev) => {
        const next = { ...prev };
        for (const payload of seasonPayloads) {
          const seasonKeys = prev[payload.seasonNumber] ?? new Set<string>();
          const newSeasonKeys = new Set(seasonKeys);
          for (const episode of payload.episodes) {
            const key = `${episode.seasonNumber}:${episode.episodeNumber}`;
            newSeasonKeys.add(key);
          }
          next[payload.seasonNumber] = newSeasonKeys;
        }
        return next;
      });

      if (isTrackingStatus(result.status)) {
        setOptimisticTrackingStatus(result.status);
      } else {
        const changedEpisodeCount = Math.max(releasedEpisodeCount - watchedCountInPayloads, 0);
        const nextWatchedCount = totalWatchedEpisodesCount + changedEpisodeCount;
        setOptimisticTrackingStatus(
          shouldAutoCompleteShow(show, nextWatchedCount) ? "completed" : "watching"
        );
      }

      if (show.mediaType === "anime") {
        const firstPayload = seasonPayloads[0];
        if (firstPayload) {
          const season = seasons.find(
            (entry) => entry.seasonNumber === firstPayload.seasonNumber
          );
          void maybePromptMoveToNextSeason(
            firstPayload.seasonNumber,
            season?.name || `Season ${firstPayload.seasonNumber}`
          );
        }
      }
    } catch (mutationError) {
      console.error("Failed to mark show watched", mutationError);
      if (allEpisodeKeys.length > 0) {
        setPendingOverrides((prev) => {
          const next = { ...prev };
          for (const k of allEpisodeKeys) {
            delete next[k];
          }
          return next;
        });
      }
      setTrackingError("Could not update show status.");
    } finally {
      setSeasonActionLoading((prev) => {
        const next = { ...prev };
        for (const payload of seasonPayloads) {
          next[payload.seasonNumber] = false;
        }
        return next;
      });
      setIsMarkingShow(false);
    }
  };

  const toggleSeason = async (seasonNumber: number) => {
    const willExpand = !expandedSeasons[seasonNumber];
    setExpandedSeasons((prev) => ({ ...prev, [seasonNumber]: willExpand }));

    if (!willExpand) return;

    const season = seasons.find((entry) => entry.seasonNumber === seasonNumber);
    if (!season || season.episodes || seasonLoading[seasonNumber]) return;

    await resolveSeasonEpisodes(season);
  };

  // Movie watch handlers
  const movieTurn = useRef(0);
  const handleToggleMovieWatched = async (action: "toggle" | "rewatch" = "toggle") => {
    if (!show || show.mediaType !== "movie") return;
    if (!canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }

    setTrackingError(null);
    const turn = ++movieTurn.current;
    const countBefore = movieWatchCount;
    const wasWatched =
      (countBefore ?? 0) > 0 || (displayIsInWatchlist && displayTrackingStatus === "completed");
    const watched = action === "rewatch" || !wasWatched;
    setMovieWatchCount(watched ? (action === "rewatch" ? (countBefore ?? (wasWatched ? 1 : 0)) + 1 : 1) : null);
    setOptimisticIsInWatchlist(true);
    setOptimisticTrackingStatus(watched ? "completed" : "plan_to_watch");
    if (watched) confirmTrackingChange();
    else selectionFeedback();

    try {
      const result = await toggleMovieWatched({
        show: buildShowPayload(show),
        action,
      });
      // They may have tapped again meanwhile. The last tap counts.
      if (turn !== movieTurn.current) return;
      setMovieWatchCount(result.watched ? result.watchCount : null);
      setOptimisticTrackingStatus(result.watched ? "completed" : "plan_to_watch");
    } catch (mutationError) {
      console.error("Failed to toggle movie watched", mutationError);
      if (turn === movieTurn.current) {
        setMovieWatchCount(countBefore);
        setOptimisticIsInWatchlist(null);
        setOptimisticTrackingStatus(null);
      }
      showNotice({ message: "Couldn't save that. Try again." });
      throw mutationError;
    }
  };

  // Rewatch handlers for TV shows/anime
  const handleRewatchEpisode = async (
    episode: NormalizedEpisode,
    showOnHome?: boolean,
    expected?: { watchCount?: number; watchedAt?: number }
  ) => {
    const key = episodeKeyOf(episode);
    const expectedWatchCount = expected
      ? expected.watchCount
      : (episodeWatchCountsData !== undefined ? (episodeWatchCounts[key] ?? 1) : undefined);
    const expectedWatchedAt = expected ? expected.watchedAt : episodeWatchedAt[key];
    if (isInWatchlist && expectedWatchCount === undefined) {
      setTrackingError("Watch history is still loading. Please try again.", key);
      return undefined;
    }
    const result = await runEpisodeToggle(episode, "rewatch", {
      ...(showOnHome && { showOnHome: true }),
      ...(expectedWatchCount !== undefined && { expectedWatchCount }),
      ...(expectedWatchedAt !== undefined && { expectedWatchedAt }),
    });
    if (!result) return result;
    if (!result.watched) {
      setTrackingError("This episode is no longer marked watched, so nothing was changed.", key);
      return result;
    }
    if (!showOnHome || trackingArgs === "skip") return result;
    if (!result.isRewatch) return result;
    // Another device can have changed what is left to watch. Say only what really happened.
    const after = await convex.query(api.shows.getUserShowTracking, trackingArgs).catch(() => null);
    if (after) showNotice({ message: after.homeRewatchActive ? "On Home under Rewatching" : "Rewatched, but it couldn't go on Home" });
    return result;
  };

  /** From here to the end, if that is more than the episode itself. */
  const offeredRewatchScope = (episode: NormalizedEpisode) => {
    if (!canStartRewatch || episode.seasonNumber < 1) return 0;
    const count = rewatchScope({ season: episode.seasonNumber, episode: episode.episodeNumber });
    return count > 1 ? count : 0;
  };

  const handleEpisodeSwipeAction = async (
    episode: NormalizedEpisode,
    action: EpisodeSwipeAction,
    snapshot?: SwipeWatchSnapshot
  ) => {
    const inRewatch = rewatchRun?.states.get(episodeKeyOf(episode));
    if (action === "undoRewatch") {
      await undoRewatchFromPage(episode, snapshot ?? { watchCount: undefined, watchedAt: undefined });
      return;
    }

    if (action === "options" || (action === "rewatch" && inRewatch === "done")) {
      await openEpisodeWatchActions(episode, countLaterWatchedEpisodes(episode), false);
      return;
    }

    if (action === "rewatch" && (inRewatch === "pending" || snapshot?.rewatch === "pending")) {
      await handleRewatchTap(episode, snapshot?.rewatchStartedAt ?? undefined);
      return;
    }

    if (action === "watch") {
      await handleToggleEpisodeWatched(episode);
      return;
    }

    if (action === "rewatch") {
      const canShow = offeredRewatchScope(episode) > 0;
      const expected = snapshot
        ? {
            watchCount: episodeWatchCountsData !== undefined ? (snapshot.watchCount ?? 1) : snapshot.watchCount,
            watchedAt: snapshot.watchedAt,
          }
        : undefined;
      const result = await handleRewatchEpisode(episode, false, expected);
      if (result?.isRewatch && canShow) {
        showNotice({
          message: `Rewatched ${shortCode(episode)}`,
          action: {
            label: "Show on Home",
            failed: "Couldn't put it on Home",
            run: () => startRewatch({ anchor: { season: episode.seasonNumber, episode: episode.episodeNumber } }),
          },
        });
      }
      return;
    }

    const laterWatchedCount = countLaterWatchedEpisodes(episode);
    const wasInRewatch = snapshot?.rewatch ?? inRewatch;
    const wasRewatched = (snapshot?.watchCount ?? episodeWatchCounts[episodeKeyOf(episode)] ?? 1) > 1;
    // Unwatching an episode of a rewatch also ends the rewatch, so that is never done by a swipe alone.
    if (
      laterWatchedCount > 0 ||
      wasInRewatch ||
      wasRewatched ||
      (hasRewatch && !rewatchRun) ||
      (isInWatchlist && episodeWatchCountsData === undefined)
    ) {
      await openEpisodeWatchActions(episode, laterWatchedCount, true);
      return;
    }

    await runEpisodeToggle(episode, "toggle", {
      expectedWatchCount: snapshot?.watchCount ?? 1,
      ...(snapshot?.watchedAt !== undefined && { expectedWatchedAt: snapshot.watchedAt }),
    });
  };

  const handleUnwatchEpisodeAndLater = async (target: Extract<WatchActionTarget, { kind: "episode" }>) => {
    if (!show || !canTrackShow) {
      setTrackingError("This title cannot be tracked yet.", episodeKeyOf(target.episode));
      return;
    }

    const anchor = { season: target.episode.seasonNumber, episode: target.episode.episodeNumber };
    const keep = watchExclusions(target.keepEpisodeKeys, heldKeys);
    const isAffectedKey = (key: string) => {
      if (keep.has(key)) return false;
      const position = parseEpisodeKey(key);
      return position !== null && isEpisodeAtOrAfter(position, anchor);
    };
    const affectedKeys = target.confirmedEpisodeKeys.filter(isAffectedKey);

    setTrackingError(null);
    setPendingOverrides((prev) => {
      const next = { ...prev };
      for (const key of affectedKeys) {
        next[key] = false;
      }
      return next;
    });

    try {
      const result = await unmarkEpisodesWatchedFrom({
        show: buildShowPayload(show),
        ...bulkRemovalOptions,
        ...(keep.size && { keepEpisodeKeys: Array.from(keep) }),
        confirmedCount: target.laterWatchedCount + 1,
        confirmedEpisodeKeys: target.confirmedEpisodeKeys,
        season: anchor.season,
        episode: anchor.episode,
      });

      setSeasonWatchedKeys((prev) => {
        const next: Record<number, Set<string>> = {};
        for (const [seasonNum, seasonKeys] of Object.entries(prev)) {
          next[Number(seasonNum)] = new Set(
            Array.from(seasonKeys).filter((key) => !isAffectedKey(key))
          );
        }
        return next;
      });
      setEpisodeWatchCounts((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(next)) {
          if (isAffectedKey(key)) {
            delete next[key];
          }
        }
        return next;
      });
      if (isTrackingStatus(result.status)) {
        setOptimisticTrackingStatus(result.status);
      }
      setTrackingNotice(
        `Marked ${result.removedCount} episode${result.removedCount === 1 ? "" : "s"} not watched.`
      );
    } catch (mutationError) {
      setPendingOverrides((prev) => {
        const next = { ...prev };
        for (const key of affectedKeys) {
          delete next[key];
        }
        return next;
      });
      throw mutationError;
    }
  };

  const handleRewatchSeason = async (
    season: NormalizedSeason,
    releasedEpisodesOverride?: NormalizedEpisode[],
    rewatchGuard?: { onlyPendingInRewatch: true; expectedStartedAt: number }
  ) => {
    if (!show || !canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }

    const activeGuard = rewatchGuard ?? (
      hasRewatch && rewatchStartedAt !== null && (rewatchRun === null || rewatchRun.seasons.has(season.seasonNumber))
        ? { onlyPendingInRewatch: true as const, expectedStartedAt: rewatchStartedAt }
        : undefined
    );
    if (hasRewatch && !rewatchRun && !activeGuard) {
      setTrackingError("Rewatch progress is still loading. Please try again.");
      return;
    }

    const episodes =
      releasedEpisodesOverride ??
      (await (async () => {
        const resolvedEpisodes =
          season.episodes?.length ? season.episodes : await resolveSeasonEpisodes(season);
        return (resolvedEpisodes ?? []).filter((episode) =>
          canIncludeInBulk(episode)
        );
      })());

    if (!episodes.length) {
      setTrackingError("Episode list not available.");
      return;
    }

    setSeasonActionLoading((prev) => ({ ...prev, [season.seasonNumber]: true }));
    setTrackingError(null);

    try {
      const result = await batchRewatchEpisodes({
        show: buildShowPayload(show),
        ...markOptions,
        ...(activeGuard ?? {}),
        episodes: episodes.map((episode) => ({
          season: episode.seasonNumber,
          episode: episode.episodeNumber,
          runtime: episode.runtime,
        })),
      });

      // Then only some of them were counted, which the server already told this page.
      if (activeGuard || result.processedCount === 0) return;
      setEpisodeWatchCounts((prev) => {
        const next = { ...prev };
        for (const episode of episodes) {
          const key = `${episode.seasonNumber}:${episode.episodeNumber}`;
          const current = next[key] ?? (watchedEpisodeKeys.has(key) ? 1 : 0);
          next[key] = current + 1;
        }
        return next;
      });
    } catch (mutationError) {
      console.error("Failed to rewatch season", mutationError);
      setTrackingError("Could not update season status.");
      throw mutationError;
    } finally {
      setSeasonActionLoading((prev) => ({ ...prev, [season.seasonNumber]: false }));
    }
  };

  const collectReleasedShowEpisodes = async () => {
    const providerEpisodes: NormalizedEpisode[] = [];
    for (const season of seasons) {
      const resolvedEpisodes =
        season.episodes?.length ? season.episodes : await resolveSeasonEpisodes(season);
      providerEpisodes.push(
        ...(resolvedEpisodes ?? []).filter(episode => canIncludeInBulk(episode))
      );
    }

    if (progressKeys.size > 0) {
      const providerByKey = new Map(
        providerEpisodes.map((episode) => [
          `${episode.seasonNumber}:${episode.episodeNumber}`,
          episode,
        ])
      );
      const fromWatchedKeys = Array.from(progressKeys)
        .map((key) => {
          const providerEpisode = providerByKey.get(key);
          if (providerEpisode) return providerEpisode;
          const [seasonRaw, episodeRaw] = key.split(":");
          const seasonNumber = Number(seasonRaw);
          const episodeNumber = Number(episodeRaw);
          if (!Number.isFinite(seasonNumber) || !Number.isFinite(episodeNumber)) {
            return null;
          }
          return {
            id: `rewatch:${seasonNumber}:${episodeNumber}`,
            seasonNumber,
            episodeNumber,
            runtime: show?.episodeRuntime,
          } as NormalizedEpisode;
        })
        .filter((episode): episode is NormalizedEpisode => episode !== null)
        .sort((a, b) =>
          a.seasonNumber === b.seasonNumber
            ? a.episodeNumber - b.episodeNumber
            : a.seasonNumber - b.seasonNumber
        );

      if (fromWatchedKeys.length > 0) {
        return fromWatchedKeys;
      }
    }

    return providerEpisodes;
  };

  const handleRewatchShow = async (
    releasedEpisodesOverride?: NormalizedEpisode[],
    rewatchGuard?: { onlyPendingInRewatch: true; expectedStartedAt: number }
  ) => {
    if (!show || !canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }

    const activeGuard = rewatchGuard ?? (
      hasRewatch && rewatchStartedAt !== null
        ? { onlyPendingInRewatch: true as const, expectedStartedAt: rewatchStartedAt }
        : undefined
    );
    if (hasRewatch && !activeGuard) {
      setTrackingError("Rewatch progress is still loading. Please try again.");
      return;
    }

    const allEpisodes = releasedEpisodesOverride ?? (await collectReleasedShowEpisodes());

    if (!allEpisodes.length) {
      setTrackingError("Episode list not available.");
      return;
    }

    setIsMarkingShow(true);
    setTrackingError(null);

    try {
      const result = await batchRewatchEpisodes({
        show: buildShowPayload(show),
        ...markOptions,
        ...(activeGuard ?? {}),
        episodes: allEpisodes.map((episode) => ({
          season: episode.seasonNumber,
          episode: episode.episodeNumber,
          runtime: episode.runtime,
        })),
      });

      if (activeGuard || result.processedCount === 0) return;

      setEpisodeWatchCounts((prev) => {
        const next = { ...prev };
        for (const episode of allEpisodes) {
          const key = `${episode.seasonNumber}:${episode.episodeNumber}`;
          const current = next[key] ?? (watchedEpisodeKeys.has(key) ? 1 : 0);
          next[key] = current + 1;
        }
        return next;
      });
    } catch (mutationError) {
      console.error("Failed to rewatch show", mutationError);
      setTrackingError("Could not update show status.");
      throw mutationError;
    } finally {
      setIsMarkingShow(false);
    }
  };

  const handleUnwatchSeason = async (
    season: NormalizedSeason,
    episodes: NormalizedEpisode[],
    heldAtOpen: string[]
  ) => {
    if (!show || !canTrackShow) {
      setTrackingError("This title cannot be tracked yet.");
      return;
    }

    const episodeKeys = episodes.map((ep) => `${ep.seasonNumber}:${ep.episodeNumber}`);

    setSeasonActionLoading((prev) => ({ ...prev, [season.seasonNumber]: true }));
    setTrackingError(null);
    setPendingOverrides((prev) => {
      const next = { ...prev };
      for (const key of episodeKeys) {
        next[key] = false;
      }
      return next;
    });

    try {
      const keepEpisodeKeys = Array.from(watchExclusions(heldAtOpen,
        omittedTimedWatches(timing, episodes, season.seasonNumber)));
      await unmarkSeasonWatched({
        show: buildShowPayload(show),
        ...bulkRemovalOptions,
        ...(keepEpisodeKeys.length && { keepEpisodeKeys }),
        confirmedEpisodes: episodes.map(ep => ep.episodeNumber),
        season: season.seasonNumber,
      });
      if (keepEpisodeKeys.length || protectedWatches.some(slot => slot.season === season.seasonNumber) ||
          tracking?.progressAliases?.some(slot => slot.season === season.seasonNumber)) {
        reloadLocalTrackingProgress();
        return;
      }
      // Also update seasonWatchedKeys to remove all unwatched episodes
      setSeasonWatchedKeys((prev) => {
        const seasonKeys = prev[season.seasonNumber];
        if (!seasonKeys) return prev;
        const newSeasonKeys = new Set(seasonKeys);
        for (const key of episodeKeys) {
          newSeasonKeys.delete(key);
        }
        return { ...prev, [season.seasonNumber]: newSeasonKeys };
      });
      // Update tracking status if unwatching causes status to drop from completed
      if (
        activeTrackingStatus === "completed" &&
        show?.totalEpisodes
      ) {
        const remainingKeys = watchedEpisodeKeys.size - episodeKeys.length;
        if (remainingKeys < show.totalEpisodes) {
          setOptimisticTrackingStatus("watching");
        }
      }
    } catch (mutationError) {
      console.error("Failed to unwatch season", mutationError);
      setTrackingError("Could not update season status.");
      setPendingOverrides((prev) => {
        const next = { ...prev };
        for (const key of episodeKeys) {
          delete next[key];
        }
        return next;
      });
      throw mutationError;
    } finally {
      setSeasonActionLoading((prev) => ({ ...prev, [season.seasonNumber]: false }));
    }
  };

  const handleOpenMovieActionMenu = () => {
    if (!show || show.mediaType !== "movie") return;
    setWatchActionTarget({
      kind: "movie",
      title: show.title,
      subtitle: movieWatchCount && movieWatchCount > 1
        ? `Watched ${movieWatchCount} times`
        : "Watched",
    });
  };

  const handleWatchActionChoice = async (
    choice: "rewatch" | "rewatch_home" | "undo_rewatch" | "not_watched" | "not_watched_from" | "not_watched_related"
  ) => {
    if (!watchActionTarget || isWatchActionRunning) return;
    if (
      (choice === "not_watched_related" && watchActionTarget.kind !== "show") ||
      (choice === "not_watched_from" && watchActionTarget.kind !== "episode")
    ) {
      setTrackingError("Could not update watch status. Please try again.");
      setWatchActionTarget(null);
      setIsWatchActionRunning(false);
      return;
    }

    const askedFor = watchActionTarget.kind === "episode" ? episodeKeyOf(watchActionTarget.episode) : undefined;
    setIsWatchActionRunning(true);
    let didSucceed = false;

    try {
      if (watchActionTarget.kind === "movie") {
        await handleToggleMovieWatched(choice === "rewatch" ? "rewatch" : "toggle");
      }

      if (watchActionTarget.kind === "episode") {
        const expected = {
          watchCount: watchActionTarget.expectedWatchCount,
          watchedAt: watchActionTarget.expectedWatchedAt,
        };
        if (choice === "rewatch" || choice === "rewatch_home") {
          await handleRewatchEpisode(watchActionTarget.episode, choice === "rewatch_home", expected);
        } else if (choice === "undo_rewatch") {
          await undoRewatchFromPage(watchActionTarget.episode, expected);
        } else if (choice === "not_watched_from") {
          await handleUnwatchEpisodeAndLater(watchActionTarget);
        } else {
          await runEpisodeToggle(watchActionTarget.episode, "toggle", {
            ...(expected.watchCount !== undefined && { expectedWatchCount: expected.watchCount }),
            ...(expected.watchedAt !== undefined && { expectedWatchedAt: expected.watchedAt }),
          });
        }
      }

      if (watchActionTarget.kind === "season") {
        if (choice === "rewatch") {
          await handleRewatchSeason(
            watchActionTarget.season,
            watchActionTarget.releasedEpisodes,
            watchActionTarget.rewatchGuard
          );
        } else if (choice === "rewatch_home") {
          await startRewatch({ from: { season: watchActionTarget.season.seasonNumber, episode: 1 } });
        } else {
          await handleUnwatchSeason(
            watchActionTarget.season,
            watchActionTarget.releasedEpisodes,
            watchActionTarget.keepEpisodeKeys
          );
        }
      }

      if (watchActionTarget.kind === "show") {
        if (choice === "rewatch") {
          await handleRewatchShow(watchActionTarget.releasedEpisodes, watchActionTarget.rewatchGuard);
        } else {
          if (!show) {
            throw new Error("Show context unavailable");
          }

          const previousPendingOverrides = { ...pendingOverrides };
          const previousEpisodeWatchCounts = { ...episodeWatchCounts };
          const previousEpisodeWatchedAt = { ...episodeWatchedAt };

          setPendingOverrides((prev) => {
            const next = { ...prev };
            for (const episode of watchActionTarget.releasedEpisodes) {
              next[`${episode.seasonNumber}:${episode.episodeNumber}`] = false;
            }
            return next;
          });
          setEpisodeWatchCounts((prev) => {
            const next = { ...prev };
            for (const episode of watchActionTarget.releasedEpisodes) {
              delete next[`${episode.seasonNumber}:${episode.episodeNumber}`];
            }
            return next;
          });
          setEpisodeWatchedAt((prev) => {
            const next = { ...prev };
            for (const episode of watchActionTarget.releasedEpisodes) {
              delete next[`${episode.seasonNumber}:${episode.episodeNumber}`];
            }
            return next;
          });

          const applyClearedSeasonKeys = (statusAfterClear: ShowTrackingStatus | null) => {
            setSeasonWatchedKeys((prev) => {
              const next: Record<number, Set<string>> = {};
              for (const [seasonNum, seasonKeys] of Object.entries(prev)) {
                const newSeasonKeys = new Set(seasonKeys);
                for (const episode of watchActionTarget.releasedEpisodes) {
                  if (episode.seasonNumber === Number(seasonNum)) {
                    newSeasonKeys.delete(`${episode.seasonNumber}:${episode.episodeNumber}`);
                  }
                }
                next[Number(seasonNum)] = newSeasonKeys;
              }
              return next;
            });
            setOptimisticTrackingStatus(statusAfterClear);
          };

          if (
            choice === "not_watched_related" &&
            show.mediaType === "anime" &&
            showLookupArgs !== "skip"
          ) {
            // Paused and dropped titles keep their status, so show what the server has.
            await runFranchiseClear({
              clearPass: () => clearRelatedAnimeWatched({ show: showLookupArgs }),
              onComplete: () => applyClearedSeasonKeys(null),
              onRollback: () => {
                setPendingOverrides(previousPendingOverrides);
                setEpisodeWatchCounts(previousEpisodeWatchCounts);
                setEpisodeWatchedAt(previousEpisodeWatchedAt);
              },
              onPartialReconcile: () => {
                reloadLocalTrackingProgress();
              },
            });
          } else {
            try {
              const keepEpisodeKeys = Array.from(watchExclusions(watchActionTarget.keepEpisodeKeys,
                omittedTimedWatches(timing, watchActionTarget.releasedEpisodes)));
              await clearShowWatched({
                show: buildShowPayload(show),
                ...(watchActionTarget.listingWatches?.length && { listingWatches: watchActionTarget.listingWatches }),
                confirmedEpisodeKeys: watchActionTarget.releasedEpisodes.map(ep => `${ep.seasonNumber}:${ep.episodeNumber}`),
                ...bulkRemovalOptions,
                ...(keepEpisodeKeys.length && { keepEpisodeKeys }),
              });
              if (keepEpisodeKeys.length || protectedWatches.length || tracking?.progressAliases?.length) reloadLocalTrackingProgress();
              else applyClearedSeasonKeys("plan_to_watch");
            } catch (mutationError) {
              setPendingOverrides(previousPendingOverrides);
              setEpisodeWatchCounts(previousEpisodeWatchCounts);
              setEpisodeWatchedAt(previousEpisodeWatchedAt);
              throw mutationError;
            }
          }
        }
      }
      didSucceed = true;
    } catch (mutationError) {
      if (mutationError instanceof ConvexError && mutationError.data === "WATCH_RANGE_CHANGED") {
        setWatchActionTarget(null);
        reloadLocalTrackingProgress();
        setTrackingError("Your watch history changed. Review the episodes and try again.", askedFor);
        return;
      }
      console.error("Failed to apply watch action", mutationError);
      setTrackingError(
        mutationError instanceof IncompleteClearError
          ? mutationError.message
          : "Could not update watch status. Please try again.",
        askedFor
      );
    } finally {
      setIsWatchActionRunning(false);
      if (didSucceed) {
        setWatchActionTarget(null);
      }
    }
  };

  const openPendingNextSeasonRoute = () => {
    const routeId = pendingNextSeasonRouteRef.current;
    pendingNextSeasonRouteRef.current = null;
    if (!routeId) return;
    try {
      router.push({ pathname: "/show/[id]", params: { id: routeId } });
    } catch (navigationError) {
      console.error("Failed to navigate to next season", navigationError);
      setTrackingError("Could not open the next season.");
    }
  };

  const handleNavigateToNextSeason = () => {
    if (!nextSeasonPrompt || isNavigatingToNextSeason) {
      return;
    }

    const routeId = nextSeasonPrompt.nextRouteId;
    setNextSeasonPrompt(null);

    // iOS cannot present the next route while the prompt's modal is still dismissing,
    // so the push waits for the prompt drawer's onDismiss there.
    if (Platform.OS === "ios") {
      pendingNextSeasonRouteRef.current = routeId;
      return;
    }

    setIsNavigatingToNextSeason(true);
    try {
      router.push({ pathname: "/show/[id]", params: { id: routeId } });
    } catch (navigationError) {
      console.error("Failed to navigate to next season", navigationError);
      setTrackingError("Could not open the next season.");
    } finally {
      setIsNavigatingToNextSeason(false);
    }
  };

  const handlePauseOtherRelatedSeasons = async () => {
    if (
      !show ||
      show.mediaType !== "anime" ||
      showLookupArgs === "skip" ||
      !nextMainlineRelatedEntry ||
      isPausingRelatedEntries
    ) {
      return;
    }

    const keepNext = {
      anilistId: nextMainlineRelatedEntry.anilistId ?? undefined,
      malId: nextMainlineRelatedEntry.malId ?? undefined,
      mediaType: "anime" as const,
    };

    setIsPausingRelatedEntries(true);
    setTrackingError(null);

    try {
      await pauseOtherRelatedAnimeEntries({
        show: showLookupArgs,
        keepNext,
      });
      setNextSeasonPrompt(null);
    } catch (pauseError) {
      console.error("Failed to pause other related anime entries", pauseError);
      setTrackingError("Could not pause other franchise titles.");
    } finally {
      setIsPausingRelatedEntries(false);
    }
  };

  const handleSetFranchiseRelationMode = async (
    relationMode: "inherit" | AnimeHomeRelationMode
  ) => {
    if (
      !show ||
      show.mediaType !== "anime" ||
      typeof relationRootAnilistId !== "number" ||
      isUpdatingAnimeSettings
    ) {
      return;
    }

    setIsUpdatingAnimeSettings(true);
    const localOpId = animeSettingsOpIdRef.current + 1;
    animeSettingsOpIdRef.current = localOpId;
    setTrackingError(null);

    try {
      await setAnimeFranchiseRelationMode({
        relationRootAnilistId,
        relationMode,
      });
      const effectiveMode =
        relationMode === "inherit" ? globalAnimeRelationMode : relationMode;

      void (async () => {
        try {
          await syncAnimeRelationsForRoot({ relationRootAnilistId, force: true });
          if (localOpId !== animeSettingsOpIdRef.current) {
            return;
          }
          if (effectiveMode !== "all_relations") {
            await pruneAnimeFranchiseToCoreRelations({ relationRootAnilistId });
          }
        } catch (error) {
          console.error("Failed background relation sync after franchise update", error);
          if (localOpId === animeSettingsOpIdRef.current) {
            setTrackingError("Could not sync franchise relations.");
          }
        } finally {
          if (localOpId === animeSettingsOpIdRef.current) {
            setIsUpdatingAnimeSettings(false);
          }
        }
      })();
    } catch (error) {
      console.error("Failed to update franchise relation mode", error);
      setTrackingError("Could not update this franchise preference.");
      if (localOpId === animeSettingsOpIdRef.current) {
        setIsUpdatingAnimeSettings(false);
      }
    }
  };

  const handleRefreshRelatedAnime = async () => {
    if (
      !show ||
      show.mediaType !== "anime" ||
      typeof relationRootAnilistId !== "number" ||
      isSyncingRelatedAnime
    ) {
      return;
    }

    setIsSyncingRelatedAnime(true);
    setTrackingError(null);
    setTrackingNotice(null);

    try {
      await syncAnimeRelationsForRoot({ relationRootAnilistId, force: true });
      relationAutoSyncKeyRef.current = null;
      setTrackingNotice("Related anime refreshed.");
    } catch (error) {
      console.error("Failed to refresh related anime", error);
      setTrackingError("Could not refresh related anime.");
    } finally {
      setIsSyncingRelatedAnime(false);
    }
  };

  // Stats
  const watchedEpisodesCount = totalWatchedEpisodesCount;
  const totalEpisodesCount = useMemo(() => {
    const showTotalEpisodes = normalizePositiveEpisodeCount(show?.totalEpisodes);
    if (showTotalEpisodes !== null) return showTotalEpisodes;

    const inferred = seasons.reduce((sum, season) => {
      return sum + (season.episodeCount ?? season.episodes?.length ?? 0);
    }, 0);
    return inferred > 0 ? inferred : null;
  }, [seasons, show?.totalEpisodes]);

  const releasedEpisodeCountForShowAction = useMemo(() => {
    let loadedReleasedCount = 0;
    let absoluteReleasedCount = 0;

    for (const season of seasons) {
      if (season.seasonNumber <= 0) {
        continue;
      }

      const episodes = season.episodes ?? [];
      if (episodes.length === 0) {
        continue;
      }

      const episodeReleaseStateByNumber = new Map<
        number,
        "released" | "future" | "undated"
      >();
      let highestReleasedEpisodeNumber = 0;
      for (const episode of episodes) {
        const episodeNumber = normalizePositiveEpisodeCount(episode.episodeNumber);
        if (episodeNumber === null) {
          continue;
        }
        const parsedAirDate = parseEpisodeAirDate(episode.airDate);
        const state: "released" | "future" | "undated" = parsedAirDate || episode.releasedWithoutDate
          ? countsInDetail(episode, timing?.afterAirtime ?? false)
            ? "released"
            : "future"
          : "undated";
        const previousState = episodeReleaseStateByNumber.get(episodeNumber);
        if (
          !previousState ||
          state === "released" ||
          (state === "undated" && previousState === "future")
        ) {
          episodeReleaseStateByNumber.set(episodeNumber, state);
        }
        if (state === "released") {
          highestReleasedEpisodeNumber = Math.max(
            highestReleasedEpisodeNumber,
            episodeNumber
          );
        }
      }

      let releasedInSeason = 0;
      for (const [episodeNumber, state] of episodeReleaseStateByNumber.entries()) {
        if (
          state === "released" ||
          (state === "undated" && episodeNumber <= highestReleasedEpisodeNumber)
        ) {
          releasedInSeason += 1;
        }
      }

      loadedReleasedCount += releasedInSeason;
      if (highestReleasedEpisodeNumber <= 0) {
        continue;
      }

      const previousSeasonEpisodes = seasons
        .filter((summary) => summary.seasonNumber > 0 && summary.seasonNumber < season.seasonNumber)
        .reduce((sum, summary) => {
          const episodeCount = summary.episodeCount ?? summary.episodes?.length ?? 0;
          return sum + Math.max(0, Math.floor(episodeCount));
        }, 0);

      absoluteReleasedCount = Math.max(
        absoluteReleasedCount,
        previousSeasonEpisodes + releasedInSeason
      );
    }

    const count = Math.max(loadedReleasedCount, absoluteReleasedCount);
    return count > 0 ? count : null;
  }, [seasons, timing]);

  const showReleasedEpisodesCount = useMemo(() => {
    const releasedEpisodes = normalizePositiveEpisodeCount(show?.releasedEpisodes);
    if (releasedEpisodes === null) {
      return null;
    }

    return totalEpisodesCount !== null
      ? Math.min(releasedEpisodes, totalEpisodesCount)
      : releasedEpisodes;
  }, [show?.releasedEpisodes, totalEpisodesCount]);

  const watchableEpisodeCount = useMemo(() => {
    const releasedCandidates = [
      showReleasedEpisodesCount,
      releasedEpisodeCountForShowAction,
    ].filter((count): count is number => typeof count === "number");
    const releasedBase =
      releasedCandidates.length > 0 ? Math.max(...releasedCandidates) : null;

    if (releasedBase === null) {
      return totalEpisodesCount;
    }

    const awaitingAirtime = pendingDates.length > 0 ||
      (timing?.afterAirtime && seasons.some(season =>
      season.episodes?.some(e => e.scheduledAt && e.scheduledAt > Date.now() &&
        (parseEpisodeAirDate(e.airDate)?.getTime() ?? Infinity) <= Date.now())));
    const earlyCount = timing?.afterAirtime ? preCounted.length : 0;
    const watchableEpisodes = Math.max(watchedEpisodesCount, (awaitingAirtime || earlyCount) && timing && timing.released !== null
      ? Math.min(releasedBase, timing.released - earlyCount) : releasedBase);
    if (watchableEpisodes <= 0) {
      return totalEpisodesCount;
    }

    return totalEpisodesCount !== null
      ? Math.min(watchableEpisodes, totalEpisodesCount)
      : watchableEpisodes;
  }, [
    releasedEpisodeCountForShowAction,
    showReleasedEpisodesCount,
    timing,
    pendingDates,
    preCounted.length,
    seasons,
    totalEpisodesCount,
    watchedEpisodesCount,
  ]);

  const clampedWatchedEpisodesCount =
    watchableEpisodeCount !== null
      ? Math.min(watchedEpisodesCount, watchableEpisodeCount)
      : watchedEpisodesCount;

  // The top progress bar includes available listings. Bulk mark, season
  // ranges and the regular checklist still use canonical coordinates only.
  const includeListings = listing && releasedListings.length > 0 &&
    (watchableEpisodeCount ?? 0) <= listing.window.group.previous;
  const progressTotal = includeListings
    ? (watchableEpisodeCount ?? listing.window.group.previous) + releasedListings.length : watchableEpisodeCount;
  const progressWatched = clampedWatchedEpisodesCount + (includeListings ? watchedListings.length : 0);
  const watchProgressRatio = progressTotal
    ? Math.min(1, progressWatched / progressTotal)
    : 0;
  const watchProgressPercent =
    progressTotal && progressWatched >= progressTotal
      ? 100
      : Math.floor(watchProgressRatio * 100);

  const showActionEpisodeCount =
    watchableEpisodeCount ?? releasedEpisodeCountForShowAction;
  const isShowFullyWatched =
    showActionEpisodeCount !== null &&
    totalWatchedEpisodesCount >= showActionEpisodeCount;

  const isFavorite = tracking?.isFavorite ?? false;
  const isStatusMenuBusy = !trackingLoaded || isRepairingTracking;
  const showMediaType = show?.mediaType;
  const statusMenuOptions = trackingStatusOptions.filter(
    (option) => showMediaType === "movie" || watchedEpisodesCount > 0 || option.value !== "watching"
  );
  const activeTrackingOption =
    trackingStatusOptions.find((option) => option.value === activeTrackingStatusForMenu) ??
    trackingStatusOptions.find((option) => option.value === "plan_to_watch") ??
    trackingStatusOptions[0];
  const hasSummaries = seasons.some((season) => season.episodes?.some((episode) => episode.overview?.trim()));
  const canMarkShowWatchedFromActionBar =
    show?.mediaType !== "movie" && seasons.length > 0 && !isShowFullyWatched;
  const globalFranchiseModeLabel =
    globalAnimeRelationMode === "all_relations"
      ? "All franchise titles"
      : "Core franchise titles";
  const effectiveFranchiseModeLabel =
    effectiveAnimeRelationMode === "all_relations"
      ? "All franchise titles"
      : "Core franchise titles";
  const franchiseOverrideLabel =
    franchiseAnimeRelationMode === null
      ? `Inherit global (${globalFranchiseModeLabel})`
      : franchiseAnimeRelationMode === "all_relations"
        ? "All franchise titles"
        : "Core franchise titles";
  const canClearRelatedAnimeWatched =
    show?.mediaType === "anime" && relatedAnime.some((entry) => entry.isInWatchlist);

  // The last season can be loaded too. During a rewatch that must not follow the first one.
  const rewatchRailSeasons = useMemo(
    () => (rewatchSeason === null ? null : seasonsAround(seasons, rewatchSeason)),
    [rewatchSeason, seasons]
  );
  const loadedRailEpisodes = useMemo(() => {
    return (rewatchRailSeasons ?? seasons)
      .flatMap((season) => season.episodes ?? [])
      .sort(sortEpisodesByPosition);
  }, [rewatchRailSeasons, seasons]);

  const railLoadedSeasonNumbers = useMemo(() => {
    return Array.from(
      new Set(loadedRailEpisodes.map((episode) => episode.seasonNumber))
    );
  }, [loadedRailEpisodes]);

  const railWatchedKeysReady = useMemo(() => {
    if (!show || show.mediaType === "movie" || !canTrackShow || !isInWatchlist) {
      return true;
    }

    return railLoadedSeasonNumbers.every(
      (seasonNumber) =>
        seasonWatchedKeys[seasonNumber] !== undefined ||
        seasonWatchedKeyErrors[seasonNumber] !== undefined
    );
  }, [
    canTrackShow,
    isInWatchlist,
    railLoadedSeasonNumbers,
    seasonWatchedKeyErrors,
    seasonWatchedKeys,
    show,
  ]);

  useEffect(() => {
    if (railWatchedKeysReady && loadedRailEpisodes.length > 0) {
      setHasRailInitialized(true);
    }
  }, [loadedRailEpisodes.length, railWatchedKeysReady]);

  const railAnchorMeta = useMemo(() => {
    let latestWatchedIndex = -1;
    let firstUnwatchedIndex = -1;
    let firstReleasedUnwatchedIndex = -1;

    for (let index = 0; index < loadedRailEpisodes.length; index += 1) {
      const episode = loadedRailEpisodes[index];
      const key = getEpisodePositionKey(episode);

      if (watchedEpisodeKeys.has(key)) {
        latestWatchedIndex = index;
        continue;
      }

      if (firstUnwatchedIndex < 0) {
        firstUnwatchedIndex = index;
      }
      if (firstReleasedUnwatchedIndex < 0 && canIncludeInBulk(episode)) {
        firstReleasedUnwatchedIndex = index;
      }
    }

    let nextEpisodeIndex = firstReleasedUnwatchedIndex >= 0
      ? firstReleasedUnwatchedIndex
      : firstUnwatchedIndex;
    if (nextEpisodeIndex < 0) {
      nextEpisodeIndex = latestWatchedIndex >= 0 ? latestWatchedIndex + 1 : 0;
    }
    const nextRewatch = rewatchRun?.next;
    const rewatchIndex = nextRewatch ? loadedRailEpisodes.findIndex((episode) =>
      episode.seasonNumber === nextRewatch.season && episode.episodeNumber === nextRewatch.episode) : -1;
    if (rewatchIndex >= 0) nextEpisodeIndex = rewatchIndex;

    // Two previous cards fill a phone's viewport. Keep the next episode
    // and its airtime in sight, with previous cards reachable by swiping.
    const initialScrollIndex =
      nextEpisodeIndex >= loadedRailEpisodes.length
        ? loadedRailEpisodes.length
        : Math.max(0, nextEpisodeIndex - (isDesktop ? 2 : 0));
    return {
      latestWatchedIndex,
      nextEpisodeIndex,
      initialScrollIndex,
    };
  }, [isDesktop, loadedRailEpisodes, rewatchRun?.next, watchedEpisodeKeys]);

  const railLoadedSeasonRange = useMemo(() => {
    if (loadedRailEpisodes.length === 0) {
      return { first: null as number | null, last: null as number | null };
    }

    return {
      first: loadedRailEpisodes[0]?.seasonNumber ?? null,
      last: loadedRailEpisodes[loadedRailEpisodes.length - 1]?.seasonNumber ?? null,
    };
  }, [loadedRailEpisodes]);

  const railAnchorEpisode = loadedRailEpisodes[railAnchorMeta.nextEpisodeIndex] ?? null;
  const hasRailWatchedKeyError = Object.keys(seasonWatchedKeyErrors).length > 0;
  const railAnchorEpisodeKey = railAnchorEpisode ? getEpisodePositionKey(railAnchorEpisode) : null;

  const getAdjacentRailSeason = useCallback(
    (direction: "previous" | "next") => {
      if (!show || show.mediaType !== "tv" || parsedId?.source !== "tmdb") {
        return null;
      }

      const boundary = direction === "previous" ? railLoadedSeasonRange.first : railLoadedSeasonRange.last;
      return boundary === null ? null : findUnloadedRailSeason(seasons, boundary, direction);
    },
    [parsedId?.source, railLoadedSeasonRange.first, railLoadedSeasonRange.last, seasons, show]
  );

  const loadAdjacentRailSeason = useCallback(
    async (direction: "previous" | "next") => {
      const season = getAdjacentRailSeason(direction);
      if (!season || seasonErrors[season.seasonNumber] || seasonLoading[season.seasonNumber]) return;
      const inFlightKey = "rail:adjacent";
      if (inFlightSeasonsRef.current.has(inFlightKey)) {
        return;
      }

      inFlightSeasonsRef.current.add(inFlightKey);
      setIsRailLoadingMore(true);
      try {
        await Promise.all([
          resolveSeasonEpisodes(season),
          loadWatchedKeysForSeason(season.seasonNumber),
        ]);
      } finally {
        inFlightSeasonsRef.current.delete(inFlightKey);
        setIsRailLoadingMore(false);
      }
    },
    [getAdjacentRailSeason, loadWatchedKeysForSeason, resolveSeasonEpisodes, seasonErrors, seasonLoading]
  );

  const canLoadPreviousRail = getAdjacentRailSeason("previous") !== null;
  const canLoadNextRail = getAdjacentRailSeason("next") !== null;

  const startRewatchRef = useRef(startRewatch);
  startRewatchRef.current = startRewatch;
  const continueTrackingRailItems = useMemo<ContinueTrackingRailItem[]>(() => {
    if (!show || show.mediaType === "movie" || !canTrackShow) {
      return [];
    }

    const items: ContinueTrackingRailItem[] = [];
    if (loadedRailEpisodes.length === 0) {
      return items;
    }

    const addEpisodeItem = (episode: NormalizedEpisode) => {
      const key = getEpisodePositionKey(episode);
      items.push({
        kind: "episode",
        episode,
        watched: watchedEpisodeKeys.has(key),
        isUpdating:
          (pendingEpisodeKeys[key] || false) ||
          seasonWatchedKeyErrors[episode.seasonNumber] !== undefined,
        watchCount: episodeWatchCounts[key],
        availability: detailAvailability(episode),
        rewatch: watchedEpisodeKeys.has(key) ? rewatchRun?.states.get(key) : undefined,
        isNextRewatch: rewatchRun?.next?.season === episode.seasonNumber && rewatchRun.next.episode === episode.episodeNumber,
      });
    };

    for (const episode of loadedRailEpisodes) {
      addEpisodeItem(episode);
    }

    const hasLoadedReleasedUnwatchedEpisode = loadedRailEpisodes.some((episode) => {
      const key = getEpisodePositionKey(episode);
      return !watchedEpisodeKeys.has(key) && canIncludeInBulk(episode);
    });
    const canShowCaughtUp =
      !hasRewatch &&
      railAnchorMeta.latestWatchedIndex >= 0 &&
      (!listing || !progressTotal || progressWatched >= progressTotal) &&
      !hasLoadedReleasedUnwatchedEpisode &&
      !canLoadNextRail &&
      !hasRailWatchedKeyError;

    if (canShowCaughtUp) {
      const line = getCaughtUpLine(show.id);
      items.push({
        kind: "caught-up",
        text: line.text,
        credit: line.credit,
        progressLabel: progressTotal
          ? `${listing ? progressWatched : Math.min(totalWatchedEpisodesCount, progressTotal)}/${progressTotal} episodes`
          : `${totalWatchedEpisodesCount} episodes watched`,
        onRewatch: canStartRewatch ? () => void startRewatchRef.current() : undefined,
      });
    }

    return items;
  }, [
    canLoadNextRail,
    canStartRewatch,
    canTrackShow,
    hasRewatch,
    rewatchRun,
    episodeWatchCounts,
    hasRailWatchedKeyError,
    loadedRailEpisodes,
    pendingEpisodeKeys,
    railAnchorMeta.latestWatchedIndex,
    show,
    seasonWatchedKeyErrors,
    totalWatchedEpisodesCount,
    progressTotal,
    progressWatched,
    listing,
    watchedEpisodeKeys,
  ]);

  useEffect(() => {
    if (!railWatchedKeysReady || !railAnchorEpisode || show?.mediaType !== "tv") {
      return;
    }

    const prefetchKey = `${show.id}:${railLoadedSeasonRange.first ?? "none"}:${railLoadedSeasonRange.last ?? "none"}`;
    if (railAutoPrefetchKeyRef.current === prefetchKey) {
      return;
    }
    railAutoPrefetchKeyRef.current = prefetchKey;

    const anchorSeason = seasons.find(
      (season) => season.seasonNumber === railAnchorEpisode.seasonNumber
    );
    const anchorSeasonEpisodes = anchorSeason?.episodes ?? [];
    if (anchorSeasonEpisodes.length === 0) {
      return;
    }

    const anchorIndexInSeason = anchorSeasonEpisodes.findIndex(
      (episode) =>
        episode.seasonNumber === railAnchorEpisode.seasonNumber &&
        episode.episodeNumber === railAnchorEpisode.episodeNumber
    );
    if (anchorIndexInSeason < 0) {
      return;
    }

    if (anchorIndexInSeason <= 1 && canLoadPreviousRail) {
      if (railLoadedSeasonRange.first !== null && railLoadedSeasonRange.first >= railAnchorEpisode.seasonNumber) {
        void loadAdjacentRailSeason("previous");
      }
    }
    if (anchorSeasonEpisodes.length - anchorIndexInSeason <= 2 && canLoadNextRail) {
      if (railLoadedSeasonRange.last !== null && railLoadedSeasonRange.last <= railAnchorEpisode.seasonNumber) {
        void loadAdjacentRailSeason("next");
      }
    }
  }, [
    canLoadNextRail,
    canLoadPreviousRail,
    loadAdjacentRailSeason,
    railAnchorEpisode,
    railAnchorEpisodeKey,
    railLoadedSeasonRange.first,
    railLoadedSeasonRange.last,
    railWatchedKeysReady,
    seasons,
    show?.id,
    show?.mediaType,
  ]);

  useEffect(() => {
    if (!show || show.mediaType === "movie" || !isInWatchlist) {
      return;
    }

    for (const season of seasons) {
      if (season.episodes?.length) {
        void loadWatchedKeysForSeason(season.seasonNumber);
      }
    }
  }, [isInWatchlist, loadWatchedKeysForSeason, seasons, show, watchedKeysLoad]);

  const cleanedShowTitle = cleanRichText(show?.title) || show?.title || "";
  const mobileOverlay = isOverlayDetailRoute && !isDesktop;
  const titleThreshold = isDesktop ? 260 : 140 + (mobileOverlay ? TITLE_BAR_HEIGHT : 0);
  const { compactTitle, onScroll: onDetailScroll } = useDetailTitle(cleanedShowTitle, titleThreshold, {
    floating: !isOverlayDetailRoute,
  });
  const cleanedShowOverview =
    cleanRichText(show?.overview) || "No overview available yet.";

  const detailScreenEdges: ComponentProps<typeof ScreenWrapper>["edges"] =
    isOverlayDetailRoute ? [] : ["top"];

  /** What the watch options offer about watching again. */
  const rewatchChoices = ((): { undo?: boolean; log?: string; logDetail?: string; home?: string; homeDetail?: string } => {
    const target = watchActionTarget;
    if (target?.kind === "episode") {
      const canUndoSnapshot = (target.expectedWatchCount ?? 0) > 1 && target.expectedWatchedAt !== undefined;
      if (rewatchRun?.states.get(episodeKeyOf(target.episode)) === "done") return { undo: canUndoSnapshot, log: "Rewatch again" };
      const scope = offeredRewatchScope(target.episode);
      return {
        // Also after the rewatch: its last episode can have been marked by mistake.
        undo: canUndoSnapshot,
        log: "Rewatch",
        ...(scope && { home: "Rewatch & show on Home", homeDetail: `From here to the end · ${scope} episodes` }),
      };
    }
    if (target?.kind === "season") {
      const { seasonNumber } = target.season;
      const progress = rewatchRun?.seasons.get(seasonNumber);
      const left = progress ? progress.total - progress.done : 0;
      // All of it is done in this rewatch. Counting it once more would be a third time.
      if (progress && !left) return {};
      const scope = canStartRewatch && seasonNumber > 0 ? rewatchScope({ season: seasonNumber, episode: 1 }) : 0;
      return {
        log: "Mark season rewatched",
        ...(progress
          ? { logDetail: `The ${left} episode${left === 1 ? "" : "s"} left in this rewatch` }
          : target.rewatchGuard
            ? { logDetail: "Only episodes left in this rewatch" }
            : {}),
        ...(scope && { home: "Start rewatching from here", homeDetail: `Shows ${scope} episode${scope === 1 ? "" : "s"} on Home. Marks nothing yet` }),
      };
    }
    return { log: "Rewatch" };
  })();

  const unwatchEndsRewatch = !!rewatchRun && !!watchActionTarget && (
    watchActionTarget.kind === "episode" ? rewatchRun.states.has(episodeKeyOf(watchActionTarget.episode))
    : watchActionTarget.kind === "season" ? rewatchRun.seasons.has(watchActionTarget.season.seasonNumber)
    : watchActionTarget.kind === "show");
  /** "Unwatch from here" reaches the rewatch from any episode before it as well. */
  const unwatchFromEndsRewatch = watchActionTarget?.kind === "episode" && !!rewatchRun?.targets.some((entry) =>
    isEpisodeAtOrAfter(entry, { season: watchActionTarget.episode.seasonNumber, episode: watchActionTarget.episode.episodeNumber }));

  const routeDepth = isOverlayDetailRoute ? 1 : 0;
  const renderEpisodeDrawer = () => {
    if (!show || !openEpisode) return null;
    const key = episodeKeyOf(openEpisode);
    // Dates and airtimes can change while it is open.
    const episode = getSeasonByNumber(openEpisode.seasonNumber)?.episodes
      ?.find((entry) => entry.episodeNumber === openEpisode.episodeNumber) ?? openEpisode;
    const { seasonNumber } = episode;
    const progress: ProgressStatus =
      !canTrackShow || key in pendingOverrides ? "ready"
      : !trackingLoaded ? "loading"
      : !isInWatchlist || seasonWatchedKeys[seasonNumber] !== undefined ? "ready"
      : seasonWatchedKeyErrors[seasonNumber] !== undefined ? "failed" : "loading";
    return (
      <EpisodeDrawer
        show={show}
        episode={episode}
        originalLanguage={originalLanguage}
        depth={routeDepth}
        watched={watchedEpisodeKeys.has(key)}
        savedAsWatched={isSavedAsWatched(key, seasonWatchedKeys[seasonNumber])}
        progress={progress}
        isUpdating={!!pendingEpisodeKeys[key]}
        watchCount={episodeWatchCounts[key]}
        availability={detailAvailability(episode)}
        rewatch={rewatchRun?.states.get(key)}
        previous={besideEpisode.previous}
        next={besideEpisode.next}
        failedSeasons={seasonErrors}
        error={trackingFailure?.episodeKey === key ? trackingFailure.message : null}
        onStep={showEpisode}
        onLoadSeason={loadSeasonByNumber}
        onReloadProgress={() => void loadWatchedKeysForSeason(seasonNumber)}
        onWatchPress={(target) => void handleToggleEpisodeWatched(target)}
        onOpenArt={setArtSession}
        onOpenVideo={openMediaVideo}
        onClose={closeEpisode}
      />
    );
  };

  const wrapShowDetail = (content: ReactElement) => {
    const wrapped = isOverlayDetailRoute ? (
      <OverlayDetailFrame compactTitle={compactTitle} onClose={closeOverlayDetailRoute}>
        {content}
      </OverlayDetailFrame>
    ) : (
      content
    );

    return (
      <>
        {wrapped}
        {renderEpisodeDrawer()}
        <TrailerViewer
          visible={isTrailerViewerVisible}
          item={mediaVideo ?? titleTrailer.item}
          onlyThis={mediaVideo !== null}
          onClose={closeTrailerViewer}
        />
        <ArtViewer session={artSession} onClose={closeArtViewer} />
      </>
    );
  };

  const editorLoading = !show || !trackingLoaded;
  const closeStatusEditor = () => setIsStatusMenuVisible(false);
  const editorTitle = showMediaType === "movie" ? "Movie status" : "Edit tracking";
  const trackingSheet = (
    <Sheet
      visible={isStatusMenuVisible}
      onClose={closeStatusEditor}
      onDismiss={shortcut === "tracking" ? closeOverlayDetailRoute : undefined}
      label={editorTitle}
      avoidKeyboard
    >
      <SheetHeader
        title={editorTitle}
        detail={cleanedShowTitle}
        detailPlacement="stacked"
        onClose={closeStatusEditor}
        closeLabel="Close tracking editor"
      >
        {trackingError ? (
          <Text accessibilityRole="alert" className="text-sm text-red-400">{trackingError}</Text>
        ) : null}
      </SheetHeader>
      {editorLoading ? (
        <View className="min-h-40 items-center justify-center"><BrandLoader /></View>
      ) : !canTrackShow ? (
        <Text className="p-dialog-gutter text-base text-text-secondary">Tracking is unavailable for this title.</Text>
      ) : (
        <TrackingOptions
          options={statusMenuOptions}
          current={isInWatchlist ? activeTrackingStatusForMenu : null}
          inLibrary={isInWatchlist}
          movie={showMediaType === "movie"}
          shared={tracking?.watchingWithOthers === true}
          names={tracking?.watchingWithNames}
          hasProgress={watchedEpisodesCount > 0}
          rewatch={hasRewatch ? {
            running: true,
            busy: isRewatchChanging,
            detail: rewatchRun
              ? `${rewatchRun.completedCount} / ${rewatchRun.totalCount} rewatched · your watches stay counted`
              : "Your watches stay counted",
            onPress: () => void stopRewatch().then((stopped) => { if (stopped) closeStatusEditor(); }),
          } : canStartRewatch ? {
            running: false,
            busy: isRewatchChanging,
            detail: "Shows it on Home. Marks nothing yet",
            onPress: () => void startRewatch().then((started) => { if (started) closeStatusEditor(); }),
          } : undefined}
          onSelect={(status) => void handleSetTrackingStatus(status)}
          onShareWatch={(names) => void handleSetTrackingStatus("watching", {
            watchingWithOthers: true,
            watchingWithNames: names,
          })}
          onRemove={() => void handleRemoveFromWatchlist()}
        />
      )}
    </Sheet>
  );

  if (shortcut && !error && (isLoading || show)) {
    if (shortcut === "tracking") return trackingSheet;
    const close = () => setShortcutOpen(false);
    return shortcut === "list" ? (
      <AddToListModal
        visible={shortcutOpen}
        show={show}
        onClose={close}
        onDismiss={closeOverlayDetailRoute}
      />
    ) : (
      <ShareModal
        loading={shortcutOpen && !show}
        collection={shortcutOpen ? singleShowShare : null}
        onClose={close}
        onDismiss={closeOverlayDetailRoute}
      />
    );
  }

  if (isLoading) {
    return wrapShowDetail(
      <ScreenWrapper contentClassName="px-0 py-0" edges={detailScreenEdges}>
        <View className="flex-1 items-center justify-center">
          <BrandLoader />
          <Text className="mt-4 text-sm text-text-secondary">Loading show details...</Text>
        </View>
      </ScreenWrapper>
    );
  }

  if (error) {
    return wrapShowDetail(
      <ScreenWrapper contentClassName="px-page-gutter py-6" edges={detailScreenEdges}>
        {listing && (
          <>
            <Text className="mb-3 font-title text-xl text-text-primary">{listing.title}</Text>
            <EpisodeListingPanel details={listing} now={nowForListings} postponed={tracking?.airtimes?.postponed} onMatched={reloadLocalTrackingProgress} />
          </>
        )}
        <View className="rounded-xl border-2 border-primary/30 bg-primary/10 p-6">
          <Text className="text-lg font-title text-primary">Error</Text>
          <Text className="mt-2 text-sm text-text-secondary">{error}</Text>
        </View>
      </ScreenWrapper>
    );
  }

  if (!show) {
    return wrapShowDetail(
      <ScreenWrapper contentClassName="px-page-gutter py-6" edges={detailScreenEdges}>
        <View className="items-center py-12">
          <Text className="text-text-secondary">Show not found.</Text>
        </View>
      </ScreenWrapper>
    );
  }

  return wrapShowDetail(
    <ScreenWrapper contentClassName="px-0 py-0" edges={detailScreenEdges}>
      <SheetScrollView
        className="flex-1"
        contentContainerStyle={PAGE_SCROLL_CONTENT_STYLE}
        onScroll={onDetailScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero Section */}
        <ShowHeader
          backdropUrl={show.backdropUrl || show.posterUrl}
          posterUrl={show.posterUrl}
          title={cleanedShowTitle}
          mediaType={show.mediaType}
          firstAired={show.firstAired}
          rating={show.rating}
          isDesktop={isDesktop}
          mobileOverlay={mobileOverlay}
          actionSlot={
            canTrackShow || titleTrailer.status === "loading" || titleTrailer.status === "ready" ? (
              <View
                className={`flex-row items-center gap-2 ${
                  !isDesktop && canTrackShow ? "justify-between" : ""
                }`}
              >
                <DetailTrailerButton
                  status={titleTrailer.status}
                  isDesktop={isDesktop}
                  screenWidth={width}
                  onPress={() => {
                    if (titleTrailer.item) {
                      selectionFeedback();
                      setMediaVideo(null);
                      setIsTrailerViewerVisible(true);
                    }
                  }}
                />
                {canTrackShow ? (
                  <View className={isDesktop ? "shrink-0" : "ml-auto min-w-0 shrink"}>
                    <ShowActionBar
                      statusLabel={
                        !trackingLoaded
                          ? "Loading"
                          : displayIsInWatchlist
                            ? tracking?.watchingWithOthers
                              ? "Watching with others"
                              : activeTrackingOption.label
                            : "Not Tracked"
                      }
                      addLabel={show.mediaType === "movie" ? "Add to library" : "Add to watchlist"}
                      isTracked={heroLibraryAction === "tracked"}
                      isLoading={heroLibraryAction === "loading"}
                      isFavorite={isFavorite}
                      canAddToList
                      isBusy={!canTrackShow || isStatusMenuBusy}
                      isRepairingTracking={isRepairingTracking}
                      onToggleWatchlist={() => {
                        void handleToggleLibrary();
                      }}
                      onToggleFavorite={() => {
                        void handleToggleFavorite();
                      }}
                      onEditStatus={handleOpenStatusMenu}
                      onAddToList={() => setIsAddToListModalVisible(true)}
                      onShare={openShowShare}
                      onRepairTracking={() => {
                        void handleRepairTracking();
                      }}
                    />
                  </View>
                ) : null}
              </View>
            ) : null
          }
        />

        {/* Main Content */}
        <View
          className={`${isDesktop ? "px-8 pt-6" : "bg-bg-base px-page-gutter pt-3"} pb-8`}
        >
          <View className={`mx-auto w-full ${isDesktop ? "max-w-4xl" : ""}`}>
          {/* Movie Watch & Library Actions - Above the fold, directly below hero */}
          {show.mediaType === "movie" && (() => {
            const isMovieWatched =
              (movieWatchCount !== null && movieWatchCount > 0) ||
              (displayIsInWatchlist && displayTrackingStatus === "completed");
            const isMovieActionDisabled = !canTrackShow || isStatusMenuBusy;
            const movieLibraryLabel = displayIsInWatchlist
              ? displayTrackingStatus === "dropped"
                ? "Dropped"
                : "In Library"
              : "Add to Library";

            if (canTrackShow && (heroLibraryAction === "loading" ||
                (movieWatchHistory === undefined && optimisticIsInWatchlist === null))) {
              return (
                <View
                  accessible
                  accessibilityLabel="Loading tracking status"
                  className={`${isDesktop ? "mb-5" : "mb-4"} flex-row gap-2.5`}
                >
                  {[0, 1].map((slot) => (
                    <Pulse
                      key={slot}
                      className="min-h-[52px] flex-1 items-center justify-center rounded-xl border-2 border-border-default bg-bg-surface px-3 py-3"
                    >
                      <View className="h-3 w-3/5 rounded-full bg-white/15" />
                    </Pulse>
                  ))}
                </View>
              );
            }

            return (
              <View className={`${isDesktop ? "mb-5" : "mb-4"} flex-row gap-2.5`}>
                <Pressable
                  onPress={() => {
                    if (isMovieWatched) {
                      handleOpenMovieActionMenu();
                    } else {
                      void handleToggleMovieWatched("toggle").catch(() => undefined);
                    }
                  }}
                  disabled={isMovieActionDisabled}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isMovieWatched ? "Movie watch options" : "Mark as Watched"
                  }
                  className={`min-h-[48px] flex-1 flex-row items-center justify-center gap-2 rounded-xl border-2 px-3 py-3 ${
                    isMovieWatched
                      ? "border-success/50 bg-success/15"
                      : "border-border-default bg-bg-surface"
                  }`}
                  style={({ pressed }) => ({
                    opacity: isMovieActionDisabled ? 0.5 : pressed ? 0.85 : 1,
                  })}
                >
                  <WatchCheck checked={isMovieWatched} size={24} />
                  <Text
                    className={`min-w-0 shrink text-center text-sm font-semibold ${
                      isMovieWatched ? "text-success" : "text-text-primary"
                    }`}
                    numberOfLines={2}
                  >
                    {isMovieWatched
                      ? `Watched${movieWatchCount && movieWatchCount > 1 ? ` (${movieWatchCount}x)` : ""}`
                      : "Mark as Watched"}
                  </Text>
                </Pressable>

                {canTrackShow ? (
                  <Pressable
                    onPress={() => {
                      if (displayIsInWatchlist) {
                        handleOpenStatusMenu();
                      } else {
                        handleAddToWatchlist();
                      }
                    }}
                    disabled={isMovieActionDisabled}
                    accessibilityRole="button"
                    accessibilityLabel={
                      displayIsInWatchlist
                        ? `In Library: ${activeTrackingOption.label}`
                        : "Add to Library"
                    }
                    className={`min-h-[48px] flex-1 flex-row items-center justify-center gap-2 rounded-xl border-2 px-3 py-3 ${
                      displayIsInWatchlist
                        ? "border-border-default bg-bg-surface"
                        : "border-primary/50 bg-primary/15"
                    }`}
                    style={({ pressed }) => ({
                      opacity: isMovieActionDisabled ? 0.5 : pressed ? 0.85 : 1,
                    })}
                  >
                    <Ionicons
                      name={displayIsInWatchlist ? "bookmark" : "add-circle-outline"}
                      size={18}
                      color={displayIsInWatchlist ? "#f4f4f5" : "#ef4444"}
                    />
                    <Text
                      className={`min-w-0 shrink text-center text-sm font-semibold ${
                        displayIsInWatchlist ? "text-text-primary" : "text-primary"
                      }`}
                      numberOfLines={2}
                    >
                      {movieLibraryLabel}
                    </Text>
                    {displayIsInWatchlist ? (
                      <Ionicons name="chevron-down" size={14} color="#a1a1aa" />
                    ) : null}
                  </Pressable>
                ) : null}
              </View>
            );
          })()}

          <ShowDetailsTabs
            key={show.id}
            credits={credits}
            isLoadingCredits={isLoadingCredits}
            renderMedia={hasMedia(show) ? () => (
              <MediaTab
                show={show}
                originalLanguage={originalLanguage}
                progress={mediaProgress}
                prepareSeason={prepareMediaSeason}
                onOpenArt={setArtSession}
                onOpenVideo={openMediaVideo}
              />
            ) : null}
            renderOverview={(inCard) => (
              <>
                <Text className="mb-4 max-w-3xl text-[16px] leading-[24px] text-text-secondary">
                  {cleanedShowOverview}
                </Text>
                {/* Stats Row */}
                <View className={`${inCard ? "" : "mb-6"} flex-row flex-wrap gap-2`}>
                  {show.genres?.slice(0, 4).map((genre) => (
                    <Badge key={genre} label={genre} variant="default" />
                  ))}
                  {show.mediaType !== "movie" && show.totalSeasons && !includeListings && (
                    <Badge label={`${show.totalSeasons} ${show.totalSeasons === 1 ? "Season" : "Seasons"}`} variant="default" />
                  )}
                  {show.mediaType !== "movie" && show.totalEpisodes && (
                    <Badge label={`${includeListings ? progressTotal : show.totalEpisodes} Episodes`} variant="default" />
                  )}
                  {show.mediaType === "movie" && show.episodeRuntime && (
                    <Badge label={`${show.episodeRuntime} min`} variant="default" />
                  )}
                  {show.mediaType !== "movie" && averageRuntime ? (
                    <Badge label={`${averageRuntime} min avg`} variant="default" />
                  ) : null}
                </View>
              </>
            )}
          />

          {listing && displayIsInWatchlist && (
            <EpisodeListingPanel key={listing.window.group.anchor.id}
              details={{ ...listing, image: show.backdropUrl ?? show.posterUrl ?? listing.image }}
              now={nowForListings} postponed={tracking?.airtimes?.postponed} onMatched={reloadLocalTrackingProgress} />
          )}

          {/* Progress Section - Hide for movies */}
          {canTrackShow && show.mediaType !== "movie" && (
            rewatchRun ? (
            <View className="mb-6 rounded-[20px] bg-[#16182c] p-4">
              <View className="mb-3 flex-row items-center gap-2">
                <Ionicons name="repeat" size={18} color="#a5b4fc" />
                <Text accessibilityRole="header" className="shrink text-base font-title text-text-primary">
                  {`Rewatching · ${rewatchRun.completedCount} / ${rewatchRun.totalCount}`}
                </Text>
                {rewatchRun.passNumber ? (
                  <Text className="ml-auto text-sm font-semibold text-[#a5b4fc]">{rewatchPassLabel(rewatchRun.passNumber)}</Text>
                ) : null}
              </View>
              <ProgressBar
                progress={rewatchRun.totalCount ? rewatchRun.completedCount / rewatchRun.totalCount : 0}
                height={5}
                animated
                tone="rewatch"
              />
              <View className="mt-2 flex-row flex-wrap items-center justify-between gap-x-3">
                <Text className="shrink text-[13px] text-text-secondary">
                  {rewatchRun.canFinish
                    ? `${rewatchRun.totalCount - rewatchRun.completedCount} skipped`
                    : rewatchRun.next
                      ? `Next: ${shortCode({ seasonNumber: rewatchRun.next.season, episodeNumber: rewatchRun.next.episode })}`
                      : ""}
                </Text>
                <View className="flex-row items-center gap-1">
                  {rewatchRun.canFinish ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityHint="Takes it off Home and keeps every watch"
                      disabled={isRewatchChanging}
                      onPress={() => void stopRewatch()}
                      className="min-h-11 justify-center rounded-full bg-[#a5b4fc] px-4 active:opacity-75"
                    >
                      <Text className="text-[14px] font-title text-[#1e1b4b]">Finish rewatch</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityHint="Takes it off Home and keeps every watch"
                      disabled={isRewatchChanging}
                      onPress={() => void stopRewatch()}
                      className="min-h-11 justify-center px-1 active:opacity-60"
                    >
                      <Text className="text-[14px] font-title text-[#a5b4fc]">Stop rewatching</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            </View>
            ) : (
            <View className="mb-6 rounded-[20px] bg-bg-surface p-4">
              <View className="mb-3 flex-row items-center justify-between">
                <Text className="text-base font-title text-text-primary">
                  Watch progress
                </Text>
                <Text className="text-sm font-semibold text-text-secondary">
                  {progressTotal
                    ? `${progressWatched}/${progressTotal}`
                    : progressWatched}{" "}
                  episodes
                </Text>
              </View>
              <ProgressBar
                progress={watchProgressRatio}
                height={5}
                animated
                tone={getProgressTone({
                  progress: watchProgressRatio,
                  status: displayTrackingStatus,
                })}
              />
              <View className="mt-3 flex-row items-center justify-between">
                <Text className="text-xs text-text-muted">
                  {displayIsInWatchlist
                    ? `Saved${displayTrackingStatus ? ` · ${formatTrackingStatus(displayTrackingStatus)}` : ""}`
                    : trackingLoaded
                      ? "Add to watchlist to track your progress"
                      : "Loading tracking..."}
                </Text>
                <Text className="text-xs font-semibold text-text-secondary">
                  {watchProgressPercent}%
                </Text>
              </View>
            </View>
            )
          )}

          {canTrackShow && (
            <>
              {show.mediaType === "anime" ? (
                <View className="mb-6 gap-2 rounded-lg border border-border-default/80 bg-bg-surface px-3 py-3">
                  <View className="flex-row items-start justify-between gap-3">
                    <View className="flex-1">
                      <Text className="text-[11px] font-bold uppercase tracking-wide text-text-secondary">
                        Franchise
                      </Text>
                      <Text className="mt-1 text-xs text-text-secondary">
                        Home uses {effectiveFranchiseModeLabel.toLowerCase()} for this franchise.
                      </Text>
                      <Text className="mt-1 text-xs text-text-muted">
                        Override: {franchiseOverrideLabel}
                      </Text>
                      <Text className="mt-1 text-xs text-text-muted">
                        Global franchise and completion settings are in Profile Settings.
                      </Text>
                    </View>

                    {typeof relationRootAnilistId === "number" ? (
                      <Pressable
                        onPress={() => setIsFranchiseSettingsModalVisible(true)}
                        disabled={isUpdatingAnimeSettings}
                        accessibilityRole="button"
                        className="rounded-md border border-border-default bg-bg-surface px-3 py-1.5"
                        style={({ pressed }) => ({
                          opacity: isUpdatingAnimeSettings ? 0.45 : pressed ? 0.85 : 1,
                        })}
                      >
                        <View className="flex-row items-center gap-1.5">
                          <Ionicons
                            name="ellipsis-horizontal-circle-outline"
                            size={14}
                            color="#a1a1aa"
                          />
                          <Text className="text-[11px] font-bold uppercase tracking-wide text-text-secondary">
                            Franchise
                          </Text>
                        </View>
                      </Pressable>
                    ) : null}
                  </View>

                  {isUpdatingAnimeSettings ? (
                    <View className="flex-row items-center gap-2">
                      <BrandLoader compact />
                      <Text className="text-xs text-text-secondary">Updating franchise settings...</Text>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {isRepairingTracking ? (
                <View className="mb-6 flex-row items-center gap-2">
                  <BrandLoader compact />
                  <Text className="text-xs text-text-secondary">
                    Refreshing tracking...
                  </Text>
                </View>
              ) : null}
            </>
          )}

          {trackingError && (
            <View className="mb-6 rounded-xl bg-primary/10 p-4">
              <Text className="text-sm text-primary">{trackingError}</Text>
            </View>
          )}

          {!trackingError && trackingNotice && (
            <View className="mb-6 rounded-xl bg-emerald-500/10 p-4">
              <Text className="text-sm text-emerald-600">{trackingNotice}</Text>
            </View>
          )}

          {show.mediaType !== "movie" && canTrackShow && (railWatchedKeysReady || hasRailInitialized) && (
            <ContinueTrackingRail
              title={rewatchRun ? "Rewatching" : undefined}
              items={continueTrackingRailItems}
              isLoadingMore={isRailLoadingMore}
              canLoadPrevious={canLoadPreviousRail}
              canLoadNext={canLoadNextRail}
              onLoadPrevious={() => {
                void loadAdjacentRailSeason("previous");
              }}
              onLoadNext={() => {
                void loadAdjacentRailSeason("next");
              }}
              onToggleEpisode={handleToggleEpisodeWatched}
              onOpenEpisode={showEpisode}
              fallbackImageUrl={show.backdropUrl ?? show.posterUrl ?? null}
              initialScrollIndex={railAnchorMeta.initialScrollIndex}
              resetScrollKey={
                hasRewatch
                  ? `${show.id}:rewatch:${rewatchStartedAt ?? "pending"}:${
                    rewatchRun !== null && (!rewatchRun.next || loadedRailEpisodes.some(
                      (episode) =>
                        episode.seasonNumber === rewatchRun.next!.season &&
                        episode.episodeNumber === rewatchRun.next!.episode
                    ))
                      ? "ready"
                      : "loading"
                  }`
                  : show.id
              }
            />
          )}

          {/* Seasons Section */}
          {seasons.length > 0 && (
            <View>
              <View className="mb-4 flex-row flex-wrap items-center justify-between gap-2">
                <Text
                  className="text-xl text-text-primary"
                  style={{ fontFamily: "Manrope_800ExtraBold", letterSpacing: -0.4 }}
                >
                  Seasons
                </Text>
                <View className="max-w-full flex-row flex-wrap items-center gap-2">
                  {hasSummaries ? (
                    <Pressable
                      onPress={() => setShowSummaries((value) => !value)}
                      accessibilityRole="button"
                      accessibilityLabel="Episode summaries"
                      accessibilityState={{ selected: showSummaries }}
                      {...(Platform.OS === "web" ? { "aria-pressed": showSummaries } : {})}
                      className={`min-h-11 flex-row items-center gap-1.5 rounded-full border px-3 py-2 active:opacity-80 ${
                        showSummaries ? "border-primary/45 bg-primary/[0.16]" : "border-white/[0.06] bg-bg-surface"
                      }`}
                    >
                      <Ionicons name="reorder-three-outline" size={18} color={showSummaries ? "#f87171" : "#a1a1aa"} />
                      <Text className={`text-[13px] font-semibold ${showSummaries ? "text-zinc-50" : "text-text-secondary"}`}>
                        Summaries
                      </Text>
                    </Pressable>
                  ) : null}
                  {canMarkShowWatchedFromActionBar ? (
                    <Pressable
                      onPress={handleMarkShowWatched}
                      disabled={!canTrackShow || isMarkingShow}
                      accessibilityRole="button"
                      accessibilityLabel="Mark all episodes watched"
                      className="min-h-11 flex-row items-center gap-1.5 rounded-full bg-bg-surface px-3 py-2"
                      style={({ pressed }) => ({
                        opacity: !canTrackShow || isMarkingShow ? 0.45 : pressed ? 0.84 : 1,
                      })}
                    >
                      {isMarkingShow ? (
                        <BrandLoader micro />
                      ) : (
                        <Ionicons name="checkmark-done-outline" size={15} color="#a1a1aa" />
                      )}
                      <Text className="text-[13px] font-semibold text-text-secondary">
                        {isMarkingShow ? "Saving" : width < 410 && hasSummaries ? "Mark all" : "Mark all watched"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
              <View className="gap-3">
                {seasons.map((season) => {
                  const episodes = season.episodes ?? [];
                  const initialEpisodeWindowIndex =
                    railAnchorEpisode?.seasonNumber === season.seasonNumber
                      ? episodes.findIndex(
                          (episode) =>
                            episode.seasonNumber === railAnchorEpisode.seasonNumber &&
                            episode.episodeNumber === railAnchorEpisode.episodeNumber
                        )
                      : null;
                  // Only calculate released count if episodes are loaded
                  // Otherwise pass 0 to disable the button until loaded
                  const eligible = episodes.filter(ep => canIncludeInBulk(ep));
                  const releasedCount = eligible.length;

                  return (
                    <SeasonAccordion
                      showSummaries={showSummaries}
                      key={season.seasonNumber}
                      seasonNumber={season.seasonNumber}
                      name={season.name || ""}
                      episodeCount={season.episodeCount}
                      episodes={episodes}
                      isExpanded={!!expandedSeasons[season.seasonNumber]}
                      isLoading={!!seasonLoading[season.seasonNumber]}
                      error={seasonErrors[season.seasonNumber]}
                      watchedCount={bulkWatchedCount(season.seasonNumber, eligible)}
                      releasedCount={releasedCount}
                      isMarking={lookedUpSeason === season.seasonNumber}
                      pendingEpisodeKeys={pendingEpisodeKeys}
                      watchedEpisodeKeys={watchedEpisodeKeys}
                      episodeWatchCounts={episodeWatchCounts}
                      episodeWatchedAt={episodeWatchedAt}
                      rewatch={rewatchRun?.seasons.get(season.seasonNumber)}
                      rewatchStartedAt={rewatchStartedAt}
                      episodeRewatchStates={rewatchRun?.states}
                      getEpisodeAvailability={detailAvailability}
                      onToggle={() => toggleSeason(season.seasonNumber)}
                      onMarkSeason={() => handleMarkSeasonWatched(season)}
                      onToggleEpisode={handleToggleEpisodeWatched}
                      onOpenEpisode={showEpisode}
                      onEpisodeSwipeAction={(episode, action, snapshot) => {
                        void handleEpisodeSwipeAction(episode, action, snapshot).catch(() => {});
                      }}
                      initialEpisodeWindowIndex={
                        initialEpisodeWindowIndex !== null && initialEpisodeWindowIndex >= 0
                          ? initialEpisodeWindowIndex
                          : null
                      }
                    />
                  );
                })}
              </View>
            </View>
          )}

          {/* Related titles close the page, below Seasons. */}
          {show.mediaType === "anime" && relatedAnime.length > 0 && (
            <View className="mt-8">
              <RelatedHeading title="Related Anime" count={relatedAnime.length}>
                {typeof relationRootAnilistId === "number" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Refresh related anime"
                    disabled={isSyncingRelatedAnime}
                    onPress={handleRefreshRelatedAnime}
                    hitSlop={6}
                    className="h-8 w-8 items-center justify-center rounded-full active:bg-bg-surface"
                  >
                    {isSyncingRelatedAnime ? (
                      <BrandLoader micro />
                    ) : (
                      <Ionicons name="refresh" size={16} color="#a1a1aa" />
                    )}
                  </Pressable>
                ) : null}
              </RelatedHeading>
              <RelatedRail bleed={!isDesktop}>
                {relatedAnime.map((entry) => {
                  const routeId = getRelatedAnimeRouteId(entry);
                  const relationLabel = formatRelationTypeLabel(entry.relationType);
                  const statusLabel = formatTrackingStatus(entry.status);
                  const card = (
                    <RelatedPosterCard
                      title={entry.title}
                      posterUrl={entry.posterUrl}
                      meta={
                        formatAnimeSeasonLabel(entry.animeSeason, entry.animeSeasonYear) ??
                        entry.firstAired?.slice(0, 4) ??
                        "TBA"
                      }
                      pill={relationLabel ? { label: relationLabel, tone: relatedAnimeTone(entry) } : null}
                      tracked={entry.isInWatchlist && entry.status !== "dropped"}
                      corner={
                        entry.isAutoTracked ? (
                          <View className="rounded-md bg-bg-base/85 px-1.5 py-0.5">
                            <Text className="text-[10px] font-title text-red-300">Auto</Text>
                          </View>
                        ) : null
                      }
                      footer={
                        statusLabel ? (
                          <View className="mt-1 self-start rounded-md bg-bg-elevated/90 px-1.5 py-0.5">
                            <Text className="text-[10px] font-label text-text-secondary" numberOfLines={1}>
                              {statusLabel}
                            </Text>
                          </View>
                        ) : null
                      }
                    />
                  );
                  const key = buildRelatedAnimeKey(entry);
                  if (!routeId) {
                    return (
                      <View key={key} className="opacity-80">
                        {card}
                      </View>
                    );
                  }
                  return (
                    <Link key={key} href={{ pathname: "/show/[id]", params: { id: routeId } }} asChild>
                      <Pressable className="active:opacity-80">{card}</Pressable>
                    </Link>
                  );
                })}
              </RelatedRail>
            </View>
          )}
          {show.mediaType !== "anime" && typeof show.tmdbId === "number" && (
            <RelatedTitlesSection
              key={`${show.mediaType}:${show.tmdbId}`}
              mediaType={show.mediaType}
              tmdbId={show.tmdbId}
              title={show.title}
              bleed={!isDesktop}
            />
          )}
          </View>
        </View>
        {drawerBottomInset > 0 ? <View style={{ height: drawerBottomInset }} /> : null}
      </SheetScrollView>
      {!isOverlayDetailRoute ? (
        <DetailTitleBar floating backHref="/home">{compactTitle}</DetailTitleBar>
      ) : null}

      {/* The dialogs of a watch action. Over the episode drawer they lie one layer higher. */}
      <SheetDepthContext.Provider value={routeDepth + (openEpisode ? 1 : 0)}>
      <Sheet
        visible={!!nextSeasonPrompt && !isCatchUpSheetMounted}
        onClose={() => setNextSeasonPrompt(null)}
        onDismiss={openPendingNextSeasonRoute}
        label="Season complete"
        dismissible={!isNavigatingToNextSeason && !isPausingRelatedEntries}
      >
        <SheetHeader
          title="Season complete"
          detail={nextSeasonPrompt ? `Next: ${nextSeasonPrompt.nextTitle}` : undefined}
          detailPlacement="stacked"
          onClose={() => setNextSeasonPrompt(null)}
          closeLabel="Stay here"
        />

        <View className="gap-2 p-dialog-gutter">
          <Pressable
            disabled={isNavigatingToNextSeason || isPausingRelatedEntries}
            onPress={handleNavigateToNextSeason}
            className="items-center justify-center rounded-xl border border-primary/40 bg-primary/15 py-3.5 active:bg-primary/20"
          >
            {isNavigatingToNextSeason ? (
              <View className="flex-row items-center gap-2">
                <BrandLoader compact />
                <Text className="font-semibold text-text-primary">Opening...</Text>
              </View>
            ) : (
              <Text className="font-semibold text-text-primary">Go to Next Season</Text>
            )}
          </Pressable>

          <Pressable
            disabled={isNavigatingToNextSeason || isPausingRelatedEntries}
            onPress={() => {
              void handlePauseOtherRelatedSeasons();
            }}
            className="items-center justify-center rounded-xl border border-border-default bg-bg-base py-3.5 active:bg-bg-elevated"
          >
            {isPausingRelatedEntries ? (
              <View className="flex-row items-center gap-2">
                <BrandLoader compact />
                <Text className="font-semibold text-text-secondary">Pausing...</Text>
              </View>
            ) : (
              <Text className="font-semibold text-text-secondary">
                Pause Other Franchise Titles
              </Text>
            )}
          </Pressable>

          <Pressable
            disabled={isNavigatingToNextSeason || isPausingRelatedEntries}
            onPress={() => setNextSeasonPrompt(null)}
            className="items-center justify-center rounded-xl border border-border-default bg-bg-base py-3.5 active:bg-bg-elevated"
          >
            <Text className="font-semibold text-text-secondary">Stay Here</Text>
          </Pressable>
        </View>
      </Sheet>

      <Sheet visible={!!earlyMark} onClose={() => setEarlyMark(null)} label="Confirm early watch">
        <SheetHeader
          title="Already watched this episode?"
          detail={earlyMark ? `S${String(earlyMark.seasonNumber).padStart(2, "0")}E${String(earlyMark.episodeNumber).padStart(2, "0")} · ${detailAvailability(earlyMark).dateLabel}` : undefined}
          detailPlacement="stacked"
          onClose={() => setEarlyMark(null)}
          closeLabel="Cancel early watch"
        />
        <View className="gap-2 p-dialog-gutter">
          <Text className="mb-2 text-[15px] leading-[22px] text-text-secondary">
            Mark it now if you watched an early release. It won’t appear as unwatched when it airs.
          </Text>
          <Pressable
            accessibilityRole="button"
            className="items-center rounded-xl border border-primary/40 bg-primary/15 py-3.5 active:bg-primary/20"
            onPress={() => {
              setEarlyMark(null);
              if (!earlyMark || watchedEpisodeKeys.has(getEpisodePositionKey(earlyMark))) return;
              const current = getSeasonByNumber(earlyMark.seasonNumber)?.episodes?.find(e => e.id === earlyMark.id);
              if (!current || current.scheduledAt !== earlyMark.scheduledAt) {
                setTrackingError("The schedule changed. Check the episode and try again.", episodeKeyOf(earlyMark));
                return;
              }
              void runEpisodeToggle(current, "toggle").catch(() => {});
            }}
          >
            <Text className="font-semibold text-text-primary">Mark only this episode watched</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => setEarlyMark(null)} className="items-center py-3">
            <Text className="font-semibold text-text-secondary">Cancel</Text>
          </Pressable>
        </View>
      </Sheet>

      <Sheet
        visible={!!previousEpisodesPrompt}
        onClose={() => setPreviousEpisodesPrompt(null)}
        onDismiss={() => setIsCatchUpSheetMounted(false)}
        label="Catch up"
        dismissible={!isPreviousEpisodesPromptRunning}
      >
        <SheetHeader
          title="Catch up"
          detail={
            previousEpisodesPrompt
              ? `S${String(previousEpisodesPrompt.episode.seasonNumber).padStart(2, "0")}E${String(previousEpisodesPrompt.episode.episodeNumber).padStart(2, "0")} · ${previousEpisodesPrompt.missingEpisodes.length} earlier episode${previousEpisodesPrompt.missingEpisodes.length === 1 ? "" : "s"} ${previousEpisodesPrompt.rewatch ? "not rewatched yet" : "not marked watched"}`
              : undefined
          }
          detailPlacement="stacked"
          onClose={() => setPreviousEpisodesPrompt(null)}
          closeLabel="Close catch up"
        >
          {trackingError ? (
            <Text accessibilityRole="alert" className="text-sm text-red-400">{trackingError}</Text>
          ) : null}
        </SheetHeader>

        <View className="gap-2 p-dialog-gutter">
          <Pressable
            disabled={isPreviousEpisodesPromptRunning}
            onPress={() => {
              void handlePreviousEpisodesPromptChoice("all");
            }}
            className="items-center justify-center rounded-xl border border-primary/40 bg-primary/15 py-3.5 active:bg-primary/20"
          >
            {isPreviousEpisodesPromptRunning ? (
              <View className="flex-row items-center gap-2">
                <BrandLoader compact />
                <Text className="font-semibold text-text-primary">Processing...</Text>
              </View>
            ) : (
              <Text className="font-semibold text-text-primary">
                Mark Previous Episodes Too
              </Text>
            )}
          </Pressable>

          <Pressable
            disabled={isPreviousEpisodesPromptRunning}
            onPress={() => {
              void handlePreviousEpisodesPromptChoice("current");
            }}
            className="items-center justify-center rounded-xl border border-border-default bg-bg-base py-3.5 active:bg-bg-elevated"
          >
            <Text className="font-semibold text-text-secondary">Only This Episode</Text>
          </Pressable>

          <Pressable
            disabled={isPreviousEpisodesPromptRunning}
            onPress={() => setPreviousEpisodesPrompt(null)}
            className="items-center justify-center rounded-xl py-2"
          >
            <Text className="text-sm text-text-muted">Cancel</Text>
          </Pressable>
        </View>
      </Sheet>

      <Sheet visible={!!watchActionTarget} onClose={() => setWatchActionTarget(null)} label="Watch options" dismissible={!isWatchActionRunning}>
        <SheetHeader
          title={watchActionTarget?.title ?? "Watch options"}
          detail={watchActionTarget?.subtitle}
          detailPlacement="stacked"
          onClose={() => setWatchActionTarget(null)}
          closeLabel="Close watch options"
        />

        <SheetScrollView className="shrink">
          <View className="mx-dialog-gutter mb-4 mt-2 overflow-hidden rounded-[20px] bg-bg-elevated">
            {watchActionTarget?.kind === "episode" && watchActionTarget.unwatchOnly ? (
              isWatchActionRunning ? (
                <View className="flex-row items-center justify-center gap-2 py-3.5">
                  <BrandLoader compact />
                  <Text className="font-semibold text-text-secondary">Processing...</Text>
                </View>
              ) : null
            ) : (
              <>
              {rewatchChoices.undo ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={isWatchActionRunning}
                  onPress={() => void handleWatchActionChoice("undo_rewatch")}
                  className="min-h-14 justify-center border-b border-white/10 px-4 py-3.5 active:bg-white/10"
                >
                  <Text className="text-base font-medium text-[#a5b4fc]">Undo rewatch</Text>
                  <Text className="mt-0.5 text-sm text-text-secondary">Takes back the latest watch only. Earlier ones stay.</Text>
                </Pressable>
              ) : null}
              {rewatchChoices.log || isWatchActionRunning ? <Pressable
                disabled={isWatchActionRunning}
                onPress={() => void handleWatchActionChoice("rewatch")}
                className="min-h-14 justify-center px-4 py-3.5 active:bg-white/10"
              >
                {isWatchActionRunning ? (
                  <View className="flex-row items-center gap-2">
                    <BrandLoader compact />
                    <Text className="font-semibold text-text-secondary">Processing...</Text>
                  </View>
                ) : (
                  <>
                    <Text className="text-base font-medium text-text-primary">{rewatchChoices.log}</Text>
                    {rewatchChoices.logDetail ? (
                      <Text className="mt-0.5 text-sm text-text-secondary">{rewatchChoices.logDetail}</Text>
                    ) : null}
                  </>
                )}
              </Pressable> : null}
              {rewatchChoices.home ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={isWatchActionRunning}
                  onPress={() => void handleWatchActionChoice("rewatch_home")}
                  className="min-h-14 justify-center border-t border-white/10 px-4 py-3.5 active:bg-white/10"
                >
                  <Text className="text-base font-medium text-text-primary">{rewatchChoices.home}</Text>
                  <Text className="mt-0.5 text-sm text-text-secondary">{rewatchChoices.homeDetail}</Text>
                </Pressable>
              ) : null}
              </>
            )}

            <Pressable
              disabled={isWatchActionRunning}
              onPress={() => void handleWatchActionChoice("not_watched")}
              className="min-h-14 justify-center border-t border-white/10 px-4 py-3.5 active:bg-white/10"
            >
              <Text className="text-base font-medium text-text-primary">
                {watchActionTarget?.kind === "show" && show?.mediaType === "anime"
                  ? "Mark title unwatched"
                  : "Mark unwatched"}
              </Text>
              {unwatchEndsRewatch ? (
                <Text className="mt-0.5 text-sm text-text-secondary">Also ends the rewatch on Home.</Text>
              ) : null}
              {(watchActionTarget?.kind === "show" || watchActionTarget?.kind === "season") && (
                <>
                  {watchActionTarget.kind === "show" && !!watchActionTarget.listingWatches?.length && (
                    <Text className="mt-0.5 text-sm text-text-secondary">
                      Also clears {watchActionTarget.listingWatches.length} watched from early listings.
                    </Text>
                  )}
                  {protectedWatches.some(s => watchActionTarget.kind === "show" || s.season === watchActionTarget.season.seasonNumber) && (
                    <Text className="mt-0.5 text-sm text-text-secondary">Keeps protected early watches. You can undo them individually.</Text>
                  )}
                  {tracking?.progressAliases?.some(s => watchActionTarget.kind === "show" || s.season === watchActionTarget.season.seasonNumber) && (
                    <Text className="mt-0.5 text-sm text-text-secondary">Also removes saved marks for split episodes.</Text>
                  )}
                </>
              )}
            </Pressable>

            {watchActionTarget?.kind === "episode" && watchActionTarget.laterWatchedCount > 0 ? (
              <Pressable
                disabled={isWatchActionRunning}
                onPress={() => void handleWatchActionChoice("not_watched_from")}
                className="min-h-14 justify-center border-t border-white/10 px-4 py-3.5 active:bg-primary/15"
              >
                <Text className="text-base font-medium text-red-400">
                  Unwatch from here
                </Text>
                <Text className="mt-0.5 text-sm text-text-secondary">
                  {`Also unwatches ${watchActionTarget.laterWatchedCount} later episode${watchActionTarget.laterWatchedCount === 1 ? "" : "s"}`}
                </Text>
                {unwatchFromEndsRewatch ? (
                  <Text className="mt-0.5 text-sm text-text-secondary">Also ends the rewatch on Home.</Text>
                ) : null}
              </Pressable>
            ) : null}

            {watchActionTarget?.kind === "show" && canClearRelatedAnimeWatched ? (
              <Pressable
                disabled={isWatchActionRunning}
                onPress={() => void handleWatchActionChoice("not_watched_related")}
                className="min-h-14 justify-center border-t border-white/10 px-4 py-3.5 active:bg-primary/15"
              >
                <Text className="text-base font-medium text-red-400">
                  Mark franchise unwatched
                </Text>
              </Pressable>
            ) : null}
          </View>
        </SheetScrollView>
      </Sheet>

      </SheetDepthContext.Provider>

      <Sheet visible={isFranchiseSettingsModalVisible} onClose={() => setIsFranchiseSettingsModalVisible(false)} label="Franchise settings" dismissible={!isUpdatingAnimeSettings}>
        <SheetHeader
          title="Franchise on Home"
          detail={`${cleanedShowTitle} · now ${effectiveFranchiseModeLabel}`}
          detailPlacement="stacked"
          onClose={() => setIsFranchiseSettingsModalVisible(false)}
          closeLabel="Close franchise settings"
        />

        <SheetScrollView className="shrink" contentContainerClassName="gap-2 p-dialog-gutter">
          <Pressable
            disabled={isUpdatingAnimeSettings}
            onPress={() => {
              void handleSetFranchiseRelationMode("inherit");
            }}
            className={`flex-row items-center gap-3 rounded-xl border px-3 py-3 ${
              franchiseAnimeRelationMode === null
                ? "border-primary/60 bg-primary/15"
                : "border-border-default bg-bg-base"
            }`}
            style={({ pressed }) => ({
              opacity: isUpdatingAnimeSettings ? 0.45 : pressed ? 0.9 : 1,
            })}
          >
            <View className="flex-1">
              <Text
                className={`text-sm font-semibold ${
                  franchiseAnimeRelationMode === null
                    ? "text-primary"
                    : "text-text-primary"
                }`}
              >
                Inherit Global Setting
              </Text>
              <Text className="mt-0.5 text-xs text-text-secondary">
                Follow your Profile franchise preference for this title.
              </Text>
            </View>
            <Ionicons
              name={
                franchiseAnimeRelationMode === null
                  ? "radio-button-on"
                  : "radio-button-off"
              }
              size={18}
              color={franchiseAnimeRelationMode === null ? "#ef4444" : "#71717a"}
            />
          </Pressable>

          <Pressable
            disabled={isUpdatingAnimeSettings}
            onPress={() => {
              void handleSetFranchiseRelationMode("core_only");
            }}
            className={`flex-row items-center gap-3 rounded-xl border px-3 py-3 ${
              franchiseAnimeRelationMode === "core_only"
                ? "border-primary/60 bg-primary/15"
                : "border-border-default bg-bg-base"
            }`}
            style={({ pressed }) => ({
              opacity: isUpdatingAnimeSettings ? 0.45 : pressed ? 0.9 : 1,
            })}
          >
            <View className="flex-1">
              <Text
                className={`text-sm font-semibold ${
                  franchiseAnimeRelationMode === "core_only"
                    ? "text-primary"
                    : "text-text-primary"
                }`}
              >
                Core Franchise Titles
              </Text>
              <Text className="mt-0.5 text-xs text-text-secondary">
                Keep Home focused on the main franchise timeline.
              </Text>
            </View>
            <Ionicons
              name={
                franchiseAnimeRelationMode === "core_only"
                  ? "radio-button-on"
                  : "radio-button-off"
              }
              size={18}
              color={franchiseAnimeRelationMode === "core_only" ? "#ef4444" : "#71717a"}
            />
          </Pressable>

          <Pressable
            disabled={isUpdatingAnimeSettings}
            onPress={() => {
              void handleSetFranchiseRelationMode("all_relations");
            }}
            className={`flex-row items-center gap-3 rounded-xl border px-3 py-3 ${
              franchiseAnimeRelationMode === "all_relations"
                ? "border-primary/60 bg-primary/15"
                : "border-border-default bg-bg-base"
            }`}
            style={({ pressed }) => ({
              opacity: isUpdatingAnimeSettings ? 0.45 : pressed ? 0.9 : 1,
            })}
          >
            <View className="flex-1">
              <Text
                className={`text-sm font-semibold ${
                  franchiseAnimeRelationMode === "all_relations"
                    ? "text-primary"
                    : "text-text-primary"
                }`}
              >
                All Franchise Titles
              </Text>
              <Text className="mt-0.5 text-xs text-text-secondary">
                Include side stories and related entries on Home.
              </Text>
            </View>
            <Ionicons
              name={
                franchiseAnimeRelationMode === "all_relations"
                  ? "radio-button-on"
                  : "radio-button-off"
              }
              size={18}
              color={franchiseAnimeRelationMode === "all_relations" ? "#ef4444" : "#71717a"}
            />
          </Pressable>

          {isUpdatingAnimeSettings ? (
            <View className="flex-row items-center justify-center gap-2 py-1">
              <BrandLoader compact />
              <Text className="text-xs text-text-secondary">Saving franchise setting...</Text>
            </View>
          ) : null}

          <Pressable
            disabled={isUpdatingAnimeSettings}
            onPress={() => setIsFranchiseSettingsModalVisible(false)}
            className="items-center justify-center rounded-xl border border-border-default bg-bg-elevated py-3"
            style={({ pressed }) => ({
              opacity: isUpdatingAnimeSettings ? 0.45 : pressed ? 0.88 : 1,
            })}
          >
            <Text className="text-sm font-semibold text-text-primary">Done</Text>
          </Pressable>
        </SheetScrollView>
      </Sheet>

      {trackingSheet}
      <ShareModal collection={shareCollection} onClose={() => setShareCollection(null)} />
      <AddToListModal
        visible={isAddToListModalVisible}
        onClose={() => setIsAddToListModalVisible(false)}
        show={show}
      />
    </ScreenWrapper>
  );
}

export default ShowDetailScreen;
