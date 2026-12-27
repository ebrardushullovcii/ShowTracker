import { checklistGap, checklistRows, listingUpdate } from "./episodeListingValidators";
import { acceptWindow, backOnFirstDay, currentWindow, hasWatched, listedKeys, listingCoversRelease, listingFields, latestMove, mayHaveEarlyWatch, openListing, outdatedRow, postponedKeys, postponedRows, publishedWindow, refreshWithdrawnListing, releasedWindow, releaseLimit, sameEvidence, sameTargetIdentities, settlesReceipt, syncedPostponements, unsettledCredit, windowFromRows, withTvmazeDay } from "./lib/episodeListings";
import { reopenReceipts, settleListingReceipts, viewerEarlyWatches } from "./shows";
import { receiptFor, type ListingState } from "../lib/tracking/release-matching";
import { isTimedReleaseVersionCompatible, showRefreshVersion } from "./lib/showRefreshVersion";
import { hasStreamingFinale, LAST_LOCAL_MIDNIGHT_MS, pruneReversedPostponements, releasedWatchCount, timedSlots, watchedAliases } from "./lib/detailAirtimes";
import { DEXTER_FINALE, isHistoricalCatalogue } from "../lib/api/reviewed-tv";
import { duplicateProgressKeys, hasAmbiguousSecondParts, isReviewedSeries, needsSplitReview } from "../lib/tracking/reviewed-splits";
import { episodeAirtimeMs } from "../lib/tracking/watchlist-episode-timing";
import { hasReleaseSinceAutoPause } from "../lib/tracking/auto-pause";
import { internalMutation, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Infer } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { confirmedReleaseFields } from "./confirmedReleaseValidator";
import { confirmedReleaseFloor, isConfirmedReleaseValid } from "../lib/tracking/confirmed-release";
import { readWatchedEpisodeRanges, watchedEpisodeAnchorsFromRanges } from "../lib/tracking/watched-episode-ranges";
import { ScheduleCacheWriter } from "./lib/scheduleCacheWriter";
import { writeScheduleCacheBucket, deleteScheduleCacheBucket } from "./lib/scheduleCacheIndex";
import { refreshWatchlistPush } from "./lib/watchlistPushSchedule";

const IMPORT_BATCH_LIMIT = 200;
const APPLY_DELTA_LIMIT = 50;
const SCHEDULE_PROJECTION_EVENT_LIMIT = 1000;
const SCHEDULE_PROJECTION_COUNT_LIMIT = 1000;
const SCHEDULE_PROJECTION_MAX_WINDOW_DAYS = 180;
const SCHEDULE_CONFIDENCE_TOKEN_ENV = "SCHEDULE_CONFIDENCE_IMPORT_TOKEN";
const WATCHED_EPISODE_ANCHOR_LIMIT = 128;
const SYNTHETIC_PREFIX = "SC Synthetic";
const SYNTHETIC_NOW = Date.UTC(2026, 4, 14, 12, 0, 0);
const SYNTHETIC_SCHEDULE_CACHE_DATES = [
  "2026-05-15",
  "2026-05-16",
  "2026-05-20",
  "2026-05-23",
  "2026-05-30",
];
const SCHEDULE_MOVE_PRUNE_WINDOW_DAYS = 45;
const STALE_PROVIDER_PRUNE_PAST_DAYS = 45;
const STALE_PROVIDER_PRUNE_FUTURE_DAYS = 120;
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

const mediaTypeValidator = v.union(
  v.literal("tv"),
  v.literal("anime"),
  v.literal("movie")
);

const matchConfidenceValidator = v.union(
  v.literal("direct_id"),
  v.literal("bridged_id"),
  v.literal("verified_title"),
  v.literal("title_fallback"),
  v.literal("missing_provider")
);

const releaseStateValidator = v.union(
  v.literal("available_now"),
  v.literal("upcoming"),
  v.literal("caught_up"),
  v.literal("unknown")
);

const providerIdsValidator = v.object({
  tmdbId: v.optional(v.number()),
  tvmazeId: v.optional(v.number()),
  anilistId: v.optional(v.number()),
  malId: v.optional(v.number()),
  imdbId: v.optional(v.string()),
});
const scheduleMediaFilterValidator = v.optional(
  v.union(v.literal("tv"), v.literal("anime"))
);

const episodeFactValidator = v.object({
  seasonNumber: v.number(),
  episodeNumber: v.number(),
  name: v.optional(v.string()),
  airDate: v.optional(v.string()),
  airTimestamp: v.optional(v.number()),
});

const projectionRepairValidator = v.object({
  reason: v.string(),
  importedWatchableEpisodes: v.optional(v.number()),
  providerReleasedEpisodes: v.optional(v.number()),
  providerTotalEpisodes: v.optional(v.number()),
});

const scheduleCacheProviderPruneValidator = v.object({
  sourceProvider: v.string(),
  providerShowId: v.string(),
  episodes: v.array(episodeFactValidator),
});

const releaseDeltaValidator = v.object({
  listingUpdate: v.optional(listingUpdate),
  checklistRows: v.optional(checklistRows),
  checklistGap: v.optional(checklistGap),
  verifiedSplitHistory: v.optional(v.literal(true)),
  verifiedFinaleClock: v.optional(v.literal(true)),
  streamingBroadcastDay: v.optional(v.string()),
  timedReleaseAt: v.optional(v.number()),
  timedReleaseCount: v.optional(v.number()),
  expectedShowVersion: v.optional(v.string()),
  showId: v.optional(v.id("shows")),
  canonicalKey: v.string(),
  title: v.string(),
  mediaType: mediaTypeValidator,
  providerIds: providerIdsValidator,
  matchConfidence: matchConfidenceValidator,
  releaseState: releaseStateValidator,
  releasedEpisodes: v.optional(v.number()),
  totalEpisodes: v.optional(v.number()),
  latestReleased: v.optional(episodeFactValidator),
  releasedBatch: v.optional(v.array(episodeFactValidator)),
  nextScheduled: v.optional(episodeFactValidator),
  upcomingEpisodes: v.optional(v.array(episodeFactValidator)),
  clearStaleEpisodeSignal: v.optional(v.boolean()),
  scheduleCacheProviderPrunes: v.optional(v.array(scheduleCacheProviderPruneValidator)),
  scheduleCachePruneOnly: v.optional(v.boolean()),
  scheduleCacheMaintenance: v.optional(v.boolean()),
  scheduleCacheMaintenanceVersion: v.optional(v.number()),
  projectionRepair: v.optional(projectionRepairValidator),
  feedProjectionRepair: v.optional(v.boolean()),
  trackingAggregateRepair: v.optional(v.boolean()),
  sourceProvider: v.optional(v.string()),
  reconciledAt: v.number(),
});

const projectionMediaTypeValidator = v.union(v.literal("tv"), v.literal("anime"));

const scheduleProjectionEventValidator = v.object({
  showId: v.id("shows"),
  userShowId: v.id("userShows"),
  feedProjectionId: v.id("feedProjections"),
  date: v.string(),
  routeId: v.string(),
  mediaType: projectionMediaTypeValidator,
  sourceMediaType: projectionMediaTypeValidator,
  sourceProvider: v.optional(v.string()),
  showTitle: v.string(),
  posterUrl: v.optional(v.string()),
  tmdbId: v.optional(v.number()),
  anilistId: v.optional(v.number()),
  malId: v.optional(v.number()),
  tvmazeId: v.optional(v.number()),
  imdbId: v.optional(v.string()),
  seasonNumber: v.number(),
  episodeNumber: v.number(),
  episodeName: v.optional(v.string()),
  airDate: v.optional(v.string()),
  airtimeMs: v.number(),
  seriesDedupeKey: v.string(),
  episodeDedupeKey: v.string(),
  sameTrackedShowDayKey: v.string(),
  sourceMatchesTracked: v.boolean(),
  matchConfidence: v.union(
    v.literal("direct_id"),
    v.literal("bridged_id"),
    v.literal("verified_title"),
    v.literal("title_fallback")
  ),
  projectionUpdatedAt: v.number(),
  reconciledAt: v.number(),
  updatedAt: v.number(),
});

const watchlistFutureCountProjectionValidator = v.object({
  mediaFilter: v.union(v.literal("all"), v.literal("tv"), v.literal("anime")),
  routeId: v.string(),
  availableCount: v.number(),
  futureCount: v.number(),
  unavailableCount: v.number(),
  projectionUpdatedAt: v.number(),
  reconciledAt: v.number(),
  updatedAt: v.number(),
});

type SyntheticCase = {
  key: string;
  title: string;
  mediaType: "tv" | "anime";
  status: "watching" | "completed" | "plan_to_watch";
  watchedEpisodesCount: number;
  totalEpisodes: number;
  releasedEpisodes: number;
  tmdbId?: number;
  tvmazeId?: number;
  anilistId?: number;
  malId?: number;
  imdbId?: string;
  firstAired: string;
  lastWatchedAt: number;
  newEpisodeSignalAt?: number;
};

const syntheticCases: SyntheticCase[] = [
  {
    key: "direct",
    title: `${SYNTHETIC_PREFIX} Direct Provider Match`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 4,
    totalEpisodes: 4,
    releasedEpisodes: 4,
    tmdbId: 981001,
    tvmazeId: 991001,
    imdbId: "tt9810011",
    firstAired: "2021-01-01",
    lastWatchedAt: Date.UTC(2025, 0, 1),
  },
  {
    key: "bridged",
    title: `${SYNTHETIC_PREFIX} Bridged Provider Match`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 2,
    totalEpisodes: 2,
    releasedEpisodes: 2,
    tmdbId: 981002,
    imdbId: "tt9810022",
    firstAired: "2020-03-10",
    lastWatchedAt: Date.UTC(2024, 1, 1),
  },
  {
    key: "global",
    title: `${SYNTHETIC_PREFIX} Global Web Release`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 7,
    totalEpisodes: 7,
    releasedEpisodes: 7,
    tmdbId: 981003,
    tvmazeId: 991003,
    firstAired: "2019-05-15",
    lastWatchedAt: Date.UTC(2023, 6, 1),
  },
  {
    key: "future",
    title: `${SYNTHETIC_PREFIX} Future Anime`,
    mediaType: "anime",
    status: "watching",
    watchedEpisodesCount: 10,
    totalEpisodes: 12,
    releasedEpisodes: 10,
    anilistId: 981004,
    malId: 971004,
    firstAired: "2026-04-01",
    lastWatchedAt: Date.UTC(2026, 4, 1),
  },
  {
    key: "stale_future_signal",
    title: `${SYNTHETIC_PREFIX} Stale Future Signal Clear`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 1201,
    totalEpisodes: 1202,
    releasedEpisodes: 1201,
    tmdbId: 981010,
    tvmazeId: 991010,
    imdbId: "tt9810100",
    firstAired: "1996-01-08",
    lastWatchedAt: Date.UTC(2026, 4, 9, 13, 0, 0),
    newEpisodeSignalAt: Date.UTC(2026, 4, 16, 13, 0, 0),
  },
  {
    key: "completed_old",
    title: `${SYNTHETIC_PREFIX} Completed Old Show Returns`,
    mediaType: "tv",
    status: "completed",
    watchedEpisodesCount: 12,
    totalEpisodes: 12,
    releasedEpisodes: 12,
    tmdbId: 981005,
    tvmazeId: 991005,
    firstAired: "1998-09-22",
    lastWatchedAt: Date.UTC(2018, 0, 1),
  },
  {
    key: "stale_projection",
    title: `${SYNTHETIC_PREFIX} Stale Projection Repair`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 20,
    totalEpisodes: 21,
    releasedEpisodes: 21,
    tmdbId: 981006,
    tvmazeId: 991006,
    firstAired: "2010-02-05",
    lastWatchedAt: Date.UTC(2021, 2, 1),
  },
  {
    key: "missing_provider",
    title: `${SYNTHETIC_PREFIX} Missing Provider Link`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 1,
    totalEpisodes: 2,
    releasedEpisodes: 1,
    firstAired: "2024-01-01",
    lastWatchedAt: Date.UTC(2024, 0, 15),
  },
  {
    key: "title_fallback",
    title: `${SYNTHETIC_PREFIX} Title Fallback Only`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 2,
    totalEpisodes: 2,
    releasedEpisodes: 2,
    firstAired: "2023-06-01",
    lastWatchedAt: Date.UTC(2023, 6, 1),
  },
  {
    key: "conflicting_provider",
    title: `${SYNTHETIC_PREFIX} Conflicting Provider Audit`,
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 3,
    totalEpisodes: 3,
    releasedEpisodes: 3,
    tmdbId: 981009,
    tvmazeId: 991009,
    firstAired: "2022-02-02",
    lastWatchedAt: Date.UTC(2022, 3, 1),
  },
];

function requireImportToken(importToken: string) {
  const expected = process.env[SCHEDULE_CONFIDENCE_TOKEN_ENV]?.trim();
  if (!expected) {
    throw new Error(`${SCHEDULE_CONFIDENCE_TOKEN_ENV} is not configured.`);
  }
  if (importToken !== expected) {
    throw new Error("Invalid schedule confidence import token.");
  }
}

function normalizeTitle(title: string) {
  return title.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isAnimeSeasonTitleVariant(
  scheduleNormalizedTitle: string,
  trackedNormalizedTitle: string
) {
  if (
    !scheduleNormalizedTitle ||
    !trackedNormalizedTitle ||
    scheduleNormalizedTitle === trackedNormalizedTitle ||
    !scheduleNormalizedTitle.startsWith(trackedNormalizedTitle)
  ) {
    return false;
  }

  const suffix = scheduleNormalizedTitle.slice(trackedNormalizedTitle.length);

  return /^(?:s\d+|season\d*|\d+(?:st|nd|rd|th)?season|part\d*|cour\d*|finalseason)/.test(
    suffix
  );
}

function clampOptionalCount(value: number | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, Math.floor(value));
}

function positiveOptionalCount(value: number | undefined) {
  const count = clampOptionalCount(value);
  return typeof count === "number" && count > 0 ? count : undefined;
}

function isTerminalLifecycleStatus(status?: string) {
  const normalized = status?.trim().toLowerCase();
  return normalized ? TERMINAL_SHOW_LIFECYCLE_STATUSES.has(normalized) : false;
}

function getWatchableEpisodeCountForShow(
  show: Pick<
    Doc<"shows">,
    "mediaType" | "status" | "releasedEpisodes" | "totalEpisodes"
  >
) {
  const totalEpisodes = positiveOptionalCount(show.totalEpisodes);
  const releasedEpisodes = clampOptionalCount(show.releasedEpisodes);

  if (
    show.mediaType !== "movie" &&
    isTerminalLifecycleStatus(show.status) &&
    typeof totalEpisodes === "number"
  ) {
    return typeof releasedEpisodes === "number" && releasedEpisodes > 0
      ? Math.min(releasedEpisodes, totalEpisodes)
      : totalEpisodes;
  }

  if (typeof releasedEpisodes === "number") {
    return typeof totalEpisodes === "number"
      ? Math.min(releasedEpisodes, totalEpisodes)
      : releasedEpisodes;
  }

  return totalEpisodes;
}

function getEpisodeLastWatchedAt(
  entry: Pick<Doc<"watchedEpisodes">, "watchedAt" | "watchHistory">
) {
  const latestHistoryEntry = Array.isArray(entry.watchHistory)
    ? entry.watchHistory
        .filter((value) => typeof value === "number" && Number.isFinite(value))
        .reduce<number | undefined>(
          (latest, value) =>
            typeof latest === "number" ? Math.max(latest, value) : value,
          undefined
        )
    : undefined;

  if (typeof latestHistoryEntry === "number") {
    return latestHistoryEntry;
  }

  return typeof entry.watchedAt === "number" && Number.isFinite(entry.watchedAt)
    ? entry.watchedAt
    : undefined;
}

function isWatchedEpisodeWithinKnownShowBounds(
  show: Pick<Doc<"shows">, "mediaType" | "totalEpisodes" | "totalSeasons">,
  entry: Pick<Doc<"watchedEpisodes">, "season" | "episode">
) {
  if (
    !Number.isFinite(entry.season) ||
    entry.season < 1 ||
    !Number.isFinite(entry.episode) ||
    entry.episode < 1
  ) {
    return false;
  }

  const totalSeasons = positiveOptionalCount(show.totalSeasons);
  if (typeof totalSeasons === "number" && entry.season > totalSeasons) {
    return false;
  }

  const totalEpisodes = positiveOptionalCount(show.totalEpisodes);
  const isSingleSeasonShow = show.mediaType === "anime" || totalSeasons === 1;
  if (
    isSingleSeasonShow &&
    typeof totalEpisodes === "number" &&
    entry.season === 1 &&
    entry.episode > totalEpisodes
  ) {
    return false;
  }

  return true;
}

function computeWatchedEpisodeAggregates(
  watchedEpisodes: Doc<"watchedEpisodes">[],
  show: Pick<Doc<"shows">, "mediaType" | "totalEpisodes" | "totalSeasons">
) {
  const uniqueEpisodeKeys = new Set<string>();
  let watchedTotalCount = 0;
  let watchedRuntimeMinutes = 0;
  let lastWatchedAt: number | undefined;

  for (const entry of watchedEpisodes) {
    if (!isWatchedEpisodeWithinKnownShowBounds(show, entry)) {
      continue;
    }

    uniqueEpisodeKeys.add(`${entry.season}:${entry.episode}`);

    const watchCount = entry.watchCount ?? 1;
    watchedTotalCount += watchCount;

    const runtime = typeof entry.runtime === "number" ? entry.runtime : 0;
    watchedRuntimeMinutes += runtime * watchCount;

    const episodeLastWatchedAt = getEpisodeLastWatchedAt(entry);
    if (
      typeof episodeLastWatchedAt === "number" &&
      (typeof lastWatchedAt !== "number" ||
        episodeLastWatchedAt > lastWatchedAt)
    ) {
      lastWatchedAt = episodeLastWatchedAt;
    }
  }

  return {
    watchedEpisodesCount: uniqueEpisodeKeys.size,
    watchedTotalCount,
    watchedRuntimeMinutes,
    lastWatchedAt,
  };
}

async function computeTrackingAggregatesForUserShow(
  ctx: QueryCtx | MutationCtx,
  userShow: Doc<"userShows">,
  show: Doc<"shows">
) {
  const watchedEpisodes = await ctx.db
    .query("watchedEpisodes")
    .withIndex("by_user_show", (q) =>
      q.eq("userId", userShow.userId).eq("showId", userShow.showId)
    )
    .collect();

  // A larger total can bring in an episode of an announced batch. Its hold has
  // to arrive with the count, or the watch would stand in for an older one.
  return {
    ...computeWatchedEpisodeAggregates(watchedEpisodes, show),
    ...(currentWindow(show) && { early: { watches: viewerEarlyWatches(show, userShow, watchedEpisodes, Date.now()) } }),
  };
}

function shouldRepairTrackingAggregatesForShowPatch(
  previousShow: Doc<"shows">,
  patchedShow: Doc<"shows">
) {
  if (previousShow.mediaType !== "tv" && previousShow.mediaType !== "anime") {
    return false;
  }

  const previousTotal = positiveOptionalCount(previousShow.totalEpisodes);
  const nextTotal = positiveOptionalCount(patchedShow.totalEpisodes);
  return (
    typeof previousTotal === "number" &&
    typeof nextTotal === "number" &&
    nextTotal > previousTotal
  );
}

function addTrackingAggregatePatch(
  patch: Partial<Doc<"userShows">>,
  userShow: Doc<"userShows">,
  aggregate: Awaited<ReturnType<typeof computeTrackingAggregatesForUserShow>>
) {
  let changed = false;
  if (aggregate.early && !sameEvidence((patch.earlyWatches ?? userShow.earlyWatches) ?? [], aggregate.early.watches ?? [])) {
    patch.earlyWatches = aggregate.early.watches;
    changed = true;
  }
  changed =
    setChangedField(
      patch,
      userShow,
      "watchedEpisodesCount",
      aggregate.watchedEpisodesCount
    ) || changed;
  changed =
    setChangedField(
      patch,
      userShow,
      "watchedTotalCount",
      aggregate.watchedTotalCount
    ) || changed;
  changed =
    setChangedField(
      patch,
      userShow,
      "watchedRuntimeMinutes",
      aggregate.watchedRuntimeMinutes
    ) || changed;
  changed =
    setChangedField(patch, userShow, "lastWatchedAt", aggregate.lastWatchedAt) ||
    changed;
  return changed;
}

function maybeClearCaughtUpSignalFromAggregate(
  patch: Partial<Doc<"userShows">>,
  userShow: Doc<"userShows">,
  show: Pick<
    Doc<"shows">,
    "mediaType" | "status" | "releasedEpisodes" | "totalEpisodes"
  >,
  aggregate: ReturnType<typeof computeWatchedEpisodeAggregates>
) {
  if (Object.prototype.hasOwnProperty.call(patch, "newEpisodeSignalAt")) {
    return false;
  }

  const watchableEpisodes = getWatchableEpisodeCountForShow(show);
  if (
    typeof watchableEpisodes !== "number" ||
    releasedWatchCount({ ...userShow, ...patch, watchedEpisodesCount: aggregate.watchedEpisodesCount }, Date.now(), show.releasedEpisodes) < watchableEpisodes ||
    typeof userShow.newEpisodeSignalAt !== "number"
  ) {
    return false;
  }

  const lastWatchedAt = aggregate.lastWatchedAt ?? userShow.addedAt ?? 0;
  if (userShow.newEpisodeSignalAt <= lastWatchedAt) {
    return false;
  }

  patch.newEpisodeSignalAt = undefined;
  return true;
}

function shouldCompleteCaughtUpTerminalUserShow(
  userShow: Doc<"userShows">,
  show: Pick<Doc<"shows">, "mediaType" | "status">,
  watchedCount: number,
  releasedEpisodes: number | undefined,
  releaseState: string
) {
  if (userShow.status !== "watching") {
    return false;
  }
  if (show.mediaType === "movie" || !isTerminalLifecycleStatus(show.status)) {
    return false;
  }
  if (releaseState !== "caught_up") {
    return false;
  }
  if (typeof releasedEpisodes !== "number" || releasedEpisodes <= 0) {
    return false;
  }
  return watchedCount >= releasedEpisodes;
}

function parseDateKey(value: string | undefined) {
  if (!value) {
    return null;
  }
  const direct = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (direct?.[1]) {
    return direct[1];
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString().slice(0, 10);
}

function parseStrictDateKey(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString().slice(0, 10) === value ? parsed : null;
}

function getDateKeySpanDays(startDate: string, endDate: string) {
  const start = parseStrictDateKey(startDate);
  const end = parseStrictDateKey(endDate);
  if (!start || !end) {
    return null;
  }
  return Math.floor((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
}

function assertProjectionWindow(startDate: string, endDate: string, label: string) {
  const spanDays = getDateKeySpanDays(startDate, endDate);
  if (spanDays === null || spanDays < 1) {
    throw new Error(`Invalid ${label} projection window.`);
  }
  if (spanDays > SCHEDULE_PROJECTION_MAX_WINDOW_DAYS) {
    throw new Error(
      `${label} projection window cannot exceed ${SCHEDULE_PROJECTION_MAX_WINDOW_DAYS} days.`
    );
  }
}

function addDaysToDateKey(dateKey: string, days: number) {
  const parsed = new Date(`${dateKey}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime())) {
    return dateKey;
  }
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function getEpisodeSignalAt(episode: {
  airDate?: string;
  airTimestamp?: number;
}) {
  if (typeof episode.airTimestamp === "number" && Number.isFinite(episode.airTimestamp)) {
    return episode.airTimestamp;
  }
  if (episode.airDate) {
    const parsed = new Date(episode.airDate);
    if (Number.isFinite(parsed.getTime())) {
      return parsed.getTime();
    }
  }
  return Date.now();
}

function publishedTime(episode: Infer<typeof episodeFactValidator> | undefined) {
  if (!episode?.airDate) return null;
  const stamp = Date.parse(episode.airDate);
  if (!Number.isFinite(stamp) || stamp > Date.now() ||
      (episode.airTimestamp !== undefined && episode.airTimestamp !== stamp)) return null;
  if (episodeAirtimeMs(episode.airDate) === stamp) return stamp;
  // No clock. Wait out the broadcast day before overriding a later date.
  return episode.airDate === new Date(stamp).toISOString().slice(0, 10) &&
    stamp + 86400000 <= Date.now() ? stamp : null;
}

function isSameValue(a: unknown, b: unknown) {
  return Object.is(a ?? null, b ?? null);
}

function setChangedField<T extends Record<string, unknown>, K extends keyof T>(
  patch: Partial<T>,
  current: T,
  key: K,
  value: T[K]
) {
  if (!isSameValue(current[key], value)) {
    patch[key] = value;
    return true;
  }
  return false;
}

function getRouteProviderShowId(delta: {
  title: string;
  mediaType: "tv" | "anime" | "movie";
  providerIds: {
    tvmazeId?: number;
    anilistId?: number;
    malId?: number;
    tmdbId?: number;
    imdbId?: string;
  };
}) {
  if (delta.mediaType === "anime") {
    if (typeof delta.providerIds.anilistId === "number") {
      return `anilist:${delta.providerIds.anilistId}`;
    }
    if (typeof delta.providerIds.malId === "number") {
      return `jikan:${delta.providerIds.malId}`;
    }
  }
  if (delta.mediaType === "tv" && typeof delta.providerIds.tvmazeId === "number") {
    return `tvmaze:${delta.providerIds.tvmazeId}`;
  }
  if (
    (delta.mediaType === "tv" || delta.mediaType === "movie") &&
    typeof delta.providerIds.tmdbId === "number"
  ) {
    return `tmdb:${delta.mediaType}:${delta.providerIds.tmdbId}`;
  }
  if (typeof delta.providerIds.imdbId === "string") {
    return `imdb:${delta.mediaType}:${delta.providerIds.imdbId}`;
  }
  return `title:${delta.mediaType}:${normalizeTitle(delta.title)}`;
}

function getRouteProviderShowIds(delta: {
  title: string;
  mediaType: "tv" | "anime" | "movie";
  providerIds: {
    tvmazeId?: number;
    anilistId?: number;
    malId?: number;
    tmdbId?: number;
    imdbId?: string;
  };
}) {
  const ids = new Set<string>();
  const primaryId = getRouteProviderShowId(delta);
  ids.add(primaryId);

  if (delta.mediaType === "anime") {
    if (typeof delta.providerIds.anilistId === "number") {
      ids.add(`anilist:${delta.providerIds.anilistId}`);
    }
    if (typeof delta.providerIds.malId === "number") {
      ids.add(`jikan:${delta.providerIds.malId}`);
    }
  }

  if (delta.mediaType === "tv" || delta.mediaType === "movie") {
    if (typeof delta.providerIds.tmdbId === "number") {
      ids.add(`tmdb:${delta.mediaType}:${delta.providerIds.tmdbId}`);
      ids.add(`tmdb:${delta.providerIds.tmdbId}`);
    }
  }

  if (delta.mediaType === "tv" && typeof delta.providerIds.tvmazeId === "number") {
    ids.add(`tvmaze:${delta.providerIds.tvmazeId}`);
  }

  if (typeof delta.providerIds.imdbId === "string") {
    ids.add(`imdb:${delta.mediaType}:${delta.providerIds.imdbId}`);
  }

  ids.add(`title:${delta.mediaType}:${normalizeTitle(delta.title)}`);
  return ids;
}

function getDurableRouteProviderShowIds(delta: {
  mediaType: "tv" | "anime" | "movie";
  providerIds: {
    tvmazeId?: number;
    anilistId?: number;
    malId?: number;
    tmdbId?: number;
    imdbId?: string;
  };
}) {
  const ids = new Set<string>();

  if (delta.mediaType === "anime") {
    if (typeof delta.providerIds.anilistId === "number") {
      ids.add(`anilist:${delta.providerIds.anilistId}`);
    }
    if (typeof delta.providerIds.malId === "number") {
      ids.add(`jikan:${delta.providerIds.malId}`);
    }
  }

  if (delta.mediaType === "tv" || delta.mediaType === "movie") {
    if (typeof delta.providerIds.tmdbId === "number") {
      ids.add(`tmdb:${delta.mediaType}:${delta.providerIds.tmdbId}`);
    }
  }

  if (delta.mediaType === "tv" && typeof delta.providerIds.tvmazeId === "number") {
    ids.add(`tvmaze:${delta.providerIds.tvmazeId}`);
  }

  if (typeof delta.providerIds.imdbId === "string") {
    ids.add(`imdb:${delta.mediaType}:${delta.providerIds.imdbId}`);
  }

  return ids;
}

function getScheduleCacheProviderPruneShowIds(delta: {
  mediaType: "tv" | "anime" | "movie";
  providerIds: {
    tvmazeId?: number;
    anilistId?: number;
    malId?: number;
    tmdbId?: number;
    imdbId?: string;
  };
}) {
  const ids = getDurableRouteProviderShowIds(delta);
  if (
    (delta.mediaType === "tv" || delta.mediaType === "movie") &&
    typeof delta.providerIds.tmdbId === "number"
  ) {
    ids.add(`tmdb:${delta.providerIds.tmdbId}`);
  }
  return ids;
}

async function findShowByProviderIds(
  ctx: QueryCtx | MutationCtx,
  delta: {
    showId?: Id<"shows">;
    mediaType: "tv" | "anime" | "movie";
    providerIds: {
      tmdbId?: number;
      tvmazeId?: number;
      anilistId?: number;
      malId?: number;
    };
  }
) {
  if (delta.showId !== undefined) {
    const directShow = await ctx.db.get(delta.showId);
    if (directShow && directShow.mediaType === delta.mediaType) {
      return directShow;
    }
    return null;
  }

  const candidates: Array<Promise<Doc<"shows"> | null>> = [];
  if (typeof delta.providerIds.tmdbId === "number") {
    candidates.push(
      ctx.db
        .query("shows")
        .withIndex("by_tmdbId", (q) => q.eq("tmdbId", delta.providerIds.tmdbId))
        .first()
    );
  }
  if (typeof delta.providerIds.anilistId === "number") {
    candidates.push(
      ctx.db
        .query("shows")
        .withIndex("by_anilistId", (q) =>
          q.eq("anilistId", delta.providerIds.anilistId)
        )
        .first()
    );
  }
  if (typeof delta.providerIds.malId === "number") {
    candidates.push(
      ctx.db
        .query("shows")
        .withIndex("by_malId", (q) => q.eq("malId", delta.providerIds.malId))
        .first()
    );
  }
  if (typeof delta.providerIds.tvmazeId === "number") {
    candidates.push(
      ctx.db
        .query("shows")
        .withIndex("by_tvmazeId", (q) =>
          q.eq("tvmazeId", delta.providerIds.tvmazeId)
        )
        .first()
    );
  }

  for (const candidate of await Promise.all(candidates)) {
    if (candidate && candidate.mediaType === delta.mediaType) {
      return candidate;
    }
  }

  return null;
}

function buildProjectionFields(
  userShow: Doc<"userShows">,
  show: Doc<"shows">
) {
  const watchedCount = releasedWatchCount(userShow, Date.now(), show.releasedEpisodes);
  const totalEpisodes =
    typeof show.totalEpisodes === "number" ? show.totalEpisodes : undefined;
  const watchableEpisodes = getWatchableEpisodeCountForShow(show);
  const remainingEpisodes =
    typeof watchableEpisodes === "number"
      ? Math.max(watchableEpisodes - watchedCount, 0)
      : undefined;
  const lastWatchedAt = userShow.lastWatchedAt ?? userShow.addedAt;
  const newEpisodeSignalAt = userShow.newEpisodeSignalAt;

  return {
    title: show.title,
    mediaType: show.mediaType,
    posterUrl: show.posterUrl,
    backdropUrl: show.backdropUrl,
    tmdbId: show.tmdbId,
    anilistId: show.anilistId,
    malId: show.malId,
    tvmazeId: show.tvmazeId,
    imdbId: show.imdbId,
    firstAired: show.firstAired,
    anilistFormat: show.anilistFormat,
    animeSeason: show.animeSeason,
    animeSeasonYear: show.animeSeasonYear,
    totalEpisodes,
    status: userShow.status,
    isAutoTracked: userShow.isAutoTracked,
    relationRootAnilistId:
      userShow.relationRootAnilistId ?? show.rootAnilistId ?? show.anilistId,
    watchedEpisodesCount: watchedCount,
    remainingEpisodes,
    lastWatchedAt,
    newEpisodeSignalAt,
    ...listingFields(show, userShow, Math.max(
      lastWatchedAt,
      typeof newEpisodeSignalAt === "number" ? newEpisodeSignalAt : 0
    )),
    autoPausedAt: userShow.autoPausedAt,
    watchingWithOthers: userShow.watchingWithOthers,
    watchingWithNames: userShow.watchingWithNames,
  };
}

type BaseProjectionFields = ReturnType<typeof buildProjectionFields>;

const SCHEDULE_PROJECTION_IDENTITY_KEYS: Array<keyof BaseProjectionFields> = [
  "title",
  "mediaType",
  "tmdbId",
  "anilistId",
  "malId",
  "tvmazeId",
  "imdbId",
  "firstAired",
];

function buildScheduleProjectionKey(
  userShow: Doc<"userShows">,
  fields: BaseProjectionFields
) {
  return JSON.stringify([
    userShow.showId,
    userShow._id,
    ...SCHEDULE_PROJECTION_IDENTITY_KEYS.map((key) => fields[key] ?? null),
  ]);
}

function hasScheduleProjectionIdentityChanges(
  userShow: Doc<"userShows">,
  existing: Doc<"feedProjections">,
  fields: BaseProjectionFields
) {
  if (existing.showId !== userShow.showId || existing.userShowId !== userShow._id) {
    return true;
  }
  return SCHEDULE_PROJECTION_IDENTITY_KEYS.some((key) => existing[key] !== fields[key]);
}

function withScheduleProjectionStamp(
  userShow: Doc<"userShows">,
  fields: BaseProjectionFields,
  existing: Doc<"feedProjections"> | null,
  now: number
) {
  const identityChanged = existing
    ? hasScheduleProjectionIdentityChanges(userShow, existing, fields)
    : true;
  return {
    ...fields,
    scheduleProjectionKey: buildScheduleProjectionKey(userShow, fields),
    scheduleProjectionUpdatedAt: identityChanged
      ? now
      : existing?.scheduleProjectionUpdatedAt ?? 0,
  };
}

async function findSyntheticUserId(ctx: QueryCtx | MutationCtx) {
  const projection = await ctx.db.query("feedProjections").first();
  if (projection) {
    return projection.userId;
  }
  const userShow = await ctx.db.query("userShows").first();
  if (userShow) {
    return userShow.userId;
  }
  return null;
}

function syntheticTitleLower(title: string) {
  return title.toLowerCase();
}

async function deleteSyntheticRows(ctx: MutationCtx) {
  const allShows = await ctx.db.query("shows").take(2000);
  const syntheticShows = allShows.filter((show) => show.title.startsWith(SYNTHETIC_PREFIX));
  const syntheticShowIds = new Set(syntheticShows.map((show) => show._id));
  let deletedShows = 0;
  let deletedUserShows = 0;
  let deletedWatchedEpisodes = 0;
  let deletedFeedProjections = 0;
  let cleanedScheduleRows = 0;

  for (const projection of await ctx.db.query("feedProjections").take(5000)) {
    if (
      syntheticShowIds.has(projection.showId) ||
      projection.title.startsWith(SYNTHETIC_PREFIX)
    ) {
      await ctx.db.delete(projection._id);
      deletedFeedProjections += 1;
    }
  }

  for (const userShow of await ctx.db.query("userShows").take(5000)) {
    if (syntheticShowIds.has(userShow.showId)) {
      await ctx.db.delete(userShow._id);
      deletedUserShows += 1;
    }
  }

  for (const watchedEpisode of await ctx.db.query("watchedEpisodes").take(10000)) {
    if (syntheticShowIds.has(watchedEpisode.showId)) {
      await ctx.db.delete(watchedEpisode._id);
      deletedWatchedEpisodes += 1;
    }
  }

  const normalizedPrefix = normalizeTitle(SYNTHETIC_PREFIX);
  for (const row of await ctx.db.query("scheduleCache").take(2000)) {
    const entries = parseCompactScheduleEntries(row.episodes);
    const filtered = entries.filter(
      (entry) => !entry.normalizedTitle.startsWith(normalizedPrefix)
    );
    if (filtered.length !== entries.length) {
      await writeScheduleCacheBucket(ctx, row._id, { ...row,
        episodes: JSON.stringify(filtered),
        lastUpdated: Date.now(),
      });
      cleanedScheduleRows += 1;
    }
  }

  for (const show of syntheticShows) {
    await ctx.db.delete(show._id);
    deletedShows += 1;
  }

  return {
    deletedShows,
    deletedUserShows,
    deletedWatchedEpisodes,
    deletedFeedProjections,
    cleanedScheduleRows,
  };
}

async function upsertSyntheticScheduleCacheEntry(
  ctx: MutationCtx,
  args: {
    date: string;
    mediaType: "tv" | "anime";
    showId: string;
    normalizedTitle: string;
    episode: {
      seasonNumber: number;
      episodeNumber: number;
      name?: string;
      airDate?: string;
    };
  }
) {
  const rows = await ctx.db
    .query("scheduleCache")
    .withIndex("by_date_type", (q) =>
      q.eq("date", args.date).eq("mediaType", args.mediaType)
    )
    .collect();
  const [row, ...duplicates] = rows;
  const existingEntries = row ? parseCompactScheduleEntries(row.episodes) : [];
  const entries = existingEntries.filter(
    (entry) =>
      !(
        entry.showId === args.showId &&
        entry.episode.seasonNumber === args.episode.seasonNumber &&
        entry.episode.episodeNumber === args.episode.episodeNumber
      )
  );

  entries.push({
    showId: args.showId,
    normalizedTitle: args.normalizedTitle,
    episode: args.episode,
  });

  const payload = {
    date: args.date,
    mediaType: args.mediaType,
    episodes: serializeCompactScheduleEntries(entries),
    lastUpdated: Date.now(),
  };

  if (row) {
    await writeScheduleCacheBucket(ctx, row._id, payload);
  } else {
    await writeScheduleCacheBucket(ctx, null, payload);
  }

  for (const duplicate of duplicates) {
    await deleteScheduleCacheBucket(ctx, duplicate._id);
  }
}

async function patchProjectionForUserShow(
  ctx: MutationCtx,
  userShow: Doc<"userShows">,
  show: Doc<"shows">,
  calendarChanged = false,
) {
  const projection = await ctx.db
    .query("feedProjections")
      .withIndex("by_userShow", (q) => q.eq("userShowId", userShow._id))
      .unique();

  const now = Date.now();
  const fields = withScheduleProjectionStamp(
    userShow,
    buildProjectionFields(userShow, show),
    projection,
    now
  );
  if (calendarChanged) fields.scheduleProjectionUpdatedAt = now;
  if (!projection) {
    await ctx.db.insert("feedProjections", {
      userId: userShow.userId,
      showId: userShow.showId,
      userShowId: userShow._id,
      ...fields,
      updatedAt: now,
    });
    return true;
  }

  const patch: Partial<Doc<"feedProjections">> = {};
  for (const [key, value] of Object.entries(fields)) {
    const typedKey = key as keyof Doc<"feedProjections">;
    if (!isSameValue(projection[typedKey], value)) {
      (patch as Record<string, unknown>)[key] = value;
    }
  }

  if (Object.keys(patch).length === 0) {
    return false;
  }

  patch.updatedAt = now;
  await ctx.db.patch(projection._id, patch);
  return true;
}

async function pruneMovedScheduleCacheEntries(
  cache: ScheduleCacheWriter,
  args: {
    mediaType: "tv" | "anime";
    normalizedTitle: string;
    totalEpisodes?: number;
    durableRouteProviderShowIds: Set<string>;
    factsByDate: Map<
      string,
      Array<{
        seasonNumber: number;
        episodeNumber: number;
        name?: string;
        airDate?: string;
      }>
    >;
  }
) {
  if (args.durableRouteProviderShowIds.size === 0) {
    return 0;
  }

  const dates = Array.from(args.factsByDate.keys()).sort();
  if (dates.length === 0) {
    return 0;
  }

  const desiredDatesByEpisodeNumber = new Map<string, Set<string>>();
  const desiredDatesByEpisodeName = new Map<string, Set<string>>();

  for (const [date, facts] of args.factsByDate) {
    for (const fact of facts) {
      const numberKey = `${fact.seasonNumber}:${fact.episodeNumber}`;
      const numberDates = desiredDatesByEpisodeNumber.get(numberKey) ?? new Set<string>();
      numberDates.add(date);
      desiredDatesByEpisodeNumber.set(numberKey, numberDates);

      const nameKey = normalizeTitle(fact.name ?? "");
      if (nameKey) {
        const nameDates = desiredDatesByEpisodeName.get(nameKey) ?? new Set<string>();
        nameDates.add(date);
        desiredDatesByEpisodeName.set(nameKey, nameDates);
      }
    }
  }

  const startDate = addDaysToDateKey(
    dates[0],
    -SCHEDULE_MOVE_PRUNE_WINDOW_DAYS
  );
  const endDate = addDaysToDateKey(
    dates[dates.length - 1],
    SCHEDULE_MOVE_PRUNE_WINDOW_DAYS
  );
  const mediaTypes =
    args.mediaType === "tv"
      ? (["tv", "anime"] as const)
      : (["anime", "tv"] as const);
  const rows = (
    await Promise.all(
      mediaTypes.map((mediaType) =>
        cache.readRange(mediaType, startDate, endDate, identity =>
          args.durableRouteProviderShowIds.has(identity.showId) ||
          (args.normalizedTitle.length > 0 && (identity.normalizedTitle === args.normalizedTitle ||
            isAnimeSeasonTitleVariant(identity.normalizedTitle, args.normalizedTitle))))
      )
    )
  ).flat();

  let rowsUpdated = 0;
  for (const row of rows) {
    const existingEntries = parseCompactScheduleEntries(row.episodes);
    const entries = existingEntries.filter((entry) => {
      const isDurableSameShow = args.durableRouteProviderShowIds.has(entry.showId);
      const isExactTitleMatch =
        entry.normalizedTitle === args.normalizedTitle &&
        args.normalizedTitle.length > 0;
      const isSeasonTitleVariantMatch =
        args.normalizedTitle.length > 0 &&
        isAnimeSeasonTitleVariant(entry.normalizedTitle, args.normalizedTitle);
      const isTrustedTitleMatch = isExactTitleMatch || isSeasonTitleVariantMatch;

      if (!isDurableSameShow && !isTrustedTitleMatch) {
        return true;
      }

      const episodeNumberKey = `${entry.episode.seasonNumber}:${entry.episode.episodeNumber}`;
      if (
        isTrustedTitleMatch &&
        typeof args.totalEpisodes === "number" &&
        entry.episode.episodeNumber > args.totalEpisodes
      ) {
        return false;
      }

      const desiredNumberDates = desiredDatesByEpisodeNumber.get(episodeNumberKey);
      if (isDurableSameShow && desiredNumberDates && !desiredNumberDates.has(row.date)) {
        return false;
      }
      if (isTrustedTitleMatch && desiredNumberDates && !desiredNumberDates.has(row.date)) {
        return false;
      }

      const episodeNameKey = normalizeTitle(entry.episode.name ?? "");
      const desiredNameDates = episodeNameKey
        ? desiredDatesByEpisodeName.get(episodeNameKey)
        : undefined;
      if (isDurableSameShow && desiredNameDates && !desiredNameDates.has(row.date)) {
        return false;
      }
      if (isTrustedTitleMatch && desiredNameDates && !desiredNameDates.has(row.date)) {
        return false;
      }

      return true;
    });

    if (entries.length === existingEntries.length) {
      continue;
    }

    cache.write(row, {
      episodes: serializeCompactScheduleEntries(entries),
      lastUpdated: Date.now(),
    });
    rowsUpdated += 1;
  }

  return rowsUpdated;
}

async function pruneStaleScheduleCacheProviderEntries(
  cache: ScheduleCacheWriter,
  delta: {
    mediaType: "tv" | "anime" | "movie";
    providerIds: {
      tvmazeId?: number;
      anilistId?: number;
      malId?: number;
      tmdbId?: number;
      imdbId?: string;
    };
  },
  prunes: Array<{
    sourceProvider: string;
    providerShowId: string;
    episodes: Array<{
      seasonNumber: number;
      episodeNumber: number;
      airDate?: string;
    }>;
  }>,
  generatedAt: number
) {
  const mediaType = delta.mediaType;
  if (mediaType === "movie" || prunes.length === 0) {
    return 0;
  }

  const staleEpisodeKeys = new Set<string>();
  const staleDatedEpisodeKeys = new Set<string>();
  const staleDates = new Set<string>();
  for (const prune of prunes) {
    for (const episode of prune.episodes) {
      if (
        Number.isFinite(episode.seasonNumber) &&
        Number.isFinite(episode.episodeNumber)
      ) {
        const key = `${episode.seasonNumber}:${episode.episodeNumber}`;
        const date = parseDateKey(episode.airDate);
        if (date) {
          staleDates.add(date);
          staleDatedEpisodeKeys.add(`${date}:${prune.providerShowId}:${key}`);
        } else {
          staleEpisodeKeys.add(key);
        }
      }
    }
  }
  if (staleEpisodeKeys.size === 0 && staleDatedEpisodeKeys.size === 0) {
    return 0;
  }

  const routeProviderShowIds = getScheduleCacheProviderPruneShowIds(delta);
  for (const prune of prunes) routeProviderShowIds.add(prune.providerShowId);
  if (routeProviderShowIds.size === 0) {
    return 0;
  }

  const generatedDate = new Date(generatedAt);
  if (!Number.isFinite(generatedDate.getTime())) {
    return 0;
  }
  const todayKey = generatedDate.toISOString().slice(0, 10);
  const startDate = addDaysToDateKey(todayKey, -STALE_PROVIDER_PRUNE_PAST_DAYS);
  const endDate = addDaysToDateKey(todayKey, STALE_PROVIDER_PRUNE_FUTURE_DAYS);
  // New prunes carry exact dates. Undated legacy deltas retain their bounded window.
  const rows: Awaited<ReturnType<ScheduleCacheWriter["readRange"]>> = [];
  if (staleEpisodeKeys.size > 0) {
    const limit = STALE_PROVIDER_PRUNE_PAST_DAYS + STALE_PROVIDER_PRUNE_FUTURE_DAYS + 2;
    const legacyRows = await cache.readRange(mediaType, startDate, endDate,
      identity => routeProviderShowIds.has(identity.showId));
    if (legacyRows.length >= limit) throw new Error("Too many schedule buckets for provider prune");
    rows.push(...legacyRows);
  } else {
    if (staleDates.size > 128) throw new Error("Too many dates for provider prune");
    for (const date of staleDates) {
      if (date < startDate || date > endDate) continue;
      const buckets = await cache.readDate(mediaType, date);
      if (buckets.length > 1) throw new Error("Duplicate schedule buckets for provider prune");
      rows.push(...buckets);
    }
  }

  let rowsUpdated = 0;
  for (const row of rows) {
    const existingEntries = parseCompactScheduleEntries(row.episodes);
    const entries = existingEntries.filter((entry) => {
      if (!routeProviderShowIds.has(entry.showId)) {
        return true;
      }
      const episodeKey = `${entry.episode.seasonNumber}:${entry.episode.episodeNumber}`;
      return !staleEpisodeKeys.has(episodeKey) &&
        !staleDatedEpisodeKeys.has(`${row.date}:${entry.showId}:${episodeKey}`);
    });

    if (entries.length === existingEntries.length) {
      continue;
    }

    cache.write(row, {
      episodes: serializeCompactScheduleEntries(entries),
      lastUpdated: Date.now(),
    });
    rowsUpdated += 1;
  }

  return rowsUpdated;
}

async function upsertScheduleCacheEntry(
  cache: ScheduleCacheWriter,
  delta: {
    title: string;
    mediaType: "tv" | "anime" | "movie";
    providerIds: {
      tvmazeId?: number;
      anilistId?: number;
      malId?: number;
      tmdbId?: number;
      imdbId?: string;
    };
    latestReleased?: {
      seasonNumber: number;
      episodeNumber: number;
      name?: string;
      airDate?: string;
    };
    totalEpisodes?: number;
    releasedBatch?: Infer<typeof episodeFactValidator>[];
    nextScheduled?: {
      seasonNumber: number;
      episodeNumber: number;
      name?: string;
      airDate?: string;
    };
    upcomingEpisodes?: Array<{
      seasonNumber: number;
      episodeNumber: number;
      name?: string;
      airDate?: string;
    }>;
  },
  partial?: Doc<"shows">["partialSeasonRelease"],
) {
  if (delta.mediaType === "movie") {
    return { updated: 0, skippedUnchanged: 0 };
  }
  const mediaType = delta.mediaType;
  const showId = getRouteProviderShowId(delta);
  const routeProviderShowIds = getRouteProviderShowIds(delta);
  const durableRouteProviderShowIds = getDurableRouteProviderShowIds(delta);
  const normalizedTitle = normalizeTitle(delta.title);

  const upcomingFacts =
    delta.upcomingEpisodes && delta.upcomingEpisodes.length > 0
      ? delta.upcomingEpisodes
      : delta.nextScheduled
        ? [delta.nextScheduled]
        : [];
  const facts = [delta.latestReleased, ...(delta.releasedBatch ?? []), ...upcomingFacts].filter(
    (fact): fact is {
      seasonNumber: number;
      episodeNumber: number;
      name?: string;
      airDate?: string;
    } => Boolean(fact)
  );
  let rowsUpdated = 0;
  let skippedUnchanged = 0;
  const factsByDate = new Map<
    string,
    Array<{
      seasonNumber: number;
      episodeNumber: number;
      name?: string;
      airDate?: string;
    }>
  >();

  for (const fact of facts) {
    const date = parseDateKey(fact.airDate);
    if (!date) {
      continue;
    }
    const existing = factsByDate.get(date) ?? [];
    const episodeKey = `${fact.seasonNumber}:${fact.episodeNumber}`;
    const alreadyQueued = existing.some(
      (queued) => `${queued.seasonNumber}:${queued.episodeNumber}` === episodeKey
    );
    if (!alreadyQueued) {
      existing.push(fact);
      factsByDate.set(date, existing);
    }
  }

  rowsUpdated += await pruneMovedScheduleCacheEntries(cache, {
    mediaType,
    normalizedTitle,
    totalEpisodes: delta.totalEpisodes,
    durableRouteProviderShowIds,
    factsByDate,
  });

  for (const [date, dateFacts] of factsByDate) {
    const rows = await cache.readDate(mediaType, date);
    const [row, ...duplicates] = rows;
    const existingEntries = row ? parseCompactScheduleEntries(row.episodes) : [];
    const desiredEntries = dateFacts.map((fact) => ({
      showId,
      normalizedTitle,
      episode: {
        seasonNumber: fact.seasonNumber,
        episodeNumber: fact.episodeNumber,
        ...(fact.name ? { name: fact.name } : {}),
        ...(fact.airDate ? { airDate: fact.airDate } : {}),
      },
    }));
    const desiredEpisodeNumbers = new Set(
      desiredEntries.map(
        (entry) => `${entry.episode.seasonNumber}:${entry.episode.episodeNumber}`
      )
    );
    const desiredEpisodeNames = new Set(
      desiredEntries
        .map((entry) => normalizeTitle(entry.episode.name ?? ""))
        .filter(Boolean)
    );
    const entries = existingEntries.filter((entry) => {
      const entryEpisodeNumber = `${entry.episode.seasonNumber}:${entry.episode.episodeNumber}`;
      // A subsequent report may restore a single withdrawn coordinate.
      // It must not replace its already published siblings. This only
      // keeps existing rows, after explicit provider prunes and moves.
      if (partial && entry.showId === showId && partial.season === entry.episode.seasonNumber &&
          episodeAirtimeMs(entry.episode.airDate) === partial.at &&
          partial.episodes.includes(entry.episode.episodeNumber) &&
          !desiredEpisodeNumbers.has(entryEpisodeNumber)) return true;
      const entryEpisodeName = normalizeTitle(entry.episode.name ?? "");
      const sameNumber =
        routeProviderShowIds.has(entry.showId) &&
        desiredEpisodeNumbers.has(entryEpisodeNumber);
      const sameTitleEpisodeNumber =
        entry.normalizedTitle === normalizedTitle &&
        desiredEpisodeNumbers.has(entryEpisodeNumber);
      const sameNamedEpisode =
        entry.normalizedTitle === normalizedTitle &&
        entryEpisodeName.length > 0 &&
        desiredEpisodeNames.has(entryEpisodeName);
      const staleSameShowSameDate =
        (routeProviderShowIds.has(entry.showId) ||
          entry.normalizedTitle === normalizedTitle) &&
        !desiredEpisodeNumbers.has(entryEpisodeNumber) &&
        (!entryEpisodeName || !desiredEpisodeNames.has(entryEpisodeName));

      return (
        !sameNumber &&
        !sameTitleEpisodeNumber &&
        !sameNamedEpisode &&
        !staleSameShowSameDate
      );
    });
    entries.push(...desiredEntries);
    const nextEpisodes = serializeCompactScheduleEntries(entries);

    const payload = {
      date,
      mediaType,
      episodes: nextEpisodes,
      lastUpdated: Date.now(),
    };

    if (row) {
      if (row.episodes === nextEpisodes) {
        skippedUnchanged += 1;
      } else {
        cache.write(row, payload);
        rowsUpdated += 1;
      }
      for (const duplicate of duplicates) {
        cache.delete(duplicate);
        rowsUpdated += 1;
      }
      continue;
    }

    cache.insert(payload);
    rowsUpdated += 1;
  }

  return { updated: rowsUpdated, skippedUnchanged };
}

function serializeCompactScheduleEntries(
  entries: Array<{
    showId: string;
    normalizedTitle: string;
    episode: {
      seasonNumber: number;
      episodeNumber: number;
      name?: string;
      airDate?: string;
    };
  }>
) {
  const stableEntries = [...entries].sort((a, b) =>
    [
      a.showId,
      a.normalizedTitle,
      a.episode.seasonNumber,
      a.episode.episodeNumber,
      a.episode.name ?? "",
      a.episode.airDate ?? "",
    ]
      .join(":")
      .localeCompare(
        [
          b.showId,
          b.normalizedTitle,
          b.episode.seasonNumber,
          b.episode.episodeNumber,
          b.episode.name ?? "",
          b.episode.airDate ?? "",
        ].join(":")
      )
  );
  return JSON.stringify(stableEntries);
}

function parseCompactScheduleEntries(raw: string) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is {
            showId: string;
            normalizedTitle: string;
            episode: {
              seasonNumber: number;
              episodeNumber: number;
              name?: string;
              airDate?: string;
            };
          } =>
            !!entry &&
            typeof entry.showId === "string" &&
            typeof entry.normalizedTitle === "string" &&
            typeof entry.episode?.seasonNumber === "number" &&
            typeof entry.episode?.episodeNumber === "number"
        )
      : [];
  } catch {
    return [];
  }
}

export const exportTrackedLibrary = query({
  args: {
    importToken: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    isDone: v.boolean(),
    continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
    page: v.array(v.object({
      projectionId: v.id("feedProjections"), userId: v.id("users"),
      showId: v.id("shows"), userShowId: v.id("userShows"),
      title: v.string(), mediaType: mediaTypeValidator,
      posterUrl: v.union(v.string(), v.null()), status: v.string(),
      showVersion: v.union(v.string(), v.null()), autoPausedAt: v.union(v.number(), v.null()),
      postponedEpisodes: v.optional(v.array(v.object({
        season: v.number(), episode: v.number(), date: v.number(), originalAt: v.number(),
      }))),
      partialSeasonRelease: v.optional(v.object({ season: v.number(), at: v.number(), episodes: v.array(v.number()) })),
      showStatus: v.union(v.string(), v.null()), projectionNeedsRepair: v.boolean(),
      watchedEpisodesCount: v.number(),
      watchedEpisodeAnchors: v.array(v.object({ season: v.number(), episode: v.number() })),
      totalEpisodes: v.union(v.number(), v.null()), remainingEpisodes: v.union(v.number(), v.null()),
      tmdbId: v.union(v.number(), v.null()), tvmazeId: v.union(v.number(), v.null()),
      anilistId: v.union(v.number(), v.null()), malId: v.union(v.number(), v.null()),
      imdbId: v.union(v.string(), v.null()), firstAired: v.union(v.string(), v.null()),
      lastWatchedAt: v.number(), newEpisodeSignalAt: v.union(v.number(), v.null()),
    })),
  }),
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    const page = await ctx.db.query("feedProjections").paginate({
      ...args.paginationOpts,
      numItems: Math.min(args.paginationOpts.numItems, IMPORT_BATCH_LIMIT),
    });
    const showIds = [...new Set(page.page.map(projection => projection.showId))];
    const showsById = new Map(await Promise.all(
      showIds.map(async showId => [showId, await ctx.db.get(showId)] as const)
    ));
    const watchedEpisodeAnchors = await Promise.all(
      page.page.map(async (projection) => {
        if (projection.mediaType !== "tv" && projection.mediaType !== "anime") {
          return [];
        }

        const userShow = await ctx.db.get(projection.userShowId);
        const ranges = userShow?.userId === projection.userId && userShow.showId === projection.showId
          ? readWatchedEpisodeRanges(userShow.watchedEpisodeRanges) : null;
        if (ranges !== null) {
          const anchors = watchedEpisodeAnchorsFromRanges(ranges, WATCHED_EPISODE_ANCHOR_LIMIT);
          if (!userShow?.earlyWatches?.length && !userShow?.splitEpisodeAliases?.length) return anchors;
          const held = [...watchedAliases(userShow), ...(userShow.earlyWatches ?? []).filter(s => s.at > Date.now())];
          return anchors.filter(a => !held.some(s => s.season === a.season && s.episode === a.episode));
        }

        const rows = await ctx.db
          .query("watchedEpisodes")
          .withIndex("by_user_show_season_episode", (q) =>
            q.eq("userId", projection.userId).eq("showId", projection.showId)
          )
          .order("desc")
          .take(WATCHED_EPISODE_ANCHOR_LIMIT);

        return rows.map((row) => ({
          season: row.season,
          episode: row.episode,
        }));
      })
    );
    return {
      ...page,
      page: page.page.map((projection, index) => {
        const show = showsById.get(projection.showId);
        const projectionNeedsRepair = Boolean(
          show &&
            (projection.title !== show.title ||
              projection.mediaType !== show.mediaType ||
              (projection.posterUrl ?? null) !== (show.posterUrl ?? null) ||
              (projection.backdropUrl ?? null) !== (show.backdropUrl ?? null) ||
              (projection.totalEpisodes ?? null) !== (show.totalEpisodes ?? null) ||
              (projection.tmdbId ?? null) !== (show.tmdbId ?? null) ||
              (projection.tvmazeId ?? null) !== (show.tvmazeId ?? null) ||
              (projection.anilistId ?? null) !== (show.anilistId ?? null) ||
              (projection.malId ?? null) !== (show.malId ?? null) ||
              (projection.imdbId ?? null) !== (show.imdbId ?? null) ||
              (projection.firstAired ?? null) !== (show.firstAired ?? null))
        );

        return {
          projectionId: projection._id,
          userId: projection.userId,
          showId: projection.showId,
          userShowId: projection.userShowId,
          title: show?.title ?? projection.title,
          mediaType: show?.mediaType ?? projection.mediaType,
          posterUrl: show
            ? show.posterUrl ?? null
            : projection.posterUrl ?? null,
          status: projection.status,
          showVersion: show ? showRefreshVersion(show) : null,
          ...(show?.postponedEpisodes?.length ? { postponedEpisodes: show.postponedEpisodes } : {}),
          ...(show?.partialSeasonRelease ? { partialSeasonRelease: show.partialSeasonRelease } : {}),
          autoPausedAt: projection.autoPausedAt ?? null,
          showStatus: show?.status ?? null,
          projectionNeedsRepair,
          watchedEpisodesCount: projection.watchedEpisodesCount,
          watchedEpisodeAnchors: watchedEpisodeAnchors[index],
          totalEpisodes: show
            ? show.totalEpisodes ?? null
            : projection.totalEpisodes ?? null,
          remainingEpisodes: projection.remainingEpisodes ?? null,
          tmdbId: show ? show.tmdbId ?? null : projection.tmdbId ?? null,
          tvmazeId: show ? show.tvmazeId ?? null : projection.tvmazeId ?? null,
          anilistId: show ? show.anilistId ?? null : projection.anilistId ?? null,
          malId: show ? show.malId ?? null : projection.malId ?? null,
          imdbId: show ? show.imdbId ?? null : projection.imdbId ?? null,
          firstAired: show
            ? show.firstAired ?? null
            : projection.firstAired ?? null,
          lastWatchedAt: projection.lastWatchedAt,
          newEpisodeSignalAt: projection.newEpisodeSignalAt ?? null,
        };
      }),
    };
  },
});

export const exportScheduleCacheWindow = query({
  args: {
    importToken: v.string(),
    startDate: v.string(),
    endDate: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    assertProjectionWindow(args.startDate, args.endDate, "schedule cache export");

    const page = await ctx.db
      .query("scheduleCache")
      .withIndex("by_date", (q) =>
        q.gte("date", args.startDate).lte("date", args.endDate)
      )
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(args.paginationOpts.numItems, IMPORT_BATCH_LIMIT),
      });

    return {
      ...page,
      page: page.page.map((row) => ({
        date: row.date,
        mediaType: row.mediaType,
        episodes: row.episodes,
        lastUpdated: row.lastUpdated,
      })),
    };
  },
});

async function getLatestFeedProjectionUpdatedAt(
  ctx: QueryCtx,
  userId: Id<"users">,
  mediaFilter?: "tv" | "anime"
) {
  if (mediaFilter) {
    const projection = await ctx.db
      .query("feedProjections")
      .withIndex("by_user_media_updatedAt", (q) =>
        q.eq("userId", userId).eq("mediaType", mediaFilter)
      )
      .order("desc")
      .first();
    return projection?.updatedAt ?? 0;
  }

  const [tvProjection, animeProjection] = await Promise.all([
    ctx.db
      .query("feedProjections")
      .withIndex("by_user_media_updatedAt", (q) =>
        q.eq("userId", userId).eq("mediaType", "tv")
      )
      .order("desc")
      .first(),
    ctx.db
      .query("feedProjections")
      .withIndex("by_user_media_updatedAt", (q) =>
        q.eq("userId", userId).eq("mediaType", "anime")
      )
      .order("desc")
      .first(),
  ]);

  return Math.max(tvProjection?.updatedAt ?? 0, animeProjection?.updatedAt ?? 0);
}

async function getLatestScheduleProjectionUpdatedAt(
  ctx: QueryCtx,
  userId: Id<"users">,
  mediaFilter?: "tv" | "anime"
) {
  if (mediaFilter) {
    const projection = await ctx.db
      .query("feedProjections")
      .withIndex("by_user_media_scheduleProjectionUpdatedAt", (q) =>
        q.eq("userId", userId).eq("mediaType", mediaFilter)
      )
      .order("desc")
      .first();
    return projection?.scheduleProjectionUpdatedAt ?? 0;
  }

  const [tvProjection, animeProjection] = await Promise.all([
    ctx.db
      .query("feedProjections")
      .withIndex("by_user_media_scheduleProjectionUpdatedAt", (q) =>
        q.eq("userId", userId).eq("mediaType", "tv")
      )
      .order("desc")
      .first(),
    ctx.db
      .query("feedProjections")
      .withIndex("by_user_media_scheduleProjectionUpdatedAt", (q) =>
        q.eq("userId", userId).eq("mediaType", "anime")
      )
      .order("desc")
      .first(),
  ]);

  return Math.max(
    tvProjection?.scheduleProjectionUpdatedAt ?? 0,
    animeProjection?.scheduleProjectionUpdatedAt ?? 0
  );
}

async function getProjectedScheduleEventRows(
  ctx: QueryCtx,
  args: {
    userId: Id<"users">;
    startDate: string;
    endDate: string;
    mediaFilter?: "tv" | "anime";
  }
) {
  if (args.mediaFilter) {
    return ctx.db
      .query("userScheduleEvents")
      .withIndex("by_user_media_date", (q) =>
        q
          .eq("userId", args.userId)
          .eq("mediaType", args.mediaFilter!)
          .gte("date", args.startDate)
          .lte("date", args.endDate)
      )
      .collect();
  }

  return ctx.db
    .query("userScheduleEvents")
    .withIndex("by_user_date", (q) =>
      q.eq("userId", args.userId).gte("date", args.startDate).lte("date", args.endDate)
    )
    .collect();
}

export const getScheduleProjectionDiagnostics = query({
  args: {
    importToken: v.string(),
    userId: v.id("users"),
    startDate: v.string(),
    endDate: v.string(),
    mediaFilter: scheduleMediaFilterValidator,
  },
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    assertProjectionWindow(args.startDate, args.endDate, "schedule diagnostics");

    const windows = await ctx.db
      .query("userScheduleProjectionWindows")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    const coveredWindow =
      windows
        .filter(
          (window) =>
            window.scheduleStartDate <= args.startDate &&
            window.scheduleEndDate >= args.endDate
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
    const [latestScheduleProjectionUpdatedAt, latestFeedProjectionUpdatedAt] =
      await Promise.all([
        getLatestScheduleProjectionUpdatedAt(ctx, args.userId, args.mediaFilter),
        getLatestFeedProjectionUpdatedAt(ctx, args.userId, args.mediaFilter),
      ]);
    const reason = !coveredWindow
      ? windows.length === 0
        ? "missing_window"
        : "outside_window"
      : latestScheduleProjectionUpdatedAt > coveredWindow.projectionUpdatedAt
        ? "stale_schedule_identity"
        : "active";
    const rows = await getProjectedScheduleEventRows(ctx, {
      userId: args.userId,
      startDate: args.startDate,
      endDate: args.endDate,
      mediaFilter: args.mediaFilter,
    });
    const projectionIds = Array.from(new Set(rows.map((row) => row.feedProjectionId)));
    const projections = await Promise.all(
      projectionIds.map((projectionId) => ctx.db.get(projectionId))
    );
    const currentProjectionIds = new Set(
      projections
        .filter(
          (projection): projection is Doc<"feedProjections"> =>
            !!projection && projection.userId === args.userId
        )
        .map((projection) => projection._id)
    );

    return {
      active: reason === "active",
      reason,
      queryPath: reason === "active" ? "projection" : "fallback",
      requestedStartDate: args.startDate,
      requestedEndDate: args.endDate,
      mediaFilter: args.mediaFilter ?? "all",
      latestScheduleProjectionUpdatedAt,
      latestFeedProjectionUpdatedAt,
      windowCount: windows.length,
      coveredWindow: coveredWindow
        ? {
            scheduleStartDate: coveredWindow.scheduleStartDate,
            scheduleEndDate: coveredWindow.scheduleEndDate,
            countWindowStartDate: coveredWindow.countWindowStartDate,
            countWindowEndDate: coveredWindow.countWindowEndDate,
            generatedAt: coveredWindow.generatedAt,
            projectionUpdatedAt: coveredWindow.projectionUpdatedAt,
            eventCount: coveredWindow.eventCount,
            countRowCount: coveredWindow.countRowCount,
            runId: coveredWindow.runId,
          }
        : null,
      projectedRowsInRange: rows.length,
      currentProjectedRowsInRange: rows.filter((row) =>
        currentProjectionIds.has(row.feedProjectionId)
      ).length,
    };
  },
});

export const replaceUserScheduleProjectionWindow = mutation({
  args: {
    importToken: v.string(),
    runId: v.string(),
    generatedAt: v.number(),
    userId: v.id("users"),
    scheduleStartDate: v.string(),
    scheduleEndDate: v.string(),
    countWindowStartDate: v.string(),
    countWindowEndDate: v.string(),
    events: v.array(scheduleProjectionEventValidator),
    counts: v.array(watchlistFutureCountProjectionValidator),
  },
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    assertProjectionWindow(args.scheduleStartDate, args.scheduleEndDate, "schedule");
    assertProjectionWindow(args.countWindowStartDate, args.countWindowEndDate, "count");

    if (args.events.length > SCHEDULE_PROJECTION_EVENT_LIMIT) {
      throw new Error(
        `Apply at most ${SCHEDULE_PROJECTION_EVENT_LIMIT} schedule projection events per user.`
      );
    }
    if (args.counts.length > SCHEDULE_PROJECTION_COUNT_LIMIT) {
      throw new Error(
        `Apply at most ${SCHEDULE_PROJECTION_COUNT_LIMIT} future count projection rows per user.`
      );
    }

    let projectionUpdatedAt = args.generatedAt;
    for (const event of args.events) {
      if (!parseStrictDateKey(event.date)) {
        throw new Error(`Invalid schedule projection event date: ${event.date}`);
      }
      if (event.date < args.scheduleStartDate || event.date > args.scheduleEndDate) {
        throw new Error(`Schedule projection event date is outside the generated window.`);
      }
      if (!event.routeId.trim()) {
        throw new Error("Schedule projection event routeId cannot be empty.");
      }
      if (!Number.isFinite(event.airtimeMs)) {
        throw new Error("Schedule projection event airtimeMs must be finite.");
      }
      if (!Number.isFinite(event.seasonNumber) || !Number.isFinite(event.episodeNumber)) {
        throw new Error("Schedule projection event episode numbers must be finite.");
      }
      projectionUpdatedAt = Math.max(projectionUpdatedAt, event.projectionUpdatedAt);
    }

    for (const count of args.counts) {
      if (!count.routeId.trim()) {
        throw new Error("Future count projection routeId cannot be empty.");
      }
      for (const value of [
        count.availableCount,
        count.futureCount,
        count.unavailableCount,
      ]) {
        if (!Number.isFinite(value) || value < 0) {
          throw new Error("Future count projection counts must be non-negative finite numbers.");
        }
      }
      projectionUpdatedAt = Math.max(projectionUpdatedAt, count.projectionUpdatedAt);
    }

    const existingEvents = await ctx.db
      .query("userScheduleEvents")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    for (const row of existingEvents) {
      await ctx.db.delete(row._id);
    }

    const existingCounts = await ctx.db
      .query("watchlistFutureCountProjections")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    for (const row of existingCounts) {
      await ctx.db.delete(row._id);
    }

    const existingWindows = await ctx.db
      .query("userScheduleProjectionWindows")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    for (const row of existingWindows) {
      await ctx.db.delete(row._id);
    }

    for (const event of args.events) {
      await ctx.db.insert("userScheduleEvents", {
        userId: args.userId,
        ...event,
      });
    }

    for (const count of args.counts) {
      await ctx.db.insert("watchlistFutureCountProjections", {
        userId: args.userId,
        windowStartDate: args.countWindowStartDate,
        windowEndDate: args.countWindowEndDate,
        ...count,
      });
    }

    await ctx.db.insert("userScheduleProjectionWindows", {
      userId: args.userId,
      scheduleStartDate: args.scheduleStartDate,
      scheduleEndDate: args.scheduleEndDate,
      countWindowStartDate: args.countWindowStartDate,
      countWindowEndDate: args.countWindowEndDate,
      runId: args.runId,
      generatedAt: args.generatedAt,
      projectionUpdatedAt,
      eventCount: args.events.length,
      countRowCount: args.counts.length,
      updatedAt: Date.now(),
    });
    await refreshWatchlistPush(ctx, args.userId);

    return {
      runId: args.runId,
      userId: args.userId,
      deletedEvents: existingEvents.length,
      deletedCounts: existingCounts.length,
      deletedWindows: existingWindows.length,
      insertedEvents: args.events.length,
      insertedCounts: args.counts.length,
      scheduleStartDate: args.scheduleStartDate,
      scheduleEndDate: args.scheduleEndDate,
      countWindowStartDate: args.countWindowStartDate,
      countWindowEndDate: args.countWindowEndDate,
    };
  },
});

// Intraday path: no catalogue hydration, watched-history scans, broad cache
// pruning, full projection replacement, or scheduled fan-out. The VPS resumes
// this bounded page using the cursor stored on the show, including after a crash.
export const applyConfirmedReleasePage = mutation({
  args: {
    importToken: v.string(), tmdbId: v.number(), tvmazeId: v.number(),
    correction: v.object(confirmedReleaseFields),
  },
  returns: v.object({ done: v.boolean(), users: v.number(), writes: v.number(), replay: v.boolean() }),
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    const now = Date.now();
    const correction = args.correction;
    if (!isConfirmedReleaseValid(correction, now)) throw new Error("Invalid release evidence");
    const show = await ctx.db.query("shows")
      .withIndex("by_tmdbId", q => q.eq("tmdbId", args.tmdbId)).unique();
    if (!show || show.mediaType !== "tv" || show.tvmazeId !== args.tvmazeId ||
        !show.totalEpisodes || correction.releasedEpisodes > show.totalEpisodes) {
      throw new Error("Correction requires an existing exact TV provider pair and catalogue bound");
    }
    const previous = show.confirmedRelease;
    const replay = previous?.seasonNumber === correction.seasonNumber &&
      previous?.episodeNumber === correction.episodeNumber &&
      previous?.airTimestamp === correction.airTimestamp &&
      previous?.tmdbAirDate === correction.tmdbAirDate &&
      previous?.releasedEpisodes === correction.releasedEpisodes;
    if (replay && show.releaseCorrectionDone) return { done: true, users: 0, writes: 0, replay: true };
    if (!replay && previous && show.releaseCorrectionDone === false) throw new Error("Prior correction still pending");
    if (!replay && (now - correction.verifiedAt > 15 * 60_000 ||
        now - correction.airTimestamp > 24 * 60 * 60_000 ||
        correction.releasedEpisodes < (show.releasedEpisodes ?? 0) ||
        correction.releasedEpisodes - (show.releasedEpisodes ?? 0) > 1 ||
        (previous && correction.airTimestamp <= previous.airTimestamp))) {
      throw new Error("Stale evidence or non-incremental release correction");
    }
    let writes = 0;
    const oldDate = correction.tmdbAirDate;
    const newDate = new Date(correction.airTimestamp).toISOString().slice(0, 10);
    const routeId = `tmdb:tv:${args.tmdbId}`;
    const cacheIds = new Set([`tmdb:${args.tmdbId}`, routeId, `tvmaze:${args.tvmazeId}`]);
    if (!replay) {
      // Exactly two indexed daily buckets. Preserve every unrelated entry and
      // refuse duplicate/oversized buckets instead of broadening this hot path.
      for (const date of new Set([oldDate, newDate])) {
        const buckets = await ctx.db.query("scheduleCache")
          .withIndex("by_date_type", q => q.eq("date", date).eq("mediaType", "tv")).take(2);
        if (buckets.length > 1) throw new Error("Duplicate schedule buckets require nightly maintenance");
        const bucket = buckets[0];
        if (bucket && bucket.episodes.length > 128_000) throw new Error("Schedule bucket exceeds intraday budget");
        const entries = bucket ? JSON.parse(bucket.episodes) : [];
        if (!Array.isArray(entries)) throw new Error("Malformed schedule bucket");
        const kept = entries.filter(entry => !(cacheIds.has(entry?.showId) &&
          entry?.episode?.seasonNumber === correction.seasonNumber &&
          entry?.episode?.episodeNumber === correction.episodeNumber));
        if (date === newDate) kept.push({
          showId: routeId, normalizedTitle: normalizeTitle(show.title),
          episode: { seasonNumber: correction.seasonNumber, episodeNumber: correction.episodeNumber,
            name: correction.name, airDate: new Date(correction.airTimestamp).toISOString() },
        });
        const episodes = JSON.stringify(kept);
        if (bucket && episodes !== bucket.episodes) {
          await writeScheduleCacheBucket(ctx, bucket._id, { date, mediaType: "tv", episodes, lastUpdated: now }); writes++;
        } else if (!bucket && kept.length) {
          await writeScheduleCacheBucket(ctx, null, { date, mediaType: "tv", episodes, lastUpdated: now }); writes++;
        }
      }
    }
    const releasedEpisodes = Math.max(show.releasedEpisodes ?? 0, correction.releasedEpisodes);
    const patchedShow = { ...show, releasedEpisodes };
    const page = await ctx.db.query("userShows")
      .withIndex("by_showId", q => q.eq("showId", show._id))
      .paginate({ cursor: replay ? show.releaseCorrectionCursor ?? null : null, numItems: 25 });
    for (const row of page.page) {
      if (!Number.isSafeInteger(row.watchedEpisodesCount) || (row.watchedEpisodesCount ?? -1) < 0) {
        throw new Error("Missing tracking aggregate requires nightly maintenance");
      }
      const patch: Partial<Doc<"userShows">> = {};
      if (releasedWatchCount(row, now, releasedEpisodes) < releasedEpisodes) {
        patch.newEpisodeSignalAt = Math.max(row.newEpisodeSignalAt ?? 0, correction.airTimestamp);
        if (row.status === "completed" || hasReleaseSinceAutoPause(row, correction.airTimestamp, now)) {
          patch.status = (row.watchedEpisodesCount ?? 0) > 0 ? "watching" : "plan_to_watch";
          patch.completedAt = undefined; patch.autoPausedAt = undefined; patch.statusChangedAt = now;
        }
      }
      const changed = Object.keys(patch).some(key => !isSameValue(row[key as keyof typeof row], patch[key as keyof typeof patch]));
      if (changed) { await ctx.db.patch(row._id, patch); writes++; }
      if (await patchProjectionForUserShow(ctx, { ...row, ...patch }, patchedShow)) writes++;
      const matchingEvents: Doc<"userScheduleEvents">[] = [];
      for (const date of new Set([oldDate, newDate])) {
        const events = await ctx.db.query("userScheduleEvents")
          .withIndex("by_user_route_date", q => q.eq("userId", row.userId).eq("routeId", routeId).eq("date", date))
          .take(17);
        if (events.length > 16) throw new Error("Episode projection bucket exceeds intraday budget");
        matchingEvents.push(...events.filter(event => event.seasonNumber === correction.seasonNumber &&
          event.episodeNumber === correction.episodeNumber));
      }
      if (matchingEvents.length > 1) throw new Error("Duplicate episode projections require nightly maintenance");
      for (const event of matchingEvents) {
          if (event.airtimeMs === correction.airTimestamp && event.date === newDate) continue;
          await ctx.db.patch(event._id, { date: newDate, airDate: new Date(correction.airTimestamp).toISOString(),
            airtimeMs: correction.airTimestamp, sameTrackedShowDayKey: `${routeId}:${newDate}`,
            sourceProvider: "tvmaze", reconciledAt: correction.verifiedAt, updatedAt: now }); writes++;
      }
      if (changed || matchingEvents.length > 0) await refreshWatchlistPush(ctx, row.userId);
    }
    await ctx.db.patch(show._id, { releasedEpisodes, confirmedRelease: replay ? previous : correction,
      releaseCorrectionCursor: page.isDone ? null : page.continueCursor,
      releaseCorrectionDone: page.isDone,
      ...(!replay ? { lastUpdated: now } : {}),
    });
    return { done: page.isDone, users: page.page.length, writes: writes + 1, replay };
  },
});

export const applyReleaseDeltas = mutation({
  args: {
    importToken: v.string(),
    runId: v.string(),
    generatedAt: v.number(),
    deltas: v.array(releaseDeltaValidator),
  },
  returns: v.object({
    runId: v.string(), generatedAt: v.number(), scanned: v.number(),
    supersededShowIds: v.array(v.id("shows")),
    matchedShows: v.number(), missingShows: v.number(), patchedShows: v.number(),
    patchedUserShows: v.number(), patchedFeedProjections: v.number(),
    resumedCompletedShows: v.number(), resumedAutoPausedShows: v.number(),
    completedCaughtUpTerminalShows: v.number(), clearedStaleEpisodeSignals: v.number(),
    repairedStaleProjections: v.number(), repairedTrackingAggregates: v.number(),
    scheduleCacheRowsUpdated: v.number(), scheduleCacheRowsSkipped: v.number(),
    skippedTitleFallback: v.number(), skippedUnchangedShows: v.number(),
    skippedUnchangedUserShows: v.number(), skippedUnchangedFeedProjections: v.number(),
    scheduleCacheBucketsRead: v.number(), scheduleCacheBytesRead: v.number(),
    scheduleCacheBucketsWritten: v.number(), scheduleCacheBytesWritten: v.number(),
    scheduleCacheIndexRowsRead: v.number(), scheduleCacheIndexBytesRead: v.number(),
  }),
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    return applyDeltas(ctx, args);
  },
});

function shouldResumeForListing(viewer: Doc<"userShows">, show: Doc<"shows">, now: number) {
  if (!viewer.watchedEpisodesCount) return false;
  const autoPaused = viewer.status === "paused" && typeof viewer.autoPausedAt === "number";
  const completedShared = viewer.status === "completed" && viewer.watchingWithOthers === true;
  if (!autoPaused && !completedShared) return false;
  const window = currentWindow(show);
  if (!window?.ready || window.phase !== "waiting" || window.targets.length) return false;
  const postponed = postponedRows(show, window, now);
  return window.group.episodes.some((e, i) => !postponed[i] &&
    (autoPaused ? hasReleaseSinceAutoPause(viewer, e.availableAt, now) : e.availableAt <= now) &&
    !receiptFor(viewer.listingReceipts, window.group, e));
}

// Calendar rows of a withdrawn listing, for shows with more viewers than one
// import transaction can visit. A listing that came back keeps its rows, and
// one that lost only a part keeps the rest.
export const removeWithdrawnEvents = internalMutation({
  args: { showId: v.id("shows"), keys: v.array(v.string()), cursor: v.optional(v.string()) },
  handler: async (ctx, { showId, keys, cursor }): Promise<void> => {
    const show = await ctx.db.get(showId);
    const window = show && currentWindow(show);
    if (!window) return;
    const moved = window.phase === "withdrawn" ? undefined : postponedKeys(show, window, Date.now());
    const removed = moved ? keys.filter(key => moved.includes(key)) : keys;
    if (!removed.length) return;
    const page = await withdrawnEvents(ctx, showId, window).paginate({ numItems: 1000, cursor: cursor ?? null });
    await deleteWithdrawnEvents(ctx, removed, page.page);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.scheduleConfidence.removeWithdrawnEvents,
        { showId, keys, cursor: page.continueCursor });
    }
  },
});

function withdrawnEvents(ctx: MutationCtx, showId: Id<"shows">, { group }: ListingState) {
  const from = new Date(Date.parse(group.episodes[0].day) - 86400000).toISOString().slice(0, 10);
  return ctx.db.query("userScheduleEvents").withIndex("by_show_date", q => q.eq("showId", showId).gte("date", from));
}

async function deleteWithdrawnEvents(ctx: MutationCtx, keys: string[], events: Doc<"userScheduleEvents">[]) {
  for (const event of events) {
    if (event.mediaType === "tv" && keys.includes(event.seasonNumber + ":" + event.episodeNumber)) {
      await ctx.db.delete(event._id);
    }
  }
}

// A watch that was confirmed early follows its listing to the new day, or back
// to the first one. The recount reads that day from the current listing.
export const retimeListingWatches = internalMutation({
  args: { showId: v.id("shows"), cursor: v.optional(v.string()) },
  handler: async (ctx, { showId, cursor }): Promise<void> => {
    const show = await ctx.db.get(showId);
    const window = show && currentWindow(show);
    if (!window) return;
    const page = await ctx.db.query("userShows").withIndex("by_showId", q => q.eq("showId", showId))
      .paginate({ numItems: 50, cursor: cursor ?? null });
    for (const user of page.page) {
      if (!user.earlyWatches?.length && !mayHaveEarlyWatch(user, window.group)) continue;
      const patch: Partial<Doc<"userShows">> = {};
      if (!addTrackingAggregatePatch(patch, user, await computeTrackingAggregatesForUserShow(ctx, user, show))) continue;
      await ctx.db.patch(user._id, patch);
      await patchProjectionForUserShow(ctx, { ...user, ...patch }, show);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.scheduleConfidence.retimeListingWatches,
      { showId, cursor: page.continueCursor });
  },
});

// TMDB can replace an episode after watches were moved onto it. The saved watch
// comes back, so each viewer can say whether it is the same story.
export const reopenReplacedReceipts = internalMutation({
  args: { showId: v.id("shows"), cursor: v.optional(v.string()) },
  handler: async (ctx, { showId, cursor }): Promise<void> => {
    const show = await ctx.db.get(showId);
    const window = show && currentWindow(show);
    if (window?.phase !== "review" || !window.priorTargets?.length) return;
    const page = await ctx.db.query("userShows").withIndex("by_showId", q => q.eq("showId", showId))
      .paginate({ numItems: 50, cursor: cursor ?? null });
    for (const viewer of page.page) {
      if (mayHaveEarlyWatch(viewer, window.group)) await reopenReceipts(ctx, viewer, window);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.scheduleConfidence.reopenReplacedReceipts,
      { showId, cursor: page.continueCursor });
  },
});

// Only the compact listing annotation changes at this clock. A timer from
// a previous provider response cannot publish a moved or cancelled batch.
export const publishListingPage = internalMutation({
  args: {
    showId: v.id("shows"), anchorId: v.number(), at: v.number(),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<void> => {
    const show = await ctx.db.get(args.showId);
    if (!show || Date.now() < args.at) return;
    const window = currentWindow(show);
    if (!window || window.group.anchor.id !== args.anchorId || window.phase === "withdrawn") return;
    if ((window.phase === "waiting" || (window.phase === "matched" && !args.cursor)) &&
        !window.group.episodes.some(e => e.availableAt === args.at)) return;
    if (window.phase === "waiting" && !window.targets.length && !window.ready) return;
    const now = Date.now();
    const showPatch = openListing(show, now);
    if (Object.keys(showPatch).length) await ctx.db.patch(show._id, showPatch);
    const activeShow = { ...show, ...showPatch };
    const activeWindow = currentWindow(activeShow)!;
    if (activeWindow.phase === "withdrawn") {
      await refreshWithdrawnListing(ctx, show._id, listedKeys(window));
      return;
    }
    const released = activeShow.releasedEpisodes ?? 0;
    const hasNewRows = activeWindow.targets.length > 0 && released > activeWindow.group.previous;
    const postponed = show.postponedEpisodes?.some(p => p.date > now);
    if (activeWindow.phase === "waiting" && activeWindow.targets.length && !(postponed && hasNewRows) &&
        !activeWindow.group.episodes.some(e => e.availableAt > now)) {
      // TMDB can date the row a day later than the announcement. Finish then.
      const day = Math.max(...activeWindow.targets.map(t => Date.parse(t.day)));
      if (day > now) await ctx.scheduler.runAt(day, internal.scheduleConfidence.publishListingPage,
        { showId: args.showId, anchorId: args.anchorId, at: args.at });
      return;
    }
    const page = await ctx.db.query("userShows").withIndex("by_showId", q => q.eq("showId", args.showId))
      .paginate({ numItems: 50, cursor: args.cursor ?? null });
    for (const user of page.page) {
      const patch: Partial<Doc<"userShows">> = {};
      // A confirmed early mark on the new row was outside the known list until now.
      if (hasNewRows && hasWatched(user, activeWindow.targets)) {
        addTrackingAggregatePatch(patch, user, await computeTrackingAggregatesForUserShow(ctx, user, activeShow));
      }
      const viewer = { ...user, ...patch };
      const watched = releasedWatchCount(viewer, now, released);
      let opened = false;
      if (hasNewRows && watched + unsettledCredit(activeShow, viewer, now) < released &&
          !listingCoversRelease(activeShow, viewer, released, now)) {
        if (user.status === "completed" || hasReleaseSinceAutoPause(viewer, args.at, now)) {
          patch.status = watched > 0 ? "watching" : "plan_to_watch";
          patch.completedAt = undefined;
          patch.autoPausedAt = undefined;
          patch.droppedAt = undefined;
          patch.statusChangedAt = now;
          patch.newEpisodeSignalAt = Math.max(user.newEpisodeSignalAt ?? 0, args.at);
          opened = patch.status === "watching";
        } else if (user.status === "watching") {
          const nextSignalAt = Math.max(user.newEpisodeSignalAt ?? 0, args.at);
          if (nextSignalAt !== user.newEpisodeSignalAt) patch.newEpisodeSignalAt = nextSignalAt;
          opened = true;
        }
      } else if (shouldResumeForListing(user, activeShow, now)) {
        patch.status = "watching";
        patch.completedAt = undefined;
        patch.autoPausedAt = undefined;
        patch.statusChangedAt = now;
        opened = true;
      }
      if (Object.keys(patch).length > 0) await ctx.db.patch(user._id, patch);
      if (activeWindow.phase === "matched" && user.listingReceipts?.some(r => settlesReceipt(activeWindow, r))) {
        await ctx.scheduler.runAfter(0, internal.scheduleConfidence.settleViewerListing, { userShowId: user._id });
      } else {
        await patchProjectionForUserShow(ctx, { ...user, ...patch }, activeShow);
      }
      // The last push check ran while the episode was still held, and planned
      // its next one for tomorrow.
      if (opened) await refreshWatchlistPush(ctx, user.userId);
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.scheduleConfidence.publishListingPage,
        { ...args, cursor: page.continueCursor });
    }
  },
});

export const settleViewerListing = internalMutation({
  args: { userShowId: v.id("userShows") },
  handler: async (ctx, { userShowId }): Promise<void> => {
    const user = await ctx.db.get(userShowId);
    if (!user?.listingReceipts?.length) return;
    const show = await ctx.db.get(user.showId);
    if (show) await settleListingReceipts(ctx, show, user);
  },
});

// Reuse the nightly viewer transitions, reading current progress at airtime.
// Never replay a stale schedule, viewer snapshot, repair or provider prune.
export const publishTimedEpisode = internalMutation({
  args: { showId: v.id("shows"), version: v.string(), episode: episodeFactValidator },
  handler: async (ctx, { showId, version, episode }): Promise<void> => {
    const show = await ctx.db.get(showId);
    const now = Date.now();
    if (!show || !show.timedReleaseAt || show.timedReleaseAt !== episode.airTimestamp ||
        show.timedReleaseAt > now || !isTimedReleaseVersionCompatible(show, version) ||
        show.releasedEpisodes == null || show.totalEpisodes == null ||
        show.releasedEpisodes >= show.totalEpisodes) return;
    const size = show.timedReleaseCount ?? 1;
    if (show.tmdbId === DEXTER_FINALE.tmdbId && episode.seasonNumber === 2 && episode.episodeNumber === 10 &&
        episode.airTimestamp === (show.streamingRelease?.at ?? DEXTER_FINALE.at) &&
        !await hasStreamingFinale(ctx, show)) return;
    const releasedEpisodes = show.releasedEpisodes + size;
    let partial: Doc<"shows">["partialSeasonRelease"];
    if (show.timedReleaseCount !== undefined) {
      if (!Number.isSafeInteger(size) || size <= 0 || releasedEpisodes > show.totalEpisodes) return;
      if (releasedEpisodes === show.totalEpisodes) {
        if (episode.episodeNumber !== size) return;
      } else {
        // A moved sibling left a smaller verified batch. Never publish
        // from the count alone, even if the earlier callback runs again.
        const survivors = await timedSlots(ctx, show);
        const last = survivors[survivors.length - 1];
        if (!last || survivors.length !== size || last.season !== episode.seasonNumber ||
            last.episode !== episode.episodeNumber || last.at !== episode.airTimestamp) return;
        partial = { season: last.season, at: last.at, episodes: survivors.map(s => s.episode) };
      }
    }
    // The second CBS slot can move without changing the first timer's
    // version. Read the current listing both when arming and when firing it.
    let following: Infer<typeof episodeFactValidator> | undefined;
    if (show.tmdbId === 226174 && show.tvmazeId === 66872 && show.imdbId === "tt26591147" &&
        size === 1 && episode.seasonNumber === 3 && show.totalEpisodes >= 37 &&
        (episode.episodeNumber === 1 || episode.episodeNumber === 2) &&
        releasedEpisodes === 35 + episode.episodeNumber &&
        episode.airTimestamp === Date.parse("2027-01-22T01:00:00Z") + episode.episodeNumber * 3600000) {
      const rows = await ctx.db.query("scheduleCache").withIndex("by_date_type", q =>
        q.eq("date", "2027-01-22").eq("mediaType", "tv")).take(2);
      const entries = rows.length === 1 ? parseCompactScheduleEntries(rows[0].episodes) : [];
      const seconds = entries.filter(e => e.showId === "tvmaze:66872" &&
        e.episode.seasonNumber === 3 && e.episode.episodeNumber === 2);
      const second = seconds[0]?.episode;
      const time = Date.parse("2027-01-22T03:00:00Z");
      const verified = seconds.length === 1 && Date.parse(second?.airDate ?? "") === time &&
        normalizeTitle(second?.name ?? "") === "workinggirls";
      if (episode.episodeNumber === 2 && !verified) return;
      if (episode.episodeNumber === 1 && verified) following = { ...second, airTimestamp: time };
    }
    await applyDeltas(ctx, {
      runId: "airtime", generatedAt: now, deltas: [{
        showId, expectedShowVersion: showRefreshVersion(show), canonicalKey: "tmdb:tv:" + show.tmdbId,
        mediaType: "tv", title: show.title, matchConfidence: "direct_id",
        providerIds: { tmdbId: show.tmdbId, tvmazeId: show.tvmazeId },
        releasedEpisodes, totalEpisodes: show.totalEpisodes,
        ...(following && { timedReleaseAt: following.airTimestamp, nextScheduled: following }),
        latestReleased: episode, releaseState: "available_now", reconciledAt: now,
      }],
    }, true, partial);
  },
});

function reviewedProgress(viewer: Doc<"userShows">) {
  const ranges = readWatchedEpisodeRanges(viewer.watchedEpisodeRanges);
  if (!ranges) return null;
  const previous = viewer.splitEpisodeAliases ?? [];
  const added = duplicateProgressKeys(ranges).filter(a =>
    !previous.some(b => a.season === b.season && a.episode === b.episode));
  const classified = added.length ? [...previous, ...added] : previous;
  return hasAmbiguousSecondParts(ranges, classified) ? null : classified;
}

async function applyDeltas(ctx: MutationCtx, args: {
  runId: string; generatedAt: number; deltas: Infer<typeof releaseDeltaValidator>[];
}, atAirtime = false, partial?: Doc<"shows">["partialSeasonRelease"]) {
    if (args.deltas.length > APPLY_DELTA_LIMIT) {
      throw new Error(`Apply at most ${APPLY_DELTA_LIMIT} release deltas per call.`);
    }

    const cache = new ScheduleCacheWriter(ctx, args.deltas.length > 1 ? 6 * 1024 * 1024 : Infinity);

    const result = {
      runId: args.runId,
      generatedAt: args.generatedAt,
      scanned: args.deltas.length,
      supersededShowIds: [] as Id<"shows">[],
      matchedShows: 0,
      missingShows: 0,
      patchedShows: 0,
      patchedUserShows: 0,
      patchedFeedProjections: 0,
      resumedCompletedShows: 0,
      resumedAutoPausedShows: 0,
      completedCaughtUpTerminalShows: 0,
      clearedStaleEpisodeSignals: 0,
      repairedStaleProjections: 0,
      repairedTrackingAggregates: 0,
      scheduleCacheRowsUpdated: 0,
      scheduleCacheRowsSkipped: 0,
      skippedTitleFallback: 0,
      skippedUnchangedShows: 0,
      skippedUnchangedUserShows: 0,
      skippedUnchangedFeedProjections: 0,
    };

    for (const delta of args.deltas) {
      if (delta.matchConfidence === "title_fallback") {
        result.skippedTitleFallback += 1;
        continue;
      }

      // The import precedes all provider requests. A late response can have
      // a newer reconciliation timestamp than a detail edit made mid-fetch.
      // Reject the entire stale delta before cache, catalogue or viewer writes.
      const show = delta.scheduleCachePruneOnly ? null : await findShowByProviderIds(ctx, delta);
      if (show && (delta.expectedShowVersion !== undefined
        ? showRefreshVersion(show) !== delta.expectedShowVersion
        : show.lastUpdated > delta.reconciledAt)) {
        result.supersededShowIds.push(show._id);
        continue;
      }

      const splitHistory = !!(show && delta.verifiedSplitHistory && delta.matchConfidence === "direct_id" &&
        delta.expectedShowVersion && show.mediaType === "tv" && delta.showId === show._id &&
        isReviewedSeries(show.tmdbId, show.tvmazeId, show.imdbId) &&
        isReviewedSeries(delta.providerIds.tmdbId, delta.providerIds.tvmazeId, delta.providerIds.imdbId) &&
        Number.isSafeInteger(delta.releasedEpisodes) && (delta.releasedEpisodes ?? 0) >= 466 &&
        Number.isSafeInteger(delta.totalEpisodes) && delta.totalEpisodes! >= delta.releasedEpisodes!);
      // Even an old worker or a delayed fallback must switch the denominator
      // and the viewer's progress together, or leave both untouched.
      if (show && !splitHistory && (delta.verifiedSplitHistory ||
          (needsSplitReview(show) && ((delta.releasedEpisodes ?? 472) < 472 || (delta.totalEpisodes ?? 472) < 472)))) {
        result.supersededShowIds.push(show._id);
        continue;
      }
      // Re-read the current viewers, including anyone who watched between
      // export and apply. Never lower a count on the assumption that every
      // extra watch is a split, or change only the first page of viewers.
      const reviewedViewers = show && splitHistory && needsSplitReview(show) ? await ctx.db
        .query("userShows").withIndex("by_showId", q => q.eq("showId", show._id)).take(1001) : null;
      if (show && reviewedViewers && (reviewedViewers.length > 1000 || reviewedViewers.some(viewer => {
        const aliases = reviewedProgress(viewer);
        if (!aliases && viewer.watchedEpisodesCount !== 0) return true;
        return releasedWatchCount({ ...viewer, splitEpisodeAliases: aliases ?? undefined }, Date.now(), delta.releasedEpisodes) > delta.releasedEpisodes!;
      }))) {
        result.supersededShowIds.push(show._id);
        continue;
      }

      // Reject inconsistent evidence before touching the cache. As with a
      // stale detail response, skip just this show and preserve its schedule.
      if (delta.timedReleaseAt !== undefined || delta.timedReleaseCount !== undefined) {
        const at = delta.timedReleaseAt;
        const episode = delta.nextScheduled;
        const count = delta.releasedEpisodes;
        const size = delta.timedReleaseCount;
        if (!show || at === undefined || episode?.airTimestamp !== at || !episode.airDate || Date.parse(episode.airDate) !== at ||
            delta.matchConfidence !== "direct_id" || !delta.expectedShowVersion ||
            show.mediaType !== "tv" || !show.tmdbId || show.tmdbId !== delta.providerIds.tmdbId ||
            !show.tvmazeId || show.tvmazeId !== delta.providerIds.tvmazeId ||
            count == null || !Number.isSafeInteger(count) || count < 1 || delta.totalEpisodes == null ||
            count >= delta.totalEpisodes || (!reviewedViewers && (show.releasedEpisodes ?? 0) > count + 1) ||
            (size !== undefined && (!Number.isSafeInteger(size) || size < 2 ||
              show.releasedEpisodes !== count || count + size !== delta.totalEpisodes ||
              delta.latestReleased !== undefined || episode.episodeNumber !== 1 ||
              !Number.isSafeInteger(episode.seasonNumber) || episode.seasonNumber < 1 ||
              delta.upcomingEpisodes?.length !== size ||
              delta.upcomingEpisodes.some((e, i) => e.seasonNumber !== episode.seasonNumber ||
                e.episodeNumber !== i + 1 || e.airTimestamp !== at || !e.airDate || Date.parse(e.airDate) !== at))) ||
            confirmedReleaseFloor(count, delta.totalEpisodes, show.confirmedRelease) !== count ||
            at > Date.now() + 86400000 || at < Date.now() - 86400000) {
          if (show) result.supersededShowIds.push(show._id);
          else result.missingShows++;
          continue;
        }
      }

      const previousCalendarWrites = result.scheduleCacheRowsUpdated;
      let scheduleCacheAlreadyMaintained = atAirtime;
      const previousBatch = show?.partialSeasonRelease;
      const showPatch: Partial<Doc<"shows">> = {};
      if (partial) showPatch.partialSeasonRelease = partial;
      let releasedEpisodes = clampOptionalCount(delta.releasedEpisodes);
      let totalEpisodes = clampOptionalCount(delta.totalEpisodes);
      // A newly verified clock replaces a provisional postponement for
      // that coordinate. Do not release unrelated holds in the same show.
      const directUpdate = show && delta.matchConfidence === "direct_id" && delta.expectedShowVersion &&
        delta.showId === show._id && show.tmdbId && show.tvmazeId &&
        delta.providerIds.tmdbId === show.tmdbId && delta.providerIds.tvmazeId === show.tvmazeId &&
        (!show.imdbId || !delta.providerIds.imdbId || show.imdbId === delta.providerIds.imdbId);
      // A retraction can arrive before the replacement day or on the day
      // itself. The latter can still be tomorrow on the viewer's device.
      const finale = directUpdate && show?.tmdbId === DEXTER_FINALE.tmdbId &&
        show.imdbId === DEXTER_FINALE.imdbId && show.tvmazeId === DEXTER_FINALE.tvmazeId &&
        (releasedEpisodes === 19 || releasedEpisodes === 20) && totalEpisodes === 20
        ? [delta.nextScheduled, delta.latestReleased].find(e => e?.seasonNumber === 2 && e.episodeNumber === 10)
        : undefined;
      const finaleDay = finale?.airDate && /^\d{4}-\d{2}-\d{2}$/.test(finale.airDate) &&
        finale.airDate >= DEXTER_FINALE.broadcastDay &&
        Date.parse(finale.airDate) === finale.airTimestamp && finale.airTimestamp + LAST_LOCAL_MIDNIGHT_MS > Date.now()
        ? finale.airTimestamp : undefined;
      const finaleClock = finale && episodeAirtimeMs(finale.airDate) === finale.airTimestamp
        ? finale.airTimestamp : undefined;
      const broadcastDay = delta.streamingBroadcastDay;
      const listedStream = broadcastDay && finaleClock && finale?.name === DEXTER_FINALE.name &&
        /^\d{4}-\d{2}-\d{2}$/.test(broadcastDay) && broadcastDay >= DEXTER_FINALE.broadcastDay &&
        new Date(finaleClock).getUTCDay() === 5 &&
        new Date(finaleClock + 2 * 86400000).toISOString().slice(0, 10) === broadcastDay
        ? { at: finaleClock, broadcastDay } : undefined;
      const restoredStream = !!listedStream ||
        (finaleClock === DEXTER_FINALE.at && finale?.name === DEXTER_FINALE.name);
      // A far move falls outside the ordinary calendar prune window.
      // Retire just the old stream, including its proof for Details.
      const previousTimes = finale ? [show?.streamingRelease?.at ?? DEXTER_FINALE.at,
        ...(show?.postponedEpisodes ?? []).filter(p => p.season === 2 && p.episode === 10).map(p => p.date)] : [];
      for (const previousStream of previousTimes) {
        if (!finale?.airTimestamp ||
            Math.abs(finale.airTimestamp - previousStream) <= SCHEDULE_MOVE_PRUNE_WINDOW_DAYS * 86400000) continue;
        const previousDate = new Date(previousStream).toISOString().slice(0, 10);
        for (const bucket of await cache.readDate("tv", previousDate)) {
          const rows = parseCompactScheduleEntries(bucket.episodes);
          const keep = rows.filter(e => e.showId !== "tvmaze:" + DEXTER_FINALE.tvmazeId ||
            e.episode.seasonNumber !== 2 || e.episode.episodeNumber !== 10 ||
            Date.parse(e.episode.airDate ?? "") !== previousStream);
          if (keep.length !== rows.length) {
            cache.write(bucket, { episodes: serializeCompactScheduleEntries(keep), lastUpdated: Date.now() });
            result.scheduleCacheRowsUpdated++;
          }
        }
      }
      if (show && !atAirtime && (finale || (show.streamingRelease && totalEpisodes && totalEpisodes > 20)) &&
          (show.streamingRelease?.at !== listedStream?.at ||
            show.streamingRelease?.broadcastDay !== listedStream?.broadcastDay)) {
        showPatch.streamingRelease = listedStream;
      }
      const verifiedReplacement = delta.verifiedFinaleClock && finale?.name === DEXTER_FINALE.name &&
        finaleClock !== undefined && finaleClock >= Date.parse(DEXTER_FINALE.broadcastDay) &&
        ((releasedEpisodes === 19 && finale === delta.nextScheduled) ||
          (releasedEpisodes === 20 && finale === delta.latestReleased));
      const corrections = new Map<string, number>();
      if (show?.postponedEpisodes?.length) {
        const armed = delta.timedReleaseAt === undefined ? [] : delta.timedReleaseCount
          ? delta.upcomingEpisodes ?? [] : [delta.nextScheduled];
        const published = directUpdate && releasedEpisodes && releasedEpisodes >= (show.releasedEpisodes ?? 0)
          ? [delta.latestReleased, ...(delta.releasedBatch ?? [])] : [];
        let movesAgain = false;
        const kept = show.postponedEpisodes.filter(p => {
          const matches = (e: Infer<typeof episodeFactValidator> | undefined) =>
            e?.seasonNumber === p.season && e.episodeNumber === p.episode;
          if ((restoredStream || verifiedReplacement) && matches(finale)) return false;
          if (p.date <= Date.now() || armed.some(matches)) return false;
          if (directUpdate && delta.providerIds.imdbId === show.imdbId &&
              backOnFirstDay(show, delta.listingUpdate, p, delta.reconciledAt, Date.now())) return false;
          const moved = latestMove(show, delta.listingUpdate ?? delta.checklistRows, p);
          if (moved && moved > Date.now()) return movesAgain = true;
          if (moved && published.some(e => matches(e) && Date.parse(e?.airDate ?? "") === moved)) {
            corrections.set(p.season + ":" + p.episode, Math.max(moved, p.originalAt));
            return false;
          }
          if (p.originalAt > Date.now() || [delta.nextScheduled, ...(delta.upcomingEpisodes ?? [])].some(matches)) return true;
          const times = new Set(published.filter(matches).map(publishedTime));
          const [at] = times;
          if (times.size !== 1 || at == null) return true;
          corrections.set(p.season + ":" + p.episode, Math.max(at, p.originalAt));
          return false;
        });
        // An older worker or a fallback can send a count without the
        // corrected coordinates. Do not create an impossible actionable
        // gap or rewrite the schedule while those positions remain held.
        // releaseLimit already leaves out a premiere that moves again.
        const total = totalEpisodes ?? show.totalEpisodes;
        if (!movesAgain && total !== undefined && releasedEpisodes !== undefined &&
            releasedEpisodes > (show.releasedEpisodes ?? 0) && releasedEpisodes + kept.length > total) {
          result.supersededShowIds.push(show._id);
          continue;
        }
        if (kept.length !== show.postponedEpisodes.length) showPatch.postponedEpisodes = kept.length ? kept : undefined;
        if (corrections.size) {
          result.scheduleCacheRowsUpdated += await pruneReversedPostponements(ctx, cache, show,
            show.postponedEpisodes.filter(p => corrections.has(p.season + ":" + p.episode)));
        }
        if (previousBatch && corrections.size) {
          const restored = show.postponedEpisodes.filter(p => p.season === previousBatch.season &&
            p.originalAt === previousBatch.at && corrections.get(p.season + ":" + p.episode) === previousBatch.at);
          if (restored.length) showPatch.partialSeasonRelease = { ...previousBatch,
            episodes: Array.from(new Set([...previousBatch.episodes, ...restored.map(p => p.episode)])) };
        }
      }

      if (finaleDay && finaleDay > Date.now() && show) {
        const held = ("postponedEpisodes" in showPatch ? showPatch : show).postponedEpisodes ?? [];
        const others = held.filter(p => p.season !== 2 || p.episode !== 10);
        if (!held.some(p => p.season === 2 && p.episode === 10 && p.date === finaleDay)) {
          showPatch.postponedEpisodes = [...others,
            { season: 2, episode: 10, date: finaleDay, originalAt: DEXTER_FINALE.at }];
        }
      }

      const listingIdentity = show && directUpdate && (atAirtime || delta.providerIds.imdbId === show.imdbId);
      const listingShow = show && { ...show, ...showPatch };
      const observed = listingShow && delta.checklistRows ? windowFromRows(listingShow, delta.checklistRows, Date.now()) : undefined;
      const incomingWindow = listingShow && delta.listingUpdate
        ? withTvmazeDay(listingShow, delta.listingUpdate, delta.checklistRows?.movedTo, Date.now()) : observed;
      const window = !listingIdentity || !listingShow ? undefined : incomingWindow
        ? acceptWindow(listingShow, incomingWindow, Date.now(), releasedEpisodes)
        : publishedWindow(listingShow, releasedEpisodes, delta.latestReleased);
      // Every import path ends here, including a provider outage or an older
      // worker. None of them may count an announced episode before its time.
      const latestAt = delta.latestReleased ? getEpisodeSignalAt(delta.latestReleased) : null;
      const activeListing = window ?? (show ? currentWindow(show) : undefined);
      const limit = listingShow ? releaseLimit(listingShow, activeListing, Date.now(), latestAt,
        !delta.checklistGap && !atAirtime && !window) : undefined;
      // The calendar can hold a row only if the listing knows its position.
      // Any other number for a held episode must wait for its own import.
      const unlisted = (e: { seasonNumber: number; episodeNumber: number }) =>
        ![...(activeListing?.targets ?? []), ...(activeListing?.group.episodes ?? []),
          ...(show?.checklistGap?.entries ?? [])].some(row =>
          row.season === e.seasonNumber && row.episode === e.episodeNumber);
      const listedRows = limit?.signalAt !== null ? delta : { ...delta,
        latestReleased: delta.latestReleased && unlisted(delta.latestReleased) ? undefined : delta.latestReleased,
        releasedBatch: delta.releasedBatch?.filter(e => !unlisted(e) || (getEpisodeSignalAt(e) ?? 0) < latestAt!) };
      // TVMaze's old day for a moved premiere would also remove the new one.
      const outdated = listingShow ? outdatedRow({ ...listingShow, episodeWindow: activeListing }, Date.now()) : () => false;
      const calendar = { ...listedRows,
        latestReleased: outdated(listedRows.latestReleased) ? undefined : listedRows.latestReleased,
        releasedBatch: listedRows.releasedBatch?.filter(e => !outdated(e)),
        nextScheduled: outdated(listedRows.nextScheduled) ? undefined : listedRows.nextScheduled,
        upcomingEpisodes: listedRows.upcomingEpisodes?.filter(e => !outdated(e)) };

      if (
        delta.scheduleCacheProviderPrunes &&
        delta.scheduleCacheProviderPrunes.length > 0
      ) {
        const prunedRows = await pruneStaleScheduleCacheProviderEntries(
          cache,
          delta,
          delta.scheduleCacheProviderPrunes,
          args.generatedAt
        );
        result.scheduleCacheRowsUpdated += prunedRows;
        scheduleCacheAlreadyMaintained = prunedRows > 0;
      }
      if (delta.scheduleCachePruneOnly === true) continue;
      if (delta.scheduleCacheMaintenance === true || finaleDay) {
        const scheduleCacheResult = await upsertScheduleCacheEntry(cache, calendar, previousBatch);
        result.scheduleCacheRowsUpdated += scheduleCacheResult.updated;
        result.scheduleCacheRowsSkipped += scheduleCacheResult.skippedUnchanged;
        scheduleCacheAlreadyMaintained = true;
      }

      if (!show) {
        if (!scheduleCacheAlreadyMaintained) {
          result.missingShows += 1;
        }
        continue;
      }
      result.matchedShows += 1;

      if (limit && releasedEpisodes !== undefined && releasedEpisodes > limit.count) {
        if (totalEpisodes !== undefined && totalEpisodes > limit.count &&
            totalEpisodes <= Math.max(releasedEpisodes, limit.count + limit.size)) {
          totalEpisodes = Math.max(show.totalEpisodes ?? 0, limit.count);
        }
        releasedEpisodes = limit.count;
      }

      if (typeof releasedEpisodes === "number") {
        const cappedReleasedEpisodes =
          typeof totalEpisodes === "number"
            ? Math.min(releasedEpisodes, totalEpisodes)
            : releasedEpisodes;
        setChangedField(showPatch, show, "releasedEpisodes", confirmedReleaseFloor(
          cappedReleasedEpisodes, totalEpisodes ?? show.totalEpisodes, show.confirmedRelease,
        ));
      }
      if (typeof totalEpisodes === "number") {
        setChangedField(showPatch, show, "totalEpisodes", totalEpisodes);
      }
      if (
        typeof delta.providerIds.tvmazeId === "number" &&
        typeof show.tvmazeId !== "number"
      ) {
        showPatch.tvmazeId = delta.providerIds.tvmazeId;
      }
      if (
        typeof delta.providerIds.imdbId === "string" &&
        typeof show.imdbId !== "string"
      ) {
        showPatch.imdbId = delta.providerIds.imdbId;
      }

      const gap = directUpdate && show.mediaType === "tv" && show.imdbId && delta.providerIds.imdbId === show.imdbId
        ? delta.checklistGap : undefined;
      if (gap && gap.entries.length && gap.previous === releasedEpisodes &&
          Number.isSafeInteger(gap.season) && gap.season >= 1 && (show.releasedEpisodes ?? 0) <= gap.previous &&
          gap.entries.every(e => (e.season === gap.season + 1 || (gap.until && e.season === gap.season)) &&
            Number.isSafeInteger(e.episode) &&
            e.episode >= 1 && Number.isFinite(Date.parse(e.day)))) {
        if (!sameEvidence(show.checklistGap, gap)) showPatch.checklistGap = gap;
      } else if (show.checklistGap && (
          window ||
          (atAirtime && typeof releasedEpisodes === "number" && releasedEpisodes > show.checklistGap.previous) ||
          (gap && (!gap.entries.length || gap.previous > show.checklistGap.previous ||
            gap.season > show.checklistGap.season))
      )) {
        showPatch.checklistGap = undefined;
      }
      if (window) {
        const listing = releasedWindow(window, currentWindow(show), showPatch.releasedEpisodes ?? show.releasedEpisodes ?? 0, latestAt, Date.now());
        if (!sameEvidence(show.episodeWindow, listing)) showPatch.episodeWindow = listing;
        const postponed = syncedPostponements(listingShow!, listing, Date.now());
        if (!sameEvidence(listingShow!.postponedEpisodes, postponed)) showPatch.postponedEpisodes = postponed;
        if (window.phase === "matched" || window.phase === "review") {
          const latestSeason = Math.max(...window.targets.map(t => t.season));
          if (latestSeason > (show.totalSeasons ?? 0)) showPatch.totalSeasons = latestSeason;
        }
      }
      const catalogueChanged = Object.keys(showPatch).length > 0;
      setChangedField(showPatch, show, "timedReleaseAt", delta.timedReleaseAt);
      setChangedField(showPatch, show, "timedReleaseCount", delta.timedReleaseCount);
      if (Object.keys(showPatch).length > 0) {
        if (catalogueChanged) showPatch.lastUpdated = Math.max(show.lastUpdated ?? 0, delta.reconciledAt);
        await ctx.db.patch(show._id, showPatch);
        result.patchedShows += 1;
      } else {
        result.skippedUnchangedShows += 1;
      }
      const patchedShow = { ...show, ...showPatch };
      const changedWindow = showPatch.episodeWindow;
      const windowWithdrawn = changedWindow?.phase === "withdrawn";
      if (windowWithdrawn) {
        const staleEvents = await withdrawnEvents(ctx, show._id, changedWindow).take(1000);
        // The second withdrawal has no targets left, only the first ones.
        const keys = listedKeys({ ...changedWindow,
          targets: [...show.episodeWindow?.targets ?? [], ...show.episodeWindow?.priorTargets ?? []] });
        await deleteWithdrawnEvents(ctx, keys, staleEvents);
        if (staleEvents.length === 1000) await ctx.scheduler.runAfter(0,
          internal.scheduleConfidence.removeWithdrawnEvents, { showId: show._id, keys });
      }
      // A part of the batch can move back while the rest never left.
      if (("postponedEpisodes" in showPatch && currentWindow(patchedShow)) ||
          (changedWindow && (windowWithdrawn ? changedWindow.movedTo || show.episodeWindow?.movedTo
            : show.episodeWindow?.phase === "withdrawn"))) {
        await ctx.scheduler.runAfter(0, internal.scheduleConfidence.retimeListingWatches, { showId: show._id });
      }
      if (changedWindow?.phase === "review" && changedWindow.priorTargets?.length &&
          !sameTargetIdentities(show.episodeWindow?.targets ?? [], changedWindow.targets)) {
        await ctx.scheduler.runAfter(0, internal.scheduleConfidence.reopenReplacedReceipts, { showId: show._id });
      }
      if (changedWindow?.ready && changedWindow.phase === "waiting") {
        const prev = show.episodeWindow;
        const prevReadyTimes = new Set(
          prev?.phase === "waiting" && prev.ready && prev.group.anchor.id === changedWindow.group.anchor.id
            ? prev.group.episodes.map(e => e.availableAt) : []
        );
        const times = new Set(changedWindow.group.episodes.map(e => e.availableAt));
        for (const at of times) {
          if (at <= Date.now() || prevReadyTimes.has(at)) continue;
          await ctx.scheduler.runAt(at, internal.scheduleConfidence.publishListingPage, {
            showId: show._id, anchorId: changedWindow.group.anchor.id, at,
          });
        }
      }
      if (changedWindow?.phase === "waiting" && changedWindow.targets.length) {
        // Rows that arrived after their own time have no timer left to open them.
        const at = Math.max(...changedWindow.group.episodes.map(e => e.availableAt).filter(at => at <= Date.now()));
        if (Number.isFinite(at)) await ctx.scheduler.runAfter(0, internal.scheduleConfidence.publishListingPage, {
          showId: show._id, anchorId: changedWindow.group.anchor.id, at,
        });
      }
      if (delta.timedReleaseAt !== undefined && delta.nextScheduled && Object.keys(showPatch).length) {
        await ctx.scheduler.runAt(delta.timedReleaseAt, internal.scheduleConfidence.publishTimedEpisode, {
          showId: show._id, version: showRefreshVersion(patchedShow),
          episode: delta.timedReleaseCount ? delta.upcomingEpisodes![delta.timedReleaseCount - 1] : delta.nextScheduled,
        });
      }
      const shouldRepairTrackingAggregates =
        shouldRepairTrackingAggregatesForShowPatch(show, patchedShow) ||
        delta.trackingAggregateRepair === true;

      if (!scheduleCacheAlreadyMaintained) {
        const scheduleCacheResult = await upsertScheduleCacheEntry(cache, calendar, previousBatch);
        result.scheduleCacheRowsUpdated += scheduleCacheResult.updated;
        result.scheduleCacheRowsSkipped += scheduleCacheResult.skippedUnchanged;
      }

      const signalAt = limit?.signalAt !== undefined ? limit.signalAt : latestAt;
      const scheduledReturn = delta.matchConfidence === "direct_id" && delta.nextScheduled?.airTimestamp &&
        delta.nextScheduled.airTimestamp > args.generatedAt &&
        episodeAirtimeMs(delta.nextScheduled.airDate) === delta.nextScheduled.airTimestamp;
      const shouldVisitUserShows =
        !!finale ||
        splitHistory ||
        show.timedReleaseAt !== patchedShow.timedReleaseAt ||
        catalogueChanged ||
        delta.clearStaleEpisodeSignal === true ||
        Boolean(delta.projectionRepair) ||
        delta.feedProjectionRepair === true ||
        delta.trackingAggregateRepair === true ||
        delta.releaseState === "available_now" ||
        (delta.releaseState === "caught_up" &&
          isTerminalLifecycleStatus(patchedShow.status) &&
          typeof releasedEpisodes === "number");

      if (!shouldVisitUserShows) {
        continue;
      }

      // Existing per-user windows can outlive the cache update if the
      // projection step is delayed. Use the corrected shared calendar in
      // that interval, both on withdrawal and on reinstatement.
      const movedFinale = !!finale && result.scheduleCacheRowsUpdated > previousCalendarWrites;
      const userShows = reviewedViewers ?? await ctx.db
        .query("userShows")
        .withIndex("by_showId", (q) => q.eq("showId", show._id))
        .take(1000);

      if (userShows.length === 1000 &&
          (windowWithdrawn || changedWindow?.phase === "waiting" || "checklistGap" in showPatch)) {
        // Nobody past this page has the new holds or calendar yet, and the
        // publisher may not run before release night.
        await ctx.scheduler.runAfter(0, internal.shows.runRefreshProjectionsForShow, {
          showId: show._id, ...(windowWithdrawn && { invalidateScheduleProjection: true }),
        });
      }
      if (changedWindow && userShows.length === 1000) {
        if (!windowWithdrawn) {
          // The publisher only accepts one of the listed times. A matched or
          // reviewed batch is complete, so its last time covers every viewer.
          const times = changedWindow.group.episodes.map(e => e.availableAt)
            .filter(at => changedWindow.phase !== "waiting" || at <= Date.now());
          const at = times[times.length - 1];
          if (at) await ctx.scheduler.runAt(Math.max(Date.now(), at), internal.scheduleConfidence.publishListingPage, {
            showId: show._id, anchorId: changedWindow.group.anchor.id, at,
          });
        }
      }
      for (const userShow of userShows) {
        const userPatch: Partial<Doc<"userShows">> = {};
        if (userShow.earlyWatches?.length && directUpdate) {
          // Move only the effective display time. The original confirmation
          // remains on the watch for recovery and two-provider date checks.
          const times = [delta.nextScheduled, ...(delta.upcomingEpisodes ?? []), delta.latestReleased];
          const adjusted = userShow.earlyWatches.map(slot => {
            if (finaleDay && slot.season === 2 && slot.episode === 10) {
              return slot.at === finaleDay && slot.dateOnly ? slot :
                { ...slot, at: finaleDay, position: 20, dateOnly: true as const };
            }
            if (finale && releasedEpisodes === 20 && slot.season === 2 && slot.episode === 10 &&
                !finaleClock && !finaleDay) {
              const released = publishedTime(finale);
              if (released !== null && released < slot.at) return { season: 2, episode: 10, at: released };
            }
            // A published reversal already passed the complete-day guard.
            // Do not leave the viewer pinned to a retired, later day.
            const corrected = corrections.get(slot.season + ":" + slot.episode);
            if (corrected !== undefined) return { season: slot.season, episode: slot.episode, at: corrected };
            // Ignore stale, earlier placeholders. A later clock on the
            // replacement day must extend protection beyond midnight.
            if (slot.dateOnly && slot.season === 2 && slot.episode === 10) {
              if (finaleClock && (restoredStream || verifiedReplacement || finaleClock > slot.at)) {
                return { season: 2, episode: 10, at: finaleClock };
              }
              if (slot.at + LAST_LOCAL_MIDNIGHT_MS > Date.now()) return slot;
            }
            if (patchedShow.postponedEpisodes?.some(p => p.date > Date.now() &&
                p.season === slot.season && p.episode === slot.episode)) return slot;
            const dates = new Set(times.flatMap(e => e && e.seasonNumber === slot.season &&
              e.episodeNumber === slot.episode && e.airTimestamp && e.airTimestamp === episodeAirtimeMs(e.airDate)
              ? [e.airTimestamp] : []));
            if (dates.size !== 1) return slot;
            const [at] = dates;
            return at === slot.at && !slot.dateOnly ? slot : { season: slot.season, episode: slot.episode, at };
          });
          if (adjusted.some((s, i) => s !== userShow.earlyWatches![i])) userPatch.earlyWatches = adjusted;
        }
        // If the listing is withdrawn after someone already watched the
        // release, the mark still belongs to that viewer. Only its credit
        // waits for the revised day. Never infer the episode from a count.
        const holdUntil = finaleDay ?? (finaleClock && finaleClock > Date.now() ? finaleClock : undefined);
        if (holdUntil && !userShow.earlyWatches?.some(s => s.season === 2 && s.episode === 10) &&
            readWatchedEpisodeRanges(userShow.watchedEpisodeRanges)?.some(
              ([season, from, to]) => season === 2 && from <= 10 && to >= 10)) {
          userPatch.earlyWatches = [...(userPatch.earlyWatches ?? userShow.earlyWatches ?? []),
            { season: 2, episode: 10, at: holdUntil, ...(finaleDay && { position: 20, dateOnly: true as const }) }];
        }
        if (splitHistory) {
          const aliases = reviewedProgress(userShow);
          if (aliases?.length && aliases !== userShow.splitEpisodeAliases) userPatch.splitEpisodeAliases = aliases;
        }
        const trackingAggregate = shouldRepairTrackingAggregates
          ? await computeTrackingAggregatesForUserShow(ctx, { ...userShow, ...userPatch }, patchedShow)
          : null;

        if (
          trackingAggregate &&
          addTrackingAggregatePatch(userPatch, userShow, trackingAggregate)
        ) {
          result.repairedTrackingAggregates += 1;
        }

        const nowForUser = Date.now();
        const watchedCount = releasedWatchCount({ ...userShow, ...userPatch }, nowForUser, releasedEpisodes);
        const lastWatchedAt =
          trackingAggregate?.lastWatchedAt ?? userShow.lastWatchedAt;
        // Use the repaired history. A watch that already moved from the listing to
        // the checklist must not count as a new episode on the next import.
        const viewer = { ...userShow, ...userPatch };
        const hasReleasedUnwatched =
          typeof releasedEpisodes === "number" &&
          watchedCount + unsettledCredit(patchedShow, viewer, nowForUser) < releasedEpisodes &&
          !listingCoversRelease(patchedShow, viewer, releasedEpisodes, nowForUser);
        const effectiveReleaseState =
          delta.releaseState === "available_now" &&
          typeof releasedEpisodes === "number" &&
          watchedCount >= releasedEpisodes
            ? "caught_up"
            : delta.releaseState;

        if (hasReleasedUnwatched && signalAt !== null && !isHistoricalCatalogue(patchedShow, signalAt)) {
          const nextSignalAt = Math.max(
            userShow.newEpisodeSignalAt ?? 0,
            signalAt,
            splitHistory && userShow.status === "watching" && watchedCount > 0 && watchedCount < 466
              ? (lastWatchedAt ?? userShow.addedAt) + 1 : 0,
          );
          setChangedField(userPatch, userShow, "newEpisodeSignalAt", nextSignalAt);
          if (userShow.status === "completed") {
            userPatch.status = watchedCount > 0 ? "watching" : "plan_to_watch";
            userPatch.completedAt = undefined;
            userPatch.autoPausedAt = undefined;
            userPatch.droppedAt = undefined;
            userPatch.statusChangedAt = args.generatedAt;
            result.resumedCompletedShows += 1;
          } else if (hasReleaseSinceAutoPause(
            { ...userShow, lastWatchedAt }, signalAt, Date.now()
          )) {
            userPatch.status = watchedCount > 0 ? "watching" : "plan_to_watch";
            userPatch.completedAt = undefined;
            userPatch.autoPausedAt = undefined;
            userPatch.droppedAt = undefined;
            userPatch.statusChangedAt = args.generatedAt;
            result.resumedAutoPausedShows += 1;
          }
        } else if (
          delta.clearStaleEpisodeSignal === true &&
          typeof releasedEpisodes === "number" &&
          watchedCount >= releasedEpisodes &&
          typeof userShow.newEpisodeSignalAt === "number" &&
          userShow.newEpisodeSignalAt > (lastWatchedAt ?? userShow.addedAt ?? 0)
        ) {
          setChangedField(userPatch, userShow, "newEpisodeSignalAt", undefined);
          result.clearedStaleEpisodeSignals += 1;
        }

        if (!userPatch.status && shouldResumeForListing(userShow, patchedShow, Date.now())) {
          userPatch.status = "watching";
          userPatch.completedAt = undefined;
          userPatch.autoPausedAt = undefined;
          userPatch.statusChangedAt = Date.now();
          result.resumedAutoPausedShows++;
        }
        const activeWaitingListing = currentWindow(patchedShow)?.phase === "waiting";
        if (
          // A confirmed upcoming release supersedes the old terminal state.
          // A second viewer's backlog must not complete this viewer early.
          delta.timedReleaseAt === undefined && !scheduledReturn && !activeWaitingListing &&
          shouldCompleteCaughtUpTerminalUserShow(
            userShow,
            patchedShow,
            watchedCount,
            releasedEpisodes,
            effectiveReleaseState
          )
        ) {
          userPatch.status = "completed";
          userPatch.completedAt = lastWatchedAt ?? args.generatedAt;
          userPatch.autoPausedAt = undefined;
          userPatch.droppedAt = undefined;
          userPatch.statusChangedAt = args.generatedAt;
          result.completedCaughtUpTerminalShows += 1;
        }

        if (trackingAggregate) {
          const cleared = maybeClearCaughtUpSignalFromAggregate(
            userPatch,
            userShow,
            patchedShow,
            trackingAggregate
          );
          if (cleared) {
            result.clearedStaleEpisodeSignals += 1;
          }
        }

        if (Object.keys(userPatch).length > 0) {
          await ctx.db.patch(userShow._id, userPatch);
          result.patchedUserShows += 1;
        } else {
          result.skippedUnchangedUserShows += 1;
        }

        const patchedUserShow = { ...userShow, ...userPatch };
        const matchedWindow = currentWindow(patchedShow);
        if (matchedWindow?.phase === "matched" &&
            patchedUserShow.listingReceipts?.some(r => settlesReceipt(matchedWindow, r))) {
          // Isolate long watch histories from one another and the import
          // transaction. The prior Home row remains until attachment commits.
          await ctx.scheduler.runAfter(0, internal.scheduleConfidence.settleViewerListing,
            { userShowId: userShow._id });
          continue;
        }
        const projectionPatched = await patchProjectionForUserShow(
          ctx,
          patchedUserShow,
          patchedShow,
          corrections.size > 0 || movedFinale || windowWithdrawn,
        );
        if (projectionPatched) {
          result.patchedFeedProjections += 1;
          if (delta.projectionRepair || delta.feedProjectionRepair === true) {
            result.repairedStaleProjections += 1;
          }
        } else {
          result.skippedUnchangedFeedProjections += 1;
        }
      }
    }

    const cacheMetrics = await cache.flush();
    return { ...result, scheduleCacheBucketsRead: cacheMetrics.bucketsRead, scheduleCacheBytesRead: cacheMetrics.bytesRead,
      scheduleCacheIndexRowsRead: cacheMetrics.indexRowsRead, scheduleCacheIndexBytesRead: cacheMetrics.indexBytesRead,
      scheduleCacheBucketsWritten: cacheMetrics.bucketsWritten, scheduleCacheBytesWritten: cacheMetrics.bytesWritten };
}

export const repairTrackingAggregatesForShow = mutation({
  args: {
    importToken: v.string(),
    mediaType: mediaTypeValidator,
    providerIds: providerIdsValidator,
  },
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);

    const show = await findShowByProviderIds(ctx, {
      mediaType: args.mediaType,
      providerIds: args.providerIds,
    });
    if (!show) {
      return {
        matchedShow: false,
        scannedUserShows: 0,
        patchedUserShows: 0,
        repairedTrackingAggregates: 0,
        clearedStaleEpisodeSignals: 0,
        patchedFeedProjections: 0,
      };
    }

    const userShows = await ctx.db
      .query("userShows")
      .withIndex("by_showId", (q) => q.eq("showId", show._id))
      .take(1000);

    const result = {
      matchedShow: true,
      showId: show._id,
      scannedUserShows: userShows.length,
      patchedUserShows: 0,
      repairedTrackingAggregates: 0,
      clearedStaleEpisodeSignals: 0,
      patchedFeedProjections: 0,
    };

    for (const userShow of userShows) {
      const aggregate = await computeTrackingAggregatesForUserShow(
        ctx,
        userShow,
        show
      );
      const userPatch: Partial<Doc<"userShows">> = {};

      if (addTrackingAggregatePatch(userPatch, userShow, aggregate)) {
        result.repairedTrackingAggregates += 1;
      }

      if (
        maybeClearCaughtUpSignalFromAggregate(
          userPatch,
          userShow,
          show,
          aggregate
        )
      ) {
        result.clearedStaleEpisodeSignals += 1;
      }

      if (Object.keys(userPatch).length > 0) {
        await ctx.db.patch(userShow._id, userPatch);
        result.patchedUserShows += 1;
      }

      const projectionPatched = await patchProjectionForUserShow(
        ctx,
        { ...userShow, ...userPatch },
        show
      );
      if (projectionPatched) {
        result.patchedFeedProjections += 1;
      }
    }

    return result;
  },
});

export const cleanupSyntheticDevCases = mutation({
  args: {
    importToken: v.string(),
  },
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    return deleteSyntheticRows(ctx);
  },
});

export const seedSyntheticDevCases = mutation({
  args: {
    importToken: v.string(),
    reset: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    const cleanup = args.reset ? await deleteSyntheticRows(ctx) : null;
    const userId = await findSyntheticUserId(ctx);
    if (!userId) {
      throw new Error("Cannot seed synthetic cases without an existing dev user.");
    }

    const created: Array<{
      key: string;
      showId: Id<"shows">;
      userShowId: Id<"userShows">;
      title: string;
      status: string;
      watchedEpisodesCount: number;
      totalEpisodes: number;
      releasedEpisodes: number;
    }> = [];

    for (const entry of syntheticCases) {
      const now = Date.now();
      const showId = await ctx.db.insert("shows", {
        title: entry.title,
        titleLower: syntheticTitleLower(entry.title),
        mediaType: entry.mediaType,
        tmdbId: entry.tmdbId,
        tvmazeId: entry.tvmazeId,
        anilistId: entry.anilistId,
        malId: entry.malId,
        imdbId: entry.imdbId,
        firstAired: entry.firstAired,
        status: entry.status === "completed" ? "ended" : "returning",
        totalEpisodes: entry.totalEpisodes,
        releasedEpisodes: entry.releasedEpisodes,
        totalSeasons: 1,
        lastUpdated: now,
      });

      const userShowId = await ctx.db.insert("userShows", {
        userId,
        showId,
        status: entry.status,
        mediaType: entry.mediaType,
        addedAt: entry.lastWatchedAt,
        lastWatchedAt: entry.lastWatchedAt,
        watchedEpisodesCount: entry.watchedEpisodesCount,
        watchedTotalCount: entry.watchedEpisodesCount,
        watchedRuntimeMinutes: entry.watchedEpisodesCount * 45,
        statusChangedAt: entry.lastWatchedAt,
        completedAt: entry.status === "completed" ? entry.lastWatchedAt : undefined,
        newEpisodeSignalAt: entry.newEpisodeSignalAt,
      });

      for (let episode = 1; episode <= entry.watchedEpisodesCount; episode += 1) {
        await ctx.db.insert("watchedEpisodes", {
          userId,
          showId,
          season: 1,
          episode,
          watchedAt: entry.lastWatchedAt + episode,
          runtime: 45,
          watchCount: 1,
          watchHistory: [entry.lastWatchedAt + episode],
        });
      }

      const show = await ctx.db.get(showId);
      const userShow = await ctx.db.get(userShowId);
      if (!show || !userShow) {
        throw new Error(`Failed to read seeded synthetic case ${entry.key}`);
      }
      await patchProjectionForUserShow(ctx, userShow, show);

      if (entry.key === "stale_projection") {
        const projection = await ctx.db
          .query("feedProjections")
          .withIndex("by_userShow", (q) => q.eq("userShowId", userShow._id))
          .unique();
        if (projection) {
          await ctx.db.patch(projection._id, {
            totalEpisodes: 20,
            remainingEpisodes: 0,
            updatedAt: now,
          });
        }
      }

      if (entry.key === "future" && typeof entry.anilistId === "number") {
        await upsertSyntheticScheduleCacheEntry(ctx, {
          date: "2026-05-15",
          mediaType: "anime",
          showId: `anilist:${entry.anilistId}`,
          normalizedTitle: normalizeTitle(entry.title),
          episode: {
            seasonNumber: 1,
            episodeNumber: 11,
            name: "Episode 11",
            airDate: "2026-05-15T09:00:00.000Z",
          },
        });
      }

      if (entry.key === "stale_future_signal") {
        await upsertSyntheticScheduleCacheEntry(ctx, {
          date: "2026-05-16",
          mediaType: "anime",
          showId: "anilist:999010",
          normalizedTitle: normalizeTitle(entry.title),
          episode: {
            seasonNumber: 1,
            episodeNumber: 1202,
            name: "Break Week Return",
            airDate: "2026-05-16T09:00:00.000Z",
          },
        });
        await upsertSyntheticScheduleCacheEntry(ctx, {
          date: "2026-05-23",
          mediaType: "anime",
          showId: "anilist:999010",
          normalizedTitle: normalizeTitle(entry.title),
          episode: {
            seasonNumber: 1,
            episodeNumber: 1203,
            name: "Episode 1203",
            airDate: "2026-05-23T09:00:00.000Z",
          },
        });
      }

      created.push({
        key: entry.key,
        showId,
        userShowId,
        title: entry.title,
        status: entry.status,
        watchedEpisodesCount: entry.watchedEpisodesCount,
        totalEpisodes: entry.totalEpisodes,
        releasedEpisodes: entry.releasedEpisodes,
      });
    }

    return {
      cleanup,
      userId,
      created,
    };
  },
});

export const getSyntheticDevCaseState = query({
  args: {
    importToken: v.string(),
  },
  handler: async (ctx, args) => {
    requireImportToken(args.importToken);
    const shows = (await ctx.db.query("shows").take(2000))
      .filter((show) => show.title.startsWith(SYNTHETIC_PREFIX))
      .sort((a, b) => a.title.localeCompare(b.title));
    const scheduleEntriesByNormalizedTitle = new Map<
      string,
      Array<{
        date: string;
        mediaType: "tv" | "anime";
        showId: string;
        seasonNumber: number;
        episodeNumber: number;
        airDate: string | null;
      }>
    >();

    for (const date of SYNTHETIC_SCHEDULE_CACHE_DATES) {
      const cacheRows = await ctx.db
        .query("scheduleCache")
        .withIndex("by_date", (q) => q.eq("date", date))
        .collect();
      for (const cacheRow of cacheRows) {
        for (const entry of parseCompactScheduleEntries(cacheRow.episodes)) {
          const rows = scheduleEntriesByNormalizedTitle.get(entry.normalizedTitle) ?? [];
          rows.push({
            date: cacheRow.date,
            mediaType: cacheRow.mediaType,
            showId: entry.showId,
            seasonNumber: entry.episode.seasonNumber,
            episodeNumber: entry.episode.episodeNumber,
            airDate: entry.episode.airDate ?? null,
          });
          scheduleEntriesByNormalizedTitle.set(entry.normalizedTitle, rows);
        }
      }
    }

    const rows = [];
    for (const show of shows) {
      const userShows = await ctx.db
        .query("userShows")
        .withIndex("by_showId", (q) => q.eq("showId", show._id))
        .collect();
      const watchedEpisodes =
        userShows.length > 0
          ? await ctx.db
              .query("watchedEpisodes")
              .withIndex("by_user_show", (q) =>
                q.eq("userId", userShows[0].userId).eq("showId", show._id)
              )
              .collect()
          : [];
      const projections = (await ctx.db.query("feedProjections").take(5000)).filter(
        (projection) => projection.showId === show._id
      );
      const normalizedTitle = normalizeTitle(show.title);
      const scheduleCacheEntries =
        scheduleEntriesByNormalizedTitle.get(normalizedTitle) ?? [];

      rows.push({
        showId: show._id,
        title: show.title,
        mediaType: show.mediaType,
        providerIds: {
          tmdbId: show.tmdbId ?? null,
          tvmazeId: show.tvmazeId ?? null,
          anilistId: show.anilistId ?? null,
          malId: show.malId ?? null,
          imdbId: show.imdbId ?? null,
        },
        totalEpisodes: show.totalEpisodes ?? null,
        releasedEpisodes: show.releasedEpisodes ?? null,
        watchedEpisodeRows: watchedEpisodes.length,
        scheduleCacheEntries,
        userShows: userShows.map((userShow) => ({
          userShowId: userShow._id,
          status: userShow.status,
          watchedEpisodesCount: userShow.watchedEpisodesCount ?? null,
          lastWatchedAt: userShow.lastWatchedAt ?? null,
          newEpisodeSignalAt: userShow.newEpisodeSignalAt ?? null,
          completedAt: userShow.completedAt ?? null,
        })),
        projections: projections.map((projection) => ({
          projectionId: projection._id,
          status: projection.status,
          watchedEpisodesCount: projection.watchedEpisodesCount,
          totalEpisodes: projection.totalEpisodes ?? null,
          remainingEpisodes: projection.remainingEpisodes ?? null,
          newEpisodeSignalAt: projection.newEpisodeSignalAt ?? null,
          homeSortAt: projection.homeSortAt ?? null,
        })),
      });
    }

    return {
      count: rows.length,
      rows,
    };
  },
});
