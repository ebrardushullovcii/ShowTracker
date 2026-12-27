import assert from "node:assert/strict";
import test from "node:test";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
const { loadDiscoverPages } = await import("../lib/api/discover.ts");
const { getTmdbSeasonDetails, getTmdbSeasonRuntimes, getTmdbShowDetails } = await import("../lib/api/tmdb.ts");
const { loadReturningTrailer } = await import("../lib/api/trailers.ts");

test("Discover starts all pages together and keeps both TMDB pages when anime fails", async (t) => {
  const pending = [];
  const controller = new AbortController();
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", (url, init) => new Promise((resolve) => pending.push({ url, init, resolve })));
  const more = loadDiscoverPages({ tv: 2, anime: 3, movie: 4 }, undefined, controller.signal, "all");
  assert.equal(pending.length, 3);
  assert.ok(pending.every(({ init }) => init.signal === controller.signal));
  assert.match(pending[0].url, /trending\/tv\/week.*page=2/);
  assert.equal(JSON.parse(pending[1].init.body).variables.page, 3);
  assert.match(pending[2].url, /trending\/movie\/week.*page=4/);
  pending[2].resolve(Response.json({ results: [], page: 4, total_pages: 5 }));
  pending[1].resolve(Response.json({}, { status: 500 }));
  pending[0].resolve(Response.json({ results: [], page: 2, total_pages: 6 }));
  const [tv, anime, movie] = await more;
  assert.deepEqual([tv.page, anime, movie.page], [2, null, 4]);
});

test("Discover skips exhausted pages and aborts filtered requests, including AniList", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, init) => new Promise((_, reject) => {
    requests.push({ url, init });
    init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const controller = new AbortController();
  const more = loadDiscoverPages(
    { tv: null, anime: 3, movie: 4 }, { genres: ["Drama"], rating: { stars: 7, mode: "above" }, year: 2024 }, controller.signal, "all"
  );
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[0].init.body).variables.minScore, 69);
  assert.match(requests[1].url, /primary_release_year=2024/);
  controller.abort();
  assert.deepEqual(await more, [null, null, null]);
  assert.ok(requests.every(({ init }) => init.signal.aborted));
});

test("single-category Discover propagates failures without fetching siblings", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 503 }));
  await assert.rejects(loadDiscoverPages({ tv: 5, movie: 6, anime: 7 }, undefined, new AbortController().signal, "tv"), { status: 503 });
  assert.equal(fetch.mock.callCount(), 1);
});

test("TMDB details cache is opt-in, varies by request, and evicts by recency and absolute TTL", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ id: 1, episode_run_time: [24], episodes: [] }));
  const movie = (id) => getTmdbShowDetails("movie", id, { cache: true });
  await movie(1);
  await movie(1);
  await getTmdbShowDetails("movie", 1);
  await getTmdbShowDetails("movie", 1, { cache: false });
  await getTmdbShowDetails("movie", 1, { cache: true, includeCredits: true });
  await getTmdbShowDetails("tv", 1, { cache: true });
  assert.equal(fetch.mock.callCount(), 5);
  const season = (id) => getTmdbSeasonDetails(id, 1, { cache: true });
  for (let id = 1; id <= 64; id++) await season(id);
  await season(1);
  await season(65);
  await season(1);
  await season(2);
  assert.equal(fetch.mock.callCount(), 5 + 64 + 2);
  t.mock.timers.tick(14 * 60_000);
  await season(1);
  t.mock.timers.tick(60_000);
  await season(1);
  await getTmdbSeasonDetails(1, 1);
  assert.equal(fetch.mock.callCount(), 5 + 64 + 4);
});

test("a missing episodes array leaves season details and runtimes retryable", async (t) => {
  const responses = [{}, { episodes: [] }, {}, { episodes: [{ runtime: 42 }] }];
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
  const season = () => getTmdbSeasonDetails(201, 1, { cache: true });
  assert.equal((await season()).episodes, undefined);
  assert.deepEqual((await season()).episodes, []);
  assert.deepEqual((await season()).episodes, []);
  assert.deepEqual(await getTmdbSeasonRuntimes(201, 1), []);
  assert.deepEqual(await getTmdbSeasonRuntimes(201, 1), [42]);
  assert.equal(fetch.mock.callCount(), 4);
});

test("returning trailers cache provider facts only, respecting progress changes and retrying errors", async (t) => {
  const paths = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    paths.push(new URL(url).pathname);
    if (paths.length === 1) return Response.json({}, { status: 503 });
    return Response.json({ seasons: [{ season_number: 1, episode_count: 10 }, { season_number: 2 }], results: [] });
  });
  const row = { tmdbId: 321, watchedEpisodesCount: 11 };
  await assert.rejects(loadReturningTrailer(row, { cache: true }), { status: 503 });
  await loadReturningTrailer(row, { cache: true });
  await loadReturningTrailer({ ...row, watchedEpisodesCount: 10 }, { cache: true });
  await loadReturningTrailer({ ...row, watchedEpisodesCount: 10 }, { cache: true });
  await loadReturningTrailer(row);
  assert.deepEqual(paths.map(path => path.split("/tv/").pop()), ["321", "321", "321/season/2/videos", "321"]);
});

test("filtered Discover sends both bounds and rechecks rounded ratings on every provider page", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.body) {
      requests.push(JSON.parse(init.body));
      return Response.json({ data: { Page: {
        pageInfo: { currentPage: 3, lastPage: 5 },
        media: [49, 50, 59, 60].map((averageScore) => ({
          id: averageScore, title: { english: "Anime" }, averageScore,
        })),
      } } });
    }
    requests.push(new URL(url).searchParams);
    return Response.json({
      page: 2, total_pages: 5,
      results: [0, 4.94, 4.96, 5.9, 5.96].map((vote_average, id) => ({ id, name: "Title", vote_average })),
    });
  });
  const [tv, anime, movie] = await loadDiscoverPages(
    { tv: 2, anime: 3, movie: 2 }, { genres: [], rating: { stars: 5, mode: "exact" } },
    new AbortController().signal, "all"
  );
  for (const params of [requests[0], requests[2]]) {
    assert.equal(params.get("vote_average.gte"), "4.95");
    assert.equal(params.get("vote_average.lte"), "5.949");
  }
  assert.equal(requests[0].get("vote_count.gte"), "20");
  assert.equal(requests[2].get("vote_count.gte"), "50");
  assert.match(requests[1].query, /averageScore_greater: \$minScore/);
  assert.match(requests[1].query, /averageScore_lesser: \$maxScore/);
  assert.equal(requests[1].variables.minScore, 49);
  assert.equal(requests[1].variables.maxScore, 60);
  assert.deepEqual(tv.items.map((item) => item.rating), [4.96, 5.9]);
  assert.deepEqual(movie.items.map((item) => item.rating), [4.96, 5.9]);
  assert.deepEqual(anime.items.map((item) => item.rating), [5, 5.9]);
});
