import { enrolledViewer, readConflict, waitingForDeferredWatches } from "./lib/futureWatch";
import { announcedGap, attachReceipt, countsMovedPremiere, currentWindow, earlyWatchAt, finishedPositions, listedKeys, listingCoversRelease, listingFields, matchingReceipt, movedWindow, postponedKeys, postponedRows, postponedWindow, refreshWithdrawnListing, settlesReceipt, unsettledCredit } from "./lib/episodeListings";
import { isUnlistedRow, listingHold, matchRelease, precedesListing, receiptFor, receiptNeedsReview, withListedEpisodes, type ListingReceipt } from "../lib/tracking/release-matching";
import { showRefreshVersion } from "./lib/showRefreshVersion";
import { activePostponements, requireReleasedEpisodes, detailAirtimes, earlyCreditThreshold, effectiveEarlyAt, pendingAirtimes, pendingEpisodeKeys, releasedWatchCount, timedSlots,
  hasStreamingFinale, LAST_LOCAL_MIDNIGHT_MS, mayBulkUnwatch, restoreReleasedSlots, retimeEarlyWatches, retractListing, retractSlots, undidReleasedWatch, watchedAliases } from "./lib/detailAirtimes";
import { DEXTER_FINALE, isHistoricalCatalogue, matchesDexterFinaleSeason, matchesDexterFinaleSummary, reviewedUndatedEpisodes } from "../lib/api/reviewed-tv";
import { hasReviewedGap, isReviewedSeries, needsSplitReview } from "../lib/tracking/reviewed-splits";
import { hasReleaseSinceAutoPause, INACTIVITY_THRESHOLD_DAYS } from "../lib/tracking/auto-pause";
import { action, mutation, query } from "./lib/approvedFunctions";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { computeWatchedHistoryAggregates } from "../lib/tracking/history-aggregates";
import { resolveManualTrackingStatus } from "../lib/tracking/initial-status";
import { confirmedReleaseFloor } from "../lib/tracking/confirmed-release";
import { isEpisodeAtOrAfter } from "../lib/tracking/episode-order";
import { parseShowRouteId } from "../lib/show-route";
import { approvalStatus } from "./lib/accessPolicy";
import { buildWatchedEpisodeRanges } from "../lib/tracking/watched-episode-ranges";
import {
  canShowRewatchOnHome,
  isPendingInHomeRewatch,
  lastWatchedAt,
  measureRewatch,
  newestWatches,
  NO_HOME_REWATCH,
  planHomeRewatch,
  sameHomeRewatch,
  settleHomeRewatch,
  withoutLastWatch,
  withRewatch,
  type RewatchStart,
} from "../lib/tracking/home-rewatch";
import { deleteScheduleCacheBucket } from "./lib/scheduleCacheIndex";
import { refreshWatchlistPush } from "./lib/watchlistPushSchedule";
import { paginationOptsValidator, type GenericDocument, type WithoutSystemFields } from "convex/server";
import { api, internal } from "./_generated/api";
import {
  getAniListAnimeRelations,
  getAniListMediaById,
  getAniListMediaByMalId,
  type AniListAnimeRelations,
  type AniListRelatedShow,
} from "../lib/api/anilist";
import { getJikanAnime } from "../lib/api/jikan";
import { normalizeTmdbShowDetails } from "../lib/api/normalize";
import { getTmdbSeasonDetails, getTmdbShowDetails } from "../lib/api/tmdb";
import type { NormalizedShow } from "../lib/api/types";
import {
  areWatchingWithNamesEqual,
  normalizeWatchingWithNames,
} from "../lib/watching-with-others";

const RELATION_SYNC_THROTTLE_MS = 1000 * 60 * 60 * 24 * 30;
const FRANCHISE_AUTO_SYNC_FRESH_MS = 1000 * 60 * 60 * 24 * 30;
const REFRESH_THROTTLE_MS = 1000 * 60 * 60;
const SCHEDULE_CONFIDENCE_TOKEN_ENV = "SCHEDULE_CONFIDENCE_IMPORT_TOKEN";
const AUDIT_PAGE_SIZE_DEFAULT = 5;
const AUDIT_PAGE_SIZE_MAX = 10;
const AUDIT_LIVE_LOOKUP_FRESH_MS = 1000 * 60 * 60 * 6;
const RELATION_SYNC_BATCH_LIMIT = 6;
const RELATION_SYNC_MAX_GRAPH_NODES = 30;
const IMPORT_TRACKED_SHOWS_MAX_ITEMS = 20;
const HOME_FEED_MAX_RESULTS = 40;
const HOME_FEED_SECONDARY_MAX_RESULTS = 120;
const TARGETED_TRACKING_REPAIR_PAGE_SIZE = 20;
const TARGETED_TRACKING_REPAIR_PAGE_SIZE_MAX = 30;
const COMPLETED_SHOW_METADATA_REFRESH_PAGE_SIZE = 100;
const COMPLETED_SHOW_METADATA_REFRESH_MAX_SCANNED = 500;
const AUTO_PAUSED_RELEASE_REPAIR_BATCH_SIZE = 512;

function startOfUtcDayMs(value: Date) {
  return Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
}

function parseTmdbAirDateMs(airDate?: string | null) {
  if (!airDate?.trim()) {
    return null;
  }

  const match = airDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    const parsed = new Date(airDate);
    return Number.isNaN(parsed.getTime()) ? null : startOfUtcDayMs(parsed);
  }

  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3])
  );
}

function formatUtcDateKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

type DatedEpisode = { season: number; episode: number; date: number };
type DatedBatch = { season: number; size: number; date: number };

async function getTmdbReleasedEpisodeCountFromSeasonDetails(
  tmdbId: number,
  seasons?: { season_number: number; episode_count?: number }[],
  scheduledAt?: number,
  postponed?: Doc<"shows">["postponedEpisodes"],
  verifiedTotal?: number,
  broadcastDay?: string,
) {
  const seasonNumbers = (seasons ?? [])
    .map((season) => season.season_number)
    .filter((seasonNumber) => Number.isFinite(seasonNumber) && seasonNumber > 0)
    .sort((a, b) => a - b);

  if (!seasonNumbers.length || seasonNumbers.length > 40) {
    return null;
  }
  if (verifiedTotal !== undefined && (new Set(seasonNumbers).size !== seasonNumbers.length ||
      seasons?.reduce((count, row) => row.season_number > 0 ? count + (row.episode_count ?? 0) : count, 0) !== verifiedTotal)) {
    return null;
  }

  const todayMs = startOfUtcDayMs(new Date());
  let releasedEpisodes = 0;
  let latestReleaseAt: number | undefined;
  let latestSingle: DatedEpisode | undefined;
  let latestBatch: DatedBatch | undefined;
  const laterDates: DatedEpisode[] = [];
  const recentDates: DatedEpisode[] = [];
  let streamingFinale = false;

  for (const seasonNumber of seasonNumbers) {
    const season = await getTmdbSeasonDetails(tmdbId, seasonNumber);
    if (verifiedTotal !== undefined &&
        (season.season_number !== seasonNumber ||
          season.episodes?.length !== seasons?.find(s => s.season_number === seasonNumber)?.episode_count)) return null;
    // Count only reviewed historical gaps. They have no release timestamp
    // and cannot become an upcoming, latest or timed episode.
    if (season.season_number === seasonNumber) {
      releasedEpisodes += reviewedUndatedEpisodes(tmdbId, season)?.size ?? 0;
    }
    if (tmdbId === DEXTER_FINALE.tmdbId &&
        matchesDexterFinaleSeason(tmdbId, season, broadcastDay)) streamingFinale = true;
    const episodes = season.episodes ?? [];
    if (seasonNumber === seasonNumbers[seasonNumbers.length - 1] && episodes.length > 1 &&
        episodes.every((e, i) => e.season_number === seasonNumber && e.episode_number === i + 1 &&
          parseTmdbAirDateMs(e.air_date) === todayMs)) {
      latestBatch = { season: seasonNumber, size: episodes.length, date: todayMs };
    }
    for (const episode of episodes) {
      const airDateMs = parseTmdbAirDateMs(episode.air_date);
      if (scheduledAt && airDateMs !== null && airDateMs > scheduledAt &&
          episode.season_number === seasonNumber && (episode.show_id == null || episode.show_id === tmdbId) &&
          Number.isSafeInteger(episode.episode_number) && episode.episode_number > 0) {
        laterDates.push({ season: seasonNumber, episode: episode.episode_number, date: airDateMs });
      }
      if (airDateMs !== null && airDateMs <= todayMs) {
        const held = postponed?.some(p => p.season === seasonNumber && p.episode === episode.episode_number);
        if ((airDateMs >= todayMs - 86400000 || held) && (episode.show_id == null || episode.show_id === tmdbId) &&
            Number.isSafeInteger(episode.episode_number) &&
            episode.episode_number > 0 && (episode.season_number == null || episode.season_number === seasonNumber)) {
          recentDates.push({ season: seasonNumber, episode: episode.episode_number, date: airDateMs });
        }
        releasedEpisodes++;
        if (latestReleaseAt === undefined || airDateMs > latestReleaseAt) {
          latestSingle = Number.isSafeInteger(episode.episode_number)
            ? { season: seasonNumber, episode: episode.episode_number, date: airDateMs } : undefined;
        } else if (airDateMs === latestReleaseAt) {
          latestSingle = undefined;
        }
        latestReleaseAt = Math.max(latestReleaseAt ?? 0, airDateMs);
      }
    }
  }

  return { releasedEpisodes, latestReleaseAt, latestSingle, latestBatch,
    ...(tmdbId === DEXTER_FINALE.tmdbId && { streamingFinale }),
    recentDates: recentDates.length ? recentDates : undefined,
    laterDates: laterDates.length ? laterDates : undefined };
}
const COMPLETED_SHOW_METADATA_REFRESH_MAX_CANDIDATES = 25;
const COMPLETED_SHOW_METADATA_REFRESH_CURSOR_KEY = "completed-show-refresh";
const COMPLETED_SHOW_RESUME_MAX_ROUNDS = 10;
const RELATION_INCLUDE_TYPES = new Set(["PREQUEL", "SEQUEL"]);

const showInput = {
  tmdbId: v.optional(v.number()),
  tvdbId: v.optional(v.number()),
  anilistId: v.optional(v.number()),
  malId: v.optional(v.number()),
  tvmazeId: v.optional(v.number()),
  imdbId: v.optional(v.string()),
  mediaType: v.union(v.literal("tv"), v.literal("anime"), v.literal("movie")),
  title: v.string(),
  titleLower: v.optional(v.string()),
  overview: v.optional(v.string()),
  posterUrl: v.optional(v.string()),
  backdropUrl: v.optional(v.string()),
  genres: v.optional(v.array(v.string())),
  status: v.optional(v.string()),
  totalEpisodes: v.optional(v.number()),
  releasedEpisodes: v.optional(v.number()),
  totalSeasons: v.optional(v.number()),
  episodeRuntime: v.optional(v.number()),
  rating: v.optional(v.number()),
  firstAired: v.optional(v.string()),
  anilistFormat: v.optional(v.string()),
  animeSeason: v.optional(v.string()),
  animeSeasonYear: v.optional(v.number()),
  rootAnilistId: v.optional(v.number()),
  relatedAnilistIds: v.optional(v.array(v.number())),
  lastRelationSyncAt: v.optional(v.number()),
  lastUpdated: v.number(),
};

const showLookupInput = {
  tmdbId: v.optional(v.number()),
  tvdbId: v.optional(v.number()),
  anilistId: v.optional(v.number()),
  malId: v.optional(v.number()),
  tvmazeId: v.optional(v.number()),
  mediaType: v.optional(v.union(v.literal("tv"), v.literal("anime"), v.literal("movie"))),
};

const rewatchSeasonLimits = v.array(v.object({ season: v.number(), maxEpisode: v.number() }));
const episodePosition = v.object({ season: v.number(), episode: v.number() });

const userShowStatusValidator = v.union(
  v.literal("watching"),
  v.literal("paused"),
  v.literal("dropped"),
  v.literal("completed"),
  v.literal("plan_to_watch")
);

type UserShowStatus =
  | "watching"
  | "paused"
  | "dropped"
  | "completed"
  | "plan_to_watch";

const animeHomeRelationModeValidator = v.union(
  v.literal("core_only"),
  v.literal("all_relations")
);

const animeCompletionBehaviorValidator = v.union(
  v.literal("ask_every_time"),
  v.literal("auto_open_next"),
  v.literal("auto_pause_others_keep_next")
);
const homePausedSectionModeValidator = v.union(
  v.literal("auto_paused_only"),
  v.literal("all_paused")
);
const watchlistAirtimeModeValidator = v.union(
  v.literal("same_day"),
  v.literal("after_airtime")
);
const homeFeedMediaFilterValidator = v.optional(
  v.union(v.literal("tv"), v.literal("anime"))
);

type AnimeHomeRelationMode = "core_only" | "all_relations";
type AnimeCompletionBehavior =
  | "ask_every_time"
  | "auto_open_next"
  | "auto_pause_others_keep_next";
type HomePausedSectionMode = "auto_paused_only" | "all_paused";
type WatchlistAirtimeMode = "same_day" | "after_airtime";
type HomeFeedMediaFilter = "tv" | "anime" | undefined;
type HomeFeedSection = "active" | "watching_with_others" | "paused" | "not_started";

const DEFAULT_ANIME_HOME_RELATION_MODE: AnimeHomeRelationMode = "core_only";
const DEFAULT_ANIME_COMPLETION_BEHAVIOR: AnimeCompletionBehavior = "ask_every_time";
const DEFAULT_HOME_PAUSED_SECTION_MODE: HomePausedSectionMode = "auto_paused_only";
const DEFAULT_WATCHLIST_AIRTIME_MODE: WatchlistAirtimeMode = "same_day";
function isAniListRateLimitError(error: unknown): error is { status: number } {
  return !!error && typeof error === "object" && "status" in error && error.status === 429;
}

function buildFeedProjectionFields(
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
  const homeSortAt = Math.max(
    lastWatchedAt,
    typeof newEpisodeSignalAt === "number" ? newEpisodeSignalAt : 0
  );

  return {
    userId: userShow.userId,
    showId: userShow.showId,
    userShowId: userShow._id,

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
    ...listingFields(show, userShow, homeSortAt),
    autoPausedAt: userShow.autoPausedAt,
    watchingWithOthers: userShow.watchingWithOthers,
    watchingWithNames: userShow.watchingWithNames,

    updatedAt: Date.now(),
  };
}

type BaseFeedProjectionFields = ReturnType<typeof buildFeedProjectionFields>;
type FeedProjectionFields = BaseFeedProjectionFields & {
  scheduleProjectionKey: string;
  scheduleProjectionUpdatedAt: number;
};

const FEED_PROJECTION_COMPARE_KEYS: Array<
  keyof Omit<FeedProjectionFields, "updatedAt">
> = [
  "userId",
  "showId",
  "userShowId",
  "title",
  "mediaType",
  "posterUrl",
  "backdropUrl",
  "tmdbId",
  "anilistId",
  "malId",
  "tvmazeId",
  "imdbId",
  "firstAired",
  "anilistFormat",
  "animeSeason",
  "animeSeasonYear",
  "totalEpisodes",
  "status",
  "isAutoTracked",
  "relationRootAnilistId",
  "watchedEpisodesCount",
  "remainingEpisodes",
  "listingProgress",
  "lastWatchedAt",
  "newEpisodeSignalAt",
  "homeSortAt",
  "autoPausedAt",
  "watchingWithOthers",
  "watchingWithNames",
  "scheduleProjectionKey",
  "scheduleProjectionUpdatedAt",
];

const SCHEDULE_PROJECTION_IDENTITY_KEYS: Array<keyof BaseFeedProjectionFields> = [
  "showId",
  "userShowId",
  "title",
  "mediaType",
  "tmdbId",
  "anilistId",
  "malId",
  "tvmazeId",
  "imdbId",
  "firstAired",
];

function hasFeedProjectionChanges(
  existing: Doc<"feedProjections">,
  fields: FeedProjectionFields
) {
  return FEED_PROJECTION_COMPARE_KEYS.some((key) => {
    if (key === "watchingWithNames") {
      return !areWatchingWithNamesEqual(existing.watchingWithNames, fields.watchingWithNames);
    }
    return existing[key] !== fields[key];
  });
}

function buildScheduleProjectionKey(fields: BaseFeedProjectionFields) {
  return JSON.stringify(
    SCHEDULE_PROJECTION_IDENTITY_KEYS.map((key) => fields[key] ?? null)
  );
}

function hasScheduleProjectionIdentityChanges(
  existing: Doc<"feedProjections">,
  fields: BaseFeedProjectionFields
) {
  return SCHEDULE_PROJECTION_IDENTITY_KEYS.some((key) => existing[key] !== fields[key]);
}

function withScheduleProjectionStamp(
  fields: BaseFeedProjectionFields,
  existing?: Doc<"feedProjections"> | null
): FeedProjectionFields {
  const scheduleProjectionKey = buildScheduleProjectionKey(fields);
  const identityChanged = existing
    ? hasScheduleProjectionIdentityChanges(existing, fields)
    : true;

  return {
    ...fields,
    scheduleProjectionKey,
    scheduleProjectionUpdatedAt: identityChanged
      ? fields.updatedAt
      : existing?.scheduleProjectionUpdatedAt ?? 0,
  };
}

async function upsertFeedProjectionForUserShowDoc(
  ctx: MutationCtx,
  userShow: Doc<"userShows">,
  show: Doc<"shows">,
  calendarChanged = false,
) {
  const existing = await ctx.db
    .query("feedProjections")
    .withIndex("by_userShow", (q) => q.eq("userShowId", userShow._id))
    .unique();

  const fields = withScheduleProjectionStamp(
    buildFeedProjectionFields(userShow, show),
    existing
  );
  if (calendarChanged) fields.scheduleProjectionUpdatedAt = Date.now();

  if (existing) {
    if (!calendarChanged && !hasFeedProjectionChanges(existing, fields)) {
      return false;
    }
    await ctx.db.patch(existing._id, fields);
    if (fields.mediaType !== "movie" && (
      existing.status !== fields.status ||
      existing.watchingWithOthers !== fields.watchingWithOthers ||
      existing.autoPausedAt !== fields.autoPausedAt ||
      (existing.watchedEpisodesCount === 0 && fields.watchedEpisodesCount > 0)
    )) {
      await refreshWatchlistPush(ctx, userShow.userId);
    }
    return true;
  }

  await ctx.db.insert("feedProjections", fields);
  if (fields.mediaType !== "movie") await refreshWatchlistPush(ctx, userShow.userId);
  return true;
}

async function upsertFeedProjectionForUserShow(
  ctx: MutationCtx,
  userShowId: Id<"userShows">
) {
  const userShow = await ctx.db.get(userShowId);
  if (!userShow) {
    return;
  }

  const show = await ctx.db.get(userShow.showId);
  if (!show) {
    return;
  }

  return upsertFeedProjectionForUserShowDoc(ctx, userShow, show);
}

async function deleteFeedProjectionForUserShow(
  ctx: MutationCtx,
  userShowId: Id<"userShows">
) {
  const existing = await ctx.db
    .query("feedProjections")
    .withIndex("by_userShow", (q) => q.eq("userShowId", userShowId))
    .unique();

  if (existing) {
    await ctx.db.delete(existing._id);
  }
}

export const rebuildFeedProjectionsForUser = internalMutation({
  args: {
    userId: v.id("users"),
    phase: v.union(v.literal("delete"), v.literal("create")),
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const safePageSize = Math.max(1, Math.min(args.pageSize ?? 256, 512));

    if (args.phase === "delete") {
      const existing = await ctx.db
        .query("feedProjections")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .take(safePageSize);

      for (const row of existing) {
        await ctx.db.delete(row._id);
      }

      return {
        deleted: existing.length,
        created: 0,
        nextCursor: null,
        isDone: existing.length < safePageSize,
      };
    }

    const page = await ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .paginate({
        numItems: safePageSize,
        cursor: args.cursor ?? null,
      });

    let created = 0;
    for (const userShow of page.page) {
      await upsertFeedProjectionForUserShow(ctx, userShow._id);
      created += 1;
    }

    return {
      deleted: 0,
      created,
      nextCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const refreshProjectionForUserShow = internalMutation({
  args: {
    userShowId: v.id("userShows"),
  },
  handler: async (ctx, args) => {
    const updated = await upsertFeedProjectionForUserShow(ctx, args.userShowId);
    return { updated: updated === true };
  },
});

export const refreshProjectionsForShow = internalMutation({
  args: {
    showId: v.id("shows"),
    cursor: v.optional(v.string()),
    // The shared calendar lost a row. Stop using each viewer's saved copy.
    invalidateScheduleProjection: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const show = await ctx.db.get(args.showId);
    if (!show) {
      return { updated: 0, nextCursor: null, isDone: true };
    }

    const BATCH_SIZE = 512;
    const page = await ctx.db
      .query("userShows")
      .withIndex("by_showId", (q) => q.eq("showId", args.showId))
      .paginate({ numItems: BATCH_SIZE, cursor: args.cursor ?? null });

    let updated = 0;
    for (const userShow of page.page) {
      const projectionUpdated = await upsertFeedProjectionForUserShowDoc(
        ctx,
        userShow,
        show,
        args.invalidateScheduleProjection,
      );
      if (projectionUpdated) {
        updated += 1;
      }
    }

    return {
      updated,
      nextCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const runRefreshProjectionsForShow = internalAction({
  args: {
    showId: v.id("shows"),
    invalidateScheduleProjection: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    let cursor: string | undefined;
    let isDone = false;
    let totalUpdated = 0;
    let rounds = 0;

    while (!isDone) {
      const batch: {
        updated: number;
        nextCursor: string | null;
        isDone: boolean;
      } = await ctx.runMutation(internal.shows.refreshProjectionsForShow, {
        ...args,
        cursor,
      });

      totalUpdated += batch.updated;
      cursor = batch.nextCursor ?? undefined;
      isDone = batch.isDone;
      rounds += 1;
    }

    return { totalUpdated, rounds };
  },
});

export const resumeCompletedUserShowsForNewReleasedEpisodes = internalMutation({
  args: {
    showId: v.id("shows"),
    releasedEpisodeCount: v.union(v.number(), v.null()),
    latestReleaseAt: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const show = await ctx.db.get(args.showId);
    if (!show) {
      return {
        scanned: 0,
        resumed: 0,
        projectionsUpdated: 0,
        skippedFutureOnly: 0,
        skippedUnchanged: 0,
        nextCursor: null,
        isDone: true,
      };
    }

    const page = await ctx.db
      .query("userShows")
      .withIndex("by_showId", (q) => q.eq("showId", args.showId))
      .paginate({
        numItems: COMPLETED_SHOW_RESUME_BATCH_SIZE,
        cursor: args.cursor ?? null,
      });

    let scanned = 0;
    let resumed = 0;
    let projectionsUpdated = 0;
    let skippedFutureOnly = 0;
    let skippedUnchanged = 0;
    const now = Date.now();
    // A correction can land after the refresh commits or between resume pages.
    // Only resume for episodes still released in this mutation's snapshot.
    const currentCount = getReleasedEpisodeCountForResume(show);
    const releasedEpisodeCount =
      typeof args.releasedEpisodeCount === "number" && currentCount !== null
        ? Math.min(currentCount, Math.max(0, Math.floor(args.releasedEpisodeCount)))
        : null;

    // An intervening correction may have removed the very episode that
    // supplied the timestamp, leaving only an older unwatched backlog.
    const latestReleaseAt = releasedEpisodeCount === args.releasedEpisodeCount
      ? args.latestReleaseAt : undefined;

    for (const userShow of page.page) {
      scanned += 1;

      const shouldCheckForResume =
        userShow.status === "completed" ||
        (userShow.status === "paused" &&
          typeof userShow.autoPausedAt === "number");

      if (shouldCheckForResume) {
        if (releasedEpisodeCount === null) {
          skippedFutureOnly += 1;
        } else if (!shouldResumeForNewContent(userShow, show, releasedEpisodeCount, latestReleaseAt, now)) {
          skippedUnchanged += 1;
        } else {
          const watchedEpisodesCount = Math.max(
            0,
            Math.floor(userShow.watchedEpisodesCount ?? 0)
          );
          const nextStatus: UserShowStatus =
            watchedEpisodesCount > 0 ? "watching" : "plan_to_watch";

          await ctx.db.patch(userShow._id, {
            status: nextStatus,
            completedAt: undefined,
            autoPausedAt: undefined,
            droppedAt: undefined,
            statusChangedAt: now,
          });
          const projectionUserShow = {
            ...userShow,
            status: nextStatus,
            completedAt: undefined,
            autoPausedAt: undefined,
            droppedAt: undefined,
            statusChangedAt: now,
          };
          const projectionUpdated = await upsertFeedProjectionForUserShowDoc(
            ctx,
            projectionUserShow,
            show
          );
          if (projectionUpdated) {
            projectionsUpdated += 1;
          }
          resumed += 1;
        }
      }
    }

    return {
      scanned,
      resumed,
      projectionsUpdated,
      skippedFutureOnly,
      skippedUnchanged,
      nextCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const runResumeCompletedUserShowsForNewReleasedEpisodes = internalAction({
  args: {
    showId: v.id("shows"),
    releasedEpisodeCount: v.union(v.number(), v.null()),
    latestReleaseAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const releasedEpisodeCount =
      typeof args.releasedEpisodeCount === "number"
        ? Math.max(0, Math.floor(args.releasedEpisodeCount))
        : null;

    if (releasedEpisodeCount === null) {
      return {
        scanned: 0,
        resumed: 0,
        projectionsUpdated: 0,
        skippedFutureOnly: 0,
        skippedUnchanged: 0,
        rounds: 0,
      };
    }

    let cursor: string | undefined;
    let isDone = false;
    let scanned = 0;
    let resumed = 0;
    let projectionsUpdated = 0;
    let skippedFutureOnly = 0;
    let skippedUnchanged = 0;
    let rounds = 0;

    while (!isDone && rounds < COMPLETED_SHOW_RESUME_MAX_ROUNDS) {
      const batch: {
        scanned: number;
        resumed: number;
        projectionsUpdated: number;
        skippedFutureOnly: number;
        skippedUnchanged: number;
        nextCursor: string | null;
        isDone: boolean;
      } = await ctx.runMutation(
        internal.shows.resumeCompletedUserShowsForNewReleasedEpisodes,
        {
          showId: args.showId,
          releasedEpisodeCount,
          latestReleaseAt: args.latestReleaseAt,
          cursor,
        }
      );

      scanned += batch.scanned;
      resumed += batch.resumed;
      projectionsUpdated += batch.projectionsUpdated;
      skippedFutureOnly += batch.skippedFutureOnly;
      skippedUnchanged += batch.skippedUnchanged;
      cursor = batch.nextCursor ?? undefined;
      isDone = batch.isDone;
      rounds += 1;
    }

    if (!isDone) {
      console.warn("Completed show resume stopped at round cap", {
        showId: args.showId,
        rounds,
        scanned,
      });
    }

    return { scanned, resumed, projectionsUpdated, skippedFutureOnly, skippedUnchanged, rounds };
  },
});

export const getCompletedUserShowsForMetadataRefresh = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const safePageSize = Math.max(
      1,
      Math.min(
        args.pageSize ?? COMPLETED_SHOW_METADATA_REFRESH_PAGE_SIZE,
        COMPLETED_SHOW_METADATA_REFRESH_PAGE_SIZE
      )
    );
    const completedShowsQuery = () =>
      ctx.db
        .query("userShows")
        .withIndex("by_status_last_watched", (q) => q.eq("status", "completed"));

    let page;
    try {
      page = await completedShowsQuery().paginate({
        numItems: safePageSize,
        cursor: args.cursor ?? null,
      });
    } catch (error) {
      if (!args.cursor || !(error instanceof Error) || !error.message.includes("Failed to parse cursor")) {
        throw error;
      }

      console.warn("Resetting stale completed-show metadata refresh cursor", {
        cursor: args.cursor,
      });
      page = await completedShowsQuery().paginate({
        numItems: safePageSize,
        cursor: null,
      });
    }

    return {
      scanned: page.page.length,
      showIds: page.page
        .filter((userShow) => userShow.mediaType !== "movie")
        .map((userShow) => userShow.showId),
      nextCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const getMaintenanceCursor = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("maintenanceState")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .collect();
    const latest = rows.reduce<Doc<"maintenanceState"> | null>(
      (selected, row) =>
        selected === null || row.updatedAt > selected.updatedAt ? row : selected,
      null
    );
    return latest?.cursor ?? null;
  },
});

export const setMaintenanceCursor = internalMutation({
  args: {
    key: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const existingRows = await ctx.db
      .query("maintenanceState")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .collect();
    const existing = existingRows.reduce<Doc<"maintenanceState"> | null>(
      (selected, row) =>
        selected === null || row.updatedAt > selected.updatedAt ? row : selected,
      null
    );
    const patch = {
      cursor: args.cursor ?? undefined,
      updatedAt: Date.now(),
    };

    if (existing) {
      await ctx.db.patch(existing._id, patch);
      for (const duplicate of existingRows) {
        if (duplicate._id === existing._id) {
          continue;
        }
        await ctx.db.delete(duplicate._id);
      }
      return existing._id;
    }

    return ctx.db.insert("maintenanceState", {
      key: args.key,
      ...patch,
    });
  },
});

export const refreshCompletedShowsForNewEpisodes = internalAction({
  args: {},
  handler: async (ctx): Promise<{
    scannedUserShows: number;
    candidateShows: number;
    attemptedRefreshes: number;
    refreshedShows: number;
    resumedUserShows: number;
    skippedFresh: number;
    skippedUnsupported: number;
    failedRefreshes: number;
  }> => {
    let cursor =
      (await ctx.runQuery(internal.shows.getMaintenanceCursor, {
        key: COMPLETED_SHOW_METADATA_REFRESH_CURSOR_KEY,
      })) ?? undefined;
    let isDone = false;
    let scannedUserShows = 0;
    const candidateShowIds: Id<"shows">[] = [];
    const seenShowIds = new Set<string>();

    while (
      !isDone &&
      scannedUserShows < COMPLETED_SHOW_METADATA_REFRESH_MAX_SCANNED &&
      candidateShowIds.length < COMPLETED_SHOW_METADATA_REFRESH_MAX_CANDIDATES
    ) {
      const page: {
        scanned: number;
        showIds: Array<Id<"shows">>;
        nextCursor: string | null;
        isDone: boolean;
      } = await ctx.runQuery(internal.shows.getCompletedUserShowsForMetadataRefresh, {
        cursor,
        pageSize: COMPLETED_SHOW_METADATA_REFRESH_PAGE_SIZE,
      });

      scannedUserShows += page.scanned;
      for (const showId of page.showIds) {
        if (candidateShowIds.length >= COMPLETED_SHOW_METADATA_REFRESH_MAX_CANDIDATES) {
          break;
        }
        const showIdKey = String(showId);
        if (seenShowIds.has(showIdKey)) {
          continue;
        }
        seenShowIds.add(showIdKey);
        candidateShowIds.push(showId);
      }

      cursor = page.nextCursor ?? undefined;
      isDone = page.isDone;
    }

    let attemptedRefreshes = 0;
    let refreshedShows = 0;
    let resumedUserShows = 0;
    let skippedFresh = 0;
    let skippedUnsupported = 0;
    let failedRefreshes = 0;

    for (const showId of candidateShowIds) {
      const show = await ctx.runQuery(internal.shows.getShowById, { showId });
      if (!show || show.mediaType === "movie") {
        skippedUnsupported += 1;
        continue;
      }

      attemptedRefreshes += 1;
      try {
        const result = await refreshShowMetadataAndRepairTracking(ctx, showId, {
          skipBroadAggregateRepair: true,
        });

        if (result.refreshed) {
          refreshedShows += 1;
          resumedUserShows += result.resumedUserShows;
        } else if (result.reason === "throttled") {
          skippedFresh += 1;
        } else if (result.reason === "unsupported_show_source") {
          skippedUnsupported += 1;
        }
      } catch (error) {
        failedRefreshes += 1;
        console.error("Completed show metadata refresh failed", {
          showId,
          message: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    await ctx.runMutation(internal.shows.setMaintenanceCursor, {
      key: COMPLETED_SHOW_METADATA_REFRESH_CURSOR_KEY,
      cursor: cursor ?? null,
    });

    return {
      scannedUserShows,
      candidateShows: candidateShowIds.length,
      attemptedRefreshes,
      refreshedShows,
      resumedUserShows,
      skippedFresh,
      skippedUnsupported,
      failedRefreshes,
    };
  },
});

const projectionSeasonMonthOffsetByName: Record<string, number> = {
  WINTER: 0,
  SPRING: 3,
  SUMMER: 6,
  FALL: 9,
};

const projectionMainlineFormats = new Set(["TV", "TV_SHORT"]);

const projectionFormatWeightByType: Record<string, number> = {
  TV: 0,
  TV_SHORT: 1,
  MOVIE: 2,
  ONA: 3,
  OVA: 4,
  SPECIAL: 5,
  MUSIC: 6,
};

type ProjectionFeedEntry = {
  title: string;
  firstAired: string | null;
  animeSeason: string | null;
  animeSeasonYear: number | null;
  anilistFormat: string | null;
  anilistId: number | null;
  malId: number | null;
};

function getProjectionChronologyValue(
  entry: Pick<ProjectionFeedEntry, "firstAired" | "animeSeason" | "animeSeasonYear">
) {
  const firstAired = entry.firstAired?.trim();
  if (firstAired) {
    const match = firstAired.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const asDate = Date.UTC(
        Number.parseInt(match[1], 10),
        Number.parseInt(match[2], 10) - 1,
        Number.parseInt(match[3], 10)
      );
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
    const monthOffset = projectionSeasonMonthOffsetByName[season] ?? 0;
    return Date.UTC(entry.animeSeasonYear, monthOffset, 1);
  }

  return Number.MAX_SAFE_INTEGER;
}

function getProjectionFormatWeight(entry: Pick<ProjectionFeedEntry, "anilistFormat">) {
  const format = entry.anilistFormat?.toUpperCase();
  if (!format) {
    return 99;
  }
  return projectionFormatWeightByType[format] ?? 99;
}

function isProjectionMainlineAnime(entry: Pick<ProjectionFeedEntry, "anilistFormat">) {
  const format = entry.anilistFormat?.toUpperCase();
  if (!format) {
    return true;
  }
  return projectionMainlineFormats.has(format);
}

function sortProjectionAnimeCandidates(a: ProjectionFeedEntry, b: ProjectionFeedEntry) {
  const chronologyA = getProjectionChronologyValue(a);
  const chronologyB = getProjectionChronologyValue(b);
  if (chronologyA !== chronologyB) {
    return chronologyA - chronologyB;
  }

  const formatA = getProjectionFormatWeight(a);
  const formatB = getProjectionFormatWeight(b);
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

type WatchlistEntryLike = {
  mediaType: "tv" | "anime" | "movie";
  status: UserShowStatus;
  watchedEpisodes: number;
  remainingEpisodes: number | null;
  lastWatchedAt?: number | null;
  newEpisodeSignalAt?: number | null;
  autoPausedAt?: number | null;
};

function hasAvailableScheduleSignal(
  entry: Pick<
    WatchlistEntryLike,
    "status" | "lastWatchedAt" | "newEpisodeSignalAt"
  >
) {
  return (
    (entry.status === "watching" || entry.status === "completed") &&
    typeof entry.newEpisodeSignalAt === "number" &&
    entry.newEpisodeSignalAt > (entry.lastWatchedAt ?? 0)
  );
}

function isCompletedWatchlistEntry(
  entry: Pick<
    WatchlistEntryLike,
    "mediaType" | "status" | "remainingEpisodes" | "lastWatchedAt" | "newEpisodeSignalAt"
  >
) {
  if (entry.status === "completed" && hasAvailableScheduleSignal(entry)) {
    return false;
  }

  if (entry.status === "completed") {
    return true;
  }

  if (entry.status === "watching" && hasAvailableScheduleSignal(entry)) {
    return false;
  }

  if (entry.status === "plan_to_watch") {
    return false;
  }

  return (
    typeof entry.remainingEpisodes === "number" && entry.remainingEpisodes <= 0
  );
}

function hasWatchlistProgress(entry: Pick<WatchlistEntryLike, "watchedEpisodes">) {
  return entry.watchedEpisodes > 0;
}

function shouldShowHomeFeedWatchlistEntry(
  entry: Pick<
    WatchlistEntryLike,
    | "mediaType"
    | "status"
    | "watchedEpisodes"
    | "remainingEpisodes"
    | "lastWatchedAt"
    | "newEpisodeSignalAt"
  >
) {
  return (
    isHomeFeedDisplayableEntry(entry) &&
    (hasWatchlistProgress(entry) || entry.status === "watching")
  );
}

function isHomeFeedPausedSectionEntry(
  entry: Pick<
    WatchlistEntryLike,
    "status" | "watchedEpisodes" | "remainingEpisodes" | "autoPausedAt"
  >,
  pausedSectionMode: HomePausedSectionMode
) {
  if (entry.status !== "paused") {
    return false;
  }

  const isAutoPaused = typeof entry.autoPausedAt === "number";
  const hasReleasedBacklog =
    typeof entry.remainingEpisodes === "number" &&
    entry.remainingEpisodes > 0 &&
    hasWatchlistProgress(entry);

  if (pausedSectionMode === "all_paused") {
    return !isAutoPaused || hasReleasedBacklog;
  }

  return isAutoPaused && hasReleasedBacklog;
}

function isHomeFeedNotStartedSectionEntry(
  entry: Pick<
    WatchlistEntryLike,
    "status" | "watchedEpisodes"
  >
) {
  return entry.status === "plan_to_watch" && !hasWatchlistProgress(entry);
}

type AnimeFranchiseSelectionEntry = ProjectionFeedEntry &
  WatchlistEntryLike & {
    isAutoTracked: boolean;
    lastWatchedAt: number;
  };

type AnimeFranchiseProgressEntry = AnimeFranchiseSelectionEntry & {
  autoPausedAt: number | null;
  userShowId: Id<"userShows">;
};

function canAdvanceFromCompletedWatchlistEntry(
  entry: Pick<
    WatchlistEntryLike,
    "mediaType" | "status" | "remainingEpisodes" | "lastWatchedAt" | "newEpisodeSignalAt"
  >
) {
  return !isCompletedWatchlistEntry(entry) && entry.status !== "dropped";
}

function selectAnimeFranchiseRepresentative<T extends AnimeFranchiseSelectionEntry>(
  entries: T[],
  options: {
    isMainlineEntry: (entry: T) => boolean;
    preferMainlineOnly: boolean;
    sortEntries: (a: T, b: T) => number;
  }
): { entry: T; lastActivityAt: number } | null {
  if (entries.length === 0) {
    return null;
  }

  const mainlineEntries = entries.filter((entry) => options.isMainlineEntry(entry));
  const timeline =
    options.preferMainlineOnly && mainlineEntries.length > 0 ? mainlineEntries : entries;
  const orderedTimeline = [...timeline].sort(options.sortEntries);

  if (orderedTimeline.length === 0) {
    return null;
  }

  let anchorIndex = -1;
  for (let index = orderedTimeline.length - 1; index >= 0; index -= 1) {
    const entry = orderedTimeline[index];
    if (hasWatchlistProgress(entry) || isCompletedWatchlistEntry(entry)) {
      anchorIndex = index;
      break;
    }
  }

  if (anchorIndex >= 0) {
    const anchor = orderedTimeline[anchorIndex];
    if (!isCompletedWatchlistEntry(anchor)) {
      return { entry: anchor, lastActivityAt: anchor.lastWatchedAt };
    }

    const nextEntry = orderedTimeline
      .slice(anchorIndex + 1)
      .find((entry) => canAdvanceFromCompletedWatchlistEntry(entry));

    if (nextEntry) {
      return { entry: nextEntry, lastActivityAt: anchor.lastWatchedAt };
    }
  }

  const manualCandidates = orderedTimeline.filter(
    (entry) => canAdvanceFromCompletedWatchlistEntry(entry) && !entry.isAutoTracked
  );
  if (manualCandidates.length > 0) {
    const [selectedEntry] = [...manualCandidates].sort((a, b) => {
      if (a.lastWatchedAt !== b.lastWatchedAt) {
        return b.lastWatchedAt - a.lastWatchedAt;
      }
      return options.sortEntries(a, b);
    });

    return { entry: selectedEntry, lastActivityAt: selectedEntry.lastWatchedAt };
  }

  const fallbackEntry = orderedTimeline.find((entry) =>
    canAdvanceFromCompletedWatchlistEntry(entry)
  );

  return fallbackEntry
    ? { entry: fallbackEntry, lastActivityAt: fallbackEntry.lastWatchedAt }
    : null;
}

function isHomeFeedDisplayableEntry(
  entry: Pick<
    WatchlistEntryLike,
    "mediaType" | "status" | "remainingEpisodes" | "lastWatchedAt" | "newEpisodeSignalAt"
  >
) {
  return (
    (entry.remainingEpisodes != null || hasAvailableScheduleSignal(entry)) &&
    entry.status !== "paused" &&
    entry.status !== "dropped" &&
    !isCompletedWatchlistEntry(entry)
  );
}

function selectHomeAnimeFranchiseRepresentative<T extends AnimeFranchiseSelectionEntry>(
  entries: T[],
  options: {
    isMainlineEntry: (entry: T) => boolean;
    pausedSectionMode: HomePausedSectionMode;
    preferMainlineOnly: boolean;
    sortEntries: (a: T, b: T) => number;
  }
): { entry: T; lastActivityAt: number } | null {
  if (entries.length === 0) {
    return null;
  }

  const mainlineEntries = entries.filter((entry) => options.isMainlineEntry(entry));
  const timeline =
    options.preferMainlineOnly && mainlineEntries.length > 0 ? mainlineEntries : entries;
  const orderedTimeline = [...timeline].sort(options.sortEntries);

  if (orderedTimeline.length === 0) {
    return null;
  }

  const activeProgressEntries = orderedTimeline.filter(
    (entry) => isHomeFeedDisplayableEntry(entry) && hasWatchlistProgress(entry)
  );
  if (activeProgressEntries.length > 0) {
    const entry = activeProgressEntries[activeProgressEntries.length - 1];
    return { entry, lastActivityAt: entry.lastWatchedAt };
  }

  let completedAnchorIndex = -1;
  for (let index = orderedTimeline.length - 1; index >= 0; index -= 1) {
    if (isCompletedWatchlistEntry(orderedTimeline[index])) {
      completedAnchorIndex = index;
      break;
    }
  }

  if (completedAnchorIndex >= 0) {
    const completedAnchor = orderedTimeline[completedAnchorIndex];
    const nextEntry = orderedTimeline.slice(completedAnchorIndex + 1).find(
      (entry) => isHomeFeedDisplayableEntry(entry) && (entry.isAutoTracked || hasWatchlistProgress(entry))
    );

    if (nextEntry) {
      return { entry: nextEntry, lastActivityAt: completedAnchor.lastWatchedAt };
    }
  }

  const hasManualWatchlistDisplayable = orderedTimeline.some(
    (entry) => shouldShowHomeFeedWatchlistEntry(entry) && !entry.isAutoTracked
  );
  const autoTrackedDisplayable = hasManualWatchlistDisplayable
    ? undefined
    : orderedTimeline.find(
        (entry) => isHomeFeedDisplayableEntry(entry) && entry.isAutoTracked
      );
  if (autoTrackedDisplayable) {
    return {
      entry: autoTrackedDisplayable,
      lastActivityAt: autoTrackedDisplayable.lastWatchedAt,
    };
  }

  const displayableEntry = orderedTimeline.find((entry) =>
    shouldShowHomeFeedWatchlistEntry(entry)
  );
  if (displayableEntry) {
    return {
      entry: displayableEntry,
      lastActivityAt: displayableEntry.lastWatchedAt,
    };
  }

  const pausedSectionDisplayable = orderedTimeline
    .filter((entry) => isHomeFeedPausedSectionEntry(entry, options.pausedSectionMode))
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

      if (a.lastWatchedAt !== b.lastWatchedAt) {
        return b.lastWatchedAt - a.lastWatchedAt;
      }

      return options.sortEntries(a, b);
    })[0];
  if (pausedSectionDisplayable) {
    return {
      entry: pausedSectionDisplayable,
      lastActivityAt: pausedSectionDisplayable.lastWatchedAt,
    };
  }

  const notStartedDisplayable = orderedTimeline
    .filter((entry) => isHomeFeedNotStartedSectionEntry(entry))
    .sort((a, b) => {
      if (a.lastWatchedAt !== b.lastWatchedAt) {
        return b.lastWatchedAt - a.lastWatchedAt;
      }

      return options.sortEntries(a, b);
    })[0];
  if (notStartedDisplayable) {
    return {
      entry: notStartedDisplayable,
      lastActivityAt: notStartedDisplayable.lastWatchedAt,
    };
  }

  return null;
}

function findNextMainlineAnimeEntryToActivate<T extends AnimeFranchiseProgressEntry>(
  entries: T[],
  sortEntries: (a: T, b: T) => number,
  isMainlineEntry: (entry: T) => boolean
) {
  const orderedMainline = [...entries].filter(isMainlineEntry).sort(sortEntries);

  let completedAnchorIndex = -1;
  for (let index = orderedMainline.length - 1; index >= 0; index -= 1) {
    if (isCompletedWatchlistEntry(orderedMainline[index])) {
      completedAnchorIndex = index;
      break;
    }
  }

  if (completedAnchorIndex < 0) {
    return null;
  }

  return (
    orderedMainline
      .slice(completedAnchorIndex + 1)
      .find(
        (entry) =>
          !isCompletedWatchlistEntry(entry) &&
          entry.status !== "dropped" &&
          (entry.status !== "paused" || entry.autoPausedAt !== null)
      ) ??
    null
  );
}

function getExternalShowIdFromProjection(p: {
  mediaType: string;
  tmdbId?: number;
  anilistId?: number;
  malId?: number;
  tvmazeId?: number;
  imdbId?: string;
}) {
  if (p.mediaType === "anime") {
    if (typeof p.anilistId === "number") {
      return `anilist:anime:${p.anilistId}`;
    }
    if (typeof p.malId === "number") {
      return `jikan:anime:${p.malId}`;
    }
  }
  if (typeof p.tmdbId === "number") {
    return `tmdb:${p.mediaType}:${p.tmdbId}`;
  }
  if (typeof p.tvmazeId === "number") {
    return `tvmaze:tv:${p.tvmazeId}`;
  }
  if (typeof p.imdbId === "string") {
    return `imdb:${p.mediaType}:${p.imdbId}`;
  }
  return null;
}

type HomeFeedProjectionItem = {
  id: string;
  title: string;
  mediaType: "tv" | "anime" | "movie";
  posterUrl: string | null;
  backdropUrl: string | null;
  overview: string | null;
  firstAired: string | null;
  tmdbId: number | null;
  anilistId: number | null;
  malId: number | null;
  tvmazeId: number | null;
  imdbId: string | null;
  status: UserShowStatus;
  isAutoTracked: boolean;
  trackingState: "not_started" | "in_progress" | "upcoming" | "tba";
  relationRootAnilistId: number | null;
  anilistFormat: string | null;
  animeSeason: string | null;
  animeSeasonYear: number | null;
  watchedEpisodes: number;
  totalEpisodes: number | null;
  remainingEpisodes: number | null;
  progressPercent: number | null;
  lastWatchedAt: number;
  newEpisodeSignalAt: number | null;
  homeSortAt: number;
  autoPausedAt: number | null;
  watchingWithOthers: boolean;
  watchingWithNames: string[];
};

function getWatchableProjectionTotalEpisodes(args: {
  watchedEpisodes: number;
  totalEpisodes: number | null;
  remainingEpisodes: number | null;
}) {
  if (typeof args.remainingEpisodes !== "number") {
    return args.totalEpisodes;
  }

  const watchableTotal = args.watchedEpisodes + args.remainingEpisodes;
  if (watchableTotal <= 0) {
    return args.totalEpisodes;
  }

  return typeof args.totalEpisodes === "number"
    ? Math.min(args.totalEpisodes, watchableTotal)
    : watchableTotal;
}

function hydrateHomeFeedProjection(
  projection: Doc<"feedProjections">
): HomeFeedProjectionItem | null {
  const externalId = getExternalShowIdFromProjection(projection);
  if (!externalId) {
    return null;
  }

  const watchedCount = projection.watchedEpisodesCount;
  const totalEpisodes = projection.totalEpisodes ?? null;
  const remainingEpisodes = projection.remainingEpisodes ?? null;
  const watchableTotalEpisodes = getWatchableProjectionTotalEpisodes({
    watchedEpisodes: watchedCount,
    totalEpisodes,
    remainingEpisodes,
  });

  const progressPercent =
    watchableTotalEpisodes && watchableTotalEpisodes > 0
      ? Math.min(100, Math.round((watchedCount / watchableTotalEpisodes) * 100))
      : null;

  const trackingState =
    watchableTotalEpisodes === null
      ? watchedCount > 0
        ? "in_progress"
        : "tba"
      : watchedCount === 0
        ? "not_started"
        : "in_progress";

  return {
    id: externalId,
    title: projection.title,
    mediaType: projection.mediaType,
    posterUrl: projection.posterUrl ?? null,
    backdropUrl: projection.backdropUrl ?? null,
    overview: null,
    firstAired: projection.firstAired ?? null,
    tmdbId: projection.tmdbId ?? null,
    anilistId: projection.anilistId ?? null,
    malId: projection.malId ?? null,
    tvmazeId: projection.tvmazeId ?? null,
    imdbId: projection.imdbId ?? null,
    status: projection.status,
    isAutoTracked: projection.isAutoTracked ?? false,
    trackingState,
    relationRootAnilistId: projection.relationRootAnilistId ?? null,
    anilistFormat: projection.anilistFormat ?? null,
    animeSeason: projection.animeSeason ?? null,
    animeSeasonYear: projection.animeSeasonYear ?? null,
    watchedEpisodes: watchedCount,
    totalEpisodes: watchableTotalEpisodes,
    remainingEpisodes,
    progressPercent,
    lastWatchedAt: projection.lastWatchedAt,
    newEpisodeSignalAt: projection.newEpisodeSignalAt ?? null,
    homeSortAt:
      projection.homeSortAt ??
      Math.max(
        projection.lastWatchedAt,
        typeof projection.newEpisodeSignalAt === "number"
          ? projection.newEpisodeSignalAt
          : 0
      ),
    autoPausedAt: projection.autoPausedAt ?? null,
    watchingWithOthers: projection.watchingWithOthers ?? false,
    watchingWithNames: projection.watchingWithNames ?? [],
  };
}

function serializeHomeFeedItems(items: HomeFeedProjectionItem[]) {
  return items.map(
    ({
      relationRootAnilistId: _relationRootAnilistId,
      anilistFormat: _anilistFormat,
      animeSeason: _animeSeason,
      animeSeasonYear: _animeSeasonYear,
      ...rest
    }) => rest
  );
}

function selectHomeFeedItemsFromProjections(args: {
  includeListings?: boolean;
  projections: Doc<"feedProjections">[];
  globalRelationMode: AnimeHomeRelationMode;
  pausedSectionMode: HomePausedSectionMode;
  relationModeByRoot: Map<number, AnimeHomeRelationMode>;
  section?: HomeFeedSection;
  limit: number;
}) {
  const hydrated: HomeFeedProjectionItem[] = [];
  for (const projection of args.projections) {
    const item = hydrateHomeFeedProjection(withListedEpisodes(projection, !!args.includeListings));
    if (item) {
      hydrated.push(item);
    }
  }

  const matchesSection = (entry: HomeFeedProjectionItem) => {
    if (args.section === "active") {
      return shouldShowHomeFeedWatchlistEntry(entry) && !entry.watchingWithOthers;
    }
    if (args.section === "watching_with_others") {
      return entry.watchingWithOthers && entry.status === "watching" && hasWatchlistProgress(entry);
    }
    if (args.section === "paused") {
      return isHomeFeedPausedSectionEntry(entry, args.pausedSectionMode);
    }
    if (args.section === "not_started") {
      return isHomeFeedNotStartedSectionEntry(entry);
    }
    return true;
  };

  const groupedAnime = new Map<string, HomeFeedProjectionItem[]>();
  const selectedEntries: HomeFeedProjectionItem[] = [];

  for (const item of hydrated) {
    if (item.mediaType !== "anime") {
      if (
        (shouldShowHomeFeedWatchlistEntry(item) && !item.watchingWithOthers) ||
        (item.watchingWithOthers && item.status === "watching") ||
        isHomeFeedPausedSectionEntry(item, args.pausedSectionMode) ||
        isHomeFeedNotStartedSectionEntry(item)
      ) {
        selectedEntries.push(item);
      }
      continue;
    }

    const groupKey =
      typeof item.relationRootAnilistId === "number"
        ? `root:${item.relationRootAnilistId}`
        : typeof item.anilistId === "number"
          ? `anilist:${item.anilistId}`
          : typeof item.malId === "number"
            ? `mal:${item.malId}`
            : `show:${item.id}`;

    const group = groupedAnime.get(groupKey) ?? [];
    group.push(item);
    groupedAnime.set(groupKey, group);
  }

  for (const entries of groupedAnime.values()) {
    const relationRootAnilistId =
      typeof entries[0]?.relationRootAnilistId === "number"
        ? entries[0].relationRootAnilistId
        : null;
    const effectiveRelationMode =
      relationRootAnilistId !== null
        ? args.relationModeByRoot.get(relationRootAnilistId) ?? args.globalRelationMode
        : args.globalRelationMode;
    const sectionEntries = entries.filter(matchesSection);

    const selected = selectHomeAnimeFranchiseRepresentative(sectionEntries, {
      isMainlineEntry: isProjectionMainlineAnime,
      pausedSectionMode: args.pausedSectionMode,
      preferMainlineOnly: effectiveRelationMode === "core_only",
      sortEntries: sortProjectionAnimeCandidates,
    });

    if (!selected) {
      continue;
    }

    selectedEntries.push({
      ...selected.entry,
      lastWatchedAt: selected.lastActivityAt,
      homeSortAt: Math.max(selected.entry.homeSortAt, selected.lastActivityAt),
    });
  }

  const sortSection = (a: HomeFeedProjectionItem, b: HomeFeedProjectionItem) => {
    if (args.section === "paused") {
      const autoPausedDelta =
        Number(typeof b.autoPausedAt === "number") - Number(typeof a.autoPausedAt === "number");
      if (autoPausedDelta !== 0) {
        return autoPausedDelta;
      }

      const pausedAtDelta = (b.autoPausedAt ?? 0) - (a.autoPausedAt ?? 0);
      if (pausedAtDelta !== 0) {
        return pausedAtDelta;
      }
    }

    return b.homeSortAt - a.homeSortAt;
  };

  return selectedEntries
    .filter(matchesSection)
    .sort(sortSection)
    .slice(0, args.limit);
}

async function getHomeFeedSettings(
  ctx: QueryCtx,
  userId: Id<"users">,
  options: { includeFranchiseSettings?: boolean } = {}
) {
  const includeFranchiseSettings = options.includeFranchiseSettings ?? true;
  const [homeSettings, franchiseSettings] = await Promise.all([
    ctx.db
      .query("userAnimeHomeSettings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique(),
    includeFranchiseSettings
      ? ctx.db
          .query("userAnimeFranchiseSettings")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .take(200)
      : Promise.resolve([]),
  ]);

  const globalRelationMode =
    (homeSettings?.relationMode as AnimeHomeRelationMode | undefined) ??
    DEFAULT_ANIME_HOME_RELATION_MODE;
  const pausedSectionMode =
    (homeSettings?.pausedSectionMode as HomePausedSectionMode | undefined) ??
    DEFAULT_HOME_PAUSED_SECTION_MODE;
  const relationModeByRoot = new Map<number, AnimeHomeRelationMode>();
  for (const row of franchiseSettings) {
    relationModeByRoot.set(
      row.relationRootAnilistId,
      row.relationMode as AnimeHomeRelationMode
    );
  }

  return { globalRelationMode, pausedSectionMode, relationModeByRoot };
}

async function getHomeFeedProjectionCandidates(ctx: QueryCtx, args: {
  userId: Id<"users">;
  mediaFilter: HomeFeedMediaFilter;
  statuses: UserShowStatus[];
  perStatusLimit: number;
  orderByAutoPausedAt?: boolean;
}) {
  const mediaTypes = args.mediaFilter ? [args.mediaFilter] : ["tv", "anime"] as const;
  const queries: Promise<Doc<"feedProjections">[]>[] = [];

  for (const mediaType of mediaTypes) {
    for (const status of args.statuses) {
        if (args.orderByAutoPausedAt) {
          queries.push(ctx.db
            .query("feedProjections")
            .withIndex("by_user_media_status_autoPausedAt", (q) =>
              q
                .eq("userId", args.userId)
                .eq("mediaType", mediaType)
                .eq("status", status)
            )
            .order("desc")
            .take(args.perStatusLimit));
          continue;
        }

        queries.push(ctx.db
          .query("feedProjections")
          .withIndex("by_user_media_status_homeSortAt", (q) =>
            q
              .eq("userId", args.userId)
              .eq("mediaType", mediaType)
              .eq("status", status)
          )
          .order("desc")
          .take(args.perStatusLimit));

        queries.push(ctx.db
          .query("feedProjections")
          .withIndex("by_user_media_status_lastWatched", (q) =>
            q
              .eq("userId", args.userId)
              .eq("mediaType", mediaType)
              .eq("status", status)
          )
          .order("desc")
          .take(args.perStatusLimit));
    }
  }

  const pages = await Promise.all(queries);

  const deduped = new Map<string, Doc<"feedProjections">>();
  for (const projection of pages.flat()) {
    deduped.set(projection._id, projection);
  }
  return Array.from(deduped.values());
}

async function getWatchingWithOthersProjectionCandidates(
  ctx: QueryCtx,
  args: {
    userId: Id<"users">;
    mediaFilter: HomeFeedMediaFilter;
    perMediaLimit: number;
  }
) {
  const mediaTypes = args.mediaFilter ? [args.mediaFilter] : (["tv", "anime"] as const);
  const pages = await Promise.all(
    mediaTypes.map((mediaType) =>
      ctx.db
        .query("feedProjections")
        .withIndex("by_user_media_watchingWithOthers_homeSortAt", (q) =>
          q
            .eq("userId", args.userId)
            .eq("mediaType", mediaType)
            .eq("watchingWithOthers", true)
        )
        .order("desc")
        .take(args.perMediaLimit)
    )
  );
  return pages.flat();
}

function getShowRouteId(show: {
  mediaType: "tv" | "anime" | "movie";
  tmdbId?: number | null;
  anilistId?: number | null;
  malId?: number | null;
  tvmazeId?: number | null;
  imdbId?: string | null;
}) {
  if (show.mediaType === "anime") {
    if (typeof show.anilistId === "number") {
      return `anilist:anime:${show.anilistId}`;
    }
    if (typeof show.malId === "number") {
      return `jikan:anime:${show.malId}`;
    }
  }

  if (typeof show.tmdbId === "number") {
    return `tmdb:${show.mediaType}:${show.tmdbId}`;
  }

  if (show.mediaType === "tv" && typeof show.tvmazeId === "number") {
    return `tvmaze:tv:${show.tvmazeId}`;
  }

  if (typeof show.imdbId === "string" && show.imdbId.trim()) {
    return `imdb:${show.mediaType}:${show.imdbId.trim().toLowerCase()}`;
  }

  return null;
}

export const getHomeFeed = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return [];
    }

    const typedUserId = userId as Id<"users">;

    const { globalRelationMode, pausedSectionMode, relationModeByRoot } =
      await getHomeFeedSettings(ctx, typedUserId);
    const [activeProjections, watchingWithOthersProjections, pausedProjections, notStartedProjections] =
      await Promise.all([
        getHomeFeedProjectionCandidates(ctx, {
          userId: typedUserId,
          mediaFilter: undefined,
          statuses: ["watching", "completed"],
          perStatusLimit: HOME_FEED_MAX_RESULTS * 4,
        }),
        getWatchingWithOthersProjectionCandidates(ctx, {
          userId: typedUserId,
          mediaFilter: undefined,
          perMediaLimit: HOME_FEED_MAX_RESULTS * 2,
        }),
        getHomeFeedProjectionCandidates(ctx, {
          userId: typedUserId,
          mediaFilter: undefined,
          statuses: ["paused"],
          perStatusLimit: HOME_FEED_MAX_RESULTS,
          orderByAutoPausedAt: true,
        }),
        getHomeFeedProjectionCandidates(ctx, {
          userId: typedUserId,
          mediaFilter: undefined,
          statuses: ["plan_to_watch"],
          perStatusLimit: HOME_FEED_MAX_RESULTS,
        }),
      ]);

    const active = selectHomeFeedItemsFromProjections({
      projections: activeProjections,
      globalRelationMode,
      pausedSectionMode,
      relationModeByRoot,
      section: "active",
      limit: HOME_FEED_MAX_RESULTS,
    });
    const watchingWithOthers = selectHomeFeedItemsFromProjections({
      projections: watchingWithOthersProjections,
      globalRelationMode,
      pausedSectionMode,
      relationModeByRoot,
      section: "watching_with_others",
      limit: HOME_FEED_MAX_RESULTS,
    });
    const paused = selectHomeFeedItemsFromProjections({
      projections: pausedProjections,
      globalRelationMode,
      pausedSectionMode,
      relationModeByRoot,
      section: "paused",
      limit: HOME_FEED_MAX_RESULTS,
    });
    const notStarted = selectHomeFeedItemsFromProjections({
      projections: notStartedProjections,
      globalRelationMode,
      pausedSectionMode,
      relationModeByRoot,
      section: "not_started",
      limit: HOME_FEED_MAX_RESULTS,
    });

    return serializeHomeFeedItems([...active, ...watchingWithOthers, ...paused, ...notStarted]);
  },
});

async function getHomeFeedSection(ctx: QueryCtx, args: {
  includeListings?: boolean;
  section: HomeFeedSection;
  limit?: number;
  mediaFilter?: "tv" | "anime";
}) {
  const userId = await getAuthUserId(ctx);
  if (!userId) {
    return [];
  }

  const typedUserId = userId as Id<"users">;
  const maxResults =
    args.section === "active" ? HOME_FEED_MAX_RESULTS : HOME_FEED_SECONDARY_MAX_RESULTS;
  const safeLimit = Math.max(
    1,
    Math.min(args.limit ?? maxResults, maxResults)
  );
  const perStatusLimit =
    args.section === "active"
      ? Math.max(safeLimit * 4, 80)
      : Math.max(safeLimit, 20);
  const { globalRelationMode, pausedSectionMode, relationModeByRoot } =
    await getHomeFeedSettings(ctx, typedUserId, {
      includeFranchiseSettings: args.mediaFilter !== "tv",
    });
  const statuses: UserShowStatus[] =
    args.section === "active"
      ? ["watching", "completed"]
      : args.section === "paused"
        ? ["paused"]
        : ["plan_to_watch"];
  const projections =
    args.section === "watching_with_others"
      ? await getWatchingWithOthersProjectionCandidates(ctx, {
          userId: typedUserId,
          mediaFilter: args.mediaFilter,
          perMediaLimit: Math.max(safeLimit, 20),
        })
      : await getHomeFeedProjectionCandidates(ctx, {
          userId: typedUserId,
          mediaFilter: args.mediaFilter,
          statuses,
          perStatusLimit,
          orderByAutoPausedAt: args.section === "paused",
        });

  const selected = selectHomeFeedItemsFromProjections({
    projections,
    includeListings: args.includeListings,
    globalRelationMode,
    pausedSectionMode,
    relationModeByRoot,
    section: args.section,
    limit: safeLimit,
  });

  return serializeHomeFeedItems(selected);
}

export const getHomeActiveFeed = query({
  args: {
    limit: v.optional(v.number()),
    mediaFilter: homeFeedMediaFilterValidator,
    includeListings: v.optional(v.boolean()),
  },
  handler: async (ctx, args) =>
    getHomeFeedSection(ctx, {
      section: "active",
      includeListings: args.includeListings,
      limit: args.limit,
      mediaFilter: args.mediaFilter,
    }),
});

export const getHomePausedFeed = query({
  args: {
    limit: v.optional(v.number()),
    mediaFilter: homeFeedMediaFilterValidator,
  },
  handler: async (ctx, args) =>
    getHomeFeedSection(ctx, {
      section: "paused",
      limit: args.limit,
      mediaFilter: args.mediaFilter,
    }),
});

export const getHomeWatchingWithOthersFeed = query({
  args: {
    limit: v.optional(v.number()),
    mediaFilter: homeFeedMediaFilterValidator,
    includeListings: v.optional(v.boolean()),
  },
  handler: async (ctx, args) =>
    getHomeFeedSection(ctx, {
      section: "watching_with_others",
      includeListings: args.includeListings,
      limit: args.limit,
      mediaFilter: args.mediaFilter,
    }),
});

export const getHomeNotStartedFeed = query({
  args: {
    limit: v.optional(v.number()),
    mediaFilter: homeFeedMediaFilterValidator,
  },
  handler: async (ctx, args) =>
    getHomeFeedSection(ctx, {
      section: "not_started",
      limit: args.limit,
      mediaFilter: args.mediaFilter,
    }),
});

export const getDistinctTrackedUserIds = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const safePageSize = Math.max(1, Math.min(args.pageSize ?? 512, 512));
    const page = await ctx.db.query("userShows").paginate({
      numItems: safePageSize,
      cursor: args.cursor ?? null,
    });

    const userIds = Array.from(
      new Set(page.page.map((row) => row.userId))
    );

    return {
      userIds,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const getUserShowsByUserIdForAudit = internalQuery({
  args: {
    userId: v.id("users"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) =>
    ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .paginate(args.paginationOpts),
});

export const dailyReconcileProjections = internalAction({
  args: {},
  handler: async (ctx) => {
    let backfillCursor: string | undefined;
    let backfillIsDone = false;
    let backfillRounds = 0;

    while (!backfillIsDone) {
      const backfillResult: {
        patched: number;
        total: number;
        nextCursor: string | null;
        isDone: boolean;
      } = await ctx.runMutation(
        internal.shows.backfillUserShowsMediaType,
        { cursor: backfillCursor }
      );
      backfillRounds += 1;
      backfillCursor = backfillResult.nextCursor ?? undefined;
      backfillIsDone = backfillResult.isDone;
    }

    const trackedUserIds = new Set<Id<"users">>();
    let trackedCursor: string | undefined;
    let trackedIsDone = false;

    while (!trackedIsDone) {
      const trackedPage = await ctx.runQuery(
        internal.shows.getDistinctTrackedUserIds,
        {
          cursor: trackedCursor,
          pageSize: 512,
        }
      );

      for (const userId of trackedPage.userIds) {
        trackedUserIds.add(userId as Id<"users">);
      }

      trackedCursor = trackedPage.continueCursor ?? undefined;
      trackedIsDone = trackedPage.isDone;
    }

    let rebuilt = 0;
    for (const userId of trackedUserIds) {
      await ctx.runAction(internal.shows.rebuildUserShowTrackingAggregatesForUser, {
        userId,
      });

      let deleteDone = false;
      while (!deleteDone) {
        const deleteBatch: {
          deleted: number;
          created: number;
          nextCursor: string | null;
          isDone: boolean;
        } = await ctx.runMutation(internal.shows.rebuildFeedProjectionsForUser, {
          userId,
          phase: "delete",
          pageSize: 256,
        });

        deleteDone = deleteBatch.isDone;
      }

      let createCursor: string | undefined;
      let createDone = false;
      while (!createDone) {
        const createBatch: {
          deleted: number;
          created: number;
          nextCursor: string | null;
          isDone: boolean;
        } = await ctx.runMutation(internal.shows.rebuildFeedProjectionsForUser, {
          userId,
          phase: "create",
          cursor: createCursor,
          pageSize: 256,
        });

        createCursor = createBatch.nextCursor ?? undefined;
        createDone = createBatch.isDone;
      }

      rebuilt += 1;
    }

    return {
      usersRebuilt: rebuilt,
      backfillRounds,
    };
  },
});

async function getUserAnimeHomeSettingsFromDb(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">
) {
  const existing = await ctx.db
    .query("userAnimeHomeSettings")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();

  return {
    relationMode:
      existing?.relationMode ?? DEFAULT_ANIME_HOME_RELATION_MODE,
    completionBehavior:
      existing?.completionBehavior ?? DEFAULT_ANIME_COMPLETION_BEHAVIOR,
    pausedSectionMode:
      (existing?.pausedSectionMode as HomePausedSectionMode | undefined) ??
      DEFAULT_HOME_PAUSED_SECTION_MODE,
    watchlistAirtimeMode:
      (existing?.watchlistAirtimeMode as WatchlistAirtimeMode | undefined) ??
      DEFAULT_WATCHLIST_AIRTIME_MODE,
    updatedAt: existing?.updatedAt ?? 0,
  } as {
    relationMode: AnimeHomeRelationMode;
    completionBehavior: AnimeCompletionBehavior;
    pausedSectionMode: HomePausedSectionMode;
    watchlistAirtimeMode: WatchlistAirtimeMode;
    updatedAt: number;
  };
}

async function getFranchiseRelationModeFromDb(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  relationRootAnilistId: number
) {
  const existing = await ctx.db
    .query("userAnimeFranchiseSettings")
    .withIndex("by_user_root", (q) =>
      q.eq("userId", userId).eq("relationRootAnilistId", relationRootAnilistId)
    )
    .unique();

  return (existing?.relationMode ?? null) as AnimeHomeRelationMode | null;
}

async function getEffectiveAnimeRelationModeFromDb(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  relationRootAnilistId: number
) {
  const [homeSettings, franchiseMode] = await Promise.all([
    getUserAnimeHomeSettingsFromDb(ctx, userId),
    getFranchiseRelationModeFromDb(ctx, userId, relationRootAnilistId),
  ]);

  return (franchiseMode ?? homeSettings.relationMode) as AnimeHomeRelationMode;
}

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

const COMPLETED_SHOW_RESUME_BATCH_SIZE = 512;

function hasLookupArgs(args: {
  tmdbId?: number;
  tvdbId?: number;
  anilistId?: number;
  malId?: number;
  tvmazeId?: number;
  mediaType?: "tv" | "anime" | "movie";
}) {
  return (
    typeof args.tmdbId === "number" ||
    typeof args.tvdbId === "number" ||
    typeof args.anilistId === "number" ||
    typeof args.malId === "number" ||
    typeof args.tvmazeId === "number"
  );
}

function pickBestLookupCandidate(
  candidates: Doc<"shows">[],
  expected?: "tv" | "anime" | "movie"
) {
  if (candidates.length === 0) {
    return null;
  }

  const scoped =
    expected !== undefined
      ? candidates.filter((candidate) => candidate.mediaType === expected)
      : candidates;

  if (scoped.length === 0) {
    return null;
  }

  return [...scoped].sort((a, b) => {
    const updatedA = a.lastUpdated ?? 0;
    const updatedB = b.lastUpdated ?? 0;
    if (updatedA !== updatedB) {
      return updatedB - updatedA;
    }
    return b._creationTime - a._creationTime;
  })[0];
}

function getExternalShowId(show: {
  tmdbId?: number | null;
  anilistId?: number | null;
  malId?: number | null;
  tvmazeId?: number | null;
  imdbId?: string | null;
}) {
  if (typeof show.tmdbId === "number") {
    return String(show.tmdbId);
  }
  if (typeof show.anilistId === "number") {
    return String(show.anilistId);
  }
  if (typeof show.malId === "number") {
    return String(show.malId);
  }
  if (typeof show.tvmazeId === "number") {
    return String(show.tvmazeId);
  }
  if (typeof show.imdbId === "string" && show.imdbId.trim()) {
    return show.imdbId;
  }
  return null;
}

function mergeNumberArrays(...values: (number[] | undefined)[]) {
  const merged = new Set<number>();
  for (const value of values) {
    for (const item of value ?? []) {
      if (Number.isFinite(item)) {
        merged.add(item);
      }
    }
  }
  return merged.size > 0 ? Array.from(merged) : undefined;
}

function sortFiniteTimestamps(values: number[]) {
  return Array.from(new Set(values.filter((value) => Number.isFinite(value)))).sort(
    (a, b) => a - b
  );
}

function mergeImportStatus(
  existingStatus: UserShowStatus,
  importedStatus: UserShowStatus,
  hasWatchedEpisodes: boolean
): UserShowStatus {
  if (["paused", "dropped", "completed"].includes(existingStatus)) {
    return existingStatus;
  }
  if (existingStatus === "watching") {
    return importedStatus === "completed" ? "completed" : existingStatus;
  }
  return hasWatchedEpisodes && importedStatus === "plan_to_watch"
    ? "watching"
    : importedStatus;
}

function buildShowPatch(
  incoming: ShowPayload,
  existing?: Doc<"shows">
): ShowPayload {
  const mergedRelatedIds = mergeNumberArrays(
    existing?.relatedAnilistIds,
    incoming.relatedAnilistIds
  );
  const carriesReleaseFreshness = Object.prototype.hasOwnProperty.call(
    incoming,
    "releasedEpisodes"
  );

  const canonicalAnilistId = incoming.anilistId ?? existing?.anilistId;
  const rootAnilistId =
    (typeof incoming.rootAnilistId === "number" &&
    incoming.rootAnilistId !== canonicalAnilistId
      ? incoming.rootAnilistId
      : undefined) ??
    (typeof existing?.rootAnilistId === "number" &&
    existing.rootAnilistId !== canonicalAnilistId
      ? existing.rootAnilistId
      : undefined) ??
    incoming.rootAnilistId ??
    existing?.rootAnilistId ??
    (incoming.mediaType === "anime" ? canonicalAnilistId : undefined);

  return {
    ...incoming,
    titleLower: incoming.title.toLowerCase().trim(),
    tmdbId: incoming.tmdbId ?? existing?.tmdbId,
    tvdbId: incoming.tvdbId ?? existing?.tvdbId,
    anilistId: incoming.anilistId ?? existing?.anilistId,
    malId: incoming.malId ?? existing?.malId,
    tvmazeId: incoming.tvmazeId ?? existing?.tvmazeId,
    imdbId: incoming.imdbId ?? existing?.imdbId,
    releasedEpisodes: confirmedReleaseFloor(
      incoming.releasedEpisodes ?? existing?.releasedEpisodes,
      incoming.totalEpisodes ?? existing?.totalEpisodes,
      existing?.confirmedRelease,
    ),
    lastUpdated:
      existing && incoming.mediaType !== "movie" && !carriesReleaseFreshness
        ? existing.lastUpdated
        : incoming.lastUpdated,
    anilistFormat: incoming.anilistFormat ?? existing?.anilistFormat,
    animeSeason: incoming.animeSeason ?? existing?.animeSeason,
    animeSeasonYear: incoming.animeSeasonYear ?? existing?.animeSeasonYear,
    rootAnilistId,
    relatedAnilistIds: mergedRelatedIds,
    lastRelationSyncAt: incoming.lastRelationSyncAt ?? existing?.lastRelationSyncAt,
  };
}

type ShowPayload = {
  tmdbId?: number;
  tvdbId?: number;
  anilistId?: number;
  malId?: number;
  tvmazeId?: number;
  imdbId?: string;
  mediaType: "tv" | "anime" | "movie";
  title: string;
  titleLower?: string;
  overview?: string;
  posterUrl?: string;
  backdropUrl?: string;
  genres?: string[];
  status?: string;
  totalEpisodes?: number;
  releasedEpisodes?: number;
  totalSeasons?: number;
  episodeRuntime?: number;
  rating?: number;
  firstAired?: string;
  anilistFormat?: string;
  animeSeason?: string;
  animeSeasonYear?: number;
  rootAnilistId?: number;
  relatedAnilistIds?: number[];
  lastRelationSyncAt?: number;
  lastUpdated: number;
};

async function getCurrentUserId(ctx: QueryCtx | MutationCtx | ActionCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) {
    throw new Error("Unauthorized");
  }

  return userId as Id<"users">;
}

function requireScheduleConfidenceImportToken(importToken: string) {
  const expected = process.env[SCHEDULE_CONFIDENCE_TOKEN_ENV]?.trim();
  if (!expected) {
    throw new Error(`${SCHEDULE_CONFIDENCE_TOKEN_ENV} is not configured.`);
  }
  if (importToken !== expected) {
    throw new Error("Invalid schedule confidence import token.");
  }
}

type UserShowTrackingAggregates = {
  watchedEpisodesCount: number;
  watchedTotalCount: number;
  watchedRuntimeMinutes: number;
  watchedHistoryEpisodesCount: number;
  watchedHistoryTotalCount: number;
  watchedHistoryRuntimeMinutes: number;
  lastWatchedAt?: number;
};

type ShowProgressMeta = Pick<
  ShowPayload,
  "mediaType" | "status" | "totalEpisodes" | "totalSeasons" | "releasedEpisodes"
>;

type TrackedWatchedEpisodeLike = Pick<
  Doc<"watchedEpisodes">,
  | "season"
  | "episode"
  | "watchedAt"
  | "runtime"
  | "watchCount"
  | "watchHistory"
>;

const getEpisodeLastWatchedAt: (entry: TrackedWatchedEpisodeLike) => number = lastWatchedAt;

function isWatchedEpisodeWithinKnownShowBounds(
  show: ShowProgressMeta,
  entry: Pick<TrackedWatchedEpisodeLike, "season" | "episode">
) {
  if (show.mediaType === "movie" && entry.season === 0 && entry.episode === 0) {
    return true;
  }

  if (
    !Number.isFinite(entry.season) ||
    entry.season < 1 ||
    !Number.isFinite(entry.episode) ||
    entry.episode < 1
  ) {
    return false;
  }

  const totalSeasons = normalizePositiveEpisodeCount(show.totalSeasons);
  if (typeof totalSeasons === "number" && entry.season > totalSeasons) {
    return false;
  }

  const totalEpisodes = normalizePositiveEpisodeCount(show.totalEpisodes);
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

function filterWatchedEpisodesWithinKnownShowBounds<T extends TrackedWatchedEpisodeLike>(
  watchedEpisodes: T[],
  show: ShowProgressMeta
) {
  return watchedEpisodes.filter((entry) =>
    isWatchedEpisodeWithinKnownShowBounds(show, entry)
  );
}

function shouldAutoCompleteShowFromProgress(
  show: ShowProgressMeta,
  watchedEpisodesCount: number
) {
  if (show.mediaType === "movie") {
    return watchedEpisodesCount > 0;
  }

  const totalEpisodes = normalizePositiveEpisodeCount(show.totalEpisodes);
  if (typeof totalEpisodes !== "number") {
    return false;
  }

  if (watchedEpisodesCount < totalEpisodes) {
    return false;
  }

  return isTerminalLifecycleStatus(show.status);
}

function getDerivedUserShowStatusFromProgress(
  currentStatus: UserShowStatus | null | undefined,
  show: ShowProgressMeta,
  watchedEpisodesCount: number,
  viewer?: Doc<"userShows"> | null,
  confirmedEarlyAt?: number,
): UserShowStatus {
  // A real watch starts tracking even when viewed early. Only released
  // progress can complete a series or remove it from a shared queue.
  const credited = viewer?.earlyWatches?.length || viewer?.splitEpisodeAliases?.length
    ? releasedWatchCount({ ...viewer, watchedEpisodesCount }, Date.now(), show.releasedEpisodes) : watchedEpisodesCount;
  const held = confirmedEarlyAt !== undefined && confirmedEarlyAt > Date.now() ? 1 : 0;
  if (shouldAutoCompleteShowFromProgress(show, credited - held)) {
    return "completed";
  }

  if (currentStatus === "dropped") {
    return "dropped";
  }

  return watchedEpisodesCount > 0 ? "watching" : "plan_to_watch";
}

function computeWatchedEpisodeAggregates(
  watchedEpisodes: TrackedWatchedEpisodeLike[],
  show?: ShowProgressMeta
): UserShowTrackingAggregates {
  let watchedTotalCount = 0;
  let watchedRuntimeMinutes = 0;
  let lastWatchedAt: number | undefined;
  const uniqueEpisodeKeys = new Set<string>();
  const relevantEpisodes = show
    ? filterWatchedEpisodesWithinKnownShowBounds(watchedEpisodes, show)
    : watchedEpisodes;

  const historyAggregates = computeWatchedHistoryAggregates(watchedEpisodes);

  for (const entry of relevantEpisodes) {
    uniqueEpisodeKeys.add(`${entry.season}:${entry.episode}`);

    const watchCount = entry.watchCount ?? 1;
    watchedTotalCount += watchCount;

    const runtime = typeof entry.runtime === "number" ? entry.runtime : 0;
    watchedRuntimeMinutes += runtime * watchCount;

    const episodeLastWatchedAt = getEpisodeLastWatchedAt(entry);
    if (
      typeof episodeLastWatchedAt === "number" &&
      Number.isFinite(episodeLastWatchedAt) &&
      (typeof lastWatchedAt !== "number" || episodeLastWatchedAt > lastWatchedAt)
    ) {
      lastWatchedAt = episodeLastWatchedAt;
    }
  }

  return {
    watchedEpisodesCount: uniqueEpisodeKeys.size,
    watchedTotalCount,
    watchedRuntimeMinutes,
    watchedHistoryEpisodesCount: historyAggregates.episodesCount,
    watchedHistoryTotalCount: historyAggregates.totalCount,
    watchedHistoryRuntimeMinutes: historyAggregates.runtimeMinutes,
    lastWatchedAt,
  };
}

type TrackingRefreshOptions = {
  deriveStatus?: boolean;
  invalidateStats?: boolean;
  // Only actual watch actions supply this snapshot. Imports, corrections
  // and automatic repairs must never manufacture viewing activity.
  beforeEdit?: Doc<"userShows"> | null;
  removed?: Doc<"watchedEpisodes">[];
  // Put the rewatch that was just logged on Home, if nothing new is left to watch.
  startRewatch?: RewatchStart;
  // Nothing was watched for the first time or unwatched. The status and who it is watched
  // with are the viewer's own choice, so they stay as they are.
  onlyRewatched?: boolean;
  // A rewatch was taken back. Home goes back to the order it had before it.
  undidRewatch?: boolean;
};

/** A signal that a rewatch moved along sits right after the last watch. Anything else replaced it. */
function carriedSignalOrigin(viewer: Doc<"userShows">) {
  return viewer.newEpisodeSignalAt !== undefined &&
    viewer.newEpisodeSignalAt === (viewer.lastWatchedAt ?? viewer.addedAt) + 1
    ? viewer.rewatchSignalRestoreAt : undefined;
}

/** Null when nobody knows how many episodes are out. */
function getRemainingEpisodes(show: Doc<"shows">, userShow: Doc<"userShows">, now: number) {
  const watchable = getWatchableEpisodeCountForShow(show);
  return typeof watchable === "number"
    ? Math.max(watchable - releasedWatchCount(userShow, now, show.releasedEpisodes), 0) : null;
}

function canStartHomeRewatch(show: Doc<"shows">, userShow: Doc<"userShows">, now: number) {
  return canShowRewatchOnHome({
    mediaType: show.mediaType,
    status: userShow.status,
    remainingEpisodes: getRemainingEpisodes(show, userShow, now),
    active: userShow.homeRewatchActive,
  });
}

function planHomeRewatchForShow(
  show: Doc<"shows">, userShow: Doc<"userShows">, watchedEpisodes: Doc<"watchedEpisodes">[],
  start: RewatchStart, now: number,
) {
  return planHomeRewatch({
    ...start,
    now,
    rows: filterWatchedEpisodesWithinKnownShowBounds(watchedEpisodes, show),
    excluded: [
      ...(userShow.splitEpisodeAliases ?? []),
      ...(userShow.earlyWatches?.filter((slot) => slot.at > now ||
        (slot.dateOnly && slot.position !== undefined && slot.position > (show.releasedEpisodes ?? 0))) ?? []),
      ...activePostponements(show, now),
    ],
  });
}

async function refreshUserShowTrackingAggregates(
  ctx: MutationCtx,
  userId: Id<"users">,
  showId: Id<"shows">,
  options: TrackingRefreshOptions = {}
) {
  const userShow = await ctx.db
    .query("userShows")
    .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
    .unique();

  if (!userShow) {
    return null;
  }

  const refreshed = await refreshUserShowTrackingAggregatesForDoc(ctx, userShow, options);
  if (options.invalidateStats !== false) {
    await invalidateUserStatsCache(ctx, userId);
  }
  return refreshed;
}

// Keeps the cached stats and marks them stale; the profile then asks for a background rebuild
// (ADR-0068). Only the first change after a rebuild is scheduled writes, so bulk tracking stays cheap.
async function invalidateUserStatsCache(ctx: MutationCtx, userId: Id<"users">) {
  const cachedStats = await ctx.db
    .query("userStats")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const now = Date.now();
  for (const entry of cachedStats) {
    const alreadyMarked =
      typeof entry.staleAt === "number" && entry.staleAt >= (entry.rebuildScheduledAt ?? 0);
    if (!alreadyMarked) {
      await ctx.db.patch(entry._id, { staleAt: now });
    }
  }
}

// Confirmed watches that do not count yet, each with the time it starts to.
export function viewerEarlyWatches(
  show: Doc<"shows">, userShow: Doc<"userShows">, watchedEpisodes: Doc<"watchedEpisodes">[], now: number,
): Doc<"userShows">["earlyWatches"] {
  // A date-only episode can already be watched locally while the shared
  // catalogue still ends at E9. Credit it only against its own position,
  // never against an earlier gap. The original watch remains unchanged.
  const localFinale = show.mediaType === "tv" && show.tmdbId === DEXTER_FINALE.tmdbId &&
    show.tvmazeId === DEXTER_FINALE.tvmazeId && show.imdbId === DEXTER_FINALE.imdbId &&
    show.releasedEpisodes === 19 && show.totalEpisodes === 20
    ? show.postponedEpisodes?.find(p => p.season === 2 && p.episode === 10 &&
      p.date >= Date.parse(DEXTER_FINALE.broadcastDay) && p.date % 86400000 === 0) : undefined;
  const early = watchedEpisodes.flatMap(e => {
    // A watch confirmed before TMDB's total included the episode has no hold to
    // move when its premiere is postponed. Give it the new day on this recount.
    const at = earlyWatchAt(show, e, effectiveEarlyAt(e, userShow), now);
    if (at === undefined && localFinale && e.season === 2 && e.episode === 10) {
      return [{ season: 2, episode: 10, at: localFinale.date, position: 20, dateOnly: true as const }];
    }
    const prior = userShow.earlyWatches?.find(w => w.season === e.season && w.episode === e.episode);
    const position = prior ? prior.position : e.earlyPosition;
    // Remember an earlier corrected airtime through the original timestamp.
    // A subsequent rewatch must not put it back on the old clock.
    if (at === undefined || !isWatchedEpisodeWithinKnownShowBounds(show, e)) return [];
    const until = at + (prior?.dateOnly ? LAST_LOCAL_MIDNIGHT_MS : 0);
    const unreleased = prior?.dateOnly && position && position > (show.releasedEpisodes ?? 0);
    return unreleased || Math.max(until, e.confirmedEarlyAt ?? 0) > now
      ? [{ season: e.season, episode: e.episode, at, ...(position && { position }),
          ...(prior?.dateOnly && { dateOnly: true as const }) }] : [];
  });
  return early.length ? early : undefined;
}

async function refreshUserShowTrackingAggregatesForDoc(
  ctx: MutationCtx,
  userShow: Doc<"userShows">,
  options: TrackingRefreshOptions = {}
) {
  const userId = userShow.userId;
  const showId = userShow.showId;

  const show = await ctx.db.get(userShow.showId);
  if (!show) {
    return null;
  }

  const watchedEpisodes = await ctx.db
    .query("watchedEpisodes")
    .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
    .collect();

  const aggregates = computeWatchedEpisodeAggregates(watchedEpisodes, show);
  const preserveChoice = options.removed !== undefined && (userShow.status === "dropped" ||
    userShow.status === "plan_to_watch" || (userShow.status === "paused" &&
      (!userShow.autoPausedAt || aggregates.watchedEpisodesCount > 0)));
  const deriveStatus = (options.deriveStatus ?? true) && !preserveChoice;
  const now = Date.now();
  const early = viewerEarlyWatches(show, userShow, watchedEpisodes, now);
  const watchedEpisodeRanges = buildWatchedEpisodeRanges(watchedEpisodes);
  const patch: Partial<Doc<"userShows">> = {
    watchedEpisodeRanges,
    earlyWatches: early,
    watchedEpisodesCount: aggregates.watchedEpisodesCount,
    watchedTotalCount: aggregates.watchedTotalCount,
    watchedRuntimeMinutes: aggregates.watchedRuntimeMinutes,
    watchedHistoryEpisodesCount: aggregates.watchedHistoryEpisodesCount,
    watchedHistoryTotalCount: aggregates.watchedHistoryTotalCount,
    watchedHistoryRuntimeMinutes: aggregates.watchedHistoryRuntimeMinutes,
    lastWatchedAt: aggregates.lastWatchedAt,
  };
  let nextStatus = userShow.status;

  if (deriveStatus) {
    if (!options.onlyRewatched) {
      nextStatus = getDerivedUserShowStatusFromProgress(
        userShow.status,
        {
          mediaType: show.mediaType,
          status: show.status,
          totalEpisodes: show.totalEpisodes,
          releasedEpisodes: show.releasedEpisodes,
          totalSeasons: show.totalSeasons,
        },
        aggregates.watchedEpisodesCount,
        { ...userShow, ...patch },
      );
    }
    const before = options.beforeEdit;
    // Restore a viewer's own released backlog after an explicit Undo, or
    // carry an existing catch-up signal across edits (including rewatch).
    // Future listings alone cannot erase an older gap. See ADRs 0019/0029.
    if (before && (before.status === "watching" || before.status === "completed") &&
        nextStatus === "watching" && show.mediaType === "tv" && show.releasedEpisodes &&
        aggregates.lastWatchedAt !== undefined) {
      const credited = releasedWatchCount({ ...userShow, ...patch }, now, show.releasedEpisodes);
      const prior = releasedWatchCount(before, now, show.releasedEpisodes);
      const released = Math.min(show.releasedEpisodes, show.totalEpisodes ?? Infinity);
      if (credited > 0 && credited < released && prior > 0 && prior <= released) {
        const carrying = prior < released &&
          (before.newEpisodeSignalAt ?? 0) > (before.lastWatchedAt ?? before.addedAt);
        const reviewed = isReviewedSeries(show.tmdbId, show.tvmazeId, show.imdbId) &&
          !needsSplitReview(show) && released >= 466 && hasReviewedGap(watchedEpisodes);
        if (carrying || reviewed || (credited < prior && options.removed?.length &&
            await undidReleasedWatch(ctx, show, before, options.removed, now))) {
          patch.newEpisodeSignalAt = Math.max(userShow.newEpisodeSignalAt ?? 0, aggregates.lastWatchedAt + 1);
        }
      }
    }
    // Watching an older episode again is newer than the signal of an episode that just came
    // out. That episode is still waiting, so its signal stays in front. Only when no new
    // episode was marked: that could be the very one the signal was for.
    const onlyRewatched = before && (before.watchedEpisodeRanges !== undefined
      ? before.watchedEpisodeRanges === watchedEpisodeRanges
      : (before.watchedEpisodesCount ?? 0) === aggregates.watchedEpisodesCount);
    if (before && onlyRewatched && (before.status === "watching" || before.status === "completed") &&
        (nextStatus === "watching" || nextStatus === "completed") && show.mediaType !== "movie" &&
        !options.removed && patch.newEpisodeSignalAt === undefined && aggregates.lastWatchedAt !== undefined &&
        (before.newEpisodeSignalAt ?? 0) > (before.lastWatchedAt ?? before.addedAt) &&
        releasedWatchCount({ ...userShow, ...patch }, now, show.releasedEpisodes) <=
          releasedWatchCount(before, now, show.releasedEpisodes)) {
      patch.newEpisodeSignalAt = Math.max(userShow.newEpisodeSignalAt ?? 0, aggregates.lastWatchedAt + 1);
    }
  }

  // Where the signal was before a rewatch moved it along, for as long as that can be taken back.
  const signalBefore = options.beforeEdit ?? userShow;
  const sameEpisodes = userShow.watchedEpisodeRanges !== undefined
    ? userShow.watchedEpisodeRanges === watchedEpisodeRanges
    : (userShow.watchedEpisodesCount ?? 0) === aggregates.watchedEpisodesCount;
  let signalOrigin = sameEpisodes || options.removed ? carriedSignalOrigin(signalBefore) : undefined;
  if (options.undidRewatch && signalOrigin !== undefined) {
    const last = aggregates.lastWatchedAt ?? userShow.addedAt;
    if (last < signalOrigin) {
      patch.newEpisodeSignalAt = signalOrigin;
      signalOrigin = undefined;
    } else {
      patch.newEpisodeSignalAt = last + 1;
    }
  } else if (options.onlyRewatched && patch.newEpisodeSignalAt !== undefined &&
      patch.newEpisodeSignalAt !== signalBefore.newEpisodeSignalAt &&
      (signalBefore.newEpisodeSignalAt ?? 0) > (signalBefore.lastWatchedAt ?? signalBefore.addedAt)) {
    signalOrigin ??= signalBefore.newEpisodeSignalAt;
  }
  const signalOriginChanged = signalOrigin !== userShow.rewatchSignalRestoreAt;
  if (signalOriginChanged) patch.rewatchSignalRestoreAt = signalOrigin;

  let rewatch = nextStatus === "watching" || nextStatus === "completed"
    ? settleHomeRewatch(userShow.homeRewatch, watchedEpisodes, now) : NO_HOME_REWATCH;
  if (options.startRewatch) {
    const current = { ...userShow, ...patch, status: nextStatus };
    if (canStartHomeRewatch(show, current, now)) {
      rewatch = planHomeRewatchForShow(show, current, watchedEpisodes, options.startRewatch, now) ?? rewatch;
    }
  }
  const rewatchChanged = !sameHomeRewatch(userShow, rewatch);
  if (rewatchChanged) {
    Object.assign(patch, rewatch);
    // Home finds rewatches by their media type, which tracking rows from long ago lack.
    if (rewatch.homeRewatchActive && !userShow.mediaType) patch.mediaType = show.mediaType;
  }

  if (nextStatus !== userShow.status) {
    patch.status = nextStatus;
    patch.statusChangedAt = now;

    if (nextStatus === "completed") {
      patch.completedAt = now;
      patch.droppedAt = undefined;
      patch.autoPausedAt = undefined;
    } else {
      if (userShow.completedAt) {
        patch.completedAt = undefined;
      }
      if (userShow.droppedAt && nextStatus !== "dropped") {
        patch.droppedAt = undefined;
      }
      if (userShow.autoPausedAt && nextStatus !== "paused") {
        patch.autoPausedAt = undefined;
      }
    }
  }

  const shouldClearWatchingWithOthers =
    !options.onlyRewatched && nextStatus !== "watching" &&
    (userShow.watchingWithOthers === true || (userShow.watchingWithNames?.length ?? 0) > 0);
  if (shouldClearWatchingWithOthers) {
    patch.watchingWithOthers = undefined;
    patch.watchingWithNames = undefined;
  }

  const patched =
    hasUserShowAggregateChanges(userShow, nextStatus, aggregates) ||
    (patch.newEpisodeSignalAt !== undefined && patch.newEpisodeSignalAt !== userShow.newEpisodeSignalAt) ||
    JSON.stringify(userShow.earlyWatches) !== JSON.stringify(patch.earlyWatches) ||
    userShow.watchedEpisodeRanges !== watchedEpisodeRanges ||
    rewatchChanged ||
    signalOriginChanged ||
    shouldClearWatchingWithOthers;
  if (patched) {
    await ctx.db.patch(userShow._id, patch);
  }
  const projectionUserShow = patched ? { ...userShow, ...patch } : userShow;
  const projectionUpdated = await upsertFeedProjectionForUserShowDoc(
    ctx,
    projectionUserShow,
    show
  );

  return {
    ...aggregates,
    status: nextStatus,
    userShowId: userShow._id,
    patched,
    projectionUpdated,
  };
}

function getReleasedEpisodeCountForResume(
  show: Pick<NormalizedShow, "releasedEpisodes" | "totalEpisodes" | "mediaType" | "status">
) {
  const releasedEpisodes = normalizePositiveEpisodeCount(show.releasedEpisodes);
  if (typeof releasedEpisodes === "number") {
    const totalEpisodes = normalizePositiveEpisodeCount(show.totalEpisodes);
    return typeof totalEpisodes === "number"
      ? Math.min(releasedEpisodes, totalEpisodes)
      : releasedEpisodes;
  }

  if (show.mediaType === "movie") {
    return normalizePositiveEpisodeCount(show.totalEpisodes);
  }

  if (isTerminalLifecycleStatus(show.status)) {
    return normalizePositiveEpisodeCount(show.totalEpisodes);
  }

  return null;
}

function shouldBypassTrackedShowMetadataRefreshThrottle(show: Doc<"shows">) {
  if (show.mediaType !== "tv") {
    return false;
  }

  const totalEpisodes = normalizePositiveEpisodeCount(show.totalEpisodes);
  const releasedEpisodes = normalizeNonNegativeEpisodeCount(show.releasedEpisodes);
  if (
    isTerminalLifecycleStatus(show.status) &&
    typeof totalEpisodes === "number" &&
    (typeof releasedEpisodes !== "number" || releasedEpisodes < totalEpisodes)
  ) {
    return true;
  }

  if (
    typeof show.releasedEpisodes !== "number" ||
    !Number.isFinite(show.releasedEpisodes) ||
    show.releasedEpisodes < 0
  ) {
    return true;
  }

  return (
    typeof show.totalEpisodes === "number" &&
    show.releasedEpisodes > show.totalEpisodes
  );
}

function shouldResumeForNewContent(
  userShow: Pick<
    Doc<"userShows">,
    "status" | "watchedEpisodesCount" | "autoPausedAt" | "lastWatchedAt" | "addedAt" |
    "watchedEpisodeRanges" | "splitEpisodeAliases" | "earlyWatches" | "listingReceipts"
  >,
  show: Doc<"shows">,
  releasedEpisodeCount: number | null,
  latestReleaseAt: number | undefined,
  now: number
): boolean {
  if (userShow.status !== "completed" && !hasReleaseSinceAutoPause(userShow, latestReleaseAt, now)) {
    return false;
  }
  if (typeof releasedEpisodeCount !== "number") {
    return false;
  }
  return hasUncoveredRelease(userShow, show, releasedEpisodeCount, now);
}

// An episode finished from its early listing is not new content, even while
// the shared count already includes it and the watch is not attached yet.
function hasUncoveredRelease(
  userShow: Pick<Doc<"userShows">, "watchedEpisodesCount" | "watchedEpisodeRanges" | "splitEpisodeAliases" |
    "earlyWatches" | "listingReceipts">,
  show: Doc<"shows">, released: number, now: number,
) {
  return releasedWatchCount(userShow, now, released) + unsettledCredit(show, userShow, now) < released &&
    !listingCoversRelease(show, userShow, released, now);
}

function hasUserShowAggregateChanges(
  userShow: Doc<"userShows">,
  nextStatus: UserShowStatus,
  aggregates: UserShowTrackingAggregates
) {
  return (
    (userShow.watchedEpisodesCount ?? 0) !== aggregates.watchedEpisodesCount ||
    (userShow.watchedTotalCount ?? 0) !== aggregates.watchedTotalCount ||
    (userShow.watchedRuntimeMinutes ?? 0) !== aggregates.watchedRuntimeMinutes ||
    userShow.watchedHistoryEpisodesCount !== aggregates.watchedHistoryEpisodesCount ||
    userShow.watchedHistoryTotalCount !== aggregates.watchedHistoryTotalCount ||
    userShow.watchedHistoryRuntimeMinutes !== aggregates.watchedHistoryRuntimeMinutes ||
    userShow.lastWatchedAt !== aggregates.lastWatchedAt ||
    userShow.status !== nextStatus
  );
}

function normalizePositiveEpisodeCount(value?: number | null) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.floor(value);
}

function normalizeNonNegativeEpisodeCount(value?: number | null) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
}

function isTerminalLifecycleStatus(status?: string) {
  const normalized = status?.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return TERMINAL_SHOW_LIFECYCLE_STATUSES.has(normalized);
}

function getWatchableEpisodeCountForShow(
  show: Pick<
    Doc<"shows">,
    "mediaType" | "status" | "releasedEpisodes" | "totalEpisodes"
  >
) {
  const totalEpisodes = normalizePositiveEpisodeCount(show.totalEpisodes);
  const releasedEpisodes = normalizeNonNegativeEpisodeCount(show.releasedEpisodes);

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

function getImportedStatusFromProgress(
  importedStatus: UserShowStatus,
  show: Pick<ShowPayload, "mediaType" | "totalEpisodes" | "status">,
  watchedEpisodesCount: number
): UserShowStatus {
  if (importedStatus !== "watching") {
    return importedStatus;
  }

  if (show.mediaType === "movie") {
    return watchedEpisodesCount > 0 ? "completed" : importedStatus;
  }

  const totalEpisodes = normalizePositiveEpisodeCount(show.totalEpisodes);
  if (typeof totalEpisodes !== "number") {
    return importedStatus;
  }

  if (!isTerminalLifecycleStatus(show.status)) {
    return importedStatus;
  }

  return watchedEpisodesCount >= totalEpisodes ? "completed" : importedStatus;
}

function normalizeLookupTitle(title?: string) {
  if (!title) {
    return "";
  }

  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ");
}

function extractLookupYear(value?: string | null) {
  if (!value) {
    return undefined;
  }

  const match = value.match(/(19|20)\d{2}/);
  if (!match) {
    return undefined;
  }

  const year = Number.parseInt(match[0], 10);
  if (!Number.isFinite(year) || year < 1900 || year > 2100) {
    return undefined;
  }

  return year;
}

function hasConflictingLookupIdentity(
  candidate: Doc<"shows">,
  args: {
    tmdbId?: number;
    tvdbId?: number;
    anilistId?: number;
    malId?: number;
    tvmazeId?: number;
    imdbId?: string;
  }
) {
  if (
    typeof args.tmdbId === "number" &&
    typeof candidate.tmdbId === "number" &&
    candidate.tmdbId !== args.tmdbId
  ) {
    return true;
  }

  if (
    typeof args.tvdbId === "number" &&
    typeof candidate.tvdbId === "number" &&
    candidate.tvdbId !== args.tvdbId
  ) {
    return true;
  }

  if (
    typeof args.anilistId === "number" &&
    typeof candidate.anilistId === "number" &&
    candidate.anilistId !== args.anilistId
  ) {
    return true;
  }

  if (
    typeof args.malId === "number" &&
    typeof candidate.malId === "number" &&
    candidate.malId !== args.malId
  ) {
    return true;
  }

  if (
    typeof args.tvmazeId === "number" &&
    typeof candidate.tvmazeId === "number" &&
    candidate.tvmazeId !== args.tvmazeId
  ) {
    return true;
  }

  const requestedImdbId = args.imdbId?.trim().toLowerCase();
  const candidateImdbId = candidate.imdbId?.trim().toLowerCase();
  if (requestedImdbId && candidateImdbId && candidateImdbId !== requestedImdbId) {
    return true;
  }

  return false;
}

async function findShowByLookup(
  ctx: QueryCtx | MutationCtx,
  args: {
    tmdbId?: number;
    tvdbId?: number;
    anilistId?: number;
    malId?: number;
    tvmazeId?: number;
    imdbId?: string;
    mediaType?: "tv" | "anime" | "movie";
    title?: string;
    firstAired?: string;
  }
) {
  const byTmdbCandidates =
    typeof args.tmdbId === "number"
      ? await ctx.db
          .query("shows")
          .withIndex("by_tmdbId", (q) => q.eq("tmdbId", args.tmdbId))
          .take(20)
      : [];
  const byTmdb = pickBestLookupCandidate(byTmdbCandidates, args.mediaType);
  if (byTmdb) {
    return byTmdb;
  }

  const byTvdbCandidates =
    typeof args.tvdbId === "number"
      ? await ctx.db
          .query("shows")
          .withIndex("by_tvdbId", (q) => q.eq("tvdbId", args.tvdbId))
          .take(20)
      : [];
  const byTvdb = pickBestLookupCandidate(byTvdbCandidates, args.mediaType);
  if (byTvdb) {
    return byTvdb;
  }

  const byAniListCandidates =
    typeof args.anilistId === "number"
      ? await ctx.db
          .query("shows")
          .withIndex("by_anilistId", (q) => q.eq("anilistId", args.anilistId))
          .take(20)
      : [];
  const byAniList = pickBestLookupCandidate(byAniListCandidates, args.mediaType);
  if (byAniList) {
    return byAniList;
  }

  const byMalIdCandidates =
    typeof args.malId === "number"
      ? await ctx.db
          .query("shows")
          .withIndex("by_malId", (q) => q.eq("malId", args.malId))
          .take(20)
      : [];
  const byMalId = pickBestLookupCandidate(byMalIdCandidates, args.mediaType);
  if (byMalId) {
    return byMalId;
  }

  const byTvMazeCandidates =
    typeof args.tvmazeId === "number"
      ? await ctx.db
          .query("shows")
          .withIndex("by_tvmazeId", (q) => q.eq("tvmazeId", args.tvmazeId))
          .take(20)
      : [];

  const byTvMaze = pickBestLookupCandidate(byTvMazeCandidates, args.mediaType);
  if (byTvMaze) {
    return byTvMaze;
  }

  if (!args.mediaType) {
    return null;
  }
  const mediaType = args.mediaType;

  const normalizedImdbId = args.imdbId?.trim().toLowerCase();
  const normalizedTitle = normalizeLookupTitle(args.title);
  if (!normalizedImdbId && !normalizedTitle) {
    return null;
  }

  const byMediaTypeCandidates = await ctx.db
    .query("shows")
    .withIndex("by_mediaType", (q) => q.eq("mediaType", mediaType))
    .order("desc")
    .take(500);

  if (normalizedImdbId) {
    const byImdb = byMediaTypeCandidates.find(
      (candidate) => candidate.imdbId?.trim().toLowerCase() === normalizedImdbId
    );
    if (byImdb) {
      return byImdb;
    }
  }

  if (!normalizedTitle) {
    return null;
  }

  const titleMatches = byMediaTypeCandidates.filter(
    (candidate) => normalizeLookupTitle(candidate.title) === normalizedTitle
  );

  if (titleMatches.length === 0) {
    return null;
  }

  // Same-title remakes/reboots must not overwrite an existing row that is already
  // tied to a different external ID.
  const compatibleTitleMatches = titleMatches.filter(
    (candidate) => !hasConflictingLookupIdentity(candidate, args)
  );

  if (compatibleTitleMatches.length === 0) {
    return null;
  }

  const requestedYear = extractLookupYear(args.firstAired);
  if (typeof requestedYear !== "number") {
    return pickBestLookupCandidate(compatibleTitleMatches, mediaType);
  }

  const yearMatches = compatibleTitleMatches.filter(
    (candidate) => extractLookupYear(candidate.firstAired) === requestedYear
  );

  if (yearMatches.length === 0) {
    return null;
  }

  return pickBestLookupCandidate(yearMatches, mediaType);
}

export const findShowByLookupForRefresh = internalQuery({
  args: showLookupInput,
  handler: async (ctx, args) => findShowByLookup(ctx, args),
});

async function ensureShowRecord(
  ctx: MutationCtx,
  args: ShowPayload,
  source: "tracking" | "relationSync" = "tracking"
) {
  const existing = await findShowByLookup(ctx, args);
  const show = buildShowPatch(args, existing ?? undefined);
  if (!existing) {
    return { showId: await ctx.db.insert("shows", show), show };
  }

  // Tracking requests carry a cached client snapshot. Even a recent request
  // timestamp says nothing about when the catalogue was last verified.
  if (source === "tracking" && existing.mediaType !== "movie") {
    show.totalEpisodes = existing.totalEpisodes ??
      (args.totalEpisodes !== undefined && args.totalEpisodes >= (existing.releasedEpisodes ?? 0)
        ? args.totalEpisodes : undefined);
    show.releasedEpisodes = existing.releasedEpisodes;
    show.status = existing.status ?? args.status;
    show.lastUpdated = existing.lastUpdated;
    // The nightly feed can discover a premiere before the season count updates.
    // Never narrow the season bounds while recording a watch.
    show.totalSeasons = Math.max(existing.totalSeasons ?? 0, args.totalSeasons ?? 0) || undefined;
  }
  await ctx.db.patch(existing._id, show);
  return { showId: existing._id, show, stored: existing };
}

function resolveAnimeRelationRoot(
  show: Pick<ShowPayload, "mediaType" | "rootAnilistId" | "anilistId">,
  existingUserShow?: Pick<Doc<"userShows">, "relationRootAnilistId"> | null,
  incomingRootAnilistId?: number
): number | undefined {
  if (show.mediaType !== "anime") {
    return undefined;
  }
  if (
    typeof incomingRootAnilistId === "number" &&
    incomingRootAnilistId !== show.anilistId
  ) {
    return incomingRootAnilistId;
  }
  if (
    typeof show.rootAnilistId === "number" &&
    show.rootAnilistId !== show.anilistId
  ) {
    return show.rootAnilistId;
  }
  if (
    typeof existingUserShow?.relationRootAnilistId === "number" &&
    existingUserShow.relationRootAnilistId !== show.anilistId
  ) {
    return existingUserShow.relationRootAnilistId;
  }
  return (
    incomingRootAnilistId ??
    existingUserShow?.relationRootAnilistId ??
    show.rootAnilistId ??
    show.anilistId
  );
}

async function ensureShowRecordId(ctx: MutationCtx, args: ShowPayload) {
  return (await ensureShowRecord(ctx, args)).showId;
}

async function fetchLatestNormalizedShowForExistingShow(
  show: Doc<"shows">
): Promise<(NormalizedShow & { latestReleaseAt?: number; latestSingle?: DatedEpisode;
    latestBatch?: DatedBatch; recentDates?: DatedEpisode[]; laterDates?: DatedEpisode[]; streamingFinale?: boolean }) | null> {
  if (show.mediaType === "anime") {
    if (typeof show.anilistId === "number") {
      try {
        return await getAniListMediaById(show.anilistId);
      } catch (error) {
        if (typeof show.malId !== "number" && typeof show.tmdbId !== "number") {
          throw error;
        }
      }
    }

    if (typeof show.malId === "number") {
      try {
        return await getJikanAnime(show.malId);
      } catch (error) {
        if (typeof show.tmdbId !== "number") {
          throw error;
        }
      }
    }
  }

  if (typeof show.tmdbId === "number") {
    const details = await getTmdbShowDetails(
      show.mediaType === "movie" ? "movie" : "tv",
      show.tmdbId
    );
    const normalized = normalizeTmdbShowDetails(
      show.mediaType === "movie" ? "movie" : "tv",
      details
    );

    if (show.mediaType !== "movie") {
      try {
        const releasedFromSeasons =
          await getTmdbReleasedEpisodeCountFromSeasonDetails(show.tmdbId, details.seasons,
            // A date-only announcement has no timer, but it can still move.
            show.timedReleaseAt ?? currentWindow(show)?.group.episodes[0].availableAt,
            activePostponements(show), isHistoricalCatalogue(show) && isHistoricalCatalogue(normalized)
              ? show.totalEpisodes : undefined, show.streamingRelease?.broadcastDay);
        if (releasedFromSeasons) {
          const totalEpisodes = Math.max(
            normalized.totalEpisodes ?? 0,
            releasedFromSeasons.releasedEpisodes
          );
          if (releasedFromSeasons.streamingFinale && !matchesDexterFinaleSummary(details, show.streamingRelease?.broadcastDay)) {
            releasedFromSeasons.streamingFinale = false;
          }
          return {
            ...normalized,
            totalEpisodes: totalEpisodes > 0 ? totalEpisodes : normalized.totalEpisodes,
            ...releasedFromSeasons,
          };
        }
      } catch (error) {
        console.warn("Failed to refine TMDB released episode count from season details", {
          tmdbId: show.tmdbId,
          error,
        });
      }
      // The summary alone omits the undated tail. Do not replace a
      // verified count with it on a failed or empty season lookup.
      if (isHistoricalCatalogue(show) && show.releasedEpisodes != null) return null;
    }

    return normalized;
  }

  return null;
}

function buildShowPayloadFromNormalized(
  show: NormalizedShow,
  overrides: Partial<ShowPayload> = {}
): ShowPayload {
  const totalEpisodes = show.totalEpisodes;
  const releasedEpisodes =
    typeof show.releasedEpisodes === "number" && typeof totalEpisodes === "number"
      ? Math.min(show.releasedEpisodes, totalEpisodes)
      : show.releasedEpisodes;

  return {
    tmdbId: show.tmdbId,
    tvdbId: show.tvdbId,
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
    totalEpisodes,
    releasedEpisodes,
    totalSeasons: show.totalSeasons,
    episodeRuntime: show.episodeRuntime,
    rating: show.rating,
    firstAired: show.firstAired,
    anilistFormat: show.anilistFormat,
    animeSeason: show.animeSeason,
    animeSeasonYear: show.animeSeasonYear,
    rootAnilistId: show.rootAnilistId,
    relatedAnilistIds: show.relatedAnilistIds,
    lastRelationSyncAt: show.lastRelationSyncAt,
    lastUpdated: Date.now(),
    ...overrides,
  };
}

function shouldIncludeRelationType(
  relationType: string,
  includeAllRelations: boolean
) {
  if (includeAllRelations) {
    return true;
  }
  return RELATION_INCLUDE_TYPES.has(relationType);
}

function mergeShowPayload(
  existing: ShowPayload | undefined,
  incoming: ShowPayload
): ShowPayload {
  if (!existing) {
    return incoming;
  }

  return {
    ...existing,
    ...incoming,
    tmdbId: incoming.tmdbId ?? existing.tmdbId,
    tvdbId: incoming.tvdbId ?? existing.tvdbId,
    anilistId: incoming.anilistId ?? existing.anilistId,
    malId: incoming.malId ?? existing.malId,
    tvmazeId: incoming.tvmazeId ?? existing.tvmazeId,
    imdbId: incoming.imdbId ?? existing.imdbId,
    overview: incoming.overview ?? existing.overview,
    posterUrl: incoming.posterUrl ?? existing.posterUrl,
    backdropUrl: incoming.backdropUrl ?? existing.backdropUrl,
    genres: incoming.genres ?? existing.genres,
    status: incoming.status ?? existing.status,
    totalEpisodes: incoming.totalEpisodes ?? existing.totalEpisodes,
    releasedEpisodes: incoming.releasedEpisodes ?? existing.releasedEpisodes,
    totalSeasons: incoming.totalSeasons ?? existing.totalSeasons,
    episodeRuntime: incoming.episodeRuntime ?? existing.episodeRuntime,
    rating: incoming.rating ?? existing.rating,
    firstAired: incoming.firstAired ?? existing.firstAired,
    anilistFormat: incoming.anilistFormat ?? existing.anilistFormat,
    animeSeason: incoming.animeSeason ?? existing.animeSeason,
    animeSeasonYear: incoming.animeSeasonYear ?? existing.animeSeasonYear,
    rootAnilistId: incoming.rootAnilistId ?? existing.rootAnilistId,
    relatedAnilistIds: mergeNumberArrays(
      existing.relatedAnilistIds,
      incoming.relatedAnilistIds
    ),
    lastRelationSyncAt: incoming.lastRelationSyncAt ?? existing.lastRelationSyncAt,
    lastUpdated: Math.max(existing.lastUpdated, incoming.lastUpdated),
  };
}

function buildRelationShowPayload(
  related: AniListRelatedShow,
  rootAnilistId: number,
  syncedAt: number
) {
  return buildShowPayloadFromNormalized(related.show, {
    mediaType: "anime",
    anilistId: related.anilistId,
    rootAnilistId,
    lastRelationSyncAt: syncedAt,
    lastUpdated: syncedAt,
  });
}

async function buildAnimeRelationPayloads(
  rootAnilistId: number,
  includeAllRelations: boolean
) {
  const now = Date.now();
  const queue: number[] = [rootAnilistId];
  const visited = new Set<number>();
  const payloadByAnilistId = new Map<number, ShowPayload>();
  const relatedIdsByAnilistId = new Map<number, Set<number>>();
  let isPartial = false;

  while (queue.length > 0 && visited.size < RELATION_SYNC_MAX_GRAPH_NODES) {
    const currentAnilistId = queue.shift();
    if (typeof currentAnilistId !== "number") {
      continue;
    }
    if (visited.has(currentAnilistId)) {
      continue;
    }
    visited.add(currentAnilistId);

    let graph: AniListAnimeRelations | null = null;
    try {
      graph = await getAniListAnimeRelations(currentAnilistId);
    } catch (error) {
      isPartial = true;
      if (isAniListRateLimitError(error)) {
        console.warn("AniList relation graph rate limited; skipping relation expansion", {
          currentAnilistId,
        });
      } else {
        console.error("Failed to fetch AniList relation graph", {
          currentAnilistId,
          error,
        });
      }
      continue;
    }

    if (!graph?.root.anilistId) {
      continue;
    }

    const included = graph.relations.filter((entry) =>
      shouldIncludeRelationType(entry.relationType, includeAllRelations)
    );

    const currentRelatedIds =
      relatedIdsByAnilistId.get(currentAnilistId) ?? new Set<number>();

    for (const relation of included) {
      currentRelatedIds.add(relation.anilistId);
      if (!visited.has(relation.anilistId)) {
        queue.push(relation.anilistId);
      }

      const relatedPayload = buildRelationShowPayload(
        relation,
        rootAnilistId,
        now
      );
      const existingRelated = payloadByAnilistId.get(relation.anilistId);
      payloadByAnilistId.set(
        relation.anilistId,
        mergeShowPayload(existingRelated, relatedPayload)
      );
    }

    relatedIdsByAnilistId.set(currentAnilistId, currentRelatedIds);

    const rootPayload = buildShowPayloadFromNormalized(graph.root, {
      mediaType: "anime",
      anilistId: currentAnilistId,
      rootAnilistId,
      relatedAnilistIds: Array.from(currentRelatedIds),
      lastRelationSyncAt: now,
      lastUpdated: now,
    });

    const existingRoot = payloadByAnilistId.get(currentAnilistId);
    payloadByAnilistId.set(
      currentAnilistId,
      mergeShowPayload(existingRoot, rootPayload)
    );
  }

  const shows = Array.from(payloadByAnilistId.entries()).map(([anilistId, payload]) => ({
    ...payload,
    mediaType: "anime" as const,
    anilistId,
    rootAnilistId,
    relatedAnilistIds: mergeNumberArrays(
      payload.relatedAnilistIds,
      relatedIdsByAnilistId.has(anilistId)
        ? Array.from(relatedIdsByAnilistId.get(anilistId)!)
        : undefined
    ),
    lastRelationSyncAt: now,
    lastUpdated: now,
  }));

  return {
    shows,
    syncedAt: now,
    isPartial,
  };
}

type WatchlistMutationResult = {
  status: "watching" | "paused" | "dropped" | "completed" | "plan_to_watch";
};

type AnimeRelationSyncResult = {
  rootAnilistId: number;
  synced: boolean;
  discoveredShows: number;
  insertedUserShows: number;
  autoTrackedInserted: number;
};

type AddAnimeToWatchlistResult = WatchlistMutationResult & {
  synced: boolean;
  rootAnilistId: number | null;
  discoveredShows: number;
  insertedUserShows: number;
  autoTrackedInserted: number;
};

async function syncAnimeRelationRoot(
  ctx: ActionCtx,
  userId: Id<"users">,
  rootAnilistId: number,
  includeAllRelations = false,
  onlyWhileTracked = false
): Promise<AnimeRelationSyncResult> {
  const { shows, syncedAt, isPartial } = await buildAnimeRelationPayloads(
    rootAnilistId,
    includeAllRelations
  );
  if (shows.length === 0 || isPartial) {
    return {
      rootAnilistId,
      synced: false,
      discoveredShows: shows.length,
      insertedUserShows: 0,
      autoTrackedInserted: 0,
    };
  }

  const syncResult: {
    insertedUserShows: number;
    autoTrackedInserted: number;
  } = await ctx.runMutation(internal.shows.applyAnimeRelationSync, {
    userId,
    rootAnilistId,
    syncedAt,
    shows,
    onlyWhileTracked,
  });

  await ctx.runMutation(internal.shows.ensureNextMainlineAnimeEntryActive, {
    userId,
    relationRootAnilistId: rootAnilistId,
  });

  return {
    rootAnilistId,
    synced: true,
    discoveredShows: shows.length,
    insertedUserShows: syncResult.insertedUserShows,
    autoTrackedInserted: syncResult.autoTrackedInserted,
  };
}

export const applyAnimeRelationSync = internalMutation({
  args: {
    userId: v.id("users"),
    rootAnilistId: v.number(),
    syncedAt: v.number(),
    shows: v.array(v.object(showInput)),
    // For an anime that was just added: its other seasons only come along while it is still there.
    onlyWhileTracked: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    let insertedUserShows = 0;
    let autoTrackedInserted = 0;

    // Looking up the seasons took a while, and the viewer can have removed them meanwhile.
    const { rootShow, userShowsForRoot, tracksFranchise } = await getTrackedAnimeFranchise(ctx, args.userId, args.rootAnilistId);
    const tracksRoot = userShowsForRoot.some((entry) => entry.showId === rootShow?._id);
    if (!tracksFranchise || (args.onlyWhileTracked && !tracksRoot)) {
      return { insertedUserShows, autoTrackedInserted };
    }

    for (const showPayload of args.shows) {
      const { showId } = await ensureShowRecord(ctx, showPayload, "relationSync");
      const isRoot = showPayload.anilistId === args.rootAnilistId;

      const existingUserShow = await ctx.db
        .query("userShows")
        .withIndex("by_user_show", (q) =>
          q.eq("userId", args.userId).eq("showId", showId)
        )
        .unique();

      if (existingUserShow) {
        await ctx.db.patch(existingUserShow._id, {
          relationRootAnilistId: args.rootAnilistId,
          ...(isRoot
            ? {
                isAutoTracked: false,
                lastRelationSyncAt: args.syncedAt,
              }
            : {
                isAutoTracked: true,
              }),
        });
        await upsertFeedProjectionForUserShow(ctx, existingUserShow._id);
        continue;
      }

      const newUserShowId = await ctx.db.insert("userShows", {
        userId: args.userId,
        showId,
        status: "plan_to_watch",
        mediaType: "anime" as const,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        isAutoTracked: !isRoot,
        relationRootAnilistId: args.rootAnilistId,
        ...(isRoot ? { lastRelationSyncAt: args.syncedAt } : {}),
        addedAt: now,
      });

      await upsertFeedProjectionForUserShow(ctx, newUserShowId);
      insertedUserShows += 1;
      if (!isRoot) {
        autoTrackedInserted += 1;
      }
    }

    return {
      insertedUserShows,
      autoTrackedInserted,
    };
  },
});

export const ensureNextMainlineAnimeEntryActive = internalMutation({
  args: {
    userId: v.id("users"),
    relationRootAnilistId: v.number(),
  },
  handler: async (ctx, args) => {
    const settings = await getUserAnimeHomeSettingsFromDb(ctx, args.userId);
    if (settings.completionBehavior !== "auto_pause_others_keep_next") {
      return { activated: false, userShowId: null as Id<"userShows"> | null };
    }

    const relatedUserShows = await ctx.db
      .query("userShows")
      .withIndex("by_user_relation_root", (q) =>
        q.eq("userId", args.userId).eq("relationRootAnilistId", args.relationRootAnilistId)
      )
      .collect();

    const entries = (
      await Promise.all(
        relatedUserShows.map(async (userShow) => {
          const show = await ctx.db.get(userShow.showId);
          if (!show || show.mediaType !== "anime") {
            return null;
          }

          const watchedEpisodes = Math.max(
            0,
            Math.floor(userShow.watchedEpisodesCount ?? 0)
          );
          const totalEpisodes =
            typeof show.totalEpisodes === "number" ? show.totalEpisodes : null;
          const remainingEpisodes =
            totalEpisodes === null ? null : Math.max(totalEpisodes - watchedEpisodes, 0);

          return {
            userShowId: userShow._id,
            mediaType: "anime" as const,
            title: show.title,
            firstAired: show.firstAired ?? null,
            animeSeason: show.animeSeason ?? null,
            animeSeasonYear: show.animeSeasonYear ?? null,
            anilistFormat: show.anilistFormat ?? null,
            anilistId: show.anilistId ?? null,
            malId: show.malId ?? null,
            status: userShow.status,
            watchedEpisodes,
            remainingEpisodes,
            isAutoTracked: userShow.isAutoTracked ?? false,
            lastWatchedAt: userShow.lastWatchedAt ?? userShow.addedAt,
            autoPausedAt: userShow.autoPausedAt ?? null,
          };
        })
      )
    ).filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const nextEntry = findNextMainlineAnimeEntryToActivate(
      entries,
      sortProjectionAnimeCandidates,
      isProjectionMainlineAnime
    );

    if (!nextEntry) {
      return { activated: false, userShowId: null as Id<"userShows"> | null };
    }

    if (nextEntry.status !== "paused") {
      return { activated: false, userShowId: nextEntry.userShowId };
    }

    if (nextEntry.autoPausedAt === null) {
      return { activated: false, userShowId: nextEntry.userShowId };
    }

    const nextStatus: UserShowStatus = hasWatchlistProgress(nextEntry)
      ? "watching"
      : "plan_to_watch";

    await ctx.db.patch(nextEntry.userShowId, {
      status: nextStatus,
      statusChangedAt: Date.now(),
      droppedAt: undefined,
      completedAt: undefined,
      autoPausedAt: undefined,
    });
    await upsertFeedProjectionForUserShow(ctx, nextEntry.userShowId);

    return {
      activated: true,
      userShowId: nextEntry.userShowId,
      status: nextStatus,
    };
  },
});

export const getAnimeRelationSyncCandidates = internalQuery({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const userShows = await ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();

    const rootBySyncAt = new Map<number, number>();

    for (const userShow of userShows) {
      if (userShow.status === "dropped") {
        continue;
      }

      const show = await ctx.db.get(userShow.showId);
      if (!show || show.mediaType !== "anime") {
        continue;
      }

      const rootAnilistId =
        userShow.relationRootAnilistId ??
        show.rootAnilistId ??
        show.anilistId;

      if (typeof rootAnilistId !== "number") {
        continue;
      }

      const previousSyncAt = rootBySyncAt.get(rootAnilistId) ?? 0;
      const syncedAt = Math.max(
        previousSyncAt,
        userShow.lastRelationSyncAt ?? 0,
        show.lastRelationSyncAt ?? 0
      );

      rootBySyncAt.set(rootAnilistId, syncedAt);
    }

    return Array.from(rootBySyncAt.entries())
      .map(([rootAnilistId, lastSyncedAt]) => ({ rootAnilistId, lastSyncedAt }))
      .sort((a, b) => a.lastSyncedAt - b.lastSyncedAt);
  },
});

export const getAnimeRelationSyncCandidateForRoot = internalQuery({
  args: {
    userId: v.id("users"),
    relationRootAnilistId: v.number(),
  },
  handler: async (ctx, args) => {
    const { rootShow, userShowsForRoot, tracksFranchise } = await getTrackedAnimeFranchise(
      ctx,
      args.userId,
      args.relationRootAnilistId
    );
    const lastSyncedAt = Math.max(
      rootShow?.lastRelationSyncAt ?? 0,
      ...userShowsForRoot.map((entry) => entry.lastRelationSyncAt ?? 0)
    );

    return { rootAnilistId: args.relationRootAnilistId, lastSyncedAt, tracksFranchise };
  },
});

/** What the user tracks of an anime and its other seasons. */
async function getTrackedAnimeFranchise(ctx: QueryCtx, userId: Id<"users">, relationRootAnilistId: number) {
  const rootShow = await ctx.db
    .query("shows")
    .withIndex("by_anilistId", (q) => q.eq("anilistId", relationRootAnilistId))
    .unique();
  const userShowsForRoot = await ctx.db
    .query("userShows")
    .withIndex("by_user_relation_root", (q) =>
      q.eq("userId", userId).eq("relationRootAnilistId", relationRootAnilistId)
    )
    .collect();
  return {
    rootShow,
    userShowsForRoot,
    tracksFranchise:
      userShowsForRoot.length > 0 ||
      (await userTracksAnyFranchiseShow(ctx, userId, relationRootAnilistId, rootShow)),
  };
}

const FRANCHISE_TRACKING_PROBE_LIMIT = 50;

/** True when the user already tracks the franchise root or any entry that points at it. */
async function userTracksAnyFranchiseShow(
  ctx: QueryCtx,
  userId: Id<"users">,
  relationRootAnilistId: number,
  rootShow: Doc<"shows"> | null
): Promise<boolean> {
  const franchiseShows = await ctx.db
    .query("shows")
    .withIndex("by_rootAnilistId", (q) => q.eq("rootAnilistId", relationRootAnilistId))
    .take(FRANCHISE_TRACKING_PROBE_LIMIT);
  const showIds = new Set(franchiseShows.map((show) => show._id));
  if (rootShow) {
    showIds.add(rootShow._id);
  }

  for (const showId of showIds) {
    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();
    if (userShow) {
      return true;
    }
  }
  return false;
}

export const addAnimeToWatchlistWithRelations = action({
  args: showInput,
  handler: async (ctx, args): Promise<AddAnimeToWatchlistResult> => {
    if (args.mediaType !== "anime") {
      const result: WatchlistMutationResult = await ctx.runMutation(
        api.shows.addToWatchlist,
        args
      );
      return {
        ...result,
        synced: false,
        rootAnilistId: null,
        discoveredShows: 0,
        insertedUserShows: 0,
        autoTrackedInserted: 0,
      };
    }

    const userId = await getCurrentUserId(ctx);
    const now = Date.now();

    let resolvedPayload: ShowPayload = {
      ...args,
      mediaType: "anime",
      lastUpdated: now,
    };

    let rootAnilistId = args.anilistId;

    if (typeof rootAnilistId !== "number" && typeof args.malId === "number") {
      const resolvedFromMal = await getAniListMediaByMalId(args.malId).catch(
        () => null
      );
      if (resolvedFromMal?.anilistId) {
        rootAnilistId = resolvedFromMal.anilistId;
        resolvedPayload = buildShowPayloadFromNormalized(resolvedFromMal, {
          ...args,
          mediaType: "anime",
          anilistId: resolvedFromMal.anilistId,
          malId: resolvedFromMal.malId ?? args.malId,
          rootAnilistId: resolvedFromMal.anilistId,
          lastUpdated: now,
        });
      }
    }

    if (typeof rootAnilistId === "number") {
      resolvedPayload = {
        ...resolvedPayload,
        anilistId: rootAnilistId,
        rootAnilistId,
        lastUpdated: now,
      };
    }

    const addResult: WatchlistMutationResult = await ctx.runMutation(
      api.shows.addToWatchlist,
      resolvedPayload
    );

    if (typeof rootAnilistId !== "number") {
      return {
        ...addResult,
        synced: false,
        rootAnilistId: null,
        discoveredShows: 0,
        insertedUserShows: 0,
        autoTrackedInserted: 0,
      };
    }

    // Best-effort relation sync: don't abort watchlist add on sync failure
    try {
      const effectiveRelationMode: AnimeHomeRelationMode = await ctx.runQuery(
        internal.shows.getEffectiveAnimeRelationModeForRootForUser,
        {
          userId,
          relationRootAnilistId: rootAnilistId,
        }
      );

      const syncResult = await syncAnimeRelationRoot(
        ctx,
        userId,
        rootAnilistId,
        effectiveRelationMode === "all_relations",
        true
      );
      return {
        ...addResult,
        ...syncResult,
        rootAnilistId,
      };
    } catch (error) {
      console.error("Failed anime relation sync after watchlist add", {
        userId,
        rootAnilistId,
        error,
      });
      // Sync failed but watchlist add succeeded; return partial success state
      return {
        ...addResult,
        synced: false,
        rootAnilistId,
        discoveredShows: 0,
        insertedUserShows: 0,
        autoTrackedInserted: 0,
      };
    }
  },
});

export const syncTrackedAnimeRelations = action({
  args: {
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const now = Date.now();
    const syncSettings: {
      globalRelationMode: AnimeHomeRelationMode;
      franchiseModes: {
        relationRootAnilistId: number;
        relationMode: AnimeHomeRelationMode;
      }[];
    } = await ctx.runQuery(internal.shows.getAnimeRelationSyncSettingsForUser, {
      userId,
    });

    const relationModeByRoot = new Map<number, AnimeHomeRelationMode>();
    for (const row of syncSettings.franchiseModes) {
      relationModeByRoot.set(row.relationRootAnilistId, row.relationMode);
    }

    const candidates: { rootAnilistId: number; lastSyncedAt: number }[] =
      await ctx.runQuery(internal.shows.getAnimeRelationSyncCandidates, {
        userId,
      });

    const staleCandidates = candidates
      .filter((candidate: { rootAnilistId: number; lastSyncedAt: number }) =>
        args.force
          ? true
          : now - candidate.lastSyncedAt >= RELATION_SYNC_THROTTLE_MS
      )
      .slice(0, RELATION_SYNC_BATCH_LIMIT);

    const results: AnimeRelationSyncResult[] = [];

    for (const candidate of staleCandidates) {
      const relationMode =
        relationModeByRoot.get(candidate.rootAnilistId) ??
        syncSettings.globalRelationMode;
      const result = await syncAnimeRelationRoot(
        ctx,
        userId,
        candidate.rootAnilistId,
        relationMode === "all_relations"
      );
      results.push(result);
    }

    return {
      scannedRoots: candidates.length,
      syncedRoots: results.filter((entry) => entry.synced).length,
      results,
    };
  },
});

export const getAnimeRelationSyncSettingsForUser = internalQuery({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const homeSettings = await getUserAnimeHomeSettingsFromDb(ctx, args.userId);
    const franchiseRows = await ctx.db
      .query("userAnimeFranchiseSettings")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();

    return {
      globalRelationMode: homeSettings.relationMode,
      franchiseModes: franchiseRows.map((row) => ({
        relationRootAnilistId: row.relationRootAnilistId,
        relationMode: row.relationMode as AnimeHomeRelationMode,
      })),
    };
  },
});

export const getEffectiveAnimeRelationModeForRootForUser = internalQuery({
  args: {
    userId: v.id("users"),
    relationRootAnilistId: v.number(),
  },
  handler: async (ctx, args) => {
    return getEffectiveAnimeRelationModeFromDb(
      ctx,
      args.userId,
      args.relationRootAnilistId
    );
  },
});

export const getUserAnimeHomeSettings = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    return getUserAnimeHomeSettingsFromDb(ctx, userId);
  },
});

export const setUserAnimeHomeSettings = mutation({
  args: {
    relationMode: v.optional(animeHomeRelationModeValidator),
    completionBehavior: v.optional(animeCompletionBehaviorValidator),
    pausedSectionMode: v.optional(homePausedSectionModeValidator),
    watchlistAirtimeMode: v.optional(watchlistAirtimeModeValidator),
    lastKnownUpdatedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);

    const existing = await ctx.db
      .query("userAnimeHomeSettings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();

    const current = existing
      ? {
          relationMode: existing.relationMode as AnimeHomeRelationMode,
          completionBehavior: existing.completionBehavior as AnimeCompletionBehavior,
          pausedSectionMode:
            (existing.pausedSectionMode as HomePausedSectionMode | undefined) ??
            DEFAULT_HOME_PAUSED_SECTION_MODE,
          watchlistAirtimeMode:
            (existing.watchlistAirtimeMode as WatchlistAirtimeMode | undefined) ??
            DEFAULT_WATCHLIST_AIRTIME_MODE,
        }
      : {
          relationMode: DEFAULT_ANIME_HOME_RELATION_MODE,
          completionBehavior: DEFAULT_ANIME_COMPLETION_BEHAVIOR,
          pausedSectionMode: DEFAULT_HOME_PAUSED_SECTION_MODE,
          watchlistAirtimeMode: DEFAULT_WATCHLIST_AIRTIME_MODE,
        };
    if (
      existing &&
      typeof args.lastKnownUpdatedAt === "number" &&
      existing.updatedAt > args.lastKnownUpdatedAt
    ) {
      throw new Error("Settings were changed by a newer request.");
    }

    const next = {
      relationMode: args.relationMode ?? current.relationMode,
      completionBehavior: args.completionBehavior ?? current.completionBehavior,
      pausedSectionMode: args.pausedSectionMode ?? current.pausedSectionMode,
      watchlistAirtimeMode: args.watchlistAirtimeMode ?? current.watchlistAirtimeMode,
      updatedAt: Date.now(),
    };

    if (existing) {
      await ctx.db.patch(existing._id, next);
    } else {
      await ctx.db.insert("userAnimeHomeSettings", {
        userId,
        ...next,
      });
    }
    if (next.watchlistAirtimeMode !== current.watchlistAirtimeMode) {
      await refreshWatchlistPush(ctx, userId);
    }

    return {
      relationMode: next.relationMode,
      completionBehavior: next.completionBehavior,
      pausedSectionMode: next.pausedSectionMode,
      watchlistAirtimeMode: next.watchlistAirtimeMode,
      updatedAt: next.updatedAt,
    };
  },
});

export const getAnimeFranchiseHomeSettings = query({
  args: {
    relationRootAnilistId: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const homeSettings = await getUserAnimeHomeSettingsFromDb(ctx, userId);
    const franchiseRelationMode = await getFranchiseRelationModeFromDb(
      ctx,
      userId,
      args.relationRootAnilistId
    );
    const rootShow = await ctx.db
      .query("shows")
      .withIndex("by_anilistId", (q) => q.eq("anilistId", args.relationRootAnilistId))
      .unique();
    const userShowsForRoot = await ctx.db
      .query("userShows")
      .withIndex("by_user_relation_root", (q) =>
        q.eq("userId", userId).eq("relationRootAnilistId", args.relationRootAnilistId)
      )
      .collect();
    const lastRelationSyncAt = Math.max(
      rootShow?.lastRelationSyncAt ?? 0,
      ...userShowsForRoot.map((entry) => entry.lastRelationSyncAt ?? 0)
    );

    return {
      globalRelationMode: homeSettings.relationMode,
      franchiseRelationMode,
      effectiveRelationMode:
        franchiseRelationMode ?? homeSettings.relationMode,
      completionBehavior: homeSettings.completionBehavior,
      lastRelationSyncAt: lastRelationSyncAt > 0 ? lastRelationSyncAt : null,
    };
  },
});

export const setAnimeFranchiseRelationMode = mutation({
  args: {
    relationRootAnilistId: v.number(),
    relationMode: v.union(v.literal("inherit"), animeHomeRelationModeValidator),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);

    const existing = await ctx.db
      .query("userAnimeFranchiseSettings")
      .withIndex("by_user_root", (q) =>
        q.eq("userId", userId).eq("relationRootAnilistId", args.relationRootAnilistId)
      )
      .unique();

    if (args.relationMode === "inherit") {
      if (existing) {
        await ctx.db.delete(existing._id);
      }
      return { relationMode: null };
    }

    const payload = {
      relationMode: args.relationMode,
      updatedAt: Date.now(),
    };

    if (existing) {
      await ctx.db.patch(existing._id, payload);
    } else {
      await ctx.db.insert("userAnimeFranchiseSettings", {
        userId,
        relationRootAnilistId: args.relationRootAnilistId,
        ...payload,
      });
    }

    return { relationMode: args.relationMode };
  },
});

export const syncAnimeRelationsForRoot = action({
  args: {
    relationRootAnilistId: v.number(),
    force: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    AnimeRelationSyncResult & { relationMode: AnimeHomeRelationMode; skipped?: boolean }
  > => {
    const userId = await getCurrentUserId(ctx);
    const effectiveRelationMode: AnimeHomeRelationMode = await ctx.runQuery(
      internal.shows.getEffectiveAnimeRelationModeForRootForUser,
      {
        userId,
        relationRootAnilistId: args.relationRootAnilistId,
      }
    );
    const candidate: { rootAnilistId: number; lastSyncedAt: number; tracksFranchise: boolean } =
      await ctx.runQuery(internal.shows.getAnimeRelationSyncCandidateForRoot, {
        userId,
        relationRootAnilistId: args.relationRootAnilistId,
      });
    const lastSyncedAt = candidate.lastSyncedAt;

    // Relation sync extends franchises the user already tracks. Viewing an anime must never
    // add it: explicit adds go through addAnimeToWatchlistWithRelations.
    if (
      !candidate.tracksFranchise ||
      (args.force !== true &&
      lastSyncedAt > 0 &&
      Date.now() - lastSyncedAt < FRANCHISE_AUTO_SYNC_FRESH_MS)
    ) {
      return {
        synced: false,
        rootAnilistId: args.relationRootAnilistId,
        discoveredShows: 0,
        insertedUserShows: 0,
        autoTrackedInserted: 0,
        relationMode: effectiveRelationMode,
        skipped: true,
      };
    }

    const result = await syncAnimeRelationRoot(
      ctx,
      userId,
      args.relationRootAnilistId,
      effectiveRelationMode === "all_relations"
    );

    return {
      ...result,
      relationMode: effectiveRelationMode,
    };
  },
});

export const pruneUserAnimeFranchiseEntries = internalMutation({
  args: {
    userId: v.id("users"),
    relationRootAnilistId: v.number(),
    allowedAnilistIds: v.array(v.number()),
  },
  handler: async (ctx, args) => {
    const allowedAnilistIds = new Set(args.allowedAnilistIds);
    const relatedUserShows = await ctx.db
      .query("userShows")
      .withIndex("by_user_relation_root", (q) =>
        q.eq("userId", args.userId).eq("relationRootAnilistId", args.relationRootAnilistId)
      )
      .collect();

    let removedCount = 0;

    for (const userShow of relatedUserShows) {
      if (!userShow.isAutoTracked) {
        continue;
      }

      const watchedEpisodesCount = userShow.watchedEpisodesCount ?? 0;
      if (watchedEpisodesCount > 0) {
        continue;
      }

      if (userShow.status !== "plan_to_watch") {
        continue;
      }

      const show = await ctx.db.get(userShow.showId);
      const showAnilistId = show?.anilistId;
      if (typeof showAnilistId === "number" && allowedAnilistIds.has(showAnilistId)) {
        continue;
      }

      const watchedEpisodes = await ctx.db
        .query("watchedEpisodes")
        .withIndex("by_user_show", (q) =>
          q.eq("userId", args.userId).eq("showId", userShow.showId)
        )
        .collect();

      for (const entry of watchedEpisodes) {
        await ctx.db.delete(entry._id);
      }

      await deleteFeedProjectionForUserShow(ctx, userShow._id);
      await ctx.db.delete(userShow._id);
      removedCount += 1;
    }

    return {
      removedCount,
      scanned: relatedUserShows.length,
    };
  },
});

export const pruneAnimeFranchiseToCoreRelations = action({
  args: {
    relationRootAnilistId: v.number(),
  },
  handler: async (
    ctx,
    args
  ): Promise<{ removedCount: number; scanned: number }> => {
    const userId = await getCurrentUserId(ctx);
    const { shows } = await buildAnimeRelationPayloads(args.relationRootAnilistId, false);
    const allowedAnilistIds = shows
      .map((show) => show.anilistId)
      .filter((value): value is number => typeof value === "number");

    return ctx.runMutation(internal.shows.pruneUserAnimeFranchiseEntries, {
      userId,
      relationRootAnilistId: args.relationRootAnilistId,
      allowedAnilistIds,
    });
  },
});

export const upsertShow = mutation({
  args: showInput,
  handler: async (ctx, args) => {
    await getCurrentUserId(ctx);
    return ensureShowRecordId(ctx, args);
  },
});

export const getShowById = internalQuery({
  args: {
    showId: v.id("shows"),
  },
  handler: async (ctx, args) => ctx.db.get(args.showId),
});

async function cachedBroadcast(ctx: MutationCtx, tvmazeId: number, date: string, season: number, episode: number) {
  const buckets = await ctx.db.query("scheduleCache")
    .withIndex("by_date_type", q => q.eq("date", date).eq("mediaType", "tv")).take(2);
  if (buckets.length !== 1) return null;
  try {
    const entries: { showId: string; episode?: { seasonNumber: number; episodeNumber: number; airDate?: string } }[] =
      JSON.parse(buckets[0].episodes);
    const matches = entries.filter(e => e.showId === "tvmaze:" + tvmazeId &&
      e.episode?.seasonNumber === season && e.episode.episodeNumber === episode);
    const stamp = matches[0]?.episode?.airDate;
    if (matches.length === 1 && stamp?.startsWith(date + "T") && /(?:Z|[+-]\d\d:\d\d)$/.test(stamp)) {
      return Date.parse(stamp);
    }
  } catch { return null; }
  return null;
}

export const upsertShowByInternalId = internalMutation({
  args: {
    showId: v.id("shows"),
    expectedVersion: v.string(),
    latestSingle: v.optional(v.object({ season: v.number(), episode: v.number(), date: v.number() })),
    latestBatch: v.optional(v.object({ season: v.number(), size: v.number(), date: v.number() })),
    laterDates: v.optional(v.array(v.object({ season: v.number(), episode: v.number(), date: v.number() }))),
    recentDates: v.optional(v.array(v.object({ season: v.number(), episode: v.number(), date: v.number() }))),
    streamingFinale: v.optional(v.boolean()),
    show: v.object(showInput),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.get(args.showId);
    if (!existing) {
      throw new Error("Show not found");
    }

    if (showRefreshVersion(existing) !== args.expectedVersion) {
      return null;
    }
    const matched = currentWindow(existing);
    if (matched?.phase === "matched") {
      const verified = matched.group.previous + matched.group.episodes.length;
      // An individual detail request can hit an older cache after the
      // shared worker has already moved real watches into the new season.
      if ((args.show.totalEpisodes ?? 0) < verified || (args.show.releasedEpisodes ?? 0) < verified ||
          (args.show.totalSeasons ?? 0) < Math.max(...matched.targets.map(t => t.season))) return null;
    }
    const hold = matched && listingHold(matched, Date.now(), postponedRows(existing, matched, Date.now()));
    // This count is never stored before its time. The same response can still
    // say that a part of the batch moved, so read its later dates first.
    const tooEarly = !!hold && (args.show.releasedEpisodes ?? 0) > Math.max(existing.releasedEpisodes ?? 0, hold.released) &&
      !precedesListing(matched.group, args.latestSingle?.date);
    // The announced time was read without its listing, so there is no window.
    const gap = announcedGap(existing, Date.now());
    if (gap && existing.tmdbId === args.show.tmdbId &&
        (args.show.releasedEpisodes ?? 0) > Math.max(existing.releasedEpisodes ?? 0, gap.previous) &&
        !(args.latestSingle && gap.entries.every(e =>
          args.latestSingle!.date < Date.parse(e.day) - 86400000))) return null;
    // The worker saw the premiere move. An older cached answer still counts it.
    if (existing.tmdbId === args.show.tmdbId &&
        countsMovedPremiere(existing, matched, args.show.releasedEpisodes, args.latestSingle?.date, Date.now())) return null;
    const movedListing = existing.tmdbId === args.show.tmdbId ? movedWindow(existing, args.laterDates, Date.now()) : undefined;
    let postponements = existing.postponedEpisodes;
    // An import only knows about this move, or that it was reversed, if it is newer.
    const observedAt = Math.max(Date.now(), existing.lastUpdated + 1);
    let observed = false;
    const armed = !!existing.timedReleaseAt && Date.now() < existing.timedReleaseAt;
    const slots = armed ? await timedSlots(ctx, existing) : [];
    // Slots with the same numbers are postponed below, with their new dates.
    if (matched && movedListing && !movedListing.postponed.every(p =>
      slots.some(slot => slot.season === p.season && slot.episode === p.episode))) {
      const { window, postponed } = movedListing;
      const active = activePostponements(existing);
      const previous = postponed.map(p => active.find(a => a.season === p.season && a.episode === p.episode));
      const changed = window || postponed.some((p, i) =>
        previous[i]?.date !== p.date || previous[i]?.originalAt !== p.originalAt);
      if (changed) {
        postponements = [...active.filter(p => !previous.includes(p)), ...postponed];
        observed = true;
        await ctx.db.patch(existing._id, { ...(window && { episodeWindow: window }), postponedEpisodes: postponements,
          lastUpdated: observedAt });
        const keys = window ? listedKeys(matched)
          : postponedKeys({ ...existing, postponedEpisodes: postponements }, matched, Date.now());
        await retractListing(ctx, existing, matched, keys);
        // An early watch stays out of the released count until the new day.
        await retimeEarlyWatches(ctx, existing._id, postponed.flatMap(({ season, episode, date, originalAt }, i) =>
          [originalAt, ...(previous[i] ? [previous[i].date] : [])].map(at => ({ season, episode, at, next: date }))));
        await refreshWithdrawnListing(ctx, existing._id, keys);
      }
      // The timer still counts the moved rows. The listing has its own clock,
      // which opens whatever is left of the batch.
      if (armed) {
        await ctx.db.patch(existing._id, { timedReleaseAt: undefined, timedReleaseCount: undefined });
        return null;
      }
    }
    if (tooEarly && !slots.some(slot => args.laterDates?.some(d =>
      d.season === slot.season && d.episode === slot.episode && d.date > slot.at))) return null;
    // The known Sunday broadcast isn't a postponement of Friday's stream.
    // A fresh change before airtime can retract an armed slot below.
    // After publication only the shared worker can retract the calendar,
    // the count and every viewer's effective credit together.
    if (args.show.tmdbId === DEXTER_FINALE.tmdbId &&
        ((args.streamingFinale && args.show.totalEpisodes === 20 && args.show.totalSeasons === 2 &&
          existing.timedReleaseAt === (existing.streamingRelease?.at ?? DEXTER_FINALE.at)) ||
          (Date.now() >= (existing.streamingRelease?.at ?? DEXTER_FINALE.at) && existing.releasedEpisodes === 20 &&
           (args.show.releasedEpisodes ?? 0) < 20)) &&
        await hasStreamingFinale(ctx, existing)) return null;
    // Only the shared import has both providers' historical season sizes.
    // Switching the original 472-episode snapshot to the combined listing
    // here would temporarily count five split marks toward the new season.
    if (existing.mediaType === "tv" && needsSplitReview(existing) &&
        ((args.show.releasedEpisodes ?? 0) < 472 || (args.show.totalEpisodes ?? 0) < 472)) {
      return null;
    }
    // An empty response or a date-only count cannot supersede an armed
    // timer. A later date for any one of the actual slots can. The moved
    // slot need not be the first upcoming episode in the new response.
    if (existing.timedReleaseAt && Date.now() < existing.timedReleaseAt) {
      if (!existing.tvmazeId || !existing.tmdbId || existing.tmdbId !== args.show.tmdbId ||
          !args.laterDates?.length) return null;
      const pending = slots;
      const moved = pending.filter(slot => args.laterDates?.some(next => next.season === slot.season &&
        next.episode === slot.episode && next.date > slot.at));
      if (!moved.length) return null;
      const postponed = activePostponements(existing).filter(p =>
        !moved.some(slot => p.season === slot.season && p.episode === slot.episode));
      for (const slot of moved) {
        const dates = args.laterDates.filter(e => e.season === slot.season && e.episode === slot.episode);
        if (dates.length !== 1) return null;
        postponed.push({ ...dates[0], originalAt: slot.at });
      }
      observed = true;
      await ctx.db.patch(existing._id, { postponedEpisodes: postponed, lastUpdated: observedAt });
      // The announced listing has its own timer. It must not open the old day.
      const withdrawn = postponedWindow({ ...existing, postponedEpisodes: postponed }, Date.now());
      if (matched && withdrawn) {
        await ctx.db.patch(existing._id, { episodeWindow: withdrawn });
        await refreshWithdrawnListing(ctx, existing._id, listedKeys(matched));
      }
      await retractSlots(ctx, existing, moved, postponed);
      const survivors = pending.filter(slot => !moved.includes(slot));
      if (survivors.length) {
        // Re-arm only the confirmed siblings under a new version. The
        // obsolete full-season callback will fail its version check.
        const last = survivors[survivors.length - 1];
        const patch = { timedReleaseCount: survivors.length, lastUpdated: observedAt };
        await ctx.db.patch(existing._id, patch);
        await ctx.scheduler.runAt(last.at, internal.scheduleConfidence.publishTimedEpisode, {
          showId: existing._id, version: showRefreshVersion({ ...existing, ...patch }),
          episode: { seasonNumber: last.season, episodeNumber: last.episode, airTimestamp: last.at,
            airDate: new Date(last.at).toISOString() },
        });
        return null;
      }
      if (args.show.releasedEpisodes !== existing.releasedEpisodes) {
        // A partial batch invalidates the timer but cannot publish its
        // other date-only siblings or shrink an already released backlog.
        await ctx.db.patch(args.showId, { timedReleaseAt: undefined, timedReleaseCount: undefined });
        return null;
      }
    }
    // A later timestamp can itself be corrected. A fresh positive date
    // for this coordinate can lift the hold once its old clock passed,
    // unless another exact slot is still pending. A blank cannot.
    const delays = activePostponements({ ...existing, postponedEpisodes: postponements });
    const corrections: { season: number; episode: number; at: number; next: number; day: number; originalAt: number }[] = [];
    if (!existing.timedReleaseAt && delays.length && args.recentDates?.length &&
        existing.tmdbId === args.show.tmdbId) {
      const held = await pendingAirtimes(ctx, existing);
      for (const p of delays) {
        if (p.originalAt > Date.now() || held.some(s => s.season === p.season && s.episode === p.episode)) continue;
        const dates = args.recentDates.filter(e => e.season === p.season && e.episode === p.episode);
        if (dates.length === 1 && (dates[0].date <= p.originalAt || dates[0].date + 86400000 <= Date.now())) {
          corrections.push({ season: p.season, episode: p.episode, at: p.date, originalAt: p.originalAt,
            day: dates[0].date, next: Math.max(p.originalAt, dates[0].date) });
        }
      }
    }
    const retained = delays.filter(p => !corrections.some(e => e.season === p.season && e.episode === p.episode));
    if (retained.length && args.show.releasedEpisodes !== undefined &&
        args.show.releasedEpisodes > (existing.releasedEpisodes ?? 0) &&
        args.show.releasedEpisodes + retained.length > (args.show.totalEpisodes ?? existing.totalEpisodes ?? 0)) {
      return null;
    }
    // A partial drop can have several entries today and more next week.
    // No single last episode or complete same-day batch exists in that
    // case. Match every recent coordinate before accepting an increase.
    if (existing.mediaType === "tv" && existing.tvmazeId && existing.tmdbId === args.show.tmdbId &&
        args.recentDates?.length && (args.show.releasedEpisodes ?? 0) > (existing.releasedEpisodes ?? 0)) {
      const held = await pendingAirtimes(ctx, existing);
      if (args.recentDates.some(e => held.some(slot => e.season === slot.season &&
          (e.episode === slot.episode || slot.episode === 1) && e.date <= slot.at &&
          slot.at < e.date + 30 * 3600000))) return null;
      if (retained.some(p => args.recentDates?.some(e =>
          e.season === p.season && e.episode === p.episode && e.date < p.date))) return null;
    }
    // Midnight can arrive before the nightly job has armed its timer.
    // A full, contiguous last season can have just one timed premiere.
    const batch = args.latestBatch;
    if (batch && existing.mediaType === "tv" && existing.tvmazeId && existing.tmdbId === args.show.tmdbId &&
        existing.releasedEpisodes != null && args.show.releasedEpisodes === existing.releasedEpisodes + batch.size &&
        args.show.totalSeasons === batch.season && args.show.totalEpisodes === args.show.releasedEpisodes &&
        batch.date <= Date.now() && Date.now() < batch.date + 86400000) {
      const date = formatUtcDateKey(new Date(batch.date));
      const at = await cachedBroadcast(ctx, existing.tvmazeId, date, batch.season, 1);
      if (at && at > Date.now() && at < batch.date + 86400000) return null;
    }
    // A network's local broadcast day can also end after UTC midnight.
    const last = args.latestSingle;
    if (last && existing.mediaType === "tv" && existing.tvmazeId && existing.tmdbId === args.show.tmdbId &&
        existing.releasedEpisodes != null && args.show.releasedEpisodes === existing.releasedEpisodes + 1 &&
        last.date <= Date.now() && Date.now() < last.date + 30 * 3600000) {
      for (const offset of [0, 86400000]) {
        if (last.date + offset + 86400000 <= Date.now()) continue;
        const date = formatUtcDateKey(new Date(last.date + offset));
        const at = await cachedBroadcast(ctx, existing.tvmazeId, date, last.season, last.episode);
        if (at && at > Date.now() && at < last.date + 30 * 3600000) return null;
      }
    }
    // These two announced premieres are missing from TMDB's totals.
    // A withdrawn listing or newer season details can still supersede them.
    const missing = existing.tmdbId === 232230 && existing.tvmazeId === 70766 &&
        existing.imdbId === "tt28618556" && args.show.totalSeasons === 1
      ? { date: "2027-01-16", season: 2, episode: 1, total: 14 }
      : existing.tmdbId === 226174 && existing.tvmazeId === 66872 &&
        existing.imdbId === "tt26591147" && args.show.totalSeasons === 3
      ? { date: "2027-01-22", season: 3, episode: 2, total: 37 } : null;
    // A second date-only CBS listing removes the "latest single" signal.
    // Until the last verified slot, the two dates cannot publish both.
    if (missing?.episode === 2 && existing.tvmazeId && args.show.tmdbId === existing.tmdbId &&
        args.show.releasedEpisodes === 37 && (existing.releasedEpisodes === 35 || existing.releasedEpisodes === 36) &&
        Date.now() >= Date.parse("2027-01-21") && Date.now() < Date.parse("2027-01-22T03:00:00Z")) {
      const at = await cachedBroadcast(ctx, existing.tvmazeId, missing.date, 3, 2);
      if (at === Date.parse("2027-01-22T03:00:00Z")) return null;
    }
    if (missing && existing.tvmazeId && args.show.tmdbId === existing.tmdbId &&
        (existing.totalEpisodes ?? 0) >= missing.total &&
        args.show.totalEpisodes === missing.total - 1 && args.show.releasedEpisodes === missing.total - 1) {
      const at = await cachedBroadcast(ctx, existing.tvmazeId, missing.date, missing.season, missing.episode);
      if (at && (at === existing.timedReleaseAt ||
          ((existing.releasedEpisodes ?? 0) >= missing.total && at <= Date.now()))) return null;
    }
    const payload = buildShowPatch(args.show, existing);
    // The response was requested a moment before the move was recorded.
    if (observed) payload.lastUpdated = Math.max(payload.lastUpdated, observedAt);
    if (existing.checklistGap && existing.mediaType === "tv" && existing.tmdbId === args.show.tmdbId &&
        (args.show.releasedEpisodes ?? 0) > existing.checklistGap.previous) {
      (payload as Partial<Doc<"shows">>).checklistGap = undefined;
    }
    if (!existing.timedReleaseAt && postponements && retained.length !== postponements.length) {
      await restoreReleasedSlots(ctx, existing, corrections);
      await retimeEarlyWatches(ctx, existing._id, corrections);
      await ctx.db.patch(existing._id, { postponedEpisodes: retained.length ? retained : undefined });
    }
    if (existing.timedReleaseAt) {
      // A newer detail result can withdraw the episode (e.g. postponement).
      await ctx.db.patch(args.showId, { ...payload, timedReleaseAt: undefined, timedReleaseCount: undefined });
      return args.showId;
    }
    await ctx.db.patch(args.showId, payload);
    return args.showId;
  },
});

async function refreshShowMetadataAndRepairTracking(
  ctx: ActionCtx,
  showId: Id<"shows">,
  options?: {
    repairUserId?: Id<"users">;
    projectionUserShowId?: Id<"userShows">;
    skipBroadAggregateRepair?: boolean;
    force?: boolean;
  }
): Promise<
  | {
      refreshed: false;
      repairedUsers: number;
      resumedUserShows: number;
      externalShowId: string | null;
      reason: "show_not_found" | "unsupported_show_source" | "not_tracked" | "throttled" | "superseded";
    }
  | {
      refreshed: true;
      repairedUsers: number;
      resumedUserShows: number;
      externalShowId: string | null;
      totalEpisodes: number | null;
      releasedEpisodes: number | null;
      totalSeasons: number | null;
      status: string | null;
      reason: "ok";
    }
> {
  const show = await ctx.runQuery(internal.shows.getShowById, { showId });
  if (!show) {
    return {
      refreshed: false,
      repairedUsers: 0,
      resumedUserShows: 0,
      externalShowId: null,
      reason: "show_not_found" as const,
    };
  }

  const bypassThrottle = shouldBypassTrackedShowMetadataRefreshThrottle(show);
  if (
    options?.force !== true &&
    !bypassThrottle &&
    Date.now() - show.lastUpdated < REFRESH_THROTTLE_MS
  ) {
    if (options?.projectionUserShowId !== undefined) {
      await ctx.runMutation(internal.shows.refreshProjectionForUserShow, {
        userShowId: options.projectionUserShowId,
      });
    }

    console.info("Skipping tracked show metadata refresh because show was updated recently", {
      showId,
      lastUpdated: show.lastUpdated,
    });

    return {
      refreshed: false,
      repairedUsers: 0,
      resumedUserShows: 0,
      externalShowId: getShowRouteId(show),
      reason: "throttled" as const,
    };
  }

  let targetUserShows: Array<Doc<"userShows">> = [];
  if (options?.repairUserId !== undefined) {
    const userShow: Doc<"userShows"> | null = await ctx.runQuery(
      internal.shows.findUserShowByUserAndShowId,
      {
        userId: options.repairUserId,
        showId,
      }
    );
    targetUserShows = userShow ? [userShow] : [];
  } else if (options?.skipBroadAggregateRepair !== true) {
    targetUserShows = await ctx.runQuery(internal.shows.findUserShowByShowId, {
      showId,
    });
  }

  if (options?.repairUserId !== undefined) {
    if (targetUserShows.length === 0) {
      return {
        refreshed: false,
        repairedUsers: 0,
        resumedUserShows: 0,
        externalShowId: getShowRouteId(show),
        reason: "not_tracked" as const,
      };
    }
  } else if (options?.skipBroadAggregateRepair === true) {
    const hasTrackedUserShow = await ctx.runQuery(internal.shows.hasTrackedUserShowByShowId, {
      showId,
    });
    if (!hasTrackedUserShow) {
      return {
        refreshed: false,
        repairedUsers: 0,
        resumedUserShows: 0,
        externalShowId: getShowRouteId(show),
        reason: "not_tracked" as const,
      };
    }
  }

  const latest = await fetchLatestNormalizedShowForExistingShow(show);
  if (!latest) {
    return {
      refreshed: false,
      repairedUsers: 0,
      resumedUserShows: 0,
      externalShowId: getShowRouteId(show),
      reason: "unsupported_show_source" as const,
    };
  }

  const releasedEpisodeCount = getReleasedEpisodeCountForResume(latest);
  const previousReleasedEpisodeCount =
    typeof show.releasedEpisodes === "number"
      ? Math.max(0, Math.floor(show.releasedEpisodes))
      : null;
  const releasedEpisodeCountIncreased =
    releasedEpisodeCount !== null &&
    (previousReleasedEpisodeCount === null || releasedEpisodeCount > previousReleasedEpisodeCount);

  const refreshedShowId = await ctx.runMutation(internal.shows.upsertShowByInternalId, {
    showId,
    expectedVersion: showRefreshVersion(show),
    latestSingle: latest.latestSingle,
    latestBatch: latest.latestBatch,
    laterDates: latest.laterDates,
    recentDates: latest.recentDates,
    streamingFinale: latest.streamingFinale,
    show: buildShowPayloadFromNormalized(latest, {
      tvdbId: latest.tvdbId ?? show.tvdbId,
    }),
  });
  if (refreshedShowId === null) {
    return {
      refreshed: false,
      repairedUsers: 0,
      resumedUserShows: 0,
      externalShowId: getShowRouteId(show),
      reason: "superseded",
    };
  }

  const repairedUsers = new Set<string>();
  if (options?.repairUserId !== undefined) {
    await ctx.runAction(internal.shows.rebuildUserShowTrackingAggregatesForUser, {
      userId: options.repairUserId,
    });
    repairedUsers.add(String(options.repairUserId));
  } else if (options?.skipBroadAggregateRepair !== true) {
    for (const userShow of targetUserShows) {
      await ctx.runAction(internal.shows.rebuildUserShowTrackingAggregatesForUser, {
        userId: userShow.userId,
      });
      repairedUsers.add(String(userShow.userId));
    }
  }

  const resumeSummary: { resumed: number } =
    releasedEpisodeCountIncreased && !isHistoricalCatalogue(latest, latest.latestReleaseAt)
      ? await ctx.runAction(internal.shows.runResumeCompletedUserShowsForNewReleasedEpisodes, {
          showId: refreshedShowId,
          releasedEpisodeCount,
          latestReleaseAt: latest.latestReleaseAt,
        })
      : { resumed: 0 };

  await ctx.runAction(internal.shows.runRefreshProjectionsForShow, {
    showId: refreshedShowId,
  });

  return {
    refreshed: true,
    repairedUsers: repairedUsers.size,
    resumedUserShows: resumeSummary.resumed,
    externalShowId: getShowRouteId({
      mediaType: latest.mediaType,
      tmdbId: latest.tmdbId,
      anilistId: latest.anilistId,
      malId: latest.malId,
      tvmazeId: latest.tvmazeId,
    }),
    totalEpisodes: latest.totalEpisodes ?? null,
    releasedEpisodes: releasedEpisodeCount,
    totalSeasons: latest.totalSeasons ?? null,
    status: latest.status ?? null,
    reason: "ok" as const,
  };
}

export const refreshTrackedShowMetadata = action({
  args: showLookupInput,
  handler: async (ctx, args): ReturnType<typeof refreshShowMetadataAndRepairTracking> => {
    const userId = await getCurrentUserId(ctx);
    const show = await ctx.runQuery(internal.shows.findShowByLookupForRefresh, args);
    if (!show) {
      return {
        refreshed: false,
        repairedUsers: 0,
        resumedUserShows: 0,
        externalShowId: null,
        reason: "show_not_found" as const,
      };
    }

    const userShow: Doc<"userShows"> | null = await ctx.runQuery(
      internal.shows.findUserShowByUserAndShowId,
      {
        userId,
        showId: show._id,
      }
    );
    if (!userShow) {
      return {
        refreshed: false,
        repairedUsers: 0,
        resumedUserShows: 0,
        externalShowId: getShowRouteId(show),
        reason: "not_tracked" as const,
      };
    }

    return refreshShowMetadataAndRepairTracking(ctx, show._id, {
      projectionUserShowId: userShow._id,
      skipBroadAggregateRepair: true,
    });
  },
});

export const repairShowMetadataById = internalAction({
  args: {
    showId: v.id("shows"),
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, args): ReturnType<typeof refreshShowMetadataAndRepairTracking> => {
    return refreshShowMetadataAndRepairTracking(ctx, args.showId, {
      force: args.force,
    });
  },
});

export const repairShowMetadataByProvider = action({
  args: {
    importToken: v.string(),
    ...showLookupInput,
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, args): ReturnType<typeof refreshShowMetadataAndRepairTracking> => {
    requireScheduleConfidenceImportToken(args.importToken);
    const show = await ctx.runQuery(internal.shows.findShowByLookupForRefresh, {
      tmdbId: args.tmdbId,
      tvdbId: args.tvdbId,
      anilistId: args.anilistId,
      malId: args.malId,
      tvmazeId: args.tvmazeId,
      mediaType: args.mediaType,
    });
    if (!show) {
      return {
        refreshed: false,
        repairedUsers: 0,
        resumedUserShows: 0,
        externalShowId: null,
        reason: "show_not_found" as const,
      };
    }

    return refreshShowMetadataAndRepairTracking(ctx, show._id, {
      force: args.force ?? true,
    });
  },
});

export const markUserShowAutoPausedForRepair = internalMutation({
  args: {
    userShowId: v.id("userShows"),
    autoPausedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const userShow = await ctx.db.get(args.userShowId);
    if (!userShow) {
      throw new Error("User show not found");
    }

    if (userShow.watchingWithOthers) {
      return {
        userShowId: args.userShowId,
        status: userShow.status,
        autoPausedAt: userShow.autoPausedAt ?? null,
        skippedWatchingWithOthers: true,
      };
    }

    await ctx.db.patch(args.userShowId, {
      status: "paused",
      statusChangedAt: args.autoPausedAt,
      completedAt: undefined,
      droppedAt: undefined,
      autoPausedAt: args.autoPausedAt,
      ...NO_HOME_REWATCH,
    });
    await upsertFeedProjectionForUserShow(ctx, args.userShowId);

    return { userShowId: args.userShowId, status: "paused", autoPausedAt: args.autoPausedAt };
  },
});

export const auditTrackedShowHealthForUser = internalAction({
  args: {
    userId: v.id("users"),
    continueCursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{
    scanned: number;
    continueCursor: string | null;
    isDone: boolean;
    issues: Array<{
      externalShowId: string | null;
      title: string;
      mediaType: "tv" | "anime" | "movie";
      status: UserShowStatus;
      watchedEpisodesCount: number;
      storedTotalEpisodes: number | null;
      liveTotalEpisodes: number | null;
      staleMetadata: boolean;
      shouldResumeFromAutoPause: boolean;
      homeVisibilityRisk: boolean;
      notes: string[];
    }>;
  }> => {
    const pageSize = Math.max(1, Math.min(args.pageSize ?? AUDIT_PAGE_SIZE_DEFAULT, AUDIT_PAGE_SIZE_MAX));
    const userShowsPage: {
      page: Array<Doc<"userShows">>;
      continueCursor: string;
      isDone: boolean;
    } = await ctx.runQuery(internal.shows.getUserShowsByUserIdForAudit, {
      userId: args.userId,
      paginationOpts: {
        cursor: args.continueCursor ?? null,
        numItems: pageSize,
      },
    });

    const today = new Date();
    const startDate = formatUtcDateKey(today);
    const endDateObj = new Date(today);
    endDateObj.setUTCDate(endDateObj.getUTCDate() + 119);
    const endDate = formatUtcDateKey(endDateObj);

    const futureCounts: Array<{ routeId: string; futureCount: number }> = await ctx.runQuery(
      internal.schedule.getFutureUpcomingCountsForWatchlistForUser,
      {
        userId: args.userId,
        startDate,
        endDate,
        mediaFilter: "tv",
      }
    );
    const futureCountByRoute = new Map(
      futureCounts.map((entry) => [entry.routeId, entry.futureCount] as const)
    );

    const results: Array<{
      externalShowId: string | null;
      title: string;
      mediaType: "tv" | "anime" | "movie";
      status: UserShowStatus;
      watchedEpisodesCount: number;
      storedTotalEpisodes: number | null;
      liveTotalEpisodes: number | null;
      staleMetadata: boolean;
      shouldResumeFromAutoPause: boolean;
      homeVisibilityRisk: boolean;
      notes: string[];
    }> = [];

    for (const userShow of userShowsPage.page) {
      const show: Doc<"shows"> | null = await ctx.runQuery(internal.shows.getShowById, {
        showId: userShow.showId,
      });
      if (!show) {
        continue;
      }

      let latest: NormalizedShow | null = null;
      const wasRecentlyUpdated = Date.now() - show.lastUpdated < AUDIT_LIVE_LOOKUP_FRESH_MS;
      if (wasRecentlyUpdated) {
        latest = null;
      } else {
        try {
          latest = await fetchLatestNormalizedShowForExistingShow(show);
        } catch (error) {
          results.push({
            externalShowId: getShowRouteId(show),
            title: show.title,
            mediaType: show.mediaType,
            status: userShow.status,
            watchedEpisodesCount: Math.max(0, Math.floor(userShow.watchedEpisodesCount ?? 0)),
            storedTotalEpisodes:
              typeof show.totalEpisodes === "number" ? show.totalEpisodes : null,
            liveTotalEpisodes: null,
            staleMetadata: false,
            shouldResumeFromAutoPause: false,
            homeVisibilityRisk: false,
            notes: [
              "metadata refresh failed during audit",
              error instanceof Error ? error.message : "Unknown error",
            ],
          });
          continue;
        }
      }
      const watchedEpisodesCount = Math.max(0, Math.floor(userShow.watchedEpisodesCount ?? 0));
      const storedTotalEpisodes = typeof show.totalEpisodes === "number" ? show.totalEpisodes : null;
      const liveTotalEpisodes = typeof latest?.totalEpisodes === "number" ? latest.totalEpisodes : null;
      const staleMetadata =
        liveTotalEpisodes !== null && storedTotalEpisodes !== liveTotalEpisodes;
      const shouldResumeFromAutoPause =
        userShow.status === "paused" &&
        typeof userShow.autoPausedAt === "number" &&
        liveTotalEpisodes !== null &&
        watchedEpisodesCount < liveTotalEpisodes;

      let homeVisibilityRisk = false;
      const notes: string[] = [];

      if (staleMetadata) {
        notes.push(`stored total ${storedTotalEpisodes ?? "unknown"} vs live ${liveTotalEpisodes}`);
      }

      if (wasRecentlyUpdated) {
        notes.push("skipped live provider lookup because metadata is still fresh");
      }

      if (shouldResumeFromAutoPause) {
        notes.push("auto-paused despite new episodes now existing");
      }

      if (show.mediaType === "tv" && typeof show.tmdbId === "number") {
        const routeId = `tmdb:tv:${show.tmdbId}`;
        const remainingEpisodes =
          storedTotalEpisodes === null ? null : Math.max(storedTotalEpisodes - watchedEpisodesCount, 0);
        const futureUpcomingCount = futureCountByRoute.get(routeId) ?? 0;
        const futureCountValue =
          typeof futureUpcomingCount === "number" ? futureUpcomingCount : 0;

        if (
          userShow.status === "watching" &&
          liveTotalEpisodes !== null &&
          watchedEpisodesCount < liveTotalEpisodes &&
          (remainingEpisodes === 0 ||
            (typeof remainingEpisodes === "number" &&
              futureCountValue >= Math.max(remainingEpisodes, 1)))
        ) {
          homeVisibilityRisk = true;
          notes.push("TV home feed may hide this due to stale totals or future-count filter");
        }
      }

      if (staleMetadata || shouldResumeFromAutoPause || homeVisibilityRisk) {
        results.push({
          externalShowId: getShowRouteId(show),
          title: show.title,
          mediaType: show.mediaType,
          status: userShow.status,
          watchedEpisodesCount,
          storedTotalEpisodes,
          liveTotalEpisodes,
          staleMetadata,
          shouldResumeFromAutoPause,
          homeVisibilityRisk,
          notes,
        });
      }
    }

    return {
      scanned: userShowsPage.page.length,
      continueCursor: userShowsPage.isDone ? null : userShowsPage.continueCursor,
      isDone: userShowsPage.isDone,
      issues: results,
    };
  },
});

export const findShowByTitle = internalQuery({
  args: {
    title: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return null;
    }

    const normalizedSearch = args.title.toLowerCase().trim();
    if (!normalizedSearch) {
      return null;
    }

    const matches = await ctx.db
      .query("shows")
      .withIndex("by_title", (q) => q.eq("titleLower", normalizedSearch))
      .collect();

    return pickBestLookupCandidate(matches);
  },
});

export const deleteShowAndUserData = internalMutation({
  args: {
    showId: v.id("shows"),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return { success: false, reason: "unauthenticated" };
    }

    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) =>
        q.eq("userId", args.userId).eq("showId", args.showId)
      )
      .unique();

    if (!userShow) {
      return { success: false, reason: "userShow not found" };
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) =>
        q.eq("userId", args.userId).eq("showId", args.showId)
      )
      .collect();

    const feedProjections = await ctx.db
      .query("feedProjections")
      .withIndex("by_user_show", (q) =>
        q.eq("userId", args.userId).eq("showId", args.showId)
      )
      .collect();

    for (const entry of watchedEpisodes) {
      await ctx.db.delete(entry._id);
    }

    for (const entry of feedProjections) {
      await ctx.db.delete(entry._id);
    }

    await ctx.db.delete(userShow._id);

    return {
      success: true,
      watchedEpisodesDeleted: watchedEpisodes.length,
      feedProjectionsDeleted: feedProjections.length,
    };
  },
});

export const findUserShowByShowId = internalQuery({
  args: {
    showId: v.id("shows"),
  },
  handler: async (ctx, args) =>
    ctx.db
      .query("userShows")
      .withIndex("by_showId", (q) => q.eq("showId", args.showId))
      .collect(),
});

export const hasTrackedUserShowByShowId = internalQuery({
  args: {
    showId: v.id("shows"),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("userShows")
      .withIndex("by_showId", (q) => q.eq("showId", args.showId))
      .take(1);
    return rows.length > 0;
  },
});

export const findUserShowByUserAndShowId = internalQuery({
  args: {
    userId: v.id("users"),
    showId: v.id("shows"),
  },
  handler: async (ctx, args) =>
    ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) =>
        q.eq("userId", args.userId).eq("showId", args.showId)
      )
      .unique(),
});

// Keep temporary watches off the canonical episode index until there is
// one defensible mapping. All changes, including projection and stats,
// are part of the same mutation as consuming a receipt.
async function consumeListingReceipts(
  ctx: MutationCtx, show: Doc<"shows">, viewer: Doc<"userShows">,
  assignments: { receipt: ListingReceipt; targets: NonNullable<Doc<"shows">["episodeWindow"]>["targets"] }[],
) {
  if (!assignments.length) return;
  const consumed = new Set<ListingReceipt>();
  for (const { receipt, targets } of assignments) {
    if (!targets.length) continue;
    for (const target of targets) await attachReceipt(ctx, viewer, receipt, target);
    consumed.add(receipt);
  }
  const rest = viewer.listingReceipts?.filter(r => !consumed.has(r));
  const viewerPatch: Partial<Doc<"userShows">> = { listingReceipts: rest?.length ? rest : undefined };
  if (viewer.status === "plan_to_watch" && consumed.size > 0) {
    viewerPatch.status = "watching";
    viewerPatch.statusChangedAt = Date.now();
  }
  await ctx.db.patch(viewer._id, viewerPatch);
  await refreshUserShowTrackingAggregates(ctx, viewer.userId, show._id, { deriveStatus: false });
  const latestViewer = await ctx.db.get(viewer._id);
  if (latestViewer && typeof show.releasedEpisodes === "number" && show.releasedEpisodes > 0 &&
      releasedWatchCount(latestViewer, Date.now(), show.releasedEpisodes) >= show.releasedEpisodes &&
      typeof latestViewer.newEpisodeSignalAt === "number" &&
      latestViewer.newEpisodeSignalAt > (latestViewer.lastWatchedAt ?? latestViewer.addedAt ?? 0)) {
    await ctx.db.patch(latestViewer._id, { newEpisodeSignalAt: undefined });
    await upsertFeedProjectionForUserShowDoc(ctx, { ...latestViewer, newEpisodeSignalAt: undefined }, show);
  }
}

export async function settleListingReceipts(
  ctx: MutationCtx, show: Doc<"shows">, viewer: Doc<"userShows">,
) {
  const window = currentWindow(show);
  if (!viewer.listingReceipts?.length || window?.phase !== "matched") return;
  const decision = matchRelease(window.group, [window.group.anchor, ...window.targets], Date.now(), window.trailingTitles);
  if (decision.kind !== "matched") return;
  const assignments = viewer.listingReceipts.flatMap(receipt => {
    // A title that points to another row is left saved. The viewer picks the
    // right episode or removes the watch from Details.
    if (!settlesReceipt(window, receipt)) return [];
    const match = decision.matches.find(m => m.episodeId === receipt.episodeId);
    return match ? [{ receipt, targets: [match.target] }] : [];
  });
  await consumeListingReceipts(ctx, show, viewer, assignments);
}

// Take back only what attachReceipt created for a replaced episode. A watch the
// viewer marked, imported or watched again is theirs, and stays.
export async function reopenReceipts(
  ctx: MutationCtx, viewer: Doc<"userShows">, { group, targets }: NonNullable<Doc<"shows">["episodeWindow"]>,
) {
  const receipts = [...(viewer.listingReceipts ?? [])];
  // An intermediate replacement can have a number in neither set of targets.
  const watches = await ctx.db.query("watchedEpisodes").withIndex("by_user_show", q =>
    q.eq("userId", viewer.userId).eq("showId", viewer.showId)).collect();
  let reopened = false;
  for (const entry of watches) {
    const origins = entry.listingOrigins?.filter(r => matchingReceipt(group, r));
    if (!origins?.length || (entry.watchCount ?? 1) !== 1 || !entry.providerEpisodeId?.startsWith("tmdb:") ||
        !origins.some(r => entry.sourceEpisodeId === "tvmaze:" + r.episodeId && entry.watchedAt === r.watchedAt) ||
        targets.some(t => t.season === entry.season && t.episode === entry.episode &&
          entry.providerEpisodeId === "tmdb:" + t.id)) continue;
    receipts.push(...origins.filter(r =>
      !receipts.some(saved => saved.tvmazeId === r.tvmazeId && saved.episodeId === r.episodeId)));
    await ctx.db.delete(entry._id);
    reopened = true;
  }
  if (!reopened) return;
  await ctx.db.patch(viewer._id, { listingReceipts: receipts });
  await refreshUserShowTrackingAggregates(ctx, viewer.userId, viewer.showId, { deriveStatus: false });
  const now = Date.now(), show = await ctx.db.get(viewer.showId), latest = await ctx.db.get(viewer._id);
  if (!show || latest?.status !== "completed" || !hasUncoveredRelease(latest, show, show.releasedEpisodes ?? 0, now)) return;
  const resumed = { status: "watching" as const, completedAt: undefined, statusChangedAt: now,
    newEpisodeSignalAt: Math.max(latest.newEpisodeSignalAt ?? 0, now) };
  await ctx.db.patch(viewer._id, resumed);
  await upsertFeedProjectionForUserShowDoc(ctx, { ...latest, ...resumed }, show);
}

const listingLookup = { tmdbId: v.number(), tvmazeId: v.number(), episodeId: v.number() };

async function listingOwner(
  ctx: MutationCtx, ids: { tmdbId: number; tvmazeId: number; episodeId: number },
) {
  const userId = await getCurrentUserId(ctx);
  const show = await findShowByLookup(ctx, { mediaType: "tv", tmdbId: ids.tmdbId });
  const window = show && currentWindow(show);
  if (!show || !window || window.group.tvmazeId !== ids.tvmazeId || show.tmdbId !== ids.tmdbId) {
    throw new ConvexError("This listing has changed. Reopen the show to see its latest episodes.");
  }
  const viewer = await ctx.db.query("userShows")
    .withIndex("by_user_show", q => q.eq("userId", userId).eq("showId", show._id)).unique();
  const episode = window.group.episodes.find(e => e.id === ids.episodeId);
  if (!viewer || !episode) throw new ConvexError("This episode is no longer on your list.");
  const receipt = receiptFor(viewer.listingReceipts, window.group, episode);
  return { show, window, viewer, episode, receipt };
}

export const setListingWatched = mutation({
  args: {
    ...listingLookup, watched: v.boolean(), availableAt: v.number(),
    confirmedEarly: v.optional(v.boolean()), originalWatch: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const lookupShow = await findShowByLookup(ctx, { mediaType: "tv", tmdbId: args.tmdbId });
    const lookupWindow = lookupShow && currentWindow(lookupShow);
    const lookupViewer = lookupShow ? await ctx.db.query("userShows")
      .withIndex("by_user_show", q => q.eq("userId", userId).eq("showId", lookupShow._id)).unique() : null;
    // Allow Undo on an orphaned saved receipt after a withdrawn window was replaced.
    if (!args.watched && lookupShow && lookupViewer &&
        lookupShow.tmdbId === args.tmdbId && lookupShow.tvmazeId === args.tvmazeId &&
        (!lookupWindow || lookupWindow.group.tvmazeId !== args.tvmazeId ||
          !lookupWindow.group.episodes.some(e => e.id === args.episodeId))) {
      const orphaned = lookupViewer.listingReceipts?.find(r =>
        r.tvmazeId === args.tvmazeId && r.episodeId === args.episodeId);
      if (!orphaned) return false;
      if (args.originalWatch !== orphaned.watchedAt || args.availableAt !== Date.parse(orphaned.day)) {
        throw new ConvexError("This watch changed on another device. Check the updated listing.");
      }
      const kept = (lookupViewer.listingReceipts ?? []).filter(r => r !== orphaned);
      const listingReceipts = kept.length ? kept : undefined;
      await ctx.db.patch(lookupViewer._id, { listingReceipts });
      await upsertFeedProjectionForUserShowDoc(ctx, { ...lookupViewer, listingReceipts }, lookupShow);
      return true;
    }
    const { show, window, viewer, episode, receipt } = await listingOwner(ctx, args);
    const disputed = !args.watched && receipt && receiptNeedsReview(window, receipt);
    if ((window.phase === "matched" && !disputed) || args.availableAt !== episode.availableAt) {
      throw new ConvexError("This listing has changed. Check the updated episode list.");
    }
    if (args.watched === !!receipt) return false;
    if (receipt && args.originalWatch !== receipt.watchedAt) {
      throw new ConvexError("This watch changed on another device. Check the updated listing.");
    }
    const now = Date.now();
    const early = now < episode.availableAt;
    const kept = (viewer.listingReceipts ?? []).filter(r => r !== receipt);
    const { episodes, previous } = window.group;
    const index = episodes.indexOf(episode);
    const moved = postponedRows(show, window, now);
    // A split or merged batch opens as a whole. Otherwise the count follows the
    // listed order, without the episodes that were postponed.
    const whole = window.phase !== "matched" && window.targets.length > 0 && window.targets.length !== episodes.length;
    const postponed = whole ? moved.length > 0 && moved.every(Boolean) : !!moved[index];
    if (args.watched) {
      if (window.phase !== "waiting" || !window.ready || window.targets.length || postponed ||
          (early && (!args.confirmedEarly || now < Date.parse(episode.day) - 14 * 3600000))) {
        throw new ConvexError("Check the release time and confirm only an episode you have seen.");
      }
      kept.push({
        tvmazeId: window.group.tvmazeId, episodeId: episode.id, watchedAt: now,
        season: episode.season, episode: episode.episode,
        day: episode.day, label: episode.title || "Episode " + episode.episode,
        ...(early && { confirmedEarly: true }),
      });
    }
    const listingReceipts = kept.length ? kept : undefined;
    const nextViewerBase = { ...viewer, listingReceipts };
    // Undo makes the episode new again. Treat the viewer as if they had not
    // finished it when it opened, whether or not TMDB lists it yet.
    const released = show.releasedEpisodes ?? 0;
    const before = whole ? 0 : index - moved.slice(0, index).filter(Boolean).length;
    const undone = !args.watched && !early && !postponed && (viewer.watchedEpisodesCount ?? 0) > 0;
    const listedNow = undone && window.phase === "waiting" && window.ready && !window.targets.length;
    const releasedNow = undone && released > previous + before &&
      hasUncoveredRelease(nextViewerBase, show, released, now);
    const shouldResume = viewer.status === "completed"
      ? releasedNow || (listedNow && viewer.watchingWithOthers === true)
      : (releasedNow || listedNow) && hasReleaseSinceAutoPause(viewer, episode.availableAt, now);
    const viewerPatch: Partial<Doc<"userShows">> = {
      listingReceipts,
      ...(shouldResume && {
        status: "watching" as const,
        completedAt: undefined,
        autoPausedAt: undefined,
        statusChangedAt: now,
      }),
      ...(releasedNow && (shouldResume || viewer.status === "watching") && {
        newEpisodeSignalAt: Math.max(viewer.newEpisodeSignalAt ?? 0, episode.availableAt),
      }),
    };
    await ctx.db.patch(viewer._id, viewerPatch);
    await upsertFeedProjectionForUserShowDoc(ctx, { ...viewer, ...viewerPatch }, show);
    return true;
  },
});

export const matchListingWatch = mutation({
  args: {
    ...listingLookup, originalWatch: v.number(),
    targets: v.array(v.object({ id: v.number(), season: v.number(), episode: v.number() })),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { show, window, viewer, receipt } = await listingOwner(ctx, args);
    const reviewing = window.phase === "review" ||
      (window.phase === "matched" && receipt && receiptNeedsReview(window, receipt));
    if (!reviewing || !receipt || receipt.watchedAt !== args.originalWatch ||
        !args.targets.length || new Set(args.targets.map(t => t.id)).size !== args.targets.length) {
      throw new ConvexError("These episodes changed. Please check your selection.");
    }
    const targets = args.targets.map(t => {
      const index = window.targets.findIndex(entry => entry.id === t.id && entry.episode === t.episode && entry.season === t.season);
      const target = window.targets[index];
      if (!target || Date.parse(target.day) > Date.now() ||
          index + window.group.previous >= (show.releasedEpisodes ?? 0) ||
          target.season > (show.totalSeasons ?? 0) || target.day <= window.group.anchor.day ||
          Math.abs(Date.parse(target.day) - Date.parse(receipt.day)) > 86400000) {
        throw new ConvexError("Choose a released episode from this listing.");
      }
      return target;
    });
    await consumeListingReceipts(ctx, show, viewer, [{ receipt, targets }]);
    return true;
  },
});

export const getUserShowTracking = query({
  args: showLookupInput,
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!hasLookupArgs(args)) {
      return {
        showId: null,
        inWatchlist: false,
        status: null,
        watchedEpisodes: 0,
        isFavorite: false,
        relationRootAnilistId: null,
        watchingWithOthers: false,
        watchingWithNames: [],
        homeRewatchActive: false,
        homeRewatchStartedAt: null as number | null,
        canStartHomeRewatch: false,
      };
    }

    const show = await findShowByLookup(ctx, args);
    if (!show) {
      return {
        showId: null,
        inWatchlist: false,
        status: null,
        watchedEpisodes: 0,
        isFavorite: false,
        relationRootAnilistId: null,
        watchingWithOthers: false,
        watchingWithNames: [],
        homeRewatchActive: false,
        homeRewatchStartedAt: null as number | null,
        canStartHomeRewatch: false,
      };
    }

    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .unique();

    const favoriteEntry = await ctx.db
      .query("userFavorites")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .unique();

    let watchedEpisodesCount = userShow?.watchedEpisodesCount;
    const shouldRecomputeWatchedEpisodesCount =
      userShow !== null &&
      (watchedEpisodesCount == null ||
        (typeof watchedEpisodesCount === "number" &&
          typeof show.totalEpisodes === "number" &&
          watchedEpisodesCount > show.totalEpisodes));

    if (shouldRecomputeWatchedEpisodesCount && userShow) {
      const watchedEpisodes = await ctx.db
        .query("watchedEpisodes")
        .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
        .take(5000);

      watchedEpisodesCount = computeWatchedEpisodeAggregates(
        watchedEpisodes,
        show
      ).watchedEpisodesCount;
    }

    const resolvedWatchedEpisodesCount = Math.max(
      0,
      Math.floor(watchedEpisodesCount ?? 0)
    );

    const window = userShow && currentWindow(show);
    const hasMatchingReceipts = !!(window && userShow?.listingReceipts?.some(r => matchingReceipt(window.group, r)));
    // The batch is matched for everyone, but this viewer's saved title fits a
    // different row. Show only them the choice between the listed episodes.
    const hasDisputedReceipts = window?.phase === "matched" && !!userShow?.listingReceipts?.some(r =>
      matchingReceipt(window.group, r) && receiptNeedsReview(window, r));
    const settling = window?.phase === "matched" && !!userShow?.listingReceipts?.some(r => settlesReceipt(window, r));
    const hasOrphanedReceipts = !!(userShow?.listingReceipts?.some(r => !window || !matchingReceipt(window.group, r)));
    const verified = window?.phase === "matched" && !settling &&
      (show.releasedEpisodes ?? 0) >= window.group.previous + window.group.episodes.length
      ? { tmdbId: window.group.tmdbId, previous: window.group.previous, anchor: window.group.anchor,
          targets: window.targets.slice(0, window.group.episodes.length) } : undefined;
    // Return just the count, not all episode keys (to avoid 1MB limit)
    // Episode keys will be loaded per-season via getWatchedEpisodesForSeason
    return {
      showId: getExternalShowId(show),
      inWatchlist: userShow !== null,
      status: userShow?.status ?? null,
      watchedEpisodes: resolvedWatchedEpisodesCount,
      confirmedRelease: show.confirmedRelease ?? null,
      airtimes: await detailAirtimes(ctx, show, userShow, userId),
      verifiedChecklist: verified,
      listing: userShow && window &&
        (hasOrphanedReceipts || hasDisputedReceipts || (window.phase !== "matched" &&
          (hasMatchingReceipts ||
            (window.ready && !window.targets.length && (show.releasedEpisodes ?? 0) <= window.group.previous)))) ? {
        window: hasDisputedReceipts ? { ...window, phase: "review" as const } : window,
        receipts: userShow.listingReceipts ?? [], released: show.releasedEpisodes ?? 0,
        title: show.title, image: show.backdropUrl ?? show.posterUrl,
      } : undefined,
      progressAliases: userShow ? watchedAliases(userShow) : [],
      isFavorite: favoriteEntry !== null,
      relationRootAnilistId:
        userShow?.relationRootAnilistId ?? show.rootAnilistId ?? show.anilistId ?? null,
      watchingWithOthers: userShow?.watchingWithOthers ?? false,
      watchingWithNames: userShow?.watchingWithNames ?? [],
      homeRewatchActive: userShow?.homeRewatchActive === true,
      homeRewatchStartedAt: userShow?.homeRewatchActive ? (userShow.homeRewatch?.startedAt ?? null) : null,
      canStartHomeRewatch: userShow !== null && canStartHomeRewatch(show, userShow, Date.now()),
    };
  },
});

export const repairTrackingForShow = mutation({
  args: showLookupInput,
  handler: async (ctx, args): Promise<{
    patched: boolean;
    watchedEpisodesCount: number;
    watchedTotalCount: number;
    watchedRuntimeMinutes: number;
    status: UserShowStatus | null;
    projectionUpdated: boolean;
    reason: "ok" | "show_not_found" | "not_tracked" | "invalid_lookup";
  }> => {
    const userId = await getCurrentUserId(ctx);
    if (!hasLookupArgs(args)) {
      return {
        patched: false,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        status: null,
        projectionUpdated: false,
        reason: "invalid_lookup",
      };
    }

    const show = await findShowByLookup(ctx, args);
    if (!show) {
      return {
        patched: false,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        status: null,
        projectionUpdated: false,
        reason: "show_not_found",
      };
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, show._id);
    if (!refreshed) {
      return {
        patched: false,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        status: null,
        projectionUpdated: false,
        reason: "not_tracked",
      };
    }

    console.info("Repaired tracking for one user/show", {
      showId: show._id,
      userShowId: refreshed.userShowId,
      status: refreshed.status,
      watchedEpisodesCount: refreshed.watchedEpisodesCount,
    });

    return {
      patched: refreshed.patched,
      watchedEpisodesCount: refreshed.watchedEpisodesCount,
      watchedTotalCount: refreshed.watchedTotalCount,
      watchedRuntimeMinutes: refreshed.watchedRuntimeMinutes,
      status: refreshed.status,
      projectionUpdated: refreshed.projectionUpdated,
      reason: "ok",
    };
  },
});

export const repairMyShowsTrackingBatch = mutation({
  args: {
    continueCursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{
    scanned: number;
    patched: number;
    watchedEpisodesCount: number;
    watchedTotalCount: number;
    watchedRuntimeMinutes: number;
    continueCursor: string | null;
    isDone: boolean;
  }> => {
    const userId = await getCurrentUserId(ctx);
    const pageSize = Math.max(
      1,
      Math.min(
        args.pageSize ?? TARGETED_TRACKING_REPAIR_PAGE_SIZE,
        TARGETED_TRACKING_REPAIR_PAGE_SIZE_MAX
      )
    );
    const page = await ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .paginate({
        numItems: pageSize,
        cursor: args.continueCursor ?? null,
      });

    let patched = 0;
    let watchedEpisodesCount = 0;
    let watchedTotalCount = 0;
    let watchedRuntimeMinutes = 0;

    for (const userShow of page.page) {
      const refreshed = await refreshUserShowTrackingAggregatesForDoc(
        ctx,
        userShow,
        { deriveStatus: false }
      );

      if (!refreshed) {
        continue;
      }

      if (refreshed.patched) {
        patched += 1;
      }
      watchedEpisodesCount += refreshed.watchedEpisodesCount;
      watchedTotalCount += refreshed.watchedTotalCount;
      watchedRuntimeMinutes += refreshed.watchedRuntimeMinutes;
    }

    console.info("Repaired tracking batch for current user", {
      scanned: page.page.length,
      patched,
      isDone: page.isDone,
    });

    return {
      scanned: page.page.length,
      patched,
      watchedEpisodesCount,
      watchedTotalCount,
      watchedRuntimeMinutes,
      continueCursor: page.isDone ? null : page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const getWatchedEpisodesForSeason = query({
  args: {
    ...showLookupInput,
    season: v.number(),
    // Also return episodes finished from an early listing that are out but not
    // on the checklist yet. Only the widget asks, so it can skip them.
    includeListingReceipts: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!hasLookupArgs(args)) {
      return [] as string[];
    }

    const show = await findShowByLookup(ctx, args);
    if (!show) {
      return [] as string[];
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show_season_episode", (q) =>
        q.eq("userId", userId).eq("showId", show._id).eq("season", args.season)
      )
      .collect();

    const watched = watchedEpisodes.map((entry) => `${entry.season}:${entry.episode}`);
    if (!args.includeListingReceipts) return watched;
    const viewer = await ctx.db.query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id)).unique();
    if (!viewer) return watched;
    const finished = Array.from(finishedPositions(show, viewer, Date.now()))
      .filter((key) => key.startsWith(args.season + ":"));
    return Array.from(new Set([...watched, ...finished]));
  },
});

export const getWatchedSeasonProgress = query({
  args: showLookupInput,
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!hasLookupArgs(args)) {
      return [] as { season: number; watchedEpisodes: number }[];
    }

    const show = await findShowByLookup(ctx, args);
    if (!show) {
      return [] as { season: number; watchedEpisodes: number }[];
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .collect();

    const watchedBySeason = new Map<number, Set<number>>();
    for (const entry of filterWatchedEpisodesWithinKnownShowBounds(watchedEpisodes, show)) {
      const episodesForSeason = watchedBySeason.get(entry.season) ?? new Set<number>();
      episodesForSeason.add(entry.episode);
      watchedBySeason.set(entry.season, episodesForSeason);
    }

    return Array.from(watchedBySeason.entries())
      .map(([season, episodeSet]) => ({
        season,
        watchedEpisodes: episodeSet.size,
      }))
      .sort((a, b) => a.season - b.season);
  },
});



export const getRelatedAnimeForShow = query({
  args: showLookupInput,
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!hasLookupArgs(args)) {
      return [] as {
        title: string;
        mediaType: "anime";
        posterUrl: string | null;
        backdropUrl: string | null;
        firstAired: string | null;
        anilistId: number | null;
        malId: number | null;
        anilistFormat: string | null;
        status: "watching" | "paused" | "dropped" | "completed" | "plan_to_watch" | null;
        isInWatchlist: boolean;
        isAutoTracked: boolean;
        animeSeason: string | null;
        animeSeasonYear: number | null;
      }[];
    }

    const sourceShow = await findShowByLookup(ctx, args);
    if (!sourceShow || sourceShow.mediaType !== "anime") {
      return [];
    }

    const rootAnilistId = sourceShow.rootAnilistId ?? sourceShow.anilistId;
    if (typeof rootAnilistId !== "number") {
      return [];
    }

    const relatedCandidates = await ctx.db
      .query("shows")
      .withIndex("by_rootAnilistId", (q) => q.eq("rootAnilistId", rootAnilistId))
      .collect();

    // Keep the source and then the first anime in index order for each AniList
    // ID. Entries without one are distinct shows, even when both IDs are absent.
    const candidateMap = new Map<number | Id<"shows">, Doc<"shows">>();
    candidateMap.set(sourceShow.anilistId ?? sourceShow._id, sourceShow);
    for (const candidate of relatedCandidates) {
      const key = candidate.anilistId ?? candidate._id;
      if (candidate.mediaType === "anime" && !candidateMap.has(key)) {
        candidateMap.set(key, candidate);
      }
    }

    const missingIds = [...new Set(sourceShow.relatedAnilistIds)].filter(
      (id) => !candidateMap.has(id)
    );
    const fallbackRows = await Promise.all(
      missingIds.map((id) =>
        ctx.db
          .query("shows")
          .withIndex("by_anilistId", (q) => q.eq("anilistId", id))
          .take(2)
      )
    );
    for (const rows of fallbackRows) {
      const related = rows.find((row) => row.mediaType === "anime");
      if (related) candidateMap.set(related.anilistId ?? related._id, related);
    }

    const relatedShows = Array.from(candidateMap.values())
      .filter((entry) => entry._id !== sourceShow._id)
      .sort((a, b) => {
        const yearA = a.animeSeasonYear ?? 0;
        const yearB = b.animeSeasonYear ?? 0;
        if (yearA !== yearB) {
          return yearA - yearB;
        }
        return a.title.localeCompare(b.title);
      })
      .slice(0, 40);

    const hydrated = await Promise.all(
      relatedShows.map(async (relatedShow) => {
        const userShow = await ctx.db
          .query("userShows")
          .withIndex("by_user_show", (q) =>
            q.eq("userId", userId).eq("showId", relatedShow._id)
          )
          .unique();

        return {
          title: relatedShow.title,
          mediaType: "anime" as const,
          posterUrl: relatedShow.posterUrl ?? null,
          backdropUrl: relatedShow.backdropUrl ?? null,
          firstAired: relatedShow.firstAired ?? null,
          anilistId: relatedShow.anilistId ?? null,
          malId: relatedShow.malId ?? null,
          anilistFormat: relatedShow.anilistFormat ?? null,
          status: userShow?.status ?? null,
          isInWatchlist: userShow !== null,
          isAutoTracked: userShow?.isAutoTracked ?? false,
          animeSeason: relatedShow.animeSeason ?? null,
          animeSeasonYear: relatedShow.animeSeasonYear ?? null,
        };
      })
    );

    return hydrated;
  },
});

export const getHomeDashboard = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);

    const userShows = await ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    const hydrated = await Promise.all(
      userShows.map(async (userShow) => {
        const show = await ctx.db.get(userShow.showId);
        if (!show) {
          return null;
        }

        const totalEpisodes =
          typeof show.totalEpisodes === "number" ? show.totalEpisodes : null;
        const watchedCountRaw = Math.max(
          0,
          Math.floor(userShow.watchedEpisodesCount ?? 0)
        );
        const watchedCount =
          typeof totalEpisodes === "number"
            ? Math.min(watchedCountRaw, totalEpisodes)
            : watchedCountRaw;
        const remainingEpisodes =
          totalEpisodes === null ? null : Math.max(totalEpisodes - watchedCount, 0);
        const progressPercent =
          totalEpisodes && totalEpisodes > 0
            ? Math.min(100, Math.round((watchedCount / totalEpisodes) * 100))
            : null;

        return {
          id: getExternalShowId(show) ?? String(show._id),
          title: show.title,
          mediaType: show.mediaType,
          status: userShow.status,
          posterUrl: show.posterUrl ?? null,
          backdropUrl: show.backdropUrl ?? null,
          overview: show.overview ?? null,
          firstAired: show.firstAired ?? null,
          tmdbId: show.tmdbId ?? null,
          anilistId: show.anilistId ?? null,
          malId: show.malId ?? null,
          tvmazeId: show.tvmazeId ?? null,
          imdbId: show.imdbId ?? null,
          relationRootAnilistId:
            userShow.relationRootAnilistId ?? show.rootAnilistId ?? show.anilistId ?? null,
          anilistFormat: show.anilistFormat ?? null,
          animeSeason: show.animeSeason ?? null,
          animeSeasonYear: show.animeSeasonYear ?? null,
          watchedEpisodes: watchedCount,
          totalEpisodes,
          remainingEpisodes,
          progressPercent,
          lastActivityAt: userShow.lastWatchedAt ?? userShow.addedAt,
          genres: show.genres ?? [],
          rating: show.rating ?? null,
        };
      })
    );

    const seasonMonthOffsetByName: Record<string, number> = {
      WINTER: 0,
      SPRING: 3,
      SUMMER: 6,
      FALL: 9,
    };

    const mainlineFormats = new Set(["TV", "TV_SHORT"]);

    const formatWeightByType: Record<string, number> = {
      TV: 0,
      TV_SHORT: 1,
      MOVIE: 2,
      ONA: 3,
      OVA: 4,
      SPECIAL: 5,
      MUSIC: 6,
    };

    const getChronologyValue = (entry: {
      firstAired: string | null;
      animeSeason: string | null;
      animeSeasonYear: number | null;
    }) => {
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
        const monthOffset = seasonMonthOffsetByName[season] ?? 0;
        return Date.UTC(entry.animeSeasonYear, monthOffset, 1);
      }

      return Number.MAX_SAFE_INTEGER;
    };

    const getFormatWeight = (entry: { anilistFormat: string | null }) => {
      const format = entry.anilistFormat?.toUpperCase();
      if (!format) {
        return 99;
      }
      return formatWeightByType[format] ?? 99;
    };

    const isMainlineAnime = (entry: { anilistFormat: string | null }) => {
      const format = entry.anilistFormat?.toUpperCase();
      if (!format) {
        return true;
      }
      return mainlineFormats.has(format);
    };

    const sortAnimeCandidates = (
      a: {
        title: string;
        firstAired: string | null;
        animeSeason: string | null;
        animeSeasonYear: number | null;
        anilistFormat: string | null;
        anilistId: number | null;
        malId: number | null;
      },
      b: {
        title: string;
        firstAired: string | null;
        animeSeason: string | null;
        animeSeasonYear: number | null;
        anilistFormat: string | null;
        anilistId: number | null;
        malId: number | null;
      }
    ) => {
      const chronologyA = getChronologyValue(a);
      const chronologyB = getChronologyValue(b);
      if (chronologyA !== chronologyB) {
        return chronologyA - chronologyB;
      }

      const formatA = getFormatWeight(a);
      const formatB = getFormatWeight(b);
      if (formatA !== formatB) {
        return formatA - formatB;
      }

      if (a.title !== b.title) {
        return a.title.localeCompare(b.title);
      }

      const idA = a.anilistId ?? a.malId ?? Number.MAX_SAFE_INTEGER;
      const idB = b.anilistId ?? b.malId ?? Number.MAX_SAFE_INTEGER;
      return idA - idB;
    };

    const baseShows = hydrated.filter(
      (
        entry
      ): entry is NonNullable<(typeof hydrated)[number]> =>
        !!entry && entry.mediaType !== "movie"
    );

    const groupedAnime = new Map<string, (typeof baseShows)[number][]>();
    const selectedShows: (typeof baseShows)[number][] = [];

    for (const entry of baseShows) {
      if (entry.mediaType !== "anime") {
        selectedShows.push(entry);
        continue;
      }

      const groupKey =
        typeof entry.relationRootAnilistId === "number"
          ? `root:${entry.relationRootAnilistId}`
          : typeof entry.anilistId === "number"
            ? `anilist:${entry.anilistId}`
            : typeof entry.malId === "number"
              ? `mal:${entry.malId}`
              : `show:${entry.id}`;

      const group = groupedAnime.get(groupKey) ?? [];
      group.push(entry);
      groupedAnime.set(groupKey, group);
    }

    for (const entries of groupedAnime.values()) {
      const activeCandidates = entries.filter(
        (entry) =>
          entry.status !== "dropped" &&
          (entry.remainingEpisodes === null || entry.remainingEpisodes > 0)
      );

      const pool = activeCandidates.length > 0 ? activeCandidates : entries;
      const mainlinePool = pool.filter((entry) => isMainlineAnime(entry));
      const candidates = mainlinePool.length > 0 ? mainlinePool : pool;
      const sorted = [...candidates].sort(sortAnimeCandidates);

      if (sorted.length > 0) {
        selectedShows.push(sorted[0]);
        continue;
      }

      const byRecentActivity = [...entries].sort(
        (a, b) => b.lastActivityAt - a.lastActivityAt
      );
      if (byRecentActivity[0]) {
        selectedShows.push(byRecentActivity[0]);
      }
    }

    const shows = selectedShows
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      .slice(0, 40)
      .map(
        ({
          relationRootAnilistId: _relationRootAnilistId,
          anilistFormat: _anilistFormat,
          animeSeason: _animeSeason,
          animeSeasonYear: _animeSeasonYear,
          ...rest
        }) => rest
      );

    const movies = hydrated
      .filter(
        (
          entry
        ): entry is NonNullable<(typeof hydrated)[number]> =>
          !!entry && entry.mediaType === "movie"
      )
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      .slice(0, 40);

    return { shows, movies };
  },
});

export const getLibrary = query({
  args: {
    status: v.optional(userShowStatusValidator),
    mediaType: v.optional(
      v.union(v.literal("tv"), v.literal("anime"), v.literal("movie"))
    ),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);

    const userShows =
      args.status && args.mediaType
        ? await ctx.db
            .query("userShows")
            .withIndex("by_user_status_mediaType", (q) =>
              q
                .eq("userId", userId)
                .eq("status", args.status!)
                .eq("mediaType", args.mediaType!)
            )
            .collect()
        : args.status
          ? await ctx.db
              .query("userShows")
              .withIndex("by_user_status", (q) =>
                q.eq("userId", userId).eq("status", args.status!)
              )
              .collect()
          : args.mediaType
            ? await ctx.db
                .query("userShows")
                .withIndex("by_user_mediaType", (q) =>
                  q.eq("userId", userId).eq("mediaType", args.mediaType!)
                )
                .collect()
            : await ctx.db
                .query("userShows")
                .withIndex("by_user", (q) => q.eq("userId", userId))
                .collect();

    const hydrated = await Promise.all(
      userShows.map(async (userShow) => {
        const show = await ctx.db.get(userShow.showId);
        if (!show) {
          return null;
        }

        const watchedCount = releasedWatchCount(userShow, Date.now(), show.releasedEpisodes);
        const totalEpisodes =
          typeof show.totalEpisodes === "number" ? show.totalEpisodes : null;
        // Keep announced episodes in the catalogue total. Library and Profile
        // should count the same watchable episodes as the Home feed.
        const watchableEpisodes =
          show.mediaType === "movie" ? totalEpisodes : getWatchableEpisodeCountForShow(show);
        const remainingEpisodes =
          watchableEpisodes === null ? null : Math.max(watchableEpisodes - watchedCount, 0);
        // Rounding a long series up to 100% would turn the card green with episodes left.
        const progressPercent =
          watchableEpisodes && watchableEpisodes > 0
            ? Math.min(
                remainingEpisodes ? 99 : 100,
                Math.round((watchedCount / watchableEpisodes) * 100)
              )
            : null;

        return {
          id: getExternalShowId(show) ?? String(show._id),
          title: show.title,
          mediaType: show.mediaType,
          status: userShow.status,
          isAutoTracked: userShow.isAutoTracked ?? false,
          posterUrl: show.posterUrl ?? null,
          backdropUrl: show.backdropUrl ?? null,
          overview: show.overview ?? null,
          firstAired: show.firstAired ?? null,
          tmdbId: show.tmdbId ?? null,
          anilistId: show.anilistId ?? null,
          malId: show.malId ?? null,
          relationRootAnilistId:
            userShow.relationRootAnilistId ?? show.rootAnilistId ?? show.anilistId ?? null,
          anilistFormat: show.anilistFormat ?? null,
          animeSeason: show.animeSeason ?? null,
          animeSeasonYear: show.animeSeasonYear ?? null,
          tvmazeId: show.tvmazeId ?? null,
          imdbId: show.imdbId ?? null,
          watchedEpisodes: watchedCount,
          totalEpisodes,
          remainingEpisodes,
          progressPercent,
          genres: show.genres ?? [],
          rating: show.rating ?? null,
          lastActivityAt: userShow.lastWatchedAt ?? userShow.addedAt,
          episodeRuntime: show.episodeRuntime ?? null,
        };
      })
    );

    return hydrated
      .filter((entry): entry is NonNullable<typeof entry> => !!entry)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  },
});

/**
 * Returns counts of tracked shows grouped by status and media type.
 * Used by the Library screen to render status filter chip badges
 * without needing to hydrate full show documents.
 *
 * When userShows.mediaType is denormalized (after backfill), this avoids
 * reading any show documents at all. For un-migrated rows it falls back to
 * a batch show lookup.
 */
export const getLibraryCounts = query({
  args: {
    mediaType: v.optional(
      v.union(v.literal("tv"), v.literal("anime"), v.literal("movie"))
    ),
  },
  handler: async (ctx, { mediaType }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return {} as Record<string, Record<string, number>>;
    }
    const typedUserId = userId as Id<"users">;

    // The media index also has a range for older rows without a media type.
    // Resolve those from the show just as we do for All and older clients.
    const rowsForType = (type: Doc<"userShows">["mediaType"]) =>
      ctx.db
        .query("userShows")
        .withIndex("by_user_mediaType", (q) => q.eq("userId", typedUserId).eq("mediaType", type))
        .collect();
    const userShows = mediaType
      ? (await Promise.all([rowsForType(mediaType), rowsForType(undefined)])).flat()
      : await ctx.db
          .query("userShows")
          .withIndex("by_user", (q) => q.eq("userId", typedUserId))
          .collect();

    // Collect show IDs that still need a show-doc lookup (no denormalized mediaType).
    const missingMediaTypeIds: Id<"shows">[] = [];
    for (const us of userShows) {
      if (!us.mediaType) {
        missingMediaTypeIds.push(us.showId);
      }
    }

    const mediaTypeByShowId = new Map<string, string>();
    if (missingMediaTypeIds.length > 0) {
      const uniqueIds = [...new Set(missingMediaTypeIds)];
      const showDocs = await Promise.all(uniqueIds.map((id) => ctx.db.get(id)));
      for (let i = 0; i < uniqueIds.length; i++) {
        const doc = showDocs[i];
        if (doc) {
          mediaTypeByShowId.set(uniqueIds[i].toString(), doc.mediaType);
        }
      }
    }

    const counts: Record<string, Record<string, number>> = {};
    // counts[mediaType][status] = number

    for (const us of userShows) {
      const mt = us.mediaType ?? mediaTypeByShowId.get(us.showId.toString());
      if (!mt || (mediaType && mt !== mediaType)) continue;
      if (!counts[mt]) counts[mt] = {};
      counts[mt][us.status] = (counts[mt][us.status] ?? 0) + 1;
    }

    return counts;
  },
});

/**
 * Backfill mediaType on existing userShows rows that predate the
 * denormalization. Run once after deploying the schema change.
 */
export const backfillUserShowsMediaType = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const pageSize = Math.max(1, Math.min(args.limit ?? 500, 500));
    const rows = await ctx.db.query("userShows").paginate({
      numItems: pageSize,
      cursor: args.cursor ?? null,
    });

    let patched = 0;
    for (const row of rows.page) {
      if (row.mediaType) continue;
      const show = await ctx.db.get(row.showId);
      if (!show) continue;
      await ctx.db.patch(row._id, { mediaType: show.mediaType });
      patched++;
    }

    return {
      patched,
      total: rows.page.length,
      nextCursor: rows.continueCursor,
      isDone: rows.isDone,
    };
  },
});

/**
 * Lightweight query returning only the external IDs and tracking state needed
 * by Discover and Recommendations screens to build tracked-status maps.
 */
export const getTrackedIds = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const typedUserId = userId as Id<"users">;

    const safeLimit = Math.max(1, Math.min(args.limit ?? 1000, 2000));
    const projections = await ctx.db
      .query("feedProjections")
      .withIndex("by_user", (q) => q.eq("userId", typedUserId))
      .take(safeLimit);

    type TrackedProjection = {
      mediaType: "tv" | "movie" | "anime";
      tmdbId: number | null;
      anilistId: number | null;
      status: UserShowStatus;
      watchedEpisodesCount: number;
      totalEpisodes: number | null;
      // For You weighs its picks by these. They come from rows read anyway.
      title: string;
      year: number | null;
      lastWatchedAt: number | null;
      updatedAt: number;
    };

    const isWatchedProjection = (projection: TrackedProjection) => {
      if (projection.status === "completed") return true;
      if (projection.watchedEpisodesCount <= 0) return false;
      return (
        projection.totalEpisodes === null ||
        projection.watchedEpisodesCount >= projection.totalEpisodes
      );
    };

    const shouldPreferProjection = (
      next: TrackedProjection,
      current: TrackedProjection
    ) => {
      const nextWatched = isWatchedProjection(next);
      const currentWatched = isWatchedProjection(current);
      if (nextWatched !== currentWatched) return nextWatched;
      if (next.watchedEpisodesCount !== current.watchedEpisodesCount) {
        return next.watchedEpisodesCount > current.watchedEpisodesCount;
      }
      return next.updatedAt > current.updatedAt;
    };

    const deduped = new Map<string, TrackedProjection>();

    for (const projection of projections) {
      const mediaType = projection.mediaType;
      const key =
        mediaType === "anime"
          ? `anime:${projection.anilistId ?? projection.malId ?? projection.showId}`
          : `${mediaType}:${projection.tmdbId ?? projection.showId}`;

      const candidate = {
        mediaType,
        tmdbId: projection.tmdbId ?? null,
        anilistId: projection.anilistId ?? null,
        status: projection.status,
        watchedEpisodesCount: Math.max(0, Math.floor(projection.watchedEpisodesCount)),
        totalEpisodes: projection.totalEpisodes ?? null,
        title: projection.title,
        year: releaseYear(projection.firstAired),
        lastWatchedAt: typeof projection.lastWatchedAt === "number" ? projection.lastWatchedAt : null,
        updatedAt:
          typeof projection.lastWatchedAt === "number"
            ? projection.lastWatchedAt
            : projection.updatedAt,
      };
      const existing = deduped.get(key);

      if (!existing || shouldPreferProjection(candidate, existing)) {
        deduped.set(key, candidate);
      }
    }

    return Array.from(deduped.values()).map(({ updatedAt: _updatedAt, ...item }) => item);
  },
});

export const addToWatchlist = mutation({
  args: showInput,
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show } = await ensureShowRecord(ctx, args);

    const existing = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    const relationRootAnilistId = resolveAnimeRelationRoot(
      show,
      existing,
      args.rootAnilistId
    );
    const isAnimeRoot =
      args.mediaType === "anime" &&
      typeof args.anilistId === "number" &&
      relationRootAnilistId === args.anilistId;

    if (existing) {
      if (typeof relationRootAnilistId === "number") {
        await ctx.db.patch(existing._id, {
          relationRootAnilistId,
          ...(isAnimeRoot ? { isAutoTracked: false } : {}),
        });
        await upsertFeedProjectionForUserShow(ctx, existing._id);
      }
      return { status: existing.status };
    }

    const userShowId = await ctx.db.insert("userShows", {
      userId,
      showId,
      status: "plan_to_watch",
      mediaType: args.mediaType,
      watchedEpisodesCount: 0,
      watchedTotalCount: 0,
      watchedRuntimeMinutes: 0,
      ...(typeof relationRootAnilistId === "number"
        ? {
            relationRootAnilistId,
            isAutoTracked: false,
          }
        : {}),
      addedAt: Date.now(),
    });

    await upsertFeedProjectionForUserShow(ctx, userShowId);
    await invalidateUserStatsCache(ctx, userId);

    return { status: "plan_to_watch" as const };
  },
});

/** The app offers Undo for a few seconds. This leaves room for a slow connection. */
const UNDO_KEPT_MS = 10 * 60_000;
/** Watched episodes kept in one document, which may hold 1 MiB. */
const UNDO_EPISODES_PER_PART = 1500;

type RemovedTitlePart = {
  /** In the first part only. */
  userShow?: WithoutSystemFields<Doc<"userShows">>;
  episodes: WithoutSystemFields<Doc<"watchedEpisodes">>[];
};

function ownFields<T extends GenericDocument>(row: T) {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => key !== "_id" && key !== "_creationTime")
  ) as WithoutSystemFields<T>;
}

// Provider checks happen in scheduleWatchConflicts. Re-read the actual watch
// and schedule here so a concurrent unwatch, rewatch or date change wins.
export const deferFutureWatch = internalMutation({
  args: {
    eventId: v.id("userScheduleEvents"), version: v.string(), watchId: v.id("watchedEpisodes"),
    providerEpisodeId: v.union(v.string(), v.null()),
    imdbId: v.union(v.string(), v.null()), tvdbId: v.union(v.number(), v.null()),
    watchedAt: v.number(), watchCount: v.number(), tmdbId: v.number(), tvmazeId: v.number(),
    season: v.number(), episode: v.number(), date: v.string(),
    releasedBefore: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args) => {
    const userId = await enrolledViewer(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!userId || !event) return "stale";
    const current = await readConflict(ctx, userId, event);
    if (!current || Object.entries(current.key).some(([key, value]) =>
      args[key as keyof typeof current.key] !== value)) return "stale";

    const { viewer, watch, show } = current;
    await ctx.db.insert("deferredEpisodeWatches", {
      userId, userShowId: viewer._id, watch: ownFields(watch),
      tmdbId: args.tmdbId, tvmazeId: args.tvmazeId, releaseDate: args.date,
    });
    await ctx.db.delete(watch._id);

    // A placeholder can have raised the released total to exactly the
    // episode we just set aside. Never change another viewer's catalogue,
    // invalidate a timer, shrink a season or overwrite confirmed evidence.
    const prior = args.releasedBefore;
    if (prior !== null && prior > 0 && Number.isSafeInteger(prior) &&
        show.releasedEpisodes === prior + 1 && viewer.watchedEpisodesCount === prior + 1 &&
        !show.confirmedRelease && show.timedReleaseAt === undefined && show.timedReleaseCount === undefined) {
      const trackers = await ctx.db.query("userShows")
        .withIndex("by_showId", q => q.eq("showId", show._id)).take(2);
      if (trackers.length === 1 && trackers[0]._id === viewer._id) {
        await ctx.db.patch(show._id, { releasedEpisodes: prior, lastUpdated: Date.now() });
      }
    }

    // Removing the latest watch can expose an old signal that used to be
    // behind lastWatchedAt. Leave any newer release signal intact.
    if (viewer.lastWatchedAt === watch.watchedAt && viewer.newEpisodeSignalAt !== undefined &&
        viewer.newEpisodeSignalAt <= watch.watchedAt && viewer.watchedEpisodesCount === show.releasedEpisodes) {
      await ctx.db.patch(viewer._id, { newEpisodeSignalAt: undefined });
    }
    await refreshUserShowTrackingAggregates(ctx, userId, show._id, { deriveStatus: false });
    await refreshWatchlistPush(ctx, userId);
    return "deferred";
  },
});

// Operator recovery is explicit. Never replace a watch recorded since the
// correction, or reattach history after a title was removed and re-added.
export const restoreDeferredWatch = internalMutation({
  args: { userId: v.id("users"), archiveId: v.id("deferredEpisodeWatches") },
  handler: async (ctx, { userId, archiveId }) => {
    const archive = await ctx.db.get(archiveId);
    if (!archive || archive.userId !== userId || archive.restoredWatchId ||
        archive.watch.userId !== userId) return false;
    const { watch } = archive;
    const viewer = await ctx.db.get(archive.userShowId);
    const show = await ctx.db.get(watch.showId);
    if (!viewer || viewer.userId !== userId || viewer.showId !== watch.showId || !show ||
        show.tmdbId !== archive.tmdbId || show.tvmazeId !== archive.tvmazeId ||
        await ctx.db.query("accountDeletions").withIndex("by_user", q => q.eq("userId", userId)).first()) return false;
    const existing = await ctx.db.query("watchedEpisodes")
      .withIndex("by_user_show_season_episode", q => q.eq("userId", userId).eq("showId", watch.showId)
        .eq("season", watch.season).eq("episode", watch.episode)).first();
    if (existing) return false;
    const restoredWatchId = await ctx.db.insert("watchedEpisodes", watch);
    await ctx.db.patch(archiveId, { restoredWatchId });
    await refreshUserShowTrackingAggregates(ctx, userId, show._id, { deriveStatus: false });
    await refreshWatchlistPush(ctx, userId);
    return true;
  },
});

async function removedTitleParts(ctx: MutationCtx, userId: Id<"users">, showId: Id<"shows">) {
  return await ctx.db
    .query("removedTitles")
    .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
    .collect();
}

async function keepForUndo(
  ctx: MutationCtx,
  userShow: Doc<"userShows">,
  watchedEpisodes: readonly Doc<"watchedEpisodes">[]
) {
  const { userId, showId } = userShow;
  for (const earlier of await removedTitleParts(ctx, userId, showId)) await ctx.db.delete(earlier._id);

  const ids: Id<"removedTitles">[] = [];
  let from = 0;
  do {
    const part: RemovedTitlePart = {
      userShow: from === 0 ? ownFields(userShow) : undefined,
      episodes: watchedEpisodes.slice(from, from + UNDO_EPISODES_PER_PART).map(ownFields),
    };
    ids.push(await ctx.db.insert("removedTitles", { userId, showId, data: JSON.stringify(part) }));
    from += UNDO_EPISODES_PER_PART;
  } while (from < watchedEpisodes.length);
  await ctx.scheduler.runAfter(UNDO_KEPT_MS, internal.shows.forgetRemovedTitle, { ids });
}

export const forgetRemovedTitle = internalMutation({
  args: { ids: v.array(v.id("removedTitles")) },
  returns: v.null(),
  handler: async (ctx, { ids }) => {
    // Gone already if it was brought back, or removed a second time.
    for (const id of ids) if (await ctx.db.get(id)) await ctx.db.delete(id);
    return null;
  },
});

export const removeFromWatchlist = mutation({
  args: {
    show: v.object(showInput),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const show = await findShowByLookup(ctx, args.show);

    if (!show) {
      return {
        removed: false,
        watchedEpisodesRemoved: 0,
      };
    }

    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .unique();

    if (!userShow) {
      return {
        removed: false,
        watchedEpisodesRemoved: 0,
      };
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .collect();

    await keepForUndo(ctx, userShow, watchedEpisodes);
    for (const entry of watchedEpisodes) {
      await ctx.db.delete(entry._id);
    }

    // Delete feed projection before deleting the userShow.
    await deleteFeedProjectionForUserShow(ctx, userShow._id);
    await ctx.db.delete(userShow._id);
    await invalidateUserStatsCache(ctx, userId);

    return {
      removed: true,
      watchedEpisodesRemoved: watchedEpisodes.length,
    };
  },
});

/** Puts a title back the way `removeFromWatchlist` found it. False when it is too late, or it was added again. */
export const undoRemoveFromWatchlist = mutation({
  args: {
    show: v.object(showInput),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const show = await findShowByLookup(ctx, args.show);
    if (!show) return false;
    const kept = await removedTitleParts(ctx, userId, show._id);
    const parts = kept.map((row) => JSON.parse(row.data) as RemovedTitlePart);
    const userShow = parts.find((part) => part.userShow)?.userShow;
    const tracked = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .unique();
    if (!userShow || tracked) return false;

    const restoredId = await ctx.db.insert("userShows", userShow);
    for (const { episodes } of parts) {
      for (const episode of episodes) await ctx.db.insert("watchedEpisodes", episode);
    }
    for (const row of kept) await ctx.db.delete(row._id);
    if (userShow.listingReceipts?.length) {
      const restored = await ctx.db.get(restoredId);
      if (restored) await settleListingReceipts(ctx, show, restored);
    }
    // Counts come from the restored episodes, not the saved copy. This also writes the feed row and
    // marks the stats stale. The status stays exactly as it was saved.
    await refreshUserShowTrackingAggregates(ctx, userId, show._id, { deriveStatus: false });
    return true;
  },
});

export const setFavoriteStatus = mutation({
  args: {
    show: v.object(showInput),
    isFavorite: v.boolean(),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const showId = await ensureShowRecordId(ctx, args.show);

    const existingFavorite = await ctx.db
      .query("userFavorites")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    if (args.isFavorite) {
      if (!existingFavorite) {
        await ctx.db.insert("userFavorites", {
          userId,
          showId,
          mediaType: args.show.mediaType,
          addedAt: Date.now(),
        });
      }

      return { isFavorite: true };
    }

    if (existingFavorite) {
      await ctx.db.delete(existingFavorite._id);
    }

    return { isFavorite: false };
  },
});

export const setWatchlistStatus = mutation({
  args: {
    show: v.object(showInput),
    status: userShowStatusValidator,
    watchingWithOthers: v.optional(v.boolean()),
    watchingWithNames: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show } = await ensureShowRecord(ctx, args.show);
    const now = Date.now();
    const watchingWithOthers = args.status === "watching" && args.watchingWithOthers === true;
    const watchingWithNames = watchingWithOthers
      ? normalizeWatchingWithNames(args.watchingWithNames)
      : [];

    const existing = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    const relationRootAnilistId = resolveAnimeRelationRoot(
      show,
      existing,
      args.show.rootAnilistId
    );

    const nextStatus = resolveManualTrackingStatus(
      args.status,
      args.show.mediaType,
      existing?.watchedEpisodesCount ?? 0,
      watchingWithOthers,
    );

    if (!existing) {
      const insertData: Omit<Doc<"userShows">, "_id" | "_creationTime"> = {
        userId,
        showId,
        status: nextStatus,
        mediaType: args.show.mediaType,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        statusChangedAt: now,
        addedAt: now,
      };

      if (typeof relationRootAnilistId === "number") {
        insertData.relationRootAnilistId = relationRootAnilistId;
        insertData.isAutoTracked = false;
      }

      if (nextStatus === "completed") {
        insertData.lastWatchedAt = now;
        insertData.completedAt = now;
      }

      if (nextStatus === "watching") {
        insertData.lastWatchedAt = now;
      }

      if (nextStatus === "dropped") {
        insertData.droppedAt = now;
      }

      if (watchingWithOthers) {
        insertData.watchingWithOthers = true;
        if (watchingWithNames.length > 0) {
          insertData.watchingWithNames = watchingWithNames;
        }
      }

      const newUserShowId = await ctx.db.insert("userShows", insertData);
      await upsertFeedProjectionForUserShow(ctx, newUserShowId);

      if (args.show.mediaType === "movie" && nextStatus === "completed") {
        const existingMovieWatch = await ctx.db
          .query("watchedEpisodes")
          .withIndex("by_user_show_season_episode", (q) =>
            q.eq("userId", userId).eq("showId", showId).eq("season", 0).eq("episode", 0)
          )
          .unique();
        if (!existingMovieWatch) {
          await ctx.db.insert("watchedEpisodes", {
            userId,
            showId,
            season: 0,
            episode: 0,
            watchedAt: now,
            runtime: args.show.episodeRuntime,
            watchCount: 1,
            watchHistory: [now],
          });
        }
        await refreshUserShowTrackingAggregates(ctx, userId, showId, { deriveStatus: false });
      } else {
        await invalidateUserStatsCache(ctx, userId);
      }

      return {
        inWatchlist: true,
        status: nextStatus as UserShowStatus,
      };
    }

    const patch: Partial<Doc<"userShows">> = {
      status: nextStatus as UserShowStatus,
      statusChangedAt: now,
      watchingWithOthers: watchingWithOthers ? true : undefined,
      watchingWithNames: watchingWithOthers && watchingWithNames.length > 0
        ? watchingWithNames
        : undefined,
    };

    if (typeof relationRootAnilistId === "number") {
      patch.relationRootAnilistId = relationRootAnilistId;
      if (
        args.show.mediaType === "anime" &&
        typeof args.show.anilistId === "number" &&
        relationRootAnilistId === args.show.anilistId
      ) {
        patch.isAutoTracked = false;
      }
    }

    if (nextStatus === "completed") {
      if (typeof existing.lastWatchedAt !== "number") {
        patch.lastWatchedAt = now;
      }
      patch.completedAt = now;
      patch.droppedAt = undefined; // Clear dropped date if completed
    }

    if (nextStatus === "watching" && typeof existing.lastWatchedAt !== "number") {
      patch.lastWatchedAt = now;
    }
    
    if (nextStatus === "dropped") {
      patch.droppedAt = now;
    }

    // Clear completedAt when transitioning away from completed
    if (existing.status === "completed" && nextStatus !== "completed") {
      patch.completedAt = undefined;
    }

    // Clear droppedAt when transitioning away from dropped
    if (existing.status === "dropped" && nextStatus !== "dropped") {
      patch.droppedAt = undefined;
    }

    if (args.status === "paused" || args.status === "dropped" || args.status === "plan_to_watch") {
      Object.assign(patch, NO_HOME_REWATCH);
    }

    // Clear autoPausedAt when manually changing status
    if (existing.autoPausedAt) {
      patch.autoPausedAt = undefined;
    }

    await ctx.db.patch(existing._id, patch);

    // Update feed projection with the new status.
    await upsertFeedProjectionForUserShow(ctx, existing._id);

    if (args.show.mediaType === "movie") {
      const existingMovieWatch = await ctx.db
        .query("watchedEpisodes")
        .withIndex("by_user_show_season_episode", (q) =>
          q.eq("userId", userId).eq("showId", showId).eq("season", 0).eq("episode", 0)
        )
        .unique();

      if (nextStatus === "completed" && !existingMovieWatch) {
        await ctx.db.insert("watchedEpisodes", {
          userId,
          showId,
          season: 0,
          episode: 0,
          watchedAt: now,
          runtime: args.show.episodeRuntime,
          watchCount: 1,
          watchHistory: [now],
        });
        await refreshUserShowTrackingAggregates(ctx, userId, showId, { deriveStatus: false });
      } else if (nextStatus !== "completed" && existingMovieWatch) {
        await ctx.db.delete(existingMovieWatch._id);
        await refreshUserShowTrackingAggregates(ctx, userId, showId, { deriveStatus: false });
      } else {
        await invalidateUserStatsCache(ctx, userId);
      }
    } else {
      await invalidateUserStatsCache(ctx, userId);
    }

    return {
      inWatchlist: true,
      status: nextStatus as UserShowStatus,
    };
  },
});

export const importTrackedShows = mutation({
  args: {
    items: v.array(
      v.object({
        show: v.object(showInput),
        status: userShowStatusValidator,
        favorite: v.optional(v.boolean()),
        followedAt: v.optional(v.number()),
        watchedEpisodes: v.array(
          v.object({
            season: v.number(),
            episode: v.number(),
            runtime: v.optional(v.number()),
            watchedAt: v.optional(v.number()),
            watchCount: v.optional(v.number()),
            watchHistory: v.optional(v.array(v.number())),
            sourceSeason: v.optional(v.number()),
            sourceEpisode: v.optional(v.number()),
            sourceEpisodeId: v.optional(v.string()),
            sourceEpisodeIds: v.optional(v.array(v.string())),
            isSpecial: v.optional(v.boolean()),
            providerEpisodeId: v.optional(v.string()),
            importMatchMethod: v.optional(
              v.union(v.literal("exact"), v.literal("ordinal"))
            ),
            unmatched: v.optional(v.boolean()),
          })
        ),
      })
    ),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (args.items.length > IMPORT_TRACKED_SHOWS_MAX_ITEMS) {
      throw new Error(
        `Too many items in one import request. Max ${IMPORT_TRACKED_SHOWS_MAX_ITEMS} items per request.`
      );
    }

    const now = Date.now();
    const processedShowIds = new Set<string>();
    const movedFromShowIds = new Set<Id<"shows">>();

    let importedShows = 0;
    let insertedEpisodes = 0;
    let updatedEpisodes = 0;
    let skippedEpisodes = 0;
    let favoritesAdded = 0;
    let canonicalEpisodes = 0;
    let unmatchedEpisodes = 0;

    for (const item of args.items) {
      const { showId, show } = await ensureShowRecord(ctx, item.show);

      const existingUserShow = await ctx.db
        .query("userShows")
        .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
        .unique();

      let userShowId: Id<"userShows">;

      const hasWatchedEpisodes = item.watchedEpisodes.length > 0;
      const relationRootAnilistId = resolveAnimeRelationRoot(
        show,
        existingUserShow,
        item.show.rootAnilistId
      );
      const importedAddedAt =
        typeof item.followedAt === "number" && Number.isFinite(item.followedAt)
          ? Math.min(item.followedAt, now)
          : now;
      const importedStatus = existingUserShow
        ? mergeImportStatus(existingUserShow.status, item.status, hasWatchedEpisodes)
        : item.status;

      if (!existingUserShow) {
        const insertData: Omit<Doc<"userShows">, "_id" | "_creationTime"> = {
          userId,
          showId,
          status: importedStatus,
          mediaType: item.show.mediaType,
          addedAt: importedAddedAt,
          watchedEpisodesCount: 0,
          watchedTotalCount: 0,
          watchedRuntimeMinutes: 0,
          statusChangedAt: now,
        };

        if (typeof relationRootAnilistId === "number") {
          insertData.relationRootAnilistId = relationRootAnilistId;
          insertData.isAutoTracked = false;
        }

        if (importedStatus === "completed") {
          insertData.completedAt = importedAddedAt;
        }

        if (importedStatus === "dropped") {
          insertData.droppedAt = importedAddedAt;
        }

        userShowId = await ctx.db.insert("userShows", insertData);
      } else {
        userShowId = existingUserShow._id;
        const patch: Partial<Doc<"userShows">> = {};

        if (importedStatus !== existingUserShow.status) {
          patch.status = importedStatus;
          patch.statusChangedAt = now;
          if (importedStatus === "completed") {
            patch.completedAt = now;
          }
        }

        if (typeof relationRootAnilistId === "number") {
          patch.relationRootAnilistId = relationRootAnilistId;
          if (
            item.show.mediaType === "anime" &&
            typeof item.show.anilistId === "number" &&
            relationRootAnilistId === item.show.anilistId
          ) {
            patch.isAutoTracked = false;
          }
        }

        if (Object.keys(patch).length > 0) {
          await ctx.db.patch(existingUserShow._id, patch);
        }
      }

      const existingEpisodes = await ctx.db
        .query("watchedEpisodes")
        .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
        .collect();

      const mergedIncomingEpisodes = new Map<
        string,
        {
          season: number;
          episode: number;
          runtime?: number;
          watchedAt?: number;
          watchCount?: number;
          watchHistory?: number[];
          sourceSeason?: number;
          sourceEpisode?: number;
          sourceEpisodeId?: string;
          sourceEpisodeIds?: string[];
          isSpecial?: boolean;
          providerEpisodeId?: string;
          importMatchMethod?: "exact" | "ordinal";
          unmatched?: boolean;
        }
      >();

      for (const episode of item.watchedEpisodes) {
        const episodeKey = `${episode.season}:${episode.episode}`;
        const incomingHistory = Array.isArray(episode.watchHistory)
          ? sortFiniteTimestamps(
              episode.watchHistory.filter(
                (entry): entry is number =>
                  typeof entry === "number" && Number.isFinite(entry)
              )
            )
          : typeof episode.watchedAt === "number" && Number.isFinite(episode.watchedAt)
            ? [episode.watchedAt]
            : [];

        const incomingCount =
          typeof episode.watchCount === "number" && Number.isFinite(episode.watchCount)
            ? Math.max(1, Math.floor(episode.watchCount))
            : incomingHistory.length > 0
              ? incomingHistory.length
              : 1;

        const existing = mergedIncomingEpisodes.get(episodeKey);
        if (!existing) {
          mergedIncomingEpisodes.set(episodeKey, {
            season: episode.season,
            episode: episode.episode,
            runtime: episode.runtime,
            watchedAt: episode.watchedAt,
            watchCount: incomingCount,
            watchHistory: incomingHistory,
            sourceSeason: episode.sourceSeason,
            sourceEpisode: episode.sourceEpisode,
            sourceEpisodeId: episode.sourceEpisodeId,
            sourceEpisodeIds: episode.sourceEpisodeIds,
            isSpecial: episode.isSpecial,
            providerEpisodeId: episode.providerEpisodeId,
            importMatchMethod: episode.importMatchMethod,
            unmatched: episode.unmatched,
          });
          continue;
        }

        const existingHistory = sortFiniteTimestamps(
          Array.isArray(existing.watchHistory) ? existing.watchHistory : []
        );
        const existingSourceIds = existing.sourceEpisodeIds ??
          (existing.sourceEpisodeId ? [existing.sourceEpisodeId] : []);
        const incomingSourceIds = episode.sourceEpisodeIds ??
          (episode.sourceEpisodeId ? [episode.sourceEpisodeId] : []);
        const incomingSourceIdSet = new Set(incomingSourceIds);
        const combinesProviderParts =
          existing.providerEpisodeId !== undefined &&
          existing.providerEpisodeId === episode.providerEpisodeId &&
          existingSourceIds.length > 0 &&
          incomingSourceIds.length > 0 &&
          existingSourceIds.every((id) => !incomingSourceIdSet.has(id));
        const mergedHistory = combinesProviderParts
          ? sortFiniteTimestamps(
              Array.from(
                { length: Math.max(existingHistory.length, incomingHistory.length) },
                (_, index) => Math.max(
                  existingHistory[index] ?? Number.NEGATIVE_INFINITY,
                  incomingHistory[index] ?? Number.NEGATIVE_INFINITY
                )
              ).filter(Number.isFinite)
            )
          : sortFiniteTimestamps(Array.from(new Set([
              ...existingHistory,
              ...incomingHistory,
            ])));
        const mergedCount = Math.max(
          existing.watchCount ?? 1,
          incomingCount,
          mergedHistory.length
        );

        const watchedAtCandidates = [
          existing.watchedAt,
          episode.watchedAt,
          mergedHistory.length > 0 ? mergedHistory[mergedHistory.length - 1] : undefined,
        ].filter((value): value is number => typeof value === "number" && Number.isFinite(value));

        const mergedWatchedAt =
          watchedAtCandidates.length > 0
            ? watchedAtCandidates.reduce((max, value) => (value > max ? value : max), watchedAtCandidates[0])
            : undefined;

        mergedIncomingEpisodes.set(episodeKey, {
          season: episode.season,
          episode: episode.episode,
          runtime: episode.runtime ?? existing.runtime,
          watchedAt: mergedWatchedAt,
          watchCount: mergedCount,
          watchHistory: mergedHistory,
          sourceSeason: episode.sourceSeason ?? existing.sourceSeason,
          sourceEpisode: episode.sourceEpisode ?? existing.sourceEpisode,
          sourceEpisodeId: episode.sourceEpisodeId ?? existing.sourceEpisodeId,
          sourceEpisodeIds: Array.from(
            new Set([
              ...(existing.sourceEpisodeIds ??
                (existing.sourceEpisodeId ? [existing.sourceEpisodeId] : [])),
              ...(episode.sourceEpisodeIds ??
                (episode.sourceEpisodeId ? [episode.sourceEpisodeId] : [])),
            ])
          ),
          isSpecial: episode.isSpecial ?? existing.isSpecial,
          providerEpisodeId: episode.providerEpisodeId ?? existing.providerEpisodeId,
          importMatchMethod: episode.importMatchMethod ?? existing.importMatchMethod,
          unmatched: episode.unmatched ?? existing.unmatched,
        });
      }

      const uniqueIncomingEpisodes = Array.from(mergedIncomingEpisodes.values());

      for (const episode of uniqueIncomingEpisodes) {
        const sourceSeason = episode.sourceSeason ?? episode.season;
        const sourceEpisodeNumber = episode.sourceEpisode ?? episode.episode;
        const sourceEpisodeIds = episode.sourceEpisodeIds ??
          (episode.sourceEpisodeId ? [episode.sourceEpisodeId] : []);
        const sourceIdEpisodes = await Promise.all(
          sourceEpisodeIds.map((sourceEpisodeId) =>
            ctx.db
              .query("watchedEpisodes")
              .withIndex("by_user_source_episode", (q) =>
                q.eq("userId", userId).eq("sourceEpisodeId", sourceEpisodeId)
              )
              .first()
          )
        );
        const sourceIdEpisode = sourceIdEpisodes.find((entry) => entry !== null) ?? null;
        const provenanceEpisode = sourceIdEpisode ?? existingEpisodes.find(
          (entry) =>
            sourceEpisodeIds.some(
              (sourceEpisodeId) =>
                entry.sourceEpisodeId === sourceEpisodeId ||
                entry.sourceEpisodeIds?.includes(sourceEpisodeId)
            ) ||
            (entry.sourceSeason === sourceSeason && entry.sourceEpisode === sourceEpisodeNumber)
        );
        const providerEpisode = episode.providerEpisodeId
          ? existingEpisodes.find(
              (entry) => entry.providerEpisodeId === episode.providerEpisodeId
            )
          : undefined;
        const legacySourceEpisode = existingEpisodes.find(
          (entry) =>
            entry.sourceSeason === undefined &&
            entry.sourceEpisode === undefined &&
            entry.sourceEpisodeId === undefined &&
            entry.season === sourceSeason &&
            entry.episode === sourceEpisodeNumber
        );
        const existingEpisode = provenanceEpisode ?? providerEpisode ?? legacySourceEpisode;
        const obsoleteSourceEpisode =
          existingEpisode &&
          legacySourceEpisode &&
          existingEpisode._id !== legacySourceEpisode._id
            ? legacySourceEpisode
            : null;
        if (episode.unmatched === true) {
          unmatchedEpisodes += 1;
          const rowsToDelete = existingEpisode ? [existingEpisode] : [];
          if (
            obsoleteSourceEpisode &&
            (!existingEpisode || obsoleteSourceEpisode._id !== existingEpisode._id)
          ) {
            rowsToDelete.push(obsoleteSourceEpisode);
          }
          for (const entry of rowsToDelete) {
            if (entry.showId !== showId) movedFromShowIds.add(entry.showId);
            await ctx.db.delete(entry._id);
          }
          updatedEpisodes += rowsToDelete.length;
          continue;
        }
        canonicalEpisodes += 1;
        const hasImportedTimestamp =
          (episode.watchHistory?.length ?? 0) > 0 ||
          (typeof episode.watchedAt === "number" && Number.isFinite(episode.watchedAt));

        const watchedAt =
          typeof episode.watchedAt === "number" && Number.isFinite(episode.watchedAt)
            ? episode.watchedAt
            : now;

        const watchHistory = Array.isArray(episode.watchHistory)
          ? sortFiniteTimestamps(
              episode.watchHistory.filter(
                (entry): entry is number =>
                  typeof entry === "number" && Number.isFinite(entry)
              )
            )
          : [];
        const normalizedWatchHistory =
          watchHistory.length > 0 ? watchHistory : [watchedAt];
        const watchCount =
          typeof episode.watchCount === "number" && Number.isFinite(episode.watchCount)
            ? Math.max(1, Math.floor(episode.watchCount), normalizedWatchHistory.length)
            : normalizedWatchHistory.length;
        const normalizedWatchedAt =
          normalizedWatchHistory.length > 0
            ? normalizedWatchHistory[normalizedWatchHistory.length - 1]
            : watchedAt;

        if (existingEpisode) {
          const existingHistory = sortFiniteTimestamps([
            ...(existingEpisode.watchHistory ?? [existingEpisode.watchedAt]),
            ...(obsoleteSourceEpisode?.watchHistory ??
              (obsoleteSourceEpisode ? [obsoleteSourceEpisode.watchedAt] : [])),
          ]);
          const mergedHistory = sortFiniteTimestamps([
            ...existingHistory,
            ...(hasImportedTimestamp ? normalizedWatchHistory : []),
          ]);
          const mergedWatchCount = Math.max(
            existingEpisode.watchCount ?? 1,
            obsoleteSourceEpisode?.watchCount ?? 1,
            watchCount,
            mergedHistory.length
          );
          const mergedWatchedAt =
            mergedHistory[mergedHistory.length - 1] ??
            Math.max(existingEpisode.watchedAt, normalizedWatchedAt);
          const importedRuntime =
            typeof episode.runtime === "number" && Number.isFinite(episode.runtime) && episode.runtime > 0
              ? episode.runtime
              : undefined;
          const runtime = importedRuntime ?? existingEpisode.runtime ?? item.show.episodeRuntime;
          const changed =
            mergedWatchedAt !== existingEpisode.watchedAt ||
            mergedWatchCount !== (existingEpisode.watchCount ?? 1) ||
            runtime !== existingEpisode.runtime ||
            mergedHistory.length !== existingHistory.length;
          const provenanceChanged =
            existingEpisode.showId !== showId ||
            existingEpisode.season !== episode.season ||
            existingEpisode.episode !== episode.episode ||
            existingEpisode.sourceSeason !== episode.sourceSeason ||
            existingEpisode.sourceEpisode !== episode.sourceEpisode ||
            existingEpisode.sourceEpisodeId !== episode.sourceEpisodeId ||
            JSON.stringify(existingEpisode.sourceEpisodeIds ?? []) !==
              JSON.stringify(episode.sourceEpisodeIds ?? []) ||
            existingEpisode.providerEpisodeId !== episode.providerEpisodeId ||
            existingEpisode.importMatchMethod !== episode.importMatchMethod;

          if (changed || provenanceChanged || obsoleteSourceEpisode) {
            await ctx.db.patch(existingEpisode._id, {
              showId,
              season: episode.season,
              episode: episode.episode,
              watchedAt: mergedWatchedAt,
              runtime,
              watchCount: mergedWatchCount,
              watchHistory: mergedHistory,
              sourceSeason: episode.sourceSeason,
              sourceEpisode: episode.sourceEpisode,
              sourceEpisodeId: episode.sourceEpisodeId,
              sourceEpisodeIds: episode.sourceEpisodeIds,
              providerEpisodeId: episode.providerEpisodeId,
              importMatchMethod: episode.importMatchMethod,
            });
            if (obsoleteSourceEpisode) {
              await ctx.db.delete(obsoleteSourceEpisode._id);
            }
            if (existingEpisode.showId !== showId) {
              movedFromShowIds.add(existingEpisode.showId);
            }
            Object.assign(existingEpisode, {
              showId,
              season: episode.season,
              episode: episode.episode,
              sourceSeason: episode.sourceSeason,
              sourceEpisode: episode.sourceEpisode,
              sourceEpisodeId: episode.sourceEpisodeId,
              sourceEpisodeIds: episode.sourceEpisodeIds,
              providerEpisodeId: episode.providerEpisodeId,
              importMatchMethod: episode.importMatchMethod,
              watchedAt: mergedWatchedAt,
              runtime,
              watchCount: mergedWatchCount,
              watchHistory: mergedHistory,
            });
            updatedEpisodes += 1;
          } else {
            skippedEpisodes += 1;
          }
          continue;
        }

        await ctx.db.insert("watchedEpisodes", {
          userId,
          showId,
          season: episode.season,
          episode: episode.episode,
          sourceSeason: episode.sourceSeason,
          sourceEpisode: episode.sourceEpisode,
          sourceEpisodeId: episode.sourceEpisodeId,
          sourceEpisodeIds: episode.sourceEpisodeIds,
          providerEpisodeId: episode.providerEpisodeId,
          importMatchMethod: episode.importMatchMethod,
          watchedAt: normalizedWatchedAt,
          runtime: episode.runtime ?? item.show.episodeRuntime,
          watchCount,
          watchHistory: normalizedWatchHistory,
        });

        insertedEpisodes += 1;
      }

      const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, {
        deriveStatus: false,
        invalidateStats: false,
      });

      const watchedEpisodesCount = Math.max(
        0,
        Math.floor(refreshed?.watchedEpisodesCount ?? item.watchedEpisodes.length)
      );
      const normalizedImportStatus = getImportedStatusFromProgress(
        importedStatus,
        show,
        watchedEpisodesCount
      );

      if (normalizedImportStatus !== importedStatus || normalizedImportStatus === "paused") {
        const importStatusPatch: Partial<Doc<"userShows">> = {
          completedAt: normalizedImportStatus === "completed" ? now : undefined,
          droppedAt: normalizedImportStatus === "dropped" ? now : undefined,
          autoPausedAt: undefined,
        };

        if (normalizedImportStatus !== importedStatus) {
          importStatusPatch.status = normalizedImportStatus;
          importStatusPatch.statusChangedAt = now;
        }

        await ctx.db.patch(userShowId, importStatusPatch);
        await upsertFeedProjectionForUserShow(ctx, userShowId);
      }

      if (item.favorite) {
        const existingFavorite = await ctx.db
          .query("userFavorites")
          .withIndex("by_user_show", (q) =>
            q.eq("userId", userId).eq("showId", showId)
          )
          .unique();
        if (!existingFavorite) {
          await ctx.db.insert("userFavorites", {
            userId,
            showId,
            mediaType: item.show.mediaType,
            addedAt: importedAddedAt,
          });
          favoritesAdded += 1;
        }
      }

      const showKey = String(showId);
      if (!processedShowIds.has(showKey)) {
        processedShowIds.add(showKey);
        importedShows += 1;
      }
    }

    for (const previousShowId of movedFromShowIds) {
      await refreshUserShowTrackingAggregates(ctx, userId, previousShowId, {
        deriveStatus: false,
        invalidateStats: false,
      });
    }

    await invalidateUserStatsCache(ctx, userId);

    return {
      importedShows,
      insertedEpisodes,
      updatedEpisodes,
      skippedEpisodes,
      favoritesAdded,
      canonicalEpisodes,
      unmatchedEpisodes,
    };
  },
});

export const toggleEpisodeWatched = mutation({
  args: {
    timeZone: v.optional(v.string()),
    show: v.object(showInput),
    season: v.number(),
    episode: v.number(),
    runtime: v.optional(v.number()),
    action: v.union(v.literal("toggle"), v.literal("rewatch")),
    // For "toggle": what the viewer asked for. Older apps leave it out, and the episode is flipped.
    watched: v.optional(v.boolean()),
    confirmedEarlyAt: v.optional(v.number()),
    confirmedSeasonSizes: v.optional(v.array(v.number())),
    confirmedDatedEpisodes: v.optional(v.array(v.number())),
    // For "rewatch": also show the rewatch on Home, from this episode on.
    showOnHome: v.optional(v.boolean()),
    seasonLimits: v.optional(rewatchSeasonLimits),
    // For "rewatch": only if it is still to do in the rewatch on Home. A repeated tap changes nothing.
    onlyPendingInRewatch: v.optional(v.boolean()),
    // The rewatch on Home this was asked for. If another one runs by now, nothing changes.
    expectedStartedAt: v.optional(v.number()),
    // The watch the viewer saw when asking to rewatch. A retry or stale screen changes nothing.
    expectedWatchCount: v.optional(v.number()),
    expectedWatchedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show, stored } = await ensureShowRecord(ctx, args.show);

    let userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const existingEpisode = newestWatches(watchedEpisodes).get(`${args.season}:${args.episode}`);

    // Their screen can be behind. An episode that already is what they asked for stays as it is.
    if (args.action === "toggle" && args.watched !== undefined && args.watched === (existingEpisode !== undefined)) {
      return {
        watched: args.watched,
        watchedEpisodes: userShow?.watchedEpisodesCount ?? 0,
        watchCount: existingEpisode?.watchCount ?? (args.watched ? 1 : 0),
      };
    }

    if (args.expectedStartedAt !== undefined && userShow?.homeRewatch?.startedAt !== args.expectedStartedAt) {
      return {
        watched: existingEpisode !== undefined,
        watchCount: existingEpisode ? existingEpisode.watchCount ?? 1 : 0,
        isRewatch: false,
        watchedAt: existingEpisode && lastWatchedAt(existingEpisode),
      };
    }

    if (args.action === "rewatch") {
      // Rewatching only ever adds to an episode the viewer already has tracked. Asked for
      // after another device removed the title or unwatched the episode, it must not recreate
      // the title or take away the chance to undo the removal.
      if (!userShow || !existingEpisode) {
        return { watched: false, watchCount: 0, isRewatch: false, watchedAt: undefined as number | undefined };
      }
      const currentCount = existingEpisode.watchCount ?? 1;
      const currentWatchedAt = lastWatchedAt(existingEpisode);
      const { homeRewatchActive, homeRewatch } = userShow;
      const staleWatch = (args.expectedWatchCount !== undefined && args.expectedWatchCount !== currentCount) ||
        (args.expectedWatchedAt !== undefined && args.expectedWatchedAt !== currentWatchedAt);
      const alreadyActive = args.showOnHome && homeRewatchActive === true;
      const unguardedReplay = args.showOnHome &&
        args.expectedWatchCount === undefined &&
        args.expectedWatchedAt === undefined &&
        !!homeRewatch &&
        homeRewatch.from?.season === args.season &&
        homeRewatch.from.episode === args.episode &&
        currentWatchedAt >= homeRewatch.startedAt;
      if (staleWatch || alreadyActive || unguardedReplay ||
          (args.onlyPendingInRewatch && !isPendingInHomeRewatch(userShow, existingEpisode))) {
        return {
          watched: true,
          watchCount: currentCount,
          isRewatch: false,
          watchedAt: currentWatchedAt as number | undefined,
        };
      }
    }

    let position: number | undefined;
    if (args.confirmedEarlyAt !== undefined) {
      const tracked = await ctx.db.get(showId);
      const schedule = tracked ? await detailAirtimes(ctx, tracked, userShow, userId) : null;
      if (args.action !== "toggle" || args.watched !== true || !schedule?.slots.some(s =>
          s.season === args.season && s.at === args.confirmedEarlyAt && s.episode === args.episode)) {
        throw new Error("Episode schedule changed before the watch was confirmed");
      }
      if (tracked) position = earlyCreditThreshold(tracked, args.season, args.episode, args.confirmedEarlyAt,
        schedule.slots, args.confirmedSeasonSizes, args.confirmedDatedEpisodes);
    } else if (!existingEpisode) {
      await requireReleasedEpisodes(ctx, stored, userShow, [args], undefined, args.timeZone);
    }

    if (!userShow) {
      const relationRootAnilistId = resolveAnimeRelationRoot(
        show,
        null,
        args.show.rootAnilistId
      );
      const userShowId = await ctx.db.insert("userShows", {
        userId,
        showId,
        status: "watching",
        mediaType: args.show.mediaType,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        ...(typeof relationRootAnilistId === "number"
          ? {
              relationRootAnilistId,
              isAutoTracked: false,
            }
          : {}),
        addedAt: Date.now(),
        lastWatchedAt: Date.now(),
      });
      userShow = await ctx.db.get(userShowId);
    }

    const now = Date.now();

    if (existingEpisode) {
      if (args.action === "rewatch") {
        const rewatched = withRewatch(existingEpisode, now);

        await ctx.db.patch(existingEpisode._id, rewatched);

        if (userShow) {
          await ctx.db.patch(userShow._id, {
            lastWatchedAt: now,
          });
        }

        const episode = { season: args.season, episode: args.episode };
        await refreshUserShowTrackingAggregates(ctx, userId, showId, {
          beforeEdit: userShow,
          onlyRewatched: true,
          ...(args.showOnHome && args.season > 0 && {
            startRewatch: { from: episode, anchor: episode, seasonLimits: args.seasonLimits },
          }),
        });

        return {
          watched: true,
          watchCount: rewatched.watchCount,
          isRewatch: true,
          watchedAt: rewatched.watchedAt as number | undefined,
        };
      } else {
        const currentCount = existingEpisode.watchCount ?? 1;
        const currentWatchedAt = lastWatchedAt(existingEpisode);
        if ((args.expectedWatchCount !== undefined && args.expectedWatchCount !== currentCount) ||
            (args.expectedWatchedAt !== undefined && args.expectedWatchedAt !== currentWatchedAt)) {
          return {
            watched: true,
            watchedEpisodes: userShow?.watchedEpisodesCount ?? 0,
            watchCount: currentCount,
          };
        }
        const matchingEpisodes = watchedEpisodes.filter(
          (entry) => entry.season === args.season && entry.episode === args.episode
        );
        for (const row of matchingEpisodes) {
          await ctx.db.delete(row._id);
        }

        // If status was "completed", always change to "watching" when unwatching
        // This handles cases where episode counts might be inaccurate due to data issues
        if (userShow && userShow.status === "completed") {
          await ctx.db.patch(userShow._id, {
            status: "watching",
            statusChangedAt: Date.now(),
            completedAt: undefined,
          });
        }

        const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, {
          beforeEdit: userShow, removed: matchingEpisodes,
        });

        return {
          watched: false,
          watchedEpisodes: refreshed?.watchedEpisodesCount ?? 0,
        };
      }
    }

    await ctx.db.insert("watchedEpisodes", {
      userId,
      showId,
      season: args.season,
      episode: args.episode,
      watchedAt: now,
      ...(args.confirmedEarlyAt !== undefined && { confirmedEarlyAt: args.confirmedEarlyAt }),
      ...(position !== undefined && { earlyPosition: position }),
      runtime: args.runtime ?? args.show.episodeRuntime,
      watchCount: 1,
      watchHistory: [now],
    });

    const totalWatched = computeWatchedEpisodeAggregates(
      [
        ...watchedEpisodes,
        {
          season: args.season,
          episode: args.episode,
          watchedAt: now,
          runtime: args.runtime ?? args.show.episodeRuntime,
          watchCount: 1,
          watchHistory: [now],
        },
      ],
      show
    ).watchedEpisodesCount;
    const nextStatus = getDerivedUserShowStatusFromProgress(
      userShow?.status,
      show,
      totalWatched,
      userShow,
      position !== undefined && position <= (show.releasedEpisodes ?? 0) ? undefined : args.confirmedEarlyAt,
    );
    const statusChanged = userShow?.status !== nextStatus;

    if (userShow) {
      const updateData: Partial<Doc<"userShows">> = {
        status: nextStatus,
        lastWatchedAt: now,
      };
      
      if (statusChanged) {
        updateData.statusChangedAt = now;
        // Clear stale automation fields when status changes
        if (userShow.autoPausedAt) {
          updateData.autoPausedAt = undefined;
        }
        if (userShow.droppedAt) {
          updateData.droppedAt = undefined;
        }
      }

      if (nextStatus === "completed") {
        updateData.completedAt = now;
      } else if (userShow.status === "completed") {
        // Clear completedAt when transitioning away from completed
        updateData.completedAt = undefined;
      }
      
      await ctx.db.patch(userShow._id, updateData);
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, { beforeEdit: userShow });

    return {
      watched: true,
      watchedEpisodes: refreshed?.watchedEpisodesCount ?? totalWatched,
      status: refreshed?.status ?? nextStatus,
      watchCount: 1,
      isRewatch: false,
    };
  },
});

export const batchRewatchEpisodes = mutation({
  args: {
    timeZone: v.optional(v.string()),
    show: v.object(showInput),
    episodes: v.array(
      v.object({
        season: v.number(),
        episode: v.number(),
        runtime: v.optional(v.number()),
      })
    ),
    // Only the ones still to do in the rewatch on Home. The others stay as they are.
    onlyPendingInRewatch: v.optional(v.boolean()),
    // The rewatch on Home this was asked for. If another one runs by now, nothing changes.
    expectedStartedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show, stored } = await ensureShowRecord(ctx, args.show);
    const now = Date.now();

    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    // Rewatching only ever applies to a title the viewer still tracks. Asked for after
    // another device removed the title, it must not recreate it or block Undo Removal.
    if (!userShow) {
      return {
        processedCount: 0,
        updatedCount: 0,
        insertedCount: 0,
        watchedEpisodes: 0,
        status: "plan_to_watch" as const,
      };
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const existingByKey = newestWatches(watchedEpisodes);
    const isOtherRewatch = args.expectedStartedAt !== undefined &&
      userShow.homeRewatch?.startedAt !== args.expectedStartedAt;

    const uniqueEpisodes = Array.from(
      new Map(args.episodes.map((entry) => [`${entry.season}:${entry.episode}`, entry])).values()
    ).filter((entry) => {
      if (isOtherRewatch) return false;
      if (!args.onlyPendingInRewatch) return true;
      const existing = existingByKey.get(`${entry.season}:${entry.episode}`);
      return !!existing && isPendingInHomeRewatch(userShow, existing);
    });
    if ((args.onlyPendingInRewatch || isOtherRewatch) && !uniqueEpisodes.length) {
      return {
        processedCount: 0,
        updatedCount: 0,
        insertedCount: 0,
        watchedEpisodes: userShow.watchedEpisodesCount ?? 0,
        status: userShow.status,
      };
    }

    // As with a single one: what was already watched can be watched again.
    await requireReleasedEpisodes(ctx, stored, userShow,
      uniqueEpisodes.filter((entry) => !existingByKey.has(`${entry.season}:${entry.episode}`)), undefined, args.timeZone);
    const onlyRewatched =
      uniqueEpisodes.every((entry) => existingByKey.has(`${entry.season}:${entry.episode}`));

    let updatedCount = 0;
    let insertedCount = 0;

    for (const entry of uniqueEpisodes) {
      const key = `${entry.season}:${entry.episode}`;
      const existing = existingByKey.get(key);

      if (existing) {
        await ctx.db.patch(existing._id, withRewatch(existing, now));
        updatedCount += 1;
      } else {
        await ctx.db.insert("watchedEpisodes", {
          userId,
          showId,
          season: entry.season,
          episode: entry.episode,
          watchedAt: now,
          runtime: entry.runtime ?? args.show.episodeRuntime,
          watchCount: 1,
          watchHistory: [now],
        });
        insertedCount += 1;
      }
    }

    const insertedEpisodesForAggregate = uniqueEpisodes.map((entry) => ({
      season: entry.season,
      episode: entry.episode,
      watchedAt: now,
      runtime: entry.runtime ?? args.show.episodeRuntime,
      watchCount: 1,
      watchHistory: [now],
    }));
    const totalWatched = computeWatchedEpisodeAggregates(
      [...watchedEpisodes, ...insertedEpisodesForAggregate],
      show
    ).watchedEpisodesCount;
    const nextStatus = onlyRewatched && userShow ? userShow.status : getDerivedUserShowStatusFromProgress(
      userShow?.status,
      show,
      totalWatched,
      userShow,
    );

    if (userShow) {
      const statusChanged = userShow.status !== nextStatus;
      const updateData: Partial<Doc<"userShows">> = {
        status: nextStatus,
        lastWatchedAt: now,
      };

      if (statusChanged) {
        updateData.statusChangedAt = now;
        if (userShow.autoPausedAt) {
          updateData.autoPausedAt = undefined;
        }
        if (userShow.droppedAt) {
          updateData.droppedAt = undefined;
        }
        if (userShow.status === "completed") {
          updateData.completedAt = undefined;
        }
      }

      if (nextStatus === "completed" && !onlyRewatched) {
        updateData.completedAt = now;
      }

      await ctx.db.patch(userShow._id, updateData);
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, { beforeEdit: userShow, onlyRewatched });

    return {
      processedCount: uniqueEpisodes.length,
      updatedCount,
      insertedCount,
      watchedEpisodes: refreshed?.watchedEpisodesCount ?? totalWatched,
      status: refreshed?.status ?? nextStatus,
    };
  },
});

async function trackedTitle(ctx: QueryCtx, userId: Id<"users">, title: Parameters<typeof findShowByLookup>[1]) {
  const show = await findShowByLookup(ctx, title);
  const userShow = show && await ctx.db
    .query("userShows")
    .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
    .unique();
  return show && userShow ? { show, userShow } : null;
}

const watchesOf = (ctx: QueryCtx, { userId, showId }: Doc<"userShows">) => ctx.db
  .query("watchedEpisodes")
  .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
  .collect();

/** The titles being rewatched, for their own group on Home. Reads nothing when there are none. */
export const getHomeRewatchingFeed = query({
  args: {
    limit: v.optional(v.number()),
    mediaFilter: homeFeedMediaFilterValidator,
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const limit = Math.max(1, Math.min(args.limit ?? HOME_FEED_MAX_RESULTS, HOME_FEED_SECONDARY_MAX_RESULTS));
    const pages = await Promise.all((args.mediaFilter ? [args.mediaFilter] : ["tv", "anime"] as const).map((mediaType) =>
      ctx.db
        .query("userShows")
        .withIndex("by_user_media_homeRewatch_activityAt", (q) =>
          q.eq("userId", userId as Id<"users">).eq("mediaType", mediaType).eq("homeRewatchActive", true))
        .order("desc")
        .take(limit)));
    const rows = pages.flat()
      .filter(({ status }) => status === "watching" || status === "completed")
      .sort((a, b) => (b.homeRewatchActivityAt ?? 0) - (a.homeRewatchActivityAt ?? 0))
      .slice(0, limit);
    const items = await Promise.all(rows.map(async ({ showId, homeRewatch, homeRewatchActivityAt }) => {
      const show = await ctx.db.get(showId);
      const id = show && getShowRouteId(show);
      if (!show || !id || !homeRewatch) return null;
      return {
        id,
        title: show.title,
        mediaType: show.mediaType,
        posterUrl: show.posterUrl ?? null,
        completedCount: homeRewatch.completedCount,
        totalCount: homeRewatch.totalCount,
        nextEpisode: homeRewatch.nextEpisode ?? null,
        passNumber: homeRewatch.passNumber ?? null,
        startedAt: homeRewatch.startedAt,
        activityAt: homeRewatchActivityAt ?? homeRewatch.startedAt,
      };
    }));
    return items.filter((item): item is NonNullable<typeof item> => item !== null);
  },
});

/** Which episodes of a rewatch are done. Only asked for while there is one. */
export const getActiveRewatchProgress = query({
  args: showLookupInput,
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const tracked = hasLookupArgs(args) ? await trackedTitle(ctx, userId, args) : null;
    const rewatch = tracked?.userShow.homeRewatchActive ? tracked.userShow.homeRewatch : undefined;
    if (!tracked || !rewatch) return null;
    const progress = measureRewatch(rewatch, await watchesOf(ctx, tracked.userShow));
    if (!progress) return null;
    return {
      startedAt: rewatch.startedAt,
      passNumber: rewatch.passNumber ?? null,
      targetRanges: rewatch.targetRanges,
      totalCount: progress.totalCount,
      completedCount: progress.completedCount,
      nextEpisode: progress.nextEpisode ?? null,
      doneEpisodeKeys: progress.doneEpisodeKeys,
      seasons: progress.seasons,
    };
  },
});

/** Puts a rewatch on Home without marking anything. From the first episode, unless told where. */
export const startHomeRewatch = mutation({
  args: {
    show: v.object(showInput),
    from: v.optional(episodePosition),
    anchor: v.optional(episodePosition),
    seasonLimits: v.optional(rewatchSeasonLimits),
  },
  handler: async (ctx, { show: title, ...start }): Promise<{
    started: boolean;
    active: boolean;
    reason: "ok" | "not_tracked" | "already_active" | "not_caught_up" | "nothing_to_rewatch";
  }> => {
    const userId = await getCurrentUserId(ctx);
    const tracked = await trackedTitle(ctx, userId, title);
    if (!tracked) return { started: false, active: false, reason: "not_tracked" };
    const { show, userShow } = tracked;
    const now = Date.now();
    if (userShow.homeRewatchActive) return { started: false, active: true, reason: "already_active" };
    if (!canStartHomeRewatch(show, userShow, now)) return { started: false, active: false, reason: "not_caught_up" };
    const special = start.from?.season === 0 || start.anchor?.season === 0;
    const rewatch = special ? null : planHomeRewatchForShow(show, userShow, await watchesOf(ctx, userShow), start, now);
    if (!rewatch) return { started: false, active: false, reason: "nothing_to_rewatch" };
    await ctx.db.patch(userShow._id, { ...rewatch, mediaType: userShow.mediaType ?? show.mediaType });
    return { started: true, active: true, reason: "ok" };
  },
});

/** Takes a rewatch off Home, finished or not. Every watch stays counted. */
export const stopHomeRewatch = mutation({
  args: { show: v.object(showInput), expectedStartedAt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const tracked = await trackedTitle(ctx, await getCurrentUserId(ctx), args.show);
    const rewatch = tracked?.userShow.homeRewatch;
    if (!rewatch || (args.expectedStartedAt !== undefined && rewatch.startedAt !== args.expectedStartedAt)) {
      return { stopped: false };
    }
    await ctx.db.patch(tracked.userShow._id, NO_HOME_REWATCH);
    return { stopped: true };
  },
});

/** Takes back the last watch of an episode that was watched more than once. Never unwatches it. */
export const undoEpisodeRewatch = mutation({
  args: {
    show: v.object(showInput),
    season: v.number(),
    episode: v.number(),
    // How often it was watched when this was asked for, so asking twice takes back one.
    expectedWatchCount: v.optional(v.number()),
    // When the watch to take back was made. A later one can have brought the count back to the same.
    expectedWatchedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const tracked = await trackedTitle(ctx, userId, args.show);
    if (!tracked) return { undone: false, watchCount: 0, watchedAt: undefined as number | undefined };
    const { show, userShow } = tracked;
    const rows = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show_season_episode", (q) =>
        q.eq("userId", userId).eq("showId", show._id).eq("season", args.season).eq("episode", args.episode))
      .collect();
    const latest = newestWatches(rows).get(`${args.season}:${args.episode}`);
    const before = latest && withoutLastWatch(latest);
    if (!before || (args.expectedWatchCount !== undefined && args.expectedWatchCount !== latest.watchCount) ||
        (args.expectedWatchedAt !== undefined && args.expectedWatchedAt !== lastWatchedAt(latest))) {
      return { undone: false, watchCount: latest ? latest.watchCount ?? 1 : 0, watchedAt: latest ? lastWatchedAt(latest) : undefined };
    }
    await ctx.db.patch(latest._id, before);
    // A release signal from before this watch was dealt with. Taking the watch back must not
    // bring the title up as new when everything that is out was watched.
    if (userShow.newEpisodeSignalAt !== undefined &&
        userShow.newEpisodeSignalAt <= (userShow.lastWatchedAt ?? userShow.addedAt) &&
        getRemainingEpisodes(show, userShow, Date.now()) === 0) {
      await ctx.db.patch(userShow._id, { newEpisodeSignalAt: undefined });
    }
    await refreshUserShowTrackingAggregates(ctx, userId, show._id, { deriveStatus: false, undidRewatch: true });
    return { undone: true, watchCount: before.watchCount, watchedAt: before.watchedAt as number | undefined };
  },
});

const widgetEpisodePosition = v.object({ season: v.number(), episode: v.number() });

export const markWatchlistWidgetEpisode = internalMutation({
  args: {
    userId: v.id("users"),
    sessionId: v.id("authSessions"),
    routeId: v.string(),
    position: widgetEpisodePosition,
    following: v.array(widgetEpisodePosition),
    expiresAt: v.number(),
  },
  returns: v.object({ saved: v.boolean(), next: v.union(widgetEpisodePosition, v.null()) }),
  handler: async (ctx, args) => {
    const rejected = { saved: false, next: null } as const;
    const now = Date.now();
    if (args.expiresAt <= now) return rejected;

    const [user, session, deletion] = await Promise.all([
      ctx.db.get(args.userId),
      ctx.db.get(args.sessionId),
      ctx.db.query("accountDeletions").withIndex("by_user", (q) => q.eq("userId", args.userId)).first(),
    ]);
    if (!user || approvalStatus(user) !== "approved" || !session || session.userId !== args.userId ||
        session.expirationTime <= now || deletion) return rejected;

    const route = parseShowRouteId(args.routeId);
    if (!route || route.source === "imdb" || route.mediaType === "movie") return rejected;
    const lookupField = { tmdb: "tmdbId", anilist: "anilistId", jikan: "malId", tvmaze: "tvmazeId" } as const;
    const show = await findShowByLookup(ctx, { [lookupField[route.source]]: route.externalId, mediaType: route.mediaType });
    if (!show || !isWatchedEpisodeWithinKnownShowBounds(show, args.position)) return rejected;

    const tracked = await ctx.db.query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", args.userId).eq("showId", show._id)).unique();
    if (!tracked || (tracked.status !== "watching" && tracked.status !== "completed")) return rejected;

    // Widget actions can outlive a change to the broadcast schedule.
    const pending = await pendingEpisodeKeys(ctx, show, tracked);
    const window = currentWindow(show);
    const postponed = window && postponedRows(show, window, now);
    const isPending = (p: typeof args.position) => pending.has(p.season + ":" + p.episode) ||
      isUnlistedRow(window, p, now, show.releasedEpisodes, postponed);
    if (isPending(args.position)) return rejected;

    // Finished from the early listing, and not on the checklist until the whole batch is out.
    const finished = finishedPositions(show, tracked, now);
    const watched = async (position: typeof args.position) => finished.has(position.season + ":" + position.episode) ||
      !!await ctx.db.query("watchedEpisodes")
        .withIndex("by_user_show_season_episode", (q) => q.eq("userId", args.userId)
          .eq("showId", show._id).eq("season", position.season).eq("episode", position.episode)).first();

    if (!(await watched(args.position))) {
      await ctx.db.insert("watchedEpisodes", {
        userId: args.userId,
        showId: show._id,
        ...args.position,
        runtime: show.episodeRuntime,
        watchedAt: now,
        watchCount: 1,
        watchHistory: [now],
      });
      await refreshUserShowTrackingAggregates(ctx, args.userId, show._id, { beforeEdit: tracked });
    }

    for (const position of args.following) {
      if (isPending(position)) continue;
      if (isWatchedEpisodeWithinKnownShowBounds(show, position) && !(await watched(position))) {
        return { saved: true, next: position };
      }
    }
    return { saved: true, next: null };
  },
});

export const batchMarkEpisodesWatched = mutation({
  args: {
    timeZone: v.optional(v.string()),
    show: v.object(showInput),
    episodes: v.array(
      v.object({
        season: v.number(),
        episode: v.number(),
        runtime: v.optional(v.number()),
      })
    ),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show, stored } = await ensureShowRecord(ctx, args.show);
    const now = Date.now();

    let userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    await requireReleasedEpisodes(ctx, stored, userShow, args.episodes, undefined, args.timeZone);
    if (!userShow) {
      const relationRootAnilistId = resolveAnimeRelationRoot(
        show,
        null,
        args.show.rootAnilistId
      );
      const userShowId = await ctx.db.insert("userShows", {
        userId,
        showId,
        status: "watching",
        mediaType: args.show.mediaType,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        ...(typeof relationRootAnilistId === "number"
          ? {
              relationRootAnilistId,
              isAutoTracked: false,
            }
          : {}),
        addedAt: now,
        lastWatchedAt: now,
      });
      userShow = await ctx.db.get(userShowId);
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const existingByKey = new Map(
      watchedEpisodes.map((entry) => [`${entry.season}:${entry.episode}`, entry])
    );

    const uniqueEpisodes = Array.from(
      new Map(args.episodes.map((entry) => [`${entry.season}:${entry.episode}`, entry])).values()
    );

    let addedCount = 0;
    let runtimeUpdatedCount = 0;
    for (const entry of uniqueEpisodes) {
      const key = `${entry.season}:${entry.episode}`;
      const existing = existingByKey.get(key);
      if (existing) {
        if (
          typeof entry.runtime === "number" &&
          entry.runtime > 0 &&
          entry.runtime !== existing.runtime
        ) {
          await ctx.db.patch(existing._id, { runtime: entry.runtime });
          runtimeUpdatedCount += 1;
        }
        continue;
      }

      await ctx.db.insert("watchedEpisodes", {
        userId,
        showId,
        season: entry.season,
        episode: entry.episode,
        watchedAt: now,
        runtime: entry.runtime ?? args.show.episodeRuntime,
        watchCount: 1,
        watchHistory: [now],
      });
      addedCount += 1;
    }

    if (addedCount === 0) {
      const refreshed =
        runtimeUpdatedCount > 0
          ? await refreshUserShowTrackingAggregates(ctx, userId, showId)
          : null;
      const currentWatchedEpisodes =
        typeof refreshed?.watchedEpisodesCount === "number"
          ? refreshed.watchedEpisodesCount
          : typeof userShow?.watchedEpisodesCount === "number"
          ? userShow.watchedEpisodesCount
          : computeWatchedEpisodeAggregates(watchedEpisodes, show).watchedEpisodesCount;

      return {
        processedCount: uniqueEpisodes.length,
        addedCount,
        runtimeUpdatedCount,
        watchedEpisodes: currentWatchedEpisodes,
        status:
          userShow?.status ??
          getDerivedUserShowStatusFromProgress(null, show, currentWatchedEpisodes),
      };
    }

    const addedEpisodesForAggregate = uniqueEpisodes
      .filter((entry) => !existingByKey.has(`${entry.season}:${entry.episode}`))
      .map((entry) => ({
        season: entry.season,
        episode: entry.episode,
        watchedAt: now,
        runtime: entry.runtime ?? args.show.episodeRuntime,
        watchCount: 1,
        watchHistory: [now],
      }));
    const totalWatched = computeWatchedEpisodeAggregates(
      [...watchedEpisodes, ...addedEpisodesForAggregate],
      show
    ).watchedEpisodesCount;
    const nextStatus = getDerivedUserShowStatusFromProgress(
      userShow?.status,
      show,
      totalWatched,
      userShow,
    );

    if (userShow) {
      const statusChanged = userShow.status !== nextStatus;
      const updateData: Partial<Doc<"userShows">> = {
        status: nextStatus,
        lastWatchedAt: now,
      };

      if (statusChanged) {
        updateData.statusChangedAt = now;
        if (userShow.autoPausedAt) {
          updateData.autoPausedAt = undefined;
        }
        if (userShow.droppedAt) {
          updateData.droppedAt = undefined;
        }
        if (userShow.status === "completed") {
          updateData.completedAt = undefined;
        }
      }

      if (nextStatus === "completed") {
        updateData.completedAt = now;
      }

      await ctx.db.patch(userShow._id, updateData);
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, { beforeEdit: userShow });

    return {
      processedCount: uniqueEpisodes.length,
      addedCount,
      runtimeUpdatedCount,
      watchedEpisodes: refreshed?.watchedEpisodesCount ?? totalWatched,
      status: refreshed?.status ?? nextStatus,
    };
  },
});

export const markSeasonWatched = mutation({
  args: {
    timeZone: v.optional(v.string()),
    show: v.object(showInput),
    season: v.number(),
    episodes: v.array(
      v.object({
        episode: v.number(),
        runtime: v.optional(v.number()),
      })
    ),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show, stored } = await ensureShowRecord(ctx, args.show);
    const now = Date.now();

    let userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    await requireReleasedEpisodes(ctx, stored, userShow, args.episodes, args.season, args.timeZone);
    if (!userShow) {
      const relationRootAnilistId = resolveAnimeRelationRoot(
        show,
        null,
        args.show.rootAnilistId
      );
      const userShowId = await ctx.db.insert("userShows", {
        userId,
        showId,
        status: "watching",
        mediaType: args.show.mediaType,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        ...(typeof relationRootAnilistId === "number"
          ? {
              relationRootAnilistId,
              isAutoTracked: false,
            }
          : {}),
        addedAt: now,
        lastWatchedAt: now,
      });
      userShow = await ctx.db.get(userShowId);
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const existingSeasonEpisodes = new Map<number, Doc<"watchedEpisodes">>();
    for (const entry of watchedEpisodes) {
      if (entry.season === args.season) {
        existingSeasonEpisodes.set(entry.episode, entry);
      }
    }

    const uniqueEpisodes = Array.from(
      new Map(args.episodes.map((entry) => [entry.episode, entry])).values()
    );

    let addedCount = 0;
    let runtimeUpdatedCount = 0;
    for (const entry of uniqueEpisodes) {
      const existing = existingSeasonEpisodes.get(entry.episode);
      if (existing) {
        if (
          typeof entry.runtime === "number" &&
          entry.runtime > 0 &&
          entry.runtime !== existing.runtime
        ) {
          await ctx.db.patch(existing._id, { runtime: entry.runtime });
          runtimeUpdatedCount += 1;
        }
        continue;
      }
      await ctx.db.insert("watchedEpisodes", {
        userId,
        showId,
        season: args.season,
        episode: entry.episode,
        watchedAt: now,
        runtime: entry.runtime ?? args.show.episodeRuntime,
        watchCount: 1,
        watchHistory: [now],
      });
      addedCount += 1;
    }

    const addedSeasonEpisodesForAggregate = uniqueEpisodes
      .filter((entry) => !existingSeasonEpisodes.has(entry.episode))
      .map((entry) => ({
        season: args.season,
        episode: entry.episode,
        watchedAt: now,
        runtime: entry.runtime ?? args.show.episodeRuntime,
        watchCount: 1,
        watchHistory: [now],
      }));
    const totalWatched = computeWatchedEpisodeAggregates(
      [...watchedEpisodes, ...addedSeasonEpisodesForAggregate],
      show
    ).watchedEpisodesCount;
    const nextStatus = getDerivedUserShowStatusFromProgress(
      userShow?.status,
      show,
      totalWatched,
      userShow,
    );

    if (userShow) {
      const statusChanged = userShow.status !== nextStatus;
      const updateData: Partial<Doc<"userShows">> = {
        status: nextStatus,
        lastWatchedAt: now,
      };

      if (statusChanged) {
        updateData.statusChangedAt = now;
        if (userShow.autoPausedAt) {
          updateData.autoPausedAt = undefined;
        }
        if (userShow.droppedAt) {
          updateData.droppedAt = undefined;
        }
        if (userShow.status === "completed") {
          updateData.completedAt = undefined;
        }
      }

      if (nextStatus === "completed") {
        updateData.completedAt = now;
      }

      await ctx.db.patch(userShow._id, updateData);
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, { beforeEdit: userShow });

    return {
      addedCount,
      runtimeUpdatedCount,
      watchedEpisodes: refreshed?.watchedEpisodesCount ?? totalWatched,
      status: refreshed?.status ?? nextStatus,
    };
  },
});

// Before airtime, only an explicit single-episode action may undo an early
// watch. Bulk actions operate on the released episodes the viewer was shown.
const bulkRemovalArgs = {
  timeZone: v.optional(v.string()),
  keepEpisodeKeys: v.optional(v.array(v.string())),
};

function bulkRemovalFilter(
  viewer: Doc<"userShows"> | null,
  { timeZone, keepEpisodeKeys }: { timeZone?: string; keepEpisodeKeys?: string[] },
) {
  // A client can narrow what is cleared, never override a server hold.
  const keep = keepEpisodeKeys && new Set(keepEpisodeKeys);
  return (entry: Doc<"watchedEpisodes">) =>
    !keep?.has(entry.season + ":" + entry.episode) && mayBulkUnwatch(entry, viewer, timeZone);
}

export const unmarkSeasonWatched = mutation({
  args: {
    show: v.object(showInput),
    season: v.number(),
    confirmedEpisodes: v.optional(v.array(v.number())),
    ...bulkRemovalArgs,
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId } = await ensureShowRecord(ctx, args.show);

    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const eligible = bulkRemovalFilter(userShow, args);
    const confirmed = args.confirmedEpisodes ? new Set(args.confirmedEpisodes) : null;
    const seasonEpisodes: Doc<"watchedEpisodes">[] = [];
    for (const entry of watchedEpisodes) {
      if (entry.season !== args.season || !eligible(entry)) continue;
      if (entry.listingOrigins?.length) {
        if (!confirmed) continue;
        if (!confirmed.has(entry.episode)) throw new ConvexError("WATCH_RANGE_CHANGED");
      }
      seasonEpisodes.push(entry);
    }

    let removedCount = 0;
    for (const entry of seasonEpisodes) {
      await ctx.db.delete(entry._id);
      removedCount++;
    }

    // If status was "completed", always change to "watching" when unwatching any episodes
    if (userShow && removedCount > 0 && userShow.status === "completed") {
      await ctx.db.patch(userShow._id, {
        status: "watching",
        statusChangedAt: Date.now(),
        completedAt: undefined,
      });
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, {
      beforeEdit: userShow, removed: seasonEpisodes,
    });

    return {
      removedCount,
      watchedEpisodes: refreshed?.watchedEpisodesCount ?? 0,
    };
  },
});

// Undoes a run of mistaken marks: the chosen episode and every later watched episode of
// this title, including seasons the client has not loaded (ADR-0072).
export const unmarkEpisodesWatchedFrom = mutation({
  args: {
    show: v.object(showInput),
    season: v.number(),
    episode: v.number(),
    confirmedCount: v.optional(v.number()),
    confirmedEpisodeKeys: v.optional(v.array(v.string())),
    ...bulkRemovalArgs,
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show } = await ensureShowRecord(ctx, args.show);

    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const anchor = { season: args.season, episode: args.episode };
    const eligible = bulkRemovalFilter(userShow, args);
    const confirmedKeys = args.confirmedEpisodeKeys ? new Set(args.confirmedEpisodeKeys) : null;
    // The confirmation uses the visible, distinct positions returned by
    // getWatchedSeasonProgress. Leave hidden legacy imports untouched.
    const removed: Doc<"watchedEpisodes">[] = [];
    for (const entry of watchedEpisodes) {
      if (!isEpisodeAtOrAfter(entry, anchor) || !eligible(entry)) continue;
      if (entry.listingOrigins?.length) {
        if (!confirmedKeys) continue;
        if (!confirmedKeys.has(entry.season + ":" + entry.episode)) {
          throw new ConvexError("WATCH_RANGE_CHANGED");
        }
      } else if (args.confirmedCount !== undefined &&
          !(args.season === 0 || isWatchedEpisodeWithinKnownShowBounds(show, entry))) {
        continue;
      }
      removed.push(entry);
    }
    const positions = new Set(removed.map(e => e.season + ":" + e.episode));
    if (args.confirmedCount !== undefined && positions.size > args.confirmedCount) {
      throw new ConvexError("WATCH_RANGE_CHANGED");
    }
    for (const entry of removed) await ctx.db.delete(entry._id);

    if (userShow && removed.length > 0 && userShow.status === "completed") {
      await ctx.db.patch(userShow._id, {
        status: "watching",
        statusChangedAt: Date.now(),
        completedAt: undefined,
      });
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, { beforeEdit: userShow, removed });

    return {
      removedCount: args.confirmedCount === undefined ? removed.length : positions.size,
      watchedEpisodes: refreshed?.watchedEpisodesCount ?? 0,
      status: refreshed?.status,
    };
  },
});

export const clearShowWatched = mutation({
  args: {
    show: v.object(showInput),
    listingWatches: v.optional(v.array(v.object({
      tvmazeId: v.number(), episodeId: v.number(), watchedAt: v.number(),
    }))),
    confirmedEpisodeKeys: v.optional(v.array(v.string())),
    ...bulkRemovalArgs,
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, stored } = await ensureShowRecord(ctx, args.show);
    const showDoc = stored ?? await ctx.db.get(showId);

    const userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const filterEligible = bulkRemovalFilter(userShow, args);
    const confirmedKeys = args.confirmedEpisodeKeys ? new Set(args.confirmedEpisodeKeys) : null;
    const eligible: Doc<"watchedEpisodes">[] = [];
    for (const entry of watchedEpisodes) {
      if (!filterEligible(entry)) continue;
      if (entry.listingOrigins?.length) {
        if (!confirmedKeys) continue;
        if (!confirmedKeys.has(entry.season + ":" + entry.episode)) throw new ConvexError("WATCH_RANGE_CHANGED");
      }
      eligible.push(entry);
    }
    // Older clients cannot confirm watches they cannot display. Keep those,
    // including any that arrived on another device while the dialog was open.
    let removedListings = 0;
    if (userShow && args.listingWatches?.length) {
      const window = showDoc && currentWindow(showDoc);
      if (window?.phase !== "waiting" || !window.ready || window.targets.length) {
        throw new ConvexError("WATCH_RANGE_CHANGED");
      }
      const moved = postponedRows(showDoc!, window, Date.now());
      const remaining = (userShow.listingReceipts ?? []).filter(r => {
        const index = window.group.episodes.findIndex(e => e.id === r.episodeId);
        const episode = window.group.episodes[index];
        if (!episode || episode.availableAt > Date.now() || moved[index] || r.tvmazeId !== window.group.tvmazeId ||
            !args.listingWatches!.some(a => a.tvmazeId === r.tvmazeId &&
              a.episodeId === r.episodeId && a.watchedAt === r.watchedAt)) return true;
        removedListings++;
        return false;
      });
      if (removedListings !== args.listingWatches.length) throw new ConvexError("WATCH_RANGE_CHANGED");
      await ctx.db.patch(userShow._id, { listingReceipts: remaining.length ? remaining : undefined });
    }
    for (const entry of eligible) {
      await ctx.db.delete(entry._id);
    }

    if (userShow?.homeRewatch) await ctx.db.patch(userShow._id, NO_HOME_REWATCH);
    if (userShow && eligible.length === watchedEpisodes.length) {
      await ctx.db.patch(userShow._id, {
        status: "plan_to_watch",
        autoPausedAt: undefined,
        completedAt: undefined,
        newEpisodeSignalAt: undefined,
      });
    }

    await refreshUserShowTrackingAggregates(ctx, userId, showId, { removed: eligible });

    return {
      removedCount: eligible.length + removedListings,
    };
  },
});

export const clearRelatedAnimeWatched = mutation({
  args: {
    show: v.object(showLookupInput),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!hasLookupArgs(args.show)) {
      return { removedCount: 0, showsCleared: 0 };
    }

    const sourceShow = await findShowByLookup(ctx, args.show);
    if (!sourceShow || sourceShow.mediaType !== "anime") {
      return { removedCount: 0, showsCleared: 0 };
    }

    const sourceUserShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) =>
        q.eq("userId", userId).eq("showId", sourceShow._id)
      )
      .unique();
    const relationRootAnilistId = resolveAnimeRelationRoot(sourceShow, sourceUserShow);
    if (typeof relationRootAnilistId !== "number") {
      return { removedCount: 0, showsCleared: 0 };
    }

    const relatedUserShowsById = new Map<Id<"userShows">, Doc<"userShows">>();
    const seenShowIds = new Set<Id<"shows">>();
    const addUserShow = (entry: Doc<"userShows"> | null) => {
      if (!entry) return;
      relatedUserShowsById.set(entry._id, entry);
      seenShowIds.add(entry.showId);
    };

    addUserShow(sourceUserShow);

    const byRootUserShows = await ctx.db
      .query("userShows")
      .withIndex("by_user_relation_root", (q) =>
        q.eq("userId", userId).eq("relationRootAnilistId", relationRootAnilistId)
      )
      .collect();
    for (const entry of byRootUserShows) {
      addUserShow(entry);
    }

    const franchiseShowsById = new Map<Id<"shows">, Doc<"shows">>([
      [sourceShow._id, sourceShow],
    ]);
    const franchiseShowsByRoot = await ctx.db
      .query("shows")
      .withIndex("by_rootAnilistId", (q) => q.eq("rootAnilistId", relationRootAnilistId))
      .collect();
    const relatedAnilistIds = new Set<number>([relationRootAnilistId]);
    for (const id of sourceShow.relatedAnilistIds ?? []) {
      relatedAnilistIds.add(id);
    }
    const coveredAnilistIds = new Set<number>();
    if (typeof sourceShow.anilistId === "number") {
      coveredAnilistIds.add(sourceShow.anilistId);
    }
    for (const candidate of franchiseShowsByRoot) {
      if (candidate.mediaType !== "anime") continue;
      franchiseShowsById.set(candidate._id, candidate);
      if (typeof candidate.anilistId === "number") {
        coveredAnilistIds.add(candidate.anilistId);
      }
      for (const id of candidate.relatedAnilistIds ?? []) {
        relatedAnilistIds.add(id);
      }
    }

    const missingAnilistIds = Array.from(relatedAnilistIds).filter(
      (id) => !coveredAnilistIds.has(id)
    );
    if (missingAnilistIds.length > 0) {
      const extraRows = await Promise.all(
        missingAnilistIds.map((id) =>
          ctx.db
            .query("shows")
            .withIndex("by_anilistId", (q) => q.eq("anilistId", id))
            .collect()
        )
      );
      for (const rows of extraRows) {
        for (const row of rows) {
          if (row.mediaType !== "anime") continue;
          const ownedByOtherFranchise =
            typeof row.rootAnilistId === "number" &&
            row.rootAnilistId !== relationRootAnilistId &&
            row.rootAnilistId !== row.anilistId;
          if (!ownedByOtherFranchise) {
            franchiseShowsById.set(row._id, row);
          }
        }
      }
    }

    const missingShows = Array.from(franchiseShowsById.values()).filter(
      (candidate) => !seenShowIds.has(candidate._id)
    );
    if (missingShows.length > 0) {
      const extraUserShowBatches = await Promise.all(
        missingShows.map((candidate) =>
          ctx.db
            .query("userShows")
            .withIndex("by_user_show", (q) =>
              q.eq("userId", userId).eq("showId", candidate._id)
            )
            .collect()
        )
      );
      for (let index = 0; index < missingShows.length; index++) {
        const candidate = missingShows[index];
        for (const entry of extraUserShowBatches[index]) {
          const userOwnedByOtherFranchise =
            typeof entry.relationRootAnilistId === "number" &&
            entry.relationRootAnilistId !== relationRootAnilistId &&
            entry.relationRootAnilistId !== candidate.anilistId;
          if (!userOwnedByOtherFranchise) {
            addUserShow(entry);
          }
        }
      }
    }

    const relatedUserShows = Array.from(relatedUserShowsById.values());

    let removedCount = 0;
    let showsCleared = 0;
    const now = Date.now();
    const WATCHED_EPISODE_DELETE_BATCH_SIZE = 256;
    const MAX_TOTAL_DELETES = 2000;

    for (const userShow of relatedUserShows) {
      if (removedCount >= MAX_TOTAL_DELETES) {
        break;
      }

      let removedForShow = 0;
      while (removedCount + removedForShow < MAX_TOTAL_DELETES) {
        const watchedEpisodes = await ctx.db
          .query("watchedEpisodes")
          .withIndex("by_user_show", (q) =>
            q.eq("userId", userId).eq("showId", userShow.showId)
          )
          .take(WATCHED_EPISODE_DELETE_BATCH_SIZE);

        if (watchedEpisodes.length === 0) {
          break;
        }

        const deleteBudget = MAX_TOTAL_DELETES - removedCount - removedForShow;
        const toDelete = watchedEpisodes.slice(0, Math.min(deleteBudget, watchedEpisodes.length));

        for (const entry of toDelete) {
          await ctx.db.delete(entry._id);
        }

        removedForShow += toDelete.length;

        if (toDelete.length < watchedEpisodes.length) {
          break;
        }
      }

      const remainingEpisodes = await ctx.db
        .query("watchedEpisodes")
        .withIndex("by_user_show", (q) =>
          q.eq("userId", userId).eq("showId", userShow.showId)
        )
        .first();

      if (!remainingEpisodes) {
        if (userShow.status === "watching" || userShow.status === "completed") {
          await ctx.db.patch(userShow._id, {
            status: "plan_to_watch",
            statusChangedAt: now,
            completedAt: undefined,
            autoPausedAt: undefined,
          });
        }
        showsCleared += 1;
      }

      if (userShow.homeRewatch) await ctx.db.patch(userShow._id, NO_HOME_REWATCH);

      // The cap can stop halfway through a title. Its counts, ranges and feed row must still
      // match the episodes that are left, and paused or dropped titles stay that way.
      if (!remainingEpisodes || removedForShow > 0) {
        await refreshUserShowTrackingAggregates(ctx, userId, userShow.showId, {
          deriveStatus: false,
        });
      }

      removedCount += removedForShow;
    }

    return { removedCount, showsCleared, hitCap: removedCount >= MAX_TOTAL_DELETES };
  },
});

export const pauseOtherRelatedAnimeEntries = mutation({
  args: {
    show: v.object(showLookupInput),
    keepNext: v.optional(v.object(showLookupInput)),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!hasLookupArgs(args.show)) {
      return { pausedCount: 0, relatedCount: 0 };
    }

    const sourceShow = await findShowByLookup(ctx, args.show);
    if (!sourceShow || sourceShow.mediaType !== "anime") {
      return { pausedCount: 0, relatedCount: 0 };
    }

    const relationRootAnilistId = sourceShow.rootAnilistId ?? sourceShow.anilistId;
    if (typeof relationRootAnilistId !== "number") {
      return { pausedCount: 0, relatedCount: 0 };
    }

    let keepShowId: Id<"shows"> | null = null;
    if (args.keepNext && hasLookupArgs(args.keepNext)) {
      const keepShow = await findShowByLookup(ctx, args.keepNext);
      if (keepShow && keepShow.mediaType === "anime") {
        keepShowId = keepShow._id;
      }
    }

    const relatedUserShows = await ctx.db
      .query("userShows")
      .withIndex("by_user_relation_root", (q) =>
        q.eq("userId", userId).eq("relationRootAnilistId", relationRootAnilistId)
      )
      .collect();

    const relatedEntries = (
      await Promise.all(
        relatedUserShows.map(async (userShow) => {
          const show = await ctx.db.get(userShow.showId);
          if (!show || show.mediaType !== "anime") {
            return null;
          }

          const watchedEpisodes = Math.max(
            0,
            Math.floor(userShow.watchedEpisodesCount ?? 0)
          );
          const totalEpisodes =
            typeof show.totalEpisodes === "number" ? show.totalEpisodes : null;
          const remainingEpisodes =
            totalEpisodes === null ? null : Math.max(totalEpisodes - watchedEpisodes, 0);

          return {
            userShowId: userShow._id,
            showId: userShow.showId,
            mediaType: "anime" as const,
            title: show.title,
            firstAired: show.firstAired ?? null,
            animeSeason: show.animeSeason ?? null,
            animeSeasonYear: show.animeSeasonYear ?? null,
            anilistFormat: show.anilistFormat ?? null,
            anilistId: show.anilistId ?? null,
            malId: show.malId ?? null,
            status: userShow.status,
            watchedEpisodes,
            remainingEpisodes,
            isAutoTracked: userShow.isAutoTracked ?? false,
            lastWatchedAt: userShow.lastWatchedAt ?? userShow.addedAt,
            autoPausedAt: userShow.autoPausedAt ?? null,
          };
        })
      )
    ).filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const requestedKeepEntry =
      keepShowId !== null
        ? relatedEntries.find((entry) => entry.showId === keepShowId) ?? null
        : null;
    const effectiveKeepEntry =
      requestedKeepEntry &&
      requestedKeepEntry.status !== "completed" &&
      requestedKeepEntry.status !== "dropped" &&
      (requestedKeepEntry.status !== "paused" || requestedKeepEntry.autoPausedAt !== null)
        ? requestedKeepEntry
        : findNextMainlineAnimeEntryToActivate(
            relatedEntries,
            sortProjectionAnimeCandidates,
            isProjectionMainlineAnime
          );

    let pausedCount = 0;
    const now = Date.now();

    for (const userShow of relatedUserShows) {
      if (userShow.showId === sourceShow._id) continue;
      if (effectiveKeepEntry && userShow._id === effectiveKeepEntry.userShowId) continue;
      if (userShow.watchingWithOthers) continue;
      if (
        userShow.status === "paused" ||
        userShow.status === "completed" ||
        userShow.status === "dropped"
      ) {
        continue;
      }

      await ctx.db.patch(userShow._id, {
        status: "paused",
        statusChangedAt: now,
        completedAt: undefined,
        droppedAt: undefined,
        autoPausedAt: now,
        ...NO_HOME_REWATCH,
      });
      await upsertFeedProjectionForUserShow(ctx, userShow._id);
      pausedCount += 1;
    }

    if (effectiveKeepEntry) {
      const keepUserShow = relatedUserShows.find(
        (userShow) => userShow._id === effectiveKeepEntry.userShowId
      );
      if (
        keepUserShow &&
        keepUserShow.status === "paused" &&
        keepUserShow.autoPausedAt
      ) {
        const nextStatus: UserShowStatus =
          (keepUserShow.watchedEpisodesCount ?? 0) > 0 ? "watching" : "plan_to_watch";
        await ctx.db.patch(keepUserShow._id, {
          status: nextStatus,
          statusChangedAt: now,
          droppedAt: undefined,
          completedAt: undefined,
          autoPausedAt: undefined,
        });
        await upsertFeedProjectionForUserShow(ctx, keepUserShow._id);
      }
    }

    return {
      pausedCount,
      relatedCount: relatedUserShows.length,
    };
  },
});

export const getWatchlist = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    
    // Return empty array if user is not authenticated
    if (!userId) {
      return [];
    }

    const allUserShows = await ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", userId as Id<"users">))
      .collect();

    // Pre-filter movies using denormalized mediaType when available.
    // This avoids hydrating show docs for movies (which are always excluded).
    const userShows = allUserShows.filter((us) => us.mediaType !== "movie");

    const seasonMonthOffsetByName: Record<string, number> = {
      WINTER: 0,
      SPRING: 3,
      SUMMER: 6,
      FALL: 9,
    };

    const mainlineFormats = new Set(["TV", "TV_SHORT"]);

    const formatWeightByType: Record<string, number> = {
      TV: 0,
      TV_SHORT: 1,
      MOVIE: 2,
      ONA: 3,
      OVA: 4,
      SPECIAL: 5,
      MUSIC: 6,
    };

    const getChronologyValue = (entry: {
      firstAired: string | null;
      animeSeason: string | null;
      animeSeasonYear: number | null;
    }) => {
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
        const monthOffset = seasonMonthOffsetByName[season] ?? 0;
        return Date.UTC(entry.animeSeasonYear, monthOffset, 1);
      }

      return Number.MAX_SAFE_INTEGER;
    };

    const getFormatWeight = (entry: { anilistFormat: string | null }) => {
      const format = entry.anilistFormat?.toUpperCase();
      if (!format) {
        return 99;
      }
      return formatWeightByType[format] ?? 99;
    };

    const isMainlineAnime = (entry: { anilistFormat: string | null }) => {
      const format = entry.anilistFormat?.toUpperCase();
      if (!format) {
        return true;
      }
      return mainlineFormats.has(format);
    };

    const sortAnimeCandidates = (
      a: {
        title: string;
        firstAired: string | null;
        animeSeason: string | null;
        animeSeasonYear: number | null;
        anilistFormat: string | null;
        anilistId: number | null;
        malId: number | null;
      },
      b: {
        title: string;
        firstAired: string | null;
        animeSeason: string | null;
        animeSeasonYear: number | null;
        anilistFormat: string | null;
        anilistId: number | null;
        malId: number | null;
      }
    ) => {
      const chronologyA = getChronologyValue(a);
      const chronologyB = getChronologyValue(b);
      if (chronologyA !== chronologyB) {
        return chronologyA - chronologyB;
      }

      const formatA = getFormatWeight(a);
      const formatB = getFormatWeight(b);
      if (formatA !== formatB) {
        return formatA - formatB;
      }

      if (a.title !== b.title) {
        return a.title.localeCompare(b.title);
      }

      const idA = a.anilistId ?? a.malId ?? Number.MAX_SAFE_INTEGER;
      const idB = b.anilistId ?? b.malId ?? Number.MAX_SAFE_INTEGER;
      return idA - idB;
    };

    const watchlistItems = await Promise.all(
      userShows.map(async (userShow) => {
        const show = await ctx.db.get(userShow.showId);
        if (!show || show.mediaType === "movie") {
          return null;
        }

        const totalEpisodes =
          typeof show.totalEpisodes === "number" ? show.totalEpisodes : null;

        const storedWatchedCount = Math.max(
          0,
          Math.floor(userShow.watchedEpisodesCount ?? 0)
        );

        const shouldRecomputeWatchedCount =
          storedWatchedCount > 0 &&
          typeof totalEpisodes === "number" &&
          storedWatchedCount > totalEpisodes;

        let watchedCount = storedWatchedCount;

        if (shouldRecomputeWatchedCount) {
          const watchedEpisodes = await ctx.db
            .query("watchedEpisodes")
            .withIndex("by_user_show", (q) =>
              q.eq("userId", userId as Id<"users">).eq("showId", show._id)
            )
            .take(5000);

          watchedCount = computeWatchedEpisodeAggregates(
            watchedEpisodes,
            show
          ).watchedEpisodesCount;
        }

        if (typeof totalEpisodes === "number") {
          watchedCount = Math.min(watchedCount, totalEpisodes);
        }

        const remainingEpisodes =
          totalEpisodes === null
            ? null
            : Math.max(totalEpisodes - watchedCount, 0);

        const progressPercent =
          totalEpisodes && totalEpisodes > 0
            ? Math.min(100, Math.round((watchedCount / totalEpisodes) * 100))
            : null;

        const trackingState =
          totalEpisodes === null
            ? watchedCount > 0
              ? "in_progress"
              : "tba"
            : watchedCount === 0
              ? "not_started"
              : "in_progress";

        return {
          id: getExternalShowId(show) ?? String(show._id),
          title: show.title,
          mediaType: show.mediaType,
          posterUrl: show.posterUrl ?? null,
          backdropUrl: show.backdropUrl ?? null,
          overview: show.overview ?? null,
          firstAired: show.firstAired ?? null,
          tmdbId: show.tmdbId ?? null,
          anilistId: show.anilistId ?? null,
          malId: show.malId ?? null,
          tvmazeId: show.tvmazeId ?? null,
          imdbId: show.imdbId ?? null,
          status: userShow.status,
          isAutoTracked: userShow.isAutoTracked ?? false,
          trackingState,
          relationRootAnilistId:
            userShow.relationRootAnilistId ?? show.rootAnilistId ?? show.anilistId ?? null,
          anilistFormat: show.anilistFormat ?? null,
          animeSeason: show.animeSeason ?? null,
          animeSeasonYear: show.animeSeasonYear ?? null,
          watchedEpisodes: watchedCount,
          totalEpisodes,
          remainingEpisodes,
          progressPercent,
          lastWatchedAt: userShow.lastWatchedAt ?? userShow.addedAt,
        };
      })
    );

    const hydrated = watchlistItems.filter(
      (item): item is NonNullable<typeof item> => item !== null
    );

    const groupedAnime = new Map<string, (typeof hydrated)[number][]>();
    const selectedEntries: (typeof hydrated)[number][] = [];

    for (const item of hydrated) {
      if (item.mediaType !== "anime") {
        selectedEntries.push(item);
        continue;
      }

      const groupKey =
        typeof item.relationRootAnilistId === "number"
          ? `root:${item.relationRootAnilistId}`
          : typeof item.anilistId === "number"
            ? `anilist:${item.anilistId}`
            : typeof item.malId === "number"
              ? `mal:${item.malId}`
              : `show:${item.id}`;

      const group = groupedAnime.get(groupKey) ?? [];
      group.push(item);
      groupedAnime.set(groupKey, group);
    }

    for (const entries of groupedAnime.values()) {
      const selected = selectAnimeFranchiseRepresentative(entries, {
        isMainlineEntry: isMainlineAnime,
        preferMainlineOnly: true,
        sortEntries: sortAnimeCandidates,
      });

      if (!selected) {
        continue;
      }

      selectedEntries.push({
        ...selected.entry,
        lastWatchedAt: selected.lastActivityAt,
      });
    }

    return selectedEntries
      .sort((a, b) => b.lastWatchedAt - a.lastWatchedAt)
      .map(
        ({
          relationRootAnilistId: _relationRootAnilistId,
          anilistFormat: _anilistFormat,
          animeSeason: _animeSeason,
          animeSeasonYear: _animeSeasonYear,
          ...rest
        }) => rest
      );
  },
});

export const getUserWatchlistShows = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);

    const userShows = await ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    const shows = await Promise.all(
      userShows.map(async (userShow) => {
        const show = await ctx.db.get(userShow.showId);
        if (!show) return null;
        return {
          id: userShow.showId,
          title: show.title,
          mediaType: show.mediaType,
          posterUrl: show.posterUrl ?? null,
          status: userShow.status,
        };
      })
    );

    return shows.filter((s): s is NonNullable<typeof s> => s !== null);
  },
});

const RESET_USER_DATA_BATCH_SIZE = 400;
const RESET_USER_DATA_MAX_BATCHES = 250;
const RESET_GLOBAL_MEDIA_BATCH_SIZE = 500;
const RESET_GLOBAL_MEDIA_MAX_BATCHES = 1000;

async function invalidateWatchedEpisodeRanges(
  ctx: MutationCtx,
  rows: Pick<Doc<"watchedEpisodes">, "userId" | "showId">[]
) {
  const identities = new Map(rows.map(row => [`${row.userId}:${row.showId}`, row]));
  for (const { userId, showId } of identities.values()) {
    const userShow = await ctx.db.query("userShows")
      .withIndex("by_user_show", q => q.eq("userId", userId).eq("showId", showId)).unique();
    if (userShow?.watchedEpisodeRanges !== undefined) {
      await ctx.db.patch(userShow._id, { watchedEpisodeRanges: undefined });
    }
  }
}

export const resetUserTrackingDataBatch = internalMutation({
  args: {
    userId: v.id("users"),
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    let remaining = Math.max(1, Math.floor(args.limit));

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .take(remaining);

    await invalidateWatchedEpisodeRanges(ctx, watchedEpisodes);
    for (const entry of watchedEpisodes) {
      await ctx.db.delete(entry._id);
    }

    remaining -= watchedEpisodes.length;

    const feedProjections =
      remaining > 0
        ? await ctx.db
            .query("feedProjections")
            .withIndex("by_user", (q) => q.eq("userId", args.userId))
            .take(remaining)
        : [];

    for (const entry of feedProjections) {
      await ctx.db.delete(entry._id);
    }

    remaining -= feedProjections.length;

    const userShows =
      remaining > 0
        ? await ctx.db
            .query("userShows")
            .withIndex("by_user", (q) => q.eq("userId", args.userId))
            .take(remaining)
        : [];

    for (const entry of userShows) {
      await ctx.db.delete(entry._id);
    }

    remaining -= userShows.length;

    const userFavorites =
      remaining > 0
        ? await ctx.db
            .query("userFavorites")
            .withIndex("by_user", (q) => q.eq("userId", args.userId))
            .take(remaining)
        : [];

    for (const entry of userFavorites) {
      await ctx.db.delete(entry._id);
    }

    remaining -= userFavorites.length;

    const customLists =
      remaining > 0
        ? await ctx.db
            .query("customLists")
            .withIndex("by_user", (q) => q.eq("userId", args.userId))
            .take(remaining)
        : [];

    for (const entry of customLists) {
      await ctx.db.delete(entry._id);
    }

    const deletedTotal =
      watchedEpisodes.length +
      feedProjections.length +
      userShows.length +
      userFavorites.length +
      customLists.length;

    return {
      removedUserShows: userShows.length,
      removedWatchedEpisodes: watchedEpisodes.length,
      removedFeedProjections: feedProjections.length,
      removedFavorites: userFavorites.length,
      removedLists: customLists.length,
      deletedTotal,
      hasMore: deletedTotal >= args.limit,
    };
  },
});

export const resetUserTrackingData = action({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);

    let removedUserShows = 0;
    let removedWatchedEpisodes = 0;
    let removedFeedProjections = 0;
    let removedFavorites = 0;
    let removedLists = 0;
    let batches = 0;

    while (batches < RESET_USER_DATA_MAX_BATCHES) {
      const batchResult: {
        removedUserShows: number;
        removedWatchedEpisodes: number;
        removedFeedProjections: number;
        removedFavorites: number;
        removedLists: number;
        deletedTotal: number;
        hasMore: boolean;
      } = await ctx.runMutation(internal.shows.resetUserTrackingDataBatch, {
        userId,
        limit: RESET_USER_DATA_BATCH_SIZE,
      });

      removedUserShows += batchResult.removedUserShows;
      removedWatchedEpisodes += batchResult.removedWatchedEpisodes;
      removedFeedProjections += batchResult.removedFeedProjections;
      removedFavorites += batchResult.removedFavorites;
      removedLists += batchResult.removedLists;
      batches += 1;

      if (!batchResult.hasMore || batchResult.deletedTotal === 0) {
        return {
          removedUserShows,
          removedWatchedEpisodes,
          removedFeedProjections,
          removedFavorites,
          removedLists,
          batches,
          completed: true,
        };
      }
    }

    return {
      removedUserShows,
      removedWatchedEpisodes,
      removedFeedProjections,
      removedFavorites,
      removedLists,
      batches,
      completed: false,
    };
  },
});

export const resetGlobalMediaDataBatch = internalMutation({
  args: {
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    let remaining = Math.max(1, Math.floor(args.limit));

    const watchedEpisodes = await ctx.db.query("watchedEpisodes").take(remaining);
    await invalidateWatchedEpisodeRanges(ctx, watchedEpisodes);
    for (const entry of watchedEpisodes) {
      await ctx.db.delete(entry._id);
    }
    remaining -= watchedEpisodes.length;

    const feedProjections =
      remaining > 0 ? await ctx.db.query("feedProjections").take(remaining) : [];
    for (const entry of feedProjections) {
      await ctx.db.delete(entry._id);
    }
    remaining -= feedProjections.length;

    const userShows =
      remaining > 0 ? await ctx.db.query("userShows").take(remaining) : [];
    for (const entry of userShows) {
      await ctx.db.delete(entry._id);
    }
    remaining -= userShows.length;

    const userFavorites =
      remaining > 0 ? await ctx.db.query("userFavorites").take(remaining) : [];
    for (const entry of userFavorites) {
      await ctx.db.delete(entry._id);
    }
    remaining -= userFavorites.length;

    const customLists =
      remaining > 0 ? await ctx.db.query("customLists").take(remaining) : [];
    for (const entry of customLists) {
      await ctx.db.delete(entry._id);
    }
    remaining -= customLists.length;

    const shows = remaining > 0 ? await ctx.db.query("shows").take(remaining) : [];
    for (const entry of shows) {
      await ctx.db.delete(entry._id);
    }
    remaining -= shows.length;

    const scheduleCache =
      remaining > 0 ? await ctx.db.query("scheduleCache").take(remaining) : [];
    for (const entry of scheduleCache) {
      await deleteScheduleCacheBucket(ctx, entry._id);
    }

    const deletedTotal =
      watchedEpisodes.length +
      feedProjections.length +
      userShows.length +
      userFavorites.length +
      customLists.length +
      shows.length +
      scheduleCache.length;

    return {
      removedWatchedEpisodes: watchedEpisodes.length,
      removedFeedProjections: feedProjections.length,
      removedUserShows: userShows.length,
      removedFavorites: userFavorites.length,
      removedLists: customLists.length,
      removedShows: shows.length,
      removedScheduleCache: scheduleCache.length,
      deletedTotal,
      hasMore: deletedTotal >= args.limit,
    };
  },
});

export const resetGlobalMediaData = internalAction({
  args: {},
  handler: async (ctx) => {
    let removedWatchedEpisodes = 0;
    let removedFeedProjections = 0;
    let removedUserShows = 0;
    let removedFavorites = 0;
    let removedLists = 0;
    let removedShows = 0;
    let removedScheduleCache = 0;
    let batches = 0;

    while (batches < RESET_GLOBAL_MEDIA_MAX_BATCHES) {
      const batchResult: {
        removedWatchedEpisodes: number;
        removedFeedProjections: number;
        removedUserShows: number;
        removedFavorites: number;
        removedLists: number;
        removedShows: number;
        removedScheduleCache: number;
        deletedTotal: number;
        hasMore: boolean;
      } = await ctx.runMutation(internal.shows.resetGlobalMediaDataBatch, {
        limit: RESET_GLOBAL_MEDIA_BATCH_SIZE,
      });

      removedWatchedEpisodes += batchResult.removedWatchedEpisodes;
      removedFeedProjections += batchResult.removedFeedProjections;
      removedUserShows += batchResult.removedUserShows;
      removedFavorites += batchResult.removedFavorites;
      removedLists += batchResult.removedLists;
      removedShows += batchResult.removedShows;
      removedScheduleCache += batchResult.removedScheduleCache;
      batches += 1;

      if (!batchResult.hasMore || batchResult.deletedTotal === 0) {
        return {
          removedWatchedEpisodes,
          removedFeedProjections,
          removedUserShows,
          removedFavorites,
          removedLists,
          removedShows,
          removedScheduleCache,
          batches,
          completed: true,
        };
      }
    }

    return {
      removedWatchedEpisodes,
      removedFeedProjections,
      removedUserShows,
      removedFavorites,
      removedLists,
      removedShows,
      removedScheduleCache,
      batches,
      completed: false,
    };
  },
});

const TRACKING_BACKFILL_PAGE_SIZE = 120;
const STATUS_NORMALIZATION_PAGE_SIZE = 120;

export const getUserShowsPageForTrackingBackfill = internalQuery({
  args: {
    userId: v.id("users"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    return ctx.db
      .query("userShows")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .paginate(args.paginationOpts);
  },
});

export const backfillUserShowTrackingAggregatesBatch = internalMutation({
  args: {
    userId: v.id("users"),
    userShowIds: v.array(v.id("userShows")),
  },
  handler: async (ctx, args) => {
    let patched = 0;

    for (const userShowId of args.userShowIds) {
      const userShow = await ctx.db.get(userShowId);
      if (!userShow || userShow.userId !== args.userId) {
        continue;
      }

      const show = await ctx.db.get(userShow.showId);
      if (!show) {
        continue;
      }

      const watchedEpisodes = await ctx.db
        .query("watchedEpisodes")
        .withIndex("by_user_show", (q) =>
          q.eq("userId", args.userId).eq("showId", userShow.showId)
        )
        .collect();

      const aggregates = computeWatchedEpisodeAggregates(watchedEpisodes, show);
      const patch: Partial<Doc<"userShows">> = {
        watchedEpisodesCount: aggregates.watchedEpisodesCount,
        watchedTotalCount: aggregates.watchedTotalCount,
        watchedRuntimeMinutes: aggregates.watchedRuntimeMinutes,
        lastWatchedAt: aggregates.lastWatchedAt ?? userShow.lastWatchedAt,
      };

      if (
        userShow.status === "watching" ||
        userShow.status === "plan_to_watch" ||
        userShow.status === "completed"
      ) {
        const nextStatus = getDerivedUserShowStatusFromProgress(
          userShow.status,
          {
            mediaType: show.mediaType,
            status: show.status,
            totalEpisodes: show.totalEpisodes,
            releasedEpisodes: show.releasedEpisodes,
            totalSeasons: show.totalSeasons,
          },
          aggregates.watchedEpisodesCount,
          userShow,
        );

        // Rebuilding counts after a metadata repair is not a viewer edit.
        if (nextStatus !== userShow.status &&
            !(userShow.status === "completed" && isHistoricalCatalogue(show))) {
          patch.status = nextStatus;
          patch.statusChangedAt = Date.now();
          patch.completedAt = nextStatus === "completed" ? Date.now() : undefined;
          if (userShow.status === "completed" && nextStatus !== "completed") {
            patch.completedAt = undefined;
          }
        }
      }

      await ctx.db.patch(userShowId, patch);
      await upsertFeedProjectionForUserShow(ctx, userShowId);

      patched += 1;
    }

    return { patched };
  },
});

export const normalizeWatchingStatusesBatch = internalMutation({
  args: {
    userId: v.id("users"),
    userShowIds: v.array(v.id("userShows")),
  },
  handler: async (ctx, args) => {
    let normalized = 0;
    const now = Date.now();

    for (const userShowId of args.userShowIds) {
      const userShow = await ctx.db.get(userShowId);
      if (!userShow || userShow.userId !== args.userId || userShow.status !== "watching") {
        continue;
      }

      const show = await ctx.db.get(userShow.showId);
      if (!show) {
        continue;
      }

      const watchedEpisodesCount = releasedWatchCount(userShow, Date.now(), show.releasedEpisodes);

      const nextStatus = getImportedStatusFromProgress(
        userShow.status,
        {
          mediaType: show.mediaType,
          totalEpisodes: show.totalEpisodes,
          status: show.status,
        },
        watchedEpisodesCount
      );

      if (nextStatus !== userShow.status) {
        await ctx.db.patch(userShowId, {
          status: nextStatus,
          statusChangedAt: now,
          completedAt: nextStatus === "completed" ? now : undefined,
          droppedAt: nextStatus === "dropped" ? now : undefined,
          watchingWithOthers: undefined,
          watchingWithNames: undefined,
        });
        normalized += 1;
      }
    }

    return { normalized };
  },
});

async function rebuildTrackingAggregatesForUser(
  ctx: ActionCtx,
  userId: Id<"users">
) {
  let cursor: string | null = null;
  let scanned = 0;
  let patched = 0;
  let batches = 0;

  while (true) {
    const page: {
      page: Array<Doc<"userShows">>;
      continueCursor: string;
      isDone: boolean;
    } = await ctx.runQuery(internal.shows.getUserShowsPageForTrackingBackfill, {
      userId,
      paginationOpts: {
        cursor,
        numItems: TRACKING_BACKFILL_PAGE_SIZE,
      },
    });

    scanned += page.page.length;

    if (page.page.length > 0) {
      const batchResult: { patched: number } = await ctx.runMutation(
        internal.shows.backfillUserShowTrackingAggregatesBatch,
        {
          userId,
          userShowIds: page.page.map((entry) => entry._id),
        }
      );
      patched += batchResult.patched;
      batches += 1;
    }

    if (page.isDone) {
      break;
    }

    cursor = page.continueCursor;
  }

  return {
    scanned,
    patched,
    batches,
  };
}

export const rebuildUserShowTrackingAggregatesForUser = internalAction({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    return rebuildTrackingAggregatesForUser(ctx, args.userId);
  },
});

async function normalizeWatchingStatusesForUser(
  ctx: ActionCtx,
  userId: Id<"users">
) {
  let cursor: string | null = null;
  let scanned = 0;
  let normalized = 0;
  let batches = 0;

  while (true) {
    const page: {
      page: Array<Doc<"userShows">>;
      continueCursor: string;
      isDone: boolean;
    } = await ctx.runQuery(internal.shows.getUserShowsPageForTrackingBackfill, {
      userId,
      paginationOpts: {
        cursor,
        numItems: STATUS_NORMALIZATION_PAGE_SIZE,
      },
    });

    scanned += page.page.length;

    if (page.page.length > 0) {
      const batchResult: { normalized: number } = await ctx.runMutation(
        internal.shows.normalizeWatchingStatusesBatch,
        {
          userId,
          userShowIds: page.page.map((entry) => entry._id),
        }
      );
      normalized += batchResult.normalized;
      batches += 1;
    }

    if (page.isDone) {
      break;
    }

    cursor = page.continueCursor;
  }

  return {
    scanned,
    normalized,
    batches,
  };
}

export const normalizeWatchingStatusesFromProgressForUser = internalAction({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    return normalizeWatchingStatusesForUser(ctx, args.userId);
  },
});

export const batchMarkWatched = mutation({
  args: {
    show: v.object(showInput),
    upToSeason: v.number(),
    upToEpisode: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const { showId, show, stored } = await ensureShowRecord(ctx, args.show);

    let userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    const pending = await pendingEpisodeKeys(ctx, stored, userShow);
    for (const key of pending) {
      const [season, episode] = key.split(":").map(Number);
      if (season < args.upToSeason || (season === args.upToSeason && episode <= args.upToEpisode)) {
        throw new ConvexError("An episode has not aired yet. Refresh and mark only released episodes.");
      }
    }
    if (!userShow) {
      const relationRootAnilistId = resolveAnimeRelationRoot(
        show,
        null,
        args.show.rootAnilistId
      );
      const userShowId = await ctx.db.insert("userShows", {
        userId,
        showId,
        status: "watching",
        mediaType: args.show.mediaType,
        watchedEpisodesCount: 0,
        watchedTotalCount: 0,
        watchedRuntimeMinutes: 0,
        ...(typeof relationRootAnilistId === "number"
          ? {
              relationRootAnilistId,
              isAutoTracked: false,
            }
          : {}),
        addedAt: Date.now(),
        lastWatchedAt: Date.now(),
      });
      userShow = await ctx.db.get(userShowId);
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .collect();

    const existingKeys = new Set<string>();
    for (const entry of watchedEpisodes) {
      existingKeys.add(`${entry.season}:${entry.episode}`);
    }

    const now = Date.now();
    let addedCount = 0;
    // This legacy range operation must not insert more than the client
    // requested, even when the server has since discovered another season.
    const totalEpisodes = Math.min(show.totalEpisodes ?? Infinity, args.show.totalEpisodes ?? Infinity);
    let episodesInserted = 0;
    const addedRangeEpisodesForAggregate: TrackedWatchedEpisodeLike[] = [];

    for (let season = 1; season <= args.upToSeason; season++) {
      const isLastSeason = season === args.upToSeason;
      const maxEpisode = isLastSeason ? args.upToEpisode : 99;

      for (let episode = 1; episode <= maxEpisode; episode++) {
        // Stop if we've reached the show's total episode count
        if (episodesInserted >= totalEpisodes) {
          break;
        }

        const key = `${season}:${episode}`;
        if (existingKeys.has(key)) {
          continue;
        }

        await ctx.db.insert("watchedEpisodes", {
          userId,
          showId,
          season,
          episode,
          watchedAt: now,
          runtime: args.show.episodeRuntime,
          watchCount: 1,
          watchHistory: [now],
        });
        addedRangeEpisodesForAggregate.push({
          season,
          episode,
          watchedAt: now,
          runtime: args.show.episodeRuntime,
          watchCount: 1,
          watchHistory: [now],
        });
        addedCount++;
        episodesInserted++;
      }

      // Break outer loop if we've reached total episodes
      if (typeof totalEpisodes === "number" && episodesInserted >= totalEpisodes) {
        break;
      }
    }

    const totalWatched = computeWatchedEpisodeAggregates(
      [...watchedEpisodes, ...addedRangeEpisodesForAggregate],
      show
    ).watchedEpisodesCount;
    const nextStatus = getDerivedUserShowStatusFromProgress(
      userShow?.status,
      show,
      totalWatched,
      userShow,
    );

    if (userShow) {
      const statusChanged = userShow.status !== nextStatus;
      const updateData: Partial<Doc<"userShows">> = {
        status: nextStatus,
        lastWatchedAt: now,
      };

      if (statusChanged) {
        updateData.statusChangedAt = now;
        if (userShow.autoPausedAt) {
          updateData.autoPausedAt = undefined;
        }
        if (userShow.droppedAt) {
          updateData.droppedAt = undefined;
        }
        if (userShow.status === "completed") {
          updateData.completedAt = undefined;
        }
      }

      if (nextStatus === "completed") {
        updateData.completedAt = now;
      }

      await ctx.db.patch(userShow._id, updateData);
    }

    const refreshed = await refreshUserShowTrackingAggregates(ctx, userId, showId, { beforeEdit: userShow });

    return {
      addedCount,
      totalWatched: refreshed?.watchedEpisodesCount ?? totalWatched,
      status: refreshed?.status ?? nextStatus,
    };
  },
});

export const getShowIdByExternal = query({
  args: showLookupInput,
  handler: async (ctx, args) => {
    await getCurrentUserId(ctx);
    if (!hasLookupArgs(args)) {
      return null;
    }

    // Keep findShowByLookup's priority and duplicate handling. This endpoint
    // accepts neither title nor IMDb ID, so its 500-title fallback cannot match.
    for (const field of ["tmdbId", "tvdbId", "anilistId", "malId", "tvmazeId"] as const) {
      const id = args[field];
      if (typeof id !== "number") continue;
      const candidates = await ctx.db
        .query("shows")
        .withIndex(`by_${field}`, (q) => q.eq(field, id))
        .take(20);
      const match = pickBestLookupCandidate(candidates, args.mediaType);
      if (match) return match._id;
    }
    return null;
  },
});

export const getEpisodeWatchHistory = query({
  args: {
    show: v.object(showInput),
    season: v.number(),
    episode: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const show = await findShowByLookup(ctx, args.show);

    if (!show) {
      return null;
    }

    const watchedEntries = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show_season_episode", (q) =>
        q.eq("userId", userId)
          .eq("showId", show._id)
          .eq("season", args.season)
          .eq("episode", args.episode)
      )
      .collect();
    const watchedEntry = newestWatches(watchedEntries).get(`${args.season}:${args.episode}`);

    if (!watchedEntry) {
      return null;
    }

    return {
      watchCount: watchedEntry.watchCount ?? 1,
      watchHistory: watchedEntry.watchHistory ?? [watchedEntry.watchedAt],
      firstWatchedAt: watchedEntry.watchedAt,
      lastWatchedAt: watchedEntry.watchHistory?.[watchedEntry.watchHistory.length - 1] ?? watchedEntry.watchedAt,
    };
  },
});

// Movie-specific tracking (no episodes, just watched status)
export const toggleMovieWatched = mutation({
  args: {
    show: v.object(showInput),
    action: v.union(v.literal("toggle"), v.literal("rewatch")),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const showId = await ensureShowRecordId(ctx, args.show);

    // Only allow for movies
    if (args.show.mediaType !== "movie") {
      throw new Error("This mutation is only for movies");
    }

    let userShow = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId))
      .unique();

    // Check if movie already has a watched entry (we use season 0, episode 0 for movies)
    const watchedEntry = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show_season_episode", (q) =>
        q.eq("userId", userId)
          .eq("showId", showId)
          .eq("season", 0)
          .eq("episode", 0)
      )
      .unique();

    const now = Date.now();

    if (watchedEntry) {
      if (args.action === "rewatch") {
        // Add rewatch
        const currentCount = watchedEntry.watchCount ?? 1;
        const currentHistory = watchedEntry.watchHistory ?? [watchedEntry.watchedAt];
        
        await ctx.db.patch(watchedEntry._id, {
          watchCount: currentCount + 1,
          watchHistory: [...currentHistory, now],
          watchedAt: now,
          runtime: args.show.episodeRuntime ?? watchedEntry.runtime,
        });

        if (userShow) {
          await ctx.db.patch(userShow._id, {
            status: "completed",
            lastWatchedAt: now,
          });
        }

        await refreshUserShowTrackingAggregates(ctx, userId, showId);

        return {
          watched: true,
          watchCount: currentCount + 1,
          isRewatch: true,
        };
      } else {
        // Unwatch - delete the entry
        await ctx.db.delete(watchedEntry._id);

        if (userShow) {
          await ctx.db.patch(userShow._id, {
            status: "plan_to_watch",
          });
        }

        await refreshUserShowTrackingAggregates(ctx, userId, showId);

        return {
          watched: false,
          watchCount: 0,
        };
      }
    } else if (args.action === "toggle" && userShow?.status === "completed") {
      // Legacy completed movies without a watchedEpisodes(0, 0) row still unwatch cleanly.
      await ctx.db.patch(userShow._id, {
        status: "plan_to_watch",
        completedAt: undefined,
      });
      await upsertFeedProjectionForUserShow(ctx, userShow._id);
      await refreshUserShowTrackingAggregates(ctx, userId, showId, { deriveStatus: false });

      return {
        watched: false,
        watchCount: 0,
      };
    } else {
      const nextWatchCount = args.action === "rewatch" && userShow?.status === "completed" ? 2 : 1;
      const nextWatchHistory = nextWatchCount === 2 ? [userShow?.completedAt ?? now, now] : [now];

      // First watch (or rewatch of a legacy completed movie without a watchedEpisodes row)
      await ctx.db.insert("watchedEpisodes", {
        userId,
        showId,
        season: 0,
        episode: 0,
        watchedAt: now,
        runtime: args.show.episodeRuntime,
        watchCount: nextWatchCount,
        watchHistory: nextWatchHistory,
      });

      if (!userShow) {
        const newUserShowId = await ctx.db.insert("userShows", {
          userId,
          showId,
          status: "completed",
          mediaType: args.show.mediaType ?? ("movie" as const),
          watchedEpisodesCount: 0,
          watchedTotalCount: 0,
          watchedRuntimeMinutes: 0,
          addedAt: now,
          lastWatchedAt: now,
        });
        await upsertFeedProjectionForUserShow(ctx, newUserShowId);
      } else {
        await ctx.db.patch(userShow._id, {
          status: "completed",
          lastWatchedAt: now,
        });
      }

      await refreshUserShowTrackingAggregates(ctx, userId, showId);

      return {
        watched: true,
        watchCount: nextWatchCount,
        isRewatch: nextWatchCount > 1,
      };
    }
  },
});

export const getMovieWatchHistory = query({
  args: showLookupInput,
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    
    if (!hasLookupArgs(args)) {
      return null;
    }

    const show = await findShowByLookup(ctx, args);
    if (!show || show.mediaType !== "movie") {
      return null;
    }

    const watchedEntry = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show_season_episode", (q) =>
        q.eq("userId", userId)
          .eq("showId", show._id)
          .eq("season", 0)
          .eq("episode", 0)
      )
      .unique();

    if (!watchedEntry) {
      return null;
    }

    return {
      watchCount: watchedEntry.watchCount ?? 1,
      watchHistory: watchedEntry.watchHistory ?? [watchedEntry.watchedAt],
      firstWatchedAt: watchedEntry.watchedAt,
      lastWatchedAt: watchedEntry.watchHistory?.[watchedEntry.watchHistory.length - 1] ?? watchedEntry.watchedAt,
    };
  },
});

/**
 * Whether a tracking row's totals rule out any rewatch. Both are counted over every
 * history row of the show whenever one of them changes: all watches, and the episodes
 * they belong to. A row counts at least once, so the two are equal only when each row
 * counts exactly once. Rows from before these totals existed do not say.
 */
function hasNoRewatchInSummary(
  userShow: Pick<Doc<"userShows">, "watchedHistoryEpisodesCount" | "watchedHistoryTotalCount">
) {
  const episodes = userShow.watchedHistoryEpisodesCount;
  const watches = userShow.watchedHistoryTotalCount;
  return (
    typeof episodes === "number" &&
    typeof watches === "number" &&
    Number.isInteger(episodes) &&
    episodes >= 0 &&
    watches === episodes
  );
}

// Get rewatch counts for a show. Count 1 is visually equivalent to no count.
export const getEpisodeWatchCounts = query({
  args: showLookupInput,
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    
    if (!hasLookupArgs(args)) {
      return [];
    }

    const show = await findShowByLookup(ctx, args);
    if (!show) {
      return [];
    }

    // Most shows have no rewatch at all, and the tracking row can say so by itself.
    // The history rows are read only where it cannot.
    const trackingRows = await ctx.db
      .query("userShows")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .take(2);
    if (trackingRows.length === 1 && hasNoRewatchInSummary(trackingRows[0])) {
      return [];
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", show._id))
      .collect();

    return Array.from(newestWatches(watchedEpisodes).values()).flatMap((entry) =>
      (entry.watchCount ?? 1) > 1
        ? [{
        season: entry.season,
        episode: entry.episode,
        count: entry.watchCount ?? 1,
        lastWatchedAt: lastWatchedAt(entry),
          }]
        : []
    );
  },
});

// Status Automation Functions

const DROPPED_REMINDER_DAYS = 90;

/**
 * Check if a show should be auto-paused due to inactivity
 */
function shouldAutoPause(
  status: UserShowStatus,
  lastWatchedAt: number | undefined,
  statusChangedAt: number | undefined,
  newEpisodeSignalAt: number | undefined,
  watchingWithOthers: boolean | undefined,
  now: number = Date.now()
): boolean {
  if (status !== "watching" || watchingWithOthers === true) return false;
  if (!lastWatchedAt) return false;
  if (statusChangedAt && now - statusChangedAt < INACTIVITY_THRESHOLD_DAYS * 24 * 60 * 60 * 1000) {
    return false;
  }

  const latestAttentionAt = Math.max(lastWatchedAt, newEpisodeSignalAt ?? 0);
  const daysSinceLatestAttention = (now - latestAttentionAt) / (1000 * 60 * 60 * 24);
  return daysSinceLatestAttention >= INACTIVITY_THRESHOLD_DAYS;
}

function hasWatchedKnownEpisodeTotal(
  show: Pick<
    Doc<"shows">,
    "mediaType" | "status" | "releasedEpisodes" | "totalEpisodes"
  >,
  watchedEpisodesCount: number
) {
  if (show.mediaType === "movie") {
    return false;
  }

  const watchableEpisodes = getWatchableEpisodeCountForShow(show);
  if (typeof watchableEpisodes !== "number") {
    return false;
  }

  return watchedEpisodesCount >= watchableEpisodes;
}

function shouldResumeAutoPausedForRecentReleasedSignal(
  userShow: Pick<
    Doc<"userShows">,
    | "status"
    | "watchedEpisodesCount"
    | "lastWatchedAt"
    | "addedAt"
    | "autoPausedAt"
    | "newEpisodeSignalAt"
    | "earlyWatches"
    | "splitEpisodeAliases"
    | "watchedEpisodeRanges"
    | "listingReceipts"
  >,
  show: Doc<"shows">,
  now: number
) {
  if (!hasReleaseSinceAutoPause(userShow, userShow.newEpisodeSignalAt, now)) {
    return false;
  }

  const releasedEpisodes = normalizePositiveEpisodeCount(show.releasedEpisodes);
  if (typeof releasedEpisodes !== "number") {
    return false;
  }

  return hasUncoveredRelease(userShow, show, releasedEpisodes, now);
}

/**
 * Scheduled internal mutation to auto-pause inactive shows
 * Runs daily via cron job
 */
export const autoPauseInactiveShows = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const cutoffTime = now - (INACTIVITY_THRESHOLD_DAYS * 24 * 60 * 60 * 1000);

    const autoPausedCandidates = await ctx.db
      .query("userShows")
      .withIndex("by_status_last_watched", (q) => q.eq("status", "paused"))
      .take(AUTO_PAUSED_RELEASE_REPAIR_BATCH_SIZE);

    let resumedAutoPausedCount = 0;

    for (const userShow of autoPausedCandidates) {
      const show = await ctx.db.get(userShow.showId);
      if (
        !show ||
        !shouldResumeAutoPausedForRecentReleasedSignal(userShow, show, now)
      ) {
        continue;
      }

      const watchedEpisodesCount = releasedWatchCount(userShow, now, show.releasedEpisodes);
      const nextStatus: UserShowStatus =
        watchedEpisodesCount > 0 ? "watching" : "plan_to_watch";

      await ctx.db.patch(userShow._id, {
        status: nextStatus,
        completedAt: undefined,
        autoPausedAt: undefined,
        droppedAt: undefined,
        statusChangedAt: now,
      });
      await upsertFeedProjectionForUserShowDoc(
        ctx,
        {
          ...userShow,
          status: nextStatus,
          completedAt: undefined,
          autoPausedAt: undefined,
          droppedAt: undefined,
          statusChangedAt: now,
        },
        show
      );
      resumedAutoPausedCount++;
    }
    
    // Find all "watching" shows where lastWatchedAt is older than threshold
    const showsToPause = await ctx.db
      .query("userShows")
      .withIndex("by_status_last_watched", (q) => 
        q.eq("status", "watching").lt("lastWatchedAt", cutoffTime)
      )
      .collect();
    
    let pausedCount = 0;
    let skippedFullyWatchedCount = 0;
    
    for (const userShow of showsToPause) {
      const show = await ctx.db.get(userShow.showId);
      if (
        show &&
        hasWatchedKnownEpisodeTotal(show, releasedWatchCount(userShow, now, show.releasedEpisodes) +
          unsettledCredit(show, userShow, now))
      ) {
        skippedFullyWatchedCount++;
        continue;
      }

      // Double-check the condition
      if (
        shouldAutoPause(
          userShow.status,
          userShow.lastWatchedAt,
          userShow.statusChangedAt,
          userShow.newEpisodeSignalAt,
          userShow.watchingWithOthers,
          now
        )
      ) {
        if (show && await waitingForDeferredWatches(ctx, userShow, show, getWatchableEpisodeCountForShow(show), now)) {
          skippedFullyWatchedCount++;
          continue;
        }
        await ctx.db.patch(userShow._id, {
          status: "paused",
          statusChangedAt: now,
          autoPausedAt: now,
          ...NO_HOME_REWATCH,
        });
        await upsertFeedProjectionForUserShow(ctx, userShow._id);
        pausedCount++;
        
        // TODO: Send push notification when notifications are implemented
        // await sendPushNotification({
        //   userId: userShow.userId,
        //   title: "Show auto-paused",
        //   body: `You haven't watched this show in ${INACTIVITY_THRESHOLD_DAYS} days. Status set to Paused.`,
        //   data: { showId: userShow.showId },
        // });
      }
    }
    
    return { pausedCount, skippedFullyWatchedCount, resumedAutoPausedCount };
  },
});

/**
 * Check for shows that need status updates based on episode activity
 * Call this when episodes are marked/unmarked
 */
async function updateStatusBasedOnProgress(
  ctx: MutationCtx,
  userShowId: Id<"userShows">,
  showId: Id<"shows">,
  totalEpisodes?: number
) {
  const userShow = await ctx.db.get(userShowId);
  if (!userShow) return;

  const show = await ctx.db.get(showId);
  if (!show) return;
  
  const watchedEpisodes = await ctx.db
    .query("watchedEpisodes")
    .withIndex("by_user_show", (q) => 
      q.eq("userId", userShow.userId).eq("showId", showId)
    )
    .collect();
  
  const now = Date.now();
  const watchedCount = computeWatchedEpisodeAggregates(watchedEpisodes, {
    mediaType: show.mediaType,
    status: show.status,
    totalEpisodes: totalEpisodes ?? show.totalEpisodes,
    totalSeasons: show.totalSeasons,
  }).watchedEpisodesCount;
  const nextStatus = getDerivedUserShowStatusFromProgress(
    userShow.status,
    {
      mediaType: show.mediaType,
      status: show.status,
      totalEpisodes: totalEpisodes ?? show.totalEpisodes,
      totalSeasons: show.totalSeasons,
    },
    watchedCount,
    userShow,
  );

  if (nextStatus === "completed" && userShow.status !== "completed") {
    await ctx.db.patch(userShowId, {
      status: nextStatus,
      statusChangedAt: now,
      completedAt: now,
      watchingWithOthers: undefined,
      watchingWithNames: undefined,
    });
    await upsertFeedProjectionForUserShow(ctx, userShowId);
    return;
  }

  if (nextStatus !== userShow.status && nextStatus !== "completed") {
    await ctx.db.patch(userShowId, {
      status: nextStatus,
      statusChangedAt: now,
      completedAt: userShow.status === "completed" ? undefined : userShow.completedAt,
      watchingWithOthers: nextStatus === "watching" ? userShow.watchingWithOthers : undefined,
      watchingWithNames: nextStatus === "watching" ? userShow.watchingWithNames : undefined,
    });
    await upsertFeedProjectionForUserShow(ctx, userShowId);
    return;
  }
}

/**
 * Get recommended shows based on user's watch history
 * Returns shows that are similar to what the user has watched
 */
type RecommendationSeed = {
  id: string;
  tmdbId?: number;
  anilistId?: number;
  malId?: number;
  mediaType: "tv" | "movie" | "anime";
  title: string;
  activityAt: number;
  watchedCount: number;
  status: UserShowStatus;
  totalEpisodes: number | null;
  year: number | null;
};

function releaseYear(firstAired: string | undefined) {
  const year = Number(firstAired?.slice(0, 4));
  return Number.isInteger(year) && year > 1800 ? year : null;
}

function buildRecommendationSeedFromProjection(
  projection: Doc<"feedProjections">
): RecommendationSeed | null {
  const watchedCount = projection.watchedEpisodesCount ?? 0;
  const eligible =
    watchedCount > 0 || projection.status === "watching" || projection.status === "completed";
  if (!eligible) return null;
  const activityAt = projection.lastWatchedAt;
  const tracking = {
    status: projection.status,
    totalEpisodes: projection.totalEpisodes ?? null,
    year: releaseYear(projection.firstAired),
  };

  if (projection.mediaType === "anime") {
    if (
      typeof projection.anilistId !== "number" &&
      typeof projection.malId !== "number"
    ) {
      return null;
    }

    return {
      id:
        typeof projection.anilistId === "number"
          ? `anilist:anime:${projection.anilistId}`
          : `jikan:anime:${projection.malId}`,
      anilistId: projection.anilistId,
      malId: projection.malId,
      mediaType: "anime",
      title: projection.title,
      activityAt,
      watchedCount,
      ...tracking,
    };
  }

  if (
    (projection.mediaType === "tv" || projection.mediaType === "movie") &&
    typeof projection.tmdbId === "number"
  ) {
    return {
      id: `tmdb:${projection.mediaType}:${projection.tmdbId}`,
      tmdbId: projection.tmdbId,
      mediaType: projection.mediaType,
      title: projection.title,
      activityAt,
      watchedCount,
      ...tracking,
    };
  }

  return null;
}

function recommendationSeedKey(seed: RecommendationSeed) {
  return seed.mediaType === "anime"
    ? `anime:${seed.anilistId ?? seed.malId}`
    : `${seed.mediaType}:${seed.tmdbId ?? seed.id}`;
}

function dedupeAndSortRecommendationSeeds(seeds: RecommendationSeed[]) {
  const dedupedById = new Map<string, RecommendationSeed>();

  for (const seed of seeds) {
    const key = recommendationSeedKey(seed);
    const existing = dedupedById.get(key);
    if (!existing || seed.activityAt > existing.activityAt) {
      dedupedById.set(key, seed);
    }
  }

  return Array.from(dedupedById.values()).sort((a, b) => {
    if (b.activityAt !== a.activityAt) return b.activityAt - a.activityAt;
    if (b.watchedCount !== a.watchedCount) return b.watchedCount - a.watchedCount;
    return a.title.localeCompare(b.title);
  });
}

function toPublicRecommendationSeed(seed: RecommendationSeed) {
  return {
    id: seed.id,
    tmdbId: seed.tmdbId,
    anilistId: seed.anilistId,
    malId: seed.malId,
    mediaType: seed.mediaType,
    title: seed.title,
    // Lets For You weigh recent activity that falls outside getTrackedIds'
    // row limit in a very large library.
    status: seed.status,
    watchedEpisodesCount: seed.watchedCount,
    totalEpisodes: seed.totalEpisodes,
    year: seed.year,
    lastWatchedAt: seed.activityAt,
  };
}

async function getRecommendationSeedsForUser(ctx: QueryCtx, userId: Id<"users">) {
  const projections = await ctx.db
    .query("feedProjections")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();

  const seeds = projections
    .map(buildRecommendationSeedFromProjection)
    .filter((seed): seed is RecommendationSeed => seed !== null);

  return dedupeAndSortRecommendationSeeds(seeds);
}

async function getRecentRecommendationSeeds(
  ctx: QueryCtx,
  userId: Id<"users">,
  mediaType: RecommendationSeed["mediaType"],
  limit: number
) {
  // The existing index orders watches within each status. Merge the five
  // streams newest first so duplicates and ineligible rows never use a slot.
  const streams: AsyncIterator<Doc<"feedProjections">>[] = [];
  const candidates: { seed: RecommendationSeed; createdAt: number }[] = [];
  const keys = new Set<string>();
  let cutoff: number | undefined;
  const readNext = async (stream: AsyncIterator<Doc<"feedProjections">>) => {
    const head = await stream.next();
    return head.done ? null : head.value;
  };
  try {
    for (const { value: status } of userShowStatusValidator.members) {
      const ordered = ctx.db
        .query("feedProjections")
        .withIndex("by_user_media_status_lastWatched", (q) =>
          q.eq("userId", userId).eq("mediaType", mediaType).eq("status", status)
        )
        .order("desc");
      streams.push(ordered[Symbol.asyncIterator]());
    }
    const heads = await Promise.all(streams.map(readNext));
    while (true) {
      let row: Doc<"feedProjections"> | null = null;
      let newest = 0;
      for (let i = 0; i < heads.length; i++) {
        const head = heads[i];
        if (head && (!row || head.lastWatchedAt > row.lastWatchedAt)) {
          row = head;
          newest = i;
        }
      }
      // Finish the whole timestamp: progress and title break ties at the limit.
      if (!row || (cutoff !== undefined && row.lastWatchedAt < cutoff)) break;
      const seed = buildRecommendationSeedFromProjection(row);
      if (seed) {
        candidates.push({ seed, createdAt: row._creationTime });
        keys.add(recommendationSeedKey(seed));
        if (keys.size >= limit) cutoff ??= seed.activityAt;
      }
      heads[newest] = await readNext(streams[newest]);
    }
  } finally {
    await Promise.all(streams.map((stream) => stream.return?.()));
  }

  // Match by_user's first-created winner for duplicate IDs at equal activity.
  candidates.sort((a, b) => a.createdAt - b.createdAt);
  return dedupeAndSortRecommendationSeeds(candidates.map(({ seed }) => seed))
    .slice(0, limit)
    .map(toPublicRecommendationSeed);
}

export const getRecommendationSeedsByMedia = query({
  args: {
    limitPerType: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);

    if (!userId) {
      return {
        tv: [] as ReturnType<typeof toPublicRecommendationSeed>[],
        anime: [] as ReturnType<typeof toPublicRecommendationSeed>[],
        movie: [] as ReturnType<typeof toPublicRecommendationSeed>[],
      };
    }

    const requested = args.limitPerType ?? 10;
    const limit = Number.isNaN(requested) ? 10 : Math.ceil(Math.max(1, Math.min(requested, 30)));
    const [tv, anime, movie] = await Promise.all([
      getRecentRecommendationSeeds(ctx, userId, "tv", limit),
      getRecentRecommendationSeeds(ctx, userId, "anime", limit),
      getRecentRecommendationSeeds(ctx, userId, "movie", limit),
    ]);
    return { tv, anime, movie };
  },
});

export const getRecommendations = query({
  args: {
    mediaType: v.optional(v.union(v.literal("tv"), v.literal("movie"), v.literal("anime"))),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    
    // Return empty if not authenticated
    if (!userId) {
      return [];
    }

    const limit = Math.max(1, Math.min(args.limit ?? 8, 20));

    const seeds = await getRecommendationSeedsForUser(ctx, userId as Id<"users">);
    const filteredSeeds = args.mediaType
      ? seeds.filter((seed) => seed.mediaType === args.mediaType)
      : seeds;

    return filteredSeeds.slice(0, limit).map(toPublicRecommendationSeed);
  },
});

/**
 * Get user automation preferences (placeholder for future implementation)
 */
export const getUserAutomationPreferences = query({
  args: {},
  handler: async (ctx) => {
    await getCurrentUserId(ctx);
    // Return default preferences until user settings are implemented
    return {
      autoPauseEnabled: true,
      autoPauseDays: INACTIVITY_THRESHOLD_DAYS,
      autoCompleteEnabled: true,
      newSeasonNotifications: true,
      droppedRemindersEnabled: true,
      droppedReminderDays: DROPPED_REMINDER_DAYS,
    };
  },
});

export const debugShowCounts = internalQuery({
  args: {
    showId: v.id("shows"),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return {
        totalRecords: 0,
        uniqueEpisodes: 0,
        uniqueList: [],
      };
    }

    const watchedEpisodes = await ctx.db
      .query("watchedEpisodes")
      .withIndex("by_user_show", (q) => q.eq("userId", args.userId).eq("showId", args.showId))
      .collect();
    
    const uniqueEpisodes = new Set(
      watchedEpisodes.map((ep) => `${ep.season}:${ep.episode}`)
    );
    
    return {
      totalRecords: watchedEpisodes.length,
      uniqueEpisodes: uniqueEpisodes.size,
      uniqueList: Array.from(uniqueEpisodes).slice(0, 20),
    };
  },
});

// Action version for imperative calls from frontend
export const getWatchedEpisodesForSeasonAction = action({
  args: {
    tmdbId: v.optional(v.number()),
    tvdbId: v.optional(v.number()),
    anilistId: v.optional(v.number()),
    malId: v.optional(v.number()),
    tvmazeId: v.optional(v.number()),
    mediaType: v.optional(v.union(v.literal("tv"), v.literal("anime"), v.literal("movie"))),
    season: v.number(),
  },
  handler: async (ctx, args): Promise<string[]> => {
    return ctx.runQuery(api.shows.getWatchedEpisodesForSeason, args);
  },
});

const WATCHED_SEASONS_PER_CALL = 50;

// Match the single-season query's row order and duplicates, even for legacy
// seasons that cannot be represented by the compact episode ranges.
export const getWatchedEpisodesForSeasons = query({
  args: {
    ...showLookupInput,
    seasons: v.array(v.number()),
  },
  returns: v.array(v.object({ season: v.number(), keys: v.array(v.string()) })),
  handler: async (ctx, { seasons: requested, ...lookup }) => {
    const userId = await getCurrentUserId(ctx);
    const seasons = Array.from(new Set(requested));
    if (seasons.length > WATCHED_SEASONS_PER_CALL) {
      throw new Error(`Ask for at most ${WATCHED_SEASONS_PER_CALL} seasons at a time.`);
    }

    const show = hasLookupArgs(lookup) ? await findShowByLookup(ctx, lookup) : null;
    if (!show) {
      return seasons.map((season) => ({ season, keys: [] as string[] }));
    }

    return await Promise.all(
      seasons.map(async (season) => {
        const watchedEpisodes = await ctx.db
          .query("watchedEpisodes")
          .withIndex("by_user_show_season_episode", (q) =>
            q.eq("userId", userId).eq("showId", show._id).eq("season", season)
          )
          .collect();
        return { season, keys: watchedEpisodes.map((entry) => `${entry.season}:${entry.episode}`) };
      })
    );
  },
});

// Migration: Backfill titleLower for existing shows that don't have it
export const backfillTitleLower = internalMutation({
  args: {
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const BATCH_SIZE = 100;
    const shows = await ctx.db
      .query("shows")
      .paginate({ numItems: BATCH_SIZE, cursor: args.cursor ?? null });

    let processedCount = 0;
    let updatedCount = 0;

    for (const show of shows.page) {
      processedCount++;
      if (!show.titleLower && show.title) {
        await ctx.db.patch(show._id, {
          titleLower: show.title.toLowerCase().trim(),
        });
        updatedCount++;
      }
    }

    return {
      nextCursor: shows.continueCursor,
      isDone: shows.isDone,
      processedCount,
      updatedCount,
    };
  },
});

export const runBackfillTitleLower = internalAction({
  args: {},
  handler: async (ctx) => {
    let cursor: string | undefined;
    let isDone = false;
    let processedCount = 0;
    let updatedCount = 0;
    let rounds = 0;

    while (!isDone) {
      const batch: {
        nextCursor: string | null;
        isDone: boolean;
        processedCount: number;
        updatedCount: number;
      } = await ctx.runMutation(internal.shows.backfillTitleLower, {
        cursor,
      });

      processedCount += batch.processedCount;
      updatedCount += batch.updatedCount;
      cursor = batch.nextCursor ?? undefined;
      isDone = batch.isDone;
      rounds += 1;
    }

    return {
      processedCount,
      updatedCount,
      rounds,
    };
  },
});
