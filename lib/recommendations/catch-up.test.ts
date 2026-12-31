import assert from "node:assert/strict";
import test from "node:test";
import { catchUp, isNewsSince, knownIn, newsSince } from "./catch-up";
import { buildTasteProfile, type FavoriteRef, type TrackedRow } from "./taste-profile";

const NOW = Date.UTC(2026, 11, 31);
const row = (patch: Partial<TrackedRow> = {}): TrackedRow => ({
  mediaType: "tv", tmdbId: 1, anilistId: null, status: "watching", watchedEpisodesCount: 3, totalEpisodes: 10, title: "Show", lastWatchedAt: NOW - 1000, ...patch,
});
const movie = (patch: Partial<TrackedRow> = {}) => row({ mediaType: "movie", tmdbId: 3, status: "completed", watchedEpisodesCount: 1, totalEpisodes: 1, ...patch });
const planned = { status: "plan_to_watch", watchedEpisodesCount: 0, lastWatchedAt: null } as const;
const favorite: FavoriteRef[] = [{ mediaType: "tv", tmdbId: 1 }];

function news(before: [TrackedRow[], FavoriteRef[]?], after: [TrackedRow[], FavoriteRef[]?]) {
  const known = knownIn(buildTasteProfile(before[0], before[1] ?? [], NOW));
  return [...newsSince(known, buildTasteProfile(after[0], after[1] ?? [], NOW))];
}

test("watching, finishing, adding or favoriting a title is news", () => {
  assert.deepEqual(news([[]], [[movie()]]), ["movie:3"]);
  assert.deepEqual(news([[movie(planned)]], [[movie()]]), ["movie:3"]);
  assert.deepEqual(news([[]], [[row(planned)]]), ["tv:1"]);
  assert.deepEqual(news([[row(planned)]], [[row({ watchedEpisodesCount: 1 })]]), ["tv:1"]);
  assert.deepEqual(news([[row({ watchedEpisodesCount: 9 })]], [[row({ status: "completed", watchedEpisodesCount: 10 })]]), ["tv:1"]);
  assert.deepEqual(news([[row()]], [[row()], favorite]), ["tv:1"]);
  // A favorite stays one, so only how far they are with it tells.
  assert.deepEqual(news([[row(planned)], favorite], [[row({ status: "completed", watchedEpisodesCount: 10 })], favorite]), ["tv:1"]);
});

test("a look, one more episode, a pause, a removal or going back a step is not", () => {
  assert.deepEqual(news([[row(), movie()]], [[row(), movie()]]), []);
  assert.deepEqual(news([[row({ watchedEpisodesCount: 3 })]], [[row({ watchedEpisodesCount: 4, lastWatchedAt: NOW })]]), []);
  assert.deepEqual(news([[row({ watchedEpisodesCount: 9 })]], [[row({ watchedEpisodesCount: 10 })]]), []);
  assert.deepEqual(news([[row()]], [[row({ status: "paused" })]]), []);
  assert.deepEqual(news([[row({ status: "completed", watchedEpisodesCount: 10 })]], [[row({ watchedEpisodesCount: 9 })]]), []);
  assert.deepEqual(news([[row(), movie()]], [[row()]]), []);
});

test("back from Details with news the page catches up: at the top at once, further down only when asked", () => {
  const details = { from: "details", news: true, stale: false, ready: false, atTop: true } as const;
  assert.equal(catchUp(details), "remake");
  assert.equal(catchUp({ ...details, ready: true }), "show");
  assert.equal(catchUp({ ...details, atTop: false }), "prepare");
  assert.equal(catchUp({ ...details, atTop: false, ready: true }), "offer");
});

test("a peek at Details changes nothing, however old the page is", () => {
  for (const atTop of [true, false]) {
    for (const stale of [true, false]) assert.equal(catchUp({ from: "details", news: false, stale, ready: false, atTop }), "nothing");
  }
});

test("news that arrives once they are back never moves the page, and another visit still renews an old one", () => {
  const late = { from: "late", news: true, stale: false, ready: false, atTop: true } as const;
  assert.equal(catchUp(late), "prepare");
  assert.equal(catchUp({ ...late, ready: true }), "offer");
  assert.equal(catchUp({ ...late, news: false, stale: true }), "nothing");
  assert.equal(catchUp({ from: "away", news: false, stale: true, ready: false, atTop: true }), "remake");
  assert.equal(catchUp({ from: "away", news: false, stale: false, ready: false, atTop: true }), "nothing");
});

test("taking something back is no news, whatever is left of it", () => {
  assert.deepEqual(news([[row()], favorite], [[row()]]), []);
  assert.deepEqual(news([[row(planned)], favorite], [[row(planned)]]), []);
  assert.deepEqual(news([[movie()]], [[movie(planned)]]), []);
  const order = ["liked", "planned", "watched", "favorite"] as const;
  order.forEach((before, i) =>
    order.forEach((after, j) => assert.equal(isNewsSince({ relation: before }, { relation: after }), j > i, `${before} to ${after}`))
  );
  // Out of the library, with its liked trailer left.
  assert.equal(isNewsSince({ relation: "watched", stage: "finished" }, { relation: "liked" }), false);
  // No longer a favorite, but finished meanwhile.
  assert.equal(isNewsSince({ relation: "favorite", stage: "started" }, { relation: "watched", stage: "finished" }), true);
});
