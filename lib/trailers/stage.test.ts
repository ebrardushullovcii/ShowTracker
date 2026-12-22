import assert from "node:assert/strict";
import test from "node:test";
import { createTrailerStage, playerPages, standIn, type PlayerRequest } from "@/lib/trailers/stage";

const request = (videoKey: string): PlayerRequest => ({
  videoKey,
  playing: false,
  rate: 1,
  seek: null,
  startAt: () => 0,
  attempt: 0,
  onMessage: () => {},
});

test("the page on screen and the ones a swipe away have a player", () => {
  assert.deepEqual([...playerPages(0)].sort(), [0, 1, 2]);
  assert.deepEqual([...playerPages(1)].sort(), [0, 1, 2]);
  assert.deepEqual([...playerPages(7)].sort(), [6, 7, 8]);
});

test("a swipe moves one player and never the ones on the pages it goes between", () => {
  for (let index = 0; index < 30; index += 1) {
    const before = playerPages(index);
    const after = playerPages(index + 1);
    const moved = before.filter((page, player) => page !== after[player]);
    assert.ok(moved.length <= 1);
    assert.equal(moved.includes(index) || moved.includes(index + 1), false);
    assert.equal(after.indexOf(index + 1), before.indexOf(index + 1));
  }
});

test("a working player takes over from a broken one, one that has played before one that has not", () => {
  assert.deepEqual(standIn([0, 1, 2], 1, ["ready", "broken", "proven"]), [0, 2, 1]);
  assert.deepEqual(standIn([0, 2, 1], 1, ["ready", "broken", "coming up"]), [2, 0, 1]);
  // Nobody to take over: it stays and is built again where it is.
  assert.deepEqual(standIn([0, 1, 2], 0, ["broken", "coming up", undefined]), [0, 1, 2]);
});

test("players hear about a page's request once, and about its end", () => {
  const stage = createTrailerStage();
  let calls = 0;
  const stop = stage.subscribe(() => (calls += 1));
  const wanted = request("xe_5-NJqp_8");
  stage.set("movie:1", wanted);
  stage.set("movie:1", wanted);
  assert.equal(stage.get("movie:1"), wanted);
  assert.equal(calls, 1);
  stage.set("movie:1", null);
  stage.set("movie:1", null);
  assert.equal(stage.get("movie:1"), null);
  assert.equal(calls, 2);
  stop();
  stage.set("movie:2", wanted);
  assert.equal(calls, 2);
});
