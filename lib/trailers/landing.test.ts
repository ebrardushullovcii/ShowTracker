import assert from "node:assert/strict";
import { test } from "node:test";
import { landingPage, type Drag } from "./landing";

const REACH = 0.04;
/** A drag from page 3 at rest, unless it says otherwise. */
const land = (given: Partial<Drag>) => {
  const start = given.start ?? 3;
  const end = given.end ?? start;
  return landingPage({ start, end, low: Math.min(start, end), high: Math.max(start, end), velocity: 0, ...given }, REACH);
};

test("a flick turns one page, however short or hard", () => {
  assert.equal(land({ end: 3.02, velocity: 0.6 }), 4);
  assert.equal(land({ end: 2.98, velocity: -0.6 }), 2);
  assert.equal(land({ end: 3.6, velocity: 9 }), 4);
});

test("a short, slow swipe turns the page and a nudge does not", () => {
  assert.equal(land({ end: 3.06 }), 4);
  assert.equal(land({ end: 2.94 }), 2);
  assert.equal(land({ end: 3.03 }), 3);
  assert.equal(land({ end: 3.03, velocity: 0.15 }), 3);
});

test("the tremble of a finger that stops before it lifts does not take a swipe back", () => {
  assert.equal(land({ end: 3.06, velocity: -0.02 }), 4);
  assert.equal(land({ end: 2.94, velocity: 0.02 }), 2);
});

test("a swipe that turns around as the finger lifts is taken back", () => {
  assert.equal(land({ end: 3.3, high: 3.6, velocity: -1 }), 3);
  assert.equal(land({ end: 3.3, high: 3.6, velocity: -0.15 }), 3);
});

test("bringing the page back past its start does not turn to the other side", () => {
  assert.equal(land({ end: 2.99, high: 3.6, velocity: -1 }), 3);
  assert.equal(land({ end: 3.02, low: 2.5, velocity: 1 }), 3);
});

test("going well past the start is a swipe to the other side", () => {
  assert.equal(land({ end: 2.8, high: 3.6, velocity: -1 }), 2);
});

test("a page caught in mid-flight settles where it is nearest", () => {
  assert.equal(land({ start: 3.6 }), 4);
  assert.equal(land({ start: 3.4 }), 3);
});

test("a page caught in mid-flight and pushed on stops at the next page, not the one after", () => {
  assert.equal(land({ start: 3.6, end: 3.7, velocity: 1 }), 4);
  assert.equal(land({ start: 3.4, end: 3.45, velocity: 1 }), 4);
});

test("a page caught in mid-flight can be pulled back", () => {
  assert.equal(land({ start: 3.6, end: 3.5, velocity: -1 }), 3);
  assert.equal(land({ start: 3.6, end: 3.53 }), 3);
});
