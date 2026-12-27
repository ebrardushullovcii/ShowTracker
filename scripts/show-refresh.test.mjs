import assert from "node:assert/strict";
import test from "node:test";
import { getFunctionName } from "convex/server";
import { database } from "./convex-test-db.mjs";
import { historicalCases, historicalSeries } from "./historical-catalogue-fixture.mjs";
import { shouldShowActiveWatchlistItem, shouldShowWatchingWithOthersItem } from "../lib/tracking/home-watchlist-visibility.ts";

// TMDB reads its configuration when imported. All provider calls stay in this test process.
process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = "fixture";
const shows = await import("../convex/shows.ts");
const scheduleQueries = await import("../convex/schedule.ts");
const { applyReleaseDeltas, exportTrackedLibrary } = await import("../convex/scheduleConfidence.ts");

function fixture(t, { initial = 50, provider = 50, total = provider, releaseDate = "2025-01-01" } = {}) {
  const db = database({
    users: [{ _id: "u" }],
    shows: [{ _id: "s", title: "Mystery", mediaType: "tv", tmdbId: 42, status: "returning",
      totalEpisodes: initial, releasedEpisodes: initial, lastUpdated: 1 }],
    userShows: [{ _id: "us", userId: "u", showId: "s", status: "completed",
      watchedEpisodesCount: 50, addedAt: 1, lastWatchedAt: 2 }],
    watchedEpisodes: Array.from({ length: 50 }, (_, i) => ({
      _id: "watch-" + (i + 1), userId: "u", showId: "s", season: 1, episode: i + 1, watchedAt: 2,
    })),
    feedProjections: [],
  });
  const run = (ref, args) => {
    const [module, name] = getFunctionName(ref).split(":");
    assert.equal(module, "shows");
    return shows[name]._handler(ctx, JSON.parse(JSON.stringify(args)));
  };
  const ctx = { ...db, auth: { getUserIdentity: async () => ({ subject: "u|session" }) },
    runQuery: run, runAction: run, runMutation: run };
  const refresh = () => shows.refreshTrackedShowMetadata._handler(ctx, { mediaType: "tv", tmdbId: 42 });
  const nightly = (count, reconciledAt = Date.now(), overrides = {}) => applyReleaseDeltas._handler(ctx, {
    importToken: "fixture", runId: "race", generatedAt: Date.now(), deltas: [{
      canonicalKey: "tmdb:tv:42", showId: "s", title: "Mystery", mediaType: "tv", providerIds: { tmdbId: 42 },
      matchConfidence: "direct_id", releaseState: "available_now", releasedEpisodes: count, totalEpisodes: count,
      latestReleased: { seasonNumber: 1, episodeNumber: count, airDate: "2026-01-01" }, reconciledAt, ...overrides,
    }],
  });
  const fetch = t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/tv/42/season/1")) {
      return Response.json({ episodes: Array.from({ length: total }, (_, i) => ({
        episode_number: i + 1, air_date: i < provider ? releaseDate : "2099-01-01",
      })) });
    }
    assert.ok(path.endsWith("/tv/42"));
    return Response.json({ id: 42, name: "Mystery", status: "Returning Series", episode_run_time: [30],
      number_of_episodes: total, seasons: [{ season_number: 1, episode_count: total }] });
  });
  return { ctx, fetch, refresh, nightly };
}

for (const sample of historicalCases) {
  test(sample.title + " stays off Home until Undo and keeps the gap through Details and repair", async t => {
    const { normalizeTmdbSeason } = await import("../lib/api/normalize.ts");
    const { canIncludeInBulk, detailAvailability } = await import("../lib/tracking/detail-release.ts");
    const { findWidgetNextEpisodes } = await import("../lib/tracking/widget-episode.ts");
    const { episodes, seasons, fetch: response } = historicalSeries(sample);
    const total = episodes.length;
    const { ctx, fetch, nightly } = fixture(t, { initial: total });
    const now = Date.parse("2026-12-26T17:00Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    fetch.mock.mockImplementation(response);
    const { tmdbId, imdbId, title } = sample;
    const input = { tmdbId, imdbId, title, mediaType: "tv", lastUpdated: 1 };
    const stored = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
    Object.assign(stored, input, { totalSeasons: seasons.length, status: sample.ended ? "ended" : "returning" });
    Object.assign(viewer, { watchedEpisodesCount: total, status: sample.ended ? "completed" : "watching",
      watchedEpisodeRanges: JSON.stringify(seasons.filter(s => s.episodes.length)
        .map(s => [s.season_number, 1, s.episodes.length])) });
    ctx.tables.watchedEpisodes = episodes.map((e, i) => ({ _id: "w" + i, userId: "u", showId: "s",
      season: e.season_number, episode: e.episode_number, watchedAt: now - 60000 }));
    const screen = seasons.flatMap(s => normalizeTmdbSeason(s, tmdbId).episodes);
    const old = screen.filter(e => !e.airDate);
    assert.equal(old.length, sample.missing.reduce((count, row) => count + row[3].length, 0));
    assert.ok(old.every(e => canIncludeInBulk(e) && detailAvailability(e).isReleased));
    const context = { day: "2026-12-26", timeZone: "Europe/Belgrade", airtimeMode: "after_airtime", now };
    assert.deepEqual(findWidgetNextEpisodes(old, new Set(), context, 1), [old[0]]);
    const open = async () => {
      stored.lastUpdated = 1;
      const result = await shows.refreshTrackedShowMetadata._handler(ctx, { tmdbId, mediaType: "tv" });
      assert.equal(result.releasedEpisodes, total);
    };
    const active = async () => (await shows.getHomeActiveFeed._handler(ctx, { limit: 24 }))
      .filter(x => shouldShowActiveWatchlistItem(x, undefined, "after_airtime")).map(x => x.remainingEpisodes);
    await open();
    assert.deepEqual(await active(), []);
    for (const e of [screen[0], old.at(-1)]) {
      const toggle = watched => shows.toggleEpisodeWatched._handler(ctx,
        { show: input, season: e.seasonNumber, episode: e.episodeNumber, action: "toggle", watched });
      await toggle(false);
      const marks = structuredClone(ctx.tables.watchedEpisodes);
      assert.deepEqual(await active(), [1]);
      await open();
      assert.deepEqual(await active(), [1]);
      await nightly(total, now, { providerIds: { tmdbId }, canonicalKey: "tmdb:tv:" + tmdbId,
        title, latestReleased: { seasonNumber: 1, episodeNumber: 1, airDate: "2001-01-01" } });
      assert.deepEqual(ctx.tables.watchedEpisodes, marks);
      assert.deepEqual(await active(), [1]);
      await toggle(true);
      assert.deepEqual(await active(), []);
    }
  });
}

test("a historical count repair is not a premiere, but a later season can resume a completed show", async t => {
  const { ctx, fetch, nightly } = fixture(t, { initial: 6 });
  const { tmdbId, imdbId, title } = historicalCases[0];
  const series = historicalSeries(historicalCases[0]);
  const now = Date.parse("2026-12-26T17:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const stored = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
  Object.assign(stored, { title, tmdbId, imdbId, totalEpisodes: 13, totalSeasons: 1 });
  Object.assign(viewer, { watchedEpisodesCount: 6, watchedEpisodeRanges: "[[1,1,6]]", completedAt: now - 86400000 });
  ctx.tables.watchedEpisodes.splice(6);
  const history = structuredClone(ctx.tables.watchedEpisodes);
  fetch.mock.mockImplementation(series.fetch);
  await shows.refreshTrackedShowMetadata._handler(ctx, { tmdbId, mediaType: "tv" });
  assert.equal(stored.releasedEpisodes, 13);
  assert.equal(viewer.status, "completed");
  const ids = { title, providerIds: { tmdbId }, canonicalKey: "tmdb:tv:" + tmdbId };
  await nightly(13, now, { ...ids, latestReleased: { seasonNumber: 1, episodeNumber: 6, airDate: "2002-06-29" } });
  assert.equal(viewer.status, "completed");
  assert.equal(viewer.newEpisodeSignalAt, undefined);
  series.seasons[0].episodes.splice(6);
  stored.lastUpdated = 1;
  await shows.refreshTrackedShowMetadata._handler(ctx, { tmdbId, mediaType: "tv" });
  assert.equal(stored.releasedEpisodes, 13, "a partial response is not a withdrawal");
  await nightly(14, now + 1, { ...ids, latestReleased: { seasonNumber: 2, episodeNumber: 1, airDate: "2026-12-26" } });
  assert.equal(viewer.status, "watching");
  assert.deepEqual(ctx.tables.watchedEpisodes, history);
});

test("Details keeps the released streaming episode actionable until the Sunday broadcast", async t => {
  const { ctx, fetch } = fixture(t, { initial: 19 });
  const now = Date.parse("2026-12-26T06:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const ids = { tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892" };
  const name = "Dexter: Resurrection";
  Object.assign(ctx.tables.shows[0], { ...ids, title: name, totalSeasons: 2, totalEpisodes: 20 });
  const viewer = ctx.tables.userShows[0];
  Object.assign(viewer, { status: "watching", watchedEpisodesCount: 18,
    watchedEpisodeRanges: "[[1,1,10],[2,1,8]]" });
  ctx.tables.watchedEpisodes.splice(18);
  ctx.tables.watchedEpisodes.slice(10).forEach((e, i) => Object.assign(e, { season: 2, episode: i + 1 }));
  const saved = structuredClone(ctx.tables.watchedEpisodes);
  fetch.mock.mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (!path.includes("/season/")) return Response.json({ id: ids.tmdbId, name, status: "Returning Series",
      number_of_episodes: 20, number_of_seasons: 2, episode_run_time: [50],
      seasons: [1, 2].map(season_number => ({ season_number, episode_count: 10 })) });
    const season = Number(path.at(-1));
    return Response.json({ id: season === 2 ? 479648 : 403778, season_number: season,
      episodes: Array.from({ length: 10 }, (_, i) => ({
        id: season === 2 && i === 8 ? 7784671 : i + 1, season_number: season, episode_number: i + 1,
        show_id: ids.tmdbId, name: i === 8 ? "Credit Where Credit is Due" : "Episode " + (i + 1),
        air_date: season === 1 || i < 8 ? "2026-12-20" : i === 8 ? "2026-12-27" : "2027-01-03",
      })) });
  });
  const result = await shows.refreshTrackedShowMetadata._handler(ctx, { mediaType: "tv", tmdbId: ids.tmdbId });
  assert.equal(result.releasedEpisodes, 19);
  assert.deepEqual(ctx.tables.watchedEpisodes, saved);
  const [item] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
  assert.equal(item.remainingEpisodes, 1);
  assert.ok(shouldShowActiveWatchlistItem(item, undefined, "after_airtime"));
  const mark = { show: { ...ids, title: name, mediaType: "tv", lastUpdated: now },
    action: "toggle", season: 2, episode: 9, watched: true };
  await shows.toggleEpisodeWatched._handler(ctx, mark);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
  await shows.toggleEpisodeWatched._handler(ctx, { ...mark, watched: false });
  assert.deepEqual(ctx.tables.watchedEpisodes, saved);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
});

for (const variant of ["standard", "early", "withdrawn", "postponed", "enrichment",
  "early before timer", "early after timer set", "watched then moved", "summary moved", "late summary"]) {
  test("Friday finale survives Details and publishes exactly once, case " + variant, async t => {
    const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, fetch, nightly } = fixture(t, { initial: 19 });
    const at = Date.parse("2027-01-01T08:00:00Z");
    t.mock.timers.enable({ apis: ["Date"], now: at - 12 * 3600000 });
    const jobs = [];
    ctx.scheduler = { runAt: async (_, ref, args) => jobs.push(args), runAfter: async () => {} };
    const ids = { tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892" };
    const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
    const title = "Dexter: Resurrection";
    Object.assign(show, { ...ids, title, totalSeasons: 2, totalEpisodes: 20 });
    Object.assign(viewer, { status: "watching", watchedEpisodesCount: 19,
      watchedEpisodeRanges: "[[1,1,10],[2,1,9]]" });
    ctx.tables.watchedEpisodes.splice(19);
    ctx.tables.watchedEpisodes.slice(10).forEach((e, i) => Object.assign(e, { season: 2, episode: i + 1 }));
    for (const status of ["paused", "completed", "dropped", "plan_to_watch"]) {
      ctx.tables.users.push({ _id: status });
      ctx.tables.userShows.push({ ...viewer, _id: "other-" + status, userId: status, status,
        ...(status === "plan_to_watch" ? { watchedEpisodesCount: 0, watchedEpisodeRanges: "[]" } : {}) });
    }
    const expected = structuredClone(ctx.tables.watchedEpisodes);
    const slot = { seasonNumber: 2, episodeNumber: 10, name: "Now You See Me",
      airTimestamp: at, airDate: new Date(at).toISOString() };
    const tvDate = variant === "postponed" ? "2027-01-10" : "2027-01-03";
    fetch.mock.mockImplementation(async url => {
      const path = new URL(url).pathname;
      if (!path.includes("/season/")) return Response.json({ id: ids.tmdbId, name: title, status: "Returning Series",
        number_of_episodes: 20, number_of_seasons: 2, episode_run_time: [50],
        ...((variant === "summary moved" || (variant === "late summary" && Date.now() >= at)) &&
          { next_episode_to_air: { id: 7784673, show_id: ids.tmdbId,
          season_number: 2, episode_number: 10, name: slot.name, air_date: "2027-01-10" } }),
        seasons: [1, 2].map(season_number => ({ season_number, episode_count: 10 })) });
      const sn = Number(path.at(-1));
      return Response.json({ id: sn === 2 ? 479648 : 403778, season_number: sn,
        episodes: Array.from({ length: 10 }, (_, i) => ({
          id: i === 9 ? 7784673 : i + 1, season_number: sn, episode_number: i + 1, show_id: ids.tmdbId,
          name: i === 9 ? slot.name : "Episode " + (i + 1),
          air_date: sn === 1 || i < 9 ? "2026-12-20" : tvDate,
        })) });
    });
    const refresh = () => shows.repairShowMetadataById._handler(ctx, { showId: "s", force: true });
    const tracking = () => shows.getUserShowTracking._handler(ctx, { tmdbId: ids.tmdbId, mediaType: "tv" });
    const input = { ...ids, title, mediaType: "tv", lastUpdated: 1 };
    const finale = { show: input, season: 2, episode: 10, action: "toggle", watched: true };
    const batch = () => shows.batchMarkEpisodesWatched._handler(ctx, {
      show: input, episodes: [{ season: 2, episode: 10 }],
    });
    const args = { providerIds: ids, totalEpisodes: 20, latestReleased: undefined,
      nextScheduled: slot, upcomingEpisodes: [slot], releaseState: "upcoming" };
    const sunday = Date.parse("2027-01-03");
    const withdraw = async () => {
      t.mock.timers.setTime(Date.now() + 1000);
      const changeTime = Date.now();
      const changed = { ...slot, airDate: "2027-01-03", airTimestamp: sunday };
      const before = structuredClone(ctx.tables.watchedEpisodes);
      const result = await nightly(19, Date.now(), { ...args, nextScheduled: changed, upcomingEpisodes: [changed],
        expectedShowVersion: showRefreshVersion(show) });
      assert.deepEqual(result.supersededShowIds, []);
      assert.deepEqual(ctx.tables.watchedEpisodes, before);
      assert.equal(show.releasedEpisodes, 19);
      assert.equal(show.timedReleaseAt, undefined);
      assert.equal(viewer.earlyWatches[0].at, sunday);
      assert.deepEqual((await tracking()).airtimes.postponed, [{ season: 2, episode: 10, date: sunday }]);
      assert.equal(ctx.tables.feedProjections.find(f => f.userId === "u").scheduleProjectionUpdatedAt, changeTime);
      // Another client can have the old confirmation sheet open without
      // having made an early mark of its own.
      ctx.auth.getUserIdentity = async () => ({ subject: "paused|session" });
      await assert.rejects(batch(), /not aired/);
      await assert.rejects(shows.toggleEpisodeWatched._handler(ctx, { ...finale, confirmedEarlyAt: at }), /schedule changed/);
      ctx.auth.getUserIdentity = async () => ({ subject: "u|session" });
    };
    // More than two days away and no viewer projection. The calendar
    // must still show the same slot in Details without arming early.
    t.mock.timers.setTime(at - 4 * 86400000);
    await nightly(19, Date.now(), { ...args, expectedShowVersion: showRefreshVersion(show) });
    assert.equal(jobs.length, 0);
    assert.deepEqual((await tracking()).airtimes.slots, [{ season: 2, episode: 10, at }]);
    await assert.rejects(batch(), /not aired/);
    if (variant.startsWith("early ")) {
      await shows.toggleEpisodeWatched._handler(ctx, { ...finale, episode: 9, watched: false });
      await shows.toggleEpisodeWatched._handler(ctx, { ...finale, confirmedEarlyAt: at,
        confirmedSeasonSizes: [10, 10], confirmedDatedEpisodes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
      if (variant === "early after timer set") {
        t.mock.timers.setTime(at - 7 * 3600000);
        await nightly(19, Date.now(), { ...args, expectedShowVersion: showRefreshVersion(show), timedReleaseAt: at });
      }
      await withdraw();
      t.mock.timers.setTime(at + 1);
      if (jobs.length) await publishTimedEpisode._handler(ctx, jobs[0]);
      await refresh();
      const feed = ctx.tables.feedProjections.find(f => f.userId === "u");
      assert.equal(feed.watchedEpisodesCount, 18);
      assert.equal(feed.remainingEpisodes, 1);
      await shows.unmarkSeasonWatched._handler(ctx, { show: input, season: 2 });
      const remaining = ctx.tables.watchedEpisodes.filter(w => w.season === 2);
      assert.deepEqual(remaining.map(w => [w.episode, w.confirmedEarlyAt]), [[10, at]]);
      return;
    }
    t.mock.timers.setTime(at - 7 * 3600000);
    await nightly(19, Date.now(), { ...args, expectedShowVersion: showRefreshVersion(show), timedReleaseAt: at });
    assert.equal(jobs.length, 1);
    if (variant === "withdrawn") {
      ctx.tables.scheduleCache.find(r => r.date === "2027-01-01").episodes = "[]";
      ctx.tables.userScheduleEvents = [{ userId: "u", userShowId: "us", showId: "s",
        routeId: "tmdb:tv:259909", date: "2027-01-01", mediaType: "tv", sourceMediaType: "tv",
        ...ids, ...slot, airtimeMs: at, sourceMatchesTracked: true, matchConfidence: "direct_id" }];
      assert.equal((await tracking()).airtimes, null);
      await assert.rejects(shows.toggleEpisodeWatched._handler(ctx, { ...finale, confirmedEarlyAt: at }), /schedule changed/);
    } else {
      await refresh();
      if (variant === "postponed" || variant === "summary moved") {
        assert.equal(show.timedReleaseAt, undefined);
        assert.equal(show.postponedEpisodes[0].date, Date.parse(tvDate));
      } else {
        assert.equal(show.timedReleaseAt, at);
        if (variant === "early") {
          await shows.toggleEpisodeWatched._handler(ctx, { ...finale, confirmedEarlyAt: at });
          assert.equal(viewer.watchedEpisodesCount, 20);
          assert.equal(ctx.tables.feedProjections.find(f => f.userId === "u").watchedEpisodesCount, 19);
        }
        if (variant === "enrichment") show.totalSeasons = 3;
        await assert.rejects(batch(), /not aired/);
      }
    }
    t.mock.timers.setTime(at - 1);
    await publishTimedEpisode._handler(ctx, jobs[0]);
    assert.equal(show.releasedEpisodes, 19);
    const home = async () => {
      const [item] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
      const [counts] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx,
        { startDate: "2026-12-25", endDate: "2027-01-10", timeZone: "Europe/Belgrade" });
      return !!item && shouldShowActiveWatchlistItem(item, counts, "after_airtime");
    };
    assert.equal(await home(), false);
    const beforeAir = structuredClone(ctx.tables.watchedEpisodes);
    t.mock.timers.setTime(at);
    await publishTimedEpisode._handler(ctx, jobs[0]);
    await publishTimedEpisode._handler(ctx, jobs[0]);
    assert.deepEqual(ctx.tables.watchedEpisodes, beforeAir);
    if (["postponed", "withdrawn", "summary moved"].includes(variant)) {
      assert.equal(show.releasedEpisodes, 19);
      assert.equal(await home(), false);
      return;
    }
    assert.equal(show.releasedEpisodes, 20);
    assert.equal(show.timedReleaseAt, undefined);
    assert.deepEqual(ctx.tables.userShows.slice(1).map(u => u.status), ["paused", "watching", "dropped", "plan_to_watch"]);
    for (const time of [at, at + 1, at + 86400000]) {
      t.mock.timers.setTime(time);
      await refresh();
      assert.equal(show.releasedEpisodes, 20);
      assert.equal(await home(), variant !== "early");
    }
    if (variant === "standard") {
      // A provider outage can leave only the stale series summary.
      await shows.upsertShowByInternalId._handler(ctx, { showId: show._id, expectedVersion: showRefreshVersion(show),
        show: { ...input, totalEpisodes: 20, totalSeasons: 2, releasedEpisodes: 19 } });
      assert.equal(show.releasedEpisodes, 20);
    }
    if (variant === "late summary") {
      // A partial refresh may not split the calendar and released count.
      assert.deepEqual((await tracking()).airtimes.slots, [{ season: 2, episode: 10, at }]);
      assert.equal(await home(), true);
    }
    if (variant !== "early") assert.equal((await batch()).addedCount, 1);
    assert.equal(await home(), false);
    if (variant === "watched then moved") {
      await withdraw();
      assert.equal(viewer.watchedEpisodesCount, 20);
      assert.equal(ctx.tables.feedProjections.find(f => f.userId === "u").watchedEpisodesCount, 19);
      await shows.toggleEpisodeWatched._handler(ctx, { ...finale, episode: 9, watched: false });
      assert.equal(await home(), true);
      await shows.unmarkSeasonWatched._handler(ctx, { show: input, season: 2 });
      assert.deepEqual(ctx.tables.watchedEpisodes.filter(e => e.season === 2).map(e => e.episode), [10]);
      return;
    }
    await shows.toggleEpisodeWatched._handler(ctx, { ...finale, watched: false });
    assert.deepEqual(ctx.tables.watchedEpisodes, expected);
    assert.equal(await home(), true);
  });
}

// A changed streaming ID invalidates the earlier hour. Run the actual
// worker and mutations through the next import, including the interval
// when UTC is Sunday but the viewer's checklist still says Saturday.
for (const [variant, timeZone] of [
  ["early withdrawal", "America/New_York"], ["early withdrawal", undefined],
  ["first change Sunday", "America/New_York"], ["first change Sunday", undefined],
  ["Sunday noon", "Europe/Belgrade"], ["Sunday noon", "America/New_York"],
  ["Sunday evening", "Europe/Belgrade"], ["Sunday evening", "America/New_York"],
  ["first Sunday noon", "Europe/Belgrade"], ["first Sunday noon", "America/New_York"],
  ["first Sunday evening", "Europe/Belgrade"], ["first Sunday evening", "America/New_York"],
  ["twice Sunday noon", "Europe/Belgrade"], ["twice Sunday evening", "America/New_York"],
  ["reinstated", "America/New_York"], ["reinstated", undefined],
]) {
  test("streaming watch across reimport, " + variant + ", " + (timeZone ?? "legacy"), async t => {
    const { streamingFixture, streamingAt } = await import("./streaming-finale-fixture.mjs");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, fetch, nightly } = fixture(t, { initial: 19 });
    fetch.mock.restore();
    const { maze, run, season } = streamingFixture(t);
    t.mock.timers.enable({ apis: ["Date"], now: streamingAt - 7 * 3600000 });
    ctx.scheduler = { runAt: async () => {}, runAfter: async () => {} };
    const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
    const input = { mediaType: "tv", tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892",
      title: "Dexter: Resurrection", lastUpdated: 1 };
    Object.assign(show, input, { totalSeasons: 2, totalEpisodes: 20 });
    Object.assign(viewer, { status: "watching", watchedEpisodesCount: 19,
      watchedEpisodeRanges: "[[1,1,10],[2,1,9]]" });
    ctx.tables.watchedEpisodes.splice(19);
    ctx.tables.watchedEpisodes.slice(10).forEach((w, i) => Object.assign(w, { season: 2, episode: i + 1 }));
    const apply = async delta => {
      const result = await nightly(delta.releasedEpisodes, Date.now(), {
        ...delta, showId: show._id, expectedShowVersion: showRefreshVersion(show),
      });
      assert.deepEqual(result.supersededShowIds, []);
    };
    await apply(await run(Date.now()));
    assert.equal(show.timedReleaseAt, streamingAt);
    await shows.toggleEpisodeWatched._handler(ctx, { show: input, season: 2, episode: 10,
      action: "toggle", watched: true, confirmedEarlyAt: streamingAt });
    const history = structuredClone(ctx.tables.watchedEpisodes);
    const revised = variant.startsWith("twice ");
    const firstChange = variant.startsWith("first ") || revised;
    const viewers = firstChange ? [20, 19, 18, 0] : [19, 18, 0];
    if (firstChange) {
      t.mock.timers.setTime(streamingAt + 17 * 3600000);
      await apply(await run(Date.now(), 20, viewers));
      assert.equal(show.releasedEpisodes, 20);
      assert.equal(viewer.earlyWatches[0].dateOnly, undefined);
      maze[19].id++;
    } else {
      maze[19].id++;
      t.mock.timers.setTime(streamingAt - 3600000);
      await apply(await run(Date.now()));
      assert.equal(show.timedReleaseAt, undefined);
      assert.equal(viewer.earlyWatches[0].dateOnly, true);
    }
    const later = variant.includes("Sunday ");
    if (variant === "reinstated" || later) maze[19].id--;
    if (revised) {
      t.mock.timers.setTime(Date.parse("2027-01-02T02:00Z"));
      season.episodes[9].air_date = "2027-01-08";
      Object.assign(maze[19], { airdate: "2027-01-08", airstamp: "2027-01-08T12:00:00Z" });
      const moved = await run(Date.now(), show.releasedEpisodes, viewers);
      assert.equal(moved.verifiedFinaleClock, undefined);
      await apply(moved);
      assert.equal(viewer.earlyWatches[0].at, Date.parse("2027-01-08"));
      assert.equal(viewer.earlyWatches[0].dateOnly, true);
      assert.deepEqual(ctx.tables.watchedEpisodes, history);
      season.episodes[9].air_date = "2027-01-03";
    }
    if (later) {
      const evening = variant.endsWith("evening");
      maze[19].airdate = "2027-01-03";
      maze[19].airtime = evening ? "21:00" : "";
      maze[19].airstamp = evening ? "2027-01-04T02:00:00Z" : "2027-01-03T12:00:00Z";
    }
    t.mock.timers.setTime(Date.parse("2027-01-03T00:42Z"));
    const sunday = await run(Date.now(), show.releasedEpisodes, viewers);
    await apply(sunday);
    const clear = () => shows.unmarkSeasonWatched._handler(ctx, {
      show: input, season: 2, ...(timeZone && { timeZone }),
    });
    if (later || variant === "reinstated") {
      const expected = later ? Date.parse(maze[19].airstamp) : streamingAt;
      assert.equal(viewer.earlyWatches[0].at, expected);
      assert.equal(viewer.earlyWatches[0].dateOnly, undefined);
      assert.deepEqual(ctx.tables.watchedEpisodes, history);
      if (later) {
        assert.equal(sunday.verifiedFinaleClock, true);
        assert.ok(!show.postponedEpisodes?.length);
        assert.equal(show.releasedEpisodes, 19);
        await clear();
        assert.deepEqual(ctx.tables.watchedEpisodes.filter(w => w.season === 2), [history.at(-1)]);
        t.mock.timers.setTime(expected - 1);
        await clear();
        assert.deepEqual(ctx.tables.watchedEpisodes.filter(w => w.season === 2), [history.at(-1)]);
        t.mock.timers.setTime(expected);
      }
      await clear();
      assert.equal(ctx.tables.watchedEpisodes.some(w => w.season === 2), false);
      return;
    }
    assert.equal(sunday.latestReleased.airDate, "2027-01-03");
    assert.equal(show.releasedEpisodes, 20);
    // A partial/older worker may still return the noon placeholder.
    await apply({ ...sunday, latestReleased: { ...sunday.latestReleased,
      airDate: maze[19].airstamp, airTimestamp: Date.parse(maze[19].airstamp) } });
    assert.deepEqual(ctx.tables.watchedEpisodes, history);
    assert.equal(viewer.earlyWatches[0].dateOnly, true);
    assert.equal(viewer.earlyWatches[0].at, Date.parse("2027-01-03"));
    await clear();
    assert.deepEqual(ctx.tables.watchedEpisodes.filter(w => w.season === 2), [history.at(-1)]);
    await shows.toggleEpisodeWatched._handler(ctx, { show: input, season: 2, episode: 10,
      action: "toggle", watched: false });
    assert.equal(ctx.tables.watchedEpisodes.some(w => w.season === 2), false);
  });
}

function watchedFinaleFixture(t, now, count = 19) {
  const { ctx, fetch, nightly } = fixture(t, { initial: count });
  t.mock.timers.enable({ apis: ["Date"], now });
  const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
  const ids = { tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892" };
  const input = { ...ids, mediaType: "tv", title: "Dexter: Resurrection", lastUpdated: 1 };
  Object.assign(show, input, { totalSeasons: 2, totalEpisodes: 20 });
  Object.assign(viewer, { status: "watching", watchedEpisodesCount: count,
    watchedEpisodeRanges: JSON.stringify([[1,1,10],[2,1,count - 10]]) });
  ctx.tables.watchedEpisodes.splice(count);
  ctx.tables.watchedEpisodes.slice(10).forEach((e, i) => Object.assign(e, { season: 2, episode: i + 1 }));
  const jobs = [];
  ctx.scheduler = { runAt: async (_, ref, args) => jobs.push(args), runAfter: async () => {} };
  const tracking = () => shows.getUserShowTracking._handler(ctx, { mediaType: "tv", tmdbId: 259909 });
  const batch = () => shows.batchMarkEpisodesWatched._handler(ctx, {
    show: input, episodes: [{ season: 2, episode: 10 }],
  });
  return { ctx, show, viewer, input, ids, nightly, fetch, jobs, tracking, batch };
}

for (const zone of ["Europe/Belgrade", "Asia/Tokyo", "Pacific/Kiritimati"]) {
  test("a postponed date without a clock can be marked from local midnight in " + zone, async t => {
    const { applySeasonAirtimes, canIncludeInBulk } = await import("../lib/tracking/detail-release.ts");
    const { watchlistDayStart } = await import("../lib/tracking/watchlist-episode-timing.ts");
    const previous = process.env.TZ;
    t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
    process.env.TZ = zone;
    const at = watchlistDayStart("2027-01-03", zone);
    const { show, tracking, ctx, input } = watchedFinaleFixture(t, at - 1);
    show.postponedEpisodes = [{ season: 2, episode: 10, date: Date.parse("2027-01-03"),
      originalAt: Date.parse("2027-01-01T08:00Z") }];
    const row = { id: "tmdb-episode:7784673", name: "Now You See Me", seasonNumber: 2, episodeNumber: 10,
      airDate: "2027-01-03" };
    const [held] = applySeasonAirtimes([row], (await tracking()).airtimes);
    const toggle = timeZone => shows.toggleEpisodeWatched._handler(ctx, {
      show: input, season: 2, episode: 10, action: "toggle", watched: true, timeZone,
    });
    assert.equal(canIncludeInBulk(held), false);
    await assert.rejects(toggle(zone), /not aired/);
    t.mock.timers.setTime(at);
    assert.equal(canIncludeInBulk(held), true);
    await assert.rejects(toggle("America/New_York"), /not aired/);
    await assert.rejects(toggle(undefined), /not aired/);
    await toggle(zone);
    assert.equal(ctx.tables.watchedEpisodes.length, 20);
    // The new mark has pending credit until the worker counts 20.
    // Local mark and rewatch remain available; removal stays guarded.
    const mark = ctx.tables.watchedEpisodes.find(w => w.season === 2 && w.episode === 10);
    const { localReleaseDay } = await import("../lib/tracking/detail-release.ts");
    const { mayBulkUnwatch, pendingEpisodeKeys } = await import("../convex/lib/detailAirtimes.ts");
    const viewer = ctx.tables.userShows[0];
    assert.equal(viewer.earlyWatches[0].dateOnly, true);
    assert.equal(localReleaseDay(show.tmdbId, 2, 10, viewer.earlyWatches[0].at), at);
    assert.equal(mayBulkUnwatch(mark, viewer, zone), false);
    assert.equal((await pendingEpisodeKeys(ctx, show, viewer, zone)).has("2:10"), false);
    assert.equal((await pendingEpisodeKeys(ctx, show, viewer, "America/New_York")).has("2:10"), true);
    const args = { show: input, timeZone: zone };
    await shows.markSeasonWatched._handler(ctx, { ...args, season: 2, episodes: [{ episode: 9 }, { episode: 10 }] });
    await shows.batchMarkEpisodesWatched._handler(ctx, { ...args, episodes: [{ season: 2, episode: 10 }] });
    assert.equal(ctx.tables.watchedEpisodes.length, 20);
    await shows.batchRewatchEpisodes._handler(ctx, { ...args, episodes: [{ season: 2, episode: 10 }] });
    assert.equal(ctx.tables.watchedEpisodes.length, 20);
    assert.equal(mayBulkUnwatch(mark, viewer, zone), false);
  });
}

for (const action of ["toggleEpisodeWatched", "batchMarkEpisodesWatched", "markSeasonWatched"]) {
  test("watching only the local-day finale leaves E5 visible until and after import via " + action, async t => {
    const now = Date.parse("2027-01-02T23:05Z");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, show, viewer, input, ids, nightly } = watchedFinaleFixture(t, now);
    const date = Date.parse("2027-01-03");
    show.postponedEpisodes = [{ season: 2, episode: 10, date, originalAt: Date.parse("2027-01-01T08:00Z") }];
    await shows.toggleEpisodeWatched._handler(ctx, { show: input, season: 2, episode: 5,
      watched: false, action: "toggle" });
    const other = { show: input, timeZone: "Europe/Belgrade" };
    if (action === "toggleEpisodeWatched") {
      await shows[action]._handler(ctx, { ...other, season: 2, episode: 10, watched: true, action: "toggle" });
    } else if (action === "markSeasonWatched") {
      await shows[action]._handler(ctx, { ...other, season: 2, episodes: [{ episode: 10 }] });
    } else {
      await shows[action]._handler(ctx, { ...other, episodes: [{ season: 2, episode: 10 }] });
    }
    const marks = structuredClone(ctx.tables.watchedEpisodes);
    assert.equal(viewer.watchedEpisodesCount, 19);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
    assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 18);
    t.mock.timers.setTime(date + 42 * 60000);
    await nightly(20, Date.now(), { providerIds: ids, expectedShowVersion: showRefreshVersion(show),
      totalEpisodes: 20, latestReleased: { seasonNumber: 2, episodeNumber: 10, name: "Now You See Me",
        airDate: "2027-01-03", airTimestamp: date } });
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
    assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 19);
    assert.deepEqual(ctx.tables.watchedEpisodes, marks);
  });
}

test("a fully elapsed primary day restores credit after a later exact time is retracted", async t => {
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const now = Date.parse("2027-01-04T00:42Z");
  const { ctx, show, viewer, ids, nightly } = watchedFinaleFixture(t, now, 20);
  show.releasedEpisodes = 19;
  viewer.earlyWatches = [{ season: 2, episode: 10, at: Date.parse("2027-01-11T02:00Z") }];
  const rows = structuredClone(ctx.tables.watchedEpisodes);
  await nightly(20, now, { providerIds: ids, expectedShowVersion: showRefreshVersion(show), totalEpisodes: 20,
    latestReleased: { seasonNumber: 2, episodeNumber: 10, name: "Now You See Me",
      airDate: "2027-01-03", airTimestamp: Date.parse("2027-01-03") } });
  assert.equal(viewer.earlyWatches[0].at, Date.parse("2027-01-03"));
  assert.deepEqual(ctx.tables.watchedEpisodes, rows);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
});

test("range confirmation counts distinct visible episodes and leaves out-of-bounds history alone", async t => {
  const { ctx } = fixture(t, { initial: 3 });
  const show = { mediaType: "tv", tmdbId: 42, title: "Mystery", totalEpisodes: 3, totalSeasons: 1, lastUpdated: 1 };
  Object.assign(ctx.tables.shows[0], show);
  ctx.tables.watchedEpisodes.splice(3);
  const duplicate = { ...ctx.tables.watchedEpisodes[2], _id: "duplicate" };
  const hidden = { ...duplicate, _id: "outside", season: 3, episode: 1 };
  ctx.tables.watchedEpisodes.push(duplicate, hidden);
  const result = await shows.unmarkEpisodesWatchedFrom._handler(ctx,
    { show, season: 1, episode: 2, confirmedCount: 2 });
  assert.equal(result.removedCount, 2);
  assert.deepEqual(ctx.tables.watchedEpisodes.map(e => e._id), ["watch-1", "outside"]);
});

test("a later watch on a second device cannot enlarge an open removal with an unloaded season", async t => {
  const at = Date.parse("2027-01-01T08:00Z");
  const { ctx, input, viewer } = watchedFinaleFixture(t, at - 1);
  const entries = ctx.tables.watchedEpisodes;
  entries.splice(2);
  entries.push({ ...entries[0], _id: "newer", season: 2, episode: 10, confirmedEarlyAt: at });
  Object.assign(viewer, { watchedEpisodesCount: 3, watchedEpisodeRanges: "[[1,1,2],[2,10,10]]" });
  const before = structuredClone(entries);
  const args = { show: input, season: 1, episode: 1, confirmedCount: 2 };
  t.mock.timers.setTime(at);
  await assert.rejects(shows.unmarkEpisodesWatchedFrom._handler(ctx, args), /WATCH_RANGE_CHANGED/);
  assert.deepEqual(ctx.tables.watchedEpisodes, before);
  const result = await shows.unmarkEpisodesWatchedFrom._handler(ctx, { ...args, keepEpisodeKeys: ["2:10"] });
  assert.equal(result.removedCount, 2);
  assert.deepEqual(ctx.tables.watchedEpisodes, [before[2]]);
});

test("a published earlier replacement beats a stale future viewer entry and the retired day-only hold", async t => {
  const now = Date.parse("2027-01-04T00:42Z");
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, show, viewer, ids, nightly, tracking, batch } = watchedFinaleFixture(t, now);
  const removed = Date.parse("2027-01-08");
  const older = Date.parse("2027-01-01T08:00Z");
  show.postponedEpisodes = [{ season: 2, episode: 10, date: removed, originalAt: older }];
  const holder = { ...viewer, _id: "holder-show", userId: "holder", watchedEpisodesCount: 20,
    watchedEpisodeRanges: "[[1,1,10],[2,1,10]]", earlyWatches: [{ season: 2, episode: 10,
      position: 20, dateOnly: true, at: removed }] };
  ctx.tables.users.push({ _id: "holder" });
  ctx.tables.userShows.push(holder);
  const mark = { ...ctx.tables.watchedEpisodes[18], _id: "confirmed", userId: "holder",
    episode: 10, confirmedEarlyAt: older };
  ctx.tables.watchedEpisodes.push(mark);
  const saved = structuredClone(ctx.tables.watchedEpisodes);
  const published = Date.parse("2027-01-03");
  const late = "2027-01-04T02:00:00Z";
  await nightly(20, now, { providerIds: ids, expectedShowVersion: showRefreshVersion(show), totalEpisodes: 20,
    latestReleased: { seasonNumber: 2, episodeNumber: 10, name: "Now You See Me", airDate: "2027-01-03", airTimestamp: published } });
  assert.equal(show.postponedEpisodes, undefined);
  assert.deepEqual(holder.earlyWatches, [{ season: 2, episode: 10, at: published }]);
  assert.deepEqual(ctx.tables.watchedEpisodes, saved);
  ctx.tables.userScheduleEvents = [{ ...ids, _id: "old", userId: "u", userShowId: "us", showId: "s",
    mediaType: "tv", sourceMediaType: "tv", sourceMatchesTracked: true, matchConfidence: "direct_id",
    routeId: "tmdb:tv:259909", date: "2027-01-04", seasonNumber: 2, episodeNumber: 10,
    airDate: late, airtimeMs: Date.parse(late) }];
  assert.equal((await tracking()).airtimes?.slots?.some(s => s.episode === 10) ?? false, false);
  await batch();
  assert.equal(viewer.watchedEpisodesCount, 20);
});

test("an eight-week delay retires the old Friday slot without pruning its neighbours", async t => {
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const now = Date.parse("2026-12-31T21:00Z");
  const { ctx, show, ids, nightly, tracking } = watchedFinaleFixture(t, now);
  const slot = { seasonNumber: 2, episodeNumber: 10, name: "Now You See Me",
    airDate: "2027-01-01T08:00:00Z", airTimestamp: Date.parse("2027-01-01T08:00Z") };
  const available = { ...slot, airDate: "2027-02-28", airTimestamp: Date.parse("2027-02-28") };
  const apply = nextScheduled => nightly(19, now, { providerIds: ids, totalEpisodes: 20,
    expectedShowVersion: showRefreshVersion(show), latestReleased: undefined, releaseState: "upcoming",
    nextScheduled, upcomingEpisodes: [nextScheduled], scheduleCacheMaintenance: true });
  await apply(slot);
  const prior = ctx.tables.scheduleCache.find(c => c.date === "2027-01-01");
  const entries = JSON.parse(prior.episodes);
  const neighbour = { ...entries[0], showId: "tvmaze:999", normalizedTitle: "other" };
  prior.episodes = JSON.stringify([...entries, neighbour]);
  await apply(available);
  assert.deepEqual(JSON.parse(prior.episodes), [neighbour]);
  const info = await tracking();
  assert.equal(info.airtimes.slots.some(s => s.episode === 10), false);
  assert.equal(info.airtimes.postponed[0].date, available.airTimestamp);
  await apply(slot);
  const far = ctx.tables.scheduleCache.find(c => c.date === "2027-02-28");
  assert.equal(JSON.parse(far?.episodes ?? "[]").some(e => e.showId === "tvmaze:78665"), false);
  assert.deepEqual((await tracking()).airtimes.slots, [{ season: 2, episode: 10, at: slot.airTimestamp }]);
});

test("a verified revised Friday hour persists through publication and opening Details", async t => {
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
  const { streamingFixture } = await import("./streaming-finale-fixture.mjs");
  const { applySeasonAirtimes, canIncludeInBulk } = await import("../lib/tracking/detail-release.ts");
  const now = Date.parse("2027-01-01T00:42Z");
  const { ctx, show, fetch, nightly, tracking, jobs, batch } = watchedFinaleFixture(t, now);
  fetch.mock.restore();
  const { maze, run } = streamingFixture(t);
  const stamp = "2027-01-01T11:00:00Z", at = Date.parse(stamp);
  Object.assign(maze[19], { airtime: "06:00", airstamp: stamp });
  const delta = await run(now);
  await nightly(19, now, { ...delta, showId: show._id, expectedShowVersion: showRefreshVersion(show) });
  assert.equal(show.timedReleaseAt, at);
  const episode = { id: "tmdb-episode:7784673", name: "Now You See Me", seasonNumber: 2, episodeNumber: 10,
    airDate: "2027-01-03" };
  const row = async () => applySeasonAirtimes([episode], (await tracking()).airtimes)[0];
  assert.equal((await row()).scheduledAt, at);
  await assert.rejects(batch(), /not aired/);
  t.mock.timers.setTime(at);
  await publishTimedEpisode._handler(ctx, jobs.at(-1));
  assert.equal(show.releasedEpisodes, 20);
  assert.ok(canIncludeInBulk(await row()));
  assert.equal((await row()).scheduledAt, at);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
  await batch();
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
});

for (const stamp of ["2027-01-03T12:00:00Z", "2027-01-04T02:00:00Z"]) {
  test("a Sunday time known Saturday stays unavailable through Belgrade midnight, " + stamp, async t => {
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { streamingFixture } = await import("./streaming-finale-fixture.mjs");
    const now = Date.parse("2027-01-02T00:15Z");
    const { show, fetch, nightly, tracking, batch } = watchedFinaleFixture(t, now);
    fetch.mock.restore();
    const { maze, run } = streamingFixture(t);
    Object.assign(maze[19], { airdate: "2027-01-03", airtime: stamp.endsWith("02:00:00Z") ? "21:00" : "", airstamp: stamp });
    const delta = await run(now);
    await nightly(19, now, { ...delta, showId: show._id, expectedShowVersion: showRefreshVersion(show) });
    assert.equal(show.timedReleaseAt, undefined);
    for (const iso of ["2027-01-02T23:00Z","2027-01-03T00:05Z"]) {
      t.mock.timers.setTime(Date.parse(iso));
      assert.deepEqual((await tracking()).airtimes?.slots, [{ season: 2, episode: 10, at: Date.parse(stamp) }]);
      await assert.rejects(batch(), /not aired/);
    }
  });
}

for (const previous of ["2027-01-03", "2027-01-03T12:00:00Z"]) {
  test("a delayed viewer projection cannot bypass Sunday's corrected evening clock, prior " + previous, async t => {
    const { streamingFixture } = await import("./streaming-finale-fixture.mjs");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, fetch, nightly } = fixture(t, { initial: 19 });
    fetch.mock.restore();
    const { maze, run } = streamingFixture(t);
    const now = Date.parse("2027-01-03T00:42Z");
    const next = "2027-01-04T02:00:00Z";
    const at = Date.parse(next);
    t.mock.timers.enable({ apis: ["Date"], now });
    ctx.scheduler = { runAt: async () => {}, runAfter: async () => {} };
    const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
    const ids = { mediaType: "tv", tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892" };
    const input = { ...ids, title: "Dexter: Resurrection", lastUpdated: 1 };
    Object.assign(show, input, { totalSeasons: 2, totalEpisodes: 20 });
    Object.assign(viewer, { status: "watching", watchedEpisodesCount: 19,
      watchedEpisodeRanges: "[[1,1,10],[2,1,9]]" });
    ctx.tables.watchedEpisodes.splice(19);
    ctx.tables.watchedEpisodes.slice(10).forEach((w, i) => Object.assign(w, { season: 2, episode: i + 1 }));
    const history = structuredClone(ctx.tables.watchedEpisodes);
    Object.assign(maze[19], { airdate: "2027-01-03", airtime: "21:00", airstamp: next });
    const delta = await run(now);
    await nightly(19, now, { ...delta, showId: show._id, expectedShowVersion: showRefreshVersion(show) });
    assert.equal(show.timedReleaseAt, undefined, "over 24 hours away");
    ctx.tables.userScheduleEvents = [{ ...ids, _id: "old", userId: "u", userShowId: "us", showId: "s",
      sourceMediaType: "tv", sourceMatchesTracked: true, matchConfidence: "direct_id", routeId: "tmdb:tv:259909",
      date: "2027-01-03", seasonNumber: 2, episodeNumber: 10, airDate: previous, airtimeMs: Date.parse(previous) }];
    const target = { season: 2, episode: 10 };
    const batch = () => shows.batchMarkEpisodesWatched._handler(ctx, { show: input, episodes: [target] });
    for (const time of [now, at - 1]) {
      t.mock.timers.setTime(time);
      const tracking = await shows.getUserShowTracking._handler(ctx, { tmdbId: ids.tmdbId, mediaType: "tv" });
      assert.deepEqual(tracking.airtimes?.slots, [{ ...target, at }]);
      await assert.rejects(batch(), /not aired/);
      await assert.rejects(shows.toggleEpisodeWatched._handler(ctx,
        { show: input, ...target, action: "toggle", watched: true }), /not aired|confirm/i);
      assert.deepEqual(ctx.tables.watchedEpisodes, history);
    }
    t.mock.timers.setTime(at);
    await batch();
    assert.equal(ctx.tables.watchedEpisodes.length, 20);
  });
}

for (const [action, args] of [["unmarkSeasonWatched", { season: 2 }], ["clearShowWatched", {}]]) {
  test("a locally offered but protected watch survives an open " + action + " confirmation across UTC midnight", async t => {
    const { omittedTimedWatches, watchExclusions } = await import("../lib/tracking/detail-release.ts");
    const date = Date.parse("2027-01-03");
    const { ctx, input, show, viewer, tracking } = watchedFinaleFixture(t, date - 3300000, 20);
    show.releasedEpisodes = 19;
    show.postponedEpisodes = [{ season: 2, episode: 10, date, originalAt: Date.parse("2027-01-01T08:00Z") }];
    viewer.earlyWatches = [{ season: 2, episode: 10, at: date, dateOnly: true, position: 20 }];
    const mark = structuredClone(ctx.tables.watchedEpisodes.at(-1));
    const all = ctx.tables.watchedEpisodes.map(e => ({ seasonNumber: e.season, episodeNumber: e.episode }));
    const snapshot = omittedTimedWatches((await tracking()).airtimes, all, args.season);
    assert.deepEqual(snapshot, ["2:10"]);
    t.mock.timers.setTime(date + 60000);
    show.postponedEpisodes = undefined;
    const current = omittedTimedWatches((await tracking()).airtimes, all, args.season);
    assert.deepEqual(current, []);
    const clear = keepEpisodeKeys => shows[action]._handler(ctx, { show: input, ...args,
      timeZone: "Europe/Belgrade", keepEpisodeKeys });
    await clear(Array.from(watchExclusions(snapshot, current)));
    assert.deepEqual(ctx.tables.watchedEpisodes.filter(e => e.season === 2), [mark]);
    await clear(current);
    assert.ok(ctx.tables.watchedEpisodes.every(e => e.season !== 2), "a fresh confirmation can remove it");
  });
}

test("a range confirmation held across airtime removes E8 and E9 only, preserving early E10", async t => {
  const { watchExclusions } = await import("../lib/tracking/detail-release.ts");
  const { ctx } = fixture(t, { initial: 20 });
  const at = Date.parse("2027-01-01T08:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: at - 1 });
  const show = { tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892",
    title: "Dexter: Resurrection", mediaType: "tv", lastUpdated: 1 };
  Object.assign(ctx.tables.shows[0], show, { totalSeasons: 2 });
  Object.assign(ctx.tables.userShows[0], { watchedEpisodesCount: 20, watchedEpisodeRanges: "[[1,1,10],[2,1,10]]",
    earlyWatches: [{ season: 2, episode: 10, at }] });
  ctx.tables.watchedEpisodes.splice(20);
  ctx.tables.watchedEpisodes.slice(10).forEach((w, i) => Object.assign(w, { season: 2, episode: i + 1 }));
  ctx.tables.watchedEpisodes.at(-1).confirmedEarlyAt = at;
  const original = structuredClone(ctx.tables.watchedEpisodes.at(-1));
  const heldAtOpen = ["2:10"];
  t.mock.timers.setTime(at);
  const keepEpisodeKeys = Array.from(watchExclusions(heldAtOpen, new Set()));
  const result = await shows.unmarkEpisodesWatchedFrom._handler(ctx, { show, season: 2, episode: 8, keepEpisodeKeys });
  assert.equal(result.removedCount, 2);
  assert.deepEqual(ctx.tables.watchedEpisodes.at(-1), original);
  assert.deepEqual(ctx.tables.watchedEpisodes.filter(w => w.season === 2).map(w => w.episode), [1, 2, 3, 4, 5, 6, 7, 10]);
});

for (const [name, input] of [
  ["unmarkSeasonWatched", { season: 2 }],
  ["unmarkEpisodesWatchedFrom", { season: 2, episode: 1 }],
  ["clearShowWatched", {}],
]) {
  test("a changed listing omitted from the confirmation survives " + name, async t => {
    const { applySeasonAirtimes, canIncludeInBulk, omittedTimedWatches, watchExclusions } =
      await import("../lib/tracking/detail-release.ts");
    const { ctx } = fixture(t, { initial: 20 });
    const now = Date.parse("2027-01-02T14:00Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    const ids = { tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892", title: "Dexter: Resurrection" };
    Object.assign(ctx.tables.shows[0], ids, { totalSeasons: 2 });
    Object.assign(ctx.tables.userShows[0], { watchedEpisodesCount: 20, watchedEpisodeRanges: "[[1,1,10],[2,1,10]]" });
    ctx.tables.watchedEpisodes.splice(20);
    ctx.tables.watchedEpisodes.slice(10).forEach((w, i) => Object.assign(w, { season: 2, episode: i + 1 }));
    const original = structuredClone(ctx.tables.watchedEpisodes.at(-1));
    const timing = { tmdbId: ids.tmdbId, released: 20, afterAirtime: true, slots: [
      { season: 2, episode: 10, at: Date.parse("2027-01-01T08:00Z") },
    ] };
    const episodes = applySeasonAirtimes(Array.from({ length: 10 }, (_, i) => ({
      seasonNumber: 2, episodeNumber: i + 1, name: "Renamed episode " + (i + 1),
      id: i === 9 ? "tmdb-episode:7784673" : "other", airDate: i === 9 ? "2027-01-03" : "2026-12-25",
    })), timing, now);
    const offered = episodes.filter(e => canIncludeInBulk(e, new Date(now)));
    assert.equal(offered.length, 9);
    const heldAtOpen = omittedTimedWatches(timing, offered, input.season);
    const keepEpisodeKeys = Array.from(watchExclusions(heldAtOpen,
      omittedTimedWatches(null, offered, input.season)));
    assert.deepEqual(keepEpisodeKeys, ["2:10"]);
    await shows[name]._handler(ctx, {
      show: { ...ids, mediaType: "tv", lastUpdated: 1 }, ...input, keepEpisodeKeys,
    });
    assert.deepEqual(ctx.tables.watchedEpisodes.filter(w => w.season === 2), [original]);
    assert.equal(ctx.tables.watchedEpisodes.length, name === "clearShowWatched" ? 1 : 11);
    assert.deepEqual(omittedTimedWatches(timing, episodes, 2), []);
    assert.deepEqual(omittedTimedWatches(timing, [], 1), []);
  });

  for (const [zone, hours] of [["America/New_York", 5], ["Pacific/Honolulu", 10], [undefined, 12]]) {
    test("withdrawn finale survives " + name + " across UTC midnight in " + (zone ?? "an older client"), async t => {
      const { ctx } = fixture(t, { initial: 20 });
      const sunday = Date.parse("2027-01-03");
      t.mock.timers.enable({ apis: ["Date"], now: sunday + 60000 });
      const ids = { tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892", title: "Dexter: Resurrection" };
      const viewer = ctx.tables.userShows[0];
      Object.assign(ctx.tables.shows[0], ids, { totalSeasons: 2 });
      Object.assign(viewer, { watchedEpisodesCount: 20, watchedEpisodeRanges: "[[1,1,10],[2,1,10]]",
        earlyWatches: [{ season: 2, episode: 10, at: sunday, position: 20, dateOnly: true }] });
      ctx.tables.watchedEpisodes.splice(20);
      ctx.tables.watchedEpisodes.slice(10).forEach((w, i) => Object.assign(w, { season: 2, episode: i + 1 }));
      const entry = ctx.tables.watchedEpisodes[19];
      entry.confirmedEarlyAt = Date.parse("2027-01-01T08:00Z");
      const snapshot = structuredClone(entry);
      const remove = () => shows[name]._handler(ctx, {
        show: { ...ids, mediaType: "tv", lastUpdated: 1 }, ...input, ...(zone && { timeZone: zone }),
      });
      await remove();
      assert.deepEqual(ctx.tables.watchedEpisodes.filter(w => w.season === 2), [snapshot]);
      assert.equal(viewer.earlyWatches[0].dateOnly, true);
      t.mock.timers.setTime(sunday + hours * 3600000 - 1);
      await remove();
      assert.deepEqual(ctx.tables.watchedEpisodes.filter(w => w.season === 2), [snapshot]);
      t.mock.timers.setTime(sunday + hours * 3600000);
      await remove();
      assert.equal(ctx.tables.watchedEpisodes.filter(w => w.season === 2).length, 0);
    });
  }
}

for (const order of ["detail first", "nightly first", "nightly first with same timestamp"]) {
  test(`Home retains both new episodes when refreshes overlap: ${order}`, async t => {
    const { ctx, refresh, nightly } = fixture(t);
    const { tables } = ctx;
    const history = structuredClone(tables.watchedEpisodes);
    let afterNightly;
    if (order !== "detail first") {
      const commit = ctx.runMutation;
      ctx.runMutation = async (ref, args) => {
        if (getFunctionName(ref) === "shows:upsertShowByInternalId") {
          await nightly(52, order.endsWith("same timestamp") ? 1 : Date.now());
          afterNightly = structuredClone(tables);
        }
        return commit(ref, args);
      };
    }
    const result = await refresh();
    if (order === "detail first") await nightly(52);
    assert.equal(tables.shows[0].releasedEpisodes, 52);
    assert.equal(tables.shows[0].totalEpisodes, 52);
    assert.equal(tables.userShows[0].status, "watching");
    const home = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
    assert.equal(home[0]?.remainingEpisodes, 2);
    assert.deepEqual(tables.watchedEpisodes, history);
    if (afterNightly) {
      assert.equal(result.reason, "superseded");
      assert.deepEqual(tables, afterNightly);
    } else {
      assert.equal(result.refreshed, true);
    }
  });
}

test("a correction between detail commit and resume cannot reopen a completed show", async t => {
  const { ctx, refresh, nightly } = fixture(t, { provider: 52 });
  const run = ctx.runAction;
  ctx.runAction = async (ref, args) => {
    if (getFunctionName(ref) === "shows:runResumeCompletedUserShowsForNewReleasedEpisodes") {
      await nightly(50);
    }
    return run(ref, args);
  };
  const result = await refresh();
  assert.equal(ctx.tables.userShows[0].status, "completed");
  assert.equal(result.resumedUserShows, 0);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
});

test("a delayed higher count cannot undo a correction or resume another viewer", async t => {
  const { ctx, refresh, nightly } = fixture(t, { initial: 51, provider: 52 });
  ctx.tables.userShows.push({ ...ctx.tables.userShows[0], _id: "second", userId: "v",
    status: "paused", autoPausedAt: 3 });
  ctx.tables.watchedEpisodes.push(...ctx.tables.watchedEpisodes.map(row => ({ ...row, userId: "v" })));
  const commit = ctx.runMutation;
  ctx.runMutation = async (ref, args) => {
    if (getFunctionName(ref) === "shows:upsertShowByInternalId") await nightly(50);
    return commit(ref, args);
  };
  const result = await refresh();
  assert.equal(result.reason, "superseded");
  assert.equal(ctx.tables.shows[0].releasedEpisodes, 50);
  assert.deepEqual(ctx.tables.userShows.map(row => row.status), ["completed", "paused"]);
  assert.equal(ctx.tables.userShows[1].autoPausedAt, 3);
});

test("the first detail refresh to commit protects its result from an overlapping request", async t => {
  const { ctx, refresh } = fixture(t);
  const commit = ctx.runMutation;
  ctx.runMutation = async (ref, args) => {
    if (getFunctionName(ref) === "shows:upsertShowByInternalId") {
      const newer = { ...args.show, totalEpisodes: 60, releasedEpisodes: 52 };
      assert.equal(await commit(ref, { ...args, show: newer }), "s");
    }
    return commit(ref, args);
  };
  assert.equal((await refresh()).reason, "superseded");
  assert.equal(ctx.tables.shows[0].totalEpisodes, 60);
  assert.equal(ctx.tables.shows[0].releasedEpisodes, 52);
});

test("a fresh detail response can correct a high count and leave future episodes off Home", async t => {
  const { ctx, refresh, fetch } = fixture(t, { initial: 52, provider: 50, total: 54 });
  assert.equal((await refresh()).refreshed, true);
  assert.equal(ctx.tables.shows[0].releasedEpisodes, 50);
  assert.equal(ctx.tables.shows[0].totalEpisodes, 54);
  assert.equal(ctx.tables.userShows[0].status, "completed");
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
  assert.equal((await refresh()).reason, "throttled");
  assert.equal(fetch.mock.callCount(), 2);
});

test("a fresh detail response still resumes a completed show for real releases", async t => {
  const { ctx, refresh } = fixture(t, { provider: 52, total: 54 });
  assert.equal((await refresh()).resumedUserShows, 1);
  assert.equal(ctx.tables.userShows[0].status, "watching");
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 2);
});

const day = 86_400_000;
const home = ctx => shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
function pause(ctx, at) {
  Object.assign(ctx.tables.userShows[0], { status: "paused", autoPausedAt: at, statusChangedAt: at });
}
function latest(airTimestamp, episodeNumber = 52) {
  return { latestReleased: { seasonNumber: 1, episodeNumber, airTimestamp,
    airDate: new Date(airTimestamp).toISOString() } };
}

test("old backlog stays paused across nightly, cron and repeat, then a new season brings it back", async t => {
  const now = Date.now();
  const { ctx, nightly } = fixture(t, { initial: 52 });
  pause(ctx, now - day);
  for (const at of [now - 365 * day, now - 2 * day, now - day]) {
    const result = await nightly(52, now, latest(at));
    assert.equal(result.resumedAutoPausedShows, 0);
    await shows.autoPauseInactiveShows._handler(ctx, {});
    assert.equal(ctx.tables.userShows[0].autoPausedAt, now - day);
    assert.equal(ctx.tables.feedProjections[0].status, "paused");
    assert.deepEqual(await home(ctx), []);
  }
  const episode = { latestReleased: { seasonNumber: 2, episodeNumber: 1, airTimestamp: now } };
  assert.equal((await nightly(53, now, episode)).resumedAutoPausedShows, 1);
  assert.equal((await home(ctx))[0].remainingEpisodes, 3);
  assert.equal((await nightly(53, now, episode)).resumedAutoPausedShows, 0);
});

test("no early resume, including when the pause job checks a future signal", async t => {
  const at = Date.now() + day;
  const clock = t.mock.method(Date, "now", () => at - 1);
  const { ctx, nightly } = fixture(t, { initial: 52 });
  pause(ctx, at - day);
  await nightly(52, at - 1, latest(at));
  await shows.autoPauseInactiveShows._handler(ctx, {});
  assert.equal(ctx.tables.userShows[0].status, "paused");
  assert.deepEqual(await home(ctx), []);
  clock.mock.mockImplementation(() => at);
  await nightly(52, at, latest(at));
  assert.equal((await home(ctx))[0].remainingEpisodes, 2);
});

test("a newly discovered historical episode on Details is not a new release", async t => {
  const { ctx, refresh } = fixture(t, { provider: 52 });
  pause(ctx, Date.now() - day);
  assert.equal((await refresh()).resumedUserShows, 0);
  assert.equal(ctx.tables.userShows[0].status, "paused");
  assert.deepEqual(await home(ctx), []);
});

test("an older nightly result cannot remove episodes discovered on Details", async t => {
  const { ctx, refresh, nightly } = fixture(t, { provider: 52 });
  await refresh();
  const before = structuredClone(ctx.tables);
  await nightly(50, 1);
  assert.deepEqual(ctx.tables, before);
  assert.equal((await home(ctx))[0].remainingEpisodes, 2);
});

test("nightly uses the imported version even if the provider fetch finishes after Details", async t => {
  const { ctx, refresh, nightly } = fixture(t, { initial: 52, provider: 50 });
  await nightly(52);
  const readVersion = async () => (await exportTrackedLibrary._handler(ctx, {
    importToken: "fixture", paginationOpts: { cursor: null, numItems: 10 },
  })).page[0].showVersion;
  const expectedShowVersion = await readVersion();
  assert.ok(expectedShowVersion);
  await refresh();
  const before = structuredClone(ctx.tables);
  const stale = await nightly(52, Date.now() + 1, { expectedShowVersion, scheduleCacheMaintenance: true });
  assert.deepEqual(stale.supersededShowIds, ["s"]);
  assert.deepEqual(ctx.tables, before);
  const fresh = await nightly(53, Date.now() + 2, { expectedShowVersion: await readVersion() });
  assert.deepEqual(fresh.supersededShowIds, []);
  assert.equal((await home(ctx))[0].remainingEpisodes, 3);
});

test("a dated release on Details can resume a paused show without counting future episodes", async t => {
  const now = Date.now();
  const { ctx, refresh } = fixture(t, {
    provider: 52, total: 54, releaseDate: new Date(now - day).toISOString().slice(0, 10),
  });
  pause(ctx, now - 3 * day);
  assert.equal((await refresh()).resumedUserShows, 1);
  assert.equal((await home(ctx))[0].remainingEpisodes, 2);
});

test("a corrected release cannot resume a paused viewer with an older backlog", async t => {
  const { ctx } = fixture(t, { initial: 51 });
  pause(ctx, Date.now() - day);
  const result = await shows.resumeCompletedUserShowsForNewReleasedEpisodes._handler(ctx, {
    showId: "s", releasedEpisodeCount: 52, latestReleaseAt: Date.now(),
  });
  assert.equal(result.resumed, 0);
  assert.equal(ctx.tables.userShows[0].status, "paused");
});

test("same-timestamp changes are protected and a genuine later correction can still lower counts", async t => {
  const { ctx, nightly } = fixture(t, { initial: 52 });
  await nightly(52, 1);
  const page = await exportTrackedLibrary._handler(ctx, {
    importToken: "fixture", paginationOpts: { cursor: null, numItems: 10 },
  });
  const expectedShowVersion = page.page[0].showVersion;
  ctx.tables.shows[0].totalEpisodes = 56;
  assert.deepEqual((await nightly(50, 1, { expectedShowVersion })).supersededShowIds, ["s"]);
  assert.equal(ctx.tables.shows[0].totalEpisodes, 56);
  const fresh = await exportTrackedLibrary._handler(ctx, {
    importToken: "fixture", paginationOpts: { cursor: null, numItems: 10 },
  });
  await nightly(50, 2, { expectedShowVersion: fresh.page[0].showVersion });
  assert.equal(ctx.tables.shows[0].releasedEpisodes, 50);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
});

test("tracking a cached episode cannot replace a newer catalogue or complete the series early", async t => {
  const { ctx, nightly } = fixture(t);
  await nightly(52);
  const saved = structuredClone(ctx.tables.shows[0]);
  const stale = { title: "Mystery", mediaType: "tv", tmdbId: 42, status: "ended",
    totalEpisodes: 50, totalSeasons: 1, lastUpdated: Date.now() + 1000 };
  const result = await shows.toggleEpisodeWatched._handler(ctx, {
    show: stale, season: 1, episode: 51, action: "toggle",
  });
  assert.equal(result.status, "watching");
  assert.equal(result.watchedEpisodes, 51);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
  assert.equal((await shows.getHomeActiveFeed._handler(ctx, {}))[0].remainingEpisodes, 1);
  const inflated = { ...stale, totalEpisodes: 60, releasedEpisodes: 60 };
  await shows.batchMarkEpisodesWatched._handler(ctx, { show: inflated, episodes: [{ season: 1, episode: 52 }] });
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
  await shows.setFavoriteStatus._handler(ctx, { show: inflated, isFavorite: true });
  await shows.upsertShow._handler(ctx, stale);
  const current = ctx.tables.shows[0];
  for (const key of ["status", "totalEpisodes", "releasedEpisodes", "lastUpdated"]) {
    assert.equal(current[key], saved[key], key);
  }
  await nightly(53, Date.now() + 2000);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
});

test("new shows can be seeded and a guarded detail refresh can still lower an inflated total", async t => {
  const { ctx, refresh } = fixture(t, { initial: 52, provider: 50 });
  const input = { title: "Another", mediaType: "anime", anilistId: 7, totalEpisodes: 12,
    releasedEpisodes: 5, totalSeasons: 1, lastUpdated: 1 };
  const id = await shows.upsertShow._handler(ctx, input);
  await shows.upsertShow._handler(ctx, { ...input, totalEpisodes: 3, releasedEpisodes: 3, lastUpdated: 2 });
  const saved = await ctx.db.get(id);
  assert.equal(saved.totalEpisodes, 12);
  assert.equal(saved.releasedEpisodes, 5);
  await refresh();
  assert.equal(ctx.tables.shows[0].totalEpisodes, 50);
});

test("a new season can be watched even when the saved season count predates the premiere", async t => {
  const { ctx, nightly } = fixture(t);
  ctx.tables.shows[0].totalSeasons = 1;
  await nightly(51);
  const show = { title: "Mystery", mediaType: "tv", tmdbId: 42, totalEpisodes: 49,
    totalSeasons: 2, lastUpdated: Date.now() };
  await shows.toggleEpisodeWatched._handler(ctx, { show, season: 2, episode: 1, action: "toggle" });
  assert.equal(ctx.tables.shows[0].totalEpisodes, 51);
  assert.equal(ctx.tables.userShows[0].watchedEpisodesCount, 51);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
  await shows.toggleEpisodeWatched._handler(ctx, {
    show: { ...show, totalSeasons: 1 }, season: 2, episode: 1, action: "toggle",
  });
  assert.equal(ctx.tables.shows[0].totalSeasons, 2);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
});

test("timed nightly release survives an early detail refresh and publishes once with fresh viewer progress", async t => {
  const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, nightly, refresh } = fixture(t, { provider: 51, total: 51 });
  const { tables } = ctx;
  const show = tables.shows[0];
  Object.assign(show, { tvmazeId: 12, totalEpisodes: 51 });
  const now = Date.now();
  const at = now + 3_600_000;
  const jobs = [];
  ctx.scheduler = { runAt: async (time, fn, args) => jobs.push([time, getFunctionName(fn), args]) };
  const overrides = { timedReleaseAt: at, totalEpisodes: 51, releaseState: "upcoming",
    providerIds: { tmdbId: 42, tvmazeId: 12 }, expectedShowVersion: showRefreshVersion(show),
    nextScheduled: { seasonNumber: 1, episodeNumber: 51, airDate: new Date(at).toISOString(), airTimestamp: at } };
  await nightly(50, now, overrides);
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].slice(0, 2), [at, "scheduleConfidence:publishTimedEpisode"]);
  assert.equal((await refresh()).reason, "superseded");
  assert.equal(tables.shows[0].releasedEpisodes, 50);
  assert.equal(tables.userShows[0].status, "completed");
  const fire = () => publishTimedEpisode._handler(ctx, jobs[0][2]);
  await fire();
  assert.equal(tables.shows[0].releasedEpisodes, 50);
  const row = tables.userShows[0];
  tables.userShows.push({ ...row, _id: "early", userId: "early", watchedEpisodesCount: 51 },
    { ...row, _id: "manual", userId: "manual", status: "paused" },
    { ...row, _id: "auto", userId: "auto", status: "paused", autoPausedAt: now - day });
  t.mock.method(Date, "now", () => at);
  await fire();
  assert.equal(show.releasedEpisodes, 51);
  assert.equal(show.timedReleaseAt, undefined);
  assert.deepEqual(tables.userShows.map(r => r.status), ["watching", "completed", "paused", "watching"]);
  assert.equal(row.newEpisodeSignalAt, at);
  assert.equal((await home(ctx))[0].remainingEpisodes, 1);
  const after = structuredClone(tables);
  await fire();
  assert.deepEqual(tables, after);
});

test("a verified return next week keeps a shared caught-up viewer watching during a stale terminal status", async t => {
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, nightly } = fixture(t);
  const now = Date.parse("2026-12-26T00:00:00Z"), at = now + 7 * 86400000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
  Object.assign(show, { tvmazeId: 12, status: "ended" });
  Object.assign(viewer, { status: "watching", watchingWithOthers: true, watchingWithNames: ["A"] });
  ctx.tables.userShows.push({ ...viewer, _id: "lag", userId: "lag", watchedEpisodesCount: 48 });
  await nightly(50, now, { expectedShowVersion: showRefreshVersion(show), totalEpisodes: 51,
    providerIds: { tmdbId: 42, tvmazeId: 12 }, releaseState: "available_now",
    nextScheduled: { seasonNumber: 2, episodeNumber: 1, airDate: new Date(at).toISOString(), airTimestamp: at } });
  assert.equal(viewer.status, "watching");
  assert.equal(viewer.watchingWithOthers, true);
  assert.equal(ctx.tables.feedProjections.find(p => p.userId === "u").remainingEpisodes, 0);
});

test("a newer schedule invalidates a pending release, even when the total stays the same", async t => {
  const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, nightly } = fixture(t);
  const show = ctx.tables.shows[0];
  Object.assign(show, { tvmazeId: 12, totalEpisodes: 51 });
  const now = Date.now();
  const at = now + 3600000;
  const jobs = [];
  ctx.scheduler = { runAt: async (_, fn, args) => jobs.push(args) };
  for (const time of [at, at + 3600000]) {
    await nightly(50, now, { timedReleaseAt: time, totalEpisodes: 51, releaseState: "upcoming",
      providerIds: { tmdbId: 42, tvmazeId: 12 }, expectedShowVersion: showRefreshVersion(show),
      nextScheduled: { seasonNumber: 1, episodeNumber: 51, airDate: new Date(time).toISOString(), airTimestamp: time } });
  }
  t.mock.method(Date, "now", () => at + 3600000);
  await publishTimedEpisode._handler(ctx, jobs[0]);
  assert.equal(show.releasedEpisodes, 50);
  await nightly(50, Date.now(), { totalEpisodes: 51, releaseState: "upcoming" });
  await publishTimedEpisode._handler(ctx, jobs[1]);
  assert.equal(show.releasedEpisodes, 50);
  assert.equal(ctx.tables.userShows[0].status, "completed");
});

test("a blank season cannot disarm a confirmed slot and a postponement can move it past another episode", async t => {
  const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, nightly, refresh, fetch } = fixture(t);
  const show = ctx.tables.shows[0];
  Object.assign(show, { totalEpisodes: 51, tvmazeId: 12 });
  const at = Date.parse("2027-01-16T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: at - 3600000 });
  const jobs = [];
  ctx.scheduler = { runAt: async (_, fn, args) => jobs.push(args) };
  await nightly(50, Date.now(), { expectedShowVersion: showRefreshVersion(show),
    providerIds: { tmdbId: 42, tvmazeId: 12 }, totalEpisodes: 51, timedReleaseAt: at,
    releaseState: "upcoming", latestReleased: undefined,
    nextScheduled: { seasonNumber: 1, episodeNumber: 51, airTimestamp: at, airDate: new Date(at).toISOString() } });
  let date = null, empty = false;
  fetch.mock.mockImplementation(async url => {
    if (new URL(url).pathname.endsWith("/season/1")) return Response.json({ season_number: 1,
      episodes: empty ? [] : Array.from({ length: 52 }, (_, i) => ({ season_number: 1, episode_number: i + 1,
        air_date: i === 50 ? date : i === 51 ? "2027-01-19" : "2025-01-01" })) });
    return Response.json({ id: 42, name: "Mystery", status: "Returning Series", number_of_episodes: 52,
      number_of_seasons: 1, episode_run_time: [30], seasons: [{ season_number: 1, episode_count: 52 }] });
  });
  assert.equal((await refresh()).reason, "superseded");
  assert.equal(show.timedReleaseAt, at);
  empty = true;
  assert.equal((await refresh()).reason, "superseded");
  assert.equal(show.releasedEpisodes, 50);
  assert.equal(show.timedReleaseAt, at);
  empty = false;
  date = "2027-01-23";
  const projection = ctx.tables.feedProjections[0];
  const event = { _id: "event", userId: "u", showId: "s", userShowId: "us", feedProjectionId: projection._id,
    routeId: "tmdb:tv:42", mediaType: "tv", sourceMediaType: "tv", sourceMatchesTracked: true,
    date: "2027-01-16", showTitle: "Mystery", seasonNumber: 1, episodeNumber: 51, tmdbId: 42, tvmazeId: 12,
    airDate: new Date(at).toISOString(), airtimeMs: at, matchConfidence: "direct_id" };
  ctx.tables.userScheduleEvents = [event, { ...event, _id: "other", showId: "other", userId: "another" }];
  ctx.tables.userScheduleProjectionWindows = [{ userId: "u", updatedAt: at, projectionUpdatedAt: at,
    scheduleStartDate: "2027-01-01", scheduleEndDate: "2027-01-31" }];
  const days = { startDate: event.date, endDate: event.date };
  const counts = () => scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx, days);
  assert.equal((await counts())[0].unavailableCount, 1);
  assert.equal((await refresh()).reason, "ok");
  assert.equal(show.timedReleaseAt, undefined);
  t.mock.timers.setTime(at);
  await publishTimedEpisode._handler(ctx, jobs[0]);
  assert.equal(show.releasedEpisodes, 50);
  const held = await shows.getUserShowTracking._handler(ctx, { mediaType: "tv", tmdbId: 42 });
  assert.equal(held.airtimes.postponed[0].date, Date.parse("2027-01-23"));
  const payload = { title: "Mystery", mediaType: "tv", tmdbId: 42, lastUpdated: 1 };
  const stale = { show: payload, episodes: [{ season: 1, episode: 51 }] };
  await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx, stale), /not aired/);
  await assert.rejects(shows.toggleEpisodeWatched._handler(ctx, {
    show: payload, season: 1, episode: 51, action: "toggle", watched: true,
  }), /not aired/);
  assert.equal(ctx.tables.watchedEpisodes.length, 50);
  for (const projected of [true, false]) {
    if (!projected) ctx.tables.userScheduleProjectionWindows = [];
    assert.deepEqual(await counts(), []);
    assert.deepEqual(await scheduleQueries.getTodayScheduledWatchlistFeed._handler(ctx, { date: event.date }), []);
    assert.deepEqual(await scheduleQueries.getUpcomingSchedule._handler(ctx, days), []);
  }
  assert.deepEqual(ctx.tables.userScheduleEvents.map(e => e._id), ["other"]);
  t.mock.timers.setTime(Date.parse("2027-01-23T10:00Z"));
  assert.equal((await shows.batchMarkEpisodesWatched._handler(ctx, stale)).addedCount, 1);
});

for (const shared of [true, false]) {
  test("undo, rewatch and partial catch-up amid unrelated future rows, shared = " + shared, async t => {
    const { ctx } = fixture(t);
    const now = Date.parse("2026-12-26T03:00Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    Object.assign(ctx.tables.shows[0], { totalEpisodes: 56, totalSeasons: 1, tvmazeId: 12 });
    const viewer = ctx.tables.userShows[0];
    Object.assign(viewer, { status: "watching", watchingWithOthers: shared, watchedEpisodeRanges: "[[1,1,50]]" });
    const counts = { availableCount: 0, futureCount: 6, unavailableCount: 6 };
    const show = { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: now };
    async function check(left) {
      const query = shared ? shows.getHomeWatchingWithOthersFeed : shows.getHomeActiveFeed;
      const [item] = await query._handler(ctx, { limit: 24 });
      const visible = shared ? shouldShowWatchingWithOthersItem : shouldShowActiveWatchlistItem;
      for (const mode of ["same_day", "after_airtime"]) {
        assert.equal(!!item && visible(item, counts, mode), left > 0);
      }
      assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, left);
      if (left) assert.equal(item.watchingWithOthers, shared);
      assert.equal(ctx.tables.shows[0].releasedEpisodes, 50);
    }
    const edit = (episode, watched) => {
      t.mock.timers.tick(2000);
      return shows.toggleEpisodeWatched._handler(ctx, { show, season: 1, episode, watched,
        action: watched === undefined ? "rewatch" : "toggle" });
    };
    await edit(50, false);
    await check(1);
    await edit(2);
    await check(1);
    await shows.unmarkEpisodesWatchedFrom._handler(ctx, { show, season: 1, episode: 47 });
    await check(4);
    await shows.batchMarkEpisodesWatched._handler(ctx, {
      show, episodes: [47, 48].map(episode => ({ season: 1, episode })),
    });
    await check(2);
    await edit(49, true);
    await check(1);
    await edit(50, true);
    await check(0);
  });
}

test("a user undo cannot turn a future or synthetic watch into an available release", async t => {
  const { ctx } = fixture(t);
  const now = Date.parse("2026-12-26T03:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  Object.assign(ctx.tables.shows[0], { totalEpisodes: 51, tvmazeId: 12 });
  const viewer = ctx.tables.userShows[0];
  Object.assign(viewer, { status: "watching", watchedEpisodeRanges: "[[1,1,50]]" });
  ctx.tables.userScheduleEvents = [{ date: "2027-01-20", userId: "u", userShowId: "us", showId: "s",
    routeId: "tmdb:tv:42", tmdbId: 42, seasonNumber: 1, episodeNumber: 50, airDate: "2027-01-20" }];
  await shows.toggleEpisodeWatched._handler(ctx, {
    show: { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: now },
    season: 1, episode: 50, watched: false, action: "toggle",
  });
  assert.equal(viewer.newEpisodeSignalAt, undefined);
  const [item] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
  assert.equal(shouldShowActiveWatchlistItem(item, {
    availableCount: 0, futureCount: 1, unavailableCount: 1,
  }, "after_airtime"), false);
});

test("editing one old watch cannot reactivate a manual pause, a dropped title or a saved title", async t => {
  const { ctx } = fixture(t);
  const viewer = ctx.tables.userShows[0];
  for (const [i, status] of ["paused", "dropped", "plan_to_watch"].entries()) {
    viewer.status = status;
    await shows.toggleEpisodeWatched._handler(ctx, { show: { tmdbId: 42, title: "Mystery",
      mediaType: "tv", lastUpdated: 2 }, season: 1, episode: 50 - i, action: "toggle", watched: false });
    assert.equal(viewer.status, status);
    assert.equal(viewer.newEpisodeSignalAt, undefined);
    assert.equal((await shows.getHomeActiveFeed._handler(ctx, { limit: 24 })).length, 0);
  }
});

test("one early watch cannot consume an older unwatched slot or change another viewer's release", async t => {
  const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, nightly } = fixture(t, { initial: 51 });
  const { shows: titles, userShows, watchedEpisodes } = ctx.tables;
  const show = titles[0];
  Object.assign(show, { totalEpisodes: 52, tvmazeId: 12 });
  userShows[0].status = "watching";
  userShows.push({ ...userShows[0], userId: "other", _id: "other", watchedEpisodesCount: 51 });
  const time = Date.parse("2027-01-14T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: time - 3600000 });
  const jobs = [];
  ctx.scheduler = { runAt: async (_, fn, args) => jobs.push(args), runAfter: async () => {} };
  ctx.tables.userAnimeHomeSettings = [{ userId: "u", watchlistAirtimeMode: "after_airtime" }];
  const slot = { seasonNumber: 1, episodeNumber: 52, airDate: new Date(time).toISOString(), airTimestamp: time };
  await nightly(51, Date.now(), { expectedShowVersion: showRefreshVersion(show),
    providerIds: { tmdbId: 42, tvmazeId: 12 }, totalEpisodes: 52, nextScheduled: slot,
    timedReleaseAt: time, releaseState: "upcoming", latestReleased: undefined });
  const tracking = () => shows.getUserShowTracking._handler(ctx, { tmdbId: 42, mediaType: "tv" });
  assert.deepEqual((await tracking()).airtimes?.slots, [{ season: 1, episode: 52, at: time }]);
  assert.equal((await tracking()).airtimes.afterAirtime, true);
  const args = { show: { mediaType: "tv", title: "Mystery", tmdbId: 42, lastUpdated: Date.now() },
    season: 1, episode: 52, watched: true, action: "toggle", confirmedEarlyAt: time };
  const toggle = overrides => shows.toggleEpisodeWatched._handler(ctx, { ...args, ...overrides });
  await assert.rejects(toggle({ episode: 53 }), /schedule changed/);
  await assert.rejects(toggle({ confirmedEarlyAt: time + 1 }), /schedule changed/);
  await toggle({});
  await toggle({});
  const projection = () => ctx.tables.feedProjections.find(p => p.userId === "u");
  assert.equal(watchedEpisodes.length, 51);
  assert.equal(watchedEpisodes.at(-1).confirmedEarlyAt, time);
  assert.equal(watchedEpisodes.some(e => e.episode === 51), false);
  assert.equal(userShows[0].watchedEpisodesCount, 51);
  assert.equal(projection().watchedEpisodesCount, 50);
  assert.equal(projection().remainingEpisodes, 1);
  const exported = await exportTrackedLibrary._handler(ctx, { importToken: "fixture",
    paginationOpts: { cursor: null, numItems: 10 } });
  assert.equal(exported.page.find(p => p.userId === "u").watchedEpisodeAnchors.some(e => e.episode === 52), false);
  await toggle({ watched: false, confirmedEarlyAt: undefined });
  assert.equal(userShows[0].earlyWatches, undefined);
  await toggle({});
  const history = structuredClone(watchedEpisodes);
  t.mock.timers.setTime(time);
  await publishTimedEpisode._handler(ctx, jobs[0]);
  await publishTimedEpisode._handler(ctx, jobs[0]);
  assert.equal(projection().watchedEpisodesCount, 51);
  assert.equal(projection().remainingEpisodes, 1);
  assert.equal(ctx.tables.feedProjections.find(f => f.userId === "other").remainingEpisodes, 1);
  assert.deepEqual(watchedEpisodes, history);
  await toggle({ episode: 51, confirmedEarlyAt: undefined });
  assert.equal(projection().remainingEpisodes, 0);
});

for (const adjustment of [-3600000, 3600000]) {
  test("an early watch follows the verified time without displacing an older gap, adjustment " + adjustment, async t => {
    const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, nightly } = fixture(t, { initial: 51 });
    const show = ctx.tables.shows[0];
    Object.assign(show, { totalEpisodes: 52, tvmazeId: 12 });
    ctx.tables.userShows[0].status = "watching";
    const at = Date.parse("2027-01-14T12:00:00Z"), shifted = at + adjustment;
    t.mock.timers.enable({ apis: ["Date"], now: at - 3 * 3600000 });
    const timers = [];
    ctx.scheduler = { runAt: async (time, ref, args) => timers.push(args), runAfter: async () => {} };
    const arm = time => nightly(51, Date.now(), { expectedShowVersion: showRefreshVersion(show),
      providerIds: { tmdbId: 42, tvmazeId: 12 }, totalEpisodes: 52, timedReleaseAt: time,
      latestReleased: undefined, releaseState: "upcoming",
      nextScheduled: { seasonNumber: 1, episodeNumber: 52, airDate: new Date(time).toISOString(), airTimestamp: time } });
    await arm(at);
    const input = { mediaType: "tv", title: "Mystery", tmdbId: 42, lastUpdated: Date.now() };
    await shows.toggleEpisodeWatched._handler(ctx, { show: input, season: 1, episode: 52,
      watched: true, action: "toggle", confirmedEarlyAt: at });
    const source = structuredClone(ctx.tables.watchedEpisodes.at(-1));
    await arm(shifted);
    assert.equal(ctx.tables.userShows[0].earlyWatches[0].at, shifted);
    t.mock.timers.setTime(shifted - 1);
    await shows.toggleEpisodeWatched._handler(ctx, { show: input, season: 1, episode: 2, action: "rewatch" });
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
    assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 50);
    t.mock.timers.setTime(shifted);
    await publishTimedEpisode._handler(ctx, timers[1]);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
    assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 51);
    t.mock.timers.setTime(Math.max(shifted, at));
    await publishTimedEpisode._handler(ctx, timers[0]);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
    assert.deepEqual(ctx.tables.watchedEpisodes.at(-1), source);
  });
}

for (const method of ["batchMarkEpisodesWatched", "batchRewatchEpisodes", "markSeasonWatched"]) {
  test(method + " rolls back stale single taps and mixed catch-up batches without losing old marks", async t => {
    const { ctx } = fixture(t, { initial: 51 });
    const { watchedEpisodes } = ctx.tables;
    const now = Date.parse("2026-12-26T03:00:00Z"), at = now + 3600000;
    t.mock.timers.enable({ apis: ["Date"], now });
    Object.assign(ctx.tables.shows[0], { tvmazeId: 12, timedReleaseAt: at, totalEpisodes: 52 });
    const args = { show: { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: now } };
    ctx.tables.scheduleCache = [{ _id: "cache", mediaType: "tv", date: "2026-12-26",
      episodes: JSON.stringify([{ showId: "tvmaze:12", episode: { seasonNumber: 1, episodeNumber: 52,
        airDate: new Date(at).toISOString() } }]) }];
    const mark = ns => shows[method]._handler(ctx, { ...args, ...(method === "markSeasonWatched" ? {
      season: 1, episodes: ns.map(episode => ({ episode })),
    } : { episodes: ns.map(episode => ({ season: 1, episode })) }) });
    const original = structuredClone(watchedEpisodes);
    await assert.rejects(mark([52]), /not aired/);
    assert.deepEqual(watchedEpisodes, original);
    await assert.rejects(mark([51, 52]), /not aired/);
    assert.deepEqual(watchedEpisodes, original);
    await mark([51]);
    assert.deepEqual(watchedEpisodes.slice(0, 50), original);
    assert.deepEqual(watchedEpisodes.slice(50).map(e => e.episode), [51]);
    t.mock.timers.setTime(at);
    await mark([52]);
    assert.deepEqual(watchedEpisodes.slice(50).map(e => e.episode), [51, 52]);
  });
}

test("a one-episode bulk action respects a direct calendar match even before the timer is armed", async t => {
  const { ctx } = fixture(t);
  const now = Date.parse("2026-12-26T03:00:00Z"), at = now + 3600000;
  t.mock.timers.enable({ apis: ["Date"], now });
  Object.assign(ctx.tables.shows[0], { tvmazeId: 12, totalEpisodes: 51 });
  const row = { userShowId: "us", showId: "s", userId: "u", routeId: "tmdb:tv:42", mediaType: "tv",
    date: "2026-12-26", sourceMediaType: "tv", seasonNumber: 1, episodeNumber: 51,
    airDate: new Date(at).toISOString(), airtimeMs: at,
    matchConfidence: "direct_id", sourceMatchesTracked: true, tmdbId: 42, tvmazeId: 12 };
  ctx.tables.userScheduleEvents = [row];
  const args = { show: { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: now },
    episodes: [{ season: 1, episode: 51 }] };
  const original = structuredClone(ctx.tables.watchedEpisodes);
  for (const method of ["batchMarkEpisodesWatched", "batchRewatchEpisodes"]) {
    await assert.rejects(shows[method]._handler(ctx, args), /not aired/);
    assert.deepEqual(ctx.tables.watchedEpisodes, original);
  }
  const tracking = () => shows.getUserShowTracking._handler(ctx, { tmdbId: 42, mediaType: "tv" });
  for (const change of [{ userId: "other" }, { showId: "other" }, { userShowId: "other" },
    { tvmazeId: 13 }, { tmdbId: 43 }, { airDate: row.date }, { airtimeMs: at + 1 },
    { sourceMatchesTracked: false }, { sourceMediaType: "anime" }, { matchConfidence: "fuzzy" }]) {
    ctx.tables.userScheduleEvents = [{ ...row, ...change }];
    assert.equal((await tracking()).airtimes, null);
  }
  ctx.tables.userScheduleEvents = [row, { ...row, airDate: new Date(at + 1).toISOString(), airtimeMs: at + 1 }];
  assert.equal((await tracking()).airtimes, null);
  ctx.tables.userScheduleEvents = [row];
  t.mock.timers.setTime(at);
  assert.equal((await shows.batchMarkEpisodesWatched._handler(ctx, args)).addedCount, 1);
});

test("a new viewer cannot bulk-watch a pending ten-episode batch sorted by its string keys", async t => {
  const { ctx } = fixture(t);
  const now = Date.parse("2026-12-26T03:00:00Z"), at = now + 3600000;
  t.mock.timers.enable({ apis: ["Date"], now });
  ctx.tables.userShows = [];
  ctx.tables.watchedEpisodes = [];
  Object.assign(ctx.tables.shows[0], { tvmazeId: 12, timedReleaseAt: at, timedReleaseCount: 10, totalEpisodes: 60 });
  const numbers = [1, 10, 2, 3, 4, 5, 6, 7, 8, 9];
  ctx.tables.scheduleCache = [{ mediaType: "tv", date: "2026-12-26", episodes: JSON.stringify(numbers.map(n =>
    ({ showId: "tvmaze:12", episode: { seasonNumber: 2, episodeNumber: n, airDate: new Date(at).toISOString() } }))) }];
  const args = { show: { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: now },
    season: 2, episodes: numbers.map(episode => ({ episode })) };
  const tracking = await shows.getUserShowTracking._handler(ctx, { tmdbId: 42, mediaType: "tv" });
  assert.equal(tracking.inWatchlist, false);
  assert.deepEqual(tracking.airtimes.slots.map(s => s.episode), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  await assert.rejects(shows.markSeasonWatched._handler(ctx, args), /not aired/);
  await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx, {
    show: args.show, episodes: [{ season: 2, episode: 1 }],
  }), /not aired/);
  assert.deepEqual(ctx.tables.watchedEpisodes, []);
  assert.deepEqual(ctx.tables.userShows, []);
  await shows.toggleEpisodeWatched._handler(ctx, { show: args.show, season: 2, episode: 1,
    action: "toggle", watched: true, confirmedEarlyAt: at });
  assert.equal(ctx.tables.watchedEpisodes.length, 1);
  assert.equal(ctx.tables.watchedEpisodes[0].confirmedEarlyAt, at);
  assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 0);
});

for (const method of ["unmarkSeasonWatched", "unmarkEpisodesWatchedFrom", "clearShowWatched"]) {
  test(method + " preserves a confirmed early watch, including its history, until airtime", async t => {
    const { ctx } = fixture(t);
    const now = Date.parse("2026-12-26T03:00:00Z"), at = now + 3600000;
    t.mock.timers.enable({ apis: ["Date"], now });
    Object.assign(ctx.tables.shows[0], { tvmazeId: 12, timedReleaseAt: at, totalEpisodes: 51 });
    ctx.tables.scheduleCache = [{ mediaType: "tv", date: "2026-12-26", episodes: JSON.stringify([
      { showId: "tvmaze:12", episode: { seasonNumber: 1, episodeNumber: 51, airDate: new Date(at).toISOString() } },
    ]) }];
    const show = { tmdbId: 42, mediaType: "tv", title: "Mystery", lastUpdated: now };
    await shows.toggleEpisodeWatched._handler(ctx, { show, season: 1, episode: 51,
      action: "toggle", watched: true, confirmedEarlyAt: at });
    const early = structuredClone(ctx.tables.watchedEpisodes.at(-1));
    const clear = () => shows[method]._handler(ctx, { show,
      ...(method === "clearShowWatched" ? {} : { season: 1 }),
      ...(method === "unmarkEpisodesWatchedFrom" ? { episode: 1 } : {}) });
    assert.equal((await clear()).removedCount, 50);
    assert.deepEqual(ctx.tables.watchedEpisodes, [early]);
    assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 0);
    assert.equal((await clear()).removedCount, 0);
    t.mock.timers.setTime(at);
    assert.equal((await clear()).removedCount, 1);
    assert.deepEqual(ctx.tables.watchedEpisodes, []);
  });
}

test("a stale widget and a legacy range cannot mark an episode before its revised time", async t => {
  const { ctx } = fixture(t, { initial: 51 });
  const now = Date.parse("2026-12-26T03:00:00Z"), at = now + 3600000;
  t.mock.timers.enable({ apis: ["Date"], now });
  ctx.tables.authSessions = [{ _id: "session", userId: "u", expirationTime: at + 60000 }];
  Object.assign(ctx.tables.userShows[0], { status: "watching" });
  Object.assign(ctx.tables.shows[0], { tvmazeId: 12, timedReleaseAt: at, totalEpisodes: 52 });
  ctx.tables.scheduleCache = [{ mediaType: "tv", date: "2026-12-26", episodes: JSON.stringify([
    { showId: "tvmaze:12", episode: { seasonNumber: 1, episodeNumber: 52, airDate: new Date(at).toISOString() } },
  ]) }];
  const slot = { season: 1, episode: 52 };
  const mark = (position, following = []) => shows.markWatchlistWidgetEpisode._handler(ctx, {
    userId: "u", sessionId: "session", routeId: "tmdb:tv:42", position, following, expiresAt: at + 30000,
  });
  assert.deepEqual(await mark({ season: 1, episode: 51 }, [slot]), { saved: true, next: null });
  assert.deepEqual(await mark(slot), { saved: false, next: null });
  const history = structuredClone(ctx.tables.watchedEpisodes);
  await assert.rejects(shows.batchMarkWatched._handler(ctx, {
    show: { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: now },
    upToSeason: 1, upToEpisode: 52,
  }), /not aired/);
  assert.deepEqual(ctx.tables.watchedEpisodes, history);
  t.mock.timers.setTime(at);
  assert.deepEqual(await mark(slot), { saved: true, next: null });
  assert.deepEqual(await mark(slot), { saved: true, next: null });
  assert.equal(ctx.tables.watchedEpisodes.length, 52);
});

test("an old full-season client cannot add the two Netflix placeholders to progress", async t => {
  const { ctx } = fixture(t, { initial: 8 });
  ctx.tables.watchedEpisodes.length = 8;
  const show = { mediaType: "tv", tmdbId: 108545, tvmazeId: 53277, imdbId: "tt13016388",
    title: "3 Body Problem", totalSeasons: 2, totalEpisodes: 14, releasedEpisodes: 14, lastUpdated: 100 };
  Object.assign(ctx.tables.shows[0], show);
  ctx.tables.userShows[0].watchedEpisodesCount = 8;
  const episodes = Array.from({ length: 8 }, (_, i) => ({ episode: i + 1 }));
  await assert.rejects(shows.markSeasonWatched._handler(ctx, { show, season: 2, episodes }), /list has changed/);
  await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx, {
    show, episodes: [{ season: 2, episode: 7 }],
  }), /list has changed/);
  assert.equal(ctx.tables.watchedEpisodes.length, 8);
  const result = await shows.markSeasonWatched._handler(ctx, { show, season: 2, episodes: episodes.slice(0, 6) });
  assert.equal(result.addedCount, 6);
  assert.equal(result.watchedEpisodes, 14);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
  ctx.tables.shows[0].totalEpisodes = 16;
  assert.equal((await shows.markSeasonWatched._handler(ctx, { show, season: 2, episodes })).addedCount, 2);
});

test("a verified season publishes once at airtime, with current progress and no early resume", async t => {
  const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, nightly, refresh } = fixture(t, { provider: 60 });
  const { shows, userShows, feedProjections } = ctx.tables;
  const show = shows[0];
  Object.assign(show, { tvmazeId: 12, totalEpisodes: 60 });
  const now = Date.now(), at = now + 3600000;
  const jobs = [];
  ctx.scheduler = { runAt: async (time, fn, args) => jobs.push(args) };
  const episodes = Array.from({ length: 10 }, (_, i) => ({ seasonNumber: 6, episodeNumber: i + 1,
    airDate: new Date(at).toISOString(), airTimestamp: at }));
  const schedule = (rows = episodes) => nightly(50, now, {
    providerIds: { tmdbId: 42, tvmazeId: 12 }, expectedShowVersion: showRefreshVersion(show),
    timedReleaseAt: at, timedReleaseCount: 10, totalEpisodes: 60, releaseState: "upcoming",
    latestReleased: undefined, nextScheduled: rows[0], upcomingEpisodes: rows,
  });
  const paused = { ...userShows[0], userId: "auto", _id: "auto", status: "paused",
    watchedEpisodesCount: 20, autoPausedAt: now - day };
  userShows.push(paused, { ...paused, userId: "manual", _id: "manual", autoPausedAt: undefined });
  for (const rows of [episodes.slice(0, 9), [...episodes.slice(0, 9), episodes[0]],
    [...episodes.slice(0, 9), { ...episodes[9], airTimestamp: at + 1000 }]]) {
    assert.deepEqual((await schedule(rows)).supersededShowIds, ["s"]);
  }
  assert.equal(jobs.length, 0);
  await schedule();
  await schedule();
  assert.equal(jobs.length, 1);
  assert.equal((await refresh()).reason, "superseded");
  const fire = () => publishTimedEpisode._handler(ctx, jobs[0]);
  await fire();
  assert.equal(show.releasedEpisodes, 50);
  assert.deepEqual(userShows.map(r => r.status), ["completed", "paused", "paused"]);
  assert.ok(userShows.every(r => !r.newEpisodeSignalAt));
  paused.watchedEpisodesCount++;
  t.mock.method(Date, "now", () => at);
  await fire();
  assert.equal(show.releasedEpisodes, 60);
  assert.equal(show.timedReleaseCount, undefined);
  assert.deepEqual(userShows.map(r => r.status), ["watching", "watching", "paused"]);
  assert.equal((await home(ctx))[0].remainingEpisodes, 10);
  assert.equal(feedProjections.find(p => p.userId === "auto").remainingEpisodes, 39);
  assert.equal(paused.newEpisodeSignalAt, at);
  const after = structuredClone(ctx.tables);
  await fire();
  assert.deepEqual(ctx.tables, after);
  await nightly(60, at + day, { latestReleased: episodes[9], releasedBatch: episodes,
    providerIds: { tmdbId: 42, tvmazeId: 12 }, expectedShowVersion: showRefreshVersion(show) });
  assert.equal(JSON.parse(ctx.tables.scheduleCache[0].episodes).length, 10);
  assert.deepEqual(ctx.tables.userShows, after.userShows);
});

test("tracking metadata enrichment before airtime does not cancel a scheduled full-season drop", async t => {
  const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const { ctx, nightly } = fixture(t, { initial: 10, total: 20, provider: 20 });
  const { shows: showRows, userShows, feedProjections } = ctx.tables;
  const show = showRows[0];
  Object.assign(show, { tvmazeId: 12, totalSeasons: 1, totalEpisodes: 20, releasedEpisodes: 10 });
  ctx.tables.watchedEpisodes.splice(10);
  userShows[0].watchedEpisodesCount = 10;
  userShows[0].status = "completed";
  const now = Date.now(), at = now + 3_600_000;
  const autoPaused = {
    ...userShows[0], _id: "auto", userId: "auto", status: "paused",
    watchedEpisodesCount: 9, autoPausedAt: now - day,
  };
  const manualPaused = {
    ...userShows[0], _id: "manual", userId: "manual", status: "paused",
    watchedEpisodesCount: 9, autoPausedAt: undefined,
  };
  userShows.push(autoPaused, manualPaused);

  const jobs = [];
  ctx.scheduler = { runAt: async (_time, _fn, args) => jobs.push(args) };
  const episodes = Array.from({ length: 10 }, (_, i) => ({
    seasonNumber: 2, episodeNumber: i + 1,
    airDate: new Date(at).toISOString(), airTimestamp: at,
  }));
  await nightly(10, now, {
    providerIds: { tmdbId: 42, tvmazeId: 12 }, expectedShowVersion: showRefreshVersion(show),
    timedReleaseAt: at, timedReleaseCount: 10, totalEpisodes: 20, releaseState: "upcoming",
    latestReleased: undefined, nextScheduled: episodes[0], upcomingEpisodes: episodes,
  });
  assert.equal(jobs.length, 1);

  // Before airtime, a viewer favorites the show and watches an episode carrying fresh two-season metadata
  // and a previously missing IMDb ID.
  const clientShow = {
    title: "Mystery", mediaType: "tv", tmdbId: 42, imdbId: "tt20261228",
    status: "returning", totalEpisodes: 20, totalSeasons: 2, lastUpdated: now + 1000,
  };
  await shows.setFavoriteStatus._handler(ctx, { show: clientShow, isFavorite: true });
  await shows.toggleEpisodeWatched._handler(ctx, {
    show: clientShow, season: 1, episode: 1, action: "toggle", watched: false,
  });
  await shows.toggleEpisodeWatched._handler(ctx, {
    show: clientShow, season: 1, episode: 1, action: "toggle", watched: true,
  });
  assert.equal(show.totalSeasons, 2);
  assert.equal(show.imdbId, "tt20261228");
  assert.notEqual(showRefreshVersion(show), jobs[0].version);

  t.mock.method(Date, "now", () => at);
  await publishTimedEpisode._handler(ctx, jobs[0]);

  assert.equal(show.releasedEpisodes, 20);
  assert.equal(show.timedReleaseAt, undefined);
  assert.equal(show.timedReleaseCount, undefined);
  assert.deepEqual(userShows.map(r => r.status), ["watching", "watching", "paused"]);
  assert.equal(feedProjections.find(p => p.userId === "auto").remainingEpisodes, 11);
  assert.equal(feedProjections.find(p => p.userId === "u").remainingEpisodes, 10);

  // Replay must still be a no-op once published.
  const after = structuredClone(ctx.tables);
  await publishTimedEpisode._handler(ctx, jobs[0]);
  assert.deepEqual(ctx.tables, after);
});

test("timed release version compatibility rejects shrunk seasons, overwritten IDs, and rescheduled timers", async () => {
  const { isTimedReleaseVersionCompatible, showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const base = {
    lastUpdated: 100, releasedEpisodes: 10, totalEpisodes: 20, totalSeasons: 1,
    status: "returning", confirmedRelease: undefined, mediaType: "tv",
    tmdbId: 42, tvdbId: undefined, tvmazeId: 12, anilistId: undefined, malId: undefined, imdbId: undefined,
    timedReleaseAt: 5000, timedReleaseCount: 10,
  };
  const scheduled = showRefreshVersion(base);

  assert.equal(isTimedReleaseVersionCompatible(base, scheduled), true);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, totalSeasons: 2, imdbId: "tt123", tvdbId: 99 }, scheduled), true);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, totalSeasons: 0 }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, status: "ended" }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, totalEpisodes: 21 }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, releasedEpisodes: 11 }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, lastUpdated: 101 }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, timedReleaseAt: 6000 }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, timedReleaseCount: 8 }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible({ ...base, timedReleaseAt: undefined, timedReleaseCount: undefined }, scheduled), false);
  assert.equal(isTimedReleaseVersionCompatible(base, "not-json"), false);

  const withImdb = { ...base, imdbId: "tt111" };
  assert.equal(isTimedReleaseVersionCompatible({ ...withImdb, imdbId: "tt222" }, showRefreshVersion(withImdb)), false);
  const withoutStatus = { ...base, status: undefined };
  assert.equal(isTimedReleaseVersionCompatible({ ...withoutStatus, status: "returning" }, showRefreshVersion(withoutStatus)), true);
});

test("a detail refresh on broadcast day cannot release tomorrow's UTC listing early", async t => {
  const midnight = Date.parse("2027-01-14T00:00:00Z");
  const at = midnight + 25 * 3600000;
  t.mock.timers.enable({ apis: ["Date"], now: midnight });
  const { ctx, refresh, fetch } = fixture(t, { initial: 50, provider: 51 });
  const show = ctx.tables.shows[0];
  Object.assign(show, { tvmazeId: 12, totalEpisodes: 51 });
  const history = structuredClone(ctx.tables.watchedEpisodes);
  const event = { showId: "tvmaze:12", episode: { seasonNumber: 1, episodeNumber: 51,
    name: "Episode 51", airDate: new Date(at).toISOString() } };
  ctx.tables.scheduleCache = [{ _id: "bucket", date: "2027-01-15", mediaType: "tv",
    episodes: JSON.stringify([event]) }];
  fetch.mock.mockImplementation(async url => {
    if (new URL(url).pathname.endsWith("/season/1")) return Response.json({
      episodes: Array.from({ length: 51 }, (_, i) => ({ episode_number: i + 1,
        air_date: i === 50 ? "2027-01-14" : "2025-01-01" })) });
    return Response.json({ id: 42, name: "Mystery", status: "Returning Series",
      number_of_episodes: 51, seasons: [{ season_number: 1, episode_count: 51 }] });
  });
  for (const clock of [midnight, midnight + 2400000, at - 1]) {
    t.mock.timers.setTime(clock);
    assert.equal((await refresh()).reason, "superseded");
    assert.equal(show.releasedEpisodes, 50);
    assert.equal(ctx.tables.userShows[0].status, "completed");
  }
  t.mock.timers.setTime(at);
  assert.equal((await refresh()).refreshed, true);
  assert.equal(show.releasedEpisodes, 51);
  assert.deepEqual(history, ctx.tables.watchedEpisodes);
});

for (const [size, delayed] of [[1, 0], [6, 0], [6, 3], [6, 4]]) {
  test("opening Details after UTC midnight, before nightly sync, waits for the premiere of " + size + ", delayed " + delayed, async t => {
    const midnight = Date.parse("2027-01-14T00:00:00Z");
    const at = midnight + 12 * 3600000;
    t.mock.timers.enable({ apis: ["Date"], now: midnight + 1000 });
    const { ctx, refresh, fetch } = fixture(t);
    const show = ctx.tables.shows[0];
    Object.assign(show, { totalEpisodes: 50 + size, totalSeasons: 2, tvmazeId: 12 });
    const cache = { showId: "tvmaze:12", normalizedTitle: "mystery",
      episode: { seasonNumber: 2, episodeNumber: 1, airDate: new Date(at).toISOString() } };
    ctx.tables.scheduleCache = [{ _id: "listing", mediaType: "tv", date: "2027-01-14",
      episodes: JSON.stringify([cache]) }];
    fetch.mock.mockImplementation(async url => {
      const path = new URL(url).pathname;
      const seasons = [{ season_number: 1, episode_count: 50 }, { season_number: 2, episode_count: size }];
      const season = seasons.find(s => path.endsWith("/season/" + s.season_number));
      if (!season) return Response.json({ id: 42, name: "Mystery", status: "Returning Series",
        number_of_episodes: 50 + size, number_of_seasons: 2, episode_run_time: [40], seasons });
      return Response.json({ season_number: season.season_number,
        episodes: Array.from({ length: season.episode_count }, (_, i) => ({
          season_number: season.season_number, episode_number: i + 1,
          air_date: season.season_number === 1 ? "2021-12-01" : delayed && i + 1 === delayed
            ? "2027-01-21" : "2027-01-14" })) });
    });
    const before = structuredClone(ctx.tables.watchedEpisodes);
    const detail = await shows.getUserShowTracking._handler(ctx, { mediaType: "tv", tmdbId: 42 });
    assert.equal(detail.airtimes.slots[0].at, at);
    assert.equal(detail.airtimes.slots[0].episode, 1);
    const payload = { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: midnight };
    await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx, {
      show: payload, episodes: [{ season: 2, episode: size }],
    }), /not aired/);
    await assert.rejects(shows.toggleEpisodeWatched._handler(ctx,
      { show: payload, season: 2, episode: 1, action: "toggle", watched: true }), /not aired/);
    for (const when of [midnight + 1000, at - 1]) {
      t.mock.timers.setTime(when);
      assert.equal((await refresh()).reason, "superseded");
      assert.equal(show.releasedEpisodes, 50);
      assert.equal(ctx.tables.userShows[0].status, "completed");
    }
    t.mock.timers.setTime(at);
    assert.equal((await refresh()).reason, "ok");
    assert.equal(show.releasedEpisodes, 50 + size - Number(delayed > 0));
    assert.equal(ctx.tables.userShows[0].status, "watching");
    assert.deepEqual(ctx.tables.watchedEpisodes, before);
  });
}

for (const [moved, followUp] of [[[1]], [[3]], [[6]], [[1, 3]], [[1, 3], "rearm"], [[1, 3], "restore"],
  [[1, 3], "details-first"], [[1, 3], "later-calendar"], [[1, 3], "projected-nightly"], [[1, 3], "overnight"],
  [[1, 3], "moved-twice"]]) {
  test("moved batch members leave only the others due at noon, moved " + moved + (followUp ? " " + followUp : ""), async t => {
    const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const at = Date.parse("2027-01-14T12:00Z"), now = at - 3600000;
    t.mock.timers.enable({ apis: ["Date"], now });
    const { ctx, refresh, fetch, nightly } = fixture(t);
    const show = ctx.tables.shows[0];
    Object.assign(show, { totalEpisodes: 56, totalSeasons: 2, tvmazeId: 12 });
    const jobs = [];
    ctx.scheduler = { runAt: async (_, ref, args) => jobs.push(args), runAfter: async () => {} };
    const group = Array.from({ length: 6 }, (_, i) => ({ seasonNumber: 2, episodeNumber: i + 1,
      airDate: new Date(at).toISOString(), airTimestamp: at }));
    await nightly(50, now, { providerIds: { tmdbId: 42, tvmazeId: 12 }, expectedShowVersion: showRefreshVersion(show),
      timedReleaseAt: at, timedReleaseCount: 6, totalEpisodes: 56, releaseState: "upcoming", latestReleased: undefined,
      nextScheduled: group[0], upcomingEpisodes: group });
    fetch.mock.mockImplementation(async url => {
      const path = new URL(url).pathname;
      const seasons = [{ season_number: 1, episode_count: 50 }, { season_number: 2, episode_count: 6 }];
      const season = seasons.find(s => path.endsWith("/season/" + s.season_number));
      if (!season) return Response.json({ id: 42, name: "Mystery", status: "Returning Series",
        number_of_episodes: 56, number_of_seasons: 2, episode_run_time: [30], seasons });
      return Response.json({ season_number: season.season_number,
        episodes: Array.from({ length: season.episode_count }, (_, i) => ({
          season_number: season.season_number, episode_number: i + 1,
          air_date: season.season_number === 1 ? "2022-12-01" : followUp === "rearm" && i === 2 ? "2027-01-28" :
            moved.includes(i + 1) ? "2027-01-21" : "2027-01-14" })) });
    });
    await refresh();
    for (let i = 0; i < 2; i++) {
      const again = await shows.repairShowMetadataById._handler(ctx, { showId: "s", force: true });
      assert.equal(again.reason, "superseded");
    }
    assert.equal(show.releasedEpisodes, 50);
    const tracking = await shows.getUserShowTracking._handler(ctx, { mediaType: "tv", tmdbId: 42 });
    const retained = [1, 2, 3, 4, 5, 6].filter(n => !moved.includes(n));
    assert.deepEqual(tracking.airtimes.slots.map(s => s.episode).sort(), retained);
    assert.equal(jobs.length, 2);
    t.mock.timers.setTime(at);
    await publishTimedEpisode._handler(ctx, jobs[0]);
    assert.equal(show.releasedEpisodes, 50);
    await publishTimedEpisode._handler(ctx, jobs[1]);
    await publishTimedEpisode._handler(ctx, jobs[1]);
    assert.equal(show.releasedEpisodes, 50 + retained.length);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, retained.length);
    const [counts] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx,
      { startDate: "2027-01-14", endDate: "2027-01-14" });
    assert.equal(counts.availableCount, retained.length);
    const input = { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: at };
    const providerIds = { tmdbId: 42, tvmazeId: 12 };
    if (followUp === "rearm") {
      const next = at + 7 * 86400000;
      t.mock.timers.setTime(next - 3600000);
      await nightly(54, Date.now(), { expectedShowVersion: showRefreshVersion(show), providerIds,
        totalEpisodes: 56, timedReleaseAt: next, releaseState: "upcoming", latestReleased: undefined,
        nextScheduled: { ...group[0], airTimestamp: next, airDate: new Date(next).toISOString() } });
      assert.equal(show.timedReleaseAt, next);
      assert.deepEqual(show.postponedEpisodes.map(e => e.episode), [3]);
      const single = { show: input, season: 2, episode: 2, action: "toggle" };
      assert.equal((await shows.toggleEpisodeWatched._handler(ctx, { ...single, watched: true })).watched, true);
      assert.equal((await shows.toggleEpisodeWatched._handler(ctx, { ...single, watched: false })).watched, false);
    } else if (followUp === "restore") {
      for (const [n, count] of [[1, 55], [3, 56], [3, 56]]) {
        await nightly(count, Date.now(), { expectedShowVersion: showRefreshVersion(show), providerIds,
          totalEpisodes: 56, latestReleased: group[n - 1], scheduleCacheMaintenance: true });
        const [live] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx,
          { startDate: "2027-01-14", endDate: "2027-01-14" });
        assert.equal(live.availableCount, count - 50);
      }
      assert.equal(show.postponedEpisodes, undefined);
      // A direct move remains authoritative. Retaining the siblings must
      // never copy the same episode back onto its original day.
      const next = at + 7 * 86400000;
      await nightly(55, Date.now(), { expectedShowVersion: showRefreshVersion(show), providerIds,
        totalEpisodes: 56, latestReleased: group[5],
        nextScheduled: { ...group[3], airTimestamp: next, airDate: new Date(next).toISOString() } });
      const [sameDay] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx,
        { startDate: "2027-01-14", endDate: "2027-01-14" });
      assert.equal(sameDay.availableCount, 5);
      return;
    }
    for (const episode of moved) {
      await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx, {
        show: input, episodes: [{ season: 2, episode }],
      }), /not aired/);
    }
    const saved = await shows.markSeasonWatched._handler(ctx, {
      show: input, season: 2, episodes: retained.map(episode => ({ episode })),
    });
    assert.equal(saved.addedCount, retained.length);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
    if (["details-first", "later-calendar", "projected-nightly", "overnight", "moved-twice"].includes(followUp)) {
      const projection = ctx.tables.feedProjections[0];
      const projected = followUp !== "details-first";
      const post = projected ? at + 13 * 3600000 : at;
      const delayed = at + 7 * 86400000;
      const future = moved.map(n => {
        const time = n === 1 && followUp === "overnight" ? delayed + 14 * 3600000 :
          n === 1 && followUp === "moved-twice" ? delayed + 7 * 86400000 : delayed;
        return { ...group[n - 1], airTimestamp: time, airDate: new Date(time).toISOString() };
      });
      t.mock.timers.setTime(post);
      if (projected) {
        await nightly(54, post, { expectedShowVersion: showRefreshVersion(show), providerIds, totalEpisodes: 56,
          latestReleased: group[5], nextScheduled: future[0], upcomingEpisodes: future, scheduleCacheMaintenance: true });
      }
      ctx.tables.userScheduleProjectionWindows = [{ userId: "u", updatedAt: post, projectionUpdatedAt: post,
        scheduleStartDate: "2027-01-01", scheduleEndDate: "2027-01-31" }];
      ctx.tables.userScheduleEvents = projected ? future.map(e => ({
        _id: "future-" + e.episodeNumber, userId: "u", showId: "s", userShowId: "us", feedProjectionId: projection._id,
        routeId: "tmdb:tv:42", mediaType: "tv", sourceMediaType: "tv", sourceMatchesTracked: true,
        date: e.airDate.slice(0, 10), showTitle: "Mystery", seasonNumber: 2, episodeNumber: e.episodeNumber,
        tmdbId: 42, tvmazeId: 12, airDate: e.airDate, airtimeMs: e.airTimestamp, matchConfidence: "direct_id",
        projectionUpdatedAt: post,
      })) : [];
      if (followUp === "moved-twice") {
        const { indexScheduleCacheBucket } = await import("../convex/lib/scheduleCacheIndex.ts");
        const later = ctx.tables.scheduleCache.find(r => r.date === "2027-01-28");
        const other = { ...JSON.parse(later.episodes)[0], showId: "tvmaze:999", normalizedTitle: "other" };
        later.episodes = JSON.stringify([...JSON.parse(later.episodes), other]);
        for (const row of ctx.tables.scheduleCache) await indexScheduleCacheBucket(ctx, row._id, row);
        ctx.tables.scheduleCacheIndexState = [{ complete: true, version: 1 }];
        ctx.tables.userScheduleEvents.push({ ...ctx.tables.userScheduleEvents[0],
          _id: "other", showId: "other", userId: "different" });
      }
      t.mock.timers.setTime(post + 3600000);
      moved.shift(); // E1 restored, E3 still postponed.
      if (followUp === "projected-nightly") {
        await nightly(55, Date.now(), { expectedShowVersion: showRefreshVersion(show), providerIds, totalEpisodes: 56,
          latestReleased: group[5], releasedBatch: [group[0]], nextScheduled: future[1], scheduleCacheMaintenance: true });
      } else {
        assert.equal((await shows.repairShowMetadataById._handler(ctx, { showId: "s", force: true })).reason, "ok");
      }
      assert.equal(show.releasedEpisodes, 55);
      assert.equal(projection.remainingEpisodes, 1);
      const dates = { startDate: "2027-01-14", endDate: "2027-01-28" };
      for (const step of ["detail", "nightly", "fallback"]) {
        if (step === "nightly") {
          t.mock.timers.setTime(at + 86400000);
          await nightly(55, Date.now(), { expectedShowVersion: showRefreshVersion(show), providerIds,
            totalEpisodes: 56, latestReleased: group[5], nextScheduled: { ...group[2],
              airTimestamp: delayed, airDate: new Date(delayed).toISOString() } });
        }
        if (step === "fallback") ctx.tables.userScheduleProjectionWindows = [];
        if (projected) {
          assert.deepEqual(ctx.tables.userScheduleEvents.filter(e => e.showId === "s").map(e => e.episodeNumber), [3]);
          if (followUp === "moved-twice") {
            assert.ok(ctx.tables.userScheduleEvents.some(e => e._id === "other"));
            assert.ok(ctx.tables.scheduleCache.some(r => JSON.parse(r.episodes).some(e=>e.showId === "tvmaze:999")));
          }
          const futureRows = ctx.tables.scheduleCache.filter(r => r.date > dates.startDate)
            .flatMap(r => JSON.parse(r.episodes).filter(e => e.showId === "tvmaze:12"));
          assert.deepEqual(futureRows.map(r => r.episode.episodeNumber), [3]);
        }
        const [numbers] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx, dates);
        assert.equal(numbers?.availableCount, 1, step);
        const [title] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
        assert.equal(shouldShowActiveWatchlistItem(title, numbers, "after_airtime"), true);
        const day = await scheduleQueries.getUpcomingSchedule._handler(ctx, dates);
        assert.deepEqual(day.find(d => d.date === dates.startDate)?.episodes.map(e => e.episode.episodeNumber).sort(),
          [1, 2, 4, 5, 6], step);
      }
      assert.equal((await shows.batchMarkEpisodesWatched._handler(ctx,
        { show: input, episodes: [{ season: 2, episode: 1 }] })).addedCount, 1);
      assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
    }
    if (followUp === "rearm") {
      t.mock.timers.setTime(show.timedReleaseAt);
      await publishTimedEpisode._handler(ctx, jobs.at(-1));
      assert.equal(show.releasedEpisodes, 55);
      assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
      await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx, {
        show: input, episodes: [{ season: 2, episode: 3 }],
      }), /not aired/);
    }
  });
}

for (const early of [false, true]) {
  test("the actual nightly import can restore an earlier episode without restoring another, early " + early, async t => {
    const { DatabaseSync } = await import("node:sqlite");
    const { captureRun } = await import("./catalogue-capture.mjs");
    const worker = await import("./schedule-confidence.mjs");
    const shared = await import("./shared-catalogue.mjs");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const db = new DatabaseSync(":memory:");
    worker.initDb(db);
    t.after(() => db.close());
    const at = Date.parse("2027-01-14T12:00Z"), now = Date.parse("2027-01-15T00:22Z");
    const later = Date.parse("2027-01-21");
    t.mock.timers.enable({ apis: ["Date"], now });
    const { ctx, fetch, nightly } = fixture(t, { initial: 54 });
    const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
    const survivors = [2, 4, 5, 6];
    Object.assign(show, { tvmazeId: 12, totalSeasons: 2, totalEpisodes: 56,
      partialSeasonRelease: { season: 2, at, episodes: survivors },
      postponedEpisodes: [1, 3].map(episode => ({ season: 2, episode, originalAt: at, date: later })) });
    for (const episode of survivors.concat(early ? [1] : [])) ctx.tables.watchedEpisodes.push({
      _id: "v" + episode, userId: "u", showId: "s", season: 2, episode, watchedAt: at + 1,
      ...(episode === 1 ? { watchedAt: at - 1, confirmedEarlyAt: at } : {}),
    });
    Object.assign(viewer, { status: "watching", watchedEpisodesCount: early ? 55 : 54, lastWatchedAt: at + 1,
      watchedEpisodeRanges: early ? "[[1,1,50],[2,1,2],[2,4,6]]" : "[[1,1,50],[2,2,2],[2,4,6]]",
      earlyWatches: early ? [{ season: 2, episode: 1, at: later }] : undefined });
    ctx.tables.scheduleCache = [{ _id: "cache", mediaType: "tv", date: "2027-01-14", episodes: JSON.stringify(
      survivors.map(n => ({ showId: "tvmaze:12", normalizedTitle: "mystery",
        episode: { seasonNumber: 2, episodeNumber: n, airDate: new Date(at).toISOString() } }))) }];
    const history = structuredClone(ctx.tables.watchedEpisodes);
    const previous = structuredClone(ctx.tables);
    const older = await nightly(55, now, { providerIds: { tmdbId: 42, tvmazeId: 12 }, totalEpisodes: 56,
      expectedShowVersion: showRefreshVersion(show), scheduleCacheMaintenance: true,
      latestReleased: { seasonNumber: 2, episodeNumber: 6, airTimestamp: at, airDate: new Date(at).toISOString() } });
    assert.deepEqual(older.supersededShowIds, ["s"]);
    assert.deepEqual(ctx.tables, previous);
    await shows.refreshProjectionForUserShow._handler(ctx, { userShowId: viewer._id });
    const imported = await exportTrackedLibrary._handler(ctx, { importToken: "fixture",
      paginationOpts: { numItems: 40, cursor: null } });
    assert.equal(imported.page[0].postponedEpisodes.length, 2);
    assert.deepEqual(imported.page[0].partialSeasonRelease.episodes, survivors);
    worker.upsertLibraryItem(db, imported.page[0]);
    const seasons = [50,6].map((episode_count, i) => ({ season_number: i + 1, episode_count }));
    const episodes = seasons.flatMap(s => Array.from({ length: s.episode_count }, (_, i) => ({
      season_number: s.season_number, episode_number: i + 1, name: "Part " + (i + 1),
      air_date: s.season_number === 1 ? "2022-12-01" : i === 2 ? "2027-01-21" : "2027-01-14" })));
    fetch.mock.mockImplementation(async url => {
      const path = new URL(url).pathname;
      if (path.endsWith("/episodes")) return Response.json(episodes.map(e => ({
        season: e.season_number, number: e.episode_number, name: e.name, airdate: e.air_date,
        airstamp: e.air_date + "T12:00:00Z",
      })));
      if (path.includes("/season/")) return Response.json({ season_number: Number(path.at(-1)),
        episodes: episodes.filter(e => e.season_number === Number(path.at(-1))) });
      return Response.json({ id: 42, name: "Mystery", status: "Returning Series", number_of_episodes: 56,
        seasons, last_episode_to_air: episodes.at(-1), next_episode_to_air: episodes.at(-4) });
    });
    const result = await worker.reconcile(db, { nowMs: now, fetchProviders: true, capture: captureRun(), shared });
    assert.equal(result.realProviderErrors, 0);
    const deltas = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(row => JSON.parse(row.payload_json));
    assert.equal(deltas.length, 1);
    const [delta] = deltas;
    // Identical airtimes can tie. The restored E1 must travel even when
    // a different, already published episode is the "latest" fact.
    assert.ok(survivors.includes(delta.latestReleased.episodeNumber));
    assert.equal(delta.releasedEpisodes, 55);
    assert.deepEqual(delta.releasedBatch.map(e => e.episodeNumber), [1]);
    const applied = await applyReleaseDeltas._handler(ctx, { importToken: "fixture", generatedAt: now,
      runId: "reinstated", deltas });
    assert.deepEqual(applied.supersededShowIds, []);
    assert.deepEqual(show.postponedEpisodes.map(e => e.episode), [3]);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, early ? 0 : 1);
    assert.deepEqual(ctx.tables.watchedEpisodes, history);
    const args = { show: { tmdbId: 42, mediaType: "tv", title: "Mystery", lastUpdated: now } };
    await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx,
      { ...args, episodes: [{ season: 2, episode: 3 }] }), /not aired/);
    const marked = await shows.batchMarkEpisodesWatched._handler(ctx, { ...args, episodes: [{ season: 2, episode: 1 }] });
    assert.equal(marked.addedCount, early ? 0 : 1);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
  });
}

test("a new intermediate date does not lift the postponement at midnight before the nightly clock", async t => {
  const { ctx, refresh } = fixture(t, { provider: 51, total: 51, releaseDate: "2027-01-17" });
  const show = ctx.tables.shows[0];
  Object.assign(show, { tvmazeId: 12, totalEpisodes: 51, totalSeasons: 1, postponedEpisodes: [
    { season: 1, episode: 51, originalAt: Date.parse("2027-01-16T12:00Z"), date: Date.parse("2027-01-23") },
  ] });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-17T00:05Z") });
  assert.equal((await refresh()).reason, "superseded");
  assert.equal(show.releasedEpisodes, 50);
  assert.equal(show.postponedEpisodes.length, 1);
  t.mock.timers.setTime(Date.parse("2027-01-18T00:05Z"));
  await refresh();
  assert.equal(show.postponedEpisodes, undefined);
  assert.equal(show.releasedEpisodes, 51);
});

test("an early mark in a prior season or an out-of-order group cannot cover an aired gap", async () => {
  const { earlyCreditThreshold } = await import("../convex/lib/detailAirtimes.ts");
  const show = { totalSeasons: 2, totalEpisodes: 16, releasedEpisodes: 11 };
  const at = Date.parse("2027-01-21T20:00Z");
  const earlier = Array.from({ length: 10 }, (_, i) => i + 1);
  assert.equal(earlyCreditThreshold(show, 1, 10, at, [{ season: 1, episode: 10, at }], [10, 6], earlier), undefined);
  const slot = { season: 2, episode: 3, at };
  assert.equal(earlyCreditThreshold(show, 2, 3, at, [slot], [10, 6], [1, 2, 3, 4, 5]), undefined);
  assert.equal(earlyCreditThreshold(show, 2, 3, at, [slot], [10, 6], [1, 3]), undefined);
});

for (const through of ["nightly", "details", "unrelated", "unmatched", "stale", "conflict", "batch", "date only"]) {
  test("a corrected postponement releases only its own hold through " + through, async t => {
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, nightly, refresh } = fixture(t, { initial: 50, provider: 51, total: 52, releaseDate: "2027-01-16" });
    const show = ctx.tables.shows[0];
    const at = Date.parse("2027-01-16T12:00Z"), now = at + 3 * 86400000;
    t.mock.timers.enable({ apis: ["Date"], now });
    Object.assign(show, { tvmazeId: 12, totalSeasons: 1, totalEpisodes: 52, postponedEpisodes: [
      { season: 1, episode: 51, date: Date.parse("2028-01-23"), originalAt: at },
    ] });
    const aired = { seasonNumber: 1, episodeNumber: 51, airTimestamp: at, airDate: new Date(at).toISOString() };
    const unrelated = { ...aired, episodeNumber: 52 };
    if (through === "details") await refresh();
    else await nightly(51, now, { expectedShowVersion: through === "stale" ? "obsolete" : showRefreshVersion(show),
      providerIds: { tmdbId: 42, tvmazeId: 12 }, totalEpisodes: 52,
      matchConfidence: through === "unmatched" ? "bridged_id" : "direct_id",
      latestReleased: through === "unrelated" || through === "batch" ? unrelated :
        through === "conflict" ? { ...aired, airDate: "2028-01-23" } :
        through === "date only" ? { seasonNumber: 1, episodeNumber: 51, airDate: "2027-01-16" } : aired,
      releasedBatch: through === "batch" ? [aired, unrelated] : undefined });
    const mark = () => shows.batchMarkEpisodesWatched._handler(ctx, {
      show: { tmdbId: 42, mediaType: "tv", title: "Mystery", lastUpdated: now },
      episodes: [{ season: 1, episode: 51 }],
    });
    if (["unrelated", "unmatched", "stale", "conflict"].includes(through)) await assert.rejects(mark(), /not aired/);
    else {
      assert.equal(show.postponedEpisodes, undefined);
      assert.equal((await mark()).addedCount, 1);
    }
  });
}

for (const through of ["nightly", "details"]) {
  test("an early watch follows postpone → revert → release with the original history intact via " + through, async t => {
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, nightly, refresh } = fixture(t, { provider: 51, total: 51, releaseDate: "2027-01-16" });
    const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
    Object.assign(show, { tvmazeId: 12, totalEpisodes: 51, totalSeasons: 1 });
    const at = Date.parse("2027-01-16T12:00Z"), later = Date.parse("2027-01-23");
    t.mock.timers.enable({ apis: ["Date"], now: at - 7200000 });
    ctx.scheduler = { runAt: async () => {}, runAfter: async () => {} };
    const episode = { seasonNumber: 1, episodeNumber: 51, airTimestamp: at, airDate: new Date(at).toISOString() };
    const ids = { tmdbId: 42, tvmazeId: 12 };
    await nightly(50, Date.now(), { expectedShowVersion: showRefreshVersion(show), providerIds: ids,
      totalEpisodes: 51, nextScheduled: episode, timedReleaseAt: at, latestReleased: undefined, releaseState: "upcoming" });
    const input = { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: Date.now() };
    await shows.toggleEpisodeWatched._handler(ctx, { show: input, season: 1, episode: 51, watched: true,
      action: "toggle", confirmedEarlyAt: at });
    const prior = structuredClone(ctx.tables.watchedEpisodes);
    await shows.upsertShowByInternalId._handler(ctx, { showId: show._id, expectedVersion: showRefreshVersion(show),
      laterDates: [{ season: 1, episode: 51, date: later }], show: { ...input, releasedEpisodes: 50, totalEpisodes: 51 } });
    assert.equal(viewer.earlyWatches[0].at, later);
    t.mock.timers.setTime(at - 1);
    await shows.repairShowMetadataById._handler(ctx, { showId: "s", force: true });
    assert.equal(show.releasedEpisodes, 50);
    assert.equal(show.postponedEpisodes[0].date, later);
    t.mock.timers.setTime(at + 2 * 86400000);
    if (through === "nightly") await nightly(51, Date.now(), { expectedShowVersion: showRefreshVersion(show),
      providerIds: ids, latestReleased: episode });
    else await refresh();
    assert.equal(show.releasedEpisodes, 51);
    assert.equal(show.postponedEpisodes, undefined);
    assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 51);
    assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
    assert.deepEqual(ctx.tables.watchedEpisodes, prior);
  });
}

test("confirming a delayed middle episode before the new timer cannot consume an older unwatched sibling", async t => {
  const { ctx } = fixture(t, { initial: 55 });
  const at = Date.parse("2027-01-21T12:00Z"), now = Date.parse("2027-01-20T14:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const show = ctx.tables.shows[0], viewer = ctx.tables.userShows[0];
  Object.assign(show, { tvmazeId: 12, totalSeasons: 2, totalEpisodes: 56 });
  Object.assign(viewer, { status: "watching", watchedEpisodesCount: 54,
    watchedEpisodeRanges: "[[1,1,50],[2,1,2],[2,4,5]]" });
  for (const episode of [1, 2, 4, 5]) ctx.tables.watchedEpisodes.push({
    _id: "second-" + episode, userId: "u", showId: show._id, season: 2, episode, watchedAt: now - 1000,
  });
  ctx.tables.scheduleCache = [{ _id: "future", mediaType: "tv", date: "2027-01-21", episodes: JSON.stringify([
    { showId: "tvmaze:12", episode: { seasonNumber: 2, episodeNumber: 3, airDate: new Date(at).toISOString() } },
  ]) }];
  const payload = { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: now };
  await shows.toggleEpisodeWatched._handler(ctx, { show: payload, season: 2, episode: 3, action: "toggle", watched: true,
    confirmedEarlyAt: at, confirmedSeasonSizes: [50, 6], confirmedDatedEpisodes: [1, 2, 4, 5, 6] });
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
  assert.equal(ctx.tables.feedProjections[0].watchedEpisodesCount, 54);
  assert.equal(ctx.tables.watchedEpisodes.some(w => w.season === 2 && w.episode === 6), false);
  const [item] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
  const [counts] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx,
    { startDate: "2027-01-20", endDate: "2027-01-21" });
  assert.ok(item && shouldShowActiveWatchlistItem(item, counts, "after_airtime"));
  assert.ok(item && shouldShowActiveWatchlistItem(item, counts, "same_day"));
  await shows.batchMarkEpisodesWatched._handler(ctx, { show: payload, episodes: [{ season: 2, episode: 6 }] });
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
});

test("clearing the very last auto-paused episode returns to the not-started shelf", async t => {
  const { ctx } = fixture(t);
  const viewer = ctx.tables.userShows[0];
  Object.assign(viewer, { status: "paused", autoPausedAt: 22 });
  await shows.unmarkSeasonWatched._handler(ctx, { season: 1,
    show: { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: 2 } });
  assert.equal(viewer.status, "plan_to_watch");
  assert.equal(viewer.autoPausedAt, undefined);
  assert.equal((await shows.getHomeNotStartedFeed._handler(ctx, { limit: 24 })).length, 1);
});

test("a whole-show clear keeps a manual pause and an early watch, and clears an empty automatic pause", async t => {
  const { ctx } = fixture(t);
  const viewer = ctx.tables.userShows[0], show = { tmdbId: 42, title: "Mystery", mediaType: "tv", lastUpdated: 10 };
  const at = Date.parse("2026-12-26T12:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: at - 1000 });
  viewer.status = "paused";
  const early = { _id: "early", userId: "u", showId: "s", season: 2, episode: 1, watchedAt: at - 1500,
    confirmedEarlyAt: at };
  ctx.tables.watchedEpisodes.push(early);
  await shows.clearShowWatched._handler(ctx, { show });
  assert.deepEqual(ctx.tables.watchedEpisodes, [early]);
  assert.equal(viewer.status, "paused");
  viewer.autoPausedAt = at - 500;
  t.mock.timers.setTime(at);
  await shows.clearShowWatched._handler(ctx, { show });
  assert.equal(viewer.status, "plan_to_watch");
  assert.equal(viewer.autoPausedAt, undefined);
});

test("local midnight before UTC and an armed first slot protect the second broadcast for an unprojected viewer", async t => {
  const { ctx } = fixture(t);
  const now = Date.parse("2027-01-20T23:15Z"); // 00:15 Belgrade, January 21.
  t.mock.timers.enable({ apis: ["Date"], now });
  const show = ctx.tables.shows[0];
  Object.assign(show, { tvmazeId: 12, totalEpisodes: 53, totalSeasons: 2 });
  const dates = ["2027-01-21T12:00:00Z", "2027-01-22T02:00:00Z", "2027-01-22T03:00:00Z"];
  ctx.tables.scheduleCache = ["2027-01-21", "2027-01-22"].map(date => ({ mediaType: "tv", date,
    episodes: JSON.stringify(dates.flatMap((airDate, i) => airDate.startsWith(date) ?
      [{ showId: "tvmaze:12", episode: { seasonNumber: 2, episodeNumber: i + 1, airDate } }] : [])) }));
  for (const armed of [undefined, Date.parse(dates[1])]) {
    show.timedReleaseAt = armed;
    const detail = await shows.getUserShowTracking._handler(ctx, { mediaType: "tv", tmdbId: 42 });
    assert.deepEqual(detail.airtimes.slots.map(s => s.at), dates.map(d => Date.parse(d)));
    const payload = { mediaType: "tv", tmdbId: 42, title: show.title, lastUpdated: now };
    await assert.rejects(shows.batchMarkEpisodesWatched._handler(ctx, { show: payload,
      episodes: [{ season: 2, episode: 3 }] }), /not aired/);
    await assert.rejects(shows.toggleEpisodeWatched._handler(ctx, { show: payload,
      season: 2, episode: 3, action: "toggle", watched: true }), /not aired/);
  }
  assert.equal(ctx.tables.watchedEpisodes.length, 50);
});

for (const [initial, increases, hourGap = 0, priorHour = 0] of [
  [50, false], [52, false], [50, true], [52, false, 1], [50, true, 0, 20], [50, true, 1, 23],
]) {
  test("two confirmed early episodes never create a phantom gap, initially counted " + initial +
    (increases ? " then 52" : "") + ", hours apart " + hourGap + ", prior day " + priorHour, async t => {
    const { applySeasonAirtimes, datedEpisodes } = await import("../lib/tracking/detail-release.ts");
    const { ctx, refresh, fetch, nightly } = fixture(t, { initial });
    const at = Date.parse("2027-01-14T12:00:00Z"), second = at + hourGap * 3600000;
    const now = priorHour ? Date.parse("2027-01-13T" + priorHour + ":15Z") : at - 4 * 3600000;
    t.mock.timers.enable({ apis: ["Date"], now });
    const show = ctx.tables.shows[0];
    Object.assign(show, { totalEpisodes: 56, totalSeasons: 2, tvmazeId: 12 });
    ctx.tables.userShows[0].status = "watching";
    ctx.tables.scheduleCache = [{ _id: "cache", mediaType: "tv", date: "2027-01-14",
      episodes: JSON.stringify([1, 2].map(n => ({ showId: "tvmaze:12", normalizedTitle: "mystery",
        episode: { seasonNumber: 2, episodeNumber: n, airDate: new Date(n === 1 ? at : second).toISOString() } }))) }];
    fetch.mock.mockImplementation(async url => {
      const path = new URL(url).pathname;
      const seasons = [{ season_number: 1, episode_count: 50 }, { season_number: 2, episode_count: 6 }];
      const season = seasons.find(s => path.endsWith("/season/" + s.season_number));
      if (!season) return Response.json({ id: 42, name: "Mystery", status: "Returning Series",
        number_of_episodes: 56, number_of_seasons: 2, episode_run_time: [30], seasons });
      return Response.json({ season_number: season.season_number,
        episodes: Array.from({ length: season.episode_count }, (_, i) => ({
          season_number: season.season_number, episode_number: i + 1,
          air_date: season.season_number === 1 ? "2021-12-01" : i < 2 ? "2027-01-14" : "2027-01-21" })) });
    });
    await refresh();
    assert.equal(show.releasedEpisodes, initial);
    const tracking = await shows.getUserShowTracking._handler(ctx, { tmdbId: 42, mediaType: "tv" });
    const actual = applySeasonAirtimes(Array.from({ length: 6 }, (_, i) => ({
      seasonNumber: 2, episodeNumber: i + 1, airDate: i < 2 ? "2027-01-14" : "2027-01-21",
    })), tracking.airtimes, now);
    for (const episode of [1, 2]) {
      await shows.toggleEpisodeWatched._handler(ctx, {
        show: { title: "Mystery", mediaType: "tv", tmdbId: 42, lastUpdated: 2 },
        action: "toggle", watched: true, confirmedEarlyAt: actual[episode - 1].scheduledAt, confirmedSeasonSizes: [50, 6],
        confirmedDatedEpisodes: datedEpisodes(actual, now, actual[episode - 1]), season: 2, episode,
      });
      if (initial === 52 && episode === 1) {
        assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 1);
        const [title] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
        const [numbers] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx,
          { startDate: "2027-01-14", endDate: "2027-01-14" });
        assert.equal(!!title && shouldShowActiveWatchlistItem(title, numbers, "after_airtime"), false);
      }
    }
    const history = structuredClone(ctx.tables.watchedEpisodes);
    if (increases) {
      const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
      const when = priorHour ? Date.parse("2027-01-14T00:22Z") : now;
      t.mock.timers.setTime(when);
      await nightly(52, when, { expectedShowVersion: showRefreshVersion(show),
        providerIds: { tmdbId: 42, tvmazeId: 12 }, totalEpisodes: 56,
        latestReleased: { seasonNumber: 2, episodeNumber: 2, airDate: "2027-01-14" },
        upcomingEpisodes: [1, 2].map(n => ({ seasonNumber: 2, episodeNumber: n, airTimestamp: n === 1 ? at : second,
          airDate: new Date(n === 1 ? at : second).toISOString() })) });
      assert.equal(show.releasedEpisodes, 52);
      assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
    }
    for (const time of [at - 1, at, second, second + 1]) {
      t.mock.timers.setTime(time);
      if (time === second + 1) await refresh();
      const [item] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
      const [counts] = await scheduleQueries.getFutureUpcomingCountsForWatchlist._handler(ctx,
        { startDate: "2027-01-14", endDate: "2027-01-14" });
      for (const mode of ["same_day", "after_airtime"]) {
        assert.equal(!!item && shouldShowActiveWatchlistItem(item, counts, mode), false);
      }
      assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 0);
    }
    assert.equal(show.releasedEpisodes, 52);
    assert.deepEqual(ctx.tables.watchedEpisodes, history);
  });
}

test("stale first-season details cannot cancel a verified second-season premiere", async t => {
  const { ctx } = fixture(t);
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const at = Date.parse("2027-01-16T12:00:00Z");
  let clock = at - 1;
  t.mock.method(Date, "now", () => clock);
  const show = ctx.tables.shows[0];
  Object.assign(show, { tmdbId: 232230, tvmazeId: 70766, imdbId: "tt28618556", totalEpisodes: 14,
    releasedEpisodes: 13, totalSeasons: 1, timedReleaseAt: at });
  ctx.tables.scheduleCache = [{ _id: "bucket", mediaType: "tv", date: "2027-01-16",
    episodes: JSON.stringify([{ showId: "tvmaze:70766", episode: {
      seasonNumber: 2, episodeNumber: 1, airDate: new Date(at).toISOString() } }]) }];
  const refresh = () => shows.upsertShowByInternalId._handler(ctx, { showId: "s",
    expectedVersion: showRefreshVersion(show), show: { mediaType: "tv", tmdbId: 232230,
      title: "Lord of Mysteries", totalEpisodes: 13, totalSeasons: 1, releasedEpisodes: 13, lastUpdated: clock } });
  assert.equal(await refresh(), null);
  assert.equal(show.timedReleaseAt, at);
  clock = at + 3 * 86400000;
  Object.assign(show, { timedReleaseAt: undefined, releasedEpisodes: 14 });
  assert.equal(await refresh(), null);
  assert.equal(show.releasedEpisodes, 14);
  clock = at + 10 * 86400000;
  Object.assign(show, { totalEpisodes: 15, releasedEpisodes: 15 });
  assert.equal(await refresh(), null);
  assert.equal(show.releasedEpisodes, 15);
  ctx.tables.scheduleCache = [];
  assert.equal(await refresh(), "s");
  assert.equal(show.releasedEpisodes, 13);
});

test("adding the second CBS date in Details cannot release both before the first timer window", async t => {
  const { ctx } = fixture(t, { initial: 35 });
  const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
  const show = ctx.tables.shows[0];
  const at = Date.parse("2027-01-22T03:00:00Z");
  Object.assign(show, { tmdbId: 226174, tvmazeId: 66872, imdbId: "tt26591147" });
  let clock = Date.parse("2027-01-21T00:00:00Z");
  t.mock.method(Date, "now", () => clock);
  ctx.tables.scheduleCache = [{ _id: "dates", mediaType: "tv", date: "2027-01-22",
    episodes: JSON.stringify([{ showId: "tvmaze:66872", episode: {
      seasonNumber: 3, episodeNumber: 2, airDate: new Date(at).toISOString() } }]) }];
  const refresh = () => shows.upsertShowByInternalId._handler(ctx, { showId: "s",
    expectedVersion: showRefreshVersion(show), show: { mediaType: "tv", tmdbId: 226174,
      title: "Matlock", totalEpisodes: 38, totalSeasons: 3, releasedEpisodes: 37, lastUpdated: clock } });
  assert.equal(await refresh(), null);
  assert.equal(show.releasedEpisodes, 35);
  show.releasedEpisodes = 36;
  clock = at - 1;
  assert.equal(await refresh(), null);
  assert.equal(show.releasedEpisodes, 36);
  clock = at;
  assert.equal(await refresh(), "s");
  assert.equal(show.releasedEpisodes, 37);
});

for (const reschedule of [false, "withdraw-before-first", "withdraw-before-second", "new-delta"]) {
  test("successive verified CBS slots use separate guarded timers, rescheduled = " + reschedule, async t => {
    const { publishTimedEpisode } = await import("../convex/scheduleConfidence.ts");
    const { showRefreshVersion } = await import("../convex/lib/showRefreshVersion.ts");
    const { ctx, nightly } = fixture(t, { initial: 35 });
    const show = ctx.tables.shows[0], user = ctx.tables.userShows[0];
    Object.assign(show, { tmdbId: 226174, tvmazeId: 66872, imdbId: "tt26591147", totalEpisodes: 37 });
    user.watchedEpisodesCount = 35;
    ctx.tables.watchedEpisodes.length = 35;
    const history = structuredClone(ctx.tables.watchedEpisodes);
    const times = [Date.parse("2027-01-22T02:00:00Z"), Date.parse("2027-01-22T03:00:00Z")];
    let clock = times[0] - 1;
    t.mock.method(Date, "now", () => clock);
    const slots = times.map((time, i) => ({ seasonNumber: 3, episodeNumber: i + 1,
      name: i ? "Working Girls" : "It's Always Personal",
      airDate: new Date(time).toISOString(), airTimestamp: time }));
    const jobs = [];
    ctx.scheduler = { runAt: async (time, fn, args) => jobs.push({ time, args }) };
    const args = { sourceProvider: "cbs", totalEpisodes: 37, releaseState: "upcoming",
      providerIds: { tmdbId: 226174, tvmazeId: 66872 }, latestReleased: undefined };
    await nightly(35, clock, { ...args, expectedShowVersion: showRefreshVersion(show),
      timedReleaseAt: times[0], nextScheduled: slots[0], upcomingEpisodes: slots });
    assert.equal(jobs.length, 1);
    const fire = async i => publishTimedEpisode._handler(ctx, jobs[i].args);
    await fire(0);
    assert.equal(show.releasedEpisodes, 35);
    if (reschedule === "withdraw-before-first") ctx.tables.scheduleCache = [];
    clock = times[0];
    await fire(0);
    await fire(0);
    assert.equal(show.releasedEpisodes, 36);
    if (reschedule === "withdraw-before-first") {
      assert.equal(jobs.length, 1);
      assert.equal(show.timedReleaseAt, undefined);
      assert.deepEqual(ctx.tables.watchedEpisodes, history);
      return;
    }
    assert.deepEqual(jobs.map(j => j.time), times);
    assert.equal(await shows.upsertShowByInternalId._handler(ctx, {
      showId: "s", expectedVersion: showRefreshVersion(show),
      show: { tmdbId: 226174, title: "Matlock", mediaType: "tv", totalSeasons: 3,
        releasedEpisodes: 36, totalEpisodes: 36, lastUpdated: clock },
    }), null);
    if (reschedule === "withdraw-before-second") ctx.tables.scheduleCache = [];
    if (reschedule === "new-delta") await nightly(36, clock, { ...args, expectedShowVersion: showRefreshVersion(show) });
    clock = times[1] - 1;
    await fire(1);
    assert.equal(show.releasedEpisodes, 36);
    clock++;
    await fire(1);
    await fire(1);
    assert.equal(show.releasedEpisodes, reschedule ? 36 : 37);
    assert.deepEqual(ctx.tables.watchedEpisodes, history);
    assert.equal(jobs.length, 2);
  });
}
