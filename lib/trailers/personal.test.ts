import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedShow } from "@/lib/api/types";
import type { Bucket, ForYouItem, SourceCandidate } from "@/lib/recommendations/session";
import { pickTrailerArt } from "@/lib/trailers/art";
import type { TrackedTitleState } from "@/lib/trailers/candidates";
import { pace } from "@/lib/trailers/pace";
import { createPersonalTrailerSource, type FreshTitles, type TasteRanker } from "@/lib/trailers/personal";

function fresh(id: number, mediaType: "movie" | "tv" = "movie"): SourceCandidate {
  const show: NormalizedShow = { id: `tmdb:${id}`, mediaType, tmdbId: id, title: `${mediaType} ${id}`, posterUrl: "p" };
  return { show, signals: { genres: [], voteAverage: 0, voteCount: 0, japaneseAnimation: false } };
}

function scored(candidate: SourceCandidate, score: number, bucket: Bucket = candidate.show.mediaType === "tv" ? "tv" : "movie"): ForYouItem {
  return {
    key: `tmdb:${candidate.show.mediaType}:${candidate.show.tmdbId}`,
    show: candidate.show,
    bucket,
    score,
    sources: 1,
    reason: { kind: "seed", title: "Iron Man", relation: "watched" },
  };
}

function rankerOf(scores: Record<number, number>, picks: ForYouItem[][] = [[]], asked: number[] = []): TasteRanker {
  let round = 0;
  return {
    async scoreTitles(candidates) {
      asked.push(candidates.length);
      return {
        items: candidates.map((entry) => scored(entry, scores[entry.show.tmdbId!] ?? 0)).sort((a, b) => b.score - a.score),
        failed: [],
      };
    },
    async nextRound() {
      const items = picks[round] ?? [];
      round += 1;
      return { items, failedSources: 0, animeRateLimited: false, done: round >= picks.length };
    },
  };
}

const onePage = (...lists: SourceCandidate[][]): FreshTitles => async () => ({ lists, hasMore: false });
const none = new Map<string, TrackedTitleState>();

async function drain(source: ReturnType<typeof createPersonalTrailerSource>, limit = 20) {
  const batches: number[][] = [];
  for (let page = 1; page <= limit; page += 1) {
    const { items, hasMore } = await source.loadPage(page);
    batches.push(items.map((item) => item.show.tmdbId!));
    if (!hasMore) return batches;
  }
  throw new Error("The source never finished.");
}

test("fresh titles come in the order they fit, whatever order the lists had", async () => {
  const source = createPersonalTrailerSource({
    fresh: onePage([fresh(1), fresh(2), fresh(3)]),
    ranker: rankerOf({ 1: 0.2, 2: 0.9, 3: 0.5 }),
    tracked: none,
  });
  const { items } = await source.loadPage(1);
  assert.deepEqual(items.map((item) => item.show.tmdbId), [2, 3, 1]);
  assert.deepEqual(items[0].reason, { title: "Iron Man", relation: "watched" });
});

test("the first page asks for none of the engine's picks; later pages mix them in", async () => {
  const titles = Array.from({ length: 12 }, (_, index) => fresh(index + 1));
  const scores = Object.fromEntries(titles.map((entry, index) => [entry.show.tmdbId!, 0.9 - index * 0.03]));
  const ranker = rankerOf(scores, [[scored(fresh(100), 1), scored(fresh(101), 1)]]);
  const round = ranker.nextRound;
  let release = () => {};
  ranker.nextRound = () => new Promise((resolve) => (release = () => resolve(round())));

  const source = createPersonalTrailerSource({ fresh: onePage(titles), ranker, tracked: none });
  const first = await source.loadPage(1);
  assert.deepEqual(first.items.map((item) => item.show.tmdbId), [1, 2, 3, 4, 5, 6]);
  const second = source.loadPage(2);
  await new Promise((resolve) => setTimeout(resolve, 0));
  release();
  assert.deepEqual((await second).items.map((item) => item.show.tmdbId), [7, 8, 100, 9, 10, 101, 11, 12]);
});

test("titles with no tie to the library only come once everything better is used up", async () => {
  const source = createPersonalTrailerSource({
    fresh: onePage([fresh(1), fresh(2), fresh(3)]),
    ranker: rankerOf({ 2: 0.6, 3: 0.02 }, [[scored(fresh(100), 1)]]),
    tracked: none,
  });
  assert.deepEqual(await drain(source), [[2], [100], [3], [1]]);
});

test("nothing already started or dropped is asked about; the watchlist stays and needs no reason", async () => {
  const asked: number[] = [];
  const source = createPersonalTrailerSource({
    fresh: onePage([fresh(1), fresh(2), fresh(3), fresh(4), fresh(5)]),
    ranker: rankerOf({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 }, [[]], asked),
    tracked: new Map([["movie:1", "watched"], ["movie:2", "watching"], ["movie:3", "dropped"], ["movie:4", "watchlist"]]),
  });
  const { items } = await source.loadPage(1);
  assert.deepEqual(items.map((item) => item.show.tmdbId), [4, 5]);
  assert.equal(items[0].reason, undefined);
  assert.deepEqual(asked, [2]);
});

test("one kind of title does not fill the page when others fit nearly as well", async () => {
  const source = createPersonalTrailerSource({
    fresh: onePage([fresh(1), fresh(2), fresh(3), fresh(4)], [fresh(11, "tv"), fresh(12, "tv")]),
    ranker: rankerOf({ 1: 0.9, 2: 0.88, 3: 0.87, 4: 0.86, 11: 0.75, 12: 0.7 }),
    tracked: none,
  });
  const { items } = await source.loadPage(1);
  const kinds = items.map((item) => item.show.mediaType);
  assert.equal(kinds[1], "tv");
  assert.ok(kinds.slice(0, 4).filter((kind) => kind === "tv").length === 2);
});

test("a page asks about a bounded number of titles", async () => {
  const asked: number[] = [];
  const many = Array.from({ length: 100 }, (_, index) => fresh(index + 1));
  const source = createPersonalTrailerSource({ fresh: onePage(many), ranker: rankerOf({}, [[]], asked), tracked: none });
  await source.loadPage(1);
  assert.deepEqual(asked, [36]);
});

test("without a library the fresh titles come as listed, one from each list in turn", async () => {
  const source = createPersonalTrailerSource({
    fresh: onePage([fresh(1), fresh(2)], [fresh(11, "tv"), fresh(1)]),
    tracked: none,
  });
  assert.deepEqual(await drain(source), [[1, 11, 2]]);
});

test("when no title could be asked about, the feed falls back to the lists' order", async () => {
  const ranker = rankerOf({});
  ranker.scoreTitles = async (candidates) => ({ items: [], failed: candidates.map((entry) => entry.show.id) });
  const source = createPersonalTrailerSource({ fresh: onePage([fresh(1), fresh(2)]), ranker, tracked: none });
  assert.deepEqual((await source.loadPage(1)).items.map((item) => item.show.tmdbId), [1, 2]);
});

test("a failed list load is reported and the same page can be asked for again", async () => {
  let fail = true;
  const source = createPersonalTrailerSource({
    fresh: async () => {
      if (fail) throw new Error("offline");
      return { lists: [[fresh(1)]], hasMore: false };
    },
    ranker: rankerOf({ 1: 1 }),
    tracked: none,
  });
  await assert.rejects(source.loadPage(1));
  fail = false;
  assert.deepEqual((await source.loadPage(1)).items.map((item) => item.show.tmdbId), [1]);
});

test("key art without lettering is preferred, and only a logo the app can draw is used", () => {
  const art = pickTrailerArt(
    {
      posters: [
        { file_path: "/titled.jpg", iso_639_1: "en", vote_average: 9 },
        { file_path: "/plain.jpg", iso_639_1: null, vote_average: 5 },
        { file_path: "/better.jpg", iso_639_1: null, vote_average: 6 },
      ],
      logos: [
        { file_path: "/logo.svg", iso_639_1: "en", aspect_ratio: 3, vote_average: 9 },
        { file_path: "/strip.png", iso_639_1: "en", aspect_ratio: 13, vote_average: 8 },
        { file_path: "/logo.png", iso_639_1: "en", aspect_ratio: 3, vote_average: 4 },
      ],
    },
    "/fallback.jpg"
  );
  assert.match(art.poster!, /\/better\.jpg$/);
  assert.match(art.logo!.url, /\/logo\.png$/);
  assert.match(pickTrailerArt({ posters: [] }, "/fallback.jpg").poster!, /\/fallback\.jpg$/);
  assert.deepEqual(pickTrailerArt(null), { poster: undefined, logo: undefined });
});

test("requests go out in one burst, then a few at a time, and a failure frees its lane", async () => {
  let running = 0;
  let peak = 0;
  const ask = pace(
    async (id: number) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      if (id % 3 === 0) throw new Error("refused");
      return id;
    },
    { burst: 3, lanes: 2 }
  );
  const settled = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => ask(index + 1)));
  assert.equal(settled.filter((result) => result.status === "fulfilled").length, 8);
  assert.equal(peak, 5);
});
