import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { NormalizedShow } from "./types";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";

type Route = [RegExp, (url: URL, body?: { variables?: { id?: number } }) => unknown];
/** Answers by address and keeps what was asked. */
function providers(t: TestContext, routes: Route[]) {
  const asked: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(url);
    const route = routes.find(([pattern]) => pattern.test(url.href));
    if (!route) throw new Error(`Unexpected URL: ${url.pathname}`);
    return Response.json(route[1](url, init?.body ? JSON.parse(String(init.body)) : undefined));
  });
  return asked;
}
const posters = (...paths: string[]) => paths.map((file_path) => ({ file_path, iso_639_1: null, width: 2000, height: 3000 }));
const show = (extra: Partial<NormalizedShow>): NormalizedShow => ({ id: "x", mediaType: "tv", title: "Title", ...extra });
const node = (id: number, title: string, date: [number, number, number], prequels: unknown[] = [], format = "TV") => ({
  id, type: "ANIME", format, title: { english: title }, startDate: { year: date[0], month: date[1], day: date[2] },
  relations: { edges: prequels.map((entry) => ({ relationType: "PREQUEL", node: entry })) },
});

test("one request, in the title's own language too, and none the second time", async (t) => {
  const { loadMediaGallery } = await import("./media-gallery");
  const asked = providers(t, [[/\/tv\/9001\?/, () => ({
    id: 9001, original_language: "ko", images: { posters: posters("/a.jpg", "/s1.jpg"), backdrops: [], logos: [] },
    videos: { results: [] }, seasons: [{ season_number: 1, poster_path: "/s1.jpg", air_date: "2020-01-01", episode_count: 8 }],
  })]]);
  const gallery = await loadMediaGallery(show({ tmdbId: 9001 }), { originalLanguage: "ko" });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].searchParams.get("append_to_response"), "images,videos");
  assert.equal(asked[0].searchParams.get("include_image_language"), "en,null,ko");
  assert.equal(asked[0].searchParams.get("include_video_language"), "en,null,ko");
  assert.deepEqual(gallery.posters.map((item) => item.id), ["/a.jpg"]);
  assert.deepEqual(gallery.seasons.map((item) => item.id), ["/s1.jpg"]);
  assert.equal(gallery.stills?.sharesProgress, true);
  await loadMediaGallery(show({ tmdbId: 9001 }), { originalLanguage: "ko" });
  assert.equal(asked.length, 1);
});

test("too few posters: every language is asked for once", async (t) => {
  const { loadMediaGallery } = await import("./media-gallery");
  const asked = providers(t, [
    [/\/movie\/9002\/images/, () => ({ posters: posters("/a.jpg", "/b.jpg", "/c.jpg"), backdrops: posters("/d.jpg") })],
    [/\/movie\/9002\?/, () => ({ id: 9002, images: { posters: posters("/a.jpg"), backdrops: [] } })],
  ]);
  const gallery = await loadMediaGallery(show({ mediaType: "movie", tmdbId: 9002 }));
  assert.equal(asked.length, 2);
  assert.equal(asked[1].searchParams.has("include_image_language"), false);
  assert.deepEqual(gallery.posters.map((item) => item.id), ["/a.jpg", "/b.jpg", "/c.jpg"]);
  assert.equal(gallery.backdrops.length, 1);
  assert.equal(gallery.stills, null);
});

test("a later anime season finds its art through the seasons before it, past a film", async (t) => {
  const { loadMediaGallery } = await import("./media-gallery");
  const first = node(1, "Walls", [2013, 4, 7]);
  const film = node(2, "Walls: The Film", [2014, 1, 1], [{ ...node(3, "Walls Season 2", [2015, 4, 1]), relations: undefined }], "MOVIE");
  const asked = providers(t, [
    [/\/search\/tv/, (url) => ({
      page: 1, total_pages: 1, total_results: 1,
      // The same name with another date must never do.
      results: url.searchParams.get("query") === "Walls"
        ? [{ id: 1, name: "Walls", first_air_date: "1999-01-01" }, { id: 9003, name: "Walls", first_air_date: "2013-04-07" }] : [],
    })],
    [/anilist/, (_url, body) => ({ data: { Media: body?.variables?.id === 4
      ? node(4, "Walls Season 3", [2018, 7, 1], [film]) : node(3, "Walls Season 2", [2015, 4, 1], [first]) } })],
    [/\/tv\/9003\?/, () => ({ id: 9003, images: { posters: posters("/a.jpg", "/b.jpg") }, seasons: [{ season_number: 1, air_date: "2013-04-07", episode_count: 25 }] })],
  ]);
  const gallery = await loadMediaGallery(show({
    mediaType: "anime", title: "Walls Season 3", firstAired: "2018-07-01", anilistId: 4, anilistFormat: "TV",
    posterUrl: "https://s4.anilist.co/cover.jpg",
  }));
  assert.deepEqual(gallery.posters.map((item) => item.id), ["https://s4.anilist.co/cover.jpg", "/a.jpg", "/b.jpg"]);
  assert.equal(gallery.stills?.sharesProgress, false);
  assert.match(asked.at(-1)!.searchParams.get("include_image_language")!, /ja$/);
});

test("an anime nobody can match keeps its own cover, and a failed lookup is not remembered", async (t) => {
  const { loadMediaGallery } = await import("./media-gallery");
  let broken = true;
  providers(t, [
    [/\/search\/tv/, () => {
      if (broken) throw new Error("offline");
      return { page: 1, total_pages: 1, total_results: 0, results: [] };
    }],
    [/anilist/, () => ({ data: { Media: node(50, "Alone", [2020, 1, 1]) } })],
  ]);
  const alone = show({ mediaType: "anime", title: "Alone", firstAired: "2020-01-01", anilistId: 50, posterUrl: "https://s4.anilist.co/c.jpg" });
  await assert.rejects(loadMediaGallery(alone));
  broken = false;
  const gallery = await loadMediaGallery(alone);
  assert.deepEqual(gallery.posters.map((item) => item.label), ["Cover"]);
  assert.equal(gallery.stills, null);
});

test("films two and four steps back do not end the search", async (t) => {
  const { loadMediaGallery } = await import("./media-gallery");
  const bare = (id: number, title: string, format = "TV") => ({ ...node(id, title, [2001, 1, id - 60], [], format), relations: undefined });
  const media: Record<number, unknown> = {
    65: node(65, "Far 5", [2005, 1, 1], [node(64, "Far 4", [2001, 1, 4], [bare(63, "Far Film B", "MOVIE")])]),
    63: node(63, "Far Film B", [2001, 1, 3], [node(62, "Far 2", [2001, 1, 2], [bare(66, "Far Film A", "MOVIE")])], "MOVIE"),
    66: node(66, "Far Film A", [2001, 1, 6], [node(61, "Far", [2001, 1, 1])], "MOVIE"),
  };
  const asked: number[] = [];
  providers(t, [
    [/\/search\/tv/, (url) => ({ page: 1, total_pages: 1, total_results: 1,
      results: url.searchParams.get("query") === "Far" ? [{ id: 9061, name: "Far", first_air_date: "2001-01-01" }] : [] })],
    [/anilist/, (_url, body) => {
      asked.push(body!.variables!.id!);
      return { data: { Media: media[body!.variables!.id!] } };
    }],
    [/\/tv\/9061\?/, () => ({ id: 9061, images: { posters: posters("/a.jpg", "/b.jpg") } })],
  ]);
  const gallery = await loadMediaGallery(show({ mediaType: "anime", title: "Far 5", firstAired: "2005-01-01", anilistId: 65, anilistFormat: "TV" }));
  assert.deepEqual(asked, [65, 63, 66]);
  assert.equal(gallery.posters.length, 2);
});

test("an AniList error with status 200 is asked again, not kept as no match", async (t) => {
  const { loadMediaGallery } = await import("./media-gallery");
  let broken = true;
  providers(t, [
    [/\/search\/tv/, (url) => ({ page: 1, total_pages: 1, total_results: 1,
      results: url.searchParams.get("query") === "Shaky" ? [{ id: 9071, name: "Shaky", first_air_date: "2010-01-01" }] : [] })],
    [/anilist/, () => broken ? { data: null, errors: [{ message: "Internal Server Error" }] }
      : { data: { Media: node(71, "Shaky 2", [2012, 1, 1], [node(70, "Shaky", [2010, 1, 1])]) } }],
    [/\/tv\/9071\?/, () => ({ id: 9071, images: { posters: posters("/a.jpg", "/b.jpg") } })],
  ]);
  const second = show({ mediaType: "anime", title: "Shaky 2", firstAired: "2012-01-01", anilistId: 71, anilistFormat: "TV" });
  await assert.rejects(loadMediaGallery(second), /Internal Server Error/);
  broken = false;
  assert.equal((await loadMediaGallery(second)).posters.length, 2);
});

test("scenes go by the page's dates: postponed and unaired episodes stay out", async (t) => {
  const { loadSceneSeasons, releasedSeasons } = await import("./media-gallery");
  const { applySeasonAirtimes } = await import("../tracking/detail-release");
  providers(t, [
    [/\/tv\/9004\/season\/1\?/, () => ({ id: 1, season_number: 1, episodes: [
      { id: 1, season_number: 1, episode_number: 1, name: "First", air_date: "2020-01-01", vote_average: 8.5, vote_count: 12, still_path: "/own.jpg" },
      { id: 2, season_number: 1, episode_number: 2, name: "Moved", air_date: "2020-01-08" },
      { id: 3, season_number: 1, episode_number: 3, air_date: "2999-01-01" },
      { id: 4, season_number: 1, episode_number: 4, air_date: null },
    ] })],
  ]);
  // Season 2 fails, which leaves season 1.
  const seasons = await loadSceneSeasons(9004, [1, 2]);
  const plain = releasedSeasons(seasons, (season) => season.episodes ?? []).get(1)!;
  assert.deepEqual(plain.map((episode) => episode.episodeNumber), [1, 2]);
  assert.deepEqual([plain[0].rating, plain[0].votes, plain[0].stillPath], [8.5, 12, "/own.jpg"]);
  const timing = { tmdbId: 9004, afterAirtime: false, released: 1, slots: [], postponed: [{ season: 1, episode: 2, date: Date.now() + 7 * 86_400_000 }] };
  assert.deepEqual(releasedSeasons(seasons, (season) => applySeasonAirtimes(season.episodes ?? [], timing)).get(1)!.map((episode) => episode.episodeNumber), [1]);
  await assert.rejects(loadSceneSeasons(9005, [1]));
});

test("one request per chosen episode, and a failed one falls back to its own still", async (t) => {
  const { loadScenes } = await import("./media-gallery");
  const asked = providers(t, [
    [/episode\/[1-5]\/images/, (url) => ({ stills: [1, 2, 3, 4, 5].map((n) => ({ file_path: `/${url.pathname.split("/").at(-2)}-${n}.jpg` })) })],
    [/episode\/6\/images/, () => { throw new Error("offline"); }],
  ]);
  const chosen = [1, 2, 3, 4, 5, 6].map((episodeNumber) => ({ seasonNumber: 1, episodeNumber, name: "", rating: 0, votes: 0, stillPath: `/own${episodeNumber}.jpg` }));
  const scenes = await loadScenes(9006, chosen);
  assert.equal(asked.length, 6);
  assert.equal(scenes.length, 21);
  assert.deepEqual(scenes.slice(0, 6).map((item) => item.id), ["/1-1.jpg", "/2-1.jpg", "/3-1.jpg", "/4-1.jpg", "/5-1.jpg", "/own6.jpg"]);
  await loadScenes(9006, chosen.slice(0, 5));
  assert.equal(asked.length, 6);
});
