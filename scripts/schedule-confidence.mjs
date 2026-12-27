#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { constants as zlibConstants, gunzipSync } from "node:zlib";
import { seasonPremiere } from "./season-premiere.mjs";
import {
  checklistBoundary, evaluateNotice, evaluatePrimary, tvmazeDay, missesPremiere, noticeGap, outageGap, outdatedRows, protectChecklist, readCanonical, readEarlyListing, releaseNotice, scheduleOnlyEntries, tmdbCoverage,
} from "./episode-listings.mjs";
import { DEXTER_FINALE, isFinaleTitle, matchesDexterFinaleSeason, matchesDexterFinaleSummary, reviewedSeasonSize, reviewedUndatedEpisodes } from "../lib/api/reviewed-tv.ts";
import { isReviewedSeries, matchesSplitSeasons, needsSplitReview } from "../lib/tracking/reviewed-splits.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const defaultWorkDir = path.join(repoRoot, ".schedule-confidence");
const defaultDbPath = path.join(defaultWorkDir, "schedule-confidence.sqlite");
const defaultDeltaPath = path.join(defaultWorkDir, "convex-deltas.json");
const defaultAuditPath = path.join(defaultWorkDir, "audit-report.json");
const defaultDevDeltaPath = path.join(defaultWorkDir, "dev-convex-deltas.json");
const defaultDevAuditPath = path.join(defaultWorkDir, "dev-audit-report.json");
const defaultDevBeforePath = path.join(defaultWorkDir, "dev-before-snapshot.json");
const defaultDevAfterPath = path.join(defaultWorkDir, "dev-after-snapshot.json");
const defaultDevWorkflowReportPath = path.join(defaultWorkDir, "dev-workflow-report.json");
const dashboardHtmlPath = path.join(__dirname, "schedule-confidence-dashboard.html");
const scheduleCacheMaintenanceVersion = 4;
const syntheticPrefix = "SC Synthetic";
const fixtureNowMs = Date.UTC(2026, 4, 14, 12, 0, 0);
const scheduleLookaheadMs = 1000 * 60 * 60 * 24 * 120;
const scheduleProjectionPastDays = 45;
const scheduleProjectionFutureDays = 120;
const staleProviderEventPrunePastMs = 1000 * 60 * 60 * 24 * scheduleProjectionPastDays;
const watchlistFutureCountDays = 90;
const maxProjectionRepairEpisodeDelta = 3;
const absoluteScheduleEpisodeMin = 100;
const sameSourceEpisodeAliasMinDelta = 10;
const nearDateDuplicateWindowDays = 1;
const movedDateDuplicateWindowDays = 45;
const configuredProviderFetchTimeoutMs = Number(
  process.env.SHOWTRACKER_PROVIDER_FETCH_TIMEOUT_MS
);
const defaultProviderFetchTimeoutMs =
  Number.isFinite(configuredProviderFetchTimeoutMs) &&
  configuredProviderFetchTimeoutMs > 0
    ? Math.max(1000, configuredProviderFetchTimeoutMs)
    : 15000;
const terminalShowLifecycleStatuses = new Set([
  "ended",
  "finished",
  "finished airing",
  "completed",
  "complete",
  "released",
  "canceled",
  "cancelled",
]);

const directFixtureDate = "2026-05-13T21:00:00.000Z";
const bridgedFixtureDate = "2026-05-14T18:00:00.000Z";
const globalFixtureDate = "2026-05-14T09:00:00.000Z";
const futureFixtureDate = "2026-05-20T19:30:00.000Z";
const completedFixtureDate = "2026-05-12T22:00:00.000Z";
const titleFallbackFixtureDate = "2026-05-11T20:00:00.000Z";
const syntheticProviderEventDate = "2026-05-13T20:00:00.000Z";

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) {
    return;
  }
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

const fixtureLibrary = [
  {
    id: "fixture-direct",
    userId: "fixture-user",
    showId: "show-direct",
    title: "Direct Match Show",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 4,
    totalEpisodes: 4,
    releasedEpisodes: 4,
    tmdbId: 1001,
    tvmazeId: 9001,
    imdbId: "tt9001001",
  },
  {
    id: "fixture-bridged",
    userId: "fixture-user",
    showId: "show-bridged",
    title: "Bridged Identity Show",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 2,
    totalEpisodes: 2,
    releasedEpisodes: 2,
    tmdbId: 1002,
    imdbId: "tt9001002",
  },
  {
    id: "fixture-global",
    userId: "fixture-user",
    showId: "show-global",
    title: "Global First Drama",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 7,
    totalEpisodes: 7,
    releasedEpisodes: 7,
    tmdbId: 1003,
    tvmazeId: 9003,
  },
  {
    id: "fixture-future",
    userId: "fixture-user",
    showId: "show-future",
    title: "Future Only Anime",
    mediaType: "anime",
    status: "watching",
    watchedEpisodesCount: 10,
    totalEpisodes: 12,
    releasedEpisodes: 10,
    anilistId: 8004,
    malId: 7004,
  },
  {
    id: "fixture-stale-signal-break",
    userId: "fixture-user",
    showId: "show-stale-signal-break",
    title: "Stale Signal Break",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 1201,
    totalEpisodes: 1202,
    releasedEpisodes: 1201,
    remainingEpisodes: 0,
    newEpisodeSignalAt: Date.UTC(2026, 4, 16, 13, 0, 0),
    lastWatchedAt: Date.UTC(2026, 4, 9, 13, 0, 0),
    tmdbId: 1014,
    imdbId: "tt9012014",
  },
  {
    id: "fixture-provider-date-conflict",
    userId: "fixture-user",
    showId: "show-provider-date-conflict",
    title: "Provider Date Conflict Show",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 10,
    totalEpisodes: 10,
    releasedEpisodes: 10,
    remainingEpisodes: 0,
    tmdbId: 1015,
    tvmazeId: 9015,
  },
  {
    id: "fixture-completed",
    userId: "fixture-user",
    showId: "show-completed",
    title: "Completed Returns",
    mediaType: "tv",
    status: "completed",
    watchedEpisodesCount: 12,
    totalEpisodes: 12,
    releasedEpisodes: 12,
    tmdbId: 1005,
    tvmazeId: 9005,
  },
  {
    id: "fixture-stale-projection",
    userId: "fixture-user",
    showId: "show-stale-projection",
    title: "Stale Projection Repair",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 20,
    totalEpisodes: 20,
    releasedEpisodes: 20,
    tvmazeId: 9006,
  },
  {
    id: "fixture-missing-provider",
    userId: "fixture-user",
    showId: "show-missing-provider",
    title: "Unlinked Mystery",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 1,
    totalEpisodes: null,
    releasedEpisodes: null,
  },
  {
    id: "fixture-static-completed-missing-provider",
    userId: "fixture-user",
    showId: "show-static-completed-missing-provider",
    title: "Static Completed Without Dated Source",
    mediaType: "tv",
    status: "completed",
    watchedEpisodesCount: 1,
    totalEpisodes: 1,
    releasedEpisodes: 1,
    tmdbId: 1010,
  },
  {
    id: "fixture-static-planned-finished-anime",
    userId: "fixture-user",
    showId: "show-static-planned-finished-anime",
    title: "Finished Planned Anime Without Airing Source",
    mediaType: "anime",
    status: "plan_to_watch",
    watchedEpisodesCount: 0,
    totalEpisodes: 12,
    releasedEpisodes: 12,
    anilistId: 8010,
    malId: 7010,
  },
  {
    id: "fixture-title-fallback",
    userId: "fixture-user",
    showId: "show-title-fallback",
    title: "Title Fallback Signal",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 2,
    totalEpisodes: 2,
    releasedEpisodes: 2,
  },
  {
    id: "fixture-future-season-total",
    userId: "fixture-user",
    showId: "show-future-season-total",
    title: "Future Season Total Trap",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 18,
    totalEpisodes: 26,
    releasedEpisodes: 26,
    tmdbId: 1011,
  },
  {
    id: "fixture-sparse-old-total",
    userId: "fixture-user",
    showId: "show-sparse-old-total",
    title: "Sparse Old Total Trap",
    mediaType: "tv",
    status: "watching",
    showStatus: "ended",
    watchedEpisodesCount: 220,
    totalEpisodes: 378,
    releasedEpisodes: 378,
    tmdbId: 1012,
    lastWatchedAt: Date.UTC(2026, 4, 1),
  },
  {
    id: "fixture-terminal-positive-released-caught-up",
    userId: "fixture-user",
    showId: "show-terminal-positive-released-caught-up",
    title: "Terminal Positive Released Caught Up",
    mediaType: "tv",
    status: "watching",
    showStatus: "ended",
    watchedEpisodesCount: 161,
    totalEpisodes: 184,
    releasedEpisodes: 161,
    remainingEpisodes: 0,
    tmdbId: 1021,
    lastWatchedAt: Date.UTC(2026, 4, 1),
  },
  {
    id: "fixture-terminal-ended-total",
    userId: "fixture-user",
    showId: "show-terminal-ended-total",
    title: "Terminal Ended Total",
    mediaType: "tv",
    status: "watching",
    showStatus: "ended",
    watchedEpisodesCount: 4,
    totalEpisodes: 44,
    releasedEpisodes: 0,
    remainingEpisodes: 0,
    tmdbId: 1020,
    lastWatchedAt: Date.UTC(2026, 4, 1),
  },
  {
    id: "fixture-post-watch-count-drift",
    userId: "fixture-user",
    showId: "show-post-watch-count-drift",
    title: "Post Watch Count Drift",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 2,
    totalEpisodes: 3,
    releasedEpisodes: null,
    tmdbId: 1013,
    lastWatchedAt: Date.UTC(2026, 4, 20),
  },
  {
    id: "fixture-provider-year-numbering",
    userId: "fixture-user",
    showId: "show-provider-year-numbering",
    title: "Provider Year Numbering",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 1163,
    totalEpisodes: 1181,
    releasedEpisodes: 1163,
    remainingEpisodes: 0,
    tmdbId: 1016,
    tvmazeId: 9016,
  },
  {
    id: "fixture-same-day-multi-drop",
    userId: "fixture-user",
    showId: "show-same-day-multi-drop",
    title: "Same Day Multi Drop",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 10,
    totalEpisodes: 13,
    releasedEpisodes: 10,
    remainingEpisodes: 0,
    tmdbId: 1034,
    tvmazeId: 9034,
  },
  {
    id: "fixture-watched-anchor-drift",
    userId: "fixture-user",
    showId: "show-watched-anchor-drift",
    title: "Watched Anchor Drift",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 1203,
    watchedEpisodeAnchors: [{ season: 1, episode: 1204 }],
    totalEpisodes: 1204,
    releasedEpisodes: 1204,
    remainingEpisodes: 1,
    tmdbId: 1018,
    lastWatchedAt: Date.UTC(2026, 4, 13),
  },
  {
    id: "fixture-adjacent-date-duplicate",
    userId: "fixture-user",
    showId: "show-adjacent-date-duplicate",
    title: "Adjacent Date Duplicate",
    mediaType: "tv",
    status: "watching",
    watchedEpisodesCount: 13,
    totalEpisodes: 13,
    releasedEpisodes: 13,
    remainingEpisodes: 0,
    tmdbId: 1017,
    tvmazeId: 9017,
  },
];

const fixtureProviderEvents = [
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9001",
    title: "Direct Match Show",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 5,
    name: "Direct New Episode",
    airDate: directFixtureDate,
    providers: { tvmazeId: 9001, imdbId: "tt9001001" },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9102",
    title: "Bridged Identity Show",
    mediaType: "tv",
    region: "GB",
    seasonNumber: 1,
    episodeNumber: 3,
    name: "Bridge by IMDb",
    airDate: bridgedFixtureDate,
    providers: { tvmazeId: 9102, imdbId: "tt9001002" },
  },
  {
    sourceProvider: "tvmaze-web",
    providerShowId: "tvmaze:9003",
    title: "Global First Drama",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 8,
    name: "Japan Web Premiere",
    airDate: globalFixtureDate,
    providers: { tvmazeId: 9003 },
  },
  {
    sourceProvider: "anilist",
    providerShowId: "anilist:8004",
    title: "Future Only Anime",
    mediaType: "anime",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 11,
    name: "Episode 11",
    airDate: futureFixtureDate,
    providers: { anilistId: 8004, malId: 7004 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:1014",
    title: "Stale Signal Break",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 1202,
    name: "Break Week Return",
    airDate: "2026-05-30T09:00:00.000Z",
    providers: { tmdbId: 1014, imdbId: "tt9012014" },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:1015",
    title: "Provider Date Conflict Show",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 11,
    name: "Released Provider Episode",
    airDate: "2026-05-13T12:00:00.000Z",
    providers: { tmdbId: 1015 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9015",
    title: "Provider Date Conflict Show",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 11,
    name: "Future Provider Episode",
    airDate: "2026-05-20T12:00:00.000Z",
    providers: { tvmazeId: 9015 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9005",
    title: "Completed Returns",
    mediaType: "tv",
    region: "global",
    seasonNumber: 1,
    episodeNumber: 13,
    name: "Surprise Return",
    airDate: completedFixtureDate,
    providers: { tvmazeId: 9005 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9006",
    title: "Stale Projection Repair",
    mediaType: "tv",
    region: "global",
    seasonNumber: 1,
    episodeNumber: 21,
    name: "Projection Repair Release",
    airDate: "2026-05-10T20:00:00.000Z",
    providers: { tvmazeId: 9006 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9199",
    title: "Title Fallback Signal",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 3,
    name: "Title Only",
    airDate: titleFallbackFixtureDate,
    providers: { tvmazeId: 9199 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:1011",
    title: "Future Season Total Trap",
    mediaType: "tv",
    region: "US",
    seasonNumber: 2,
    episodeNumber: 8,
    name: "Finished Current Season",
    airDate: "2026-04-01T12:00:00.000Z",
    providers: { tmdbId: 1011 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:1011",
    title: "Future Season Total Trap",
    mediaType: "tv",
    region: "US",
    seasonNumber: 3,
    episodeNumber: 1,
    name: "Future Season Premiere",
    airDate: "2026-06-01T12:00:00.000Z",
    providers: { tmdbId: 1011 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:1012",
    title: "Sparse Old Total Trap",
    mediaType: "tv",
    region: "US",
    seasonNumber: 4,
    episodeNumber: 220,
    name: "Old Finale",
    airDate: "2007-02-08T00:00:00.000Z",
    providers: { tmdbId: 1012 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:1020",
    title: "Terminal Ended Total",
    mediaType: "tv",
    region: "US",
    seasonNumber: 4,
    episodeNumber: 14,
    name: "Old Series Finale",
    airDate: "2022-04-29T00:00:00.000Z",
    providers: { tmdbId: 1020 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:1021",
    title: "Terminal Positive Released Caught Up",
    mediaType: "tv",
    region: "US",
    seasonNumber: 7,
    episodeNumber: 161,
    name: "Old Series Finale",
    airDate: "2007-11-09T00:00:00.000Z",
    providers: { tmdbId: 1021 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:1013",
    title: "Post Watch Count Drift",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 1,
    name: "First",
    airDate: "2026-05-01T00:00:00.000Z",
    providers: { tmdbId: 1013 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:1013",
    title: "Post Watch Count Drift",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 2,
    name: "Second",
    airDate: "2026-05-08T00:00:00.000Z",
    providers: { tmdbId: 1013 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:1013",
    title: "Post Watch Count Drift",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 3,
    name: "Count Drift",
    airDate: "2026-05-10T00:00:00.000Z",
    providers: { tmdbId: 1013 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9016",
    title: "Provider Year Numbering",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 2026,
    episodeNumber: 8,
    name: "Descriptive Current Episode",
    airDate: "2026-05-14T10:00:00.000Z",
    providers: { tmdbId: 1016, tvmazeId: 9016 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9016",
    title: "Provider Year Numbering",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 2026,
    episodeNumber: 9,
    name: "Episode 1164",
    airDate: "2026-05-21T10:00:00.000Z",
    providers: { tmdbId: 1016, tvmazeId: 9016 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9016",
    title: "Provider Year Numbering",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 2026,
    episodeNumber: 10,
    name: "Episode 1165",
    airDate: "2026-05-28T10:00:00.000Z",
    providers: { tmdbId: 1016, tvmazeId: 9016 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:1034",
    title: "Same Day Multi Drop",
    mediaType: "tv",
    region: "US",
    seasonNumber: 2,
    episodeNumber: 1,
    name: "Episode 1",
    airDate: "2026-05-20",
    providers: { tmdbId: 1034 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:1034",
    title: "Same Day Multi Drop",
    mediaType: "tv",
    region: "US",
    seasonNumber: 2,
    episodeNumber: 2,
    name: "Episode 2",
    airDate: "2026-05-20",
    providers: { tmdbId: 1034 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:1034",
    title: "Same Day Multi Drop",
    mediaType: "tv",
    region: "US",
    seasonNumber: 2,
    episodeNumber: 3,
    name: "Episode 3",
    airDate: "2026-05-20",
    providers: { tmdbId: 1034 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9034",
    title: "Same Day Multi Drop",
    mediaType: "tv",
    region: "US",
    seasonNumber: 2,
    episodeNumber: 1,
    name: "Episode 1",
    airDate: "2026-05-20T12:00:00.000Z",
    providers: { tmdbId: 1034, tvmazeId: 9034 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:1018",
    title: "Watched Anchor Drift",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 1204,
    name: "Already Watched Today",
    airDate: "2026-05-14T10:00:00.000Z",
    providers: { tmdbId: 1018 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:9017",
    title: "Adjacent Date Duplicate",
    mediaType: "tv",
    region: "US",
    seasonNumber: 4,
    episodeNumber: 13,
    name: "Obscured by the Rain",
    airDate: "2026-05-13",
    providers: { tmdbId: 1017, tvmazeId: 9017 },
  },
  {
    sourceProvider: "anilist",
    providerShowId: "anilist:8017",
    title: "Adjacent Date Duplicate",
    mediaType: "anime",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 13,
    name: "Episode 13",
    airDate: "2026-05-14T12:30:00.000Z",
    providers: { anilistId: 8017 },
  },
];

const syntheticProviderEvents = [
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:991001",
    title: "SC Synthetic Direct Provider Match",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 5,
    name: "Direct Synthetic Release",
    airDate: syntheticProviderEventDate,
    providers: { tvmazeId: 991001, imdbId: "tt9810011" },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:992002",
    title: "SC Synthetic Bridged Provider Match",
    mediaType: "tv",
    region: "GB",
    seasonNumber: 1,
    episodeNumber: 3,
    name: "Bridged Synthetic Release",
    airDate: "2026-05-15T18:00:00.000Z",
    providers: { tvmazeId: 992002, imdbId: "tt9810022" },
  },
  {
    sourceProvider: "tvmaze-web",
    providerShowId: "tvmaze:991003",
    title: "SC Synthetic Global Web Release",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 8,
    name: "Global Web Synthetic Release",
    airDate: "2026-05-14T09:00:00.000Z",
    providers: { tvmazeId: 991003 },
  },
  {
    sourceProvider: "anilist",
    providerShowId: "anilist:981004",
    title: "SC Synthetic Future Anime",
    mediaType: "anime",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 11,
    name: "Episode 11",
    airDate: "2026-05-20T19:30:00.000Z",
    providers: { anilistId: 981004, malId: 971004 },
  },
  {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:981010",
    title: "SC Synthetic Stale Future Signal Clear",
    mediaType: "tv",
    region: "JP",
    seasonNumber: 1,
    episodeNumber: 1202,
    name: "Break Week Return",
    airDate: "2026-05-30T09:00:00.000Z",
    providers: { tmdbId: 981010, tvmazeId: 991010, imdbId: "tt9810100" },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:991005",
    title: "SC Synthetic Completed Old Show Returns",
    mediaType: "tv",
    region: "global",
    seasonNumber: 1,
    episodeNumber: 13,
    name: "Decades Later",
    airDate: "2026-05-12T22:00:00.000Z",
    providers: { tvmazeId: 991005 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:991006",
    title: "SC Synthetic Stale Projection Repair",
    mediaType: "tv",
    region: "global",
    seasonNumber: 1,
    episodeNumber: 21,
    name: "Projection Repair Release",
    airDate: "2026-05-10T20:00:00.000Z",
    providers: { tvmazeId: 991006 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:992008",
    title: "SC Synthetic Title Fallback Only",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 3,
    name: "Title Fallback Synthetic Release",
    airDate: "2026-05-11T20:00:00.000Z",
    providers: { tvmazeId: 992008 },
  },
  {
    sourceProvider: "tvmaze",
    providerShowId: "tvmaze:992009",
    title: "SC Synthetic Conflicting Provider Audit",
    mediaType: "tv",
    region: "US",
    seasonNumber: 1,
    episodeNumber: 4,
    name: "Conflicting Provider Release",
    airDate: "2026-05-11T21:00:00.000Z",
    providers: { tmdbId: 981009, tvmazeId: 992009 },
  },
];

function parseArgs(argv) {
  const [command = "help", ...rest] = argv;
  const flags = new Map();
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index];
    if (value === "--") {
      continue;
    }
    if (!value.startsWith("--")) {
      continue;
    }
    const [rawKey, inlineValue] = value.slice(2).split("=", 2);
    if (inlineValue !== undefined) {
      flags.set(rawKey, inlineValue);
      continue;
    }
    const next = rest[index + 1];
    if (next && !next.startsWith("--")) {
      flags.set(rawKey, next);
      index += 1;
      continue;
    }
    flags.set(rawKey, true);
  }
  return { command, flags };
}

function getFlag(flags, key, fallback) {
  const value = flags.get(key);
  return value === undefined ? fallback : value;
}

function ensureDir(fileOrDirPath, isDir = false) {
  const dir = isDir ? fileOrDirPath : path.dirname(fileOrDirPath);
  mkdirSync(dir, { recursive: true });
}

function openDb(dbPath) {
  ensureDir(dbPath);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  return db;
}

function columnExists(db, tableName, columnName) {
  return db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all()
    .some((column) => column.name === columnName);
}

function addColumnIfMissing(db, tableName, columnName, definition) {
  if (!columnExists(db, tableName, columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition};`);
  }
}

function initDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_items (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      show_id TEXT NOT NULL,
      projection_id TEXT,
      user_show_id TEXT,
      title TEXT NOT NULL,
      normalized_title TEXT NOT NULL,
      media_type TEXT NOT NULL,
      poster_url TEXT,
      status TEXT NOT NULL,
      show_status TEXT,
      projection_needs_repair INTEGER NOT NULL DEFAULT 0,
      watched_episodes_count INTEGER NOT NULL DEFAULT 0,
      watched_episode_anchors_json TEXT,
      total_episodes INTEGER,
      released_episodes INTEGER,
      remaining_episodes INTEGER,
      new_episode_signal_at INTEGER,
      tmdb_id INTEGER,
      tvmaze_id INTEGER,
      anilist_id INTEGER,
      mal_id INTEGER,
      imdb_id TEXT,
      first_aired TEXT,
      last_watched_at INTEGER,
      imported_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_events (
      id TEXT PRIMARY KEY,
      source_provider TEXT NOT NULL,
      provider_show_id TEXT NOT NULL,
      title TEXT NOT NULL,
      normalized_title TEXT NOT NULL,
      media_type TEXT NOT NULL,
      region TEXT,
      season_number INTEGER NOT NULL,
      episode_number INTEGER NOT NULL,
      name TEXT,
      air_date TEXT NOT NULL,
      air_timestamp INTEGER NOT NULL,
      tmdb_id INTEGER,
      tvmaze_id INTEGER,
      anilist_id INTEGER,
      mal_id INTEGER,
      imdb_id TEXT,
      inserted_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_catalogues (
      provider_show_id TEXT PRIMARY KEY,
      show_id TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      fetched_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS release_facts (
      canonical_key TEXT PRIMARY KEY,
      show_id TEXT NOT NULL,
      title TEXT NOT NULL,
      media_type TEXT NOT NULL,
      provider_ids_json TEXT NOT NULL,
      match_confidence TEXT NOT NULL,
      release_state TEXT NOT NULL,
      released_episodes INTEGER,
      total_episodes INTEGER,
      latest_released_json TEXT,
      next_scheduled_json TEXT,
      source_provider TEXT,
      reconciled_at INTEGER NOT NULL,
      checksum TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS convex_deltas (
      canonical_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      checksum TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      applied_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS audit_issues (
      id TEXT PRIMARY KEY,
      run_id TEXT,
      issue_key TEXT,
      canonical_key TEXT,
      show_id TEXT,
      title TEXT NOT NULL,
      media_type TEXT NOT NULL,
      issue_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS issue_resolutions (
      issue_key TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      note TEXT,
      tmdb_id INTEGER,
      tvmaze_id INTEGER,
      anilist_id INTEGER,
      mal_id INTEGER,
      imdb_id TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manual_provider_links (
      show_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      media_type TEXT NOT NULL,
      tmdb_id INTEGER,
      tvmaze_id INTEGER,
      anilist_id INTEGER,
      mal_id INTEGER,
      imdb_id TEXT,
      note TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      scanned_items INTEGER NOT NULL DEFAULT 0,
      changed_facts INTEGER NOT NULL DEFAULT 0,
      audit_issues INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_library_title ON library_items(media_type, normalized_title);
    CREATE INDEX IF NOT EXISTS idx_provider_title ON provider_events(media_type, normalized_title);
    CREATE INDEX IF NOT EXISTS idx_provider_tvmaze ON provider_events(tvmaze_id);
    CREATE INDEX IF NOT EXISTS idx_provider_anilist ON provider_events(anilist_id);
    CREATE INDEX IF NOT EXISTS idx_provider_mal ON provider_events(mal_id);
    CREATE INDEX IF NOT EXISTS idx_provider_tmdb ON provider_events(tmdb_id);
    CREATE INDEX IF NOT EXISTS idx_provider_imdb ON provider_events(imdb_id);
    CREATE INDEX IF NOT EXISTS idx_audit_type ON audit_issues(issue_type);
    CREATE INDEX IF NOT EXISTS idx_manual_provider_media_title ON manual_provider_links(media_type, title);
  `);
  addColumnIfMissing(db, "library_items", "show_version", "TEXT");
  addColumnIfMissing(db, "library_items", "release_changes_json", "TEXT");
  addColumnIfMissing(db, "library_items", "auto_paused_at", "INTEGER");
  addColumnIfMissing(db, "library_items", "last_watched_at", "INTEGER");
  addColumnIfMissing(db, "library_items", "remaining_episodes", "INTEGER");
  addColumnIfMissing(db, "library_items", "new_episode_signal_at", "INTEGER");
  addColumnIfMissing(db, "library_items", "poster_url", "TEXT");
  addColumnIfMissing(db, "library_items", "show_status", "TEXT");
  addColumnIfMissing(db, "library_items", "projection_needs_repair", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "library_items", "watched_episode_anchors_json", "TEXT");
  addColumnIfMissing(db, "audit_issues", "run_id", "TEXT");
  addColumnIfMissing(db, "audit_issues", "issue_key", "TEXT");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_audit_run ON audit_issues(run_id);
    CREATE INDEX IF NOT EXISTS idx_audit_issue_key ON audit_issues(issue_key);
  `);
}

function normalizeTitle(title) {
  return String(title ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function positiveIntegerOrNull(value) {
  const numeric = numberOrNull(value);
  if (typeof numeric !== "number" || numeric <= 0) {
    return null;
  }
  return Math.floor(numeric);
}

function isTerminalLifecycleStatus(status) {
  const normalized = stringOrNull(status)?.toLowerCase();
  return normalized ? terminalShowLifecycleStatuses.has(normalized) : false;
}

function stringOrNull(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).trim();
  return text ? text : null;
}

function mergeProviderMetadata(current, next) {
  if (!next) {
    return current ?? null;
  }
  const currentReleased = positiveIntegerOrNull(current?.releasedEpisodes);
  const nextReleased = positiveIntegerOrNull(next.releasedEpisodes);
  const currentTotal = positiveIntegerOrNull(current?.totalEpisodes);
  const nextTotal = positiveIntegerOrNull(next.totalEpisodes);
  const sourceProviders = new Set([
    ...(Array.isArray(current?.sourceProviders) ? current.sourceProviders : []),
    ...(Array.isArray(next.sourceProviders) ? next.sourceProviders : []),
    ...(next.sourceProvider ? [next.sourceProvider] : []),
  ]);
  const releasedEpisodes =
    typeof currentReleased === "number" && typeof nextReleased === "number"
      ? Math.max(currentReleased, nextReleased)
      : currentReleased ?? nextReleased ?? null;
  const totalEpisodes =
    typeof currentTotal === "number" && typeof nextTotal === "number"
      ? Math.max(currentTotal, nextTotal)
      : currentTotal ?? nextTotal ?? null;

  if (
    typeof releasedEpisodes !== "number" &&
    typeof totalEpisodes !== "number" &&
    sourceProviders.size === 0
  ) {
    return null;
  }

  return {
    ...(typeof releasedEpisodes === "number" ? { releasedEpisodes } : {}),
    ...(typeof totalEpisodes === "number" ? { totalEpisodes } : {}),
    sourceProviders: [...sourceProviders],
  };
}

function shouldUseTerminalTmdbMetadata(item, metadata) {
  if (!isTerminalLifecycleStatus(item.show_status) || !metadata) {
    return false;
  }
  if (metadata.completeRegularSeasonHydration === true) {
    return true;
  }

  const watchedEpisodes = Math.max(
    0,
    Math.floor(numberOrNull(item.watched_episodes_count) ?? 0)
  );
  const remainingEpisodes = numberOrNull(item.remaining_episodes);
  const releasedEpisodes = positiveIntegerOrNull(metadata.releasedEpisodes);
  const totalEpisodes = positiveIntegerOrNull(metadata.totalEpisodes);
  return (
    remainingEpisodes === 0 &&
    typeof releasedEpisodes === "number" &&
    typeof totalEpisodes === "number" &&
    watchedEpisodes >= releasedEpisodes &&
    watchedEpisodes >= totalEpisodes
  );
}

function parseAirTimestamp(airDate) {
  const parsed = new Date(airDate);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`Invalid air date: ${airDate}`);
  }
  return parsed.getTime();
}

function providerIdsFromRecord(record) {
  return {
    tmdbId: numberOrNull(record.tmdbId ?? record.tmdb_id),
    tvmazeId: numberOrNull(record.tvmazeId ?? record.tvmaze_id),
    anilistId: numberOrNull(record.anilistId ?? record.anilist_id),
    malId: numberOrNull(record.malId ?? record.mal_id),
    imdbId: stringOrNull(record.imdbId ?? record.imdb_id),
  };
}

function compactProviderIds(providerIds) {
  return Object.fromEntries(
    Object.entries(providerIds).filter(([, value]) => value !== null && value !== undefined)
  );
}

function canonicalKeyForItem(item) {
  if (item.media_type === "anime") {
    if (item.anilist_id !== null && item.anilist_id !== undefined) {
      return `anilist:anime:${item.anilist_id}`;
    }
    if (item.mal_id !== null && item.mal_id !== undefined) {
      return `mal:anime:${item.mal_id}`;
    }
  }
  if (item.tmdb_id !== null && item.tmdb_id !== undefined) {
    return `tmdb:${item.media_type}:${item.tmdb_id}`;
  }
  if (item.tvmaze_id !== null && item.tvmaze_id !== undefined) {
    return `tvmaze:${item.media_type}:${item.tvmaze_id}`;
  }
  if (item.imdb_id) {
    return `imdb:${item.media_type}:${item.imdb_id}`;
  }
  return `local:${item.show_id}`;
}

function dateKeyFromValue(value) {
  if (!value) {
    return null;
  }
  const direct = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
  if (direct?.[1]) {
    return direct[1];
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : null;
}

function yearFromDateValue(value) {
  const dateKey = dateKeyFromValue(value);
  return dateKey ? Number(dateKey.slice(0, 4)) : null;
}

function addDaysToDateKey(dateKey, days) {
  const parsed = new Date(`${dateKey}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`Invalid date key: ${dateKey}`);
  }
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function compareDateKeys(a, b) {
  return String(a).localeCompare(String(b));
}

function compactDefinedFields(record) {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== null && value !== undefined && value !== "")
  );
}

function routeIdForLibraryItem(item) {
  if (item.media_type === "anime") {
    if (item.anilist_id !== null && item.anilist_id !== undefined) {
      return `anilist:anime:${item.anilist_id}`;
    }
    if (item.mal_id !== null && item.mal_id !== undefined) {
      return `jikan:anime:${item.mal_id}`;
    }
  }
  if (item.tmdb_id !== null && item.tmdb_id !== undefined) {
    return `tmdb:${item.media_type}:${item.tmdb_id}`;
  }
  if (item.tvmaze_id !== null && item.tvmaze_id !== undefined) {
    return `tvmaze:tv:${item.tvmaze_id}`;
  }
  if (item.imdb_id) {
    return `imdb:${item.media_type}:${String(item.imdb_id).trim().toLowerCase()}`;
  }
  return null;
}

function scheduleSeriesDedupeTitle(normalizedTitle) {
  return String(normalizedTitle ?? "").replace(
    /(?:s\d+|season\d*|\d+(?:st|nd|rd|th)?season|part\d*|cour\d*|finalseason)$/,
    ""
  );
}

function isAnimeSeasonTitleVariant(scheduleNormalizedTitle, trackedNormalizedTitle) {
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

function scheduleEpisodeDedupeKeyFromEvent(row) {
  const normalizedName = normalizeTitle(row.name ?? "");
  if (normalizedName && !isGenericEpisodeName(row.name)) {
    return `name:${normalizedName}`;
  }
  return `number:${row.season_number}:${row.episode_number}`;
}

function genericEpisodeNumberFromName(name) {
  const match = normalizeTitle(name ?? "").match(/^episode(\d+)$/);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function getEpisodeAirtimeTimestampForCounts(airDate) {
  const trimmed = String(airDate ?? "").trim();
  if (
    !trimmed ||
    /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ||
    !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)
  ) {
    return null;
  }

  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed.getTime() : null;
}

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function stableIssueKey(issue) {
  return hashJson({
    canonicalKey: issue.canonicalKey ?? null,
    showId: issue.showId ?? null,
    title: normalizeTitle(issue.title),
    mediaType: issue.mediaType,
    issueType: issue.issueType,
  }).slice(0, 24);
}

function writeJson(filePath, value) {
  ensureDir(filePath);
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function normalizeWatchedEpisodeAnchors(value) {
  let parsed = value;
  if (typeof value === "string" && value.trim()) {
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = [];
    }
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const anchors = [];
  const seen = new Set();
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const season = Math.floor(numberOrNull(entry.season) ?? 0);
    const episode = Math.floor(numberOrNull(entry.episode) ?? 0);
    if (season < 1 || episode < 1) {
      continue;
    }
    const key = `${season}:${episode}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    anchors.push({ season, episode });
  }

  return anchors.sort(
    (a, b) => b.season - a.season || b.episode - a.episode
  );
}

function serializeWatchedEpisodeAnchors(value) {
  const anchors = normalizeWatchedEpisodeAnchors(value);
  return anchors.length > 0 ? JSON.stringify(anchors) : null;
}

function parseWatchedEpisodeAnchors(value) {
  return normalizeWatchedEpisodeAnchors(value);
}

function clearFixtures(db) {
  db.exec(`
    DELETE FROM library_items WHERE id LIKE 'fixture-%';
    DELETE FROM provider_events WHERE id LIKE 'fixture-%';
    DELETE FROM release_facts;
    DELETE FROM convex_deltas;
    DELETE FROM audit_issues;
  `);
}

function upsertLibraryItem(db, item, importedAt = Date.now()) {
  const providerIds = providerIdsFromRecord(item);
  db.prepare(`
    INSERT INTO library_items (
      id, user_id, show_id, projection_id, user_show_id, title, normalized_title,
      media_type, poster_url, status, show_status, projection_needs_repair, watched_episodes_count, watched_episode_anchors_json, total_episodes, released_episodes,
      remaining_episodes, new_episode_signal_at, tmdb_id, tvmaze_id, anilist_id,
      mal_id, imdb_id, first_aired, last_watched_at, imported_at, show_version, auto_paused_at, release_changes_json
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(id) DO UPDATE SET
      user_id = excluded.user_id,
      show_id = excluded.show_id,
      projection_id = excluded.projection_id,
      user_show_id = excluded.user_show_id,
      title = excluded.title,
      normalized_title = excluded.normalized_title,
      media_type = excluded.media_type,
      poster_url = excluded.poster_url,
      status = excluded.status,
      show_status = excluded.show_status,
      projection_needs_repair = excluded.projection_needs_repair,
      watched_episodes_count = excluded.watched_episodes_count,
      watched_episode_anchors_json = excluded.watched_episode_anchors_json,
      total_episodes = excluded.total_episodes,
      released_episodes = excluded.released_episodes,
      remaining_episodes = excluded.remaining_episodes,
      new_episode_signal_at = excluded.new_episode_signal_at,
      tmdb_id = excluded.tmdb_id,
      tvmaze_id = excluded.tvmaze_id,
      anilist_id = excluded.anilist_id,
      mal_id = excluded.mal_id,
      imdb_id = excluded.imdb_id,
      first_aired = excluded.first_aired,
      last_watched_at = excluded.last_watched_at,
      imported_at = excluded.imported_at,
      show_version = excluded.show_version,
      release_changes_json = excluded.release_changes_json,
      auto_paused_at = excluded.auto_paused_at
  `).run(
    item.id ?? `${item.showId}:${item.userId ?? "unknown"}`,
    stringOrNull(item.userId ?? item.user_id),
    String(item.showId ?? item.show_id),
    stringOrNull(item.projectionId ?? item.projection_id),
    stringOrNull(item.userShowId ?? item.user_show_id),
    item.title,
    normalizeTitle(item.title),
    item.mediaType ?? item.media_type,
    stringOrNull(item.posterUrl ?? item.poster_url),
    item.status,
    stringOrNull(item.showStatus ?? item.show_status),
    item.projectionNeedsRepair === true || item.projection_needs_repair === 1 ? 1 : 0,
    Math.max(0, Math.floor(numberOrNull(item.watchedEpisodesCount ?? item.watched_episodes_count) ?? 0)),
    serializeWatchedEpisodeAnchors(
      item.watchedEpisodeAnchors ??
        item.watched_episode_anchors ??
        item.watched_episode_anchors_json
    ),
    numberOrNull(item.totalEpisodes ?? item.total_episodes),
    numberOrNull(item.releasedEpisodes ?? item.released_episodes),
    numberOrNull(item.remainingEpisodes ?? item.remaining_episodes),
    numberOrNull(item.newEpisodeSignalAt ?? item.new_episode_signal_at),
    providerIds.tmdbId,
    providerIds.tvmazeId,
    providerIds.anilistId,
    providerIds.malId,
    providerIds.imdbId,
    stringOrNull(item.firstAired ?? item.first_aired),
    numberOrNull(item.lastWatchedAt ?? item.last_watched_at),
    importedAt,
    stringOrNull(item.showVersion ?? item.show_version),
    numberOrNull(item.autoPausedAt ?? item.auto_paused_at),
    item.postponedEpisodes?.length || item.partialSeasonRelease
      ? JSON.stringify({ postponed: item.postponedEpisodes, partial: item.partialSeasonRelease })
      : stringOrNull(item.release_changes_json)
  );
}

function getManualProviderLink(db, showId) {
  if (!showId) {
    return null;
  }
  return db
    .prepare("SELECT * FROM manual_provider_links WHERE show_id = ?")
    .get(String(showId));
}

function applyManualProviderLink(db, item) {
  const link = getManualProviderLink(db, item.show_id);
  if (!link) {
    return item;
  }
  return {
    ...item,
    tmdb_id: link.tmdb_id ?? item.tmdb_id,
    tvmaze_id: link.tvmaze_id ?? item.tvmaze_id,
    anilist_id: link.anilist_id ?? item.anilist_id,
    mal_id: link.mal_id ?? item.mal_id,
    imdb_id: link.imdb_id ?? item.imdb_id,
  };
}

function upsertManualProviderLink(db, link) {
  const providerIds = providerIdsFromRecord(link);
  const showId = stringOrNull(link.showId ?? link.show_id);
  if (!showId) {
    throw new Error("Manual provider link requires showId.");
  }
  const now = Date.now();
  db.prepare(`
    INSERT INTO manual_provider_links (
      show_id, title, media_type, tmdb_id, tvmaze_id, anilist_id, mal_id, imdb_id, note, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(show_id) DO UPDATE SET
      title = excluded.title,
      media_type = excluded.media_type,
      tmdb_id = excluded.tmdb_id,
      tvmaze_id = excluded.tvmaze_id,
      anilist_id = excluded.anilist_id,
      mal_id = excluded.mal_id,
      imdb_id = excluded.imdb_id,
      note = excluded.note,
      updated_at = excluded.updated_at
  `).run(
    showId,
    String(link.title ?? ""),
    String(link.mediaType ?? link.media_type ?? ""),
    providerIds.tmdbId,
    providerIds.tvmazeId,
    providerIds.anilistId,
    providerIds.malId,
    providerIds.imdbId,
    stringOrNull(link.note),
    now
  );
  return { showId, updatedAt: now };
}

function upsertProviderEvent(db, event, insertedAt = Date.now()) {
  const providerIds = {
    ...providerIdsFromRecord(event),
    ...providerIdsFromRecord(event.providers ?? {}),
  };
  const seasonNumber = Number(event.seasonNumber);
  const episodeNumber = Number(event.episodeNumber);
  const eventId =
    event.id ??
    `${event.sourceProvider}:${event.providerShowId}:${seasonNumber}:${episodeNumber}:${event.airDate}`;
  db.prepare(`
    DELETE FROM provider_events
    WHERE source_provider = ?
      AND provider_show_id = ?
      AND media_type = ?
      AND season_number = ?
      AND episode_number = ?
      AND id != ?
  `).run(
    event.sourceProvider,
    event.providerShowId,
    event.mediaType,
    seasonNumber,
    episodeNumber,
    eventId
  );
  db.prepare(`
    INSERT INTO provider_events (
      id, source_provider, provider_show_id, title, normalized_title, media_type,
      region, season_number, episode_number, name, air_date, air_timestamp,
      tmdb_id, tvmaze_id, anilist_id, mal_id, imdb_id, inserted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source_provider = excluded.source_provider,
      provider_show_id = excluded.provider_show_id,
      title = excluded.title,
      normalized_title = excluded.normalized_title,
      media_type = excluded.media_type,
      region = excluded.region,
      season_number = excluded.season_number,
      episode_number = excluded.episode_number,
      name = excluded.name,
      air_date = excluded.air_date,
      air_timestamp = excluded.air_timestamp,
      tmdb_id = excluded.tmdb_id,
      tvmaze_id = excluded.tvmaze_id,
      anilist_id = excluded.anilist_id,
      mal_id = excluded.mal_id,
      imdb_id = excluded.imdb_id,
      inserted_at = excluded.inserted_at
  `).run(
    eventId,
    event.sourceProvider,
    event.providerShowId,
    event.title,
    normalizeTitle(event.title),
    event.mediaType,
    stringOrNull(event.region),
    seasonNumber,
    episodeNumber,
    stringOrNull(event.name),
    event.airDate,
    parseAirTimestamp(event.airDate),
    providerIds.tmdbId,
    providerIds.tvmazeId,
    providerIds.anilistId,
    providerIds.malId,
    providerIds.imdbId,
    insertedAt
  );
}

function episodeIdentityKey(seasonNumber, episodeNumber) {
  return `${Number(seasonNumber)}:${Number(episodeNumber)}`;
}

function buildTmdbRegularSeasonEpisodeCounts(details) {
  const seasons = Array.isArray(details?.seasons) ? details.seasons : [];
  return seasons
    .map((season) => ({
      seasonNumber: positiveIntegerOrNull(season?.season_number),
      episodeCount: positiveIntegerOrNull(season?.episode_count),
    }))
    .filter(
      (season) =>
        typeof season.seasonNumber === "number" &&
        season.seasonNumber > 0 &&
        typeof season.episodeCount === "number"
    );
}

function isProviderEventCurrentForFreshFetch(row, prune) {
  const seasonNumber = Number(row.season_number);
  const episodeNumber = Number(row.episode_number);
  if (!Number.isFinite(seasonNumber) || !Number.isFinite(episodeNumber)) {
    return false;
  }

  const key = episodeIdentityKey(seasonNumber, episodeNumber);
  const validEpisodeKeys = new Set(
    (prune.validEpisodes ?? []).map((episode) =>
      episodeIdentityKey(episode.seasonNumber, episode.episodeNumber)
    )
  );
  if (validEpisodeKeys.has(key)) {
    return true;
  }

  const exactSeasonNumbers = new Set(
    (prune.exactSeasonNumbers ?? [])
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0)
  );
  if (exactSeasonNumbers.has(seasonNumber)) {
    return false;
  }

  if (prune.mode === "exact_episode_set") {
    return false;
  }

  const seasonBounds = new Map(
    (prune.seasonEpisodeCounts ?? []).map((season) => [
      Number(season.seasonNumber),
      Number(season.episodeCount),
    ])
  );
  const episodeCount = seasonBounds.get(seasonNumber);
  return typeof episodeCount === "number" && episodeNumber <= episodeCount;
}

function isUnconfirmedProviderPlaceholder(row, tmdbCatalogue) {
  if (
    row.source_provider !== "tvmaze" ||
    !tmdbCatalogue ||
    !/^(?:tba|tbd|to be announced)\b/i.test(String(row.name ?? "").trim())
  ) {
    return false;
  }
  // Missing rows only prove absence in a season that was actually hydrated.
  return (
    (tmdbCatalogue.exactSeasonNumbers ?? []).includes(Number(row.season_number)) &&
    !isProviderEventCurrentForFreshFetch(row, tmdbCatalogue)
  );
}

function rememberProviderCatalogue(db, item, prune, fetchedAt) {
  if (!prune || !(prune.validEpisodes?.length > 0)) {
    return;
  }
  db.prepare(`INSERT INTO provider_catalogues (provider_show_id, show_id, evidence_json, fetched_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(provider_show_id) DO UPDATE SET
    show_id = excluded.show_id, evidence_json = excluded.evidence_json,
    fetched_at = excluded.fetched_at`).run(
    prune.providerShowId, item.show_id, JSON.stringify(prune), fetchedAt
  );
}

// Yomiuri TV's Dec 26, 2026 preview confirms #1225 at 18:00 JST
// (https://www.ytv.co.jp/conan/trailer/index.html). The previous part aired
// in the same slot. TVMaze uses annual numbering and listed only part two.
// Don't extrapolate this time to any other episode or a rescheduled date.
function reviewedBroadcasts(item, rows, freshAfter) {
  if (item.media_type !== "tv" || item.tmdb_id !== 30983 || item.tvmaze_id !== 5429 ||
      item.imdb_id !== "tt0131179") return [];
  const matches = [];
  for (const [number, annual, date] of [[1224, 38, "2026-12-19"], [1225, 39, "2026-12-26"]]) {
    const canonical = rows.find(r => r.provider_show_id === "tmdb:tv:30983" &&
      r.source_provider === "tmdb" && r.season_number === 1 && r.episode_number === number &&
      r.air_date === date && r.inserted_at >= freshAfter && r.imdb_id === item.imdb_id);
    if (!canonical) continue;
    const airDate = date + "T09:00:00+00:00";
    const at = Date.parse(airDate);
    const aliases = rows.filter(r => r.provider_show_id === "tvmaze:5429" &&
      (r.air_date?.slice(0, 10) === date || (r.season_number === 2026 && r.episode_number === annual)));
    if (aliases.some(r => r.season_number !== 2026 || r.episode_number !== annual ||
        r.air_timestamp !== at || r.inserted_at < freshAfter)) continue;
    matches.push({ canonical, aliases, exact: { ...canonical, air_date: airDate, air_timestamp: at } });
  }
  return matches;
}

function buildFreshCanonicalCacheAliasKeys(db, item, catalogues, freshAfter) {
  const tmdbCatalogue = catalogues.get(`tmdb:tv:${item.tmdb_id}`)?.evidence;
  const tvmazeCatalogue = catalogues.get(`tvmaze:${item.tvmaze_id}`)?.evidence;
  if (item.media_type !== "tv" || !tmdbCatalogue || !tvmazeCatalogue) {
    return new Set();
  }
  // Cache rows retain TVMaze's provider ID and airtime, but ADR-0058 gives
  // verified aliases TMDB coordinates. Validate against fresh raw rows from
  // both catalogues before comparing those coordinates to the cache.
  const freshRows = db.prepare(
    "SELECT * FROM provider_events WHERE tmdb_id = ? AND inserted_at >= ?"
  ).all(item.tmdb_id, freshAfter).filter((row) => {
    const catalogue = catalogues.get(row.provider_show_id)?.evidence;
    return catalogue && isProviderEventCurrentForFreshFetch(row, catalogue) &&
      !isUnconfirmedProviderPlaceholder(row, tmdbCatalogue);
  });
  const aliases = recoverTrackedTmdbEpisodeCoordinates(
    freshRows.filter((row) => row.provider_show_id === tvmazeCatalogue.providerShowId),
    freshRows.filter((row) => isDirectTmdbEventForItem(row, item)),
    item
  );
  const keys = new Set(aliases.filter((row) =>
    Number.isFinite(row.canonical_season_number) &&
    Number.isFinite(row.canonical_episode_number)
  ).map((row) => `${row.provider_show_id}:${dateKeyFromValue(row.air_date)}:${
    episodeIdentityKey(row.canonical_season_number, row.canonical_episode_number)
  }`));
  for (const { canonical } of reviewedBroadcasts(item, freshRows, freshAfter)) {
    keys.add(`${tvmazeCatalogue.providerShowId}:${canonical.air_date}:1:${canonical.episode_number}`);
  }
  // A complete same-day season may use a single TVMaze premiere for
  // airtime. Protect the exact corresponding slots, never the whole date.
  if (catalogues.get(tmdbCatalogue.providerShowId)?.showId === item.show_id &&
      catalogues.get(tvmazeCatalogue.providerShowId)?.showId === item.show_id &&
      !findProviderConflicts(item, freshRows).length) {
    // Cache rows for a tracked TV title use its TVMaze key even when
    // the fallback day comes from a still-listed TMDB episode. Protect
    // just that date-only row if the streaming entry was removed.
    const d = DEXTER_FINALE;
    if (item.tmdb_id === d.tmdbId && item.tvmaze_id === d.tvmazeId && item.imdb_id === d.imdbId) {
      const episode = freshRows.find(r => r.provider_show_id === tmdbCatalogue.providerShowId &&
        r.season_number === 2 && r.episode_number === 10 && r.imdb_id === d.imdbId);
      if (episode && episode.air_date >= d.broadcastDay && /^\d{4}-\d{2}-\d{2}$/.test(episode.air_date)) {
        keys.add(`${tvmazeCatalogue.providerShowId}:${episode.air_date}:2:10@${episode.air_timestamp}`);
      }
    }
    const batch = seasonPremiere(freshRows, item, tmdbCatalogue, tmdbCatalogue.totalEpisodes);
    // A partial season has already been published at its verified time.
    // A premiere-only source can no longer prove the original whole group.
    // Preserve only members still positively dated by the fresh primary.
    const partial = parseJsonField(item.release_changes_json)?.partial;
    if (partial && tmdbCatalogue.exactSeasonNumbers?.includes(partial.season)) {
      const date = new Date(partial.at).toISOString().slice(0, 10);
      for (const n of partial.episodes) {
        const exact = freshRows.filter(r => r.season_number === partial.season && r.episode_number === n);
        const primary = exact.filter(r => r.provider_show_id === tmdbCatalogue.providerShowId);
        if (primary.length === 1 && primary[0].air_date === date &&
            !exact.some(r => r.provider_show_id === tvmazeCatalogue.providerShowId && r.air_timestamp !== partial.at)) {
          keys.add(`${tvmazeCatalogue.providerShowId}:${date}:${partial.season}:${n}@${partial.at}`);
        }
      }
    }
    if (batch && batch.candidates.length === batch.size + 1 &&
        batch.candidates.every(row => row.inserted_at === batch.first.inserted_at)) {
      for (let n = 2; n <= batch.size; n++) {
        keys.add(`${tvmazeCatalogue.providerShowId}:${dateKeyFromValue(batch.first.air_date)}:${batch.season}:${n}@${batch.first.air_timestamp}`);
      }
    }
  }
  return keys;
}

function buildFreshCatalogueCachePrunes(db, scheduleCacheRows, generatedAt = Date.now()) {
  const latestRun = db.prepare("SELECT started_at FROM runs ORDER BY started_at DESC LIMIT 1").get();
  // A failed fetch in this pass must not reuse yesterday's catalogue to delete rows.
  const freshAfter = Math.max(generatedAt - 36 * 60 * 60 * 1000, latestRun?.started_at ?? 0);
  const catalogues = new Map(db.prepare(
    "SELECT * FROM provider_catalogues WHERE fetched_at >= ?"
  ).all(freshAfter).map((row) => [row.provider_show_id, {
    showId: row.show_id, evidence: JSON.parse(row.evidence_json),
  }]));
  const items = new Map(getLibraryItems(db).map((item) => [item.show_id, item]));
  const aliasKeysByShow = new Map();
  const grouped = new Map();
  for (const cache of scheduleCacheRows) {
    let entries;
    try {
      entries = JSON.parse(cache.episodes);
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      const catalogue = catalogues.get(entry?.showId);
      const item = catalogue && items.get(catalogue.showId);
      if (
        !item || cache.mediaType !== item.media_type ||
        !Number.isFinite(entry?.episode?.seasonNumber) ||
        !Number.isFinite(entry?.episode?.episodeNumber)
      ) {
        continue;
      }
      const row = {
        source_provider: catalogue.evidence.sourceProvider,
        season_number: entry.episode.seasonNumber,
        episode_number: entry.episode.episodeNumber,
        name: entry.episode.name,
      };
      const tmdbCatalogue = catalogues.get(`tmdb:tv:${item.tmdb_id}`)?.evidence;
      // Without a fresh canonical catalogue, absence from TVMaze's coordinate
      // set cannot distinguish a removed episode from a valid TMDB alias.
      if (row.source_provider === "tvmaze" && item.tmdb_id && !tmdbCatalogue) {
        continue;
      }
      if (!aliasKeysByShow.has(item.show_id)) {
        aliasKeysByShow.set(item.show_id,
          buildFreshCanonicalCacheAliasKeys(db, item, catalogues, freshAfter));
      }
      const aliases = aliasKeysByShow.get(item.show_id);
      const coordinate = `${entry.showId}:${cache.date}:${episodeIdentityKey(row.season_number, row.episode_number)}`;
      const isVerifiedCanonicalAlias = aliases.has(coordinate) ||
        aliases.has(`${coordinate}@${Date.parse(entry.episode.airDate)}`);
      if (
        isVerifiedCanonicalAlias || (
          isProviderEventCurrentForFreshFetch(row, catalogue.evidence) &&
          !isUnconfirmedProviderPlaceholder(row, tmdbCatalogue)
        )
      ) {
        continue;
      }
      const key = `${item.show_id}:${entry.showId}`;
      const group = grouped.get(key) ?? { item, providerShowId: entry.showId,
        sourceProvider: catalogue.evidence.sourceProvider, episodes: [] };
      group.episodes.push({
        seasonNumber: entry.episode.seasonNumber,
        episodeNumber: entry.episode.episodeNumber,
        ...(typeof entry.episode.name === "string" ? { name: entry.episode.name } : {}),
        airDate: cache.date,
      });
      grouped.set(key, group);
    }
  }
  return Array.from(grouped.values()).map(({ item, ...prune }) => ({
    canonicalKey: `schedule-cache:catalogue:${prune.providerShowId}`,
    title: item.title, mediaType: item.media_type,
    providerIds: {
      ...(item.tmdb_id ? { tmdbId: item.tmdb_id } : {}),
      ...(item.tvmaze_id ? { tvmazeId: item.tvmaze_id } : {}),
    },
    matchConfidence: "direct_id", releaseState: "unknown",
    scheduleCachePruneOnly: true, scheduleCacheProviderPrunes: [prune],
    reconciledAt: generatedAt,
  }));
}

function pruneProviderEventsForFreshFetch(db, prune, nowMs = Date.now()) {
  if (!prune || !prune.sourceProvider || !prune.providerShowId || !prune.mediaType) {
    return [];
  }
  if (
    prune.mode === "exact_episode_set" &&
    (!Array.isArray(prune.validEpisodes) || prune.validEpisodes.length === 0)
  ) {
    return [];
  }
  if (
    prune.mode === "season_bounds" &&
    (!Array.isArray(prune.seasonEpisodeCounts) || prune.seasonEpisodeCounts.length === 0)
  ) {
    return [];
  }

  const windowStart = nowMs - staleProviderEventPrunePastMs;
  const windowEnd = nowMs + scheduleLookaheadMs;
  const exactSeasonNumbers = (prune.exactSeasonNumbers ?? [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
  const exactSeasonClause =
    exactSeasonNumbers.length > 0
      ? ` OR season_number IN (${exactSeasonNumbers.map(() => "?").join(", ")})`
      : "";
  const rows = db
    .prepare(
      `SELECT id, source_provider, provider_show_id, media_type, season_number, episode_number, name, air_date, air_timestamp
       FROM provider_events
       WHERE source_provider = ?
         AND provider_show_id = ?
         AND media_type = ?
         AND (
           (air_timestamp >= ? AND air_timestamp <= ?)
           ${exactSeasonClause}
         )`
    )
    .all(
      prune.sourceProvider,
      prune.providerShowId,
      prune.mediaType,
      windowStart,
      windowEnd,
      ...exactSeasonNumbers
    );

  const staleRows = rows.filter((row) => !isProviderEventCurrentForFreshFetch(row, prune));
  if (staleRows.length === 0) {
    return [];
  }

  const deleteStatement = db.prepare("DELETE FROM provider_events WHERE id = ?");
  for (const row of staleRows) {
    deleteStatement.run(row.id);
  }

  return staleRows.map((row) => ({
    sourceProvider: row.source_provider,
    providerShowId: row.provider_show_id,
    mediaType: row.media_type,
    seasonNumber: row.season_number,
    episodeNumber: row.episode_number,
    ...(row.name ? { name: row.name } : {}),
    ...(row.air_date ? { airDate: row.air_date } : {}),
  }));
}

function buildScheduleCacheProviderPruneFromRows(prune, staleRows) {
  if (!staleRows.length) {
    return null;
  }

  const episodesByKey = new Map();
  for (const row of staleRows) {
    const key = `${episodeIdentityKey(row.seasonNumber, row.episodeNumber)}:${row.airDate ?? ""}`;
    if (episodesByKey.has(key)) {
      continue;
    }
    episodesByKey.set(key, {
      seasonNumber: row.seasonNumber,
      episodeNumber: row.episodeNumber,
      ...(row.name ? { name: row.name } : {}),
      ...(row.airDate ? { airDate: row.airDate } : {}),
    });
  }

  return {
    sourceProvider: prune.sourceProvider,
    providerShowId: prune.providerShowId,
    episodes: Array.from(episodesByKey.values()).sort((a, b) => {
      const seasonDelta = a.seasonNumber - b.seasonNumber;
      return seasonDelta !== 0 ? seasonDelta : a.episodeNumber - b.episodeNumber;
    }),
  };
}

function seedFixtures(db) {
  initDb(db);
  clearFixtures(db);
  for (const item of fixtureLibrary) {
    upsertLibraryItem(db, {
      projectionId: `projection-${item.showId}`,
      userShowId: `user-show-${item.showId}`,
      ...item,
    }, fixtureNowMs);
  }
  for (const event of fixtureProviderEvents) {
    upsertProviderEvent(db, { ...event, id: `fixture-${event.providerShowId}-${event.episodeNumber}` }, fixtureNowMs);
  }
  return {
    libraryItems: fixtureLibrary.length,
    providerEvents: fixtureProviderEvents.length,
  };
}

function seedSyntheticProviderEvents(db) {
  initDb(db);
  const insertedAt = Date.now();
  for (const event of syntheticProviderEvents) {
    upsertProviderEvent(db, {
      ...event,
      id: `synthetic-${event.providerShowId}-${event.episodeNumber}`,
    }, insertedAt);
  }
  return {
    providerEvents: syntheticProviderEvents.length,
  };
}

function getLibraryItems(db) {
  return db.prepare("SELECT * FROM library_items ORDER BY title").all();
}

function getProviderEvents(db) {
  return db.prepare("SELECT * FROM provider_events ORDER BY air_timestamp").all();
}

function findEventsForItem(db, item) {
  const directClauses = [];
  const directParams = [];
  for (const [column, value] of [
    ["tmdb_id", item.tmdb_id],
    ["tvmaze_id", item.tvmaze_id],
    ["anilist_id", item.anilist_id],
    ["mal_id", item.mal_id],
    ["imdb_id", item.imdb_id],
  ]) {
    if (value !== null && value !== undefined && value !== "") {
      directClauses.push(`${column} = ?`);
      directParams.push(value);
    }
  }

  if (directClauses.length) {
    const rows = db
      .prepare(
        `SELECT * FROM provider_events WHERE media_type = ? AND (${directClauses.join(" OR ")}) ORDER BY air_timestamp`
      )
      .all(item.media_type, ...directParams);
    if (rows.length) {
      const hasDirect = rows.some(
        (row) =>
          (item.tmdb_id !== null && row.tmdb_id === item.tmdb_id) ||
          (item.tvmaze_id !== null && row.tvmaze_id === item.tvmaze_id) ||
          (item.anilist_id !== null && row.anilist_id === item.anilist_id) ||
          (item.mal_id !== null && row.mal_id === item.mal_id)
      );
      return {
        rows,
        confidence: hasDirect ? "direct_id" : "bridged_id",
      };
    }
  }

  const titleRows = db
    .prepare(
      "SELECT * FROM provider_events WHERE media_type = ? AND normalized_title = ? ORDER BY air_timestamp"
    )
    .all(item.media_type, item.normalized_title);
  if (titleRows.length) {
    return {
      rows: titleRows,
      confidence: "title_fallback",
    };
  }

  return { rows: [], confidence: "missing_provider" };
}

function episodeFromEvent(row) {
  const episodeName = row.canonical_name ?? row.name;
  return {
    seasonNumber: row.canonical_season_number ?? row.season_number,
    episodeNumber: row.canonical_episode_number ?? row.episode_number,
    ...(episodeName ? { name: episodeName } : {}),
    airDate: row.air_date,
    airTimestamp: row.air_timestamp,
  };
}

// A corrected episode may be older than latestReleased. Supply the
// coordinate, never infer which hold to lift from a count increase.
function releasedPostponements(item, rows, startedAt, now) {
  const held = parseJsonField(item.release_changes_json)?.postponed;
  if (!held?.length || !item.tmdb_id || !item.tvmaze_id) return [];
  const result = [];
  for (const p of held) {
    if (p.originalAt > now || p.date <= now) continue;
    const matches = rows.filter(r => r.season_number === p.season && r.episode_number === p.episode);
    const primary = matches.filter(r => r.provider_show_id === "tmdb:tv:" + item.tmdb_id);
    const network = matches.filter(r => r.provider_show_id === "tvmaze:" + item.tvmaze_id);
    if (primary.length !== 1 || network.length > 1 || matches.some(r => r.inserted_at < startedAt ||
        r.air_timestamp > now || Date.parse(r.air_date) !== r.air_timestamp)) continue;
    const [t] = primary, [v] = network;
    if (t.source_provider !== "tmdb" || !/^\d{4}-\d{2}-\d{2}$/.test(t.air_date)) continue;
    if (v && (v.source_provider !== "tvmaze" || v.air_timestamp < t.air_timestamp ||
        v.air_timestamp - t.air_timestamp >= 30 * 3600000)) continue;
    if (v && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(v.air_date)) {
      result.push(episodeFromEvent({ ...t, air_date: v.air_date, air_timestamp: v.air_timestamp }));
    } else if (t.air_timestamp + 86400000 <= now) {
      result.push(episodeFromEvent(t));
    }
  }
  return result;
}

function isGenericEpisodeName(name) {
  const normalized = normalizeTitle(name ?? "");
  return !normalized || /^episode\d+$/.test(normalized);
}

const elidedEpisodeNameMinPrefixLength = 12;

function isElidedEpisodeNameMatch(left, right) {
  if (isGenericEpisodeName(left) || isGenericEpisodeName(right)) {
    return false;
  }
  const leftNormalized = normalizeTitle(left ?? "");
  const rightNormalized = normalizeTitle(right ?? "");
  if (!leftNormalized || !rightNormalized || leftNormalized === rightNormalized) {
    return leftNormalized.length > 0 && leftNormalized === rightNormalized;
  }
  const [shorter, longer] =
    leftNormalized.length <= rightNormalized.length
      ? [leftNormalized, rightNormalized]
      : [rightNormalized, leftNormalized];
  if (
    shorter.length >= elidedEpisodeNameMinPrefixLength &&
    longer.startsWith(shorter)
  ) {
    return true;
  }
  for (const raw of [left, right]) {
    const text = String(raw ?? "");
    if (!/(\.\.\.|…)/.test(text)) {
      continue;
    }
    const other = raw === left ? rightNormalized : leftNormalized;
    const segments = text
      .split(/(?:\.\.\.|…)/)
      .map((segment) => normalizeTitle(segment))
      .filter((segment) => segment.length > 0);
    if (
      segments.length < 2 ||
      segments[0].length < elidedEpisodeNameMinPrefixLength
    ) {
      continue;
    }
    let cursor = 0;
    let matched = true;
    for (const segment of segments) {
      const index = other.indexOf(segment, cursor);
      if (index === -1) {
        matched = false;
        break;
      }
      cursor = index + segment.length;
    }
    if (matched) {
      return true;
    }
  }
  return false;
}

function isTrackedTmdbAliasEvidence(next, current) {
  const nextName = normalizeTitle(next.name ?? "");
  const currentName = normalizeTitle(current.name ?? "");
  const sameNamedEpisode =
    nextName.length > 0 &&
    nextName === currentName &&
    !isGenericEpisodeName(next.name) &&
    !isGenericEpisodeName(current.name);
  const sameEpisodeNumber =
    Number(next.episode_number) === Number(current.episode_number);
  return (
    sameNamedEpisode ||
    sameEpisodeNumber ||
    isElidedEpisodeNameMatch(next.name, current.name)
  );
}

function eventNumberDedupeKey(row) {
  return `${row.media_type}:${row.normalized_title}:number:${row.season_number}:${row.episode_number}`;
}

function eventNameDedupeKey(row) {
  const dateKey = dateKeyFromValue(row.air_date) ?? "";
  const episodeName = normalizeTitle(row.name ?? "");
  if (episodeName && !isGenericEpisodeName(row.name)) {
    return `${row.media_type}:${row.normalized_title}:${dateKey}:name:${episodeName}`;
  }
  return null;
}

function eventDateDedupeKey(row) {
  const dateKey = dateKeyFromValue(row.air_date);
  return dateKey ? `${row.media_type}:${row.normalized_title}:date:${dateKey}` : null;
}

function eventSourcePriority(row) {
  if (row.source_provider === "tvmaze") {
    return 3;
  }
  if (row.source_provider === "anilist") {
    return 2;
  }
  if (row.source_provider === "tmdb") {
    return 1;
  }
  return 0;
}

function isCrossProviderSameDayDuplicate(next, current) {
  if (next.source_provider === current.source_provider) {
    return false;
  }

  const nextDateKey = eventDateDedupeKey(next);
  if (!nextDateKey || nextDateKey !== eventDateDedupeKey(current)) {
    return false;
  }

  const episodeDelta = Math.abs(
    Number(next.episode_number) - Number(current.episode_number)
  );
  if (
    next.season_number === current.season_number &&
    episodeDelta > 0 &&
    episodeDelta < sameSourceEpisodeAliasMinDelta
  ) {
    return false;
  }

  return (
    isGenericEpisodeName(next.name) ||
    isGenericEpisodeName(current.name) ||
    String(next.air_date).includes("T") !== String(current.air_date).includes("T")
  );
}

function isSameSourceSameDayEpisodeAlias(next, current) {
  if (next.source_provider !== current.source_provider) {
    return false;
  }

  if (
    next.provider_show_id &&
    current.provider_show_id &&
    next.provider_show_id !== current.provider_show_id
  ) {
    return false;
  }

  const nextDateKey = eventDateDedupeKey(next);
  if (!nextDateKey || nextDateKey !== eventDateDedupeKey(current)) {
    return false;
  }

  if (next.season_number !== current.season_number) {
    return false;
  }

  const episodeDelta = Math.abs(next.episode_number - current.episode_number);
  if (episodeDelta < sameSourceEpisodeAliasMinDelta) {
    return false;
  }

  return isGenericEpisodeName(next.name) || isGenericEpisodeName(current.name);
}

function preferEventCandidate(next, current, matchKind = "name") {
  if (matchKind === "number" || matchKind === "alias") {
    const nameDelta =
      Number(!isGenericEpisodeName(next.name)) - Number(!isGenericEpisodeName(current.name));
    if (nameDelta !== 0) {
      return nameDelta > 0;
    }
  }

  const sourceDelta = eventSourcePriority(next) - eventSourcePriority(current);
  if (sourceDelta !== 0) {
    return sourceDelta > 0;
  }
  const precisionDelta =
    Number(String(next.air_date).includes("T")) - Number(String(current.air_date).includes("T"));
  if (precisionDelta !== 0) {
    return precisionDelta > 0;
  }
  return next.air_timestamp < current.air_timestamp;
}

function isDirectTmdbEventForItem(row, item) {
  if (
    item.media_type !== "tv" ||
    typeof item.tmdb_id !== "number" ||
    row.source_provider !== "tmdb"
  ) {
    return false;
  }

  return (
    row.tmdb_id === item.tmdb_id ||
    row.provider_show_id === `tmdb:${item.media_type}:${item.tmdb_id}` ||
    row.provider_show_id === `tmdb:${item.tmdb_id}`
  );
}

function shouldPreferTrackedTmdbFutureDate(next, current, item, nowMs, matchKind) {
  if (matchKind !== "number") {
    return false;
  }
  if (next.air_timestamp <= nowMs || current.air_timestamp <= nowMs) {
    return false;
  }
  const nextDate = dateKeyFromValue(next.air_date);
  const currentDate = dateKeyFromValue(current.air_date);
  if (!nextDate || !currentDate || nextDate === currentDate) {
    return false;
  }

  const nextIsDirectTmdb = isDirectTmdbEventForItem(next, item);
  const currentIsDirectTmdb = isDirectTmdbEventForItem(current, item);
  return nextIsDirectTmdb !== currentIsDirectTmdb && nextIsDirectTmdb;
}

function preferReleaseFactEventCandidate(next, current, nowMs, matchKind = "name", item = {}) {
  if (matchKind === "number") {
    const nextReleased = next.air_timestamp <= nowMs;
    const currentReleased = current.air_timestamp <= nowMs;
    if (nextReleased !== currentReleased) {
      return nextReleased;
    }
    if (shouldPreferTrackedTmdbFutureDate(next, current, item, nowMs, matchKind)) {
      return true;
    }
    if (shouldPreferTrackedTmdbFutureDate(current, next, item, nowMs, matchKind)) {
      return false;
    }
  }

  return preferEventCandidate(next, current, matchKind);
}

function preserveTrackedTmdbEpisodeCoordinates(selected, next, current, item = {}) {
  if (next.source_provider === current.source_provider) {
    return selected;
  }

  const nextDate = dateKeyFromValue(next.air_date);
  const currentDate = dateKeyFromValue(current.air_date);
  if (!nextDate || nextDate !== currentDate) {
    return selected;
  }

  if (!isTrackedTmdbAliasEvidence(next, current)) {
    return selected;
  }

  const directTmdb = isDirectTmdbEventForItem(next, item)
    ? next
    : isDirectTmdbEventForItem(current, item)
      ? current
      : null;
  const canonicalSeasonNumber =
    directTmdb?.season_number ??
    selected.canonical_season_number ??
    current.canonical_season_number ??
    next.canonical_season_number;
  const canonicalEpisodeNumber =
    directTmdb?.episode_number ??
    selected.canonical_episode_number ??
    current.canonical_episode_number ??
    next.canonical_episode_number;
  const canonicalName =
    directTmdb?.name ??
    selected.canonical_name ??
    current.canonical_name ??
    next.canonical_name;
  if (
    typeof canonicalSeasonNumber !== "number" ||
    typeof canonicalEpisodeNumber !== "number"
  ) {
    return selected;
  }

  return {
    ...selected,
    canonical_season_number: canonicalSeasonNumber,
    canonical_episode_number: canonicalEpisodeNumber,
    ...(canonicalName ? { canonical_name: canonicalName } : {}),
  };
}

function recoverTrackedTmdbEpisodeCoordinates(rows, sourceRows, item = {}) {
  return rows.map((selected) => {
    const selectedDate = dateKeyFromValue(selected.air_date);
    const directTmdb = sourceRows.find((candidate) => {
      if (!isDirectTmdbEventForItem(candidate, item)) {
        return false;
      }
      const candidateDate = dateKeyFromValue(candidate.air_date);
      if (!selectedDate || candidateDate !== selectedDate) {
        return false;
      }
      return isTrackedTmdbAliasEvidence(selected, candidate);
    });

    return directTmdb
      ? preserveTrackedTmdbEpisodeCoordinates(
          selected,
          directTmdb,
          selected,
          item
        )
      : selected;
  });
}

function dedupeProviderEventsForReleaseFact(rows, nowMs, item = {}) {
  const deduped = [];
  for (const row of rows) {
    const numberKey = eventNumberDedupeKey(row);
    const nameKey = eventNameDedupeKey(row);
    const existingIndex = deduped.findIndex((candidate) => {
      const sameNumber = eventNumberDedupeKey(candidate) === numberKey;
      const sameName = nameKey !== null && eventNameDedupeKey(candidate) === nameKey;
      return (
        sameNumber ||
        sameName ||
        isCrossProviderSameDayDuplicate(row, candidate) ||
        isSameSourceSameDayEpisodeAlias(row, candidate)
      );
    });
    if (existingIndex === -1) {
      deduped.push(row);
      continue;
    }

    const existing = deduped[existingIndex];
    const matchKind =
      eventNumberDedupeKey(existing) === numberKey
        ? "number"
        : isSameSourceSameDayEpisodeAlias(row, existing)
          ? "alias"
          : "date";
    const selected = preferReleaseFactEventCandidate(
      row,
      existing,
      nowMs,
      matchKind,
      item
    )
      ? row
      : existing;
    deduped[existingIndex] = preserveTrackedTmdbEpisodeCoordinates(
      selected,
      row,
      existing,
      item
    );
  }
  return recoverTrackedTmdbEpisodeCoordinates(
    deduped,
    rows,
    item
  ).sort((a, b) => a.air_timestamp - b.air_timestamp);
}

function dedupeProviderEventsForSchedule(rows) {
  const deduped = [];
  for (const row of rows) {
    const numberKey = eventNumberDedupeKey(row);
    const nameKey = eventNameDedupeKey(row);
    const existingIndex = deduped.findIndex((candidate) => {
      const sameNumber = eventNumberDedupeKey(candidate) === numberKey;
      const sameName = nameKey !== null && eventNameDedupeKey(candidate) === nameKey;
      return (
        sameNumber ||
        sameName ||
        isCrossProviderSameDayDuplicate(row, candidate) ||
        isSameSourceSameDayEpisodeAlias(row, candidate)
      );
    });
    if (existingIndex === -1) {
      deduped.push(row);
      continue;
    }

    const existing = deduped[existingIndex];
    const matchKind =
      eventNumberDedupeKey(existing) === numberKey
        ? "number"
        : isSameSourceSameDayEpisodeAlias(row, existing)
          ? "alias"
          : "date";
    if (preferEventCandidate(row, existing, matchKind)) {
      deduped[existingIndex] = row;
    }
  }
  return deduped.sort((a, b) => a.air_timestamp - b.air_timestamp);
}

function dedupeSingleShowEventsForSchedule(rows) {
  const deduped = [];
  for (const row of rows) {
    const dateKey = dateKeyFromValue(row.air_date);
    const nameKey = !isGenericEpisodeName(row.name)
      ? `${dateKey ?? ""}:name:${normalizeTitle(row.name ?? "")}`
      : null;
    const existingIndex = deduped.findIndex((candidate) => {
      const sameNumber =
        candidate.season_number === row.season_number &&
        candidate.episode_number === row.episode_number;
      const sameName =
        nameKey !== null &&
        dateKeyFromValue(candidate.air_date) === dateKey &&
        !isGenericEpisodeName(candidate.name) &&
        normalizeTitle(candidate.name ?? "") === normalizeTitle(row.name ?? "");
      return (
        sameNumber ||
        sameName ||
        isCrossProviderSameDayDuplicate(row, candidate) ||
        isSameSourceSameDayEpisodeAlias(row, candidate)
      );
    });

    if (existingIndex === -1) {
      deduped.push(row);
      continue;
    }

    const existing = deduped[existingIndex];
    const matchKind =
      existing.season_number === row.season_number &&
      existing.episode_number === row.episode_number
        ? "number"
        : isSameSourceSameDayEpisodeAlias(row, existing)
          ? "alias"
          : "date";
    if (preferEventCandidate(row, existing, matchKind)) {
      deduped[existingIndex] = row;
    }
  }

  return deduped.sort(compareSingleShowScheduleEvents);
}

function compareSingleShowScheduleEvents(a, b) {
  const dateDelta = String(dateKeyFromValue(a.air_date) ?? "").localeCompare(
    String(dateKeyFromValue(b.air_date) ?? "")
  );
  if (dateDelta !== 0) {
    return dateDelta;
  }

  const seasonDelta = Number(a.season_number) - Number(b.season_number);
  if (seasonDelta !== 0) {
    return seasonDelta;
  }

  const episodeDelta = Number(a.episode_number) - Number(b.episode_number);
  if (episodeDelta !== 0) {
    return episodeDelta;
  }

  const timestampDelta = Number(a.air_timestamp) - Number(b.air_timestamp);
  if (timestampDelta !== 0) {
    return timestampDelta;
  }

  return eventSourcePriority(b) - eventSourcePriority(a);
}

function findProviderReleaseDateConflicts(rows, nowMs) {
  const groups = new Map();
  for (const row of rows) {
    const key = eventNumberDedupeKey(row);
    if (!key) {
      continue;
    }
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  const conflicts = [];
  for (const group of groups.values()) {
    const providers = new Set(group.map((row) => row.source_provider));
    if (providers.size < 2) {
      continue;
    }
    const releasedRows = group.filter((row) => row.air_timestamp <= nowMs);
    const futureRows = group.filter((row) => row.air_timestamp > nowMs);
    if (!releasedRows.length || !futureRows.length) {
      continue;
    }
    const row = group[0];
    conflicts.push({
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      releasedRows: releasedRows.map((candidate) => ({
        sourceProvider: candidate.source_provider,
        airDate: candidate.air_date,
        name: candidate.name,
      })),
      futureRows: futureRows.map((candidate) => ({
        sourceProvider: candidate.source_provider,
        airDate: candidate.air_date,
        name: candidate.name,
      })),
    });
  }

  return conflicts;
}

function isReleasedProviderDateConflictRow(row, rows, nowMs) {
  if (!row || row.air_timestamp > nowMs) {
    return false;
  }
  const rowKey = eventNumberDedupeKey(row);
  return rows.some(
    (candidate) =>
      candidate !== row &&
      candidate.source_provider !== row.source_provider &&
      eventNumberDedupeKey(candidate) === rowKey &&
      candidate.air_timestamp > nowMs
  );
}

function createAuditIssue(db, issue) {
  const issueKey = issue.issueKey ?? stableIssueKey(issue);
  db.prepare(`
    INSERT INTO audit_issues (
      id, run_id, issue_key, canonical_key, show_id, title, media_type, issue_type, severity, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    issue.runId ?? null,
    issueKey,
    issue.canonicalKey ?? null,
    issue.showId ?? null,
    issue.title,
    issue.mediaType,
    issue.issueType,
    issue.severity,
    JSON.stringify(issue.details ?? {}),
    issue.createdAt ?? Date.now()
  );
}

function findProviderConflicts(item, rows) {
  const conflicts = [];
  for (const row of rows) {
    for (const [column, label] of [
      ["tmdb_id", "tmdbId"],
      ["tvmaze_id", "tvmazeId"],
      ["anilist_id", "anilistId"],
      ["mal_id", "malId"],
      ["imdb_id", "imdbId"],
    ]) {
      if (
        item[column] !== null &&
        item[column] !== undefined &&
        row[column] !== null &&
        row[column] !== undefined &&
        item[column] !== row[column]
      ) {
        conflicts.push({
          provider: label,
          libraryValue: item[column],
          eventValue: row[column],
          eventId: row.id,
          providerShowId: row.provider_show_id,
        });
      }
    }
  }
  return conflicts;
}

function hasCompleteStaticReleaseMetadata(item) {
  return (
    typeof item.total_episodes === "number" &&
    item.total_episodes > 0 &&
    typeof item.released_episodes === "number" &&
    item.released_episodes >= item.total_episodes
  );
}

function needsMissingProviderAudit(item) {
  if (!hasCompleteStaticReleaseMetadata(item)) {
    return true;
  }

  if (item.status === "completed" || item.status === "dropped" || item.status === "plan_to_watch") {
    return false;
  }

  if (
    item.status === "watching" &&
    typeof item.released_episodes === "number" &&
    item.watched_episodes_count >= item.released_episodes
  ) {
    return false;
  }

  return true;
}

function getWatchedAnchorBackedReleasedEpisodeFloor(item, releasedEvents, releasedEpisodeCeiling) {
  const watchedCount = Math.max(
    0,
    Math.floor(numberOrNull(item.watched_episodes_count) ?? 0)
  );
  if (watchedCount <= 0 || releasedEvents.length === 0) {
    return null;
  }

  const watchedAnchors = parseWatchedEpisodeAnchors(
    item.watched_episode_anchors_json
  );
  if (watchedAnchors.length < watchedCount) {
    return null;
  }

  const watchedKeys = new Set(
    watchedAnchors.map((anchor) => `${anchor.season}:${anchor.episode}`)
  );
  const lastWatchedAt = numberOrNull(item.last_watched_at);
  const lastWatchedDateKey =
    typeof lastWatchedAt === "number" ? dateKeyFromValue(lastWatchedAt) : null;
  const seenProviderKeys = new Set();
  let unwatchedReleasedRows = 0;

  for (const row of releasedEvents) {
    const seasonNumber = Math.floor(numberOrNull(row.season_number) ?? 0);
    const episodeNumber = Math.floor(numberOrNull(row.episode_number) ?? 0);
    if (seasonNumber < 1 || episodeNumber < 1) {
      continue;
    }

    if (lastWatchedDateKey) {
      const airDateKey = dateKeyFromValue(row.air_date ?? row.air_timestamp);
      if (!airDateKey || airDateKey < lastWatchedDateKey) {
        continue;
      }
    }

    const key = `${seasonNumber}:${episodeNumber}`;
    if (seenProviderKeys.has(key)) {
      continue;
    }
    seenProviderKeys.add(key);

    if (!watchedKeys.has(key)) {
      unwatchedReleasedRows += 1;
    }
  }

  return unwatchedReleasedRows > 0
    ? Math.min(
        watchedCount + unwatchedReleasedRows,
        Math.max(watchedCount, releasedEpisodeCeiling ?? Infinity)
      )
    : null;
}

// ADR-0078: when the tracked TMDB catalogue is dense from S1E1 through its
// latest released row, other-provider rows that aired on or before that day are
// alternate numbering of the same history, not extra releases. Only rows newer
// than TMDB's latest released day can add to the count.
function getDenseTmdbReleasedEpisodeCeiling(item, rows, releasedEvents, nowMs) {
  const tmdbId = positiveIntegerOrNull(item.tmdb_id);
  if (tmdbId === null) {
    return null;
  }

  const episodesBySeason = new Map();
  let latestTmdbDateKey = null;
  for (const row of rows) {
    if (row.source_provider !== "tmdb" || row.air_timestamp > nowMs) {
      continue;
    }
    if (positiveIntegerOrNull(row.tmdb_id) !== tmdbId) {
      continue;
    }
    const seasonNumber = positiveIntegerOrNull(row.season_number);
    const episodeNumber = positiveIntegerOrNull(row.episode_number);
    if (seasonNumber === null || episodeNumber === null) {
      continue;
    }
    const episodes = episodesBySeason.get(seasonNumber) ?? new Set();
    episodes.add(episodeNumber);
    episodesBySeason.set(seasonNumber, episodes);
    const dateKey = dateKeyFromValue(row.air_date ?? row.air_timestamp);
    if (dateKey && (!latestTmdbDateKey || dateKey > latestTmdbDateKey)) {
      latestTmdbDateKey = dateKey;
    }
  }

  if (episodesBySeason.size === 0 || !latestTmdbDateKey) {
    return null;
  }
  let tmdbReleasedCount = 0;
  for (let seasonNumber = 1; seasonNumber <= episodesBySeason.size; seasonNumber += 1) {
    const episodes = episodesBySeason.get(seasonNumber);
    if (!episodes || Math.max(...episodes) !== episodes.size) {
      return null;
    }
    tmdbReleasedCount += episodes.size;
  }

  const newerRows = releasedEvents.filter((row) => {
    const dateKey = dateKeyFromValue(row.air_date ?? row.air_timestamp);
    return Boolean(dateKey && dateKey > latestTmdbDateKey);
  }).length;
  return tmdbReleasedCount + newerRows;
}

// A returning show's TMDB fetch often covers only its latest season. TVMaze
// supplies the history, but an old special listed as regular must not become a new
// release. Only reconcile small discrepancies with a shared, named episode
// separating the old seasons from the current run.
function getHistoricalReleaseCeiling(db, item, rows, nowMs, tmdbReleasedEpisodes) {
  return historicalReleaseProof(db, item, rows, nowMs, tmdbReleasedEpisodes)?.ceiling ?? null;
}

export function historicalReleaseProof(db, item, rows, nowMs, tmdbReleasedEpisodes) {
  if (item.media_type !== "tv" || !item.tmdb_id || !item.tvmaze_id ||
      isTerminalLifecycleStatus(item.show_status)) return null;
  const released = rows.filter(row => row.air_timestamp <= nowMs);
  const maze = new Map();
  for (const row of released) {
    if (isDirectTmdbEventForItem(row, item)) continue;
    if (row.source_provider !== "tvmaze" || row.tvmaze_id !== item.tvmaze_id) return null;
    const key = episodeIdentityKey(row.season_number, row.episode_number);
    if (maze.has(key)) return null;
    maze.set(key, row);
  }
  const shared = released.findLast(row => {
    if (!isDirectTmdbEventForItem(row, item) || row.season_number < 2 ||
        isGenericEpisodeName(row.name)) return false;
    const other = maze.get(episodeIdentityKey(row.season_number, row.episode_number));
    return other && normalizeTitle(row.name) === normalizeTitle(other.name) &&
      Math.abs(row.air_timestamp - other.air_timestamp) <= 2 * 86400000;
  });
  if (!shared) return null;
  const catalogue = db.prepare(
    "SELECT evidence_json FROM provider_catalogues WHERE provider_show_id = ? AND show_id = ?"
  ).get(`tmdb:tv:${item.tmdb_id}`, item.show_id);
  if (!catalogue) return null;
  const seasons = parseJsonField(catalogue.evidence_json, null)?.seasonEpisodeCounts;
  if (!Array.isArray(seasons)) return null;
  const counts = new Map(seasons.map(season => [season.seasonNumber, season.episodeCount]));
  const previous = new Map();
  const current = new Set();
  for (const row of released) {
    const { season_number: season, episode_number: episode } = row;
    if (season >= shared.season_number) {
      current.add(episodeIdentityKey(season, episode));
    } else {
      // Never subtract a later release, even if it was numbered out of order.
      if (row.air_timestamp >= shared.air_timestamp) return null;
      if (row.source_provider === "tvmaze") {
        previous.set(season, (previous.get(season) ?? 0) + 1);
      } else if (episode > counts.get(season)) {
        return null;
      }
    }
  }
  let history = 0;
  let surplus = 0;
  for (let season = 1; season < shared.season_number; season++) {
    const expected = counts.get(season);
    const actual = previous.get(season);
    if (!expected || !actual || actual < expected) return null;
    for (let episode = 1; episode <= actual; episode++) {
      if (!maze.has(episodeIdentityKey(season, episode))) return null;
    }
    history += expected;
    surplus += actual - expected;
  }
  // Incomplete event rows must never lower the tracked provider's own count.
  const ceiling = history + current.size;
  if (tmdbReleasedEpisodes > ceiling) return null;
  const reviewedSplit = shared.season_number === 23 &&
    isReviewedSeries(item.tmdb_id, item.tvmaze_id, item.imdb_id) && matchesSplitSeasons(counts, previous);
  if (surplus > maxProjectionRepairEpisodeDelta && !reviewedSplit) return null;
  return surplus > 0 ? { ceiling, reviewedSplit } : null;
}

// A date-only summary can include tonight's episode at midnight. Accept a
// single regular episode only when both fresh counts bracket that exact step.
// Some providers use absolute numbering and others restart each season.
function singleTimedRelease(show, rows, sources, now) {
  const released = sources?.tvmaze?.releasedEpisodes;
  if (show.media_type !== "tv" || !show.tmdb_id || !show.tvmaze_id ||
      !Number.isSafeInteger(released) || released <= 0 ||
      sources.tmdb?.releasedEpisodes !== released + 1 ||
      !(sources.tmdb.totalEpisodes >= released + 1) ||
      show.total_episodes > sources.tmdb.totalEpisodes) return null;
  const day = new Date(now).toISOString().slice(0, 10);
  const today = rows.filter(r => r.season_number > 0 && r.episode_number > 0 &&
    r.air_date?.slice(0, 10) === day);
  if (today.length !== 2) return null; // No inference across a batch.
  const t = today.find(r => r.source_provider === "tmdb" && r.provider_show_id === "tmdb:tv:" + show.tmdb_id);
  const v = today.find(r => r.source_provider === "tvmaze" && r.provider_show_id === "tvmaze:" + show.tvmaze_id);
  if (!t || !v || t.inserted_at !== v.inserted_at || !(t.inserted_at >= now) ||
      t.air_date !== day || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(v.air_date) ||
      Date.parse(v.air_date) !== v.air_timestamp || v.air_timestamp <= now ||
      v.air_timestamp >= Date.parse(day) + 86400000) return null;
  const sameName = (a, b) => !isGenericEpisodeName(a.name) &&
    !/^(tba|tbd)$/i.test(a.name) && normalizeTitle(a.name) === normalizeTitle(b.name);
  const sameNumber = t.season_number === v.season_number && t.episode_number === v.episode_number;
  if (!sameName(t, v)) {
    if (!isGenericEpisodeName(v.name) && !isGenericEpisodeName(t.name)) return null;
    if (!sameNumber) {
      // A generic "Episode 62" is useful only with two consecutive, named
      // matches establishing the same offset on this pair of seasons.
      if (normalizeTitle(v.name) !== "episode" + t.episode_number || t.season_number !== 1 ||
          t.episode_number !== released + 1) return null;
      for (const offset of [1, 2]) {
        const preceding = row => rows.filter(r => r.provider_show_id === row.provider_show_id &&
          r.season_number === row.season_number && r.episode_number === row.episode_number - offset);
        const left = preceding(t), right = preceding(v);
        if (left.length !== 1 || right.length !== 1 || !sameName(left[0], right[0]) ||
            left[0].inserted_at !== t.inserted_at || right[0].inserted_at !== t.inserted_at ||
            left[0].air_date !== right[0].air_date.slice(0, 10) ||
            !(right[0].air_timestamp < Date.parse(day))) return null;
      }
    }
  }
  // Keep one canonical coordinate with the precise timestamp. Do not mutate
  // raw evidence used for the parallel comparison or next reconciliation.
  const episode = { ...t, air_date: v.air_date, air_timestamp: v.air_timestamp };
  return { released, episode, rows: rows.filter(r => r !== v).map(r => r === t ? episode : r) };
}

function buildReleaseFact(item, match, nowMs, reconciledAt) {
  const releaseRows = dedupeProviderEventsForReleaseFact(match.rows, nowMs, item);
  const releasedEvents = releaseRows.filter((row) => row.air_timestamp <= nowMs);
  const denseTmdbReleasedEpisodeCeiling = getDenseTmdbReleasedEpisodeCeiling(
    item,
    match.rows,
    releasedEvents,
    nowMs
  );
  const releasedEventCount = Math.min(
    releasedEvents.length,
    denseTmdbReleasedEpisodeCeiling ?? releasedEvents.length
  );
  const allFutureEvents = dedupeSingleShowEventsForSchedule(
    releaseRows.filter((row) => row.air_timestamp > nowMs)
  );
  const futureEvents = allFutureEvents.filter((row) => row.air_timestamp <= nowMs + scheduleLookaheadMs);
  const latestReleased = releasedEvents.at(-1);
  const nextScheduled = futureEvents[0];
  const watchedEpisodesCount = Math.max(
    0,
    Math.floor(numberOrNull(item.watched_episodes_count) ?? 0)
  );
  const importedRemainingEpisodes = numberOrNull(item.remaining_episodes);
  const importedWatchableEpisodes =
    typeof importedRemainingEpisodes === "number" && importedRemainingEpisodes > 0
      ? watchedEpisodesCount + Math.floor(importedRemainingEpisodes)
      : typeof importedRemainingEpisodes === "number" &&
          importedRemainingEpisodes === 0 &&
          positiveIntegerOrNull(item.released_episodes) !== null
        ? watchedEpisodesCount
        : null;
  const providerIds = compactProviderIds({
    tmdbId: item.tmdb_id,
    tvmazeId: item.tvmaze_id ?? match.rows.find((row) => row.tvmaze_id !== null)?.tvmaze_id,
    anilistId: item.anilist_id,
    malId: item.mal_id,
    imdbId: item.imdb_id ?? match.rows.find((row) => row.imdb_id)?.imdb_id,
  });
  const hasKnownFutureEvents = allFutureEvents.length > 0;
  const latestReleaseIsAlreadyWatched =
    latestReleased &&
    typeof item.last_watched_at === "number" &&
    latestReleased.air_timestamp <= item.last_watched_at;
  const hasTerminalLifecycle = isTerminalLifecycleStatus(item.show_status);
  const terminalKnownTotalEpisodes =
    hasTerminalLifecycle && positiveIntegerOrNull(item.total_episodes);
  const providerMetadataReleasedEpisodes = positiveIntegerOrNull(
    item.provider_released_episodes
  );
  const providerMetadataTotalEpisodes = positiveIntegerOrNull(
    item.provider_total_episodes
  );
  const importedEpisodeCeiling = Math.max(
    item.total_episodes ?? 0,
    item.released_episodes ?? 0,
    importedWatchableEpisodes ?? 0
  );
  const providerConfirmedCurrentTotalEpisodes =
    !hasKnownFutureEvents &&
    typeof providerMetadataReleasedEpisodes === "number" &&
    typeof providerMetadataTotalEpisodes === "number" &&
    providerMetadataTotalEpisodes > 0 &&
    providerMetadataReleasedEpisodes >= providerMetadataTotalEpisodes &&
    providerMetadataTotalEpisodes >= watchedEpisodesCount &&
    importedEpisodeCeiling > providerMetadataTotalEpisodes
      ? providerMetadataTotalEpisodes
      : null;
  const providerMetadataImportedTotalCap =
    !hasKnownFutureEvents &&
    typeof providerMetadataTotalEpisodes === "number" &&
    providerMetadataTotalEpisodes > 0 &&
    providerMetadataTotalEpisodes >= watchedEpisodesCount &&
    importedEpisodeCeiling > providerMetadataTotalEpisodes
      ? providerMetadataTotalEpisodes
      : null;
  const terminalWatchedCountReleaseCap =
    hasTerminalLifecycle &&
    !hasKnownFutureEvents &&
    latestReleaseIsAlreadyWatched &&
    // A season-local finale number can equal another viewer's watched count.
    // Even on a provider outage, don't discard a longer, dense TMDB history.
    !(denseTmdbReleasedEpisodeCeiling > watchedEpisodesCount &&
      releasedEventCount > watchedEpisodesCount) &&
    typeof latestReleased?.episode_number === "number" &&
    latestReleased.episode_number === watchedEpisodesCount &&
    watchedEpisodesCount > 0
      ? watchedEpisodesCount
      : null;
  const currentProviderMetadataReleasedEpisodes =
    !hasKnownFutureEvents && typeof providerMetadataReleasedEpisodes === "number"
      ? typeof providerMetadataTotalEpisodes === "number"
        ? Math.min(providerMetadataReleasedEpisodes, providerMetadataTotalEpisodes)
        : providerMetadataReleasedEpisodes
      : null;
  const hasAuthoritativeTerminalProviderMetadata =
    hasTerminalLifecycle && item.provider_metadata_authoritative === true;
  const terminalProviderMetadataReleasedEpisodes =
    hasTerminalLifecycle &&
    !hasKnownFutureEvents &&
    typeof currentProviderMetadataReleasedEpisodes === "number"
      ? hasAuthoritativeTerminalProviderMetadata
        ? currentProviderMetadataReleasedEpisodes
        : Math.max(watchedEpisodesCount, currentProviderMetadataReleasedEpisodes)
      : null;
  const metadataBackedImportedWatchableEpisodes =
    typeof importedWatchableEpisodes === "number" &&
    importedWatchableEpisodes > watchedEpisodesCount &&
    typeof terminalWatchedCountReleaseCap !== "number" &&
    typeof currentProviderMetadataReleasedEpisodes === "number" &&
    currentProviderMetadataReleasedEpisodes >= importedWatchableEpisodes
      ? importedWatchableEpisodes
      : null;
  const providerMetadataBacklogEpisodes =
    !hasTerminalLifecycle &&
    typeof currentProviderMetadataReleasedEpisodes === "number" &&
    currentProviderMetadataReleasedEpisodes > Math.max(watchedEpisodesCount, importedEpisodeCeiling)
      ? currentProviderMetadataReleasedEpisodes
      : null;
  // Watched anchors can recover a partial returning season (ADR-0040), but
  // alternate provider coordinates cannot add releases inside dense TMDB history.
  const watchedAnchorBackedReleasedEpisodes = getWatchedAnchorBackedReleasedEpisodeFloor(
    item,
    releasedEvents,
    denseTmdbReleasedEpisodeCeiling
  );
  const hasTerminalKnownTotal =
    typeof terminalKnownTotalEpisodes === "number" &&
    !hasKnownFutureEvents &&
    positiveIntegerOrNull(item.released_episodes) === null &&
    importedWatchableEpisodes === null;
  const hasSparseOldReleaseHistory =
    !hasKnownFutureEvents &&
    releasedEvents.length <= 1 &&
    latestReleaseIsAlreadyWatched;
  const terminalTotalRescueReleasedEpisodes =
    hasTerminalKnownTotal && releasedEvents.length <= 1
      ? terminalKnownTotalEpisodes
      : null;
  const importedTotalReleaseCandidate =
    hasTerminalLifecycle
      ? 0
      : typeof currentProviderMetadataReleasedEpisodes === "number"
      ? currentProviderMetadataReleasedEpisodes
      : item.total_episodes ?? 0;
  const rawReleasedEpisodes =
    hasAuthoritativeTerminalProviderMetadata &&
    typeof terminalProviderMetadataReleasedEpisodes === "number"
      ? terminalProviderMetadataReleasedEpisodes
      : typeof providerConfirmedCurrentTotalEpisodes === "number"
      ? providerConfirmedCurrentTotalEpisodes
      : typeof terminalWatchedCountReleaseCap === "number"
      ? terminalWatchedCountReleaseCap
      : typeof terminalProviderMetadataReleasedEpisodes === "number"
      ? terminalProviderMetadataReleasedEpisodes
      : typeof metadataBackedImportedWatchableEpisodes === "number"
      ? metadataBackedImportedWatchableEpisodes
      : typeof providerMetadataBacklogEpisodes === "number"
      ? providerMetadataBacklogEpisodes
      : typeof watchedAnchorBackedReleasedEpisodes === "number"
      ? watchedAnchorBackedReleasedEpisodes
      : hasTerminalKnownTotal
        ? Math.max(
            terminalTotalRescueReleasedEpisodes ?? 0,
            item.released_episodes ?? 0,
            watchedEpisodesCount,
            currentProviderMetadataReleasedEpisodes ?? 0,
            releasedEventCount,
            ...releasedEvents.map((row) => row.episode_number)
          )
        : hasKnownFutureEvents
          ? Math.max(watchedEpisodesCount, releasedEventCount)
          : hasSparseOldReleaseHistory
            ? Math.max(watchedEpisodesCount, releasedEventCount)
            : Math.max(
                item.released_episodes ?? 0,
                watchedEpisodesCount,
                importedTotalReleaseCandidate,
                releasedEventCount,
                ...releasedEvents.map((row) => row.episode_number)
              );
  const timestampCappedReleasedEpisodes =
    hasAuthoritativeTerminalProviderMetadata
      ? rawReleasedEpisodes
      : !hasTerminalKnownTotal &&
          typeof metadataBackedImportedWatchableEpisodes !== "number" &&
          typeof providerMetadataBacklogEpisodes !== "number" &&
          typeof watchedAnchorBackedReleasedEpisodes !== "number" &&
          latestReleaseIsAlreadyWatched &&
          (releasedEventCount <= watchedEpisodesCount ||
            rawReleasedEpisodes - watchedEpisodesCount <= 1)
        ? watchedEpisodesCount
        : rawReleasedEpisodes;
  const providerReleasedCeilingForImportedRemaining = Math.max(
    rawReleasedEpisodes,
    releasedEventCount,
    ...releasedEvents.map((row) => row.episode_number)
  );
  const importPreservedReleasedEpisodes =
    typeof terminalProviderMetadataReleasedEpisodes === "number"
      ? timestampCappedReleasedEpisodes
      : typeof importedWatchableEpisodes === "number" &&
    providerReleasedCeilingForImportedRemaining >= importedWatchableEpisodes
      ? Math.max(timestampCappedReleasedEpisodes, importedWatchableEpisodes)
      : timestampCappedReleasedEpisodes;
  const providerDateConflictReleasedRow =
    latestReleased && isReleasedProviderDateConflictRow(latestReleased, match.rows, nowMs);
  const metadataReleaseFloor =
    providerDateConflictReleasedRow &&
    typeof providerMetadataReleasedEpisodes === "number" &&
    providerMetadataReleasedEpisodes > importPreservedReleasedEpisodes &&
    providerMetadataReleasedEpisodes -
      Math.max(importPreservedReleasedEpisodes, importedWatchableEpisodes ?? watchedEpisodesCount) <=
      maxProjectionRepairEpisodeDelta
      ? providerMetadataReleasedEpisodes
      : null;
  const releasedEpisodes = Math.min(
    typeof metadataReleaseFloor === "number"
      ? metadataReleaseFloor
      : importPreservedReleasedEpisodes,
    Math.max(watchedEpisodesCount, item.historical_release_ceiling ?? Infinity)
  );
  const releaseState =
    latestReleased && item.watched_episodes_count < releasedEpisodes
      ? "available_now"
      : nextScheduled
        ? "upcoming"
        : match.rows.length
          ? "caught_up"
          : "unknown";
  const releasedEventEpisodeFloor =
    releaseState === "available_now"
      ? Math.max(0, ...releasedEvents.map((row) => row.episode_number))
      : 0;
  const rawTotalEpisodes = Math.max(
    item.total_episodes ?? 0,
    releasedEpisodes,
    releasedEventEpisodeFloor
  );
  const totalEpisodes =
    hasAuthoritativeTerminalProviderMetadata &&
    typeof providerMetadataTotalEpisodes === "number"
      ? Math.max(releasedEpisodes, providerMetadataTotalEpisodes)
      : typeof providerConfirmedCurrentTotalEpisodes === "number"
      ? Math.min(rawTotalEpisodes, providerConfirmedCurrentTotalEpisodes)
      : typeof providerMetadataImportedTotalCap === "number"
      ? Math.min(rawTotalEpisodes, providerMetadataImportedTotalCap)
      : typeof terminalWatchedCountReleaseCap === "number"
      ? Math.min(rawTotalEpisodes, terminalWatchedCountReleaseCap)
      : rawTotalEpisodes;

  return {
    canonicalKey: canonicalKeyForItem(item),
    showId: item.show_id,
    title: item.title,
    mediaType: item.media_type,
    providerIds,
    matchConfidence: match.confidence,
    releaseState,
    releasedEpisodes,
    totalEpisodes,
    latestReleased: latestReleased ? episodeFromEvent(latestReleased) : undefined,
    nextScheduled: nextScheduled ? episodeFromEvent(nextScheduled) : undefined,
    upcomingEpisodes: futureEvents.map((event) => episodeFromEvent(event)),
    sourceProvider: latestReleased?.source_provider ?? nextScheduled?.source_provider,
    reconciledAt,
  };
}

function shouldClearStaleEpisodeSignal(item, fact) {
  if (item.status !== "watching" && item.status !== "completed") {
    return false;
  }
  const signalAt = numberOrNull(item.newEpisodeSignalAt ?? item.new_episode_signal_at);
  if (typeof signalAt !== "number") {
    return false;
  }
  const lastWatchedAt = numberOrNull(item.lastWatchedAt ?? item.last_watched_at) ?? 0;
  if (signalAt <= lastWatchedAt) {
    return false;
  }
  if (typeof fact.releasedEpisodes !== "number") {
    return false;
  }
  const watchedCount = Math.max(
    0,
    Math.floor(numberOrNull(item.watchedEpisodesCount ?? item.watched_episodes_count) ?? 0)
  );
  return watchedCount >= fact.releasedEpisodes;
}

function shouldRefreshScheduleCacheFromFact(item, fact) {
  if (item.status !== "watching" && item.status !== "completed") {
    return false;
  }
  if (fact.releaseState !== "upcoming") {
    return false;
  }
  if (!fact.nextScheduled && (!fact.upcomingEpisodes || fact.upcomingEpisodes.length === 0)) {
    return false;
  }
  if (typeof fact.releasedEpisodes !== "number") {
    return false;
  }
  const watchedCount = Math.max(
    0,
    Math.floor(numberOrNull(item.watchedEpisodesCount ?? item.watched_episodes_count) ?? 0)
  );
  return watchedCount >= fact.releasedEpisodes;
}

function getImportedWatchableEpisodes(item) {
  const watchedCount = Math.max(
    0,
    Math.floor(numberOrNull(item.watchedEpisodesCount ?? item.watched_episodes_count) ?? 0)
  );
  const remainingEpisodes = numberOrNull(item.remainingEpisodes ?? item.remaining_episodes);
  if (typeof remainingEpisodes === "number") {
    return watchedCount + Math.max(0, Math.floor(remainingEpisodes));
  }

  const releasedEpisodes = numberOrNull(item.releasedEpisodes ?? item.released_episodes);
  if (typeof releasedEpisodes === "number") {
    return Math.max(0, Math.floor(releasedEpisodes));
  }

  const totalEpisodes = numberOrNull(item.totalEpisodes ?? item.total_episodes);
  if (typeof totalEpisodes === "number") {
    return Math.max(0, Math.floor(totalEpisodes));
  }

  return null;
}

function buildProjectionRepairFromFact(item, fact) {
  if (item.status !== "watching" && item.status !== "completed") {
    return null;
  }
  if (fact.releaseState !== "available_now") {
    return null;
  }
  const providerMetadataReleasedEpisodes = positiveIntegerOrNull(
    item.provider_released_episodes
  );
  const providerReleasedEpisodes = providerMetadataReleasedEpisodes;
  if (typeof providerReleasedEpisodes !== "number") {
    return null;
  }
  const importedWatchableEpisodes = getImportedWatchableEpisodes(item);
  if (
    typeof importedWatchableEpisodes !== "number" ||
    importedWatchableEpisodes <= 0
  ) {
    return null;
  }
  if (importedWatchableEpisodes >= providerReleasedEpisodes) {
    return null;
  }
  if (
    providerReleasedEpisodes - importedWatchableEpisodes >
    maxProjectionRepairEpisodeDelta
  ) {
    return null;
  }

  const importedTotalEpisodes = positiveIntegerOrNull(item.total_episodes);
  const repairTotalEpisodes = Math.max(
    fact.timedReleaseAt ? fact.totalEpisodes : 0,
    providerReleasedEpisodes,
    importedTotalEpisodes ?? 0
  );

  return {
    reason: "provider_released_count_exceeds_projection",
    ...(typeof importedWatchableEpisodes === "number"
      ? { importedWatchableEpisodes }
      : {}),
    providerReleasedEpisodes,
    providerTotalEpisodes: repairTotalEpisodes,
  };
}

function shouldRepairTrackingAggregatesFromAnchors(item) {
  const watchedEpisodesCount = Math.max(
    0,
    Math.floor(numberOrNull(item.watched_episodes_count) ?? 0)
  );
  const uniqueAnchors = new Set(
    parseWatchedEpisodeAnchors(item.watched_episode_anchors_json).map(
      (anchor) => `${anchor.season}:${anchor.episode}`
    )
  );
  return uniqueAnchors.size > watchedEpisodesCount;
}

function convexDeltaStorageKey(canonicalKey, showId) {
  const normalizedShowId = String(showId ?? "").trim();
  return normalizedShowId
    ? `${canonicalKey}::show:${normalizedShowId}`
    : canonicalKey;
}

function storeFactAndDelta(db, fact, item, createdAt, options = {}) {
  const viewers = options.viewers ?? [item];
  const clearStaleEpisodeSignal = viewers.some(v => shouldClearStaleEpisodeSignal(v, fact));
  const scheduleCacheMaintenance = viewers.some(v => shouldRefreshScheduleCacheFromFact(v, fact));
  // Legacy projection repair may substitute a viewer-specific count. A shared
  // fact instead refreshes the projections against its own verified count.
  const projectionRepair = options.viewers ? null : buildProjectionRepairFromFact(item, fact);
  const deltaStorageKey = convexDeltaStorageKey(fact.canonicalKey, item.show_id);
  const existingDelta = db
    .prepare(
      "SELECT checksum, applied_at, payload_json FROM convex_deltas WHERE canonical_key = ?"
    )
    .get(deltaStorageKey);
  const existingPendingPayload =
    existingDelta && existingDelta.applied_at === null
      ? parseJsonField(existingDelta.payload_json, {})
      : {};
  const feedProjectionRepair =
    viewers.some(v => v.projection_needs_repair === 1) ||
    (options.viewers && viewers.some(v => v.remaining_episodes != null &&
      Math.max(0, fact.releasedEpisodes - v.watched_episodes_count) !== v.remaining_episodes)) ||
    existingPendingPayload.feedProjectionRepair === true;
  const trackingAggregateRepair =
    viewers.some(shouldRepairTrackingAggregatesFromAnchors) ||
    existingPendingPayload.trackingAggregateRepair === true;
  const scheduleCacheProviderPrunes = options.scheduleCacheProviderPrunes ?? [];
  const hasScheduleCacheProviderPrunes = scheduleCacheProviderPrunes.length > 0;
  const releasedEpisodes =
    projectionRepair?.providerReleasedEpisodes ?? fact.releasedEpisodes;
  const totalEpisodes = projectionRepair?.providerTotalEpisodes ?? fact.totalEpisodes;
  const restored = fact.releasedPostponements?.filter(e =>
    ![fact.latestReleased, ...(fact.releasedBatch ?? []), fact.nextScheduled, ...(fact.upcomingEpisodes ?? [])]
      .some(other => other?.seasonNumber === e.seasonNumber && other.episodeNumber === e.episodeNumber));
  const releasedBatch = [...(fact.releasedBatch ?? []), ...(restored ?? [])];
  const payload = {
    canonicalKey: fact.canonicalKey,
    showId: item.show_id,
    expectedShowVersion: item.show_version ?? undefined,
    title: fact.title,
    mediaType: fact.mediaType,
    providerIds: fact.providerIds,
    matchConfidence: fact.matchConfidence,
    releaseState: fact.releaseState,
    releasedEpisodes,
    totalEpisodes,
    latestReleased: fact.latestReleased,
    nextScheduled: fact.nextScheduled,
    ...(fact.timedReleaseAt ? { timedReleaseAt: fact.timedReleaseAt } : {}),
    ...(fact.verifiedSplitHistory && { verifiedSplitHistory: true }),
    ...(fact.verifiedFinaleClock && { verifiedFinaleClock: true }),
    ...(fact.streamingBroadcastDay && { streamingBroadcastDay: fact.streamingBroadcastDay }),
    ...(fact.listingUpdate && { listingUpdate: fact.listingUpdate }),
    ...(fact.checklistRows && { checklistRows: fact.checklistRows }),
    ...(fact.checklistGap && { checklistGap: fact.checklistGap }),
    ...(fact.timedReleaseCount ? { timedReleaseCount: fact.timedReleaseCount } : {}),
    ...(releasedBatch.length ? { releasedBatch } : {}),
    upcomingEpisodes: fact.upcomingEpisodes,
    sourceProvider: fact.sourceProvider,
    reconciledAt: fact.reconciledAt,
    simulatedProjection: {
      showId: item.show_id,
      status:
        item.status === "completed" && fact.releaseState === "available_now"
          ? item.watched_episodes_count > 0
            ? "watching"
            : "plan_to_watch"
          : item.status,
      remainingEpisodes:
        typeof releasedEpisodes === "number"
          ? Math.max(releasedEpisodes - item.watched_episodes_count, 0)
          : null,
      hasHomeAttention: fact.releaseState === "available_now",
      hasUpcomingSchedule: Boolean(fact.nextScheduled),
    },
  };
  if (hasScheduleCacheProviderPrunes) {
    payload.scheduleCacheProviderPrunes = scheduleCacheProviderPrunes;
  }
  if (clearStaleEpisodeSignal) {
    payload.clearStaleEpisodeSignal = true;
  }
  if (scheduleCacheMaintenance) {
    payload.scheduleCacheMaintenance = true;
    payload.scheduleCacheMaintenanceVersion = scheduleCacheMaintenanceVersion;
  }
  if (projectionRepair) {
    payload.projectionRepair = projectionRepair;
  }
  if (feedProjectionRepair) {
    payload.feedProjectionRepair = true;
  }
  if (trackingAggregateRepair) {
    payload.trackingAggregateRepair = true;
  }
  protectChecklist(payload, options.nowMs);
  const stablePayload = {
    ...payload,
    reconciledAt: undefined,
    clearStaleEpisodeSignal: undefined,
    scheduleCacheProviderPrunes: undefined,
    scheduleCacheMaintenance: undefined,
    scheduleCacheMaintenanceVersion: undefined,
    projectionRepair: undefined,
    feedProjectionRepair: undefined,
    trackingAggregateRepair: undefined,
  };
  // Concurrency metadata must not cause a new delta on every detail refresh.
  delete stablePayload.expectedShowVersion;
  // Ordinary confirmed shows keep their existing checksum.
  if (!stablePayload.checklistGap?.entries.length) delete stablePayload.checklistGap;
  // Supplement a scheduled cache write without re-signalling old seasons.
  delete stablePayload.releasedBatch;
  delete stablePayload.reconciledAt;
  delete stablePayload.clearStaleEpisodeSignal;
  delete stablePayload.scheduleCacheProviderPrunes;
  delete stablePayload.scheduleCacheMaintenance;
  delete stablePayload.scheduleCacheMaintenanceVersion;
  delete stablePayload.projectionRepair;
  delete stablePayload.feedProjectionRepair;
  delete stablePayload.trackingAggregateRepair;
  // Migrate an unchanged legacy checksum in place. Re-exporting every show
  // solely because the hash format changed would re-signal old backlogs.
  const legacyChecksum = hashJson(stablePayload);
  const sharedPayload = { ...stablePayload };
  delete sharedPayload.simulatedProjection;
  const sharedChecksum = hashJson(sharedPayload);
  if (options.viewers) delete stablePayload.simulatedProjection;
  const checksum = options.viewers ? sharedChecksum : legacyChecksum;
  const deltaChecksum =
    clearStaleEpisodeSignal ||
    hasScheduleCacheProviderPrunes ||
    scheduleCacheMaintenance ||
    projectionRepair ||
    feedProjectionRepair ||
    trackingAggregateRepair
      ? hashJson({
          ...stablePayload,
          ...(clearStaleEpisodeSignal ? { clearStaleEpisodeSignal: true } : {}),
          ...(hasScheduleCacheProviderPrunes ? { scheduleCacheProviderPrunes } : {}),
          ...(scheduleCacheMaintenance
            ? {
                scheduleCacheMaintenance: true,
                scheduleCacheMaintenanceVersion,
              }
            : {}),
          ...(projectionRepair ? { projectionRepair } : {}),
          ...(feedProjectionRepair ? { feedProjectionRepair: true } : {}),
          ...(trackingAggregateRepair ? { trackingAggregateRepair: true } : {}),
        })
      : checksum;
  const previousFact = db
    .prepare("SELECT checksum FROM release_facts WHERE canonical_key = ?")
    .get(fact.canonicalKey);
  const changed = previousFact?.checksum !== sharedChecksum && previousFact?.checksum !== legacyChecksum;
  const maintenanceAlreadyApplied =
    scheduleCacheMaintenance &&
    existingDelta?.checksum === deltaChecksum &&
    existingDelta.applied_at !== null;

  db.prepare(`
    INSERT INTO release_facts (
      canonical_key, show_id, title, media_type, provider_ids_json, match_confidence,
      release_state, released_episodes, total_episodes, latest_released_json,
      next_scheduled_json, source_provider, reconciled_at, checksum
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(canonical_key) DO UPDATE SET
      show_id = excluded.show_id,
      title = excluded.title,
      media_type = excluded.media_type,
      provider_ids_json = excluded.provider_ids_json,
      match_confidence = excluded.match_confidence,
      release_state = excluded.release_state,
      released_episodes = excluded.released_episodes,
      total_episodes = excluded.total_episodes,
      latest_released_json = excluded.latest_released_json,
      next_scheduled_json = excluded.next_scheduled_json,
      source_provider = excluded.source_provider,
      reconciled_at = excluded.reconciled_at,
      checksum = excluded.checksum
  `).run(
    fact.canonicalKey,
    fact.showId,
    fact.title,
    fact.mediaType,
    JSON.stringify(fact.providerIds),
    fact.matchConfidence,
    fact.releaseState,
    fact.releasedEpisodes ?? null,
    fact.totalEpisodes ?? null,
    fact.latestReleased ? JSON.stringify(fact.latestReleased) : null,
    fact.nextScheduled ? JSON.stringify(fact.nextScheduled) : null,
    fact.sourceProvider ?? null,
    fact.reconciledAt,
    checksum
  );

  if (
    changed ||
    fact.releasedPostponements?.length ||
    clearStaleEpisodeSignal ||
    hasScheduleCacheProviderPrunes ||
    (scheduleCacheMaintenance && !maintenanceAlreadyApplied) ||
    projectionRepair ||
    feedProjectionRepair ||
    trackingAggregateRepair
  ) {
    db.prepare(`
      INSERT INTO convex_deltas (canonical_key, payload_json, checksum, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(canonical_key) DO UPDATE SET
        payload_json = excluded.payload_json,
        checksum = excluded.checksum,
        created_at = excluded.created_at,
        applied_at = NULL
    `).run(deltaStorageKey, JSON.stringify(payload), deltaChecksum, createdAt);
  } else if (
    !hasScheduleCacheProviderPrunes &&
    !scheduleCacheMaintenance &&
    !projectionRepair &&
    !feedProjectionRepair &&
    !trackingAggregateRepair &&
    (!existingDelta || existingDelta.applied_at !== null)
  ) {
    db.prepare("DELETE FROM convex_deltas WHERE canonical_key = ?").run(deltaStorageKey);
  }

  return { payload, changed };
}

async function readJsonResponseText(response) {
  const bytes = Buffer.from(await response.arrayBuffer());
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip) {
    return gunzipSync(bytes, { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString("utf8");
  }
  return bytes.toString("utf8");
}

function safeProviderUrlForLog(url) {
  try {
    const parsed = new URL(String(url));
    parsed.searchParams.delete("api_key");
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(url).replace(/api_key=[^&\s]+/gi, "api_key=redacted");
  }
}

async function fetchJson(url, options = {}) {
  const {
    timeoutMs = defaultProviderFetchTimeoutMs,
    fetchImpl = fetch,
    ...requestOptions
  } = options;
  const normalizedTimeoutMs = Math.max(0, Number(timeoutMs) || 0);
  const upstreamSignal = requestOptions.signal;
  let timeoutId = null;
  let timeoutFired = false;
  let abortController = null;
  let removeUpstreamAbortListener = null;

  if (normalizedTimeoutMs > 0) {
    abortController = new AbortController();
    const abortFromUpstream = () => {
      abortController.abort(upstreamSignal?.reason);
    };
    if (upstreamSignal?.aborted) {
      abortFromUpstream();
    } else if (upstreamSignal?.addEventListener) {
      upstreamSignal.addEventListener("abort", abortFromUpstream, { once: true });
      removeUpstreamAbortListener = () => {
        upstreamSignal.removeEventListener("abort", abortFromUpstream);
      };
    }
    timeoutId = setTimeout(() => {
      timeoutFired = true;
      abortController.abort(
        new Error(`Provider request timed out after ${normalizedTimeoutMs}ms`)
      );
    }, normalizedTimeoutMs);
    // Keep CLI validation alive until a hung provider actually times out.
    requestOptions.signal = abortController.signal;
  }

  let response;
  try {
    response = await fetchImpl(url, requestOptions);
  } catch (error) {
    if (timeoutFired) {
      throw new Error(
        `Provider request timed out after ${normalizedTimeoutMs}ms: ${safeProviderUrlForLog(url)}`
      );
    }
    throw error;
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    removeUpstreamAbortListener?.();
  }

  const bodyText = await readJsonResponseText(response);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${bodyText.slice(0, 300)}`);
  }
  try {
    return JSON.parse(bodyText);
  } catch (error) {
    throw new Error(`Invalid JSON response: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function getTmdbAuthCandidates(env = process.env) {
  const token = env.EXPO_PUBLIC_TMDB_READ_ACCESS_TOKEN?.trim();
  const key = env.EXPO_PUBLIC_TMDB_API_KEY?.trim();
  const candidates = [];
  if (token && !token.startsWith("your_")) {
    candidates.push({ headers: { Authorization: `Bearer ${token}` }, apiKey: null });
  }
  if (key && !key.startsWith("your_")) {
    candidates.push({ headers: {}, apiKey: key });
  }
  return candidates;
}

function isRetryableTmdbAuthError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith("401 ") || message.startsWith("403 ");
}

function getTmdbRawSummaryReleasedEpisodeCount(details) {
  const lastEpisode = details?.last_episode_to_air;
  const lastSeasonNumber = positiveIntegerOrNull(lastEpisode?.season_number);
  const lastEpisodeNumber = positiveIntegerOrNull(lastEpisode?.episode_number);
  if (typeof lastSeasonNumber !== "number" || typeof lastEpisodeNumber !== "number") {
    return null;
  }

  const previousSeasonEpisodes = Array.isArray(details?.seasons)
    ? details.seasons
        .filter((season) => {
          const seasonNumber = positiveIntegerOrNull(season?.season_number);
          const episodeCount = positiveIntegerOrNull(season?.episode_count);
          return (
            typeof seasonNumber === "number" &&
            typeof episodeCount === "number" &&
            seasonNumber > 0 &&
            seasonNumber < lastSeasonNumber
          );
        })
        .reduce((sum, season) => sum + Math.floor(season.episode_count), 0)
    : 0;

  return previousSeasonEpisodes + lastEpisodeNumber;
}

// Multi-season TMDB shows like One Piece and Naruto Shippuden number later
// seasons continuously (e.g., S23E1156..1180) instead of restarting at 1.
// Do not add prior-season totals onto an already-absolute episode number.
function getTmdbReleasedTvEpisodeCount(details) {
  const lastEpisode = details?.last_episode_to_air;
  const lastSeasonNumber = positiveIntegerOrNull(lastEpisode?.season_number);
  const lastEpisodeNumber = positiveIntegerOrNull(lastEpisode?.episode_number);
  if (typeof lastSeasonNumber !== "number" || typeof lastEpisodeNumber !== "number") {
    return null;
  }

  const regularSeasons = Array.isArray(details?.seasons)
    ? details.seasons.filter((season) => {
        const seasonNumber = positiveIntegerOrNull(season?.season_number);
        const episodeCount = positiveIntegerOrNull(season?.episode_count);
        return typeof seasonNumber === "number" && typeof episodeCount === "number";
      })
    : [];
  const previousSeasonEpisodes = regularSeasons
    .filter((season) => Math.floor(season.season_number) < lastSeasonNumber)
    .reduce((sum, season) => sum + Math.floor(season.episode_count), 0);
  const lastSeasonSummary = regularSeasons.find(
    (season) => Math.floor(season.season_number) === lastSeasonNumber
  );
  const lastSeasonEpisodeCount = positiveIntegerOrNull(lastSeasonSummary?.episode_count);

  if (previousSeasonEpisodes > 0) {
    if (
      typeof lastSeasonEpisodeCount === "number" &&
      lastEpisodeNumber > lastSeasonEpisodeCount
    ) {
      if (lastEpisodeNumber > previousSeasonEpisodes) {
        return Math.min(lastEpisodeNumber, previousSeasonEpisodes + lastSeasonEpisodeCount);
      }
      return previousSeasonEpisodes + lastSeasonEpisodeCount;
    }

    const declaredTotalEpisodes = positiveIntegerOrNull(details?.number_of_episodes);
    if (
      typeof lastSeasonEpisodeCount !== "number" &&
      typeof declaredTotalEpisodes === "number" &&
      lastEpisodeNumber > previousSeasonEpisodes &&
      previousSeasonEpisodes + lastEpisodeNumber > declaredTotalEpisodes
    ) {
      return Math.min(lastEpisodeNumber, declaredTotalEpisodes);
    }
  }

  return previousSeasonEpisodes + lastEpisodeNumber;
}

function getTmdbSeasonNumbersToHydrate(details, item = null, options = {}) {
  const lastSeasonNumber = positiveIntegerOrNull(details?.last_episode_to_air?.season_number);
  const nextSeasonNumber = positiveIntegerOrNull(details?.next_episode_to_air?.season_number);
  const held = parseJsonField(item?.release_changes_json)?.postponed ?? [];
  const heldSeasons = held.filter(p => p.date > Date.now() &&
    details?.seasons?.some(s => s.season_number === p.season)).map(p => p.season);
  const isTerminalShow =
    isTerminalLifecycleStatus(details?.status) ||
    isTerminalLifecycleStatus(item?.show_status);
  const rawSummaryReleasedEpisodes = getTmdbRawSummaryReleasedEpisodeCount(details);
  const declaredTotalEpisodes = positiveIntegerOrNull(details?.number_of_episodes);
  const terminalSummaryRisk =
    isTerminalShow &&
    typeof rawSummaryReleasedEpisodes === "number" &&
    typeof declaredTotalEpisodes === "number" &&
    rawSummaryReleasedEpisodes > declaredTotalEpisodes;
  const terminalBacklogRisk =
    isTerminalShow &&
    (item?.needsHistory === true || positiveIntegerOrNull(item?.remaining_episodes) !== null ||
      // A previous bad completion can leave total == watched and no backlog.
      (positiveIntegerOrNull(item?.total_episodes) !== null &&
        declaredTotalEpisodes > item.total_episodes) ||
      (item?.needsHistory === undefined && (positiveIntegerOrNull(item?.total_episodes) ?? 0) >
        Math.max(0, positiveIntegerOrNull(item?.watched_episodes_count) ?? 0)));
  const regularSeasonNumbers =
    (options.forceCompleteRegularSeasonHydration === true ||
      terminalBacklogRisk ||
      terminalSummaryRisk) &&
    Array.isArray(details?.seasons)
      ? details.seasons
          .map((season) => positiveIntegerOrNull(season?.season_number))
          .filter((seasonNumber) => typeof seasonNumber === "number" && seasonNumber > 0)
      : [];
  return Array.from(
    new Set(
      [lastSeasonNumber, nextSeasonNumber, ...heldSeasons, ...regularSeasonNumbers].filter(
        (seasonNumber) => typeof seasonNumber === "number" && seasonNumber > 0
      )
    )
  );
}

function hasCompleteTmdbRegularSeasonHydration(details, hydratedSeasons) {
  const expectedSeasonNumbers = new Set(
    (Array.isArray(details?.seasons) ? details.seasons : [])
      .map((season) => positiveIntegerOrNull(season?.season_number))
      .filter((seasonNumber) => typeof seasonNumber === "number" && seasonNumber > 0)
  );
  if (expectedSeasonNumbers.size === 0) {
    return false;
  }

  const hydratedSeasonNumbers = new Set(
    hydratedSeasons
      .map((season) => positiveIntegerOrNull(season?.season_number))
      .filter((seasonNumber) => typeof seasonNumber === "number" && seasonNumber > 0)
  );
  return [...expectedSeasonNumbers].every((seasonNumber) =>
    hydratedSeasonNumbers.has(seasonNumber)
  );
}

function getTmdbReleasedEpisodeCountFromHydratedSeasons(details, hydratedSeasons, nowMs) {
  const summaryReleasedEpisodes = getTmdbReleasedTvEpisodeCount(details);
  const seasonSummaries = Array.isArray(details?.seasons) ? details.seasons : [];
  const hasCompleteRegularSeasonHydration = hasCompleteTmdbRegularSeasonHydration(
    details,
    hydratedSeasons
  );
  if (hasCompleteRegularSeasonHydration) {
    const hydratedReleasedEpisodeKeys = new Set();
    for (const season of hydratedSeasons) {
      const seasonNumber = positiveIntegerOrNull(season?.season_number);
      if (typeof seasonNumber !== "number" || seasonNumber <= 0 || !Array.isArray(season?.episodes)) {
        continue;
      }
      for (const number of reviewedUndatedEpisodes(details.id, season, nowMs) ?? []) {
        hydratedReleasedEpisodeKeys.add(`${seasonNumber}:${number}`);
      }
      for (const episode of season.episodes) {
        const episodeNumber = positiveIntegerOrNull(episode?.episode_number);
        if (typeof episodeNumber !== "number" || !episode?.air_date) {
          continue;
        }
        const airTimestamp = parseAirTimestamp(episode.air_date);
        if (airTimestamp <= nowMs) {
          hydratedReleasedEpisodeKeys.add(`${seasonNumber}:${episodeNumber}`);
        }
      }
    }
    const hydratedReleasedEpisodes = hydratedReleasedEpisodeKeys.size;
    if (hydratedReleasedEpisodes > 0) {
      return hydratedReleasedEpisodes;
    }
  }

  let hydratedReleasedEpisodesMax = null;
  let maxHydratedReleasedSeasonNumber = 0;
  const hydratedRegularSeasonNumbers = new Set();

  for (const season of hydratedSeasons) {
    const seasonNumber = positiveIntegerOrNull(season?.season_number);
    if (typeof seasonNumber !== "number" || seasonNumber <= 0 || !Array.isArray(season?.episodes)) {
      continue;
    }
    hydratedRegularSeasonNumbers.add(seasonNumber);

    // Count unique episodes released (or undated prior to the latest release)
    // within this season so continuous/absolute numbering (e.g. S23E1156..1180)
    // and gapped numbering never get added on top of prior-season counts.
    const episodeReleaseStateByNumber = new Map();
    let highestReleasedEpisodeNumber = 0;
    const historical = reviewedUndatedEpisodes(details.id, season, nowMs);
    for (const episode of season.episodes) {
      const episodeNumber = positiveIntegerOrNull(episode?.episode_number);
      if (typeof episodeNumber !== "number") {
        continue;
      }
      const airTimestamp = episode?.air_date ? parseAirTimestamp(episode.air_date) : null;
      const state =
        typeof airTimestamp === "number" && Number.isFinite(airTimestamp)
          ? airTimestamp <= nowMs
            ? "released"
            : "future"
          : historical?.has(episodeNumber) ? "released" : "undated";
      const previousState = episodeReleaseStateByNumber.get(episodeNumber);
      if (
        !previousState ||
        state === "released" ||
        (state === "undated" && previousState === "future")
      ) {
        episodeReleaseStateByNumber.set(episodeNumber, state);
      }
      if (state === "released") {
        highestReleasedEpisodeNumber = Math.max(highestReleasedEpisodeNumber, episodeNumber);
      }
    }

    if (highestReleasedEpisodeNumber <= 0) {
      continue;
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

    const previousSeasonEpisodes = seasonSummaries
      .filter((summary) => {
        const summarySeasonNumber = positiveIntegerOrNull(summary?.season_number);
        const episodeCount = positiveIntegerOrNull(summary?.episode_count);
        return (
          typeof summarySeasonNumber === "number" &&
          typeof episodeCount === "number" &&
          summarySeasonNumber > 0 &&
          summarySeasonNumber < seasonNumber
        );
      })
      .reduce((sum, summary) => sum + Math.floor(summary.episode_count), 0);
    const hydratedReleasedEpisodes = previousSeasonEpisodes + releasedInSeason;
    maxHydratedReleasedSeasonNumber = Math.max(maxHydratedReleasedSeasonNumber, seasonNumber);
    hydratedReleasedEpisodesMax =
      typeof hydratedReleasedEpisodesMax === "number"
        ? Math.max(hydratedReleasedEpisodesMax, hydratedReleasedEpisodes)
        : hydratedReleasedEpisodes;
  }

  const lastSeasonNumber = positiveIntegerOrNull(details?.last_episode_to_air?.season_number);
  const hydratedCoversLastSeason =
    typeof hydratedReleasedEpisodesMax === "number" &&
    (typeof lastSeasonNumber !== "number" ||
      hydratedRegularSeasonNumbers.has(lastSeasonNumber) ||
      maxHydratedReleasedSeasonNumber >= lastSeasonNumber);

  if (hydratedCoversLastSeason) {
    return hydratedReleasedEpisodesMax;
  }

  if (typeof hydratedReleasedEpisodesMax === "number") {
    return typeof summaryReleasedEpisodes === "number"
      ? Math.max(summaryReleasedEpisodes, hydratedReleasedEpisodesMax)
      : hydratedReleasedEpisodesMax;
  }

  return summaryReleasedEpisodes;
}

function getAniListReleasedEpisodeCount(media) {
  const totalEpisodes = positiveIntegerOrNull(media?.episodes);
  const nextEpisodeNumber = positiveIntegerOrNull(media?.nextAiringEpisode?.episode);
  if (typeof nextEpisodeNumber === "number" && nextEpisodeNumber > 1) {
    return nextEpisodeNumber - 1;
  }

  const status = String(media?.status ?? "").toLowerCase();
  if (
    (status === "finished" || status === "canceled" || status === "cancelled") &&
    typeof totalEpisodes === "number"
  ) {
    return totalEpisodes;
  }

  return null;
}

async function fetchTmdbDetailsWithAuth(item, auth, nowMs, options = {}) {
  const base = process.env.EXPO_PUBLIC_TMDB_BASE_URL?.replace(/\/+$/, "") ?? "https://api.themoviedb.org/3";
  const url = new URL(`${base}/${item.media_type}/${item.tmdb_id}`);
  url.searchParams.set("append_to_response", "external_ids");
  if (auth.apiKey) {
    url.searchParams.set("api_key", auth.apiKey);
  }
  const fetchJsonImpl = options.fetchJson ?? fetchJson;
  let details = await fetchJsonImpl(url, { headers: auth.headers });
  const finaleSeries = item.media_type === "tv" && item.tmdb_id === DEXTER_FINALE.tmdbId &&
    item.tvmaze_id === DEXTER_FINALE.tvmazeId && item.imdb_id === DEXTER_FINALE.imdbId && item.total_episodes === 20;
  if (finaleSeries && (!details?.seasons?.length || details.id !== item.tmdb_id)) {
    throw new Error("Incomplete TMDB series response");
  }
  const externalIds = details.external_ids ?? {};
  const imdbId = externalIds.imdb_id ?? details.imdb_id ?? item.imdb_id;
  const events = [];
  const sources = [];
  const hydratedSeasons = [];

  if (item.media_type === "tv") {
    const requested = new Set(getTmdbSeasonNumbersToHydrate(details, item, options));
    if (options.notice) for (const season of details.seasons ?? []) {
      if (season.season_number >= options.notice.anchor.season && season.episode_count > 0) requested.add(season.season_number);
    }
    for (const seasonNumber of requested) {
      const seasonUrl = new URL(`${base}/tv/${item.tmdb_id}/season/${seasonNumber}`);
      if (auth.apiKey) {
        seasonUrl.searchParams.set("api_key", auth.apiKey);
      }
      const rawSeason = await fetchJsonImpl(seasonUrl, { headers: auth.headers });
      if (finaleSeries && seasonNumber === 2) {
        const list = rawSeason?.episodes;
        const expectsFinale = details.seasons.some(s => s.season_number === 2 && s.episode_count >= 10) ||
          [details.last_episode_to_air, details.next_episode_to_air].some(e =>
            e?.season_number === 2 && e.episode_number === 10);
        if (!Array.isArray(list) || list.length < 9 || (expectsFinale &&
            !Array.from({ length: 10 }, (_, i) => i + 1).every(n => list.some(e =>
              e.season_number === 2 && e.episode_number === n && Number.isFinite(Date.parse(e.air_date)))))) {
          throw new Error("Incomplete TMDB season response");
        }
      }
      const reviewed = details.id === item.tmdb_id && (!item.imdb_id || item.imdb_id === imdbId)
        ? reviewedSeasonSize(details, rawSeason) : null;
      if (reviewed) details = reviewed.show;
      const seasonDetails = reviewed?.season ?? rawSeason;
      hydratedSeasons.push(seasonDetails);
      if (Array.isArray(seasonDetails.episodes)) {
        sources.push(...seasonDetails.episodes);
      }
    }
  }

  sources.unshift(details.last_episode_to_air, details.next_episode_to_air);
  const releasedEpisodes =
    item.media_type === "tv"
      ? getTmdbReleasedEpisodeCountFromHydratedSeasons(details, hydratedSeasons, nowMs)
      : 1;
  const totalEpisodes =
    item.media_type === "tv"
      ? Math.max(
          positiveIntegerOrNull(details.number_of_episodes) ?? 0,
          releasedEpisodes ?? 0
        ) || null
      : positiveIntegerOrNull(details.runtime) ? 1 : null;
  const finaleSeason = item.tmdb_id === DEXTER_FINALE.tmdbId && details.id === item.tmdb_id &&
    externalIds.imdb_id === DEXTER_FINALE.imdbId && details.number_of_seasons === 2 &&
    details.number_of_episodes === 20 && hydratedSeasons.find(s => s.season_number === 2);
  const broadcastDay = finaleSeason?.episodes?.[9]?.air_date;
  const metadata = {
    sourceProvider: "tmdb",
    ...(broadcastDay && matchesDexterFinaleSummary(details, broadcastDay) &&
      matchesDexterFinaleSeason(details.id, finaleSeason, broadcastDay) && {
        finaleDay: broadcastDay,
        dexterFinale: [DEXTER_FINALE.broadcastDay, DEXTER_FINALE.streamingDay].includes(broadcastDay),
      }),
    ...(item.media_type === "tv" && details.id === item.tmdb_id &&
      details.status === "Returning Series" && item.imdb_id && externalIds.imdb_id === item.imdb_id &&
      { verifiedReturning: true }),
    totalEpisodes,
    releasedEpisodes,
    completeRegularSeasonHydration:
      item.media_type === "tv" &&
      hasCompleteTmdbRegularSeasonHydration(details, hydratedSeasons),
  };

  for (const source of sources) {
    if (!source?.air_date || !source.season_number || !source.episode_number) {
      continue;
    }
    events.push({
      sourceProvider: "tmdb",
      providerShowId: `tmdb:${item.media_type}:${item.tmdb_id}`,
      title: details.name ?? details.title ?? item.title,
      mediaType: item.media_type,
      region: "global",
      seasonNumber: source.season_number,
      episodeNumber: source.episode_number,
      name: source.name,
      airDate: source.air_date,
      providers: {
        tmdbId: item.tmdb_id,
        imdbId,
      },
    });
  }
  const providerEventPrune =
    item.media_type === "tv"
      ? {
          sourceProvider: "tmdb",
          providerShowId: `tmdb:${item.media_type}:${item.tmdb_id}`,
          mediaType: item.media_type,
          mode: "season_bounds",
          totalEpisodes,
          validEpisodes: events.map((event) => ({
            seasonNumber: event.seasonNumber,
            episodeNumber: event.episodeNumber,
          })),
          exactSeasonNumbers: hydratedSeasons
            .map((season) => positiveIntegerOrNull(season?.season_number))
            .filter((seasonNumber) => typeof seasonNumber === "number"),
          seasonEpisodeCounts: buildTmdbRegularSeasonEpisodeCounts(details),
        }
      : null;
  return { events, metadata, providerEventPrune,
    ...(options.notice && {
      coverage: tmdbCoverage(item, details, hydratedSeasons),
      boundary: checklistBoundary(item, details, hydratedSeasons, nowMs),
      canonical: readCanonical(options.notice, details, hydratedSeasons),
    }) };
}

async function fetchTmdbDetails(item, nowMs = Date.now(), options = {}) {
  if (!item.tmdb_id || item.media_type === "anime") {
    return { events: [], metadata: null };
  }
  const authCandidates = options.authCandidates ?? getTmdbAuthCandidates();
  if (authCandidates.length === 0) {
    return { events: [], metadata: null };
  }

  let lastError = null;
  for (const auth of authCandidates) {
    try {
      return await fetchTmdbDetailsWithAuth(item, auth, nowMs, options);
    } catch (error) {
      lastError = error;
      if (!isRetryableTmdbAuthError(error)) {
        throw error;
      }
    }
  }
  throw lastError;
}

async function resolveTvMazeShowForItem(item) {
  if (item.tvmaze_id) {
    return { id: item.tvmaze_id, name: item.title, externals: { imdb: item.imdb_id } };
  }
  if (item.media_type !== "tv" || !item.title) {
    return null;
  }

  const base = process.env.EXPO_PUBLIC_TVMAZE_BASE_URL?.replace(/\/+$/, "") ?? "https://api.tvmaze.com";
  const url = new URL(`${base}/search/shows`);
  url.searchParams.set("q", item.title);
  const results = await fetchJson(url);
  if (!Array.isArray(results)) {
    return null;
  }

  const normalizedTitle = normalizeTitle(item.title);
  const firstAiredYear = yearFromDateValue(item.first_aired);
  const exactTitleMatches = results
    .map((result) => result?.show)
    .filter((show) => show && normalizeTitle(show.name ?? "") === normalizedTitle);

  if (item.imdb_id) {
    const imdbMatch = exactTitleMatches.find((show) => show.externals?.imdb === item.imdb_id);
    if (imdbMatch) {
      return imdbMatch;
    }
  }

  if (typeof firstAiredYear === "number") {
    const yearMatch = exactTitleMatches.find((show) => {
      const premieredYear = yearFromDateValue(show.premiered);
      return typeof premieredYear === "number" && Math.abs(premieredYear - firstAiredYear) <= 1;
    });
    if (yearMatch) {
      return yearMatch;
    }
  }

  return exactTitleMatches[0] ?? null;
}

async function fetchTvMazeEpisodes(item, nowMs = Date.now(), notice, boundary) {
  const show = await resolveTvMazeShowForItem(item);
  if (!show?.id) {
    return { events: [], metadata: null };
  }
  const base = process.env.EXPO_PUBLIC_TVMAZE_BASE_URL?.replace(/\/+$/, "") ?? "https://api.tvmaze.com";
  let episodes = await fetchJson(`${base}/shows/${show.id}/episodes`);
  // A successful HTTP status is not proof of a withdrawal. A complete
  // history of the preceding 19 episodes can report a removed finale.
  // A truncated catalogue cannot.
  if (show.id === DEXTER_FINALE.tvmazeId && item.tmdb_id === DEXTER_FINALE.tmdbId &&
      item.imdb_id === DEXTER_FINALE.imdbId && item.total_episodes === 20) {
    const raw = Array.isArray(episodes) ? episodes : [];
    const valid = raw.filter(e =>
      Number.isSafeInteger(e?.id) && e.id > 0 &&
      Number.isSafeInteger(e.season) && e.season > 0 && Number.isSafeInteger(e.number) && e.number > 0 &&
      /^\d{4}-\d{2}-\d{2}$/.test(e.airdate) && Number.isFinite(Date.parse(e.airdate)) &&
      Number.isFinite(Date.parse(e.airstamp ?? e.airdate)) && (!e.type || e.type === "regular"));
    // Only an actual dated regular episode can supersede the old
    // catalogue. An empty next-season placeholder is not a return.
    if (!valid.some(e => e.season > 2 || (e.season === 2 && e.number > 10))) {
      const regular = new Set(valid.map(e => e.season + ":" + e.number));
      for (let i = 1; i <= 19; i++) {
        if (!regular.has((i <= 10 ? 1 : 2) + ":" + ((i - 1) % 10 + 1))) {
          throw new Error("Incomplete TVMaze episode response");
        }
      }
      const listed = raw.filter(e => e?.id === DEXTER_FINALE.tvmazeEpisodeId ||
        (e?.season === 2 && e.number === 10));
      // Before publication, an otherwise complete catalogue can explicitly
      // undate E10. A broken row must never retract a published stream.
      const undated = item.awaitingFinale && listed.length === 1 &&
        listed[0].id === DEXTER_FINALE.tvmazeEpisodeId && listed[0].season === 2 &&
        listed[0].number === 10 && !listed[0].airdate;
      if (regular.size !== valid.length || (!regular.has("2:10") && !undated && (listed.length || valid.length !== 19))) {
        throw new Error("Incomplete TVMaze finale");
      }
    }
    // Use the same set for verification, stored events and pruning. An
    // appended undated S3E1 must not invalidate twenty real episodes.
    episodes = valid;
  }
  const finale = show.id === DEXTER_FINALE.tvmazeId && item.tmdb_id === DEXTER_FINALE.tmdbId &&
    item.imdb_id === DEXTER_FINALE.imdbId
    ? episodes.filter(e => e.season === 2 && e.number === 10) : [];
  const slot = finale[0];
  // Match the actual 19 prior episodes. A duplicated row or a special
  // must not hide a gap in the stream's history.
  const completeStream = slot && episodes.length === 20 && episodes.every(e =>
    (e.season === 1 || e.season === 2) && Number.isInteger(e.number) && e.number >= 1 && e.number <= 10 &&
    (!e.type || e.type === "regular") && (e === slot ||
      (e.airdate && Date.parse(e.airstamp ?? e.airdate) <= Math.min(nowMs, DEXTER_FINALE.at - 1)))) &&
    new Set(episodes.map(e => e.season + ":" + e.number)).size === 20;
  const events = episodes
    .filter((episode) => episode.airdate && episode.season && episode.number &&
      (!notice || !episode.type || episode.type === "regular"))
    .map((episode) => ({
      sourceProvider: "tvmaze",
      providerShowId: `tvmaze:${show.id}`,
      title: item.title,
      mediaType: item.media_type,
      region: "global",
      seasonNumber: episode.season,
      episodeNumber: episode.number,
      name: episode.name,
      broadcastDate: episode.airdate,
      airDate: notice && episode.type === "regular" && !episode.airtime && notice.episodeIds.includes(episode.id)
        ? episode.airdate : episode.airstamp ?? episode.airdate,
      providers: {
        tmdbId: item.tmdb_id,
        tvmazeId: show.id,
        imdbId: item.imdb_id ?? show.externals?.imdb,
      },
    }));
  const releasedEpisodes = events.filter(
    (event) => parseAirTimestamp(event.airDate) <= nowMs
  ).length;
  // The network's local broadcast date can be the day before the UTC
  // timestamp. Keep that evidence with this fetch, never infer it in SQLite.
  const lastAired = events.reduce((last, e) => {
    const time = Date.parse(e.airDate);
    return time <= nowMs ? Math.max(last, time) : last;
  }, 0);
  const rollovers = events.filter(e => {
    const at = Date.parse(e.airDate);
    const offset = at - Date.parse(e.broadcastDate);
    return at >= lastAired && at <= nowMs + scheduleLookaheadMs &&
      offset >= 86400000 && offset < 30 * 3600000 &&
      /^\d{4}-\d{2}-\d{2}$/.test(e.broadcastDate) && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(e.airDate);
  }).map(e => [e.seasonNumber, e.episodeNumber, e.broadcastDate, e.airDate]);
  return {
    events,
    ...(notice && { listing: readEarlyListing(notice, episodes) }),
    ...(notice && { listingRows: episodes }),
    ...(notice && boundary && { checklistGap: scheduleOnlyEntries(boundary, episodes, nowMs) }),
    metadata: {
      sourceProvider: "tvmaze",
      ...(completeStream && finale.length === 1 && slot.id === DEXTER_FINALE.tvmazeEpisodeId &&
        isFinaleTitle(slot.name) && {
          finaleDay: slot.airdate,
          finaleTime: slot.airtime ? Date.parse(slot.airstamp) : undefined,
          dexterFinale: slot.airdate === DEXTER_FINALE.streamingDay &&
            (!slot.airtime || Date.parse(slot.airstamp) === DEXTER_FINALE.at),
        }),
      ...(rollovers.length && { rollovers }),
      releasedEpisodes: releasedEpisodes > 0 ? releasedEpisodes : null,
      totalEpisodes: null,
    },
    providerEventPrune:
      events.length > 0
        ? {
            sourceProvider: "tvmaze",
            providerShowId: `tvmaze:${show.id}`,
            mediaType: item.media_type,
            mode: "exact_episode_set",
            validEpisodes: events.map((event) => ({
              seasonNumber: event.seasonNumber,
              episodeNumber: event.episodeNumber,
            })),
          }
        : null,
  };
}

async function fetchAniListSchedule(item) {
  if (!item.anilist_id) {
    return { events: [], metadata: null };
  }
  const url = process.env.EXPO_PUBLIC_ANILIST_URL ?? "https://graphql.anilist.co";
  const data = await fetchJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      query: `
        query ($id: Int) {
          Media(id: $id, type: ANIME) {
            id
            idMal
            title { romaji english }
            episodes
            status
            nextAiringEpisode { airingAt episode }
          }
        }
      `,
      variables: { id: item.anilist_id },
    }),
  });
  const media = data?.data?.Media;
  const next = media?.nextAiringEpisode;
  if (!media) {
    return { events: [], metadata: null };
  }
  const events =
    next?.airingAt && next?.episode
      ? [
          {
            sourceProvider: "anilist",
            providerShowId: `anilist:${media.id}`,
            title: media.title?.english ?? media.title?.romaji ?? item.title,
            mediaType: "anime",
            region: "JP",
            seasonNumber: 1,
            episodeNumber: next.episode,
            name: `Episode ${next.episode}`,
            airDate: new Date(next.airingAt * 1000).toISOString(),
            providers: {
              anilistId: media.id,
              malId: media.idMal ?? item.mal_id,
            },
          },
        ]
      : [];

  return {
    events,
    metadata: {
      sourceProvider: "anilist",
      totalEpisodes: positiveIntegerOrNull(media.episodes),
      releasedEpisodes: getAniListReleasedEpisodeCount(media),
    },
  };
}

async function fetchAniListMediaBatch(ids) {
  const uniqueIds = [...new Set(ids.map((id) => positiveIntegerOrNull(id)).filter(Boolean))];
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const url = process.env.EXPO_PUBLIC_ANILIST_URL ?? "https://graphql.anilist.co";
  const mediaById = new Map();
  for (let index = 0; index < uniqueIds.length; index += 50) {
    const batch = uniqueIds.slice(index, index + 50);
    const data = await fetchJson(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query: `
          query ($ids: [Int]) {
            Page(page: 1, perPage: 50) {
              media(id_in: $ids, type: ANIME) {
                id
                idMal
                title { romaji english }
                episodes
                status
                endDate { year month day }
                nextAiringEpisode { airingAt episode }
              }
            }
          }
        `,
        variables: { ids: batch },
      }),
    });

    for (const media of data?.data?.Page?.media ?? []) {
      if (typeof media?.id === "number") {
        mediaById.set(media.id, media);
      }
    }
  }
  return mediaById;
}

function dateKeyFromAniListDate(date) {
  const year = positiveIntegerOrNull(date?.year);
  const month = positiveIntegerOrNull(date?.month);
  const day = positiveIntegerOrNull(date?.day);
  if (
    typeof year !== "number" ||
    typeof month !== "number" ||
    typeof day !== "number"
  ) {
    return null;
  }
  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-");
}

function isFinishedAniListStatus(status) {
  const normalized = String(status ?? "").toLowerCase();
  return normalized === "finished" || normalized === "cancelled" || normalized === "canceled";
}

function parseAniListProviderShowId(providerShowId) {
  const match = String(providerShowId ?? "").match(/^anilist:(\d+)$/);
  return match ? positiveIntegerOrNull(match[1]) : null;
}

function buildScheduleCacheProviderMaintenanceDeltasFromMedia(
  scheduleCacheRows,
  mediaByAniListId,
  options = {}
) {
  const generatedAt = options.generatedAt ?? Date.now();
  const grouped = new Map();

  for (const row of scheduleCacheRows) {
    if (row.mediaType !== "anime") {
      continue;
    }
    let parsed = [];
    try {
      parsed = JSON.parse(row.episodes);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) {
      continue;
    }

    for (const entry of parsed) {
      const anilistId = parseAniListProviderShowId(entry?.showId);
      const episode = entry?.episode;
      if (
        typeof anilistId !== "number" ||
        typeof entry?.normalizedTitle !== "string" ||
        typeof episode?.seasonNumber !== "number" ||
        typeof episode?.episodeNumber !== "number"
      ) {
        continue;
      }

      const entries = grouped.get(anilistId) ?? [];
      entries.push({
        date: row.date,
        normalizedTitle: entry.normalizedTitle,
        episode: {
          seasonNumber: episode.seasonNumber,
          episodeNumber: episode.episodeNumber,
          ...(typeof episode.name === "string" ? { name: episode.name } : {}),
          ...(typeof episode.airDate === "string" ? { airDate: episode.airDate } : {}),
        },
      });
      grouped.set(anilistId, entries);
    }
  }

  const deltas = [];
  for (const [anilistId, entries] of grouped) {
    const media = mediaByAniListId.get(anilistId);
    const totalEpisodes = positiveIntegerOrNull(media?.episodes);
    if (
      typeof totalEpisodes !== "number" ||
      !isFinishedAniListStatus(media?.status)
    ) {
      continue;
    }

    const invalidEntries = entries.filter(
      (entry) => entry.episode.episodeNumber > totalEpisodes
    );
    if (invalidEntries.length === 0) {
      continue;
    }

    const latestCachedEntry = entries
      .filter((entry) => entry.episode.episodeNumber <= totalEpisodes)
      .sort((a, b) => {
        const episodeDelta = b.episode.episodeNumber - a.episode.episodeNumber;
        if (episodeDelta !== 0) {
          return episodeDelta;
        }
        return String(b.episode.airDate ?? b.date).localeCompare(
          String(a.episode.airDate ?? a.date)
        );
      })[0];
    const endDate = dateKeyFromAniListDate(media?.endDate);
    const latestReleased = latestCachedEntry
      ? latestCachedEntry.episode
      : endDate
        ? {
            seasonNumber: 1,
            episodeNumber: totalEpisodes,
            name: `Episode ${totalEpisodes}`,
            airDate: `${endDate}T00:00:00.000Z`,
          }
        : undefined;

    if (!latestReleased) {
      continue;
    }

    const title =
      media?.title?.english ??
      media?.title?.romaji ??
      entries.find((entry) => entry.normalizedTitle)?.normalizedTitle ??
      `AniList ${anilistId}`;

    deltas.push({
      canonicalKey: `schedule-cache:anilist:${anilistId}`,
      title,
      mediaType: "anime",
      providerIds: {
        anilistId,
        ...(typeof media?.idMal === "number" ? { malId: media.idMal } : {}),
      },
      matchConfidence: "direct_id",
      releaseState: "caught_up",
      releasedEpisodes: totalEpisodes,
      totalEpisodes,
      latestReleased,
      upcomingEpisodes: [],
      scheduleCacheMaintenance: true,
      scheduleCacheMaintenanceVersion,
      sourceProvider: "anilist",
      reconciledAt: generatedAt,
    });
  }

  return deltas;
}

async function buildScheduleCacheProviderMaintenanceDeltas(scheduleCacheRows, options = {}) {
  const anilistIds = [];
  for (const row of scheduleCacheRows) {
    if (row.mediaType !== "anime") {
      continue;
    }
    let parsed = [];
    try {
      parsed = JSON.parse(row.episodes);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) {
      continue;
    }
    for (const entry of parsed) {
      const anilistId = parseAniListProviderShowId(entry?.showId);
      if (typeof anilistId === "number") {
        anilistIds.push(anilistId);
      }
    }
  }

  const mediaByAniListId = await fetchAniListMediaBatch(anilistIds);
  return buildScheduleCacheProviderMaintenanceDeltasFromMedia(
    scheduleCacheRows,
    mediaByAniListId,
    options
  );
}

async function hydrateProviderEventsFromRealApis(db, item, insertedAt, nowMs = Date.now()) {
  if (item.title.startsWith(syntheticPrefix)) {
    return { errors: [], metadata: null };
  }

  const errors = [];
  const sources = {};
  const notice = releaseNotice(item);
  let listingUpdate, checklistRows, checklistGap, coverage, canonical;
  let emptyListing = false, listingRead = false, shortListing = false;
  let metadata = null;
  let terminalTmdbMetadata = null;
  let tmdbReleasedEpisodes = null;
  const scheduleCacheProviderPrunes = [];
  const upsertEvents = (events) => {
    for (const event of events) {
      upsertProviderEvent(db, event, insertedAt);
    }
  };
  const pruneFetchedProviderEvents = (prune) => {
    rememberProviderCatalogue(db, item, prune, insertedAt);
    const staleRows = pruneProviderEventsForFreshFetch(db, prune, nowMs);
    const scheduleCachePrune = buildScheduleCacheProviderPruneFromRows(prune, staleRows);
    if (scheduleCachePrune) {
      scheduleCacheProviderPrunes.push(scheduleCachePrune);
    }
  };

  try {
    const tmdbResult = await fetchTmdbDetails(item, nowMs, { notice });
    sources.tmdb = tmdbResult.metadata;
    coverage = tmdbResult.coverage;
    canonical = tmdbResult.canonical;
    tmdbReleasedEpisodes = tmdbResult.metadata?.releasedEpisodes ?? null;
    upsertEvents(tmdbResult.events);
    pruneFetchedProviderEvents(tmdbResult.providerEventPrune);
    metadata = mergeProviderMetadata(metadata, tmdbResult.metadata);
    const resolvedImdbId =
      item.imdb_id ??
      tmdbResult.events
        .map((event) => event.providers?.imdbId)
        .find((value) => typeof value === "string");
    const providerItem =
      resolvedImdbId && !item.imdb_id ? { ...item, imdb_id: resolvedImdbId } : item;
    const hasTmdbFuture = tmdbResult.events.some(
      (event) => parseAirTimestamp(event.airDate) > nowMs
    );
    // Keep the verified count even when this show has no TVMaze link or the
    // second fetch fails. Episode 12 of season 7 is not a series total.
    if (isTerminalLifecycleStatus(item.show_status) && !hasTmdbFuture &&
        tmdbResult.metadata?.completeRegularSeasonHydration === true &&
        tmdbReleasedEpisodes > 0 && tmdbReleasedEpisodes === tmdbResult.metadata.totalEpisodes) {
      terminalTmdbMetadata = tmdbResult.metadata;
    }
    const isIncomplete =
      typeof item.total_episodes === "number" &&
      typeof item.released_episodes === "number" &&
      item.released_episodes < item.total_episodes;
    const shouldFetchTvMaze =
      Boolean(providerItem.tvmaze_id) ||
      (item.media_type === "tv" && (hasTmdbFuture || isIncomplete));
    if (shouldFetchTvMaze) {
      const tvMazeResult = await fetchTvMazeEpisodes(providerItem, nowMs, notice, tmdbResult.boundary);
      if (notice) {
        const priorReleased =
          item.prior_released_episodes ??
          parseJsonField(item.show_version, null)?.[1] ??
          item.released_episodes ??
          0;
        // An empty list is a provider fault, not proof that a season was removed.
        emptyListing = !!providerItem.tvmaze_id && !tvMazeResult.events.length;
        const hasNextSeasonOnTvMaze = emptyListing || (tmdbResult.coverage && tvMazeResult.events.some(e =>
          e.seasonNumber > tmdbResult.coverage.season && e.airDate));
        const coverageClear = tmdbResult.coverage && (
          tmdbResult.coverage.previous > priorReleased || !hasNextSeasonOnTvMaze
        ) ? tmdbResult.coverage : undefined;
        checklistGap = noticeGap(notice, tmdbResult.coverage?.previous ?? tmdbResult.metadata?.releasedEpisodes,
          tvMazeResult.listingRows) ?? coverageClear;
        listingRead = !!tvMazeResult.listing;
        shortListing = !listingRead && missesPremiere(notice, tvMazeResult.listingRows);
        if (listingRead) {
          listingUpdate = evaluateNotice(notice, canonical, tvMazeResult.listing, nowMs);
          if (!canonical?.movedTo) checklistRows = tvmazeDay(notice, tvMazeResult.listing);
        }
      }
      sources.tvmaze = tvMazeResult.metadata;
      upsertEvents(tvMazeResult.events);
      pruneFetchedProviderEvents(tvMazeResult.providerEventPrune);
      const hasTerminalProviderCountMismatch =
        isTerminalLifecycleStatus(item.show_status) &&
        tmdbResult.metadata?.completeRegularSeasonHydration !== true &&
        ((typeof tmdbResult.metadata?.releasedEpisodes === "number" &&
          typeof tvMazeResult.metadata?.releasedEpisodes === "number" &&
          tmdbResult.metadata.releasedEpisodes !==
            tvMazeResult.metadata.releasedEpisodes) ||
          (typeof tmdbResult.metadata?.totalEpisodes === "number" &&
            typeof tvMazeResult.metadata?.totalEpisodes === "number" &&
            tmdbResult.metadata.totalEpisodes !== tvMazeResult.metadata.totalEpisodes));
      const authoritativeTmdbResult = hasTerminalProviderCountMismatch
        ? await fetchTmdbDetails(item, nowMs, {
            forceCompleteRegularSeasonHydration: true,
          })
        : tmdbResult;
      const placeholders = db.prepare(`SELECT * FROM provider_events
        WHERE source_provider = 'tvmaze' AND provider_show_id = ? AND media_type = ?
          AND air_timestamp >= ? AND air_timestamp <= ?`)
        .all(tvMazeResult.providerEventPrune?.providerShowId ?? "", item.media_type,
          nowMs - staleProviderEventPrunePastMs, nowMs + scheduleLookaheadMs)
        .filter((row) => isUnconfirmedProviderPlaceholder(row, authoritativeTmdbResult.providerEventPrune));
      const deletePlaceholder = db.prepare("DELETE FROM provider_events WHERE id = ?");
      for (const row of placeholders) {
        deletePlaceholder.run(row.id);
      }
      const placeholderPrune = buildScheduleCacheProviderPruneFromRows(
        tvMazeResult.providerEventPrune, placeholders.map((row) => ({
          seasonNumber: row.season_number, episodeNumber: row.episode_number,
          name: row.name, airDate: row.air_date,
        }))
      );
      if (placeholderPrune) {
        scheduleCacheProviderPrunes.push(placeholderPrune);
      }
      if (authoritativeTmdbResult !== tmdbResult) {
        sources.tmdb = authoritativeTmdbResult.metadata;
        upsertEvents(authoritativeTmdbResult.events);
        pruneFetchedProviderEvents(authoritativeTmdbResult.providerEventPrune);
      }
      const mergedMetadata = mergeProviderMetadata(
        authoritativeTmdbResult.metadata,
        tvMazeResult.metadata
      );
      metadata =
        shouldUseTerminalTmdbMetadata(item, authoritativeTmdbResult.metadata)
          ? {
              ...mergedMetadata,
              releasedEpisodes: authoritativeTmdbResult.metadata.releasedEpisodes,
              totalEpisodes: authoritativeTmdbResult.metadata.totalEpisodes,
            }
          : mergedMetadata;
      if (shouldUseTerminalTmdbMetadata(item, authoritativeTmdbResult.metadata)) {
        terminalTmdbMetadata = authoritativeTmdbResult.metadata;
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    // These are independent sources. A primary failure must not turn an
    // intact Friday listing into an apparent withdrawal or skip TVMaze.
    if (!sources.tmdb && item.tmdb_id === DEXTER_FINALE.tmdbId &&
        item.tvmaze_id === DEXTER_FINALE.tvmazeId && item.imdb_id === DEXTER_FINALE.imdbId &&
        item.total_episodes === 20) {
      try {
        const secondary = await fetchTvMazeEpisodes(item, nowMs);
        sources.tvmaze = secondary.metadata;
        upsertEvents(secondary.events);
        pruneFetchedProviderEvents(secondary.providerEventPrune);
      } catch (secondaryError) {
        errors.push(secondaryError instanceof Error ? secondaryError.message : String(secondaryError));
      }
    } else if (!sources.tmdb && notice && item.tvmaze_id) {
      try {
        const secondary = await fetchTvMazeEpisodes(item, nowMs, notice);
        const withdrawal = evaluateNotice(notice, null, secondary.listing, nowMs);
        if (withdrawal && "withdrawal" in withdrawal) {
          listingUpdate = withdrawal;
          checklistRows = tvmazeDay(notice, secondary.listing);
          sources.tvmaze = secondary.metadata;
          upsertEvents(secondary.events);
          pruneFetchedProviderEvents(secondary.providerEventPrune);
        } else {
          // Do not insert or publish unverified TVMaze notice rows while TMDB is down.
          checklistGap = noticeGap(notice, notice.previous, secondary.listingRows);
        }
      } catch (secondaryError) {
        errors.push(secondaryError instanceof Error ? secondaryError.message : String(secondaryError));
      }
    }
  }

  try {
    const anilistResult = await fetchAniListSchedule(item);
    sources.anilist = anilistResult.metadata;
    upsertEvents(anilistResult.events);
    metadata = mergeProviderMetadata(metadata, anilistResult.metadata);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  // Without a usable listing TMDB is the only fresh evidence about the
  // premiere. It already answered, so do not lose a postponement or a removal.
  if (notice && sources.tmdb && !listingRead) {
    checklistRows = evaluatePrimary(notice, canonical);
  }
  if (terminalTmdbMetadata) {
    metadata = {
      ...metadata,
      releasedEpisodes: terminalTmdbMetadata.releasedEpisodes,
      totalEpisodes: terminalTmdbMetadata.totalEpisodes,
      authoritativeTerminalRegularCount: true,
    };
  }
  return { errors, metadata, tmdbReleasedEpisodes, scheduleCacheProviderPrunes, sources, listingUpdate, checklistRows,
    checklistGap, coverage, canonical, emptyListing, shortListing };
}

async function reconcile(db, options = {}) {
  initDb(db);
  const nowMs = options.nowMs ?? Date.now();
  const runId = options.runId ?? randomUUID();
  const startedAt = Date.now();
  db.prepare("INSERT INTO runs (id, mode, started_at) VALUES (?, ?, ?)").run(
    runId,
    options.mode ?? "local",
    startedAt
  );
  db.exec(`
    DELETE FROM audit_issues;
    DELETE FROM convex_deltas
    WHERE applied_at IS NOT NULL
      AND payload_json NOT LIKE '%"scheduleCacheMaintenance":true%';
  `);

  const items = getLibraryItems(db);
  options.capture?.bindLibrary(items);
  let changedFacts = 0;
  const shared = options.fetchProviders && options.capture && options.shared;
  const groups = shared ? Map.groupBy(items.filter(i => i.media_type !== "movie"), i => i.show_id) : null;
  const pending = new Map();
  const sharedSummary = { selected: 0, changed: 0, preserved: 0, fallback: {}, providerReads: 0 };
  const pendingCanary = [];
  const canary = options.fetchProviders && options.capture && options.canary;
  function store({ fact, item, match, providerResult }, selection) {
    const selected = selection?.mode === "shared" ? { ...fact, releasedEpisodes: selection.count } : fact;
    const stored = storeFactAndDelta(db, selected, item, Date.now(), {
      nowMs, scheduleCacheProviderPrunes: providerResult?.scheduleCacheProviderPrunes ?? [],
    });
    // Keep the original candidate for comparison with the actual exported delta.
    options.capture?.observe(item.show_id, match, providerResult, selection?.mode === "shared" ? fact : stored.payload, selection);
    if (stored.changed) changedFacts++;
  }
  let realProviderErrors = 0;
  let skippedStaticMissingProviders = 0;

  for (const item of items) {
    if (item.media_type === "movie") {
      continue;
    }
    let reconciledItem = applyManualProviderLink(db, item);
    let providerResult = null;
    if (options.fetchProviders) {
      if (shared && !pending.has(item.show_id)) {
        const group = groups.get(item.show_id);
        const input = shared.sharedFetchInput(group.map(v => applyManualProviderLink(db, v)));
        pending.set(item.show_id, { input, candidates: [], remaining: group.length });
      }
      const group = pending.get(item.show_id);
      providerResult = group?.providerResult;
      if (!providerResult) {
        const input = group?.input ?? reconciledItem;
        const priorReleased = parseJsonField(reconciledItem.show_version, null)?.[1];
        const awaitingFinale = input.tmdb_id === DEXTER_FINALE.tmdbId && priorReleased === 19;
        const hydrateInput = {
          ...input,
          ...(typeof priorReleased === "number" && { prior_released_episodes: priorReleased }),
          ...(awaitingFinale && { awaitingFinale: true }),
        };
        providerResult = await hydrateProviderEventsFromRealApis(db, hydrateInput, Date.now(), nowMs);
        if (group?.input) group.providerResult = providerResult;
        if (shared) sharedSummary.providerReads++;
      }
      if (providerResult.metadata) {
        reconciledItem = {
          ...reconciledItem,
          provider_released_episodes: providerResult.metadata.releasedEpisodes ?? null,
          provider_total_episodes: providerResult.metadata.totalEpisodes ?? null,
          provider_metadata_sources: providerResult.metadata.sourceProviders ?? [],
          provider_metadata_authoritative:
            providerResult.metadata.authoritativeTerminalRegularCount === true,
        };
      }
      const errors = providerResult.errors;
      realProviderErrors += errors.length;
      for (const message of errors) {
        createAuditIssue(db, {
          runId,
          canonicalKey: canonicalKeyForItem(item),
          showId: item.show_id,
          title: item.title,
          mediaType: item.media_type,
          issueType: "provider_fetch_failed",
          severity: "warning",
          details: { message },
          createdAt: Date.now(),
        });
      }
    }

    const match = findEventsForItem(db, reconciledItem);
    // An unavailable provider cannot publish yesterday's cached timestamp.
    // Keep any fresh primary replacement. Once published, keepPublished
    // below protects the existing release instead of withdrawing it.
    const d = DEXTER_FINALE;
    const incompleteFinale = providerResult?.errors.length && match.confidence === "direct_id" &&
        reconciledItem.tmdb_id === d.tmdbId && reconciledItem.tvmaze_id === d.tvmazeId &&
        reconciledItem.imdb_id === d.imdbId && reconciledItem.total_episodes === 20 &&
        parseJsonField(reconciledItem.show_version, null)?.[1] === 19 &&
        !match.rows.some(r => r.season_number > 2 || (r.season_number === 2 && r.episode_number > 10));
    if (incompleteFinale) {
      const stale = match.rows.filter(r => r.season_number === 2 && r.episode_number === 10 &&
        (r.inserted_at < startedAt || !providerResult.sources[r.source_provider]));
      if (stale.length) {
        match.rows = match.rows.filter(row => !stale.includes(row));
        // The calendar stores TMDB's fallback day under the TVMaze route.
        // Prune both aliases when that day is withdrawn, unless the same
        // coordinate still has a fresh listing on that day.
        const prunes = stale.flatMap(row => {
          const episodes = [{ seasonNumber: 2, episodeNumber: 10, airDate: row.air_date }];
          const direct = { sourceProvider: row.source_provider, providerShowId: row.provider_show_id, episodes };
          if (row.source_provider !== "tmdb" || match.rows.some(r =>
            r.season_number === 2 && r.episode_number === 10 && r.source_provider === "tvmaze" &&
            r.air_date.slice(0, 10) === row.air_date.slice(0, 10))) return [direct];
          return [direct, { sourceProvider: "tvmaze", providerShowId: "tvmaze:" + d.tvmazeId, episodes }];
        });
        providerResult = { ...providerResult, scheduleCacheProviderPrunes:
          [...providerResult.scheduleCacheProviderPrunes, ...prunes] };
      }
    }
    const activeNotice = releaseNotice(reconciledItem);
    const priorReleasedVersion = parseJsonField(reconciledItem.show_version, null)?.[1];
    const outdated = outdatedRows(activeNotice, providerResult?.canonical?.movedTo, match.rows, priorReleasedVersion, nowMs);
    if (outdated.length) {
      match.rows = match.rows.filter(row => !outdated.includes(row));
      const prune = buildScheduleCacheProviderPruneFromRows(
        { sourceProvider: "tvmaze", providerShowId: "tvmaze:" + reconciledItem.tvmaze_id },
        outdated.map(row => ({ seasonNumber: row.season_number, episodeNumber: row.episode_number,
          name: row.name, airDate: row.air_date })));
      providerResult = { ...providerResult,
        scheduleCacheProviderPrunes: [...providerResult.scheduleCacheProviderPrunes, prune] };
      // The merged count still includes the old row. Without this the repair
      // for a viewer with a backlog would publish it before the new day.
      if (typeof reconciledItem.provider_released_episodes === "number" &&
          nowMs < Date.parse(providerResult.canonical.movedTo)) {
        reconciledItem.provider_released_episodes = Math.min(
          reconciledItem.provider_released_episodes, activeNotice.previous
        );
      }
    }
    if (match.confidence === "missing_provider") {
      options.capture?.observe(item.show_id, match, providerResult, null);
      if (shared) finish(item.show_id, null);
      if (!needsMissingProviderAudit(reconciledItem)) {
        skippedStaticMissingProviders += 1;
        continue;
      }
      createAuditIssue(db, {
        runId,
        canonicalKey: canonicalKeyForItem(item),
        showId: item.show_id,
        title: item.title,
        mediaType: item.media_type,
        issueType: "missing_provider_link",
        severity: "error",
        details: {
          reason: "No provider-qualified ID or title match produced a release source.",
        },
        createdAt: Date.now(),
      });
      continue;
    }

    if (match.confidence === "title_fallback") {
      createAuditIssue(db, {
        runId,
        canonicalKey: canonicalKeyForItem(item),
        showId: item.show_id,
        title: item.title,
        mediaType: item.media_type,
        issueType: "title_fallback_match",
        severity: "warning",
        details: {
          reason: "Release source matched by normalized title only; delta is generated but Convex import skips title_fallback rows.",
          matchedProviderShowIds: [...new Set(match.rows.map((row) => row.provider_show_id))],
        },
        createdAt: Date.now(),
      });
    }

    const conflicts = findProviderConflicts(reconciledItem, match.rows);
    if (conflicts.length > 0) {
      createAuditIssue(db, {
        runId,
        canonicalKey: canonicalKeyForItem(item),
        showId: item.show_id,
        title: item.title,
        mediaType: item.media_type,
        issueType: "conflicting_provider_ids",
        severity: "error",
        details: { conflicts },
        createdAt: Date.now(),
      });
    }

    const releaseDateConflicts = findProviderReleaseDateConflicts(match.rows, nowMs);
    if (releaseDateConflicts.length > 0) {
      createAuditIssue(db, {
        runId,
        canonicalKey: canonicalKeyForItem(item),
        showId: item.show_id,
        title: item.title,
        mediaType: item.media_type,
        issueType: "provider_release_date_conflict",
        severity: "warning",
        details: { conflicts: releaseDateConflicts },
        createdAt: Date.now(),
      });
    }

    // When the season fetch failed too, a declared total of twenty is
    // still not evidence of a twentieth release. Bound both the ordinary
    // calculation and viewer-specific projection repair.
    const ceiling = incompleteFinale && !match.rows.some(r => r.season_number === 2 &&
      r.episode_number === 10 && r.air_timestamp <= nowMs) ? 19 : getHistoricalReleaseCeiling(
      db, reconciledItem, match.rows, nowMs, providerResult?.tmdbReleasedEpisodes
    );
    if (ceiling !== null) {
      // The repair path can replace the fact with the merged provider count.
      // Give both paths the same bound, independent of the viewer's backlog.
      reconciledItem.historical_release_ceiling = ceiling;
      if (typeof reconciledItem.provider_released_episodes === "number") {
        reconciledItem.provider_released_episodes = Math.min(
          reconciledItem.provider_released_episodes, ceiling
        );
      }
    }
    const verified = reconciledItem.show_version && item.tmdb_id === reconciledItem.tmdb_id &&
      item.tvmaze_id === reconciledItem.tvmaze_id && match.confidence === "direct_id" &&
      !conflicts.length && !providerResult?.errors.length;
    let rows = match.rows;
    let timed = verified ? singleTimedRelease(reconciledItem, rows, providerResult?.sources, nowMs) : null;
    if (verified && providerResult?.sources?.tmdb) {
      for (const { canonical, aliases, exact } of reviewedBroadcasts(reconciledItem, rows, startedAt)) {
        rows = rows.filter(r => !aliases.includes(r)).map(r => r === canonical ? exact : r);
        if (exact.air_timestamp > nowMs && exact.air_timestamp <= nowMs + 86400000 &&
            parseJsonField(item.show_version, null)?.[1] === exact.episode_number - 1) {
          timed = { released: exact.episode_number - 1, episode: exact, rows };
        }
      }
    }
    const listingVerified = reconciledItem.show_version && item.tmdb_id === reconciledItem.tmdb_id &&
      item.tvmaze_id === reconciledItem.tvmaze_id && match.confidence === "direct_id" && !conflicts.length;
    let outageHoldGap;
    if (activeNotice && listingVerified && providerResult &&
        (providerResult.errors.length || providerResult.emptyListing || providerResult.shortListing)) {
      outageHoldGap = outageGap({
        notice: activeNotice, result: providerResult, prior: priorReleasedVersion, rows, now: nowMs,
      });
    }
    if (outageHoldGap?.entries?.length && typeof reconciledItem.provider_released_episodes === "number") {
      reconciledItem.provider_released_episodes = Math.min(
        reconciledItem.provider_released_episodes, outageHoldGap.previous
      );
    }
    const fact = buildReleaseFact(reconciledItem, { ...match, rows: timed?.rows ?? rows }, nowMs, Date.now());
    if (providerResult?.listingUpdate && (verified ||
        (listingVerified && "withdrawal" in providerResult.listingUpdate &&
          (providerResult.sources?.tvmaze || providerResult.sources?.tmdb)))) {
      fact.listingUpdate = providerResult.listingUpdate;
    }
    if (listingVerified && providerResult?.checklistRows) fact.checklistRows = providerResult.checklistRows;
    if (activeNotice && verified && providerResult?.checklistGap && !outageHoldGap?.entries?.length) {
      fact.checklistGap = providerResult.checklistGap;
    } else if (outageHoldGap?.entries?.length) {
      fact.checklistGap = outageHoldGap;
      if (typeof fact.releasedEpisodes === "number" && fact.releasedEpisodes > outageHoldGap.previous &&
          fact.releasedEpisodes <= outageHoldGap.previous + outageHoldGap.entries.length) {
        fact.releasedEpisodes = outageHoldGap.previous;
      }
    }
    if (verified && providerResult?.sources?.tmdb && reconciledItem.release_changes_json) {
      fact.releasedPostponements = releasedPostponements(reconciledItem, rows, startedAt, nowMs);
    }
    if (timed && fact.nextScheduled?.airTimestamp === timed.episode.air_timestamp &&
        timed.released <= (ceiling ?? Infinity)) {
      // The repair path below can otherwise replace a correct fact with the
      // larger date-only summary. Both must use the same pre-airtime count.
      reconciledItem.provider_released_episodes = timed.released;
      fact.releasedEpisodes = timed.released;
      fact.totalEpisodes = Math.max(reconciledItem.total_episodes ?? 0, timed.released + 1);
      fact.releaseState = reconciledItem.watched_episodes_count < timed.released ? "available_now" : "upcoming";
      fact.timedReleaseAt = timed.episode.air_timestamp;
    }
    const candidate = { fact, item: reconciledItem, match, providerResult };
    if (shared) finish(item.show_id, candidate);
    else if (canary && canary.isCanaryTitle(item)) pendingCanary.push(candidate);
    else store(candidate);
  }

  function finish(showId, candidate) {
    const group = pending.get(showId);
    if (candidate) group.candidates.push(candidate);
    if (--group.remaining) return;
    pending.delete(showId);
    const rows = group.candidates;
    let decision = { mode: "legacy", reason: "missing-or-conflicting-match" };
    if (group.input && rows.length === groups.get(showId).length) {
      try {
        decision = shared.selectSharedCatalogue(db, rows, nowMs, startedAt);
      } catch (error) {
        console.warn("Shared catalogue unavailable", error.code ?? error.name);
        decision = { mode: "legacy", reason: "resolver-error" };
      }
    }
    // A fallback only knows the release ceiling. It cannot annotate the
    // viewer's split marks. Hold the original snapshot for a fresh import
    // rather than publishing an unmatched change in numbering.
    const waitingForSplitReview = !decision.aligned?.verifiedSplitHistory && rows.some(({ item }) => {
      const version = parseJsonField(item.show_version, null);
      return needsSplitReview({ tmdbId: item.tmdb_id, tvmazeId: item.tvmaze_id, imdbId: item.imdb_id,
        releasedEpisodes: version?.[1], totalEpisodes: version?.[2], totalSeasons: version?.[3] });
    });
    if (waitingForSplitReview) decision = { mode: "legacy", reason: "awaiting-split-evidence" };
    // If the primary is down, viewers with different progress can get
    // different fallback counts. Only carry forward a previously accepted
    // Friday slot after the complete fresh streaming listing is itself out.
    // No new clock is inferred or armed on a failed primary request.
    const d = DEXTER_FINALE;
    const freshStreamAired = r => r.match.rows.some(e =>
      e.provider_show_id === "tvmaze:" + d.tvmazeId && e.season_number === 2 && e.episode_number === 10 &&
      e.inserted_at >= startedAt && e.air_timestamp <= nowMs && e.air_date.slice(0, 10) === d.streamingDay);
    if (decision.mode !== "shared" && group.input?.tmdb_id === d.tmdbId &&
        group.input.tvmaze_id === d.tvmazeId && group.input.imdb_id === d.imdbId &&
        group.input.total_episodes === 20 && rows.length === groups.get(showId).length &&
        parseJsonField(rows[0]?.item.show_version, null)?.[1] === 19 && nowMs >= d.at &&
        rows.every(r => r.match.confidence === "direct_id" && r.providerResult?.errors.length &&
          !r.providerResult.sources.tmdb && r.providerResult.sources.tvmaze?.dexterFinale &&
          freshStreamAired(r))) {
      const previous = db.prepare("SELECT next_scheduled_json FROM release_facts WHERE canonical_key=? AND show_id=?")
        .get(rows[0].fact.canonicalKey, showId);
      const accepted = parseJsonField(previous?.next_scheduled_json);
      if (accepted?.seasonNumber === 2 && accepted.episodeNumber === 10 &&
          accepted.airTimestamp === d.at && Date.parse(accepted.airDate) === d.at && isFinaleTitle(accepted.name)) {
        decision = { mode: "shared", prior: 19, count: 20, total: 20, changed: true,
          aligned: { latestReleased: accepted, nextScheduled: undefined, timedReleaseAt: undefined, upcomingEpisodes: [] } };
      }
    }
    if (decision.mode !== "shared") {
      const counts = sharedSummary.fallback;
      counts[decision.reason] = (counts[decision.reason] ?? 0) + 1;
      // A fallback still must not let the last viewer erase another viewer's
      // history. With conflicting counts keep the snapshot until a clean run.
      const prior = parseJsonField(rows[0]?.item.show_version, null)?.[1];
      const conflicting = new Set(rows.map(r => r.fact.releasedEpisodes)).size > 1;
      const belowHistory = rows.some(r => r.fact.releasedEpisodes < prior &&
        r.fact.releasedEpisodes < r.item.watched_episodes_count);
      // A transient fetch failure after the timer fired must not replace
      // Friday's published finale with the later Sunday listing. Only
      // retain an existing verified slot, never create one from old data.
      const first = rows[0];
      let keepPublished = false;
      if (prior === 20 &&
          first?.item.tmdb_id === d.tmdbId && first.item.tvmaze_id === d.tvmazeId &&
          first.item.imdb_id === d.imdbId && first.item.total_episodes === 20 &&
          rows.every(r => r.providerResult?.errors?.length)) {
        const old = db.prepare("SELECT next_scheduled_json, latest_released_json FROM release_facts WHERE canonical_key=? AND show_id=?")
          .get(first.fact.canonicalKey, showId);
        keepPublished = [old?.next_scheduled_json, old?.latest_released_json].some(raw => {
          const e = parseJsonField(raw);
          if (e?.seasonNumber !== 2 || e.episodeNumber !== 10 || !isFinaleTitle(e.name) ||
              !(e.airTimestamp <= nowMs) || new Date(e.airTimestamp).getUTCDay() !== 5) return false;
          const stream = new Date(e.airTimestamp).toISOString().slice(0, 10);
          const sunday = Date.parse(stream) + 2 * 86400000;
          return stream >= d.streamingDay && nowMs < sunday && rows.every(r => {
            const { tmdb, tvmaze } = r.providerResult.sources;
            return (!tmdb || tmdb.finaleDay === stream || Date.parse(tmdb.finaleDay) === sunday) &&
              (!tvmaze || tvmaze.finaleDay === stream);
          });
        });
      }
      // The earlier shared decision is the only way a failed primary
      // fetch can lead to publication. Never let the fallback replace a
      // later accepted day with a stale, earlier streaming listing.
      const primaryMissing = prior === 19 && first?.item.tmdb_id === d.tmdbId &&
        first.item.tvmaze_id === d.tvmazeId && first.item.imdb_id === d.imdbId &&
        first.item.total_episodes === 20 && rows.every(r => {
          const { sources, errors } = r.providerResult ?? {};
          return errors?.length && !sources?.tmdb && !r.match.rows.some(e =>
            e.season_number > 2 || (e.season_number === 2 && e.episode_number > 10));
        });
      let keepPending = false;
      if (primaryMissing) {
        const previous = db.prepare("SELECT next_scheduled_json FROM release_facts WHERE canonical_key=? AND show_id=?")
          .get(first.fact.canonicalKey, showId);
        const accepted = parseJsonField(previous?.next_scheduled_json);
        keepPending = rows.some(r => {
          const source = r.providerResult.sources.tvmaze;
          if (!source) return true;
          const slots = r.match.rows.filter(e => e.provider_show_id === "tvmaze:" + d.tvmazeId &&
            e.season_number === 2 && e.episode_number === 10 && e.inserted_at >= startedAt);
          // A complete 19-row withdrawal must still remove the calendar.
          if (slots.length === 0) return false;
          if (slots.length !== 1 || source.dexterFinale || accepted?.seasonNumber !== 2 ||
              accepted.episodeNumber !== 10 || !accepted.airTimestamp) return true;
          // Positive evidence can delay a future listing, never advance
          // it or stand in for the approval of a new clock.
          const slot = slots[0];
          return !(slot.air_timestamp > Math.max(nowMs, accepted.airTimestamp) &&
            (slot.air_date.slice(0, 10) > accepted.airDate?.slice(0, 10) ||
             source.finaleTime === slot.air_timestamp));
        });
      }
      if (conflicting || belowHistory || waitingForSplitReview || keepPublished || keepPending) {
        sharedSummary.preserved++;
        for (const row of rows) {
          const key = convexDeltaStorageKey(row.fact.canonicalKey, showId);
          db.prepare("DELETE FROM convex_deltas WHERE canonical_key = ? AND applied_at IS NULL").run(key);
          db.prepare("UPDATE release_facts SET checksum = '' WHERE canonical_key = ?").run(row.fact.canonicalKey);
          options.capture.observe(showId, row.match, row.providerResult, row.fact, { ...decision, preserved: true });
        }
        return;
      }
      for (const row of rows) store(row, decision);
      return;
    }
    sharedSummary.selected++;
    if (decision.changed) sharedSummary.changed++;
    const { fact, item, providerResult } = rows[0];
    const viewers = rows.map(r => r.item);
    const available = viewers.some(v => v.watched_episodes_count < decision.count);
    const { aligned, ...selection } = decision;
    const selected = {
      ...fact, ...aligned, releasedEpisodes: decision.count, totalEpisodes: decision.total,
    };
    selected.releaseState = available && selected.latestReleased ? "available_now" : selected.nextScheduled ? "upcoming" : "caught_up";
    const stored = storeFactAndDelta(db, selected, item, Date.now(), {
      nowMs, viewers, scheduleCacheProviderPrunes: providerResult.scheduleCacheProviderPrunes,
    });
    if (stored.changed) changedFacts++;
    for (const row of rows) {
      const repair = buildProjectionRepairFromFact(row.item, row.fact);
      const legacy = repair ? { ...row.fact, releasedEpisodes: repair.providerReleasedEpisodes,
        totalEpisodes: repair.providerTotalEpisodes } : row.fact;
      options.capture.observe(showId, row.match, row.providerResult, legacy, selection);
    }
  }

  let catalogueCanary;
  if (canary) {
    try {
      catalogueCanary = canary.selectCatalogueCount(db, items, pendingCanary, nowMs, startedAt);
    } catch (error) {
      catalogueCanary = { mode: "legacy", reason: error.code ?? error.name };
    }
    for (const candidate of pendingCanary) store(candidate, catalogueCanary);
  }

  const auditCount = db.prepare("SELECT COUNT(*) AS count FROM audit_issues").get().count;
  const deltaRows = db
    .prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL")
    .all();
  const deltaPayloadBytes = deltaRows.reduce(
    (sum, row) => sum + Buffer.byteLength(row.payload_json, "utf8"),
    0
  );
  const summary = {
    runId,
    scannedItems: items.length,
    ...(catalogueCanary && { catalogueCanary }),
    ...(shared && { sharedCatalogue: sharedSummary }),
    changedFacts,
    auditIssues: auditCount,
    realProviderErrors,
    skippedStaticMissingProviders,
    deltas: deltaRows.length,
    deltaPayloadBytes,
  };
  db.prepare(`
    UPDATE runs
    SET finished_at = ?, scanned_items = ?, changed_facts = ?, audit_issues = ?, summary_json = ?
    WHERE id = ?
  `).run(Date.now(), items.length, changedFacts, auditCount, JSON.stringify(summary), runId);
  return summary;
}

function exportDeltas(db, deltaPath = defaultDeltaPath) {
  const rows = db
    .prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL ORDER BY canonical_key")
    .all();
  const payloadBytes = rows.reduce(
    (sum, row) => sum + Buffer.byteLength(row.payload_json, "utf8"),
    0
  );
  const payload = {
    generatedAt: Date.now(),
    metrics: {
      exportedItems: rows.length,
      changedDeltas: rows.length,
      payloadBytes,
    },
    deltas: rows.map((row) => {
      const {
        simulatedProjection: _simulatedProjection,
        ...delta
      } = JSON.parse(row.payload_json);
      return delta;
    }),
  };
  writeJson(deltaPath, payload);
  return { path: deltaPath, deltas: payload.deltas.length, payloadBytes };
}

function projectionStatusPriority(status) {
  switch (status) {
    case "watching":
      return 5;
    case "completed":
      return 4;
    case "paused":
      return 3;
    case "plan_to_watch":
      return 2;
    case "dropped":
      return 1;
    default:
      return 0;
  }
}

function projectedEventAirDatePrecision(event) {
  return String(event.payload.airDate ?? "").includes("T") ? 1 : 0;
}

function projectedEpisodeDedupeKey(event) {
  const normalizedName = normalizeTitle(event.payload.episodeName ?? "");
  if (normalizedName && !isGenericEpisodeName(event.payload.episodeName)) {
    return `name:${normalizedName}`;
  }
  return `number:${event.payload.seasonNumber}:${event.payload.episodeNumber}`;
}

function shouldCollapseProjectedSameTrackedShowDay(next, current) {
  const nextName = normalizeTitle(next.payload.episodeName ?? "");
  const currentName = normalizeTitle(current.payload.episodeName ?? "");
  const sameNonGenericName =
    nextName.length > 0 &&
    nextName === currentName &&
    !isGenericEpisodeName(next.payload.episodeName) &&
    !isGenericEpisodeName(current.payload.episodeName);

  if (sameNonGenericName) {
    return true;
  }

  const differentSource = next.payload.sourceProvider !== current.payload.sourceProvider;
  if (!differentSource) {
    return false;
  }

  const episodeDelta = Math.abs(
    Number(next.payload.episodeNumber) - Number(current.payload.episodeNumber)
  );
  if (
    next.payload.seasonNumber === current.payload.seasonNumber &&
    episodeDelta > 0 &&
    episodeDelta < sameSourceEpisodeAliasMinDelta
  ) {
    return false;
  }

  return (
    isGenericEpisodeName(next.payload.episodeName) ||
    isGenericEpisodeName(current.payload.episodeName) ||
    projectedEventAirDatePrecision(next) !== projectedEventAirDatePrecision(current)
  );
}

function projectedDateDistanceDays(next, current) {
  const nextDate = dateKeyFromValue(next.payload.date);
  const currentDate = dateKeyFromValue(current.payload.date);
  if (!nextDate || !currentDate) {
    return Number.POSITIVE_INFINITY;
  }

  return (
    Math.abs(
      new Date(`${nextDate}T00:00:00.000Z`).getTime() -
        new Date(`${currentDate}T00:00:00.000Z`).getTime()
    ) /
    (1000 * 60 * 60 * 24)
  );
}

function hasSameProjectedEpisodeIdentity(next, current) {
  if (projectedEpisodeDedupeKey(next) === projectedEpisodeDedupeKey(current)) {
    return true;
  }

  const nextGenericEpisodeNumber = genericEpisodeNumberFromName(
    next.payload.episodeName
  );
  const currentGenericEpisodeNumber = genericEpisodeNumberFromName(
    current.payload.episodeName
  );
  if (
    typeof nextGenericEpisodeNumber === "number" &&
    nextGenericEpisodeNumber === currentGenericEpisodeNumber
  ) {
    return true;
  }

  return (
    next.payload.episodeNumber === current.payload.episodeNumber &&
    (isGenericEpisodeName(next.payload.episodeName) ||
      isGenericEpisodeName(current.payload.episodeName))
  );
}

function shouldCollapseProjectedSameTrackedShowNearbyDate(next, current) {
  if (next.payload.date === current.payload.date) {
    return shouldCollapseProjectedSameTrackedShowDay(next, current);
  }

  if (projectedDateDistanceDays(next, current) > nearDateDuplicateWindowDays) {
    return false;
  }

  if (!hasSameProjectedEpisodeIdentity(next, current)) {
    return false;
  }

  const sameDedupeKey = projectedEpisodeDedupeKey(next) === projectedEpisodeDedupeKey(current);
  const differentSource = next.payload.sourceProvider !== current.payload.sourceProvider;
  return sameDedupeKey || differentSource;
}

function shouldCollapseProjectedDirectMovedDate(next, current) {
  if (next.payload.routeId !== current.payload.routeId) {
    return false;
  }
  if (next.payload.date === current.payload.date) {
    return false;
  }
  if (projectedDateDistanceDays(next, current) > movedDateDuplicateWindowDays) {
    return false;
  }
  if (!hasSameProjectedEpisodeIdentity(next, current)) {
    return false;
  }

  const nextIsDirectTracked =
    next.payload.sourceMatchesTracked && next.payload.matchConfidence === "direct_id";
  const currentIsDirectTracked =
    current.payload.sourceMatchesTracked && current.payload.matchConfidence === "direct_id";
  if (nextIsDirectTracked === currentIsDirectTracked) {
    return false;
  }

  return true;
}

function preferProjectedScheduleCandidate(next, current) {
  if (next.payload.sourceMatchesTracked !== current.payload.sourceMatchesTracked) {
    return next.payload.sourceMatchesTracked;
  }

  const statusDelta = projectionStatusPriority(next.status) - projectionStatusPriority(current.status);
  if (statusDelta !== 0) {
    return statusDelta > 0;
  }

  const watchedDelta = (next.lastWatchedAt ?? 0) - (current.lastWatchedAt ?? 0);
  if (watchedDelta !== 0) {
    return watchedDelta > 0;
  }

  const sourceDelta =
    eventSourcePriority({ source_provider: next.payload.sourceProvider }) -
    eventSourcePriority({ source_provider: current.payload.sourceProvider });
  if (sourceDelta !== 0) {
    return sourceDelta > 0;
  }

  const precisionDelta = projectedEventAirDatePrecision(next) - projectedEventAirDatePrecision(current);
  if (precisionDelta !== 0) {
    return precisionDelta > 0;
  }

  return next.payload.airtimeMs < current.payload.airtimeMs;
}

function createScheduleProjectionCandidate(item, row, matchConfidence, windows, generatedAt) {
  if (item.media_type !== "tv" && item.media_type !== "anime") {
    return null;
  }
  if (row.media_type !== "tv" && row.media_type !== "anime") {
    return null;
  }
  if (!item.user_id || !item.projection_id || !item.user_show_id) {
    return null;
  }

  const routeId = routeIdForLibraryItem(item);
  const date = dateKeyFromValue(row.air_date);
  if (
    !routeId ||
    !date ||
    compareDateKeys(date, windows.scheduleStartDate) < 0 ||
    compareDateKeys(date, windows.scheduleEndDate) > 0
  ) {
    return null;
  }

  const seasonNumber = Number(row.season_number);
  const episodeNumber = Number(row.episode_number);
  const airtimeMs = Number(row.air_timestamp);
  if (
    !Number.isFinite(seasonNumber) ||
    !Number.isFinite(episodeNumber) ||
    !Number.isFinite(airtimeMs)
  ) {
    return null;
  }

  const itemTitle = item.normalized_title ?? normalizeTitle(item.title);
  const rowTitle = row.normalized_title ?? normalizeTitle(row.title);
  const seriesDedupeSource = itemTitle.length <= rowTitle.length ? itemTitle : rowTitle;
  const providerIds = compactDefinedFields({
    tmdbId: numberOrNull(item.tmdb_id ?? row.tmdb_id),
    anilistId: numberOrNull(item.anilist_id ?? row.anilist_id),
    malId: numberOrNull(item.mal_id ?? row.mal_id),
    tvmazeId: numberOrNull(item.tvmaze_id ?? row.tvmaze_id),
    imdbId: stringOrNull(item.imdb_id ?? row.imdb_id),
  });
  const projectionUpdatedAt = numberOrNull(item.imported_at) ?? generatedAt;
  const payload = compactDefinedFields({
    showId: item.show_id,
    userShowId: item.user_show_id,
    feedProjectionId: item.projection_id,
    date,
    routeId,
    mediaType: item.media_type,
    sourceMediaType: row.media_type,
    sourceProvider: stringOrNull(row.source_provider),
    showTitle: item.title,
    posterUrl: stringOrNull(item.poster_url),
    ...providerIds,
    seasonNumber,
    episodeNumber,
    episodeName: stringOrNull(row.name),
    airDate: stringOrNull(row.air_date),
    airtimeMs,
    seriesDedupeKey: scheduleSeriesDedupeTitle(seriesDedupeSource),
    episodeDedupeKey: scheduleEpisodeDedupeKeyFromEvent(row),
    sameTrackedShowDayKey: `${routeId}:${date}`,
    sourceMatchesTracked: row.media_type === item.media_type,
    matchConfidence,
    projectionUpdatedAt,
    reconciledAt: generatedAt,
    updatedAt: generatedAt,
  });

  return {
    payload,
    status: item.status,
    lastWatchedAt: numberOrNull(item.last_watched_at) ?? 0,
    watchedEpisodesCount: Math.max(
      0,
      Math.floor(numberOrNull(item.watched_episodes_count) ?? 0)
    ),
    watchedEpisodeAnchors: parseWatchedEpisodeAnchors(
      item.watched_episode_anchors_json
    ),
  };
}

function replaceProjectedScheduleCandidate(state, index, uniqueKey, sameDayKey, candidate) {
  for (const [key, value] of state.unique.entries()) {
    if (value.index === index) {
      state.unique.delete(key);
    }
  }
  for (const [key, value] of state.sameDay.entries()) {
    if (value.index === index) {
      state.sameDay.delete(key);
    }
  }
  state.events[index] = candidate;
  state.unique.set(uniqueKey, { index });
  state.sameDay.set(sameDayKey, { index });
}

function addProjectedScheduleCandidate(state, candidate) {
  const uniqueKey = [
    candidate.payload.routeId,
    candidate.payload.date,
    candidate.payload.seriesDedupeKey,
    candidate.payload.episodeDedupeKey,
  ].join(":");
  const sameDayKey = candidate.payload.sameTrackedShowDayKey;
  const existingSameDay = state.sameDay.get(sameDayKey);

  if (
    existingSameDay &&
    shouldCollapseProjectedSameTrackedShowDay(candidate, state.events[existingSameDay.index])
  ) {
    if (preferProjectedScheduleCandidate(candidate, state.events[existingSameDay.index])) {
      replaceProjectedScheduleCandidate(
        state,
        existingSameDay.index,
        uniqueKey,
        sameDayKey,
        candidate
      );
    }
    return;
  }

  const existing = state.unique.get(uniqueKey);
  if (existing) {
    if (preferProjectedScheduleCandidate(candidate, state.events[existing.index])) {
      replaceProjectedScheduleCandidate(state, existing.index, uniqueKey, sameDayKey, candidate);
    }
    return;
  }

  const existingNearbyIndex = state.events.findIndex(
    (event) =>
      event.payload.routeId === candidate.payload.routeId &&
      shouldCollapseProjectedSameTrackedShowNearbyDate(candidate, event)
  );
  if (existingNearbyIndex !== -1) {
    if (preferProjectedScheduleCandidate(candidate, state.events[existingNearbyIndex])) {
      replaceProjectedScheduleCandidate(
        state,
        existingNearbyIndex,
        uniqueKey,
        sameDayKey,
        candidate
      );
    }
    return;
  }

  const existingMovedDateIndex = state.events.findIndex((event) =>
    shouldCollapseProjectedDirectMovedDate(candidate, event)
  );
  if (existingMovedDateIndex !== -1) {
    if (preferProjectedScheduleCandidate(candidate, state.events[existingMovedDateIndex])) {
      replaceProjectedScheduleCandidate(
        state,
        existingMovedDateIndex,
        uniqueKey,
        sameDayKey,
        candidate
      );
    }
    return;
  }

  state.events.push(candidate);
  const index = state.events.length - 1;
  state.unique.set(uniqueKey, { index });
  state.sameDay.set(sameDayKey, { index });
}

function getProjectedScheduleSeasonKey(payload) {
  return `${payload.showId}:${payload.seasonNumber}`;
}

function parseAbsoluteScheduleEpisodeNumber(episodeName) {
  const match = String(episodeName ?? "").trim().match(/^Episode\s+(\d{3,})$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function hasProviderAbsoluteEpisodeNumber(seasonNumber, episodeNumber) {
  return (
    episodeNumber >= absoluteScheduleEpisodeMin &&
    (seasonNumber <= 1 || seasonNumber >= 1900)
  );
}

function getScheduleAbsoluteSeasonOffsets(events) {
  const offsetHits = new Map();

  for (const event of events) {
    const payload = event.payload;
    const absoluteEpisodeNumber = parseAbsoluteScheduleEpisodeNumber(payload.episodeName);
    if (typeof absoluteEpisodeNumber !== "number") {
      continue;
    }

    const offset = absoluteEpisodeNumber - payload.episodeNumber;
    if (offset < absoluteScheduleEpisodeMin) {
      continue;
    }

    const seasonKey = getProjectedScheduleSeasonKey(payload);
    const hits = offsetHits.get(seasonKey) ?? new Map();
    hits.set(offset, (hits.get(offset) ?? 0) + 1);
    offsetHits.set(seasonKey, hits);
  }

  const offsets = new Map();
  for (const [seasonKey, hits] of offsetHits) {
    const sortedHits = Array.from(hits.entries()).sort(
      ([offsetA, countA], [offsetB, countB]) =>
        countB - countA || offsetA - offsetB
    );
    const [bestOffset, bestCount] = sortedHits[0] ?? [null, 0];
    const secondBestCount = sortedHits[1]?.[1] ?? 0;

    if (
      typeof bestOffset === "number" &&
      bestCount >= 2 &&
      bestCount > secondBestCount
    ) {
      offsets.set(seasonKey, bestOffset);
    }
  }

  return offsets;
}

function isProjectedScheduleEventWatched(event, scheduleAbsoluteSeasonOffsets) {
  const { payload } = event;
  const watchedEpisodeAnchors = event.watchedEpisodeAnchors ?? [];
  if (
    watchedEpisodeAnchors.some(
      (anchor) =>
        anchor.season === payload.seasonNumber &&
        anchor.episode === payload.episodeNumber
    )
  ) {
    return true;
  }

  const scheduleAbsoluteOffset = scheduleAbsoluteSeasonOffsets.get(
    getProjectedScheduleSeasonKey(payload)
  );
  if (
    typeof scheduleAbsoluteOffset === "number" &&
    watchedEpisodeAnchors.some(
      (anchor) => anchor.episode === scheduleAbsoluteOffset + payload.episodeNumber
    )
  ) {
    return true;
  }

  const watchedCount = Math.max(
    0,
    Math.floor(numberOrNull(event.watchedEpisodesCount) ?? 0)
  );
  if (watchedCount <= 0) {
    return false;
  }

  if (
    hasProviderAbsoluteEpisodeNumber(payload.seasonNumber, payload.episodeNumber) &&
    payload.episodeNumber <= watchedCount
  ) {
    return true;
  }

  if (typeof scheduleAbsoluteOffset !== "number") {
    return false;
  }

  return scheduleAbsoluteOffset + payload.episodeNumber <= watchedCount;
}

function buildCountProjectionRows(events, windows, nowMs) {
  const todayKey = dateKeyFromValue(new Date(nowMs).toISOString());
  const today = new Date(`${todayKey}T00:00:00.000Z`);
  const scheduleAbsoluteSeasonOffsets = getScheduleAbsoluteSeasonOffsets(events);
  const countsByFilter = new Map([
    ["all", new Map()],
    ["tv", new Map()],
    ["anime", new Map()],
  ]);

  for (const event of events) {
    const payload = event.payload;
    if (
      compareDateKeys(payload.date, windows.countWindowStartDate) < 0 ||
      compareDateKeys(payload.date, windows.countWindowEndDate) > 0
    ) {
      continue;
    }
    if (isProjectedScheduleEventWatched(event, scheduleAbsoluteSeasonOffsets)) {
      continue;
    }

    const bucketDate = new Date(`${payload.date}T00:00:00.000Z`);
    const daysUntil = Math.floor((bucketDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    const airtimeMs = getEpisodeAirtimeTimestampForCounts(payload.airDate);
    const isFutureDay = daysUntil > 0;
    const isTodayBeforeAirtime = daysUntil === 0 && airtimeMs !== null && airtimeMs > nowMs;

    for (const filter of ["all", payload.mediaType]) {
      const counts = countsByFilter.get(filter);
      const existing = counts.get(payload.routeId) ?? {
        availableCount: 0,
        futureCount: 0,
        unavailableCount: 0,
        projectionUpdatedAt: payload.projectionUpdatedAt,
        reconciledAt: payload.reconciledAt,
        updatedAt: payload.updatedAt,
      };

      if (!isFutureDay && !isTodayBeforeAirtime) {
        existing.availableCount += 1;
      } else {
        if (isFutureDay) {
          existing.futureCount += 1;
        }
        existing.unavailableCount += 1;
      }
      existing.projectionUpdatedAt = Math.max(existing.projectionUpdatedAt, payload.projectionUpdatedAt);
      existing.reconciledAt = Math.max(existing.reconciledAt, payload.reconciledAt);
      existing.updatedAt = Math.max(existing.updatedAt, payload.updatedAt);
      counts.set(payload.routeId, existing);
    }
  }

  return Array.from(countsByFilter.entries()).flatMap(([mediaFilter, rows]) =>
    Array.from(rows.entries())
      .sort(([routeIdA], [routeIdB]) => routeIdA.localeCompare(routeIdB))
      .map(([routeId, row]) => ({
        mediaFilter,
        routeId,
        ...row,
      }))
  );
}

function getScheduleProjectionWindows(options = {}) {
  const generatedAt = options.generatedAt ?? Date.now();
  const nowMs = options.nowMs ?? generatedAt;
  const todayKey = dateKeyFromValue(new Date(nowMs).toISOString());
  return {
    generatedAt,
    nowMs,
    scheduleStartDate:
      options.scheduleStartDate ?? addDaysToDateKey(todayKey, -scheduleProjectionPastDays),
    scheduleEndDate:
      options.scheduleEndDate ?? addDaysToDateKey(todayKey, scheduleProjectionFutureDays),
    countWindowStartDate: options.countWindowStartDate ?? todayKey,
    countWindowEndDate:
      options.countWindowEndDate ?? addDaysToDateKey(todayKey, watchlistFutureCountDays),
  };
}

function parseScheduleCacheProjectionRows(scheduleRows, windows) {
  const rows = [];
  for (const scheduleRow of scheduleRows ?? []) {
    const date = dateKeyFromValue(scheduleRow.date);
    if (
      !date ||
      compareDateKeys(date, windows.scheduleStartDate) < 0 ||
      compareDateKeys(date, windows.scheduleEndDate) > 0
    ) {
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(scheduleRow.episodes);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) {
      continue;
    }

    for (const item of parsed) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const entry = item;
      const episode =
        entry.episode && typeof entry.episode === "object" ? entry.episode : null;
      const providerShowId = typeof entry.showId === "string" ? entry.showId : "";
      const normalizedTitle =
        typeof entry.normalizedTitle === "string"
          ? entry.normalizedTitle
          : normalizeTitle(typeof entry.showTitle === "string" ? entry.showTitle : "");
      const seasonNumber = Number(episode?.seasonNumber);
      const episodeNumber = Number(episode?.episodeNumber);
      if (
        !providerShowId ||
        !normalizedTitle ||
        !Number.isFinite(seasonNumber) ||
        !Number.isFinite(episodeNumber)
      ) {
        continue;
      }
      const airDate =
        typeof episode.airDate === "string" && episode.airDate ? episode.airDate : date;
      const timestamp =
        getEpisodeAirtimeTimestampForCounts(airDate) ??
        new Date(`${date}T00:00:00.000Z`).getTime();

      rows.push({
        provider_show_id: providerShowId,
        media_type: scheduleRow.mediaType,
        source_provider: providerShowId.split(":")[0] || null,
        normalized_title: normalizedTitle,
        title: typeof entry.showTitle === "string" ? entry.showTitle : normalizedTitle,
        season_number: seasonNumber,
        episode_number: episodeNumber,
        name: typeof episode.name === "string" && episode.name ? episode.name : null,
        air_date: airDate,
        air_timestamp: timestamp,
        tmdb_id: null,
        tvmaze_id: null,
        anilist_id: null,
        mal_id: null,
        imdb_id: null,
      });
    }
  }
  return rows;
}

function buildScheduleProjectionPayload(db, options = {}) {
  if (options.scheduleCacheRows) {
    return buildScheduleCacheProjectionPayload(db, options);
  }
  return buildLegacyScheduleProjectionPayload(db, options);
}

function buildLegacyScheduleProjectionPayload(db, options = {}) {
  initDb(db);
  const windows = getScheduleProjectionWindows(options);
  return buildScheduleProjectionPayloadFromRows(db, getProviderEvents(db), windows);
}

function buildScheduleCacheProjectionPayload(db, options = {}) {
  initDb(db);
  const windows = getScheduleProjectionWindows(options);
  return buildScheduleProjectionPayloadFromRows(
    db,
    parseScheduleCacheProjectionRows(options.scheduleCacheRows, windows),
    windows
  );
}

function buildScheduleProjectionPayloadFromRows(db, sourceRows, windows) {
  initDb(db);
  const itemsByUser = new Map();
  for (const item of getLibraryItems(db)) {
    if (item.media_type !== "tv" && item.media_type !== "anime") {
      continue;
    }
    if (!item.user_id || !routeIdForLibraryItem(item)) {
      continue;
    }
    const current = itemsByUser.get(item.user_id) ?? [];
    current.push(applyManualProviderLink(db, item));
    itemsByUser.set(item.user_id, current);
  }

  const users = [];
  const providerRows = sourceRows.filter((row) => {
    const date = dateKeyFromValue(row.air_date);
    return (
      date &&
      compareDateKeys(date, windows.scheduleStartDate) >= 0 &&
      compareDateKeys(date, windows.scheduleEndDate) <= 0
    );
  });

  for (const [userId, items] of Array.from(itemsByUser.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const state = {
      events: [],
      unique: new Map(),
      sameDay: new Map(),
    };
    const byExternalKey = new Map();
    for (const item of items) {
      if (item.anilist_id !== null && item.anilist_id !== undefined) {
        byExternalKey.set(`anilist:${item.anilist_id}`, item);
      }
      if (item.tmdb_id !== null && item.tmdb_id !== undefined) {
        byExternalKey.set(`tmdb:${item.media_type}:${item.tmdb_id}`, item);
      }
      if (item.tvmaze_id !== null && item.tvmaze_id !== undefined) {
        byExternalKey.set(`tvmaze:${item.tvmaze_id}`, item);
      }
    }

    for (const row of providerRows) {
      let matchedItem = byExternalKey.get(row.provider_show_id) ?? null;
      let confidence = matchedItem ? "direct_id" : "title_fallback";
      if (!matchedItem && row.media_type !== "anime") {
        const candidates = items
          .filter(
            (item) =>
              item.media_type === row.media_type &&
              item.normalized_title === row.normalized_title
          )
          .sort((a, b) => {
            const statusDelta = projectionStatusPriority(b.status) - projectionStatusPriority(a.status);
            if (statusDelta !== 0) {
              return statusDelta;
            }
            return (numberOrNull(b.last_watched_at) ?? 0) - (numberOrNull(a.last_watched_at) ?? 0);
          });
        matchedItem = candidates[0] ?? null;
      }

      if (!matchedItem && row.media_type === "anime") {
        const candidates = items
          .filter(
            (item) =>
              item.media_type === "tv" ||
              item.media_type === "anime"
          )
          .filter(
            (item) =>
              row.normalized_title === item.normalized_title ||
              isAnimeSeasonTitleVariant(row.normalized_title, item.normalized_title)
          )
          .sort((a, b) => {
            const statusDelta = projectionStatusPriority(b.status) - projectionStatusPriority(a.status);
            if (statusDelta !== 0) {
              return statusDelta;
            }
            return (numberOrNull(b.last_watched_at) ?? 0) - (numberOrNull(a.last_watched_at) ?? 0);
          });
        matchedItem = candidates[0] ?? null;
      }

      if (!matchedItem) {
        continue;
      }

      const candidate = createScheduleProjectionCandidate(
        matchedItem,
        row,
        confidence,
        windows,
        windows.generatedAt
      );
      if (candidate) {
        addProjectedScheduleCandidate(state, candidate);
      }
    }

    const events = state.events.sort((a, b) => {
      const dateDelta = a.payload.date.localeCompare(b.payload.date);
      if (dateDelta !== 0) {
        return dateDelta;
      }
      if (a.payload.airtimeMs !== b.payload.airtimeMs) {
        return a.payload.airtimeMs - b.payload.airtimeMs;
      }
      return a.payload.showTitle.localeCompare(b.payload.showTitle);
    });
    users.push({
      userId,
      events: events.map((event) => event.payload),
      counts: buildCountProjectionRows(events, windows, windows.nowMs),
    });
  }

  const eventCount = users.reduce((sum, user) => sum + user.events.length, 0);
  const countRowCount = users.reduce((sum, user) => sum + user.counts.length, 0);
  return {
    generatedAt: windows.generatedAt,
    ...windows,
    metrics: {
      users: users.length,
      eventCount,
      countRowCount,
      payloadBytes: Buffer.byteLength(JSON.stringify(users), "utf8"),
    },
    users,
  };
}

function projectionEventParityKey(event) {
  return [
    event.userId ?? "",
    event.routeId,
    event.date,
    event.seasonNumber,
    event.episodeNumber,
    event.episodeName ?? "",
  ].join("|");
}

function projectionCountParityKey(row) {
  return [
    row.mediaFilter,
    row.routeId,
    row.availableCount,
    row.futureCount,
    row.unavailableCount,
  ].join("|");
}

function compareProjectionParity(newPayload, legacyPayload) {
  const newEvents = new Set(
    newPayload.users.flatMap((user) =>
      user.events.map((event) => projectionEventParityKey({ ...event, userId: user.userId }))
    )
  );
  const legacyEvents = new Set(
    legacyPayload.users.flatMap((user) =>
      user.events.map((event) => projectionEventParityKey({ ...event, userId: user.userId }))
    )
  );
  const newCounts = new Set(
    newPayload.users.flatMap((user) => user.counts.map((row) => `${user.userId}|${projectionCountParityKey(row)}`))
  );
  const legacyCounts = new Set(
    legacyPayload.users.flatMap((user) => user.counts.map((row) => `${user.userId}|${projectionCountParityKey(row)}`))
  );
  return {
    missingEvents: Array.from(legacyEvents).filter((key) => !newEvents.has(key)),
    extraEvents: Array.from(newEvents).filter((key) => !legacyEvents.has(key)),
    missingCounts: Array.from(legacyCounts).filter((key) => !newCounts.has(key)),
    extraCounts: Array.from(newCounts).filter((key) => !legacyCounts.has(key)),
  };
}

function auditReport(db, auditPath = defaultAuditPath) {
  const issues = db.prepare("SELECT * FROM audit_issues ORDER BY severity, issue_type, title").all();
  const facts = db.prepare("SELECT * FROM release_facts ORDER BY title").all();
  const report = {
    generatedAt: Date.now(),
    issueCount: issues.length,
    issues: issues.map((issue) => ({
      canonicalKey: issue.canonical_key,
      showId: issue.show_id,
      title: issue.title,
      mediaType: issue.media_type,
      issueType: issue.issue_type,
      severity: issue.severity,
      details: JSON.parse(issue.details_json),
    })),
    facts: facts.map((fact) => ({
      canonicalKey: fact.canonical_key,
      showId: fact.show_id,
      title: fact.title,
      mediaType: fact.media_type,
      matchConfidence: fact.match_confidence,
      releaseState: fact.release_state,
      releasedEpisodes: fact.released_episodes,
      totalEpisodes: fact.total_episodes,
      latestReleased: fact.latest_released_json ? JSON.parse(fact.latest_released_json) : null,
      nextScheduled: fact.next_scheduled_json ? JSON.parse(fact.next_scheduled_json) : null,
    })),
  };
  writeJson(auditPath, report);
  return { path: auditPath, issueCount: issues.length, facts: facts.length };
}

async function importConvex(db, options) {
  const convexUrl = options.convexUrl ?? process.env.EXPO_PUBLIC_CONVEX_URL;
  const importToken = options.importToken ?? process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN;
  if (!convexUrl || !importToken) {
    throw new Error("Set EXPO_PUBLIC_CONVEX_URL and SCHEDULE_CONFIDENCE_IMPORT_TOKEN.");
  }
  const { ConvexHttpClient } = await import("convex/browser");
  const { makeFunctionReference } = await import("convex/server");
  const client = new ConvexHttpClient(convexUrl);
  const exportTrackedLibrary = makeFunctionReference("scheduleConfidence:exportTrackedLibrary");
  let cursor = null;
  let imported = 0;
  const importedAt = Date.now();
  do {
    const page = await client.query(exportTrackedLibrary, {
      importToken,
      paginationOpts: { cursor, numItems: options.pageSize ?? 100 },
    });
    for (const item of page.page) {
      if (item.mediaType === "movie") {
        continue;
      }
      upsertLibraryItem(db, {
        id: `${item.userId}:${item.showId}`,
        userId: item.userId,
        showId: item.showId,
        projectionId: item.projectionId,
        userShowId: item.userShowId,
        title: item.title,
        mediaType: item.mediaType,
        posterUrl: item.posterUrl,
        status: item.status,
        showStatus: item.showStatus,
        showVersion: item.showVersion,
        postponedEpisodes: item.postponedEpisodes,
        partialSeasonRelease: item.partialSeasonRelease,
        autoPausedAt: item.autoPausedAt,
        projectionNeedsRepair: item.projectionNeedsRepair,
        watchedEpisodesCount: item.watchedEpisodesCount,
        watchedEpisodeAnchors: item.watchedEpisodeAnchors,
        totalEpisodes: item.totalEpisodes,
        releasedEpisodes:
          item.tmdbId || item.tvmazeId || item.anilistId || item.malId || item.imdbId
            ? null
            : Math.max(
                0,
                (item.watchedEpisodesCount ?? 0) + (item.remainingEpisodes ?? 0)
              ),
        remainingEpisodes: item.remainingEpisodes,
        newEpisodeSignalAt: item.newEpisodeSignalAt,
        tmdbId: item.tmdbId,
        tvmazeId: item.tvmazeId,
        anilistId: item.anilistId,
        malId: item.malId,
        imdbId: item.imdbId,
        firstAired: item.firstAired,
        lastWatchedAt: item.lastWatchedAt,
      }, importedAt);
      imported += 1;
    }
    cursor = page.isDone ? null : page.continueCursor;
  } while (cursor);
  const staleDeleted = db
    .prepare("DELETE FROM library_items WHERE imported_at < ?")
    .run(importedAt).changes;
  db.prepare(`DELETE FROM provider_catalogues WHERE fetched_at < ?
    OR show_id NOT IN (SELECT show_id FROM library_items)`)
    .run(importedAt - 36 * 60 * 60 * 1000);
  return { imported, staleDeleted };
}

async function getConvexClient(options) {
  const convexUrl = options.convexUrl ?? process.env.EXPO_PUBLIC_CONVEX_URL;
  const importToken = options.importToken ?? process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN;
  if (!convexUrl || !importToken) {
    throw new Error("Set EXPO_PUBLIC_CONVEX_URL and SCHEDULE_CONFIDENCE_IMPORT_TOKEN.");
  }
  const { ConvexHttpClient } = await import("convex/browser");
  const { makeFunctionReference } = await import("convex/server");
  return {
    client: new ConvexHttpClient(convexUrl),
    makeFunctionReference,
    importToken,
  };
}

async function seedDevCases(options) {
  const { client, makeFunctionReference, importToken } = await getConvexClient(options);
  return client.mutation(makeFunctionReference("scheduleConfidence:seedSyntheticDevCases"), {
    importToken,
    reset: options.reset ?? true,
  });
}

async function cleanupDevCases(options) {
  const { client, makeFunctionReference, importToken } = await getConvexClient(options);
  return client.mutation(makeFunctionReference("scheduleConfidence:cleanupSyntheticDevCases"), {
    importToken,
  });
}

async function snapshotDevCases(options) {
  const { client, makeFunctionReference, importToken } = await getConvexClient(options);
  return client.query(makeFunctionReference("scheduleConfidence:getSyntheticDevCaseState"), {
    importToken,
  });
}

async function diagnoseScheduleProjection(options) {
  const { client, makeFunctionReference, importToken } = await getConvexClient(options);
  const userId = options.userId;
  if (!userId) {
    throw new Error("Pass --user-id <Convex user id>.");
  }
  const todayKey = dateKeyFromValue(new Date(options.nowMs ?? Date.now()).toISOString());
  return client.query(
    makeFunctionReference("scheduleConfidence:getScheduleProjectionDiagnostics"),
    {
      importToken,
      userId,
      startDate: options.startDate ?? todayKey,
      endDate: options.endDate ?? addDaysToDateKey(todayKey, 21),
      ...(options.mediaFilter && options.mediaFilter !== "all"
        ? { mediaFilter: options.mediaFilter }
        : {}),
    }
  );
}

async function exportScheduleCacheWindowForProjection(clientBundle, windows) {
  const exportScheduleCacheWindow = clientBundle.makeFunctionReference(
    "scheduleConfidence:exportScheduleCacheWindow"
  );
  const rows = [];
  let cursor = null;
  do {
    const page = await clientBundle.client.query(exportScheduleCacheWindow, {
      importToken: clientBundle.importToken,
      startDate: windows.scheduleStartDate,
      endDate: windows.scheduleEndDate,
      paginationOpts: {
        cursor,
        numItems: 200,
      },
    });
    rows.push(...page.page);
    cursor = page.isDone ? null : page.continueCursor;
  } while (cursor);
  return rows;
}

async function applyScheduleProjections(db, options) {
  if (options.allowUnappliedDeltas !== true) {
    const pendingDeltas =
      db
        .prepare("SELECT COUNT(*) AS count FROM convex_deltas WHERE applied_at IS NULL")
        .get()?.count ?? 0;
    if (pendingDeltas > 0) {
      throw new Error(
        `Refusing to apply schedule projections with ${pendingDeltas} unapplied release deltas. ` +
          "Run apply-convex first, or pass --allow-unapplied-deltas only for an intentional rollback/test."
      );
    }
  }

  const clientBundle =
    options.client && options.makeFunctionReference && options.importToken
      ? {
          client: options.client,
          makeFunctionReference: options.makeFunctionReference,
          importToken: options.importToken,
        }
      : await getConvexClient(options);
  const projectionOptions = {
    ...options,
    generatedAt: options.generatedAt ?? Date.now(),
  };
  const windows = getScheduleProjectionWindows(projectionOptions);
  const scheduleCacheRows = await exportScheduleCacheWindowForProjection(
    clientBundle,
    windows
  );
  const projectionPayload = buildScheduleProjectionPayload(db, {
    generatedAt: projectionOptions.generatedAt,
    nowMs: projectionOptions.nowMs,
    scheduleStartDate: projectionOptions.scheduleStartDate,
    scheduleEndDate: projectionOptions.scheduleEndDate,
    countWindowStartDate: projectionOptions.countWindowStartDate,
    countWindowEndDate: projectionOptions.countWindowEndDate,
    scheduleCacheRows,
  });
  const replaceUserScheduleProjectionWindow = clientBundle.makeFunctionReference(
    "scheduleConfidence:replaceUserScheduleProjectionWindow"
  );
  const runId = options.runId ?? `projection-${projectionPayload.generatedAt}`;
  const results = [];
  const oversizedUser = projectionPayload.users.find(
    (user) => user.events.length > 1000 || user.counts.length > 1000
  );
  if (oversizedUser) {
    throw new Error(
      `Projection payload for user ${oversizedUser.userId} exceeds Convex apply limits: ` +
        `${oversizedUser.events.length} events, ${oversizedUser.counts.length} count rows.`
    );
  }

  for (const user of projectionPayload.users) {
    const result = await clientBundle.client.mutation(replaceUserScheduleProjectionWindow, {
      importToken: clientBundle.importToken,
      runId,
      generatedAt: projectionPayload.generatedAt,
      userId: user.userId,
      scheduleStartDate: projectionPayload.scheduleStartDate,
      scheduleEndDate: projectionPayload.scheduleEndDate,
      countWindowStartDate: projectionPayload.countWindowStartDate,
      countWindowEndDate: projectionPayload.countWindowEndDate,
      events: user.events,
      counts: user.counts,
    });
    results.push(result);
  }

  if (options.shadowDirectory) {
    try {
      const { captureSchedule } = await import("./catalogue-capture.mjs");
      captureSchedule(options.shadowDirectory, options.shadowExportTime, projectionPayload.users, options.supersededShowIds);
    } catch (error) {
      console.warn("Catalogue shadow schedule capture failed", error.code ?? error.name);
    }
  }
  return {
    runId,
    generatedAt: projectionPayload.generatedAt,
    scheduleStartDate: projectionPayload.scheduleStartDate,
    scheduleEndDate: projectionPayload.scheduleEndDate,
    countWindowStartDate: projectionPayload.countWindowStartDate,
    countWindowEndDate: projectionPayload.countWindowEndDate,
    metrics: projectionPayload.metrics,
    appliedUsers: results.length,
    totals: results.reduce(
      (sum, result) => {
        sum.deletedEvents += result.deletedEvents ?? 0;
        sum.deletedCounts += result.deletedCounts ?? 0;
        sum.deletedWindows += result.deletedWindows ?? 0;
        sum.insertedEvents += result.insertedEvents ?? 0;
        sum.insertedCounts += result.insertedCounts ?? 0;
        return sum;
      },
      {
        deletedEvents: 0,
        deletedCounts: 0,
        deletedWindows: 0,
        insertedEvents: 0,
        insertedCounts: 0,
      }
    ),
    results,
  };
}

// Structured errors survive Convex production redaction; generic exception
// messages do not. Keep correctness failures fatal and mark only committed pages.
async function applyReleaseDeltaBatches(deltas, { batchSize, applyBatch, onApplied = () => {} }) {
  const results = [];
  const apply = async (batch) => {
    let result;
    try {
      result = await applyBatch(batch);
    } catch (error) {
      const budgetExceeded = error?.data?.code === "SCHEDULE_CACHE_BATCH_BUDGET";
      const readLimitExceeded = /Too many bytes read|Too many documents read/i.test(String(error));
      if (batch.length <= 1 || (!budgetExceeded && !readLimitExceeded)) throw error;
      const middle = Math.ceil(batch.length / 2);
      await apply(batch.slice(0, middle));
      await apply(batch.slice(middle));
      return;
    }
    results.push(result);
    await onApplied(batch, result);
  };
  for (let index = 0; index < deltas.length; index += batchSize) {
    await apply(deltas.slice(index, index + batchSize));
  }
  return results;
}

function recordAppliedBatch(db, batch, result) {
  const superseded = new Set(result.supersededShowIds ?? []);
  const appliedAt = Date.now();
  const mark = db.prepare("UPDATE convex_deltas SET applied_at = ? WHERE canonical_key = ?");
  for (const delta of batch) {
    const key = convexDeltaStorageKey(delta.canonicalKey, delta.showId);
    if (superseded.has(delta.showId)) {
      // Discard this stale payload. Force a fresh comparison on the next
      // import even when the provider returns the same episode list.
      db.prepare("UPDATE release_facts SET checksum = '' WHERE canonical_key = ?").run(delta.canonicalKey);
      db.prepare("DELETE FROM convex_deltas WHERE canonical_key = ?").run(key);
    } else {
      mark.run(appliedAt, key);
    }
  }
}

async function applyConvex(deltaPath, options) {
  const convexUrl = options.convexUrl ?? process.env.EXPO_PUBLIC_CONVEX_URL;
  const importToken = options.importToken ?? process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN;
  if (!convexUrl || !importToken) {
    throw new Error("Set EXPO_PUBLIC_CONVEX_URL and SCHEDULE_CONFIDENCE_IMPORT_TOKEN.");
  }
  const payload = readJson(deltaPath);
  const { ConvexHttpClient } = await import("convex/browser");
  const { makeFunctionReference } = await import("convex/server");
  const client = new ConvexHttpClient(convexUrl);
  const applyReleaseDeltas = makeFunctionReference("scheduleConfidence:applyReleaseDeltas");
  const batchSize = options.batchSize ?? 25;
  const runId = options.runId ?? `local-${payload.generatedAt}`;
  const applyDeltas = (deltas, { generatedAt, markApplied } = {}) => applyReleaseDeltaBatches(deltas, {
    batchSize,
    applyBatch: (batch) => client.mutation(applyReleaseDeltas, {
      importToken, runId, generatedAt: generatedAt ?? payload.generatedAt, deltas: batch,
    }),
    onApplied: (batch, result) => {
      if (markApplied && options.db) recordAppliedBatch(options.db, batch, result);
    },
  });

  const results = await applyDeltas(payload.deltas, { markApplied: true });
  let scheduleCacheMaintenance = {
    exportedRows: 0,
    deltas: 0,
    batches: 0,
  };
  if (options.db && options.applyScheduleCacheMaintenance !== false) {
    try {
      const clientBundle = { client, makeFunctionReference, importToken };
      const windows = getScheduleProjectionWindows({
        ...options,
        generatedAt: Date.now(),
      });
      const scheduleCacheRows = await exportScheduleCacheWindowForProjection(
        clientBundle,
        windows
      );
      const scheduleCacheDeltas = [
        ...buildFreshCatalogueCachePrunes(options.db, scheduleCacheRows),
        ...await buildScheduleCacheProviderMaintenanceDeltas(scheduleCacheRows, {
          generatedAt: Date.now(),
        }),
      ];
      const scheduleCacheResults = await applyDeltas(scheduleCacheDeltas, {
        generatedAt: Date.now(),
        markApplied: false,
      });
      results.push(...scheduleCacheResults);
      scheduleCacheMaintenance = {
        exportedRows: scheduleCacheRows.length,
        deltas: scheduleCacheDeltas.length,
        batches: scheduleCacheResults.length,
      };
    } catch (error) {
      scheduleCacheMaintenance = {
        ...scheduleCacheMaintenance,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const totals = results.reduce(
    (sum, result) => {
      for (const key of [
        "scanned",
        "matchedShows",
        "missingShows",
        "patchedShows",
        "patchedUserShows",
        "patchedFeedProjections",
        "resumedCompletedShows",
        "resumedAutoPausedShows",
        "clearedStaleEpisodeSignals",
        "repairedStaleProjections",
        "scheduleCacheRowsUpdated",
        "scheduleCacheRowsSkipped",
        "scheduleCacheBucketsRead",
        "scheduleCacheBytesRead",
        "scheduleCacheBucketsWritten",
        "scheduleCacheBytesWritten",
        "scheduleCacheIndexRowsRead",
        "scheduleCacheIndexBytesRead",
        "skippedTitleFallback",
        "skippedUnchangedShows",
        "skippedUnchangedUserShows",
        "skippedUnchangedFeedProjections",
      ]) {
        sum[key] = (sum[key] ?? 0) + (result[key] ?? 0);
      }
      return sum;
    },
    {
      exportedItems: payload.deltas.length,
      changedDeltas: payload.metrics?.changedDeltas ?? payload.deltas.length,
      scheduleCacheMaintenanceDeltas: scheduleCacheMaintenance.deltas,
      payloadBytes:
        payload.metrics?.payloadBytes ??
        Buffer.byteLength(JSON.stringify(payload.deltas), "utf8"),
    }
  );
  const scheduleProjections =
    options.applyScheduleProjections === false || !options.db
      ? null
      : await applyScheduleProjections(options.db, {
          shadowDirectory: options.shadowDirectory,
          shadowExportTime: payload.generatedAt,
          supersededShowIds: results.flatMap(result => result.supersededShowIds ?? []),
          client,
          makeFunctionReference,
          importToken,
          runId,
          generatedAt: Date.now(),
        });
  return {
    batches: results.length,
    totals,
    scheduleCacheMaintenance,
    scheduleProjections,
    results,
  };
}

function parseJsonField(value, fallback = null) {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function toIso(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value).toISOString()
    : null;
}

function readDashboardData(db) {
  initDb(db);
  const latestRun =
    db.prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT 1").get() ?? null;
  const issues = db
    .prepare(`
      SELECT
        audit_issues.*,
        issue_resolutions.status AS resolution_status,
        issue_resolutions.note AS resolution_note,
        issue_resolutions.tmdb_id AS resolution_tmdb_id,
        issue_resolutions.tvmaze_id AS resolution_tvmaze_id,
        issue_resolutions.anilist_id AS resolution_anilist_id,
        issue_resolutions.mal_id AS resolution_mal_id,
        issue_resolutions.imdb_id AS resolution_imdb_id,
        issue_resolutions.updated_at AS resolution_updated_at
      FROM audit_issues
      LEFT JOIN issue_resolutions ON issue_resolutions.issue_key = audit_issues.issue_key
      ORDER BY
        CASE audit_issues.severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
        audit_issues.issue_type,
        audit_issues.title
    `)
    .all()
    .map((issue) => ({
      id: issue.id,
      runId: issue.run_id,
      issueKey: issue.issue_key,
      canonicalKey: issue.canonical_key,
      showId: issue.show_id,
      title: issue.title,
      mediaType: issue.media_type,
      issueType: issue.issue_type,
      severity: issue.severity,
      details: parseJsonField(issue.details_json, {}),
      createdAt: issue.created_at,
      createdAtIso: toIso(issue.created_at),
      resolution: issue.resolution_status
        ? {
            status: issue.resolution_status,
            note: issue.resolution_note,
            updatedAt: issue.resolution_updated_at,
            updatedAtIso: toIso(issue.resolution_updated_at),
            providerIds: compactProviderIds({
              tmdbId: issue.resolution_tmdb_id,
              tvmazeId: issue.resolution_tvmaze_id,
              anilistId: issue.resolution_anilist_id,
              malId: issue.resolution_mal_id,
              imdbId: issue.resolution_imdb_id,
            }),
          }
        : null,
      candidateEvents: db
        .prepare(
          `SELECT * FROM provider_events
           WHERE media_type = ? AND normalized_title = ?
           ORDER BY air_timestamp DESC
           LIMIT 8`
        )
        .all(issue.media_type, normalizeTitle(issue.title))
        .map((event) => ({
          id: event.id,
          sourceProvider: event.source_provider,
          providerShowId: event.provider_show_id,
          title: event.title,
          region: event.region,
          seasonNumber: event.season_number,
          episodeNumber: event.episode_number,
          name: event.name,
          airDate: event.air_date,
          providerIds: compactProviderIds({
            tmdbId: event.tmdb_id,
            tvmazeId: event.tvmaze_id,
            anilistId: event.anilist_id,
            malId: event.mal_id,
            imdbId: event.imdb_id,
          }),
        })),
    }));

  const releaseFacts = db
    .prepare(
      `SELECT * FROM release_facts
       ORDER BY
         CASE match_confidence WHEN 'direct_id' THEN 2 WHEN 'bridged_id' THEN 1 ELSE 0 END,
         title`
    )
    .all()
    .map((fact) => ({
      canonicalKey: fact.canonical_key,
      showId: fact.show_id,
      title: fact.title,
      mediaType: fact.media_type,
      providerIds: parseJsonField(fact.provider_ids_json, {}),
      matchConfidence: fact.match_confidence,
      releaseState: fact.release_state,
      releasedEpisodes: fact.released_episodes,
      totalEpisodes: fact.total_episodes,
      latestReleased: parseJsonField(fact.latest_released_json),
      nextScheduled: parseJsonField(fact.next_scheduled_json),
      sourceProvider: fact.source_provider,
      reconciledAt: fact.reconciled_at,
      reconciledAtIso: toIso(fact.reconciled_at),
    }));

  const manualLinks = db
    .prepare("SELECT * FROM manual_provider_links ORDER BY updated_at DESC, title LIMIT 200")
    .all()
    .map((link) => ({
      showId: link.show_id,
      title: link.title,
      mediaType: link.media_type,
      providerIds: compactProviderIds({
        tmdbId: link.tmdb_id,
        tvmazeId: link.tvmaze_id,
        anilistId: link.anilist_id,
        malId: link.mal_id,
        imdbId: link.imdb_id,
      }),
      note: link.note,
      updatedAt: link.updated_at,
      updatedAtIso: toIso(link.updated_at),
    }));

  const runs = db
    .prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT 20")
    .all()
    .map((run) => ({
      id: run.id,
      mode: run.mode,
      startedAt: run.started_at,
      startedAtIso: toIso(run.started_at),
      finishedAt: run.finished_at,
      finishedAtIso: toIso(run.finished_at),
      scannedItems: run.scanned_items,
      changedFacts: run.changed_facts,
      auditIssues: run.audit_issues,
      summary: parseJsonField(run.summary_json, {}),
    }));

  const unresolvedIssues = issues.filter(
    (issue) => !["fixed", "ignored"].includes(issue.resolution?.status ?? "")
  );
  const issueCounts = unresolvedIssues.reduce(
    (counts, issue) => {
      counts.total += 1;
      counts.byType[issue.issueType] = (counts.byType[issue.issueType] ?? 0) + 1;
      counts.bySeverity[issue.severity] = (counts.bySeverity[issue.severity] ?? 0) + 1;
      return counts;
    },
    { total: 0, byType: {}, bySeverity: {} }
  );

  return {
    generatedAt: Date.now(),
    latestRun: latestRun
      ? {
          id: latestRun.id,
          mode: latestRun.mode,
          startedAt: latestRun.started_at,
          startedAtIso: toIso(latestRun.started_at),
          finishedAt: latestRun.finished_at,
          finishedAtIso: toIso(latestRun.finished_at),
          scannedItems: latestRun.scanned_items,
          changedFacts: latestRun.changed_facts,
          auditIssues: latestRun.audit_issues,
          summary: parseJsonField(latestRun.summary_json, {}),
        }
      : null,
    issueCounts,
    issues,
    lowConfidenceFacts: releaseFacts.filter((fact) => fact.matchConfidence !== "direct_id"),
    releaseFacts,
    manualLinks,
    runs,
    totals: {
      releaseFacts: releaseFacts.length,
      deltas: db.prepare("SELECT COUNT(*) AS count FROM convex_deltas").get().count,
      providerEvents: db.prepare("SELECT COUNT(*) AS count FROM provider_events").get().count,
      libraryItems: db.prepare("SELECT COUNT(*) AS count FROM library_items").get().count,
    },
  };
}

async function readRequestJson(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(`${JSON.stringify(payload, null, 2)}\n`);
}

function sendText(response, statusCode, body, contentType = "text/plain; charset=utf-8") {
  response.writeHead(statusCode, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function upsertIssueResolution(db, issueKey, payload) {
  const providerIds = providerIdsFromRecord(payload.providerIds ?? payload);
  const hasManualProvider =
    providerIds.tmdbId !== null ||
    providerIds.tvmazeId !== null ||
    providerIds.anilistId !== null ||
    providerIds.malId !== null ||
    providerIds.imdbId !== null;
  let status = stringOrNull(payload.status) ?? "needs_provider";
  if (hasManualProvider && status === "needs_provider") {
    status = "manual_link";
  }
  const allowedStatuses = new Set(["open", "needs_provider", "manual_link", "fixed", "ignored"]);
  if (!allowedStatuses.has(status)) {
    throw new Error(`Unsupported status: ${status}`);
  }
  const now = Date.now();
  db.prepare(`
    INSERT INTO issue_resolutions (
      issue_key, status, note, tmdb_id, tvmaze_id, anilist_id, mal_id, imdb_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(issue_key) DO UPDATE SET
      status = excluded.status,
      note = excluded.note,
      tmdb_id = excluded.tmdb_id,
      tvmaze_id = excluded.tvmaze_id,
      anilist_id = excluded.anilist_id,
      mal_id = excluded.mal_id,
      imdb_id = excluded.imdb_id,
      updated_at = excluded.updated_at
  `).run(
    issueKey,
    status,
    stringOrNull(payload.note),
    providerIds.tmdbId,
    providerIds.tvmazeId,
    providerIds.anilistId,
    providerIds.malId,
    providerIds.imdbId,
    now
  );

  let manualLink = null;
  if (hasManualProvider && payload.showId) {
    manualLink = upsertManualProviderLink(db, {
      showId: payload.showId,
      title: payload.title,
      mediaType: payload.mediaType,
      note: payload.note,
      ...providerIds,
    });
  }

  return { issueKey, status, updatedAt: now, manualLink };
}

async function startDashboard(dbPath, options = {}) {
  const host = String(options.host ?? "127.0.0.1");
  const port = Number(options.port ?? 8787);
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);
      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        sendText(response, 200, readFileSync(dashboardHtmlPath, "utf8"), "text/html; charset=utf-8");
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/dashboard") {
        const db = openDb(dbPath);
        try {
          sendJson(response, 200, readDashboardData(db));
        } finally {
          db.close();
        }
        return;
      }
      const issueResolutionMatch = url.pathname.match(/^\/api\/issues\/([^/]+)\/resolution$/);
      if (request.method === "POST" && issueResolutionMatch) {
        const db = openDb(dbPath);
        try {
          const payload = await readRequestJson(request);
          const result = upsertIssueResolution(
            db,
            decodeURIComponent(issueResolutionMatch[1]),
            payload
          );
          sendJson(response, 200, { ok: true, result, dashboard: readDashboardData(db) });
        } finally {
          db.close();
        }
        return;
      }
      sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      sendJson(response, 500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  console.log(`Schedule confidence dashboard: http://${host}:${port}`);
}

function resetReconciliationTables(db) {
  db.exec(`
    DELETE FROM library_items;
    DELETE FROM provider_events;
    DELETE FROM provider_catalogues;
    DELETE FROM release_facts;
    DELETE FROM convex_deltas;
    DELETE FROM audit_issues;
    DELETE FROM runs;
  `);
}

function getSnapshotRow(snapshot, titleSuffix) {
  return snapshot.rows.find((row) => row.title === `${syntheticPrefix} ${titleSuffix}`);
}

function hasScheduleEntry(row, date, mediaType, episodeNumber) {
  return row?.scheduleCacheEntries?.some(
    (entry) =>
      entry.date === date &&
      entry.mediaType === mediaType &&
      entry.episodeNumber === episodeNumber
  );
}

function firstProjection(row) {
  return row?.projections?.[0] ?? null;
}

function firstUserShow(row) {
  return row?.userShows?.[0] ?? null;
}

function aggregateApplyResults(applyResult) {
  return applyResult.results.reduce(
    (totals, result) => {
      for (const key of Object.keys(totals)) {
        totals[key] += result[key] ?? 0;
      }
      return totals;
    },
    {
      scanned: 0,
      matchedShows: 0,
      missingShows: 0,
      patchedShows: 0,
      patchedUserShows: 0,
      patchedFeedProjections: 0,
      resumedCompletedShows: 0,
      clearedStaleEpisodeSignals: 0,
      repairedStaleProjections: 0,
      scheduleCacheRowsUpdated: 0,
      scheduleCacheRowsSkipped: 0,
      skippedTitleFallback: 0,
      skippedUnchangedShows: 0,
      skippedUnchangedUserShows: 0,
      skippedUnchangedFeedProjections: 0,
    }
  );
}

function validateDevWorkflowResults({
  beforeSnapshot,
  afterSnapshot,
  auditPath,
  deltaPath,
  importResult,
  reconcileSummary,
  applyResult,
}) {
  const audit = readJson(auditPath);
  const exportedDeltas = readJson(deltaPath).deltas;
  const applyTotals = aggregateApplyResults(applyResult);

  const direct = getSnapshotRow(afterSnapshot, "Direct Provider Match");
  const bridged = getSnapshotRow(afterSnapshot, "Bridged Provider Match");
  const global = getSnapshotRow(afterSnapshot, "Global Web Release");
  const future = getSnapshotRow(afterSnapshot, "Future Anime");
  const staleFutureSignalBefore = getSnapshotRow(beforeSnapshot, "Stale Future Signal Clear");
  const staleFutureSignalAfter = getSnapshotRow(afterSnapshot, "Stale Future Signal Clear");
  const completed = getSnapshotRow(afterSnapshot, "Completed Old Show Returns");
  const missingProvider = getSnapshotRow(afterSnapshot, "Missing Provider Link");
  const titleFallback = getSnapshotRow(afterSnapshot, "Title Fallback Only");
  const conflict = getSnapshotRow(afterSnapshot, "Conflicting Provider Audit");
  const futureSeasonTotal = getSnapshotRow(afterSnapshot, "Future Season Total Trap");
  const sparseOldTotal = getSnapshotRow(afterSnapshot, "Sparse Old Total Trap");
  const postWatchCountDrift = getSnapshotRow(afterSnapshot, "Post Watch Count Drift");
  const staleProjectionBefore = getSnapshotRow(beforeSnapshot, "Stale Projection Repair");
  const staleProjectionAfter = getSnapshotRow(afterSnapshot, "Stale Projection Repair");

  assertValidation(beforeSnapshot.count === 10 && afterSnapshot.count === 10, "Synthetic dev snapshot count changed.", {
    before: beforeSnapshot.count,
    after: afterSnapshot.count,
  });
  assertValidation(importResult.imported >= 9, "Dev Convex import did not include synthetic rows.", importResult);
  assertValidation(
    reconcileSummary.scannedItems === importResult.imported &&
      reconcileSummary.changedFacts > 0 &&
      reconcileSummary.deltas > 0,
    "Dev reconciliation did not scan imported rows and emit compact deltas.",
    { importResult, reconcileSummary }
  );
  assertValidation(
    exportedDeltas.length === reconcileSummary.deltas &&
      exportedDeltas.every((delta) => !("simulatedProjection" in delta)),
    "Exported dev deltas are missing or include local-only simulated projection data.",
    { exportedDeltas: exportedDeltas.length, reconcileSummary }
  );

  assertValidation(
    direct?.releasedEpisodes === 5 &&
      direct.totalEpisodes === 5 &&
      firstProjection(direct)?.remainingEpisodes === 1 &&
      typeof firstUserShow(direct)?.newEpisodeSignalAt === "number",
    "Direct provider-ID dev case did not become available-now with one unwatched episode."
  );
  assertValidation(
    bridged?.providerIds?.tvmazeId === 992002 &&
      bridged.totalEpisodes === 3 &&
      hasScheduleEntry(bridged, "2026-05-15", "tv", 3),
    "Bridged provider-ID dev case did not bridge by IMDb and write the upcoming schedule row."
  );
  assertValidation(
    global?.releasedEpisodes === 8 &&
      firstProjection(global)?.remainingEpisodes === 1 &&
      typeof firstUserShow(global)?.newEpisodeSignalAt === "number",
    "Global non-US dev case did not surface as available-now."
  );
  assertValidation(
    future?.releasedEpisodes === 10 &&
      firstProjection(future)?.remainingEpisodes === 0 &&
      firstUserShow(future)?.newEpisodeSignalAt === null &&
      hasScheduleEntry(future, "2026-05-20", "anime", 11) &&
      !hasScheduleEntry(future, "2026-05-15", "anime", 11),
    "Future episode dev case did not move the schedule row without available-now attention."
  );
  assertValidation(
    firstProjection(staleFutureSignalBefore)?.remainingEpisodes === 0 &&
      typeof firstUserShow(staleFutureSignalBefore)?.newEpisodeSignalAt === "number" &&
      hasScheduleEntry(staleFutureSignalBefore, "2026-05-16", "anime", 1202) &&
      hasScheduleEntry(staleFutureSignalBefore, "2026-05-23", "anime", 1203) &&
      staleFutureSignalAfter?.releasedEpisodes === 1201 &&
      firstProjection(staleFutureSignalAfter)?.remainingEpisodes === 0 &&
      firstUserShow(staleFutureSignalAfter)?.newEpisodeSignalAt === null &&
      firstProjection(staleFutureSignalAfter)?.newEpisodeSignalAt === null &&
      !hasScheduleEntry(staleFutureSignalAfter, "2026-05-16", "anime", 1202) &&
      !hasScheduleEntry(staleFutureSignalAfter, "2026-05-23", "anime", 1203) &&
      hasScheduleEntry(staleFutureSignalAfter, "2026-05-30", "tv", 1202) &&
      applyTotals.clearedStaleEpisodeSignals >= 1,
    "Stale future signal dev case did not clear old Home attention while preserving the future schedule row."
  );
  assertValidation(
    firstUserShow(completed)?.status === "watching" &&
      firstUserShow(completed)?.completedAt === null &&
      firstProjection(completed)?.remainingEpisodes === 1 &&
      applyTotals.resumedCompletedShows >= 1,
    "Completed old show did not resurface through the compact delta apply."
  );
  assertValidation(
    missingProvider?.providerIds?.tmdbId === null &&
      audit.issues.some(
        (issue) =>
          issue.title === `${syntheticPrefix} Missing Provider Link` &&
          issue.issueType === "missing_provider_link"
      ),
    "Missing provider link was not preserved as an audit issue."
  );
  assertValidation(
    titleFallback?.releasedEpisodes === 2 &&
      applyTotals.skippedTitleFallback >= 1 &&
      audit.issues.some(
        (issue) =>
          issue.title === `${syntheticPrefix} Title Fallback Only` &&
          issue.issueType === "title_fallback_match"
      ),
    "Title-only fallback was not low-confidence/audited/skipped by Convex apply."
  );
  assertValidation(
    conflict?.releasedEpisodes === 4 &&
      audit.issues.some(
        (issue) =>
          issue.title === `${syntheticPrefix} Conflicting Provider Audit` &&
          issue.issueType === "conflicting_provider_ids"
      ),
    "Conflicting provider dev case did not emit an audit issue."
  );
  assertValidation(
    futureSeasonTotal?.releasedEpisodes === 18 &&
      futureSeasonTotal.totalEpisodes === 26 &&
      firstProjection(futureSeasonTotal)?.remainingEpisodes === 0 &&
      hasScheduleEntry(futureSeasonTotal, "2026-06-01", "tv", 1),
    "Future season total was incorrectly treated as released watchlist work."
  );
  assertValidation(
    sparseOldTotal?.releasedEpisodes === 220 &&
      sparseOldTotal.totalEpisodes === 378 &&
      firstProjection(sparseOldTotal)?.remainingEpisodes === 0,
    "Sparse old provider history incorrectly trusted a mismatched total episode count."
  );
  assertValidation(
    postWatchCountDrift?.releasedEpisodes === 2 &&
      postWatchCountDrift.totalEpisodes === 3 &&
      firstProjection(postWatchCountDrift)?.remainingEpisodes === 0,
    "Post-watch provider count drift incorrectly kept the watchlist row active."
  );
  assertValidation(
    firstProjection(staleProjectionBefore)?.remainingEpisodes === 0 &&
      firstProjection(staleProjectionAfter)?.remainingEpisodes === 1 &&
      typeof firstProjection(staleProjectionAfter)?.newEpisodeSignalAt === "number",
    "Stale Convex projection was not repaired by the delta workflow."
  );

  return {
    checks: 17,
    imported: importResult.imported,
    reconciled: reconcileSummary.scannedItems,
    deltas: reconcileSummary.deltas,
    auditIssues: audit.issueCount,
    applyTotals,
  };
}

async function runDevWorkflow(db, options) {
  const deltaPath = options.deltaPath ?? defaultDevDeltaPath;
  const auditPath = options.auditPath ?? defaultDevAuditPath;
  const beforePath = options.beforePath ?? defaultDevBeforePath;
  const afterPath = options.afterPath ?? defaultDevAfterPath;
  const reportPath = options.reportPath ?? defaultDevWorkflowReportPath;

  const seededDev = await seedDevCases(options);
  const beforeSnapshot = await snapshotDevCases(options);
  writeJson(beforePath, beforeSnapshot);

  resetReconciliationTables(db);
  const importResult = await importConvex(db, options);
  const seededProviderEvents = seedSyntheticProviderEvents(db);
  const reconcileSummary = await reconcile(db, {
    fetchProviders: options.fetchProviders ?? true,
    mode: options.fetchProviders === false ? "dev-local" : "dev-providers",
  });
  const exported = exportDeltas(db, deltaPath);
  const audited = auditReport(db, auditPath);
  const applyResult = await applyConvex(deltaPath, { ...options, db });
  const afterSnapshot = await snapshotDevCases(options);
  writeJson(afterPath, afterSnapshot);

  const validated = validateDevWorkflowResults({
    beforeSnapshot,
    afterSnapshot,
    auditPath,
    deltaPath,
    importResult,
    reconcileSummary,
    applyResult,
  });

  const report = {
    generatedAt: Date.now(),
    paths: {
      deltaPath,
      auditPath,
      beforePath,
      afterPath,
      reportPath,
    },
    seededDev,
    importResult,
    seededProviderEvents,
    reconcileSummary,
    exported,
    audited,
    applyResult: {
      batches: applyResult.batches,
      totals: validated.applyTotals,
      scheduleProjections: applyResult.scheduleProjections,
    },
    validated,
  };
  writeJson(reportPath, report);
  return report;
}

function assertValidation(condition, message, details = {}) {
  if (!condition) {
    const error = new Error(message);
    error.details = details;
    throw error;
  }
}

async function validateTmdbAuthFallback() {
  let bearerAttempts = 0;
  let apiKeyAttempts = 0;
  const result = await fetchTmdbDetails(
    {
      tmdb_id: 30983,
      media_type: "tv",
      title: "TMDB Fallback Show",
      imdb_id: null,
    },
    fixtureNowMs,
    {
      authCandidates: [
        { headers: { Authorization: "Bearer invalid" }, apiKey: null },
        { headers: {}, apiKey: "valid-key" },
      ],
      fetchJson: async (url, options = {}) => {
        if (options.headers?.Authorization) {
          bearerAttempts += 1;
          throw new Error("401 Unauthorized: invalid bearer");
        }
        apiKeyAttempts += 1;
        const urlText = String(url);
        if (urlText.includes("/season/1")) {
          return {
            season_number: 1,
            episodes: [
              {
                season_number: 1,
                episode_number: 1,
                air_date: "2026-05-01",
                name: "Episode 1",
              },
              {
                season_number: 1,
                episode_number: 2,
                air_date: "2026-05-20",
                name: "Episode 2",
              },
            ],
          };
        }
        return {
          name: "TMDB Fallback Show",
          external_ids: { imdb_id: "ttfallback" },
          number_of_episodes: 2,
          seasons: [{ season_number: 1, episode_count: 2 }],
          last_episode_to_air: {
            season_number: 1,
            episode_number: 1,
            air_date: "2026-05-01",
            name: "Episode 1",
          },
          next_episode_to_air: {
            season_number: 1,
            episode_number: 2,
            air_date: "2026-05-20",
            name: "Episode 2",
          },
        };
      },
    }
  );

  const nextEvent = result.events.find((event) => event.episodeNumber === 2);
  assertValidation(
    bearerAttempts === 1 &&
      apiKeyAttempts === 2 &&
      result.metadata?.releasedEpisodes === 1 &&
      result.metadata?.totalEpisodes === 2 &&
      Boolean(nextEvent),
    "TMDB auth fallback should retry API-key auth after a bearer auth failure.",
    { bearerAttempts, apiKeyAttempts, result }
  );

  return { bearerAttempts, apiKeyAttempts };
}

async function validateProviderFetchTimeout() {
  let abortSeen = false;
  try {
    await fetchJson("https://provider.invalid/hangs?api_key=secret", {
      timeoutMs: 5,
      fetchImpl: (_url, options = {}) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => {
              abortSeen = true;
              reject(options.signal.reason ?? new Error("aborted"));
            },
            { once: true }
          );
        }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assertValidation(
      abortSeen &&
        message.includes("Provider request timed out after 5ms") &&
        !message.includes("secret"),
      "Provider fetch timeout should abort hung requests and redact API keys.",
      { abortSeen, message }
    );
    return { abortSeen };
  }

  throw new Error("Provider fetch timeout validation did not throw.");
}

async function validateFixtureResults(db, summary, deltaPath = defaultDeltaPath) {
  const facts = new Map(
    db
      .prepare("SELECT * FROM release_facts")
      .all()
      .map((row) => [row.show_id, row])
  );
  const issues = db.prepare("SELECT * FROM audit_issues").all();
  const deltas = db
    .prepare("SELECT payload_json FROM convex_deltas")
    .all()
    .map((row) => JSON.parse(row.payload_json));
  const byShowId = new Map(deltas.map((delta) => [delta.simulatedProjection.showId, delta]));
  const exportedDeltas = readJson(deltaPath).deltas;
  const projectionPayload = buildScheduleProjectionPayload(db, {
    nowMs: fixtureNowMs,
    generatedAt: fixtureNowMs,
  });
  const legacyProjectionPayload = buildLegacyScheduleProjectionPayload(db, {
    nowMs: fixtureNowMs,
    generatedAt: fixtureNowMs,
  });
  const projectionParity = compareProjectionParity(
    projectionPayload,
    legacyProjectionPayload
  );
  const fixtureUserProjection = projectionPayload.users.find((user) => user.userId === "fixture-user");
  const tmdbAuthFallback = await validateTmdbAuthFallback();
  const providerFetchTimeout = await validateProviderFetchTimeout();
  const staleAniListCacheDeltas =
    buildScheduleCacheProviderMaintenanceDeltasFromMedia(
      [
        {
          date: "2026-05-27",
          mediaType: "anime",
          episodes: JSON.stringify([
            {
              showId: "anilist:173172",
              normalizedTitle: "providercachealiasseason2",
              episode: {
                seasonNumber: 1,
                episodeNumber: 11,
                name: "Episode 11",
                airDate: "2026-05-27T14:00:00.000Z",
              },
            },
          ]),
        },
        {
          date: "2026-06-03",
          mediaType: "anime",
          episodes: JSON.stringify([
            {
              showId: "anilist:173172",
              normalizedTitle: "providercachealiasseason2",
              episode: {
                seasonNumber: 1,
                episodeNumber: 12,
                name: "Episode 12",
                airDate: "2026-06-03T14:00:00.000Z",
              },
            },
          ]),
        },
      ],
      new Map([
        [
          173172,
          {
            id: 173172,
            idMal: 57779,
            title: {
              english: "Provider Cache Alias Season 2",
              romaji: "Provider Cache Alias Season 2",
            },
            episodes: 11,
            status: "FINISHED",
            endDate: { year: 2026, month: 5, day: 27 },
          },
        ],
      ]),
      { generatedAt: fixtureNowMs }
    );

  assertValidation(
    facts.get("show-direct")?.match_confidence === "direct_id",
    "Direct provider-ID match did not reconcile as direct_id."
  );
  assertValidation(
    facts.get("show-bridged")?.match_confidence === "bridged_id",
    "Bridged provider-ID match did not reconcile as bridged_id."
  );
  assertValidation(
    facts.get("show-global")?.release_state === "available_now",
    "Global non-US release did not become available_now."
  );
  assertValidation(
    facts.get("show-future")?.release_state === "upcoming" &&
      Boolean(facts.get("show-future")?.next_scheduled_json),
    "Future scheduled anime was not represented as upcoming with a next episode."
  );
  assertValidation(
    byShowId.get("show-completed")?.simulatedProjection.status === "watching" &&
      byShowId.get("show-completed")?.simulatedProjection.hasHomeAttention === true,
    "Completed show with new released content did not re-enter Home attention."
  );
  assertValidation(
    issues.some((issue) => issue.show_id === "show-missing-provider" && issue.issue_type === "missing_provider_link"),
    "Missing provider link was not emitted as an audit issue."
  );
  assertValidation(
    !issues.some((issue) =>
      ["show-static-completed-missing-provider", "show-static-planned-finished-anime"].includes(issue.show_id)
    ) && summary.skippedStaticMissingProviders >= 2,
    "Static fully released library rows should not be missing-provider errors.",
    { issues, summary }
  );
  assertValidation(
    issues.some((issue) => issue.show_id === "show-title-fallback" && issue.issue_type === "title_fallback_match") &&
      facts.get("show-title-fallback")?.match_confidence === "title_fallback",
    "Title fallback was not marked low-confidence and auditable."
  );
  assertValidation(
    byShowId.get("show-future")?.simulatedProjection.hasUpcomingSchedule === true &&
      byShowId.get("show-future")?.simulatedProjection.hasHomeAttention === false,
    "Future scheduled episode was not distinguished from available-now attention."
  );
  assertValidation(
    facts.get("show-terminal-ended-total")?.released_episodes === 44 &&
      facts.get("show-terminal-ended-total")?.total_episodes === 44 &&
      byShowId.get("show-terminal-ended-total")?.simulatedProjection.remainingEpisodes === 40 &&
      byShowId.get("show-terminal-ended-total")?.simulatedProjection.hasHomeAttention === true,
    "Terminal ended shows with a trusted total should not be capped to watched progress by sparse old events.",
    {
      fact: facts.get("show-terminal-ended-total"),
      delta: byShowId.get("show-terminal-ended-total"),
    }
  );
  assertValidation(
    facts.get("show-terminal-positive-released-caught-up")?.released_episodes === 161 &&
      // ADR-0054 also caps the terminal catalogue to exact provider evidence.
      facts.get("show-terminal-positive-released-caught-up")?.total_episodes === 161 &&
      byShowId.get("show-terminal-positive-released-caught-up")?.simulatedProjection.remainingEpisodes === 0 &&
      byShowId.get("show-terminal-positive-released-caught-up")?.simulatedProjection.hasHomeAttention === false,
    "Terminal rows with a positive released/watchable count should not use inflated raw totals as Home backlog.",
    {
      fact: facts.get("show-terminal-positive-released-caught-up"),
      delta: byShowId.get("show-terminal-positive-released-caught-up"),
    }
  );
  assertValidation(
    byShowId.get("show-stale-signal-break")?.clearStaleEpisodeSignal === true &&
      byShowId.get("show-stale-signal-break")?.simulatedProjection.remainingEpisodes === 0 &&
      byShowId.get("show-stale-signal-break")?.simulatedProjection.hasUpcomingSchedule === true,
    "Stale episode signal break case did not emit a targeted stale-signal clearing delta."
  );
  const providerDateConflictFact = facts.get("show-provider-date-conflict");
  const providerDateConflictLatest = providerDateConflictFact?.latest_released_json
    ? JSON.parse(providerDateConflictFact.latest_released_json)
    : null;
  assertValidation(
    providerDateConflictFact?.release_state === "available_now" &&
      providerDateConflictLatest?.airDate === "2026-05-13T12:00:00.000Z" &&
      byShowId.get("show-provider-date-conflict")?.simulatedProjection.remainingEpisodes === 1 &&
      byShowId.get("show-provider-date-conflict")?.simulatedProjection.hasHomeAttention === true &&
      issues.some(
        (issue) =>
          issue.show_id === "show-provider-date-conflict" &&
          issue.issue_type === "provider_release_date_conflict"
      ),
    "Provider date conflict should prefer the released same-number row for release availability.",
    { providerDateConflictFact, providerDateConflictLatest }
  );
  assertValidation(
    summary.changedFacts >= 7 && summary.deltas >= 7,
    "Reconciliation did not produce the expected compact facts/deltas.",
    summary
  );
  assertValidation(
    exportedDeltas.every((delta) => !("simulatedProjection" in delta) && "showId" in delta),
    "Exported Convex deltas should omit local simulation state and retain exact show identity."
  );
  const aggregateRepairDb = openDb(":memory:");
  initDb(aggregateRepairDb);
  storeFactAndDelta(
    aggregateRepairDb,
    {
      canonicalKey: "tmdb:tv:13916",
      showId: "show-death-note-aggregate-drift",
      title: "Death Note Aggregate Drift",
      mediaType: "tv",
      providerIds: { tmdbId: 13916 },
      matchConfidence: "direct_id",
      releaseState: "caught_up",
      releasedEpisodes: 37,
      totalEpisodes: 37,
      reconciledAt: fixtureNowMs,
    },
    {
      show_id: "show-death-note-aggregate-drift",
      status: "watching",
      watched_episodes_count: 11,
      watched_episode_anchors_json: JSON.stringify(
        Array.from({ length: 37 }, (_, index) => ({ season: 1, episode: index + 1 }))
      ),
      projection_needs_repair: 1,
    },
    fixtureNowMs
  );
  storeFactAndDelta(
    aggregateRepairDb,
    {
      canonicalKey: "tmdb:tv:13916",
      showId: "show-death-note-aggregate-drift",
      title: "Death Note Aggregate Drift",
      mediaType: "tv",
      providerIds: { tmdbId: 13916 },
      matchConfidence: "direct_id",
      releaseState: "caught_up",
      releasedEpisodes: 37,
      totalEpisodes: 37,
      reconciledAt: fixtureNowMs + 1,
    },
    {
      show_id: "show-death-note-aggregate-drift",
      status: "completed",
      watched_episodes_count: 37,
      watched_episode_anchors_json: JSON.stringify(
        Array.from({ length: 37 }, (_, index) => ({ season: 1, episode: index + 1 }))
      ),
      projection_needs_repair: 0,
    },
    fixtureNowMs + 1
  );
  const aggregateRepairPayload = JSON.parse(
    aggregateRepairDb
      .prepare("SELECT payload_json FROM convex_deltas WHERE canonical_key = ?")
      .get(
        convexDeltaStorageKey(
          "tmdb:tv:13916",
          "show-death-note-aggregate-drift"
        )
      ).payload_json
  );
  aggregateRepairDb.close();
  assertValidation(
    aggregateRepairPayload.showId === "show-death-note-aggregate-drift" &&
      aggregateRepairPayload.trackingAggregateRepair === true &&
      aggregateRepairPayload.feedProjectionRepair === true,
    "A later healthy user row should not overwrite targeted aggregate and feed repair evidence.",
    { aggregateRepairPayload }
  );
  assertValidation(
    shouldUseTerminalTmdbMetadata(
      {
        show_status: "ended",
        watched_episodes_count: 87,
        remaining_episodes: 0,
      },
      {
        releasedEpisodes: 87,
        totalEpisodes: 87,
        completeRegularSeasonHydration: false,
      }
    ),
    "A caught-up terminal TMDB catalogue should defeat alternate provider grouping."
  );
  const metadataRepair = buildProjectionRepairFromFact(
    {
      status: "watching",
      watched_episodes_count: 20,
      total_episodes: 20,
      remaining_episodes: 0,
      provider_released_episodes: 21,
      provider_total_episodes: 24,
    },
    { releaseState: "available_now", releasedEpisodes: 999, totalEpisodes: 999 }
  );
  const factOnlyRepair = buildProjectionRepairFromFact(
    {
      status: "watching",
      watched_episodes_count: 20,
      total_episodes: 20,
      remaining_episodes: 0,
    },
    { releaseState: "available_now", releasedEpisodes: 21, totalEpisodes: 21 }
  );
  const largeJumpRepair = buildProjectionRepairFromFact(
    {
      status: "watching",
      watched_episodes_count: 20,
      total_episodes: 20,
      remaining_episodes: 0,
      provider_released_episodes: 30,
      provider_total_episodes: 30,
    },
    { releaseState: "available_now", releasedEpisodes: 30, totalEpisodes: 30 }
  );
  const futureOnlyRepair = buildProjectionRepairFromFact(
    {
      status: "watching",
      watched_episodes_count: 20,
      total_episodes: 20,
      remaining_episodes: 0,
      provider_released_episodes: 21,
      provider_total_episodes: 24,
    },
    { releaseState: "upcoming", releasedEpisodes: 20, totalEpisodes: 24 }
  );
  const pausedRepair = buildProjectionRepairFromFact(
    {
      status: "paused",
      watched_episodes_count: 14,
      total_episodes: 25,
      remaining_episodes: 0,
      provider_released_episodes: 15,
      provider_total_episodes: 25,
    },
    { releaseState: "available_now", releasedEpisodes: 15, totalEpisodes: 25 }
  );
  const plannedRepair = buildProjectionRepairFromFact(
    {
      status: "plan_to_watch",
      watched_episodes_count: 0,
      total_episodes: 12,
      remaining_episodes: 0,
      provider_released_episodes: 12,
      provider_total_episodes: 12,
    },
    { releaseState: "available_now", releasedEpisodes: 12, totalEpisodes: 12 }
  );
  assertValidation(
    metadataRepair?.providerReleasedEpisodes === 21 &&
      metadataRepair.providerTotalEpisodes === 21 &&
      factOnlyRepair === null &&
      largeJumpRepair === null &&
      futureOnlyRepair === null &&
      pausedRepair === null &&
      plannedRepair === null,
    "Projection repair should be metadata-backed, small-delta, and fact fallback should not trigger.",
    { metadataRepair, factOnlyRepair, largeJumpRepair, futureOnlyRepair, pausedRepair, plannedRepair }
  );
  const postAirWatchedAt = Date.UTC(2026, 4, 20, 12, 0, 0);
  const latestEpisodeTimestamp = Date.UTC(2026, 4, 18, 0, 0, 0);
  const remainingPreservedFact = buildReleaseFact(
    {
      show_id: "show-imported-remaining-preserved",
      title: "Imported Remaining Preserved",
      media_type: "tv",
      status: "watching",
      watched_episodes_count: 456,
      total_episodes: 457,
      remaining_episodes: 1,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 9017,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tvmaze",
          air_timestamp: latestEpisodeTimestamp,
          air_date: "2026-05-18T00:00:00.000Z",
          season_number: 24,
          episode_number: 457,
          name: "Latest Released",
          tmdb_id: 9017,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const timestampCappedFact = buildReleaseFact(
    {
      show_id: "show-imported-remaining-missing",
      title: "Imported Remaining Missing",
      media_type: "tv",
      status: "watching",
      watched_episodes_count: 456,
      total_episodes: 457,
      remaining_episodes: 0,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 9018,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tvmaze",
          air_timestamp: latestEpisodeTimestamp,
          air_date: "2026-05-18T00:00:00.000Z",
          season_number: 24,
          episode_number: 457,
          name: "Latest Released",
          tmdb_id: 9018,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  assertValidation(
    remainingPreservedFact.releasedEpisodes === 457 &&
      timestampCappedFact.releasedEpisodes === 456,
    "Imported remaining episodes should prevent timestamp-only release capping.",
    { remainingPreservedFact, timestampCappedFact }
  );
  const returningSeasonLocalAnchors = [
    ...Array.from({ length: 23 }, (_, index) => ({
      season: 1,
      episode: index + 1,
    })),
    ...Array.from({ length: 24 }, (_, index) => ({
      season: 2,
      episode: index + 1,
    })),
  ];
  const returningSeasonLocalRows = [
    {
      source_provider: "tmdb",
      air_timestamp: Date.UTC(2024, 6, 1, 0, 0, 0),
      air_date: "2024-07-01",
      season_number: 2,
      episode_number: 24,
      name: "Succession",
      tmdb_id: 94664,
      tvmaze_id: null,
      anilist_id: null,
      mal_id: null,
      imdb_id: "tt13293588",
    },
    {
      source_provider: "tmdb",
      air_timestamp: Date.UTC(2026, 6, 4, 0, 0, 0),
      air_date: "2026-07-04",
      season_number: 3,
      episode_number: 1,
      name: "Burn Bright, Mad Dog",
      tmdb_id: 94664,
      tvmaze_id: null,
      anilist_id: null,
      mal_id: null,
      imdb_id: "tt13293588",
    },
    {
      source_provider: "tmdb",
      air_timestamp: Date.UTC(2026, 6, 4, 0, 0, 0),
      air_date: "2026-07-04",
      season_number: 3,
      episode_number: 2,
      name: "Howl, Mad Dog",
      tmdb_id: 94664,
      tvmaze_id: null,
      anilist_id: null,
      mal_id: null,
      imdb_id: "tt13293588",
    },
    {
      source_provider: "tmdb",
      air_timestamp: Date.UTC(2026, 6, 11, 0, 0, 0),
      air_date: "2026-07-11",
      season_number: 3,
      episode_number: 3,
      name: "Life Back at Home",
      tmdb_id: 94664,
      tvmaze_id: null,
      anilist_id: null,
      mal_id: null,
      imdb_id: "tt13293588",
    },
  ];
  const returningSeasonLocalFact = buildReleaseFact(
    {
      show_id: "show-returning-season-local",
      title: "Returning Season Local Numbering",
      media_type: "tv",
      status: "watching",
      show_status: "returning",
      watched_episodes_count: 47,
      watched_episode_anchors_json: JSON.stringify(returningSeasonLocalAnchors),
      total_episodes: 50,
      remaining_episodes: 0,
      last_watched_at: Date.UTC(2026, 3, 19, 12, 0, 0),
      tmdb_id: 94664,
      imdb_id: "tt13293588",
    },
    {
      confidence: "direct_id",
      rows: returningSeasonLocalRows,
    },
    Date.UTC(2026, 6, 7, 12, 0, 0),
    fixtureNowMs
  );
  const returningSeasonLocalPartialFact = buildReleaseFact(
    {
      show_id: "show-returning-season-local-partial",
      title: "Returning Season Local Numbering Partial",
      media_type: "tv",
      status: "watching",
      show_status: "returning",
      watched_episodes_count: 48,
      watched_episode_anchors_json: JSON.stringify([
        ...returningSeasonLocalAnchors,
        { season: 3, episode: 1 },
      ]),
      total_episodes: 50,
      remaining_episodes: 0,
      last_watched_at: Date.UTC(2026, 6, 4, 12, 0, 0),
      tmdb_id: 94664,
      imdb_id: "tt13293588",
    },
    {
      confidence: "direct_id",
      rows: returningSeasonLocalRows,
    },
    Date.UTC(2026, 6, 7, 12, 0, 0),
    fixtureNowMs
  );
  assertValidation(
    returningSeasonLocalFact.releasedEpisodes === 49 &&
      returningSeasonLocalFact.totalEpisodes === 50 &&
      returningSeasonLocalFact.releaseState === "available_now" &&
      returningSeasonLocalPartialFact.releasedEpisodes === 49 &&
      returningSeasonLocalPartialFact.releaseState === "available_now",
    "Returning season-local provider rows should add unwatched released episodes beyond exact watched anchors.",
    { returningSeasonLocalFact, returningSeasonLocalPartialFact }
  );
  const staleTmdbHydratedSeasonEvents = [
    {
      sourceProvider: "tmdb",
      providerShowId: "tmdb:tv:85937",
      title: "Hydrated Season Stale Cache",
      mediaType: "tv",
      region: "global",
      seasonNumber: 5,
      episodeNumber: 18,
      name: "Stale Cached Episode",
      airDate: "2024-09-08",
      providers: { tmdbId: 85937 },
    },
    {
      sourceProvider: "tmdb",
      providerShowId: "tmdb:tv:220542",
      title: "Hydrated Season Future Placeholder",
      mediaType: "tv",
      region: "global",
      seasonNumber: 1,
      episodeNumber: 49,
      name: "Undated Placeholder",
      airDate: "2026-10-01",
      providers: { tmdbId: 220542 },
    },
  ];
  for (const event of staleTmdbHydratedSeasonEvents) {
    upsertProviderEvent(db, event, fixtureNowMs);
  }
  const prunedStaleDemonSlayerRows = pruneProviderEventsForFreshFetch(
    db,
    {
      sourceProvider: "tmdb",
      providerShowId: "tmdb:tv:85937",
      mediaType: "tv",
      mode: "season_bounds",
      validEpisodes: [{ seasonNumber: 5, episodeNumber: 8 }],
      exactSeasonNumbers: [5],
      seasonEpisodeCounts: [{ seasonNumber: 5, episodeCount: 18 }],
    },
    fixtureNowMs
  );
  const prunedStaleApothecaryRows = pruneProviderEventsForFreshFetch(
    db,
    {
      sourceProvider: "tmdb",
      providerShowId: "tmdb:tv:220542",
      mediaType: "tv",
      mode: "season_bounds",
      validEpisodes: [{ seasonNumber: 1, episodeNumber: 48 }],
      exactSeasonNumbers: [1],
      seasonEpisodeCounts: [{ seasonNumber: 1, episodeCount: 49 }],
    },
    fixtureNowMs
  );
  assertValidation(
    prunedStaleDemonSlayerRows.some(
      (row) => row.seasonNumber === 5 && row.episodeNumber === 18
    ) &&
      prunedStaleApothecaryRows.some(
        (row) => row.seasonNumber === 1 && row.episodeNumber === 49
      ),
    "Fresh TMDB hydrated seasons should prune stale cached rows even when summary bounds include them.",
    { prunedStaleDemonSlayerRows, prunedStaleApothecaryRows }
  );
  const demonSlayerAnchors = [
    ...Array.from({ length: 26 }, (_, index) => ({ season: 1, episode: index + 1 })),
    ...Array.from({ length: 7 }, (_, index) => ({ season: 2, episode: index + 1 })),
    ...Array.from({ length: 11 }, (_, index) => ({ season: 3, episode: index + 1 })),
    ...Array.from({ length: 11 }, (_, index) => ({ season: 4, episode: index + 1 })),
    ...Array.from({ length: 8 }, (_, index) => ({ season: 5, episode: index + 1 })),
  ];
  const staleDemonSlayerFact = buildReleaseFact(
    {
      show_id: "show-stale-hydrated-season-cache",
      title: "Stale Hydrated Season Cache",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 63,
      watched_episode_anchors_json: JSON.stringify(demonSlayerAnchors),
      total_episodes: 64,
      remaining_episodes: 1,
      provider_released_episodes: 63,
      provider_total_episodes: 63,
      last_watched_at: Date.UTC(2026, 3, 19, 12, 0, 0),
      tmdb_id: 85937,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2024, 5, 30, 0, 0, 0),
          air_date: "2024-06-30",
          season_number: 5,
          episode_number: 8,
          name: "The Hashira Unite",
          tmdb_id: 85937,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
        {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2024, 8, 8, 0, 0, 0),
          air_date: "2024-09-08",
          season_number: 5,
          episode_number: 18,
          name: "Stale Cached Episode",
          tmdb_id: 85937,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    Date.UTC(2026, 6, 7, 12, 0, 0),
    fixtureNowMs
  );
  const apothecaryAnchors = Array.from({ length: 48 }, (_, index) => ({
    season: 1,
    episode: index + 1,
  }));
  const oldCrossProviderAliasFact = buildReleaseFact(
    {
      show_id: "show-old-cross-provider-season-alias",
      title: "Old Cross Provider Season Alias",
      media_type: "tv",
      status: "watching",
      show_status: "returning",
      watched_episodes_count: 48,
      watched_episode_anchors_json: JSON.stringify(apothecaryAnchors),
      total_episodes: 72,
      remaining_episodes: 24,
      provider_released_episodes: 48,
      provider_total_episodes: 49,
      last_watched_at: Date.UTC(2026, 2, 11, 12, 0, 0),
      tmdb_id: 220542,
      tvmaze_id: 67017,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2025, 6, 4, 0, 0, 0),
          air_date: "2025-07-04",
          season_number: 1,
          episode_number: 48,
          name: "The Beginning",
          tmdb_id: 220542,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: "tt26743760",
        },
        {
          source_provider: "tvmaze",
          air_timestamp: Date.UTC(2025, 0, 10, 18, 45, 0),
          air_date: "2025-01-10T18:45:00+00:00",
          season_number: 2,
          episode_number: 1,
          name: "Maomao and Maomao",
          tmdb_id: 220542,
          tvmaze_id: 67017,
          anilist_id: null,
          mal_id: null,
          imdb_id: "tt26743760",
        },
        {
          source_provider: "tvmaze",
          air_timestamp: Date.UTC(2025, 6, 4, 18, 45, 0),
          air_date: "2025-07-04T18:45:00+00:00",
          season_number: 2,
          episode_number: 24,
          name: "The Beginning",
          tmdb_id: 220542,
          tvmaze_id: 67017,
          anilist_id: null,
          mal_id: null,
          imdb_id: "tt26743760",
        },
      ],
    },
    Date.UTC(2026, 6, 7, 12, 0, 0),
    fixtureNowMs
  );
  // Detective Conan shape (ADR-0078): TMDB numbers the run absolutely, TVMaze by
  // year, and two old weeks pair up differently, so the raw row union is 14.
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const firstAirMs = Date.UTC(2026, 0, 3);
  const weekDate = (week) => new Date(firstAirMs + (week - 1) * weekMs).toISOString().slice(0, 10);
  const alignmentRow = (sourceProvider, season, episode, week, name) => ({
    source_provider: sourceProvider,
    air_timestamp: Date.parse(`${weekDate(week)}T${sourceProvider === "tmdb" ? "00" : "09"}:00:00Z`),
    air_date: sourceProvider === "tmdb" ? weekDate(week) : `${weekDate(week)}T09:00:00+00:00`,
    season_number: season,
    episode_number: episode,
    name,
    tmdb_id: 30983,
    tvmaze_id: sourceProvider === "tvmaze" ? 5429 : null,
    anilist_id: null,
    mal_id: null,
    imdb_id: null,
  });
  const alignmentTmdbRows = Array.from({ length: 12 }, (_, index) =>
    alignmentRow("tmdb", 1, index + 1, index + 1, `Case ${index + 1}`)
  );
  const alignmentTvMazeWeeks = [1, 2, 3, 4, 4, 4, 7, 8, 9, 10, 11, 12];
  const alignmentTvMazeRows = alignmentTvMazeWeeks.map((week, index) =>
    alignmentRow("tvmaze", 2026, index + 1, week, `Year Case ${index + 1}`)
  );
  const alignmentItem = {
    show_id: "show-cross-provider-numbering-alignment",
    title: "Cross Provider Numbering Alignment",
    media_type: "tv",
    status: "watching",
    show_status: "returning",
    watched_episodes_count: 12,
    watched_episode_anchors_json: JSON.stringify(
      [9, 10, 11, 12].map((episode) => ({ season: 1, episode }))
    ),
    total_episodes: 14,
    remaining_episodes: 2,
    last_watched_at: Date.parse(`${weekDate(12)}T20:00:00Z`),
    tmdb_id: 30983,
    tvmaze_id: 5429,
  };
  const alignmentNowMs = Date.parse(`${weekDate(13)}T12:00:00Z`);
  const delayedNextRows = [
    alignmentRow("tmdb", 1, 13, 14, "Delayed Case"),
    alignmentRow("tvmaze", 2026, 13, 14, "Delayed Case"),
  ];
  const crossProviderAlignmentFact = buildReleaseFact(
    alignmentItem,
    {
      confidence: "direct_id",
      rows: [...alignmentTmdbRows, ...alignmentTvMazeRows, ...delayedNextRows],
    },
    alignmentNowMs,
    fixtureNowMs
  );
  const crossProviderNewerReleaseFact = buildReleaseFact(
    { ...alignmentItem, provider_released_episodes: 12, provider_total_episodes: 13 },
    {
      confidence: "direct_id",
      rows: [
        ...alignmentTmdbRows,
        ...alignmentTvMazeRows,
        alignmentRow("tvmaze", 2026, 13, 13, "Fresh Case"),
      ],
    },
    alignmentNowMs,
    fixtureNowMs
  );
  assertValidation(
    crossProviderAlignmentFact.releasedEpisodes === 12 &&
      crossProviderAlignmentFact.releaseState === "upcoming" &&
      crossProviderNewerReleaseFact.releasedEpisodes === 13 &&
      crossProviderNewerReleaseFact.releaseState === "available_now",
    "Old cross-provider numbering drift should not add released episodes when the tracked TMDB catalogue is dense, while newer rows still count.",
    { crossProviderAlignmentFact, crossProviderNewerReleaseFact }
  );
  // Two users share a TMDB show, but TVMaze's season-local aliases are dated
  // a day earlier. Complete watched histories must not count both versions.
  const adjacentDayAliases = alignmentTmdbRows.slice(4).map((row, index) => {
    const airTimestamp = row.air_timestamp - 9 * 60 * 60 * 1000;
    return {
      ...alignmentRow("tvmaze", 2, index + 1, index + 5, row.name),
      air_date: new Date(airTimestamp).toISOString(),
      air_timestamp: airTimestamp,
    };
  });
  for (const watched of [5, 9]) {
    const watchedItem = {
      ...alignmentItem,
      watched_episodes_count: watched,
      watched_episode_anchors_json: JSON.stringify(
        Array.from({ length: watched }, (_, index) => ({ season: 1, episode: index + 1 }))
      ),
      last_watched_at: alignmentTmdbRows[watched - 1].air_timestamp,
      remaining_episodes: 14 - watched,
    };
    const match = {
      confidence: "direct_id",
      rows: [...alignmentTmdbRows, ...adjacentDayAliases, ...delayedNextRows],
    };
    const fact = buildReleaseFact(watchedItem, match, alignmentNowMs, fixtureNowMs);
    const freshReleaseFact = buildReleaseFact(
      watchedItem,
      { ...match, rows: [...match.rows, alignmentRow("tvmaze", 2, 9, 13, "Fresh Case")] },
      alignmentNowMs,
      fixtureNowMs
    );
    assertValidation(
      fact.releasedEpisodes === 12 &&
        fact.totalEpisodes === 14 &&
        fact.releaseState === "available_now" &&
        fact.nextScheduled?.episodeNumber === 13 &&
        freshReleaseFact.releasedEpisodes === 13,
      "Complete watched histories must respect the dense TMDB count while allowing a genuinely newer release.",
      { watched, fact, freshReleaseFact }
    );
  }
  assertValidation(
    staleDemonSlayerFact.releasedEpisodes === 63 &&
      staleDemonSlayerFact.totalEpisodes === 63 &&
      staleDemonSlayerFact.releaseState === "caught_up" &&
      oldCrossProviderAliasFact.releasedEpisodes === 48 &&
      oldCrossProviderAliasFact.totalEpisodes === 49 &&
      oldCrossProviderAliasFact.releaseState === "caught_up",
    "Old cached provider aliases should not inflate watched-anchor released counts after the user's latest watch day.",
    { staleDemonSlayerFact, oldCrossProviderAliasFact }
  );
  const terminalMetadataBackedBacklogFact = buildReleaseFact(
    {
      show_id: "show-terminal-metadata-backed-backlog",
      title: "Terminal Metadata Backed Backlog",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 6,
      total_episodes: 44,
      remaining_episodes: 38,
      provider_released_episodes: 44,
      provider_total_episodes: 44,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 69740,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2022, 3, 29, 0, 0, 0),
          air_date: "2022-04-29",
          season_number: 4,
          episode_number: 14,
          name: "A Hard Way to Go",
          tmdb_id: 69740,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const terminalMismatchedImportedBacklogFact = buildReleaseFact(
    {
      show_id: "show-terminal-mismatched-imported-backlog",
      title: "Terminal Mismatched Imported Backlog",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 161,
      total_episodes: 184,
      remaining_episodes: 23,
      provider_released_episodes: 161,
      provider_total_episodes: 184,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 897,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2007, 10, 9, 0, 0, 0),
          air_date: "2007-11-09",
          season_number: 7,
          episode_number: 161,
          name: "Old Series Finale",
          tmdb_id: 897,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const terminalHydratedSeasonSummaryReleased = getTmdbReleasedEpisodeCountFromHydratedSeasons(
    {
      last_episode_to_air: { season_number: 7, episode_number: 21 },
      seasons: [
        { season_number: 1, episode_count: 36 },
        { season_number: 2, episode_count: 34 },
        { season_number: 3, episode_count: 27 },
        { season_number: 4, episode_count: 13 },
        { season_number: 5, episode_count: 13 },
        { season_number: 6, episode_count: 40 },
        { season_number: 7, episode_count: 21 },
      ],
    },
    [20, 32, 22, 13, 13, 40, 21].map((episodeCount, index) => ({
      season_number: index + 1,
      episodes: Array.from({ length: episodeCount }, (_, episodeIndex) => ({
        episode_number: episodeIndex + 1,
        air_date: "2007-11-09",
      })),
    })),
    fixtureNowMs
  );
  const terminalDuplicateHydratedReleased =
    getTmdbReleasedEpisodeCountFromHydratedSeasons(
      {
        last_episode_to_air: { season_number: 1, episode_number: 2 },
        seasons: [{ season_number: 1, episode_count: 2 }],
      },
      [
        {
          season_number: 1,
          episodes: [1, 1, 2].map((episodeNumber) => ({
            episode_number: episodeNumber,
            air_date: "2023-11-05",
          })),
        },
      ],
      fixtureNowMs
    );
  const terminalMultiOldRowsFact = buildReleaseFact(
    {
      show_id: "show-terminal-multi-old-rows",
      title: "Terminal Multi Old Rows",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 161,
      total_episodes: 184,
      remaining_episodes: 23,
      provider_released_episodes: 161,
      provider_total_episodes: 184,
      watched_episode_anchors_json: JSON.stringify(
        Array.from({ length: 21 }, (_, index) => ({ season: 7, episode: index + 1 }))
      ),
      last_watched_at: postAirWatchedAt,
      tmdb_id: 897,
    },
    {
      confidence: "direct_id",
      rows: Array.from({ length: 21 }, (_, index) => ({
        source_provider: "tmdb",
        air_timestamp: Date.UTC(2007, 10, 9, 0, 0, 0),
        air_date: "2007-11-09",
        season_number: 7,
        episode_number: index + 1,
        name: `Old Final Season ${index + 1}`,
        tmdb_id: 897,
        tvmaze_id: null,
        anilist_id: null,
        mal_id: null,
        imdb_id: null,
      })),
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const terminalDenseProviderCounts = [36, 34, 27, 13, 13, 18, 20];
  const terminalDenseProviderRows = terminalDenseProviderCounts.flatMap(
    (episodeCount, seasonIndex) =>
      Array.from({ length: episodeCount }, (_, episodeIndex) => {
        const absoluteEpisodeIndex =
          terminalDenseProviderCounts
            .slice(0, seasonIndex)
            .reduce((sum, count) => sum + count, 0) + episodeIndex;
        return {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2007, 0, absoluteEpisodeIndex + 1, 0, 0, 0),
          air_date: new Date(Date.UTC(2007, 0, absoluteEpisodeIndex + 1, 0, 0, 0))
            .toISOString()
            .slice(0, 10),
          season_number: seasonIndex + 1,
          episode_number: episodeIndex + 1,
          name: `Dense Terminal ${absoluteEpisodeIndex + 1}`,
          tmdb_id: 898,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        };
      })
  );
  const terminalDenseProviderRowsFact = buildReleaseFact(
    {
      show_id: "show-terminal-dense-provider-rows",
      title: "Terminal Dense Provider Rows",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 161,
      total_episodes: 184,
      released_episodes: null,
      remaining_episodes: 0,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 898,
    },
    {
      confidence: "direct_id",
      rows: terminalDenseProviderRows,
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const terminalCrossProviderDuplicateFact = buildReleaseFact(
    {
      show_id: "show-terminal-cross-provider-duplicates",
      title: "Terminal Cross Provider Duplicates",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 161,
      total_episodes: 322,
      released_episodes: null,
      remaining_episodes: 161,
      provider_released_episodes: 161,
      provider_total_episodes: 184,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 897,
      tvmaze_id: 7345,
    },
    {
      confidence: "direct_id",
      rows: [
        ...terminalDenseProviderRows.map((row) => ({
          ...row,
          normalized_title: "thegrimadventuresofbillyandmandy",
        })),
        ...terminalDenseProviderRows.map((row) => ({
          ...row,
          source_provider: "tvmaze",
          normalized_title: "thegrimadventuresofbillymandy",
          tvmaze_id: 7345,
        })),
      ],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const terminalAlternateGroupingFact = buildReleaseFact(
    {
      show_id: "show-terminal-alternate-grouping",
      title: "Terminal Alternate Grouping",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 89,
      total_episodes: 89,
      released_episodes: null,
      remaining_episodes: 0,
      provider_released_episodes: 87,
      provider_total_episodes: 87,
      provider_metadata_authoritative: true,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 1429,
      tvmaze_id: 919,
    },
    {
      confidence: "direct_id",
      rows: Array.from({ length: 89 }, (_, index) => ({
        source_provider: "tvmaze",
        normalized_title: "attackontitan",
        air_timestamp: Date.UTC(2023, 0, index + 1, 0, 0, 0),
        air_date: new Date(Date.UTC(2023, 0, index + 1, 0, 0, 0))
          .toISOString()
          .slice(0, 10),
        season_number: 1,
        episode_number: index + 1,
        name: `Alternate Grouping ${index + 1}`,
        tmdb_id: 1429,
        tvmaze_id: 919,
        anilist_id: null,
        mal_id: null,
        imdb_id: null,
      })),
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const terminalSummaryRiskSeasons = getTmdbSeasonNumbersToHydrate(
    {
      status: "Ended",
      number_of_episodes: 500,
      last_episode_to_air: { season_number: 20, episode_number: 500 },
      seasons: Array.from({ length: 20 }, (_, index) => ({
        season_number: index + 1,
        episode_count: index === 19 ? 87 : index < 13 ? 22 : 21,
      })),
    },
    {
      show_status: "ended",
      watched_episodes_count: 500,
      total_episodes: 500,
      remaining_episodes: 0,
    }
  );
  const forcedTerminalMismatchSeasons = getTmdbSeasonNumbersToHydrate(
    {
      status: "Ended",
      number_of_episodes: 87,
      last_episode_to_air: { season_number: 4, episode_number: 28 },
      seasons: Array.from({ length: 4 }, (_, index) => ({
        season_number: index + 1,
        episode_count: [25, 12, 22, 28][index],
      })),
    },
    {
      show_status: "ended",
      watched_episodes_count: 87,
      total_episodes: 87,
      remaining_episodes: 0,
    },
    { forceCompleteRegularSeasonHydration: true }
  );
  assertValidation(
    terminalMetadataBackedBacklogFact.releasedEpisodes === 44 &&
      terminalMetadataBackedBacklogFact.releaseState === "available_now" &&
      terminalMismatchedImportedBacklogFact.releasedEpisodes === 161 &&
      terminalMismatchedImportedBacklogFact.releaseState === "caught_up" &&
      terminalHydratedSeasonSummaryReleased === 161 &&
      terminalDuplicateHydratedReleased === 2 &&
      terminalMultiOldRowsFact.releasedEpisodes === 161 &&
      terminalMultiOldRowsFact.releaseState === "caught_up" &&
      terminalDenseProviderRowsFact.releasedEpisodes === 161 &&
      terminalDenseProviderRowsFact.releaseState === "caught_up" &&
      terminalCrossProviderDuplicateFact.releasedEpisodes === 161 &&
      terminalCrossProviderDuplicateFact.totalEpisodes === 184 &&
      terminalCrossProviderDuplicateFact.releaseState === "caught_up" &&
      terminalAlternateGroupingFact.releasedEpisodes === 87 &&
      terminalAlternateGroupingFact.totalEpisodes === 87 &&
      terminalAlternateGroupingFact.releaseState === "caught_up" &&
      terminalSummaryRiskSeasons.length === 20 &&
      forcedTerminalMismatchSeasons.length === 4,
    "Terminal imported backlog should survive sparse old-event capping only when provider metadata backs it.",
    {
      terminalMetadataBackedBacklogFact,
      terminalMismatchedImportedBacklogFact,
      terminalHydratedSeasonSummaryReleased,
      terminalDuplicateHydratedReleased,
      terminalMultiOldRowsFact,
      terminalDenseProviderRowsFact,
      terminalCrossProviderDuplicateFact,
      terminalAlternateGroupingFact,
      terminalSummaryRiskSeasons,
      forcedTerminalMismatchSeasons,
    }
  );
  // One Piece shape (ADR-0085): ongoing multi-season TMDB show using continuous
  // absolute episode numbering across seasons (S23E1156..1180) must never add
  // prior-season counts (1155) onto the absolute episode number (1180 -> 2335).
  const onePieceSeasonCounts = [
    61, 16, 14, 39, 13, 52, 33, 35, 73, 45, 26, 14, 101, 58, 62, 50, 56, 55, 74, 14, 197, 67, 25,
  ];
  const onePieceDetails = {
    name: "One Piece",
    status: "Returning Series",
    number_of_episodes: 1180,
    last_episode_to_air: {
      season_number: 23,
      episode_number: 1180,
      air_date: "2026-09-27",
      name: "Elbaph in Despair",
    },
    next_episode_to_air: null,
    seasons: onePieceSeasonCounts.map((episodeCount, index) => ({
      season_number: index + 1,
      episode_count: episodeCount,
    })),
  };
  const onePieceSeason23 = {
    season_number: 23,
    episodes: Array.from({ length: 25 }, (_, index) => ({
      season_number: 23,
      episode_number: 1156 + index,
      air_date: new Date(Date.UTC(2026, 3, 5 + index * 7)).toISOString().slice(0, 10),
      name: `Episode ${1156 + index}`,
    })),
  };
  const onePieceNowMs = Date.UTC(2026, 11, 2, 0, 0, 0);
  const onePieceSummaryReleased = getTmdbReleasedTvEpisodeCount(onePieceDetails);
  const onePieceHydratedReleased = getTmdbReleasedEpisodeCountFromHydratedSeasons(
    onePieceDetails,
    [onePieceSeason23],
    onePieceNowMs
  );
  const onePieceFetched = await fetchTmdbDetails(
    {
      tmdb_id: 37854,
      media_type: "tv",
      title: "One Piece",
      show_status: "returning",
      imdb_id: "tt0388629",
    },
    onePieceNowMs,
    {
      authCandidates: [{ headers: {}, apiKey: "valid-key" }],
      fetchJson: async (url) => {
        if (String(url).includes("/season/23")) {
          return onePieceSeason23;
        }
        return { ...onePieceDetails, external_ids: { imdb_id: "tt0388629" } };
      },
    }
  );
  const onePieceMidSeasonDetails = {
    name: "One Piece",
    status: "Returning Series",
    number_of_episodes: 1205,
    last_episode_to_air: {
      season_number: 24,
      episode_number: 1183,
      air_date: "2026-11-29",
    },
    next_episode_to_air: {
      season_number: 24,
      episode_number: 1184,
      air_date: "2026-12-06",
    },
    seasons: [...onePieceSeasonCounts, 25].map((episodeCount, index) => ({
      season_number: index + 1,
      episode_count: episodeCount,
    })),
  };
  const onePieceMidSeason24 = {
    season_number: 24,
    episodes: Array.from({ length: 25 }, (_, index) => ({
      season_number: 24,
      episode_number: 1181 + index,
      air_date: new Date(Date.UTC(2026, 10, 15 + index * 7)).toISOString().slice(0, 10),
    })),
  };
  const onePieceMidSeasonSummaryReleased = getTmdbReleasedTvEpisodeCount(onePieceMidSeasonDetails);
  const onePieceMidSeasonHydratedReleased = getTmdbReleasedEpisodeCountFromHydratedSeasons(
    onePieceMidSeasonDetails,
    [onePieceMidSeason24],
    onePieceNowMs
  );
  // Absolute-numbered season 2 where episode_number <= season.episode_count
  // (e.g., S1=25, S2=50 numbered 26..75, 5 aired -> 30, not summary 25+30=55).
  const absoluteSeason2HydratedReleased = getTmdbReleasedEpisodeCountFromHydratedSeasons(
    {
      number_of_episodes: 75,
      last_episode_to_air: { season_number: 2, episode_number: 30, air_date: "2026-11-29" },
      seasons: [
        { season_number: 1, episode_count: 25 },
        { season_number: 2, episode_count: 50 },
      ],
    },
    [
      {
        season_number: 2,
        episodes: Array.from({ length: 50 }, (_, index) => ({
          season_number: 2,
          episode_number: 26 + index,
          air_date: index < 5 ? "2026-11-01" : "2026-12-20",
        })),
      },
    ],
    onePieceNowMs
  );
  // Gapped season-local numbering (e.g., Ellen S19E309 with 129 actual episodes).
  const gappedSeasonDetails = {
    number_of_episodes: 2087,
    last_episode_to_air: { season_number: 19, episode_number: 309, air_date: "2022-05-26" },
    seasons: [
      ...Array.from({ length: 18 }, (_, index) => ({
        season_number: index + 1,
        episode_count: index === 0 ? 188 : 104,
      })),
      { season_number: 19, episode_count: 129 },
    ],
  };
  const gappedSeasonSummaryReleased = getTmdbReleasedTvEpisodeCount(gappedSeasonDetails);
  const gappedSeasonHydratedReleased = getTmdbReleasedEpisodeCountFromHydratedSeasons(
    gappedSeasonDetails,
    [
      {
        season_number: 19,
        episodes: Array.from({ length: 129 }, (_, index) => ({
          season_number: 19,
          episode_number: index === 128 ? 309 : index + 1,
          air_date: "2022-05-01",
        })),
      },
    ],
    onePieceNowMs
  );
  assertValidation(
    onePieceSummaryReleased === 1180 &&
      onePieceHydratedReleased === 1180 &&
      onePieceFetched.metadata?.releasedEpisodes === 1180 &&
      onePieceFetched.metadata?.totalEpisodes === 1180 &&
      onePieceMidSeasonSummaryReleased === 1183 &&
      onePieceMidSeasonHydratedReleased === 1183 &&
      absoluteSeason2HydratedReleased === 30 &&
      gappedSeasonSummaryReleased === 2085 &&
      gappedSeasonHydratedReleased === 2085,
    "Ongoing multi-season TMDB shows with absolute or gapped numbering must not double-count prior seasons.",
    {
      onePieceSummaryReleased,
      onePieceHydratedReleased,
      onePieceFetchedMetadata: onePieceFetched.metadata,
      onePieceMidSeasonSummaryReleased,
      onePieceMidSeasonHydratedReleased,
      absoluteSeason2HydratedReleased,
      gappedSeasonSummaryReleased,
      gappedSeasonHydratedReleased,
    }
  );
  const returningSeasonDropRow = {
    source_provider: "tmdb",
    provider_show_id: "tmdb:tv:154385",
    air_timestamp: Date.UTC(2026, 3, 16, 0, 0, 0),
    air_date: "2026-04-16",
    season_number: 2,
    episode_number: 8,
    name: "It Will Stay This Way and You Will Obey",
    tmdb_id: 154385,
    tvmaze_id: null,
    anilist_id: null,
    mal_id: null,
    imdb_id: "tt14403178",
  };
  const returningSeasonDropBeforeDetailFact = buildReleaseFact(
    {
      show_id: "show-returning-season-drop-before-detail",
      title: "Returning Season Drop Before Detail",
      media_type: "tv",
      status: "watching",
      show_status: "returning",
      watched_episodes_count: 10,
      total_episodes: 10,
      released_episodes: 10,
      remaining_episodes: 0,
      provider_released_episodes: 18,
      provider_total_episodes: 18,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 154385,
      imdb_id: "tt14403178",
    },
    {
      confidence: "direct_id",
      rows: [returningSeasonDropRow],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const returningSeasonDropAfterDetailFact = buildReleaseFact(
    {
      show_id: "show-returning-season-drop-after-detail",
      title: "Returning Season Drop After Detail",
      media_type: "tv",
      status: "watching",
      show_status: "returning",
      watched_episodes_count: 10,
      total_episodes: 18,
      released_episodes: null,
      remaining_episodes: 8,
      provider_released_episodes: 18,
      provider_total_episodes: 18,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 154385,
      imdb_id: "tt14403178",
    },
    {
      confidence: "direct_id",
      rows: [returningSeasonDropRow],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  assertValidation(
    returningSeasonDropBeforeDetailFact.releasedEpisodes === 18 &&
      returningSeasonDropBeforeDetailFact.totalEpisodes === 18 &&
      returningSeasonDropBeforeDetailFact.releaseState === "available_now" &&
      returningSeasonDropAfterDetailFact.releasedEpisodes === 18 &&
      returningSeasonDropAfterDetailFact.totalEpisodes === 18 &&
      returningSeasonDropAfterDetailFact.releaseState === "available_now",
    "Provider-backed returning season drops should remain visible despite sparse old release rows.",
    {
      returningSeasonDropBeforeDetailFact,
      returningSeasonDropAfterDetailFact,
    }
  );
  const terminalInflatedProviderMetadataRow = {
    source_provider: "tmdb",
    provider_show_id: "tmdb:tv:46298",
    air_timestamp: Date.UTC(2014, 8, 23, 0, 0, 0),
    air_date: "2014-09-23",
    season_number: 3,
    episode_number: 148,
    name: "Past x And x Future",
    tmdb_id: 46298,
    tvmaze_id: null,
    anilist_id: null,
    mal_id: null,
    imdb_id: "tt2098220",
  };
  const terminalInflatedBeforeRunFact = buildReleaseFact(
    {
      show_id: "show-terminal-inflated-provider-before-run",
      title: "Terminal Inflated Provider Before Run",
      media_type: "tv",
      status: "completed",
      show_status: "ended",
      watched_episodes_count: 148,
      total_episodes: 148,
      released_episodes: null,
      remaining_episodes: 0,
      provider_released_episodes: 284,
      provider_total_episodes: 284,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 46298,
      imdb_id: "tt2098220",
    },
    {
      confidence: "direct_id",
      rows: [terminalInflatedProviderMetadataRow],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  const terminalInflatedAfterRunFact = buildReleaseFact(
    {
      show_id: "show-terminal-inflated-provider-after-run",
      title: "Terminal Inflated Provider After Run",
      media_type: "tv",
      status: "watching",
      show_status: "ended",
      watched_episodes_count: 148,
      total_episodes: 284,
      released_episodes: 284,
      remaining_episodes: 136,
      provider_released_episodes: 284,
      provider_total_episodes: 284,
      last_watched_at: postAirWatchedAt,
      tmdb_id: 46298,
      imdb_id: "tt2098220",
    },
    {
      confidence: "direct_id",
      rows: [terminalInflatedProviderMetadataRow],
    },
    postAirWatchedAt,
    fixtureNowMs
  );
  assertValidation(
    terminalInflatedBeforeRunFact.releasedEpisodes === 148 &&
      terminalInflatedBeforeRunFact.totalEpisodes === 148 &&
      terminalInflatedBeforeRunFact.releaseState === "caught_up" &&
      terminalInflatedAfterRunFact.releasedEpisodes === 148 &&
      terminalInflatedAfterRunFact.totalEpisodes === 148 &&
      terminalInflatedAfterRunFact.releaseState === "caught_up",
    "Terminal shows whose latest provider event already matches watched progress should not be inflated by provider metadata.",
    {
      terminalInflatedBeforeRunFact,
      terminalInflatedAfterRunFact,
    }
  );
  const hotOnesShapedConflictFact = buildReleaseFact(
    {
      show_id: "show-hot-ones-shaped-conflict",
      title: "Hot Ones Shaped Conflict",
      media_type: "tv",
      status: "watching",
      watched_episodes_count: 416,
      total_episodes: 416,
      released_episodes: 416,
      remaining_episodes: 0,
      provider_released_episodes: 417,
      provider_total_episodes: 422,
      tmdb_id: 72649,
      tvmaze_id: 36841,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2026, 4, 18, 0, 0, 0),
          air_date: "2026-05-18",
          normalized_title: "hotonesshapedconflict",
          media_type: "tv",
          season_number: 30,
          episode_number: 1,
          name: "Released TMDB Episode",
          tmdb_id: 72649,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
        {
          source_provider: "tvmaze",
          air_timestamp: Date.UTC(2026, 4, 21, 12, 0, 0),
          air_date: "2026-05-21T12:00:00.000Z",
          normalized_title: "hotonesshapedconflict",
          media_type: "tv",
          season_number: 30,
          episode_number: 1,
          name: "Future TVMaze Episode",
          tmdb_id: null,
          tvmaze_id: 36841,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
        {
          source_provider: "tmdb",
          air_timestamp: Date.UTC(2026, 4, 28, 0, 0, 0),
          air_date: "2026-05-28",
          normalized_title: "hotonesshapedconflict",
          media_type: "tv",
          season_number: 30,
          episode_number: 2,
          name: "Next TMDB Episode",
          tmdb_id: 72649,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    Date.UTC(2026, 4, 20, 12, 0, 0),
    fixtureNowMs
  );
  const futureOnlyTotalDriftFact = buildReleaseFact(
    {
      show_id: "show-future-only-total-drift",
      title: "Future Only Total Drift",
      media_type: "tv",
      status: "watching",
      watched_episodes_count: 456,
      total_episodes: 456,
      released_episodes: 456,
      remaining_episodes: 0,
      tmdb_id: 1434,
      tvmaze_id: 84,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tvmaze",
          air_timestamp: Date.UTC(2026, 4, 25, 12, 0, 0),
          air_date: "2026-05-25T12:00:00.000Z",
          normalized_title: "futureonlytotaldrift",
          media_type: "tv",
          season_number: 24,
          episode_number: 457,
          name: "Future Provider Count Drift",
          tmdb_id: null,
          tvmaze_id: 84,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    Date.UTC(2026, 4, 20, 12, 0, 0),
    fixtureNowMs
  );
  assertValidation(
    hotOnesShapedConflictFact.releaseState === "available_now" &&
      hotOnesShapedConflictFact.releasedEpisodes === 417 &&
      hotOnesShapedConflictFact.totalEpisodes === 417 &&
      hotOnesShapedConflictFact.latestReleased?.airDate === "2026-05-18" &&
      hotOnesShapedConflictFact.nextScheduled?.airDate === "2026-05-28" &&
      futureOnlyTotalDriftFact.releaseState === "upcoming" &&
      futureOnlyTotalDriftFact.releasedEpisodes === 456 &&
      futureOnlyTotalDriftFact.totalEpisodes === 456,
    "Provider conflict should surface released backlog without letting future-only rows inflate totals.",
    { hotOnesShapedConflictFact, futureOnlyTotalDriftFact }
  );
  const upcomingTmdbDateConflictFact = buildReleaseFact(
    {
      show_id: "show-upcoming-tmdb-date-conflict",
      title: "Upcoming TMDB Date Conflict",
      media_type: "tv",
      status: "watching",
      watched_episodes_count: 23,
      total_episodes: 24,
      released_episodes: 23,
      remaining_episodes: 0,
      tmdb_id: 274671,
      tvmaze_id: 80303,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tmdb",
          provider_show_id: "tmdb:tv:274671",
          air_timestamp: Date.UTC(2026, 5, 10, 0, 0, 0),
          air_date: "2026-06-10",
          normalized_title: "upcomingtmdbdateconflict",
          media_type: "tv",
          season_number: 2,
          episode_number: 11,
          name: "Latest TMDB Episode",
          tmdb_id: 274671,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
        {
          source_provider: "tvmaze",
          provider_show_id: "tvmaze:80303",
          air_timestamp: Date.UTC(2026, 5, 17, 14, 30, 0),
          air_date: "2026-06-17T14:30:00.000Z",
          normalized_title: "upcomingtmdbdateconflict",
          media_type: "tv",
          season_number: 2,
          episode_number: 12,
          name: "Episode 12",
          tmdb_id: null,
          tvmaze_id: 80303,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
        {
          source_provider: "tmdb",
          provider_show_id: "tmdb:tv:274671",
          air_timestamp: Date.UTC(2026, 5, 24, 0, 0, 0),
          air_date: "2026-06-24",
          normalized_title: "upcomingtmdbdateconflict",
          media_type: "tv",
          season_number: 2,
          episode_number: 12,
          name: "Episode 12",
          tmdb_id: 274671,
          tvmaze_id: null,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    Date.UTC(2026, 5, 17, 0, 20, 0),
    fixtureNowMs
  );
  assertValidation(
    upcomingTmdbDateConflictFact.releaseState === "upcoming" &&
      upcomingTmdbDateConflictFact.releasedEpisodes === 23 &&
      upcomingTmdbDateConflictFact.totalEpisodes === 24 &&
      upcomingTmdbDateConflictFact.nextScheduled?.airDate === "2026-06-24" &&
      upcomingTmdbDateConflictFact.upcomingEpisodes.length === 1,
    "TMDB-tracked future date conflicts should keep the TMDB next date instead of stale TVMaze rows.",
    { upcomingTmdbDateConflictFact }
  );
  const providerDateMoveDb = new DatabaseSync(":memory:");
  initDb(providerDateMoveDb);
  upsertProviderEvent(providerDateMoveDb, {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:274671",
    title: "Upcoming TMDB Date Conflict",
    mediaType: "tv",
    region: "US",
    seasonNumber: 2,
    episodeNumber: 12,
    name: "Episode 12",
    airDate: "2026-06-17",
    providers: { tmdbId: 274671 },
  }, fixtureNowMs);
  upsertProviderEvent(providerDateMoveDb, {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:274671",
    title: "Upcoming TMDB Date Conflict",
    mediaType: "tv",
    region: "US",
    seasonNumber: 2,
    episodeNumber: 12,
    name: "Episode 12",
    airDate: "2026-06-24",
    providers: { tmdbId: 274671 },
  }, fixtureNowMs + 1);
  const providerDateMoveRows = providerDateMoveDb
    .prepare("SELECT air_date FROM provider_events ORDER BY air_date")
    .all();
  providerDateMoveDb.close();
  assertValidation(
    providerDateMoveRows.length === 1 &&
      providerDateMoveRows[0]?.air_date === "2026-06-24",
    "Fresh provider fetches should replace stale same-provider same-episode dates.",
    { providerDateMoveRows }
  );
  const providerSeasonPruneDb = new DatabaseSync(":memory:");
  initDb(providerSeasonPruneDb);
  for (const episodeNumber of [1, 2, 3]) {
    upsertProviderEvent(providerSeasonPruneDb, {
      sourceProvider: "tmdb",
      providerShowId: "tmdb:tv:232230",
      title: "Lord of Mysteries",
      mediaType: "tv",
      region: "global",
      seasonNumber: 2,
      episodeNumber,
      name: `Episode ${episodeNumber}`,
      airDate: episodeNumber === 1 ? "2026-06-20" : `2026-06-${25 + episodeNumber}`,
      providers: { tmdbId: 232230 },
    }, fixtureNowMs);
  }
  upsertProviderEvent(providerSeasonPruneDb, {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:232230",
    title: "Lord of Mysteries",
    mediaType: "tv",
    region: "global",
    seasonNumber: 1,
    episodeNumber: 13,
    name: "Light",
    airDate: "2026-05-10",
    providers: { tmdbId: 232230 },
  }, fixtureNowMs);
  const staleSeasonPrune = {
    sourceProvider: "tmdb",
    providerShowId: "tmdb:tv:232230",
    mediaType: "tv",
    mode: "season_bounds",
    validEpisodes: [{ seasonNumber: 1, episodeNumber: 13 }],
    seasonEpisodeCounts: [{ seasonNumber: 1, episodeCount: 13 }],
  };
  const staleSeasonRows = pruneProviderEventsForFreshFetch(
    providerSeasonPruneDb,
    staleSeasonPrune,
    fixtureNowMs
  );
  const staleSeasonSchedulePrune = buildScheduleCacheProviderPruneFromRows(
    staleSeasonPrune,
    staleSeasonRows
  );
  const providerSeasonPruneRows = providerSeasonPruneDb
    .prepare("SELECT season_number, episode_number FROM provider_events ORDER BY season_number, episode_number")
    .all();
  providerSeasonPruneDb.close();
  assertValidation(
    providerSeasonPruneRows.length === 1 &&
      providerSeasonPruneRows[0]?.season_number === 1 &&
      staleSeasonRows.length === 3 &&
      staleSeasonSchedulePrune?.episodes.map((episode) => episode.episodeNumber).join(",") === "1,2,3",
    "Fresh provider season bounds should prune stale provider rows for seasons that disappeared upstream.",
    { providerSeasonPruneRows, staleSeasonRows, staleSeasonSchedulePrune }
  );
  const providerConfirmedLowerTotalFact = buildReleaseFact(
    {
      show_id: "show-provider-confirmed-lower-total",
      title: "Provider Confirmed Lower Total",
      media_type: "tv",
      status: "watching",
      watched_episodes_count: 13,
      total_episodes: 14,
      released_episodes: null,
      remaining_episodes: 1,
      provider_released_episodes: 13,
      provider_total_episodes: 13,
      tmdb_id: 232230,
      tvmaze_id: 70766,
    },
    {
      confidence: "direct_id",
      rows: [
        {
          source_provider: "tvmaze",
          provider_show_id: "tvmaze:70766",
          air_timestamp: Date.UTC(2025, 8, 13, 2, 0, 0),
          air_date: "2025-09-13T02:00:00+00:00",
          normalized_title: "providerconfirmedlowertotal",
          media_type: "tv",
          season_number: 1,
          episode_number: 13,
          name: "Light",
          tmdb_id: 232230,
          tvmaze_id: 70766,
          anilist_id: null,
          mal_id: null,
          imdb_id: null,
        },
      ],
    },
    fixtureNowMs,
    fixtureNowMs
  );
  assertValidation(
    providerConfirmedLowerTotalFact.releaseState === "caught_up" &&
      providerConfirmedLowerTotalFact.releasedEpisodes === 13 &&
      providerConfirmedLowerTotalFact.totalEpisodes === 13,
    "Fresh complete provider metadata should cap stale imported totals when no future rows remain.",
    providerConfirmedLowerTotalFact
  );
  const makeMovedDateProjectionCandidate = (overrides) => ({
    payload: {
      showId: "show-upcoming-tmdb-date-conflict",
      userShowId: "user-show-upcoming-tmdb-date-conflict",
      feedProjectionId: "projection-upcoming-tmdb-date-conflict",
      routeId: "tmdb:tv:274671",
      mediaType: "tv",
      showTitle: "Upcoming TMDB Date Conflict",
      seasonNumber: 2,
      episodeNumber: 12,
      episodeName: "Episode 12",
      airDate: "2026-06-24",
      date: "2026-06-24",
      airtimeMs: Date.UTC(2026, 5, 24),
      seriesDedupeKey: "upcomingtmdbdateconflict",
      episodeDedupeKey: "number:2:12",
      sameTrackedShowDayKey: "tmdb:tv:274671:2026-06-24",
      sourceProvider: "tmdb",
      sourceMatchesTracked: true,
      matchConfidence: "direct_id",
      projectionUpdatedAt: fixtureNowMs,
      reconciledAt: fixtureNowMs,
      updatedAt: fixtureNowMs,
      ...overrides,
    },
    status: "watching",
    lastWatchedAt: 0,
    watchedEpisodesCount: 23,
    watchedEpisodeAnchors: [],
  });
  const directMovedDateCandidate = makeMovedDateProjectionCandidate({});
  const titleFallbackMovedDateCandidate = makeMovedDateProjectionCandidate({
    mediaType: "tv",
    sourceMediaType: "anime",
    sourceProvider: "anilist",
    sourceMatchesTracked: false,
    matchConfidence: "title_fallback",
    seasonNumber: 1,
    episodeDedupeKey: "number:1:12",
    airDate: "2026-06-17T14:30:00.000Z",
    date: "2026-06-17",
    airtimeMs: Date.UTC(2026, 5, 17, 14, 30),
    sameTrackedShowDayKey: "tmdb:tv:274671:2026-06-17",
  });
  const fallbackFirstState = { events: [], unique: new Map(), sameDay: new Map() };
  addProjectedScheduleCandidate(fallbackFirstState, titleFallbackMovedDateCandidate);
  addProjectedScheduleCandidate(fallbackFirstState, directMovedDateCandidate);
  const directFirstState = { events: [], unique: new Map(), sameDay: new Map() };
  addProjectedScheduleCandidate(directFirstState, directMovedDateCandidate);
  addProjectedScheduleCandidate(directFirstState, titleFallbackMovedDateCandidate);
  assertValidation(
    fallbackFirstState.events.length === 1 &&
      fallbackFirstState.events[0]?.payload.date === "2026-06-24" &&
      fallbackFirstState.events[0]?.payload.matchConfidence === "direct_id" &&
      directFirstState.events.length === 1 &&
      directFirstState.events[0]?.payload.date === "2026-06-24" &&
      directFirstState.events[0]?.payload.matchConfidence === "direct_id",
    "Direct moved-date projection rows should suppress title-fallback season variants.",
    {
      fallbackFirstEvents: fallbackFirstState.events.map((event) => event.payload),
      directFirstEvents: directFirstState.events.map((event) => event.payload),
    }
  );
  const sameSourceAliasDedupe = dedupeSingleShowEventsForSchedule([
    {
      source_provider: "tmdb",
      provider_show_id: "tmdb:tv:245842",
      air_timestamp: Date.UTC(2026, 5, 7),
      air_date: "2026-06-07",
      normalized_title: "wistoriawandandsword",
      media_type: "tv",
      season_number: 2,
      episode_number: 9,
      name: "The Page to Be Turned",
    },
    {
      source_provider: "tmdb",
      provider_show_id: "tmdb:tv:245842",
      air_timestamp: Date.UTC(2026, 5, 7),
      air_date: "2026-06-07",
      normalized_title: "wistoriawandandsword",
      media_type: "tv",
      season_number: 2,
      episode_number: 21,
      name: "Episode 21",
    },
  ]);
  assertValidation(
    sameSourceAliasDedupe.length === 1 &&
      sameSourceAliasDedupe[0]?.episode_number === 9,
    "Same-source season-local and cumulative schedule aliases should collapse.",
    sameSourceAliasDedupe
  );
  const futuramaProviderAliasRows = dedupeProviderEventsForReleaseFact(
    [
      {
        source_provider: "tvmaze",
        provider_show_id: "tvmaze:538",
        air_timestamp: Date.UTC(2023, 6, 31, 16),
        air_date: "2023-07-31T16:00:00.000Z",
        normalized_title: "futurama",
        media_type: "tv",
        season_number: 11,
        episode_number: 3,
        name: "How the West Was 1010001",
        tmdb_id: 615,
        tvmaze_id: 538,
      },
      {
        source_provider: "tmdb",
        provider_show_id: "tmdb:tv:615",
        air_timestamp: Date.UTC(2026, 4, 10),
        air_date: "2026-05-10",
        normalized_title: "futurama",
        media_type: "tv",
        season_number: 11,
        episode_number: 3,
        name: "Our Flag Means Medical Coverage",
        tmdb_id: 615,
        tvmaze_id: null,
      },
      {
        source_provider: "anilist",
        provider_show_id: "anilist:61503",
        air_timestamp: Date.UTC(2026, 4, 10, 15),
        air_date: "2026-05-10T15:00:00.000Z",
        normalized_title: "futurama",
        media_type: "tv",
        season_number: 14,
        episode_number: 3,
        name: "Our Flag Means Medical Coverage",
        tmdb_id: 615,
        tvmaze_id: 538,
        anilist_id: 61503,
      },
      {
        source_provider: "tvmaze",
        provider_show_id: "tvmaze:538",
        air_timestamp: Date.UTC(2026, 4, 10, 16),
        air_date: "2026-05-10T16:00:00.000Z",
        normalized_title: "futurama",
        media_type: "tv",
        season_number: 14,
        episode_number: 3,
        name: "Our Flag Means Medical Coverage",
        tmdb_id: 615,
        tvmaze_id: 538,
      },
    ],
    fixtureNowMs,
    { media_type: "tv", tmdb_id: 615 }
  );
  const futuramaCanonicalEpisode = episodeFromEvent(
    futuramaProviderAliasRows.at(-1)
  );
  assertValidation(
    futuramaProviderAliasRows.length === 2 &&
      futuramaProviderAliasRows.at(-1)?.source_provider === "tvmaze" &&
      futuramaCanonicalEpisode.seasonNumber === 11 &&
      futuramaCanonicalEpisode.episodeNumber === 3 &&
      futuramaCanonicalEpisode.name === "Our Flag Means Medical Coverage" &&
      futuramaCanonicalEpisode.airDate === "2026-05-10T16:00:00.000Z",
    "Multi-provider season aliases should keep precise TVMaze timing without dropping tracked TMDB episode coordinates.",
    { futuramaProviderAliasRows, futuramaCanonicalEpisode }
  );
  const hotOnesElidedAliasRows = dedupeProviderEventsForReleaseFact(
    [
      {
        source_provider: "tmdb",
        provider_show_id: "tmdb:tv:72649",
        air_timestamp: Date.UTC(2026, 8, 17),
        air_date: "2026-09-17",
        normalized_title: "hotones",
        media_type: "tv",
        season_number: 30,
        episode_number: 18,
        name: "Ryan Reynolds & Kenneth Branagh... Spicy Wings",
        tmdb_id: 72649,
        tvmaze_id: null,
      },
      {
        source_provider: "tvmaze",
        provider_show_id: "tvmaze:36841",
        air_timestamp: Date.UTC(2026, 8, 17, 12),
        air_date: "2026-09-17T12:00:00+00:00",
        normalized_title: "hotones",
        media_type: "tv",
        season_number: 31,
        episode_number: 1,
        name: "Ryan Reynolds & Kenneth Branagh ... While Eating Spicy Wings",
        tmdb_id: 72649,
        tvmaze_id: 36841,
      },
      {
        source_provider: "tvmaze",
        provider_show_id: "tvmaze:36841",
        air_timestamp: Date.UTC(2026, 8, 24, 12),
        air_date: "2026-09-24T12:00:00+00:00",
        normalized_title: "hotones",
        media_type: "tv",
        season_number: 31,
        episode_number: 2,
        name: "TBA .... While Eating Spicy Wings",
        tmdb_id: 72649,
        tvmaze_id: 36841,
      },
    ],
    fixtureNowMs,
    { media_type: "tv", tmdb_id: 72649 }
  );
  const hotOnesCanonicalEpisode = episodeFromEvent(hotOnesElidedAliasRows[0]);
  const hotOnesFollowingEpisode = episodeFromEvent(hotOnesElidedAliasRows[1]);
  assertValidation(
    hotOnesElidedAliasRows.length === 2 &&
      hotOnesElidedAliasRows[0]?.source_provider === "tvmaze" &&
      hotOnesCanonicalEpisode.seasonNumber === 30 &&
      hotOnesCanonicalEpisode.episodeNumber === 18 &&
      hotOnesCanonicalEpisode.name === "Ryan Reynolds & Kenneth Branagh... Spicy Wings" &&
      hotOnesCanonicalEpisode.airDate === "2026-09-17T12:00:00+00:00" &&
      hotOnesFollowingEpisode.seasonNumber === 31 &&
      hotOnesFollowingEpisode.episodeNumber === 2,
    "Same-day cross-provider aliases with elided episode names should recover tracked TMDB coordinates.",
    { hotOnesElidedAliasRows, hotOnesCanonicalEpisode, hotOnesFollowingEpisode }
  );
  assertValidation(
    isElidedEpisodeNameMatch("Part 1", "Part 2") === false &&
      isElidedEpisodeNameMatch("Episode 3", "Episode 3 ... Spicy Wings") === false &&
      isElidedEpisodeNameMatch(
        "The Long Night Before Dawn",
        "The Long Night Before Dawn (Extended)"
      ) === true,
    "Elided-name alias evidence should reject short or generic names.",
    {}
  );
  assertValidation(
    fixtureUserProjection?.events.some((event) => event.showId === "show-direct"),
    "Schedule projection did not include the direct provider-ID fixture event.",
    projectionPayload.metrics
  );
  assertValidation(
    fixtureUserProjection?.counts.some(
      (row) =>
        row.mediaFilter === "anime" &&
        row.routeId === "anilist:anime:8004" &&
        row.futureCount >= 1 &&
        row.unavailableCount >= 1
    ),
    "Schedule projection did not include the future anime count row.",
    fixtureUserProjection?.counts ?? []
  );
  const providerYearCount = fixtureUserProjection?.counts.find(
    (row) => row.mediaFilter === "tv" && row.routeId === "tmdb:tv:1016"
  );
  assertValidation(
    providerYearCount?.availableCount === 0 &&
      providerYearCount?.futureCount === 2 &&
      providerYearCount?.unavailableCount === 2,
    "Schedule projection count should suppress watched provider-year episodes.",
    providerYearCount
  );
  const sameDayMultiDropDelta = byShowId.get("show-same-day-multi-drop");
  const sameDayMultiDropNumbers =
    sameDayMultiDropDelta?.upcomingEpisodes?.map((episode) => episode.episodeNumber) ??
    [];
  const sameDayMultiDropEvents =
    fixtureUserProjection?.events
      .filter((event) => event.showId === "show-same-day-multi-drop")
      .map((event) => event.episodeNumber)
      .sort((a, b) => a - b) ?? [];
  const sameDayMultiDropCount = fixtureUserProjection?.counts.find(
    (row) => row.mediaFilter === "tv" && row.routeId === "tmdb:tv:1034"
  );
  assertValidation(
    sameDayMultiDropDelta?.nextScheduled?.episodeNumber === 1 &&
      sameDayMultiDropNumbers.join(",") === "1,2,3",
    "Same-day multi-episode drops should keep adjacent TMDB episodes when TVMaze only has a timed first episode.",
    sameDayMultiDropDelta
  );
  assertValidation(
    sameDayMultiDropEvents.join(",") === "1,2,3" &&
      sameDayMultiDropCount?.futureCount === 3 &&
      sameDayMultiDropCount?.unavailableCount === 3,
    "Schedule projections should materialize every episode in a same-day multi-drop.",
    { sameDayMultiDropEvents, sameDayMultiDropCount }
  );
  const watchedAnchorDriftCount = fixtureUserProjection?.counts.filter(
    (row) => row.routeId === "tmdb:tv:1018"
  );
  assertValidation(
    (watchedAnchorDriftCount?.length ?? 0) === 0,
    "Schedule projection count should suppress exact watched anchors even when aggregate count is stale.",
    watchedAnchorDriftCount
  );
  const adjacentDateDuplicateEvents =
    fixtureUserProjection?.events.filter(
      (event) => event.showId === "show-adjacent-date-duplicate"
    ) ?? [];
  assertValidation(
    adjacentDateDuplicateEvents.length === 1 &&
      adjacentDateDuplicateEvents[0]?.sourceProvider === "tvmaze" &&
      adjacentDateDuplicateEvents[0]?.date === "2026-05-13",
    "Adjacent-date direct and title-fallback schedule duplicates should collapse to the direct row.",
    adjacentDateDuplicateEvents
  );
  assertValidation(
    projectionPayload.metrics.users === 1 && projectionPayload.metrics.eventCount > 0,
    "Schedule projection payload did not generate covered user rows.",
    projectionPayload.metrics
  );
  assertValidation(
    projectionParity.missingEvents.length === 0 &&
      projectionParity.extraEvents.length === 0 &&
      projectionParity.missingCounts.length === 0 &&
      projectionParity.extraCounts.length === 0,
    "Schedule projection parity check diverged from legacy provider-event matching.",
    projectionParity
  );
  assertValidation(
    staleAniListCacheDeltas.length === 1 &&
      staleAniListCacheDeltas[0].canonicalKey === "schedule-cache:anilist:173172" &&
      staleAniListCacheDeltas[0].totalEpisodes === 11 &&
      staleAniListCacheDeltas[0].latestReleased?.episodeNumber === 11 &&
      staleAniListCacheDeltas[0].scheduleCacheMaintenance === true,
    "Finished AniList provider cache rows beyond provider total should emit cache-only maintenance.",
    { staleAniListCacheDeltas }
  );

  return {
    checks: 26,
    facts: facts.size,
    issues: issues.length,
    deltas: deltas.length,
    projectedEvents: projectionPayload.metrics.eventCount,
    projectedCountRows: projectionPayload.metrics.countRowCount,
    tmdbAuthFallback,
    providerFetchTimeout,
  };
}

function printHelp() {
  console.log(`
Schedule confidence reconciler

Commands:
  init                         Create the local SQLite schema.
  reset-local                  Clear local SQLite reconciliation tables.
  import-convex                Import compact tracked library rows from Convex.
  seed-fixtures                Seed deterministic provider/library fixtures.
  seed-synthetic-events        Seed provider events for token-protected dev synthetic rows after import.
  reconcile                    Reconcile library rows against SQLite provider events.
  audit                        Write an audit report JSON.
  dashboard                    Start local internal audit dashboard.
  apply-convex                 Apply exported compact deltas to Convex.
                               Also applies user schedule projections unless --skip-schedule-projections is set.
                               Also prunes provider-invalid schedule cache rows unless --skip-schedule-cache-maintenance is set.
  apply-schedule-projections   Apply only user schedule projections to Convex from the local SQLite state.
  compare-schedule-projections Compare generated projection rows with legacy provider-event matching.
  diagnose-projections         Explain whether a user's date range uses projections or falls back.
  seed-dev-cases               Seed token-protected synthetic rows into dev Convex.
  snapshot-dev-cases           Print token-protected synthetic dev row state.
  cleanup-dev-cases            Delete token-protected synthetic dev rows.
  validate-fixtures            Reset a validation DB, seed, reconcile, audit, and assert behavior.
  validate-dev-workflow        Run the dev Convex -> SQLite -> Convex workflow and assert synthetic edge cases.

Common flags:
  --db <path>                  SQLite path. Default: ${defaultDbPath}
  --deltas <path>              Delta JSON path. Default: ${defaultDeltaPath}
  --audit <path>               Audit JSON path. Default: ${defaultAuditPath}
  --host <host>                 Dashboard host. Default: 127.0.0.1
  --port <port>                 Dashboard port. Default: 8787
  --fetch-providers            During reconcile, call real provider APIs for imported library rows.
  --no-fetch-providers         For validate-dev-workflow only, skip real provider API hydration.
  --now-ms <epoch-ms>           Override reconcile clock for deterministic verification.
`);
}

async function main() {
  loadEnvFile(path.join(repoRoot, ".env.local"));
  loadEnvFile(path.join(repoRoot, ".env"));
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  const dbPath = path.resolve(String(getFlag(flags, "db", defaultDbPath)));
  const deltaPath = path.resolve(String(getFlag(flags, "deltas", defaultDeltaPath)));
  const auditPath = path.resolve(String(getFlag(flags, "audit", defaultAuditPath)));
  ensureDir(defaultWorkDir, true);

  if (command === "validate-fixtures") {
    const validationDbPath = path.resolve(
      String(getFlag(flags, "db", path.join(defaultWorkDir, "validation.sqlite")))
    );
    if (existsSync(validationDbPath)) {
      const db = openDb(validationDbPath);
      initDb(db);
      db.exec(`
        DELETE FROM library_items;
        DELETE FROM provider_events;
        DELETE FROM release_facts;
        DELETE FROM convex_deltas;
        DELETE FROM audit_issues;
        DELETE FROM runs;
      `);
      db.close();
    }
    const db = openDb(validationDbPath);
    const seeded = seedFixtures(db);
    const summary = await reconcile(db, {
      nowMs: fixtureNowMs,
      runId: "fixture-validation",
      mode: "fixtures",
    });
    const exported = exportDeltas(db, deltaPath);
    const audited = auditReport(db, auditPath);
    const validated = await validateFixtureResults(db, summary, deltaPath);
    db.close();
    console.log(JSON.stringify({ seeded, summary, exported, audited, validated }, null, 2));
    return;
  }

  const db = openDb(dbPath);
  initDb(db);
  try {
    if (command === "validate-dev-workflow") {
      console.log(JSON.stringify(await runDevWorkflow(db, {
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
        pageSize: Number(getFlag(flags, "page-size", 100)),
        batchSize: Number(getFlag(flags, "batch-size", 25)),
        deltaPath,
        auditPath,
        beforePath: path.resolve(String(getFlag(flags, "before", defaultDevBeforePath))),
        afterPath: path.resolve(String(getFlag(flags, "after", defaultDevAfterPath))),
        reportPath: path.resolve(String(getFlag(flags, "report", defaultDevWorkflowReportPath))),
        fetchProviders: !flags.has("no-fetch-providers"),
      }), null, 2));
      return;
    }
    if (command === "init") {
      console.log(JSON.stringify({ dbPath, initialized: true }, null, 2));
      return;
    }
    if (command === "reset-local") {
      db.exec(`
        DELETE FROM library_items;
        DELETE FROM provider_events;
        DELETE FROM release_facts;
        DELETE FROM convex_deltas;
        DELETE FROM audit_issues;
        DELETE FROM runs;
      `);
      console.log(JSON.stringify({ dbPath, reset: true }, null, 2));
      return;
    }
    if (command === "seed-fixtures") {
      console.log(JSON.stringify(seedFixtures(db), null, 2));
      return;
    }
    if (command === "seed-synthetic-events") {
      console.log(JSON.stringify(seedSyntheticProviderEvents(db), null, 2));
      return;
    }
    if (command === "import-convex") {
      console.log(JSON.stringify(await importConvex(db, {
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
        pageSize: Number(getFlag(flags, "page-size", 100)),
      }), null, 2));
      return;
    }
    if (command === "reconcile") {
      let capture;
      if (flags.has("capture-shadow")) {
        try {
          capture = (await import("./catalogue-capture.mjs")).captureRun();
        } catch (error) {
          console.warn("Catalogue capture disabled for this run", error.code ?? error.name);
        }
      }
      const nowMs = flags.has("now-ms") ? Number(getFlag(flags, "now-ms", Date.now())) : Date.now();
      let canary, shared;
      const nightly = capture && flags.has("fetch-providers") && !flags.has("now-ms");
      if (nightly && existsSync(path.join(path.dirname(dbPath), "enable-shared-catalogue"))) {
        try {
          shared = await import("./shared-catalogue.mjs");
        } catch (error) {
          console.warn("Shared catalogue disabled for this run", error.code ?? error.name);
        }
      }
      if (!shared && nightly &&
          existsSync(path.join(path.dirname(dbPath), "enable-lupin-canary"))) {
        try {
          canary = await import("./catalogue-canary.mjs");
        } catch (error) {
          console.warn("Catalogue canary disabled for this run", error.code ?? error.name);
        }
      }
      const summary = await reconcile(db, {
        shared, canary, capture, nowMs,
        fetchProviders: flags.has("fetch-providers"),
        mode: flags.has("fetch-providers") ? "providers" : "local",
      });
      const exported = exportDeltas(db, deltaPath);
      capture?.save(path.join(path.dirname(dbPath), "shadow"), summary.runId,
        nowMs, flags.has("fetch-providers"), deltaPath);
      console.log(JSON.stringify({ summary, exported }, null, 2));
      return;
    }
    if (command === "audit") {
      console.log(JSON.stringify(auditReport(db, auditPath), null, 2));
      return;
    }
    if (command === "dashboard") {
      await startDashboard(dbPath, {
        host: getFlag(flags, "host", "127.0.0.1"),
        port: Number(getFlag(flags, "port", 8787)),
      });
      return;
    }
    if (command === "apply-convex") {
      console.log(JSON.stringify(await applyConvex(deltaPath, {
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
        batchSize: Number(getFlag(flags, "batch-size", 25)),
        runId: getFlag(flags, "run-id", undefined),
        shadowDirectory: flags.has("capture-shadow") ? path.join(path.dirname(dbPath), "shadow") : undefined,
        applyScheduleProjections: !flags.has("skip-schedule-projections"),
        applyScheduleCacheMaintenance: !flags.has("skip-schedule-cache-maintenance"),
        db,
      }), null, 2));
      return;
    }
    if (command === "apply-schedule-projections") {
      console.log(JSON.stringify(await applyScheduleProjections(db, {
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
        runId: getFlag(flags, "run-id", undefined),
        generatedAt: flags.has("generated-at")
          ? Number(getFlag(flags, "generated-at", Date.now()))
          : undefined,
        nowMs: flags.has("now-ms")
          ? Number(getFlag(flags, "now-ms", Date.now()))
          : undefined,
        scheduleStartDate: getFlag(flags, "schedule-start-date", undefined),
        scheduleEndDate: getFlag(flags, "schedule-end-date", undefined),
        countWindowStartDate: getFlag(flags, "count-window-start-date", undefined),
        countWindowEndDate: getFlag(flags, "count-window-end-date", undefined),
        allowUnappliedDeltas: flags.has("allow-unapplied-deltas"),
      }), null, 2));
      return;
    }
    if (command === "compare-schedule-projections") {
      const projectionOptions = {
        generatedAt: flags.has("generated-at")
          ? Number(getFlag(flags, "generated-at", Date.now()))
          : undefined,
        nowMs: flags.has("now-ms")
          ? Number(getFlag(flags, "now-ms", Date.now()))
          : undefined,
        scheduleStartDate: getFlag(flags, "schedule-start-date", undefined),
        scheduleEndDate: getFlag(flags, "schedule-end-date", undefined),
        countWindowStartDate: getFlag(flags, "count-window-start-date", undefined),
        countWindowEndDate: getFlag(flags, "count-window-end-date", undefined),
      };
      const projected = buildScheduleProjectionPayload(db, projectionOptions);
      const legacy = buildLegacyScheduleProjectionPayload(db, projectionOptions);
      const parity = compareProjectionParity(projected, legacy);
      const ok =
        parity.missingEvents.length === 0 &&
        parity.extraEvents.length === 0 &&
        parity.missingCounts.length === 0 &&
        parity.extraCounts.length === 0;
      console.log(JSON.stringify({
        ok,
        projected: projected.metrics,
        legacy: legacy.metrics,
        scheduleStartDate: projected.scheduleStartDate,
        scheduleEndDate: projected.scheduleEndDate,
        countWindowStartDate: projected.countWindowStartDate,
        countWindowEndDate: projected.countWindowEndDate,
        parity,
      }, null, 2));
      if (!ok) {
        process.exitCode = 1;
      }
      return;
    }
    if (command === "diagnose-projections") {
      console.log(JSON.stringify(await diagnoseScheduleProjection({
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
        userId: getFlag(flags, "user-id", undefined),
        startDate: getFlag(flags, "start-date", undefined),
        endDate: getFlag(flags, "end-date", undefined),
        mediaFilter: getFlag(flags, "media-filter", "all"),
        nowMs: flags.has("now-ms")
          ? Number(getFlag(flags, "now-ms", Date.now()))
          : undefined,
      }), null, 2));
      return;
    }
    if (command === "seed-dev-cases") {
      console.log(JSON.stringify(await seedDevCases({
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
        reset: !flags.has("no-reset"),
      }), null, 2));
      return;
    }
    if (command === "snapshot-dev-cases") {
      console.log(JSON.stringify(await snapshotDevCases({
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
      }), null, 2));
      return;
    }
    if (command === "cleanup-dev-cases") {
      console.log(JSON.stringify(await cleanupDevCases({
        convexUrl: getFlag(flags, "convex-url", undefined),
        importToken: getFlag(flags, "token", undefined),
      }), null, 2));
      return;
    }
    printHelp();
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

export {
  singleTimedRelease,
  getLibraryItems, applyManualProviderLink, findEventsForItem, findProviderConflicts,
  findProviderReleaseDateConflicts, getHistoricalReleaseCeiling, episodeFromEvent,
  dedupeSingleShowEventsForSchedule, isTerminalLifecycleStatus, scheduleLookaheadMs,
  getScheduleAbsoluteSeasonOffsets, isProjectedScheduleEventWatched, parseWatchedEpisodeAnchors,
  getDenseTmdbReleasedEpisodeCeiling,
  applyReleaseDeltaBatches, recordAppliedBatch, loadEnvFile, fetchTmdbDetails, fetchTvMazeEpisodes, dedupeProviderEventsForReleaseFact,
  initDb, upsertLibraryItem, reconcile, rememberProviderCatalogue, buildFreshCatalogueCachePrunes,
  isUnconfirmedProviderPlaceholder, hydrateProviderEventsFromRealApis };

// The optional resolver imports this module's pure helpers. Let module evaluation
// finish before it loads, otherwise awaiting main here creates a cyclic await.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  if (error?.details) {
    console.error(JSON.stringify(error.details, null, 2));
  }
  process.exitCode = 1;
});
