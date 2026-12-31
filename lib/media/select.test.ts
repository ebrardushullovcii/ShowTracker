import assert from "node:assert/strict";
import test from "node:test";
import {
  airedSeasons, artCaption, gridUrl, hasMedia, pageArt, selectBackdrops, selectGallery, selectLogos, selectPosters,
  selectSeasonPosters, selectStills, selectVideos, mixStills, tmdbImagePath, viewerUrl, withPageArt, withSeasonArt, EMPTY_GALLERY,
} from "./select";

const image = (file_path: string, iso_639_1: string | null = null, width = 2000, height = 3000) => ({ file_path, iso_639_1, width, height });
const many = (count: number, prefix: string) => Array.from({ length: count }, (_, at) => image(`/${prefix}${at}.jpg`));
const key = (at: number) => `video${String(at).padStart(6, "0")}`;

test("backdrops: other textless ones first, then the hero's, then lettered ones, without repeats", () => {
  const picked = selectBackdrops([image("/en.jpg", "en"), image("/hero.jpg"), image("/a.jpg"), image("/a.jpg"), image("/b.jpg")], "/hero.jpg");
  assert.deepEqual(picked.map((item) => item.id), ["/a.jpg", "/b.jpg", "/hero.jpg", "/en.jpg"]);
  assert.equal(picked[0].label, "Textless Backdrop");
  assert.equal(selectBackdrops(many(80, "b")).length, 24);
});

test("posters keep the original language, put unknown languages last and leave season posters out", () => {
  const picked = selectPosters([image("/fr.jpg", "fr"), image("/ja.jpg", "ja"), image("/s1.jpg"), image("/en.jpg", "en")], new Set(["/s1.jpg"]), "ja");
  assert.deepEqual(picked.map((item) => item.id), ["/ja.jpg", "/en.jpg", "/fr.jpg"]);
  assert.equal(selectPosters(many(80, "p"), new Set()).length, 24);
});

test("season posters are ordered and labelled, without specials", () => {
  const seasons = [
    { season_number: 2, poster_path: "/s2.jpg", name: "The Final Season" },
    { season_number: 0, poster_path: "/s0.jpg" },
    { season_number: 1, poster_path: "/s1.jpg" },
    { season_number: 3, poster_path: null },
  ];
  const picked = selectSeasonPosters({ seasons, images: { posters: [image("/s2.jpg", "en", 1000, 1500)] } });
  assert.deepEqual(picked.map((item) => [item.id, item.tag]), [["/s1.jpg", "Season 1"], ["/s2.jpg", "Season 2"]]);
  assert.equal(artCaption(picked[1]), "Season 2 Poster · 1000 × 1500");
  assert.equal(artCaption(picked[0]), "Season 1 Poster");
});

test("logos leave SVGs out and start with English", () => {
  const picked = selectLogos([image("/a.svg", "en"), image("/ja.png", "ja"), image("/en.PNG", "en"), image("/none.png")], "ja");
  assert.deepEqual(picked.map((item) => [item.id, item.label]), [["/en.PNG", "Logo (EN)"], ["/ja.png", "Logo (JA)"], ["/none.png", "Logo"]]);
  assert.equal(selectLogos(Array.from({ length: 20 }, (_, at) => image(`/${at}.png`))).length, 8);
});

test("videos: YouTube only, once each, official first and then by type", () => {
  const video = (at: number, type: string, official = true, site = "YouTube") => ({ key: key(at), type, official, site, name: `${type} ${at}` });
  const picked = selectVideos([
    video(1, "Bloopers"), video(2, "Trailer", false), video(3, "Clip"), video(4, "Opening Credits"), video(4, "Trailer"),
    video(5, "Trailer"), video(6, "Trailer", true, "Vimeo"), video(7, "Behind the Scenes"), video(8, "Featurette"), video(9, "Teaser"),
    { key: "short", type: "Trailer", official: true, site: "YouTube" },
  ]);
  assert.deepEqual(picked.map((item) => item.key), [5, 4, 9, 8, 7, 3, 1, 2].map(key));
  assert.equal(selectVideos(Array.from({ length: 40 }, (_, at) => video(at, "Clip"))).length, 24);
});

test("stills come from seasons that have begun, and count what is out", () => {
  const details = {
    seasons: [
      { season_number: 2, air_date: "2026-01-01", episode_count: 10 },
      { season_number: 1, air_date: "2024-01-01", episode_count: 8 },
      { season_number: 0, air_date: "2023-01-01", episode_count: 2 },
      { season_number: 3, air_date: "2027-06-01", episode_count: 5 },
      { season_number: 4, air_date: null, episode_count: 0 },
    ],
    last_episode_to_air: { season_number: 2, episode_number: 4 },
  };
  assert.deepEqual(airedSeasons(details, "2026-02-01").map((season) => [season.seasonNumber, season.aired, season.finished]), [[1, 8, true], [2, 4, false]]);
  assert.equal(selectGallery("movie", { id: 1, ...details }, { today: "2026-02-01" }).stills, null);
  assert.equal(selectGallery("tv", { id: 1, seasons: [] }, { today: "2026-02-01" }).stills, null);
});

test("a phone never asks for an original, and a desktop only for the picture being looked at", () => {
  const [poster] = selectPosters([image("/p.jpg")], new Set());
  const [logo] = selectLogos([image("/l.png")]);
  const [backdrop] = selectBackdrops([image("/b.jpg", null, 3840, 2160)]);
  for (const item of [poster, logo, backdrop]) {
    assert.doesNotMatch(viewerUrl(item), /original/);
    assert.doesNotMatch(gridUrl(item, false), /original|w1280/);
  }
  assert.match(viewerUrl(poster), /\/w780\//);
  assert.match(viewerUrl(backdrop), /\/w1280\//);
  assert.match(viewerUrl(logo, true), /\/w500\//);
  assert.match(viewerUrl(poster, true), /\/original\//);
  assert.match(viewerUrl(backdrop, true), /\/original\//);
});

const episode = { seasonNumber: 1, episodeNumber: 4, name: "The You You Are", rating: 9, votes: 40, stillPath: "/own.jpg" };
const still = (file_path: string, vote_average: number, vote_count: number) => ({ file_path, vote_average, vote_count, width: 3840, height: 2160 });

test("stills: the best voted, with the one from the episode list last or as a stand-in", () => {
  const picked = selectStills([still("/own.jpg", 10, 90), still("/one.jpg", 10, 1), still("/top.jpg", 9, 20), still("/c.jpg", 5, 5), still("/d.jpg", 0, 0)], episode);
  assert.deepEqual(picked.map((item) => item.id), ["/top.jpg", "/c.jpg", "/one.jpg", "/d.jpg"]);
  assert.equal(artCaption(picked[0]), "S1E4 · The You You Are · 3840 × 2160");
  assert.deepEqual(selectStills([], episode).map((item) => item.id), ["/own.jpg"]);
  assert.deepEqual(selectStills([], { ...episode, stillPath: undefined }), []);
});

test("stills of all episodes are mixed, once each and 24 at most", () => {
  const of = (...paths: string[]) => selectStills(paths.map((path) => still(path, 0, 0)), episode);
  assert.deepEqual(mixStills([of("/a.jpg", "/b.jpg"), of("/c.jpg", "/a.jpg", "/d.jpg")]).map((item) => item.id), ["/a.jpg", "/c.jpg", "/b.jpg", "/d.jpg"]);
  assert.equal(mixStills(Array.from({ length: 9 }, (_, at) => of(...[1, 2, 3, 4].map((n) => `/${at}-${n}.jpg`)))).length, 24);
  assert.deepEqual(mixStills([]), []);
});

test("a later anime season opens with its own cover and banner, and says what is the series'", () => {
  const own = pageArt({ posterUrl: "https://s4.anilist.co/cover.jpg", backdropUrl: "https://s4.anilist.co/banner.jpg" });
  const gallery = withSeasonArt({ ...EMPTY_GALLERY, posters: selectPosters(many(24, "p"), new Set()), backdrops: selectBackdrops(many(3, "b")) }, own);
  assert.deepEqual([gallery.posters[0].label, gallery.backdrops[0].label], ["Cover", "Banner"]);
  assert.equal(gallery.posters.length, 24);
  assert.equal(gallery.posters[1].label, "Textless Poster · Series artwork");
});

test("the page's own art closes the lists, or stands in for an empty one", () => {
  const anilist = pageArt({ posterUrl: "https://s4.anilist.co/cover.jpg", backdropUrl: "https://s4.anilist.co/banner.jpg" });
  const alone = withPageArt(EMPTY_GALLERY, anilist);
  assert.deepEqual([alone.posters[0].label, alone.backdrops[0].label], ["Cover", "Banner"]);
  const full = withPageArt({ ...EMPTY_GALLERY, posters: selectPosters(many(24, "p"), new Set()) }, anilist);
  assert.equal(full.posters.length, 24);
  assert.equal(full.posters.at(-1)?.label, "Cover");
  const own = pageArt({ posterUrl: "https://image.tmdb.org/t/p/w342/p.jpg" });
  assert.equal(withPageArt(EMPTY_GALLERY, own).posters[0].path, "/p.jpg");
  assert.equal(withPageArt({ ...EMPTY_GALLERY, posters: selectPosters([image("/x.jpg")], new Set()) }, own).posters.length, 1);
  assert.equal(tmdbImagePath("https://image.tmdb.org/t/p/w780/abc.jpg"), "/abc.jpg");
  assert.equal(tmdbImagePath("https://s4.anilist.co/abc.jpg"), null);
});

test("the tab is offered for TMDB and AniList titles, and for both pictures", () => {
  assert.equal(hasMedia({ mediaType: "tv", tmdbId: 1 }), true);
  assert.equal(hasMedia({ mediaType: "anime", anilistId: 1 }), true);
  assert.equal(hasMedia({ mediaType: "tv", posterUrl: "a", backdropUrl: "b" }), true);
  assert.equal(hasMedia({ mediaType: "tv", posterUrl: "a" }), false);
});
