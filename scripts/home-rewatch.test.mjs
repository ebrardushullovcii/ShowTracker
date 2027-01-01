import assert from "node:assert/strict";
import test from "node:test";
import {
  autoPauseInactiveShows, batchRewatchEpisodes, clearRelatedAnimeWatched, clearShowWatched, getActiveRewatchProgress, getEpisodeWatchCounts, getEpisodeWatchHistory, getHomeActiveFeed,
  getHomeRewatchingFeed, getUserShowTracking, markUserShowAutoPausedForRepair,
  pauseOtherRelatedAnimeEntries, removeFromWatchlist, setWatchlistStatus, startHomeRewatch, stopHomeRewatch,
  toggleEpisodeWatched, undoEpisodeRewatch, undoRemoveFromWatchlist, unmarkSeasonWatched,
} from "../convex/shows.ts";
import { database } from "./convex-test-db.mjs";

const DAY = 86_400_000;
const clock = { now: Date.UTC(2026, 5, 1) };
const realNow = Date.now;
test.beforeEach(() => { clock.now = Date.UTC(2026, 5, 1); Date.now = () => clock.now; });
test.after(() => { Date.now = realNow; });
const wait = (ms = 1000) => { clock.now += ms; };

const titles = {
  tv: { title: "Series", mediaType: "tv", tmdbId: 10, totalEpisodes: 6, releasedEpisodes: 6, totalSeasons: 2, status: "Returning Series" },
  anime: { title: "Anime", mediaType: "anime", anilistId: 20, totalEpisodes: 6, releasedEpisodes: 6, totalSeasons: 1, status: "finished" },
};

/** Caught up on six episodes, all watched once. TV has two seasons of three. */
function library(kind = "tv", { tracking = {}, title = {}, rows = (list) => list } = {}) {
  const show = { ...titles[kind], ...title };
  const at = clock.now - 100 * DAY;
  const watched = rows(Array.from({ length: 6 }, (_, i) => ({
    season: kind === "tv" ? Math.floor(i / 3) + 1 : 1, episode: kind === "tv" ? i % 3 + 1 : i + 1,
    watchedAt: at + i * 1000, runtime: 24, watchCount: 1, watchHistory: [at + i * 1000],
  }))).map((row, i) => ({ _id: `w${i}`, _creationTime: i, userId: "u", showId: "s", ...row }));
  const ctx = {
    ...database({
      users: [{ _id: "u" }, { _id: "other" }],
      shows: [{ _id: "s", _creationTime: 1, ...show, posterUrl: "https://image.test/p.jpg", lastUpdated: 1 }],
      userShows: [{
        _id: "us", _creationTime: 1, userId: "u", showId: "s", mediaType: kind, addedAt: 1, lastWatchedAt: at + 5000,
        status: kind === "tv" ? "watching" : "completed", watchedEpisodesCount: watched.length, ...tracking,
      }],
      watchedEpisodes: watched, feedProjections: [], removedTitles: [], userStats: [], userFavorites: [], userScheduleEvents: [],
      scheduleCache: [], userAnimeHomeSettings: [], userAnimeFranchiseSettings: [], watchlistPushSettings: [],
    }),
    auth: { getUserIdentity: async () => ({ subject: "u|session" }) },
    scheduler: { runAfter: async () => {} },
  };
  const lookup = kind === "tv" ? { tmdbId: 10 } : { anilistId: 20 };
  const call = (fn, args = {}) => fn._handler(ctx, { show, ...args });
  return {
    ctx, show, lookup, call,
    row: () => ctx.tables.userShows[0],
    episode: (season, episode) => ctx.tables.watchedEpisodes.find((row) => row.season === season && row.episode === episode),
    start: (args) => call(startHomeRewatch, args),
    rewatch: (season, episode, args) => call(toggleEpisodeWatched, { season, episode, action: "rewatch", ...args }),
    mark: async (season, episode) => {
      const { watchedAt: _at, ...result } = await call(toggleEpisodeWatched, { season, episode, action: "rewatch", onlyPendingInRewatch: true });
      return result;
    },
    undo: (season, episode, args) => call(undoEpisodeRewatch, { season, episode, ...args }),
    feed: (args = {}) => getHomeRewatchingFeed._handler(ctx, args),
    progress: () => getActiveRewatchProgress._handler(ctx, lookup),
    tracking: () => getUserShowTracking._handler(ctx, lookup),
  };
}

const assertNoRewatch = (row) => {
  for (const field of ["homeRewatch", "homeRewatchActive", "homeRewatchActivityAt"]) assert.equal(row[field], undefined, field);
};

for (const kind of ["tv", "anime"]) {
  test(`a whole ${kind} rewatch: start, one tap each, off Home at the end, back after undo`, async () => {
    const t = library(kind);
    assert.equal((await t.tracking()).canStartHomeRewatch, true);
    assert.deepEqual(await t.feed(), []);
    const status = t.row().status;
    assert.deepEqual(await t.start(), { started: true, active: true, reason: "ok" });
    assert.ok(t.ctx.tables.watchedEpisodes.every((row) => row.watchCount === 1), "starting marks nothing");
    const [card] = await t.feed();
    assert.deepEqual([card.title, card.completedCount, card.totalCount, card.nextEpisode, card.passNumber], [t.show.title, 0, 6, { season: 1, episode: 1 }, 2]);
    assert.deepEqual(await t.feed({ mediaFilter: kind === "tv" ? "anime" : "tv" }), []);
    assert.equal((await t.feed({ mediaFilter: kind })).length, 1);

    const order = t.ctx.tables.watchedEpisodes.map(({ season, episode }) => [season, episode]);
    for (const [index, [season, episode]] of order.entries()) {
      wait();
      const result = await t.mark(season, episode);
      assert.deepEqual([result.isRewatch, result.watchCount], [true, 2]);
      if (index < 5) assert.equal((await t.progress()).completedCount, index + 1);
      assert.equal(t.row().status, status);
      assert.equal(t.row().watchedEpisodesCount, 6);
    }
    assert.deepEqual(await t.feed(), []);
    assert.equal(await t.progress(), null);
    assert.equal(t.row().homeRewatch.finishedAt, clock.now);
    assert.equal((await t.tracking()).canStartHomeRewatch, true);

    wait();
    const undone = await t.undo(...order[5], { expectedWatchCount: 2 });
    assert.deepEqual([undone.undone, undone.watchCount], [true, 1]);
    assert.equal(undone.watchedAt, t.episode(...order[5]).watchedAt);
    const progress = await t.progress();
    assert.equal(progress.completedCount, 5);
    assert.deepEqual(progress.nextEpisode, { season: order[5][0], episode: order[5][1] });
    assert.equal((await t.feed()).length, 1);
  });
}

test("tapping twice, retrying or a second device never makes it a third watch", async () => {
  const t = library();
  // Without a rewatch on Home the guard changes nothing.
  assert.deepEqual(await t.mark(1, 1), { watched: true, watchCount: 1, isRewatch: false });
  await t.start({ from: { season: 1, episode: 2 } });
  wait();
  assert.equal((await t.mark(1, 2)).isRewatch, true);
  assert.deepEqual(await t.mark(1, 2), { watched: true, watchCount: 2, isRewatch: false });
  assert.deepEqual(await t.mark(1, 1), { watched: true, watchCount: 1, isRewatch: false });
  assert.deepEqual(await t.mark(4, 1), { watched: false, watchCount: 0, isRewatch: false });
  // A season fill takes only what is left, and nothing when asked again.
  const fill = () => t.call(batchRewatchEpisodes, { onlyPendingInRewatch: true, episodes: [1, 2, 3].map((episode) => ({ season: 1, episode })) });
  assert.equal((await fill()).updatedCount, 1);
  assert.deepEqual(await fill(), { processedCount: 0, updatedCount: 0, insertedCount: 0, watchedEpisodes: 6, status: "watching" });
  assert.deepEqual([1, 2, 3].map((episode) => t.episode(1, episode).watchCount), [1, 2, 2]);
  for (const episode of [1, 2, 3]) await t.mark(2, episode);
  assert.equal((await t.mark(2, 3)).isRewatch, false);
  assert.equal(t.episode(2, 3).watchCount, 2);
});

test("an app that knows nothing of this still logs a rewatch, and starts none", async () => {
  const t = library();
  assert.deepEqual(await t.rewatch(1, 1), { watched: true, watchCount: 2, isRewatch: true, watchedAt: clock.now });
  assert.deepEqual(await t.rewatch(1, 1), { watched: true, watchCount: 3, isRewatch: true, watchedAt: clock.now });
  assertNoRewatch(t.row());
});

test("Rewatch & show on Home counts that episode, and so does Show on Home right after it", async () => {
  const together = library();
  await together.rewatch(1, 2, { showOnHome: true });
  const later = library();
  await later.rewatch(1, 2);
  wait(6000);
  await later.start({ anchor: { season: 1, episode: 2 } });
  for (const t of [together, later]) {
    const progress = await t.progress();
    assert.deepEqual([progress.completedCount, progress.totalCount, progress.passNumber], [1, 5, 2]);
    assert.deepEqual(progress.doneEpisodeKeys, ["1:2"]);
    assert.deepEqual(progress.nextEpisode, { season: 1, episode: 3 });
  }
  // The last episode leaves nothing to put there.
  const last = library();
  await last.rewatch(2, 3, { showOnHome: true });
  assertNoRewatch(last.row());
  assert.equal((await last.start({ anchor: { season: 2, episode: 3 } })).reason, "nothing_to_rewatch");
});

test("only a caught-up title can start, and only once", async () => {
  const reason = async (t, args) => (await t.start(args)).reason;
  assert.equal(await reason(library("tv", { title: { releasedEpisodes: 7, totalEpisodes: 8 } })), "not_caught_up");
  for (const status of ["paused", "dropped", "plan_to_watch"]) assert.equal(await reason(library("tv", { tracking: { status } })), "not_caught_up");
  assert.equal(await reason(library(), { from: { season: 0, episode: 1 } }), "nothing_to_rewatch");
  const behind = library("tv", { title: { releasedEpisodes: 7, totalEpisodes: 8 } });
  await behind.rewatch(1, 1, { showOnHome: true });
  assertNoRewatch(behind.row());
  const t = library();
  await t.start();
  const before = structuredClone(t.row());
  assert.equal(await reason(t, { from: { season: 2, episode: 1 } }), "already_active");
  assert.deepEqual(t.row(), before);
  t.ctx.tables.userShows.length = 0;
  assert.equal(await reason(t), "not_tracked");
});

test("episodes beyond the provider's list, split halves and early watches are left out", async () => {
  const t = library("tv", { tracking: {
    splitEpisodeAliases: [{ season: 1, episode: 3 }], watchedEpisodeRanges: "[[1,1,3],[2,1,3]]",
    earlyWatches: [{ season: 2, episode: 2, at: clock.now + DAY }],
  }, title: { releasedEpisodes: 4, totalEpisodes: 4 } });
  await t.start({ seasonLimits: [{ season: 1, maxEpisode: 3 }, { season: 2, maxEpisode: 2 }] });
  assert.equal(t.row().homeRewatch.targetRanges, "[[1,1,2],[2,1,1]]");
});

test("a row from before media types were stored is still found", async () => {
  const t = library("tv", { tracking: { mediaType: undefined } });
  await t.start();
  assert.equal((await t.feed()).length, 1);
});

test("an episode that airs during the rewatch is not added to it", async () => {
  const t = library();
  await t.start();
  Object.assign(t.ctx.tables.shows[0], { releasedEpisodes: 7, totalEpisodes: 7 });
  Object.assign(t.show, { releasedEpisodes: 7, totalEpisodes: 7 });
  wait();
  await t.call(toggleEpisodeWatched, { season: 2, episode: 4, action: "toggle", watched: true });
  assert.equal(t.row().homeRewatch.totalCount, 6);
  assert.equal(t.row().homeRewatch.completedCount, 0);
  assert.equal(t.row().homeRewatchActive, true);
});

test("undo takes back one watch, never the episode, and only once per request", async () => {
  const t = library("tv", { rows: (list) => list.map((row, i) => i === 0 ? { ...row, watchCount: 3 } : i === 1 ? { ...row, watchCount: 2, watchHistory: undefined } : row) });
  const first = t.episode(1, 1).watchedAt;
  const second = t.episode(1, 2).watchedAt;
  assert.deepEqual(await t.undo(1, 1, { expectedWatchCount: 2 }), { undone: false, watchCount: 3, watchedAt: first });
  assert.deepEqual(await t.undo(1, 1, { expectedWatchCount: 3 }), { undone: true, watchCount: 2, watchedAt: first });
  assert.deepEqual(await t.undo(1, 1, { expectedWatchCount: 3 }), { undone: false, watchCount: 2, watchedAt: first });
  assert.deepEqual([t.episode(1, 1).watchHistory, t.episode(1, 1).watchedAt], [[first], first]);
  assert.deepEqual(await t.undo(1, 2), { undone: true, watchCount: 1, watchedAt: second });
  assert.deepEqual(await t.undo(1, 2), { undone: false, watchCount: 1, watchedAt: second });
  assert.deepEqual(await t.undo(9, 9), { undone: false, watchCount: 0, watchedAt: undefined });
  assert.equal(t.ctx.tables.watchedEpisodes.length, 6);
  assert.equal(t.row().watchedTotalCount, 7);
});

test("stopping keeps every count, and a second start is a new rewatch", async () => {
  const t = library();
  await t.start();
  wait();
  await t.mark(1, 1);
  const counts = t.ctx.tables.watchedEpisodes.map((row) => row.watchCount);
  assert.deepEqual(await t.call(stopHomeRewatch), { stopped: true });
  assertNoRewatch(t.row());
  assert.deepEqual(await t.call(stopHomeRewatch), { stopped: false });
  assert.deepEqual(t.ctx.tables.watchedEpisodes.map((row) => row.watchCount), counts);
  wait();
  await t.start();
  const progress = await t.progress();
  assert.deepEqual([progress.completedCount, progress.passNumber], [0, null]);
});

test("clearing, setting aside or unwatching one of its episodes ends it", async () => {
  for (const end of [
    (t) => t.call(clearShowWatched),
    (t) => t.call(unmarkSeasonWatched, { season: 2 }),
    (t) => t.call(toggleEpisodeWatched, { season: 1, episode: 1, action: "toggle", watched: false }),
    ...["paused", "dropped", "plan_to_watch"].map((status) => (t) => t.call(setWatchlistStatus, { status })),
  ]) {
    const t = library();
    await t.start();
    await end(t);
    assertNoRewatch(t.row());
    assert.deepEqual(await t.feed(), []);
  }
  const anime = library("anime", { title: { rootAnilistId: 20 } });
  await anime.start();
  await clearRelatedAnimeWatched._handler(anime.ctx, { show: { anilistId: 20 } });
  assertNoRewatch(anime.row());
  const kept = library();
  await kept.start();
  await kept.call(setWatchlistStatus, { status: "completed" });
  assert.equal(kept.row().homeRewatchActive, true);
});

test("removing a title and bringing it back brings its rewatch back", async () => {
  const t = library();
  await t.start();
  wait();
  await t.mark(1, 1);
  const before = structuredClone(t.row().homeRewatch);
  await t.call(removeFromWatchlist);
  assert.deepEqual(await t.feed(), []);
  assert.equal(await t.call(undoRemoveFromWatchlist), true);
  assert.deepEqual(t.row().homeRewatch, before);
  assert.equal((await t.feed())[0].completedCount, 1);
});

test("Home reads nothing for someone who rewatches nothing, and one's rewatch is one's own", async () => {
  const t = library();
  for (const key of Object.keys(t.ctx.reads)) delete t.ctx.reads[key];
  assert.deepEqual(await t.feed(), []);
  // The approval check reads the account first. The tracking rows, titles and history are not touched.
  assert.deepEqual(Object.entries(t.ctx.reads).filter(([table, count]) => !["users", "accountDeletions"].includes(table) && count > 0), []);
  await t.start();
  const as = (identity) => ({ ...t.ctx, auth: { getUserIdentity: async () => identity } });
  assert.deepEqual(await getHomeRewatchingFeed._handler(as({ subject: "other|session" }), {}), []);
  assert.equal(await getActiveRewatchProgress._handler(as({ subject: "other|session" }), t.lookup), null);
});

test("the newest activity comes first, within the limit", async () => {
  const t = library();
  await t.start();
  for (const [index, id] of ["a", "b"].entries()) {
    t.ctx.tables.shows.push({ ...t.ctx.tables.shows[0], _id: id, tmdbId: 50 + index, title: id });
    t.ctx.tables.userShows.push({ ...structuredClone(t.row()), _id: `us-${id}`, showId: id, homeRewatchActivityAt: clock.now + (index ? 5 : -5) });
  }
  assert.deepEqual((await t.feed()).map((item) => item.title), ["b", "Series", "a"]);
  assert.deepEqual((await t.feed({ limit: 1 })).map((item) => item.title), ["b"]);
});

test("starting or stopping a rewatch leaves the feed row and the main Watchlist alone", async () => {
  const t = library();
  await t.rewatch(1, 1);
  const feed = () => getHomeActiveFeed._handler(t.ctx, { includeListings: true });
  const before = structuredClone([t.ctx.tables.feedProjections, await feed()]);
  const { homeRewatch, homeRewatchActive, homeRewatchActivityAt, ...tracking } = structuredClone(t.row());
  await t.start();
  assert.deepEqual([t.ctx.tables.feedProjections, await feed()], before);
  await t.call(stopHomeRewatch);
  assert.deepEqual([t.ctx.tables.feedProjections, await feed()], before);
  const { homeRewatch: _a, homeRewatchActive: _b, homeRewatchActivityAt: _c, ...after } = t.row();
  assert.deepEqual(after, tracking);
});

for (const kind of ["tv", "anime"]) {
  for (const status of ["watching", "completed"]) {
    test(`rewatching an old episode keeps the new one of a ${status} ${kind} in front`, async () => {
      const signal = clock.now - DAY;
      // Out, but not in the catalogue's count yet.
      const t = library(kind, { tracking: { status, newEpisodeSignalAt: signal }, title: { status: status === "completed" ? "ended" : "returning" } });
      await t.rewatch(1, 1);
      assert.equal(t.row().status, status);
      assert.ok(t.row().newEpisodeSignalAt > t.row().lastWatchedAt);
      await t.call(batchRewatchEpisodes, { episodes: [{ season: 1, episode: 2 }] });
      assert.ok(t.row().newEpisodeSignalAt > t.row().lastWatchedAt);

      const old = library(kind, { tracking: { status, newEpisodeSignalAt: 5 } });
      await old.rewatch(1, 1);
      assert.equal(old.row().newEpisodeSignalAt, 5);
    });
  }
}

test("watching the new episode itself still settles its signal, and undo revives no old one", async () => {
  const t = library("anime", { tracking: { status: "watching", newEpisodeSignalAt: clock.now - DAY }, title: { status: "returning", totalEpisodes: 12, releasedEpisodes: 7 } });
  await t.call(toggleEpisodeWatched, { season: 1, episode: 7, action: "toggle", watched: true });
  assert.ok(t.row().newEpisodeSignalAt < t.row().lastWatchedAt);

  // The signal came after the first watches and was answered by a rewatch, which is then taken back.
  const u = library("tv", { tracking: { newEpisodeSignalAt: clock.now - 50 * DAY } });
  Object.assign(u.episode(1, 1), { watchCount: 2, watchHistory: [u.episode(1, 1).watchedAt, clock.now - DAY], watchedAt: clock.now - DAY });
  u.row().lastWatchedAt = clock.now - DAY;
  await u.undo(1, 1);
  assert.equal(u.row().newEpisodeSignalAt, undefined);
});

test("watching something again leaves the status and who it is watched with alone", async () => {
  const batch = (t) => t.call(batchRewatchEpisodes, { episodes: [{ season: 1, episode: 1 }, { season: 1, episode: 2 }] });
  const withOthers = { watchingWithOthers: true, watchingWithNames: ["Sam"] };
  for (const again of [(t) => t.rewatch(1, 1), batch]) {
    for (const [status, lifecycle, extra] of [
      ["completed", "Returning Series", { completedAt: 7, statusChangedAt: 7 }],
      ["watching", "Ended", { statusChangedAt: 7, ...withOthers }],
      ["paused", "Returning Series", { statusChangedAt: 7 }],
    ]) {
      const t = library("tv", { tracking: { status, ...extra }, title: { status: lifecycle } });
      await again(t);
      assert.equal(t.episode(1, 1).watchCount, 2);
      const row = t.row();
      assert.deepEqual(
        [row.status, row.completedAt, row.statusChangedAt, row.watchingWithOthers, row.watchingWithNames],
        [status, extra.completedAt, 7, extra.watchingWithOthers, extra.watchingWithNames]);
    }
  }
  // A first watch among them still counts as progress.
  const t = library("tv", { tracking: { status: "watching" }, title: { status: "Ended" }, rows: (list) => list.slice(0, 5) });
  const result = await t.call(batchRewatchEpisodes, { episodes: [{ season: 2, episode: 2 }, { season: 2, episode: 3 }] });
  assert.deepEqual([result.insertedCount, result.updatedCount, t.row().status], [1, 1, "completed"]);
});

test("Rewatch & show on Home asked for twice counts once", async () => {
  const t = library();
  const first = await t.rewatch(1, 2, { showOnHome: true });
  assert.deepEqual([first.isRewatch, first.watchCount, first.watchedAt], [true, 2, clock.now]);
  const before = structuredClone(t.ctx.tables);
  wait();
  assert.deepEqual(await t.rewatch(1, 2, { showOnHome: true }), { watched: true, watchCount: 2, isRewatch: false, watchedAt: first.watchedAt });
  assert.deepEqual(t.ctx.tables, before);
});

test("a rewatch asked for again after the title was removed does not bring it back", async () => {
  for (const options of [{}, { showOnHome: true }, { onlyPendingInRewatch: true }]) {
    const t = library();
    await t.start();
    await t.call(removeFromWatchlist);
    assert.deepEqual(await t.rewatch(1, 1, options), { watched: false, watchCount: 0, isRewatch: false, watchedAt: undefined });
    assert.deepEqual([t.ctx.tables.userShows.length, t.ctx.tables.watchedEpisodes.length], [0, 0]);
    assert.equal(await t.call(undoRemoveFromWatchlist), true);
    assert.equal(t.ctx.tables.watchedEpisodes.length, 6);
  }
  // Nor is an episode that was unwatched meanwhile watched for the first time.
  for (const options of [{}, { showOnHome: true }]) {
    const t = library("tv", { rows: (list) => list.slice(0, 5) });
    assert.deepEqual(await t.rewatch(2, 3, options), { watched: false, watchCount: 0, isRewatch: false, watchedAt: undefined });
    assert.equal(t.ctx.tables.watchedEpisodes.length, 5);
  }
});

test("what was asked for in an older rewatch does nothing to the one after it", async () => {
  const t = library();
  await t.start();
  const old = t.row().homeRewatch.startedAt;
  await t.call(stopHomeRewatch);
  wait();
  await t.start();
  const current = t.row().homeRewatch.startedAt;
  const saved = () => structuredClone([t.ctx.tables.userShows, t.ctx.tables.watchedEpisodes]);
  const before = saved();
  const pending = { onlyPendingInRewatch: true, expectedStartedAt: old };
  wait();
  assert.equal((await t.rewatch(1, 1, pending)).isRewatch, false);
  const episodes = [{ season: 1, episode: 1 }, { season: 1, episode: 2 }];
  assert.equal((await t.call(batchRewatchEpisodes, { ...pending, episodes })).processedCount, 0);
  assert.equal((await t.call(batchRewatchEpisodes, { expectedStartedAt: old, episodes })).processedCount, 0);
  assert.deepEqual(await t.call(stopHomeRewatch, { expectedStartedAt: old }), { stopped: false });
  assert.deepEqual(saved(), before);
  assert.equal((await t.rewatch(1, 1, { ...pending, expectedStartedAt: current })).isRewatch, true);
  assert.equal((await t.call(batchRewatchEpisodes, { ...pending, expectedStartedAt: current, episodes })).updatedCount, 1);
  assert.deepEqual(await t.call(stopHomeRewatch, { expectedStartedAt: current }), { stopped: true });
});

test("a repeated undo does not take back a later watch with the same count", async () => {
  const t = library();
  const first = await t.rewatch(1, 1);
  const asked = { expectedWatchCount: first.watchCount, expectedWatchedAt: first.watchedAt };
  assert.equal((await t.undo(1, 1, asked)).undone, true);
  wait();
  const second = await t.rewatch(1, 1);
  assert.equal(second.watchCount, first.watchCount);
  assert.deepEqual(await t.undo(1, 1, asked), { undone: false, watchCount: 2, watchedAt: second.watchedAt });
  assert.equal(t.episode(1, 1).watchCount, 2);
});

test("an episode stored twice is marked, counted and undone on the same row", async () => {
  for (const newestFirst of [true, false]) {
    const t = library("tv", { rows: (list) => {
      const older = { ...list[0], watchedAt: 5, watchHistory: [5] };
      return newestFirst ? [list[0], older, ...list.slice(1)] : [older, ...list];
    } });
    const pair = () => t.ctx.tables.watchedEpisodes.filter((row) => row.season === 1 && row.episode === 1);
    const newest = pair().find((row) => row.watchedAt !== 5)._id;
    const counts = () => pair().map((row) => [row._id === newest, row.watchCount]).sort();
    const original = structuredClone(pair());
    const expected = [[false, 1], [true, 2]];

    await t.rewatch(1, 1);
    assert.deepEqual(counts(), expected);
    assert.deepEqual((await getEpisodeWatchCounts._handler(t.ctx, t.lookup)).map((row) => row.count), [2]);
    assert.equal((await t.undo(1, 1, { expectedWatchCount: 2 })).undone, true);
    assert.deepEqual(pair(), original);

    await t.call(batchRewatchEpisodes, { episodes: [{ season: 1, episode: 1 }] });
    assert.deepEqual(counts(), expected);
    await t.undo(1, 1);

    wait();
    await t.start();
    wait();
    assert.equal((await t.mark(1, 1)).isRewatch, true);
    assert.equal((await t.mark(1, 1)).isRewatch, false);
    assert.equal((await t.call(batchRewatchEpisodes, { onlyPendingInRewatch: true, episodes: [{ season: 1, episode: 1 }] })).updatedCount, 0);
    assert.equal((await t.progress()).completedCount, 1);
  }
});

test("pausing a title by itself ends its rewatch, and Home never shows one of a paused title", async () => {
  // Something new came out during the rewatch, and then nobody watched for a long time.
  const auto = library("tv", { title: { releasedEpisodes: 7, totalEpisodes: 8 } });
  const repaired = library();
  const related = library("anime", { title: { rootAnilistId: 30 }, tracking: { status: "watching", relationRootAnilistId: 30 } });
  for (const t of [auto, repaired, related]) {
    const real = { ...t.ctx.tables.shows[0] };
    Object.assign(t.ctx.tables.shows[0], { releasedEpisodes: 6, totalEpisodes: 6 });
    await t.start();
    Object.assign(t.ctx.tables.shows[0], real);
    assert.equal(t.row().homeRewatchActive, true);
  }
  Object.assign(auto.row(), { lastWatchedAt: 1, statusChangedAt: 1 });
  assert.equal((await autoPauseInactiveShows._handler(auto.ctx, {})).pausedCount, 1);
  await markUserShowAutoPausedForRepair._handler(repaired.ctx, { userShowId: "us", autoPausedAt: clock.now });
  related.ctx.tables.shows.push({ ...related.ctx.tables.shows[0], _id: "s2", anilistId: 30, title: "First" });
  related.ctx.tables.userShows.push({ _id: "us2", _creationTime: 2, userId: "u", showId: "s2", mediaType: "anime", status: "completed",
    addedAt: 1, relationRootAnilistId: 30, watchedEpisodesCount: 6 });
  // Nothing is left of it, so it is not the one to keep.
  assert.equal((await pauseOtherRelatedAnimeEntries._handler(related.ctx, { show: { anilistId: 30 } })).pausedCount, 1);
  for (const t of [auto, repaired, related]) {
    assert.equal(t.row().status, "paused");
    assertNoRewatch(t.row());
  }

  const t = library();
  await t.start();
  t.row().status = "paused";
  assert.deepEqual(await t.feed(), []);
});

test("undoing a rewatch puts Home back in the order it had", async () => {
  const signal = clock.now - 2 * DAY;
  const setup = (kind = "anime") => {
    const t = library(kind, { tracking: { status: "watching", newEpisodeSignalAt: signal }, title: { status: "returning" } });
    const original = t.row().lastWatchedAt;
    return { t, original, home: () => {
      const row = t.row(), [feed] = t.ctx.tables.feedProjections;
      assert.equal(feed.newEpisodeSignalAt, row.newEpisodeSignalAt);
      assert.equal(feed.homeSortAt, Math.max(row.lastWatchedAt, row.newEpisodeSignalAt));
      return [row.lastWatchedAt, row.newEpisodeSignalAt, row.rewatchSignalRestoreAt];
    } };
  };
  for (const kind of ["tv", "anime"]) {
    for (const order of [[1, 2], [2, 1]]) {
      const { t, original, home } = setup(kind);
      await t.rewatch(1, 1);
      const first = clock.now;
      assert.deepEqual(home(), [first, first + 1, signal]);
      wait();
      await t.call(batchRewatchEpisodes, { episodes: [{ season: 1, episode: 2 }] });
      assert.deepEqual(home(), [clock.now, clock.now + 1, signal]);
      await t.undo(1, order[0]);
      const left = order[0] === 2 ? first : clock.now;
      assert.deepEqual(home(), [left, left + 1, signal]);
      await t.undo(1, order[1]);
      assert.deepEqual(home(), [original, signal, undefined]);
    }
  }

  // Once the new episode is watched, the old signal has nothing to come back for.
  const { t } = setup();
  await t.rewatch(1, 1);
  wait();
  Object.assign(t.ctx.tables.shows[0], { totalEpisodes: 12, releasedEpisodes: 7 });
  Object.assign(t.show, { totalEpisodes: 12, releasedEpisodes: 7 });
  await t.call(toggleEpisodeWatched, { season: 1, episode: 7, action: "toggle", watched: true });
  assert.equal(t.row().rewatchSignalRestoreAt, undefined);

  // A newer release took the place of the signal that was moved along. It stays.
  const newer = setup();
  await newer.t.rewatch(1, 1);
  newer.t.row().newEpisodeSignalAt = clock.now + 500;
  wait();
  await newer.t.undo(1, 1);
  assert.equal(newer.t.row().newEpisodeSignalAt, clock.now - 500);
  assert.equal(newer.t.row().rewatchSignalRestoreAt, undefined);
});

test("an episode postponed after it was watched can be rewatched alone and together", async () => {
  const postponed = { totalSeasons: 2, tvmazeId: 77, postponedEpisodes: [{ season: 2, episode: 3, date: clock.now + 30 * DAY }] };
  const one = library("tv", { title: postponed });
  assert.equal((await one.rewatch(2, 3)).isRewatch, true);
  const together = library("tv", { title: postponed });
  assert.equal((await together.call(batchRewatchEpisodes, { episodes: [{ season: 2, episode: 3 }] })).updatedCount, 1);
  // A first watch is still refused.
  const first = library("tv", { title: postponed, rows: (list) => list.slice(0, 5) });
  await assert.rejects(first.call(batchRewatchEpisodes, { episodes: [{ season: 2, episode: 2 }, { season: 2, episode: 3 }] }), /not aired/);
  assert.equal(first.episode(2, 2).watchCount, 1);
});

test("replaying Rewatch & show on Home after the run finishes does not bump the count or start another run", async () => {
  // Both without and with explicit expectedWatchCount/expectedWatchedAt guards.
  for (const guarded of [false, true]) {
    const t = library();
    const initialArgs = guarded ? { showOnHome: true, expectedWatchCount: 1 } : { showOnHome: true };
    const first = await t.rewatch(2, 2, initialArgs);
    assert.deepEqual([first.isRewatch, first.watchCount], [true, 2]);
    wait();
    assert.equal((await t.mark(2, 3)).isRewatch, true);
    assert.equal(t.row().homeRewatchActive, undefined);
    assert.equal(t.row().homeRewatch.finishedAt, clock.now);
    const afterFinish = structuredClone(t.ctx.tables);
    wait();
    const replay = await t.rewatch(2, 2, initialArgs);
    assert.deepEqual(replay, { watched: true, watchCount: 2, isRewatch: false, watchedAt: first.watchedAt });
    assert.deepEqual(t.ctx.tables, afterFinish);
    if (guarded) {
      // Intentionally starting a third pass with the updated count and timestamp still works.
      wait();
      const third = await t.rewatch(2, 2, { showOnHome: true, expectedWatchCount: 2, expectedWatchedAt: first.watchedAt });
      assert.deepEqual([third.isRewatch, third.watchCount], [true, 3]);
      assert.equal(t.row().homeRewatchActive, true);
      assert.equal(t.row().homeRewatch.passNumber, 3);
    }
  }
});

test("duplicate episode rows agree in watch history and are all cleared on unwatch", async () => {
  for (const newestFirst of [true, false]) {
    const t = library("tv", { rows: (list) => {
      const older = { ...list[0], watchedAt: 5, watchHistory: [5] };
      return newestFirst ? [list[0], older, ...list.slice(1)] : [older, ...list];
    } });
    await t.start();
    wait();
    const marked = await t.mark(1, 1);
    assert.equal(marked.isRewatch, true);
    const counts = await getEpisodeWatchCounts._handler(t.ctx, t.lookup);
    assert.deepEqual(counts, [{ season: 1, episode: 1, count: 2, lastWatchedAt: clock.now }]);
    const history = await getEpisodeWatchHistory._handler(t.ctx, { show: t.show, season: 1, episode: 1 });
    assert.equal(history.watchCount, 2);
    assert.equal(history.lastWatchedAt, clock.now);
    const unwatched = await t.call(toggleEpisodeWatched, { season: 1, episode: 1, action: "toggle", watched: false });
    assert.equal(unwatched.watched, false);
    assert.equal(t.ctx.tables.watchedEpisodes.filter((row) => row.season === 1 && row.episode === 1).length, 0);
    assert.equal(await getEpisodeWatchHistory._handler(t.ctx, { show: t.show, season: 1, episode: 1 }), null);
    assertNoRewatch(t.row());
  }
});

test("rewatching preserves an episode's existing or missing runtime so Undo restores total watched minutes", async () => {
  const t = library("tv", { rows: (list) => list.map((row, i) => (i === 0 ? { ...row, runtime: 50 } : row)) });
  // Trigger initial aggregate calculation: 50 + 5 * 24 = 170 min.
  await t.rewatch(1, 1, { runtime: 28 });
  assert.equal(t.episode(1, 1).runtime, 50);
  assert.equal(t.row().watchedRuntimeMinutes, 220);
  await t.undo(1, 1);
  assert.equal(t.episode(1, 1).runtime, 50);
  assert.equal(t.row().watchedRuntimeMinutes, 170);

  // Batch rewatch also preserves existing runtime.
  await t.call(batchRewatchEpisodes, { episodes: [{ season: 1, episode: 1, runtime: 28 }] });
  assert.equal(t.episode(1, 1).runtime, 50);
  assert.equal(t.row().watchedRuntimeMinutes, 220);
  await t.undo(1, 1);
  assert.equal(t.row().watchedRuntimeMinutes, 170);

  // Missing runtime stays undefined on both single and batch rewatch so Undo restores 120 min.
  const missing = library("tv", { rows: (list) => list.map((row, i) => (i === 0 ? { ...row, runtime: undefined } : row)) });
  await missing.rewatch(1, 1, { runtime: 28 });
  assert.equal(missing.episode(1, 1).runtime, undefined);
  assert.equal(missing.row().watchedRuntimeMinutes, 120);
  await missing.undo(1, 1);
  assert.equal(missing.episode(1, 1).runtime, undefined);
  assert.equal(missing.row().watchedRuntimeMinutes, 120);

  await missing.call(batchRewatchEpisodes, { episodes: [{ season: 1, episode: 1, runtime: 28 }] });
  assert.equal(missing.episode(1, 1).runtime, undefined);
  assert.equal(missing.row().watchedRuntimeMinutes, 120);
  await missing.undo(1, 1);
  assert.equal(missing.row().watchedRuntimeMinutes, 120);
});

test("bulk rewatch after removal does not recreate the title, and stale run guards do not bump to 3x", async () => {
  const removed = library();
  await removed.call(removeFromWatchlist);
  const res = await removed.call(batchRewatchEpisodes, { episodes: [{ season: 1, episode: 1 }, { season: 1, episode: 2 }] });
  assert.deepEqual([res.processedCount, removed.ctx.tables.userShows.length, removed.ctx.tables.watchedEpisodes.length], [0, 0, 0]);
  assert.equal(await removed.call(undoRemoveFromWatchlist), true);
  assert.equal(removed.ctx.tables.watchedEpisodes.length, 6);

  // Finish a run on device B while device A still holds a guarded season-rewatch dialog from run 1.
  const finished = library();
  await finished.start();
  const startedAt = finished.row().homeRewatch.startedAt;
  wait();
  for (const row of finished.ctx.tables.watchedEpisodes) {
    await finished.mark(row.season, row.episode);
  }
  assert.equal(finished.row().homeRewatchActive, undefined);
  const stale = await finished.call(batchRewatchEpisodes, {
    onlyPendingInRewatch: true,
    expectedStartedAt: startedAt,
    episodes: [1, 2, 3].map((episode) => ({ season: 1, episode })),
  });
  assert.equal(stale.processedCount, 0);
  assert.deepEqual([1, 2, 3].map((episode) => finished.episode(1, episode).watchCount), [2, 2, 2]);
});

test("getEpisodeWatchCounts does not truncate rewatches past episode 5,000", async () => {
  const total = 5005;
  const rows = Array.from({ length: total }, (_, i) => ({
    season: 1,
    episode: i + 1,
    watchedAt: clock.now - 10_000 + i,
    runtime: 24,
    watchCount: 1,
    watchHistory: [clock.now - 10_000 + i],
  }));
  const t = library("anime", {
    title: { totalEpisodes: total, releasedEpisodes: total },
    rows: () => rows,
  });
  const marked = await t.rewatch(1, total);
  assert.deepEqual([marked.isRewatch, marked.watchCount], [true, 2]);
  const counts = await getEpisodeWatchCounts._handler(t.ctx, t.lookup);
  assert.deepEqual(counts, [{ season: 1, episode: total, count: 2, lastWatchedAt: marked.watchedAt }]);
});

test("a stale unwatch cannot delete a newer rewatch on another device", async () => {
  const t = library();
  const rewatched = await t.rewatch(2, 3);
  assert.equal(rewatched.watchCount, 2);
  // Device A still thought S2E3 was at 1x and swiped to unwatch it.
  const staleCount = await t.call(toggleEpisodeWatched, {
    season: 2,
    episode: 3,
    action: "toggle",
    watched: false,
    expectedWatchCount: 1,
  });
  assert.deepEqual([staleCount.watched, staleCount.watchCount], [true, 2]);
  assert.equal(t.episode(2, 3).watchCount, 2);

  // Same count after an undo + replacement rewatch with a newer timestamp.
  await t.undo(2, 3);
  wait();
  const newer = await t.rewatch(2, 3);
  assert.equal(newer.watchCount, 2);
  const staleAt = await t.call(toggleEpisodeWatched, {
    season: 2,
    episode: 3,
    action: "toggle",
    watched: false,
    expectedWatchCount: 2,
    expectedWatchedAt: rewatched.watchedAt,
  });
  assert.deepEqual([staleAt.watched, staleAt.watchCount], [true, 2]);
  assert.equal(t.episode(2, 3).watchCount, 2);

  // Matching count and timestamp still unwatches cleanly.
  const fresh = await t.call(toggleEpisodeWatched, {
    season: 2,
    episode: 3,
    action: "toggle",
    watched: false,
    expectedWatchCount: 2,
    expectedWatchedAt: newer.watchedAt,
  });
  assert.equal(fresh.watched, false);
  assert.equal(t.episode(2, 3), undefined);
});

test("getUserShowTracking exposes homeRewatchStartedAt so Stop is guarded before progress loads", async () => {
  const t = library();
  assert.equal((await t.tracking()).homeRewatchStartedAt, null);
  await t.start();
  const startedAt = t.row().homeRewatch.startedAt;
  assert.equal((await t.tracking()).homeRewatchStartedAt, startedAt);
  await t.call(stopHomeRewatch, { expectedStartedAt: startedAt });
  assert.equal((await t.tracking()).homeRewatchStartedAt, null);
});
