// Some full-season drops have a time only for episode 1. Use it as a
// lower bound for date-only siblings, never for a partial or split season.
export function seasonPremiere(rows, show, catalogue, totalEpisodes) {
  if (show.media_type !== "tv" || !show.tvmaze_id ||
      catalogue?.providerShowId !== "tmdb:tv:" + show.tmdb_id) return null;
  const seasons = catalogue.seasonEpisodeCounts ?? [];
  const season = seasons.length;
  if (!season || !catalogue.exactSeasonNumbers?.includes(season) ||
      seasons.some((s, i) => s.seasonNumber !== i + 1 || !(s.episodeCount > 0))) return null;
  const size = seasons.at(-1).episodeCount;
  const total = seasons.reduce((sum, s) => sum + s.episodeCount, 0);
  if (size < 2 || totalEpisodes !== total) return null;
  const candidates = rows.filter(r => r.season_number === season);
  const times = candidates.filter(r => r.provider_show_id === "tvmaze:" + show.tvmaze_id)
    .sort((a, b) => a.episode_number - b.episode_number);
  const first = times[0];
  if ((times.length !== 1 && times.length !== size) ||
      times.some((r, i) => r.episode_number !== i + 1 || r.source_provider !== "tvmaze" ||
        !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(r.air_date) ||
        Date.parse(r.air_date) !== r.air_timestamp || r.air_timestamp !== first.air_timestamp)) return null;
  const day = first.air_date.slice(0, 10);
  const batch = candidates.filter(r => r.source_provider !== "tvmaze").sort((a, b) => a.episode_number - b.episode_number);
  if (batch.length + times.length !== candidates.length) return null;
  if (batch.length !== size || batch.some((r, i) => r.provider_show_id !== catalogue.providerShowId ||
      r.source_provider !== "tmdb" || r.episode_number !== i + 1 || r.air_date !== day)) return null;
  return { season, first, start: batch[0].air_timestamp, previous: total - size, size, candidates };
}
