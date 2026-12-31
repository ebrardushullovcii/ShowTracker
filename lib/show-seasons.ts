import type { NormalizedEpisode, NormalizedSeason } from "./api/types";

const SEASONS_PER_CALL = 50;

export async function loadSeasonKeysTogether(options: {
  seasons: readonly number[];
  askTogether: (seasons: number[]) => Promise<{ season: number; keys: string[] }[]>;
  askOne: (season: number) => Promise<string[]>;
}) {
  const seasons = [...new Set(options.seasons)];
  const loaded = new Map<number, Set<string>>();
  for (let i = 0; i < seasons.length; i += SEASONS_PER_CALL) {
    const batch = seasons.slice(i, i + SEASONS_PER_CALL);
    try {
      const rows = await options.askTogether(batch);
      for (const { season, keys } of rows) loaded.set(season, new Set(keys));
    } catch {
      // Older deployments only expose the single-season action.
    }
    // An omitted season is unknown, never evidence that nothing was watched.
    for (const season of batch) {
      if (!loaded.has(season)) loaded.set(season, new Set(await options.askOne(season)));
    }
  }
  return loaded;
}

/** Everyone who asks while it is on its way gets the one answer. A finished one is asked for anew. */
export function shareInFlight<T>(running: Map<string, Promise<T>>, key: string, start: () => Promise<T>): Promise<T> {
  const already = running.get(key);
  if (already) return already;
  const run = start().finally(() => {
    if (running.get(key) === run) running.delete(key);
  });
  running.set(key, run);
  return run;
}

/** An earlier season could not be loaded, so nobody can say what is missing from it. */
export class SeasonUnavailableError extends Error {
  constructor(readonly seasonNumber: number) {
    super(`Season ${seasonNumber} could not be loaded.`);
  }
}

export type PreviousUnwatchedResult = {
  prior: NormalizedEpisode[];
  watchedKeys: Set<string>;
  targetAlreadyWatched: boolean;
};

export async function findPreviousUnwatchedEpisodes(options: {
  seasons: NormalizedSeason[];
  target: NormalizedEpisode;
  loaded: ReadonlyMap<number, Set<string>>;
  currentKeys: () => Record<number, Set<string>>;
  pendingOverrides: () => Record<string, boolean>;
  resolveSeasonEpisodes: (season: NormalizedSeason) => Promise<NormalizedEpisode[] | null>;
  isReleased: (episode: NormalizedEpisode) => boolean;
}): Promise<PreviousUnwatchedResult> {
  const { seasons, target, loaded } = options;
  const targetKey = `${target.seasonNumber}:${target.episodeNumber}`;
  const resolved = new Map<NormalizedSeason, NormalizedEpisode[]>();
  // A watch or Undo can land during either lookup. Recheck skipped seasons
  // against the latest state, reusing all provider results already resolved.
  while (true) {
    const current = options.currentKeys();
    const overrides = options.pendingOverrides();
    const watched = new Set<string>();
    for (const season of seasons) {
      const keys = current[season.seasonNumber] ?? loaded.get(season.seasonNumber);
      if (keys) for (const key of keys) watched.add(key);
    }
    for (const [key, value] of Object.entries(overrides)) {
      if (value) watched.add(key);
      else watched.delete(key);
    }

    const counts = new Map<number, number>();
    for (const key of watched) {
      const season = Number(key.split(":")[0]);
      counts.set(season, (counts.get(season) ?? 0) + 1);
    }

    const prior: NormalizedEpisode[] = [];
    let didResolve = false;
    for (const season of seasons) {
      const earlier = season.seasonNumber < target.seasonNumber;
      if (
        earlier &&
        typeof season.episodeCount === "number" &&
        season.episodeCount > 0 &&
        (counts.get(season.seasonNumber) ?? 0) >= season.episodeCount
      ) continue;

      let episodes = resolved.get(season);
      if (!episodes) {
        const answer = !earlier && season.episodes?.length
          ? season.episodes
          : await options.resolveSeasonEpisodes(season);
        if (!answer) throw new SeasonUnavailableError(season.seasonNumber);
        episodes = answer;
        resolved.set(season, episodes);
        didResolve = true;
      }
      for (const episode of episodes) {
        if ((earlier || episode.episodeNumber < target.episodeNumber) &&
            !watched.has(`${episode.seasonNumber}:${episode.episodeNumber}`) &&
            options.isReleased(episode)) {
          prior.push(episode);
        }
      }
    }
    if (!didResolve || (current === options.currentKeys() && overrides === options.pendingOverrides())) {
      return {
        prior,
        watchedKeys: watched,
        targetAlreadyWatched: watched.has(targetKey),
      };
    }
  }
}
