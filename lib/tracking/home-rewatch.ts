import { isEpisodeAtOrAfter, type EpisodePosition } from "./episode-order";
import {
  buildWatchedEpisodeRanges,
  readWatchedEpisodeRanges,
  watchedEpisodesFromRanges,
} from "./watched-episode-ranges";

// A rewatch the viewer put on Home. An episode belongs to it once it was watched
// since the rewatch started, whatever its lifetime count is. So episodes that were
// rewatched before, or five times, never make the progress wrong.

export type RewatchRow = EpisodePosition & {
  watchedAt: number;
  watchCount?: number;
  watchHistory?: number[];
};

export type SeasonLimit = { season: number; maxEpisode: number };

export type HomeRewatch = {
  startedAt: number;
  from?: EpisodePosition;
  /** The episodes of this rewatch, fixed when it starts (ADR-0077 ranges). */
  targetRanges: string;
  totalCount: number;
  completedCount: number;
  nextEpisode?: EpisodePosition;
  /** 2 for a second watch. Left out when the episodes were not all watched equally often. */
  passNumber?: number;
  /** Kept after the last episode, so undoing it picks the rewatch up again. */
  finishedAt?: number;
};

export type HomeRewatchFields = {
  homeRewatchActive?: boolean;
  homeRewatchActivityAt?: number;
  homeRewatch?: HomeRewatch;
};

export const NO_HOME_REWATCH: HomeRewatchFields = {
  homeRewatchActive: undefined,
  homeRewatchActivityAt: undefined,
  homeRewatch: undefined,
};

/** How long after a rewatch "Show on Home" can still count it as the first one. */
const ANCHOR_WINDOW_MS = 60 * 60_000;

const keyOf = ({ season, episode }: EpisodePosition) => `${season}:${episode}`;

export function lastWatchedAt(row: RewatchRow) {
  return row.watchHistory?.length ? row.watchHistory[row.watchHistory.length - 1] : row.watchedAt;
}

/** The same episode can be stored twice. The row watched last is the one that counts. */
export function newestWatches<T extends RewatchRow>(rows: readonly T[]) {
  const newest = new Map<string, T>();
  for (const row of rows) {
    const other = newest.get(keyOf(row));
    if (!other || lastWatchedAt(row) > lastWatchedAt(other)) newest.set(keyOf(row), row);
  }
  return newest;
}

// ---------- One watch more, one watch less ----------

export function withRewatch(row: RewatchRow, now: number) {
  return {
    watchCount: (row.watchCount ?? 1) + 1,
    watchHistory: [...(row.watchHistory?.length ? row.watchHistory : [row.watchedAt]), now],
    watchedAt: now,
  };
}

/** Null when there is only the one watch: taking that back is unwatching. */
export function withoutLastWatch(row: RewatchRow) {
  const watchCount = row.watchCount ?? 1;
  if (watchCount <= 1) return null;
  // Imports can count more watches than they have dates for. The only date always stays.
  const known = row.watchHistory?.length ? row.watchHistory : [row.watchedAt];
  const watchHistory = known.length > 1 ? known.slice(0, -1) : known;
  return { watchCount: watchCount - 1, watchHistory, watchedAt: watchHistory[watchHistory.length - 1] };
}

// ---------- Progress ----------

export function measureRewatch({ targetRanges, startedAt }: Pick<HomeRewatch, "targetRanges" | "startedAt">, rows: RewatchRow[]) {
  const ranges = readWatchedEpisodeRanges(targetRanges);
  if (!ranges) return null;
  const newest = newestWatches(rows);

  const doneEpisodeKeys: string[] = [];
  const seasons = new Map<number, { season: number; done: number; total: number }>();
  let totalCount = 0;
  let missing = false;
  let activityAt = startedAt;
  // An episode skipped on purpose stays skipped: what is next comes after the last one done.
  let firstPending: EpisodePosition | undefined;
  let pendingAfterDone: EpisodePosition | undefined;
  for (const target of watchedEpisodesFromRanges(ranges)) {
    const key = keyOf(target);
    const row = newest.get(key);
    const at = row && lastWatchedAt(row);
    const season = seasons.get(target.season) ?? { season: target.season, done: 0, total: 0 };
    seasons.set(target.season, season);
    totalCount += 1;
    season.total += 1;
    if (at === undefined) missing = true;
    if (at !== undefined && at >= startedAt) {
      doneEpisodeKeys.push(key);
      season.done += 1;
      activityAt = Math.max(activityAt, at);
      pendingAfterDone = undefined;
    } else {
      firstPending ??= target;
      pendingAfterDone ??= target;
    }
  }
  return {
    doneEpisodeKeys, seasons: Array.from(seasons.values()), totalCount,
    completedCount: doneEpisodeKeys.length, nextEpisode: pendingAfterDone ?? firstPending, activityAt,
    /** An episode of the rewatch is no longer watched at all. */
    missing,
  };
}

/** What the tracking row should say about the rewatch, given the episodes as they are now. */
export function settleHomeRewatch(rewatch: HomeRewatch | undefined, rows: RewatchRow[], now: number): HomeRewatchFields {
  const progress = rewatch && measureRewatch(rewatch, rows);
  if (!rewatch || !progress || progress.missing || !progress.totalCount) return NO_HOME_REWATCH;
  const { completedCount, totalCount, nextEpisode, activityAt } = progress;
  const { nextEpisode: _next, finishedAt, ...kept } = rewatch;
  const finished = completedCount >= totalCount;
  return {
    homeRewatchActive: finished ? undefined : true,
    homeRewatchActivityAt: finished ? undefined : activityAt,
    homeRewatch: {
      ...kept, totalCount, completedCount,
      ...(nextEpisode && { nextEpisode }),
      ...(finished && { finishedAt: finishedAt ?? now }),
    },
  };
}

// The database does not keep the order of an object's fields, so compare them one by one.
const comparable = ({ homeRewatchActive, homeRewatchActivityAt, homeRewatch: r }: HomeRewatchFields) => JSON.stringify([
  homeRewatchActive === true, homeRewatchActivityAt, r && [
    r.startedAt, r.from?.season, r.from?.episode, r.targetRanges, r.totalCount, r.completedCount,
    r.nextEpisode?.season, r.nextEpisode?.episode, r.passNumber, r.finishedAt,
  ],
]);

export const sameHomeRewatch = (a: HomeRewatchFields, b: HomeRewatchFields) => comparable(a) === comparable(b);

export function isPendingInHomeRewatch(fields: HomeRewatchFields, row: RewatchRow) {
  if (fields.homeRewatchActive !== true || !fields.homeRewatch) return false;
  const { targetRanges, startedAt } = fields.homeRewatch;
  return lastWatchedAt(row) < startedAt && !!readWatchedEpisodeRanges(targetRanges)?.some(
    ([season, first, last]) => season === row.season && first <= row.episode && row.episode <= last
  );
}

// ---------- Starting ----------

export type RewatchStart = {
  from?: EpisodePosition;
  /** An episode that was just rewatched. The rewatch starts with that watch. */
  anchor?: EpisodePosition;
  seasonLimits?: SeasonLimit[];
};

/** Only a title with nothing new left to watch. Anything else belongs in the Watchlist itself. */
export function canShowRewatchOnHome({ mediaType, status, remainingEpisodes, active }: {
  mediaType: string; status: string; remainingEpisodes: number | null | undefined; active: boolean | undefined;
}) {
  return mediaType !== "movie" && (status === "watching" || status === "completed") && remainingEpisodes === 0 && !active;
}

/** Null when there would be nothing left to rewatch. */
export function planHomeRewatch({ rows, excluded = [], from, anchor, seasonLimits = [], now }: RewatchStart & {
  /** The viewer's episodes within the title's known bounds. */
  rows: RewatchRow[];
  /** Split halves that only repeat another episode, and watches from before the release. */
  excluded?: EpisodePosition[];
  now: number;
}): HomeRewatchFields | null {
  const first = from ?? anchor;
  const without = new Set(excluded.map(keyOf));
  const listed = new Set(seasonLimits.map((limit) => limit.season));
  const limits = new Map(seasonLimits.filter((limit) => limit.maxEpisode > 0).map((limit) => [limit.season, limit.maxEpisode]));
  // A season counted on from the one before (E13 to E24) has a size that says nothing about its numbers.
  const candidates = rows.filter((row) => row.season > 0 && !without.has(keyOf(row)));
  const startsWithinLimit = new Set(candidates.filter((row) => row.episode <= (limits.get(row.season) ?? 0)).map((row) => row.season));

  const targets = new Map<string, EpisodePosition>();
  for (const row of candidates) {
    const { season, episode } = row;
    if (first && !isEpisodeAtOrAfter(row, first)) continue;
    // A season the page does not list could never be ticked off.
    if (listed.size && !listed.has(season)) continue;
    if (startsWithinLimit.has(season) && episode > limits.get(season)!) continue;
    targets.set(keyOf(row), { season, episode });
  }
  if (!targets.size) return null;

  const inRun = rows.filter((row) => targets.has(keyOf(row)));
  const anchorAt = anchor && Math.max(...rows.filter((row) => keyOf(row) === keyOf(anchor) && (row.watchCount ?? 1) > 1).map(lastWatchedAt));
  const startedAt = anchorAt !== undefined && anchorAt <= now && now - anchorAt <= ANCHOR_WINDOW_MS
    ? anchorAt
    // Nothing that was already watched may count, not even from this very millisecond.
    : inRun.some((row) => lastWatchedAt(row) === now) ? now + 1 : now;

  const earlier = new Set(inRun.map((row) => {
    const count = row.watchCount ?? 1;
    return lastWatchedAt(row) >= startedAt && count > 1 ? count - 1 : count;
  }));
  const fields = settleHomeRewatch({
    startedAt,
    ...(from && { from: { season: from.season, episode: from.episode } }),
    ...(!from && anchor && { from: { season: anchor.season, episode: anchor.episode } }),
    targetRanges: buildWatchedEpisodeRanges(Array.from(targets.values())),
    totalCount: targets.size,
    completedCount: 0,
    ...(earlier.size === 1 && { passNumber: Array.from(earlier)[0] + 1 }),
  }, rows, now);
  return fields.homeRewatchActive ? fields : null;
}

// ---------- On screen ----------

export function rewatchPassLabel(passNumber: number | null | undefined) {
  if (!passNumber || passNumber < 2) return "Rewatching";
  const tens = passNumber % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][passNumber % 10] ?? "th";
  return `${passNumber}${suffix} watch`;
}

export type EpisodeRewatchState = "pending" | "done";

export type RewatchRun = {
  startedAt: number;
  passNumber: number | null;
  next: EpisodePosition | null;
  completedCount: number;
  totalCount: number;
  seasons: Map<number, { done: number; total: number }>;
  states: Map<string, EpisodeRewatchState>;
  /** In viewing order. */
  targets: EpisodePosition[];
  /** The last episode is done while earlier ones were skipped. */
  canFinish: boolean;
};

export function readRewatchRun(progress: {
  startedAt: number; passNumber: number | null; nextEpisode: EpisodePosition | null; targetRanges: string;
  completedCount: number; totalCount: number; doneEpisodeKeys: string[];
  seasons: { season: number; done: number; total: number }[];
}): RewatchRun {
  const done = new Set(progress.doneEpisodeKeys);
  const targets = Array.from(watchedEpisodesFromRanges(readWatchedEpisodeRanges(progress.targetRanges) ?? []));
  const last = targets[targets.length - 1];
  return {
    startedAt: progress.startedAt,
    passNumber: progress.passNumber,
    next: progress.nextEpisode,
    completedCount: progress.completedCount,
    totalCount: progress.totalCount,
    seasons: new Map(progress.seasons.map(({ season, ...counts }) => [season, counts])),
    states: new Map(targets.map((target) => [keyOf(target), done.has(keyOf(target)) ? "done" : "pending"])),
    targets,
    canFinish: !!last && done.has(keyOf(last)) && progress.completedCount < progress.totalCount,
  };
}

/**
 * Episodes of the rewatch skipped between the last one done and this one. Anything skipped
 * before that was skipped on purpose, and is not asked about again.
 */
export function skippedInRewatch(run: RewatchRun, target: EpisodePosition, isSaving: (key: string) => boolean = () => false) {
  const before = run.targets.filter((entry) => keyOf(entry) !== keyOf(target) && isEpisodeAtOrAfter(target, entry));
  // One that is being saved right now is as good as done.
  const isDone = (entry: EpisodePosition) => run.states.get(keyOf(entry)) === "done" || isSaving(keyOf(entry));
  return before.slice(before.map(isDone).lastIndexOf(true) + 1);
}

/** How many watched episodes a rewatch from here would take in. */
export function countRewatchScope({ from, seasons, excluded }: {
  from: EpisodePosition;
  /** `keys` where the season's episodes are loaded, and otherwise only how many were watched. */
  seasons: { season: number; keys?: Iterable<string>; watchedCount: number; maxEpisode?: number }[];
  excluded: ReadonlySet<string>;
}) {
  let count = 0;
  for (const { season, keys, watchedCount, maxEpisode } of seasons) {
    if (season < 1 || season < from.season) continue;
    if (!keys) {
      count += watchedCount;
      continue;
    }
    const numbers = Array.from(keys).filter((key) => !excluded.has(key)).map((key) => Number(key.split(":")[1]));
    const limited = !!maxEpisode && numbers.some((episode) => episode <= maxEpisode);
    count += numbers.filter((episode) =>
      isEpisodeAtOrAfter({ season, episode }, from) && (!limited || episode <= maxEpisode!)).length;
  }
  return count;
}

/** The loaded seasons without a gap around one of them, so the next card is the next episode. */
export function seasonsAround<T extends { seasonNumber: number; episodes?: unknown[] }>(seasons: readonly T[], seasonNumber: number) {
  const ordered = seasons.filter((season) => season.seasonNumber > 0).sort((a, b) => a.seasonNumber - b.seasonNumber);
  const at = ordered.findIndex((season) => season.seasonNumber === seasonNumber);
  if (at < 0 || !ordered[at].episodes) return null;
  let first = at;
  let last = at;
  while (first > 0 && ordered[first - 1].episodes) first -= 1;
  while (last < ordered.length - 1 && ordered[last + 1].episodes) last += 1;
  return ordered.slice(first, last + 1);
}
