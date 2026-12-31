import assert from "node:assert/strict";
import test from "node:test";
import { artRows, featuredRows, fitInside, gridAspect, justifyRow } from "./layout";
import { eligibleEpisodes, hasUnwatchedAired, keepEpisodes, pickEpisodes, sceneSeasons, type WatchedEpisodes } from "./stills";
import type { ArtImage, ArtKind, SceneEpisode } from "./types";
import { createWheelReader } from "./wheel";
import { DOUBLE_TAP_ZOOM, MAX_ZOOM, clampZoom, pinchZoom, settleZoom, softScale, toggleZoom } from "./zoom";

const art = (count: number, kind: ArtKind): ArtImage[] =>
  Array.from({ length: count }, (_, at) => ({ id: `${kind}${at}`, kind, aspect: 1, label: kind }));
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test("Featured alternates backdrops and posters and loses none", () => {
  const phone = featuredRows(art(4, "backdrop"), art(5, "poster"), false);
  assert.deepEqual(phone.map((row) => row.items.length), [1, 2, 1, 2, 1, 1, 1]);
  assert.equal(phone.slice(0, 4).flatMap((row) => row.items).length, 6);
  assert.equal(new Set(phone.flatMap((row) => row.items.map((item) => item.id))).size, 9);
  assert.deepEqual(featuredRows(art(4, "backdrop"), art(5, "poster"), true).map((row) => row.items.length), [2, 4, 2, 1]);
});

test("a row fills the width at one height without cropping", () => {
  const { height, widths } = justifyRow([2 / 3, 0.7], 2, 358, 8);
  near(widths[0] + widths[1] + 8, 358);
  near(widths[0] / height, 2 / 3);
  near(widths[1] / height, 0.7);
  near(justifyRow([2 / 3], 2, 358, 8).widths[0], 175);
  assert.deepEqual([{ kind: "poster", aspect: 0.7 }, { kind: "season", aspect: 0.66 }, { kind: "backdrop", aspect: 1.9 }]
    .map((item) => gridAspect(item as ArtImage)), [2 / 3, 2 / 3, 1.9]);
  assert.deepEqual(artRows(art(5, "logo"), 2).map((row) => row.items.length), [2, 2, 1]);
  assert.deepEqual(fitInside(2, 100, 100), { width: 100, height: 50 });
  assert.deepEqual(fitInside(0.5, 100, 100), { width: 50, height: 100 });
});

const screen = { width: 400, height: 800 };
const wide = { width: 400, height: 225 };

test("a zoomed picture stops at its edges", () => {
  assert.deepEqual(clampZoom({ scale: 2, x: 999, y: 999 }, wide, screen), { scale: 2, x: 200, y: 0 });
  assert.deepEqual(clampZoom({ scale: 1, x: 30, y: -30 }, wide, screen), { scale: 1, x: 0, y: -0 });
});

test("a pinch keeps what is between the fingers there, gives way past the ends and settles inside them", () => {
  const from = { x: 100, y: 50 };
  const zoom = pinchZoom({ scale: 1, x: 0, y: 0 }, from, from, 2);
  near(from.x, zoom.x + 100 * zoom.scale);
  near(from.y, zoom.y + 50 * zoom.scale);
  assert.ok(softScale(0.5) > 0.5 && softScale(0.5) < 1);
  assert.ok(softScale(6) > MAX_ZOOM && softScale(6) < 6);
  assert.deepEqual(settleZoom({ scale: 0.8, x: 40, y: 40 }, wide, screen), { scale: 1, x: 0, y: 0 });
  assert.equal(settleZoom({ scale: 3.4, x: 0, y: 0 }, wide, screen).scale, MAX_ZOOM);
});

test("a double tap goes in on the spot and back out", () => {
  const zoomed = toggleZoom({ scale: 1, x: 0, y: 0 }, { x: 80, y: 0 }, wide, screen);
  assert.equal(zoomed.scale, DOUBLE_TAP_ZOOM);
  near(zoomed.x, -100);
  assert.equal(toggleZoom({ scale: 1, x: 0, y: 0 }, { x: 200, y: 0 }, wide, screen).x, -250);
  assert.deepEqual(toggleZoom(zoomed, { x: 0, y: 0 }, wide, screen), { scale: 1, x: 0, y: 0 });
});

test("one push on a trackpad is one step, whatever its tail", () => {
  const read = createWheelReader();
  assert.equal(read(60, 5, 1000), 1);
  for (let at = 1; at < 40; at += 1) assert.equal(read(60 - at, 0, 1000 + at * 16), 0);
  assert.equal(read(-50, 0, 2200), -1);
  assert.equal(read(2, 90, 2900), 1);
  assert.equal(read(1, 1, 4000), 0);
});

test("a gentle push that only grows is one step too", () => {
  const read = createWheelReader();
  const steps = [1, 2, 4, 8, 12, 16, 21, 26, 24, 20, 15, 9, 4, 2, 1].map((delta, at) => read(delta, 0, 1000 + at * 16));
  assert.equal(steps.filter(Boolean).length, 1);
  assert.equal(steps.indexOf(1), 5);
  // Too little to mean anything, and forgotten by the next push.
  assert.equal(read(12, 0, 3000), 0);
  assert.equal(read(12, 0, 3016), 0);
  assert.equal(read(12, 0, 4000), 0);
});

const ep = (seasonNumber: number, episodeNumber: number, rating = 0, votes = 0): SceneEpisode => ({ seasonNumber, episodeNumber, name: "", rating, votes });
const watched = (seen: string[], extra: Partial<WatchedEpisodes> = {}): WatchedEpisodes => ({ seen: new Set(seen), marked: new Set(seen), oneSeason: false, ...extra });
const season = (seasonNumber: number, aired: number, finished = false) => ({ seasonNumber, name: "", aired, finished });
const names = (episodes: readonly SceneEpisode[]) => episodes.map((episode) => `${episode.seasonNumber}:${episode.episodeNumber}`);

test("only episodes that are out and watched, by their exact number", () => {
  // Episode 4 was watched early and is not out; 2 is a gap. As many are watched as are out, which proves nothing.
  const released = new Map([[1, [ep(1, 1), ep(1, 2), ep(1, 3)]]]);
  const early = watched(["1:1", "1:3", "1:4"]);
  assert.deepEqual(names(eligibleEpisodes(released, early, false)), ["1:1", "1:3"]);
  assert.equal(hasUnwatchedAired([season(1, 3)], released, early), true);
  assert.equal(hasUnwatchedAired([season(1, 3)], released, watched(["1:1", "1:2", "1:3"])), false);
  // A mark that stands in for another number is on the page, but shows nothing here.
  const alias = watched(["1:1"], { marked: new Set(["1:1", "1:2", "1:3"]) });
  assert.deepEqual(names(eligibleEpisodes(released, alias, false)), ["1:1"]);
  assert.equal(hasUnwatchedAired([season(1, 3)], released, alias), false);
});

test("with nothing watched only the real first episode is open", () => {
  assert.deepEqual(names(eligibleEpisodes(new Map([[1, [ep(1, 1), ep(1, 2)]]]), watched([]), false)), ["1:1"]);
  assert.deepEqual(eligibleEpisodes(new Map([[1, [ep(1, 2)]]]), watched([]), false), []);
  assert.deepEqual(eligibleEpisodes(new Map([[2, [ep(2, 1)]]]), watched([]), false), []);
  assert.deepEqual(sceneSeasons([season(1, 3), season(2, 3)], watched([]), false), [1]);
  assert.equal(eligibleEpisodes(new Map([[1, [ep(1, 1), ep(1, 2)]]]), watched([]), true).length, 2);
});

test("One Piece: high numbers match exactly, under a season of their own or as one long season", () => {
  const released = new Map([[1, [ep(1, 1), ep(1, 2)]], [23, [ep(23, 1156), ep(23, 1180)]]]);
  assert.deepEqual(names(eligibleEpisodes(released, watched(["23:1180"]), false)), ["23:1180"]);
  assert.deepEqual(names(eligibleEpisodes(released, watched(["1:1180"]), false)), ["1:1"]);
  assert.deepEqual(names(eligibleEpisodes(released, watched(["1:1", "1:1180"], { oneSeason: true }), false)), ["1:1", "23:1180"]);
  // A season that starts over at 1 could be any part of the anime.
  const restarts = new Map([[1, [ep(1, 1)]], [2, [ep(2, 1), ep(2, 2)]]]);
  assert.deepEqual(names(eligibleEpisodes(restarts, watched(["1:1", "1:2"], { oneSeason: true }), false)), ["1:1"]);
});

test("a season that was not looked at is only done when every episode has its mark", () => {
  const all = [season(1, 2, true), season(2, 1)];
  const released = new Map([[2, [ep(2, 1)]]]);
  assert.equal(hasUnwatchedAired(all, released, watched(["1:1", "1:2", "2:1"])), false);
  assert.equal(hasUnwatchedAired(all, released, watched(["1:1", "1:9", "2:1"])), true);
});

test("best scenes: six at most, by rating and how many gave it", () => {
  const long = Array.from({ length: 1226 }, (_, at) => ep(1, at + 1, 7 + (at % 10) / 10, 20));
  long[99] = ep(1, 100, 9.8, 300);
  long[499] = ep(1, 500, 10, 2);
  const picked = names(pickEpisodes(long));
  assert.equal(picked.length, 6);
  assert.equal(picked[0], "1:100");
  assert.ok(!picked.includes("1:500"));
  const many = Array.from({ length: 30 }, (_, at) => season(at + 1, 20));
  const asked = sceneSeasons(many, watched(many.map((entry) => `${entry.seasonNumber}:1`)), false);
  assert.equal(asked.length, 8);
  assert.deepEqual([asked[0], asked[7]], [1, 30]);
});

test("without ratings: the premiere, the latest and some between", () => {
  const picked = names(pickEpisodes(Array.from({ length: 51 }, (_, at) => ep(1, at + 1))));
  assert.deepEqual(picked, ["1:1", "1:11", "1:21", "1:31", "1:41", "1:51"]);
  assert.deepEqual(names(pickEpisodes([ep(1, 1), ep(1, 2, 9, 50), ep(1, 3)])), ["1:2", "1:1", "1:3"]);
  assert.deepEqual(pickEpisodes([]), []);
});

test("another episode watched swaps nothing, but one taken back does", () => {
  const before = [ep(1, 1)];
  assert.deepEqual(names(keepEpisodes(before, [ep(1, 1), ep(1, 2, 9, 99)])), ["1:1"]);
  assert.deepEqual(names(keepEpisodes(before, [ep(1, 2)])), ["1:2"]);
});
