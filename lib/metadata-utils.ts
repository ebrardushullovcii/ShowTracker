import type { NormalizedEpisode } from "./api/types";

// Default fallback values for missing metadata
export const DEFAULTS = {
  EPISODE_RUNTIME_MINUTES: 24, // Standard anime/TV episode length
  MOVIE_RUNTIME_MINUTES: 110,  // Average movie length
} as const;

// Status normalization map for consistent API responses
export const STATUS_NORMALIZATION: Record<string, string> = {
  // TMDB statuses
  "Returning Series": "returning",
  "Ended": "ended",
  "Canceled": "canceled",
  "In Production": "in_production",
  "Planned": "planned",
  "Pilot": "pilot",
  // AniList statuses
  "RELEASING": "airing",
  "FINISHED": "finished",
  "NOT_YET_RELEASED": "upcoming",
  "CANCELLED": "canceled",
  "HIATUS": "on_hiatus",
  // Jikan statuses
  "Currently Airing": "airing",
  "Finished Airing": "finished",
  "Not yet aired": "upcoming",
};

/**
 * Normalizes show status to a consistent format
 */
export function normalizeStatus(status?: string | null): string | undefined {
  if (!status) return undefined;
  const normalized = STATUS_NORMALIZATION[status] || status.toLowerCase().replace(/\s+/g, "_");
  return normalized;
}

/**
 * Safely gets episode runtime with fallback chain:
 * 1. Episode's own runtime
 * 2. Show's episode runtime
 * 3. Default based on media type
 */
export function getEpisodeRuntime(
  episode: NormalizedEpisode,
  showRuntime?: number,
  mediaType: string = "tv"
): number | undefined {
  if (episode.runtime && episode.runtime > 0) {
    return episode.runtime;
  }
  if (showRuntime && showRuntime > 0) {
    return showRuntime;
  }
  return mediaType === "movie" ? DEFAULTS.MOVIE_RUNTIME_MINUTES : DEFAULTS.EPISODE_RUNTIME_MINUTES;
}

/** Fewer known lengths than this say little about a series. */
const MIN_KNOWN_RUNTIMES = 3;

/**
 * What an episode of a series really takes: the average of the ones whose
 * length is known, specials aside. Providers often give the length of the
 * broadcast slot for the whole series, or nothing at all.
 */
export function averageEpisodeRuntime(
  seasons: readonly { seasonNumber: number; episodes?: readonly Pick<NormalizedEpisode, "runtime">[] }[]
): number | undefined {
  const known = seasons.flatMap(({ seasonNumber, episodes }) =>
    seasonNumber > 0 ? (episodes ?? []).flatMap(({ runtime }) => (runtime && runtime > 0 ? [runtime] : [])) : []
  );
  if (known.length < MIN_KNOWN_RUNTIMES) return undefined;
  return Math.round(known.reduce((sum, runtime) => sum + runtime, 0) / known.length);
}

/** A provider's figure this close to the loaded episodes is the average it says it is. Further off, it is a broadcast slot. */
const AGREES_WITHIN = 0.15;

/** `partial` only knows some seasons. It is no reason to change a figure that agrees with it, and then again a moment later. */
export function averageRuntimeToShow({ exact, partial, stated }: { exact?: number; partial?: number; stated?: number }) {
  if (exact) return exact;
  if (partial && stated && Math.abs(partial - stated) <= partial * AGREES_WITHIN) return stated;
  return partial ?? stated;
}

/**
 * Parses air date safely, returning null if invalid
 */
export function parseAirDate(dateString?: string | null): Date | null {
  if (!dateString) return null;
  
  const trimmed = dateString.trim();
  if (!trimmed) return null;
  
  // Try ISO format first (YYYY-MM-DD)
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10) - 1; // 0-indexed
    const day = parseInt(isoMatch[3], 10);
    const date = new Date(year, month, day);
    if (!isNaN(date.getTime())) {
      return date;
    }
  }
  
  // Fallback to general parsing
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    return parsed;
  }
  
  return null;
}

/**
 * Formats air date for display
 */
export function formatAirDate(dateString?: string | null): string {
  const date = parseAirDate(dateString);
  if (!date) return "Air date TBA";
  
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}
