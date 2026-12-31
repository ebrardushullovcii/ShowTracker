import type { SceneEpisode, StillSeason } from "./types";

/** At most this many episodes, each asked for once. */
export const SCENE_EPISODES = 6;
/** Seasons looked through for them. A long series gives its first, its last and some between. */
export const SCENE_SEASONS = 8;
const ENOUGH_RATED = 4;
const MIN_VOTES = 5;
/** A few votes count this much less than many. */
const PRIOR_VOTES = 10;

/** What the viewer has seen, by exact episode: "2:5" is the fifth episode of season 2. Counts say nothing about which. */
export type WatchedEpisodes = {
  /** Watched and really that episode, so without marks held for later or standing in for another number. */
  seen: ReadonlySet<string>;
  /** Everything with a checkmark on the page. */
  marked: ReadonlySet<string>;
  /**
   * The whole anime is tracked as one season. Its later TMDB seasons only match when TMDB goes on
   * counting through them, as with One Piece: there episode 1180 is the same one in both.
   */
  oneSeason: boolean;
};

export const NOTHING_SEEN: WatchedEpisodes = { seen: new Set(), marked: new Set(), oneSeason: false };

type Numbered = Pick<SceneEpisode, "seasonNumber" | "episodeNumber">;

/** The key an episode is tracked under, or null when there is no telling. */
export function trackedKey(episode: Numbered, seasonStart: number, oneSeason: boolean): string | null {
  if (!oneSeason || episode.seasonNumber === 1) return `${episode.seasonNumber}:${episode.episodeNumber}`;
  return seasonStart > 1 ? `1:${episode.episodeNumber}` : null;
}

function spread<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  if (count === 1) return [items[items.length - 1]];
  return Array.from({ length: count }, (_, at) => items[Math.round((at * (items.length - 1)) / (count - 1))]);
}

/** The seasons worth asking about. */
export function sceneSeasons(seasons: readonly StillSeason[], watched: WatchedEpisodes, includeUnwatched: boolean): number[] {
  const numbers = seasons.map((season) => season.seasonNumber);
  if (includeUnwatched) return spread(numbers, SCENE_SEASONS);
  if (watched.oneSeason && watched.seen.size) return spread(numbers, SCENE_SEASONS);
  const begun = new Set([...watched.seen].map((key) => Number(key.split(":")[0])));
  // The first season always: its first episode is there for when nothing else may be shown.
  return spread(numbers.filter((number) => number === 1 || begun.has(number)), SCENE_SEASONS);
}

/** Season number to its episodes that are out, by the page's own release rules. */
export type ReleasedSeasons = ReadonlyMap<number, readonly SceneEpisode[]>;

const keysOf = (episodes: readonly SceneEpisode[], oneSeason: boolean) => {
  const start = episodes.reduce((low, episode) => Math.min(low, episode.episodeNumber), Infinity);
  return episodes.map((episode) => ({ episode, key: trackedKey(episode, start, oneSeason) }));
};

/** The episodes whose stills may be shown. */
export function eligibleEpisodes(released: ReleasedSeasons, watched: WatchedEpisodes, includeUnwatched: boolean): SceneEpisode[] {
  const all = [...released.values()].flatMap((episodes) => keysOf(episodes, watched.oneSeason));
  if (includeUnwatched) return all.map((entry) => entry.episode);
  const seen = all.filter((entry) => entry.key !== null && watched.seen.has(entry.key)).map((entry) => entry.episode);
  // Nobody is spoiled by the first episode. By any other "first", they would be.
  return seen.length ? seen : all.map((entry) => entry.episode).filter((episode) => episode.seasonNumber === 1 && episode.episodeNumber === 1);
}

/** Whether something that is out is not watched yet. What was not looked at counts as unwatched, unless every episode of it has its mark. */
export function hasUnwatchedAired(seasons: readonly StillSeason[], released: ReleasedSeasons, watched: WatchedEpisodes): boolean {
  return seasons.some((season) => {
    const episodes = released.get(season.seasonNumber);
    if (episodes) return keysOf(episodes, watched.oneSeason).some((entry) => entry.key === null || !watched.marked.has(entry.key));
    return (
      !season.finished ||
      Array.from({ length: season.aired }, (_, at) => `${season.seasonNumber}:${at + 1}`).some((key) => !watched.marked.has(key))
    );
  });
}

const placeKey = (episode: Numbered) => `${episode.seasonNumber}:${episode.episodeNumber}`;

/** The best rated episodes, and where too few are rated, the premiere, the latest and some in between. */
export function pickEpisodes(eligible: readonly SceneEpisode[]): SceneEpisode[] {
  const inOrder = [...eligible].sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
  const rated = inOrder.filter((episode) => episode.votes >= MIN_VOTES && episode.rating > 0);
  const mean = rated.reduce((sum, episode) => sum + episode.rating, 0) / Math.max(1, rated.length);
  const score = ({ rating, votes }: SceneEpisode) => (rating * votes + mean * PRIOR_VOTES) / (votes + PRIOR_VOTES);
  const best = rated.sort((a, b) => score(b) - score(a)).slice(0, SCENE_EPISODES);
  if (best.length >= Math.min(ENOUGH_RATED, inOrder.length)) return best;
  const rest = inOrder.filter((episode) => !best.includes(episode));
  return [...best, ...spread(rest, SCENE_EPISODES - best.length)];
}

/** The same episodes as before while they are all still fine, so marking one watched does not swap the pictures being looked at. */
export function keepEpisodes(before: readonly SceneEpisode[] | null, eligible: readonly SceneEpisode[]): SceneEpisode[] {
  if (before?.length) {
    const open = new Set(eligible.map(placeKey));
    if (before.every((episode) => open.has(placeKey(episode)))) return [...before];
  }
  return pickEpisodes(eligible);
}
