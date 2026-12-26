import assert from "node:assert/strict";
import test from "node:test";
import { getFunctionName } from "convex/server";
import { database } from "./convex-test-db.mjs";

// TMDB reads its configuration when imported. All provider calls stay in this test process.
process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = "fixture";
const shows = await import("../convex/shows.ts");
const { applyReleaseDeltas, exportTrackedLibrary } = await import("../convex/scheduleConfidence.ts");

function fixture(t, { initial = 50, provider = 50, total = provider, releaseDate = "2025-01-01" } = {}) {
  const db = database({
    users: [{ _id: "u" }],
    shows: [{ _id: "s", title: "Mystery", mediaType: "tv", tmdbId: 42, status: "returning",
      totalEpisodes: initial, releasedEpisodes: initial, lastUpdated: 1 }],
    userShows: [{ _id: "us", userId: "u", showId: "s", status: "completed",
      watchedEpisodesCount: 50, addedAt: 1, lastWatchedAt: 2 }],
    watchedEpisodes: Array.from({ length: 50 }, (_, i) => ({
      userId: "u", showId: "s", season: 1, episode: i + 1, watchedAt: 2,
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
