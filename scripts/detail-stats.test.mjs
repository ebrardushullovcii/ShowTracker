import assert from "node:assert/strict";
import test from "node:test";
import { getFunctionName } from "convex/server";
import { findShowByLookupForRefresh, getRelatedAnimeForShow, getShowIdByExternal } from "../convex/shows.ts";
import * as stats from "../convex/stats.ts";
import { database } from "./convex-test-db.mjs";

function viewerCtx(instance) {
  return { ...instance, auth: { getUserIdentity: async () => ({ subject: "u|session" }) } };
}

test("a title nobody has tracked is looked up for a list by its ids alone, with the answers the full lookup gives", async () => {
  const catalogue = Array.from({ length: 600 }, (_, i) => ({ _id: `tv${i}`, _creationTime: i, title: `Series ${i}`, mediaType: "tv", tmdbId: 1000 + i, lastUpdated: 1 }));
  const instance = database({
    users: [{ _id: "u" }],
    shows: [
      ...catalogue,
      // One provider number can be a series and a film, and an old duplicate can linger.
      { _id: "film", _creationTime: 1, title: "Film", mediaType: "movie", tmdbId: 1000, lastUpdated: 9 },
      { _id: "stale", _creationTime: 2, title: "Series 5", mediaType: "tv", tmdbId: 1005, lastUpdated: 0 },
      { _id: "anime", _creationTime: 3, title: "Anime", mediaType: "anime", anilistId: 7, malId: 70, lastUpdated: 1 },
      { _id: "maze", _creationTime: 4, title: "Maze", mediaType: "tv", tvmazeId: 5, tvdbId: 50, lastUpdated: 1 },
    ],
  });
  const ctx = viewerCtx(instance);
  for (const lookup of [
    { tmdbId: 1000, mediaType: "tv" }, { tmdbId: 1000, mediaType: "movie" }, { tmdbId: 1000 }, { tmdbId: 1000, mediaType: "anime" },
    { tmdbId: 1005, mediaType: "tv" }, { anilistId: 7, mediaType: "anime" }, { malId: 70 }, { tmdbId: 404, malId: 70, mediaType: "anime" },
    { tvmazeId: 5, mediaType: "tv" }, { tvdbId: 50 }, { tvmazeId: 5, mediaType: "movie" },
    { tmdbId: 404, mediaType: "tv" }, { tmdbId: 404 }, { anilistId: 404, mediaType: "anime" }, { mediaType: "tv" }, {},
  ]) {
    const full = Object.keys(lookup).some(key => key !== "mediaType") ? await findShowByLookupForRefresh._handler(ctx, lookup) : null;
    assert.equal(await getShowIdByExternal._handler(ctx, lookup), full?._id ?? null, JSON.stringify(lookup));
  }
  // TMDB has candidates, but none are anime. Continue through the remaining IDs.
  const mixed = { tmdbId: 1000, anilistId: 7, mediaType: "anime" };
  assert.equal((await findShowByLookupForRefresh._handler(ctx, mixed))._id, "anime");
  assert.equal(await getShowIdByExternal._handler(ctx, mixed), "anime");
  const before = instance.reads.shows;
  assert.equal(await getShowIdByExternal._handler(ctx, { tmdbId: 404, anilistId: 404, malId: 404, tvmazeId: 404, mediaType: "tv" }), null);
  assert.equal(instance.reads.shows, before);
  // ID-only misses in findShowByLookup also skip the by_mediaType scan; title/IMDb fallbacks still scan it.
  assert.equal(await findShowByLookupForRefresh._handler(ctx, { tmdbId: 404, mediaType: "tv" }), null);
  assert.equal(instance.reads.shows, before);
  assert.equal(await findShowByLookupForRefresh._handler(ctx, { tmdbId: 404, title: "Unknown Series", mediaType: "tv" }), null);
  assert.equal(instance.reads.shows, before + 500);
});

test("related anime reads each missing ID once, keeping ordering, tracked status and missing fields", async () => {
  const ctx = viewerCtx(database({
    users: [{ _id: "u" }],
    shows: [
      { _id: "a", title: "A", mediaType: "anime", anilistId: 1, relatedAnilistIds: [1, 2, 2, 3, 3, 4, 5] },
      { _id: "b", title: "B", mediaType: "anime", anilistId: 2, rootAnilistId: 1, animeSeasonYear: 2023 },
      { _id: "c", title: "C", mediaType: "anime", anilistId: 3, animeSeasonYear: 2020 },
      { _id: "d", title: "D", mediaType: "movie", anilistId: 4 },
    ],
    userShows: [{ userId: "u", showId: "b", status: "paused", isAutoTracked: true }],
  }));
  const common = {
    mediaType: "anime", posterUrl: null, backdropUrl: null, firstAired: null,
    malId: null, anilistFormat: null, animeSeason: null,
  };
  assert.deepEqual(await getRelatedAnimeForShow._handler(ctx, { anilistId: 1 }), [
    { ...common, title: "C", anilistId: 3, animeSeasonYear: 2020, status: null, isInWatchlist: false, isAutoTracked: false },
    { ...common, title: "B", anilistId: 2, animeSeasonYear: 2023, status: "paused", isInWatchlist: true, isAutoTracked: true },
  ]);
  assert.equal(ctx.reads.shows, 4); // source, root candidate, and two matching fallback IDs
});

test("a root candidate takes precedence over a duplicate unlinked AniList row", async () => {
  const ctx = viewerCtx(database({
    users: [{ _id: "u" }],
    shows: [
      { _id: "source", title: "Source", mediaType: "anime", anilistId: 1, relatedAnilistIds: [2, 2] },
      { _id: "root-match", title: "Sequel", mediaType: "anime", anilistId: 2, rootAnilistId: 1 },
      { _id: "other", title: "Duplicate", mediaType: "anime", anilistId: 2 },
    ],
  }));
  const cards = await getRelatedAnimeForShow._handler(ctx, { anilistId: 1 });
  assert.deepEqual(cards.map(card => [card.anilistId, card.title]), [[2, "Sequel"]]);
  assert.equal(ctx.reads.shows, 2); // source and root candidate only
});

test("watch history hydrates each show once without dropping rewatches, deleted shows or row order", async () => {
  const ctx = viewerCtx(database({
    users: [{ _id: "u" }],
    shows: [{ _id: "a", title: "Series", mediaType: "anime" }],
    watchedEpisodes: [
      { _id: "1", _creationTime: 1, userId: "u", showId: "a", season: 1, episode: 1, watchedAt: 5 },
      { _id: "2", _creationTime: 2, userId: "u", showId: "missing", season: 2, episode: 4, watchedAt: 10 },
      { _id: "3", _creationTime: 3, userId: "u", showId: "a", season: 1, episode: 2, watchedAt: 20, watchCount: 3, watchHistory: [6, 7, 20] },
    ],
  }));
  const history = await stats.getWatchHistory._handler(ctx, {});
  assert.deepEqual(history, [
    { id: "3", showTitle: "Series", mediaType: "anime", season: 1, episode: 2, watchedAt: 20, watchCount: 3, watchHistory: [6, 7, 20] },
    { id: "2", showTitle: "Unknown", mediaType: "tv", season: 2, episode: 4, watchedAt: 10, watchCount: 1, watchHistory: [10] },
    { id: "1", showTitle: "Series", mediaType: "anime", season: 1, episode: 1, watchedAt: 5, watchCount: 1, watchHistory: [5] },
  ]);
  assert.equal(ctx.reads.shows, 1);
  assert.deepEqual(await stats.getWatchHistory._handler(ctx, { limit: 1 }), history.slice(0, 1));
});

test("stats preserve current and longest streaks across pages, calendar boundaries, gaps and same-day rewatches", async (t) => {
  const now = new Date(2026, 0, 2, 12).getTime();
  t.mock.timers.enable({ apis: ["Date"], now });
  for (const [offsets, current, longest] of [
    [[], 0, 0], [[0], 1, 1], [[1, 2, 3, 4], 4, 4], [[2, 3, 4], 0, 3],
    [[0, 1, 6, 7, 8, 9], 2, 4], [[0, 1, 2, 3, 4, 5], 6, 6],
  ]) {
    const days = offsets.map(day => now - day * 86400000);
    const ctx = viewerCtx(database({
      users: [{ _id: "u" }], userProfiles: [{ userId: "u", username: "Sam" }],
      userSocial: [{ userId: "u", followingCount: 9, followersCount: 12, commentsCount: 3 }],
      watchedEpisodes: days.length ? Array.from({ length: 1001 }, (_, i) => ({
        userId: "u", watchedAt: days[0], watchHistory: i === 1000 ? days : [days[0] + 1],
      })) : [],
    }));
    ctx.runQuery = ctx.runMutation = (ref, args) => stats[getFunctionName(ref).split(":")[1]]._handler(ctx, args);
    await stats.rebuildUserStatsInBackground._handler(ctx, { userId: "u" });
    const result = await stats.getUserStats._handler(ctx, {});
    assert.deepEqual([result.currentStreak, result.longestStreak], [current, longest]);
    assert.deepEqual([result.username, result.followingCount, result.followersCount, result.commentsCount], ["Sam", 9, 12, 3]);
    assert.equal(ctx.reads.watchedEpisodes, ctx.tables.watchedEpisodes.length);
  }
});
