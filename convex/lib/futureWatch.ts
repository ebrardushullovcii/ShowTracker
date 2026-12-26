import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { showRefreshVersion } from "./showRefreshVersion";
import { approvalStatus } from "./accessPolicy";

export async function enrolledViewer(ctx: QueryCtx) {
  const configured = process.env.SHOWTRACKER_FUTURE_WATCH_USER_ID?.trim();
  if (!configured) return null;
  const id = ctx.db.normalizeId("users", configured);
  if (!id) return null;
  const user = await ctx.db.get(id);
  if (!user || approvalStatus(user) !== "approved" ||
      await ctx.db.query("accountDeletions").withIndex("by_user", q => q.eq("userId", id)).first()) return null;
  return id;
}

export function futureDay(date: string, now: number) {
  const start = Date.parse(date + "T00:00:00Z");
  // Don't second-guess viewing on release day, including early local midnights.
  return Number.isFinite(start) && new Date(start).toISOString().slice(0, 10) === date &&
    start > now + 14 * 3600_000;
}

// The action checks providers outside the transaction. Run the same checks in
// the committing mutation, including ownership and the identity of the watch.
export async function readConflict(ctx: QueryCtx, userId: Id<"users">, event: Doc<"userScheduleEvents">) {
  if (event.userId !== userId || event.mediaType !== "tv" || event.sourceMediaType !== "tv" ||
      event.matchConfidence !== "direct_id" || !event.sourceMatchesTracked ||
      !event.tmdbId || !event.tvmazeId || event.routeId !== "tmdb:tv:" + event.tmdbId ||
      !Number.isSafeInteger(event.seasonNumber) || event.seasonNumber <= 0 ||
      !Number.isSafeInteger(event.episodeNumber) || event.episodeNumber <= 0 ||
      event.airDate?.slice(0, 10) !== event.date || !futureDay(event.date, Date.now())) return null;
  const watches = await ctx.db.query("watchedEpisodes")
    .withIndex("by_user_show_season_episode", q => q.eq("userId", userId).eq("showId", event.showId)
      .eq("season", event.seasonNumber).eq("episode", event.episodeNumber)).take(2);
  const watch = watches[0];
  if (watches.length !== 1 || !futureDay(event.date, watch.watchedAt) ||
      (watch.confirmedEarlyAt !== undefined && watch.confirmedEarlyAt >= Date.parse(event.date)) ||
      watch.watchHistory?.some(at => !futureDay(event.date, at)) ||
      watch.importMatchMethod === "ordinal") return null;
  const [show, viewer, projection, archives] = await Promise.all([
    ctx.db.get(event.showId), ctx.db.get(event.userShowId), ctx.db.get(event.feedProjectionId),
    ctx.db.query("deferredEpisodeWatches").withIndex("by_user_show",
      q => q.eq("userId", userId).eq("userShowId", event.userShowId)).collect(),
  ]);
  if (!show || show.mediaType !== "tv" || show.tmdbId !== event.tmdbId || show.tvmazeId !== event.tvmazeId ||
      (show.confirmedRelease?.seasonNumber === event.seasonNumber &&
        show.confirmedRelease.episodeNumber === event.episodeNumber && show.confirmedRelease.airTimestamp <= Date.now()) ||
      !viewer || viewer.userId !== userId || viewer.showId !== event.showId ||
      !projection || projection.userId !== userId || projection.showId !== event.showId ||
      projection.userShowId !== viewer._id || archives.some(a => a.restoredWatchId === watch._id)) return null;
  return { show, viewer, watch, key: {
    eventId: event._id, version: showRefreshVersion(show), watchId: watch._id, watchedAt: watch.watchedAt, watchCount: watch.watchCount ?? 1,
    providerEpisodeId: watch.providerEpisodeId ?? null,
    imdbId: show.imdbId ?? null, tvdbId: show.tvdbId ?? null,
    tmdbId: event.tmdbId, tvmazeId: event.tvmazeId, season: event.seasonNumber,
    episode: event.episodeNumber, date: event.date,
  } };
}

export type Conflict = NonNullable<Awaited<ReturnType<typeof readConflict>>>["key"];

// A shared catalogue or an existing timer may still count the postponed
// episode. Only protect a viewer whose entire apparent backlog is pending.
export async function waitingForDeferredWatches(
  ctx: QueryCtx, viewer: Doc<"userShows">, show: Doc<"shows">, total: number | null, now: number
) {
  if (viewer.userId !== process.env.SHOWTRACKER_FUTURE_WATCH_USER_ID?.trim() ||
      !total || !viewer.watchedEpisodesCount || total <= viewer.watchedEpisodesCount) return false;
  const rows = await ctx.db.query("deferredEpisodeWatches")
    .withIndex("by_user_show", q => q.eq("userId", viewer.userId).eq("userShowId", viewer._id)).collect();
  const pending = new Set<string>();
  for (const row of rows) {
    if (row.restoredWatchId || row.tmdbId !== show.tmdbId || row.tvmazeId !== show.tvmazeId ||
        row.watch.showId !== show._id || Date.parse(row.releaseDate + "T00:00:00Z") + 86400000 <= now) continue;
    pending.add(row.watch.season + ":" + row.watch.episode);
  }
  return pending.size >= total - viewer.watchedEpisodesCount;
}
