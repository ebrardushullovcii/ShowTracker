import assert from "node:assert/strict";
import { getFunctionName } from "convex/server";
import test from "node:test";
import { database } from "./convex-test-db.mjs";
import {
  checklistBoundary, evaluateNotice, noticeGap, outageGap, outdatedRows, protectChecklist, readCanonical, readEarlyListing,
  releaseNotice, premieres, scheduleOnlyEntries, tmdbCoverage, tvmazeDay,
} from "./episode-listings.mjs";
import { dueListings, isPostponedListing, matchRelease, validReleaseGroup } from "../lib/tracking/release-matching.ts";
import { shouldShowActiveWatchlistItem } from "../lib/tracking/home-watchlist-visibility.ts";
import { showRefreshVersion } from "../convex/lib/showRefreshVersion.ts";

process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = "fixture";
// TMDB reads its key on import. Every request in this file is mocked.
process.env.EXPO_PUBLIC_TMDB_API_KEY ??= "fixture";
const shows = await import("../convex/shows.ts");
const schedule = await import("../convex/schedule.ts");
const worker = await import("../convex/scheduleConfidence.ts");

const day = "2027-01-16";
const time = Date.parse(day + "T12:00:00Z");
const keys = { mediaType: "tv", tmdbId: 501, tvmazeId: 701, imdbId: "tt1002234" };
const parent = {
  tmdbId: 501, tvmazeId: 701, imdbId: "tt1002234",
  source: "https://example.org/verified", previous: 50,
  anchor: { season: 1, episode: 50, id: 150, title: "Into the night", day: "2022-01-01" },
};
const release = { ...parent, episodes: Array.from({ length: 8 }, (_, i) => ({
  id: 800 + i, season: 3, episode: i + 1, title: "Episode " + (i + 1), day,
  precise: true, availableAt: time, runtime: 38,
})) };
const rows = release.episodes.map((e, i) => ({
  id: 151 + i, season: 1, episode: 51 + i, title: "New story " + (i + 1), day, runtime: 39,
}));
const one = { ...release, episodes: release.episodes.slice(0, 1) };

test("all 768 watch patterns preserve positions, skipped episodes and times across season layouts", () => {
  for (const targets of [rows, rows.map((e, i) => ({ ...e, season: 2, episode: i + 1 })),
    rows.map(e => ({ ...e, season: 2 }))]) {
    for (let mask = 0; mask < 256; mask++) {
      const selected = release.episodes.filter((e, i) => mask & (1 << i))
        .map(e => ({ episodeId: e.id, watchedAt: time + e.id }));
      const result = matchRelease(release, [...targets].reverse().concat(parent.anchor), time + 10000);
      assert.equal(result.kind, "matched");
      const mapped = selected.map(s => ({
        ...result.matches.find(m => m.episodeId === s.episodeId).target, watchedAt: s.watchedAt,
      }));
      assert.deepEqual(mapped.map(m => m.id), targets.filter((_, i) => mask & (1 << i)).map(x => x.id));
      assert.deepEqual(mapped.map(m => m.watchedAt), selected.map(x => x.watchedAt));
    }
  }
});

test("one release never authorizes a recap, partial batch, divided story or reused coordinate", () => {
  const base = [parent.anchor, ...rows];
  for (const list of [
    [parent.anchor], base.slice(0, -1), [parent.anchor, rows[1]],
    [parent.anchor, { ...rows[0], title: "Previously on..." }, ...rows.slice(1), { ...rows.at(-1), episode: 59, id: 999 }],
    base.filter(r => r.episode !== 54), [{ ...parent.anchor, id: 9 }, ...rows], [...base, base.at(-1)],
    [parent.anchor, { ...rows[0], title: "Recap" }, ...rows.slice(1)],
    [parent.anchor, { ...rows[0], runtime: 94 }, ...rows.slice(1)],
    [parent.anchor, { ...rows[0], day: "2027-01-18" }, ...rows.slice(1)],
    base.slice(1), [...base, { ...rows[0], id: 150 }],
    [parent.anchor, { ...rows[0], title: "Previously on..." }, ...rows.slice(1)],
    [parent.anchor, { ...rows[0], day: "" }, ...rows.slice(1)],
  ]) assert.notEqual(matchRelease(release, list, time + 10000).kind, "matched");
  assert.equal(matchRelease(release, base, time - 1).kind, "waiting");
  assert.equal(validReleaseGroup({ ...one, episodes: [{ ...one.episodes[0], title: "Special" }] }), false);
});

// The scheduled job itself, with the calls an action makes to its mutations.
function runJob(ctx, { name: path, args }) {
  const [module, name] = path.split(":");
  const run = (ref, input) => runJob(ctx, { name: getFunctionName(ref), args: JSON.parse(JSON.stringify(input)) });
  const handlers = { scheduleConfidence: worker, shows };
  return handlers[module]?.[name]._handler({ ...ctx, runQuery: run, runMutation: run, runAction: run }, args);
}

function fixture(t, group = release, opts = {}) {
  let now = time - 1000;
  t.mock.method(Date, "now", () => now);
  const { db, tables } = database({
    users: [{ _id: "me" }, { _id: "friend" }],
    shows: [{ ...keys, _id: "s", title: "Five-year return", status: "returning",
      totalEpisodes: 50, releasedEpisodes: 50, totalSeasons: 1, lastUpdated: 1 }],
    userShows: [{ _id: "mine", userId: "me", showId: "s", status: "completed",
      watchedEpisodesCount: 50, addedAt: 1, lastWatchedAt: 50, ...opts }],
    watchedEpisodes: Array.from({ length: opts.watchedEpisodesCount ?? 50 }, (_, i) => ({
      _id: "watch" + i, userId: "me", showId: "s", season: 1, episode: i + 1, watchedAt: i + 1,
    })),
    feedProjections: [], scheduleCache: [],
  });
  const pending = [];
  const ctx = { db, auth: { getUserIdentity: async () => ({ subject: "me|session" }) }, scheduler: {
    runAt: async (when, ref, args) => pending.push({ when, name: getFunctionName(ref), args }),
    runAfter: async (delay, ref, args) => pending.push({ when: now + delay, name: getFunctionName(ref), args }),
  }};
  const jump = async when => {
    now = when;
    for (;;) {
      const i = pending.findIndex(job => job.when <= when);
      if (i < 0) break;
      const [job] = pending.splice(i, 1);
      await runJob(ctx, job);
    }
  };
  const show = tables.shows[0];
  const update = async (listingUpdate, released = 50, changes = {}) => {
    const latest = released > 50 ? { latestReleased: {
      seasonNumber: 1, episodeNumber: released, airDate: day, airTimestamp: Date.parse(day),
    } } : {};
    return worker.applyReleaseDeltas._handler(ctx, {
      runId: "verified", importToken: "fixture", generatedAt: now, deltas: [{
        canonicalKey: "tmdb:tv:501", showId: "s", title: show.title, mediaType: "tv",
        providerIds: { tmdbId: 501, tvmazeId: 701, imdbId: keys.imdbId },
        expectedShowVersion: showRefreshVersion(show), matchConfidence: "direct_id",
        releaseState: released > 50 ? "available_now" : "caught_up", totalEpisodes: released,
        releasedEpisodes: released, reconciledAt: now, ...latest, listingUpdate, ...changes,
      }],
    });
  };
  const home = async (includeListings = true, viewer = ctx) => {
    const feed = await shows.getHomeActiveFeed._handler(viewer, { limit: 24, includeListings });
    return feed.filter(row => shouldShowActiveWatchlistItem(row, undefined, "after_airtime"))
      .map(row => [row.watchedEpisodes, row.totalEpisodes, row.remainingEpisodes]);
  };
  const mark = (n, other = {}, viewer = ctx) => shows.setListingWatched._handler(viewer, {
    tmdbId: keys.tmdbId, tvmazeId: keys.tvmazeId, episodeId: group.episodes[n - 1].id,
    watched: true, availableAt: group.episodes[n - 1].availableAt, ...other,
  });
  const pendingListing = { group, phase: "waiting", targets: [], ready: true };
  const confirm = targets => update({ group, phase: "matched", targets, ready: true }, 50 + targets.length);
  const info = () => shows.getUserShowTracking._handler(ctx, keys);
  return { update, home, mark, jump, confirm, pendingListing, ctx, tables, info, pending };
}

for (const chosen of [[1, 2], [1, 3], [8], [1, 2, 3, 4, 5, 6, 7, 8]]) {
  test("five years later a full drop becomes a continuation, watched " + chosen.join(", "), async t => {
    const { update, home, mark, jump, confirm, pendingListing, tables, info } = fixture(t);
    const original = structuredClone(tables.watchedEpisodes);
    await update(pendingListing);
    assert.deepEqual(await home(), []);
    await jump(time);
    assert.deepEqual(await home(), [[50, 58, 8]]);
    assert.deepEqual(await home(false), []);
    for (const n of chosen) {
      await jump(time + n);
      assert.equal(await mark(n), true);
      assert.equal(await mark(n), false);
    }
    const expected = chosen.length === 8 ? [] : [[50 + chosen.length, 58, 8 - chosen.length]];
    assert.deepEqual(await home(), expected);
    assert.deepEqual(await home(false), []);
    assert.equal((await info()).watchedEpisodes, 50);
    assert.equal((await info()).listing.receipts.length, chosen.length);
    assert.equal(tables.shows[0].totalEpisodes, 50);
    await jump(time + 2 * 86400000);
    await update(pendingListing);
    assert.deepEqual(await home(), expected);
    assert.deepEqual(tables.watchedEpisodes, original);
    await confirm(rows);
    await jump(time + 2 * 86400000 + 1);
    assert.deepEqual(tables.watchedEpisodes.slice(0, 50), original);
    assert.deepEqual(tables.watchedEpisodes.slice(50).map(w => [w.episode, w.watchedAt, w.sourceEpisodeId]),
      chosen.map(n => [50 + n, time + n, "tvmaze:" + (799 + n)]));
    assert.equal(tables.userShows[0].listingReceipts, undefined);
    assert.equal(tables.userShows[0].watchedHistoryEpisodesCount, 50 + chosen.length);
    assert.deepEqual(await home(), expected);
    assert.deepEqual(await home(false), expected);
    await confirm(rows);
    await jump(time + 3 * 86400000);
    assert.equal(tables.watchedEpisodes.length, 50 + chosen.length);
    await assert.rejects(mark(1));
  });
}

test("one early confirmation cannot cover an older gap or be counted a second time", async t => {
  const { update, home, mark, jump, confirm, pendingListing, tables } =
    fixture(t, one, { status: "watching", watchedEpisodesCount: 49 });
  await update(pendingListing);
  await assert.rejects(mark(1));
  await mark(1, { confirmedEarly: true });
  assert.deepEqual(await home(), [[49, 50, 1]]);
  await jump(time);
  assert.deepEqual(await home(), [[50, 51, 1]]);
  await confirm([rows[0]]);
  await jump(time + 200);
  assert.deepEqual(await home(), [[50, 51, 1]]);
  assert.equal(tables.watchedEpisodes.at(-1).watchedAt, time - 1000);
  assert.equal(tables.watchedEpisodes.some(w => w.episode === 50), false);
});

test("rescheduling, stale timers, withdrawals, multiple devices and Undo preserve intent", async t => {
  const { update, home, mark, jump, pendingListing, tables, info, ctx } = fixture(t, one);
  const moved = { ...one.episodes[0], availableAt: time + 3600000 };
  await update(pendingListing);
  const priorVersion = showRefreshVersion(tables.shows[0]);
  await jump(time - 500);
  await update({ ...pendingListing, group: { ...one, episodes: [moved] } });
  assert.equal((await update(pendingListing, 50, { expectedShowVersion: priorVersion })).supersededShowIds.length, 1);
  await jump(time + 10);
  assert.deepEqual(await home(), []);
  await assert.rejects(mark(1));
  await jump(moved.availableAt);
  assert.deepEqual(await home(), [[50, 51, 1]]);
  const friend = { ...ctx, auth: { getUserIdentity: async () => ({ subject: "friend|session" }) } };
  await assert.rejects(mark(1, { availableAt: moved.availableAt }, friend));
  await mark(1, { availableAt: moved.availableAt });
  assert.deepEqual(await home(), []);
  await update({ withdrawal: [800] });
  assert.deepEqual(await home(), []);
  const saved = (await info()).listing.receipts;
  assert.equal(saved.length, 1);
  await assert.rejects(mark(1, { watched: false, originalWatch: 0, availableAt: moved.availableAt }));
  await update(pendingListing);
  assert.deepEqual(await home(), []);
  await mark(1, { watched: false, originalWatch: moved.availableAt });
  assert.deepEqual(await home(), [[50, 51, 1]]);
  assert.equal(tables.watchedEpisodes.length, 50);
});

for (const [status, count] of [["plan_to_watch", 0], ["dropped", 50], ["paused", 50], ["watching", 0]]) {
  test("a return stays out of active Home for " + status + " with " + count + " watches", async t => {
    const f = fixture(t, one, { status, watchedEpisodesCount: count });
    await f.update(f.pendingListing);
    await f.jump(time);
    assert.deepEqual(await f.home(), []);
    assert.equal(f.tables.userShows[0].status, status);
    await f.confirm([rows[0]]);
    await f.jump(time + 10);
    assert.deepEqual(await f.home(), []);
    assert.equal(f.tables.userShows[0].status, status);
  });
}

test("a split requires the viewer to choose which parts were watched", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  const parts = rows.slice(0, 2).map(r => ({ ...r, runtime: 19 }));
  await f.confirm(parts);
  await f.jump(time + 10);
  const pending = (await f.info()).listing;
  assert.equal(pending.window.phase, "review");
  assert.equal(pending.receipts.length, 1);
  assert.equal(f.tables.watchedEpisodes.length, 50);
  const apply = targets => shows.matchListingWatch._handler(f.ctx, {
    tmdbId: keys.tmdbId, tvmazeId: keys.tvmazeId, episodeId: 800, originalWatch: time, targets,
  });
  await assert.rejects(apply([parent.anchor]));
  await assert.rejects(apply([{ ...parts[0], episode: 52 }]));
  await assert.rejects(apply([parts[0], parts[0]]));
  await apply(parts);
  assert.equal(f.tables.watchedEpisodes.length, 52);
  assert.deepEqual(f.tables.watchedEpisodes.slice(50).map(w => w.watchedAt), [time, time]);
  await assert.rejects(apply(parts));
  assert.deepEqual(await f.home(), []);
});

test("same-day attention neither advertises an uncheckable listing nor revives a watched one", async t => {
  const f = fixture(t, one);
  const episode = { seasonNumber: 3, episodeNumber: 1, airDate: new Date(time).toISOString(), airTimestamp: time };
  await f.update(f.pendingListing, 50, { nextScheduled: episode, upcomingEpisodes: [episode],
    scheduleCacheMaintenance: true, releaseState: "upcoming" });
  const check = async () => {
    const today = await schedule.getTodayScheduledWatchlistFeed._handler(f.ctx, { date: day, timeZone: "UTC", limit: 24 });
    assert.deepEqual(today, []);
    const rows = await schedule.getWatchlistEpisodeCandidates(f.ctx, { userId: "me", startDate: day, endDate: day });
    assert.deepEqual(rows, []);
  };
  await check();
  await f.jump(time);
  assert.deepEqual(await f.home(), [[50, 51, 1]]);
  await check();
  await f.mark(1);
  await check();
  assert.deepEqual(await f.home(), []);
});

test("matched episodes fill stale device data, then yield to the real row without a second card", async t => {
  const { includeVerifiedSeasons, includeVerifiedShow } = await import("../lib/tracking/listing-checklist.ts");
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.confirm([rows[0]]);
  await f.jump(time + 100);
  const { verifiedChecklist: check, watchedEpisodes } = await f.info();
  const cached = { ...keys, id: "tmdb:tv:501", title: "Five-year return", totalEpisodes: 50, releasedEpisodes: 50 };
  assert.equal(includeVerifiedShow(cached, check).totalEpisodes, 51);
  assert.equal(includeVerifiedShow({ ...cached, tmdbId: 400 }, check).totalEpisodes, 50);
  const last = { id: "tmdb-episode:150", seasonNumber: 1, episodeNumber: 50, airDate: parent.anchor.day, name: "Finale" };
  const [result] = includeVerifiedSeasons([{ seasonNumber: 1, episodes: [last] }], check);
  assert.equal(watchedEpisodes, 51);
  assert.equal(result.episodes[1].id, "tmdb-episode:151");
  assert.equal(result.episodes[1].episodeNumber, 51);
  assert.equal(includeVerifiedSeasons([result], check)[0].episodes.length, 2);
  const conflict = { ...result.episodes[1], id: "tmdb-episode:999", name: "Different episode" };
  const [fresh] = includeVerifiedSeasons([{ seasonNumber: 1, episodes: [last, conflict] }], check);
  assert.deepEqual(fresh.episodes, [last, conflict]);
  const rawShow = { ...keys, title: "Five-year return", totalEpisodes: 51, totalSeasons: 1,
    releasedEpisodes: 51, lastUpdated: time };
  await shows.toggleEpisodeWatched._handler(f.ctx, { show: rawShow, season: 1, episode: 51, action: "toggle", watched: false });
  await f.confirm([rows[0]]);
  await f.jump(time + 1000);
  assert.equal(f.tables.watchedEpisodes.length, 50);
  assert.deepEqual(await f.home(), [[50, 51, 1]]);
});

test("a watch from an earlier phone or import is not turned into a rewatch", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  const older = { userId: "me", showId: "s", season: 1, episode: 51, watchedAt: time - 60,
    watchCount: 2, watchHistory: [time - 120, time - 60], sourceEpisodeId: "import:22" };
  await f.ctx.db.insert("watchedEpisodes", older);
  await f.confirm([rows[0]]);
  await f.jump(time + 2000);
  const kept = f.tables.watchedEpisodes.at(-1);
  assert.equal(f.tables.watchedEpisodes.length, 51);
  for (const [key, value] of Object.entries(older)) assert.deepEqual(kept[key], value);
  assert.equal(kept.listingOrigins.length, 1);
  assert.equal(kept.listingOrigins[0].watchedAt, time);
  assert.deepEqual(await f.home(), []);
});

test("remove and Undo still restore the watch if the catalogue catches up between taps", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  const show = { ...keys, title: "Five-year return", lastUpdated: 1 };
  await shows.removeFromWatchlist._handler(f.ctx, { show });
  assert.equal(f.tables.userShows.length, 0);
  await f.confirm([rows[0]]);
  await f.jump(time + 1);
  assert.equal(await shows.undoRemoveFromWatchlist._handler(f.ctx, { show }), true);
  assert.equal(f.tables.watchedEpisodes.length, 51);
  assert.equal(f.tables.watchedEpisodes.at(-1).watchedAt, time);
  assert.deepEqual(await f.home(), []);
});

test("a title clear only consumes exactly the released watches the viewer confirmed", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  const show = { ...keys, title: "Five-year return", lastUpdated: 1, totalEpisodes: 50, releasedEpisodes: 50 };
  const list = [{ tvmazeId: keys.tvmazeId, episodeId: 800, watchedAt: time - 1000 }];
  const clear = listingWatches => shows.clearShowWatched._handler(f.ctx, { show, listingWatches });
  await assert.rejects(clear(list), /WATCH_RANGE_CHANGED/);
  await f.jump(time);
  await assert.rejects(clear([{ ...list[0], watchedAt: 6 }]), /WATCH_RANGE_CHANGED/);
  assert.equal(f.tables.watchedEpisodes.length, 50);
  assert.equal((await clear(list)).removedCount, 51);
  assert.equal(f.tables.userShows[0].listingReceipts, undefined);
  await f.confirm([rows[0]]);
  await f.jump(time + 1);
  assert.equal(f.tables.watchedEpisodes.length, 0);
  assert.deepEqual(await f.home(), []);
});

test("a full season uses the real season and episode IDs, never the number of checked boxes", async t => {
  const f = fixture(t);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.mark(3);
  await f.confirm(rows.map((row, i) => ({ ...row, season: 2, episode: i + 1 })));
  await f.jump(time + 1);
  assert.equal(f.tables.shows[0].totalSeasons, 2);
  assert.deepEqual(f.tables.watchedEpisodes.slice(50).map(w => [w.season, w.episode]), [[2,1],[2,3]]);
  assert.deepEqual(await f.home(), [[52, 58, 6]]);
});

test("a reviewed notice checks direct identity, ordered history, specials and missing timestamps", () => {
  const n = premieres[0];
  const item = { media_type: "tv", tmdb_id: n.tmdbId, tvmaze_id: n.tvmazeId, imdb_id: n.imdbId };
  assert.equal(releaseNotice(item, []), n);
  assert.equal(releaseNotice({ ...item, imdb_id: "tt999999" }, []), null);
  assert.equal(releaseNotice({ ...item, media_type: "anime" }, []), null);
  assert.equal(releaseNotice(item, [n]), null);
  const details = { id: n.tmdbId, external_ids: { imdb_id: n.imdbId },
    seasons: [{ season_number: 1, episode_count: 13 }], number_of_episodes: 13 };
  const episodes = Array.from({ length: 13 }, (_, i) => ({
    show_id: n.tmdbId, id: n.anchor.id - 12 + i, episode_number: i + 1, season_number: 1, air_date: n.anchor.day,
  }));
  const read = list => readCanonical(n, details, [{ season_number: 1, episodes: list }]);
  assert.equal(read(episodes.slice(1)), null);
  assert.equal(read([...episodes.slice(0,12), { ...episodes[12], id: 9 }]), null);
  const known = read(episodes);
  const older = episodes.map((e, i) => ({ type: "regular", id: n.lastTvmazeId - 12 + i, season: 1, number: i + 1, airdate: e.air_date }));
  const early = { id: n.episodeIds[0], type: "regular", season: 2, number: 1, name: "Episode 1", airdate: day,
    airtime: "", airstamp: "2027-01-16T12:00:00Z", summary: "<p>Test story</p>" };
  const second = readEarlyListing(n, [...older, early]);
  assert.equal(second.episodes[0].precise, false);
  assert.equal(second.episodes[0].summary, "Test story");
  assert.equal(second.episodes[0].availableAt, Date.parse("2027-01-16T16:00:00Z"));
  assert.equal(evaluateNotice(n, known, second, time).phase, "waiting");
  assert.equal(readEarlyListing(n, [early, early]), null);
  assert.equal(readEarlyListing(n, []), null);
  assert.equal(readEarlyListing(n, older.slice(0, 2)), null);
  for (const changes of [{ type: "significant_special" }, { airdate: "2027-02-13" }, { airdate: "" }]) {
    const withdrawn = readEarlyListing(n, [...older, { ...early, ...changes }]);
    // TVMaze's day is never part of the withdrawal, so it may not replace a stored one.
    for (const primary of [known, null]) assert.deepEqual(evaluateNotice(n, primary, withdrawn, time), { withdrawal: n.episodeIds });
    assert.equal(tvmazeDay(n, withdrawn)?.movedTo, changes.airdate || undefined);
  }
  assert.deepEqual(readEarlyListing(n, older), { withdrawn: true });
});

test("TMDB catches up before airtime and a regular import publishes once for both client generations", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time - 10);
  const targets = [rows[0]];
  await f.update({ ...f.pendingListing, ready: false, targets });
  assert.deepEqual(await f.home(), []);
  await f.jump(time);
  await f.update(undefined, 51);
  assert.deepEqual(await f.home(), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
});

test("a pre-airtime watch remains checked if the regular row arrives before the clock", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  await f.jump(time - 1);
  const targets = [rows[0]];
  await f.update({ ...f.pendingListing, ready: false, targets });
  assert.deepEqual(await f.home(), []);
  await f.jump(time);
  await f.update(undefined, 51, {
    latestReleased: { seasonNumber: 1, episodeNumber: 51, airDate: new Date(time).toISOString(), airTimestamp: time },
  });
  await f.jump(time + 20);
  assert.deepEqual(await f.home(), []);
  assert.equal(f.tables.watchedEpisodes.at(-1).watchedAt, time - 1000);
  assert.equal(f.tables.watchedEpisodes.length, 51);
});

test("receiving the same announcement twice cannot queue a second release or rewrite the catalogue", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time - 10);
  const { patchedShows } = await f.update(f.pendingListing);
  assert.equal(patchedShows, 0);
  assert.deepEqual(await f.home(), []);
});

test("the first late check can resume an automatic pause but never a manual pause", async t => {
  const f = fixture(t, one, { status: "paused", autoPausedAt: time - 80 * 86400000 });
  const manual = { _id: "other", userId: "friend", showId: "s", status: "paused",
    watchedEpisodesCount: 50, addedAt: 1, lastWatchedAt: 50 };
  f.tables.userShows.push(manual);
  await f.jump(time + 100);
  await f.update(f.pendingListing);
  assert.deepEqual(await f.home(), [[50, 51, 1]]);
  assert.equal(f.tables.userShows[0].autoPausedAt, undefined);
  assert.equal(f.tables.userShows[1].status, "paused");
  const other = { ...f.ctx, auth: { getUserIdentity: async () => ({ subject: "friend|session" }) } };
  assert.deepEqual(await f.home(true, other), []);
});

test("watching with others stays in its own section even when the whole season is new", async t => {
  const f = fixture(t, one, { status: "watching", watchingWithOthers: true });
  await f.update(f.pendingListing);
  await f.jump(time);
  assert.deepEqual(await f.home(), []);
  const shared = () => shows.getHomeWatchingWithOthersFeed._handler(f.ctx, { includeListings: true });
  assert.equal((await shared())[0].remainingEpisodes, 1);
  await f.mark(1);
  assert.equal((await shared())[0].remainingEpisodes, 0);
  assert.deepEqual(await f.home(), []);
});

test("council regression: TMDB adding S2E1 with undated S2E2 matches cleanly and never hides Home", async t => {
  const n = premieres[0];
  const s1 = Array.from({ length: 13 }, (_, i) => ({
    show_id: n.tmdbId, id: n.anchor.id - 12 + i, episode_number: i + 1, season_number: 1, air_date: n.anchor.day,
  }));
  const detailsWithUndatedE2 = {
    id: n.tmdbId, external_ids: { imdb_id: n.imdbId },
    seasons: [{ season_number: 1, episode_count: 13 }, { season_number: 2, episode_count: 2 }],
    number_of_episodes: 15,
  };
  const s2Good = [
    { show_id: n.tmdbId, id: 700001, season_number: 2, episode_number: 1, air_date: day, name: "Premiere" },
    { show_id: n.tmdbId, id: 700002, season_number: 2, episode_number: 2, air_date: null, name: "Episode 2" },
  ];
  const canonical = readCanonical(n, detailsWithUndatedE2, [
    { season_number: 1, episodes: s1 }, { season_number: 2, episodes: s2Good },
  ]);
  assert.equal(canonical?.length, 2);
  assert.equal(canonical[1].id, 700001);
  // Undated episode before/inside the premiere batch must still fail closed.
  assert.equal(readCanonical(n, detailsWithUndatedE2, [
    { season_number: 1, episodes: s1 },
    { season_number: 2, episodes: [{ ...s2Good[0], air_date: null }, { ...s2Good[1], air_date: day }] },
  ]), null);
  // Even if episodeWindow stayed waiting without targets when canonical releasedEpisodes rises
  // (e.g. Details refreshed TMDB before the worker), Home must never clamp away the real release.
  const f = fixture(t, one);
  await f.update({ ...f.pendingListing, ready: false });
  await f.jump(time);
  await f.update(undefined, 51);
  assert.deepEqual(await f.home(true), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
});

test("council regression: date-only premiere with pre-populated TMDB targets publishes at availableAt without another import", async t => {
  const dayEndsAt = Date.parse("2027-01-16T16:00:00Z");
  const dateOnlyOne = {
    ...one,
    episodes: [{ ...one.episodes[0], precise: false, availableAt: dayEndsAt }],
  };
  const f = fixture(t, dateOnlyOne);
  // First, early listing exists while TMDB still has no S2 (targets: []).
  await f.jump(dayEndsAt - 7 * 86400000);
  await f.update({ group: dateOnlyOne, phase: "waiting", targets: [], ready: false }, 50);
  // 6 days before release: TMDB adds S2E1; ready stays false, no premature timer or Home card.
  await f.jump(dayEndsAt - 6 * 86400000);
  await f.update({ group: dateOnlyOne, phase: "waiting", targets: [rows[0]], ready: false }, 50);
  assert.deepEqual(await f.home(true), []);
  // 39 hours before release (inside 48h arming window): ready flips true and arms publishListingPage.
  await f.jump(dayEndsAt - 39 * 3600000);
  await f.update({ group: dateOnlyOne, phase: "waiting", targets: [rows[0]], ready: true }, 50);
  assert.deepEqual(await f.home(true), []);
  // Overnight import on release day: TMDB already reports releasedEpisodes = 51 before 16:00Z.
  await f.jump(Date.parse("2027-01-16T00:15:00Z"));
  await f.update({ group: dateOnlyOne, phase: "waiting", targets: [rows[0]], ready: true }, 51);
  assert.deepEqual(await f.home(true), []);
  assert.deepEqual(await f.home(false), []);
  // At 16:00Z, publishListingPage fires automatically without another worker import.
  await f.jump(dayEndsAt);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "matched");
  assert.deepEqual(await f.home(true), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
});

test("council regression: early mark before TMDB catches up settles at dayEndsAt and clears stale release signal", async t => {
  const dayEndsAt = Date.parse("2027-01-16T16:00:00Z");
  const dateOnlyOne = {
    ...one,
    episodes: [{ ...one.episodes[0], precise: false, availableAt: dayEndsAt }],
  };
  const f = fixture(t, dateOnlyOne);
  await f.jump(Date.parse("2027-01-15T12:00:00Z"));
  await f.update({ group: dateOnlyOne, phase: "waiting", targets: [], ready: true }, 50);
  await f.mark(1, { confirmedEarly: true });
  await f.jump(Date.parse("2027-01-16T00:15:00Z"));
  await f.update({ group: dateOnlyOne, phase: "waiting", targets: [rows[0]], ready: true }, 51);
  assert.deepEqual(await f.home(true), []);
  await f.jump(dayEndsAt);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "matched");
  assert.equal(f.tables.watchedEpisodes.length, 51);
  assert.equal(f.tables.watchedEpisodes.at(-1).watchedAt, Date.parse("2027-01-15T12:00:00Z"));
  assert.equal(f.tables.userShows[0].listingReceipts, undefined);
  assert.equal(f.tables.userShows[0].newEpisodeSignalAt, undefined);
  assert.deepEqual(await f.home(true), []);
  assert.deepEqual(await f.home(false), []);
});

test("council regression: withdrawn premiere never clamps a later moved TMDB release on Home", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.update({ withdrawal: [800] });
  assert.equal(f.tables.shows[0].episodeWindow.phase, "withdrawn");
  // One week later, TMDB and TVMaze release the episode on Jan 23; check Jan 23 and Jan 24.
  await f.jump(Date.parse("2027-01-23T12:00:00Z"));
  await f.update(undefined, 51, {
    latestReleased: { seasonNumber: 2, episodeNumber: 1, airDate: "2027-01-23", airTimestamp: Date.parse("2027-01-23") },
  });
  assert.deepEqual(await f.home(true), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
  await f.jump(Date.parse("2027-01-24T12:00:00Z"));
  assert.deepEqual(await f.home(true), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
  // A future-season notice with a new anchor can replace a withdrawn window.
  const nextSeason = {
    ...one, previous: 51,
    anchor: { season: 2, episode: 1, id: 151, title: "New story 1", day: "2027-01-23" },
    episodes: [{ ...one.episodes[0], id: 901, season: 3, episode: 1, day: "2028-01-16", availableAt: Date.parse("2028-01-16T12:00:00Z") }],
  };
  await f.update({ group: nextSeason, phase: "waiting", targets: [], ready: false }, 51);
  assert.equal(f.tables.shows[0].episodeWindow.group.anchor.id, 151);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "waiting");
});

test("council regression: checklistGap retires on same-season continuation and undated later episodes without hiding Home", async t => {
  const item = { media_type: "tv", tmdb_id: 501, tvmaze_id: 701, imdb_id: keys.imdbId };
  const s1Eps = Array.from({ length: 50 }, (_, i) => ({
    show_id: 501, id: 101 + i, season_number: 1, episode_number: i + 1, air_date: "2022-01-01",
  }));
  const tmdbFinished = {
    id: 501, external_ids: { imdb_id: keys.imdbId }, number_of_episodes: 50,
    seasons: [{ season_number: 1, episode_count: 50 }], last_episode_to_air: s1Eps[49], next_episode_to_air: null,
  };
  const boundary = checklistBoundary(item, tmdbFinished, [{ season_number: 1, episodes: s1Eps }], time - 86400000);
  const tvMazeList = [
    ...s1Eps.map((e, i) => ({ id: 500 + i, type: "regular", season: 1, number: i + 1, airdate: e.air_date })),
    { id: 900, type: "regular", season: 2, number: 1, airdate: day },
  ];
  const initialGap = scheduleOnlyEntries(boundary, tvMazeList, time - 86400000);
  assert.equal(initialGap.entries.length, 1);
  // Protect checklist while TMDB is behind, then verify tmdbCoverage retires gap on same-season continuation (S1E51).
  const f = fixture(t, one);
  await f.update(undefined, 50, { checklistGap: initialGap });
  assert.equal(f.tables.shows[0].checklistGap.entries.length, 1);
  assert.deepEqual(await f.home(true), []);
  assert.deepEqual(await f.home(false), []);
  const s1Continued = [...s1Eps, { show_id: 501, id: 151, season_number: 1, episode_number: 51, air_date: day }];
  const tmdbContinued = { ...tmdbFinished, number_of_episodes: 51, seasons: [{ season_number: 1, episode_count: 51 }], last_episode_to_air: s1Continued[50] };
  const contCoverage = tmdbCoverage(item, tmdbContinued, [{ season_number: 1, episodes: s1Continued }]);
  assert.deepEqual(contCoverage, { previous: 51, season: 1, entries: [] });
  await f.jump(time);
  await f.update(undefined, 51, { checklistGap: contCoverage });
  assert.equal(f.tables.shows[0].checklistGap, undefined);
  assert.deepEqual(await f.home(true), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
  // Also test new season with undated S2E2: tmdbCoverage reports previous: 51, season: 2, entries: [].
  const tmdbS2Undated = {
    ...tmdbFinished, number_of_episodes: 52,
    seasons: [{ season_number: 1, episode_count: 50 }, { season_number: 2, episode_count: 2 }],
    last_episode_to_air: { season_number: 2, episode_number: 1 },
  };
  const undatedCoverage = tmdbCoverage(item, tmdbS2Undated, [{
    season_number: 2,
    episodes: [
      { show_id: 501, id: 151, season_number: 2, episode_number: 1, air_date: day },
      { show_id: 501, id: 152, season_number: 2, episode_number: 2, air_date: null },
    ],
  }]);
  assert.deepEqual(undatedCoverage, { previous: 51, season: 2, entries: [] });
  // Negative check: undated S2E1 only (0 dated in S2) keeps previous at 50 so checklistGap is not prematurely cleared.
  const onlyUndated = tmdbCoverage(item, {
    ...tmdbFinished, number_of_episodes: 51,
    seasons: [{ season_number: 1, episode_count: 50 }, { season_number: 2, episode_count: 1 }],
    next_episode_to_air: { season_number: 2, episode_number: 1 },
  }, [{ season_number: 2, episodes: [{ show_id: 501, id: 151, season_number: 2, episode_number: 1, air_date: null }] }]);
  assert.deepEqual(onlyUndated, { previous: 50, season: 1, entries: [] });
  // Ensure protectChecklist still caps TVMaze-only counts when checklistGap is active.
  const guarded = {
    expectedShowVersion: showRefreshVersion(f.tables.shows[0]),
    checklistGap: initialGap, releasedEpisodes: 51, totalEpisodes: 51,
  };
  f.tables.shows[0].releasedEpisodes = 50;
  guarded.expectedShowVersion = showRefreshVersion(f.tables.shows[0]);
  protectChecklist(guarded);
  assert.equal(guarded.releasedEpisodes, 50);
  // Check noticeGap produces an explicit gap for noticed shows when TMDB is still at base.
  const nGap = noticeGap(premieres[0], 13, [{ id: 3872265, type: "regular", season: 2, number: 1, airdate: day }]);
  assert.equal(nGap.entries.length, 1);
});

test("council regression: confirmed TVMaze withdrawal cancels an armed listing during TMDB outage while keeping receipts", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  await f.update({ withdrawal: [800] });
  await f.jump(time + 1000);
  assert.deepEqual(await f.home(true), []);
  assert.equal(f.tables.userShows[0].listingReceipts.length, 1);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "withdrawn");
});

test("council regression: displaced distinctive titles and drifting target identities go to review", async t => {
  const twoGroup = {
    ...parent,
    episodes: [
      { id: 800, season: 3, episode: 1, title: "North", day, precise: true, availableAt: time, runtime: 40 },
      { id: 801, season: 3, episode: 2, title: "Episode 2", day, precise: true, availableAt: time, runtime: 40 },
    ],
  };
  const displacedTargets = [
    { id: 151, season: 1, episode: 51, title: "Episode 51", day, runtime: 40 },
    { id: 152, season: 1, episode: 52, title: "North", day, runtime: 40 },
  ];
  assert.equal(matchRelease(twoGroup, [parent.anchor, ...displacedTargets], time + 1000).kind, "review");
  const reversedGroup = {
    ...parent,
    episodes: [
      { id: 800, season: 3, episode: 1, title: "Episode 1", day, precise: true, availableAt: time, runtime: 40 },
      { id: 801, season: 3, episode: 2, title: "North", day, precise: true, availableAt: time, runtime: 40 },
    ],
  };
  const reversedTargets = [
    { id: 151, season: 1, episode: 51, title: "North", day, runtime: 40 },
    { id: 152, season: 1, episode: 52, title: "Episode 52", day, runtime: 40 },
  ];
  assert.equal(matchRelease(reversedGroup, [parent.anchor, ...reversedTargets], time + 1000).kind, "review");
  // Drifting prior targets between updates must also force review instead of auto-matching.
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.update({ group: one, phase: "waiting", targets: [rows[0]], ready: true }, 50);
  await f.jump(time + 100);
  const replaced = { ...rows[0], id: 999999 };
  await f.update({ group: one, phase: "matched", targets: [replaced], ready: true }, 51);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "review");
});

test("council regression: stale season or show unwatch cannot delete a newly transferred watch", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.confirm([rows[0]]);
  await f.jump(time + 100);
  assert.equal(f.tables.watchedEpisodes.length, 51);
  assert.equal(f.tables.watchedEpisodes.at(-1).episode, 51);
  const staleShow = { ...keys, title: "Five-year return", totalEpisodes: 50, releasedEpisodes: 50, totalSeasons: 1, lastUpdated: 1 };
  // New client with stale confirmedEpisodes (1..50) rejects with WATCH_RANGE_CHANGED.
  await assert.rejects(
    shows.unmarkSeasonWatched._handler(f.ctx, {
      show: staleShow, season: 1, confirmedEpisodes: Array.from({ length: 50 }, (_, i) => i + 1),
    }),
    /WATCH_RANGE_CHANGED/
  );
  assert.equal(f.tables.watchedEpisodes.length, 51);
  // Older client (no confirmedEpisodes, stale totalEpisodes: 50) preserves the transferred S1E51 watch.
  const olderRes = await shows.unmarkSeasonWatched._handler(f.ctx, { show: staleShow, season: 1 });
  assert.equal(olderRes.removedCount, 50);
  assert.equal(f.tables.watchedEpisodes.length, 1);
  assert.equal(f.tables.watchedEpisodes[0].episode, 51);
  assert.equal(f.tables.watchedEpisodes[0].watchedAt, time);
  assert.equal(f.tables.watchedEpisodes[0].listingOrigins.length, 1);
  // Updated client explicitly confirming episode 51 can remove it.
  const freshShow = { ...staleShow, totalEpisodes: 51, releasedEpisodes: 51 };
  const clearRes = await shows.unmarkSeasonWatched._handler(f.ctx, {
    show: freshShow, season: 1, confirmedEpisodes: [51],
  });
  assert.equal(clearRes.removedCount, 1);
  assert.equal(f.tables.watchedEpisodes.length, 0);
});

test("council regression: shared show stored as ended stays eligible in Watching With Others through waiting listing", async t => {
  const f = fixture(t, one, { status: "watching", watchingWithOthers: true });
  f.tables.shows[0].status = "ended";
  await f.update(f.pendingListing, 50, { releaseState: "caught_up" });
  assert.equal(f.tables.userShows[0].status, "watching");
  await f.jump(time);
  const shared = await shows.getHomeWatchingWithOthersFeed._handler(f.ctx, { includeListings: true });
  assert.equal(shared.length, 1);
  assert.equal(shared[0].remainingEpisodes, 1);
  assert.deepEqual(await f.home(true), []);
  // Also verify a completed shared viewer resumes when a verified listing becomes due.
  f.tables.userShows[0].status = "completed";
  await f.update({ ...f.pendingListing, group: { ...one, episodes: [{ ...one.episodes[0], availableAt: time + 60000 }] } }, 50);
  await f.jump(time + 60000);
  assert.equal(f.tables.userShows[0].status, "watching");
  assert.equal((await shows.getHomeWatchingWithOthersFeed._handler(f.ctx, { includeListings: true }))[0].remainingEpisodes, 1);
});

test("council regression: worker leaves an unregistered continuation alone and withdraws a noticed premiere on TMDB outage", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const scheduler = await import("./schedule-confidence.mjs");
  const prevKey = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "mock";
  try {
    // 1. Noticed show (Lord of Mysteries) armed, then TMDB returns HTTP 500 while TVMaze withdraws episode 3872265.
    const n = premieres[0];
    const olderTvMaze = Array.from({ length: 13 }, (_, i) => ({
      id: n.lastTvmazeId - 12 + i, type: "regular", season: 1, number: i + 1, airdate: n.anchor.day,
    }));
    const fetchMock = t.mock.method(globalThis, "fetch", async url => {
      const p = new URL(url).pathname;
      if (p.includes(`/tv/${n.tmdbId}`)) return Response.json({ status_message: "outage" }, { status: 500 });
      if (p.endsWith(`/shows/${n.tvmazeId}/episodes`)) return Response.json(olderTvMaze);
      if (p.endsWith(`/shows/${n.tvmazeId}`)) return Response.json({ id: n.tvmazeId, name: "Lord of Mysteries" });
      return Response.json({});
    });
    const db1 = new DatabaseSync(":memory:");
    scheduler.initDb(db1);
    const now1 = Date.parse("2027-01-16T00:15:00Z");
    scheduler.upsertLibraryItem(db1, {
      projectionId: "p1", userShowId: "u1", userId: "me", showId: "s1", mediaType: "tv",
      title: "Lord of Mysteries", status: "completed", showStatus: "returning",
      watchedEpisodesCount: 13, remainingEpisodes: 0, totalEpisodes: 13, releasedEpisodes: 13,
      lastWatchedAt: 100, showVersion: "[13,13,1,1]", tmdbId: n.tmdbId, tvmazeId: n.tvmazeId, imdbId: n.imdbId,
    });
    await scheduler.reconcile(db1, { nowMs: now1, fetchProviders: true });
    const deltas1 = db1.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(deltas1.length, 1);
    assert.deepEqual(deltas1[0].listingUpdate, { withdrawal: n.episodeIds });
    db1.close();
    fetchMock.mock.restore();

    // 2. An unregistered show gets no gap on either night, even when TMDB continues the same season.
    const s1 = Array.from({ length: 10 }, (_, i) => ({
      show_id: 601, id: 1001 + i, season_number: 1, episode_number: i + 1, air_date: "2023-01-01",
    }));
    const s2 = Array.from({ length: 10 }, (_, i) => ({
      show_id: 601, id: 2001 + i, season_number: 2, episode_number: i + 1, air_date: "2024-01-01",
    }));
    let phase = "gap";
    const fetchMock2 = t.mock.method(globalThis, "fetch", async url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/tv/601")) {
        if (phase === "gap") {
          return Response.json({
            id: 601, name: "Continuation Show", status: "Returning Series", number_of_episodes: 20,
            external_ids: { imdb_id: "tt6010001" },
            seasons: [{ season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 10 }],
            last_episode_to_air: s2[9], next_episode_to_air: null,
          });
        }
        const s2e11 = { show_id: 601, id: 2011, season_number: 2, episode_number: 11, air_date: "2027-02-01" };
        return Response.json({
          id: 601, name: "Continuation Show", status: "Returning Series", number_of_episodes: 21,
          external_ids: { imdb_id: "tt6010001" },
          seasons: [{ season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 11 }],
          last_episode_to_air: s2e11, next_episode_to_air: null,
        });
      }
      if (p.endsWith("/tv/601/season/2")) {
        const eps = phase === "gap" ? s2 : [...s2, { show_id: 601, id: 2011, season_number: 2, episode_number: 11, air_date: "2027-02-01" }];
        return Response.json({ season_number: 2, episodes: eps });
      }
      if (p.endsWith("/shows/801/episodes")) {
        return Response.json([
          ...s1.map((e, i) => ({ id: 3001 + i, type: "regular", season: 1, number: i + 1, airdate: e.air_date })),
          ...s2.map((e, i) => ({ id: 4001 + i, type: "regular", season: 2, number: i + 1, airdate: e.air_date })),
          { id: 5001, type: "regular", season: 3, number: 1, airdate: "2027-02-01" },
        ]);
      }
      if (p.endsWith("/shows/801")) return Response.json({ id: 801, name: "Continuation Show" });
      return Response.json({});
    });
    const db2 = new DatabaseSync(":memory:");
    scheduler.initDb(db2);
    const seedShow = {
      projectionId: "p2", userShowId: "u2", userId: "me", showId: "s2", mediaType: "tv",
      title: "Continuation Show", status: "completed", showStatus: "returning",
      watchedEpisodesCount: 20, remainingEpisodes: 0, totalEpisodes: 20, releasedEpisodes: 20,
      lastWatchedAt: 100, showVersion: "[20,20,2,1]", tmdbId: 601, tvmazeId: 801, imdbId: "tt6010001",
    };
    scheduler.upsertLibraryItem(db2, seedShow);
    await scheduler.reconcile(db2, { nowMs: Date.parse("2027-01-25T00:15:00Z"), fetchProviders: true });
    const gapDeltas = db2.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(gapDeltas.length, 1);
    assert.equal(gapDeltas[0].checklistGap, undefined);
    assert.equal(gapDeltas[0].releasedEpisodes, 20);
    db2.prepare("UPDATE convex_deltas SET applied_at = 1").run();
    phase = "continued";
    await scheduler.reconcile(db2, { nowMs: Date.parse("2027-02-02T00:15:00Z"), fetchProviders: true });
    const clearDeltas = db2.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(clearDeltas.length, 1);
    assert.equal(clearDeltas[0].checklistGap, undefined);
    assert.equal(clearDeltas[0].releasedEpisodes, 21);
    db2.close();
    fetchMock2.mock.restore();
  } finally {
    if (prevKey === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = prevKey;
  }
});

test("council regression: opening Details with fresher TMDB clears stale checklistGap immediately", async t => {
  const f = fixture(t, one);
  await f.update(undefined, 50, { checklistGap: { previous: 50, season: 1, entries: [{ season: 2, episode: 1, day }] } });
  assert.equal(f.tables.shows[0].checklistGap.entries.length, 1);
  await shows.upsertShowByInternalId._handler(f.ctx, {
    showId: "s",
    expectedVersion: showRefreshVersion(f.tables.shows[0]),
    show: { ...keys, title: "Five-year return", totalEpisodes: 51, releasedEpisodes: 51, totalSeasons: 2, lastUpdated: time },
  });
  assert.equal(f.tables.shows[0].checklistGap, undefined);
});

test("round 3 regression: TMDB outage holds Lord of Mysteries but leaves ordinary returns alone", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const scheduler = await import("./schedule-confidence.mjs");
  const shared = await import("./shared-catalogue.mjs");
  const prevKey = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "mock";
  try {
    const n = premieres[0];
    const olderTvMaze = Array.from({ length: 13 }, (_, i) => ({
      id: n.lastTvmazeId - 12 + i, type: "regular", season: 1, number: i + 1, airdate: n.anchor.day,
    }));
    const tvMazeWithPremiere = [
      ...olderTvMaze,
      { id: n.episodeIds[0], type: "regular", season: 2, number: 1, airdate: n.day, airtime: "", airstamp: `${n.day}T12:00:00+00:00` },
    ];
    let tmdbDown = false;
    const fetchMock = t.mock.method(globalThis, "fetch", async url => {
      const p = new URL(url).pathname;
      if (p.includes(`/tv/${n.tmdbId}`)) {
        if (tmdbDown) return Response.json({ status_message: "outage" }, { status: 500 });
        if (p.endsWith("/season/1")) {
          return Response.json({
            id: 901, season_number: 1,
            episodes: Array.from({ length: 13 }, (_, i) => ({
              show_id: n.tmdbId, id: n.anchor.id - 12 + i, season_number: 1, episode_number: i + 1, air_date: n.anchor.day,
            })),
          });
        }
        return Response.json({
          id: n.tmdbId, name: "Lord of Mysteries", status: "Returning Series", number_of_episodes: 13,
          external_ids: { imdb_id: n.imdbId },
          seasons: [{ id: 901, season_number: 1, episode_count: 13 }],
          last_episode_to_air: { id: n.anchor.id, season_number: 1, episode_number: 13, air_date: n.anchor.day },
          next_episode_to_air: null,
        });
      }
      if (p.endsWith(`/shows/${n.tvmazeId}/episodes`)) return Response.json(tvMazeWithPremiere);
      if (p.endsWith(`/shows/${n.tvmazeId}`)) return Response.json({ id: n.tvmazeId, name: "Lord of Mysteries" });
      return Response.json({});
    });
    const db = new DatabaseSync(":memory:");
    scheduler.initDb(db);
    scheduler.upsertLibraryItem(db, {
      projectionId: "p1", userShowId: "u1", userId: "me", showId: "s1", mediaType: "tv",
      title: "Lord of Mysteries", status: "completed", showStatus: "returning",
      watchedEpisodesCount: 13, remainingEpisodes: 0, totalEpisodes: 13, releasedEpisodes: 13,
      lastWatchedAt: 100, showVersion: "[1,13,13,1]", tmdbId: n.tmdbId, tvmazeId: n.tvmazeId, imdbId: n.imdbId,
    });
    const capture = { bindLibrary() {}, observe() {} };
    // Night 1 (Jan 15): healthy import arms the waiting listing and caches TVMaze S2E1 in SQLite.
    await scheduler.reconcile(db, { nowMs: Date.parse("2027-01-15T00:15:00Z"), fetchProviders: true, shared, capture });
    const armed = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(armed.length, 1);
    assert.equal(armed[0].releasedEpisodes, 13);
    assert.equal(armed[0].listingUpdate.phase, "waiting");
    assert.equal(armed[0].listingUpdate.ready, true);
    db.prepare("UPDATE convex_deltas SET applied_at = 1").run();

    // Night 2 (Jan 16 00:15Z, ~16h before 16:00Z): TMDB returns HTTP 500 while TVMaze still lists S2E1.
    tmdbDown = true;
    await scheduler.reconcile(db, { nowMs: Date.parse("2027-01-16T00:15:00Z"), fetchProviders: true, shared, capture });
    const outageDeltas = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    for (const d of outageDeltas) {
      assert.equal(d.releasedEpisodes, 13);
      assert.equal(d.latestReleased, undefined);
      assert.equal(d.listingUpdate, undefined);
    }
    db.close();
    fetchMock.mock.restore();

    // An ordinary return still uses the cached TVMaze date during a TMDB HTTP 500 outage.
    const s1 = Array.from({ length: 10 }, (_, i) => ({
      show_id: 609, id: 1901 + i, season_number: 1, episode_number: i + 1, air_date: "2023-01-01",
    }));
    const s2 = Array.from({ length: 10 }, (_, i) => ({
      show_id: 609, id: 2901 + i, season_number: 2, episode_number: i + 1, air_date: "2024-01-01",
    }));
    let ordDown = false;
    const fetchMockOrd = t.mock.method(globalThis, "fetch", async url => {
      const p = new URL(url).pathname;
      if (p.includes("/tv/609")) {
        if (ordDown) return Response.json({ status_message: "outage" }, { status: 500 });
        if (p.endsWith("/season/2")) return Response.json({ season_number: 2, episodes: s2 });
        return Response.json({
          id: 609, name: "Ordinary Gap Show", status: "Returning Series", number_of_episodes: 20,
          external_ids: { imdb_id: "tt6090009" },
          seasons: [{ season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 10 }],
          last_episode_to_air: s2[9], next_episode_to_air: null,
        });
      }
      if (p.endsWith("/shows/809/episodes")) {
        return Response.json([
          ...s1.map((e, i) => ({ id: 3901 + i, type: "regular", season: 1, number: i + 1, airdate: e.air_date })),
          ...s2.map((e, i) => ({ id: 4901 + i, type: "regular", season: 2, number: i + 1, airdate: e.air_date })),
          { id: 5901, type: "regular", season: 3, number: 1, airdate: "2027-02-01" },
        ]);
      }
      if (p.endsWith("/shows/809")) return Response.json({ id: 809, name: "Ordinary Gap Show" });
      return Response.json({});
    });
    const dbOrd = new DatabaseSync(":memory:");
    scheduler.initDb(dbOrd);
    scheduler.upsertLibraryItem(dbOrd, {
      projectionId: "p9", userShowId: "u9", userId: "me", showId: "s9", mediaType: "tv",
      title: "Ordinary Gap Show", status: "completed", showStatus: "returning",
      watchedEpisodesCount: 20, remainingEpisodes: 0, totalEpisodes: 20, releasedEpisodes: 20,
      lastWatchedAt: 100, showVersion: "[1,20,20,2]", tmdbId: 609, tvmazeId: 809, imdbId: "tt6090009",
    });
    await scheduler.reconcile(dbOrd, { nowMs: Date.parse("2027-01-31T00:15:00Z"), fetchProviders: true, shared, capture });
    dbOrd.prepare("UPDATE convex_deltas SET applied_at = 1").run();
    ordDown = true;
    await scheduler.reconcile(dbOrd, { nowMs: Date.parse("2027-02-01T00:15:00Z"), fetchProviders: true, shared, capture });
    const ordOutageDeltas = dbOrd.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(ordOutageDeltas.length, 1);
    assert.equal(ordOutageDeltas[0].checklistGap, undefined);
    assert.equal(ordOutageDeltas[0].releasedEpisodes, 21);
    assert.equal(ordOutageDeltas[0].latestReleased.airDate, "2027-02-01");
    dbOrd.close();
    fetchMockOrd.mock.restore();
  } finally {
    if (prevKey === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = prevKey;
  }
});

test("round 3 regression: watched early listing never pops back onto Home after Details refreshes TMDB before nightly import", async t => {
  const f = fixture(t, one);
  // Add a second viewer ("friend", already in users table) who has NOT marked the early listing.
  await f.ctx.db.insert("userShows", {
    userId: "friend", showId: "s", status: "completed",
    watchedEpisodesCount: 50, addedAt: 1, lastWatchedAt: 50,
  });
  for (let i = 1; i <= 50; i++) {
    await f.ctx.db.insert("watchedEpisodes", {
      userId: "friend", showId: "s", season: 1, episode: i, watchedAt: i,
    });
  }
  const otherCtx = { ...f.ctx, auth: { getUserIdentity: async () => ({ subject: "friend|session" }) } };
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  assert.deepEqual(await f.home(true), []);
  assert.deepEqual(await f.home(false), []);
  // TMDB adds S2E1 after airtime, and someone opens Details before nightly import matches the window.
  await f.update(undefined, 51);
  // Receipted viewer stays hidden on BOTH 0.1.12 and older 0.1.10/0.1.11 clients.
  assert.deepEqual(await f.home(true), []);
  assert.deepEqual(await f.home(false), []);
  // Unwatched viewer sees the real canonical episode immediately.
  assert.deepEqual(await f.home(true, otherCtx), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false, otherCtx), [[50, 51, 1]]);
  // If TMDB adds episode 2 as well (52), receipted viewer sees 51/52 (only 1 left).
  await f.update(undefined, 52);
  assert.deepEqual(await f.home(true), [[51, 52, 1]]);
  assert.deepEqual(await f.home(false), [[51, 52, 1]]);
});

test("round 3 regression: pre-populated holdUntil suppresses continuation schedule rows, Details advance, auto-pause resume, and supports staggered premieres", async t => {
  const lateTime = Date.parse(day + "T16:00:00Z");
  const dateOnlyGroup = {
    ...parent,
    episodes: [{ id: 800, season: 3, episode: 1, title: "Episode 1", day, precise: false, availableAt: lateTime, runtime: 40 }],
  };
  const f = fixture(t, dateOnlyGroup);
  // Add an auto-paused viewer ("friend") with an older backlog (40/50) to verify no premature resume at 00:15Z.
  const pausedId = await f.ctx.db.insert("userShows", {
    userId: "friend", showId: "s", status: "paused",
    autoPausedAt: Date.parse("2026-01-01T00:00:00Z"),
    watchedEpisodesCount: 40, addedAt: 1, lastWatchedAt: Date.parse("2025-12-01T00:00:00Z"),
  });
  for (let i = 1; i <= 40; i++) {
    await f.ctx.db.insert("watchedEpisodes", {
      userId: "friend", showId: "s", season: 1, episode: i, watchedAt: i,
    });
  }
  const pausedCtx = { ...f.ctx, auth: { getUserIdentity: async () => ({ subject: "friend|session" }) } };
  await f.jump(Date.parse("2027-01-15T12:00:00Z"));
  await f.update({ group: dateOnlyGroup, phase: "waiting", targets: [], ready: true }, 50);
  // At 00:15Z before 16:00Z, Details refresh must NOT advance releasedEpisodes past 50.
  await f.jump(Date.parse(day + "T00:15:00Z"));
  const blockedDetails = await shows.upsertShowByInternalId._handler(f.ctx, {
    showId: "s",
    expectedVersion: showRefreshVersion(f.tables.shows[0]),
    show: { ...keys, title: "Five-year return", totalEpisodes: 51, releasedEpisodes: 51, totalSeasons: 1, lastUpdated: Date.now() },
  });
  assert.equal(blockedDetails, null);
  assert.equal(f.tables.shows[0].releasedEpisodes, 50);

  // Nightly import at 00:15Z brings TMDB continuation S1E51 (date-only) as waiting target.
  await f.update({ group: dateOnlyGroup, phase: "waiting", targets: [rows[0]], ready: true }, 51);
  // Active Home, Today's Scheduled Watchlist Feed, and Future Upcoming Counts must ALL stay empty before 16:00Z!
  assert.deepEqual(await f.home(true), []);
  assert.deepEqual(await f.home(false), []);
  const todayScheduled = await schedule.getTodayScheduledWatchlistFeed._handler(f.ctx, { date: day });
  assert.deepEqual(todayScheduled, []);
  const futureCounts = await schedule.getFutureUpcomingCountsForWatchlist._handler(f.ctx, {
    startDate: day, endDate: day, timeZone: "UTC",
  });
  assert.deepEqual(futureCounts, []);
  // Auto-paused viewer must NOT be resumed 16h early.
  assert.equal(f.tables.userShows.find(u => u._id === pausedId).status, "paused");
  assert.deepEqual(await f.home(true, pausedCtx), []);
  // Bulk marking S1E51 before 16:00Z must be rejected by requireReleasedEpisodes via currentSlots/pendingEpisodeKeys.
  await assert.rejects(
    shows.batchMarkEpisodesWatched._handler(f.ctx, {
      show: { ...keys, title: "Five-year return", totalEpisodes: 51, releasedEpisodes: 51, totalSeasons: 1, lastUpdated: Date.now() },
      episodes: [{ season: 1, episode: 51 }],
    }),
    /not aired yet/i
  );

  // At 16:00Z, publishListingPage fires: window matches, Home + Today schedule show S1E51, auto-paused viewer resumes!
  await f.jump(lateTime);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "matched");
  assert.deepEqual(await f.home(true), [[50, 51, 1]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
  const scheduledAfter = await schedule.getTodayScheduledWatchlistFeed._handler(f.ctx, { date: day });
  assert.equal(scheduledAfter.length, 1);
  assert.equal(scheduledAfter[0].id, "tmdb:tv:501");
  assert.equal(scheduledAfter[0].remainingEpisodes, 1);
  assert.equal(f.tables.userShows.find(u => u._id === pausedId).status, "watching");

  // Staggered two-episode premiere: Ep1 at 16:00Z, Ep2 at 17:00Z with TMDB targets already present.
  const t1 = Date.parse(day + "T16:00:00Z");
  const t2 = Date.parse(day + "T17:00:00Z");
  const staggered = {
    ...parent,
    episodes: [
      { id: 800, season: 3, episode: 1, title: "Episode 1", day, precise: true, availableAt: t1, runtime: 40 },
      { id: 801, season: 3, episode: 2, title: "Episode 2", day, precise: true, availableAt: t2, runtime: 40 },
    ],
  };
  const f2 = fixture(t, staggered);
  await f2.jump(Date.parse(day + "T15:00:00Z"));
  await f2.update({ group: staggered, phase: "waiting", targets: [], ready: true }, 50);
  await f2.update({ group: staggered, phase: "waiting", targets: rows.slice(0, 2), ready: true }, 52);
  assert.deepEqual(await f2.home(true), []);
  await f2.jump(t1);
  // At 16:00Z, Ep1 opens immediately (50/51) while Ep2 stays held until 17:00Z!
  assert.deepEqual(await f2.home(true), [[50, 51, 1]]);
  await f2.jump(t2);
  assert.equal(f2.tables.shows[0].episodeWindow.phase, "matched");
  assert.deepEqual(await f2.home(true), [[50, 52, 2]]);
});

test("round 3 regression: shared-mode worker skips checklistGap for unregistered placeholders and continuations", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const scheduler = await import("./schedule-confidence.mjs");
  const shared = await import("./shared-catalogue.mjs");
  const prevKey = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "mock";
  try {
    const s1 = Array.from({ length: 10 }, (_, i) => ({
      show_id: 602, id: 1101 + i, season_number: 1, episode_number: i + 1, air_date: "2023-01-01",
    }));
    const s2 = Array.from({ length: 10 }, (_, i) => ({
      show_id: 602, id: 2101 + i, season_number: 2, episode_number: i + 1, air_date: "2024-01-01",
    }));
    let phase = "gap";
    const fetchMock = t.mock.method(globalThis, "fetch", async url => {
      const p = new URL(url).pathname;
      if (p.endsWith("/tv/602")) {
        if (phase === "gap") {
          return Response.json({
            id: 602, name: "Shared Gap Show", status: "Returning Series", number_of_episodes: 20,
            external_ids: { imdb_id: "tt6020002" },
            seasons: [{ season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 10 }],
            last_episode_to_air: s2[9], next_episode_to_air: null,
          });
        }
        if (phase === "undated_s3") {
          return Response.json({
            id: 602, name: "Shared Gap Show", status: "Returning Series", number_of_episodes: 21,
            external_ids: { imdb_id: "tt6020002" },
            seasons: [
              { season_number: 1, episode_count: 10 },
              { season_number: 2, episode_count: 10 },
              { season_number: 3, episode_count: 1 },
            ],
            last_episode_to_air: s2[9],
            next_episode_to_air: { id: 3101, season_number: 3, episode_number: 1, air_date: null },
          });
        }
        const s2e11 = { show_id: 602, id: 2111, season_number: 2, episode_number: 11, air_date: "2027-02-01" };
        return Response.json({
          id: 602, name: "Shared Gap Show", status: "Returning Series", number_of_episodes: 21,
          external_ids: { imdb_id: "tt6020002" },
          seasons: [{ season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 11 }],
          last_episode_to_air: s2e11, next_episode_to_air: null,
        });
      }
      if (p.endsWith("/tv/602/season/2")) {
        const eps = phase === "continued"
          ? [...s2, { show_id: 602, id: 2111, season_number: 2, episode_number: 11, air_date: "2027-02-01" }]
          : s2;
        return Response.json({ season_number: 2, episodes: eps });
      }
      if (p.endsWith("/tv/602/season/3")) {
        return Response.json({
          season_number: 3,
          episodes: [{ show_id: 602, id: 3101, season_number: 3, episode_number: 1, air_date: null }],
        });
      }
      if (p.endsWith("/shows/802/episodes")) {
        return Response.json([
          ...s1.map((e, i) => ({ id: 3101 + i, type: "regular", season: 1, number: i + 1, airdate: e.air_date })),
          ...s2.map((e, i) => ({ id: 4101 + i, type: "regular", season: 2, number: i + 1, airdate: e.air_date })),
          { id: 5101, type: "regular", season: 3, number: 1, airdate: "2027-02-01" },
        ]);
      }
      if (p.endsWith("/shows/802")) return Response.json({ id: 802, name: "Shared Gap Show" });
      return Response.json({});
    });
    const db = new DatabaseSync(":memory:");
    scheduler.initDb(db);
    scheduler.upsertLibraryItem(db, {
      projectionId: "p2", userShowId: "u2", userId: "me", showId: "s2", mediaType: "tv",
      title: "Shared Gap Show", status: "completed", showStatus: "returning",
      watchedEpisodesCount: 20, remainingEpisodes: 0, totalEpisodes: 20, releasedEpisodes: 20,
      lastWatchedAt: 100, showVersion: "[1,20,20,2]", tmdbId: 602, tvmazeId: 802, imdbId: "tt6020002",
    });
    const capture = { bindLibrary() {}, observe() {} };
    // Night 1: TVMaze alone lists the return.
    await scheduler.reconcile(db, { nowMs: Date.parse("2027-01-25T00:15:00Z"), fetchProviders: true, shared, capture });
    const d1 = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(d1.length, 1);
    assert.equal(d1[0].checklistGap, undefined);
    assert.equal(d1[0].releasedEpisodes, 20);
    db.prepare("UPDATE convex_deltas SET applied_at = 1").run();

    // Night 2: TMDB adds an undated S3E1 placeholder.
    phase = "undated_s3";
    await scheduler.reconcile(db, { nowMs: Date.parse("2027-01-26T00:15:00Z"), fetchProviders: true, shared, capture });
    const d2 = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    for (const d of d2) {
      assert.equal(d.checklistGap, undefined);
      assert.equal(d.releasedEpisodes, 20);
    }
    db.prepare("UPDATE convex_deltas SET applied_at = 1").run();

    // Night 3: TMDB dates S2E11 and advances to 21.
    phase = "continued";
    await scheduler.reconcile(db, { nowMs: Date.parse("2027-02-02T00:15:00Z"), fetchProviders: true, shared, capture });
    const d3 = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(d3.length, 1);
    assert.equal(d3[0].checklistGap, undefined);
    assert.equal(d3[0].releasedEpisodes, 21);
    db.close();
    fetchMock.mock.restore();
  } finally {
    if (prevKey === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = prevKey;
  }
});

test("round 3 regression: confirmed withdrawal invalidates projected userScheduleEvents immediately", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing, 50, {
    upcomingEpisodes: [{ seasonNumber: 3, episodeNumber: 1, airDate: day, airTimestamp: Date.parse(day) }],
  });
  const projId = f.tables.feedProjections[0]._id;
  // Seed an active projected schedule window and a stale userScheduleEvents row for S3E1.
  await f.ctx.db.insert("userScheduleProjectionWindows", {
    userId: "me", scheduleStartDate: "2027-01-01", scheduleEndDate: "2027-01-31",
    projectionUpdatedAt: time, updatedAt: time,
  });
  await f.ctx.db.insert("userScheduleEvents", {
    userId: "me", showId: "s", userShowId: "mine", feedProjectionId: projId,
    routeId: "tmdb:tv:501", mediaType: "tv", sourceMediaType: "tv", sourceProvider: "tvmaze",
    sourceMatchesTracked: true, matchConfidence: "direct_id", title: "Five-year return",
    date: day, seasonNumber: 3, episodeNumber: 1, airDate: day, airtimeMs: Date.parse(day),
    tmdbId: 501, tvmazeId: 701, imdbId: keys.imdbId,
  });
  // Withdraw the listing and prune scheduleCache.
  await f.jump(time);
  await f.update({ withdrawal: [800] }, 50, {
    scheduleCacheProviderPrunes: [{
      sourceProvider: "tvmaze", providerShowId: "tvmaze:701",
      episodes: [{ seasonNumber: 3, episodeNumber: 1, airDate: day }],
    }],
    upcomingEpisodes: [],
  });
  assert.equal(f.tables.shows[0].episodeWindow.phase, "withdrawn");
  assert.equal(f.tables.userScheduleEvents.length, 0);
  const todayFeed = await schedule.getTodayScheduledWatchlistFeed._handler(f.ctx, { date: day });
  assert.deepEqual(todayFeed, []);
  const counts = await schedule.getFutureUpcomingCountsForWatchlist._handler(f.ctx, {
    startDate: day, endDate: day, timeZone: "UTC",
  });
  assert.deepEqual(counts, []);
});

test("round 3 regression: a removed target still counts against a different replacement, and undated displaced titles force review", async t => {
  // 1. Waiting target A -> anchor-only response -> replacement target B must force review!
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.update({ group: one, phase: "waiting", targets: [rows[0]], ready: true }, 50);
  // TMDB removed the row, so the early listing takes over again. The removed
  // row is still remembered.
  await f.update({ group: one, phase: "waiting", targets: [], ready: true }, 50);
  assert.deepEqual(f.tables.shows[0].episodeWindow.targets, []);
  assert.equal(f.tables.shows[0].episodeWindow.priorTargets[0].id, rows[0].id);
  await f.jump(time + 100);
  await f.update({ group: one, phase: "matched", targets: [{ ...rows[0], id: 999888 }], ready: true }, 51);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "review");

  // 2. TVMaze E1 = "North"; TMDB E51 = "Episode 51" (dated) and E52 = "North" (undated) -> review before AND at airtime.
  const n = {
    tmdbId: 501, tvmazeId: 701, imdbId: keys.imdbId, day,
    source: parent.source, dayEndsAt: `${day}T16:00:00Z`,
    anchor: parent.anchor, previous: 50, episodeIds: [800], lastTvmazeId: 799,
    firstPosition: { season: 3, episode: 1 },
  };
  const s1Eps = [
    ...Array.from({ length: 49 }, (_, i) => ({
      show_id: 501, id: 101 + i, season_number: 1, episode_number: i + 1, air_date: "2021-01-01", name: `Ep ${i + 1}`,
    })),
    { show_id: 501, id: 150, season_number: 1, episode_number: 50, air_date: "2022-01-01", name: "Into the night" },
    { show_id: 501, id: 151, season_number: 1, episode_number: 51, air_date: day, name: "Episode 51" },
    { show_id: 501, id: 152, season_number: 1, episode_number: 52, air_date: null, name: "North" },
  ];
  const details = {
    id: 501, external_ids: { imdb_id: keys.imdbId }, number_of_episodes: 52,
    seasons: [{ season_number: 1, episode_count: 52 }],
  };
  const primary = readCanonical(n, details, [{ season_number: 1, episodes: s1Eps }]);
  assert.ok(primary);
  const secondary = {
    episodes: [{ id: 800, season: 3, episode: 1, title: "North", day, precise: false, availableAt: Date.parse(`${day}T16:00:00Z`) }],
  };
  // Before airtime: held as waiting with ambiguous: true, then transitions to review at 16:00Z.
  const beforeAirtime = evaluateNotice(n, primary, secondary, Date.parse(`${day}T00:15:00Z`));
  assert.equal(beforeAirtime.phase, "waiting");
  assert.equal(beforeAirtime.ambiguous, true);
  const f2 = fixture(t, beforeAirtime.group);
  await f2.jump(Date.parse(`${day}T00:15:00Z`));
  await f2.update({ group: beforeAirtime.group, phase: "waiting", targets: [], ready: true }, 50);
  await f2.update(beforeAirtime, 51);
  assert.equal(f2.tables.shows[0].episodeWindow.phase, "waiting");
  assert.equal(f2.tables.shows[0].episodeWindow.ambiguous, true);
  await f2.jump(Date.parse(`${day}T16:00:00Z`));
  assert.equal(f2.tables.shows[0].episodeWindow.phase, "review");
  // After airtime: evaluateNotice directly returns review.
  const afterAirtime = evaluateNotice(n, primary, secondary, Date.parse(`${day}T16:05:00Z`));
  assert.equal(afterAirtime.phase, "review");
});

test("round 3 regression: legacy clients with planned totalEpisodes and equal-size range substitution cannot delete transferred watches", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.confirm([rows[0]]);
  await f.jump(time + 100);
  assert.equal(f.tables.watchedEpisodes.length, 51);
  // Older client already has planned totalEpisodes: 51 and omits releasedEpisodes and confirmed lists.
  const legacyPlannedShow = { ...keys, title: "Five-year return", totalEpisodes: 51, totalSeasons: 1, lastUpdated: 1 };
  // 1. Legacy unmarkSeasonWatched preserves S1E51.
  const legacySeason = await shows.unmarkSeasonWatched._handler(f.ctx, { show: legacyPlannedShow, season: 1 });
  assert.equal(legacySeason.removedCount, 50);
  assert.equal(f.tables.watchedEpisodes.length, 1);
  assert.equal(f.tables.watchedEpisodes[0].episode, 51);
  assert.equal(f.tables.watchedEpisodes[0].watchedAt, time);

  // 2. Legacy clearShowWatched also preserves S1E51.
  const legacyClear = await shows.clearShowWatched._handler(f.ctx, { show: legacyPlannedShow });
  assert.equal(legacyClear.removedCount, 0);
  assert.equal(f.tables.watchedEpisodes.length, 1);
  assert.equal(f.tables.watchedEpisodes[0].episode, 51);

  // 3. Equal-size substitution in unmarkEpisodesWatchedFrom:
  // Add back E49 (normal); viewer opened modal seeing E49+E50 (confirmedCount: 2, confirmedEpisodeKeys: ["1:49", "1:50"]),
  // then E50 was removed elsewhere and E51 is transferred -> must reject WATCH_RANGE_CHANGED!
  f.tables.watchedEpisodes.push({ _id: "w49", userId: "me", showId: "s", season: 1, episode: 49, watchedAt: 49 });
  await assert.rejects(
    shows.unmarkEpisodesWatchedFrom._handler(f.ctx, {
      show: legacyPlannedShow, season: 1, episode: 49,
      confirmedCount: 2, confirmedEpisodeKeys: ["1:49", "1:50"],
    }),
    /WATCH_RANGE_CHANGED/
  );
  assert.equal(f.tables.watchedEpisodes.length, 2);
  // Legacy unmarkEpisodesWatchedFrom (no confirmedEpisodeKeys) removes only E49 and preserves transferred E51.
  const legacyFrom = await shows.unmarkEpisodesWatchedFrom._handler(f.ctx, {
    show: legacyPlannedShow, season: 1, episode: 49, confirmedCount: 2,
  });
  assert.equal(legacyFrom.removedCount, 1);
  assert.equal(f.tables.watchedEpisodes.length, 1);
  assert.equal(f.tables.watchedEpisodes[0].episode, 51);
  // Updated client explicitly confirming ["1:51"] can remove it.
  const explicitFrom = await shows.unmarkEpisodesWatchedFrom._handler(f.ctx, {
    show: legacyPlannedShow, season: 1, episode: 51,
    confirmedCount: 1, confirmedEpisodeKeys: ["1:51"],
  });
  assert.equal(explicitFrom.removedCount, 1);
  assert.equal(f.tables.watchedEpisodes.length, 0);
});

test("round 3 regression: replacing a withdrawn window never freezes Home updates or strands old receipts", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  const receiptAt = f.tables.userShows[0].listingReceipts[0].watchedAt;
  // Withdraw Notice A (episode 800).
  await f.update({ withdrawal: [800] }, 50);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "withdrawn");
  // Replace with rescheduled Notice B (episode 901 on a later day).
  const laterDay = "2027-02-01";
  const laterTime = Date.parse(laterDay + "T12:00:00Z");
  const noticeB = {
    ...parent,
    episodes: [{ id: 901, season: 3, episode: 1, title: "Rescheduled", day: laterDay, precise: true, availableAt: laterTime, runtime: 40 }],
  };
  await f.jump(laterTime - 1000);
  await f.update({ group: noticeB, phase: "waiting", targets: [], ready: true }, 50);
  // Match Notice B (S1E51) while viewer still holds orphaned receipt 800.
  await f.jump(laterTime);
  const targetB = { id: 151, season: 1, episode: 51, title: "Rescheduled", day: laterDay, runtime: 40 };
  await f.update({ group: noticeB, phase: "matched", targets: [targetB], ready: true }, 51);
  await f.jump(laterTime + 100);
  // Future Home updates MUST NOT be frozen by orphaned receipt 800!
  assert.deepEqual(await f.home(true), [[50, 51, 1]]);
  // Next release (S1E52) also updates feedProjections cleanly.
  await f.update(undefined, 52);
  assert.deepEqual(await f.home(true), [[50, 52, 2]]);
  // Details tracking keeps verifiedChecklist working AND exposes the orphaned receipt so viewer can Undo it.
  const tracking = await f.info();
  assert.ok(tracking.verifiedChecklist);
  assert.ok(tracking.listing);
  assert.equal(tracking.listing.receipts.length, 1);
  assert.equal(tracking.listing.receipts[0].episodeId, 800);
  // Undo orphaned receipt 800 succeeds cleanly.
  const undone = await shows.setListingWatched._handler(f.ctx, {
    tmdbId: keys.tmdbId, tvmazeId: keys.tvmazeId, episodeId: 800,
    availableAt: Date.parse(day), watched: false, originalWatch: receiptAt,
  });
  assert.equal(undone, true);
  assert.equal(f.tables.userShows[0].listingReceipts, undefined);
  assert.equal((await f.info()).listing, undefined);
});

test("round 3 regression: shared ended show resumes into Watching With Others after Undo past airtime", async t => {
  const f = fixture(t, one, { status: "completed", watchingWithOthers: true });
  f.tables.shows[0].status = "ended";
  await f.update(f.pendingListing, 50, { releaseState: "caught_up" });
  // Mark early before airtime.
  await f.mark(1, { confirmedEarly: true });
  const watchedAt = f.tables.userShows[0].listingReceipts[0].watchedAt;
  // Airtime passes while receipt is saved (shouldResumeForListing skips because watched).
  await f.jump(time + 1000);
  assert.equal(f.tables.userShows[0].status, "completed");
  assert.deepEqual(await shows.getHomeWatchingWithOthersFeed._handler(f.ctx, { includeListings: true }), []);
  // Viewer taps Undo after airtime -> must resume to watching and appear in Watching With Others!
  const undone = await shows.setListingWatched._handler(f.ctx, {
    tmdbId: keys.tmdbId, tvmazeId: keys.tvmazeId, episodeId: 800,
    availableAt: time, watched: false, originalWatch: watchedAt,
  });
  assert.equal(undone, true);
  assert.equal(f.tables.userShows[0].status, "watching");
  const shared = await shows.getHomeWatchingWithOthersFeed._handler(f.ctx, { includeListings: true });
  assert.equal(shared.length, 1);
  assert.equal(shared[0].remainingEpisodes, 1);
});

// ---- Round 4: one clock, the real worker, import, timers and queries ----

const lordDay = "2027-01-16", lordOpens = Date.parse("2027-01-16T16:00:00Z");
const at = iso => Date.parse(iso);

function addViewer(f, id, changes = {}) {
  const watched = changes.watchedEpisodesCount ?? 50;
  f.tables.userShows.push({ _id: id, userId: "friend", showId: "s", status: "completed",
    watchedEpisodesCount: watched, addedAt: 1, lastWatchedAt: 50, ...changes });
  for (let i = 1; i <= watched; i++) f.tables.watchedEpisodes.push(
    { _id: id + i, userId: "friend", showId: "s", season: 1, episode: i, watchedAt: i });
  return { ...f.ctx, auth: { getUserIdentity: async () => ({ subject: "friend|session" }) } };
}
const today = (f, viewer = f.ctx) => schedule.getTodayScheduledWatchlistFeed._handler(viewer, { date: day });
const upcoming = (f, viewer = f.ctx) => schedule.getFutureUpcomingCountsForWatchlist._handler(viewer, {
  startDate: day, endDate: day, timeZone: "UTC",
});
const input = (changes = {}) => ({ ...keys, title: "Five-year return", totalEpisodes: 50, releasedEpisodes: 50,
  totalSeasons: 1, lastUpdated: 1, ...changes });
const batchMark = (f, episodes, viewer = f.ctx) => shows.batchMarkEpisodesWatched._handler(viewer, {
  show: input({ totalEpisodes: 60, releasedEpisodes: 60 }), episodes,
});
const rowAt = (episode, stamp = time) => ({ latestReleased: {
  seasonNumber: 1, episodeNumber: episode, airDate: new Date(stamp).toISOString(), airTimestamp: stamp,
} });
const listed = (times, titles = []) => ({ ...parent, episodes: times.map((availableAt, i) => ({
  id: 800 + i, season: 3, episode: i + 1, title: titles[i] ?? "Episode " + (i + 1), day,
  precise: true, availableAt, runtime: 40,
})) });

// Runs the nightly worker against scripted providers, then applies its actual
// payload to the Convex handlers. "down" fails a provider, "empty" returns [].
async function nightly(t, series) {
  const { DatabaseSync } = await import("node:sqlite");
  const scheduler = await import("./schedule-confidence.mjs");
  const shared = await import("./shared-catalogue.mjs");
  const previousKey = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "mock";
  const { tmdbId, tvmazeId, imdbId, title, dated } = series;
  const state = { tmdb: "ok", tvmaze: "ok", seasons: series.seasons, listing: series.listing };
  let now = at("2027-01-01T00:15:00Z");
  t.mock.method(Date, "now", () => now);
  const fetch = t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.includes("/tv/" + tmdbId)) {
      if (state.tmdb === "down") return Response.json({}, { status: 500 });
      const number = Number(path.match(/season\/(\d+)$/)?.[1]);
      if (number) return Response.json({ id: 900 + number, season_number: number, episodes: state.seasons[number] });
      const all = Object.values(state.seasons).flat();
      const aired = all.filter(e => e.air_date && at(e.air_date) <= now);
      return Response.json({ id: tmdbId, name: title, status: "Returning Series", number_of_episodes: all.length - (state.lag ?? 0),
        external_ids: { imdb_id: imdbId },
        seasons: Object.entries(state.seasons).map(([n, eps]) =>
          ({ id: 900 + Number(n), season_number: Number(n), episode_count: eps.length })),
        last_episode_to_air: aired.at(-1), next_episode_to_air: all.find(e => !aired.includes(e)) ?? null });
    }
    if (path.endsWith(`/shows/${tvmazeId}/episodes`)) {
      return state.tvmaze === "down" ? Response.json({}, { status: 503 })
        : Response.json(state.tvmaze === "empty" ? [] : state.listing);
    }
    if (path.endsWith(`/shows/${tvmazeId}`)) return Response.json({ id: tvmazeId, name: title });
    return Response.json({});
  });
  const episodes = Object.values(series.seasons).flat().filter(e => e.air_date).slice(0, dated);
  const { db, tables } = database({
    users: [{ _id: "me" }],
    shows: [{ _id: "s", mediaType: "tv", tmdbId, tvmazeId, imdbId, title, status: "returning", lastUpdated: 1,
      totalEpisodes: dated, releasedEpisodes: dated, totalSeasons: episodes.at(-1).season_number }],
    userShows: [{ _id: "mine", userId: "me", showId: "s", status: "completed", watchedEpisodesCount: dated,
      addedAt: 1, lastWatchedAt: 100 }],
    watchedEpisodes: episodes.map((e, i) => ({ _id: "w" + i, userId: "me", showId: "s",
      season: e.season_number, episode: e.episode_number, watchedAt: 100 })),
    feedProjections: [], scheduleCache: [],
  });
  const pending = [];
  const queue = (when, ref, args) => pending.push({ when, name: getFunctionName(ref), args });
  const ctx = { db, auth: { getUserIdentity: async () => ({ subject: "me|session" }) }, scheduler: {
    runAt: async (when, ref, args) => queue(when, ref, args),
    runAfter: async (delay, ref, args) => queue(now + delay, ref, args),
  } };
  const jump = async when => {
    for (;;) {
      const next = pending.filter(job => job.when <= when).sort((a, b) => a.when - b.when)[0];
      if (!next) break;
      pending.splice(pending.indexOf(next), 1);
      now = Math.max(now, next.when);
      await runJob(ctx, next);
    }
    now = when;
  };
  const sqlite = new DatabaseSync(":memory:");
  scheduler.initDb(sqlite);
  const run = async (iso, { sharedMode = true, ...changes } = {}) => {
    Object.assign(state, changes);
    await jump(at(iso));
    const [show] = tables.shows, [user] = tables.userShows;
    scheduler.upsertLibraryItem(sqlite, {
      projectionId: "p", userShowId: user._id, userId: "me", showId: "s", mediaType: "tv", title,
      status: user.status, showStatus: show.status, watchedEpisodesCount: user.watchedEpisodesCount,
      remainingEpisodes: show.releasedEpisodes - user.watchedEpisodesCount, totalEpisodes: show.totalEpisodes,
      releasedEpisodes: show.releasedEpisodes, lastWatchedAt: user.lastWatchedAt,
      showVersion: showRefreshVersion(show), tmdbId, tvmazeId, imdbId,
    });
    await scheduler.reconcile(sqlite, { nowMs: now, fetchProviders: true,
      ...(sharedMode && { shared, capture: { bindLibrary() {}, observe() {} } }) });
    const payloads = sqlite.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    sqlite.prepare("UPDATE convex_deltas SET applied_at = 1").run();
    const deltas = structuredClone(payloads);
    for (const delta of deltas) delete delta.simulatedProjection;
    const result = await worker.applyReleaseDeltas._handler(ctx,
      { runId: iso, importToken: "fixture", generatedAt: now, deltas });
    assert.deepEqual(result.supersededShowIds, []);
    await jump(now);
    return payloads;
  };
  const home = async (includeListings = true) => (await shows.getHomeActiveFeed._handler(ctx, { limit: 24, includeListings }))
    .filter(row => shouldShowActiveWatchlistItem(row, undefined, "after_airtime"))
    .map(row => [row.watchedEpisodes, row.totalEpisodes, row.remainingEpisodes]);
  const quiet = async () => {
    assert.deepEqual(await home(true), []);
    assert.deepEqual(await home(false), []);
    const date = new Date(now).toISOString().slice(0, 10);
    assert.deepEqual(await schedule.getTodayScheduledWatchlistFeed._handler(ctx, { date }), []);
    assert.deepEqual(await schedule.getFutureUpcomingCountsForWatchlist._handler(ctx,
      { startDate: date, endDate: date, timeZone: "UTC" }), []);
    assert.equal(tables.shows[0].releasedEpisodes, dated);
  };
  const close = () => {
    sqlite.close();
    fetch.mock.restore();
    if (previousKey === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = previousKey;
  };
  return { run, home, quiet, jump, tables, ctx, close };
}

const n = premieres[0];
const tmdbRow = (show_id, id, season_number, episode_number, air_date, name) =>
  ({ show_id, id, season_number, episode_number, air_date, name: name ?? "Episode " + episode_number });
const lordSeason = Array.from({ length: 13 }, (_, i) => tmdbRow(n.tmdbId, n.anchor.id - 12 + i, 1, i + 1, n.anchor.day));
const lordPremiere = tmdbRow(n.tmdbId, 700001, 2, 1, lordDay);
const lordHistory = lordSeason.map((e, i) =>
  ({ id: n.lastTvmazeId - 12 + i, type: "regular", season: 1, number: i + 1, name: "Old " + i, airdate: e.air_date }));
const lord = {
  tmdbId: n.tmdbId, tvmazeId: n.tvmazeId, imdbId: n.imdbId, title: "Lord of Mysteries", dated: 13,
  seasons: { 1: lordSeason },
  listing: [...lordHistory, { id: n.episodeIds[0], type: "regular", season: 2, number: 1, name: "Episode 1",
    airdate: lordDay, airtime: "", airstamp: lordDay + "T12:00:00+00:00" }],
};
const ordinary = {
  tmdbId: 611, tvmazeId: 811, imdbId: "tt6110001", title: "Ordinary return", dated: 10,
  seasons: { 1: Array.from({ length: 10 }, (_, i) => tmdbRow(611, 1000 + i, 1, i + 1, "2024-01-01")) },
  listing: [...Array.from({ length: 10 }, (_, i) =>
    ({ id: 3000 + i, type: "regular", season: 1, number: i + 1, name: "Old", airdate: "2024-01-01" })),
    { id: 5901, type: "regular", season: 2, number: 1, name: "Return", airdate: "2027-02-01" }],
};

for (const [name, change] of [
  ["TMDB", { tmdb: "down" }], ["TVMaze", { tvmaze: "down" }], ["both providers", { tmdb: "down", tvmaze: "down" }],
  ["TMDB with an empty TVMaze list", { tmdb: "down", tvmaze: "empty" }], ["an empty TVMaze list", { tvmaze: "empty" }],
]) {
  for (const sharedMode of [true, false]) {
    test(`release night without ${name} keeps Lord of Mysteries off Home until airtime, shared mode ${sharedMode}`, async t => {
      const w = await nightly(t, lord);
      await w.run("2027-01-15T00:15:00Z", { sharedMode });
      assert.equal(w.tables.shows[0].episodeWindow.ready, true);
      // The worker's own payload is already safe, before Convex checks it again.
      const safe = (payloads, count) => assert.deepEqual(payloads.filter(d =>
        d.releasedEpisodes !== count || Date.parse(d.latestReleased?.airDate) >= at("2027-01-01")), []);
      safe(await w.run("2027-01-16T00:15:00Z", { sharedMode, ...change }), 13);
      await w.quiet();
      await w.jump(lordOpens - 1);
      await w.quiet();
      // The announcement does not depend on either provider answering tonight.
      await w.jump(lordOpens);
      assert.deepEqual(await w.home(), [[13, 14, 1]]);
      w.close();
    });
  }
}

test("an undated TMDB placeholder never publishes a noticed premiere early", async t => {
  const w = await nightly(t, lord);
  await w.run("2027-01-14T00:15:00Z");
  const undated = { 1: lordSeason, 2: [{ ...lordPremiere, air_date: null }] };
  await w.run("2027-01-15T00:15:00Z", { seasons: undated });
  await w.run("2027-01-16T00:15:00Z");
  await w.quiet();
  await w.jump(lordOpens);
  assert.deepEqual(await w.home(), [[13, 14, 1]]);
  w.close();
  const first = await nightly(t, { ...lord, seasons: undated });
  const [delta] = await first.run("2027-01-15T00:15:00Z");
  assert.deepEqual(delta.checklistGap, { previous: 13, season: 1, entries: [{ season: 2, episode: 1, day: lordDay }] });
  first.close();
  assert.equal(noticeGap(n, 13, []), undefined);
  assert.equal(noticeGap(n, 13, lordHistory), undefined);
});

for (const sharedMode of [true, false]) {
  for (const placeholder of [false, true]) {
    test(`unregistered S2 leaves Home, Airing Today and Schedule unchanged, shared ${sharedMode}, placeholder ${placeholder}`, async t => {
      const date = "2027-02-01";
      const seasons = placeholder ? { ...ordinary.seasons, 2: [tmdbRow(611, 2001, 2, 1, null)] } : ordinary.seasons;
      for (const change of [{}, { tmdb: "down" }, { tvmaze: "down" }, { tmdb: "down", tvmaze: "down" }, { tvmaze: "empty" }]) {
        const w = await nightly(t, { ...ordinary, seasons });
        await shows.refreshProjectionForUserShow._handler(w.ctx, { userShowId: "mine" });
        const before = await w.run("2027-01-31T00:15:00Z", { sharedMode });
        const [show] = w.tables.shows;
        assert.equal(show.totalEpisodes, sharedMode && placeholder ? 11 : 10);
        assert.deepEqual(await w.home(), []);
        const release = await w.run(date + "T00:15:00Z", { sharedMode, ...change });
        for (const delta of [...before, ...release]) {
          assert.equal(delta.checklistGap, undefined);
          assert.equal(delta.listingUpdate, undefined);
          assert.equal(delta.checklistRows, undefined);
        }
        assert.equal(show.checklistGap, undefined);
        assert.equal(show.episodeWindow, undefined);
        assert.equal(w.tables.feedProjections[0].listingProgress, undefined);
        // Shared mode uses TMDB's count while both providers respond. The
        // ordinary outage fallback and non-shared worker use the dated row.
        const released = !sharedMode || change.tmdb === "down" || change.tvmaze === "down";
        assert.equal(show.totalEpisodes, released || placeholder ? 11 : 10);
        assert.equal(show.releasedEpisodes, released ? 11 : 10);
        for (const listings of [true, false]) {
          assert.deepEqual(await w.home(listings), released ? [[10, 11, 1]] : []);
        }
        const airing = await schedule.getTodayScheduledWatchlistFeed._handler(w.ctx, { date, timeZone: "UTC" });
        assert.deepEqual(airing.map(r => r.id), ["tmdb:tv:611"]);
        const calendar = await schedule.getUpcomingSchedule._handler(w.ctx, { startDate: date, endDate: date });
        assert.deepEqual(calendar.flatMap(d => d.episodes.map(e =>
          [d.date, e.routeId, e.episode.seasonNumber, e.episode.episodeNumber])), [[date, "tmdb:tv:611", 2, 1]]);
        w.close();
      }
    });
  }
}

test("a TMDB premiere listed on the 15th opens at 16:00Z through a TMDB outage, without another import", async t => {
  const w = await nightly(t, lord);
  await w.run("2027-01-14T00:15:00Z");
  const [delta] = await w.run("2027-01-15T00:15:00Z", { seasons: { 1: lordSeason, 2: [lordPremiere] } });
  assert.deepEqual([delta.releasedEpisodes, delta.totalEpisodes, delta.latestReleased.episodeNumber], [13, 13, 13]);
  assert.equal(delta.listingUpdate.targets.length, 1);
  await w.run("2027-01-16T00:15:00Z", { tmdb: "down" });
  await w.quiet();
  await w.jump(lordOpens);
  const [show] = w.tables.shows;
  assert.deepEqual([show.releasedEpisodes, show.totalEpisodes, show.totalSeasons, show.episodeWindow.phase], [14, 14, 2, "matched"]);
  assert.equal(show.checklistGap, undefined);
  assert.deepEqual(await w.home(true), [[13, 14, 1]]);
  assert.deepEqual(await w.home(false), [[13, 14, 1]]);
  // Another failed night must not take the episode away again.
  await w.run("2027-01-17T00:15:00Z");
  assert.deepEqual(await w.home(false), [[13, 14, 1]]);
  w.close();
});

test("a premiere that TMDB already had on the first import is still held until its time", async t => {
  const w = await nightly(t, { ...lord, seasons: { 1: lordSeason, 2: [lordPremiere] } });
  await w.run("2027-01-16T00:15:00Z");
  await w.quiet();
  await w.jump(lordOpens);
  assert.deepEqual(await w.home(false), [[13, 14, 1]]);
  w.close();
});

test("TMDB adds the premiere and removes it again: the early listing opens on time, a different row needs review", async t => {
  const w = await nightly(t, lord);
  await w.run("2027-01-13T00:15:00Z");
  await w.run("2027-01-14T00:15:00Z", { seasons: { 1: [...lordSeason, tmdbRow(n.tmdbId, 700014, 1, 14, lordDay)] } });
  assert.equal(w.tables.shows[0].episodeWindow.targets[0].episode, 14);
  await w.run("2027-01-15T00:15:00Z", { seasons: { 1: lordSeason } });
  assert.deepEqual(w.tables.shows[0].episodeWindow.targets, []);
  assert.equal(w.tables.shows[0].episodeWindow.priorTargets[0].id, 700014);
  await w.run("2027-01-16T00:15:00Z");
  await w.quiet();
  await w.jump(lordOpens);
  assert.deepEqual(await w.home(), [[13, 14, 1]]);
  await w.run("2027-01-17T00:15:00Z", { seasons: { 1: lordSeason, 2: [lordPremiere] } });
  assert.equal(w.tables.shows[0].episodeWindow.phase, "review");
  assert.deepEqual(await w.home(false), [[13, 14, 1]]);
  w.close();

  // The same row coming back is not a replacement.
  const same = await nightly(t, lord);
  for (const [night, seasons] of [["13", { 1: lordSeason, 2: [lordPremiere] }], ["14", { 1: lordSeason }],
    ["15", { 1: lordSeason, 2: [lordPremiere] }]]) await same.run(`2027-01-${night}T00:15:00Z`, { seasons });
  await same.jump(lordOpens);
  assert.equal(same.tables.shows[0].episodeWindow.phase, "matched");
  same.close();
});

test("an unexpected episode before the premiere is released on its own and is never taken for the premiere", async t => {
  const interim = tmdbRow(n.tmdbId, 700014, 1, 14, "2027-01-08", "Side story");
  const details = { id: n.tmdbId, external_ids: { imdb_id: n.imdbId }, number_of_episodes: 14,
    seasons: [{ season_number: 1, episode_count: 14 }] };
  assert.equal(readCanonical(n, details, [{ season_number: 1, episodes: [...lordSeason, interim] }]), null);
  const w = await nightly(t, lord);
  await w.run("2027-01-07T00:15:00Z");
  await w.run("2027-01-09T00:15:00Z", { seasons: { 1: [...lordSeason, interim] } });
  assert.equal(w.tables.shows[0].releasedEpisodes, 14);
  assert.deepEqual(await w.home(false), [[13, 14, 1]]);
  await w.run("2027-01-16T00:15:00Z");
  assert.equal(w.tables.shows[0].releasedEpisodes, 14);
  w.close();
});

test("the cron, Details and old phones see no early count when TMDB splits the premiere before its time", async t => {
  const old = time - 40 * 86400000;
  const f = fixture(t, one, { status: "watching", lastWatchedAt: old });
  const friend = addViewer(f, "paused", { status: "paused", autoPausedAt: time - 60 * 86400000,
    lastWatchedAt: time - 90 * 86400000 });
  await f.jump(at(day + "T00:15:00Z"));
  await f.update(f.pendingListing);
  const parts = rows.slice(0, 2);
  await f.update({ ...f.pendingListing, targets: parts }, 52);
  const [show] = f.tables.shows;
  assert.deepEqual([show.releasedEpisodes, show.totalEpisodes], [50, 50]);
  const cron = await shows.autoPauseInactiveShows._handler(f.ctx, {});
  assert.deepEqual([cron.pausedCount, cron.resumedAutoPausedCount], [0, 0]);
  assert.deepEqual(f.tables.userShows.map(u => u.status), ["watching", "paused"]);
  assert.deepEqual([await f.home(), await f.home(false), await today(f), await upcoming(f)], [[], [], [], []]);
  // Each half of the split is locked, whichever phone or action asks.
  for (const episode of [51, 52]) await assert.rejects(batchMark(f, [{ season: 1, episode }]), /not aired yet/i);
  const refreshed = await shows.upsertShowByInternalId._handler(f.ctx, { showId: "s",
    expectedVersion: showRefreshVersion(show), show: input({ totalEpisodes: 52, releasedEpisodes: 52 }) });
  assert.equal(refreshed, null);
  await f.jump(time);
  assert.deepEqual([show.releasedEpisodes, show.episodeWindow.phase], [52, "review"]);
  assert.deepEqual(await f.home(false), [[50, 52, 2]]);
  assert.deepEqual(await f.home(true, friend), [[50, 52, 2]]);
});

test("a staggered premiere opens one episode at a time and never revives the one already watched", async t => {
  const second = time + 3600000, group = listed([time, second]);
  const f = fixture(t, group);
  const friend = addViewer(f, "friendRow");
  await f.jump(at(day + "T00:15:00Z"));
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  const calendar = { upcomingEpisodes: [51, 52].map(episodeNumber =>
    ({ seasonNumber: 1, episodeNumber, airDate: day, airTimestamp: at(day) })) };
  await f.update({ ...f.pendingListing, targets: rows.slice(0, 2) }, 52, calendar);
  await f.jump(time);
  assert.equal(f.tables.shows[0].releasedEpisodes, 51);
  assert.deepEqual([await f.home(), await f.home(false), await today(f), await upcoming(f)], [[], [], [], []]);
  assert.equal(f.tables.userShows[0].status, "completed");
  assert.deepEqual(await schedule.getWatchlistEpisodeCandidates(f.ctx, { userId: "me", startDate: day, endDate: day }), []);
  assert.deepEqual(await f.home(false, friend), [[50, 51, 1]]);
  const [card] = await today(f, friend);
  assert.deepEqual([card.watchedEpisodes, card.totalEpisodes, card.remainingEpisodes], [50, 51, 1]);
  await assert.rejects(batchMark(f, [{ season: 1, episode: 52 }], friend), /not aired yet/i);
  // An import between the two times keeps the same count.
  await f.update({ ...f.pendingListing, targets: rows.slice(0, 2) }, 52, calendar);
  assert.equal(f.tables.shows[0].releasedEpisodes, 51);
  await f.jump(second);
  assert.equal(f.tables.shows[0].releasedEpisodes, 52);
  assert.equal(f.tables.userShows[0].listingReceipts, undefined);
  assert.deepEqual(await f.home(false), [[51, 52, 1]]);
  assert.deepEqual(await f.home(false, friend), [[50, 52, 2]]);
  const [mine] = await today(f);
  assert.deepEqual([mine.watchedEpisodes, mine.remainingEpisodes], [51, 1]);
});

test("a split inside a staggered premiere stays closed until the last part has a time", async t => {
  const second = time + 3600000;
  const f = fixture(t, listed([time, second]));
  await f.update(f.pendingListing);
  await f.update({ ...f.pendingListing, targets: rows.slice(0, 3) }, 53);
  await f.jump(time);
  assert.equal(f.tables.shows[0].releasedEpisodes, 50);
  assert.deepEqual(await f.home(false), []);
  await assert.rejects(batchMark(f, [{ season: 1, episode: 51 }]), /not aired yet/i);
  await f.jump(second);
  assert.deepEqual([f.tables.shows[0].releasedEpisodes, f.tables.shows[0].episodeWindow.phase], [53, "review"]);
});

test("an import prepared before the release but applied after it opens the batch instead of asking for a review", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time + 60000);
  await f.update({ ...f.pendingListing, targets: [rows[0]] }, 50);
  await f.jump(time + 60000);
  assert.deepEqual([f.tables.shows[0].episodeWindow.phase, f.tables.shows[0].releasedEpisodes], ["matched", 51]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
});

test("viewer 1,001 is refreshed when a matched, reviewed or withdrawn batch arrives", async t => {
  for (const targets of [[rows[0]], rows.slice(0, 2), null]) {
    const f = fixture(t, one);
    for (let i = 0; i < 1050; i++) {
      f.tables.userShows.push({ _id: "bulk" + i, userId: "bulk" + i, showId: "s",
        status: "completed", watchedEpisodesCount: 1, addedAt: 1, lastWatchedAt: 1 });
      f.tables.watchedEpisodes.push({ _id: "bulkWatch" + i, userId: "bulk" + i, showId: "s", season: 1, episode: 1, watchedAt: 1 });
    }
    await f.update(f.pendingListing);
    await f.jump(time + 5000);
    if (!targets) {
      await f.update({ withdrawal: [800] });
      assert.ok(f.pending.some(job => job.name === "shows:runRefreshProjectionsForShow"));
      await f.jump(time + 5001);
      assert.equal(f.tables.feedProjections.length, 1051);
      continue;
    }
    await f.confirm(targets);
    assert.equal(f.tables.userShows.at(-1).status, "completed");
    await f.jump(time + 5001);
    assert.ok(f.tables.userShows.every(u => u.status === "watching"));
    assert.equal(f.tables.feedProjections.length, 1051);
    assert.ok(f.tables.feedProjections.slice(1).every(p => p.remainingEpisodes === 49 + targets.length));
  }
});

test("a fresh Details response cannot check off the premiere before its time in any numbering", async t => {
  const evening = { ...one, episodes: [{ ...one.episodes[0], season: 2, episode: 1, precise: false, availableAt: lordOpens }] };
  const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 });
  await f.jump(at(day + "T00:15:00Z"));
  await f.update(f.pendingListing);
  for (const e of [{ season: 2, episode: 1 }, { season: 1, episode: 51 }, { season: 2, episode: 51 }]) {
    await assert.rejects(batchMark(f, [e]), /not aired yet/i);
  }
  const slots = (await f.info()).airtimes.slots;
  assert.ok(slots.some(s => s.season === 2 && s.episode === 1 && s.at === lordOpens));
  // The real older gap stays markable, and stays visible.
  assert.deepEqual(await f.home(), [[49, 50, 1]]);
  await batchMark(f, [{ season: 1, episode: 50 }]);
  await f.jump(lordOpens);
  await batchMark(f, [{ season: 2, episode: 1 }]);
  assert.equal(f.tables.watchedEpisodes.at(-1).season, 2);

  // TVMaze can number the return below TMDB's anchor. Those are old episodes.
  const anchor = { ...parent.anchor, season: 3, episode: 5 };
  const g = fixture(t, { ...evening, anchor });
  await g.update({ ...g.pendingListing, group: { ...evening, anchor } });
  assert.ok(!(await g.info()).airtimes?.slots.some(s => s.season === 2));
});

test("a stored gap outlives an import that forgot to send it", async t => {
  const f = fixture(t, one);
  const gap = { previous: 50, season: 1, entries: [{ season: 2, episode: 1, day }] };
  await f.update(undefined, 50, { checklistGap: gap });
  await f.jump(time);
  await f.update(undefined, 51, { latestReleased: { seasonNumber: 2, episodeNumber: 1, airDate: day, airTimestamp: at(day) } });
  assert.deepEqual([f.tables.shows[0].releasedEpisodes, f.tables.shows[0].totalEpisodes], [50, 50]);
  assert.deepEqual(await f.home(false), []);
  await f.update(undefined, 51, { checklistGap: { previous: 51, season: 2, entries: [] } });
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
});

test("a watched title that TVMaze later makes generic is never attached to a different story", async t => {
  const f = fixture(t, listed([time, time], ["North"]));
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  const generic = listed([time, time]);
  await f.update({ ...f.pendingListing, group: generic });
  assert.equal(f.tables.shows[0].episodeWindow.group.episodes[0].title, "North");
  const swapped = [{ ...rows[0], title: "South" }, { ...rows[1], title: "North" }];
  await f.update({ group: generic, phase: "matched", targets: swapped, ready: true }, 52);
  await f.jump(time + 1);
  assert.equal(f.tables.shows[0].episodeWindow.phase, "review");
  assert.equal(f.tables.watchedEpisodes.length, 50);

  // A phone can also save the first title and miss the rename entirely. The
  // batch is matched for everyone else while this viewer gets the choice.
  for (const choice of ["pick", "undo"]) {
    const g = fixture(t, listed([time, time]));
    await g.update(g.pendingListing);
    await g.jump(time);
    await g.mark(1);
    g.tables.userShows[0].listingReceipts[0].label = "North";
    await g.update({ ...g.pendingListing, group: generic, phase: "matched", targets: swapped }, 52);
    await g.jump(time + 1);
    assert.equal(g.tables.shows[0].episodeWindow.phase, "matched");
    assert.equal(g.tables.watchedEpisodes.length, 50);
    assert.deepEqual(await g.home(false), [[50, 52, 2]]);
    const { listing, verifiedChecklist } = await g.info();
    assert.deepEqual([listing.window.phase, listing.receipts.length, verifiedChecklist.targets.length], ["review", 1, 2]);
    const ids = { tmdbId: keys.tmdbId, tvmazeId: keys.tvmazeId, episodeId: 800, originalWatch: time };
    if (choice === "pick") {
      const { id, season, episode } = swapped[1];
      await shows.matchListingWatch._handler(g.ctx, { ...ids, targets: [{ id, season, episode }] });
      assert.equal(g.tables.watchedEpisodes.at(-1).episode, 52);
      assert.deepEqual(await g.home(false), [[51, 52, 1]]);
    } else {
      await shows.setListingWatched._handler(g.ctx, { ...ids, availableAt: time, watched: false });
      assert.deepEqual(await g.home(false), [[50, 52, 2]]);
    }
    assert.equal(g.tables.userShows[0].listingReceipts, undefined);
    assert.equal((await g.info()).listing, undefined);
    // Later imports keep updating Home for this viewer.
    await g.update(undefined, 53);
    assert.equal((await g.home(false))[0][1], 53);
  }
});

test("a saved listing and a checklist mark for the same story count once, and different stories count twice", async t => {
  const setup = async count => {
    const f = fixture(t, listed([time, time]), { status: "watching", watchedEpisodesCount: count });
    await f.update(f.pendingListing);
    await f.jump(time);
    await f.mark(1);
    await shows.upsertShowByInternalId._handler(f.ctx, { showId: "s",
      expectedVersion: showRefreshVersion(f.tables.shows[0]), show: input({ totalEpisodes: 52, releasedEpisodes: 52 }) });
    return f;
  };
  const both = await setup(49);
  await batchMark(both, [{ season: 1, episode: 51 }, { season: 1, episode: 52 }]);
  assert.deepEqual(await both.home(), [[51, 52, 1]]);
  assert.deepEqual(await both.home(false), [[51, 52, 1]]);
  const other = await setup(50);
  assert.deepEqual(await other.home(), [[51, 52, 1]]);
  await batchMark(other, [{ season: 1, episode: 52 }]);
  assert.deepEqual(await other.home(), []);
  assert.deepEqual(await other.home(false), []);
});

test("an episode finished from its listing never resumes a paused or completed title, a new one does", async t => {
  const pausedAt = time - 40 * 86400000;
  for (const [released, expected] of [[51, ["completed", "paused"]], [52, ["watching", "watching"]]]) {
    for (const route of ["details", "import"]) {
      const f = fixture(t, one);
      const friend = addViewer(f, "paused", { status: "paused", autoPausedAt: pausedAt, lastWatchedAt: pausedAt - 1 });
      await f.update(f.pendingListing);
      await f.jump(time - 1);
      await f.mark(1, { confirmedEarly: true });
      await f.mark(1, { confirmedEarly: true }, friend);
      await f.jump(time);
      if (route === "import") await f.update(undefined, released, rowAt(released));
      else {
        await shows.upsertShowByInternalId._handler(f.ctx, { showId: "s",
          expectedVersion: showRefreshVersion(f.tables.shows[0]),
          show: input({ totalEpisodes: released, releasedEpisodes: released }) });
        await shows.resumeCompletedUserShowsForNewReleasedEpisodes._handler(f.ctx,
          { showId: "s", releasedEpisodeCount: released, latestReleaseAt: time });
      }
      assert.deepEqual(f.tables.userShows.map(u => u.status), expected, route + " " + released);
      if (released === 51) {
        assert.equal((await shows.autoPauseInactiveShows._handler(f.ctx, {})).resumedAutoPausedCount, 0);
        assert.deepEqual([await f.home(), await f.home(true, friend)], [[], []]);
      }
    }
  }
});

test("a confirmed early checklist mark is counted as soon as the premiere opens", async t => {
  const f = fixture(t, one);
  await f.jump(time - 1000);
  await f.update(f.pendingListing);
  await f.update({ ...f.pendingListing, targets: [rows[0]] }, 51);
  await shows.toggleEpisodeWatched._handler(f.ctx, { show: input({ totalEpisodes: 51 }), season: 1, episode: 51,
    action: "toggle", watched: true, confirmedEarlyAt: time });
  assert.deepEqual(await f.home(false), []);
  await f.jump(time);
  assert.equal(f.tables.userShows[0].watchedEpisodesCount, 51);
  assert.deepEqual(await f.home(false), []);
});

test("Not watched from here on uses the episodes shown when the dialog opened", async t => {
  const { confirmedRange } = await import("../lib/tracking/episode-order.ts");
  const checked = new Set(["1:48", "1:49", "1:50", "1:51"]);
  const target = { confirmedEpisodeKeys: confirmedRange(checked, new Set(["1:51"]), { season: 1, episode: 49 }) };
  checked.delete("1:50");
  checked.add("1:52");
  assert.deepEqual(target.confirmedEpisodeKeys, ["1:49", "1:50"]);

  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  const shown = confirmedRange(new Set(["1:49", "1:50"]), [], { season: 1, episode: 49 });
  await f.confirm([rows[0]]);
  await f.jump(time + 1);
  f.tables.watchedEpisodes = f.tables.watchedEpisodes.filter(w => w.episode !== 50);
  await assert.rejects(shows.unmarkEpisodesWatchedFrom._handler(f.ctx, { show: input({ totalEpisodes: 51 }),
    season: 1, episode: 49, confirmedCount: 2, confirmedEpisodeKeys: shown }), /WATCH_RANGE_CHANGED/);
  assert.ok(f.tables.watchedEpisodes.some(w => w.episode === 51));
  // The screen must send the saved list, not one read again on confirm.
  const { readFileSync } = await import("node:fs");
  const screen = readFileSync(new URL("../app/show/[id].tsx", import.meta.url), "utf8");
  assert.match(screen, /confirmedEpisodeKeys: target\.confirmedEpisodeKeys,/);
  assert.doesNotMatch(screen, /confirmedEpisodeKeys: affectedKeys/);
});

test("refreshing Details waits for the premiere, then resumes only the viewer who has not seen it", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: time - 3600000 }); // The TMDB day uses new Date().
  const f = fixture(t, one);
  const friend = addViewer(f, "friendRow");
  const run = (ref, args) => shows[getFunctionName(ref).split(":")[1]]._handler(f.ctx, JSON.parse(JSON.stringify(args)));
  Object.assign(f.ctx, { runQuery: run, runMutation: run, runAction: run });
  const episodes = Array.from({ length: 51 }, (_, i) => tmdbRow(501, 101 + i, 1, i + 1, i < 50 ? "2022-01-01" : day));
  t.mock.method(globalThis, "fetch", async url => Response.json(new URL(url).pathname.endsWith("/season/1")
    ? { season_number: 1, episodes }
    : { id: 501, name: "Five-year return", status: "Returning Series", number_of_episodes: 51,
        external_ids: { imdb_id: keys.imdbId }, seasons: [{ season_number: 1, episode_count: 51 }] }));
  const refresh = () => {
    f.tables.shows[0].lastUpdated = 1; // Past the refresh throttle.
    return shows.refreshTrackedShowMetadata._handler(f.ctx, { mediaType: "tv", tmdbId: 501 });
  };
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  assert.equal((await refresh()).reason, "superseded");
  assert.equal(f.tables.shows[0].releasedEpisodes, 50);
  await f.jump(time);
  const result = await refresh();
  assert.deepEqual([result.reason, result.resumedUserShows, f.tables.shows[0].releasedEpisodes], ["ok", 1, 51]);
  assert.deepEqual(f.tables.userShows.map(u => u.status), ["completed", "watching"]);
  assert.deepEqual([await f.home(), await f.home(false)], [[], []]);
  assert.deepEqual(await f.home(false, friend), [[50, 51, 1]]);
});

// ---- Round 5: evidence from one provider, Undo, large shows and late imports ----

const laterDay = "2027-01-23";
const published = f => [f.tables.shows[0].releasedEpisodes, f.tables.shows[0].episodeWindow?.phase];
const later = Date.parse(laterDay);

for (const [numbering, row] of [["S2E1", [2, 1]], ["S1E14", [1, 14]]]) {
  for (const tvmaze of ["down", "empty", "ok"]) {
    for (const sharedMode of [true, false]) {
      test(`TMDB moves ${numbering} a week while TVMaze is ${tvmaze}: nothing opens on the old day, shared mode ${sharedMode}`, async t => {
        const on = date => {
          const premiere = tmdbRow(n.tmdbId, 700001, ...row, date);
          return row[0] === 1 ? { 1: [...lordSeason, premiere] } : { 1: lordSeason, 2: [premiere] };
        };
        const w = await nightly(t, { ...lord, seasons: on(lordDay) });
        await w.run("2027-01-14T00:15:00Z", { sharedMode });
        await w.run("2027-01-15T00:15:00Z", { sharedMode });
        assert.equal(w.tables.shows[0].episodeWindow.targets[0].episode, row[1]);
        const [delta] = await w.run("2027-01-16T00:15:00Z", { sharedMode, tvmaze, seasons: on(laterDay) });
        // Without TVMaze the import compares the move with the accepted time.
        const evidence = tvmaze === "ok" ? { withdrawal: n.episodeIds, movedTo: laterDay }
          : { anchorId: n.anchor.id, targets: [], movedTo: laterDay };
        assert.deepEqual([delta.listingUpdate ?? delta.checklistRows, delta.releasedEpisodes], [evidence, 13]);
        assert.equal(w.tables.shows[0].episodeWindow.phase, "withdrawn");
        await w.quiet();
        for (const when of [lordOpens, lordOpens + 3600000]) {
          await w.jump(when);
          await w.quiet();
        }
        // TVMaze's old row stays out of date for as long as TMDB says so.
        for (const night of ["17", "18", "22"]) {
          await w.run(`2027-01-${night}T00:15:00Z`, { sharedMode });
          await w.quiet();
        }
        await w.run("2027-01-23T00:15:00Z", { sharedMode });
        await w.run("2027-01-24T00:15:00Z", { sharedMode });
        assert.equal(w.tables.shows[0].releasedEpisodes, 14);
        assert.deepEqual(await w.home(false), [[13, 14, 1]]);
        w.close();
      });
    }
  }
}

test("a premiere that TMDB moves back to its first day is armed again", async t => {
  const on = date => ({ 1: lordSeason, 2: [{ ...lordPremiere, air_date: date }] });
  const w = await nightly(t, { ...lord, seasons: on(lordDay) });
  await w.run("2027-01-13T00:15:00Z");
  await w.run("2027-01-14T00:15:00Z", { tvmaze: "down", seasons: on(laterDay) });
  assert.equal(w.tables.shows[0].episodeWindow.phase, "withdrawn");
  await w.run("2027-01-15T00:15:00Z", { tvmaze: "ok", seasons: on(lordDay) });
  await w.jump(lordOpens - 1);
  await w.quiet();
  await w.jump(lordOpens);
  assert.deepEqual(await w.home(false), [[13, 14, 1]]);
  w.close();
});

// The shared calendar entry and timer for a listing with an exact time.
async function armExact(f, group, targets) {
  await f.update({ group, phase: "waiting", targets, ready: true });
  const [show] = f.tables.shows;
  Object.assign(show, { timedReleaseAt: time, totalEpisodes: 50 + targets.length,
    ...(targets.length > 1 && { timedReleaseCount: targets.length }) });
  f.tables.scheduleCache.push({ _id: "calendar", date: day, mediaType: "tv", lastUpdated: 1,
    episodes: JSON.stringify(targets.map(t => ({ showId: "tvmaze:701", normalizedTitle: "fiveyearreturn",
      episode: { seasonNumber: t.season, episodeNumber: t.episode, airDate: new Date(time).toISOString() } }))) });
}
const details = (f, changes, show = {}) => shows.upsertShowByInternalId._handler(f.ctx, { showId: "s",
  expectedVersion: showRefreshVersion(f.tables.shows[0]), show: input(show), ...changes });

test("a postponement recorded by Details withdraws the armed premiere, and an old import cannot bring it back", async t => {
  for (const legacy of [false, true]) {
    const f = fixture(t, one);
    await armExact(f, one, [rows[0]]);
    await f.mark(1, { confirmedEarly: true }).catch(() => {}); // Listed rows are marked on the checklist instead.
    if (legacy) {
      // The hold was stored before this rule existed. The timer applies it.
      f.tables.scheduleCache[0].episodes = "[]";
      Object.assign(f.tables.shows[0], { timedReleaseAt: undefined,
        postponedEpisodes: [{ season: 1, episode: 51, date: later, originalAt: time }] });
      assert.equal(published(f)[1], "waiting");
    } else {
      await details(f, { laterDates: [{ season: 1, episode: 51, date: later }] }, { totalEpisodes: 51 });
      assert.equal(f.tables.shows[0].postponedEpisodes.length, 1);
      assert.equal(published(f)[1], "withdrawn");
      const stale = { ...f.pendingListing, targets: [rows[0]] };
      for (const update of [stale, f.pendingListing]) {
        await f.update(update, 50, { totalEpisodes: 51 });
        assert.equal(published(f)[1], "withdrawn");
      }
    }
    await f.jump(time);
    await f.jump(time + 3600000);
    assert.deepEqual(published(f), [50, "withdrawn"]);
    assert.equal(f.tables.shows[0].episodeWindow.movedTo, laterDay);
    assert.deepEqual([await f.home(), await f.home(false), await today(f), await upcoming(f)], [[], [], [], []]);
  }
});

test("Details also stops the exact timer when TMDB numbers the moved premiere differently", async t => {
  const f = fixture(t, one);
  await armExact(f, one, [rows[0]]);
  // The timer was armed from TVMaze's own number.
  f.tables.scheduleCache[0].episodes = f.tables.scheduleCache[0].episodes
    .replace('"seasonNumber":1,"episodeNumber":51', '"seasonNumber":3,"episodeNumber":1');
  assert.equal(await details(f, { laterDates: [{ season: 1, episode: 51, date: later }] }, { totalEpisodes: 51 }), null);
  assert.deepEqual([published(f), f.tables.shows[0].timedReleaseAt], [[50, "withdrawn"], undefined]);
  assert.equal(f.tables.scheduleCache[0].episodes, "[]");
  await f.jump(time);
  assert.deepEqual([await f.home(), await f.home(false), await today(f), await upcoming(f)], [[], [], [], []]);
});

test("only the postponed part of a listed batch stays closed", async t => {
  const pair = listed([time, time]);
  const parts = rows.slice(0, 2).map((r, i) => ({ ...r, season: 2, episode: i + 1 }));
  for (const [moved, open] of [[1, 2], [2, 1]]) {
    const f = fixture(t, pair);
    await armExact(f, pair, parts);
    await details(f, { laterDates: [{ season: 2, episode: moved, date: later }] }, { totalEpisodes: 52, totalSeasons: 2 });
    assert.equal(f.tables.shows[0].postponedEpisodes.length, 1);
    assert.equal(published(f)[1], "waiting");
    await f.jump(time);
    assert.deepEqual(published(f), [51, "waiting"]);
    assert.deepEqual(await f.home(false), [[50, 51, 1]]);
    await assert.rejects(batchMark(f, [{ season: 2, episode: moved }]), /not aired yet/i);
    await batchMark(f, [{ season: 2, episode: open }]);
    assert.deepEqual(await f.home(false), []);
  }
});

test("Details withdraws a date-only premiere that TMDB has moved, and refreshes every saved calendar", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: time - 3600000 });
  const evening = { ...one, episodes: [{ ...one.episodes[0], precise: false, availableAt: lordOpens }] };
  const f = fixture(t, evening);
  await f.jump(at(day + "T00:15:00Z"));
  await f.update({ ...f.pendingListing, group: evening, targets: [rows[0]] }, 50, { upcomingEpisodes: [
    { seasonNumber: 1, episodeNumber: 51, airDate: day, airTimestamp: at(day) }] });
  assert.ok(JSON.stringify(f.tables.scheduleCache).includes(day));
  const run = (ref, args) => runJob(f.ctx, { name: getFunctionName(ref), args: JSON.parse(JSON.stringify(args)) });
  const episodes = Array.from({ length: 51 }, (_, i) => tmdbRow(501, 101 + i, 1, i + 1, i < 50 ? "2022-01-01" : laterDay));
  t.mock.method(globalThis, "fetch", async url => Response.json(new URL(url).pathname.endsWith("/season/1")
    ? { season_number: 1, episodes }
    : { id: 501, name: "Five-year return", status: "Returning Series", number_of_episodes: 51,
        external_ids: { imdb_id: keys.imdbId }, seasons: [{ season_number: 1, episode_count: 51 }] }));
  f.tables.shows[0].lastUpdated = 1;
  Object.assign(f.ctx, { runQuery: run, runMutation: run, runAction: run });
  assert.equal((await shows.refreshTrackedShowMetadata._handler(f.ctx, { mediaType: "tv", tmdbId: 501 })).reason, "ok");
  assert.equal(published(f)[1], "withdrawn");
  await f.jump(lordOpens);
  assert.deepEqual(published(f), [50, "withdrawn"]);
  assert.deepEqual([await f.home(), await f.home(false), await today(f), await upcoming(f)], [[], [], [], []]);
});

test("an outage hold never outlasts a listing that opened at its exact time", async t => {
  const f = fixture(t, one);
  await f.update(f.pendingListing, 50, { checklistGap: { previous: 50, season: 1, until: at("2027-01-17"),
    entries: [{ season: 1, episode: 51, day }, { season: 2, episode: 1, day }, { season: 2, episode: 51, day }] } });
  assert.equal(await details(f, {}, { totalEpisodes: 51, releasedEpisodes: 51 }), null);
  await f.jump(time);
  assert.deepEqual(await f.home(), [[50, 51, 1]]);
  assert.equal(await details(f, {}, { totalEpisodes: 51, releasedEpisodes: 51 }), "s");
  await batchMark(f, [{ season: 1, episode: 51 }]);
  assert.deepEqual([await f.home(), await f.home(false)], [[], []]);
});

for (const tvmaze of ["down", "empty"]) {
  test("a premiere TMDB removed while TVMaze is " + tvmaze + " is never published by the timer", async t => {
    for (const premiere of [{ 1: lordSeason, 2: [lordPremiere] },
      { 1: [...lordSeason, tmdbRow(n.tmdbId, 700014, 1, 14, lordDay)] }]) {
      const w = await nightly(t, { ...lord, seasons: premiere });
      await w.run("2027-01-14T00:15:00Z");
      await w.run("2027-01-15T00:15:00Z");
      const [armed] = w.tables.shows[0].episodeWindow.targets;
      const [delta] = await w.run("2027-01-16T00:15:00Z", { tvmaze, seasons: { 1: lordSeason } });
      assert.deepEqual(delta.checklistRows, { anchorId: n.anchor.id, targets: [] });
      assert.deepEqual(w.tables.shows[0].episodeWindow.targets, []);
      assert.equal(w.tables.shows[0].episodeWindow.priorTargets[0].id, armed.id);
      await w.quiet();
      // The announcement still stands, but no checklist episode is published.
      await w.jump(lordOpens);
      const [show] = w.tables.shows;
      assert.deepEqual([show.releasedEpisodes, show.episodeWindow.phase], [13, "waiting"]);
      assert.deepEqual([await w.home(), await w.home(false)], [[[13, 14, 1]], []]);
      // A different row in its place is still a question for the viewer.
      await w.run("2027-01-17T00:15:00Z", { tvmaze: "ok",
        seasons: { 1: lordSeason, 2: [{ ...lordPremiere, id: 799999 }] } });
      assert.equal(show.episodeWindow.phase, "review");
      w.close();
    }
  });
}

test("a premiere TMDB adds during a TVMaze outage is held, then published for every phone", async t => {
  for (const [season, episode] of [[2, 1], [1, 14], [2, 14]]) {
    const w = await nightly(t, lord);
    await w.run("2027-01-15T00:15:00Z");
    const premiere = tmdbRow(n.tmdbId, 700001, season, episode, lordDay);
    await w.run("2027-01-16T00:15:00Z", { tvmaze: "down",
      seasons: season === 1 ? { 1: [...lordSeason, premiere] } : { 1: lordSeason, 2: [premiere] } });
    await w.quiet();
    await w.jump(lordOpens - 1);
    await w.quiet();
    await w.jump(lordOpens);
    assert.deepEqual([w.tables.shows[0].releasedEpisodes, w.tables.shows[0].episodeWindow.phase], [14, "matched"]);
    assert.deepEqual(await w.home(false), [[13, 14, 1]]);
    w.close();
  }
});

for (const tvmaze of ["down", "empty"]) {
  for (const sharedMode of [true, false]) {
    test(`a first import on release night with TVMaze ${tvmaze} publishes nothing early, shared mode ${sharedMode}`, async t => {
      for (const [season, episode] of [[2, 1], [1, 14], [2, 14]]) {
        const premiere = tmdbRow(n.tmdbId, 700001, season, episode, lordDay);
        const w = await nightly(t, { ...lord,
          seasons: season === 1 ? { 1: [...lordSeason, premiere] } : { 1: lordSeason, 2: [premiere] } });
        const [delta] = await w.run("2027-01-16T00:15:00Z", { sharedMode, tvmaze });
        assert.equal(delta.releasedEpisodes, 13);
        assert.ok(!delta.latestReleased || delta.latestReleased.airDate < lordDay);
        await w.quiet();
        assert.ok(!JSON.stringify(w.tables.scheduleCache).includes(lordDay));
        // Neither Details nor a mark can get ahead of the announced time.
        const refresh = () => shows.upsertShowByInternalId._handler(w.ctx, { showId: "s",
          expectedVersion: showRefreshVersion(w.tables.shows[0]),
          show: { mediaType: "tv", tmdbId: n.tmdbId, title: lord.title, totalEpisodes: 14, releasedEpisodes: 14,
            totalSeasons: season, lastUpdated: 1 } });
        assert.equal(await refresh(), null);
        await assert.rejects(shows.batchMarkEpisodesWatched._handler(w.ctx, { episodes: [{ season, episode }],
          show: { mediaType: "tv", tmdbId: n.tmdbId, title: lord.title, totalEpisodes: 14, releasedEpisodes: 14,
            totalSeasons: season, lastUpdated: 1 } }), /not aired yet/i);
        await w.jump(lordOpens - 1);
        await w.quiet();
        await w.jump(lordOpens);
        assert.equal(await refresh(), "s");
        assert.equal(w.tables.shows[0].releasedEpisodes, 14);
        assert.equal(w.tables.shows[0].checklistGap, undefined);
        w.close();
      }
    });
  }
}

test("a calendar row in an unknown numbering waits for the listing, even from an older worker", async t => {
  const f = fixture(t, { ...one, episodes: [{ ...one.episodes[0], season: 2, episode: 1 }] });
  await f.jump(at(day + "T00:15:00Z"));
  await f.update(f.pendingListing, 51); // Announces S1E51, which the window does not know.
  assert.ok(!f.tables.scheduleCache.some(bucket => bucket.episodes.includes('"episodeNumber":51')));
  // Another writer can still put it there.
  const { isListingCalendarRow } = await import("../lib/tracking/release-matching.ts");
  const { listingProgress } = f.tables.feedProjections[0];
  for (const [season, episode] of [[1, 51], [2, 1], [2, 51]]) {
    assert.equal(isListingCalendarRow(listingProgress, season, episode, day, time - 1), true);
  }
  assert.equal(isListingCalendarRow(listingProgress, 1, 51, day, time), false);
  assert.equal(isListingCalendarRow(listingProgress, 1, 51, "2027-01-08", time - 1), false);
  assert.equal(f.tables.shows[0].releasedEpisodes, 50);
});

test("Undo brings back a completed or automatically paused title once TMDB counts the episode", async t => {
  const second = time + 3600000, pausedAt = time - 40 * 86400000;
  for (const [status, changes] of [["completed", {}], ["paused", { autoPausedAt: pausedAt, lastWatchedAt: pausedAt - 1 }]]) {
    for (const route of ["details", "staggered"]) {
      const f = fixture(t, route === "details" ? one : listed([time, second]), { status, ...changes });
      await f.jump(at(day + "T00:15:00Z"));
      await f.update(f.pendingListing);
      await f.mark(1, { confirmedEarly: true });
      const { watchedAt } = f.tables.userShows[0].listingReceipts[0];
      if (route === "staggered") await f.update({ ...f.pendingListing, targets: rows.slice(0, 2) }, 52);
      await f.jump(time);
      if (route === "details") await details(f, {}, { totalEpisodes: 51, releasedEpisodes: 51 });
      assert.equal(f.tables.shows[0].releasedEpisodes, 51);
      assert.equal(f.tables.userShows[0].status, status);
      assert.deepEqual([await f.home(), await f.home(false)], [[], []]);
      await f.mark(1, { watched: false, originalWatch: watchedAt });
      const [user] = f.tables.userShows;
      assert.deepEqual([user.status, user.newEpisodeSignalAt, user.autoPausedAt, user.completedAt],
        ["watching", time, undefined, undefined], route + " " + status);
      assert.deepEqual([await f.home(), await f.home(false)], [[[50, 51, 1]], [[50, 51, 1]]]);
    }
  }
  // Changing your mind before the release is not a reason to resume anything.
  const g = fixture(t, one, { watchedEpisodesCount: 49 });
  await g.update(g.pendingListing);
  await g.mark(1, { confirmedEarly: true });
  await g.mark(1, { watched: false, originalWatch: time - 1000 });
  assert.equal(g.tables.userShows[0].status, "completed");
});

function crowd(f, count = 1050) {
  for (let i = 0; i < count; i++) f.tables.userShows.push({ _id: "bulk" + i, userId: "bulk" + i, showId: "s",
    status: "completed", watchedEpisodesCount: 1, addedAt: 1, lastWatchedAt: 1 });
}
const lastCard = f => f.tables.feedProjections.find(p => p.userShowId === "bulk1049");

test("viewer 1,001 gets the hold before release night, the season gap, and a clean calendar after a withdrawal", async t => {
  const f = fixture(t, one);
  crowd(f);
  await f.update(f.pendingListing);
  assert.equal(lastCard(f), undefined);
  await f.jump(time - 1000);
  assert.deepEqual(JSON.parse(lastCard(f).listingProgress).pending, ["3:1@" + day]);
  await f.update({ ...f.pendingListing, targets: [rows[0]] }, 50);
  await f.jump(time - 1000);
  assert.equal(JSON.parse(lastCard(f).listingProgress).holdUntil, time);

  // More saved calendar rows than one import deletes. Other episodes stay.
  for (let i = 0; i < 2600; i++) f.tables.userScheduleEvents = [...(f.tables.userScheduleEvents ?? []), {
    _id: "event" + i, showId: "s", userId: "bulk" + i, mediaType: "tv", date: day,
    seasonNumber: 3, episodeNumber: i % 13 === 0 ? 2 : 1 }];
  const before = lastCard(f).scheduleProjectionUpdatedAt;
  await f.jump(time - 500);
  await f.update({ withdrawal: [800] });
  assert.ok(f.tables.userScheduleEvents.some(e => e.episodeNumber === 1));
  await f.jump(time - 500);
  assert.equal(f.tables.userScheduleEvents.length, 200);
  assert.ok(f.tables.userScheduleEvents.every(e => e.episodeNumber === 2));
  assert.notEqual(before, time - 500);
  assert.equal(lastCard(f).scheduleProjectionUpdatedAt, time - 500);
  assert.equal(lastCard(f).listingProgress, undefined);

  const g = fixture(t, one);
  crowd(g);
  await g.update(undefined, 50, { checklistGap: { previous: 50, season: 1, entries: [{ season: 2, episode: 1, day }] } });
  await g.jump(time - 1000);
  assert.deepEqual(JSON.parse(lastCard(g).listingProgress).pending, ["2:1@" + day]);
  await g.update(undefined, 50, { checklistGap: { previous: 50, season: 1, entries: [] } });
  await g.jump(time - 1000);
  assert.equal(lastCard(g).listingProgress, undefined);
});

test("a title that TVMaze made generic still counts against an undated TMDB row", async t => {
  const north = listed([time], ["North"]), generic = listed([time]);
  const targets = [{ ...rows[0], title: "Episode 51" }], trailingTitles = ["North"];
  // The worker reports the later row, without the season's placeholder names.
  const canonical = Object.defineProperty([parent.anchor, ...targets], "trailingTitles", { value: ["North", "Episode 53"] });
  const worked = evaluateNotice({ ...parent, day, episodeIds: [800] }, canonical, { episodes: generic.episodes }, time + 1);
  assert.deepEqual([worked.phase, worked.trailingTitles], ["matched", trailingTitles]);

  for (const route of ["import", "timer"]) {
    const f = fixture(t, north);
    await f.update(f.pendingListing);
    await f.mark(1, { confirmedEarly: true });
    if (route === "timer") {
      await f.update({ group: generic, phase: "waiting", targets, trailingTitles, ready: true }, 51);
      assert.deepEqual(f.tables.shows[0].episodeWindow.trailingTitles, trailingTitles);
      await f.jump(time);
    } else {
      await f.jump(time);
      await f.update({ group: generic, phase: "matched", targets, trailingTitles, ready: true }, 51);
      await f.jump(time + 1);
    }
    assert.equal(f.tables.shows[0].episodeWindow.phase, "review", route);
    assert.equal(f.tables.userShows[0].listingReceipts.length, 1);
    assert.equal(f.tables.watchedEpisodes.length, 50);
  }
  // A phone saved the real title and the worker only ever saw the generic one.
  const g = fixture(t, generic);
  await g.update(g.pendingListing);
  await g.jump(time);
  await g.mark(1);
  g.tables.userShows[0].listingReceipts[0].label = "North";
  await g.update({ group: generic, phase: "matched", targets, trailingTitles, ready: true }, 51);
  await g.jump(time + 1);
  assert.equal(published(g)[1], "matched");
  assert.equal(g.tables.watchedEpisodes.length, 50);
  assert.equal((await g.info()).listing.window.phase, "review");
});

test("a split the worker has not seen cannot be checked off from Details", async t => {
  const second = time + 3600000;
  const lone = { ...parent, episodes: [{ ...one.episodes[0], season: 2, episode: 1 }] };
  const f = fixture(t, lone, { status: "watching", watchedEpisodesCount: 49 });
  await f.jump(at(day + "T00:15:00Z"));
  await f.update(f.pendingListing);
  for (const [season, episode] of [[1, 51], [1, 52], [2, 1], [2, 2], [2, 15], [3, 1]]) {
    await assert.rejects(batchMark(f, [{ season, episode }]), /not aired yet/i, season + ":" + episode);
  }
  await batchMark(f, [{ season: 1, episode: 50 }]);
  // The confirmed early path is still there for the listed episode.
  await shows.toggleEpisodeWatched._handler(f.ctx, { show: input({ totalEpisodes: 51 }), season: 1, episode: 51,
    action: "toggle", watched: true, confirmedEarlyAt: time });
  await f.jump(time);
  await batchMark(f, [{ season: 1, episode: 52 }]);

  // In a staggered premiere the part that is already out can be checked.
  const g = fixture(t, { ...parent, episodes: listed([time, second]).episodes.map(e => ({ ...e, season: 2 })) });
  await g.update(g.pendingListing);
  await g.jump(time);
  await batchMark(g, [{ season: 2, episode: 1 }]);
  for (const episode of [2, 3]) await assert.rejects(batchMark(g, [{ season: 2, episode }]), /not aired yet/i);
});

test("a settled early watch never resumes a title on the next import, Details refresh or cron", async t => {
  const pausedAt = time - 40 * 86400000;
  for (const [status, changes] of [["paused", { autoPausedAt: pausedAt, lastWatchedAt: pausedAt - 1 }], ["completed", {}]]) {
    const f = fixture(t, one, { status, watchedEpisodesCount: 49, ...changes });
    await f.update(f.pendingListing);
    await f.mark(1, { confirmedEarly: true });
    await f.jump(time);
    await f.confirm([rows[0]]);
    await f.jump(time + 1);
    assert.equal(f.tables.watchedEpisodes.at(-1).episode, 51);
    assert.equal(f.tables.userShows[0].listingReceipts, undefined);
    // The attached watch must not hide why the title is still paused.
    f.tables.userShows[0].lastWatchedAt = changes.lastWatchedAt ?? 50;
    await f.jump(time + 86400000);
    await f.update(undefined, 51, rowAt(51));
    await shows.resumeCompletedUserShowsForNewReleasedEpisodes._handler(f.ctx,
      { showId: "s", releasedEpisodeCount: 51, latestReleaseAt: time });
    await worker.publishListingPage._handler(f.ctx, { showId: "s", anchorId: parent.anchor.id, at: time });
    assert.equal((await shows.autoPauseInactiveShows._handler(f.ctx, {})).resumedAutoPausedCount, 0);
    assert.equal(f.tables.userShows[0].status, status);
    // The next episode is new, whatever older gap is left.
    await f.update(undefined, 52, rowAt(52, time + 86400000));
    assert.equal(f.tables.userShows[0].status, "watching");
  }
});

test("the push check runs again when a held episode opens, only for viewers who can see it", async t => {
  const pausedAt = time - 40 * 86400000;
  for (const targets of [[rows[0]], []]) {
    const f = fixture(t, one, { status: "watching" });
    addViewer(f, "friendRow", { status: "paused", autoPausedAt: pausedAt, lastWatchedAt: pausedAt - 1 });
    f.tables.users.push({ _id: "gone" });
    f.tables.userShows.push({ _id: "dropped", userId: "gone", showId: "s", status: "dropped",
      watchedEpisodesCount: 50, addedAt: 1, lastWatchedAt: 50 });
    const tomorrow = at("2027-01-17T00:00:00Z");
    f.tables.watchlistPushSettings = ["me", "friend", "gone"].map(userId =>
      ({ _id: "push-" + userId, userId, enabled: true, enabledAt: 1, timeZone: "UTC", checkAt: tomorrow }));
    await f.update({ ...f.pendingListing, targets });
    assert.ok(f.tables.watchlistPushSettings.every(s => s.checkAt === tomorrow));
    await f.jump(time);
    assert.equal(f.tables.userShows[1].status, "watching");
    // An early listing is only on the calendar of a phone that supports it.
    assert.deepEqual(f.tables.watchlistPushSettings.map(s => s.checkAt),
      targets.length ? [time, time, tomorrow] : [tomorrow, time, tomorrow]);
  }
});

test("the widget never offers or adds an episode that was finished from its listing", async t => {
  const second = time + 3600000;
  const f = fixture(t, listed([time, second, second]), { status: "watching", watchedEpisodesCount: 49 });
  Object.assign(f.tables, { users: [{ _id: "me", approvalStatus: "approved" }], accountDeletions: [],
    authSessions: [{ _id: "session", userId: "me", expirationTime: time + 86400000 }] });
  const tap = (episode, following) => shows.markWatchlistWidgetEpisode._handler(f.ctx, { userId: "me",
    sessionId: "session", routeId: "tmdb:tv:501", position: { season: 1, episode }, expiresAt: time + 86400000,
    following: following.map(n => ({ season: 1, episode: n })) });
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  await f.update({ ...f.pendingListing, targets: rows.slice(0, 3) }, 53);
  await f.jump(time);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
  assert.deepEqual(await tap(50, [51, 52, 53]), { saved: true, next: null });
  const count = f.tables.watchedEpisodes.length;
  assert.deepEqual(await tap(51, [52]), { saved: true, next: null });
  assert.equal(f.tables.watchedEpisodes.length, count);
  assert.equal(f.tables.userShows[0].listingReceipts.length, 1);
  await f.jump(second);
  assert.deepEqual(await tap(51, [52, 53]), { saved: true, next: { season: 1, episode: 52 } });
});

test("a first import prepared before the release and applied after it publishes the premiere", async t => {
  for (const [late, phase] of [[60000, "matched"], [49 * 3600000, undefined]]) {
    const f = fixture(t, one);
    await f.jump(time + late);
    await f.update({ ...f.pendingListing, targets: [rows[0]] }, 50);
    await f.jump(time + late);
    assert.deepEqual(published(f), [phase ? 51 : 50, phase]);
    if (phase) assert.deepEqual([await f.home(), await f.home(false)], [[[50, 51, 1]], [[50, 51, 1]]]);
  }
});

test("a viewer choosing between parts sees the title they watched", async () => {
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync(new URL("../components/EpisodeListingPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /realTitle\(e\.title\) \|\| realTitle\(receipt\?\.label\)/);
});

// ---- Round 6: splits, partial moves and evenings that cross midnight in UTC ----

const early = (f, season, episode, viewer = f.ctx) => shows.toggleEpisodeWatched._handler(viewer, {
  show: input({ totalEpisodes: 52, totalSeasons: Math.max(season, 1) }), season, episode, action: "toggle",
  watched: true, confirmedEarlyAt: time });

test("a new split part stays locked on Details when the worker only knows the first part", async t => {
  const second = time + 3600000;
  for (const first of [[2, 1], [2, 51], [1, 51]]) {
    const row = { ...rows[0], season: first[0], episode: first[1] };
    const f = fixture(t, one, { status: "watching", watchedEpisodesCount: 49 });
    await f.jump(at(day + "T00:15:00Z"));
    await f.update({ ...f.pendingListing, targets: [row] }, 51);
    assert.equal(f.tables.shows[0].episodeWindow.targets.length, 1);
    for (const [season, episode] of [first, [first[0], first[1] + 1], [2, 2], [2, 15], [3, 1]]) {
      await assert.rejects(batchMark(f, [{ season, episode }]), /not aired yet/i, season + ":" + episode);
    }
    await batchMark(f, [{ season: 1, episode: 50 }]);
    await f.jump(time);
    await batchMark(f, [{ season: first[0], episode: first[1] }]);
  }
  // Only the part that is already out can be checked in a staggered premiere.
  const g = fixture(t, listed([time, second]));
  await g.update({ ...g.pendingListing, targets: rows.slice(0, 2) }, 52);
  await g.jump(time);
  await batchMark(g, [{ season: 1, episode: 51 }]);
  for (const episode of [52, 53]) await assert.rejects(batchMark(g, [{ season: 1, episode }]), /not aired yet/i);
  await g.jump(second);
  await batchMark(g, [{ season: 1, episode: 52 }]);
});

test("a split that arrives after airtime from an earlier import is published and can be matched", async t => {
  for (const known of [true, false]) {
    const f = fixture(t, one);
    if (known) {
      await f.update(f.pendingListing);
      await f.mark(1, { confirmedEarly: true });
    }
    await f.jump(time + 60000);
    await f.update({ ...f.pendingListing, targets: rows.slice(0, 2) }, 50);
    await f.jump(time + 60000);
    assert.deepEqual(published(f), [52, "review"]);
    assert.deepEqual(await f.home(false), [[50, 52, 2]]);
    if (!known) continue;
    const { listing } = await f.info();
    assert.deepEqual([listing.window.phase, listing.window.targets.length], ["review", 2]);
    await shows.matchListingWatch._handler(f.ctx, { tmdbId: keys.tmdbId, tvmazeId: keys.tvmazeId, episodeId: 800,
      originalWatch: listing.receipts[0].watchedAt, targets: [{ id: 151, season: 1, episode: 51 }] });
    assert.deepEqual(await f.home(false), [[51, 52, 1]]);
  }
});

test("a premiere TMDB clears to TBA is never published, even when the following week is dated", async t => {
  const next = tmdbRow(n.tmdbId, 700002, 2, 2, laterDay, "The second week");
  const tba = { 1: lordSeason, 2: [{ ...lordPremiere, air_date: null }, next] };
  const details = { id: n.tmdbId, external_ids: { imdb_id: n.imdbId }, number_of_episodes: 15,
    seasons: [{ season_number: 1, episode_count: 13 }, { season_number: 2, episode_count: 2 }] };
  const read = episodes => readCanonical(n, details, [{ season_number: 1, episodes: lordSeason }, { season_number: 2, episodes }]);
  assert.deepEqual([read(tba[2]).length, read(tba[2]).trailingTitles.at(-1), read(tba[2]).movedTo], [1, next.name, undefined]);
  // A dated row on the announced day after a gap is still ambiguous.
  assert.equal(read([tba[2][0], { ...next, air_date: lordDay }]), null);
  for (const tvmaze of ["ok", "down", "empty"]) {
    const w = await nightly(t, { ...lord, seasons: { 1: lordSeason, 2: [lordPremiere, next] } });
    await w.run("2027-01-14T00:15:00Z");
    assert.equal(w.tables.shows[0].episodeWindow.targets.length, 1);
    await w.run("2027-01-16T00:15:00Z", { tvmaze, seasons: tba });
    const [show] = w.tables.shows;
    assert.deepEqual([show.episodeWindow.targets, show.episodeWindow.priorTargets[0].id], [[], lordPremiere.id]);
    await w.quiet();
    await w.jump(lordOpens);
    assert.deepEqual(published(w), [13, "waiting"]);
    assert.deepEqual([await w.home(), await w.home(false)], [[[13, 14, 1]], []]);
    w.close();
  }
});

test("Details withdraws a moved premiere before TMDB's row was imported, in any numbering", async t => {
  for (const [season, episode] of [[1, 51], [2, 1], [2, 51], [3, 1]]) {
    const f = fixture(t, one);
    await f.update(f.pendingListing);
    await details(f, { laterDates: [{ season, episode, date: later }] }, { totalEpisodes: 51, totalSeasons: season });
    const [show] = f.tables.shows;
    assert.deepEqual([show.episodeWindow.phase, show.postponedEpisodes],
      ["withdrawn", [{ season, episode, date: later, originalAt: time }]]);
    assert.equal(show.episodeWindow.priorTargets, undefined);
    await f.update(f.pendingListing);
    assert.equal(show.episodeWindow.phase, "withdrawn");
    await f.jump(time);
    assert.deepEqual([await f.home(), await f.home(false), await today(f), await upcoming(f)], [[], [], [], []]);
  }
  // The premiere is still on its day, so TMDB's later dates start at episode 2.
  // Neither a weekly season nor half of a batch can cancel the whole announcement.
  for (const [group, dates] of [[one, [[2, 2], [2, 3], [2, 51]]], [listed([time, time]), [[2, 1]]],
    [listed([time, time]), [[2, 2], [2, 3]]]]) {
    const f = fixture(t, group);
    await f.update(f.pendingListing);
    await details(f, { laterDates: dates.map(([season, episode], i) => ({ season, episode, date: later + i * 86400000 })) },
      { totalEpisodes: 52, totalSeasons: 2 });
    assert.deepEqual([published(f), f.tables.shows[0].postponedEpisodes], [[50, "waiting"], undefined]);
    await f.jump(time);
    assert.equal((await f.home()).length, 1);
  }
});

test("an early watch of a moved premiere never hides an older gap before the new day", async t => {
  // The watch can predate the refresh that adds the episode to TMDB's total.
  for (const [targets, total] of [[[], 51], [[rows[0]], 51], [[], 50], [[rows[0]], 50]]) {
    const f = fixture(t, one, { status: "watching", watchedEpisodesCount: 49 });
    const [show] = f.tables.shows;
    // Another episode's hold survives. An older one for this episode is replaced.
    const other = { season: 1, episode: 60, date: later, originalAt: time + 86400000 };
    show.postponedEpisodes = [other];
    await f.update({ ...f.pendingListing, targets });
    show.totalEpisodes = total;
    await early(f, 1, 51);
    assert.equal(f.tables.userShows[0].earlyWatches?.[0].at, total === 51 ? time : undefined);
    await details(f, { laterDates: [{ season: 1, episode: 51, date: later }] }, { totalEpisodes: 51 });
    assert.equal(show.episodeWindow.phase, "withdrawn");
    assert.deepEqual(show.postponedEpisodes, [other, { season: 1, episode: 51, date: later, originalAt: time }]);
    await shows.repairMyShowsTrackingBatch._handler(f.ctx, {});
    assert.deepEqual([f.tables.userShows[0].earlyWatches[0].at, f.tables.userShows[0].watchedEpisodesCount], [later, 50]);
    for (const when of [time, time + 2 * 86400000, later - 1]) {
      await f.jump(when);
      await shows.runRefreshProjectionsForShow._handler({ ...f.ctx,
        runMutation: (ref, args) => runJob(f.ctx, { name: getFunctionName(ref), args }) }, { showId: "s" });
      assert.deepEqual(await f.home(false), [[49, 50, 1]]);
    }
  }
});

// A reviewed show with an exact time and no distributor day, on both sides of UTC.
function exactReturn(t, airstamp, airtime) {
  const notice = { tmdbId: 640, tvmazeId: 840, imdbId: "tt6400001", day: "2027-03-10", previous: 10,
    source: "https://example.org/evening", anchor: { season: 1, episode: 10, id: 6409, day: "2025-03-10" },
    episodeIds: [8500], lastTvmazeId: 8409, firstPosition: { season: 2, episode: 1 } };
  premieres.push(notice);
  t.after(() => premieres.splice(premieres.indexOf(notice), 1));
  const season = Array.from({ length: 10 }, (_, i) => tmdbRow(640, 6400 + i, 1, i + 1, "2025-03-10"));
  const on = date => ({ 1: season, 2: [tmdbRow(640, 6500, 2, 1, date)] });
  const history = season.map((e, i) => ({ id: 8400 + i, type: "regular", season: 1, number: i + 1, name: "Old " + i, airdate: e.air_date }));
  return { notice, on, history, series: { tmdbId: 640, tvmazeId: 840, imdbId: notice.imdbId, title: "Evening return", dated: 10,
    seasons: on(notice.day), listing: [...history, { id: 8500, type: "regular", season: 2, number: 1, name: "Episode 1",
      airdate: notice.day, airtime, airstamp }] } };
}

for (const sharedMode of [true, false]) {
  test(`an evening premiere in the Americas can still move after midnight UTC, shared mode ${sharedMode}`, async t => {
    const opens = at("2027-03-11T02:00:00Z");
    const { series, on } = exactReturn(t, "2027-03-11T02:00:00+00:00", "21:00");
    for (const tvmaze of ["down", "empty", "ok"]) {
      const w = await nightly(t, series);
      await w.run("2027-03-09T00:15:00Z", { sharedMode });
      await w.run("2027-03-10T00:15:00Z", { sharedMode });
      assert.equal(w.tables.shows[0].episodeWindow.group.episodes[0].availableAt, opens);
      const [delta] = await w.run("2027-03-11T00:15:00Z", { sharedMode, tvmaze, seasons: on("2027-03-17") });
      assert.deepEqual([delta.releasedEpisodes, w.tables.shows[0].episodeWindow.phase], [10, "withdrawn"]);
      await w.quiet();
      assert.ok(!JSON.stringify(w.tables.scheduleCache).includes("2027-03-11T02"));
      for (const when of [opens, opens + 3600000]) {
        await w.jump(when);
        await w.quiet();
      }
      // Yesterday's TVMaze row stays out of date on the following nights.
      await w.run("2027-03-12T00:15:00Z", { sharedMode, tvmaze: "ok" });
      await w.quiet();
      w.close();
    }
  });

  test(`a first import after midnight UTC still holds an evening premiere, shared mode ${sharedMode}`, async t => {
    const { series, history } = exactReturn(t, "2027-03-11T02:00:00+00:00", "21:00");
    for (const change of [{ tvmaze: "down" }, { tvmaze: "empty" }, { listing: history.slice(0, 4) }]) {
      const w = await nightly(t, series);
      const [delta] = await w.run("2027-03-11T00:15:00Z", { sharedMode, ...change });
      assert.deepEqual([delta.releasedEpisodes, delta.checklistGap.until], [10, at("2027-03-11T12:00:00Z")]);
      await w.quiet();
      // The next good answer replaces the hold with the real time.
      await w.run("2027-03-11T01:00:00Z", { sharedMode, tvmaze: "ok", listing: series.listing });
      await w.quiet();
      await w.jump(at("2027-03-11T02:00:00Z"));
      assert.deepEqual(await w.home(false), [[10, 11, 1]]);
      w.close();
    }
  });
}

test("a premiere that opened at noon is not withdrawn by a later date seen that afternoon", async t => {
  const { series, on } = exactReturn(t, "2027-03-10T12:00:00+00:00", "21:00");
  for (const [night, phase] of [["2027-03-10T11:00:00Z", "withdrawn"], ["2027-03-10T14:00:00Z", "waiting"]]) {
    const w = await nightly(t, { ...series, seasons: { 1: on("")[1] } });
    await w.run("2027-03-09T00:15:00Z");
    await w.run(night, { tvmaze: "down", seasons: on("2027-03-17") });
    assert.equal(w.tables.shows[0].episodeWindow.phase, phase);
    await w.jump(at("2027-03-10T15:00:00Z"));
    assert.deepEqual(await w.home(), phase === "waiting" ? [[10, 11, 1]] : []);
    w.close();
  }
});

test("an outage hold and the old rows follow the premiere's real time, not its UTC date", t => {
  const { notice } = exactReturn(t, "", "");
  const row = (air_date, changes = {}) => ({ source_provider: "tvmaze", season_number: 2, episode_number: 1,
    air_date, air_timestamp: at(air_date), ...changes });
  const until = (rows, now, changes = {}) => outageGap({ notice: { ...notice, ...changes }, rows, prior: 10, now: at(now),
    result: { sources: {} } })?.until;
  const evening = row("2027-03-11T02:00:00+00:00");
  assert.equal(until([evening], "2027-03-11T00:15:00Z"), evening.air_timestamp);
  // The exact time stays the answer for the rest of the day, and not midnight.
  const noon = row("2027-03-10T12:00:00+00:00");
  for (const now of ["2027-03-10T11:00:00Z", "2027-03-10T14:00:00Z"]) assert.equal(until([noon], now), noon.air_timestamp);
  assert.equal(until([noon], "2027-03-11T00:15:00Z"), undefined);
  // A date without an hour is not a midnight premiere.
  assert.equal(until([row("2027-03-10")], "2027-03-09T00:15:00Z"), at("2027-03-11"));
  assert.equal(until([], "2027-03-11T00:15:00Z"), at("2027-03-11T12:00:00Z"));
  assert.equal(until([], "2027-03-10T00:15:00Z", { dayEndsAt: "2027-03-11T00:00:00+08:00" }), at("2027-03-10T16:00:00Z"));
  const between = row("2027-03-12T02:00:00+00:00"); // TVMaze can be one move behind.
  const kept = [row("2027-03-17T02:00:00+00:00"), row("2025-03-10", { season_number: 1, episode_number: 10 }),
    { ...evening, source_provider: "tmdb" }];
  const morning = row("2027-03-09T15:30:00+00:00"); // Just after midnight in Tokyo.
  assert.deepEqual(outdatedRows(notice, "2027-03-17", [evening, morning, between, ...kept], 10, at("2027-03-11T00:15:00Z")),
    [evening, morning, between]);
  assert.deepEqual(outdatedRows(notice, "2027-03-17", [evening, between, ...kept], 10, at("2027-03-17T00:15:00Z")), [evening]);
});

test("a watch of the postponed half never counts for the half that opened", async t => {
  const pair = listed([time, time]);
  const parts = rows.slice(0, 2).map((r, i) => ({ ...r, season: 2, episode: i + 1 }));
  const move = (f, episode) => details(f, { laterDates: [{ season: 2, episode, date: later }] }, { totalEpisodes: 52, totalSeasons: 2 });
  for (const status of ["watching", "completed"]) {
    // Saved from the early listing, before TMDB had either episode.
    const f = fixture(t, pair, { status });
    await f.update(f.pendingListing);
    await f.mark(2, { confirmedEarly: true });
    await armExact(f, pair, parts);
    await move(f, 2);
    await f.jump(time);
    assert.deepEqual(published(f), [51, "waiting"]);
    assert.equal(f.tables.userShows[0].status, "watching");
    assert.deepEqual([await f.home(), await f.home(false)], [[[50, 51, 1]], [[50, 51, 1]]]);
    assert.equal(f.tables.userShows[0].listingReceipts.length, 1);

    // Confirmed on the checklist itself, and then the first episode moves.
    const g = fixture(t, pair, { status });
    await armExact(g, pair, parts);
    await early(g, 2, 1);
    g.tables.userShows[0].status = status;
    await move(g, 1);
    await g.jump(time);
    assert.equal(g.tables.userShows[0].status, "watching");
    assert.deepEqual(await g.home(false), [[50, 51, 1]]);
  }
  // The watch of the half that did open still counts.
  const h = fixture(t, pair);
  await h.update(h.pendingListing);
  await h.mark(1, { confirmedEarly: true });
  await armExact(h, pair, parts);
  await move(h, 2);
  await h.jump(time);
  assert.deepEqual([await h.home(false), h.tables.userShows[0].status], [[], "completed"]);
});

for (const sharedMode of [true, false]) {
  test(`a first import with a shortened TVMaze list holds the premiere, shared mode ${sharedMode}`, async t => {
    for (const [season, episode] of [[2, 1], [1, 14], [2, 14]]) {
      const premiere = tmdbRow(n.tmdbId, 700001, season, episode, lordDay);
      const w = await nightly(t, { ...lord, listing: lordHistory.slice(0, 5),
        seasons: season === 1 ? { 1: [...lordSeason, premiere] } : { 1: lordSeason, 2: [premiere] } });
      const [delta] = await w.run("2027-01-16T00:15:00Z", { sharedMode });
      assert.deepEqual([delta.releasedEpisodes, delta.checklistGap.until], [13, lordOpens]);
      await w.quiet();
      await w.jump(lordOpens - 1);
      await w.quiet();
      await w.run("2027-01-17T00:15:00Z", { sharedMode });
      assert.deepEqual(await w.home(false), [[13, 14, 1]]);
      w.close();
    }
  });

  test(`a viewer with a backlog never gets the moved premiere from TVMaze's old row, shared mode ${sharedMode}`, async t => {
    const moved = { 1: lordSeason, 2: [{ ...lordPremiere, air_date: laterDay }] };
    const w = await nightly(t, { ...lord, seasons: { 1: lordSeason, 2: [lordPremiere] } });
    Object.assign(w.tables.userShows[0], { status: "watching", watchedEpisodesCount: 12 });
    w.tables.watchedEpisodes.pop();
    await w.run("2027-01-14T00:15:00Z", { sharedMode });
    await w.run("2027-01-16T00:15:00Z", { sharedMode, seasons: moved });
    for (const night of ["17", "18", "22"]) {
      const payloads = await w.run(`2027-01-${night}T00:15:00Z`, { sharedMode });
      for (const delta of payloads) {
        assert.equal(delta.releasedEpisodes, 13);
        assert.ok(!(delta.projectionRepair?.providerReleasedEpisodes > 13));
      }
      assert.equal(w.tables.shows[0].releasedEpisodes, 13);
      assert.deepEqual(await w.home(false), [[12, 13, 1]]);
    }
    // The limit ends with the postponement.
    await w.run("2027-01-23T00:15:00Z", { sharedMode });
    await w.run("2027-01-24T00:15:00Z", { sharedMode });
    assert.deepEqual(await w.home(false), [[12, 14, 2]]);
    w.close();
  });
}

test("a withdrawn premiere that returns with another TMDB episode in its place needs a review", async t => {
  const other = { ...rows[0], id: 999 };
  for (const [detour, back, phase] of [[[], other, "review"], [[], rows[0], "matched"], [[[]], other, "review"]]) {
    const f = fixture(t, one);
    await f.update({ ...f.pendingListing, targets: [rows[0]] });
    for (const targets of detour) await f.update({ ...f.pendingListing, targets });
    // A second report of the same withdrawal keeps the evidence.
    for (let i = 0; i < 2; i++) await f.update({ withdrawal: [800] });
    assert.deepEqual([published(f)[1], f.tables.shows[0].episodeWindow.priorTargets[0].id], ["withdrawn", 151]);
    await f.update(f.pendingListing);
    await f.update({ ...f.pendingListing, targets: [back] });
    await f.jump(time);
    assert.deepEqual(published(f), [51, phase]);
  }
});

test("the first widget snapshot skips an episode that was finished from its listing", async t => {
  const f = fixture(t, listed([time, time + 3600000]));
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  await f.update({ ...f.pendingListing, targets: rows.slice(0, 2) }, 52);
  const keysFor = (season, extra) => shows.getWatchedEpisodesForSeason._handler(f.ctx, { ...keys, season, ...extra });
  const widget = { includeListingReceipts: true };
  // Before airtime the watch is still only a confirmation.
  assert.ok(!(await keysFor(1, widget)).includes("1:51"));
  await f.jump(time);
  const before = await keysFor(1);
  assert.equal(before.length, 50);
  assert.deepEqual(await keysFor(1, widget), [...before, "1:51"]);
  assert.deepEqual(await keysFor(2, widget), []);
  const { findWidgetNextEpisodes } = await import("../lib/tracking/widget-episode.ts");
  const offered = watched => findWidgetNextEpisodes([{ seasonNumber: 1, episodeNumber: 51, airDate: day }],
    new Set(watched), { day, timeZone: "UTC", airtimeMode: "after_airtime", now: time + 1 }, 3).length;
  assert.deepEqual([offered(before), offered(await keysFor(1, widget))], [1, 0]);
  // The attached watch is listed once.
  await f.jump(time + 3600000);
  assert.equal((await keysFor(1, widget)).filter(key => key === "1:51").length, 1);
  const { readFileSync } = await import("node:fs");
  const resolver = readFileSync(new URL("../lib/tracking/resolve-widget-episode.ios.ts", import.meta.url), "utf8");
  assert.match(resolver, /getWatchedEpisodesForSeason,\s+\{ \.\.\.lookup, season, includeListingReceipts: true \}/);
});

// ---- Round 7: partial moves, drifting rows and early watches of a moved premiere ----

const calendarKeys = f => f.tables.scheduleCache.flatMap(b => JSON.parse(b.episodes)
  .map(r => r.episode.seasonNumber + ":" + r.episode.episodeNumber + "@" + b.date)).sort();

test("Details clears a moved premiere from the UTC day it was stored under, on both sides of midnight", async t => {
  const premiere = "2027-03-10";
  for (const opens of ["2027-03-11T02:00:00.000Z", "2027-03-09T15:30:00.000Z"]) {
    const group = { ...one, episodes: [{ ...one.episodes[0], day: premiere, availableAt: at(opens) }] };
    const target = { ...rows[0], day: premiere };
    for (const targets of [[], [target]]) {
      const f = fixture(t, group);
      await f.jump(at(opens) - 3 * 3600000);
      await f.update({ ...f.pendingListing, targets }, 50, { upcomingEpisodes: [
        { seasonNumber: 3, episodeNumber: 1, airDate: opens, airTimestamp: at(opens) }] });
      assert.deepEqual(calendarKeys(f), ["3:1@" + opens.slice(0, 10)]);
      await details(f, { laterDates: [{ season: 1, episode: 51, date: at("2027-03-17") }] }, { totalEpisodes: 51 });
      assert.equal(published(f)[1], "withdrawn");
      assert.deepEqual(calendarKeys(f), []);
      for (const when of [at(opens) - 3 * 3600000, at(opens), at(opens) + 3600000]) {
        await f.jump(when);
        assert.deepEqual([await f.home(), await f.home(false)], [[], []]);
        for (const date of new Set([premiere, opens.slice(0, 10)])) {
          assert.deepEqual(await schedule.getTodayScheduledWatchlistFeed._handler(f.ctx, { date }), []);
          assert.deepEqual(await schedule.getFutureUpcomingCountsForWatchlist._handler(f.ctx,
            { startDate: date, endDate: date, timeZone: "UTC" }), []);
        }
      }
    }
  }
});

test("the widget holds a split part the worker has not seen until its time", async t => {
  const f = fixture(t, one, { status: "watching" });
  Object.assign(f.tables, { users: [{ _id: "me", approvalStatus: "approved" }], accountDeletions: [],
    authSessions: [{ _id: "session", userId: "me", expirationTime: time + 86400000 }] });
  const tap = (season, episode, following) => shows.markWatchlistWidgetEpisode._handler(f.ctx, { userId: "me",
    sessionId: "session", routeId: "tmdb:tv:501", position: { season, episode }, expiresAt: time + 86400000, following });
  const part = episode => ({ season: 2, episode });
  await f.jump(at(day + "T00:15:00Z"));
  await f.update({ ...f.pendingListing, targets: [{ ...rows[0], ...part(1) }] }, 51);
  Object.assign(f.tables.shows[0], { totalSeasons: 2, totalEpisodes: 52 });
  assert.deepEqual(await tap(2, 2, []), { saved: false, next: null });
  assert.equal(f.tables.watchedEpisodes.length, 50);
  assert.deepEqual(await tap(1, 50, [part(1), part(2)]), { saved: true, next: null });
  await f.jump(time);
  assert.deepEqual(await tap(1, 50, [part(2)]), { saved: true, next: part(2) });
  assert.deepEqual(await tap(2, 2, []), { saved: true, next: null });
  assert.equal(f.tables.watchedEpisodes.length, 51);
});

const parts = rows.slice(0, 2).map((r, i) => ({ ...r, season: 2, episode: i + 1 }));
const bothParts = { totalEpisodes: 52, totalSeasons: 2 };
const moveParts = (f, episodes, show = {}, date = later) => details(f,
  { laterDates: episodes.map(episode => ({ season: 2, episode, date })) }, { ...bothParts, ...show });
const evenings = (count = 2) => ({ ...parent, episodes: listed(Array(count).fill(lordOpens)).episodes
  .map(e => ({ ...e, precise: false })) });

test("half of a date-only batch can move on release day, and only the other half opens", async t => {
  for (const [moved, open] of [[2, 1], [1, 2]]) {
    const f = fixture(t, evenings(), { status: "watching", watchedEpisodesCount: 49 });
    await f.jump(at(day + "T00:15:00Z"));
    await f.update({ ...f.pendingListing, targets: parts }, 50, { upcomingEpisodes: [[2, 1], [2, 2], [3, 1], [3, 2]]
      .map(([seasonNumber, episodeNumber]) => ({ seasonNumber, episodeNumber, airDate: day, airTimestamp: at(day) })) });
    Object.assign(f.tables.shows[0], bothParts);
    f.tables.userScheduleEvents = [1, 2].map(episodeNumber => ({ _id: "event" + episodeNumber, showId: "s", userId: "me",
      mediaType: "tv", date: day, seasonNumber: 2, episodeNumber }));
    await shows.toggleEpisodeWatched._handler(f.ctx, { show: input(bothParts), season: 2, episode: moved,
      action: "toggle", watched: true, confirmedEarlyAt: lordOpens });
    // TMDB already counts the half that is still today.
    assert.equal(await moveParts(f, [moved], { releasedEpisodes: 51 }), null);
    const [show] = f.tables.shows, [viewer] = f.tables.userShows;
    assert.deepEqual([published(f), show.postponedEpisodes],
      [[50, "waiting"], [{ season: 2, episode: moved, date: later, originalAt: lordOpens }]]);
    assert.deepEqual(calendarKeys(f), [`2:${open}@${day}`, `3:${open}@${day}`]);
    assert.equal(viewer.earlyWatches[0].at, later);
    await f.jump(at(day + "T00:15:00Z"));
    assert.deepEqual(f.tables.userScheduleEvents.map(e => e.episodeNumber), [open]);
    // The same answer again changes nothing. A new date replaces the old one.
    assert.equal(await moveParts(f, [moved], { releasedEpisodes: 51 }), null);
    assert.equal(f.pending.filter(job => job.when <= at(day + "T00:15:00Z")).length, 0);
    assert.equal(await moveParts(f, [moved], { releasedEpisodes: 51 }, later + 86400000), null);
    assert.deepEqual([show.postponedEpisodes.length, show.postponedEpisodes[0].date, viewer.earlyWatches[0].at],
      [1, later + 86400000, later + 86400000]);
    await assert.rejects(batchMark(f, [{ season: 2, episode: open }]), /not aired yet/i);
    await f.jump(lordOpens - 1);
    assert.deepEqual([published(f), await f.home(false)], [[50, "waiting"], [[49, 50, 1]]]);
    await f.jump(lordOpens);
    assert.deepEqual([published(f), await f.home(false)], [[51, "waiting"], [[49, 51, 2]]]);
    await assert.rejects(batchMark(f, [{ season: 2, episode: moved }]), /not aired yet/i);
    await batchMark(f, [{ season: 2, episode: open }]);
    assert.deepEqual(await f.home(false), [[50, 51, 1]]);
  }
  // The rest moves as well: nothing is left of the announcement.
  const g = fixture(t, evenings());
  await g.update({ ...g.pendingListing, targets: parts });
  await moveParts(g, [2], { releasedEpisodes: 51 });
  await moveParts(g, [1, 2]);
  assert.deepEqual([published(g), g.tables.shows[0].postponedEpisodes.length], [[50, "withdrawn"], 2]);
});

test("half of an exact batch can move on release day, whichever numbers its timer uses", async t => {
  const pair = listed([time, time]);
  for (const numbering of ["tmdb", "tvmaze"]) {
    const f = fixture(t, pair);
    await armExact(f, pair, parts);
    f.tables.shows[0].totalSeasons = 2;
    if (numbering === "tvmaze") {
      f.tables.scheduleCache[0].episodes = f.tables.scheduleCache[0].episodes.replaceAll('"seasonNumber":2', '"seasonNumber":3');
    }
    assert.equal(await moveParts(f, [2], { releasedEpisodes: 51 }), null);
    const [show] = f.tables.shows;
    // A timer in TVMaze's numbers cannot be reduced, so the listing opens the rest.
    assert.equal(show.timedReleaseCount, numbering === "tmdb" ? 1 : undefined);
    assert.equal(show.timedReleaseAt, numbering === "tmdb" ? time : undefined);
    assert.deepEqual([published(f), show.postponedEpisodes.map(p => p.episode)], [[50, "waiting"], [2]]);
    assert.deepEqual(calendarKeys(f), [(numbering === "tmdb" ? "2:1@" : "3:1@") + day]);
    await f.jump(time - 1);
    assert.deepEqual([published(f), await f.home(false)], [[50, "waiting"], []]);
    await f.jump(time);
    assert.deepEqual([published(f), await f.home(false)], [[51, "waiting"], [[50, 51, 1]]]);
    await assert.rejects(batchMark(f, [{ season: 2, episode: 2 }]), /not aired yet/i);
    await batchMark(f, [{ season: 2, episode: 1 }]);
  }
});

test("a later part can still move after the first one opened, and a weekly row is not part of the premiere", async t => {
  const second = time + 3600000;
  const f = fixture(t, listed([time, second]));
  await f.update({ ...f.pendingListing, targets: parts });
  Object.assign(f.tables.shows[0], bothParts);
  await f.jump(time);
  // The first part is out, so a wrong later date for it changes nothing.
  await moveParts(f, [1, 2], { releasedEpisodes: 51 });
  assert.deepEqual([published(f), f.tables.shows[0].postponedEpisodes.map(p => p.episode)], [[51, "waiting"], [2]]);
  await f.jump(second);
  assert.deepEqual([published(f), await f.home(false)], [[51, "waiting"], [[50, 51, 1]]]);

  // TMDB split one listing in two, and then moved the second row a week.
  const g = fixture(t, one);
  await g.update({ ...g.pendingListing, targets: parts });
  Object.assign(g.tables.shows[0], bothParts);
  assert.equal(await moveParts(g, [2], { releasedEpisodes: 51 }), null);
  await g.jump(time);
  assert.deepEqual([published(g), await g.home(false)], [[51, "waiting"], [[50, 51, 1]]]);
  await assert.rejects(batchMark(g, [{ season: 2, episode: 2 }]), /not aired yet/i);
});

test("Undo on the half that opened brings the title back, Undo on the postponed half does not", async t => {
  const pausedAt = time - 40 * 86400000;
  for (const [status, changes] of [["completed", {}], ["paused", { autoPausedAt: pausedAt, lastWatchedAt: pausedAt - 1 }]]) {
    for (const undo of [2, 1]) {
      const f = fixture(t, listed([time, time]), { status, ...changes });
      await f.update(f.pendingListing);
      const receipts = undo === 2 ? [2] : [1, 2];
      for (const episode of receipts) await f.mark(episode, { confirmedEarly: true });
      await f.update({ ...f.pendingListing, targets: parts });
      Object.assign(f.tables.shows[0], bothParts);
      await moveParts(f, [1], { releasedEpisodes: 51 });
      await f.jump(time);
      assert.deepEqual([published(f), f.tables.userShows[0].status, await f.home(false)], [[51, "waiting"], status, []]);
      assert.equal(await f.mark(undo, { watched: false, originalWatch: time - 1000 }), true);
      const [user] = f.tables.userShows;
      assert.deepEqual([user.status, user.newEpisodeSignalAt], undo === 2 ? ["watching", time] : [status, undefined]);
      assert.deepEqual([await f.home(), await f.home(false)], undo === 2 ? [[[50, 51, 1]], [[50, 51, 1]]] : [[], []]);
    }
  }
});

test("Undo on the postponed half leaves a title alone that the viewer completed themselves", async t => {
  const f = fixture(t, listed([time, time]));
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  await f.update({ ...f.pendingListing, targets: parts });
  Object.assign(f.tables.shows[0], bothParts);
  await moveParts(f, [1], { releasedEpisodes: 51 });
  await f.jump(time);
  const [user] = f.tables.userShows;
  assert.equal(user.status, "watching");
  Object.assign(user, { status: "completed", newEpisodeSignalAt: undefined });
  assert.equal(await f.mark(1, { watched: false, originalWatch: time - 1000 }), true);
  assert.deepEqual([user.status, user.newEpisodeSignalAt, user.listingReceipts], ["completed", undefined, undefined]);
});

test("a TMDB row that was replaced before the withdrawal still needs a review when the premiere returns", async t => {
  const other = { ...rows[0], id: 999 };
  for (const [back, phase] of [[other, "review"], [rows[0], "matched"]]) {
    const f = fixture(t, one);
    await f.update({ ...f.pendingListing, targets: [rows[0]] });
    await f.update({ ...f.pendingListing, targets: [other] });
    await f.update({ withdrawal: [800] });
    assert.deepEqual([published(f)[1], f.tables.shows[0].episodeWindow.priorTargets.map(e => e.id)], ["withdrawn", [151]]);
    await f.update({ ...f.pendingListing, targets: [back] });
    await f.jump(time);
    assert.deepEqual(published(f), [51, phase]);
  }
});

// A viewer with one older gap who confirmed the premiere before it was moved.
async function earlyLord(t, row = [2, 1]) {
  const on = date => {
    const premiere = tmdbRow(n.tmdbId, 700001, ...row, date);
    return row[0] === 1 ? { 1: [...lordSeason, premiere] } : { 1: lordSeason, 2: [premiere] };
  };
  const w = await nightly(t, { ...lord, seasons: on(lordDay) });
  Object.assign(w.tables.userShows[0], { status: "watching", watchedEpisodesCount: 12 });
  w.tables.watchedEpisodes.pop();
  await w.run("2027-01-13T00:15:00Z");
  const ids = { mediaType: "tv", tmdbId: n.tmdbId, tvmazeId: n.tvmazeId, imdbId: n.imdbId };
  await shows.toggleEpisodeWatched._handler(w.ctx, { show: { ...ids, title: lord.title, totalEpisodes: 14, releasedEpisodes: 13,
    totalSeasons: row[0], lastUpdated: 1 }, season: row[0], episode: row[1], action: "toggle", watched: true,
    confirmedEarlyAt: lordOpens });
  // Every route that counts the watched episodes again.
  const recount = async () => {
    await shows.repairMyShowsTrackingBatch._handler(w.ctx, {});
    await worker.repairTrackingAggregatesForShow._handler(w.ctx,
      { importToken: "fixture", mediaType: "tv", providerIds: { tmdbId: n.tmdbId } });
    await runJob(w.ctx, { name: "shows:runRefreshProjectionsForShow", args: { showId: "s" } });
  };
  return { ...w, on, recount };
}

for (const tvmaze of ["ok", "down"]) {
  for (const row of [[2, 1], [1, 14]]) {
    test(`an early watch of S${row[0]}E${row[1]} never hides an older gap when the worker sees the move first, TVMaze ${tvmaze}`, async t => {
      const w = await earlyLord(t, row);
      await w.run("2027-01-14T00:15:00Z");
      await w.run("2027-01-15T00:15:00Z", { tvmaze, seasons: w.on(laterDay) });
      assert.deepEqual([w.tables.shows[0].episodeWindow.phase, w.tables.shows[0].episodeWindow.movedTo], ["withdrawn", laterDay]);
      const gap = async () => assert.deepEqual(await w.home(false), [[12, 13, 1]]);
      await gap();
      for (const night of ["16", "17", "18", "19", "20", "21", "22"]) {
        await w.run(`2027-01-${night}T00:15:00Z`, { tvmaze: "ok" });
        await w.recount();
        await gap();
        await w.jump(at(`2027-01-${night}T20:00:00Z`));
        await w.recount();
        await gap();
      }
      await w.run("2027-01-23T00:15:00Z");
      await w.run("2027-01-24T00:15:00Z");
      await w.recount();
      assert.deepEqual([w.tables.shows[0].releasedEpisodes, await w.home(false)], [14, [[13, 14, 1]]]);
      w.close();
    });
  }
}

test("an early watch follows a premiere that TMDB moves twice and then back to its first day", async t => {
  const w = await earlyLord(t);
  const held = () => w.tables.userShows[0].earlyWatches?.map(e => e.at);
  assert.deepEqual(held(), [lordOpens]);
  for (const [night, date] of [["14T00:15", laterDay], ["14T06:15", "2027-01-30"], ["14T12:15", "2027-01-27"]]) {
    await w.run(`2027-01-${night}:00Z`, { seasons: w.on(date) });
    await w.recount();
    assert.deepEqual(held(), [at(date)]);
  }
  await w.run("2027-01-15T00:15:00Z", { seasons: w.on(lordDay) });
  assert.deepEqual([w.tables.shows[0].episodeWindow.phase, held()], ["waiting", [lordOpens]]);
  await w.jump(lordOpens - 1);
  assert.deepEqual(await w.home(false), [[12, 13, 1]]);
  await w.jump(lordOpens);
  await w.recount();
  assert.deepEqual(await w.home(false), [[13, 14, 1]]);
  w.close();
});

test("viewer 1,001 keeps an early watch out of the count until the new day, and gets it back on the first one", async t => {
  const f = fixture(t, one);
  crowd(f);
  await f.update({ ...f.pendingListing, targets: [rows[0]] });
  f.tables.shows[0].totalEpisodes = 51;
  // One viewer has the hold. The other confirmed before the total had the episode.
  const holders = [1048, 1049].map(i => f.tables.userShows.find(u => u._id === "bulk" + i));
  for (const [i, holder] of holders.entries()) {
    for (const episode of [1, 51]) f.tables.watchedEpisodes.push({ _id: holder._id + "-" + episode, userId: holder.userId,
      showId: "s", season: 1, episode, watchedAt: 1, ...(episode === 51 && { confirmedEarlyAt: time }) });
    Object.assign(holder, { status: "watching", watchedEpisodesCount: 2 - i, watchedEpisodeRanges: "[[1,1,1],[1,51,51]]",
      ...(i === 0 && { earlyWatches: [{ season: 1, episode: 51, at: time }] }) });
  }
  const held = () => holders.map(h => [h.earlyWatches?.[0].at, h.watchedEpisodesCount]);
  await f.update({ withdrawal: [800], movedTo: laterDay }, 50, { totalEpisodes: 51 });
  await f.jump(time - 1000);
  assert.deepEqual(held(), [[later, 2], [later, 2]]);
  await f.update({ ...f.pendingListing, targets: [rows[0]] }, 50, { totalEpisodes: 51 });
  await f.jump(time - 1000);
  assert.deepEqual([published(f)[1], held()], ["waiting", [[time, 2], [time, 2]]]);
  await f.jump(time);
  assert.deepEqual(holders.map(h => f.tables.feedProjections.find(p => p.userShowId === h._id).watchedEpisodesCount), [2, 2]);
});

test("an early watch waits for the exact time on the new day once it is known", async t => {
  const { viewerEarlyWatches } = shows;
  const f = fixture(t, one);
  await f.update({ ...f.pendingListing, targets: [rows[0]] });
  await f.update({ withdrawal: [800], movedTo: laterDay });
  const [show] = f.tables.shows, [viewer] = f.tables.userShows;
  show.totalEpisodes = 51;
  const watch = { season: 1, episode: 51, confirmedEarlyAt: time, userId: "me", showId: "s" };
  const hold = at => viewerEarlyWatches(show, { ...viewer, earlyWatches: at && [{ season: 1, episode: 51, at }] }, [watch], time)?.[0].at;
  assert.deepEqual([undefined, time, later, later + 7200000].map(hold), [later, later, later, later + 7200000]);
  // A date that is already over, or no date at all, is not a new day.
  for (const movedTo of ["2027-01-10", "soon", undefined]) {
    const g = fixture(t, one);
    await g.update(g.pendingListing);
    await g.update({ withdrawal: [800], movedTo });
    assert.deepEqual([published(g)[1], g.tables.shows[0].episodeWindow.movedTo], ["withdrawn", undefined]);
  }
});

// ---- Round 8: neighbours of a moved premiere, staggered moves and moves that change again ----

const holds = f => f.tables.userShows[0].earlyWatches?.map(e => [e.season, e.episode, e.at]);
const recountAll = f => shows.repairMyShowsTrackingBatch._handler(f.ctx, {});
const evening = evenings(1);

for (const [name, next] of [["02:00Z", "2027-01-17T02:00:00Z"], ["12:00Z", "2027-01-17T12:00:00Z"]]) {
  for (const [listing, targets] of [["alone", [parts[0]]], ["with the next episode", [parts[0], { ...parts[1], day: "2027-01-17" }]]]) {
    test(`an episode at ${name} the next morning keeps its own time after the premiere opened, listed ${listing}`, async t => {
      const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 });
      await f.update({ ...f.pendingListing, targets });
      Object.assign(f.tables.shows[0], bothParts);
      await f.jump(lordOpens);
      assert.deepEqual(published(f), [51, "matched"]);
      await batchMark(f, [{ season: 2, episode: 1 }]);
      assert.deepEqual(await f.home(false), [[50, 51, 1]]);
      f.tables.scheduleCache.push({ _id: "next", date: next.slice(0, 10), mediaType: "tv", lastUpdated: 1, episodes: JSON.stringify([
        { showId: "tvmaze:701", normalizedTitle: "fiveyearreturn", episode: { seasonNumber: 2, episodeNumber: 2, airDate: next } }]) });
      await shows.toggleEpisodeWatched._handler(f.ctx, { show: input(bothParts), season: 2, episode: 2,
        action: "toggle", watched: true, confirmedEarlyAt: at(next) });
      for (const when of [lordOpens, at(next) - 1]) {
        await f.jump(when);
        await recountAll(f);
        await runJob(f.ctx, { name: "scheduleConfidence:retimeListingWatches", args: { showId: "s" } });
        assert.deepEqual([holds(f), await f.home(false)], [[[2, 2, at(next)]], [[50, 51, 1]]]);
        // Clearing the season before it airs removes the premiere, never this watch.
        const copy = structuredClone(f.tables);
        await shows.unmarkSeasonWatched._handler(f.ctx, { show: input(bothParts), season: 2 });
        assert.deepEqual(f.tables.watchedEpisodes.filter(e => e.season === 2).map(e => e.episode), [2]);
        for (const table of ["watchedEpisodes", "userShows", "feedProjections"]) f.tables[table].splice(0, Infinity, ...copy[table]);
      }
    });
  }
}

test("a moved premiere never takes the next episode's early watch along", async t => {
  for (const next of ["2027-01-17T02:00:00Z", "2027-01-17T12:00:00Z"].map(at)) {
    for (const targets of [[parts[0]], [parts[0], { ...parts[1], day: "2027-01-17" }], []]) {
      const f = fixture(t, evening);
      await f.update({ ...f.pendingListing, targets });
      await f.update({ withdrawal: [800], movedTo: laterDay });
      const [show] = f.tables.shows, [viewer] = f.tables.userShows;
      Object.assign(show, bothParts);
      const hold = (episode, at) => shows.viewerEarlyWatches(show, { ...viewer, earlyWatches: [{ season: 2, episode, at }] },
        [{ season: 2, episode, confirmedEarlyAt: at, userId: "me", showId: "s" }], Date.now())[0].at;
      assert.deepEqual([hold(1, lordOpens), hold(2, next)], [later, next]);
      // Not even when it was itself moved to the day of the premiere.
      show.postponedEpisodes = [{ season: 2, episode: 2, date: later, originalAt: next }];
      assert.equal(hold(2, next), later);
    }
  }
  // TVMaze counts a special as the first episode, so its number is TMDB's next one.
  const g = fixture(t, { ...evening, episodes: [{ ...evening.episodes[0], season: 2, episode: 2 }] });
  await g.update({ ...g.pendingListing, targets: [parts[0]] });
  const own = at("2027-01-17T02:00:00Z");
  Object.assign(g.tables.shows[0], bothParts);
  assert.equal(shows.viewerEarlyWatches(g.tables.shows[0], g.tables.userShows[0],
    [{ season: 2, episode: 2, confirmedEarlyAt: own, userId: "me", showId: "s" }], Date.now())[0].at, own);
});

test("an exact time on a later day is dropped when the premiere moves to an earlier date", async t => {
  const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 });
  await f.update({ ...f.pendingListing, targets: [parts[0]] });
  Object.assign(f.tables.shows[0], { totalEpisodes: 51, totalSeasons: 2 });
  await shows.toggleEpisodeWatched._handler(f.ctx, { show: input({ totalEpisodes: 51, totalSeasons: 2 }), season: 2, episode: 1,
    action: "toggle", watched: true, confirmedEarlyAt: lordOpens });
  const exact = at("2027-01-30T19:00:00Z"), sooner = at("2027-01-27");
  const move = movedTo => f.update({ withdrawal: [800], movedTo }, 50, { totalEpisodes: 51 });
  await move("2027-01-30");
  f.tables.userShows[0].earlyWatches[0].at = exact; // The import that learns the hour.
  await recountAll(f);
  assert.deepEqual(holds(f), [[2, 1, exact]]);
  await move("2027-01-27");
  await f.jump(Date.now());
  assert.deepEqual(holds(f), [[2, 1, sooner]]);
  await f.jump(sooner - 1);
  await recountAll(f);
  assert.deepEqual(await f.home(false), [[49, 50, 1]]);
  await f.jump(sooner);
  await f.update(undefined, 51, { totalEpisodes: 51 });
  await recountAll(f);
  // Only the older gap is left. The premiere itself is already watched.
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);

  // The armed clock can be on the next UTC day for an evening in the Americas.
  const g = fixture(t, evening);
  await g.update({ ...g.pendingListing, targets: [parts[0]] });
  await g.update({ withdrawal: [800], movedTo: laterDay });
  const [show] = g.tables.shows, night = later + 26 * 3600000;
  Object.assign(show, bothParts);
  const hold = () => shows.viewerEarlyWatches(show, { ...g.tables.userShows[0], earlyWatches: [{ season: 2, episode: 1, at: night }] },
    [{ season: 2, episode: 1, confirmedEarlyAt: lordOpens, userId: "me", showId: "s" }], later)[0].at;
  show.timedReleaseAt = night;
  assert.equal(hold(), night);
});

test("a watch confirmed for the new day moves again with the premiere", async t => {
  const f = fixture(t, evening);
  await f.update({ ...f.pendingListing, targets: [parts[0]] });
  await f.update({ withdrawal: [800], movedTo: laterDay });
  await f.update({ withdrawal: [800], movedTo: "2027-01-30" });
  const [show] = f.tables.shows, evening19 = later + 19 * 3600000;
  Object.assign(show, bothParts);
  const hold = [{ season: 2, episode: 1, at: evening19 }];
  assert.equal(shows.viewerEarlyWatches(show, { ...f.tables.userShows[0], earlyWatches: hold },
    [{ season: 2, episode: 1, confirmedEarlyAt: evening19, userId: "me", showId: "s" }], Date.now())[0].at, at("2027-01-30"));
});

test("a postponed first part is never counted for a second part that is not out yet", async t => {
  const second = time + 3600000, half = time + 1800000;
  for (const source of ["Details", "import"]) {
    const f = fixture(t, listed([time, second])); // TVMaze's season 3 is TMDB's season 2.
    await f.update({ ...f.pendingListing, targets: parts });
    Object.assign(f.tables.shows[0], bothParts);
    await moveParts(f, [1]);
    assert.deepEqual([published(f), f.tables.shows[0].postponedEpisodes.map(p => p.episode)], [[50, "waiting"], [1]]);
    await f.jump(half);
    // TMDB dates the second part today, so it already counts it.
    if (source === "Details") await moveParts(f, [1], { releasedEpisodes: 51 });
    else await f.update(undefined, 51, { totalEpisodes: 52, latestReleased: {
      seasonNumber: 2, episodeNumber: 2, airDate: day, airTimestamp: at(day) } });
    assert.deepEqual([published(f), await f.home(), await f.home(false)], [[50, "waiting"], [], []]);
    assert.equal(f.tables.userShows[0].newEpisodeSignalAt, undefined);
    for (const episode of [1, 2]) await assert.rejects(batchMark(f, [{ season: 2, episode }]), /not aired yet/i);
    await f.jump(second);
    assert.deepEqual([published(f), await f.home(false)], [[51, "waiting"], [[50, 51, 1]]]);
    await assert.rejects(batchMark(f, [{ season: 2, episode: 1 }]), /not aired yet/i);
    await batchMark(f, [{ season: 2, episode: 2 }]);
    assert.deepEqual(await f.home(false), []);
  }
});

test("a row that went to review keeps its first evidence through a withdrawal", async t => {
  const other = { ...parts[0], id: 999, title: "Episode 1" };
  const evidence = f => [f.tables.shows[0].episodeWindow.phase, f.tables.shows[0].episodeWindow.priorTargets?.[0].id];
  for (const again of [false, true]) {
    for (const phase of ["waiting", "matched"]) {
      const f = fixture(t, one);
      await f.update(f.pendingListing);
      await f.mark(1, { confirmedEarly: true });
      assert.equal(f.tables.userShows[0].listingReceipts[0].label, "Episode 1");
      await f.update({ ...f.pendingListing, targets: [{ ...parts[0], title: "Episode 1" }] });
      await f.update({ ...f.pendingListing, targets: [other] });
      await f.jump(time);
      assert.deepEqual(evidence(f), ["review", 151]);
      // The next night's import reports the same review.
      if (again) await f.update({ ...f.pendingListing, phase: "review", targets: [other] }, 51);
      assert.deepEqual(evidence(f), ["review", 151]);
      await f.update({ withdrawal: [800] }, 51);
      assert.deepEqual(evidence(f), ["withdrawn", 151]);
      await f.update({ ...f.pendingListing, phase, targets: [other] }, 51);
      await f.jump(time + 1000);
      assert.deepEqual(evidence(f), ["review", 151]);
      assert.equal(f.tables.userShows[0].listingReceipts.length, 1);
      assert.ok(!f.tables.watchedEpisodes.some(e => e.season === 2));
    }
  }
  // Rows that only drift during the review, or after the match, are evidence too.
  for (const [first, update] of [["review", "review"], ["matched", "matched"]]) {
    const f = fixture(t, one);
    await f.update({ ...f.pendingListing, targets: [parts[0]], ...(first === "review" && { ambiguous: true }) });
    await f.jump(time);
    assert.equal(published(f)[1], first);
    await f.update({ ...f.pendingListing, phase: update, targets: [other] }, 51);
    assert.deepEqual(evidence(f), ["review", 151]);
  }
});

const lordIds = { mediaType: "tv", tmdbId: n.tmdbId, tvmazeId: n.tvmazeId, imdbId: n.imdbId };
const lordDetails = (w, date) => shows.upsertShowByInternalId._handler(w.ctx, { showId: "s",
  expectedVersion: showRefreshVersion(w.tables.shows[0]), laterDates: [{ season: 2, episode: 1, date: at(date) }],
  show: { ...lordIds, title: lord.title, totalEpisodes: 14, releasedEpisodes: 13, totalSeasons: 2, lastUpdated: Date.now() - 1000 } });

for (const first of ["worker", "Details", "Details only"]) {
  for (const tvmaze of ["ok", "down"]) {
    test(`a premiere that moves again after its first day is held until the last one, ${first} first, TVMaze ${tvmaze}`, async t => {
      const w = await earlyLord(t), last = "2027-01-30";
      const [show] = w.tables.shows, [viewer] = w.tables.userShows;
      const gap = async () => {
        await w.recount();
        assert.deepEqual([await w.home(false), show.releasedEpisodes], [[[12, 13, 1]], 13]);
      };
      await w.run("2027-01-15T00:15:00Z", first === "worker" ? { seasons: w.on(laterDay) } : {});
      if (first !== "worker") {
        await w.jump(at("2027-01-15T12:00:00Z"));
        await lordDetails(w, laterDay);
        assert.deepEqual(show.postponedEpisodes, [{ season: 2, episode: 1, date: later, originalAt: lordOpens }]);
      }
      assert.deepEqual([show.episodeWindow.phase, viewer.earlyWatches[0].at], ["withdrawn", later]);
      if (first !== "Details only") {
        for (const night of ["16", "17"]) await w.run(`2027-01-${night}T00:15:00Z`, { seasons: w.on(laterDay) });
        assert.equal(show.episodeWindow.movedTo, laterDay);
      }
      w.tables.userScheduleEvents = [{ _id: "old", showId: "s", userId: "me", mediaType: "tv", date: laterDay,
        seasonNumber: 2, episodeNumber: 1 }];
      await w.run("2027-01-18T00:15:00Z", { tvmaze, seasons: w.on(last) });
      assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.movedTo, show.postponedEpisodes?.map(p => p.date)],
        ["withdrawn", last, first === "worker" ? undefined : [at(last)]]);
      assert.deepEqual([viewer.earlyWatches[0].at, w.tables.userScheduleEvents], [at(last), []]);
      await gap();
      for (let night = 19; night < 30; night++) {
        await w.run(`2027-01-${night}T00:15:00Z`);
        await gap();
        await w.jump(at(`2027-01-${night}T20:00:00Z`));
        await gap();
      }
      await w.run("2027-01-30T00:15:00Z");
      await w.run("2027-01-31T00:15:00Z");
      await w.recount();
      assert.deepEqual([show.releasedEpisodes, show.postponedEpisodes, await w.home(false)], [14, undefined, [[13, 14, 1]]]);
      w.close();
    });
  }
}

test("a listing that already opened is never withdrawn by a later date, also while it is reviewed", async t => {
  for (const ambiguous of [undefined, true]) {
    const f = fixture(t, listed([time, time + 7200000]));
    await f.update({ ...f.pendingListing, targets: parts, ...(ambiguous && { ambiguous }) });
    for (const when of [time + 3600000, time + 10800000]) {
      await f.jump(when);
      const [, before] = published(f);
      await f.update({ withdrawal: [800, 801], movedTo: laterDay }, f.tables.shows[0].releasedEpisodes);
      assert.equal(published(f)[1], before);
      assert.notEqual(before, "withdrawn");
    }
  }
});

test("an old phone or widget cannot mark a premiere that only the worker saw move", async t => {
  const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 });
  Object.assign(f.tables, { users: [{ _id: "me", approvalStatus: "approved" }], accountDeletions: [],
    authSessions: [{ _id: "session", userId: "me", expirationTime: later + 86400000 }] });
  const tap = (season, episode) => shows.markWatchlistWidgetEpisode._handler(f.ctx, { userId: "me", sessionId: "session",
    routeId: "tmdb:tv:501", position: { season, episode }, expiresAt: later + 86400000, following: [] });
  await f.update({ ...f.pendingListing, targets: [parts[0]] });
  await f.update({ withdrawal: [800], movedTo: laterDay });
  const [show] = f.tables.shows;
  Object.assign(show, { totalEpisodes: 60, totalSeasons: 3 });
  assert.equal(show.postponedEpisodes, undefined);
  const count = f.tables.watchedEpisodes.length;
  for (let night = 17; night < 23; night++) {
    await f.jump(at(`2027-01-${night}T12:00:00Z`));
    // TMDB's number and the listing's own.
    for (const [season, episode] of [[2, 1], [3, 1]]) {
      await assert.rejects(batchMark(f, [{ season, episode }]), /not aired yet/i, season + ":" + episode);
      assert.deepEqual(await tap(season, episode), { saved: false, next: null });
    }
    // TMDB already gave it S2E1, so the numbers it could have used are free.
    const { postponed } = (await f.info()).airtimes;
    assert.deepEqual(postponed.map(p => [p.season, p.episode]), [[3, 1], [2, 1]]);
    // Before TMDB listed it, every one of them has to wait.
    const { priorTargets } = show.episodeWindow;
    show.episodeWindow.priorTargets = undefined;
    for (const [season, episode] of [[2, 1], [3, 1], [1, 51], [2, 51]]) {
      await assert.rejects(batchMark(f, [{ season, episode }]), /not aired yet/i, season + ":" + episode);
    }
    show.episodeWindow.priorTargets = priorTargets;
  }
  assert.equal(f.tables.watchedEpisodes.length, count);
  // A higher count means it was released. A later day may never lock it then.
  show.releasedEpisodes = 51;
  await batchMark(f, [{ season: 1, episode: 51 }]);
  await batchMark(f, [{ season: 1, episode: 50 }]);
  await f.jump(later);
  await batchMark(f, [{ season: 2, episode: 1 }]);
});

for (const tvmaze of ["ok", "down"]) {
  test(`a move that Details saw is undone when both providers go back to the first day, TVMaze ${tvmaze} in between`, async t => {
    const w = await earlyLord(t);
    const [show] = w.tables.shows, [viewer] = w.tables.userShows;
    await w.run("2027-01-14T00:15:00Z");
    await w.jump(at("2027-01-14T12:00:00Z"));
    await lordDetails(w, laterDay);
    assert.deepEqual([show.episodeWindow.phase, show.postponedEpisodes.length, viewer.earlyWatches[0].at], ["withdrawn", 1, later]);
    assert.equal(show.lastUpdated, Date.now());
    if (tvmaze === "down") {
      // One provider on its own is not enough to undo it.
      await w.run("2027-01-14T18:15:00Z", { tvmaze });
      assert.deepEqual([show.episodeWindow.phase, show.postponedEpisodes.length], ["withdrawn", 1]);
    }
    await w.run("2027-01-15T00:15:00Z", { tvmaze: "ok" });
    assert.deepEqual([show.episodeWindow.phase, show.postponedEpisodes, viewer.earlyWatches[0].at], ["waiting", undefined, lordOpens]);
    await w.run("2027-01-16T00:15:00Z");
    await w.jump(lordOpens - 1);
    assert.deepEqual([show.releasedEpisodes, await w.home(false)], [13, [[12, 13, 1]]]);
    await w.jump(lordOpens);
    await w.recount();
    assert.deepEqual([show.releasedEpisodes, show.episodeWindow.phase, await w.home(false)], [14, "matched", [[13, 14, 1]]]);
    w.close();
  });
}

test("half of a batch that moved back opens with the rest, and an older import cannot move it", async t => {
  // Just after midnight in Tokyo is still the day before in UTC.
  for (const opens of [lordOpens, at("2027-01-15T15:30:00Z")]) {
    const pair = { ...evenings(), episodes: evenings().episodes.map(e => ({ ...e, availableAt: opens })) };
    const f = fixture(t, pair, { status: "watching", watchedEpisodesCount: 49 });
    const [show] = f.tables.shows, [viewer] = f.tables.userShows;
    await f.jump(at("2027-01-14T12:00:00Z"));
    const back = { ...f.pendingListing, targets: parts };
    await f.update(back, 50, { totalEpisodes: 52 });
    show.totalSeasons = 2;
    f.tables.watchedEpisodes.push({ _id: "early", userId: "me", showId: "s", season: 2, episode: 2, watchedAt: 1, confirmedEarlyAt: opens });
    await recountAll(f);
    assert.deepEqual(holds(f), [[2, 2, opens]]);
    await moveParts(f, [2]);
    assert.deepEqual([published(f), show.postponedEpisodes.length, holds(f)], [[50, "waiting"], 1, [[2, 2, later]]]);
    // Imports from before, or at, that moment still have the old day.
    for (const reconciledAt of [Date.now() - 3600000, Date.now()]) {
      await f.update(back, 50, { totalEpisodes: 52, reconciledAt });
      assert.deepEqual([show.postponedEpisodes.length, holds(f)], [1, [[2, 2, later]]]);
    }
    await f.jump(at("2027-01-15T00:15:00Z"));
    await f.update(back, 50, { totalEpisodes: 52 });
    await f.jump(at("2027-01-15T00:15:00Z"));
    assert.deepEqual([published(f), show.postponedEpisodes, holds(f)], [[50, "waiting"], undefined, [[2, 2, opens]]]);
    await f.jump(opens - 1);
    assert.deepEqual([show.releasedEpisodes, await f.home(false)], [50, [[49, 50, 1]]]);
    await f.jump(Math.max(opens, at(day))); // TMDB's date has to arrive as well.
    assert.equal(show.releasedEpisodes, 52);
    assert.deepEqual(await f.home(false), [[50, 52, 2]]);
  }
});

test("a second move clears the calendar rows under TMDB's own number", async t => {
  const f = fixture(t, evening); // The listing is S3E1, TMDB has S1E51.
  await f.update({ ...f.pendingListing, targets: [rows[0]] });
  await f.update({ withdrawal: [800], movedTo: laterDay });
  const event = (_id, seasonNumber, episodeNumber) => ({ _id, showId: "s", userId: "me", mediaType: "tv", date: laterDay,
    seasonNumber, episodeNumber });
  f.tables.userScheduleEvents = [event("listing", 3, 1), event("tmdb", 1, 51), event("other", 1, 60)];
  await f.update({ withdrawal: [800], movedTo: "2027-01-30" });
  assert.deepEqual(f.tables.userScheduleEvents.map(e => e._id), ["other"]);
});

test("a postponed first part stays closed in every numbering after TMDB clears its rows", async t => {
  const f = fixture(t, listed([time, time + 3600000]), { status: "watching", watchedEpisodesCount: 49 });
  Object.assign(f.tables, { users: [{ _id: "me", approvalStatus: "approved" }], accountDeletions: [],
    authSessions: [{ _id: "session", userId: "me", expirationTime: later }] });
  await f.update({ ...f.pendingListing, targets: parts });
  Object.assign(f.tables.shows[0], bothParts);
  await moveParts(f, [1]);
  await f.update(f.pendingListing, 50, { totalEpisodes: 60 });
  Object.assign(f.tables.shows[0], { totalEpisodes: 60, totalSeasons: 3 });
  assert.deepEqual([f.tables.shows[0].episodeWindow.targets, f.tables.shows[0].postponedEpisodes.length], [[], 1]);
  await f.jump(time + 1800000);
  for (const [season, episode] of [[2, 1], [3, 1], [1, 51]]) {
    await assert.rejects(batchMark(f, [{ season, episode }]), /not aired yet/i, season + ":" + episode);
    assert.deepEqual(await shows.markWatchlistWidgetEpisode._handler(f.ctx, { userId: "me", sessionId: "session",
      routeId: "tmdb:tv:501", position: { season, episode }, expiresAt: later, following: [] }), { saved: false, next: null });
  }
});

// ---- Round 9: earlier days, days in between, and episodes that TMDB replaces ----

const lordOn = date => ({ 1: lordSeason, 2: [{ ...lordPremiere, air_date: date }] });
const lordListing = date => [...lordHistory, { ...lord.listing.at(-1), airdate: date, airstamp: date + "T12:00:00+00:00" }];
const lordShow = { ...lordIds, title: lord.title, totalEpisodes: 14, releasedEpisodes: 14, totalSeasons: 2, lastUpdated: 1 };
const allowWidget = tables => Object.assign(tables, { users: [{ _id: "me", approvalStatus: "approved" }], accountDeletions: [],
  authSessions: [{ _id: "session", userId: "me", expirationTime: at("2028-01-01") }] });
const tapWidget = (ctx, tmdbId, season, episode) => shows.markWatchlistWidgetEpisode._handler(ctx, { userId: "me",
  sessionId: "session", routeId: "tmdb:tv:" + tmdbId, position: { season, episode }, expiresAt: at("2028-01-01"), following: [] });
// Runs a check on a copy of the data, then puts the original rows back.
async function tryOut(tables, check) {
  const rows = Object.fromEntries(Object.entries(tables).map(([name, table]) => [name, [...table]]));
  for (const [name, table] of Object.entries(rows)) tables[name].splice(0, Infinity, ...structuredClone(table));
  await check();
  for (const name of Object.keys(tables)) tables[name].splice(0, Infinity, ...rows[name] ?? []);
}

for (const [path, change] of [["both providers have the new day", { listing: lordListing("2027-01-27") }],
  ["TVMaze still has the first day", {}], ["TVMaze is down", { tvmaze: "down" }]]) {
  for (const sharedMode of [true, false]) {
    test(`a moved premiere that arrives earlier than thought can be marked that day, ${path}, shared mode ${sharedMode}`, async t => {
      for (const way of ["batch", "widget"]) {
        const w = await nightly(t, { ...lord, seasons: lordOn(lordDay) });
        await w.run("2027-01-14T00:15:00Z", { sharedMode });
        await w.run("2027-01-15T00:15:00Z", { sharedMode, seasons: lordOn("2027-01-30") });
        await w.run("2027-01-26T00:15:00Z", { sharedMode });
        const [show] = w.tables.shows;
        assert.deepEqual([show.episodeWindow.movedTo, show.releasedEpisodes], ["2027-01-30", 13]);
        await w.run("2027-01-27T00:15:00Z", { sharedMode, seasons: lordOn("2027-01-27"), ...change });
        assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.movedTo, show.releasedEpisodes, await w.home(false)],
          ["withdrawn", undefined, 14, [[13, 14, 1]]]);
        if (way === "batch") {
          await shows.batchMarkEpisodesWatched._handler(w.ctx, { show: lordShow, episodes: [{ season: 2, episode: 1 }] });
        } else {
          allowWidget(w.tables);
          show.totalSeasons = 2; // Details stores a new season's number. The worker does not.
          assert.equal((await tapWidget(w.ctx, n.tmdbId, 2, 1)).saved, true);
        }
        assert.deepEqual([w.tables.watchedEpisodes.at(-1).season, await w.home(false)], [2, []]);
        // TVMaze alone still has the old later day the next night.
        await w.run("2027-01-28T00:15:00Z", { sharedMode, tmdb: "down", tvmaze: "ok", listing: lordListing("2027-01-30") });
        assert.deepEqual([show.releasedEpisodes, show.episodeWindow.movedTo, await w.home(false)], [14, undefined, []]);
        w.close();
      }
    });
  }
}

for (const first of ["worker", "Details"]) {
  test(`an early watch counts as soon as the moved premiere arrives early, ${first} first`, async t => {
    const w = await earlyLord(t);
    const [show] = w.tables.shows, [viewer] = w.tables.userShows;
    await w.run("2027-01-15T00:15:00Z", first === "worker" ? { seasons: w.on("2027-01-30") } : {});
    if (first === "Details") {
      await w.jump(at("2027-01-15T12:00:00Z"));
      await lordDetails(w, "2027-01-30");
    }
    await w.run("2027-01-26T00:15:00Z", { seasons: w.on("2027-01-30") });
    assert.deepEqual([viewer.earlyWatches[0].at, await w.home(false)], [at("2027-01-30"), [[12, 13, 1]]]);
    await w.run("2027-01-27T00:15:00Z", { seasons: w.on("2027-01-27") });
    assert.deepEqual([show.releasedEpisodes, show.postponedEpisodes, viewer.earlyWatches, await w.home(false)],
      [14, undefined, undefined, [[13, 14, 1]]]);
    await w.recount();
    assert.deepEqual([viewer.earlyWatches, await w.home(false)], [undefined, [[13, 14, 1]]]);
    w.close();
  });
}

test("the episode after a moved premiere is released and marked on its own day", async t => {
  const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 });
  allowWidget(f.tables);
  await f.update({ ...f.pendingListing, targets: [parts[0], { ...parts[1], day: "2027-01-17" }] });
  const moved = { withdrawal: [800], movedTo: laterDay }, [show] = f.tables.shows;
  await f.update(moved, 50, { totalEpisodes: 60 }); // The rest of the season is listed as well.
  show.totalSeasons = 2;
  const second = { totalEpisodes: 60, latestReleased: { seasonNumber: 2, episodeNumber: 2, airDate: "2027-01-17", airTimestamp: at("2027-01-17") } };
  for (const night of [17, 18, 22]) {
    await f.jump(at(`2027-01-${night}T00:15:00Z`));
    await f.update(moved, 51, second);
    assert.deepEqual([show.releasedEpisodes, show.episodeWindow.movedTo, await f.home(false)], [51, laterDay, [[49, 51, 2]]]);
    // An older answer that also counts the premiere is one too many.
    assert.equal(await details(f, { latestSingle: { season: 2, episode: 2, date: at("2027-01-17") } }, { totalSeasons: 2, totalEpisodes: 60, releasedEpisodes: 52 }), null);
    await tryOut(f.tables, async () => {
      await assert.rejects(batchMark(f, [{ season: 2, episode: 1 }]), /not aired yet/i);
      await batchMark(f, [{ season: 2, episode: 2 }]);
      assert.deepEqual(await f.home(false), [[50, 51, 1]]);
    });
    await tryOut(f.tables, async () => {
      assert.equal((await tapWidget(f.ctx, 501, 2, 1)).saved, false);
      assert.equal((await tapWidget(f.ctx, 501, 2, 2)).saved, true);
    });
  }
  // The same is true before an import has counted it.
  show.releasedEpisodes = 50;
  await batchMark(f, [{ season: 2, episode: 2 }]);
  await f.jump(later);
  await f.update(moved, 52, { totalEpisodes: 60 });
  assert.equal(show.releasedEpisodes, 52);
  await batchMark(f, [{ season: 2, episode: 1 }]);
});

for (const first of ["worker", "Details"]) {
  for (const sharedMode of [true, false]) {
    test(`TVMaze stuck on the day in between never releases a premiere that moved twice, ${first} first, shared mode ${sharedMode}`, async t => {
      const last = "2027-01-30";
      for (const backlog of [false, true]) {
        for (const [seen, tmdb] of [["20", "ok"], ["23", "ok"], ["20", "down"]]) {
          const w = await nightly(t, { ...lord, seasons: lordOn(lordDay) });
          if (backlog) {
            Object.assign(w.tables.userShows[0], { status: "watching", watchedEpisodesCount: 12 });
            w.tables.watchedEpisodes.pop();
          }
          const [show] = w.tables.shows;
          await w.run("2027-01-14T00:15:00Z", { sharedMode });
          if (first === "Details") {
            await w.jump(at("2027-01-14T12:00:00Z"));
            await lordDetails(w, laterDay);
          }
          await w.run("2027-01-15T00:15:00Z", { sharedMode, seasons: lordOn(laterDay), listing: lordListing(laterDay) });
          for (let night = 20; night < 30; night++) {
            await w.run(`2027-01-${night}T00:15:00Z`, { sharedMode, tmdb: night === 23 || night === 24 ? tmdb : "ok",
              ...(night >= Number(seen) && { seasons: lordOn(last) }) });
            for (const when of ["00:15", "20:00"]) {
              await w.jump(at(`2027-01-${night}T${when}:00Z`));
              assert.deepEqual([show.releasedEpisodes, await w.home(false)], [13, backlog ? [[12, 13, 1]] : []], night + when);
              if (night < Number(seen)) continue;
              assert.equal(show.episodeWindow.movedTo, last);
              if (first === "Details" && seen === "20") assert.deepEqual(show.postponedEpisodes?.map(p => p.date), [at(last)]);
            }
          }
          await w.run("2027-01-30T00:15:00Z", { sharedMode });
          await w.run("2027-01-31T00:15:00Z", { sharedMode });
          assert.deepEqual([show.releasedEpisodes, show.postponedEpisodes, await w.home(false)],
            [14, undefined, [backlog ? [12, 14, 2] : [13, 14, 1]]]);
          w.close();
        }
      }
    });
  }
}

test("an older worker's row for the day in between does not end a postponement", async t => {
  const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 });
  await f.update({ ...f.pendingListing, targets: [parts[0]] });
  await moveParts(f, [1], { totalEpisodes: 51 });
  const [show] = f.tables.shows, last = at("2027-01-30"), moved = { withdrawal: [800], movedTo: "2027-01-30" };
  Object.assign(show, { totalEpisodes: 60, totalSeasons: 2 });
  await f.update(moved, 50, { totalEpisodes: 60 });
  assert.deepEqual(show.postponedEpisodes.map(p => p.date), [last]);
  await f.jump(at("2027-01-24T00:15:00Z"));
  const latestReleased = { seasonNumber: 2, episodeNumber: 1, airDate: laterDay, airTimestamp: later };
  for (const [listing, total] of [[moved, 60], [moved, 51], [{ withdrawal: [800] }, 60], [undefined, 60]]) {
    const { supersededShowIds } = await f.update(listing, 51, { totalEpisodes: total, latestReleased });
    assert.deepEqual(supersededShowIds, []);
    assert.deepEqual([show.releasedEpisodes, show.postponedEpisodes.map(p => p.date), await f.home(false)], [50, [last], [[49, 50, 1]]]);
  }
});

test("Details cannot publish a moved premiere from an older cached answer, and shows its new day", async t => {
  const w = await nightly(t, { ...lord, seasons: lordOn(lordDay) });
  await w.run("2027-01-14T00:15:00Z");
  await w.run("2027-01-15T00:15:00Z", { seasons: lordOn(laterDay) });
  await w.jump(at("2027-01-18T12:00:00Z"));
  const [show] = w.tables.shows;
  assert.equal(show.postponedEpisodes, undefined);
  const answer = (changes, extra = {}) => shows.upsertShowByInternalId._handler(w.ctx, { showId: "s",
    expectedVersion: showRefreshVersion(show), show: { ...lordShow, lastUpdated: Date.now(), ...changes }, ...extra });
  for (const extra of [{}, { latestSingle: { season: 2, episode: 1, date: at(lordDay) }, recentDates: [{ season: 2, episode: 1, date: at(lordDay) }] }]) {
    assert.equal(await answer({}, extra), null);
    assert.deepEqual([show.releasedEpisodes, await w.home(false)], [13, []]);
  }
  const airtimes = async () => (await shows.getUserShowTracking._handler(w.ctx, lordIds)).airtimes;
  assert.deepEqual((await airtimes()).postponed.find(p => p.season === 2 && p.episode === 1), { season: 2, episode: 1, date: later });
  // A current answer is stored, also with an even later day, and so is an
  // unexpected episode from before the announced day.
  assert.equal(await answer({ releasedEpisodes: 13 }, { laterDates: [{ season: 2, episode: 1, date: at("2027-01-30") }] }), "s");
  assert.equal(await answer({}, { latestSingle: { season: 1, episode: 14, date: at("2027-01-10") } }), "s");
  assert.equal(show.releasedEpisodes, 14);
  w.close();
});

test("one new day for the batch never shortens a longer postponement of a single part", async t => {
  const f = fixture(t, evenings(), { status: "watching", watchedEpisodesCount: 49 });
  const [show] = f.tables.shows, [viewer] = f.tables.userShows, last = at("2027-01-30");
  await f.update({ ...f.pendingListing, targets: parts });
  Object.assign(show, bothParts);
  await shows.toggleEpisodeWatched._handler(f.ctx, { show: input(bothParts), season: 2, episode: 2,
    action: "toggle", watched: true, confirmedEarlyAt: lordOpens });
  await details(f, { laterDates: [{ season: 2, episode: 1, date: later }, { season: 2, episode: 2, date: last }] }, bothParts);
  const dates = () => [show.postponedEpisodes.map(p => p.date), viewer.earlyWatches.map(e => e.at)];
  assert.equal(show.episodeWindow.movedTo, laterDay);
  await f.update({ withdrawal: [800, 801] }, 50, { totalEpisodes: 52 });
  await f.jump(Date.now());
  assert.deepEqual(dates(), [[later, last], [last]]);
  await f.update({ withdrawal: [800, 801], movedTo: laterDay }, 50, { totalEpisodes: 52 });
  await f.jump(Date.now());
  await recountAll(f);
  assert.deepEqual(dates(), [[later, last], [last]]);
  // A later day for the whole batch still moves both.
  await f.update({ withdrawal: [800, 801], movedTo: "2027-02-06" }, 50, { totalEpisodes: 52 });
  await f.jump(Date.now());
  assert.deepEqual(dates(), [[at("2027-02-06"), at("2027-02-06")], [at("2027-02-06")]]);
});

test("split dates on an armed batch unlock each episode on its own day", async t => {
  const pair = listed([time, time]), f = fixture(t, pair), last = at("2027-01-30");
  await armExact(f, pair, parts);
  await details(f, { laterDates: [{ season: 2, episode: 1, date: later }, { season: 2, episode: 2, date: last }] }, bothParts);
  const [show] = f.tables.shows;
  assert.equal(show.episodeWindow.movedTo, laterDay);
  await f.update({ withdrawal: [800, 801] }, 50, { totalEpisodes: 52 });
  await f.jump(later);
  assert.deepEqual(show.postponedEpisodes.map(p => p.date), [later, last]);
  const mark = episode => batchMark(f, [{ season: 2, episode }]);
  await mark(1);
  await assert.rejects(mark(2), /not aired yet/i);
  await f.jump(last);
  await mark(2);
  assert.deepEqual(f.tables.watchedEpisodes.filter(e => e.season === 2).map(e => e.episode), [1, 2]);
});

test("a moved premiere never pulls an early watch back from months later", async t => {
  const april = at("2027-04-17");
  for (const known of [true, false]) {
    const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 });
    await f.update({ ...f.pendingListing, targets: known ? [parts[0]] : [] });
    await f.update({ withdrawal: [800], movedTo: laterDay });
    const [show] = f.tables.shows, [viewer] = f.tables.userShows;
    assert.equal(!!show.episodeWindow.priorTargets, known);
    // S2E51 is one of the numbers that TMDB could have used for the premiere.
    Object.assign(show, { totalEpisodes: 101, totalSeasons: 2 });
    f.tables.watchedEpisodes.push({ _id: "april", userId: "me", showId: "s", season: 2, episode: 51, watchedAt: 1, confirmedEarlyAt: april });
    const steady = async () => {
      await recountAll(f);
      await runJob(f.ctx, { name: "scheduleConfidence:retimeListingWatches", args: { showId: "s" } });
      assert.deepEqual([holds(f), await f.home(false)], [[[2, 51, april]], [[49, 50, 1]]]);
    };
    await steady();
    await f.jump(at("2027-01-24T12:00:00Z"));
    await steady();
    await shows.unmarkSeasonWatched._handler(f.ctx, { show: input({ totalEpisodes: 101, totalSeasons: 2 }), season: 2 });
    assert.ok(f.tables.watchedEpisodes.some(e => e._id === "april"));
    // The premiere's own watch, confirmed for the first new day, still moves on.
    await f.update({ withdrawal: [800], movedTo: "2027-01-30" }, 50, { totalEpisodes: 101 });
    const hold = at => shows.viewerEarlyWatches(show, { ...viewer, earlyWatches: [{ season: 2, episode: 1, at }] },
      [{ season: 2, episode: 1, confirmedEarlyAt: at, userId: "me", showId: "s" }], later - 1000)[0].at;
    assert.deepEqual([hold(later), hold(later + 19 * 3600000)], [at("2027-01-30"), at("2027-01-30")]);
  }
});

test("a postponed part of a listing without TMDB rows is not offered, counted or marked until its new day", async t => {
  const second = time + 3600000;
  for (const [status, more] of [["watching", {}], ["paused", { autoPausedAt: time - 86400000 }], ["completed", { watchingWithOthers: true }]]) {
    const f = fixture(t, listed([time, second]), { status, watchedEpisodesCount: 49, ...more });
    const [show] = f.tables.shows, [viewer] = f.tables.userShows;
    allowWidget(f.tables);
    await f.update({ ...f.pendingListing, targets: parts });
    Object.assign(show, bothParts);
    await moveParts(f, [1]);
    await f.update(f.pendingListing, 50, { totalEpisodes: 60 });
    Object.assign(show, { totalEpisodes: 60, totalSeasons: 3 });
    assert.deepEqual([show.episodeWindow.targets, show.episodeWindow.ready], [[], true]);
    const numbers = [[2, 1], [3, 1], [1, 51]];
    const closed = async () => {
      await assert.rejects(f.mark(1), /only an episode you have seen/);
      await assert.rejects(f.mark(1, { confirmedEarly: true }), /only an episode you have seen/);
      const { postponed } = (await f.info()).airtimes;
      for (const [season, episode] of numbers) {
        await assert.rejects(batchMark(f, [{ season, episode }]), /not aired yet/i, season + ":" + episode);
        assert.equal((await tapWidget(f.ctx, 501, season, episode)).saved, false);
        assert.equal(postponed.find(p => p.season === season && p.episode === episode)?.date, later);
      }
    };
    await closed();
    await f.jump(time + 1800000);
    // The next import must not resume the title either.
    await f.update(f.pendingListing, 50, { totalEpisodes: 60, trackingAggregateRepair: true });
    assert.equal(viewer.status, status);
    if (status === "watching") assert.deepEqual([await f.home(), await f.home(false)], [[[49, 50, 1]], [[49, 50, 1]]]);
    await closed();
    await f.jump(second);
    assert.equal(viewer.status, status === "watching" ? status : "watching");
    if (status !== "completed") assert.deepEqual(await f.home(), [[49, 51, 2]]);
    await closed();
    assert.equal(await f.mark(2), true);
    if (status !== "completed") assert.deepEqual(await f.home(), [[50, 51, 1]]);
    // The other half keeps its numbers, and the new day ends the hold.
    await batchMark(f, [{ season: 2, episode: 2 }]);
    await f.jump(later);
    await batchMark(f, [{ season: 2, episode: 1 }]);
  }
});

test("a listed first part that moved stays closed in both numberings after the last part opened", async t => {
  const second = time + 3600000;
  const f = fixture(t, listed([time, second]));
  allowWidget(f.tables);
  await f.update({ ...f.pendingListing, targets: parts });
  Object.assign(f.tables.shows[0], bothParts);
  await moveParts(f, [1]);
  await f.jump(second);
  Object.assign(f.tables.shows[0], { totalEpisodes: 60, totalSeasons: 3 });
  for (const season of [2, 3]) {
    await assert.rejects(batchMark(f, [{ season, episode: 1 }]), /not aired yet/i);
    assert.equal((await tapWidget(f.ctx, 501, season, 1)).saved, false);
  }
  await batchMark(f, [{ season: 2, episode: 2 }]);
});

test("a saved early watch can still be undone after its episode was postponed", async t => {
  const f = fixture(t, listed([time, time + 3600000]));
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  const [show] = f.tables.shows;
  Object.assign(show, { postponedEpisodes: [{ season: 2, episode: 1, date: later, originalAt: time }] });
  await f.jump(time + 60000);
  assert.equal((await f.info()).listing.receipts.length, 1);
  assert.equal(await f.mark(1, { watched: false, originalWatch: time - 1000 }), true);
  await assert.rejects(f.mark(1), /only an episode you have seen/);
});

test("an episode that TMDB replaces after the match asks again, and never touches a viewer's own watch", async t => {
  const f = fixture(t, one, { status: "watching" });
  const own = addViewer(f, "manual", { status: "watching" });
  const third = { ...f.ctx, auth: { getUserIdentity: async () => ({ subject: "third|session" }) } };
  f.tables.users.push({ _id: "third" });
  f.tables.userShows.push({ _id: "again", userId: "third", showId: "s", status: "watching", watchedEpisodesCount: 50, addedAt: 1, lastWatchedAt: 50 });
  for (let i = 1; i <= 50; i++) f.tables.watchedEpisodes.push({ _id: "again" + i, userId: "third", showId: "s", season: 1, episode: i, watchedAt: i });
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.mark(1, {}, third);
  const first = parts[0], other = { ...first, id: 999, title: "Another story" };
  await f.confirm([first]);
  await f.jump(time + 1000);
  const watch = userId => f.tables.watchedEpisodes.find(e => e.userId === userId && e.season === 2);
  assert.deepEqual([published(f), f.tables.userShows[0].listingReceipts, watch("me").providerEpisodeId], [[51, "matched"], undefined, "tmdb:151"]);
  await shows.batchMarkEpisodesWatched._handler(own, { show: input({ totalEpisodes: 51, releasedEpisodes: 51, totalSeasons: 2 }),
    episodes: [{ season: 2, episode: 1 }] });
  Object.assign(watch("third"), { watchCount: 2, watchHistory: [time, time + 500] });
  const kept = structuredClone([watch("friend"), watch("third")]);
  assert.deepEqual(await f.home(false), []);
  await f.update({ ...f.pendingListing, phase: "matched", targets: [other] }, 51);
  await f.jump(time + 2000);
  const [viewer] = f.tables.userShows;
  assert.deepEqual([published(f)[1], watch("me"), viewer.watchedEpisodesCount], ["review", undefined, 50]);
  assert.deepEqual(viewer.listingReceipts.map(r => [r.episodeId, r.watchedAt, r.label]), [[800, time, "Episode 1"]]);
  assert.deepEqual(await shows.getWatchedEpisodesForSeason._handler(f.ctx, { ...keys, season: 2 }), []);
  const { listing } = await f.info();
  assert.deepEqual([listing.window.phase, listing.receipts.length, listing.window.targets[0].id], ["review", 1, 999]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
  assert.deepEqual([watch("friend"), watch("third")], kept);
  assert.deepEqual(f.tables.userShows.slice(1).map(u => u.listingReceipts), [undefined, undefined]);
  // The same import again changes nothing. The viewer's answer settles it.
  await f.update({ ...f.pendingListing, phase: "matched", targets: [other] }, 51);
  await f.jump(time + 3000);
  assert.equal(viewer.listingReceipts.length, 1);
  await shows.matchListingWatch._handler(f.ctx, { tmdbId: 501, tvmazeId: 701, episodeId: 800, originalWatch: time,
    targets: [{ id: 999, season: 2, episode: 1 }] });
  assert.deepEqual([watch("me").providerEpisodeId, watch("me").watchedAt, viewer.listingReceipts, await f.home(false)],
    ["tmdb:999", time, undefined, []]);
});

test("only the replaced half of a matched batch asks again, for viewer 1,001 as well", async t => {
  const f = fixture(t, listed([time, time]), { status: "watching" });
  crowd(f);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.mark(2);
  await f.confirm(parts);
  await f.jump(time + 1000);
  const mine = f.tables.watchedEpisodes.filter(e => e.userId === "me" && e.season === 2);
  assert.deepEqual(mine.map(e => e.providerEpisodeId), ["tmdb:151", "tmdb:152"]);
  const last = f.tables.userShows.find(u => u._id === "bulk1049");
  Object.assign(last, { watchedEpisodeRanges: "[[2,1,2]]" });
  for (const e of mine) f.tables.watchedEpisodes.push({ ...structuredClone(e), _id: "last" + e.episode, userId: last.userId });
  await f.update({ ...f.pendingListing, phase: "matched", targets: [parts[0], { ...parts[1], id: 998 }] }, 52);
  await f.jump(time + 2000);
  for (const user of [f.tables.userShows[0], last]) {
    assert.deepEqual([user.listingReceipts?.map(r => r.episodeId),
      f.tables.watchedEpisodes.filter(e => e.userId === user.userId && e.season === 2).map(e => e.providerEpisodeId)],
    [[801], ["tmdb:151"]], user._id);
  }
});

test("only the premiere's own rows take an early watch along, not a neighbour with a possible number", async t => {
  const next = at("2027-01-17T02:00:00Z");
  // S1E51 fits the premiere until TMDB lists S2E1. S3E1 is TVMaze's number, but TMDB split the episode.
  for (const [targets, season, episode] of [[[parts[0]], 1, 51], [parts, 3, 1]]) {
    const f = fixture(t, evening);
    await f.update({ ...f.pendingListing, targets });
    await f.update({ withdrawal: [800], movedTo: laterDay });
    const [show] = f.tables.shows, [viewer] = f.tables.userShows;
    Object.assign(show, { totalEpisodes: 60, totalSeasons: 3 });
    const hold = (season, episode, at) => shows.viewerEarlyWatches(show, viewer,
      [{ season, episode, confirmedEarlyAt: at, userId: "me", showId: "s" }], Date.now())[0].at;
    assert.deepEqual([hold(season, episode, next), hold(2, 1, lordOpens)], [next, later]);
  }
});

test("a staggered batch with a postponed first part only holds the rows that are not out", async t => {
  const f = fixture(t, listed([time, time + 3600000, time + 7200000]));
  const three = rows.slice(0, 3).map((r, i) => ({ ...r, season: 2, episode: i + 1 }));
  await f.update({ ...f.pendingListing, targets: three });
  Object.assign(f.tables.shows[0], { totalEpisodes: 53, totalSeasons: 2 });
  await details(f, { laterDates: [{ season: 2, episode: 1, date: later }] }, { totalEpisodes: 53, totalSeasons: 2 });
  await f.jump(time + 3600000);
  const progress = JSON.parse(f.tables.feedProjections[0].listingProgress);
  assert.deepEqual([progress.base, progress.held], [51, ["2:1@" + day, "2:3@" + day]]);
  assert.deepEqual(await f.home(false), [[50, 51, 1]]);
});

test("reopening a watch leaves imported watches and TMDB's current episode alone", async t => {
  const receipt = { tvmazeId: 701, episodeId: 800, watchedAt: time, label: "Episode 1", day, season: 3, episode: 1 };
  const attached = { sourceEpisodeId: "tvmaze:800", watchedAt: time, providerEpisodeId: "tmdb:151" };
  for (const [changes, reopened] of [[{}, true], [{ providerEpisodeId: "tmdb:998" }, true], [{ providerEpisodeId: "tmdb:999" }, false],
    [{ listingOrigins: [{ ...receipt, tvmazeId: 702 }] }, false], [{ listingOrigins: [{ ...receipt, episodeId: 801 }], sourceEpisodeId: "tvmaze:801" }, false],
    [{ providerEpisodeId: undefined }, false], [{ providerEpisodeId: "import:151" }, false], [{ sourceEpisodeId: "import:22" }, false],
    [{ watchedAt: time - 60 }, false], [{ watchCount: 2 }, false]]) {
    const f = fixture(t, one);
    const [viewer] = f.tables.userShows;
    f.tables.watchedEpisodes.push({ _id: "row", userId: "me", showId: "s", season: 2, episode: 1, watchCount: 1,
      listingOrigins: [receipt], ...attached, ...changes });
    await shows.reopenReceipts(f.ctx, viewer, { group: one, targets: [{ ...parts[0], id: 999 }], priorTargets: [parts[0]] });
    assert.deepEqual([f.tables.watchedEpisodes.some(e => e._id === "row"), viewer.listingReceipts], reopened
      ? [false, [receipt]] : [true, undefined], JSON.stringify(changes));
  }
});

// ---- Round 10: one provider at a time, and watches in collapsed seasons ----

// The days that the shared calendar has for the premiere.
const calendarDays = w => w.tables.scheduleCache.filter(b => JSON.parse(b.episodes).some(e =>
  e.episode.seasonNumber === 2 && e.episode.episodeNumber === 1)).map(b => b.date).sort();

for (const first of ["worker", "Details"]) {
  for (const [problem, nights, change] of [["is down from the 22nd", [22, 23, 24], { tmdb: "down" }],
    ["has an unusable answer on the 23rd", [23], { lag: 1 }]]) {
    test(`TVMaze's day in between never replaces the 30th when TMDB ${problem}, ${first} first`, async t => {
      const w = await nightly(t, { ...lord, seasons: lordOn(lordDay) }), last = "2027-01-30";
      const [show] = w.tables.shows;
      await w.run("2027-01-14T00:15:00Z");
      if (first === "Details") {
        await w.jump(at("2027-01-14T12:00:00Z"));
        await lordDetails(w, laterDay);
      }
      await w.run("2027-01-15T00:15:00Z", { seasons: lordOn(laterDay), listing: lordListing(laterDay) });
      await w.run("2027-01-20T00:15:00Z", { seasons: lordOn(last) });
      for (let night = 21; night < 30; night++) {
        await w.run(`2027-01-${night}T00:15:00Z`, { tmdb: "ok", lag: 0, ...(nights.includes(night) && change) });
        for (const hour of ["00:15", "20:00"]) {
          await w.jump(at(`2027-01-${night}T${hour}:00Z`));
          assert.deepEqual([show.episodeWindow.movedTo, show.postponedEpisodes?.map(p => p.date), show.releasedEpisodes, await w.home(false)],
            [last, first === "Details" ? [at(last)] : undefined, 13, []], night + hour);
          await w.quiet();
          assert.deepEqual(calendarDays(w), [last], night + hour);
        }
      }
      await w.run("2027-01-30T00:15:00Z");
      await w.run("2027-01-31T00:15:00Z");
      assert.deepEqual([show.releasedEpisodes, await w.home(false)], [14, [[13, 14, 1]]]);
      w.close();
    });
  }
}

test("a move that only TVMaze has seen still holds the premiere while TMDB is down or unusable", async t => {
  for (const change of [{ tmdb: "down" }, { lag: 1 }, {}, { seasons: { 1: lordSeason } }]) {
    const w = await earlyLord(t);
    const [show] = w.tables.shows;
    await w.run("2027-01-14T00:15:00Z");
    for (const night of [15, 16, 17, 18]) {
      await w.run(`2027-01-${night}T00:15:00Z`, { ...change, listing: lordListing(laterDay) });
      await w.jump(at(`2027-01-${night}T20:00:00Z`));
      await w.recount();
      assert.deepEqual([show.releasedEpisodes, show.episodeWindow.movedTo, await w.home(false)], [13, laterDay, [[12, 13, 1]]]);
    }
    w.close();
  }
  // Details can know a later day than the worker. TVMaze may not shorten that one.
  const d = await nightly(t, { ...lord, seasons: lordOn(lordDay) });
  await d.run("2027-01-14T00:15:00Z");
  await d.jump(at("2027-01-14T12:00:00Z"));
  await lordDetails(d, "2027-01-30");
  await d.run("2027-01-15T00:15:00Z", { tmdb: "down", listing: lordListing(laterDay) });
  assert.deepEqual(d.tables.shows[0].postponedEpisodes.map(p => p.date), [at("2027-01-30")]);
  d.close();
});

test("a TVMaze row on the new day is kept when it starts before midnight in UTC", () => {
  const row = air_date => ({ source_provider: "tvmaze", season_number: 2, episode_number: 1, air_date, air_timestamp: at(air_date) });
  const tokyo = row("2027-01-30T00:30:00+09:00"), between = row("2027-01-23"), before = row("2027-01-29");
  assert.deepEqual(outdatedRows(n, "2027-01-30", [tokyo, between, before], 13, at("2027-01-24")), [between, before]);
});

test("the premiere can move while the next episode keeps its own day", async t => {
  const second = tmdbRow(n.tmdbId, 700002, 2, 2, "2027-01-17");
  const on = date => ({ 1: lordSeason, 2: [{ ...lordPremiere, air_date: date }, second] });
  const listing = [...lord.listing, { ...lord.listing.at(-1), id: 3872266, number: 2, name: "Episode 2",
    airdate: "2027-01-17", airstamp: "2027-01-17T12:00:00+00:00" }];
  const w = await nightly(t, { ...lord, seasons: on(lordDay), listing });
  const [show] = w.tables.shows;
  await w.run("2027-01-14T00:15:00Z");
  const [delta] = await w.run("2027-01-15T00:15:00Z", { seasons: on(laterDay) });
  assert.deepEqual(delta.listingUpdate, { withdrawal: n.episodeIds, movedTo: laterDay });
  await w.run("2027-01-16T00:15:00Z");
  await w.jump(lordOpens + 1000);
  await w.quiet();
  // The second episode is out on the 17th, the premiere is not.
  await w.run("2027-01-18T00:15:00Z");
  assert.deepEqual([show.releasedEpisodes, show.episodeWindow.movedTo], [14, laterDay]);
  const mark = episode => shows.batchMarkEpisodesWatched._handler(w.ctx, { show: lordShow, episodes: [{ season: 2, episode }] });
  await assert.rejects(mark(1), /not aired yet/i);
  await mark(2);
  w.close();
  // Two announced episodes are one batch. Half of it is still no usable answer.
  const details = { id: n.tmdbId, external_ids: { imdb_id: n.imdbId }, number_of_episodes: 15,
    seasons: [{ season_number: 1, episode_count: 13 }, { season_number: 2, episode_count: 2 }] };
  assert.equal(readCanonical({ ...n, episodeIds: [1, 2] }, details, [{ season_number: 1, episodes: lordSeason },
    { season_number: 2, episodes: on(laterDay)[2] }]), null);
});

test("an episode from before the announced day never unlocks the moved premiere", async t => {
  const interim = tmdbRow(n.tmdbId, 700014, 1, 14, "2027-01-10", "Side story");
  const last = "2027-01-30", seasons = { 1: [...lordSeason, interim], 2: lordOn(last)[2] };
  for (const listing of [lord.listing, lordListing(laterDay)]) {
    for (const tmdb of ["ok", "down"]) {
      const w = await nightly(t, { ...lord, seasons: lordOn(lordDay) });
      allowWidget(w.tables);
      const [show] = w.tables.shows;
      await w.run("2027-01-08T00:15:00Z");
      await w.run("2027-01-09T00:15:00Z", { seasons: lordOn(last) });
      for (const night of [11, 12, 16, 17, 23, 24, 29]) {
        await w.run(`2027-01-${night}T00:15:00Z`, { seasons, listing, tmdb: night < 16 ? "ok" : tmdb });
        show.totalSeasons = 2;
        assert.deepEqual([show.releasedEpisodes, show.episodeWindow.movedTo, await w.home(false)], [14, last, [[13, 14, 1]]], night + tmdb);
        const date = `2027-01-${night}`;
        assert.deepEqual([calendarDays(w), await schedule.getTodayScheduledWatchlistFeed._handler(w.ctx, { date }),
          await schedule.getFutureUpcomingCountsForWatchlist._handler(w.ctx, { startDate: date, endDate: date, timeZone: "UTC" })],
        [[last], [], []], night + tmdb);
        await tryOut(w.tables, async () => {
          await assert.rejects(shows.batchMarkEpisodesWatched._handler(w.ctx,
            { show: lordShow, episodes: [{ season: 2, episode: 1 }] }), /not aired yet/i);
        });
        await tryOut(w.tables, async () => assert.equal((await tapWidget(w.ctx, n.tmdbId, 2, 1)).saved, false));
      }
      await w.run("2027-01-30T00:15:00Z", { tmdb: "ok" });
      await w.run("2027-01-31T00:15:00Z");
      assert.equal(show.releasedEpisodes, 15);
      await shows.batchMarkEpisodesWatched._handler(w.ctx, { show: { ...lordShow, totalEpisodes: 15, releasedEpisodes: 15 },
        episodes: [{ season: 2, episode: 1 }] });
      w.close();
    }
  }
});

test("Details and a title clear leave out the postponed part, whichever numbers the providers use", async t => {
  const second = time + 3600000;
  // TVMaze continues season 1, but TMDB's last known episode is S2E25.
  const group = { ...listed([time, second]), anchor: { ...parent.anchor, season: 2, episode: 25 } };
  group.episodes = group.episodes.map((e, i) => ({ ...e, season: 1, episode: 51 + i }));
  const f = fixture(t, group, { status: "watching" });
  const [show] = f.tables.shows, [viewer] = f.tables.userShows;
  Object.assign(show, { totalSeasons: 2 });
  await f.update(f.pendingListing);
  await f.mark(1, { confirmedEarly: true });
  // An unrelated hold with a possible number has its own day.
  show.postponedEpisodes = [{ season: 3, episode: 26, date: at("2027-06-01"), originalAt: at("2027-05-01") },
    { season: 3, episode: 1, date: later, originalAt: time }];
  await f.jump(second);
  await f.mark(2);
  const { airtimes, listing } = await f.info();
  const day = (season, episode) => airtimes.postponed.find(p => p.season === season && p.episode === episode)?.date;
  assert.deepEqual([day(1, 51), day(2, 26), day(3, 1), day(1, 52)], [later, later, later, undefined]);
  assert.deepEqual(dueListings(listing.window, airtimes.postponed, second).map(e => e.id), [801]);
  assert.deepEqual(dueListings(listing.window, undefined, second).map(e => e.id), [800, 801]);
  assert.deepEqual(dueListings(listing.window, airtimes.postponed.filter(p => p.date === later), later).map(e => e.id), [800, 801]);
  // TMDB's number alone is enough for the listing panel.
  assert.deepEqual([0, 1].map(i => isPostponedListing(group, i, [{ season: 3, episode: 1, date: later }], second)), [true, false]);
  const saved = viewer.listingReceipts.map(({ tvmazeId, episodeId, watchedAt }) => ({ tvmazeId, episodeId, watchedAt }));
  const clear = listingWatches => shows.clearShowWatched._handler(f.ctx, { show: input({ totalSeasons: 2 }), listingWatches });
  await tryOut(f.tables, async () => { await assert.rejects(clear(saved), /WATCH_RANGE_CHANGED/); });
  await clear(saved.slice(1));
  assert.deepEqual(f.tables.userShows[0].listingReceipts.map(r => r.episodeId), [800]);
});

test("a TVMaze number that is an older TMDB episode is never locked by a postponement", async t => {
  const group = { ...listed([time, time + 3600000]), anchor: { ...parent.anchor, season: 2, episode: 25 } };
  group.episodes = group.episodes.map(e => ({ ...e, season: 2 }));
  const f = fixture(t, group, { status: "watching" });
  await f.update(f.pendingListing);
  Object.assign(f.tables.shows[0], { totalSeasons: 2, postponedEpisodes: [{ season: 3, episode: 1, date: later, originalAt: time }] });
  await f.jump(time + 1000);
  const { postponed } = (await f.info()).airtimes;
  assert.deepEqual(postponed.map(p => [p.season, p.episode]), [[3, 1], [2, 26], [3, 26]]);
  await batchMark(f, [{ season: 2, episode: 1 }]);
});

test("Not watched from here on includes an early listing's watch in a season that is still collapsed", async t => {
  const { confirmedRange } = await import("../lib/tracking/episode-order.ts");
  const { loadSeasonKeysTogether } = await import("../lib/show-seasons.ts");
  const f = fixture(t, one);
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.confirm([parts[0]]);
  await f.jump(time + 1000);
  const anchor = { season: 1, episode: 49 }, expanded = new Set(["1:49", "1:50"]);
  const unwatch = confirmedEpisodeKeys => shows.unmarkEpisodesWatchedFrom._handler(f.ctx, {
    show: input({ totalEpisodes: 51, releasedEpisodes: 51, totalSeasons: 2 }), ...anchor, confirmedCount: 3, confirmedEpisodeKeys });
  await tryOut(f.tables, async () => { await assert.rejects(unwatch(confirmedRange(expanded, [], anchor)), /WATCH_RANGE_CHANGED/); });
  const loaded = await loadSeasonKeysTogether({ seasons: [2],
    askTogether: seasons => shows.getWatchedEpisodesForSeasons._handler(f.ctx, { ...keys, seasons }),
    askOne: () => assert.fail("The query answers for every season.") });
  const shown = confirmedRange([...expanded, ...loaded.get(2)], [], anchor);
  assert.deepEqual(shown, ["1:49", "1:50", "2:1"]);
  await tryOut(f.tables, async () => {
    // Another device settles an episode while the dialog is open.
    const settled = f.tables.watchedEpisodes.find(e => e.season === 2);
    f.tables.watchedEpisodes.push({ ...structuredClone(settled), _id: "new", episode: 2 });
    await assert.rejects(unwatch(shown), /WATCH_RANGE_CHANGED/);
    assert.ok(f.tables.watchedEpisodes.some(e => e._id === "new"));
  });
  assert.equal((await unwatch(shown)).removedCount, 3);
  assert.equal(f.tables.watchedEpisodes.some(e => e.season === 2), false);
  // The screen asks for those seasons before it opens the dialog.
  const { readFileSync } = await import("node:fs");
  const screen = readFileSync(new URL("../app/show/[id].tsx", import.meta.url), "utf8");
  const open = screen.slice(screen.indexOf("const openEpisodeWatchActions"), screen.indexOf("const handleToggleEpisodeWatched"));
  assert.match(open, /if \(laterWatchedCount > 0 && trackingArgs !== "skip" && Boolean\(tracking\?\.listing \|\| tracking\?\.verifiedChecklist\)\) \{\s+const generation[\s\S]*?try \{\s+const loaded = await loadSeasonKeysTogether/);
  assert.match(open, /await loadSeasonKeysTogether\([\s\S]*number > episode\.seasonNumber[\s\S]*getWatchedEpisodesForSeasons[\s\S]*confirmed\.add\(key\)[\s\S]*catch \{[\s\S]*return;[\s\S]*setWatchActionTarget\(\{[\s\S]*confirmedRange\(confirmed, heldKeys/);
});

test("each replaced half of a matched batch asks again, one night after the other", async t => {
  const f = fixture(t, listed([time, time]), { status: "watching" });
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.mark(2);
  await f.confirm(parts);
  await f.jump(time + 1000);
  const state = () => [f.tables.userShows[0].listingReceipts?.map(r => r.episodeId).sort(),
    f.tables.watchedEpisodes.filter(e => e.season === 2).map(e => e.providerEpisodeId)];
  const replace = async (first, second, when, more = {}) => {
    await f.update({ ...f.pendingListing, ...more, phase: "matched", targets: [{ ...parts[0], id: first }, { ...parts[1], id: second }] }, 52);
    const queued = f.pending.filter(job => job.name.endsWith("reopenReplacedReceipts")).length;
    await f.jump(when);
    return queued;
  };
  assert.deepEqual([await replace(151, 998, time + 2000), state()], [1, [[801], ["tmdb:151"]]]);
  assert.deepEqual([await replace(151, 998, time + 3000), state()], [0, [[801], ["tmdb:151"]]]);
  // Another title further down the list replaces nothing.
  assert.deepEqual([await replace(151, 998, time + 3500, { trailingTitles: ["A later story"] }), state()], [0, [[801], ["tmdb:151"]]]);
  assert.deepEqual(f.tables.shows[0].episodeWindow.trailingTitles, ["A later story"]);
  assert.deepEqual([await replace(999, 998, time + 4000), state()], [1, [[800, 801], []]]);
  assert.deepEqual(await f.home(false), [[50, 52, 2]]);
});

test("a completed title comes back when its episode is replaced, a paused or dropped one does not", async t => {
  for (const status of ["completed", "paused", "dropped"]) {
    const f = fixture(t, one);
    await f.update(f.pendingListing);
    await f.jump(time);
    await f.mark(1);
    await f.confirm([parts[0]]);
    await f.jump(time + 1000);
    const [viewer] = f.tables.userShows;
    assert.deepEqual([viewer.status, await f.home(false)], ["completed", []]);
    Object.assign(viewer, { status, completedAt: 5 });
    await f.update({ ...f.pendingListing, phase: "matched", targets: [{ ...parts[0], id: 999, title: "Another story" }] }, 51);
    await f.jump(time + 2000);
    const back = status === "completed";
    assert.deepEqual([viewer.status, viewer.completedAt, viewer.watchedEpisodesCount, await f.home(false)],
      [back ? "watching" : status, back ? undefined : 5, 50, back ? [[50, 51, 1]] : []]);
    if (back) assert.ok(viewer.newEpisodeSignalAt >= time + 1000 && viewer.statusChangedAt >= time + 1000);
    const { listing } = await f.info();
    assert.deepEqual([listing.window.phase, listing.receipts.length], ["review", 1]);
  }
});

// ---- Round 11: a day off between providers, days that only TVMaze has, and watches of a replacement ----

test("a premiere that TMDB dates a day later stays closed in both numberings after it moves", async t => {
  const f = fixture(t, evening, { status: "watching", watchedEpisodesCount: 49 }); // TVMaze has S3E1 on the 16th.
  allowWidget(f.tables);
  await f.update({ ...f.pendingListing, targets: [{ ...parts[0], day: "2027-01-17" }] });
  await f.update({ withdrawal: [800], movedTo: "2027-01-30" });
  Object.assign(f.tables.shows[0], { totalEpisodes: 60, totalSeasons: 3 });
  for (const night of [16, 17, 18, 29]) {
    await f.jump(at(`2027-01-${night}T12:00:00Z`));
    assert.deepEqual((await f.info()).airtimes.postponed, [3, 2].map(season => ({ season, episode: 1, date: at("2027-01-30") })));
    for (const season of [2, 3]) {
      await assert.rejects(batchMark(f, [{ season, episode: 1 }]), /not aired yet/i, night + ":" + season);
      assert.equal((await tapWidget(f.ctx, 501, season, 1)).saved, false);
    }
  }
  await f.jump(at("2027-01-30"));
  await batchMark(f, [{ season: 2, episode: 1 }]);
});

test("an episode that came out before a premiere without TMDB rows can be marked, the premiere cannot", async t => {
  const f = fixture(t, evening, { status: "watching" });
  allowWidget(f.tables);
  const [show] = f.tables.shows;
  await f.jump(at("2027-01-09"));
  await f.update(f.pendingListing);
  await f.update({ withdrawal: [800], movedTo: "2027-01-30" });
  assert.equal(show.episodeWindow.priorTargets, undefined);
  Object.assign(show, { totalEpisodes: 60, totalSeasons: 3 });
  await f.jump(at("2027-01-10T12:00:00Z"));
  await assert.rejects(batchMark(f, [{ season: 1, episode: 51 }]), /not aired yet/i);
  await f.update({ withdrawal: [800] }, 51, { totalEpisodes: 60, latestReleased: {
    seasonNumber: 1, episodeNumber: 51, airDate: "2027-01-10", airTimestamp: at("2027-01-10") } });
  assert.deepEqual([show.releasedEpisodes, show.episodeWindow.movedTo], [51, "2027-01-30"]);
  assert.deepEqual(f.tables.scheduleCache.map(b => b.date), ["2027-01-10"]);
  for (const night of [10, 17, 29]) {
    await f.jump(at(`2027-01-${night}T13:00:00Z`));
    for (const [season, episode] of [[2, 1], [3, 1], [2, 51]]) {
      await assert.rejects(batchMark(f, [{ season, episode }]), /not aired yet/i, night + ":" + season + ":" + episode);
    }
    await tryOut(f.tables, async () => assert.equal((await tapWidget(f.ctx, 501, 1, 51)).saved, true));
    await tryOut(f.tables, () => batchMark(f, [{ season: 1, episode: 51 }]));
  }
  // One released episode only frees one number, also for a listing of two.
  show.episodeWindow.group.episodes.push({ ...evening.episodes[0], id: 801, episode: 2 });
  await assert.rejects(batchMark(f, [{ season: 1, episode: 52 }]), /not aired yet/i);
});

test("an old row for a moved premiere never reaches the calendar, wherever the import has it", async t => {
  const stale = { seasonNumber: 2, episodeNumber: 1, airDate: laterDay, airTimestamp: later };
  const fresh = { ...stale, airDate: "2027-01-30", airTimestamp: at("2027-01-30") };
  const older = { seasonNumber: 1, episodeNumber: 51, airDate: "2027-01-10", airTimestamp: at("2027-01-10") };
  for (const row of [{ latestReleased: stale }, { latestReleased: older, releasedBatch: [stale] }, { nextScheduled: stale }, { upcomingEpisodes: [stale] }]) {
    const f = fixture(t, evening);
    await f.update({ ...f.pendingListing, targets: [parts[0]] });
    await f.update({ withdrawal: [800], movedTo: "2027-01-30" }, 50, { nextScheduled: fresh, upcomingEpisodes: [fresh] });
    assert.deepEqual(calendarDays(f), ["2027-01-30"]);
    await f.update({ withdrawal: [800] }, 50, row);
    assert.deepEqual(calendarDays(f), ["2027-01-30"], Object.keys(row).join());
  }
});

for (const first of ["worker", "Details"]) {
  for (const [answer, change] of [["has no date", { seasons: { 1: lordSeason, 2: [{ ...lordPremiere, air_date: null }] } }],
    ["has no second season", { seasons: { 1: lordSeason } }], ["is back on the 16th", { seasons: lordOn(lordDay) }], ["is down", { tmdb: "down" }]]) {
    for (const sharedMode of [true, false]) {
      test(`TVMaze's 23rd never shortens the 30th while TMDB ${answer}, ${first} first, shared mode ${sharedMode}`, async t => {
        const last = "2027-01-30", w = await nightly(t, { ...lord, seasons: lordOn(lordDay) });
        const [show] = w.tables.shows;
        await w.run("2027-01-14T00:15:00Z", { sharedMode });
        if (first === "worker") await w.run("2027-01-15T00:15:00Z", { sharedMode, seasons: lordOn(last) });
        else {
          await w.jump(at("2027-01-14T12:00:00Z"));
          await lordDetails(w, last);
        }
        assert.equal(show.episodeWindow.movedTo, last);
        for (const night of [16, 17, 22, 23, 24, 29]) {
          await w.run(`2027-01-${night}T00:15:00Z`, { sharedMode, listing: lordListing(laterDay), ...change });
          for (const hour of ["00:15", "20:00"]) {
            await w.jump(at(`2027-01-${night}T${hour}:00Z`));
            assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.movedTo, show.postponedEpisodes?.map(p => p.date)],
              ["withdrawn", last, first === "Details" ? [at(last)] : undefined], night + hour);
            await w.quiet();
            assert.deepEqual(calendarDays(w).filter(date => date !== last), [], night + hour);
          }
        }
        await w.run("2027-01-30T00:15:00Z", { sharedMode, tmdb: "ok", seasons: lordOn(last) });
        await w.run("2027-01-31T00:15:00Z", { sharedMode });
        assert.deepEqual([show.releasedEpisodes, show.postponedEpisodes, await w.home(false)], [14, undefined, [[13, 14, 1]]]);
        w.close();
      });
    }
  }
}

test("TVMaze's later day never withdraws an opened listing, whatever else is postponed", async t => {
  const checklistRows = { anchorId: parent.anchor.id, targets: [], movedTo: laterDay };
  // An unrelated episode of the same title, and the other half of the same batch.
  for (const hold of [{ season: 1, episode: 20, date: at("2027-06-01"), originalAt: at("2027-05-01") },
    { season: 2, episode: 1, date: later, originalAt: time }]) {
    const f = fixture(t, listed([time, time + 7200000]));
    await f.update({ ...f.pendingListing, targets: parts });
    const [show] = f.tables.shows;
    Object.assign(show, { ...bothParts, postponedEpisodes: [hold] });
    await f.jump(time + 3600000);
    await f.update({ withdrawal: [800, 801] }, show.releasedEpisodes, { totalEpisodes: 52, checklistRows });
    assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.movedTo], ["waiting", undefined]);
  }
  // Before it opens, only a hold on this listing keeps TVMaze's day out.
  for (const [hold, movedTo] of [[{ season: 1, episode: 20, date: at("2027-06-01"), originalAt: at("2027-05-01") }, laterDay],
    [{ season: 2, episode: 1, date: at("2027-01-30"), originalAt: time }, undefined]]) {
    const f = fixture(t, one);
    await f.update({ ...f.pendingListing, targets: [parts[0]] });
    f.tables.shows[0].postponedEpisodes = [hold];
    await f.update({ withdrawal: [800] }, 50, { checklistRows });
    assert.deepEqual([f.tables.shows[0].episodeWindow.phase, f.tables.shows[0].episodeWindow.movedTo], ["withdrawn", movedTo]);
  }
});

test("a watch that the viewer matched to a replacement asks again when TMDB replaces that one too", async t => {
  const f = fixture(t, listed([time, time]), { status: "watching" });
  await f.update(f.pendingListing);
  await f.jump(time);
  await f.mark(1);
  await f.mark(2);
  await f.confirm(parts);
  await f.jump(time + 1000);
  const [viewer] = f.tables.userShows;
  const state = () => [viewer.listingReceipts?.map(r => r.episodeId),
    f.tables.watchedEpisodes.filter(e => e.season === 2).map(e => e.providerEpisodeId)];
  const replace = async (id, when, more = {}) => {
    await f.update({ ...f.pendingListing, phase: "matched", targets: [parts[0], { ...parts[1], id, ...more }] }, 52);
    const queued = f.pending.filter(job => job.name.endsWith("reopenReplacedReceipts")).length;
    await f.jump(when);
    return queued;
  };
  assert.deepEqual([await replace(998, time + 2000), state()], [1, [[801], ["tmdb:151"]]]);
  await shows.matchListingWatch._handler(f.ctx, { tmdbId: 501, tvmazeId: 701, episodeId: 801, originalWatch: viewer.listingReceipts[0].watchedAt,
    targets: [{ id: 998, season: 2, episode: 2 }] });
  assert.deepEqual(state(), [undefined, ["tmdb:151", "tmdb:998"]]);
  // A new title or length is the same episode.
  assert.deepEqual([await replace(998, time + 3000, { title: "Final title", runtime: 44 }), state()], [0, [undefined, ["tmdb:151", "tmdb:998"]]]);
  assert.equal(f.tables.shows[0].episodeWindow.targets[1].title, "Final title");
  assert.deepEqual([await replace(997, time + 4000), state()], [1, [[801], ["tmdb:151"]]]);
  assert.deepEqual(f.tables.shows[0].episodeWindow.priorTargets.map(e => e.id), [151, 152]);
  const { listing } = await f.info();
  assert.deepEqual([listing.window.phase, listing.window.targets[1].id, listing.receipts.map(r => r.episodeId)], ["review", 997, [801]]);
  assert.deepEqual(await f.home(false), [[51, 52, 1]]);
});

const lastDay = "2027-01-30";
// Details retracts the old calendar row. Keep a previously cached copy of the new one.
function cachePremiere(w) {
  w.tables.scheduleCache.push({ _id: "later", date: lastDay, mediaType: "tv", lastUpdated: Date.now(),
    episodes: JSON.stringify([{ showId: "tvmaze:" + n.tvmazeId, normalizedTitle: "lordofmysteries",
      episode: { seasonNumber: 2, episodeNumber: 1, airDate: lastDay } }]) });
}

async function outageBeforePremiere(w) {
  const [show] = w.tables.shows;
  for (const night of [22, 23, 24]) {
    await w.run(`2027-01-${night}T00:15:00Z`, { tmdb: "down", listing: lordListing(laterDay) });
    await w.jump(at(`2027-01-${night}T20:00:00Z`));
    assert.deepEqual([show.episodeWindow.movedTo, show.postponedEpisodes.map(p => p.date), calendarDays(w)],
      [lastDay, [at(lastDay)], [lastDay]]);
    await w.quiet();
  }
}

test("an armed premiere keeps the day Details saw through a TMDB outage", async t => {
  const w = await nightly(t, { ...lord, seasons: lordOn(day), listing: [...lordHistory, { ...lord.listing.at(-1), airtime: "12:00" }] });
  const [show] = w.tables.shows;
  await w.run("2027-01-16T00:15:00Z");
  assert.equal(show.timedReleaseAt, time);
  cachePremiere(w);
  await lordDetails(w, lastDay);
  assert.deepEqual([show.timedReleaseAt, show.episodeWindow.movedTo], [undefined, lastDay]);
  await outageBeforePremiere(w);
  w.close();
});

for (const first of ["worker", "Details"]) {
  test(`a missing premiere date cannot restore the old timer after a move by ${first}`, async t => {
    const w = await nightly(t, { ...lord, seasons: lordOn(day) });
    const [show] = w.tables.shows;
    await w.run("2027-01-13T00:15:00Z");
    if (first === "worker") {
      await w.run("2027-01-14T00:15:00Z", { seasons: lordOn(lastDay) });
      assert.equal(show.postponedEpisodes, undefined);
      assert.deepEqual(show.episodeWindow.priorTargets.map(row => row.id), [lordPremiere.id]);
    } else {
      await w.jump(at("2027-01-14T12:00:00Z"));
      cachePremiere(w);
      await lordDetails(w, lastDay);
    }
    assert.equal(show.episodeWindow.movedTo, lastDay);
    const [delta] = await w.run("2027-01-15T00:15:00Z", { seasons: lordOn(null) });
    assert.deepEqual([delta.listingUpdate.phase, delta.listingUpdate.targets], ["waiting", []]);
    await w.jump(lordOpens);
    assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.movedTo], ["withdrawn", lastDay]);
    await w.quiet();
    if (first === "Details") await outageBeforePremiere(w);
    w.close();
  });
}

test("TVMaze can correct its own move when TMDB still has only season one", async t => {
  const w = await nightly(t, lord);
  const [show] = w.tables.shows;
  await w.run("2027-01-13T00:15:00Z");
  await w.run("2027-01-14T00:15:00Z", { listing: lordListing(laterDay) });
  assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.movedTo], ["withdrawn", laterDay]);
  assert.equal(show.episodeWindow.priorTargets, undefined);
  assert.equal(show.postponedEpisodes, undefined);
  const [delta] = await w.run("2027-01-15T00:15:00Z", { listing: lord.listing });
  assert.deepEqual([delta.listingUpdate.phase, delta.listingUpdate.targets], ["waiting", []]);
  assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.ready, show.episodeWindow.movedTo], ["waiting", true, undefined]);
  await w.jump(lordOpens - 1);
  await w.quiet();
  await w.jump(lordOpens);
  assert.deepEqual(await w.home(), [[13, 14, 1]]);
  w.close();
});

test("a new reviewed day replaces a withdrawn announcement before its TMDB move arrives", async t => {
  const f = fixture(t, one);
  const [show] = f.tables.shows;
  await f.update({ ...f.pendingListing, targets: [rows[0]] });
  await f.update({ withdrawal: [800], movedTo: lastDay });
  assert.deepEqual([show.episodeWindow.phase, show.episodeWindow.movedTo, show.episodeWindow.priorTargets],
    ["withdrawn", lastDay, [rows[0]]]);
  const availableAt = at(laterDay + "T12:00:00Z");
  const group = { ...one, episodes: [{ ...one.episodes[0], day: laterDay, availableAt }] };
  await f.jump(availableAt - 1000);
  await f.update({ ...f.pendingListing, group });
  assert.deepEqual([show.episodeWindow.group, show.episodeWindow.phase, show.episodeWindow.movedTo],
    [group, "waiting", undefined]);
  await f.jump(availableAt);
  assert.deepEqual(await f.home(), [[50, 51, 1]]);
});

test("a stale checklist alone cannot erase the later day saved by Details", async t => {
  const w = await nightly(t, { ...lord, seasons: lordOn(day) });
  const [show] = w.tables.shows;
  await w.run("2027-01-14T00:15:00Z");
  cachePremiere(w);
  await lordDetails(w, lastDay);
  const [delta] = await w.run("2027-01-17T00:15:00Z", { tvmaze: "down" });
  assert.deepEqual([delta.listingUpdate, delta.checklistRows.targets[0].day, delta.checklistRows.movedTo], [undefined, day, undefined]);
  assert.deepEqual([show.postponedEpisodes?.map(p => p.date), calendarDays(w)], [[at(lastDay)], [lastDay]]);
  await w.quiet();
  w.close();
});

for (const withdrawn of [false, true]) {
  test(`a viewer confirmation survives a second replacement after ${withdrawn ? "withdrawal" : "renumbering"}`, async t => {
    const group = { ...one, previous: 13, anchor: { ...one.anchor, episode: 13 } };
    const f = fixture(t, group, { watchedEpisodesCount: 13 });
    const [show] = f.tables.shows, [viewer] = f.tables.userShows;
    Object.assign(show, { totalEpisodes: 13, releasedEpisodes: 13 });
    const replace = async target => {
      await f.update({ ...f.pendingListing, phase: "matched", targets: [target] }, 14);
      await f.jump(Date.now() + 1000);
    };
    await f.update(f.pendingListing, 13);
    await f.jump(time);
    await f.mark(1);
    await replace(parts[0]);
    assert.equal(f.tables.watchedEpisodes.at(-1).providerEpisodeId, "tmdb:151");
    const middle = { id: 998, season: withdrawn ? 2 : 1, episode: withdrawn ? 1 : 14 };
    await replace({ ...parts[0], ...middle });
    const [receipt] = viewer.listingReceipts;
    await shows.matchListingWatch._handler(f.ctx, { tmdbId: 501, tvmazeId: 701, episodeId: 800, originalWatch: time, targets: [middle] });
    assert.deepEqual([viewer.listingReceipts, f.tables.watchedEpisodes.at(-1).providerEpisodeId], [undefined, "tmdb:998"]);
    if (withdrawn) {
      await f.update({ withdrawal: [800] }, 14);
      assert.equal(show.episodeWindow.phase, "withdrawn");
    }
    Object.assign(viewer, { status: "completed", completedAt: Date.now() });
    await replace({ ...parts[0], id: 997 });
    assert.deepEqual([viewer.status, viewer.completedAt], ["watching", undefined]);
    assert.deepEqual([f.tables.watchedEpisodes.length, viewer.watchedEpisodesCount, viewer.listingReceipts], [13, 13, [receipt]]);
    const { listing } = await f.info();
    assert.deepEqual([listing.window.phase, listing.window.targets[0].id, listing.receipts], ["review", 997, [receipt]]);
    assert.deepEqual(await f.home(false), [[13, 14, 1]]);
  });
}
