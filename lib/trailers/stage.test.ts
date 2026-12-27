import assert from "node:assert/strict";
import test from "node:test";
import { createTrailerStage, fewerSeats, firstPlayerPage, movePlayer, playerPages, standIn, type PlayerRequest } from "@/lib/trailers/stage";

const request = (videoKey: string): PlayerRequest => ({
  videoKey,
  playing: false,
  rate: 1,
  seek: null,
  startAt: () => 0,
  attempt: 0,
  onMessage: () => {},
});

const pagesWithPlayers = (index: number, from: number) => [...playerPages(firstPlayerPage(index, from))].sort((a, b) => a - b);

test("the page on screen and the two after it have a player, and on the way so does the one they leave", () => {
  assert.deepEqual(pagesWithPlayers(0, 0), [0, 1, 2]);
  assert.deepEqual(pagesWithPlayers(7, 7), [7, 8, 9]);
  // Forwards, further than a page at once, and back.
  assert.deepEqual(pagesWithPlayers(8, 7), [7, 8, 9]);
  assert.deepEqual(pagesWithPlayers(10, 7), [9, 10, 11]);
  assert.deepEqual(pagesWithPlayers(6, 7), [6, 7, 8]);
});

test("two players do when memory is short", () => {
  const pages = (index: number, from: number) => playerPages(firstPlayerPage(index, from), 2);
  assert.deepEqual(pages(4, 4).sort(), [4, 5]);
  assert.deepEqual(pages(5, 4).sort(), [4, 5]);
  assert.deepEqual(pages(5, 5).sort(), [5, 6]);
  // The one that shows page 5 already goes on showing it.
  assert.equal(pages(5, 5).indexOf(5), pages(5, 4).indexOf(5));
});

test("letting a player go leaves the other two on the pages they are on, wherever the feed is", () => {
  const whoIsWhere = (seats: (number | null)[], first: number, players: number) =>
    seats.map((seat) => (seat === null ? null : playerPages(first, players)[seat]));
  for (let first = 0; first < 12; first += 1) {
    // Also when players changed places before, because one had broken.
    for (const seats of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      const before = whoIsWhere(seats, first, 3);
      const after = whoIsWhere(fewerSeats(seats, first, 2), first, 2);
      assert.deepEqual(after, before.map((page) => (page === first + 2 ? null : page)));
    }
  }
  assert.deepEqual(standIn([1, null, 0], 0, ["broken", "proven", "ready"]), [0, null, 1]);
});

test("a swipe moves no player at all, and settling only the one left behind", () => {
  for (let index = 1; index < 30; index += 1) {
    const before = playerPages(firstPlayerPage(index, index));
    const swiping = playerPages(firstPlayerPage(index + 1, index));
    const settled = playerPages(firstPlayerPage(index + 1, index + 1));
    assert.deepEqual(swiping, before);
    assert.deepEqual(before.filter((page, player) => page !== settled[player]), [index]);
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

test("a matching page moved to the front keeps its player even after a swap or memory warning", () => {
  for (const seats of [[1, 0, 2], [1, null, 0]]) {
    const count = seats.filter((seat) => seat !== null).length;
    for (let from = 1; from <= 12; from++) {
      const active = seats.indexOf(from % count);
      const next = movePlayer(seats, from, 0, count);
      assert.equal(next[active], 0);
      assert.deepEqual(new Set(next), new Set(seats));
    }
  }
});
