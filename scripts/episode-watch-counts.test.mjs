import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import {
  batchMarkEpisodesWatched, batchMarkWatched, batchRewatchEpisodes, clearRelatedAnimeWatched, clearShowWatched,
  getEpisodeWatchCounts, importTrackedShows, markSeasonWatched, removeFromWatchlist, resetUserTrackingDataBatch,
  setWatchlistStatus, toggleEpisodeWatched, undoRemoveFromWatchlist, unmarkEpisodesWatchedFrom, unmarkSeasonWatched,
} from "../convex/shows.ts";
import { database } from "./convex-test-db.mjs";

const show = { title: "Long running", mediaType: "anime", anilistId: 21, totalEpisodes: 1300, releasedEpisodes: 1300, totalSeasons: 1, status: "returning" };
const lookup = { anilistId: 21 };
const signedIn = (userId) => ({ getUserIdentity: async () => ({ subject: `${userId}|session` }) });

/** A viewer far into a long series, as an import or years of ticking leave it. */
function longSeries(episodes = 1200) {
  const instance = database({
    users: [{ _id: "u" }, { _id: "other" }],
    shows: [{ _id: "s", _creationTime: 1, ...show, lastUpdated: 1 }],
    userShows: [{ _id: "us", _creationTime: 1, userId: "u", showId: "s", status: "watching", mediaType: "anime", addedAt: 1 }],
    watchedEpisodes: Array.from({ length: episodes }, (_, i) => ({
      _id: `w${i}`, _creationTime: i, userId: "u", showId: "s", season: 1, episode: i + 1,
      watchedAt: 1_700_000_000_000 + i * 60_000, runtime: 24, watchCount: 1, watchHistory: [1_700_000_000_000 + i * 60_000],
    })),
    userStats: [], feedProjections: [], removedTitles: [], userFavorites: [],
  });
  const ctx = { ...instance, auth: signedIn("u"), scheduler: { runAfter: async () => {} } };
  return { instance, ctx };
}

/** What the function answered before it looked at the tracking row: every history row, read. */
function fromHistory(instance, userId = "u", showId = "s") {
  return instance.tables.watchedEpisodes
    .filter((row) => row.userId === userId && row.showId === showId)
    .sort((a, b) => (a._creationTime ?? 0) - (b._creationTime ?? 0))
    .slice(0, 5000)
    .flatMap((row) => ((row.watchCount ?? 1) > 1 ? [{
      season: row.season,
      episode: row.episode,
      count: row.watchCount ?? 1,
      lastWatchedAt: row.watchHistory?.length ? row.watchHistory[row.watchHistory.length - 1] : row.watchedAt,
    }] : []));
}

const countsOnly = (rows) => rows.map(({ season, episode, count }) => ({ season, episode, count }));

async function ask(instance, ctx, title = lookup) {
  for (const counter of [instance.reads, instance.bytes]) for (const key of Object.keys(counter)) delete counter[key];
  const answer = await getEpisodeWatchCounts._handler(ctx, title);
  const total = (counter) => Object.values(counter).reduce((sum, value) => sum + value, 0);
  return { answer, history: instance.reads.watchedEpisodes ?? 0, documents: total(instance.reads), bytes: total(instance.bytes) };
}

const byEpisode = (rows) => [...rows].sort((a, b) => a.season - b.season || a.episode - b.episode);

test("a long series without rewatches is answered from its tracking row, not its 1,201 history rows", async () => {
  const { instance, ctx } = longSeries();
  // Before any watch the totals are not there, and the history is what answers.
  const before = await ask(instance, ctx);
  assert.deepEqual(before.answer, []);
  assert.equal(before.history, 1200);

  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 1201, action: "toggle", watched: true });
  const after = await ask(instance, ctx);
  assert.deepEqual(after.answer, fromHistory(instance));
  assert.deepEqual(after.answer, []);
  assert.equal(after.history, 0);
  assert.ok(after.documents <= 3, `read ${after.documents} documents`);
  assert.ok(after.bytes * 100 < before.bytes, `read ${after.bytes} of ${before.bytes} bytes`);
});

test("every way a rewatch comes and goes gives what the history rows give", async () => {
  const { instance, ctx } = longSeries();
  const same = async (label) => {
    const { answer, history } = await ask(instance, ctx);
    assert.deepEqual(byEpisode(answer), byEpisode(fromHistory(instance)), label);
    return { answer, history };
  };

  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 1201, action: "toggle", watched: true });
  assert.equal((await same("first watch")).history, 0);

  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 500, action: "rewatch" });
  const rewatched = await same("one rewatch");
  assert.deepEqual(countsOnly(rewatched.answer), [{ season: 1, episode: 500, count: 2 }]);
  assert.equal(rewatched.history, 1201);

  await batchRewatchEpisodes._handler(ctx, { show, episodes: [{ season: 1, episode: 500 }, { season: 1, episode: 7 }, { season: 1, episode: 1250 }] });
  assert.deepEqual(countsOnly(byEpisode((await same("a season watched again")).answer)), [
    { season: 1, episode: 7, count: 2 }, { season: 1, episode: 500, count: 3 },
  ]);

  // An import brings counts of its own, and a second copy of an episode merges into the first.
  await importTrackedShows._handler(ctx, { items: [{ show, status: "watching", watchedEpisodes: [
    { season: 1, episode: 900, watchCount: 4, watchHistory: [1, 2, 3, 4] },
    { season: 1, episode: 1260, watchedAt: 5 },
    { season: 1, episode: 1260, watchedAt: 6 },
  ] }] });
  const imported = byEpisode((await same("an import")).answer);
  assert.deepEqual(countsOnly(imported.filter((entry) => entry.episode >= 900)), [{ season: 1, episode: 900, count: 5 }, { season: 1, episode: 1260, count: 2 }]);

  // Taken out of the library and brought back with Undo, the counts are as they were.
  await removeFromWatchlist._handler(ctx, { show });
  assert.deepEqual((await same("removed")).answer, []);
  assert.equal(await undoRemoveFromWatchlist._handler(ctx, { show }), true);
  assert.deepEqual(byEpisode((await same("brought back")).answer), imported);

  // Unwatching everything from the earliest rewatch on leaves none, and the history is left alone again.
  await unmarkEpisodesWatchedFrom._handler(ctx, { show, season: 1, episode: 7 });
  const cleared = await same("unwatched from the first rewatch");
  assert.deepEqual(cleared.answer, []);
  assert.equal(cleared.history, 0);
});

test("a tracking row that cannot say is not believed", async () => {
  const rewatch = (instance) => Object.assign(instance.tables.watchedEpisodes[41], { watchCount: 3, watchHistory: [1, 2, 3] });
  const expected = [{ season: 1, episode: 42, count: 3, lastWatchedAt: 3 }];

  // From before the totals were kept: the row has none.
  const legacy = longSeries(60);
  rewatch(legacy.instance);
  assert.deepEqual((await ask(legacy.instance, legacy.ctx)).answer, expected);

  // Totals that are not whole numbers of episodes, or do not agree.
  for (const totals of [
    { watchedHistoryEpisodesCount: 60, watchedHistoryTotalCount: 62 },
    { watchedHistoryEpisodesCount: 60 },
    { watchedHistoryTotalCount: 60 },
    { watchedHistoryEpisodesCount: 60.5, watchedHistoryTotalCount: 60.5 },
    { watchedHistoryEpisodesCount: -1, watchedHistoryTotalCount: -1 },
    { watchedHistoryEpisodesCount: Number.NaN, watchedHistoryTotalCount: Number.NaN },
  ]) {
    const { instance, ctx } = longSeries(60);
    rewatch(instance);
    Object.assign(instance.tables.userShows[0], totals);
    assert.deepEqual((await ask(instance, ctx)).answer, expected, JSON.stringify(totals));
  }

  // History without a tracking row, and a title tracked twice by mistake.
  const orphaned = longSeries(60);
  rewatch(orphaned.instance);
  orphaned.instance.tables.userShows.length = 0;
  assert.deepEqual((await ask(orphaned.instance, orphaned.ctx)).answer, expected);
  const twice = longSeries(60);
  rewatch(twice.instance);
  twice.instance.tables.userShows.push({ ...twice.instance.tables.userShows[0], _id: "us2", watchedHistoryEpisodesCount: 60, watchedHistoryTotalCount: 60 });
  Object.assign(twice.instance.tables.userShows[0], { watchedHistoryEpisodesCount: 60, watchedHistoryTotalCount: 60 });
  assert.deepEqual((await ask(twice.instance, twice.ctx)).answer, expected);
});

test("someone else's rewatches, a reset under way, an unknown title and a signed-out caller change nothing", async () => {
  const { instance, ctx } = longSeries(60);
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 61, action: "toggle", watched: true });
  const other = { ...ctx, auth: signedIn("other") };
  await toggleEpisodeWatched._handler(other, { show, season: 1, episode: 3, action: "toggle", watched: true });
  await toggleEpisodeWatched._handler(other, { show, season: 1, episode: 3, action: "rewatch" });
  assert.deepEqual((await ask(instance, ctx)).answer, []);
  assert.deepEqual(countsOnly(await getEpisodeWatchCounts._handler(other, lookup)), [{ season: 1, episode: 3, count: 2 }]);

  // A reset deletes history before the tracking rows. Totals that are then too high still say "none" truthfully.
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 10, action: "rewatch" });
  await resetUserTrackingDataBatch._handler(instance, { userId: "u", limit: 20 });
  assert.equal(instance.tables.userShows.filter((row) => row.userId === "u").length, 1);
  assert.deepEqual((await ask(instance, ctx)).answer, fromHistory(instance));

  assert.deepEqual(await getEpisodeWatchCounts._handler(ctx, { anilistId: 404 }), []);
  assert.deepEqual(await getEpisodeWatchCounts._handler(ctx, {}), []);
  await assert.rejects(getEpisodeWatchCounts._handler({ ...ctx, auth: { getUserIdentity: async () => null } }, lookup));
});

// The shortcut rests on one fact: a stored history row counts at least once. Then the two totals
// can only be equal when every row counts exactly once. The tests below hold every writer to it.

const storedCounts = (instance) => instance.tables.watchedEpisodes.map((row) => row.watchCount ?? 1);

test("no import, however odd its counts, stores an episode that counts less than once", async () => {
  const odd = [0, -3, 0.4, 1e-9, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2.9];
  const { instance, ctx } = longSeries(40);
  const same = async (label) => {
    assert.ok(storedCounts(instance).every((count) => Number.isFinite(count) && count >= 1), `${label}: ${storedCounts(instance)}`);
    assert.deepEqual(byEpisode((await ask(instance, ctx)).answer), byEpisode(fromHistory(instance)), label);
  };
  const item = (watchedEpisodes) => ({ items: [{ show, status: "watching", watchedEpisodes }] });

  // New episodes, with and without a history of their own.
  await importTrackedShows._handler(ctx, item(odd.map((watchCount, index) => ({ season: 1, episode: 100 + index, watchCount }))));
  assert.equal(instance.tables.watchedEpisodes.length, 40 + odd.length);
  await same("new episodes");
  await importTrackedShows._handler(ctx, item(odd.map((watchCount, index) => ({ season: 1, episode: 200 + index, watchCount, watchHistory: [5, 6] }))));
  await same("new episodes with a history");
  // The same episode twice in one file, and onto episodes that are there already, counted once or more.
  await importTrackedShows._handler(ctx, item(odd.flatMap((watchCount, index) => [
    { season: 1, episode: 300 + index, watchCount }, { season: 1, episode: 300 + index, watchCount },
  ])));
  await same("an episode listed twice");
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 3, action: "rewatch" });
  await importTrackedShows._handler(ctx, item(odd.map((watchCount, index) => ({ season: 1, episode: 1 + index, watchCount }))));
  await same("onto watched and rewatched episodes");
  assert.ok(fromHistory(instance).length >= 2, "the file's larger counts were kept");
  // Episodes the import could not place are taken out again.
  await importTrackedShows._handler(ctx, item([{ season: 1, episode: 3, watchCount: 0, unmatched: true }, { season: 1, episode: 100, unmatched: true }]));
  await same("unplaced episodes");
});

test("every other way to watch and unwatch keeps the answer the history gives", async () => {
  const { instance, ctx } = longSeries(60);
  const same = async (label) => {
    assert.ok(storedCounts(instance).every((count) => count >= 1), label);
    const { answer, history } = await ask(instance, ctx);
    assert.deepEqual(byEpisode(answer), byEpisode(fromHistory(instance)), label);
    return { answer, history };
  };
  const episodes = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ episode: from + i }));

  await markSeasonWatched._handler(ctx, { show, season: 1, episodes: episodes(1, 80) });
  assert.equal((await same("a season marked")).history, 0);
  await batchMarkEpisodesWatched._handler(ctx, { show, episodes: episodes(81, 90).map((entry) => ({ season: 1, ...entry })) });
  assert.equal((await same("a batch marked")).history, 0);
  await batchMarkWatched._handler(ctx, { show, upToSeason: 1, upToEpisode: 95 });
  assert.equal((await same("marked up to an episode")).history, 0);
  await batchRewatchEpisodes._handler(ctx, { show, episodes: [{ season: 1, episode: 90 }, { season: 2, episode: 1 }] });
  assert.deepEqual(countsOnly((await same("rewatched")).answer), [{ season: 1, episode: 90, count: 2 }]);
  // Marking again what is watched changes no count.
  await markSeasonWatched._handler(ctx, { show, season: 1, episodes: episodes(85, 96) });
  await batchMarkEpisodesWatched._handler(ctx, { show, episodes: [{ season: 1, episode: 90, runtime: 31 }] });
  assert.deepEqual(countsOnly((await same("marked again")).answer), [{ season: 1, episode: 90, count: 2 }]);
  for (const status of ["completed", "paused", "dropped", "plan_to_watch", "watching"]) {
    await setWatchlistStatus._handler(ctx, { show, status });
    await same(`set to ${status}`);
  }
  await unmarkSeasonWatched._handler(ctx, { show, season: 2 });
  assert.deepEqual(countsOnly((await same("a season unmarked")).answer), [{ season: 1, episode: 90, count: 2 }]);
  await unmarkSeasonWatched._handler(ctx, { show, season: 1 });
  assert.equal((await same("the rewatched season unmarked")).history, 0);
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 1, action: "toggle", watched: true });
  await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 1, action: "rewatch" });
  await clearShowWatched._handler(ctx, { show });
  const cleared = await same("the show cleared");
  assert.deepEqual(cleared.answer, []);
  assert.equal(cleared.history, 0);
});

/** A franchise with more watched episodes than one clean-up takes away: 1,500, then 1,000, then 300. */
function franchise(rewatched) {
  const entry = (anilistId, title) => ({ title, mediaType: "anime", anilistId, rootAnilistId: 900, totalEpisodes: 2000, releasedEpisodes: 2000, totalSeasons: 1, status: "finished" });
  const titles = [entry(900, "First series"), entry(901, "Second series"), entry(902, "Third series")];
  const lengths = [1500, 1000, 300];
  let created = 0;
  const instance = database({
    users: [{ _id: "u" }],
    shows: titles.map((title, index) => ({ _id: `s${index}`, _creationTime: index, ...title, lastUpdated: 1 })),
    userShows: titles.map((_, index) => ({ _id: `us${index}`, _creationTime: index, userId: "u", showId: `s${index}`, status: "watching", mediaType: "anime", relationRootAnilistId: 900, addedAt: 1 })),
    watchedEpisodes: lengths.flatMap((length, index) => Array.from({ length }, (_, i) => ({
      _id: `w${index}-${i}`, _creationTime: created++, userId: "u", showId: `s${index}`, season: 1, episode: i + 1, watchedAt: 1000 + i, runtime: 24, watchCount: 1, watchHistory: [1000 + i],
    }))),
    userStats: [], feedProjections: [], removedTitles: [], userFavorites: [],
  });
  const ctx = { ...instance, auth: signedIn("u"), scheduler: { runAfter: async () => {} } };
  return { instance, ctx, titles, rewatched };
}

test("a clean-up that stops at its limit refreshes totals, and the answer matches history", async () => {
  // Rewatches among the episodes the clean-up reaches, among those it leaves, in both, and nowhere.
  for (const rewatched of [[], [3], [990], [3, 990], [600]]) {
    const { instance, ctx, titles } = franchise(rewatched);
    // Totals as a real watch leaves them, for each of the three.
    for (const [index, title] of titles.entries()) {
      await toggleEpisodeWatched._handler(ctx, { show: title, season: 1, episode: 1999, action: "toggle", watched: true });
      if (index === 1) for (const episode of rewatched) await toggleEpisodeWatched._handler(ctx, { show: title, season: 1, episode, action: "rewatch" });
    }
    const before = instance.tables.userShows.map(({ watchedHistoryEpisodesCount, watchedHistoryTotalCount }) => [watchedHistoryEpisodesCount, watchedHistoryTotalCount]);
    assert.deepEqual(before, [[1501, 1501], [1001, 1001 + rewatched.length], [301, 301]]);

    const result = await clearRelatedAnimeWatched._handler(ctx, { show: { anilistId: 900 } });
    assert.deepEqual(result, { removedCount: 2000, showsCleared: 1, hitCap: true });
    const left = (showId) => instance.tables.watchedEpisodes.filter((row) => row.showId === showId).length;
    assert.deepEqual([left("s0"), left("s1"), left("s2")], [0, 502, 301]);
    // The second series lost 499 episodes and refreshed its totals to match the 502 rows that remain.
    const keptRewatches = fromHistory(instance, "u", "s1");
    assert.equal(instance.tables.userShows[1].watchedHistoryEpisodesCount, 502);
    assert.equal(instance.tables.userShows[1].watchedHistoryTotalCount, 502 + keptRewatches.length);

    for (const [index, title] of titles.entries()) {
      const { answer, history } = await ask(instance, ctx, { anilistId: title.anilistId });
      assert.deepEqual(byEpisode(answer), byEpisode(fromHistory(instance, "u", `s${index}`)), `${title.title} with rewatches ${rewatched}`);
      // Short-circuits when no rewatches remain; reads the remaining history rows only when one does.
      if (index === 1) assert.equal(history, keptRewatches.length ? 502 : 0);
    }
    // A watch afterwards keeps the totals in line.
    await toggleEpisodeWatched._handler(ctx, { show: titles[1], season: 1, episode: 1998, action: "toggle", watched: true });
    assert.equal(instance.tables.userShows[1].watchedHistoryEpisodesCount, 503);
    const { answer } = await ask(instance, ctx, { anilistId: 901 });
    assert.deepEqual(byEpisode(answer), byEpisode(fromHistory(instance, "u", "s1")));
  }
});

test("legacy pre-fix stale totals after a deletion still return the exact history answer", async () => {
  for (const [rewatches, staleTotal] of [[[], 1001], [[400], 1002]]) {
    const { instance, ctx } = longSeries(502);
    for (const episode of rewatches) {
      const row = instance.tables.watchedEpisodes.find((entry) => entry.episode === episode);
      assert.ok(row);
      row.watchCount = 2;
    }
    // Simulate a legacy tracking row whose totals stayed at 1,001 after rows were deleted.
    instance.tables.userShows[0].watchedHistoryEpisodesCount = 1001;
    instance.tables.userShows[0].watchedHistoryTotalCount = staleTotal;

    const { answer, history } = await ask(instance, ctx);
    assert.deepEqual(byEpisode(answer), byEpisode(fromHistory(instance)));
    assert.equal(history, rewatches.length ? 502 : 0);
  }
});

test("a reset in batches is right after every batch, with and without rewatches", async () => {
  for (const rewatches of [[], [5, 44]]) {
    const { instance, ctx } = longSeries(60);
    await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 61, action: "toggle", watched: true });
    for (const episode of rewatches) await toggleEpisodeWatched._handler(ctx, { show, season: 1, episode, action: "rewatch" });
    while (instance.tables.userShows.length > 0) {
      await resetUserTrackingDataBatch._handler(instance, { userId: "u", limit: 7 });
      assert.deepEqual(byEpisode((await ask(instance, ctx)).answer), byEpisode(fromHistory(instance)), `${instance.tables.watchedEpisodes.length} rows left`);
    }
    assert.equal(instance.tables.watchedEpisodes.length, 0);
  }
});

test("watched episodes are written where this was checked, and nowhere else", () => {
  // Every writer was read for two things: it stores a count of one or more, and it refreshes the
  // tracking row's totals in the same transaction unless it only deletes. A new writer needs the same look.
  const convex = new URL("../convex/", import.meta.url);
  const writers = readdirSync(convex)
    .filter((name) => name.endsWith(".ts"))
    .filter((name) => /insert\(\s*"watchedEpisodes"/.test(readFileSync(new URL(name, convex), "utf8")));
  assert.deepEqual(writers.sort(), ["scheduleConfidence.ts", "shows.ts"]);
});
