import assert from "node:assert/strict";
import test from "node:test";
import { libraryAction } from "./library-action";

test("a title never offers to be added while its tracking is still loading", () => {
  assert.equal(libraryAction({ trackingLoaded: false, inLibrary: false, optimisticInLibrary: null }), "loading");
});

test("once loaded it says what the server says", () => {
  assert.equal(libraryAction({ trackingLoaded: true, inLibrary: true, optimisticInLibrary: null }), "tracked");
  assert.equal(libraryAction({ trackingLoaded: true, inLibrary: false, optimisticInLibrary: null }), "add");
});

test("a change made here counts before the server has caught up", () => {
  assert.equal(libraryAction({ trackingLoaded: false, inLibrary: false, optimisticInLibrary: true }), "tracked");
  assert.equal(libraryAction({ trackingLoaded: true, inLibrary: true, optimisticInLibrary: false }), "add");
});
