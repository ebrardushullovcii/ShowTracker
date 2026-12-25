import assert from "node:assert/strict";
import test from "node:test";
import { isYoutubeKey, rankTrailerVideos, youtubeSearchUrl, youtubeWatchUrl, type TrailerVideoSource } from "@/lib/trailers/pick";

let serial = 0;
function video(overrides: Partial<TrailerVideoSource> & { name: string }): TrailerVideoSource {
  serial += 1;
  return {
    key: `vid${String(serial).padStart(8, "0")}`,
    site: "YouTube",
    type: "Trailer",
    official: true,
    iso_639_1: "en",
    published_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

const names = (videos: TrailerVideoSource[], languages?: string[]) =>
  rankTrailerVideos(videos, languages).map((entry) => entry.name);

test("an official trailer beats teasers, however new the teasers are", () => {
  assert.deepEqual(
    names([
      video({ name: "Stronger together.", type: "Teaser", published_at: "2026-12-20T00:00:00.000Z" }),
      video({ name: "Official Trailer", published_at: "2026-07-20T00:00:00.000Z" }),
      video({ name: "ONE WEEK.", type: "Teaser", published_at: "2026-12-11T00:00:00.000Z" }),
    ]),
    ["Official Trailer", "Stronger together.", "ONE WEEK."]
  );
});

test("clips, featurettes and behind-the-scenes videos are never picked", () => {
  assert.deepEqual(
    names([
      video({ name: "Red Carpet", type: "Featurette" }),
      video({ name: "Official Clip", type: "Clip" }),
      video({ name: "On set", type: "Behind the Scenes" }),
    ]),
    []
  );
});

test("only YouTube videos with a well-formed id can play", () => {
  assert.deepEqual(
    names([
      video({ name: "Vimeo cut", site: "Vimeo" }),
      video({ name: "Bad key", key: "short" }),
      video({ name: "No key", key: null }),
      video({ name: "Playable" }),
    ]),
    ["Playable"]
  );
  assert.equal(isYoutubeKey("xe_5-NJqp_8"), true);
  assert.equal(isYoutubeKey("xe_5-NJqp_8&autoplay=1"), false);
});

test("a studio upload beats a fan upload of the same kind", () => {
  assert.deepEqual(
    names([
      video({ name: "Season 22 Trailer (HD)", official: false, published_at: "2026-09-01T00:00:00.000Z" }),
      video({ name: "Season 22 Trailer", published_at: "2026-08-01T00:00:00.000Z" }),
    ]),
    ["Season 22 Trailer", "Season 22 Trailer (HD)"]
  );
});

test("the headline cut leads, then the newest of the rest", () => {
  assert.deepEqual(
    names([
      video({ name: "Special Look", published_at: "2026-08-15T00:00:00.000Z" }),
      video({ name: "Official Trailer", published_at: "2026-07-20T00:00:00.000Z" }),
      video({ name: "Final Trailer", published_at: "2026-11-23T00:00:00.000Z" }),
      video({ name: "Sneak Peek", published_at: "2026-10-01T00:00:00.000Z" }),
    ]),
    ["Final Trailer", "Official Trailer", "Sneak Peek", "Special Look"]
  );
});

test("reaction videos, dubs and ticket spots only play when nothing else exists", () => {
  assert.deepEqual(
    names([
      video({ name: "Trailer Reaction! FIRST TIME WATCHING!", published_at: "2026-12-01T00:00:00.000Z" }),
      video({ name: "Official Trailer (Hindi Dubbed)", published_at: "2026-12-02T00:00:00.000Z" }),
      video({ name: "Tickets on sale now", published_at: "2026-12-03T00:00:00.000Z" }),
      video({ name: "The Return", type: "Teaser", published_at: "2026-01-01T00:00:00.000Z" }),
    ]),
    [
      "The Return",
      "Official Trailer (Hindi Dubbed)",
      "Tickets on sale now",
      "Trailer Reaction! FIRST TIME WATCHING!",
    ]
  );
});

test("the preferred language comes first, and others still play", () => {
  const videos = [
    video({ name: "Bande-annonce", iso_639_1: "fr", published_at: "2026-12-01T00:00:00.000Z" }),
    video({ name: "Trailer", iso_639_1: "en", published_at: "2026-01-01T00:00:00.000Z" }),
  ];
  assert.deepEqual(names(videos), ["Trailer", "Bande-annonce"]);
  assert.deepEqual(names(videos, ["fr", "en"]), ["Bande-annonce", "Trailer"]);
});

test("a video listed twice appears once, and a missing name gets a plain label", () => {
  const ranked = rankTrailerVideos([
    { key: "aaaaaaaaaaa", site: "YouTube", type: "Teaser", name: "  " },
    { key: "aaaaaaaaaaa", site: "YouTube", type: "Teaser", name: "Copy" },
  ]);
  assert.deepEqual(ranked, [
    { key: "aaaaaaaaaaa", name: "Teaser", kind: "teaser", official: false, language: undefined, publishedAt: undefined },
  ]);
  assert.deepEqual(rankTrailerVideos(undefined), []);
});

test("the YouTube link opens the same video", () => {
  assert.equal(youtubeWatchUrl("xe_5-NJqp_8"), "https://www.youtube.com/watch?v=xe_5-NJqp_8");
});

test("a trailer that is gone from YouTube is looked up by title instead", () => {
  assert.equal(
    youtubeSearchUrl("Dune: Part Two"),
    "https://www.youtube.com/results?search_query=Dune%3A%20Part%20Two%20trailer"
  );
});

test("fan-made videos are never a title's trailer, even when nothing else is there", () => {
  const named = (key: string, name: string, official = true) => ({ key, site: "YouTube", type: "Trailer", name, official, iso_639_1: "en" });
  assert.deepEqual(
    rankTrailerVideos([
      named("aaaaaaaaaaa", "Official Fan Edit Trailer"),
      named("bbbbbbbbbbb", "Concept Trailer", false),
      named("ccccccccccc", "Teaser Trailer"),
      named("ddddddddddd", "The Fan | Trailer"),
    ]).map((video) => video.key),
    ["ccccccccccc", "ddddddddddd"]
  );
  assert.deepEqual(rankTrailerVideos([named("aaaaaaaaaaa", "Fan-Made Trailer")]), []);
});

test("someone new to a series gets the trailer that does not start in a later season", () => {
  const videos = [
    { key: "aaaaaaaaaaa", site: "YouTube", type: "Trailer", name: "Season 4 Official Trailer", official: true, iso_639_1: "en", published_at: "2026-01-01" },
    { key: "bbbbbbbbbbb", site: "YouTube", type: "Trailer", name: "Final Season Trailer", official: true, iso_639_1: "en", published_at: "2026-06-01" },
    { key: "ccccccccccc", site: "YouTube", type: "Teaser", name: "Season 1 Teaser", official: true, iso_639_1: "en", published_at: "2019-01-01" },
  ];
  assert.equal(rankTrailerVideos(videos, ["en"], { newcomer: true })[0].key, "ccccccccccc");
  assert.equal(rankTrailerVideos(videos)[0].key, "bbbbbbbbbbb");
});
