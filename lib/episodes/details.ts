import type { NormalizedEpisode, NormalizedSeason } from "../api/types";
import { smallUrl, tmdbImagePath } from "../media/select";
import type { ArtImage } from "../media/types";
import { parseEpisodeAirDate } from "../show-detail-helpers";
import type { EpisodeRewatchState } from "../tracking/home-rewatch";

type Position = Pick<NormalizedEpisode, "seasonNumber" | "episodeNumber">;

export const episodeKeyOf = (episode: Position) => `${episode.seasonNumber}:${episode.episodeNumber}`;

// ---------- Previous and next ----------

export type EpisodeNeighbor =
  | { kind: "episode"; episode: NormalizedEpisode }
  /** The next one over is in a season whose episodes are not here yet. */
  | { kind: "season"; seasonNumber: number };

const byNumber = (a: NormalizedEpisode, b: NormalizedEpisode) => a.episodeNumber - b.episodeNumber;

function neighborIn(
  seasons: readonly NormalizedSeason[],
  current: Position,
  direction: -1 | 1,
  canLoad: boolean
): EpisodeNeighbor | null {
  const own = seasons.find((season) => season.seasonNumber === current.seasonNumber);
  const episodes = [...(own?.episodes ?? [])].sort(byNumber);
  const beside = direction > 0
    ? episodes.find((episode) => episode.episodeNumber > current.episodeNumber)
    : episodes.reverse().find((episode) => episode.episodeNumber < current.episodeNumber);
  if (beside) return { kind: "episode", episode: beside };
  // Specials are not part of the run, so nothing leads into or out of them.
  if (current.seasonNumber === 0) return null;

  const further = seasons
    .filter((season) => season.seasonNumber > 0 && (season.seasonNumber - current.seasonNumber) * direction > 0)
    .sort((a, b) => (a.seasonNumber - b.seasonNumber) * direction);
  for (const season of further) {
    if (season.episodes?.length) {
      const list = [...season.episodes].sort(byNumber);
      return { kind: "episode", episode: direction > 0 ? list[0] : list[list.length - 1] };
    }
    // Announced, with nothing in it yet.
    if (season.episodes || season.episodeCount === 0) continue;
    return canLoad ? { kind: "season", seasonNumber: season.seasonNumber } : null;
  }
  return null;
}

/** The episodes on either side, on into the seasons before and after. */
export function episodeNeighbors(seasons: readonly NormalizedSeason[], current: Position, canLoad: boolean) {
  return {
    previous: neighborIn(seasons, current, -1, canLoad),
    next: neighborIn(seasons, current, 1, canLoad),
  };
}

// ---------- Spoilers ----------

/** An episode, and whether it is saved as watched. Null until that is known. */
export type SavedWatch = { key: string; watched: boolean | null };

/**
 * Whether the server has an episode as watched. A mark still being saved is not, as it may fail.
 * `savedKeys` are those of its season, or undefined while they are not here.
 */
export const isSavedAsWatched = (key: string, savedKeys: ReadonlySet<string> | undefined): boolean | null =>
  savedKeys ? savedKeys.has(key) : null;

/** Whether an episode's spoilers stay covered. `revealed` is the key of the one episode that was uncovered. */
export function isSpoilerProtected({ key, watched }: SavedWatch, revealed: string | null) {
  return watched !== true && revealed !== key;
}

/** What stays uncovered when something changes: nothing after stepping on, or after unwatching. */
export function revealedAfter(revealed: string | null, before: SavedWatch, now: SavedWatch) {
  return before.key !== now.key || (before.watched === true && now.watched === false) ? null : revealed;
}

// ---------- Watch history ----------

type WatchRecord = { watchCount: number; watchHistory: readonly number[] };

/**
 * When an episode was marked watched. The dates come from the history alone: `firstWatchedAt`
 * is overwritten by a rewatch. Older marks can be counted without having a date.
 */
export function summarizeWatchHistory(record: WatchRecord | null | undefined) {
  if (!record) return null;
  const dates = record.watchHistory.filter((at) => Number.isFinite(at) && at > 0).sort((a, b) => a - b);
  const count = Math.max(1, Math.floor(record.watchCount) || 0, record.watchHistory.length);
  const complete = dates.length >= count;
  return {
    count,
    /** Null when the first one has no date, rather than passing a later one off as it. */
    first: complete ? dates[0] : null,
    latest: dates.length ? dates[dates.length - 1] : null,
  };
}

// ---------- Labels ----------

/** What sets the episode apart, or null. */
export function episodeBadge(episode: Position, type: string | null | undefined, oneSeason: boolean) {
  if (episode.seasonNumber < 1) return null;
  if (type === "finale") return oneSeason ? "Finale" : "Season finale";
  if (type === "mid_season") return "Midseason finale";
  if (episode.episodeNumber !== 1) return null;
  if (oneSeason) return "Premiere";
  return episode.seasonNumber === 1 ? "Series premiere" : "Season premiere";
}

export const episodeCode = (episode: Position, oneSeason: boolean) =>
  oneSeason ? `E${episode.episodeNumber}` : `S${episode.seasonNumber} · E${episode.episodeNumber}`;

const DAY_MS = 24 * 60 * 60 * 1000;
const dayOf = (at: number) => {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
};

/** "In 3 h", "Tomorrow", "In 5 days". Null when it is out, or nobody knows. */
export function airCountdown(
  episode: Pick<NormalizedEpisode, "airDate" | "scheduledAt" | "postponedUntil">,
  now: number
): string | null {
  const postponed = episode.postponedUntil && episode.postponedUntil > now ? episode.postponedUntil : undefined;
  const clock = postponed ? undefined : episode.scheduledAt;
  const at = postponed ?? clock ?? parseEpisodeAirDate(episode.airDate)?.getTime();
  if (at === undefined || at <= now) return null;
  const days = Math.round((dayOf(at) - dayOf(now)) / DAY_MS);
  if (clock && at - now < 60 * 60 * 1000) return `In ${Math.max(1, Math.ceil((at - now) / 60000))} min`;
  if (clock && (days === 0 || at - now < 12 * 60 * 60 * 1000)) return `In ${Math.round((at - now) / 3600000)} h`;
  if (days <= 0) return null;
  return days === 1 ? "Tomorrow" : `In ${days} days`;
}

// ---------- The button at the bottom ----------

export type ProgressStatus = "loading" | "ready" | "failed";

export type WatchAction = {
  kind: "saving" | "loading" | "retry" | "options" | "mark" | "rewatch" | "early" | "unavailable";
  label: string;
  /** Says the same where there is little room. */
  short: string;
  disabled: boolean;
};

export function watchAction({ watched, progress, isUpdating, watchCount, availability, rewatch }: {
  watched: boolean;
  progress: ProgressStatus;
  isUpdating: boolean;
  watchCount?: number;
  availability: { isReleased: boolean; canMarkEarly?: boolean; stateLabel: string };
  /** Where it stands in the rewatch on Home, if it is part of one. */
  rewatch?: EpisodeRewatchState;
}): WatchAction {
  if (isUpdating) return { kind: "saving", label: "Saving…", short: "Saving…", disabled: true };
  if (progress === "loading") return { kind: "loading", label: "Loading progress…", short: "Loading…", disabled: true };
  if (progress === "failed") return { kind: "retry", label: "Reload watch progress", short: "Reload", disabled: false };
  if (watched && rewatch === "pending") return { kind: "rewatch", label: "Mark rewatched", short: "Rewatch", disabled: false };
  if (watched) {
    const short = `${rewatch ? "Rewatched" : "Watched"}${watchCount && watchCount > 1 ? ` ${watchCount}×` : ""}`;
    return { kind: "options", label: `${short} · Options`, short, disabled: false };
  }
  if (availability.isReleased) return { kind: "mark", label: "Mark watched", short: "Mark seen", disabled: false };
  if (availability.canMarkEarly) return { kind: "early", label: "Watched it early?", short: "Seen early?", disabled: false };
  return { kind: "unavailable", label: availability.stateLabel, short: availability.stateLabel, disabled: true };
}

/** About how wide a letter of the button is, at 16 points. */
const LETTER = 8.1;

/** The whole label where it fits on one line, and otherwise the short one. */
export const fittingLabel = ({ label, short }: Pick<WatchAction, "label" | "short">, room: number, fontScale: number) =>
  label.length * LETTER * fontScale <= room ? label : short;

// ---------- Pictures ----------

type ShowArt = { backdropUrl?: string; posterUrl?: string };

const STILL_ASPECT = 16 / 9;

/**
 * The picture at the top and the ones for the gallery. Where an episode has no still the
 * list falls back on the title's own artwork, which gives nothing away and is no still.
 */
export function episodeArt(
  episode: NormalizedEpisode,
  show: ShowArt,
  details: { stillPath: string | null; stills: readonly ArtImage[] } | null
) {
  const borrowed = !episode.stillUrl || episode.stillUrl === show.backdropUrl || episode.stillUrl === show.posterUrl;
  const ownUrl = borrowed ? undefined : episode.stillUrl;
  const path = tmdbImagePath(ownUrl) ?? (ownUrl ? null : details?.stillPath ?? null);
  const stills = details?.stills ?? [];
  const label = `S${episode.seasonNumber}E${episode.episodeNumber} · ${episode.name ?? `Episode ${episode.episodeNumber}`}`;
  const still: ArtImage | null =
    path ? stills.find((item) => item.id === path) ?? { id: path, kind: "still", path, aspect: STILL_ASPECT, label }
    : ownUrl ? { id: ownUrl, kind: "still", url: ownUrl, aspect: STILL_ASPECT, label }
    : stills[0] ?? null;
  return {
    still,
    /** Small on purpose: this one is only ever shown blurred. */
    blurUrl: still ? smallUrl(still) : null,
    /** Stands in at the top when there is no still. */
    fallbackUrl: show.backdropUrl ?? null,
    gallery: stills.filter((item) => item.id !== still?.id),
  };
}
