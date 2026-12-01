export type WatchStatsMediaType = "tv" | "anime" | "movie";

export type WatchStatsShowStatus =
  | "watching"
  | "paused"
  | "dropped"
  | "completed"
  | "plan_to_watch";

export type WatchStatsShowRow = {
  showId: string;
  title: string;
  mediaType: WatchStatsMediaType | null;
  episodeRuntime: number;
  status: WatchStatsShowStatus;
  uniqueEpisodes: number;
  totalWatches: number;
  runtimeMinutes: number | null;
};

export type AggregatedWatchStats = {
  uniqueEpisodesWatched: number;
  totalRewatches: number;
  totalEpisodesWatched: number;
  tvEpisodes: number;
  animeEpisodes: number;
  movieCount: number;
  totalWatchTimeMinutes: number;
  tvWatchTimeMinutes: number;
  animeWatchTimeMinutes: number;
  movieWatchTimeMinutes: number;
  completedShows: number;
  totalTrackedShows: number;
  topRewatchedShows: Array<{ title: string; watchCount: number }>;
};

export function aggregateWatchStatsRows(rows: WatchStatsShowRow[]): AggregatedWatchStats {
  let uniqueEpisodesWatched = 0;
  let totalRewatches = 0;
  let tvEpisodes = 0;
  let tvWatchTimeMinutes = 0;
  let animeEpisodes = 0;
  let animeWatchTimeMinutes = 0;
  let movieCount = 0;
  let movieWatchTimeMinutes = 0;
  const rewatchesByShow = new Map<string, { title: string; count: number }>();

  for (const row of rows) {
    if (!row.mediaType) {
      continue;
    }

    const rewatchCount = Math.max(row.totalWatches - row.uniqueEpisodes, 0);
    const watchedRuntimeMinutes = Math.max(
      0,
      Math.floor(
        row.runtimeMinutes !== null ? row.runtimeMinutes : row.episodeRuntime * row.totalWatches,
      ),
    );

    if (rewatchCount > 0) {
      rewatchesByShow.set(row.showId, { title: row.title, count: rewatchCount });
    }

    if (row.mediaType === "tv") {
      uniqueEpisodesWatched += row.uniqueEpisodes;
      totalRewatches += rewatchCount;
      tvEpisodes += row.totalWatches;
      tvWatchTimeMinutes += watchedRuntimeMinutes;
    } else if (row.mediaType === "anime") {
      uniqueEpisodesWatched += row.uniqueEpisodes;
      totalRewatches += rewatchCount;
      animeEpisodes += row.totalWatches;
      animeWatchTimeMinutes += watchedRuntimeMinutes;
    } else if (row.mediaType === "movie") {
      if (row.status === "completed") {
        movieCount += 1;
      }
      movieWatchTimeMinutes += watchedRuntimeMinutes;
    }
  }

  const topRewatchedShows = Array.from(rewatchesByShow.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((entry) => ({ title: entry.title, watchCount: entry.count }));

  return {
    uniqueEpisodesWatched,
    totalRewatches,
    totalEpisodesWatched: uniqueEpisodesWatched + totalRewatches,
    tvEpisodes,
    animeEpisodes,
    movieCount,
    totalWatchTimeMinutes: tvWatchTimeMinutes + animeWatchTimeMinutes + movieWatchTimeMinutes,
    tvWatchTimeMinutes,
    animeWatchTimeMinutes,
    movieWatchTimeMinutes,
    completedShows: rows.filter((row) => row.status === "completed").length,
    totalTrackedShows: rows.length,
    topRewatchedShows,
  };
}

export function summarizeProfileWatchActivity(
  rows: Array<{
    mediaType: WatchStatsMediaType | null;
    status: WatchStatsShowStatus;
    totalWatches: number;
  }>,
) {
  let totalEpisodesWatched = 0;
  let movieCount = 0;
  let completedShows = 0;

  for (const row of rows) {
    if (row.mediaType === "tv" || row.mediaType === "anime") {
      totalEpisodesWatched += Math.max(0, Math.floor(row.totalWatches));
    } else if (row.mediaType === "movie" && row.status === "completed") {
      movieCount += 1;
    }

    if (row.status === "completed") {
      completedShows += 1;
    }
  }

  return {
    totalEpisodesWatched,
    movieCount,
    completedShows,
    totalTrackedShows: rows.length,
  };
}

export function formatWatchActivityLabel(args: {
  episodes: number;
  movies: number;
  variant: "compact" | "header";
}): string {
  const episodes = Math.max(0, Math.floor(args.episodes));
  const movies = Math.max(0, Math.floor(args.movies));
  const formatCount = (value: number) => value.toLocaleString("en-US");
  const movieLabel = movies === 1 ? "movie" : "movies";
  const episodeLabel = episodes === 1 ? "episode" : "episodes";

  if (episodes > 0 && movies > 0) {
    return `${formatCount(episodes)} eps · ${formatCount(movies)} ${movieLabel}`;
  }

  if (movies > 0) {
    return args.variant === "header"
      ? `${formatCount(movies)} ${movieLabel} watched`
      : `${formatCount(movies)} ${movieLabel}`;
  }

  return args.variant === "header"
    ? `${formatCount(episodes)} ${episodeLabel} logged`
    : `${formatCount(episodes)} ${episodeLabel}`;
}
