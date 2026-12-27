import type { NormalizedEpisode, NormalizedSeason, NormalizedShow } from "../api/types";
import type { EpisodeRecord } from "./release-matching";

export type VerifiedChecklist = {
  tmdbId: number;
  anchor: EpisodeRecord;
  previous: number;
  targets: EpisodeRecord[];
};

// The worker and the app can hit different TMDB caches. Only supply
// the actual TMDB rows observed by the worker, never TVMaze coordinates.
// A fresher list with different IDs or dates wins over this fallback.
function extraRows(existing: NormalizedEpisode[], season: number, check: VerifiedChecklist) {
  const base = check.anchor;
  if (existing.length && season === base.season && !existing.some(e =>
    e.episodeNumber === base.episode && e.id === "tmdb-episode:" + base.id && e.airDate === base.day)) return [];
  const rows = check.targets.filter(r => r.season === season);
  if (rows.some(r => existing.some(e => (e.episodeNumber === r.episode || e.id === "tmdb-episode:" + r.id) &&
      (e.episodeNumber !== r.episode || e.id !== "tmdb-episode:" + r.id || (e.airDate && e.airDate !== r.day))))) return [];
  return rows.filter(t => !existing.some(e => e.episodeNumber === t.episode)).map(t => ({
    id: "tmdb-episode:" + t.id, name: t.title || "Episode " + t.episode,
    episodeNumber: t.episode, seasonNumber: t.season, airDate: t.day, runtime: t.runtime,
  }));
}

export function mergeVerifiedSeason(season: NormalizedSeason, check?: VerifiedChecklist): NormalizedSeason {
  if (!check || !season.episodes || !check.targets.some(t => t.season === season.seasonNumber)) return season;
  const extra = extraRows(season.episodes, season.seasonNumber, check);
  if (!extra.length) return season;
  const episodes = [...season.episodes, ...extra].sort((a, b) => a.episodeNumber - b.episodeNumber);
  return { ...season, episodes, episodeCount: episodes.length };
}

export function includeVerifiedSeasons(seasons: NormalizedSeason[], check?: VerifiedChecklist) {
  if (!check?.targets.length) return seasons;
  const result = seasons.map(s => mergeVerifiedSeason(s, check));
  for (const season of new Set(check.targets.map(t => t.season))) {
    if (season <= check.anchor.season || result.some(s => s.seasonNumber === season)) continue;
    result.push(mergeVerifiedSeason({ seasonNumber: season, name: "Season " + season, episodes: [] }, check));
  }
  return result.sort((a, b) => a.seasonNumber - b.seasonNumber);
}

export function includeVerifiedShow(show: NormalizedShow | null, check?: VerifiedChecklist) {
  if (!check?.targets.length || show?.mediaType !== "tv" || show.tmdbId !== check.tmdbId) return show;
  const confirmed = check.previous + check.targets.length;
  return {
    ...show, totalEpisodes: Math.max(show.totalEpisodes ?? 0, confirmed),
    releasedEpisodes: Math.max(show.releasedEpisodes ?? 0, confirmed),
    totalSeasons: Math.max(show.totalSeasons ?? 0, ...check.targets.map(t => t.season)),
  };
}
