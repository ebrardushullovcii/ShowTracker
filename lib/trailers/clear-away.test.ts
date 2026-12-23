import assert from "node:assert/strict";
import test from "node:test";
import { CLEAR_AFTER, clearAwayDelay } from "@/lib/trailers/clear-away";

/** Pages it is done on while someone rests `restMs` on every trailer. */
function clearedOn(restMs: number, pages = 60) {
  let cleared = 0;
  const on: number[] = [];
  for (let index = 1; index <= pages; index += 1) {
    const delay = clearAwayDelay(index, cleared);
    // The timer goes with the page.
    if (delay === null || delay > restMs) continue;
    cleared = index;
    on.push(index);
  }
  return on;
}

test("someone who watches gets it every few trailers, once each has settled", () => {
  assert.deepEqual(clearedOn(5000), [8, 16, 24, 32, 40, 48, 56]);
});

test("someone who only flicks gets it half as often", () => {
  assert.deepEqual(clearedOn(600), [16, 32, 48]);
});

test("nothing is cleared early, and going back counts as well", () => {
  assert.equal(clearAwayDelay(CLEAR_AFTER - 1, 0), null);
  assert.equal(clearAwayDelay(20, 20), null);
  assert.notEqual(clearAwayDelay(20 - CLEAR_AFTER, 20), null);
});
