import assert from "node:assert/strict";
import test from "node:test";
import { createTapReader, skipTo } from "@/lib/trailers/taps";

/** What each tap means, given as [milliseconds, side]. */
const read = (...taps: [number, -1 | 1 | null][]) => {
  const reader = createTapReader();
  return taps.map(([at, side]) => {
    const meaning = reader(at, side);
    return meaning.kind === "skip" ? (meaning.side < 0 ? "back" : "ahead") : meaning.kind;
  });
};

test("a double tap skips on the picture and likes beside it", () => {
  assert.deepEqual(read([0, 1], [200, 1]), ["single", "ahead"]);
  assert.deepEqual(read([0, -1], [200, -1]), ["single", "back"]);
  assert.deepEqual(read([0, null], [200, null]), ["single", "like"]);
  // The very first tap, whatever the clock says.
  assert.deepEqual(read([5, null]), ["single"]);
});

test("slow taps are single ones", () => {
  assert.deepEqual(read([0, 1], [300, 1], [900, 1]), ["single", "single", "single"]);
});

test("after a skip every tap on that side goes on, until there is a pause", () => {
  assert.deepEqual(read([0, 1], [200, 1], [700, 1], [1300, 1]), ["single", "ahead", "ahead", "ahead"]);
  assert.deepEqual(read([0, 1], [200, 1], [1000, 1], [1100, 1]), ["single", "ahead", "single", "ahead"]);
});

test("the other side, or a tap beside the picture, starts over", () => {
  assert.deepEqual(read([0, 1], [200, 1], [400, -1], [600, -1]), ["single", "ahead", "single", "back"]);
  assert.deepEqual(read([0, 1], [200, 1], [400, null], [600, null]), ["single", "ahead", "single", "like"]);
});

test("a skip stays inside the trailer", () => {
  assert.equal(skipTo(30, 120, 1), 40);
  assert.equal(skipTo(30, 120, -1), 20);
  assert.equal(skipTo(4, 120, -1), 0);
  assert.equal(skipTo(115, 120, 1), 119);
  assert.equal(skipTo(0, 0, 1), 0);
});
