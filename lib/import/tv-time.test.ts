import test from "node:test";
import assert from "node:assert/strict";
import { parseTvTimeImportJson } from "./tv-time";

test("parseTvTimeImportJson parses and deduplicates large legacy exports in linear BFS time", () => {
  const shows = Array.from({ length: 1000 }, (_, s) => ({
    title: `Show ${s + 1}`,
    type: "tv",
    tmdb_id: 10000 + s,
    status: "watching",
    episodes: Array.from({ length: 40 }, (_, e) => ({
      season_number: 1,
      episode_number: e + 1,
      watched: true,
      watched_at: "2025-01-01T00:00:00Z",
    })),
  }));
  // Include a duplicate entry for Show 1 with an additional episode to verify dedupe & merge
  shows.push({
    title: "Show 1",
    type: "tv",
    tmdb_id: 10000,
    status: "completed",
    episodes: [
      {
        season_number: 1,
        episode_number: 41,
        watched: true,
        watched_at: "2025-01-02T00:00:00Z",
      },
    ],
  });

  const result = parseTvTimeImportJson(JSON.stringify({ shows }));
  assert.equal(result.items.length, 1000);
  assert.equal(result.summary.tv, 1000);
  assert.equal(result.summary.withEpisodeHistory, 1000);
  const first = result.items.find((item) => item.tmdbId === 10000);
  assert.ok(first);
  assert.equal(first.status, "completed");
  assert.equal(first.watchedEpisodes.length, 41);
});
