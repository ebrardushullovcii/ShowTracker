import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { writeScheduleCacheBucket } from "./scheduleCacheIndex";
import { ScheduleCacheWriter } from "./scheduleCacheWriter";
import { episodeAirtimeMs, normalizeWatchlistTimeZone, watchlistLocalDate } from "../../lib/tracking/watchlist-episode-timing";
import { readWatchedEpisodeRanges } from "../../lib/tracking/watched-episode-ranges";
import { DEXTER_FINALE, THREE_BODY_PROBLEM } from "../../lib/api/reviewed-tv";
import { announcedGap, currentWindow, listedKeys, movedListing, postponedRows, siblingsOut } from "./episodeListings";
import { heldPositions, isUnlistedRow, type ListingState } from "../../lib/tracking/release-matching";

type Slot = { season: number; episode: number; at: number; broadcastDay?: string };
type CachedEpisode = { showId?: string; episode?: { seasonNumber: number; episodeNumber: number; airDate?: string; name?: string } };

function isFinaleSeries(show: Doc<"shows">) {
  const d = DEXTER_FINALE;
  return show.mediaType === "tv" && show.tmdbId === d.tmdbId &&
    show.tvmazeId === d.tvmazeId && show.imdbId === d.imdbId;
}

// The common import can publish the corrected time before a viewer's
// projected event is replaced. That old future event cannot undo it.
function staleFinaleProjection(show: Doc<"shows">, row: Doc<"userScheduleEvents">) {
  return row.seasonNumber === 2 && row.episodeNumber === 10 && isFinaleSeries(show) &&
    show.releasedEpisodes === 20 && show.totalEpisodes === 20 && !show.timedReleaseAt &&
    row.airtimeMs != null && row.airtimeMs > Date.now();
}

// The shared calendar is the evidence that a fresh import accepted
// the streaming listing. Neither a client nor an old projection can
// enable the earlier date on its own.
export async function hasStreamingFinale(ctx: QueryCtx, show: Doc<"shows">) {
  const d = DEXTER_FINALE;
  if (!isFinaleSeries(show) || show.totalEpisodes !== 20) return false;
  const at = show.streamingRelease?.at ?? d.at;
  const date = new Date(at).toISOString().slice(0, 10);
  const rows = await ctx.db.query("scheduleCache").withIndex("by_date_type",
    q => q.eq("date", date).eq("mediaType", "tv")).take(2);
  if (rows.length !== 1) return false;
  try {
    const entries: CachedEpisode[] = JSON.parse(rows[0].episodes);
    const matching = entries.filter(r => r?.showId === "tvmaze:" + d.tvmazeId &&
      r.episode?.seasonNumber === 2 && r.episode.episodeNumber === 10);
    return matching.length === 1 && matching[0].episode?.name === d.name &&
      episodeAirtimeMs(matching[0].episode.airDate) === at;
  } catch { return false; }
}

export function activePostponements(show: Doc<"shows">, now = Date.now()) {
  return show.postponedEpisodes?.filter(row => row.date > now) ?? [];
}

// Rows of an announced batch that are not out yet, in every numbering the
// viewer's own episode list could use for them.
function listingSlots(show: Doc<"shows">, now = Date.now()): Slot[] {
  const held = heldPositions(currentWindow(show), now, show.releasedEpisodes);
  const gap = announcedGap(show, now);
  if (!gap) return held;
  const { until, entries } = gap;
  return [...held, ...entries.filter(e => !held.some(h => h.season === e.season && h.episode === e.episode))
    .map(({ season, episode }) => ({ season, episode, at: until }))];
}

// Require membership in the dated set, not a numerical episode offset:
// episode 3 can be postponed even while episodes 4–6 have aired. A complete
// matching season summary is only evidence for the individual viewer.
export function earlyCreditThreshold(
  show: Doc<"shows">, season: number, episode: number, at: number,
  slots: Slot[], sizes?: number[], dated?: number[],
) {
  if (listingSlots(show).some(s => s.season === season && s.episode === episode)) return undefined;
  if (season !== show.totalSeasons || show.timedReleaseAt === at || !dated?.includes(episode) ||
      activePostponements(show).some(p => p.season === season && p.episode === episode) ||
      !Number.isSafeInteger(episode) || episode < 1 ||
      !Number.isSafeInteger(season) || season < 1) return undefined;
  if (!sizes || sizes.length !== show.totalSeasons || !sizes[season - 1] || episode > sizes[season - 1] ||
      sizes.some(n => !Number.isSafeInteger(n) || n < 1) ||
      dated.length > sizes[season - 1] ||
      dated.some(n => !Number.isSafeInteger(n) || n < 1 || n > dated.length) ||
      new Set(dated).size !== dated.length ||
      sizes.reduce((total, n) => total + n, 0) !== show.totalEpisodes) return undefined;
  // Each remaining dated episode needs its own verified pending time.
  // Back-to-back broadcasts do not need to start at the same instant.
  const upcoming = new Set(slots.filter(s => s.season === season && s.at > Date.now() &&
    Math.abs(s.at - at) < 30 * 3600000).map(s => s.episode));
  if (dated.some(n => n >= episode && !upcoming.has(n)) ||
      slots.some(s => s.season === season && s.episode > dated.length && s.at <= Date.now()) ||
      (show.partialSeasonRelease?.season === season &&
        show.partialSeasonRelease.episodes.some(n => !dated.includes(n)))) return undefined;
  // A date-only import may arrive after confirmation. Keep the threshold
  // until the shared total catches up, unless the date is withdrawn.
  return sizes.slice(0, season - 1).reduce((total, n) => total + n, dated.length);
}

export function effectiveEarlyAt(
  entry: Doc<"watchedEpisodes">, viewer: Doc<"userShows"> | null,
) {
  // A release can be withdrawn after a normal watch, too. The display
  // hold then belongs to the viewer, with no change to the original mark.
  const hold = viewer && viewer.showId === entry.showId && viewer.userId === entry.userId
    ? viewer.earlyWatches?.find(s => s.season === entry.season && s.episode === entry.episode) : undefined;
  return hold?.at ?? entry.confirmedEarlyAt;
}

// At UTC midnight the date can still be yesterday as far west as UTC−12.
// Keep the date marker through that window, even across a tracking refresh.
export const LAST_LOCAL_MIDNIGHT_MS = 12 * 3600000;

export function mayBulkUnwatch(
  entry: Doc<"watchedEpisodes">, viewer: Doc<"userShows"> | null, timeZone?: string,
) {
  const at = effectiveEarlyAt(entry, viewer);
  if (at === undefined) return true;
  const now = Date.now();
  if (at > now) return false;
  if (now >= at + LAST_LOCAL_MIDNIGHT_MS || !viewer?.earlyWatches?.some(s =>
    s.dateOnly && s.season === entry.season && s.episode === entry.episode && s.at === at)) return true;
  // Older clients supply no location. A single explicit Undo still works.
  return !!timeZone && watchlistLocalDate(now, normalizeWatchlistTimeZone(timeZone)) >= new Date(at).toISOString().slice(0, 10);
}

// Only a proved alias that still has a stored mark is excluded. Unwatch,
// clear and Undo keep using the actual episode records.
export function watchedAliases(viewer: Pick<Doc<"userShows">, "splitEpisodeAliases" | "watchedEpisodeRanges">) {
  if (!viewer.splitEpisodeAliases?.length) return [];
  const ranges = readWatchedEpisodeRanges(viewer.watchedEpisodeRanges);
  return viewer.splitEpisodeAliases.filter(key =>
    ranges?.some(([season, from, to]) => key.season === season && from <= key.episode && key.episode <= to));
}

// The watch itself is real. Until airtime it cannot take the place of an
// older unwatched episode, nor increase the shared worker's release count.
export function releasedWatchCount(
  viewer: Pick<Doc<"userShows">, "watchedEpisodesCount" | "earlyWatches" | "watchedEpisodeRanges" | "splitEpisodeAliases">,
  now = Date.now(),
  released?: number,
) {
  // The dated catalogue can already include a future network listing.
  // Subtracting the mark in that case would show a phantom unwatched item.
  const early = viewer.earlyWatches?.filter(slot =>
    (slot.at > now || (slot.dateOnly && released !== undefined && slot.position !== undefined && slot.position > released)) &&
    (slot.position === undefined || released === undefined || slot.position > released)).length ?? 0;
  return Math.max(0, Math.floor(viewer.watchedEpisodesCount ?? 0) - early - watchedAliases(viewer).length);
}

function bucketSlots(bucket: Doc<"scheduleCache">, tvmazeId: number): Slot[] {
  const result: Slot[] = [];
  try {
    const entries: CachedEpisode[] = JSON.parse(bucket.episodes);
    for (const entry of entries) {
      if (entry?.showId !== "tvmaze:" + tvmazeId) continue;
      const e = entry.episode;
      const at = episodeAirtimeMs(e?.airDate);
      if (!e || at === null || new Date(at).toISOString().slice(0, 10) !== bucket.date ||
          !Number.isSafeInteger(e.seasonNumber) || !Number.isSafeInteger(e.episodeNumber) ||
          e.seasonNumber < 1 || e.episodeNumber < 1) continue;
      result.push({ season: e.seasonNumber, episode: e.episodeNumber, at });
    }
  } catch { return []; }
  return result;
}

export async function timedSlots(ctx: QueryCtx, show: Doc<"shows">): Promise<Slot[]> {
  if (!show.tvmazeId || !show.timedReleaseAt) return [];
  const date = new Date(show.timedReleaseAt).toISOString().slice(0, 10);
  const buckets = await ctx.db.query("scheduleCache").withIndex("by_date_type", q =>
    q.eq("date", date).eq("mediaType", "tv")).take(2);
  if (buckets.length !== 1) return [];
  // Calendar storage can sort by a string key (1, 10, 2, ...).
  const slots = bucketSlots(buckets[0], show.tvmazeId)
    .filter(s => s.at === show.timedReleaseAt).sort((a, b) => a.episode - b.episode);
  if (slots.length !== (show.timedReleaseCount ?? 1)) return [];
  if (show.timedReleaseCount === undefined) return slots;
  // A verified full drop can shrink when individual episodes move. Only
  // retain distinct positions from the originally announced final season.
  const size = (show.totalEpisodes ?? 0) - (show.releasedEpisodes ?? 0);
  return slots.every((slot, i) => slot.season === slots[0].season && slot.episode <= size &&
    (!i || slot.episode > slots[i - 1].episode)) ? slots : [];
}

export async function pendingAirtimes(ctx: QueryCtx, show: Doc<"shows">): Promise<Slot[]> {
  const now = Date.now();
  if (!show.tvmazeId) return [];
  const armed = show.timedReleaseAt && show.timedReleaseAt > now ? await timedSlots(ctx, show) : [];
  // A viewer's midnight can precede UTC midnight. Include tomorrow's
  // listings and their overnight tail, even if another slot is armed.
  const today = new Date(now).toISOString().slice(0, 10);
  const until = Date.parse(today) + 54 * 3600000;
  const end = new Date(until).toISOString().slice(0, 10);
  const buckets = await ctx.db.query("scheduleCache").withIndex("by_type_date", q =>
    q.eq("mediaType", "tv").gte("date", today).lte("date", end)).take(4);
  if (buckets.length > 3 || new Set(buckets.map(b => b.date)).size !== buckets.length) return armed;
  const times = new Map<string, Slot | null>();
  for (const bucket of buckets) {
    for (const s of bucketSlots(bucket, show.tvmazeId)) {
      const key = s.season + ":" + s.episode;
      times.set(key, times.has(key) ? null : s);
    }
  }
  for (const slot of armed) times.set(slot.season + ":" + slot.episode, slot);
  return Array.from(times.values()).filter((s): s is Slot => s !== null && s.at > now && s.at < until)
    .sort((a, b) => a.at - b.at || a.season - b.season || a.episode - b.episode);
}

// The two calendar paths can independently bring a title back to Home.
// Retract exactly the superseded coordinates and timestamp atomically.
// A future listing, other airings and every viewer's history stay intact.
export async function retractSlots(
  ctx: MutationCtx, show: Doc<"shows">, moved: Slot[],
  delays: NonNullable<Doc<"shows">["postponedEpisodes"]>,
) {
  const at = moved[0].at;
  const date = new Date(at).toISOString().slice(0, 10);
  const keys = new Set(moved.map(s => s.season + ":" + s.episode));
  const ids = new Set(["tvmaze:" + show.tvmazeId, "tmdb:tv:" + show.tmdbId, "tmdb:" + show.tmdbId]);
  const bucket = await ctx.db.query("scheduleCache").withIndex("by_date_type",
    q => q.eq("date", date).eq("mediaType", "tv")).unique();
  if (!bucket) throw new Error("The episode calendar changed while updating the timer.");
  const entries: CachedEpisode[] = JSON.parse(bucket.episodes);
  const kept = entries.filter(row => {
    const e = row?.episode;
    return !e || !row.showId || !ids.has(row.showId) || !keys.has(e.seasonNumber + ":" + e.episodeNumber) ||
      (e.airDate !== date && episodeAirtimeMs(e.airDate) !== at);
  });
  await writeScheduleCacheBucket(ctx, bucket._id, {
    date, mediaType: "tv", episodes: JSON.stringify(kept), lastUpdated: Date.now(),
  });
  const events = await ctx.db.query("userScheduleEvents").withIndex("by_show_date",
    q => q.eq("showId", show._id).eq("date", date)).collect();
  for (const row of events) {
    if (row.mediaType === "tv" && keys.has(row.seasonNumber + ":" + row.episodeNumber) &&
        (row.airtimeMs === at || row.airDate === date)) await ctx.db.delete(row._id);
  }
  await retimeEarlyWatches(ctx, show._id, moved.map(slot => ({
    ...slot, next: delays.find(d => d.season === slot.season && d.episode === slot.episode)!.date,
    dateOnly: show.tmdbId === DEXTER_FINALE.tmdbId && show.tvmazeId === DEXTER_FINALE.tvmazeId &&
      show.imdbId === DEXTER_FINALE.imdbId && slot.season === 2 && slot.episode === 10,
  })));
}

// A date-only announcement has no slot to retract. Remove its rows from the
// announced day, in every numbering, and leave the later date alone. An exact
// time can be on the UTC day before or after the announced one.
export async function retractListing(
  ctx: MutationCtx, show: Doc<"shows">, window: ListingState, moved = listedKeys(window),
) {
  const keys = new Set(moved);
  const ids = new Set(["tvmaze:" + show.tvmazeId, "tmdb:tv:" + show.tmdbId, "tmdb:" + show.tmdbId]);
  for (const date of new Set([...window.targets.map(t => t.day),
    ...window.group.episodes.flatMap(e => [e.day, new Date(e.availableAt).toISOString().slice(0, 10)])])) {
    const bucket = await ctx.db.query("scheduleCache").withIndex("by_date_type",
      q => q.eq("date", date).eq("mediaType", "tv")).unique();
    if (!bucket) continue;
    const entries: CachedEpisode[] = JSON.parse(bucket.episodes);
    const kept = entries.filter(row => !row?.episode || !row.showId || !ids.has(row.showId) ||
      !keys.has(row.episode.seasonNumber + ":" + row.episode.episodeNumber));
    if (kept.length !== entries.length) await writeScheduleCacheBucket(ctx, bucket._id, {
      date, mediaType: "tv", episodes: JSON.stringify(kept), lastUpdated: Date.now(),
    });
  }
}

// Keep an existing early mark recoverable at its original confirmation
// time. Only its per-viewer progress hold moves with the listing.
export async function retimeEarlyWatches(
  ctx: MutationCtx, showId: Id<"shows">, changes: (Slot & { next: number; dateOnly?: boolean })[],
) {
  if (!changes.length) return;
  const holders = await ctx.db.query("userShows").withIndex("by_showId", q => q.eq("showId", showId)).collect();
  const restored = changes.some(change => change.next <= Date.now());
  for (const holder of holders) {
    if (restored) {
      // A retraction also removed projected events. Use the corrected
      // calendar until the next complete projection is ready.
      const feed = await ctx.db.query("feedProjections").withIndex("by_userShow",
        q => q.eq("userShowId", holder._id)).unique();
      if (feed) await ctx.db.patch(feed._id, { scheduleProjectionUpdatedAt: Date.now() });
    }
    if (!holder.earlyWatches?.length) continue;
    const revised = holder.earlyWatches.map(w => {
      const change = changes.find(d => d.season === w.season && d.episode === w.episode && d.at === w.at);
      return change ? { season: w.season, episode: w.episode, at: change.next,
        ...(change.dateOnly && { dateOnly: true as const, position: 20 }) } : w;
    });
    if (revised.some((w, i) => w !== holder.earlyWatches![i])) {
      await ctx.db.patch(holder._id, { earlyWatches: revised });
    }
  }
}

// A provider can move the episode more than once before reverting it.
// The first postponed date may no longer be the one in the calendar.
// On a verified reversal, discard future copies of just that coordinate.
// Keep other providers, other episodes and past airings intact.
export async function pruneReversedPostponements(
  ctx: MutationCtx, cache: ScheduleCacheWriter, show: Doc<"shows">,
  reversed: { season: number; episode: number; date: number }[],
) {
  if (!reversed.length || !show.tmdbId || !show.tvmazeId) return 0;
  const routes = new Set(["tvmaze:" + show.tvmazeId, "tmdb:tv:" + show.tmdbId, "tmdb:" + show.tmdbId]);
  const keys = new Set(reversed.map(p => p.season + ":" + p.episode));
  const now = Date.now();
  const dateOf = (stamp: number) => new Date(stamp).toISOString().slice(0, 10);
  const today = dateOf(now);
  const obsolete = (day: string, season: number, episode: number, airDate?: string) =>
    keys.has(season + ":" + episode) && (day > today || (episodeAirtimeMs(airDate) ?? 0) > now);
  // Same indexed lookahead as the nightly worker, plus the overnight
  // tail. A provider typo may put the original hold outside this window.
  const end = dateOf(now + 121 * 86400000);
  const buckets = await cache.readRange("tv", today, end, row => routes.has(row.showId));
  const extra = new Set(reversed.flatMap(p => [dateOf(p.date), dateOf(p.date + 86400000)]));
  for (const day of extra) if (day > end) buckets.push(...await cache.readDate("tv", day));
  let updated = 0;
  for (const bucket of buckets) {
    const entries: CachedEpisode[] = JSON.parse(bucket.episodes);
    const keep = entries.filter(row => !row?.episode || !row.showId || !routes.has(row.showId) ||
      !obsolete(bucket.date, row.episode.seasonNumber, row.episode.episodeNumber, row.episode.airDate));
    if (keep.length !== entries.length) {
      cache.write(bucket, { episodes: JSON.stringify(keep), lastUpdated: now });
      updated++;
    }
  }
  const events = await ctx.db.query("userScheduleEvents").withIndex("by_show_date",
    q => q.eq("showId", show._id).gte("date", today)).collect();
  for (const event of events) {
    if (event.mediaType === "tv" && obsolete(event.date, event.seasonNumber, event.episodeNumber, event.airDate)) {
      await ctx.db.delete(event._id);
    }
  }
  return updated;
}

// Details can see a reversal before nightly export. Repair the missing
// calendar entry in the same transaction that makes it watchable. Reuse a
// verified clock only on its own date. A different day stays date-only.
export async function restoreReleasedSlots(
  ctx: MutationCtx, show: Doc<"shows">, changes: (Slot & { originalAt: number; day: number })[],
) {
  if (!changes.length || !show.tmdbId || !show.tvmazeId) return;
  const cache = new ScheduleCacheWriter(ctx);
  await pruneReversedPostponements(ctx, cache, show,
    changes.map(c => ({ season: c.season, episode: c.episode, date: c.at })));
  await cache.flush();
  const batch = show.partialSeasonRelease;
  const published = new Set(batch?.episodes);
  const ids = new Set(["tvmaze:" + show.tvmazeId, "tmdb:tv:" + show.tmdbId, "tmdb:" + show.tmdbId]);
  for (const day of new Set(changes.map(c => c.day))) {
    const date = new Date(day).toISOString().slice(0, 10);
    const row = await ctx.db.query("scheduleCache").withIndex("by_date_type",
      q => q.eq("date", date).eq("mediaType", "tv")).unique();
    const entries: CachedEpisode[] = row ? JSON.parse(row.episodes) : [];
    const added = [];
    for (const c of changes) {
      if (c.day !== day) continue;
      const exact = c.originalAt >= day && c.originalAt < day + 86400000;
      if (batch && c.season === batch.season && batch.at === c.originalAt && exact) published.add(c.episode);
      if (entries.some(entry => entry.showId && ids.has(entry.showId) &&
        entry.episode?.seasonNumber === c.season && entry.episode.episodeNumber === c.episode)) continue;
      added.push({
        showId: exact ? "tvmaze:" + show.tvmazeId : "tmdb:tv:" + show.tmdbId,
        normalizedTitle: show.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
        episode: { seasonNumber: c.season, episodeNumber: c.episode,
          airDate: exact ? new Date(c.originalAt).toISOString() : date },
      });
    }
    if (added.length) await writeScheduleCacheBucket(ctx, row?._id ?? null, {
      mediaType: "tv", date, episodes: JSON.stringify([...entries, ...added]), lastUpdated: Date.now(),
    });
  }
  if (batch && published.size !== batch.episodes.length) {
    await ctx.db.patch(show._id, { partialSeasonRelease: { ...batch, episodes: Array.from(published) } });
  }
}

// Only a viewer's own direct matches may change how Details treats a
// date-only episode. Do not fan out to other viewers or request providers.
async function calendarSlots(
  ctx: QueryCtx,
  show: Doc<"shows">,
  viewer: Doc<"userShows">,
) {
  if (viewer.showId !== show._id) return [];
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const rows = await ctx.db.query("userScheduleEvents").withIndex("by_user_route_date", q =>
    q.eq("userId", viewer.userId).eq("routeId", "tmdb:tv:" + show.tmdbId).gte("date", yesterday)
  ).take(128);
  const times = new Map<string, Slot | null>();
  for (const row of rows) {
    if (row.userShowId !== viewer._id || row.showId !== show._id ||
        row.tmdbId !== show.tmdbId || row.tvmazeId !== show.tvmazeId ||
        row.mediaType !== "tv" || row.sourceMediaType !== "tv" ||
        !row.sourceMatchesTracked || row.matchConfidence !== "direct_id" ||
        row.seasonNumber < 1 || row.episodeNumber < 1 ||
        (row.imdbId && show.imdbId && row.imdbId !== show.imdbId)) continue;
    if (staleFinaleProjection(show, row)) continue;
    const key = row.seasonNumber + ":" + row.episodeNumber;
    const at = episodeAirtimeMs(row.airDate);
    times.set(key, times.has(key) || at === null || at !== row.airtimeMs ? null :
      { season: row.seasonNumber, episode: row.episodeNumber, at });
  }
  // The timer and the shared cache commit together. A viewer's calendar
  // projection may still be catching up, especially after a new tracking row.
  for (const s of await pendingAirtimes(ctx, show)) {
    const key = s.season + ":" + s.episode;
    // After a withdrawal the new evening clock can still be too far
    // away to arm. Its unique shared entry supersedes the old projection.
    const correctedFinale = s.season === 2 && s.episode === 10 && isFinaleSeries(show) &&
      show.totalEpisodes === 20 && s.at > DEXTER_FINALE.at;
    if (show.timedReleaseAt === s.at || correctedFinale || !times.has(key)) times.set(key, s);
  }
  return Array.from(times.values()).filter((s): s is Slot => s !== null);
}

async function currentSlots(ctx: QueryCtx, show: Doc<"shows">, viewer: Doc<"userShows"> | null): Promise<Slot[]> {
  const scheduled = viewer ? await calendarSlots(ctx, show, viewer) : await pendingAirtimes(ctx, show);
  const held = listingSlots(show);
  const heldKeys = new Set(held.map(h => h.season + ":" + h.episode));
  const withListing = held.length
    ? [...scheduled.filter(s => !heldKeys.has(s.season + ":" + s.episode)), ...held] : scheduled;
  if (!isFinaleSeries(show)) return withListing;
  const verified = await hasStreamingFinale(ctx, show);
  const slots = withListing.filter(s => s.season !== 2 || s.episode !== 10 ||
    (!verified && s.at !== DEXTER_FINALE.at));
  if (verified) slots.push({ season: 2, episode: 10, ...(show.streamingRelease ?? { at: DEXTER_FINALE.at }) });
  return slots;
}

export async function detailAirtimes(
  ctx: QueryCtx, show: Doc<"shows">, viewer: Doc<"userShows"> | null, userId: Id<"users">,
) {
  if (show.mediaType !== "tv" || !show.tmdbId || !show.tvmazeId ||
      (viewer && (viewer.userId !== userId || viewer.showId !== show._id))) return null;
  // The same rows that pendingEpisodeKeys rejects, in every numbering.
  const postponed: { season: number; episode: number; date: number }[] = activePostponements(show);
  for (const row of movedListing(show, Date.now())) {
    if (!postponed.some(p => p.season === row.season && p.episode === row.episode)) postponed.push(row);
  }
  const scheduled = await currentSlots(ctx, show, viewer);
  const slots = scheduled.filter(slot => !postponed.some(p =>
    slot.season === p.season && slot.episode === p.episode && slot.at < p.date));
  if (!slots.length && !viewer?.earlyWatches?.length && !postponed.length) return null;
  const settings = await ctx.db.query("userAnimeHomeSettings")
    .withIndex("by_user", q => q.eq("userId", userId)).unique();
  return {
    tmdbId: show.tmdbId,
    afterAirtime: settings?.watchlistAirtimeMode === "after_airtime",
    released: show.releasedEpisodes ?? null,
    earlyWatches: viewer?.earlyWatches ?? [],
    postponed: postponed.map(({ season, episode, date }) => ({ season, episode, date })),
    slots,
  };
}

export async function pendingEpisodeKeys(
  ctx: QueryCtx,
  stored: Doc<"shows"> | undefined,
  viewer: Doc<"userShows"> | null,
  timeZone?: string,
) {
  if (!stored || stored.mediaType !== "tv" || !stored.tmdbId || !stored.tvmazeId) return new Set<string>();
  // A catch-up action can contain a single remaining episode. A first
  // watch may also predate this viewer's own calendar projection.
  const slots = await currentSlots(ctx, stored, viewer);
  const now = Date.now();
  const localDayStarted = (season: number, episode: number, date: number) =>
    !!timeZone && isFinaleSeries(stored) && season === 2 && episode === 10 &&
    date % 86400000 === 0 && date >= Date.parse(DEXTER_FINALE.broadcastDay) &&
    watchlistLocalDate(now, normalizeWatchlistTimeZone(timeZone)) >= new Date(date).toISOString().slice(0, 10);
  const pending = new Set(slots.filter(s => s.at > now).map(s => s.season + ":" + s.episode));
  for (const s of viewer?.earlyWatches ?? []) {
    if (s.at > now && !(s.dateOnly && localDayStarted(s.season, s.episode, s.at))) {
      pending.add(s.season + ":" + s.episode);
    }
  }
  for (const row of activePostponements(stored)) {
    // Home treats a date without an hour as a local day. Never use the
    // device's zone to bypass an exact clock or a different show's hold.
    if (localDayStarted(row.season, row.episode, row.date)) continue;
    pending.add(row.season + ":" + row.episode);
  }
  // The worker can see the move first. Details then has no postponed rows. It
  // also only knows TMDB's number for a part of a batch that moved.
  for (const { season, episode, date } of movedListing(stored, now)) {
    if (!localDayStarted(season, episode, date)) pending.add(season + ":" + episode);
  }
  return pending;
}

// A viewer can explicitly undo an older released watch while the short
// Home window only contains future entries. Check the actual removed
// coordinates against this viewer's calendar, including date-only moves.
export async function undidReleasedWatch(
  ctx: QueryCtx, show: Doc<"shows">, viewer: Doc<"userShows">,
  removed: Doc<"watchedEpisodes">[], now: number,
) {
  if (show.mediaType !== "tv" || !show.tmdbId || viewer.showId !== show._id) return false;
  const today = new Date(now).toISOString().slice(0, 10);
  const rows = await ctx.db.query("userScheduleEvents").withIndex("by_user_route_date", q =>
    q.eq("userId", viewer.userId).eq("routeId", "tmdb:tv:" + show.tmdbId).gte("date", today)
  ).take(129);
  if (rows.length > 128) return false;
  const held = new Set<string>();
  for (const row of rows) {
    if (row.showId !== show._id || row.userShowId !== viewer._id || staleFinaleProjection(show, row)) continue;
    if (row.date > today || row.airtimeMs > now || (episodeAirtimeMs(row.airDate) ?? 0) > now) {
      held.add(row.seasonNumber + ":" + row.episodeNumber);
    }
  }
  for (const slot of await pendingAirtimes(ctx, show)) held.add(slot.season + ":" + slot.episode);
  for (const slot of listingSlots(show, now)) held.add(slot.season + ":" + slot.episode);
  for (const row of activePostponements(show, now)) held.add(row.season + ":" + row.episode);
  for (const alias of watchedAliases(viewer)) held.add(alias.season + ":" + alias.episode);
  return removed.some(e => e.season > 0 && e.episode > 0 && e.userId === viewer.userId && e.showId === show._id &&
    !(e.confirmedEarlyAt && e.confirmedEarlyAt > now) && !held.has(e.season + ":" + e.episode));
}

// Older iPhones use the batch mutation even for a single tap. Reject a
// stale checklist atomically so the existing client rolls back its optimistic
// checkmarks. A successful partial result would look like every item saved.
export async function requireReleasedEpisodes<T extends { season?: number; episode: number }>(
  ctx: QueryCtx,
  stored: Doc<"shows"> | undefined,
  viewer: Doc<"userShows"> | null,
  episodes: T[],
  season?: number,
  timeZone?: string,
) {
  if (!episodes.length || !stored || stored.mediaType !== "tv" || !stored.tmdbId || !stored.tvmazeId) return;
  const pending = await pendingEpisodeKeys(ctx, stored, viewer, timeZone);
  const movedPremiere = activePostponements(stored).some(p => p.season === stored.totalSeasons && p.episode === 1);
  const oldChecklist = stored.tmdbId === THREE_BODY_PROBLEM && stored.imdbId === "tt13016388" &&
    stored.tvmazeId === 53277 && stored.totalSeasons === 2 && stored.totalEpisodes === 14;
  const listing = currentWindow(stored);
  const postponed = listing && postponedRows(stored, listing, Date.now());
  const siblings = listing?.phase === "withdrawn" ? siblingsOut(listing, Date.now()) : [];
  for (const e of episodes) {
    const s = season ?? e.season;
    if (oldChecklist && s === 2 && (e.episode === 7 || e.episode === 8)) {
      throw new ConvexError("This episode list has changed. Refresh and try again.");
    }
    // A premiere-only listing is a lower bound, never permission to
    // bulk-mark a sibling before the premiere. Limit this to the known
    // unreleased portion of the final season.
    const published = stored.partialSeasonRelease;
    const alreadyAired = (published && published.season === s && published.episodes.includes(e.episode)) ||
      siblings.some(t => t.season === s && t.episode === e.episode);
    const beforePremiere = !alreadyAired && !movedPremiere && e.episode > 1 &&
      s === stored.totalSeasons && pending.has(s + ":1") &&
      e.episode <= (stored.totalEpisodes ?? 0) - (stored.releasedEpisodes ?? 0);
    const unlisted = s !== undefined &&
      isUnlistedRow(listing, { season: s, episode: e.episode }, Date.now(), stored.releasedEpisodes, postponed);
    if (pending.has(s + ":" + e.episode) || beforePremiere || unlisted) {
      throw new ConvexError("An episode has not aired yet. Refresh and mark only released episodes.");
    }
  }
}
