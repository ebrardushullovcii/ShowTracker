import test from "node:test";
import assert from "node:assert/strict";
import { getFunctionName } from "convex/server";
import { getStatsShowPage, getStatsTimestampPage, rebuildUserStatsInBackground } from "../convex/stats.ts";
import { database } from "./convex-test-db.mjs";

function fixture(count) {
  const shows = Array.from({ length: count }, (_, i) => ({
    _id: "s" + i, title: "Title " + i, mediaType: ["tv", "movie", "anime"][i % 3], episodeRuntime: 20 + i,
  }));
  const userShows = shows.map(({ _id, mediaType }, i) => ({
    _id: "us" + i, userId: "u", showId: _id, mediaType, status: i % 2 ? "completed" : "watching",
    watchedEpisodesCount: mediaType === "movie" ? 1 : 5, watchedRuntimeMinutes: 100 + i,
  }));
  const store = database({ shows, userShows, watchedEpisodes: [
    { userId: "u", watchedAt: new Date(2020, 0, 10, 12).getTime() },
    { userId: "u", watchedAt: new Date(2020, 0, 11, 12).getTime() },
  ] });
  const gets = [];
  const get = store.db.get;
  store.db.get = id => { gets.push(id); return get(id); };
  return { ...store, gets };
}

const firstPage = store => getStatsShowPage._handler(store, { userId: "u", cursor: null });

async function materialized(store) {
  let written;
  await rebuildUserStatsInBackground._handler({
    runQuery: (ref, args) => {
      const name = getFunctionName(ref);
      if (name === "stats:getStatsShowPage") return getStatsShowPage._handler(store, args);
      assert.equal(name, "stats:getStatsTimestampPage");
      return getStatsTimestampPage._handler(store, args);
    },
    runMutation: async (ref, args) => {
      assert.equal(getFunctionName(ref), "stats:writeUserStats");
      written = args.stats;
    },
  }, { userId: "u" });
  assert.ok(written);
  return written;
}

test("a full page with type and runtime needs zero of the original 100 show gets, including zero minutes", async () => {
  const store = fixture(100);
  store.tables.userShows[0].watchedRuntimeMinutes = 0;
  store.tables.userShows[1].watchedHistoryRuntimeMinutes = 0;
  const page = await firstPage(store);
  assert.deepEqual(store.gets, []);
  assert.equal(page.rowCount, 100);
  assert.equal(page.items[0].runtimeMinutes, 0);
  assert.equal(page.items[1].runtimeMinutes, 0);
  assert.deepEqual(page.items.map(row => row.mediaType), store.tables.shows.map(row => row.mediaType));
});

test("type, runtime and rewatch title independently require a get, deduplicated within the page", async () => {
  const store = fixture(8);
  const rows = store.tables.userShows;
  delete rows[0].mediaType;
  delete rows[1].watchedRuntimeMinutes;
  rows[2].watchedHistoryTotalCount = 8;
  rows[3].watchedTotalCount = 6;
  rows[4].watchedHistoryEpisodesCount = 3;
  rows[4].watchedHistoryTotalCount = 3;
  rows[5].watchedHistoryRuntimeMinutes = 75;
  delete rows[5].watchedRuntimeMinutes;
  rows.push({ ...rows[1], _id: "duplicate" });
  const page = await firstPage(store);
  assert.deepEqual(store.gets, ["s0", "s1", "s2", "s3"]);
  assert.equal(page.items[0].mediaType, "tv");
  assert.equal(page.items[1].episodeRuntime, 21);
  assert.equal(page.items.at(-1).episodeRuntime, 21);
  assert.equal(page.items[2].title, "Title 2");
  assert.equal(page.items[3].title, "Title 3");
  assert.equal(page.items[5].runtimeMinutes, 75);
});

test("two-page materialization matches fetching every show for matching data, including legacy runtime and top titles", async () => {
  const fast = fixture(125), full = fixture(125);
  for (const { tables: { userShows } } of [fast, full]) {
    delete userShows[2].watchedRuntimeMinutes;
    delete userShows[10].mediaType;
    userShows[99].watchedHistoryTotalCount = 12;
    userShows[100].watchedTotalCount = 3;
    userShows[124].watchedHistoryRuntimeMinutes = 555;
  }
  // Missing local type forces the original full lookup and show-derived classification.
  for (const row of full.tables.userShows) delete row.mediaType;
  const actual = await materialized(fast);
  assert.deepEqual(actual, await materialized(full));
  assert.equal(full.gets.length, 125);
  assert.deepEqual(fast.gets, ["s2", "s10", "s99", "s100"]);
  assert.equal(actual.totalTrackedShows, 125);
  assert.equal(actual.longestStreak, 2);
  assert.deepEqual(actual.topRewatchedShows, [
    { title: "Title 99", watchCount: 7 },
    { title: "Title 100", watchCount: 2 },
  ]);
});

test("like the profile, prefer saved type even on disagreement, fall back only when absent", async () => {
  const store = fixture(5);
  const { userShows, shows } = store.tables;
  userShows[0].mediaType = "anime";
  userShows[1].mediaType = "tv";
  delete userShows[1].watchedRuntimeMinutes;
  delete userShows[2].mediaType;
  delete userShows[3].mediaType;
  shows.splice(3);
  const page = await firstPage(store);
  assert.deepEqual(store.gets, ["s1", "s2", "s3"]);
  assert.deepEqual(page.items.map(row => row.mediaType), ["anime", "tv", "anime", null, "movie"]);
  const stats = await materialized(store);
  assert.equal(stats.tvWatchTimeMinutes, 21);
  assert.equal(stats.animeWatchTimeMinutes, 202);
  assert.equal(stats.movieWatchTimeMinutes, 104);
});
