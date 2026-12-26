import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { database } from "./convex-test-db.mjs";
import { captureRun } from "./catalogue-capture.mjs";
import { initDb, upsertLibraryItem, reconcile, recordAppliedBatch } from "./schedule-confidence.mjs";
import * as shared from "./shared-catalogue.mjs";
import { showRefreshVersion } from "../convex/lib/showRefreshVersion.ts";
import { buildWatchedEpisodeRanges } from "../lib/tracking/watched-episode-ranges.ts";
import { duplicateProgressKeys, matchesSplitSeasons } from "../lib/tracking/reviewed-splits.ts";
import { releasedWatchCount } from "../convex/lib/detailAirtimes.ts";
import { shouldShowActiveWatchlistItem } from "../lib/tracking/home-watchlist-visibility.ts";

process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = "fixture";
process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
const shows = await import("../convex/shows.ts");
const nightly = await import("../convex/scheduleConfidence.ts");
const tmdb = [9, 27, 24, 16, 24, 22, 22, 23, 24, 24, 24, 24, 24, 24, 25, 21, 17, 20, 20, 10, 18, 18];
const maze = [9, 27, 25, 17, 24, 24, 22, 24, 24, 24, 25, 24, 24, 24, 25, 21, 17, 20, 20, 10, 18, 18];
const seasonMap = values => new Map(values.map((n, i) => [i + 1, n]));
const at = Date.parse("2027-01-08T03:00Z");

test("a total difference of six is insufficient without the verified season mapping", () => {
  assert.ok(matchesSplitSeasons(seasonMap(tmdb), seasonMap(maze)));
  const different = maze.slice();
  different[0]++;
  different[2]--;
  assert.equal(matchesSplitSeasons(seasonMap(tmdb), seasonMap(different)), false);
  assert.deepEqual(duplicateProgressKeys([[3, 1, 2], [3, 4, 25], [11, 1, 24]]), []);
  assert.deepEqual(duplicateProgressKeys([[6, 1, 24]]), [{ season: 6, episode: 23 }, { season: 6, episode: 24 }]);
  assert.deepEqual(duplicateProgressKeys([[3, 1, 25], [8, 1, 100]]), []);
  const marked = { watchedEpisodesCount: 25, watchedEpisodeRanges: "[[3,1,25]]",
    splitEpisodeAliases: [{ season: 3, episode: 25 }] };
  assert.equal(releasedWatchCount(marked), 24);
  assert.equal(releasedWatchCount({ ...marked, watchedEpisodesCount: 24, watchedEpisodeRanges: "[[3,1,24]]" }), 24);
  assert.equal(releasedWatchCount({ ...marked, watchedEpisodesCount: 0, watchedEpisodeRanges: "[]" }), 0);
});

test("a cached ended status cannot let split marks hide an unfinished shared title", async () => {
  const ids = { tmdbId: 1416, tvmazeId: 67, imdbId: "tt0413573" };
  const show = { _id: "s", title: "Grey's Anatomy", ...ids, mediaType: "tv", status: "ended",
    totalEpisodes: 467, releasedEpisodes: 467, totalSeasons: 23, lastUpdated: 10 };
  const watches = maze.flatMap((n, i) => Array.from({ length: n }, (_, j) => ({
    _id: i + "-" + j, userId: "u", showId: "s", season: i + 1, episode: j + 1, watchedAt: 1,
  })));
  const profile = { _id: "us", userId: "u", showId: "s", mediaType: "tv", status: "watching",
    watchingWithOthers: true, watchingWithNames: ["A"], watchedEpisodesCount: 466,
    watchedEpisodeRanges: buildWatchedEpisodeRanges(watches),
    splitEpisodeAliases: duplicateProgressKeys(maze.map((n, i) => [i + 1, 1, n])), lastWatchedAt: 1, addedAt: 1 };
  const ctx = { ...database({ users: [{ _id: "u" }], shows: [show], userShows: [profile],
    watchedEpisodes: watches, feedProjections: [] }),
    auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
  const mark = episode => shows.toggleEpisodeWatched._handler(ctx, { show: { ...ids,
    title: show.title, mediaType: "tv", lastUpdated: 10 }, season: 23, episode, watched: true, action: "toggle" });
  assert.equal((await mark(1)).status, "watching");
  assert.equal(ctx.tables.userShows[0].watchingWithOthers, true);
  assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, 6);
  const batch = { userId: "u", userShowIds: ["us"] };
  await shows.backfillUserShowTrackingAggregatesBatch._handler(ctx, batch);
  await shows.normalizeWatchingStatusesBatch._handler(ctx, batch);
  assert.equal(ctx.tables.userShows[0].status, "watching");
  assert.deepEqual(ctx.tables.userShows[0].watchingWithNames, ["A"]);
  for (let i = 2; i <= 7; i++) assert.equal((await mark(i)).status, i < 7 ? "watching" : "completed");
  assert.equal(ctx.tables.watchedEpisodes.length, 473);
});

test("opening Details cannot switch numberings before both providers and progress are reconciled", async () => {
  const show = { _id: "s", title: "Grey's Anatomy", mediaType: "tv", tmdbId: 1416, tvmazeId: 67,
    imdbId: "tt0413573", totalSeasons: 23, status: "returning", totalEpisodes: 472, releasedEpisodes: 472, lastUpdated: 1 };
  const ctx = database({ shows: [show] });
  const refresh = (releasedEpisodes, totalEpisodes) => shows.upsertShowByInternalId._handler(ctx, {
    showId: "s", expectedVersion: showRefreshVersion(ctx.tables.shows[0]),
    show: { mediaType: "tv", title: show.title, tmdbId: 1416, totalSeasons: 23, totalEpisodes,
      releasedEpisodes, lastUpdated: 50 },
  });
  assert.equal(await refresh(466, 467), null);
  assert.equal(ctx.tables.shows[0].releasedEpisodes, 472);
  // The hold cannot block the next legitimate increase.
  assert.equal(await refresh(473, 474), "s");
  assert.equal(ctx.tables.shows[0].releasedEpisodes, 473);
});

for (const canonical of [false, true]) {
  test("three future listings never conceal the last released episodes after catch-up or Undo, canonical = " + canonical, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-26T06:00Z") });
    const ids = { tmdbId: 1416, tvmazeId: 67, imdbId: "tt0413573" };
    const show = { _id: "s", title: "Grey's Anatomy", ...ids, mediaType: "tv", status: "returning",
      totalEpisodes: 467, releasedEpisodes: 466, totalSeasons: 23, lastUpdated: 10 };
    const counts = { availableCount: 0, futureCount: 3, unavailableCount: 3 };
    const sizes = canonical ? tmdb : maze.map((n, i) => i === 10 ? n - 1 : n);
    const watches = sizes.flatMap((n, i) => Array.from({ length: n }, (_, j) => ({
      _id: i + "-" + j, userId: "u", showId: "s", season: i + 1, episode: j + 1, watchedAt: 1,
    })));
    const viewer = { _id: "us", userId: "u", showId: "s", mediaType: "tv", status: "watching",
      watchedEpisodesCount: watches.length, watchedEpisodeRanges: buildWatchedEpisodeRanges(watches),
      splitEpisodeAliases: canonical ? undefined : duplicateProgressKeys(sizes.map((n, i) => [i + 1, 1, n])),
      lastWatchedAt: 1, newEpisodeSignalAt: Date.parse("2026-11-20T03:00Z"), addedAt: 1 };
    const ctx = { ...database({ users: [{ _id: "u" }], shows: [show], userShows: [viewer],
      watchedEpisodes: watches, feedProjections: [] }),
      auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
    const input = { ...ids, title: show.title, mediaType: "tv", lastUpdated: 10 };
    async function change(episode, watched, expected) {
      t.mock.timers.tick(2000);
      await shows.toggleEpisodeWatched._handler(ctx, { show: input, season: 23, episode, watched, action: watched === undefined ? "rewatch" : "toggle" });
      const [item] = await shows.getHomeActiveFeed._handler(ctx, { limit: 24 });
      assert.equal(ctx.tables.feedProjections[0].remainingEpisodes, expected);
      for (const mode of ["after_airtime", "same_day"]) {
        assert.equal(!!item && shouldShowActiveWatchlistItem(item, counts, mode), expected > 0,
          "watch=" + watched + ", episode=" + episode + ", left=" + expected);
      }
    }
    for (let n = 1; n <= 5; n++) await change(n, true, 6 - n);
    await change(1, undefined, 1);
    await change(6, true, 0);
    await change(6, false, 1);
    await change(5, false, 2);
    await change(6, true, 1);
    await change(5, true, 0);
    assert.equal(ctx.tables.watchedEpisodes.length, canonical ? 466 : 471);
  });
}

for (const [reverse, recovery] of [[false, null], [true, null], [false, -3600000], [true, 0], [false, 3 * 86400000]]) {
  const titleForTest = recovery === null
    ? "historical splits preserve all watches, resume at the exact time and clear on catch-up, reversed = " + reverse
    : "the first successful split correction after missing airtimes recovers at offset " + recovery;
  test(titleForTest, async t => {
    const db = new DatabaseSync(":memory:");
    initDb(db);
    t.after(() => db.close());
    const day = 86400000;
    const old = Date.parse("2020-02-02T00:00Z");
    const base = Date.parse("2026-12-26T02:00Z");
    t.mock.timers.enable({ apis: ["Date"], now: base });
    const current = Array.from({ length: 7 }, (_, i) => ({
      season_number: 23, episode_number: i + 1, name: i === 6 ? "Episode 7" : "Chapter " + (i + 1),
      air_date: i === 6 ? "2027-01-07" : "2026-11-" + (10 + i),
    }));
    const tvmaze = maze.flatMap((n, i) => Array.from({ length: n }, (_, k) => ({
      season: i + 1, number: k + 1, name: "Old " + i + "-" + k,
      airdate: new Date(old + (i * 31 + k) * day).toISOString().slice(0, 10),
    })));
    tvmaze.push(...current.map(e => ({ season: 23, number: e.episode_number, airdate: e.air_date,
      name: e.episode_number === 7 ? "Tow the Line" : e.name, airstamp: e.episode_number === 7
        ? new Date(at).toISOString() : e.air_date + "T03:00:00Z" })));
    const ids = { tmdbId: 1416, tvmazeId: 67, imdbId: "tt0413573" };
    const title = "Grey's Anatomy";
    const source = { id: 1416, name: title, external_ids: { imdb_id: ids.imdbId }, status: "Returning Series",
      number_of_episodes: 467, number_of_seasons: 23, last_episode_to_air: current[5],
      next_episode_to_air: current[6], seasons: [...tmdb, 7].map((episode_count, i) =>
        ({ season_number: i + 1, episode_count })) };
    t.mock.method(globalThis, "fetch", async url => {
      const path = new URL(url).pathname;
      if (path.endsWith("/episodes")) return Response.json(tvmaze);
      if (path.endsWith("/season/23")) return Response.json({ season_number: 23, episodes: current });
      assert.ok(path.endsWith("/tv/1416"));
      return Response.json(source);
    });
    const watches = tvmaze.filter(e => e.season <= 22 && !(e.season === 11 && e.number === 25))
      .map((e, i) => ({ _id: "m" + i, userId: "p", showId: "s", season: e.season,
        episode: e.number, watchedAt: old + i, watchCount: i === 1 ? 2 : 1 }));
    const history = structuredClone(watches);
    const viewer = { _id: "track", userId: "p", showId: "s", mediaType: "tv", addedAt: old,
      status: "paused", watchedEpisodesCount: 465, watchedEpisodeRanges: buildWatchedEpisodeRanges(watches),
      lastWatchedAt: old + 500, autoPausedAt: base - day };
    const planned = { _id: "other", userId: "q", showId: "s", mediaType: "tv", addedAt: old,
      status: "plan_to_watch", watchedEpisodesCount: 0, watchedEpisodeRanges: "[]" };
    const show = { _id: "s", title, mediaType: "tv", ...ids, totalSeasons: 23, status: "returning",
      releasedEpisodes: 472, totalEpisodes: 472, lastUpdated: old };
    const timers = [];
    const ctx = { ...database({ users: [{ _id: "p" }, { _id: "q" }], shows: [show], userShows: [viewer, planned],
      watchedEpisodes: watches, feedProjections: [] }),
      auth: { getUserIdentity: async () => ({ subject: "p|session" }) },
      scheduler: { runAt: async (when, ref, args) => timers.push(args), runAfter: async () => {} } };
    const primary = ctx.tables.shows[0], profile = ctx.tables.userShows[0];
    const feed = () => ctx.tables.feedProjections.find(f => f.userId === "p");
    async function sync(when) {
      t.mock.timers.setTime(when);
      for (const u of reverse ? ctx.tables.userShows.toReversed() : ctx.tables.userShows) {
        const prior = ctx.tables.feedProjections.find(f => f.userId === u.userId);
        const n = prior?.watchedEpisodesCount ?? u.watchedEpisodesCount;
        upsertLibraryItem(db, { ...ids, title, mediaType: "tv", userId: u.userId, showId: "s",
          watchedEpisodesCount: n, status: u.status, showVersion: showRefreshVersion(primary),
          totalEpisodes: primary.totalEpisodes, remainingEpisodes: primary.releasedEpisodes - n, showStatus: "returning" });
      }
      const r = await reconcile(db, { nowMs: when, fetchProviders: true, capture: captureRun(), shared });
      assert.equal(r.realProviderErrors, 0);
      const deltas = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL")
        .all().map(row => JSON.parse(row.payload_json));
      if (!deltas.length) return;
      assert.equal(deltas.length, 1);
      const result = await nightly.applyReleaseDeltas._handler(ctx, {
        importToken: "fixture", generatedAt: when, runId: "replay", deltas,
      });
      assert.deepEqual(result.supersededShowIds, []);
      recordAppliedBatch(db, deltas, result);
    }
    const stale = { canonicalKey: "tmdb:tv:1416", showId: "s", title, mediaType: "tv", providerIds: ids,
      matchConfidence: "direct_id", releaseState: "upcoming", releasedEpisodes: 466, totalEpisodes: 472,
      expectedShowVersion: showRefreshVersion(primary), reconciledAt: base };
    const original = structuredClone(ctx.tables);
    const refused = await nightly.applyReleaseDeltas._handler(ctx, {
      importToken: "fixture", generatedAt: base, runId: "prior-worker", deltas: [stale],
    });
    assert.deepEqual(refused.supersededShowIds, ["s"]);
    assert.deepEqual(ctx.tables, original);
    // A new watch can arrive after the worker exported this viewer's row.
    // Only a full set of proven second parts explains raw progress above 466.
    const correction = { ...stale, verifiedSplitHistory: true, totalEpisodes: 467,
      latestReleased: { seasonNumber: 23, episodeNumber: 6, airDate: "2026-11-15" } };
    for (const count of [2, 5, 6]) {
      const trial = database(original);
      const active = trial.tables.userShows[0];
      Object.assign(active, { status: "watching", autoPausedAt: undefined, lastWatchedAt: base });
      for (let n = 1; n <= count; n++) {
        trial.tables.watchedEpisodes.push({ _id: "new-" + n, userId: "p", showId: "s", season: 23,
          episode: n, watchedAt: base });
      }
      active.watchedEpisodesCount += count;
      active.watchedEpisodeRanges = buildWatchedEpisodeRanges(trial.tables.watchedEpisodes);
      const unchanged = structuredClone(trial.tables.watchedEpisodes);
      const result = await nightly.applyReleaseDeltas._handler(trial, {
        importToken: "fixture", generatedAt: base, runId: "concurrent", deltas: [correction],
      });
      assert.deepEqual(result.supersededShowIds, []);
      const projected = trial.tables.feedProjections.find(p => p.userId === "p");
      assert.equal(projected.remainingEpisodes, 6 - count);
      if (count < 6) assert.ok(projected.newEpisodeSignalAt > active.lastWatchedAt);
      assert.deepEqual(trial.tables.watchedEpisodes, unchanged);
    }
    const ambiguous = database(original);
    ambiguous.tables.userShows[0].watchedEpisodesCount = 467;
    ambiguous.tables.userShows[0].watchedEpisodeRanges = undefined;
    const staleViewer = await nightly.applyReleaseDeltas._handler(ambiguous, {
      importToken: "fixture", generatedAt: base, runId: "ambiguous", deltas: [correction],
    });
    assert.deepEqual(staleViewer.supersededShowIds, ["s"]);
    assert.equal(ambiguous.writes, 0);
    const beforeUndo = database(original);
    const uncertain = beforeUndo.tables;
    uncertain.watchedEpisodes = uncertain.watchedEpisodes.filter(w => w.season !== 3 || w.episode !== 3);
    uncertain.userShows[0].watchedEpisodesCount--;
    uncertain.userShows[0].watchedEpisodeRanges = buildWatchedEpisodeRanges(uncertain.watchedEpisodes);
    const copy = structuredClone(uncertain);
    const partial = await nightly.applyReleaseDeltas._handler(beforeUndo, {
      importToken: "fixture", generatedAt: base, runId: "e3-unmarked-e25-retained", deltas: [correction],
    });
    assert.deepEqual(partial.supersededShowIds, ["s"]);
    assert.deepEqual(uncertain, copy);
    assert.equal(beforeUndo.writes, 0);
    const stamp = tvmaze.at(-1).airstamp;
    tvmaze.at(-1).airstamp = null;
    await sync(base - 3600000);
    assert.deepEqual(ctx.tables, original);
    tvmaze.at(-1).airstamp = stamp;
    if (recovery !== null) {
      await sync(at + recovery);
      if (recovery < 0) {
        assert.equal(profile.status, "paused");
        assert.equal(feed().remainingEpisodes, 6);
        assert.equal(primary.timedReleaseAt, at);
        assert.equal(timers.length, 1);
        t.mock.timers.setTime(at);
        await nightly.publishTimedEpisode._handler(ctx, timers[0]);
      }
      assert.equal(profile.status, "watching");
      assert.equal(primary.releasedEpisodes, 467);
      assert.equal(feed().remainingEpisodes, 7);
      assert.equal(profile.newEpisodeSignalAt, at);
      assert.deepEqual(ctx.tables.watchedEpisodes, history);
      return;
    }
    for (const when of [base, at - 26 * 3600000, at - 1]) {
      await sync(when);
      assert.equal(primary.releasedEpisodes, 466);
      assert.equal(profile.status, "paused");
      assert.equal(feed().watchedEpisodesCount, 460);
      assert.equal(feed().remainingEpisodes, 6);
      assert.equal(profile.watchedEpisodesCount, 465);
      assert.equal(profile.splitEpisodeAliases.length, 5);
      assert.equal(ctx.tables.userShows[1].splitEpisodeAliases, undefined);
      assert.deepEqual(ctx.tables.watchedEpisodes, history);
    }
    assert.equal(timers.length, 1);
    t.mock.timers.setTime(at);
    await nightly.publishTimedEpisode._handler(ctx, timers[0]);
    await nightly.publishTimedEpisode._handler(ctx, timers[0]);
    assert.equal(profile.status, "watching");
    assert.equal(feed().remainingEpisodes, 7);
    assert.deepEqual(ctx.tables.watchedEpisodes, history);
    const mark = (season, episode, watched) => shows.toggleEpisodeWatched._handler(ctx,
      { show: { ...ids, mediaType: "tv", title, lastUpdated: Date.now() }, season, episode, watched, action: "toggle" });
    for (let i = 1; i <= 7; i++) {
      await mark(23, i, true);
      assert.equal(feed().remainingEpisodes, 7 - i);
    }
    await sync(at + day);
    assert.equal(feed().remainingEpisodes, 0);
    assert.equal(ctx.tables.userShows[1].status, "plan_to_watch");
    assert.deepEqual(ctx.tables.watchedEpisodes.slice(0, 465), history);
    await mark(3, 3, false);
    assert.equal(feed().remainingEpisodes, 1);
    assert.ok(feed().newEpisodeSignalAt > feed().lastWatchedAt);
    await mark(3, 3, true);
    assert.equal(feed().remainingEpisodes, 0);
  });
}
