import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateWatchStatsRows,
  formatWatchActivityLabel,
  summarizeProfileWatchActivity,
} from "./watch-stats";

test("does not count watched or rewatched movies as episodes", () => {
  const stats = aggregateWatchStatsRows([
    {
      showId: "movie-1",
      title: "Inception",
      mediaType: "movie",
      episodeRuntime: 148,
      status: "completed",
      uniqueEpisodes: 1,
      totalWatches: 2,
      runtimeMinutes: 296,
    },
    {
      showId: "movie-2",
      title: "Dune",
      mediaType: "movie",
      episodeRuntime: 155,
      status: "plan_to_watch",
      uniqueEpisodes: 0,
      totalWatches: 0,
      runtimeMinutes: 0,
    },
    {
      showId: "tv-1",
      title: "Severance",
      mediaType: "tv",
      episodeRuntime: 50,
      status: "watching",
      uniqueEpisodes: 9,
      totalWatches: 11,
      runtimeMinutes: 550,
    },
    {
      showId: "anime-1",
      title: "Frieren",
      mediaType: "anime",
      episodeRuntime: 24,
      status: "completed",
      uniqueEpisodes: 28,
      totalWatches: 28,
      runtimeMinutes: 672,
    },
  ]);

  assert.equal(stats.uniqueEpisodesWatched, 37);
  assert.equal(stats.totalRewatches, 2);
  assert.equal(stats.totalEpisodesWatched, 39);
  assert.equal(stats.tvEpisodes, 11);
  assert.equal(stats.animeEpisodes, 28);
  assert.equal(stats.movieCount, 1);
  assert.equal(stats.movieWatchTimeMinutes, 296);
  assert.equal(stats.tvWatchTimeMinutes, 550);
  assert.equal(stats.animeWatchTimeMinutes, 672);
  assert.equal(stats.totalWatchTimeMinutes, 296 + 550 + 672);
  assert.equal(stats.completedShows, 2);
  assert.equal(stats.totalTrackedShows, 4);
  assert.deepEqual(stats.topRewatchedShows, [
    { title: "Severance", watchCount: 2 },
    { title: "Inception", watchCount: 1 },
  ]);
});

test("movie-only accounts report zero episodes watched", () => {
  const stats = aggregateWatchStatsRows([
    {
      showId: "movie-1",
      title: "Interstellar",
      mediaType: "movie",
      episodeRuntime: 169,
      status: "completed",
      uniqueEpisodes: 1,
      totalWatches: 1,
      runtimeMinutes: 169,
    },
    {
      showId: "movie-2",
      title: "Arrival",
      mediaType: "movie",
      episodeRuntime: 116,
      status: "completed",
      uniqueEpisodes: 1,
      totalWatches: 1,
      runtimeMinutes: 116,
    },
  ]);

  assert.equal(stats.uniqueEpisodesWatched, 0);
  assert.equal(stats.totalRewatches, 0);
  assert.equal(stats.totalEpisodesWatched, 0);
  assert.equal(stats.movieCount, 2);
  assert.equal(stats.movieWatchTimeMinutes, 285);
  assert.equal(stats.totalWatchTimeMinutes, 285);
});

test("profile summary excludes movies from episode count and counts completed movies", () => {
  const summary = summarizeProfileWatchActivity([
    { mediaType: "movie", status: "completed", totalWatches: 2 },
    { mediaType: "movie", status: "plan_to_watch", totalWatches: 0 },
    { mediaType: "tv", status: "watching", totalWatches: 14 },
    { mediaType: "anime", status: "completed", totalWatches: 12 },
  ]);

  assert.deepEqual(summary, {
    totalEpisodesWatched: 26,
    movieCount: 1,
    completedShows: 2,
    totalTrackedShows: 4,
  });
});

test("formats watch activity labels cleanly for episodes, movies, and both", () => {
  assert.equal(
    formatWatchActivityLabel({ episodes: 0, movies: 0, variant: "header" }),
    "0 episodes logged",
  );
  assert.equal(
    formatWatchActivityLabel({ episodes: 0, movies: 3, variant: "header" }),
    "3 movies watched",
  );
  assert.equal(
    formatWatchActivityLabel({ episodes: 0, movies: 1, variant: "compact" }),
    "1 movie",
  );
  assert.equal(
    formatWatchActivityLabel({ episodes: 42, movies: 5, variant: "header" }),
    "42 eps · 5 movies",
  );
  assert.equal(
    formatWatchActivityLabel({ episodes: 1, movies: 0, variant: "compact" }),
    "1 episode",
  );
});
