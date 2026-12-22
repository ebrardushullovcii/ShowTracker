import type { NormalizedShow } from "../api/types";
import { trailerTitleKey } from "./types";

export type TrackedTitle = {
  mediaType: "tv" | "movie" | "anime";
  tmdbId: number | null;
  status: string;
  watchedEpisodesCount: number;
  totalEpisodes: number | null;
};

export type TrackedTitleState = "watchlist" | "watching" | "watched" | "dropped";

function trackedState(title: TrackedTitle): TrackedTitleState {
  if (title.status === "dropped") return "dropped";
  if (title.status === "completed") return "watched";
  if (title.watchedEpisodesCount > 0) {
    // Same rule as the "Watched" badge in Discover and For You.
    if (title.totalEpisodes === null || title.watchedEpisodesCount >= title.totalEpisodes) return "watched";
    return "watching";
  }
  return title.status === "watching" ? "watching" : "watchlist";
}

/**
 * Tracked library entries keyed like feed items. Anime tracked through AniList
 * shows up on TMDB as a series, so it is filed under its TMDB series id too.
 */
export function trackedTitleStates(tracked: readonly TrackedTitle[]): Map<string, TrackedTitleState> {
  const states = new Map<string, TrackedTitleState>();
  for (const title of tracked) {
    if (title.tmdbId === null) continue;
    const key = `${title.mediaType === "anime" ? "tv" : title.mediaType}:${title.tmdbId}`;
    const state = trackedState(title);
    const current = states.get(key);
    if (!current || state === "watched" || (state === "dropped" && current !== "watched")) states.set(key, state);
  }
  return states;
}

/** Titles a trailer can no longer sell: already seen, or given up on. */
export function watchedTitleKeys(tracked: readonly TrackedTitle[]): Set<string> {
  const keys = new Set<string>();
  for (const [key, state] of trackedTitleStates(tracked)) {
    if (state === "watched" || state === "dropped") keys.add(key);
  }
  return keys;
}

/**
 * Takes one title from each list in turn, so no single list (and no single
 * media type) owns the top of the feed. Repeats and titles without a TMDB
 * movie/series id are dropped.
 */
export function interleaveCandidates(lists: readonly (readonly NormalizedShow[])[]): NormalizedShow[] {
  const seen = new Set<string>();
  const merged: NormalizedShow[] = [];
  const longest = lists.reduce((max, list) => Math.max(max, list.length), 0);
  for (let row = 0; row < longest; row += 1) {
    for (const list of lists) {
      const show = list[row];
      if (!show) continue;
      const key = trailerTitleKey(show);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(show);
    }
  }
  return merged;
}
