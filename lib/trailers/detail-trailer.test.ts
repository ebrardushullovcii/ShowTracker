import assert from "node:assert/strict";
import test from "node:test";
import { acquireScreenFilled, acquireScreenTurning, getScreenFilled, getScreenTurning } from "@/lib/navigation/screen-fill";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";

test("extractAniListYoutubeKey trims whitespace and accepts lowercase youtube", async () => {
  const { extractAniListYoutubeKey } = await import("../api/trailers");
  assert.equal(extractAniListYoutubeKey({ id: "MGRm4IzK1SQ\t", site: "youtube" }), "MGRm4IzK1SQ");
  assert.equal(extractAniListYoutubeKey({ id: " 4MYo8FfiXMA ", site: "YouTube" }), "4MYo8FfiXMA");
  assert.equal(extractAniListYoutubeKey({ id: "12345", site: "youtube" }), null);
  assert.equal(extractAniListYoutubeKey({ id: "4MYo8FfiXMA", site: "dailymotion" }), null);
  assert.equal(extractAniListYoutubeKey(null), null);
});

test("matchTmdbAnimeCandidate requires matching title and date within 3 days", async () => {
  const { matchTmdbAnimeCandidate } = await import("../api/trailers");
  const onePiece = {
    title: "ONE PIECE",
    originalTitle: "ONE PIECE",
    firstAired: "1999-10-20",
    anilistFormat: "TV",
  };
  const wrongYear = { id: "tmdb:1", mediaType: "tv" as const, tmdbId: 1, title: "One Piece", firstAired: "2023-08-31" };
  const rightShow = { id: "tmdb:37854", mediaType: "tv" as const, tmdbId: 37854, title: "One Piece", firstAired: "1999-10-20" };
  const wrongType = { id: "tmdb:99", mediaType: "movie" as const, tmdbId: 99, title: "One Piece", firstAired: "1999-10-20" };
  assert.equal(matchTmdbAnimeCandidate(onePiece, [wrongYear, wrongType, rightShow]), rightShow);
  assert.equal(matchTmdbAnimeCandidate(onePiece, [wrongYear, wrongType]), null);

  // Within 3 days passes; 5 days fails.
  const closeDate = { ...rightShow, firstAired: "1999-10-22" };
  const farDate = { ...rightShow, firstAired: "1999-10-26" };
  assert.equal(matchTmdbAnimeCandidate(onePiece, [closeDate]), closeDate);
  assert.equal(matchTmdbAnimeCandidate(onePiece, [farDate]), null);
});

test("resolveTitleTrailer resolves TMDB movies and TV shows directly", async (t) => {
  const { resolveTitleTrailer } = await import("../api/trailers");
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const href = String(url);
    if (href.includes("/movie/991001")) {
      return Response.json({
        id: 991001,
        original_language: "en",
        runtime: 142,
        tagline: "Test movie tagline",
        videos: {
          results: [{ key: "dQw4w9WgXcQ", site: "YouTube", type: "Trailer", name: "Official Trailer", official: true, iso_639_1: "en" }],
        },
        images: { posters: [], backdrops: [{ file_path: "/back.jpg", iso_639_1: null }], logos: [] },
      });
    }
    if (href.includes("youtube.com/oembed")) {
      return Response.json({ title: "Official Trailer" });
    }
    throw new Error(`Unexpected URL: ${href}`);
  });

  const resolved = await resolveTitleTrailer({
    id: "tmdb:movie:991001",
    mediaType: "movie",
    tmdbId: 991001,
    title: "Test Movie",
    posterUrl: "https://example.com/movie.jpg",
    firstAired: "2025-05-01",
  });
  assert.ok(resolved);
  assert.equal(resolved.videos[0].key, "dQw4w9WgXcQ");
  assert.equal(resolved.mediaBucket, "movie");
  assert.equal(resolved.runtimeMinutes, 142);
});

test("resolveTitleTrailer resolves AniList trailer, populates art, and retries transient failures", async (t) => {
  const { resolveTitleTrailer } = await import("../api/trailers");
  let anilistAttempts = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const href = String(url);
    if (href.includes("anilist")) {
      anilistAttempts += 1;
      if (anilistAttempts === 1) return Response.json({}, { status: 500 });
      return Response.json({
        data: { Media: { trailer: { id: "4MYo8FfiXMA\t", site: "youtube" } } },
      });
    }
    if (href.includes("youtube.com/oembed")) {
      return Response.json({ title: "Black Clover Trailer" });
    }
    // Fail TMDB search on first attempt too so transient error isn't cached as "none".
    return Response.json({}, { status: 500 });
  });

  const animeShow = {
    id: "anilist:999001",
    mediaType: "anime" as const,
    anilistId: 999001,
    title: "Black Clover",
    posterUrl: "https://example.com/poster.jpg",
    firstAired: "2017-10-03",
  };

  // First call hits 500 -> returns null without caching "none".
  assert.equal(await resolveTitleTrailer(animeShow), null);
  // Second call succeeds -> trims tab, populates art, returns anime bucket.
  const resolved = await resolveTitleTrailer(animeShow);
  assert.ok(resolved);
  assert.equal(resolved.videos[0].key, "4MYo8FfiXMA");
  assert.equal(resolved.mediaBucket, "anime");
  assert.equal(resolved.art?.poster, "https://example.com/poster.jpg");
});

test("resolveTitleTrailer falls back to strict TMDB match when AniList has no trailer", async (t) => {
  const { resolveTitleTrailer } = await import("../api/trailers");
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const href = String(url);
    if (href.includes("anilist")) {
      return Response.json({ data: { Media: { trailer: null } } });
    }
    if (href.includes("/search/tv")) {
      return Response.json({
        page: 1,
        total_pages: 1,
        total_results: 2,
        results: [
          { id: 11111, name: "One Piece", first_air_date: "2023-08-31" },
          { id: 37854, name: "One Piece", first_air_date: "1999-10-20" },
        ],
      });
    }
    if (href.includes("/tv/37854")) {
      return Response.json({
        id: 37854,
        original_language: "ja",
        videos: {
          results: [{ key: "S8_YwFLCh4U", site: "YouTube", type: "Trailer", name: "Official Trailer", official: true, iso_639_1: "en" }],
        },
        images: { posters: [], backdrops: [], logos: [] },
      });
    }
    if (href.includes("youtube.com/oembed")) {
      return Response.json({ title: "One Piece Trailer" });
    }
    throw new Error(`Unexpected URL: ${href}`);
  });

  const resolved = await resolveTitleTrailer({
    id: "anilist:999002",
    mediaType: "anime",
    anilistId: 999002,
    title: "ONE PIECE",
    firstAired: "1999-10-20",
    anilistFormat: "TV",
    posterUrl: "https://example.com/op.jpg",
  });
  assert.ok(resolved);
  assert.equal(resolved.videos[0].key, "S8_YwFLCh4U");
  assert.equal(resolved.mediaBucket, "anime");
  assert.equal(resolved.routeId, "anilist:999002");
});

test("resolveTitleTrailerAlternates falls through to strict TMDB match when cached AniList key fails playback", async (t) => {
  const { resolveTitleTrailer, resolveTitleTrailerAlternates } = await import("../api/trailers");
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const href = String(url);
    if (href.includes("anilist")) {
      return Response.json({
        data: { Media: { trailer: { id: "aaaaaaaaaaa", site: "youtube" } } },
      });
    }
    if (href.includes("/search/tv")) {
      return Response.json({
        page: 1,
        total_pages: 1,
        total_results: 1,
        results: [{ id: 888555, name: "Fallback Anime", first_air_date: "2024-04-06" }],
      });
    }
    if (href.includes("/tv/888555")) {
      return Response.json({
        id: 888555,
        original_language: "ja",
        videos: {
          results: [
            { key: "aaaaaaaaaaa", site: "YouTube", type: "Trailer", name: "Same Blocked Key", official: true, iso_639_1: "ja" },
            { key: "bbbbbbbbbbb", site: "YouTube", type: "Trailer", name: "Playable TMDB Trailer", official: true, iso_639_1: "en" },
          ],
        },
        images: { posters: [], backdrops: [], logos: [] },
      });
    }
    if (href.includes("youtube.com/oembed")) {
      return Response.json({ title: "Trailer" });
    }
    throw new Error(`Unexpected URL: ${href}`);
  });

  const anime = {
    id: "anilist:999003",
    mediaType: "anime" as const,
    anilistId: 999003,
    title: "Fallback Anime",
    firstAired: "2024-04-06",
    anilistFormat: "TV",
    posterUrl: "https://example.com/fa.jpg",
  };
  const initial = await resolveTitleTrailer(anime);
  assert.ok(initial);
  assert.equal(initial.videos[0].key, "aaaaaaaaaaa");

  const alternates = await resolveTitleTrailerAlternates(anime, ["aaaaaaaaaaa"]);
  assert.deepEqual(alternates.map((v) => v.key), ["bbbbbbbbbbb"]);
});

test("acquireScreenTurning and acquireScreenFilled reference-count overlapping holders", () => {
  const turningEvents: boolean[] = [];
  assert.equal(getScreenTurning(), false);
  const releaseA = acquireScreenTurning((v) => turningEvents.push(v));
  assert.equal(getScreenTurning(), true);
  const releaseB = acquireScreenTurning((v) => turningEvents.push(v));
  assert.deepEqual(turningEvents, [true]);
  releaseA();
  assert.equal(getScreenTurning(), true);
  assert.deepEqual(turningEvents, [true]);
  // Double-release is idempotent.
  releaseA();
  assert.equal(getScreenTurning(), true);
  releaseB();
  assert.equal(getScreenTurning(), false);
  assert.deepEqual(turningEvents, [true, false]);

  const fillEvents: boolean[] = [];
  assert.equal(getScreenFilled(), false);
  const f1 = acquireScreenFilled((v) => fillEvents.push(v));
  assert.equal(getScreenFilled(), true);
  const f2 = acquireScreenFilled((v) => fillEvents.push(v));
  assert.deepEqual(fillEvents, [true]);
  f1();
  assert.equal(getScreenFilled(), true);
  f2();
  assert.equal(getScreenFilled(), false);
  assert.deepEqual(fillEvents, [true, false]);
});

test("trailerSeed starts from the link where it names the title at a provider with trailers", async () => {
  const { trailerSeed } = await import("../api/trailers");
  const { parseShowRouteId } = await import("../show-route");
  assert.deepEqual(trailerSeed(parseShowRouteId("tmdb:movie:5")), { id: "tmdb:5", mediaType: "movie", tmdbId: 5, title: "" });
  assert.equal(trailerSeed(parseShowRouteId("tmdb:tv:5"))?.mediaType, "tv");
  assert.equal(trailerSeed(parseShowRouteId("anilist:anime:7"))?.anilistId, 7);
  assert.equal(trailerSeed(parseShowRouteId("jikan:anime:9"))?.malId, 9);
  assert.equal(trailerSeed(parseShowRouteId("tvmaze:tv:9")), null);
  assert.equal(trailerSeed(parseShowRouteId("imdb:tv:tt123")), null);
  assert.equal(trailerSeed(null), null);
});

test("an early TMDB lookup by id alone caches a fully named title", async (t) => {
  const { resolveTitleTrailerEarly, resolveTrailer, trailerSeed } = await import("../api/trailers");
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const href = String(url);
    if (href.includes("youtube.com/oembed")) return Response.json({ title: "Trailer" });
    requests += 1;
    return Response.json({
      id: 991010,
      title: "Early Movie",
      release_date: "2025-05-01",
      poster_path: "/p.jpg",
      original_language: "en",
      videos: { results: [{ key: "ccccccccccc", site: "YouTube", type: "Trailer", name: "Official Trailer", official: true, iso_639_1: "en" }] },
      images: { posters: [], backdrops: [], logos: [] },
    });
  });
  const seed = trailerSeed({ source: "tmdb", mediaType: "movie", externalId: 991010 });
  assert.ok(seed);
  const early = await resolveTitleTrailerEarly(seed);
  assert.equal(early?.show.title, "Early Movie");
  assert.equal(early?.show.firstAired, "2025-05-01");
  assert.match(early?.show.posterUrl ?? "", /\/p\.jpg$/);
  // The Trailers feed reads the same cache.
  assert.equal((await resolveTrailer(seed))?.show.title, "Early Movie");
  assert.equal(requests, 1);
});

test("an early lookup that fails leaves the question open", async (t) => {
  const { resolveTitleTrailerEarly, trailerSeed } = await import("../api/trailers");
  t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 500 }));
  const seed = trailerSeed({ source: "tmdb", mediaType: "tv", externalId: 991011 });
  assert.ok(seed);
  assert.equal(await resolveTitleTrailerEarly(seed), undefined);
});

test("an early anime lookup is named by the page, and asks AniList once", async (t) => {
  const { resolveTitleTrailer, resolveTitleTrailerEarly, trailerSeed, withTitleDetails } = await import("../api/trailers");
  let asked = 0;
  let trailer: { id: string; site: string } | null = { id: "ddddddddddd", site: "youtube" };
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const href = String(url);
    if (href.includes("anilist")) {
      asked += 1;
      return Response.json({ data: { Media: { trailer } } });
    }
    if (href.includes("youtube.com/oembed")) return Response.json({ title: "Trailer" });
    if (href.includes("/search/")) return Response.json({ page: 1, total_pages: 1, total_results: 0, results: [] });
    throw new Error(`Unexpected URL: ${href}`);
  });
  const page = (anilistId: number) => ({
    id: `anilist:${anilistId}`, mediaType: "anime" as const, anilistId, title: "Early Anime", posterUrl: "https://example.com/a.jpg", episodeRuntime: 24,
  });

  const seed = trailerSeed({ source: "anilist", mediaType: "anime", externalId: 999010 });
  assert.ok(seed);
  const early = await resolveTitleTrailerEarly(seed);
  assert.ok(early);
  const named = withTitleDetails(early, page(999010));
  assert.equal(named.show.title, "Early Anime");
  assert.equal(named.art?.poster, "https://example.com/a.jpg");
  assert.equal(named.runtimeMinutes, 24);
  assert.equal(withTitleDetails(named, null), named);
  // A later visit reads the nameless cached entry with its details filled in.
  assert.equal((await resolveTitleTrailer(page(999010)))?.show.title, "Early Anime");
  assert.equal(asked, 1);

  // Nothing at AniList: the TMDB match needs the title, so it stays open until the page has it.
  trailer = null;
  const other = trailerSeed({ source: "anilist", mediaType: "anime", externalId: 999011 });
  assert.ok(other);
  assert.equal(await resolveTitleTrailerEarly(other), undefined);
  assert.equal(await resolveTitleTrailer(page(999011)), null);
  assert.equal(asked, 2);
});
