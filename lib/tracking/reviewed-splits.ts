// Grey's Anatomy: TVMaze splits six double-length stories that TMDB
// presents as one episode each. The checklist uses TMDB numbering.
// Verify every regular season before S23, not just a difference of six.
const priorSeasonSizes = [
  9, 27, 24, 16, 24, 22, 22, 23, 24, 24, 24, 24, 24, 24, 25, 21, 17, 20, 20, 10, 18, 18,
];
const splits = new Map([[3, 1], [4, 1], [6, 2], [8, 1], [11, 1]]);

export function isReviewedSeries(tmdbId?: number, tvmazeId?: number, imdbId?: string) {
  return tmdbId === 1416 && tvmazeId === 67 && imdbId === "tt0413573";
}

// The original snapshot includes the six second parts in its released
// total. A one-provider refresh must not switch only half the accounting.
export function needsSplitReview(show: {
  tmdbId?: number; tvmazeId?: number; imdbId?: string;
  releasedEpisodes?: number; totalEpisodes?: number; totalSeasons?: number;
}) {
  return isReviewedSeries(show.tmdbId, show.tvmazeId, show.imdbId) &&
    show.totalSeasons === 23 && show.releasedEpisodes === 472 && show.totalEpisodes === 472;
}

export function matchesSplitSeasons(canonical: Map<number, number>, network: Map<number, number>) {
  return priorSeasonSizes.every((n, i) => canonical.get(i + 1) === n &&
    network.get(i + 1) === n + (splits.get(i + 1) ?? 0));
}

// Both catalogues establish these 466 positions, even though the calendar
// only counts the past seven days. Later episodes need their own evidence.
const reviewedThrough = [...priorSeasonSizes, 6];
export function hasReviewedGap(episodes: { season: number; episode: number }[]) {
  const seen = new Set<string>();
  for (const e of episodes) {
    if (e.episode > 0 && e.episode <= reviewedThrough[e.season - 1]) seen.add(e.season + ":" + e.episode);
  }
  return seen.size < 466;
}

// The original entries, ranges and watch statistics stay intact. Only
// subtract a second coordinate if the canonical season was fully watched.
// A partial import alone doesn't tell us which numbering the viewer used.
export function duplicateProgressKeys(ranges: [number, number, number][]) {
  const duplicate: { season: number; episode: number }[] = [];
  for (const [season, extra] of splits) {
    const n = priorSeasonSizes[season - 1];
    const seen = new Set<number>();
    for (const [s, start, end] of ranges) {
      if (s !== season) continue;
      if (start < 1 || end > n + extra) return [];
      for (let i = start; i <= end; i++) seen.add(i);
    }
    if (seen.size !== n + extra) continue;
    for (let episode = n + 1; episode <= n + extra; episode++) duplicate.push({ season, episode });
  }
  return duplicate;
}

// A high coordinate in a partial split season is ambiguous until the
// complete season has proved the numbering at least once. A previously
// confirmed second part remains classified when an earlier mark is undone.
export function hasAmbiguousSecondParts(
  ranges: [number, number, number][],
  classified: { season: number; episode: number }[],
) {
  for (const [season, from, to] of ranges) {
    const n = priorSeasonSizes[season - 1];
    if (!n || to <= n) continue;
    if (to > n + (splits.get(season) ?? 0)) return true;
    for (let episode = Math.max(from, n + 1); episode <= to; episode++) {
      if (!classified.some(a => a.season === season && a.episode === episode)) return true;
    }
  }
  return false;
}
