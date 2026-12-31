import assert from "node:assert/strict";
import test from "node:test";

// TMDB reads its credentials at module load. Every request below is mocked.
process.env.EXPO_PUBLIC_TMDB_API_KEY = "test-key";
const { clearCache } = await import("../lib/api/cache.ts");
const { getTmdbCollectionMovies } = await import("../lib/api/collections.ts");
const { forYouFetchers } = await import("../lib/recommendations/fetchers.ts");
const { createForYouSession, FRANCHISE_PER_ROUND } = await import("../lib/recommendations/session.ts");
const { buildTasteProfile } = await import("../lib/recommendations/taste-profile.ts");
const { createPersonalTrailerSource } = await import("../lib/trailers/personal.ts");

const NOW = Date.UTC(2026, 11, 31);
const DAY = 86_400_000;
const film = (id, title, release_date, patch = {}) => ({
  id, title, release_date, poster_path: `/${id}.jpg`, backdrop_path: `/${id}b.jpg`, genre_ids: [878], vote_average: 8, vote_count: 12000, original_language: "en", ...patch,
});
const DUNE = [
  // TMDB does not list them in order.
  film(3, "Dune: Part Three", "2026-12-16", { vote_count: 9 }),
  film(1, "Dune", "2021-09-15"),
  film(2, "Dune: Part Two", "2024-02-27"),
];

/** Answers like TMDB: `movies` by id, their recommendations, and the collections. */
function tmdb(t, { movies = {}, collections = {}, trending = [] }) {
  clearCache();
  const asked = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const path = new URL(input).pathname.replace("/3", "");
    asked.push(path);
    const [, kind, id] = path.split("/");
    if (kind === "collection") {
      const parts = collections[id];
      return parts ? Response.json({ id: Number(id), parts }) : new Response("Offline", { status: 500 });
    }
    if (kind === "trending") return Response.json({ results: path.includes("movie") ? trending : [], page: 1, total_pages: 1 });
    const known = movies[id];
    if (kind === "movie" && known) {
      const { recommendations = [], collection, ...details } = known;
      return Response.json({
        ...details, genres: [{ id: 878, name: "Science Fiction" }],
        belongs_to_collection: collection ? { id: collection, name: "Collection" } : null,
        recommendations: { results: recommendations, page: 1, total_pages: 1 },
      });
    }
    return Response.json({ results: [], page: 1, total_pages: 1 });
  });
  return asked;
}
const watched = (tmdbId, title, patch = {}) => ({
  mediaType: "movie", tmdbId, anilistId: null, status: "completed", watchedEpisodesCount: 1, totalEpisodes: 1, title, year: 2020, lastWatchedAt: NOW - 1000, ...patch,
});
function session(rows, { favorites = [], ...options } = {}) {
  const tracked = new Set(rows.map((row) => `${row.mediaType}:${row.tmdbId}`));
  return createForYouSession({
    profile: buildTasteProfile(rows, favorites, NOW), tab: "all", turn: 1, now: NOW, fetchers: forYouFetchers,
    isTracked: (show) => tracked.has(`${show.mediaType}:${show.tmdbId}`), seedMeta: new Map(), animeTitles: new Map(), since: NOW - DAY, ...options,
  });
}
const ids = (items) => items.map((item) => item.show.tmdbId);
const newDune = { movies: { 3: { ...DUNE[0], collection: 726871 } }, collections: { 726871: DUNE } };
const row3 = watched(3, "Dune: Part Three");

test("a brand-new film nobody has recommendations for yet still brings up the rest of its series, and says why", async (t) => {
  const asked = tmdb(t, newDune);
  const { items } = await session([row3]).nextRound();
  // The one that came out closest to it leads.
  assert.deepEqual(ids(items), [2, 1]);
  assert.deepEqual(items[0].reason, { kind: "franchise", title: "Dune: Part Three", relation: "same_series" });
  assert.equal(items[0].show.posterUrl, "https://image.tmdb.org/t/p/w342/2.jpg");
  assert.equal(asked.filter((path) => path.startsWith("/collection/")).length, 1);
  assert.equal(asked.filter((path) => path === "/movie/3").length, 1);
});

test("when the series cannot be loaded, the ordinary recommendations are all there", async (t) => {
  const others = [film(50, "Arrival", "2016-11-10"), film(51, "Blade Runner 2049", "2017-10-04")];
  tmdb(t, { movies: { 3: { ...DUNE[0], collection: 726871, recommendations: others } } });
  const round = await session([row3]).nextRound();
  assert.deepEqual(ids(round.items).sort(), [50, 51]);
  assert.deepEqual(round.items[0].reason, { kind: "seed", title: "Dune: Part Three", relation: "watched" });
  assert.equal(round.failedSources, 0);
});

test("a film watched tonight gets its series onto the first page of a big library with a backlog, two at most", async (t) => {
  const library = Array.from({ length: 24 }, (_, i) => watched(100 + i, `Seed ${i}`, { lastWatchedAt: NOW - (30 + i) * DAY }));
  const popular = (seed) => Array.from({ length: 6 }, (_, i) => film(1000 + seed * 5 + i, `Popular ${seed}-${i}`, "2018-01-01"));
  const movies = Object.fromEntries(library.map((row) => [row.tmdbId, { ...film(row.tmdbId, row.title, "2015-01-01"), recommendations: popular(row.tmdbId - 100) }]));
  const saga = [...DUNE, film(4, "Dune: Four", "2030-01-01"), film(5, "Dune: Five", "2032-01-01")];
  tmdb(t, { movies: { ...movies, 3: { ...DUNE[0], collection: 1 } }, collections: { 1: saga } });
  const backlog = Array.from({ length: 8 }, (_, i) => ({
    sourceKey: `movie:${100 + i}`, title: `Seed ${i}`, relation: "sequel", rested: true,
    candidate: { show: { id: `tmdb:${2000 + i}`, mediaType: "movie", tmdbId: 2000 + i, title: `Sequel ${i}`, posterUrl: "p", firstAired: "2019-01-01" }, signals: { genres: ["scifi_fantasy"], voteAverage: 8.4, voteCount: 9000, japaneseAnimation: false } },
  }));
  // The strongest competition there is: everything in the backlog goes with a favorite.
  const favorites = library.slice(0, 8).map(({ tmdbId, title }) => ({ mediaType: "movie", tmdbId, title }));
  const engine = session([row3, ...library], { franchise: backlog, favorites });
  const first = (await engine.nextRound()).items;
  const linked = first.filter((item) => item.reason?.kind === "franchise");
  assert.equal(first.length, 30);
  assert.equal(linked.length, FRANCHISE_PER_ROUND);
  assert.deepEqual(new Set(linked.map((item) => item.reason.title)), new Set(["Dune: Part Three"]));
});

test("the series keeps to the library, the tab, what was wanted, passed over or just shown", async (t) => {
  const shown = async (options, rows = [row3]) => {
    tmdb(t, newDune);
    return ids((await session(rows, options).nextRound(undefined, options?.pick)).items);
  };
  assert.deepEqual(await shown({}, [row3, watched(2, "Dune: Part Two", { status: "plan_to_watch", watchedEpisodesCount: 0 })]), [1]);
  assert.deepEqual(await shown({ tab: "tv" }), []);
  assert.deepEqual(await shown({ tab: "movie" }), [2, 1]);
  assert.deepEqual(await shown({ pick: { wanted: (show) => show.tmdbId === 1 } }), [1]);
  assert.deepEqual(await shown({ passed: new Map([["tmdb:movie:2", 0.6]]) }), [1, 2]);
  assert.deepEqual(await shown({ held: new Set(["tmdb:movie:2"]) }), [1, 2]);
});

test("a film of the series seen lately keeps its reason but takes no franchise place", async (t) => {
  tmdb(t, newDune);
  const engine = session([row3], { seen: new Set(["movie:2"]) });
  await engine.nextRound(undefined, { wanted: () => false });
  assert.deepEqual(ids(engine.take(5, { franchiseOnly: true })), [1]);
  assert.deepEqual(engine.rescore(["tmdb:movie:2"]).get("tmdb:movie:2").reason, { kind: "franchise", title: "Dune: Part Three", relation: "same_series" });
});

test("a dropped film never speaks for its series, not even as a favorite, and a planned one not yet", async (t) => {
  for (const [patch, favorites] of [
    [{ status: "dropped", watchedEpisodesCount: 0 }, []],
    [{ status: "dropped", watchedEpisodesCount: 1 }, [{ mediaType: "movie", tmdbId: 3, title: "Dune: Part Three" }]],
    [{ status: "plan_to_watch", watchedEpisodesCount: 0 }, []],
  ]) {
    const asked = tmdb(t, newDune);
    const { items } = await session([watched(3, "Dune: Part Three", patch), watched(9, "Other")], { favorites }).nextRound();
    assert.deepEqual(ids(items), []);
    assert.equal(asked.some((path) => path.startsWith("/collection/")), false);
  }
  // Dropped after the page was made: what was found through it goes too.
  tmdb(t, newDune);
  const engine = session([row3, watched(9, "Other")]);
  await engine.nextRound(undefined, { wanted: () => false });
  engine.learn(buildTasteProfile([watched(3, "Dune: Part Three", { status: "dropped", watchedEpisodesCount: 0 }), watched(9, "Other")], [], NOW));
  assert.deepEqual(ids(engine.take(5)), []);
});

test("planned first and watched later in the same visit, it brings up its series then", async (t) => {
  tmdb(t, newDune);
  const planned = watched(3, "Dune: Part Three", { status: "plan_to_watch", watchedEpisodesCount: 0 });
  const engine = session([planned]);
  assert.deepEqual(ids((await engine.nextRound()).items), []);
  assert.deepEqual(engine.learn(buildTasteProfile([row3], [], NOW)), ["movie:3"]);
  await engine.askNews(3, ["movie:3"]);
  assert.deepEqual(ids(engine.take(5, { newsOnly: true })), [2, 1]);
});

test("Trailers offers the series with its reason from the start, and leaves out what was seen lately", async (t) => {
  const trailers = async (options) => {
    tmdb(t, newDune);
    const source = createPersonalTrailerSource({
      scope: "out", fresh: async () => ({ lists: [[]], hasMore: false }), ranker: session([row3], options), tracked: new Map([["movie:3", "watched"]]),
    });
    const found = [];
    for (let page = 1, more = true; more && page < 8; page += 1) {
      const result = await source.loadPage(page);
      found.push(...result.items);
      more = result.hasMore;
    }
    return found;
  };
  const items = await trailers();
  assert.deepEqual(ids(items).sort(), [1, 2]);
  assert.deepEqual(items[0].reason, { title: "Dune: Part Three", relation: "same_series" });
  assert.equal(ids(await trailers({ seen: new Set(["movie:2"]) }))[0], 1);
});

test("Details lists the other films of the series in order, from the same stored answer", async (t) => {
  const asked = tmdb(t, newDune);
  await session([row3]).nextRound();
  const movies = await getTmdbCollectionMovies(3);
  assert.deepEqual(movies.map((movie) => [movie.tmdbId, movie.relation]), [[1, "related_movie"], [2, "related_movie"]]);
  assert.equal(asked.filter((path) => path.startsWith("/collection/")).length, 1);
});

test("a film dropped after its series was found brings up none of it, not even as the favorite it still is", async (t) => {
  // TMDB also lists one of the series among its recommendations, next to something else.
  const recommendations = [DUNE[2], film(50, "Arrival", "2016-11-10")];
  tmdb(t, { ...newDune, movies: { 3: { ...newDune.movies[3], recommendations } } });
  const favorites = [{ mediaType: "movie", tmdbId: 3, title: "Dune: Part Three" }];
  const other = watched(9, "Other");
  const engine = session([row3, other], { favorites });
  await engine.nextRound(undefined, { wanted: () => false });
  engine.learn(buildTasteProfile([watched(3, "Dune: Part Three", { status: "dropped" }), other], favorites, NOW));
  assert.deepEqual(ids(engine.take(5)), [50]);
});
