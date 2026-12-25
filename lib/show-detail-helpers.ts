import type { NormalizedEpisode } from "./api/types";

/**
 * Checks whether marking `targetKey` plus all `missingPreviousEpisodes` completes
 * every released episode in the target season, in O(E) time via a Set lookup.
 */
export function isSeasonCompletedWithBackfill(
  releasedEpisodes: readonly Pick<NormalizedEpisode, "seasonNumber" | "episodeNumber">[],
  targetKey: string,
  watchedEpisodeKeys: ReadonlySet<string>,
  missingPreviousEpisodes: readonly Pick<NormalizedEpisode, "seasonNumber" | "episodeNumber">[]
): boolean {
  if (releasedEpisodes.length === 0) {
    return false;
  }

  const missingPreviousKeySet = new Set<string>();
  for (const candidate of missingPreviousEpisodes) {
    missingPreviousKeySet.add(`${candidate.seasonNumber}:${candidate.episodeNumber}`);
  }

  for (const entry of releasedEpisodes) {
    const episodeKey = `${entry.seasonNumber}:${entry.episodeNumber}`;
    if (
      !watchedEpisodeKeys.has(episodeKey) &&
      episodeKey !== targetKey &&
      !missingPreviousKeySet.has(episodeKey)
    ) {
      return false;
    }
  }

  return true;
}

const episodeDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function startOfLocalDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function parseEpisodeAirDate(airDate?: string | null) {
  if (!airDate) return null;
  const trimmed = airDate.trim();
  if (!trimmed) return null;

  const directDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (directDateMatch) {
    const parsed = new Date(
      Number(directDateMatch[1]),
      Number(directDateMatch[2]) - 1,
      Number(directDateMatch[3]),
      0, 0, 0, 0
    );
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function isEpisodeReleased(airDate?: string | null, now = new Date()) {
  const parsedAirDate = parseEpisodeAirDate(airDate);
  if (!parsedAirDate) return false;
  return startOfLocalDay(parsedAirDate).getTime() <= startOfLocalDay(now).getTime();
}

// Only the formatted calendar date is stable across midnight. Never cache
// release status or text relative to the viewer's current day.
export function createEpisodeAvailabilityLabel(format: (day: Date) => string) {
  const dates = new Map<number, string>();

  function formatAirDay(day: Date) {
    const key = day.getTime();
    const cached = dates.get(key);
    if (cached !== undefined) return cached;
    const formatted = format(day);
    if (dates.size >= 512) {
      const oldest = dates.keys().next();
      if (!oldest.done) dates.delete(oldest.value);
    }
    dates.set(key, formatted);
    return formatted;
  }

  return function getEpisodeAvailabilityLabel(airDate?: string | null, now = new Date()) {
    const parsedAirDate = parseEpisodeAirDate(airDate);
    if (!parsedAirDate) {
      return {
        isReleased: false,
        dateLabel: "Air date TBA",
        stateLabel: "Release unknown",
        stateClassName: "text-text-muted",
      };
    }

    const airDay = startOfLocalDay(parsedAirDate);
    const today = startOfLocalDay(now);
    const formattedDate = formatAirDay(airDay);

    if (airDay.getTime() > today.getTime()) {
      return {
        isReleased: false,
        dateLabel: `Airs ${formattedDate}`,
        stateLabel: "Not out yet",
        stateClassName: "text-warning",
      };
    }

    if (airDay.getTime() === today.getTime()) {
      return {
        isReleased: true,
        dateLabel: `Airs today (${formattedDate})`,
        stateLabel: "Out now",
        stateClassName: "text-success",
      };
    }

    return {
      isReleased: true,
      dateLabel: `Aired ${formattedDate}`,
      stateLabel: "Released",
      stateClassName: "text-success",
    };
  };
}

export const getEpisodeAvailabilityLabel = createEpisodeAvailabilityLabel(
  (day) => episodeDateFormatter.format(day)
);
