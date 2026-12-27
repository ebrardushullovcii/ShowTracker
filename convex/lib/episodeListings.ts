import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { readWatchedEpisodeRanges } from "../../lib/tracking/watched-episode-ranges";
import {
  checklistPositions, creditedListings, distinctTitle, isAfter, listingHold, possiblePositions, precedesListing, receiptNeedsReview,
  sameListing, validReleaseGroup, matchRelease, listingProgress, readListingProgress,
  type EpisodePosition, type EpisodeRecord, type ListingReceipt, type ListingState, type ListingUpdate, type ReleaseGroup,
} from "../../lib/tracking/release-matching";

// Convex can return nested fields in a different key order. An unchanged
// release must not change the catalogue version or schedule another timer.
export function sameEvidence(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a).filter(([,v]) => v !== undefined);
  const right = Object.entries(b).filter(([,v]) => v !== undefined);
  return left.length === right.length &&
    left.every(([key, value]) => sameEvidence(value, (b as Record<string, unknown>)[key]));
}

export const sameTargetIdentities = (a: EpisodeRecord[], b: EpisodeRecord[]) =>
  a.length === b.length && a.every((t, i) => t.id === b[i].id && t.season === b[i].season && t.episode === b[i].episode);

const at = (e: EpisodePosition) => e.season + ":" + e.episode;

// The day around an announcement that a provider's time for it can fall on.
const announcedRange = ({ episodes }: ReleaseGroup) => {
  const from = Date.parse(episodes[0].day) - 14 * 3600000;
  const until = Math.max(...episodes.map(e => e.availableAt)) + 86400000;
  return (t: number | undefined) => t !== undefined && t >= from && t <= until;
};

// Every number that one listed row can have. TMDB can use the listing's own
// numbering, or one that no import has seen yet.
function rowNumbers(window: ListingState, i: number): EpisodePosition[] {
  const { targets, group: { episodes } } = window;
  if (targets.length && targets.length !== episodes.length) return [targets[i]];
  const usedByAnother = targets.some((t, j) => j !== i && at(t) === at(episodes[i]));
  return [...checklistPositions(window, i), ...(usedByAnother ? [] : [episodes[i]])];
}

// Which listed rows Details has already seen move off the announced day.
export function postponedRows(show: Doc<"shows">, window: ListingState, now: number) {
  const announced = announcedRange(window.group);
  const moved = new Set(show.postponedEpisodes?.filter(p => p.date > now && announced(p.originalAt)).map(at));
  if (!moved.size) return [];
  const rows = window.targets.length ? window.targets : window.group.episodes;
  return rows.map((_, i) => rowNumbers(window, i).some(p => moved.has(at(p))));
}

// The first targets stay as evidence. If the same announcement comes back with
// a different episode in its place, the viewer still has to confirm it.
function withdrawnWindow({ group, targets, priorTargets, movedTo }: ListingState): ListingState {
  const kept = priorTargets ?? (targets.length ? targets : undefined);
  return { group, phase: "withdrawn", targets: [], ready: false,
    ...(kept && { priorTargets: kept }), ...(movedTo && { movedTo }) };
}

const postponedAt = (show: Doc<"shows">, now: number) => {
  const moved = new Set(show.postponedEpisodes?.filter(p => p.date > now).map(at));
  return (e: EpisodePosition) => moved.has(at(e));
};

// Emptying the targets would still open an early listing on the old day. When
// the whole batch moved, the announcement itself is no longer true.
export function postponedWindow(show: Doc<"shows">, now: number): ListingState | undefined {
  const window = currentWindow(show);
  if (window?.phase !== "waiting") return;
  const rows = postponedRows(show, window, now);
  if (!rows.length || !rows.every(Boolean)) return;
  const moved = show.postponedEpisodes?.filter(p => p.date > now && isListed(window, p));
  const movedTo = moved?.length ? new Date(Math.min(...moved.map(p => p.date))).toISOString().slice(0, 10)
    : window.movedTo && Date.parse(window.movedTo) > now ? window.movedTo : undefined;
  return withdrawnWindow({ ...window, movedTo });
}

type DatedRow = EpisodePosition & { date: number };
type PostponedRow = DatedRow & { originalAt: number };

// Details only sees TMDB. A date-only announcement has no exact slot to
// postpone, so compare its checklist rows with the later dates directly. There
// is no `window` when only a part of the batch moved and the rest still opens.
export function movedWindow(
  show: Doc<"shows">, laterDates: DatedRow[] | undefined, now: number,
): { window?: ListingState; postponed: PostponedRow[] } | undefined {
  const window = currentWindow(show);
  if (!laterDates?.length || window?.phase !== "waiting") return;
  const { group, targets } = window;
  const last = Date.parse(group.episodes[0].day) + 86400000;
  // Without known rows, only the first ones after the last season can be the
  // batch. A later S2E14 also fits a possible number, but proves nothing about
  // a premiere that is still on its day and so is not among the later dates.
  const next = laterDates.filter(d => isAfter(group.anchor, d))
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  const rows = targets.length ? targets.map(t => laterDates.find(d => at(d) === at(t)))
    : group.episodes.map((e, i) => next[i] &&
      [...possiblePositions(group, i), e].some(p => at(p) === at(next[i])) ? next[i] : undefined);
  const times = group.episodes.map(e => e.availableAt);
  const moved = rows.flatMap((d, i) => d && d.date > last ? [{ season: d.season, episode: d.episode, date: d.date,
    originalAt: rows.length === times.length ? times[i] : Math.max(...times) }] : []);
  if (moved.length === rows.length && times.every(t => t > now)) {
    // Kept on the listing too. TVMaze can still have a day in between while TMDB is down.
    const movedTo = new Date(Math.min(...moved.map(m => m.date))).toISOString().slice(0, 10);
    return { window: withdrawnWindow({ ...window, movedTo }), postponed: moved };
  }
  // Only a known row can move on its own. An ordinary second week says nothing
  // about a premiere that TMDB has not listed yet.
  const postponed = moved.filter(p => p.originalAt > now &&
    targets.some(t => at(t) === at(p) && p.date > Date.parse(t.day) + 86400000));
  return postponed.length ? { postponed } : undefined;
}

// Every number the calendar could have used for a listing.
export const listedKeys = ({ group, targets }: ListingState) => [...new Set([...group.episodes, ...targets].map(at))];

// The same for just the postponed rows. A number that a remaining row uses stays.
export function postponedKeys(show: Doc<"shows">, window: ListingState, now: number) {
  const moved = postponedRows(show, window, now);
  const numbers = (postponed: boolean) => moved.flatMap((m, i) => m === postponed ? rowNumbers(window, i).map(at) : []);
  const kept = new Set(numbers(false));
  return [...new Set(numbers(true))].filter(key => !kept.has(key));
}

// The announced time of one checklist row, or nothing for an episode that is
// not in the batch. The next one can air within hours of the premiere.
function listedTime({ group, targets, priorTargets }: ListingState, e: EpisodePosition, ...stamps: (number | undefined)[]) {
  const times = group.episodes.map(l => l.availableAt), last = Math.max(...times);
  const rows = targets.length ? targets : priorTargets ?? [];
  const own = rows.findIndex(t => at(t) === at(e));
  if (own >= 0 && rows.length === times.length) return times[own];
  // Part of a split, unless TMDB dates it a day later and it has its own time.
  if (own >= 0) return rows[own].day <= group.episodes[0].day || stamps.includes(last) ? last : undefined;
  if (rows.length && rows.length !== times.length) return undefined;
  // The listing's own number means another episode if TMDB uses that season.
  return times[group.episodes.findIndex((l, i) =>
    (at(l) === at(e) && !rows.some(t => t.season === e.season)) ||
    (!rows.length && possiblePositions(group, i).some(p => at(p) === at(e))))];
}

const movedDay = (window: ListingState | undefined, now: number) => {
  const day = window?.phase === "withdrawn" && window.movedTo ? Date.parse(window.movedTo) : NaN;
  return day > now ? day : undefined;
};

// Rows that TMDB already listed after the batch, with a later day of their own.
// They can be out while the premiere itself has moved.
export const siblingsOut = ({ group: { episodes }, priorTargets }: ListingState, now: number) =>
  priorTargets?.slice(episodes.length).filter(t => t.day > episodes[0].day && Date.parse(t.day) <= now) ?? [];

// The highest count that does not include a moved premiere.
const withoutPremiere = (window: ListingState, now: number) => window.group.previous + siblingsOut(window, now).length;

// A count that can only come from an older answer, while the premiere has a later day.
export const countsMovedPremiere = (
  show: Doc<"shows">, window: ListingState | undefined, released: number | undefined, latestAt: number | undefined, now: number,
) => !!window && movedDay(window, now) !== undefined && !precedesListing(window.group, latestAt) &&
  (released ?? 0) > Math.max(show.releasedEpisodes ?? 0, withoutPremiere(window, now));

// TVMaze's day on its own comes next to a withdrawal that has none. It never
// replaces a day that TMDB or Details already gave for this listing. One that has
// opened always gets it, because nextWindow then knows that it only moved.
export function withTvmazeDay(show: Doc<"shows">, update: ListingUpdate, day: string | undefined, now: number): ListingUpdate {
  const window = currentWindow(show);
  if (!window || !day || !("withdrawal" in update) || update.movedTo) return update;
  const opened = window.phase !== "withdrawn" && now >= Math.min(...window.group.episodes.map(e => e.availableAt));
  const known = movedDay(window, now) !== undefined || show.postponedEpisodes?.some(p => p.date > now && isListed(window, p));
  return opened || !known ? { ...update, movedTo: day } : update;
}

// Once the premiere is out, a later day that a provider still has is wrong. A
// day that was already stored only ends with the premiere's own new date.
export const releasedWindow = (
  window: ListingState, stored: ListingState | undefined, released: number, latestAt: number | null, now: number,
) => window.phase === "withdrawn" && window.movedTo && movedDay(stored, now) === undefined && released > withoutPremiere(window, now) && !precedesListing(window.group, latestAt)
    ? withdrawnWindow({ ...window, movedTo: undefined }) : window;

// Every number a moved listing could have on its new day. Until then nobody can
// mark it. A row after the batch that TMDB dates later has its own time.
export function movedListing(show: Doc<"shows">, now: number): DatedRow[] {
  const window = currentWindow(show);
  if (!window) return [];
  const { group, priorTargets = [] } = window;
  // The listing's own number can sort before the anchor. It is only an older
  // episode if the title had that many.
  const dated = (rows: EpisodePosition[], date: number) => rows
    .filter(e => isAfter(group.anchor, e) || e.episode > group.previous)
    .map(({ season, episode }) => ({ season, episode, date }));
  if (window.phase === "waiting") {
    // Only a part of the batch moved. The rest keeps its numbers.
    const keys = postponedKeys(show, window, now), announced = announcedRange(group);
    return postponedRows(show, window, now).flatMap((moved, i) => {
      const numbers = rowNumbers(window, i);
      const day = moved && show.postponedEpisodes?.find(p => p.date > now && announced(p.originalAt) &&
        numbers.some(e => at(e) === at(p)))?.date;
      return day ? dated(numbers.filter(e => keys.includes(at(e))), day) : [];
    });
  }
  const date = movedDay(window, now);
  // Another episode from before the announced day can raise the count. Only the
  // premiere's own release ends the hold, and that removes the new day.
  if (date === undefined) return [];
  // Before TMDB listed it, an episode that is already out is not the premiere.
  const out = group.anchor.episode + (show.releasedEpisodes ?? 0) - group.previous;
  return dated([...group.episodes, ...priorTargets.filter((t, i) => i < group.episodes.length || t.day <= group.episodes[0].day),
    ...group.episodes.flatMap((_, i) => priorTargets[i] ? [] : possiblePositions(group, i)
      .filter(p => priorTargets.length || p.season !== group.anchor.season || p.episode > out))], date);
}

// A provider's row for a moved premiere from before its new day. A local
// broadcast on that day can start on the UTC day before it.
export function outdatedRow(show: Doc<"shows">, now: number) {
  const window = currentWindow(show);
  const moved = window?.phase === "withdrawn" ? movedListing(show, now) : [];
  return (e: { seasonNumber: number; episodeNumber: number; airDate?: string } | undefined) => {
    const at = Date.parse(e?.airDate ?? "");
    return moved.some(m => m.season === e?.seasonNumber && m.episode === e.episodeNumber &&
      at >= Date.parse(window!.group.episodes[0].day) - 14 * 3600000 && at < m.date - 14 * 3600000);
  };
}

const isListed = (window: ListingState, p: PostponedRow) =>
  announcedRange(window.group)(p.originalAt) && listedTime(window, p, p.originalAt) !== undefined;

// The worker can see a listing move again after Details recorded the first
// move. The old date must not release it early. A batch only has one new day,
// so it cannot take back a later one that Details has for a single part.
export function syncedPostponements(show: Doc<"shows">, window: ListingState | undefined, now: number) {
  const date = movedDay(window, now);
  if (!window || date === undefined) return show.postponedEpisodes;
  return show.postponedEpisodes?.map(p => p.date > now && p.date !== date && isListed(window, p) &&
    (window.group.episodes.length === 1 || date > p.date) ? { ...p, date } : p);
}

// The current day of a postponed row whose whole listing moved. Until then the
// other provider's row for a day in between is not its release.
export function latestMove(
  show: Doc<"shows">, update: ListingUpdate | { movedTo?: string } | undefined, p: PostponedRow,
) {
  const window = currentWindow(show);
  if (window?.phase !== "withdrawn" || !isListed(window, p) ||
      (update && "phase" in update && update.phase !== "withdrawn")) return;
  return Date.parse(update?.movedTo ?? window.movedTo ?? "") || undefined;
}

// Both providers have the episode back on its first day, before it was due.
// Only an import from after Details recorded the move can say so.
export function backOnFirstDay(
  show: Doc<"shows">, update: ListingUpdate | undefined, p: PostponedRow, reconciledAt: number, now: number,
) {
  return !!update && !("withdrawal" in update) && update.phase === "waiting" && sameListing(update.group, show) &&
    reconciledAt > (show.lastUpdated ?? 0) && p.originalAt > now &&
    update.targets.some(t => at(t) === at(p) && Date.parse(t.day) - 14 * 3600000 <= p.originalAt);
}

// When a watch that was confirmed early starts to count. A listing that moved
// takes the watch with it, and so does one that moves back to its first day.
export function earlyWatchAt(
  show: Doc<"shows">, e: EpisodePosition & { confirmedEarlyAt?: number }, heldAt: number | undefined, now: number,
) {
  const window = currentWindow(show);
  if (!window || heldAt === undefined) return heldAt;
  const moved = movedDay(window, now);
  const postponed = show.postponedEpisodes?.filter(p => p.date > now && at(p) === at(e)) ?? [];
  const own = postponed.find(p => p.originalAt === heldAt)?.date ?? heldAt;
  // The listing is newer than the postponement once both have the same day.
  if (postponed.length && !postponed.some(p => p.date === moved)) return own;
  const { group, phase, movedTo, targets, priorTargets } = window;
  const announced = announcedRange(group);
  // A watch confirmed for the new day moves again when that day does. A number
  // that is only a guess can be another episode, months after the premiere.
  const known = [...targets, ...(priorTargets ?? [])].some(t => at(t) === at(e));
  if (!isAfter(group.anchor, e) || !(announced(heldAt) || announced(e.confirmedEarlyAt) ||
      (moved !== undefined && heldAt >= Date.parse(group.episodes[0].day) &&
        (known || heldAt < moved + 86400000)))) return own;
  const listedAt = listedTime(window, e, heldAt, e.confirmedEarlyAt);
  if (listedAt === undefined) return own;
  if (phase !== "withdrawn") return listedAt;
  // Released before the day it was last moved to. The watch counts from now on.
  const isOut = (show.releasedEpisodes ?? 0) > withoutPremiere(window, now);
  if (!movedTo) return isOut && !announced(heldAt) ? Math.min(heldAt, now) : heldAt;
  // An exact time on the new day is better than the date alone. An evening in
  // the Americas is already the next day in UTC, so trust the armed clock too.
  const day = Date.parse(movedTo);
  return (heldAt >= day && heldAt < day + 86400000) || heldAt === show.timedReleaseAt ? heldAt : day;
}

// Anyone with a watch after the last season. Older rows have no ranges yet.
export const mayHaveEarlyWatch = (user: Pick<Doc<"userShows">, "watchedEpisodeRanges">, { anchor }: ReleaseGroup) =>
  readWatchedEpisodeRanges(user.watchedEpisodeRanges)?.some(([season, , last]) =>
    isAfter(anchor, { season, episode: last })) ?? true;

// Projections and calendar rows of every viewer, however many there are.
export async function refreshWithdrawnListing(ctx: MutationCtx, showId: Id<"shows">, keys: string[]) {
  await ctx.scheduler.runAfter(0, internal.scheduleConfidence.removeWithdrawnEvents, { showId, keys });
  await ctx.scheduler.runAfter(0, internal.shows.runRefreshProjectionsForShow,
    { showId, invalidateScheduleProjection: true });
}

// If the checklist was already complete before airtime, the existing
// guarded publisher can finish the handoff without another provider call.
export function publishedWindow(
  show: Doc<"shows">, released: number | undefined,
  latest?: { seasonNumber: number; episodeNumber: number; airDate?: string },
): ListingState | undefined {
  const window = currentWindow(show);
  if (!window?.targets.length || window.phase !== "waiting" || !latest ||
      released !== window.group.previous + window.group.episodes.length) return;
  const last = window.targets[window.group.episodes.length - 1];
  const original = window.group.episodes[window.group.episodes.length - 1];
  if (!last || last.season !== latest.seasonNumber || last.episode !== latest.episodeNumber ||
      (latest.airDate !== last.day && Date.parse(latest.airDate ?? "") !== original.availableAt)) return;
  return acceptWindow(show, { ...window, phase: "matched", ready: true }, Date.now(), released);
}

// Complete a pre-populated waiting window once its last listed time arrives.
// The targets were verified by an earlier import, so a provider outage on
// release night cannot keep the premiere closed.
export function completeWaitingWindow(show: Doc<"shows">, now: number): ListingState | undefined {
  const window = currentWindow(show);
  if (!window || window.phase !== "waiting" || !window.targets.length) return;
  if (window.group.episodes.some(e => e.availableAt > now) ||
      postponedRows(show, window, now).some(Boolean)) return;
  const { group, targets, trailingTitles, priorTargets } = window;
  const decision = matchRelease(group, [group.anchor, ...targets], now, trailingTitles);
  if (decision.kind === "waiting" && !window.ambiguous) return;
  const matched = decision.kind === "matched" && !window.ambiguous;
  return { group, phase: matched ? "matched" : "review", targets, ready: true, ...(trailingTitles && { trailingTitles }),
    ...(!matched && priorTargets && { priorTargets }) };
}

// The clock is the only thing that advances the shared count for a listed
// batch. Return what the show looks like once `now` has been reached.
export function openListing(show: Doc<"shows">, now: number): Partial<Doc<"shows">> {
  const window = currentWindow(show);
  if (window?.phase !== "waiting") return {};
  const withdrawn = postponedWindow(show, now);
  if (withdrawn) return { episodeWindow: withdrawn };
  if (!window.targets.length) return {};
  // The rest of a partly postponed batch still opens. The window then stays
  // open for the next import, which knows what happened to the moved rows.
  const postponed = postponedRows(show, window, now);
  const hold = listingHold(window, now);
  const resolved = hold ? undefined : completeWaitingWindow(show, now);
  if (!hold && !resolved && !postponed.some(Boolean)) return {};
  const opened = window.targets.slice(0, hold ? hold.opened
    : resolved?.phase === "matched" ? window.group.episodes.length : undefined)
    .filter((t, i) => Date.parse(t.day) <= now && !postponed[i]);
  const released = Math.max(show.releasedEpisodes ?? 0, window.group.previous + opened.length);
  const patch: Partial<Doc<"shows">> = resolved ? { episodeWindow: resolved } : {};
  if (!opened.length) return patch;
  if (released !== show.releasedEpisodes) patch.releasedEpisodes = released;
  if (released > (show.totalEpisodes ?? 0)) patch.totalEpisodes = released;
  const season = Math.max(...opened.map(t => t.season));
  if (season > (show.totalSeasons ?? 0)) patch.totalSeasons = season;
  if (show.checklistGap && show.checklistGap.previous < released) patch.checklistGap = undefined;
  // This publishes the same slot. The older single-episode timer must not add it again.
  if (show.timedReleaseAt && show.timedReleaseAt <= now &&
      window.group.episodes.some(e => e.availableAt === show.timedReleaseAt)) {
    patch.timedReleaseAt = undefined;
    patch.timedReleaseCount = undefined;
  }
  return patch;
}

// An announced time that was read on a night without its listing. A listing
// that is waiting or already out has its own clock, which can be earlier.
export function announcedGap(show: Doc<"shows">, now: number) {
  const gap = show.checklistGap, window = currentWindow(show);
  if (!gap?.until || gap.until <= now || (show.releasedEpisodes ?? 0) > gap.previous ||
      (window && window.phase !== "withdrawn")) return;
  return { ...gap, until: gap.until };
}

// The highest count an import may store right now, and the time of the newest
// episode it may announce. A stored count is never lowered here.
export function releaseLimit(
  show: Doc<"shows">, window: ListingState | undefined, now: number, latestAt: number | null, gapApplies: boolean,
) {
  const stored = show.releasedEpisodes ?? 0;
  const hold = window && listingHold(window, now, postponedRows(show, window, now));
  if (window && hold && !precedesListing(window.group, latestAt)) {
    const announcesBatch = latestAt !== null && latestAt >= Date.parse(window.group.episodes[0].day) - 86400000;
    return {
      count: Math.max(stored, hold.released),
      size: Math.max(window.targets.length, window.group.episodes.length),
      ...(announcesBatch && { signalAt: window.group.episodes[hold.open[hold.opened - 1]]?.availableAt ?? null }),
    };
  }
  // A provider that still has an earlier day cannot release a moved premiere.
  if (window && movedDay(window, now) && !precedesListing(window.group, latestAt)) {
    // An episode from before the announced day may already be in the count.
    const { episodes } = window.group, count = Math.max(stored, withoutPremiere(window, now));
    return {
      count, size: Math.max(window.priorTargets?.length ?? 0, episodes.length),
      ...(latestAt !== null && latestAt >= Date.parse(episodes[0].day) - 86400000 &&
        !siblingsOut(window, now).some(t => Date.parse(t.day) <= latestAt) && { signalAt: null }),
    };
  }
  const gap = gapApplies ? show.checklistGap : undefined;
  if (gap?.entries.length && stored <= gap.previous && (!gap.until || announcedGap(show, now))) {
    const first = Math.min(...gap.entries.map(e => Date.parse(e.day)));
    return {
      count: gap.previous, size: gap.entries.length,
      ...(latestAt !== null && latestAt >= first - 86400000 && { signalAt: null }),
    };
  }
}

const watchedBy = (user: Pick<Doc<"userShows">, "watchedEpisodeRanges">) => {
  const ranges = readWatchedEpisodeRanges(user.watchedEpisodeRanges);
  return (e: EpisodePosition) => !!ranges?.some(([season, first, last]) =>
    season === e.season && first <= e.episode && e.episode <= last);
};

export const hasWatched = (user: Pick<Doc<"userShows">, "watchedEpisodeRanges">, targets: EpisodeRecord[]) =>
  targets.some(watchedBy(user));

type Viewer = Pick<Doc<"userShows">, "listingReceipts" | "watchedEpisodeRanges">;

// Finished early listings that the checklist count does not include yet.
function unsettledListings(show: Doc<"shows">, user: Viewer, now: number) {
  const window = currentWindow(show);
  if (!window || (window.phase !== "waiting" && window.phase !== "matched")) return [];
  const receipts = window.phase === "matched"
    ? user.listingReceipts?.filter(r => !receiptNeedsReview(window, r)) : user.listingReceipts;
  if (!receipts?.length) return [];
  return creditedListings(window, receipts, now, watchedBy(user), postponedAt(show, now));
}

export const unsettledCredit = (show: Doc<"shows">, user: Viewer, now: number) =>
  unsettledListings(show, user, now).length;

// The same episodes as checklist positions, for anything that offers or marks
// the next episode by its number.
export function finishedPositions(show: Doc<"shows">, user: Viewer, now: number) {
  const { episodeWindow: window } = show;
  return new Set(unsettledListings(show, user, now)
    .flatMap(e => checklistPositions(window!, window!.group.episodes.indexOf(e))).map(at));
}

// Everything released since the last season is already watched, so there is
// nothing new to bring a paused or completed title back for. A watch counts
// the same before and after it moves from the listing to the checklist.
export function listingCoversRelease(show: Doc<"shows">, user: Viewer, released: number, now: number) {
  const window = currentWindow(show);
  if (!window) return false;
  const fresh = Math.max(0, released - window.group.previous);
  const postponed = postponedAt(show, now);
  const covered = unsettledCredit(show, user, now) +
    window.targets.filter(t => !postponed(t)).slice(0, fresh).filter(watchedBy(user)).length;
  return covered > 0 && covered >= fresh;
}

// TMDB answered on a night when TVMaze did not. Its rows are current, so they
// replace the stored ones next to the announcement that is already accepted.
// The worker does not know the accepted time. Only that time can tell a
// postponed premiere from one that is already out. One that was withdrawn in
// time can still move again after its first day, or arrive earlier than thought.
export function windowFromRows(
  show: Doc<"shows">,
  rows: { anchorId: number; targets: EpisodeRecord[]; trailingTitles?: string[]; movedTo?: string }, now: number,
): ListingUpdate | undefined {
  const window = currentWindow(show);
  if (window?.group.anchor.id !== rows.anchorId || (window.phase !== "waiting" && window.phase !== "withdrawn")) return;
  if (rows.movedTo) {
    const { episodes } = window.group;
    return window.phase === "withdrawn" || now < Math.min(...episodes.map(e => e.availableAt))
      ? { withdrawal: episodes.map(e => e.id), movedTo: rows.movedTo } : undefined;
  }
  if (window.phase !== "waiting") return;
  const { targets, trailingTitles } = rows;
  return { group: window.group, phase: "waiting", targets, ready: true, ...(trailingTitles && { trailingTitles }) };
}

// An import can still carry the old day after Details saw the batch move.
export function acceptWindow(
  show: Doc<"shows">, incoming: ListingUpdate, now: number, released: number | undefined,
): ListingState | undefined {
  const next = nextWindow(show, incoming, now, released);
  if (next?.phase !== "waiting") return next;
  const withdrawn = postponedWindow({ ...show, episodeWindow: next }, now);
  return withdrawn && !show.episodeWindow ? undefined : withdrawn ?? next;
}

// The provider window is supplied by the authenticated nightly import.
// Match only when both identities and the original ordered anchor agree.
function nextWindow(
  show: Doc<"shows">, incoming: ListingUpdate, now: number, released: number | undefined,
): ListingState | undefined {
  const previous = show.episodeWindow;
  if ("withdrawal" in incoming) {
    if (!previous || previous.phase === "matched" || !sameListing(previous.group, show) ||
        incoming.withdrawal.length !== previous.group.episodes.length ||
        previous.group.episodes.some((e,i) => e.id !== incoming.withdrawal[i])) return;
    const { movedTo } = incoming;
    // A later date cannot take back a listing that has already opened.
    if (movedTo && previous.phase !== "withdrawn" &&
        now >= Math.min(...previous.group.episodes.map(e => e.availableAt))) return;
    // A day that has arrived replaces a later one. No day at all changes nothing.
    const day = Date.parse(movedTo ?? "");
    return withdrawnWindow(day > now ? { ...previous, movedTo } : day <= now ? { ...previous, movedTo: undefined } : previous);
  }
  const { targets } = incoming;
  let { group } = incoming;
  if (!sameListing(group, show) || !validReleaseGroup(group) ||
      (show.releasedEpisodes ?? 0) < group.previous || incoming.phase === "withdrawn") return;
  const replacingWithdrawn = previous?.phase === "withdrawn" &&
    (previous.group.anchor.id !== group.anchor.id || previous.group.episodes[0]?.day !== group.episodes[0]?.day);
  if (previous && previous.phase !== "matched" && !replacingWithdrawn && (
      previous.group.previous !== group.previous ||
      previous.group.anchor.id !== group.anchor.id ||
      previous.group.anchor.day !== group.anchor.day ||
      previous.group.anchor.season !== group.anchor.season ||
      previous.group.anchor.episode !== group.anchor.episode ||
      previous.group.episodes.length !== group.episodes.length ||
      previous.group.episodes.some((e,i) => e.id !== group.episodes[i].id))) return;
  if (previous?.phase === "matched" && previous.group.anchor.id === group.anchor.id) {
    // The timer can finish a batch while TMDB is down. If TMDB then lists other
    // episodes in those places, stop vouching for the ones it replaced.
    const size = previous.group.episodes.length;
    const replaced = incoming.phase !== "waiting" && targets.length >= size &&
      previous.group.episodes.every((e, i) => e.id === group.episodes[i]?.id) &&
      !sameTargetIdentities(previous.targets.slice(0, size), targets.slice(0, size));
    return replaced ? { group, phase: "review", targets, ready: true, priorTargets: previous.targets } : undefined;
  }
  // TVMaze can replace a real title with "Episode 1". The first title is the
  // only evidence that ties a saved watch to the right row later.
  if (previous && previous.phase !== "matched" && !replacingWithdrawn) {
    group = { ...group, episodes: group.episodes.map((e, i) => {
      const { title } = previous.group.episodes[i];
      return distinctTitle(title) && !distinctTitle(e.title) ? { ...e, title } : e;
    }) };
  }
  const reinstated = previous?.phase === "withdrawn" && (previous.group.anchor.id === group.anchor.id ||
    previous.group.episodes.some(e => group.episodes.some(g => g.id === e.id)));
  const priorTargets = previous?.phase === "waiting" || previous?.phase === "review" || reinstated
    ? previous?.priorTargets : undefined;
  const dueSoon = incoming.ready && group.episodes.every(e => e.availableAt <= now + 48 * 3600000);
  if (targets.length === 0) {
    if (previous?.phase === "review" || incoming.phase !== "waiting") return;
    // TVMaze can correct its own day. Keep a move backed by the checklist
    // or Details until a dated row or a new announcement replaces it.
    if (previous && !replacingWithdrawn && movedDay(previous, now) !== undefined &&
        (previous.priorTargets?.length || show.postponedEpisodes?.some(p => p.date > now && isListed(previous, p)))) return;
    // TMDB can remove a row it added. The early listing still opens on time,
    // and the removed row stays as evidence against a different replacement.
    const removed = previous?.phase === "waiting" && previous.targets.length ? previous.targets : undefined;
    const kept = priorTargets ?? removed;
    return { group, phase: "waiting", targets: [], ready: dueSoon, ...(kept && { priorTargets: kept }) };
  }
  const fresh = !previous || previous.phase === "matched";
  // When the ordinary checklist arrived first there is nothing to transfer.
  // Before the release it still needs a window to hold it until the time. An
  // import prepared just before that time can also be applied just after it.
  if (fresh && (incoming.phase !== "waiting" || (show.releasedEpisodes ?? 0) > group.previous ||
      group.episodes.every(e => e.availableAt <= now - 48 * 3600000))) return;
  if (targets.some((t, i) => !Number.isSafeInteger(t.id) || t.id <= 0 ||
      !Number.isSafeInteger(t.season) || t.season < 1 || !Number.isSafeInteger(t.episode) || t.episode < 1 ||
      !Number.isFinite(Date.parse(t.day)) || (i && (targets[i-1].season > t.season ||
        (targets[i-1].season === t.season && targets[i-1].episode >= t.episode)))) ||
      new Set(targets.map(t => t.id)).size !== targets.length || targets.some(t =>
        t.id === group.anchor.id || t.season < group.anchor.season ||
        (t.season === group.anchor.season && t.episode <= group.anchor.episode))) return;
  const targetsDrifted = !fresh && [previous!.targets, priorTargets].some(seen =>
    !!seen?.length && !sameTargetIdentities(seen, targets));
  // A direct replacement is evidence too, in case the listing is withdrawn next.
  const keptPrior = priorTargets ?? (targetsDrifted && previous?.targets.length ? previous.targets : undefined);
  const flaggedAmbiguous = Boolean(incoming.ambiguous || (!fresh && previous!.ambiguous) || incoming.phase === "review");
  const trailing = incoming.trailingTitles?.length ? { trailingTitles: incoming.trailingTitles } : undefined;
  // A review can still be withdrawn, and must be asked again when it returns.
  const review: ListingState = { group, phase: "review", targets, ready: true,
    ...(keptPrior && { priorTargets: keptPrior }), ...trailing };
  if (previous?.phase === "review") return review;
  // The group has its first real titles back here, unlike in the worker.
  const decision = matchRelease(group, [group.anchor, ...targets], now, trailing?.trailingTitles);
  // An import prepared before the release can arrive just after it. Leave the
  // count and the match or review to the publisher, which advances them together.
  const unpublished = incoming.phase === "waiting" &&
    (decision.kind === "matched" || (released ?? 0) < group.previous + targets.length);
  if (decision.kind === "waiting" || unpublished) {
    const ambiguous = targetsDrifted || flaggedAmbiguous || decision.kind === "review";
    return { group, phase: "waiting", targets, ready: dueSoon,
      ...(keptPrior && { priorTargets: keptPrior }), ...trailing, ...(ambiguous && { ambiguous: true }) };
  }
  if (targetsDrifted || flaggedAmbiguous) return review;
  const matched = decision.kind === "matched" && incoming.phase === "matched" &&
    (released ?? 0) >= group.previous + group.episodes.length;
  return matched ? { group, phase: "matched", targets, ready: true, ...trailing } : review;
}

export function currentWindow(show: Doc<"shows">) {
  const state = show.episodeWindow;
  return state && sameListing(state.group, show) ? state : undefined;
}

// Keep the original projection for nightly imports and installed clients.
// Its sort index must still put a genuine return in the bounded query,
// even if the viewer last watched the show several years ago.
export function listingFields(show: Doc<"shows">, user: Doc<"userShows">, sortAt: number) {
  const window = currentWindow(show), now = Date.now();
  const value = listingProgress(window, user.listingReceipts, now, show.releasedEpisodes,
    watchedBy(user), postponedAt(show, now), window && postponedRows(show, window, now));
  const gap = show.checklistGap && show.mediaType === "tv" &&
    (show.releasedEpisodes ?? 0) <= show.checklistGap.previous
    ? show.checklistGap : undefined;
  const info = readListingProgress(value);
  let progress = value;
  if (gap?.entries.length) {
    const pending = gap.entries.map(e => e.season + ":" + e.episode + "@" + e.day);
    progress = JSON.stringify({
      ...(info ?? { base: gap.previous, at: 0, count: 0, watched: 0, aliases: true }),
      pending: [...new Set([...(info?.pending ?? []), ...pending])],
    });
  }
  const returning = info && !info.aliases && info.count > info.watched && user.watchedEpisodesCount &&
    (user.status === "watching" || user.status === "completed");
  return { listingProgress: progress, homeSortAt: returning ? Math.max(sortAt, info.at) : sortAt };
}

// A matched watch is attached in the background. One whose title points to a
// different row waits for the viewer, and must not block the rest of the title.
export function settlesReceipt(window: ListingState, receipt: ListingReceipt) {
  return matchingReceipt(window.group, receipt) && !receiptNeedsReview(window, receipt);
}

export function matchingReceipt(group: ReleaseGroup, receipt: ListingReceipt) {
  return receipt.tvmazeId === group.tvmazeId && group.episodes.some(e => e.id === receipt.episodeId);
}

// A second worker run or a mark on another phone never adds a rewatch.
// Preserve existing imported metadata, time and history on collisions.
export async function attachReceipt(
  ctx: MutationCtx, user: Doc<"userShows">, receipt: ListingReceipt, target: EpisodeRecord,
) {
  const current = await ctx.db.query("watchedEpisodes").withIndex("by_user_show_season_episode", q =>
    q.eq("userId", user.userId).eq("showId", user.showId)
      .eq("season", target.season).eq("episode", target.episode)).first();
  if (current) {
    const origins = current.listingOrigins ?? [];
    if (!origins.some(r => r.tvmazeId === receipt.tvmazeId && r.episodeId === receipt.episodeId)) {
      await ctx.db.patch(current._id, { listingOrigins: [...origins, receipt] });
    }
    return false;
  }
  await ctx.db.insert("watchedEpisodes", {
    userId: user.userId, showId: user.showId, season: target.season, episode: target.episode,
    watchedAt: receipt.watchedAt, watchCount: 1, watchHistory: [receipt.watchedAt],
    sourceSeason: receipt.season, sourceEpisode: receipt.episode,
    sourceEpisodeId: "tvmaze:" + receipt.episodeId,
    providerEpisodeId: "tmdb:" + target.id, runtime: target.runtime, listingOrigins: [receipt],
  });
  return true;
}
