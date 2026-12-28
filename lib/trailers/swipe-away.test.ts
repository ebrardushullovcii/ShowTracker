import assert from "node:assert/strict";
import test from "node:test";
import { leaveDuration, swipesAway } from "./swipe-away";

const WIDTH = 390;

test("a long pull down closes, a short one springs back", () => {
  assert.equal(swipesAway("down", 111, 0, WIDTH), true);
  assert.equal(swipesAway("down", 109, 0, WIDTH), false);
});

test("a flick closes early, but not out of a mere twitch", () => {
  assert.equal(swipesAway("down", 40, 950, WIDTH), true);
  assert.equal(swipesAway("down", 10, 3000, WIDTH), false);
  assert.equal(swipesAway("back", 40, 550, WIDTH), true);
  assert.equal(swipesAway("down", 40, 550, WIDTH), false);
});

test("a swipe back takes about a third of the width", () => {
  assert.equal(swipesAway("back", 137, 0, WIDTH), true);
  assert.equal(swipesAway("back", 130, 0, WIDTH), false);
});

test("a pull that is taken back never closes", () => {
  assert.equal(swipesAway("down", 300, -400, WIDTH), false);
  assert.equal(swipesAway("back", 300, -400, WIDTH), false);
});

test("the way out follows the finger's speed within bounds", () => {
  assert.equal(leaveDuration(700, 0), 260);
  assert.equal(leaveDuration(700, 7000), 200);
  assert.equal(leaveDuration(700, 50_000), 140);
  assert.equal(leaveDuration(-5, 100), 140);
});
