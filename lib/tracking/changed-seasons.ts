type Progress = { season: number; watchedEpisodes: number }[];

// Details subscribes to counts but fetches the exact watched keys on demand.
// If another device changes a loaded season, discard just that stale page.
// Never infer which episodes were watched from the count.
export function changedLoadedSeasons(
  previous: Progress,
  current: Progress,
  loaded: Record<number, Set<string>>,
) {
  const before = new Map(previous.map(p => [p.season, p.watchedEpisodes]));
  const after = new Map(current.map(p => [p.season, p.watchedEpisodes]));
  return Object.keys(loaded).map(Number).filter(season => {
    const count = after.get(season) ?? 0;
    return (before.get(season) ?? 0) !== count && loaded[season].size !== count;
  });
}
