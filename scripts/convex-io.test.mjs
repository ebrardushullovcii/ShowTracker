import test from "node:test";
import assert from "node:assert/strict";
import { getFunctionName } from "convex/server";
import * as profileStats from "../convex/stats.ts";
import { applyReleaseDeltas, exportTrackedLibrary } from "../convex/scheduleConfidence.ts";
import { getFutureUpcomingCountsForWatchlist, getFutureUpcomingCountsForWatchlistForUser } from "../convex/schedule.ts";
import { check as checkWatchlistPush, devicesForDelivery } from "../convex/watchlistPush.ts";
import { getWatchlistScheduleAttentionCount } from "../lib/tracking/home-watchlist-visibility.ts";
import { watchlistDayStart } from "../lib/tracking/watchlist-episode-timing.ts";
import { getWatchlistNotificationBody } from "../lib/tracking/watchlist-notification-copy.ts";
import { backfillPage } from "../convex/watchedEpisodeRanges.ts";
import {
  findShowByLookupForRefresh,
  getHomeActiveFeed, getHomePausedFeed, getHomeWatchingWithOthersFeed, getHomeNotStartedFeed,
  getLibrary, getLibraryCounts, getRecommendations, getRecommendationSeedsByMedia, getTrackedIds,
  toggleEpisodeWatched, unmarkEpisodesWatchedFrom, resetUserTrackingDataBatch,
  addToWatchlist, applyAnimeRelationSync, removeFromWatchlist, undoRemoveFromWatchlist, forgetRemovedTitle, setWatchlistStatus, setFavoriteStatus, getUserShowTracking, getWatchedSeasonProgress, getRelatedAnimeForShow,
} from "../convex/shows.ts";
import { buildWatchedEpisodeRanges } from "../lib/tracking/watched-episode-ranges.ts";
import { DatabaseSync } from "node:sqlite";
import { applyReleaseDeltaBatches, initDb, reconcile, upsertLibraryItem } from "./schedule-confidence.mjs";
import { ScheduleCacheWriter } from "../convex/lib/scheduleCacheWriter.ts";
import { encodeCacheIdentities, writeScheduleCacheBucket, deleteScheduleCacheBucket } from "../convex/lib/scheduleCacheIndex.ts";
import { backfillPage as backfillCacheIndexPage } from "../convex/scheduleCacheIndex.ts";
import { upsertScheduleBucketInternal } from "../convex/schedule.ts";
import { database } from "./convex-test-db.mjs";
import { showFavorite, showRemoved, showRestored, showStatus } from "../lib/tracking/optimistic.ts";

const token = "test-only-token";

test("production-redacted budget errors split batches and mark only committed deltas", async () => {
  const deltas = Array.from({ length: 25 }, (_, id) => ({ id }));
  const committed = [], marked = [], calls = [];
  const results = await applyReleaseDeltaBatches(deltas, {
    batchSize: 25,
    applyBatch: async batch => {
      calls.push(batch.length);
      if (batch.length > 5) throw Object.assign(new Error("Server Error"), { data: { code: "SCHEDULE_CACHE_BATCH_BUDGET" } });
      committed.push(...batch.map(delta => delta.id));
      return batch.length;
    },
    onApplied: batch => marked.push(...batch.map(delta => delta.id)),
  });
  assert.equal(calls[0], 25);
  assert.deepEqual(committed, deltas.map(delta => delta.id));
  assert.deepEqual(marked, committed);
  assert.equal(results.reduce((sum, count) => sum + count, 0), 25);
  let attempts = 0;
  await assert.rejects(() => applyReleaseDeltaBatches(deltas, {
    batchSize: 25,
    applyBatch: async () => { attempts++; throw new Error("Invalid provider evidence"); },
    onApplied: () => assert.fail("Failed deltas must not be marked applied"),
  }), /Invalid provider evidence/);
  assert.equal(attempts, 1);
});

function withCacheIndex(seed) {
  return { ...structuredClone(seed), scheduleCacheIndexState: [{ _id: "coverage", version: 1, complete: true }],
    scheduleCacheIndex: seed.scheduleCache.map((row, i) => ({ _id: `header${i}`, bucketId: row._id, date: row.date,
      mediaType: row.mediaType, identities: encodeCacheIdentities(row.episodes) })) };
}

test("identity index preserves moved dates, cross-media aliases, season titles, duplicates and unrelated entries", async () => {
  process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = token;
  const oldDate = "2026-10-14", date = "2026-10-15";
  const entry = (showId, normalizedTitle, seasonNumber, episodeNumber, airDate, name = "Moved") =>
    ({ showId, normalizedTitle, episode: { seasonNumber, episodeNumber, airDate, name } });
  const bucket = (id, date, mediaType, entries) => ({ _id: id, date, mediaType, episodes: JSON.stringify(entries), lastUpdated: 1 });
  const unrelated = entry("tvmaze:999", "unrelated", 2, 1, oldDate);
  const seed = { scheduleCache: [
    bucket("old", oldDate, "tv", [entry("tvmaze:1", "example", 2, 2, oldDate), unrelated]),
    bucket("alias", oldDate, "anime", [entry("anilist:456", "examplefinalseason", 2, 2, oldDate)]),
    bucket("new", date, "tv", [unrelated]), bucket("duplicate", date, "tv", [entry("tvmaze:1", "example", 2, 2, date)]),
    ...Array.from({ length: 100 }, (_, i) => bucket(`unrelated${i}`, `2025-${String(Math.floor(i / 28) + 1).padStart(2,"0")}-${String(i % 28 + 1).padStart(2,"0")}`, "tv",
      [entry(`tvmaze:${1000+i}`, `unrelated${i}`, 1, 1, "2025-01-01", "x".repeat(2048))])),
  ] };
  const args = { importToken: token, runId: "index-parity", generatedAt: Date.parse(date), deltas: [{
    canonicalKey: "tvmaze:1", title: "Example", mediaType: "tv", providerIds: { tvmazeId: 1 }, matchConfidence: "direct_id",
    releaseState: "unknown", reconciledAt: Date.parse(date), scheduleCacheMaintenance: true,
    latestReleased: { seasonNumber: 1, episodeNumber: 1, airDate: "2023-10-05", name: "Old" },
    nextScheduled: { seasonNumber: 2, episodeNumber: 2, airDate: date, name: "Moved" },
  }] };
  const before = database(seed), after = database(withCacheIndex(seed));
  await applyReleaseDeltas._handler(before, args);
  const result = await applyReleaseDeltas._handler(after, args);
  const cache = instance => instance.tables.scheduleCache.map(({ date, mediaType, episodes }) => ({ date, mediaType, episodes }));
  assert.deepEqual(cache(after), cache(before));
  assert.deepEqual(JSON.parse(after.tables.scheduleCache.find(row => row._id === "old").episodes), [unrelated]);
  assert.equal(JSON.parse(after.tables.scheduleCache.find(row => row._id === "alias").episodes).length, 0);
  assert.ok(!after.tables.scheduleCacheIndex.some(row => row.bucketId === "duplicate"));
  assert.ok(after.reads.scheduleCache < 10);
  assert.ok(after.bytes.scheduleCache + after.bytes.scheduleCacheIndex < before.bytes.scheduleCache * 0.15);
  for (const row of after.tables.scheduleCache) {
    const header = after.tables.scheduleCacheIndex.find(header => header.bucketId === row._id);
    assert.equal(header.identities, encodeCacheIdentities(row.episodes));
  }
  const replay = await applyReleaseDeltas._handler(after, args);
  assert.equal(replay.scheduleCacheBucketsWritten, 0);
  assert.ok(result.scheduleCacheIndexRowsRead > 100);
});

test("cache index sees earlier staged edits/inserts and never reloads deleted buckets", async () => {
  const date = "2026-10-15";
  const episodes = showId => JSON.stringify([{ showId, normalizedTitle: showId, episode: { seasonNumber: 1, episodeNumber: 1 } }]);
  const instance = database(withCacheIndex({ scheduleCache: [{ _id: "bucket", mediaType: "tv", date, episodes: episodes("a"), lastUpdated: 1 }] }));
  const cache = new ScheduleCacheWriter(instance);
  const [row] = await cache.readRange("tv", date, date, identity => identity.showId === "a");
  cache.write(row, { episodes: episodes("b") });
  assert.equal((await cache.readRange("tv", date, date, identity => identity.showId === "b")).length, 1);
  assert.equal((await cache.readRange("tv", date, date, identity => identity.showId === "a")).length, 0);
  cache.delete(row);
  assert.equal((await cache.readRange("tv", date, date, identity => identity.showId === "a")).length, 0);
  cache.insert({ date, mediaType: "tv", episodes: episodes("c"), lastUpdated: 2 });
  assert.equal((await cache.readRange("tv", date, date, identity => identity.showId === "c")).length, 1);
  await cache.flush();
  assert.equal(instance.tables.scheduleCache.length, 1);
  assert.equal(instance.tables.scheduleCacheIndex.length, 1);
  assert.equal(instance.tables.scheduleCacheIndex[0].identities, encodeCacheIdentities(episodes("c")));
});

test("cache index backfill activates only after full coverage and hydration maintains it atomically", async () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ _id: `bucket${i}`, _creationTime: i,
    mediaType: "tv", date: `2026-10-${String(i+1).padStart(2,"0")}`, episodes: "[]", lastUpdated: 1 }));
  const instance = database({ scheduleCache: rows });
  const first = await backfillCacheIndexPage._handler(instance, { paginationOpts: { cursor: null, numItems: 20 } });
  assert.equal(first.isDone, false);
  assert.equal(instance.tables.scheduleCacheIndexState, undefined);
  const fallback = new ScheduleCacheWriter(instance);
  assert.equal((await fallback.readRange("tv", "2026-10-01", "2026-10-21", () => false)).length, 21);
  await backfillCacheIndexPage._handler(instance, { paginationOpts: { cursor: first.continueCursor, numItems: 20 } });
  assert.equal(instance.tables.scheduleCacheIndexState[0].complete, true);
  assert.deepEqual(instance.tables.scheduleCache, rows);
  const entries = [{ showId: "tvmaze:1", normalizedTitle: "example", episode: { seasonNumber: 1, episodeNumber: 1 } }];
  await upsertScheduleBucketInternal._handler(instance, { date: "2026-10-01", mediaType: "tv", episodes: JSON.stringify(entries), lastUpdated: 2 });
  assert.equal(instance.tables.scheduleCacheIndex.find(row => row.bucketId === "bucket0").identities, encodeCacheIdentities(JSON.stringify(entries)));
  const id = await writeScheduleCacheBucket(instance, null, { date: "2026-11-01", mediaType: "anime", episodes: JSON.stringify(entries), lastUpdated: 3 });
  assert.ok(instance.tables.scheduleCacheIndex.some(row => row.bucketId === id));
  await deleteScheduleCacheBucket(instance, id);
  assert.ok(!instance.tables.scheduleCacheIndex.some(row => row.bucketId === id));
});

test("cache budget is a structured Convex error and stops before any cache writes", async () => {
  const date = "2026-10-15";
  const instance = database({ scheduleCache: [{ _id: "bucket", mediaType: "tv", date, episodes: "[]", lastUpdated: 1 }] });
  const cache = new ScheduleCacheWriter(instance, 1);
  await assert.rejects(() => cache.readDate("tv", date), error => error.data?.code === "SCHEDULE_CACHE_BATCH_BUDGET");
  assert.equal(instance.writes, 0);
});
function librarySeed() {
  const watched = Array.from({ length: 1200 }, (_, i) => ({ _id: `w${i}`, userId: "u", showId: "s", season: 1, episode: i + 1, watchedAt: i + 1, watchCount: 2, runtime: 25, watchHistory: [i + 1, i + 2], sourceEpisodeId: `import:episode:${i}` }));
  return {
    watchedEpisodes: watched,
    shows: [{ _id: "s", title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 1201, releasedEpisodes: 1201, status: "returning", lastUpdated: 1 }],
    userShows: [{ _id: "us", userId: "u", showId: "s", status: "watching", watchedEpisodesCount: 1200, lastWatchedAt: 1200, addedAt: 1 }],
    feedProjections: [{ _id: "p", userId: "u", showId: "s", userShowId: "us", title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 1201, status: "watching", watchedEpisodesCount: 1200, lastWatchedAt: 1200, remainingEpisodes: 1, updatedAt: 1, scheduleProjectionUpdatedAt: 1 }],
  };
}

test("Library counts only released episodes and picks up a premiere without changing tracking", async () => {
  const instance = database({
    users: [{ _id: "u" }],
    shows: [{ _id: "s", title: "3 Body Problem", mediaType: "tv", status: "returning", totalEpisodes: 14, releasedEpisodes: 8 }],
    userShows: [{ userId: "u", showId: "s", mediaType: "tv", status: "watching", watchedEpisodesCount: 8, addedAt: 1 }],
  });
  const ctx = { db: instance.db, auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
  const progress = async (args) => {
    const [item] = await getLibrary._handler(ctx, args);
    const { status, totalEpisodes, watchedEpisodes, remainingEpisodes, progressPercent } = item;
    return { status, totalEpisodes, watchedEpisodes, remainingEpisodes, progressPercent };
  };
  const saved = { status: "watching", totalEpisodes: 14, watchedEpisodes: 8 };
  assert.deepEqual(await progress({}), { ...saved, remainingEpisodes: 0, progressPercent: 100 });
  instance.tables.shows[0].releasedEpisodes = 9;
  assert.deepEqual(await progress({ mediaType: "tv", status: "watching" }),
    { ...saved, remainingEpisodes: 1, progressPercent: 89 });
  assert.equal(instance.writes, 0);
  assert.equal(instance.reads.shows, 2);
  assert.equal(instance.reads.watchedEpisodes, undefined);
});

test("Library handles incomplete schedules, long series and movies", async () => {
  // title, media type, announced, released, watched, left, percent
  const cases = [
    ["Delicious in Dungeon", "tv", 25, 24, 24, 0, 100],
    ["Airing anime", "anime", 12, 8, 6, 2, 75],
    ["Before premiere", "tv", 8, 0, 0, 0, null],
    ["Open ended", "anime", undefined, 10, 4, 6, 40],
    ["Unknown release count", "tv", 10, undefined, 4, 6, 40],
    ["Unknown schedule", "tv", undefined, undefined, 0, null, null],
    ["Long running", "tv", 1225, 1224, 1223, 1, 99],
    ["Movie", "movie", 1, 0, 0, 1, 0],
  ];
  const instance = database({
    users: [{ _id: "u" }],
    shows: cases.map(([title, mediaType, totalEpisodes, releasedEpisodes]) =>
      ({ _id: title, title, mediaType, totalEpisodes, releasedEpisodes, status: "returning" })),
    userShows: cases.map(([showId, mediaType, , , watchedEpisodesCount]) =>
      ({ userId: "u", showId, mediaType, status: "watching", watchedEpisodesCount, addedAt: 1 })),
  });
  const ctx = { db: instance.db, auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
  const items = await getLibrary._handler(ctx, {});
  for (const [title, , , , , remaining, percent] of cases) {
    const item = items.find(row => row.title === title);
    assert.deepEqual([item.remainingEpisodes, item.progressPercent], [remaining, percent], title);
  }
});

test("Library category counts read only selected and untyped rows, preserving legacy totals", async () => {
  const instance = database({
    users: [{ _id: "u" }],
    shows: [{ _id: "old-tv", mediaType: "tv" }, { _id: "old-movie", mediaType: "movie" }],
    userShows: [
      { userId: "u", showId: "typed-tv", mediaType: "tv", status: "watching" },
      { userId: "u", showId: "typed-movie", mediaType: "movie", status: "completed" },
      { userId: "u", showId: "old-tv", status: "watching" },
      { userId: "u", showId: "old-movie", status: "plan_to_watch" },
      { userId: "u", showId: "missing", status: "paused" },
      { userId: "other", showId: "typed-tv", mediaType: "tv", status: "dropped" },
      { userId: "other", showId: "old-movie", status: "watching" },
    ],
  });
  const ctx = { db: instance.db, auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
  const all = await getLibraryCounts._handler(ctx, {});
  assert.deepEqual(all, { tv: { watching: 2 }, movie: { completed: 1, plan_to_watch: 1 } });
  assert.equal(instance.reads.userShows, 5);
  for (const mediaType of ["tv", "movie", "anime"]) {
    const before = instance.reads.userShows;
    const counts = await getLibraryCounts._handler(ctx, { mediaType });
    assert.deepEqual(counts, all[mediaType] ? { [mediaType]: all[mediaType] } : {});
    assert.equal(instance.reads.userShows - before, mediaType === "anime" ? 3 : 4);
  }
  assert.equal(instance.writes, 0);
  await instance.db.patch("u", { approvalStatus: "pending" });
  await assert.rejects(getLibraryCounts._handler(ctx, { mediaType: "tv" }), /approval/);
  await assert.rejects(getLibraryCounts._handler({
    ...ctx, auth: { getUserIdentity: async () => null },
  }, {}), /Sign in/);
});

function recommendationFixture(rows) {
  const instance = database({ users: [{ _id: "u" }], feedProjections: rows });
  const ctx = { db: instance.db, auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
  return { instance, ctx };
}

test("For You finds recent activity beyond 1,000 rows and leaves all Home sections and tracked IDs intact", async () => {
  const rows = Array.from({ length: 1001 }, (_, i) => {
    const id = i + 1;
    const mediaType = ["tv", "anime", "movie"][i % 3];
    const status = id === 1001 ? "watching"
      : ["watching", "paused", "completed", "plan_to_watch", "dropped"][Math.floor(i / 3) % 5];
    const lastWatchedAt = id === 1001 ? 9999 : (i * 193) % 1999;
    const watchedEpisodesCount = status === "plan_to_watch" ? 0 : status === "completed" ? 12 : 3;
    return {
      _id: `p${id}`, _creationTime: id, userId: "u", userShowId: `us${id}`, showId: `s${id}`,
      title: `Title ${id}`, mediaType, status, lastWatchedAt, homeSortAt: lastWatchedAt, updatedAt: id,
      ...(mediaType === "anime" ? { anilistId: id } : { tmdbId: id }),
      ...(status === "paused" ? { autoPausedAt: id } : {}),
      watchingWithOthers: status === "watching" && id % 2 === 0,
      watchedEpisodesCount, totalEpisodes: 12, remainingEpisodes: 12 - watchedEpisodesCount,
    };
  });
  const { instance, ctx } = recommendationFixture(rows);
  const home = () => Promise.all([
    getHomeActiveFeed, getHomePausedFeed, getHomeWatchingWithOthersFeed, getHomeNotStartedFeed,
  ].map(section => section._handler(ctx, { limit: 24 })));
  const before = await home();
  assert.ok(before.every(section => section.length > 0));
  const tracked = await getTrackedIds._handler(ctx, {});
  const reads = instance.reads.feedProjections;
  const result = await getRecommendationSeedsByMedia._handler(ctx, { limitPerType: 10 });
  assert.ok(instance.reads.feedProjections - reads < 100);
  assert.equal(result.anime[0].anilistId, 1001);
  const beforeInvalidLimit = instance.reads.feedProjections;
  assert.deepEqual(await getRecommendationSeedsByMedia._handler(ctx, { limitPerType: NaN }), result);
  assert.ok(instance.reads.feedProjections - beforeInvalidLimit < 100);
  for (const mediaType of ["tv", "anime", "movie"]) {
    const fullScan = await getRecommendations._handler(ctx, { mediaType, limit: 10 });
    assert.deepEqual(result[mediaType], fullScan);
  }
  assert.deepEqual(await home(), before);
  assert.deepEqual(await getTrackedIds._handler(ctx, {}), tracked);
  assert.equal(instance.writes, 0);
});

test("For You finishes ties, skips invalid and duplicate seeds, and respects account boundaries", async () => {
  const base = librarySeed().feedProjections[0];
  const rows = [
    { title: "Earlier duplicate", tmdbId: 11, lastWatchedAt: 90 },
    { title: "Later duplicate", tmdbId: 11, lastWatchedAt: 90 },
    { title: "Ineligible", status: "plan_to_watch", watchedEpisodesCount: 0, lastWatchedAt: 200 },
    { title: "Missing ID", tmdbId: undefined, lastWatchedAt: 190 },
    { title: "Other account", userId: "other", lastWatchedAt: 180 },
    { title: "Paused", status: "paused", tmdbId: 12, lastWatchedAt: 80, watchedEpisodesCount: 4 },
    { title: "Alphabetical tie", tmdbId: 13, lastWatchedAt: 80, watchedEpisodesCount: 4 },
    { title: "Lower progress", tmdbId: 14, lastWatchedAt: 80, watchedEpisodesCount: 1 },
    { title: "MAL only", mediaType: "anime", tmdbId: undefined, malId: 17, lastWatchedAt: 75 },
    { title: "Planned", status: "plan_to_watch", tmdbId: 15, lastWatchedAt: 0, watchedEpisodesCount: 1 },
    { title: "Dropped", status: "dropped", tmdbId: 16, lastWatchedAt: 0, watchedEpisodesCount: 2 },
  ].map((row, i) => ({ ...base, ...row, _id: `p${i}`, _creationTime: i + 1 }));
  const { instance, ctx } = recommendationFixture(rows);
  const result = await getRecommendationSeedsByMedia._handler(ctx, { limitPerType: 2 });
  assert.deepEqual(result.tv.map(seed => seed.title), ["Earlier duplicate", "Alphabetical tie"]);
  assert.equal(result.anime[0].id, "jikan:anime:17");
  assert.deepEqual(result.movie, []);
  const more = await getRecommendationSeedsByMedia._handler(ctx, { limitPerType: 5 });
  assert.equal(more.tv[4].title, "Dropped");
  assert.deepEqual(more.tv, await getRecommendations._handler(ctx, { mediaType: "tv", limit: 5 }));
  await instance.db.patch("u", { approvalStatus: "pending" });
  await assert.rejects(getRecommendationSeedsByMedia._handler(ctx, {}), /approval/);
  await assert.rejects(getRecommendationSeedsByMedia._handler({
    ...ctx, auth: { getUserIdentity: async () => null },
  }, {}), /Sign in/);
});

test("For You's inputs carry title, year and last activity without reading anything extra", async () => {
  const base = librarySeed().feedProjections[0];
  const rows = [
    { title: "Dated", tmdbId: 21, firstAired: "2019-04-07", lastWatchedAt: 500, watchedEpisodesCount: 3, totalEpisodes: 10 },
    { title: "No date", mediaType: "movie", tmdbId: 22, firstAired: undefined, status: "plan_to_watch", lastWatchedAt: 400, watchedEpisodesCount: 0, totalEpisodes: 1 },
    { title: "Bad date", mediaType: "anime", tmdbId: undefined, anilistId: 23, firstAired: "TBA", status: "completed", lastWatchedAt: 300, watchedEpisodesCount: 12, totalEpisodes: undefined },
  ].map((row, i) => ({ ...base, ...row, _id: `p${i}`, _creationTime: i + 1 }));
  const { instance, ctx } = recommendationFixture(rows);
  const tracked = await getTrackedIds._handler(ctx, {});
  assert.equal(instance.reads.feedProjections, 3);
  assert.deepEqual(
    tracked.map(({ title, year, lastWatchedAt, status }) => ({ title, year, lastWatchedAt, status })),
    [
      { title: "Dated", year: 2019, lastWatchedAt: 500, status: base.status },
      { title: "No date", year: null, lastWatchedAt: 400, status: "plan_to_watch" },
      { title: "Bad date", year: null, lastWatchedAt: 300, status: "completed" },
    ]
  );
  const recent = await getRecommendationSeedsByMedia._handler(ctx, { limitPerType: 5 });
  assert.deepEqual(recent.tv, [{
    id: "tmdb:tv:21", tmdbId: 21, anilistId: base.anilistId, malId: base.malId, mediaType: "tv", title: "Dated",
    status: base.status, watchedEpisodesCount: 3, totalEpisodes: 10, year: 2019, lastWatchedAt: 500,
  }]);
  assert.deepEqual(
    recent.anime.map(({ title, status, totalEpisodes, year }) => ({ title, status, totalEpisodes, year })),
    [{ title: "Bad date", status: "completed", totalEpisodes: null, year: null }]
  );
  // A watchlist entry nobody started is still not recent activity.
  assert.deepEqual(recent.movie, []);
  assert.equal(instance.writes, 0);
});

function profileFixture() {
  const seed = librarySeed();
  seed.users = [{ _id: "u" }];
  seed.userProfiles = [
    { _id: "other", userId: "other", username: "Someone else" },
    { _id: "profile", userId: "u", username: "Alex", bio: "Hello", avatarUrl: "avatar", bannerUrl: "banner" },
  ];
  seed.shows.push(
    { _id: "a", mediaType: "anime", title: "Anime", episodeRuntime: 23 },
    { _id: "m", mediaType: "movie", title: "Movie", episodeRuntime: 90 },
  );
  seed.userShows.push(
    { _id: "ua", userId: "u", showId: "a", status: "watching", watchedEpisodesCount: 3, watchedTotalCount: 4 },
    { _id: "um", userId: "u", showId: "m", status: "completed", watchedEpisodesCount: 1 },
  );
  const instance = database(seed);
  const jobs = [];
  const run = (ref, args) => {
    const [module, name] = getFunctionName(ref).split(":");
    assert.equal(module, "stats");
    return profileStats[name]._handler(ctx, args);
  };
  const ctx = {
    ...instance, auth: { getUserIdentity: async () => ({ subject: "u|session" }) },
    scheduler: { runAfter: async (_delay, ref, args) => jobs.push(() => run(ref, args)) },
    runQuery: run, runMutation: run,
  };
  return { ctx, jobs };
}

test("Profile identity matches the legacy header without reading shows or episode history", async () => {
  const { ctx, jobs } = profileFixture();
  const identity = ({ username, bio, avatarUrl, bannerUrl }) => ({ username, bio, avatarUrl, bannerUrl });
  assert.equal(await profileStats.getUserStats._handler(ctx, {}), null);
  for (const profile of [
    {}, { username: "", tokenIdentifier: "id|alex_smith@example.com" },
    { username: undefined, tokenIdentifier: undefined, avatarUrl: undefined, bannerUrl: undefined },
  ]) {
    await ctx.db.patch("profile", profile);
    const expected = identity(await profileStats.getUserProfileSummary._handler(ctx, {}));
    const before = { ...ctx.reads };
    assert.deepEqual(await profileStats.getProfileIdentity._handler(ctx, {}), expected);
    for (const table of ["userShows", "shows", "watchedEpisodes"]) assert.equal(ctx.reads[table], before[table]);
  }
  assert.equal(jobs.length, 0);
  await profileStats.requestUserStatsRebuild._handler(ctx, {});
  await jobs.shift()();
  const before = { ...ctx.reads };
  const cached = await profileStats.getUserStats._handler(ctx, {});
  assert.deepEqual(identity(cached), await profileStats.getProfileIdentity._handler(ctx, {}));
  for (const table of ["userShows", "shows", "watchedEpisodes"]) assert.equal(ctx.reads[table], before[table]);
  await ctx.db.patch("u", { approvalStatus: "pending" });
  await assert.rejects(profileStats.getProfileIdentity._handler(ctx, {}), /approval/);
  await assert.rejects(profileStats.getProfileIdentity._handler({ ...ctx, auth: { getUserIdentity: async () => null } }, {}), /Sign in/);
});

test("a removed title comes back exactly as it was, once, and only while it is kept", async () => {
  const { ctx } = profileFixture();
  const later = [];
  ctx.scheduler = { runAfter: async (delay, ref, args) => later.push({ delay, name: getFunctionName(ref), args }) };
  const show = { title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 4000, releasedEpisodes: 4000, totalSeasons: 1, status: "returning" };
  const { _id: showId } = ctx.tables.shows.find(row => row.tmdbId === 1);
  const mine = row => row.userId === "u" && row.showId === showId;
  // Longer than one document holds, with everything an import and a rewatch leave behind.
  ctx.tables.watchedEpisodes = [
    ...ctx.tables.watchedEpisodes.filter(row => !mine(row)),
    ...Array.from({ length: 3200 }, (_, i) => ({ _id: `w${i}`, _creationTime: i, userId: "u", showId, season: 1, episode: i + 1, watchedAt: 1000 + i, runtime: 24,
      ...(i % 3 ? {} : { watchCount: 2, watchHistory: [i, 1000 + i], sourceSeason: 2, importMatchMethod: "title" }) })),
  ];
  // Undo counts the restored episodes, so the numbers saved with the title have to describe them.
  Object.assign(ctx.tables.shows.find(row => row._id === showId), { totalEpisodes: 4000, releasedEpisodes: 4000 });
  Object.assign(ctx.tables.userShows.find(mine), {
    watchedEpisodesCount: 3200, watchedTotalCount: 4267, watchedRuntimeMinutes: 4267 * 24,
    watchedHistoryEpisodesCount: 3200, watchedHistoryTotalCount: 4267, watchedHistoryRuntimeMinutes: 4267 * 24,
    watchedEpisodeRanges: "[[1,1,3200]]", lastWatchedAt: 4199,
  });
  const own = ({ _id, _creationTime, ...row }) => row;
  const state = () => ({
    library: ctx.tables.userShows.filter(mine).map(own),
    episodes: ctx.tables.watchedEpisodes.filter(mine).map(own).sort((a, b) => a.episode - b.episode),
    others: ctx.tables.watchedEpisodes.filter(row => !mine(row)).length + ctx.tables.userShows.filter(row => !mine(row)).length,
  });
  const before = structuredClone(state());
  assert.equal(before.library.length, 1);

  assert.deepEqual(await removeFromWatchlist._handler(ctx, { show }), { removed: true, watchedEpisodesRemoved: 3200 });
  assert.deepEqual({ ...state(), others: 0 }, { library: [], episodes: [], others: 0 });
  assert.ok(ctx.tables.removedTitles.length > 1);
  for (const row of ctx.tables.removedTitles) assert.ok(Buffer.byteLength(row.data) < 900_000);

  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show }), true);
  assert.deepEqual(state(), before);
  assert.equal(ctx.tables.removedTitles.length, 0);
  assert.equal(ctx.tables.feedProjections.filter(mine).length, 1);
  // A second tap finds it there already.
  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show }), false);
  assert.deepEqual(state(), before);

  // Removed again. The first clean-up is about copies that are gone, the second one ends the offer.
  await removeFromWatchlist._handler(ctx, { show });
  const cleanUps = later.filter(({ name }) => name === "shows:forgetRemovedTitle");
  assert.equal(cleanUps.length, 2);
  assert.ok(cleanUps.every(({ delay }) => delay >= 60_000));
  await forgetRemovedTitle._handler(ctx, cleanUps[1].args);
  assert.equal(ctx.tables.removedTitles.length, 0);
  await forgetRemovedTitle._handler(ctx, cleanUps[0].args);
  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show }), false);
  assert.equal(state().library.length, 0);
});

test("a tap on an episode does what the viewer asked for, also when their screen is behind", async () => {
  const { ctx } = profileFixture();
  ctx.scheduler = { runAfter: async () => {} };
  const show = { title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 1201, releasedEpisodes: 1201, totalSeasons: 1, status: "returning" };
  const { _id: showId } = ctx.tables.shows.find(row => row.tmdbId === 1);
  const watches = () => ctx.tables.watchedEpisodes.filter(row => row.userId === "u" && row.showId === showId && row.season === 1 && row.episode === 1300);
  const tap = (watched) => toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 1300, action: "toggle", watched });
  assert.equal((await tap(true)).watched, true);
  const [first] = structuredClone(watches());
  // It looks unwatched on another screen, or right after Undo, and is tapped there.
  assert.equal((await tap(true)).watched, true);
  assert.deepEqual(watches(), [first]);
  assert.equal((await tap(false)).watched, false);
  assert.equal((await tap(false)).watched, false);
  assert.equal(watches().length, 0);
  // Apps from before only say "toggle".
  assert.equal((await tap(undefined)).watched, true);
  assert.equal((await tap(undefined)).watched, false);
  // Asking for what already is does not put a title into the library.
  const library = ctx.tables.userShows.length;
  await toggleEpisodeWatched._handler(ctx, { show: { ...show, title: "Never added", tmdbId: 4242 }, season: 1, episode: 1, action: "toggle", watched: false });
  assert.equal(ctx.tables.userShows.length, library);
});

test("an anime that was removed while its other seasons were looked up stays removed", async () => {
  const { ctx } = profileFixture();
  ctx.scheduler = { runAfter: async () => {} };
  const anime = (anilistId, title) => ({ title, mediaType: "anime", anilistId, rootAnilistId: 900, totalEpisodes: 12, status: "finished" });
  const [root, second] = [anime(900, "First season"), anime(901, "Second season")];
  const library = () => ctx.tables.userShows.map(row => ctx.tables.shows.find(show => show._id === row.showId)?.title).filter(title => /season/.test(title)).sort();
  const sync = (onlyWhileTracked) => applyAnimeRelationSync._handler(ctx, { userId: "u", rootAnilistId: 900, syncedAt: 1, shows: [root, second], onlyWhileTracked });
  await addToWatchlist._handler(ctx, root);
  await removeFromWatchlist._handler(ctx, { show: root });
  // Whoever asked for the seasons: nobody has any of them any more.
  for (const added of [true, undefined]) {
    assert.deepEqual(await sync(added), { insertedUserShows: 0, autoTrackedInserted: 0 });
    assert.deepEqual(library(), []);
  }
  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show: root }), true);
  await sync(true);
  assert.deepEqual(library(), ["First season", "Second season"]);
  // Another season stays, and the one they removed does not come back with it.
  await removeFromWatchlist._handler(ctx, { show: root });
  await sync(true);
  assert.deepEqual(library(), ["Second season"]);
});

test("a change is shown the way the server then has it", async () => {
  const { ctx } = profileFixture();
  ctx.scheduler = { runAfter: async () => {} };
  const known = { title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 1201, releasedEpisodes: 1201, totalSeasons: 1, status: "returning" };
  const film = { title: "New film", mediaType: "movie", tmdbId: 77, firstAired: "2026-11-20", totalEpisodes: undefined };
  const read = async () => ({
    known: await getUserShowTracking._handler(ctx, { tmdbId: 1 }),
    film: await getUserShowTracking._handler(ctx, { tmdbId: 77 }),
    tracked: await getTrackedIds._handler(ctx, {}),
    progress: await getWatchedSeasonProgress._handler(ctx, { tmdbId: 1 }),
  });
  // Convex's store of what is on screen, as far as these functions use it.
  const onScreen = (state) => {
    const pages = [{ args: { tmdbId: 1 }, value: state.known }, { args: { tmdbId: 77 }, value: state.film }];
    const lists = [{ args: {}, value: state.tracked }];
    const progress = [{ args: { tmdbId: 1 }, value: state.progress }];
    const queries = (query) => ({ "shows:getTrackedIds": lists, "shows:getWatchedSeasonProgress": progress })[getFunctionName(query)] ?? pages;
    return {
      getAllQueries: (query) => queries(query).map((entry) => ({ ...entry })),
      setQuery: (query, args, value) => { queries(query).find((entry) => JSON.stringify(entry.args) === JSON.stringify(args)).value = value; },
      state: () => ({ known: pages[0].value, film: pages[1].value, tracked: lists[0].value, progress: progress[0].value }),
    };
  };
  // Ids and times only the server knows, and where in the list a new title goes.
  const seen = ({ known, film, tracked, progress }) => ({
    progress,
    pages: [known, film].map(({ inWatchlist, status, isFavorite, watchedEpisodes, watchingWithOthers, watchingWithNames }) =>
      ({ inWatchlist, status, isFavorite, watchedEpisodes, watchingWithOthers, watchingWithNames })),
    tracked: tracked.map(({ lastWatchedAt, ...row }) => row).sort((a, b) => a.title.localeCompare(b.title)),
  });
  const original = await read();
  const steps = [
    ["paused", { show: known, status: "paused" }],
    ["with others", { show: known, status: "watching", watchingWithOthers: true, watchingWithNames: ["Ana"] }],
    ["alone again", { show: known, status: "watching" }],
    ["a new title", { show: film, status: "plan_to_watch" }],
    ["dropped", { show: film, status: "dropped" }],
  ];
  for (const [name, args] of steps) {
    const store = onScreen(await read());
    showStatus(store, args);
    await setWatchlistStatus._handler(ctx, args);
    assert.deepEqual(seen(store.state()), seen(await read()), name);
  }
  let store = onScreen(await read());
  showFavorite(store, known, true);
  await setFavoriteStatus._handler(ctx, { show: known, isFavorite: true });
  assert.deepEqual(seen(store.state()), seen(await read()));

  const before = await read();
  assert.ok(before.progress.length > 0);
  store = onScreen(before);
  showRemoved(store, known);
  await removeFromWatchlist._handler(ctx, { show: known });
  assert.deepEqual(seen(store.state()), seen(await read()));
  store = onScreen(await read());
  showRestored(store, known, { tracking: before.known, progress: before.progress });
  await undoRemoveFromWatchlist._handler(ctx, { show: known });
  assert.deepEqual(seen(store.state()).pages, seen(await read()).pages);
  assert.deepEqual(store.state().progress, (await read()).progress);
  assert.deepEqual(seen(await read()), seen(before));
  assert.equal(original.known.inWatchlist, true);
});

test("ten real tracking changes give identical totals and history with one stats rebuild", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const start = now;
  const exercise = async (batch) => {
    now = start;
    const { ctx, jobs } = profileFixture();
    const show = { title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 1201, releasedEpisodes: 1201, totalSeasons: 1, status: "returning" };
    await profileStats.requestUserStatsRebuild._handler(ctx, {});
    await jobs.shift()();
    let episodeReads = 0;
    for (let i = 1; i <= 10; i++) {
      now += 200;
      await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: i, action: "rewatch" });
      assert.equal((await profileStats.getUserStats._handler(ctx, {})).statsStale, true);
      assert.equal(jobs.length, 0);
      if (!batch || i === 10) {
        const before = ctx.reads.watchedEpisodes;
        await profileStats.requestUserStatsRebuild._handler(ctx, {});
        await profileStats.requestUserStatsRebuild._handler(ctx, {});
        assert.equal(jobs.length, 1);
        await jobs.shift()();
        episodeReads += ctx.reads.watchedEpisodes - before;
      }
    }
    const stats = await profileStats.getUserStats._handler(ctx, {});
    assert.equal(stats.statsStale, false);
    assert.equal(stats.animeEpisodes, 4);
    assert.equal(stats.movieCount, 1);
    assert.equal(episodeReads, batch ? 1200 : 12000);
    const { userShows, watchedEpisodes, feedProjections } = ctx.tables;
    return { stats, userShows, watchedEpisodes, feedProjections };
  };
  assert.deepEqual(await exercise(true), await exercise(false));
});

test("a watch during a rebuild stays stale for a follow-up, while manual refresh can force a fresh row", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { ctx, jobs } = profileFixture();
  await profileStats.requestUserStatsRebuild._handler(ctx, {});
  await jobs.shift()();
  const initial = await profileStats.getUserStats._handler(ctx, {});
  now += 100;
  assert.equal((await profileStats.requestUserStatsRebuild._handler(ctx, {})).scheduled, false);
  assert.equal((await profileStats.rebuildUserStats._handler(ctx, {})).scheduled, true);
  const readPage = ctx.runQuery;
  ctx.runQuery = async (ref, args) => {
    const page = await readPage(ref, args);
    ctx.runQuery = readPage;
    now += 100;
    const show = { title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 1201, releasedEpisodes: 1201, totalSeasons: 1, status: "returning" };
    await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 1201, action: "toggle" });
    return page;
  };
  await jobs.shift()();
  const interim = await profileStats.getUserStats._handler(ctx, {});
  assert.ok(interim.statsStale && interim.statsRebuiltAt > initial.statsRebuiltAt);
  now += 100;
  await profileStats.requestUserStatsRebuild._handler(ctx, {});
  await jobs.shift()();
  const final = await profileStats.getUserStats._handler(ctx, {});
  assert.equal(final.statsStale, false);
  assert.equal(final.uniqueEpisodesWatched, initial.uniqueEpisodesWatched + 1);
  assert.equal(jobs.length, 0);
});

test("export preserves all 128 anchors while eliminating watched-history reads", async () => {
  process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = token;
  const seed = librarySeed();
  const before = database(seed);
  const args = { importToken: token, paginationOpts: { cursor: null, numItems: 100 } };
  const expected = await exportTrackedLibrary._handler(before, args);
  seed.userShows[0].watchedEpisodeRanges = buildWatchedEpisodeRanges(seed.watchedEpisodes);
  const after = database(seed);
  const actual = await exportTrackedLibrary._handler(after, args);
  assert.deepEqual(actual, expected);
  assert.equal(before.reads.watchedEpisodes, 128);
  assert.equal(after.reads.watchedEpisodes ?? 0, 0);
  const sum = db => Object.values(db.bytes).reduce((a,b) => a + b, 0);
  assert.ok(sum(after) < sum(before) * 0.06);
  console.log(JSON.stringify({ exportFixtureBytesBefore: sum(before), exportFixtureBytesAfter: sum(after) }));
});

test("future-count output stays identical with exact watched checks and no full-history reads", async () => {
  const seed = librarySeed();
  const date = new Date().toISOString().slice(0,10);
  seed.userScheduleProjectionWindows = [{ userId: "u", scheduleStartDate: "2000-01-01", scheduleEndDate: "2099-12-31", projectionUpdatedAt: 2, updatedAt: 2 }];
  seed.userScheduleEvents = [1200,1201].map(episodeNumber => ({ _id: `e${episodeNumber}`, userId: "u", showId: "s", userShowId: "us", feedProjectionId: "p", date, routeId: "tmdb:tv:1", mediaType: "tv", sourceMediaType: "tv", sourceProvider: "tvmaze", showTitle: "Long running", seasonNumber: 1, episodeNumber, episodeName: `Chapter ${episodeNumber}`, airDate: `${date}T00:00:00.000Z`, airtimeMs: Date.parse(date), sourceMatchesTracked: true }));
  const args = { userId: "u", startDate: date, endDate: date };
  const before = database(seed);
  const expected = await getFutureUpcomingCountsForWatchlistForUser._handler(before, args);
  seed.userShows[0].watchedEpisodeRanges = buildWatchedEpisodeRanges(seed.watchedEpisodes);
  const after = database(seed);
  const actual = await getFutureUpcomingCountsForWatchlistForUser._handler(after, args);
  assert.deepEqual(actual, expected);
  assert.equal(actual[0].availableCount, 1);
  assert.equal(before.reads.watchedEpisodes, 1200);
  assert.equal(after.reads.watchedEpisodes ?? 0, 0);
  const sum = db => Object.values(db.bytes).reduce((a,b) => a+b,0);
  assert.ok(sum(after) < sum(before) * 0.02);
  console.log(JSON.stringify({ countsFixtureBytesBefore: sum(before), countsFixtureBytesAfter: sum(after) }));
});

test("Watchlist and alerts share local midnight and confirmed airtime, and suppress repeats, opt-outs and signed-out devices", async (t) => {
  const timeZone = "Europe/Belgrade";
  const day = "2026-11-24";
  const midnight = Date.parse("2026-11-23T23:00:00Z");
  const airtime = Date.parse("2026-11-24T20:00:00Z");
  const clock = t.mock.method(Date, "now", () => midnight);
  const seed = librarySeed();
  seed.users = [{ _id: "u" }];
  seed.authSessions = [{ _id: "session", userId: "u", expirationTime: airtime + 600_000 }];
  seed.watchlistPushDevices = [{ _id: "phone", userId: "u", sessionId: "session", registeredAt: midnight - 1 }];
  seed.watchlistPushSettings = [{ _id: "setting", userId: "u", enabled: true, enabledAt: midnight - 1, timeZone, checkAt: midnight }];
  seed.userScheduleProjectionWindows = [{ userId: "u", scheduleStartDate: "2026-11-01", scheduleEndDate: "2027-03-01", projectionUpdatedAt: 2, updatedAt: 2 }];
  seed.userScheduleEvents = [1200, 1201].map(episodeNumber => ({
    _id: `e${episodeNumber}`, userId: "u", userShowId: "us", feedProjectionId: "p",
    date: day, routeId: "tmdb:tv:1", mediaType: "tv", sourceMediaType: "tv",
    sourceProvider: "tvmaze", showTitle: "Long running", seasonNumber: 1, episodeNumber,
    episodeName: episodeNumber === 1201 ? "Who Is It?" : "The Previous Episode",
    airDate: new Date(airtime).toISOString(), airtimeMs: airtime, sourceMatchesTracked: true,
  }));
  for (const mode of ["same_day", "after_airtime"]) {
    clock.mock.mockImplementation(() => midnight);
    const instance = database({ ...seed, userAnimeHomeSettings: [{ userId: "u", watchlistAirtimeMode: mode }] });
    const delivered = [];
    const ctx = { ...instance, auth: { getUserIdentity: async () => ({ subject: "u|session" }) }, scheduler: {
      runAt: async () => "next-check",
      runAfter: async (_delay, _ref, args) => delivered.push(args.notification),
    } };
    const countsArgs = { startDate: day, endDate: day, timeZone };
    const [before] = await getFutureUpcomingCountsForWatchlist._handler(ctx, countsArgs);
    assert.equal(before.nextAirtimeAt, airtime);
    assert.equal(getWatchlistScheduleAttentionCount(before, mode), mode === "same_day" ? 1 : 0);
    await checkWatchlistPush._handler(ctx, { settingsId: "setting", checkAt: midnight });
    if (mode === "after_airtime") {
      assert.equal(delivered.length, 0);
      assert.equal(instance.tables.watchlistPushSettings[0].checkAt, airtime);
      clock.mock.mockImplementation(() => airtime);
      const [after] = await getFutureUpcomingCountsForWatchlist._handler(ctx, countsArgs);
      assert.equal(getWatchlistScheduleAttentionCount(after, mode), 1);
      await checkWatchlistPush._handler(ctx, { settingsId: "setting", checkAt: airtime });
    }
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].routeId, "tmdb:tv:1");
    assert.equal(delivered[0].passive, mode === "same_day");
    assert.equal(delivered[0].body, mode === "same_day"
      ? "Today at 9:00 PM: S1 E1201 · Who Is It?"
      : "Out now: S1 E1201 · Who Is It?");
    await instance.db.patch("setting", { checkAt: Date.now() });
    await checkWatchlistPush._handler(ctx, { settingsId: "setting", checkAt: Date.now() });
    assert.equal(delivered.length, 1);
    const due = { userId: "u", dueAt: delivered[0].dueAt };
    assert.equal((await devicesForDelivery._handler(ctx, due)).length, 1);
    await instance.db.patch("setting", { enabled: false });
    assert.deepEqual(await devicesForDelivery._handler(ctx, due), []);
    await instance.db.patch("setting", { enabled: true });
    await instance.db.delete("session");
    assert.deepEqual(await devicesForDelivery._handler(ctx, due), []);
  }
});

test("day boundaries follow daylight saving and the date-only copy avoids promising airtime", () => {
  assert.equal(watchlistDayStart("2026-03-29", "Europe/Belgrade"), Date.parse("2026-03-28T23:00:00Z"));
  assert.equal(watchlistDayStart("2026-03-30", "Europe/Belgrade"), Date.parse("2026-03-29T22:00:00Z"));
  assert.equal(getWatchlistNotificationBody({
    showTitle: "Show", episodes: [{ seasonNumber: 0, episodeNumber: 3, name: "Special" }],
    timing: "date_only", airtime: null, timeZone: "Europe/Belgrade",
  }), "Coming out today: Special 3");
});

test("bounded backfill changes only missing coordinate summaries and resumes safely", async () => {
  const instance = database(librarySeed());
  const before = structuredClone(instance.tables);
  const args = { paginationOpts: { cursor: null, numItems: 1 } };
  const result = await backfillPage._handler(instance, args);
  assert.equal(result.historyRows, 1200);
  assert.equal(result.updated, 1);
  assert.equal(instance.tables.userShows[0].watchedEpisodeRanges, "[[1,1,1200]]");
  const { watchedEpisodeRanges, ...rest } = instance.tables.userShows[0];
  assert.deepEqual(rest, before.userShows[0]);
  assert.deepEqual(instance.tables.watchedEpisodes, before.watchedEpisodes);
  assert.equal((await backfillPage._handler(instance, args)).historyRows, 0);
  assert.equal(instance.writes, 1);
});

test("real watch, rewatch, unwatch and multi-episode undo keep coordinate summaries current", async () => {
  const seed = librarySeed();
  seed.users = [{ _id: "u" }];
  seed.userShows[0].watchedEpisodeRanges = buildWatchedEpisodeRanges(seed.watchedEpisodes);
  const instance = database(seed);
  const ctx = { ...instance, auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
  const show = { title: "Long running", mediaType: "tv", tmdbId: 1, totalEpisodes: 1201, releasedEpisodes: 1201, totalSeasons: 1, status: "returning" };
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 500, action: "toggle" });
  assert.equal(instance.tables.userShows[0].watchedEpisodeRanges, "[[1,1,499],[1,501,1200]]");
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 500, action: "toggle" });
  assert.equal(instance.tables.userShows[0].watchedEpisodeRanges, "[[1,1,1200]]");
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 500, action: "rewatch" });
  assert.equal(instance.tables.userShows[0].watchedEpisodeRanges, "[[1,1,1200]]");
  await unmarkEpisodesWatchedFrom._handler(ctx, { show, season: 1, episode: 1190 });
  assert.equal(instance.tables.userShows[0].watchedEpisodeRanges, "[[1,1,1189]]");
  assert.equal(instance.tables.userShows[0].watchedEpisodesCount, 1189);
});

test("a partial account reset invalidates summaries before deleting history", async () => {
  const seed = librarySeed();
  seed.userShows[0].watchedEpisodeRanges = buildWatchedEpisodeRanges(seed.watchedEpisodes);
  const instance = database(seed);
  await resetUserTrackingDataBatch._handler(instance, { userId: "u", limit: 10 });
  assert.equal(instance.tables.userShows[0].watchedEpisodeRanges, undefined);
  assert.equal(instance.tables.watchedEpisodes.length, 1190);
});

test("release batching preserves completed/auto-paused reactivation and manual pause/drop intent", async () => {
  process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = token;
  const seed = librarySeed();
  const states = ["completed", "auto_paused", "paused", "dropped", "plan_to_watch"];
  seed.userShows = states.map((state, i) => ({ _id: `us${i}`, userId: `u${i}`, showId: "s", status: state === "auto_paused" ? "paused" : state,
    autoPausedAt: state === "auto_paused" ? 1 : undefined, addedAt: 1, lastWatchedAt: 1, watchedEpisodesCount: state === "plan_to_watch" ? 0 : 1200,
    watchingWithOthers: true, watchingWithNames: ["Companion"] }));
  seed.feedProjections = [];
  const instance = database(seed);
  await applyReleaseDeltas._handler(instance, { importToken: token, runId: "status-parity", generatedAt: Date.now(), deltas: [{
    canonicalKey: "tmdb:tv:1", showId: "s", title: "Long running", mediaType: "tv", providerIds: { tmdbId: 1 },
    matchConfidence: "direct_id", releaseState: "available_now", releasedEpisodes: 1201, totalEpisodes: 1201,
    latestReleased: { seasonNumber: 1, episodeNumber: 1201, name: "New release", airDate: new Date().toISOString() }, reconciledAt: Date.now(),
  }] });
  assert.deepEqual(instance.tables.userShows.map(row => row.status), ["watching", "watching", "paused", "dropped", "plan_to_watch"]);
  for (const row of instance.tables.userShows) assert.deepEqual(row.watchingWithNames, ["Companion"]);
});

test("25 release deltas share bucket reads and writes with identical final cache and idle replay", async () => {
  process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = token;
  const date = "2026-10-15", oldDate = "2026-10-14";
  const entries = Array.from({ length: 25 }, (_, i) => ({ showId: `tvmaze:${i+1}`, normalizedTitle: `series${i+1}`, episode: { seasonNumber: 1, episodeNumber: 2, name: "Moved", airDate: oldDate } }));
  const unrelated = { showId: "tvmaze:999", normalizedTitle: "unrelated", episode: { seasonNumber: 3, episodeNumber: 1, airDate: oldDate } };
  const seed = { scheduleCache: [
    { _id: "old", date: oldDate, mediaType: "tv", episodes: JSON.stringify([...entries, unrelated]), lastUpdated: 1 },
    { _id: "new", date, mediaType: "tv", episodes: "[]", lastUpdated: 1 },
  ] };
  const deltas = entries.map((entry,i) => ({ canonicalKey: entry.showId, title: `Series ${i+1}`, mediaType: "tv", providerIds: { tvmazeId: i+1 }, matchConfidence: "direct_id", releaseState: "unknown", reconciledAt: Date.parse(date), scheduleCacheMaintenance: true, nextScheduled: { ...entry.episode, airDate: date } }));
  const base = { importToken: token, runId: "io-test", generatedAt: Date.parse(date) };
  const before = database(seed);
  for (const delta of deltas) await applyReleaseDeltas._handler(before, { ...base, deltas: [delta] });
  const after = database(seed);
  const result = await applyReleaseDeltas._handler(after, { ...base, deltas });
  const cache = instance => instance.tables.scheduleCache.map(({ date, mediaType, episodes }) => ({ date, mediaType, episodes }));
  assert.deepEqual(cache(after), cache(before));
  assert.equal(after.reads.scheduleCache, 2);
  assert.equal(result.scheduleCacheBucketsWritten, 2);
  assert.equal(before.reads.scheduleCache, 50);
  assert.equal(before.writesByTable.scheduleCache, 50);
  assert.ok(after.bytes.scheduleCache < before.bytes.scheduleCache * 0.06);
  const repeated = await applyReleaseDeltas._handler(after, { ...base, deltas });
  assert.equal(repeated.scheduleCacheBucketsWritten, 0);
  assert.deepEqual(JSON.parse(after.tables.scheduleCache[0].episodes), [unrelated]);
  console.log(JSON.stringify({ cacheFixtureBytesBefore: before.bytes.scheduleCache, cacheFixtureBytesAfter: result.scheduleCacheBytesRead, writesBefore: before.writesByTable.scheduleCache, writesAfter: result.scheduleCacheBucketsWritten }));
});

test("nightly reconciliation keeps unfinished viewers on Home when a season finale matches their watched count", async t => {
  const now = Date.UTC(2026, 11, 14);
  const previousKey = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
  process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = token;
  t.after(() => {
    if (previousKey === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = previousKey;
  });

  const seasons = [23, 23, 24, 24, 22, 22, 13].map((count, index) => ({
    season_number: index + 1, episode_count: count,
    episodes: Array.from({ length: count }, (_, i) => ({
      season_number: index + 1, episode_number: i + 1, name: `Part ${index + 1}-${i + 1}`,
      // Both parts of the finale premiered on the same day.
      air_date: new Date(Date.UTC(2008 + index, 1, Math.min(i + 1, index === 6 ? 12 : 31))).toISOString().slice(0, 10),
    })),
  }));
  const show = { _id: "s", title: "Seven seasons", tmdbId: 42, mediaType: "tv", status: "ended", totalSeasons: 7 };
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    const season = path.match(/\/season\/(\d+)$/);
    if (season) return Response.json(seasons[Number(season[1]) - 1]);
    assert.ok(path.endsWith("/tv/42"));
    return Response.json({ name: show.title, status: "Ended", number_of_episodes: 151,
      seasons, last_episode_to_air: seasons.at(-1).episodes.at(-1) });
  });

  for (const [initialTotal, counts] of [[151, [13, 12]], [151, [12, 13]], [151, [15, 12]], [12, [12]], [13, [13]]]) {
    const cache = new DatabaseSync(":memory:");
    try {
      initDb(cache);
      const status = initialTotal === 151 ? "watching" : "completed";
      const userShows = counts.map(count => ({
        _id: "us" + count, userId: "u" + count, showId: show._id, status,
        watchedEpisodesCount: count, lastWatchedAt: now - 1000, addedAt: now - 2000,
      }));
      for (const row of userShows) {
        upsertLibraryItem(cache, { ...row, mediaType: "tv", tmdbId: show.tmdbId, title: show.title,
          showStatus: show.status, totalEpisodes: initialTotal, remainingEpisodes: initialTotal - row.watchedEpisodesCount });
      }
      const watchedEpisodes = userShows.flatMap(row => Array.from({ length: row.watchedEpisodesCount }, (_, i) => ({
        userId: row.userId, showId: show._id, season: 1, episode: i + 1, watchedAt: row.lastWatchedAt,
      })));
      const instance = database({
        users: userShows.map(row => ({ _id: row.userId })), userShows, watchedEpisodes,
        shows: [{ ...show, totalEpisodes: initialTotal, releasedEpisodes: initialTotal, lastUpdated: 1 }],
        feedProjections: [],
      });
      for (const fetchProviders of [true, false]) {
        // Force a new result on the cache-only pass rather than reusing a pending write.
        cache.exec("DELETE FROM convex_deltas; DELETE FROM release_facts");
        const result = await reconcile(cache, { fetchProviders, nowMs: now });
        assert.equal(result.realProviderErrors, 0);
        const { simulatedProjection, ...delta } = JSON.parse(cache.prepare("SELECT payload_json FROM convex_deltas").get().payload_json);
        assert.equal(delta.releasedEpisodes, 151);
        assert.equal(delta.totalEpisodes, 151);
        assert.equal(simulatedProjection.remainingEpisodes, 151 - counts.at(-1));
        await applyReleaseDeltas._handler(instance, { importToken: token, runId: "season-count", generatedAt: now, deltas: [delta] });
        for (const row of instance.tables.userShows) {
          assert.equal(row.status, "watching");
          const ctx = { db: instance.db, auth: { getUserIdentity: async () => ({ subject: row.userId + "|session" }) } };
          const home = await getHomeActiveFeed._handler(ctx, { limit: 24 });
          assert.equal(home.length, 1);
          assert.equal(home[0].remainingEpisodes, 151 - row.watchedEpisodesCount);
        }
        assert.deepEqual(instance.tables.watchedEpisodes, watchedEpisodes);
      }
    } finally { cache.close(); }
  }
});

test("findShowByLookup returns early on ID-only misses without scanning by_mediaType while preserving IMDb and title lookups", async () => {
  const fillerShows = Array.from({ length: 120 }, (_, i) => ({
    _id: `filler-${i}`,
    _creationTime: i + 1,
    title: `Filler Show ${i}`,
    mediaType: "tv",
    tmdbId: 5000 + i,
    lastUpdated: 1,
  }));
  const instance = database({
    shows: [
      ...fillerShows,
      {
        _id: "show-imdb",
        _creationTime: 200,
        title: "Imdb Target",
        mediaType: "tv",
        tmdbId: 101,
        imdbId: "tt1234567",
        firstAired: "2020-05-01",
        lastUpdated: 1,
      },
      {
        _id: "show-remake-old",
        _creationTime: 201,
        title: "The Office",
        mediaType: "tv",
        tmdbId: 201,
        firstAired: "2001-07-09",
        lastUpdated: 1,
      },
      {
        _id: "show-remake-new",
        _creationTime: 202,
        title: "The Office",
        mediaType: "tv",
        tmdbId: 202,
        firstAired: "2005-03-24",
        lastUpdated: 1,
      },
    ],
  });

  const queriedIndexes = [];
  const wrappedDb = {
    ...instance.db,
    query(table) {
      const builder = instance.db.query(table);
      const origWithIndex = builder.withIndex.bind(builder);
      builder.withIndex = (name, callback) => {
        queriedIndexes.push(`${table}:${name}`);
        return origWithIndex(name, callback);
      };
      return builder;
    },
  };
  const ctx = { db: wrappedDb };
  const resetTelemetry = () => {
    queriedIndexes.length = 0;
    for (const key of Object.keys(instance.reads)) delete instance.reads[key];
  };

  // (a) ID-only misses skip by_mediaType scan completely (0 reads)
  for (const args of [
    { tmdbId: 999999, mediaType: "tv" },
    { tvdbId: 999999, mediaType: "tv", title: "   ", imdbId: "   " },
    { anilistId: 999999, malId: 999999, tvmazeId: 999999, mediaType: "tv" },
  ]) {
    resetTelemetry();
    const hit = await findShowByLookupForRefresh._handler(ctx, args);
    assert.equal(hit, null, JSON.stringify(args));
    assert.equal(queriedIndexes.includes("shows:by_mediaType"), false, JSON.stringify(args));
    assert.equal(instance.reads.shows ?? 0, 0, JSON.stringify(args));
  }

  // (b) Direct ID hit still resolves without scanning by_mediaType
  resetTelemetry();
  const direct = await findShowByLookupForRefresh._handler(ctx, { tmdbId: 101, mediaType: "tv" });
  assert.equal(direct?._id, "show-imdb");
  assert.equal(queriedIndexes.includes("shows:by_mediaType"), false);

  // (c) IMDb lookup still scans by_mediaType (case/whitespace normalized) and takes priority over title
  resetTelemetry();
  const byImdb = await findShowByLookupForRefresh._handler(ctx, {
    mediaType: "tv",
    imdbId: "  TT1234567 ",
    title: "The Office",
  });
  assert.equal(byImdb?._id, "show-imdb");
  assert.equal(queriedIndexes.includes("shows:by_mediaType"), true);

  // (d) Title lookup preserves normalization, year tie-breaking, and ID conflict protection
  resetTelemetry();
  const byTitleYear = await findShowByLookupForRefresh._handler(ctx, {
    mediaType: "tv",
    title: "  THE: Office ",
    firstAired: "2005-03-24",
  });
  assert.equal(byTitleYear?._id, "show-remake-new");
  assert.equal(queriedIndexes.includes("shows:by_mediaType"), true);

  resetTelemetry();
  const conflictMiss = await findShowByLookupForRefresh._handler(ctx, {
    mediaType: "tv",
    tmdbId: 999999,
    title: "The Office",
    firstAired: "2005-03-24",
  });
  assert.equal(conflictMiss, null);
  assert.equal(queriedIndexes.includes("shows:by_mediaType"), true);
});

async function relatedAnime(relatedAnilistIds, entries, userShows = []) {
  const store = database({
    users: [{ _id: "u" }], userShows,
    shows: [
      { _id: "source", mediaType: "anime", tmdbId: 42, anilistId: 1, title: "Source", relatedAnilistIds },
      ...entries.map(entry => ({ mediaType: "anime", ...entry })),
    ],
  });
  const lookups = [];
  let pending = 0, peak = 0;
  const query = store.db.query;
  store.db.query = table => {
    const builder = query(table);
    const withIndex = builder.withIndex;
    builder.withIndex = (index, filter) => {
      if (index === "by_anilistId") {
        filter({ eq: (_, id) => lookups.push(id) });
        const take = builder.take;
        builder.take = async limit => {
          assert.equal(limit, 2);
          peak = Math.max(peak, ++pending);
          const rows = await take(limit);
          pending--;
          return rows;
        };
      }
      return withIndex(index, filter);
    };
    return builder;
  };
  // Resolve the source via TMDB to isolate fallback AniList reads.
  const ctx = { db: store.db, auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
  const cards = await getRelatedAnimeForShow._handler(ctx, { tmdbId: 42, mediaType: "anime" });
  return { cards, lookups, peak, reads: store.reads };
}

test("related anime skips loaded IDs including an unlinked source and limits hydration to 40 sorted cards", async () => {
  const entries = Array.from({ length: 42 }, (_, i) => ({
    _id: "s" + i, anilistId: i + 2, rootAnilistId: 1, title: "Part " + i, animeSeasonYear: 2050 - i,
  }));
  const result = await relatedAnime([1, ...entries.map(row => row.anilistId)], entries);
  assert.deepEqual(result.lookups, []);
  assert.equal(result.reads.shows, 43);
  assert.deepEqual(result.cards.map(card => card.anilistId), entries.reverse().slice(0, 40).map(row => row.anilistId));
});

test("related anime overlaps only distinct missing lookups and preserves card fields and order", async () => {
  const result = await relatedAnime([2, 3, 4, 3, 5, 6], [
    { _id: "linked", title: "Alpha", anilistId: 2, rootAnilistId: 1, animeSeasonYear: 2022 },
    { _id: "earlier", title: "Zulu", anilistId: 3, animeSeasonYear: 2020 },
    { _id: "extra", title: "Beta", anilistId: 4, animeSeasonYear: 2022, animeSeason: "FALL",
      firstAired: "2022-10-01", posterUrl: "poster", backdropUrl: "backdrop", malId: 99, anilistFormat: "OVA" },
    { _id: "tv", mediaType: "tv", anilistId: 5 },
  ], [{ userId: "u", showId: "extra", status: "watching", isAutoTracked: true }]);
  assert.deepEqual(result.lookups, [3, 4, 5, 6]);
  assert.equal(result.peak, 4);
  const base = { mediaType: "anime", posterUrl: null, backdropUrl: null, firstAired: null, malId: null,
    anilistFormat: null, status: null, isInWatchlist: false, isAutoTracked: false, animeSeason: null };
  assert.deepEqual(result.cards, [
    { ...base, title: "Zulu", anilistId: 3, animeSeasonYear: 2020 },
    { ...base, title: "Alpha", anilistId: 2, animeSeasonYear: 2022 },
    { ...base, title: "Beta", anilistId: 4, animeSeasonYear: 2022, animeSeason: "FALL",
      firstAired: "2022-10-01", posterUrl: "poster", backdropUrl: "backdrop", malId: 99, anilistFormat: "OVA",
      status: "watching", isInWatchlist: true, isAutoTracked: true },
  ]);
});

test("related anime keeps first anime duplicates, excludes source aliases and retains distinct missing IDs", async () => {
  const result = await relatedAnime([1, 2, 3, 4, 4], [
    { _id: "alias", anilistId: 1, rootAnilistId: 1, title: "Source alias" },
    { _id: "later", anilistId: 2, rootAnilistId: 1, title: "A duplicate", _creationTime: 2 },
    { _id: "first", anilistId: 2, rootAnilistId: 1, title: "First", _creationTime: 1 },
    { _id: "tv", anilistId: 3, mediaType: "tv" },
    { _id: "anime", anilistId: 3, title: "Second" },
    { _id: "third", anilistId: 4, title: "Third" },
    { _id: "duplicate", anilistId: 4, title: "Another duplicate" },
    { _id: "x", rootAnilistId: 1, title: "X" },
    { _id: "y", rootAnilistId: 1, title: "Y" },
  ]);
  assert.deepEqual(result.lookups, [3, 4]);
  assert.deepEqual(result.cards.map(card => [card.anilistId, card.title]),
    [[2, "First"], [3, "Second"], [4, "Third"], [null, "X"], [null, "Y"]]);
});
