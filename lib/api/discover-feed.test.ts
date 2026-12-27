import test from "node:test";
import assert from "node:assert/strict";
import { appendUnique, CATEGORIES_GRACE_MS, interleave, selectDiscover } from "./discover-feed";
import type { NormalizedShow } from "./types";
import { collectAnswers } from "../search/collect";

const movie: NormalizedShow = { id: "m", title: "Film", mediaType: "movie", tmdbId: 1 };
const tv: NormalizedShow = { id: "t", title: "Series", mediaType: "tv", tmdbId: 1 };
const anime: NormalizedShow = { id: "a", title: "Anime", mediaType: "anime", anilistId: 1 };

test("provider results wait for the library and skip tracked arrivals", () => {
  assert.deepEqual(selectDiscover([movie], [movie], undefined), { items: [], hero: undefined });
  const tracked = new Map([["movie:1", true]]);
  assert.equal(selectDiscover([], [movie], tracked).hero, undefined);
  assert.equal(selectDiscover([], [movie, tv], tracked).hero, tv);
  assert.deepEqual(selectDiscover([movie, tv], [movie], tracked, movie), { items: [tv], hero: tv });
});

test("first eligible hero precedes grid grace and late anime cannot move it or the top three", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tracked = new Map();
  const arrivals: NormalizedShow[] = [];
  let ranked: NormalizedShow[] = [];
  const source = async (ms: number, ...items: NormalizedShow[]) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    arrivals.push(...items);
    return items;
  };
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const second = { ...tv, tmdbId: 2 };
  collectAnswers([source(50, tv, second), source(1000, anime), source(10, movie)], {
    graceMs: CATEGORIES_GRACE_MS, signal: new AbortController().signal,
    onAnswers: (batch) => { ranked = appendUnique(ranked, interleave(...batch)); },
  });
  await tick(10);
  const first = selectDiscover(ranked, arrivals, tracked);
  assert.equal(first.hero, movie);
  assert.deepEqual(first.items, []);
  await tick(40);
  await tick(260);
  assert.deepEqual(ranked, [tv, movie, second]);
  await tick(690);
  assert.deepEqual(ranked, [tv, movie, second, anime]);
  assert.equal(selectDiscover(ranked, arrivals, tracked).hero, movie);
  assert.equal(selectDiscover(ranked, [tv, movie], tracked, first.hero).hero, movie);
});
