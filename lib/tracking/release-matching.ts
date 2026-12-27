// TMDB numbers can be season-relative or absolute. Only the verified
// release and its stable episode identities can authorize a transfer.
export type EpisodePosition = { season: number; episode: number };
export type EpisodeRecord = EpisodePosition & {
  id: number;
  day: string;
  title?: string;
  runtime?: number;
};
export type EarlyListing = EpisodeRecord & {
  availableAt: number;
  precise: boolean;
  summary?: string;
  image?: string;
};
export type ReleaseGroup = {
  tmdbId: number;
  tvmazeId: number;
  imdbId: string;
  anchor: EpisodeRecord;
  previous: number;
  source: string;
  episodes: EarlyListing[];
};
export type ListingUpdate = ListingState | { withdrawal: number[]; movedTo?: string };
export type SavedListing = {
  tvmazeId: number;
  episodeId: number;
  watchedAt: number;
};
export type ReleaseMatch = { episodeId: number; target: EpisodeRecord };
export type ReleaseDecision =
  | { kind: "waiting" | "review"; matches: [] }
  | { kind: "matched"; matches: ReleaseMatch[] };

const dayMs = 86400000;
const safe = (n: number) => Number.isSafeInteger(n) && n > 0;
const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0, 10) === value;
const normalized = (name?: string) => (name ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function distinctTitle(name?: string) {
  const title = normalized(name);
  return /^(episode|chapter|part|ep|s\d+e)?\d+$|^(tba|tbd|untitled|episode|tobeannounced)$/.test(title) ? "" : title;
}
const positionKey = (e: EpisodePosition) => e.season + ":" + e.episode;
const samePosition = (a: EpisodePosition, b: EpisodePosition) => positionKey(a) === positionKey(b);
const byPosition = (a: EpisodePosition, b: EpisodePosition) => a.season - b.season || a.episode - b.episode;
function uniqueCoordinates(rows: EpisodeRecord[]) {
  return new Set(rows.map(positionKey)).size === rows.length && new Set(rows.map(e => e.id)).size === rows.length &&
    rows.every(r => safe(r.id) && safe(r.season) && safe(r.episode) && validDay(r.day));
}
function compatible(a: EpisodeRecord, b: EpisodeRecord) {
  const left = distinctTitle(a.title), right = distinctTitle(b.title);
  if (left && right && left !== right) return false;
  if (a.runtime && b.runtime && Math.abs(a.runtime - b.runtime) > Math.max(5, Math.min(a.runtime, b.runtime) * 0.25)) return false;
  return true;
}
function follows(previous: EpisodeRecord, next: EpisodeRecord) {
  return (previous.season === next.season && next.episode === previous.episode + 1) ||
    (next.season === previous.season + 1 && (next.episode === 1 || next.episode === previous.episode + 1));
}

// An official announcement is scoped to one batch, not permission to
// invent every later episode or to convert a placeholder into a clock.
export function validReleaseGroup(group: ReleaseGroup) {
  const { episodes, anchor } = group;
  return safe(group.tmdbId) && safe(group.tvmazeId) && /^tt\d+$/.test(group.imdbId) &&
    safe(group.previous) && group.previous >= anchor.episode && /^https:\/\/[^/\s]+\//.test(group.source) &&
    uniqueCoordinates([anchor]) && episodes.length > 0 && uniqueCoordinates(episodes) &&
    episodes.every((e, i) => e.day === episodes[0].day && e.day > anchor.day &&
      safe(e.availableAt) && e.availableAt >= Date.parse(e.day) - 14 * 3600000 &&
      e.availableAt <= Date.parse(e.day) + 36 * 3600000 &&
      !/\b(recap|special|trailer|preview|previously on)\b/i.test(e.title ?? "") &&
      e.season === episodes[0].season && e.episode === episodes[0].episode + i &&
      (!i || e.availableAt >= episodes[i - 1].availableAt));
}

// Fail closed on partial batches, recaps, splits, reassigned anchors or
// conflicting titles. Do not use a viewer's watch count to pick a target.
export function matchRelease(
  group: ReleaseGroup,
  regular: EpisodeRecord[],
  now: number,
  trailingTitles?: string[],
): ReleaseDecision {
  const review: ReleaseDecision = { kind: "review", matches: [] };
  const waiting: ReleaseDecision = { kind: "waiting", matches: [] };
  if (!validReleaseGroup(group)) return review;
  const rows = [...regular].sort(byPosition);
  if (!uniqueCoordinates(rows)) return review;
  const anchorIndex = rows.findIndex(r => r.id === group.anchor.id);
  if (anchorIndex < 0 || !samePosition(rows[anchorIndex], group.anchor) || rows[anchorIndex].day !== group.anchor.day) {
    return review;
  }
  const listings = group.episodes;
  const first = listings[0], day = Date.parse(first.day);
  const next = rows.slice(anchorIndex + 1);
  if (!next.length || listings.some(e => e.availableAt > now)) return waiting;
  const candidates = next.filter(e => e.day === first.day);
  if (candidates.length === 0 && listings.length === 1 && Math.abs(day - Date.parse(next[0].day)) === dayMs &&
      distinctTitle(first.title) && distinctTitle(first.title) === distinctTitle(next[0].title) &&
      next.filter(e => distinctTitle(first.title) === distinctTitle(e.title)).length === 1) {
    candidates.push(next[0]);
  }
  if (!candidates.length || candidates.length !== listings.length || !samePosition(candidates[0], next[0]) ||
      candidates.some((c, i) => c.id !== next[i].id ||
        !follows(i ? candidates[i - 1] : group.anchor, c) || !compatible(listings[i], c) ||
        /\b(?:recap|special|trailer|preview|previously on)\b/i.test(c.title ?? ""))) {
    return review;
  }
  // Reject displaced distinctive titles across the batch, following dated rows,
  // or trailing undated TMDB rows even when one side uses a generic placeholder.
  for (let i = 0; i < listings.length; i++) {
    const lt = distinctTitle(listings[i].title);
    const rt = distinctTitle(candidates[i].title);
    if (lt && (next.some(r => r.id !== candidates[i].id && distinctTitle(r.title) === lt) ||
        trailingTitles?.some(t => distinctTitle(t) === lt))) return review;
    if (rt && listings.some((l, j) => j !== i && distinctTitle(l.title) === rt)) return review;
  }
  if (candidates.some(c => Date.parse(c.day) > now)) return waiting;
  return { kind: "matched", matches: listings.map((e, i) => ({ episodeId: e.id, target: candidates[i] })) };
}

// An episode receipt is viewer-specific. It never changes a shared total.
// Keep the original title and coordinates on the receipt for withdrawals.
export type ListingReceipt = SavedListing & {
  label: string;
  day: string;
  season: number;
  episode: number;
  confirmedEarly?: boolean;
};
export type ListingState = {
  ready: boolean;
  group: ReleaseGroup;
  phase: "waiting" | "review" | "matched" | "withdrawn";
  targets: EpisodeRecord[];
  // The first targets TMDB listed, kept if it later removes them. A
  // different replacement still needs a review.
  priorTargets?: EpisodeRecord[];
  // Real titles of the rows TMDB lists after the batch, dated or not. One of
  // them matching a saved watch means the batch rows are not the whole story.
  trailingTitles?: string[];
  ambiguous?: boolean;
  // The new day of a withdrawn listing, when a provider already has one.
  movedTo?: string;
};
export type ListingProgress = {
  base: number;
  at: number;
  count: number;
  watched: number;
  pending: string[];
  held?: string[];
  // When `held` rows open while TMDB does not list the batch yet. Unlike
  // `holdUntil` this never changes the counts.
  heldUntil?: number;
  origin?: number;
  credited?: number;
  aliases?: boolean;
  holdUntil?: number;
};

export function sameListing(group: ReleaseGroup, item: { mediaType: string; tmdbId?: number; tvmazeId?: number; imdbId?: string }) {
  return item.mediaType === "tv" && item.tmdbId === group.tmdbId &&
    item.tvmazeId === group.tvmazeId && item.imdbId === group.imdbId;
}

export function receiptFor(receipts: ListingReceipt[] | undefined, group: ReleaseGroup, episode: EarlyListing) {
  return receipts?.find(r => r.tvmazeId === group.tvmazeId && r.episodeId === episode.id);
}

const rowKey = (e: EpisodeRecord) => positionKey(e) + "@" + e.day;
export const isAfter = (anchor: EpisodePosition, e: EpisodePosition) => byPosition(anchor, e) < 0;

// One checklist row per listed episode, in the same order. Any other length
// is a split, a partial batch or a list that also has later episodes.
const isPaired = (state: ListingState) => state.targets.length === state.group.episodes.length;

// Listed times never decrease, so the released part is always a prefix.
function openedCount(state: ListingState, now: number) {
  if (!isPaired(state)) return 0;
  const held = state.group.episodes.findIndex((e, i) =>
    e.availableAt > now || Date.parse(state.targets[i].day) > now);
  return held < 0 ? state.targets.length : held;
}

// The single rule for how far the shared count may go before the whole batch
// is out. The worker, the import, the timer and every reader use this, so a
// count can never include an episode that has not been released. A postponed
// row keeps its old listed time, so the server says which ones those are.
export function listingHold(state: ListingState | undefined, now: number, postponed: boolean[] = []) {
  if (state?.phase !== "waiting") return undefined;
  const times = state.group.episodes.map(e => e.availableAt).filter(at => at > now);
  if (!times.length) return undefined;
  const open = Array.from({ length: openedCount(state, now) }, (_, i) => i).filter(i => !postponed[i]);
  return {
    open,
    opened: open.length,
    released: state.group.previous + open.length,
    until: isPaired(state) ? Math.min(...times) : Math.max(...times),
  };
}

// A later row that TMDB dates after the whole listing is held by its own date.
export function heldTargets(state: ListingState, now: number, postponed?: boolean[]) {
  const hold = listingHold(state, now, postponed);
  if (!hold) return [];
  const last = Math.max(...state.group.episodes.map(e => e.availableAt));
  return state.targets.flatMap((target, i) => {
    if (hold.open.includes(i) || Date.parse(target.day) > last) return [];
    return [{ target, at: isPaired(state) ? state.group.episodes[i].availableAt : last }];
  });
}

// Before TMDB lists the batch, its first rows can only be one of these.
export function possiblePositions({ anchor }: { anchor: EpisodePosition }, i: number): EpisodePosition[] {
  return [
    { season: anchor.season, episode: anchor.episode + 1 + i },
    { season: anchor.season + 1, episode: 1 + i },
    { season: anchor.season + 1, episode: anchor.episode + 1 + i },
  ];
}

// The server sends the numbers of postponed rows, in either provider's numbering.
export const isPostponedListing = (
  group: ReleaseGroup, i: number, postponed: (EpisodePosition & { date: number })[] | undefined, now: number,
) => !!postponed?.some(p => p.date > now &&
  [group.episodes[i], ...possiblePositions(group, i)].some(e => samePosition(e, p)));

// Listed episodes that Details counts before TMDB has them.
export const dueListings = (
  state: ListingState | undefined, postponed: (EpisodePosition & { date: number })[] | undefined, now: number,
) => state?.phase !== "waiting" || !state.ready || state.targets.length ? []
  : state.group.episodes.filter((e, i) => e.availableAt <= now && !isPostponedListing(state.group, i, postponed, now));

// TMDB's own positions for one listed episode, in any numbering it could use.
export function checklistPositions(state: ListingState, i: number): EpisodePosition[] {
  return isPaired(state) ? [state.targets[i]] : possiblePositions(state.group, i);
}

// Close to the release, a phone can receive the whole batch before the worker
// has seen all of it. A split adds rows that no listed position predicts, so
// everything after the last season is unreleased until its listing opens.
export function isUnlistedRow(
  state: ListingState | undefined, position: EpisodePosition, now: number, showReleased?: number,
  postponed: boolean[] = [],
) {
  const hold = state && listingHold(state, now, postponed);
  if (!hold) return false;
  const { group, targets } = state;
  if ((showReleased ?? 0) > hold.released || now < Date.parse(group.episodes[0].day) - 14 * 3600000 ||
      !isAfter(group.anchor, position)) return false;
  if (targets.length) return !hold.open.some(i => samePosition(targets[i], position));
  return !group.episodes.some((e, i) => e.availableAt <= now && !postponed[i] &&
    [e, ...possiblePositions(group, i)].some(p => samePosition(p, position)));
}

// Coordinates nobody can mark as an ordinary released episode yet. A phone can
// have a fresher TMDB response than the worker, with a date but no time.
export function heldPositions(state: ListingState | undefined, now: number, showReleased?: number) {
  if (!state || !listingHold(state, now)) return [];
  const { group, targets } = state;
  const slots = new Map<string, EpisodePosition & { at: number }>();
  const add = ({ season, episode }: EpisodePosition, at: number) => {
    // The two providers can number seasons differently. Never lock an older episode.
    if (isAfter(group.anchor, { season, episode }) && !slots.has(season + ":" + episode)) {
      slots.set(season + ":" + episode, { season, episode, at });
    }
  };
  if (targets.length) {
    for (const { target, at } of heldTargets(state, now)) add(target, at);
    return [...slots.values()];
  }
  const arriving = now >= Date.parse(group.episodes[0].day) - 14 * 3600000 &&
    (showReleased ?? 0) <= group.previous;
  group.episodes.forEach((e, i) => {
    if (e.availableAt <= now) return;
    add(e, e.availableAt);
    if (arriving) for (const position of possiblePositions(group, i)) add(position, e.availableAt);
  });
  return [...slots.values()];
}

// A regular episode between the last season and the announced premiere is a
// real release of its own. The premiere must not hold it back.
export function precedesListing(group: ReleaseGroup, releasedAt: number | null | undefined) {
  return typeof releasedAt === "number" && Number.isFinite(releasedAt) &&
    releasedAt > Date.parse(group.anchor.day) && releasedAt < Date.parse(group.episodes[0].day) - dayMs;
}

// Released listings the viewer finished that the checklist does not count yet.
// Marking the same story in both places is one watch, not two. A second credit
// would hide an older episode the viewer has not seen. A postponed episode is
// not part of the count yet, so its watch must not stand in for another one.
export function creditedListings(
  state: ListingState, receipts: ListingReceipt[] | undefined, now: number,
  isWatched: (e: EpisodePosition) => boolean = () => false,
  isPostponed: (e: EpisodePosition) => boolean = () => false,
) {
  const { group, targets } = state;
  return group.episodes.filter((e, i) => {
    if (e.availableAt > now || !receiptFor(receipts, group, e)) return false;
    const own = checklistPositions(state, i);
    const usedByAnother = isPaired(state) && targets.some((t, j) => j !== i && samePosition(t, e));
    return !(usedByAnother ? own : [...own, e]).some(p => isAfter(group.anchor, p) && (isWatched(p) || isPostponed(p)));
  });
}

// The saved title can prove that a watch belongs to a different row than its
// position suggests. Only the viewer can settle that.
export function receiptNeedsReview(state: ListingState, receipt: ListingReceipt) {
  const label = distinctTitle(receipt.label);
  const i = state.group.episodes.findIndex(e => e.id === receipt.episodeId);
  const target = state.targets[i];
  if (!label || !target) return false;
  const title = distinctTitle(target.title);
  return (!!title && title !== label) ||
    state.targets.some((t, j) => j !== i && distinctTitle(t.title) === label) ||
    !!state.trailingTitles?.some(t => distinctTitle(t) === label);
}

export function listingProgress(
  state: ListingState | undefined,
  receipts: ListingReceipt[] | undefined,
  now: number,
  showReleased?: number,
  isWatched?: (e: EpisodePosition) => boolean,
  isPostponed?: (e: EpisodePosition) => boolean,
  postponed: boolean[] = [],
) {
  // A withdrawn listing never clamps canonical releases or suppresses future dates.
  if (!state || state.phase === "withdrawn") return undefined;
  const { group, targets } = state;
  const canonical = state.phase === "matched" || state.phase === "review";
  const aliases = group.episodes.filter(e =>
    !targets.some(t => samePosition(t, e) && t.day === e.day)).map(rowKey);
  const pending = canonical ? aliases : group.episodes.map(rowKey);
  if (canonical && !pending.length) return undefined;
  const credited = canonical ? 0 : creditedListings(state, receipts, now, isWatched, isPostponed).length;
  // TMDB already lists the batch. Hold its unreleased rows, and keep a row the
  // viewer finished early out of today's episodes until its watch is attached.
  if (state.phase === "waiting" && targets.length > 0) {
    const finished = isPaired(state) ? targets.filter((_, i) => group.episodes[i].availableAt <= now &&
      receiptFor(receipts, group, group.episodes[i])).map(rowKey) : [];
    const suppressed = [...new Set([...aliases, ...finished])];
    const hold = listingHold(state, now, postponed);
    if (!hold) {
      if (!suppressed.length && !credited) return undefined;
      return JSON.stringify({
        base: group.previous, at: 0, count: 0, watched: 0, pending: suppressed, aliases: true,
        ...(credited > 0 && { credited }),
      });
    }
    const base = Math.max(hold.released, showReleased ?? 0);
    const held = heldTargets(state, now, postponed).map(({ target }) => rowKey(target));
    return JSON.stringify({
      base, at: 0, count: 0, watched: 0, pending: suppressed,
      ...(held.length && { held }),
      ...(base !== group.previous && { origin: group.previous }),
      ...(credited > 0 && { credited }),
      holdUntil: hold.until,
    });
  }
  // If canonical releasedEpisodes already passed base while waiting without targets
  // (e.g. Details refreshed TMDB before the worker), never clamp canonical progress
  // and keep any early-listing receipts credited so finished episodes do not reappear.
  if (state.phase === "waiting" && typeof showReleased === "number" && showReleased > group.previous) {
    return JSON.stringify({
      base: group.previous, at: 0, count: 0, watched: 0, pending, aliases: true,
      ...(credited > 0 && { credited }),
    });
  }
  const ready = !state.ready ? [] : group.episodes.filter((e, i) => e.availableAt <= now && !postponed[i]);
  // TMDB can add the batch in its own numbering on release night, before any
  // import has seen it. Those calendar rows wait for the same time.
  const listed = new Set(pending);
  const held = canonical ? [] : [...new Set(group.episodes.flatMap((e, i) => e.availableAt <= now ? [] :
    possiblePositions(group, i).map(p => rowKey({ ...e, season: p.season, episode: p.episode }))))]
    .filter(key => !listed.has(key));
  const result: ListingProgress = {
    base: group.previous,
    at: canonical ? 0 : ready[ready.length - 1]?.availableAt ?? 0,
    count: canonical ? 0 : ready.length,
    watched: canonical || !ready.length ? 0 : credited,
    pending,
    ...(held.length && { held, heldUntil: Math.max(...group.episodes.map(e => e.availableAt)) }),
    ...(canonical && { aliases: true }),
  };
  return JSON.stringify(result);
}

export function readListingProgress(value: string | undefined): ListingProgress | null {
  if (!value) return null;
  try {
    const item: ListingProgress = JSON.parse(value);
    if (safe(item?.base) && Number.isSafeInteger(item.count) && Number.isSafeInteger(item.watched) &&
        item.watched >= 0 && item.count >= item.watched && Array.isArray(item.pending) &&
        item.pending.every(k => typeof k === "string") &&
        item.count <= item.pending.length && Number.isFinite(item.at) &&
        (item.held === undefined || (Array.isArray(item.held) && item.held.every(k => typeof k === "string"))) &&
        (item.heldUntil === undefined || Number.isFinite(item.heldUntil)) &&
        (item.origin === undefined || safe(item.origin)) &&
        (item.credited === undefined || (Number.isSafeInteger(item.credited) && item.credited > 0)) &&
        (item.holdUntil === undefined || Number.isFinite(item.holdUntil))) return item;
  } catch { /* A corrupt annotation cannot create availability. */ }
  return null;
}

// The regular feed and the VPS export keep their original denominators.
// Only a capable client receives the additional checkable positions.
export function withListedEpisodes<T extends {
  listingProgress?: string; watchedEpisodesCount: number; remainingEpisodes?: number;
  totalEpisodes?: number; homeSortAt?: number; newEpisodeSignalAt?: number;
  lastWatchedAt: number; status: string;
}>(row: T, supportsListings: boolean, now = Date.now()): T {
  const info = readListingProgress(row.listingProgress);
  if (!info || !row.watchedEpisodesCount || !["completed","watching"].includes(row.status)) return row;
  const rawTotal = row.watchedEpisodesCount + (row.remainingEpisodes ?? 0);
  // A later part of the batch can be checked off while an earlier one is still
  // only a saved listing watch. Both count.
  if (row.watchedEpisodesCount > info.base && !(info.credited && row.watchedEpisodesCount < rawTotal)) return row;
  const origin = info.origin ?? info.base;
  if (info.holdUntil !== undefined && now < info.holdUntil) {
    const total = Math.min(info.base, rawTotal);
    const credit = Math.min(info.credited ?? 0, Math.max(0, total - origin));
    const watched = Math.min(total, row.watchedEpisodesCount + credit);
    const remaining = Math.max(0, total - watched);
    return {
      ...row,
      totalEpisodes: total,
      watchedEpisodesCount: watched,
      remainingEpisodes: remaining,
      ...(remaining === 0 ? { newEpisodeSignalAt: undefined } : {}),
    };
  }
  if (info.aliases || info.holdUntil !== undefined || rawTotal > info.base) {
    if (!info.credited) return row;
    const credit = Math.min(info.credited, Math.max(0, rawTotal - origin));
    if (credit <= 0) return row;
    const watched = Math.min(rawTotal, row.watchedEpisodesCount + credit);
    const remaining = Math.max(0, rawTotal - watched);
    return {
      ...row,
      totalEpisodes: rawTotal,
      watchedEpisodesCount: watched,
      remainingEpisodes: remaining,
      ...(remaining === 0 ? { newEpisodeSignalAt: undefined } : {}),
    };
  }
  const n = supportsListings ? info.count : 0;
  const watched = row.watchedEpisodesCount + (supportsListings ? info.watched : 0);
  const total = rawTotal + n;
  const active = n > info.watched;
  return {
    ...row, totalEpisodes: total, watchedEpisodesCount: watched, remainingEpisodes: total - watched,
    ...(active ? {
      homeSortAt: Math.max(row.homeSortAt ?? 0, info.at),
      newEpisodeSignalAt: Math.max(row.newEpisodeSignalAt ?? 0, info.at, row.lastWatchedAt + 1),
    } : total === watched ? { newEpisodeSignalAt: undefined } : {}),
  };
}

export function isListingCalendarRow(
  value: string | undefined, season: number, episode: number, day: string, now = Date.now(),
) {
  const info = readListingProgress(value);
  if (!info) return false;
  const prefix = season + ":" + episode + "@";
  const matches = (keys: string[] | undefined) => !!keys?.some(key => key.startsWith(prefix) &&
    Math.abs(Date.parse(key.slice(prefix.length)) - Date.parse(day)) <= dayMs);
  if (matches(info.pending)) return true;
  const until = info.holdUntil ?? info.heldUntil;
  return until !== undefined && now < until && matches(info.held);
}
