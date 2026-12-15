import assert from "node:assert/strict";
import test from "node:test";
import { getFunctionName } from "convex/server";
import { database } from "./convex-test-db.mjs";

// TMDB reads its configuration when imported. All provider calls stay in this test process.
process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = "fixture";
const shows = await import("../convex/shows.ts");
const { applyReleaseDeltas } = await import("../convex/scheduleConfidence.ts");

function fixture(t, { initial = 50, provider = 50, total = provider } = {}) {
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
  const nightly = (count, reconciledAt = Date.now()) => applyReleaseDeltas._handler(ctx, {
    importToken: "fixture", runId: "race", generatedAt: Date.now(), deltas: [{
      canonicalKey: "tmdb:tv:42", showId: "s", title: "Mystery", mediaType: "tv", providerIds: { tmdbId: 42 },
      matchConfidence: "direct_id", releaseState: "available_now", releasedEpisodes: count, totalEpisodes: count,
      latestReleased: { seasonNumber: 1, episodeNumber: count, airDate: "2026-01-01" }, reconciledAt,
    }],
  });
  const fetch = t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/tv/42/season/1")) {
      return Response.json({ episodes: Array.from({ length: total }, (_, i) => ({
        episode_number: i + 1, air_date: i < provider ? "2025-01-01" : "2099-01-01",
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
