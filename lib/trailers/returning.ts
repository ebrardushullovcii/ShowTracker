import type { TrackedTitle } from "./candidates";
import { trailerNameSeason, type TrailerVideoSource } from "./pick";
import type { TrailerFeedItem } from "./types";

// New-season trailers for shows the viewer already watches. A library holds
// hundreds of shows and only a handful have one at any time, so this never goes
// through all of them: it looks at the few that have something new coming, a
// few per visit, and remembers on the device which ones had nothing.

/** Older than this and a season trailer is no longer news. */
export const FRESH_TRAILER_DAYS = 90;
/** A season that premiered longer ago than this is not new any more. */
const NEW_SEASON_DAYS = 120;
/** A break this long between episodes makes the next block a return. */
const BREAK_DAYS = 45;
/** Shows looked at per visit. Each costs one request, and one more if it is returning. */
const CHECKS_PER_VISIT = 12;
/** Of those, at most this many that are already known to have one. The feed shows few at a time. */
const KNOWN_PER_VISIT = 4;
const CHECKS_AT_ONCE = 3;
/** How long "nothing new" is believed. */
const RECHECK_DAYS = 5;

export const RETURNING_STORAGE_KEY = "showtracker.trailers.returning.v1";
const MEMO_LIMIT = 120;
const DAY_MS = 86_400_000;

export type ReturningRow = TrackedTitle & { lastWatchedAt?: number | null };
export type ReturningMemo = Map<number, { day: number; hit: boolean }>;

export type SeasonFacts = {
  seasons?: { season_number: number; air_date?: string | null; episode_count?: number | null }[];
  last_episode_to_air?: { air_date?: string | null; season_number?: number } | null;
  next_episode_to_air?: { air_date?: string | null; season_number?: number } | null;
};

/** What is coming: which seasons to look for a trailer in, and when each starts. */
export type Returning = { kind: "season" | "episodes"; seasons: { number: number; airs?: string }[] };

const time = (date?: string | null) => (date ? Date.parse(date) : NaN);

/** The season a viewer who has seen `watched` episodes can look forward to, if there is one. */
export function whatReturns(show: SeasonFacts, watched: number, nowMs: number): Returning | null {
  const seasons = (show.seasons ?? [])
    .filter((season) => season.season_number > 0)
    .sort((a, b) => a.season_number - b.season_number);
  let before = 0;
  const unseen: Returning["seasons"] = [];
  for (const season of seasons) {
    const premiere = time(season.air_date);
    const recent = Number.isNaN(premiere) || premiere >= nowMs - NEW_SEASON_DAYS * DAY_MS;
    if (season.season_number > 1 && watched <= before && recent) {
      unseen.push({ number: season.season_number, airs: season.air_date ?? undefined });
    }
    before += season.episode_count ?? 0;
  }
  // The furthest one can be a placeholder without a trailer. Look at the one before it too.
  if (unseen.length) return { kind: "season", seasons: unseen.slice(-2).reverse() };

  // Many anime are listed as one long season that comes back in blocks.
  const next = show.next_episode_to_air;
  const gap = time(next?.air_date) - time(show.last_episode_to_air?.air_date);
  if (next?.season_number && time(next.air_date) >= nowMs - DAY_MS && gap > BREAK_DAYS * DAY_MS) {
    return { kind: "episodes", seasons: [{ number: next.season_number, airs: next.air_date ?? undefined }] };
  }
  return null;
}

/** Only what was published in the last few months. */
export function freshVideos<Video extends TrailerVideoSource>(videos: readonly Video[] | null | undefined, nowMs: number) {
  return (videos ?? []).filter((video) => time(video.published_at) >= nowMs - FRESH_TRAILER_DAYS * DAY_MS);
}

/**
 * The new season's number when that is certain, otherwise nothing. In a block of
 * episodes the trailer's own count is right ("Season 3" of a show listed as one
 * long season), unless it is the season the viewer is already in: then it is
 * its second half.
 */
export function returningSeason(kind: Returning["kind"], season: number, videoName: string) {
  if (kind === "season") return season;
  const named = trailerNameSeason(videoName);
  return named !== null && named !== season ? named : undefined;
}

export function decodeReturning(text: string | null | undefined, today: number): ReturningMemo {
  const memo: ReturningMemo = new Map();
  for (const part of (text ?? "").split(",")) {
    const match = /^(\d{1,10})\.([0-9a-z]{1,6})\.([hn])$/.exec(part);
    if (!match) continue;
    const day = Number.parseInt(match[2], 36);
    const hit = match[3] === "h";
    if (day > today || today - day > (hit ? FRESH_TRAILER_DAYS : RECHECK_DAYS)) continue;
    memo.set(Number(match[1]), { day, hit });
  }
  return memo;
}

export function encodeReturning(memo: ReturningMemo) {
  return [...memo]
    .sort(([, a], [, b]) => Number(b.hit) - Number(a.hit) || b.day - a.day)
    .slice(0, MEMO_LIMIT)
    .map(([id, { day, hit }]) => `${id}.${day.toString(36)}.${hit ? "h" : "n"}`)
    .join(",");
}

/**
 * Library shows worth looking at, likeliest first. Two signs, both cheap: the
 * library itself counts more episodes than were watched, or the show is on the
 * list of returning shows with episodes ahead. Only shows being watched or
 * finished count; dropped and paused ones were left on purpose.
 */
export function returningCandidates(rows: readonly ReturningRow[], ahead: ReadonlySet<number>): ReturningRow[] {
  const likely = (row: ReturningRow) => {
    const unwatched = row.totalEpisodes !== null && row.totalEpisodes > row.watchedEpisodesCount;
    return (ahead.has(row.tmdbId!) ? 2 : 0) + (unwatched ? 1 : 0);
  };
  return rows
    .filter(
      (row) =>
        row.mediaType !== "movie" &&
        row.tmdbId !== null &&
        row.watchedEpisodesCount > 0 &&
        (row.status === "watching" || row.status === "completed") &&
        likely(row) > 0
    )
    .sort((a, b) => likely(b) - likely(a) || (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0));
}

export type ReturningShows = {
  /** Trailers found, ready to play, in the order they were found. */
  ready: TrailerFeedItem[];
  /** Brings back one trailer an earlier visit found. */
  recall(): Promise<void>;
  /** Looks at the next few shows. Runs once per visit, however often it is called. */
  search(): Promise<void>;
};

export function createReturningShows(options: {
  rows: readonly ReturningRow[];
  memo: ReturningMemo;
  /** Titles shown recently. */
  seen: ReadonlySet<string>;
  today: number;
  loadAhead: () => Promise<ReadonlySet<number>>;
  /** Undefined means filtered out, so a later visit can still check for a trailer. */
  load: (row: ReturningRow) => Promise<TrailerFeedItem | null | undefined>;
  remember: (memo: ReturningMemo) => void;
}): ReturningShows {
  const { memo, seen, today, load, remember } = options;
  const ready: TrailerFeedItem[] = [];
  const looked = new Set<number>();
  let searching: Promise<void> | null = null;
  const fresh = (row: ReturningRow) => !looked.has(row.tmdbId!) && !seen.has(`tv:${row.tmdbId}`);

  const look = async (row: ReturningRow) => {
    looked.add(row.tmdbId!);
    try {
      const item = await load(row);
      if (item === undefined) return;
      if (item) ready.push(item);
      memo.set(row.tmdbId!, { day: today, hit: !!item });
    } catch {
      // Not an answer. It is asked again next time.
    }
  };

  return {
    ready,
    async recall() {
      const row = options.rows.find((entry) => entry.tmdbId !== null && memo.get(entry.tmdbId)?.hit && fresh(entry));
      if (row && returningCandidates([row], new Set([row.tmdbId!])).length) await look(row);
    },
    search() {
      searching ??= (async () => {
        const ahead = await options.loadAhead().catch(() => new Set<number>());
        const hits = [...memo].flatMap(([id, entry]) => (entry.hit ? [id] : []));
        const rows = returningCandidates(options.rows, new Set([...ahead, ...hits])).filter(fresh);
        const known = rows.filter((row) => memo.get(row.tmdbId!)?.hit).slice(0, KNOWN_PER_VISIT);
        const unknown = rows.filter((row) => !memo.has(row.tmdbId!));
        const queue = [...known, ...unknown].slice(0, CHECKS_PER_VISIT);
        await Promise.all(
          Array.from({ length: CHECKS_AT_ONCE }, async () => {
            for (let row = queue.shift(); row; row = queue.shift()) await look(row);
          })
        );
        remember(memo);
      })();
      return searching;
    },
  };
}
