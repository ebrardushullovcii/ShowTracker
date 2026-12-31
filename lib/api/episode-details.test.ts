import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { NormalizedEpisode, NormalizedShow } from "./types";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";

type Route = [RegExp, () => unknown];
function providers(t: TestContext, routes: Route[]) {
  const asked: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    asked.push(url);
    const route = routes.find(([pattern]) => pattern.test(url.href));
    if (!route) throw new Error(`Unexpected URL: ${url.pathname}`);
    const answer = route[1]();
    return answer instanceof Response ? answer : Response.json(answer);
  });
  return asked;
}
const show = (extra: Partial<NormalizedShow>): NormalizedShow => ({ id: `show:${extra.tmdbId ?? extra.anilistId}`, mediaType: "tv", title: "Title", ...extra });
const episode = (extra: Partial<NormalizedEpisode> = {}): NormalizedEpisode => ({ id: "tmdb-episode:7", seasonNumber: 1, episodeNumber: 2, name: "Half Loop", ...extra });
const payload = (extra: object = {}) => ({ id: 7, name: "Half Loop", air_date: "2022-02-18", still_path: "/own.jpg", ...extra });
const person = (id: number, extra: object = {}) => ({ id, name: `Person ${id}`, ...extra });

test("one request brings everything, and none the second time", async (t) => {
  const { loadEpisodeDetails } = await import("./episode-details");
  const asked = providers(t, [[/\/tv\/9101\/season\/1\/episode\/2/, () => payload({
    images: { stills: [{ file_path: "/a.jpg" }, { file_path: "/own.jpg" }] }, guest_stars: [person(1, { character: "Gemma (voice)" })],
  })]]);
  const details = await loadEpisodeDetails(show({ tmdbId: 9101 }), episode(), { originalLanguage: "ko" });
  assert.deepEqual(details?.stills.map((item) => item.id), ["/a.jpg", "/own.jpg"]);
  assert.deepEqual(details?.guests, [{ id: "tmdb:person:1", name: "Person 1", role: "Gemma", photoUrl: undefined }]);
  assert.equal(asked[0].searchParams.get("append_to_response"), "images,videos");
  assert.equal(asked[0].searchParams.get("include_video_language"), "en,null,ko");
  await loadEpisodeDetails(show({ tmdbId: 9101 }), episode());
  assert.equal(asked.length, 1);
});

test("another episode in its place, and one TMDB does not have, are both nothing", async (t) => {
  const { loadEpisodeDetails } = await import("./episode-details");
  providers(t, [
    [/\/tv\/9102\//, () => payload({ id: 8 })],
    [/\/tv\/9103\//, () => new Response("{}", { status: 404 })],
  ]);
  assert.equal(await loadEpisodeDetails(show({ tmdbId: 9102 }), episode()), null);
  assert.equal(await loadEpisodeDetails(show({ tmdbId: 9103 }), episode()), null);
});

test("a failure is thrown and asked again", async (t) => {
  const { loadEpisodeDetails } = await import("./episode-details");
  let broken = true;
  providers(t, [[/\/tv\/9104\//, () => (broken ? new Response("{}", { status: 500 }) : payload())]]);
  await assert.rejects(loadEpisodeDetails(show({ tmdbId: 9104 }), episode()));
  broken = false;
  assert.ok(await loadEpisodeDetails(show({ tmdbId: 9104 }), episode()));
});

test("without a TMDB id the day has to agree, or the title where there is no day", async () => {
  const { isSameEpisode } = await import("./episode-details");
  const other = { id: "tvmaze-episode:1", seasonNumber: 1, episodeNumber: 2 };
  assert.equal(isSameEpisode(payload(), { ...other, airDate: "2022-02-17T21:00:00Z" }), true);
  assert.equal(isSameEpisode(payload(), { ...other, airDate: "2022-02-25", name: "Half Loop" }), false);
  assert.equal(isSameEpisode(payload(), { ...other, name: "half loop!" }), true);
  assert.equal(isSameEpisode(payload({ name: "Episode 2" }), { ...other, name: "Episode 2" }), false);
});

test("a rating needs ten votes, and the crew stays short", async () => {
  const { selectEpisodeDetails } = await import("./episode-details");
  assert.equal(selectEpisodeDetails(payload({ vote_average: 9, vote_count: 9 }), episode()).rating, null);
  assert.equal(selectEpisodeDetails(payload({ vote_average: 8.4, vote_count: 10 }), episode()).rating, 8.4);
  const crew = [
    ...Array.from({ length: 200 }, (_, at) => person(100 + at, { job: "Key Animation" })),
    person(1, { job: "Director" }), person(2, { job: "Episode Director" }),
    person(3, { job: "Story" }), person(4, { job: "Writer" }), person(4, { job: "Teleplay" }),
  ];
  const details = selectEpisodeDetails(payload({ crew }), episode());
  assert.deepEqual(details.directors.map((entry) => entry.id), ["tmdb:person:1"]);
  assert.deepEqual(details.writers.map((entry) => entry.id), ["tmdb:person:4"]);
  assert.deepEqual(selectEpisodeDetails(payload({ crew: [person(2, { job: "Episode Director" })] }), episode()).directors.length, 1);
});

test("an anime row needs its day and its number, title or place", async () => {
  const { matchAnimeRow } = await import("./episode-details");
  const rows = [
    { id: 1, episode_number: 1, name: "One", air_date: "2024-01-06" },
    { id: 2, episode_number: 2, name: "Two", air_date: "2024-01-13" },
    { id: 13, episode_number: 13, name: "Thirteen", air_date: "2024-07-06" },
    { id: 14, episode_number: 14, name: "Fourteen", air_date: "2024-07-13" },
  ];
  const match = (episodeNumber: number, airDate?: string, firstAired?: string, name?: string) =>
    matchAnimeRow(rows, { episodeNumber, airDate, name }, firstAired)?.episode_number ?? null;
  assert.equal(match(2, "2024-01-13T00:00:00+00:00", "2024-01-06"), 2);
  // The second half is a title of its own on AniList and counts from one.
  assert.equal(match(2, "2024-07-13", "2024-07-06"), 14);
  assert.equal(match(3, "2024-01-13", "2024-01-06"), null);
  assert.equal(match(3, "2024-01-13", "2024-01-06", "Two"), 2);
  assert.equal(match(2, "2024-02-20", "2024-01-06"), null);
  assert.equal(match(2, undefined, "2024-01-06", "Two"), null);
  // A whole season released at once is told apart by number.
  const batch = [1, 2, 3].map((episode_number) => ({ id: episode_number, episode_number, name: null, air_date: "2024-01-06" }));
  assert.equal(matchAnimeRow(batch, { episodeNumber: 3, airDate: "2024-01-06" }, "2024-01-06")?.episode_number, 3);
});

test("an anime episode is found on TMDB by title and date, or left alone", async (t) => {
  const { loadEpisodeDetails } = await import("./episode-details");
  const asked = providers(t, [
    [/\/search\/tv/, () => ({ page: 1, total_pages: 1, results: [{ id: 9105, name: "Frieren", first_air_date: "2023-09-29", media_type: "tv" }] })],
    [/\/tv\/9105\/season\/1\/episode\/2/, () => payload({ guest_stars: [person(5)] })],
    [/\/tv\/9105\/season\/1/, () => ({ id: 1, season_number: 1, episodes: [
      { id: 6, season_number: 1, episode_number: 1, air_date: "2023-09-29" }, { id: 7, season_number: 1, episode_number: 2, air_date: "2023-10-06" },
    ] })],
    [/\/tv\/9105/, () => ({ id: 9105, seasons: [{ season_number: 1, air_date: "2023-09-29" }] })],
  ]);
  const frieren = show({ mediaType: "anime", anilistId: 9105, title: "Frieren", anilistFormat: "TV", firstAired: "2023-09-29" });
  const found = await loadEpisodeDetails(frieren, episode({ id: "jikan-episode:1:2", airDate: "2023-10-06" }));
  assert.equal(found?.guests.length, 1);
  const before = asked.length;
  assert.equal(await loadEpisodeDetails(frieren, episode({ id: "anime-episode:2", airDate: undefined })), null);
  assert.equal(asked.length, before);
});

test("two episodes on one day are told apart by their titles", async (t) => {
  const { isSameEpisode, loadEpisodeDetails } = await import("./episode-details");
  const half = { id: "tvmaze-episode:1", seasonNumber: 1, episodeNumber: 2, airDate: "2022-02-18" };
  assert.equal(isSameEpisode(payload({ name: "Good News About Hell" }), { ...half, name: "Half Loop" }), false);
  assert.equal(isSameEpisode(payload({ name: "The End, Part 1" }), { ...half, name: "The End (2)" }), false);
  assert.equal(isSameEpisode(payload({ name: "The End, Part Two" }), { ...half, name: "The End (2)" }), true);
  assert.equal(isSameEpisode(payload({ name: "Café & Crème" }), { ...half, name: "Cafe and Creme" }), true);
  // Nothing contradicts a title that is only a number.
  assert.equal(isSameEpisode(payload({ name: "Episode 2" }), { ...half, name: "Half Loop" }), true);

  providers(t, [
    [/\/find\/tt9106/, () => ({ tv_results: [{ id: 9106, name: "Title", first_air_date: "2022-02-18" }], movie_results: [] })],
    [/\/tv\/9106\/season\/1\/episode\/2/, () => payload({ name: "Good News About Hell" })],
  ]);
  assert.equal(await loadEpisodeDetails({ ...show({ tvmazeId: 9106, imdbId: "tt9106" }), id: "tvmaze:9106" }, { ...half, name: "Half Loop" }), null);
});

test("an anime's details have to be of the episode its row was matched to", async (t) => {
  const { loadEpisodeDetails } = await import("./episode-details");
  let answered = 999;
  providers(t, [
    [/\/search\/tv/, () => ({ page: 1, total_pages: 1, results: [{ id: 9107, name: "Moved", first_air_date: "2024-01-06", media_type: "tv" }] })],
    [/\/tv\/9107\/season\/1\/episode\/1/, () => payload({ id: answered, air_date: "2024-01-06" })],
    [/\/tv\/9107\/season\/1/, () => ({ id: 1, season_number: 1, episodes: [{ id: 71, season_number: 1, episode_number: 1, air_date: "2024-01-06" }] })],
    [/\/tv\/9107/, () => ({ id: 9107, seasons: [{ season_number: 1, air_date: "2024-01-06" }] })],
  ]);
  const moved = (id: string) => ({ ...show({ mediaType: "anime", anilistId: 9107, title: "Moved", anilistFormat: "TV", firstAired: "2024-01-06" }), id });
  const first = episode({ id: "jikan-episode:2:1", episodeNumber: 1, airDate: "2024-01-06" });
  assert.equal(await loadEpisodeDetails(moved("a"), first), null);
  answered = 71;
  assert.ok(await loadEpisodeDetails(moved("b"), first));
});
