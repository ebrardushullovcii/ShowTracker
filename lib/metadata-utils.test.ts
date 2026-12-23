import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTmdbShowDetails } from "./api/normalize";
import { averageEpisodeRuntime, averageRuntimeToShow } from "./metadata-utils";

const season = (seasonNumber: number, runtimes: (number | undefined)[]) => ({
  seasonNumber,
  episodes: runtimes.map((runtime, index) => ({ id: `${seasonNumber}-${index}`, seasonNumber, episodeNumber: index + 1, name: "", runtime })),
});

test("the average length comes from the episodes themselves, without specials and unknown ones", () => {
  // The Gentlemen: nobody states a length for the series.
  assert.equal(averageEpisodeRuntime([season(0, [5, 7, 4]), season(1, [68, 64, 51, 42, 45, 49, 44, 44])]), 51);
  assert.equal(averageEpisodeRuntime([season(1, [50, undefined, 0, 46]), season(2, [48])]), 48);
  // Seasons that are not loaded, and too little to go by.
  assert.equal(averageEpisodeRuntime([{ seasonNumber: 1, episodes: undefined }]), undefined);
  assert.equal(averageEpisodeRuntime([season(1, [80, 78])]), undefined);
});

test("the figure on the page does not follow whichever season happens to be loaded", () => {
  // The Gentlemen: 53 stated, 51 for the first season, 56 for the second, 54 over both.
  assert.equal(averageRuntimeToShow({ stated: 53 }), 53);
  assert.equal(averageRuntimeToShow({ stated: 53, partial: 51 }), 53);
  assert.equal(averageRuntimeToShow({ stated: 53, partial: 56 }), 53);
  assert.equal(averageRuntimeToShow({ stated: 53, partial: 51, exact: 54 }), 54);
  // The Mentalist states its hour on television.
  assert.equal(averageRuntimeToShow({ stated: 60, partial: 43 }), 43);
  assert.equal(averageRuntimeToShow({ partial: 43 }), 43);
  assert.equal(averageRuntimeToShow({}), undefined);
});

test("a length nobody knows is left out instead of made up", () => {
  const series = { id: 236235, name: "The Gentlemen", episode_run_time: [] } as unknown as Parameters<typeof normalizeTmdbShowDetails>[1];
  assert.equal(normalizeTmdbShowDetails("tv", series).episodeRuntime, undefined);
  assert.equal(normalizeTmdbShowDetails("tv", { ...series, episode_run_time: [52] }).episodeRuntime, 52);
  assert.equal(normalizeTmdbShowDetails("movie", { ...series, runtime: 0 }).episodeRuntime, undefined);
});
