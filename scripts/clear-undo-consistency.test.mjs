import assert from "node:assert/strict";
import test from "node:test";
import {
  addToWatchlist,
  clearRelatedAnimeWatched,
  removeFromWatchlist,
  toggleEpisodeWatched,
  undoRemoveFromWatchlist,
  setWatchlistStatus,
} from "../convex/shows.ts";
import { buildWatchedEpisodeRanges } from "../lib/tracking/watched-episode-ranges.ts";
import { clearUntilDone } from "../lib/clear-until-done.ts";
import { database } from "./convex-test-db.mjs";

const RUNTIME = 24;

/** Related anime tracked by "u". Each entry is [id, status, watched episodes, extra tracking fields]. */
function library(...entries) {
  const instance = database({
    users: [{ _id: "u" }, { _id: "other" }],
    shows: entries.map(([id], i) => ({
      _id: id, _creationTime: i, title: id, mediaType: "anime", anilistId: i + 1, rootAnilistId: 1,
      status: "returning", totalEpisodes: 3000, releasedEpisodes: 3000, totalSeasons: 1, lastUpdated: 1,
    })),
    userShows: entries.map(([id, status, watched, extra], i) => ({
      _id: `us-${id}`, _creationTime: i, userId: "u", showId: id, status, relationRootAnilistId: 1,
      addedAt: 1, statusChangedAt: 1, isFavorite: false,
      watchedEpisodesCount: watched, watchedTotalCount: watched, watchedRuntimeMinutes: watched * RUNTIME,
      watchedEpisodeRanges: buildWatchedEpisodeRanges(episodes(id, watched)), ...extra,
    })),
    watchedEpisodes: [
      ...entries.flatMap(([id, , watched]) => episodes(id, watched)),
      { _id: "theirs", _creationTime: 1, userId: "other", showId: entries[0][0], season: 1, episode: 1, watchedAt: 1 },
    ],
    feedProjections: [], removedTitles: [], userStats: [{ _id: "stats", userId: "u" }],
  });
  return { ...instance, auth: { getUserIdentity: async () => ({ subject: "u|session" }) }, scheduler: { runAfter: async () => {} } };
}

function episodes(showId, count) {
  return Array.from({ length: count }, (_, i) => ({
    _id: `${showId}-${i + 1}`, _creationTime: i, userId: "u", showId, season: 1, episode: i + 1, runtime: RUNTIME, watchedAt: 1000 + i,
  }));
}

/** Counts, ranges and the feed row must all describe the episode rows that exist. Returns the tracking row. */
function assertConsistent(ctx, showId, expectedCount, expectedStatus) {
  const rows = ctx.tables.watchedEpisodes.filter(row => row.userId === "u" && row.showId === showId);
  const [userShow, ...duplicates] = ctx.tables.userShows.filter(row => row.userId === "u" && row.showId === showId);
  assert.equal(duplicates.length, 0);
  assert.equal(rows.length, expectedCount, `${showId} rows`);
  assert.equal(userShow.watchedEpisodesCount, expectedCount, `${showId} count`);
  assert.equal(userShow.watchedTotalCount, expectedCount, `${showId} total`);
  assert.equal(userShow.watchedRuntimeMinutes, expectedCount * RUNTIME, `${showId} runtime`);
  assert.equal(userShow.watchedEpisodeRanges, buildWatchedEpisodeRanges(rows), `${showId} ranges`);
  assert.equal(userShow.status, expectedStatus, `${showId} status`);
  const projections = ctx.tables.feedProjections.filter(row => row.userShowId === userShow._id);
  assert.equal(projections.length, 1, `${showId} feed rows`);
  assert.equal(projections[0].watchedEpisodesCount, expectedCount, `${showId} feed count`);
  assert.equal(projections[0].status, expectedStatus, `${showId} feed status`);
  assert.equal(projections[0].lastWatchedAt, userShow.lastWatchedAt ?? userShow.addedAt, `${showId} feed last watched`);
  return userShow;
}

const clear = ctx => clearRelatedAnimeWatched._handler(ctx, { show: { anilistId: 1, mediaType: "anime" } });

for (const status of ["paused", "dropped", "watching", "completed"]) {
  test(`the delete cap landing inside a ${status} anime leaves its numbers matching its episodes`, async () => {
    const ctx = library(
      ["first", "completed", 1501, { completedAt: 5 }],
      ["split", status, 1001, status === "completed" ? { completedAt: 5 } : {}],
      ["waiting", "dropped", 3, { droppedAt: 5 }],
    );
    assert.deepEqual(await clear(ctx), { removedCount: 2000, showsCleared: 1, hitCap: true });
    assert.equal(assertConsistent(ctx, "first", 0, "plan_to_watch").completedAt, undefined);
    const split = assertConsistent(ctx, "split", 502, status);
    assert.equal(split.statusChangedAt, 1);
    assert.equal(ctx.tables.userShows.find(row => row.showId === "waiting").watchedEpisodesCount, 3);
    assert.equal(typeof ctx.tables.userStats[0].staleAt, "number");

    assert.deepEqual(await clear(ctx), { removedCount: 505, showsCleared: 3, hitCap: false });
    const kept = status === "paused" || status === "dropped";
    const cleared = assertConsistent(ctx, "split", 0, kept ? status : "plan_to_watch");
    assert.equal(cleared.watchedEpisodeRanges, "[]");
    assert.equal(cleared.completedAt, undefined);
    assert.equal(assertConsistent(ctx, "waiting", 0, "dropped").droppedAt, 5);
    assert.deepEqual(ctx.tables.watchedEpisodes.map(row => row._id), ["theirs"]);
  });
}

test("the app's loop finishes a clear that takes several capped passes", async () => {
  const ctx = library(["first", "watching", 2500], ["second", "paused", 2500]);
  assert.deepEqual(await clearUntilDone(() => clear(ctx)), { removedCount: 5000, passes: 3, hitCap: false });
  assertConsistent(ctx, "first", 0, "plan_to_watch");
  assertConsistent(ctx, "second", 0, "paused");
});

test("a clear that ends exactly on the cap needs one empty pass and then stops", async () => {
  const ctx = library(["first", "watching", 2000], ["second", "completed", 0]);
  assert.deepEqual(await clearUntilDone(() => clear(ctx)), { removedCount: 2000, passes: 2, hitCap: false });
  assertConsistent(ctx, "first", 0, "plan_to_watch");
  assertConsistent(ctx, "second", 0, "plan_to_watch");
});

const show = { title: "first", mediaType: "anime", anilistId: 1 };

for (const status of ["paused", "dropped", "watching", "completed", "plan_to_watch"]) {
  test(`Undo rebuilds drifted numbers from the restored episodes and keeps ${status}`, async () => {
    const dates = { statusChangedAt: 7, autoPausedAt: status === "paused" ? 7 : undefined, droppedAt: status === "dropped" ? 7 : undefined, completedAt: status === "completed" ? 7 : undefined };
    const ctx = library(["first", status, 1600, {
      ...dates, watchedEpisodesCount: 2100, watchedTotalCount: 2100, watchedRuntimeMinutes: 1, watchedEpisodeRanges: "[[1,1,2100]]", lastWatchedAt: 1,
    }]);
    await removeFromWatchlist._handler(ctx, { show });
    assert.equal(ctx.tables.userShows.length, 0);
    delete ctx.tables.userStats[0].staleAt;

    assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show }), true);
    const restored = assertConsistent(ctx, "first", 1600, status);
    for (const [key, value] of Object.entries(dates)) assert.equal(restored[key], value, key);
    assert.equal(restored.lastWatchedAt, 2599);
    assert.equal(ctx.tables.removedTitles.length, 0);
    assert.equal(typeof ctx.tables.userStats[0].staleAt, "number");
  });
}

test("Undo after the title was added again changes nothing", async () => {
  const ctx = library(["first", "paused", 5]);
  await removeFromWatchlist._handler(ctx, { show });
  await ctx.db.insert("userShows", { userId: "u", showId: "first", status: "plan_to_watch", watchedEpisodesCount: 0 });
  const before = structuredClone(ctx.tables);
  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show }), false);
  assert.deepEqual(ctx.tables, before);
  assert.equal(ctx.tables.userShows.length, 1);
});

test("Undo on a multi-watch movie preserves its watch count, completed status, feed row and stats invalidation", async () => {
  const instance = database({
    users: [{ _id: "u" }],
    shows: [{
      _id: "m1", _creationTime: 1, title: "Inception", mediaType: "movie", tmdbId: 27205,
      status: "ended", totalEpisodes: 1, releasedEpisodes: 1, episodeRuntime: 148, lastUpdated: 1,
    }],
    userShows: [{
      _id: "us-m1", _creationTime: 1, userId: "u", showId: "m1", status: "completed", mediaType: "movie",
      addedAt: 10, statusChangedAt: 20, completedAt: 30, lastWatchedAt: 5000,
      watchedEpisodesCount: 1, watchedTotalCount: 3, watchedRuntimeMinutes: 444,
      watchedHistoryEpisodesCount: 1, watchedHistoryTotalCount: 3, watchedHistoryRuntimeMinutes: 444,
      watchedEpisodeRanges: "[[0,0,0]]",
    }],
    watchedEpisodes: [{
      _id: "we-m1", _creationTime: 1, userId: "u", showId: "m1", season: 0, episode: 0,
      runtime: 148, watchedAt: 5000, watchCount: 3, watchHistory: [3000, 4000, 5000],
    }],
    feedProjections: [], removedTitles: [], userStats: [{ _id: "stats", userId: "u" }],
  });
  const ctx = { ...instance, auth: { getUserIdentity: async () => ({ subject: "u|session" }) }, scheduler: { runAfter: async () => {} } };
  const movieLookup = { title: "Inception", mediaType: "movie", tmdbId: 27205 };

  await removeFromWatchlist._handler(ctx, { show: movieLookup });
  assert.equal(ctx.tables.userShows.length, 0);
  assert.equal(ctx.tables.watchedEpisodes.length, 0);
  delete ctx.tables.userStats[0].staleAt;

  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show: movieLookup }), true);
  assert.equal(ctx.tables.userShows.length, 1);
  assert.equal(ctx.tables.watchedEpisodes.length, 1);
  assert.equal(ctx.tables.watchedEpisodes[0].watchCount, 3);
  assert.equal(ctx.tables.userShows[0].status, "completed");
  assert.equal(ctx.tables.userShows[0].watchedTotalCount, 3);
  assert.equal(ctx.tables.userShows[0].watchedRuntimeMinutes, 444);
  assert.equal(ctx.tables.feedProjections.length, 1);
  assert.equal(ctx.tables.feedProjections[0].status, "completed");
  assert.equal(typeof ctx.tables.userStats[0].staleAt, "number");
});

test("Undo with zero drift still recreates the feed projection and marks stats stale", async () => {
  const ctx = library(["first", "plan_to_watch", 0]);
  await removeFromWatchlist._handler(ctx, { show });
  ctx.tables.feedProjections.length = 0;
  delete ctx.tables.userStats[0].staleAt;

  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show }), true);
  assertConsistent(ctx, "first", 0, "plan_to_watch");
  assert.equal(typeof ctx.tables.userStats[0].staleAt, "number");
});

test("pausing a sequel without rootAnilistId preserves franchise root and clears all watched episodes", async () => {
  const ctx = library(["orig", "completed", 1], ["sequel", "watching", 1]);
  const sequelPayload = {
    title: "sequel", mediaType: "anime", anilistId: 2,
    totalEpisodes: 3000, releasedEpisodes: 3000, totalSeasons: 1, lastUpdated: 2,
  };
  await setWatchlistStatus._handler(ctx, { show: sequelPayload, status: "paused" });

  const sequelRow = ctx.tables.userShows.find(row => row.showId === "sequel");
  assert.equal(sequelRow.relationRootAnilistId, 1);
  assert.equal(sequelRow.status, "paused");

  assert.deepEqual(await clear(ctx), { removedCount: 2, showsCleared: 2, hitCap: false });
  assertConsistent(ctx, "orig", 0, "plan_to_watch");
  assertConsistent(ctx, "sequel", 0, "paused");
  assert.deepEqual(ctx.tables.watchedEpisodes.map(row => row._id), ["theirs"]);
});

test("removing a sequel and re-adding it via episode tap keeps franchise membership for clear", async () => {
  const ctx = library(["orig", "completed", 1], ["sequel", "watching", 1]);
  const sequelPayload = {
    title: "sequel", mediaType: "anime", anilistId: 2,
    totalEpisodes: 3000, releasedEpisodes: 3000, totalSeasons: 1, lastUpdated: 2,
  };
  await removeFromWatchlist._handler(ctx, { show: { title: "sequel", mediaType: "anime", anilistId: 2 } });
  await toggleEpisodeWatched._handler(ctx, {
    show: sequelPayload, season: 1, episode: 1, runtime: RUNTIME, action: "toggle",
  });

  const sequelRow = ctx.tables.userShows.find(row => row.showId === "sequel");
  assert.equal(sequelRow.relationRootAnilistId, 1);

  assert.deepEqual(await clear(ctx), { removedCount: 2, showsCleared: 2, hitCap: false });
  assertConsistent(ctx, "orig", 0, "plan_to_watch");
  assertConsistent(ctx, "sequel", 0, "plan_to_watch");
});

test("addToWatchlist on an existing sequel preserves its canonical franchise root", async () => {
  const ctx = library(["orig", "watching", 1], ["sequel", "paused", 1]);
  await addToWatchlist._handler(ctx, {
    title: "sequel", mediaType: "anime", anilistId: 2,
    totalEpisodes: 3000, releasedEpisodes: 3000, totalSeasons: 1, lastUpdated: 2,
  });
  const sequelRow = ctx.tables.userShows.find(row => row.showId === "sequel");
  assert.equal(sequelRow.relationRootAnilistId, 1);
});

test("clearRelatedAnimeWatched still clears legacy drifted sequels and franchises above 30 titles", async () => {
  const entries = Array.from({ length: 32 }, (_, i) => [
    `entry-${i + 1}`,
    i === 1 ? "paused" : "watching",
    1,
    i === 1 ? { relationRootAnilistId: 2 } : i === 2 ? { relationRootAnilistId: undefined } : {},
  ]);
  const ctx = library(...entries);
  const result = await clear(ctx);
  assert.deepEqual(result, { removedCount: 32, showsCleared: 32, hitCap: false });
  for (let i = 0; i < 32; i++) {
    assertConsistent(ctx, `entry-${i + 1}`, 0, i === 1 ? "paused" : "plan_to_watch");
  }
  assert.deepEqual(ctx.tables.watchedEpisodes.map(row => row._id), ["theirs"]);
});

test("clearRelatedAnimeWatched never clears a related title owned by a different franchise", async () => {
  const ctx = library(["orig", "completed", 1], ["sequel", "paused", 1, { relationRootAnilistId: 2 }]);
  ctx.tables.shows[0].relatedAnilistIds = [1, 2, 200, 201];
  ctx.tables.shows.push(
    {
      _id: "other-canonical", _creationTime: 10, title: "Other Canonical", mediaType: "anime",
      anilistId: 200, rootAnilistId: 300, status: "returning", totalEpisodes: 12, releasedEpisodes: 12,
      totalSeasons: 1, lastUpdated: 1,
    },
    {
      _id: "other-user-root", _creationTime: 11, title: "Other User Root", mediaType: "anime",
      anilistId: 201, rootAnilistId: undefined, status: "returning", totalEpisodes: 12, releasedEpisodes: 12,
      totalSeasons: 1, lastUpdated: 1,
    },
  );
  ctx.tables.userShows.push(
    {
      _id: "us-other-canonical", _creationTime: 10, userId: "u", showId: "other-canonical",
      status: "watching", relationRootAnilistId: 300, addedAt: 1, statusChangedAt: 1,
      watchedEpisodesCount: 2, watchedTotalCount: 2, watchedRuntimeMinutes: 2 * RUNTIME,
      watchedEpisodeRanges: buildWatchedEpisodeRanges(episodes("other-canonical", 2)),
    },
    {
      _id: "us-other-user-root", _creationTime: 11, userId: "u", showId: "other-user-root",
      status: "watching", relationRootAnilistId: 300, addedAt: 1, statusChangedAt: 1,
      watchedEpisodesCount: 2, watchedTotalCount: 2, watchedRuntimeMinutes: 2 * RUNTIME,
      watchedEpisodeRanges: buildWatchedEpisodeRanges(episodes("other-user-root", 2)),
    },
  );
  ctx.tables.watchedEpisodes.push(
    ...episodes("other-canonical", 2),
    ...episodes("other-user-root", 2),
  );

  assert.deepEqual(await clear(ctx), { removedCount: 2, showsCleared: 2, hitCap: false });
  assertConsistent(ctx, "orig", 0, "plan_to_watch");
  assertConsistent(ctx, "sequel", 0, "paused");
  assert.equal(ctx.tables.watchedEpisodes.filter(r => r.showId === "other-canonical").length, 2);
  assert.equal(ctx.tables.watchedEpisodes.filter(r => r.showId === "other-user-root").length, 2);
  assert.equal(ctx.tables.userShows.find(r => r.showId === "other-canonical").watchedEpisodesCount, 2);
  assert.equal(ctx.tables.userShows.find(r => r.showId === "other-user-root").watchedEpisodesCount, 2);
});

test("explicit self-root from a stale client cannot overwrite a sequel's canonical franchise root", async () => {
  const ctx = library(["orig", "completed", 1], ["sequel", "watching", 1]);
  const staleSequelPayload = {
    title: "sequel", mediaType: "anime", anilistId: 2, rootAnilistId: 2,
    totalEpisodes: 3000, releasedEpisodes: 3000, totalSeasons: 1, lastUpdated: 2,
  };
  await setWatchlistStatus._handler(ctx, { show: staleSequelPayload, status: "paused" });
  await addToWatchlist._handler(ctx, staleSequelPayload);

  assert.equal(ctx.tables.shows.find(s => s._id === "sequel").rootAnilistId, 1);
  assert.equal(ctx.tables.userShows.find(r => r.showId === "sequel").relationRootAnilistId, 1);
});
