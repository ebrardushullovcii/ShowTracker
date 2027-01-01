import type { OptimisticLocalStore } from "convex/browser";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import { resolveManualTrackingStatus } from "./initial-status";

// What a change to a title looks like before the server has answered, wherever
// that title is on screen. Convex takes these back by itself, once the answer is
// in or when saving failed.

type StatusChange = FunctionArgs<typeof api.shows.setWatchlistStatus>;
type Title = StatusChange["show"];
export type Tracking = FunctionReturnType<typeof api.shows.getUserShowTracking>;
/** Watched episodes by season. */
export type Progress = FunctionReturnType<typeof api.shows.getWatchedSeasonProgress>;
type TrackedRow = FunctionReturnType<typeof api.shows.getTrackedIds>[number];

const IDS = ["tmdbId", "anilistId", "malId", "tvmazeId"] as const;

/** A title's own page asks by its ids alone. */
function isSameTitle(title: Title, other: Partial<Record<(typeof IDS)[number], number | null>> & { mediaType?: string }) {
  const sameKind = other.mediaType === undefined || other.mediaType === title.mediaType;
  return sameKind && IDS.some((id) => typeof title[id] === "number" && title[id] === other[id]);
}

function change(
  store: OptimisticLocalStore,
  title: Title,
  tracking: (current: Tracking) => Tracking,
  row?: (current: TrackedRow | undefined) => TrackedRow | null
) {
  for (const { args, value } of store.getAllQueries(api.shows.getUserShowTracking)) {
    if (value && isSameTitle(title, args)) store.setQuery(api.shows.getUserShowTracking, args, tracking(value));
  }
  if (!row) return;
  for (const { args, value: rows } of store.getAllQueries(api.shows.getTrackedIds)) {
    if (!rows) continue;
    const at = rows.findIndex((entry) => isSameTitle(title, entry));
    const next = row(rows[at]);
    const changed = at < 0 ? (next ? [...rows, next] : rows) : rows.flatMap((entry, index) => (index === at ? (next ? [next] : []) : [entry]));
    store.setQuery(api.shows.getTrackedIds, args, changed);
  }
}

export function showStatus(store: OptimisticLocalStore, { show, status, watchingWithOthers, watchingWithNames }: StatusChange) {
  const together = status === "watching" && watchingWithOthers === true;
  const saved = (watched: number) => resolveManualTrackingStatus(status, show.mediaType, watched, together);
  change(
    store,
    show,
    (current) =>
      ({
        ...current,
        inWatchlist: true,
        status: saved(current.watchedEpisodes),
        watchingWithOthers: together,
        watchingWithNames: together ? (watchingWithNames ?? []) : [],
        homeRewatchActive: current.homeRewatchActive && (status === "watching" || status === "completed"),
      }) as Tracking,
    (current) =>
      current
        ? { ...current, status: saved(current.watchedEpisodesCount) }
        : {
            mediaType: show.mediaType,
            tmdbId: show.tmdbId ?? null,
            anilistId: show.anilistId ?? null,
            status: saved(0),
            watchedEpisodesCount: 0,
            totalEpisodes: show.totalEpisodes ?? null,
            title: show.title,
            year: Number(show.firstAired?.slice(0, 4)) || null,
            lastWatchedAt: Date.now(),
          }
  );
}

function setProgress(store: OptimisticLocalStore, title: Title, progress: Progress) {
  for (const { args, value } of store.getAllQueries(api.shows.getWatchedSeasonProgress)) {
    if (value && isSameTitle(title, args)) store.setQuery(api.shows.getWatchedSeasonProgress, args, progress);
  }
}

export function showRemoved(store: OptimisticLocalStore, show: Title) {
  setProgress(store, show, []);
  change(
    store,
    show,
    (current) =>
      ({ ...current, inWatchlist: false, status: null, watchedEpisodes: 0, watchingWithOthers: false, watchingWithNames: [] }) as Tracking,
    () => null
  );
}

/** The other lists hear of it from the server. */
export function showRestored(store: OptimisticLocalStore, show: Title, before: { tracking?: Tracking; progress?: Progress }) {
  const { tracking, progress } = before;
  if (tracking) change(store, show, () => tracking);
  if (progress) setProgress(store, show, progress);
}

export function showFavorite(store: OptimisticLocalStore, show: Title, isFavorite: boolean) {
  change(store, show, (current) => ({ ...current, isFavorite }));
}
