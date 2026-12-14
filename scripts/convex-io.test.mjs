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
  getHomeActiveFeed, getHomePausedFeed, getHomeWatchingWithOthersFeed, getHomeNotStartedFeed,
  getLibraryCounts, getRecommendations, getRecommendationSeedsByMedia, getTrackedIds,
  toggleEpisodeWatched, unmarkEpisodesWatchedFrom, resetUserTrackingDataBatch,
} from "../convex/shows.ts";
import { buildWatchedEpisodeRanges } from "../lib/tracking/watched-episode-ranges.ts";
import { DatabaseSync } from "node:sqlite";
import { applyReleaseDeltaBatches, initDb, reconcile, upsertLibraryItem } from "./schedule-confidence.mjs";
import { ScheduleCacheWriter } from "../convex/lib/scheduleCacheWriter.ts";
import { encodeCacheIdentities, writeScheduleCacheBucket, deleteScheduleCacheBucket } from "../convex/lib/scheduleCacheIndex.ts";
import { backfillPage as backfillCacheIndexPage } from "../convex/scheduleCacheIndex.ts";
import { upsertScheduleBucketInternal } from "../convex/schedule.ts";

// Counts the documents/JSON bytes the real handlers read, including nested reads.
// These are fixture document costs, not Convex billing/index/OCC measurements.
function database(seed) {
  const tables = structuredClone(seed);
  const reads = {}, bytes = {}, writesByTable = {};
  let writes = 0;
  const record = (table, rows) => {
    reads[table] = (reads[table] ?? 0) + rows.length;
    bytes[table] = (bytes[table] ?? 0) + Buffer.byteLength(JSON.stringify(rows));
    return structuredClone(rows);
  };
  const db = {
    query(table) {
      const conditions = [];
      let columns = ["_creationTime"], descending = false;
      const result = () => (tables[table] ?? []).filter(row => conditions.every(fn => fn(row)))
        .sort((a, b) => {
          for (const key of columns) {
            const x = a[key] ?? 0, y = b[key] ?? 0;
            if (x !== y) return (x < y ? -1 : 1) * (descending ? -1 : 1);
          }
          return 0;
        });
      const query = {
        withIndex(name, callback) {
          columns = name === "by_user_media_status_lastWatched" ? ["lastWatchedAt", "_creationTime"]
            : name.endsWith("_homeSortAt") ? ["homeSortAt", "_creationTime"]
            : name === "by_user_media_status_autoPausedAt" ? ["autoPausedAt", "_creationTime"]
            : name.includes("season_episode") ? ["season", "episode", "_creationTime"]
            : name.includes("date") ? ["date", "_creationTime"] : ["_creationTime"];
          const q = {};
          for (const [op, compare] of Object.entries({ eq: (a,b) => a === b, gte: (a,b) => a >= b, lte: (a,b) => a <= b, lt: (a,b) => a < b })) {
            q[op] = (key, value) => { conditions.push(row => compare(row[key], value)); return q; };
          }
          callback(q); return query;
        },
        order(order) { descending = order === "desc"; return query; },
        async *[Symbol.asyncIterator]() {
          for (const row of result()) yield record(table, [row])[0];
        },
        async collect() { return record(table, result()); },
        async take(limit) { return record(table, result().slice(0, limit)); },
        async first() { return record(table, result().slice(0, 1))[0] ?? null; },
        async unique() { const rows = result(); assert.ok(rows.length <= 1); return record(table, rows)[0] ?? null; },
        async paginate({ cursor, numItems }) {
          const start = Number(cursor ?? 0), rows = result();
          return { page: record(table, rows.slice(start, start + numItems)), isDone: start + numItems >= rows.length, continueCursor: String(start + numItems) };
        },
      };
      return query;
    },
    async get(id) {
      for (const [table, rows] of Object.entries(tables)) {
        const found = rows.find(row => row._id === id);
        if (found) return record(table, [found])[0];
      }
      return null;
    },
    async patch(id, patch) {
      const table = Object.keys(tables).find(table => tables[table].some(row => row._id === id));
      const row = tables[table]?.find(row => row._id === id);
      assert.ok(row, `Missing ${id}`); Object.assign(row, patch); writes++;
      writesByTable[table] = (writesByTable[table] ?? 0) + 1;
    },
    async delete(id) {
      for (const [table, rows] of Object.entries(tables)) {
        const index = rows.findIndex(row => row._id === id);
        if (index >= 0) { rows.splice(index, 1); writes++; writesByTable[table] = (writesByTable[table] ?? 0) + 1; return; }
      }
      assert.fail(`Missing ${id}`);
    },
    async insert(table, payload) {
      const row = { ...payload, _id: `${table}-${writes}`, _creationTime: Date.now() };
      (tables[table] ??= []).push(row); writes++;
      writesByTable[table] = (writesByTable[table] ?? 0) + 1;
      return row._id;
    },
  };
  return { db, tables, reads, bytes, writesByTable, get writes() { return writes; } };
}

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
