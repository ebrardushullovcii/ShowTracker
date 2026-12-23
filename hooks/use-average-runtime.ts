import { useEffect, useMemo, useRef, useState } from "react";
import { getTmdbSeasonRuntimes } from "@/lib/api/tmdb";
import type { NormalizedSeason } from "@/lib/api/types";
import { averageEpisodeRuntime, averageRuntimeToShow } from "@/lib/metadata-utils";

/** A series with more seasons varies little from one to the next. The ones that are loaded will do. */
const SEASONS_LOOKED_THROUGH = 8;
/** What the page itself needs comes first, and often brings some of the seasons along. */
const AFTER_MS = 1200;

/** How long an episode of this series takes on average, over all its seasons. */
export function useAverageRuntime(tmdbId: number | null, seasons: readonly NormalizedSeason[], stated: number | undefined) {
  const loaded = useRef(seasons);
  loaded.current = seasons;
  const [exact, setExact] = useState<{ of: string; minutes: number | undefined } | null>(null);
  const numbers = seasons.flatMap(({ seasonNumber }) => (seasonNumber > 0 ? [seasonNumber] : []));
  const key = `${tmdbId}:${numbers.join(",")}`;
  const isLookedThrough = tmdbId !== null && numbers.length > 0 && numbers.length <= SEASONS_LOOKED_THROUGH;
  useEffect(() => {
    if (!isLookedThrough || tmdbId === null) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const wanted = loaded.current.filter(({ seasonNumber }) => seasonNumber > 0);
      const all = await Promise.all(
        wanted.map(async ({ seasonNumber, episodes }) => ({
          seasonNumber,
          episodes: episodes ?? (await getTmdbSeasonRuntimes(tmdbId, seasonNumber)).map((runtime) => ({ runtime })),
        }))
      ).catch(() => null);
      if (!cancelled && all) setExact({ of: key, minutes: averageEpisodeRuntime(all) });
    }, AFTER_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isLookedThrough, key, tmdbId]);
  const partial = useMemo(() => averageEpisodeRuntime(seasons), [seasons]);
  return averageRuntimeToShow({ exact: exact?.of === key ? exact.minutes : undefined, partial, stated });
}
