import test from "node:test";
import assert from "node:assert/strict";
import { changedLoadedSeasons } from "./changed-seasons";

test("another device watches the finale, clears it, or clears a whole loaded season", () => {
  const snapshot = (count: number) => [{ season: 1, watchedEpisodes: 20 }, { season: 24, watchedEpisodes: count }];
  const marks = (n: number) => ({ 24: new Set(Array.from({ length: n }, (_, i) => "24:" + (i + 1))) });
  assert.deepEqual(changedLoadedSeasons(snapshot(14), snapshot(15), marks(14)), [24]);
  assert.deepEqual(changedLoadedSeasons(snapshot(15), snapshot(14), marks(15)), [24]);
  assert.deepEqual(changedLoadedSeasons(snapshot(15), [], marks(15)), [24]);
  assert.deepEqual(changedLoadedSeasons([], snapshot(1), marks(0)), [24]);
});

test("local acknowledgements, unloaded seasons and stable out-of-bounds records do not cause rereads", () => {
  const first = [{ season: 1, watchedEpisodes: 3 }];
  const second = [...first, { season: 2, watchedEpisodes: 1 }];
  const loaded = { 1: new Set(["1:1", "1:3", "1:4", "1:101"]), 2: new Set(["2:3"]) };
  assert.deepEqual(changedLoadedSeasons(first, second, loaded), []);
  assert.deepEqual(changedLoadedSeasons(first, second, {}), []);
  assert.deepEqual(changedLoadedSeasons(first, first, loaded), []);
});
