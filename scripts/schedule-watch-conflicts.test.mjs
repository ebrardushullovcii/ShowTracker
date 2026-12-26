import assert from "node:assert/strict";
import test from "node:test";
import { getFunctionName } from "convex/server";
import { database } from "./convex-test-db.mjs";
import { shouldShowActiveWatchlistItem } from "../lib/tracking/home-watchlist-visibility.ts";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
process.env.SHOWTRACKER_FUTURE_WATCH_USER_ID = "u";
const checks = await import("../convex/scheduleWatchConflicts.ts");
const shows = await import("../convex/shows.ts");
const schedule = await import("../convex/schedule.ts");
const now = Date.parse("2026-12-26T01:00:00Z");
const date = "2027-01-13";
const at = Date.parse(date + "T14:00:00Z");
const last = Date.parse("2026-10-21T13:00:00Z");
const watchedAt = Date.parse("2026-12-17T01:00:00Z");
const timeZone = "Europe/Belgrade";

function fixture(t, weekly = false) {
  const season = weekly ? 1 : 2, episode = weekly ? 3 : 1;
  const airDate = weekly ? date : new Date(at).toISOString();
  const show = { _id: "s", mediaType: "tv", title: "Series", tmdbId: 41, tvmazeId: 42, status: "returning",
    releasedEpisodes: 3, totalEpisodes: 3, totalSeasons: season, lastUpdated: now - 1 };
  const userShow = { _id: "us", showId: "s", userId: "u", mediaType: "tv", status: "watching",
    watchedEpisodesCount: 3, lastWatchedAt: watchedAt, addedAt: last - 1, newEpisodeSignalAt: watchedAt - 1000,
    watchedEpisodeRanges: weekly ? "[[1,1,3]]" : "[[1,1,2],[2,1,1]]" };
  const projection = { ...userShow, _id: "p", userShowId: "us", title: show.title, tmdbId: 41, tvmazeId: 42,
    updatedAt: now - 1, homeSortAt: watchedAt, remainingEpisodes: 0, totalEpisodes: 3 };
  const event = { _id: "e", userId: "u", showId: "s", userShowId: "us", feedProjectionId: "p",
    mediaType: "tv", sourceMediaType: "tv", routeId: "tmdb:tv:41", showTitle: show.title, sourceMatchesTracked: true,
    matchConfidence: "direct_id", tmdbId: 41, tvmazeId: 42, seasonNumber: season, episodeNumber: episode,
    date, airDate, airtimeMs: Date.parse(airDate) };
  const db = database({
    users: [{ _id: "u" }], userStats: [{ _id: "stats", userId: "u" }],
    userScheduleProjectionWindows: [{ userId: "u", scheduleStartDate: "2026-11-01", scheduleEndDate: "2027-04-30", projectionUpdatedAt: now, updatedAt: now }],
    shows: [show], userShows: [userShow], feedProjections: [projection], userScheduleEvents: [event],
    watchedEpisodes: [
      ...[1, 2].map(n => ({ _id: "w" + n, userId: "u", showId: "s", season: 1, episode: n, watchedAt: last, runtime: 30 })),
      { _id: "w3", userId: "u", showId: "s", season, episode, watchedAt, watchCount: 1,
        watchHistory: [watchedAt], runtime: 30, providerEpisodeId: "tmdb-episode:43" },
    ],
  });
  db.db.normalizeId = (_, id) => id;
  const ctx = { ...db, auth: { getUserIdentity: async () => ({ subject: "u|session" }) },
    runQuery: (ref, args) => checks[getFunctionName(ref).split(":")[1]]._handler(ctx, args),
    runMutation: (ref, args) => shows[getFunctionName(ref).split(":")[1]]._handler(ctx, args) };
  const primary = { id: 43, season_number: season, episode_number: episode, air_date: date };
  const tmdb = { id: 41, external_ids: { imdb_id: "tt314" }, seasons: [{ season_number: 1, episode_count: weekly ? 3 : 2 }],
    last_episode_to_air: { season_number: 1, episode_number: 2, air_date: "2026-10-21" }, next_episode_to_air: primary,
    ["season/" + season]: { season_number: season, episodes: [primary] } };
  const maze = { id: 42, externals: { imdb: "tt314" }, _embedded: { episodes: [
    { season: 1, number: 2, airdate: "2026-10-21" },
    { season, number: episode, airdate: date, airstamp: new Date(at).toISOString() },
  ] } };
  const clock = t.mock.method(Date, "now", () => now);
  const fetch = t.mock.method(globalThis, "fetch", async address => {
    const path = new URL(address).pathname;
    if (path.endsWith("/tv/41")) return Response.json(tmdb);
    assert.ok(path.endsWith("/shows/42"));
    return Response.json(maze);
  });
  const run = (dryRun = false) => checks.reconcile._handler(ctx, { dryRun });
  const restore = (userId = "u") => shows.restoreDeferredWatch._handler(ctx, {
    userId, archiveId: ctx.tables.deferredEpisodeWatches[0]._id,
  });
  return { ctx, tables: ctx.tables, run, restore, tmdb, maze, clock, fetch };
}

for (const weekly of [true, false]) {
  test((weekly ? "postponed weekly episode" : "returning season") + " waits for release, survives auto-pause and can be recovered", async t => {
    const { ctx, tables, run, restore, clock } = fixture(t, weekly);
    const before = structuredClone(tables);
    assert.equal((await run(true))[0].status, "verified");
    assert.deepEqual(tables, before);
    assert.equal((await run())[0].status, "deferred");
    assert.deepEqual(tables.watchedEpisodes, before.watchedEpisodes.slice(0, 2));
    const row = tables.userShows[0];
    assert.deepEqual([row.watchedEpisodesCount, row.watchedTotalCount, row.watchedHistoryEpisodesCount, row.watchedRuntimeMinutes,
      row.lastWatchedAt, row.watchedEpisodeRanges], [2, 2, 2, 60, last, "[[1,1,2]]"]);
    assert.equal(tables.userStats[0].staleAt, now);
    assert.equal(tables.feedProjections[0].remainingEpisodes, 0);
    assert.equal(tables.feedProjections[0].newEpisodeSignalAt, undefined);
    assert.equal(tables.feedProjections[0].homeSortAt, last);
    assert.equal(tables.shows[0].totalEpisodes, 3);
    assert.equal(tables.shows[0].releasedEpisodes, 2);
    assert.equal((await shows.autoPauseInactiveShows._handler(ctx, {})).pausedCount, 0);
    assert.deepEqual(await run(), []);
    assert.equal(tables.deferredEpisodeWatches.length, 1);
    const boundary = weekly ? Date.parse(date + "T00:00:00+01:00") : at;
    const home = async (when, today) => {
      clock.mock.mockImplementation(() => when);
      const feed = await shows.getHomeActiveFeed._handler(ctx, {});
      const extra = await schedule.getTodayScheduledWatchlistFeed._handler(ctx, { date: today, timeZone });
      const counts = await schedule.getFutureUpcomingCountsForWatchlist._handler(ctx, {
        startDate: "2027-01-06", endDate: "2027-01-25", timeZone,
      });
      const rows = new Map([...extra, ...feed].map(item => [item.id, item]));
      return [...rows.values()].filter(item => shouldShowActiveWatchlistItem(item,
        counts.find(c => c.routeId === item.id), "after_airtime")).length;
    };
    assert.equal(await home(boundary - 1, weekly ? "2027-01-12" : date), 0);
    assert.equal(await home(boundary, date), 1);
    clock.mock.mockImplementation(() => now);
    assert.equal(await restore("other"), false);
    assert.equal(await restore(), true);
    assert.equal(await restore(), false);
    assert.equal(tables.userShows[0].watchedEpisodesCount, 3);
    const { _id, _creationTime, ...restored } = tables.watchedEpisodes[2];
    const { _id: oldId, ...original } = before.watchedEpisodes[2];
    assert.deepEqual(restored, original);
    assert.deepEqual(await run(), []);
  });
}

test("explicit early confirmation survives its listed date but a later postponement is still checked", async t => {
  const { tables, run } = fixture(t);
  const watch = tables.watchedEpisodes[2];
  watch.confirmedEarlyAt = at;
  assert.deepEqual(await run(), []);
  assert.equal(tables.watchedEpisodes.length, 3);
  watch.confirmedEarlyAt = at - 7 * 86400000;
  assert.equal((await run(true))[0].status, "verified");
  assert.equal(tables.watchedEpisodes.length, 3);
});

test("both current catalogues must identify the series and episode unambiguously and agree on the future date", async t => {
  const { ctx, tmdb, maze, run, fetch } = fixture(t);
  const [key] = await checks.candidates._handler(ctx, {});
  for (const change of [
    x => { x.tmdb.last_episode_to_air = x.tmdb.next_episode_to_air; },
    x => { x.tmdb.next_episode_to_air = { ...x.tmdb.next_episode_to_air, air_date: "2027-01-09" }; },
    x => { x.maze.id++; }, x => { x.tmdb.id++; }, x => { x.maze.externals.imdb = "tt456"; },
    x => { delete x.tmdb.external_ids; }, x => { x.maze._embedded.episodes[1].airdate = "2026-12-12"; },
    x => { x.maze._embedded.episodes[1].number++; }, x => { x.tmdb["season/2"].episodes[0].id++; },
    x => { x.tmdb["season/2"].episodes[0].air_date = "2027-02-01"; },
    x => { x.maze._embedded.episodes.push(x.maze._embedded.episodes[1]); },
    x => { x.maze._embedded.episodes[1].airstamp = "2026-12-15T01:00:00Z"; },
  ]) {
    const x = structuredClone({ tmdb, maze });
    change(x);
    assert.equal(checks.confirmFutureWatch(key, x.tmdb, x.maze, now), null);
  }
  assert.equal(checks.confirmFutureWatch({ ...key, imdbId: "tt567" }, tmdb, maze, now), null);
  assert.equal(checks.confirmFutureWatch(key, tmdb, maze, at - 1000), null);
  const before = structuredClone(ctx.tables);
  fetch.mock.mockImplementation(async () => { throw new Error("provider down"); });
  assert.equal((await run())[0].status, "provider-unavailable");
  assert.deepEqual(ctx.tables, before);
});

test("no enrollment, pending deletion, ambiguous watch or an indirect schedule match means no change", async t => {
  const { tables, run, fetch } = fixture(t);
  const configured = process.env.SHOWTRACKER_FUTURE_WATCH_USER_ID;
  try {
    delete process.env.SHOWTRACKER_FUTURE_WATCH_USER_ID;
    assert.deepEqual(await run(), []);
    process.env.SHOWTRACKER_FUTURE_WATCH_USER_ID = "other";
    assert.deepEqual(await run(), []);
  } finally {
    process.env.SHOWTRACKER_FUTURE_WATCH_USER_ID = configured;
  }
  const original = structuredClone(tables);
  for (const change of [
    x => { x.userShows[0].userId = "other"; }, x => { x.userScheduleEvents[0].userId = "other"; },
    x => { x.feedProjections[0].userId = "other"; }, x => { x.users[0].isAnonymous = true; },
    x => { x.accountDeletions = [{ userId: "u" }]; },
    x => { x.userScheduleEvents[0].matchConfidence = "verified_title"; },
    x => { x.userScheduleEvents[0].tmdbId++; }, x => { x.shows[0].tvmazeId++; },
    x => { x.watchedEpisodes[2].importMatchMethod = "ordinal"; },
    x => { x.watchedEpisodes[2].watchHistory.push(at); },
    x => { x.watchedEpisodes.push({ ...x.watchedEpisodes[2], _id: "w4" }); },
    x => { x.shows[0].confirmedRelease = { seasonNumber: 2, episodeNumber: 1, airTimestamp: last }; },
  ]) {
    change(tables);
    const before = structuredClone(tables);
    assert.deepEqual(await run(), []);
    assert.deepEqual(tables, before);
    delete tables.accountDeletions;
    Object.assign(tables, structuredClone(original));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("a late provider reply cannot undo newer viewing, catalogue refresh or a changed schedule", async t => {
  const { tables, ctx } = fixture(t);
  const [key] = await checks.candidates._handler(ctx, {});
  const original = structuredClone(tables);
  for (const change of [
    x => { x.watchedEpisodes[2].watchedAt++; }, x => { x.watchedEpisodes[2].watchCount++; },
    x => { x.watchedEpisodes[2]._id = "replacement"; }, x => { x.watchedEpisodes.pop(); },
    x => { x.userScheduleEvents[0].date = "2027-01-14"; }, x => { x.shows[0].lastUpdated++; },
    x => { x.shows[0].timedReleaseAt = at; }, x => { x.userShows[0]._id = "new"; },
  ]) {
    change(tables);
    const before = structuredClone(tables);
    assert.equal(await shows.deferFutureWatch._handler(ctx, { ...key, releasedBefore: 2 }), "stale");
    assert.deepEqual(tables, before);
    Object.assign(tables, structuredClone(original));
  }
});

test("a shared show stays unchanged and its future episode cannot trigger auto-pause for the enrolled viewer", async t => {
  const { ctx, tables, run, restore } = fixture(t);
  const second = { ...tables.userShows[0], _id: "us2", userId: "other", status: "paused" };
  tables.userShows.push(second);
  const extra = { ...tables.watchedEpisodes[2], _id: "w4", userId: "other" };
  tables.watchedEpisodes.push(extra);
  const before = structuredClone(tables);
  assert.equal((await run())[0].status, "deferred");
  assert.deepEqual(tables.shows, before.shows);
  assert.deepEqual(tables.userShows[1], before.userShows[1]);
  assert.deepEqual(tables.watchedEpisodes[2], before.watchedEpisodes[3]);
  assert.equal((await shows.autoPauseInactiveShows._handler(ctx, {})).pausedCount, 0);
  tables.watchedEpisodes.push({ ...before.watchedEpisodes[2], _id: "newer", watchedAt: at });
  assert.equal(await restore(), false);
  assert.equal(tables.watchedEpisodes.at(-1).watchedAt, at);
});

test("a timer, newer release signal and manual pause survive a correction", async t => {
  const { tables, run } = fixture(t);
  tables.shows[0].timedReleaseAt = at;
  tables.userShows[0].newEpisodeSignalAt = now;
  tables.userShows[0].status = "paused";
  const before = structuredClone(tables);
  assert.equal((await run())[0].status, "deferred");
  assert.deepEqual(tables.shows, before.shows);
  assert.equal(tables.userShows[0].newEpisodeSignalAt, now);
  assert.equal(tables.userShows[0].status, "paused");
});
