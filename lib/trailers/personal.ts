import type { NormalizedShow } from "../api/types";
import { candidateKey, type Bucket, type ForYouItem, type ForYouRound, type SourceCandidate } from "../recommendations/session";
import type { TrackedTitleState } from "./candidates";
import type { TrailerCandidateSource } from "./feed";
import type { ReturningShows } from "./returning";
import { trailerTitleKey, type TrailerCandidate } from "./types";

/** New, upcoming and trending titles: one list per kind, most talked about first. */
export type FreshTitles = (page: number) => Promise<{ lists: SourceCandidate[][]; hasMore: boolean }>;

/** The For You engine, as far as this feed uses it. */
export type TasteRanker = {
  scoreTitles(candidates: readonly SourceCandidate[]): Promise<{ items: ForYouItem[]; failed: string[] }>;
  nextRound(): Promise<ForYouRound>;
};

export type PersonalSourceOptions = {
  fresh: FreshTitles;
  /** Leave out for someone with no library yet: they get the fresh titles as they come. */
  ranker?: TasteRanker;
  /** What the library already holds, keyed like feed items. */
  tracked: ReadonlyMap<string, TrackedTitleState>;
  /** New seasons of shows the viewer watches. */
  returning?: ReturningShows;
  /** Seen lately, or a poor match on an earlier visit. Ranked only once everything else has been offered. */
  canWait?: ReadonlySet<string>;
  /** Told which titles turned out to be a poor match, keyed like feed items. */
  onWeakFits?: (keys: string[]) => void;
  /**
   * How far the viewer has come, counted in swipes. Arriving loads only what
   * the first few trailers need; the rest starts as they show they are staying.
   */
  swipes?: () => number;
};

// Each scored title costs one request. The first set is wide, because the feed
// opens on the best of it. Later ones are small, so they are quick to arrive.
const FIRST_SET = 36;
const NEXT_SET = 18;
const FIRST_PAGE = 6;
// Small, so that what is found while the viewer swipes comes up soon.
const PAGE = 3;
/** One of the engine's own picks after this many fresh titles. */
const FRESH_PER_PICK = 2;
/** Below this a title has a thread to the library but not a case for itself. */
const GOOD_FIT = 0.09;
/** Good fits in hand below this: rank more, before they are needed. */
const LOW_STOCK = 4;
/** A new season can be the third trailer, and after that there are four others between two of them. */
const FIRST_RETURNING = 2;
/** Looking for them waits for a second swipe. One found on an earlier visit does not. */
const SEARCH_FROM_SWIPE = 2;
const RETURNING_EVERY = 5;
/** Most visits are over by the third trailer. The engine's round is for the ones that are not. */
const ROUND_FROM_SWIPE = 3;
const UNRANKED_PER_PAGE = 12;

/** The last title of a list's page counts this much less than its first. */
const BUZZ = 0.35;
/** What each of the last few trailers of the same kind takes off the next one. */
const SAME_KIND = 0.75;
const SAME_KIND_WINDOW = 4;

type Scored = { candidate: TrailerCandidate; score: number; bucket: Bucket };

function withReason(item: ForYouItem, tracked: ReadonlyMap<string, TrackedTitleState>): TrailerCandidate {
  // A title already on the watchlist needs no argument.
  const known = tracked.has(trailerTitleKey(item.show) ?? "");
  return known || item.reason?.kind !== "seed"
    ? { show: item.show }
    : { show: item.show, reason: { title: item.reason.title, relation: item.reason.relation } };
}

/**
 * The feed made for one viewer: fresh titles in the order they fit this
 * person's taste, with the For You engine's own picks mixed in.
 *
 * Arriving costs one ranked set of fresh titles. From the first swipe on, more
 * are ranked in the background before the good ones run out, and a viewer who
 * keeps going gets a round of the engine's picks. Those join when they are
 * there: no page waits for them while there is anything else to show. Fresh titles nobody with this taste
 * watches are kept back until everything better has been shown.
 */
export function createPersonalTrailerSource({
  fresh,
  ranker,
  tracked,
  returning,
  canWait,
  onWeakFits,
  swipes = () => Infinity,
}: PersonalSourceOptions): TrailerCandidateSource {
  const known = new Set<string>();
  let listPage = 1;
  let listsDone = false;
  let queue: SourceCandidate[] = [];
  let waiting: SourceCandidate[] = [];
  let ranked: Scored[] = [];
  let leftovers: TrailerCandidate[] = [];
  let picks: Scored[] = [];
  const buzz = new Map<string, number>();
  const recentKinds: Bucket[] = [];
  let picksDone = !ranker;
  let given = 0;
  /** The next new season goes here, or as soon after it as there is one. */
  let returningDue = FIRST_RETURNING;
  /** Of those, how many were discoveries rather than new seasons. */
  let found = 0;
  const offered = new Set<string>();
  let setSize = FIRST_SET;
  let ranking: Promise<void> | null = null;
  let round: Promise<void> | null = null;

  const claim = (show: NormalizedShow) => {
    const key = trailerTitleKey(show);
    if (!key || known.has(key)) return false;
    known.add(key);
    // A trailer sells something to start. Only what is still waiting on the
    // watchlist stays in; the rest of the library has been started or left.
    const state = tracked.get(key);
    return state === undefined || state === "watchlist";
  };

  const startRound = (taste: TasteRanker) => {
    if (round || picksDone || picks.length >= PAGE) return;
    round = taste
      .nextRound()
      .catch(() => null)
      .then((result) => {
        round = null;
        // The picks are an addition. Without them the feed is still a good one.
        if (!result || result.done) picksDone = true;
        for (const item of result?.items ?? []) {
          if (claim(item.show)) picks.push({ candidate: withReason(item, tracked), score: item.score, bucket: item.bucket });
        }
      });
  };

  const loadFresh = async () => {
    const page = await fresh(listPage);
    listPage += 1;
    listsDone = !page.hasMore;
    const longest = page.lists.reduce((max, list) => Math.max(max, list.length), 0);
    // One from each list in turn, so no kind of title owns a page of requests.
    for (let row = 0; row < longest; row += 1) {
      for (const list of page.lists) {
        const candidate = list[row];
        if (!candidate || !claim(candidate.show)) continue;
        buzz.set(candidateKey(candidate.show), 1 - BUZZ * Math.min(1, listPage - 2 + row / Math.max(1, list.length)));
        const later = ranker && canWait?.has(trailerTitleKey(candidate.show) ?? "");
        (later ? waiting : queue).push(candidate);
      }
    }
  };

  const scoreFresh = async (taste: TasteRanker) => {
    const batch = queue.splice(0, setSize);
    setSize = NEXT_SET;
    if (!batch.length) return;
    const { items, failed } = await taste.scoreTitles(batch);
    const weak: string[] = [];
    for (const item of items) {
      const score = item.score * (buzz.get(item.key) ?? 1);
      if (score < GOOD_FIT) weak.push(trailerTitleKey(item.show) ?? "");
      if (score > 0) ranked.push({ candidate: withReason(item, tracked), score, bucket: item.bucket });
      else leftovers.push({ show: item.show });
    }
    if (failed.length === batch.length) {
      // Nothing could be asked. The lists' own order is better than no feed.
      leftovers = [...batch.map(({ show }) => ({ show })), ...leftovers];
    }
    ranked.sort((a, b) => b.score - a.score);
    if (weak.length) onWeakFits?.(weak);
  };

  const canRank = () => !listsDone || queue.length > 0 || waiting.length > 0;

  /** Ranks the next set of fresh titles. One set at a time, shared by whoever asks. */
  const rankMore = (taste: TasteRanker) => {
    ranking ??= (async () => {
      if (queue.length < setSize && !listsDone) {
        try {
          await loadFresh();
        } catch (error) {
          // The titles already listed can still be ranked. The list is tried again next time.
          if (!queue.length) throw error;
        }
      }
      if (!queue.length && listsDone) [queue, waiting] = [waiting, []];
      await scoreFresh(taste);
    })().finally(() => {
      ranking = null;
    });
    return ranking;
  };

  // The best fit that is not one more of what was just shown.
  const takeFresh = () => {
    let best = -1;
    let bestValue = 0;
    ranked.forEach((entry, index) => {
      if (entry.score < GOOD_FIT) return;
      const value = entry.score * SAME_KIND ** recentKinds.filter((kind) => kind === entry.bucket).length;
      if (value > bestValue) [best, bestValue] = [index, value];
    });
    return best < 0 ? undefined : ranked.splice(best, 1)[0];
  };

  const goodFits = () => ranked.filter((entry) => entry.score >= GOOD_FIT).length;

  const takeReturning = (): TrailerCandidate | undefined => {
    for (let item = returning?.ready.shift(); item; item = returning?.ready.shift()) {
      if (offered.has(item.key)) continue;
      offered.add(item.key);
      return { show: item.show, ready: item };
    }
    return undefined;
  };

  const takeGood = (size: number) => {
    const items: TrailerCandidate[] = [];
    while (items.length < size) {
      const season = given >= returningDue ? takeReturning() : undefined;
      if (season) {
        items.push(season);
        returningDue = given + RETURNING_EVERY;
        given += 1;
        continue;
      }
      const pickIsDue = found % (FRESH_PER_PICK + 1) === FRESH_PER_PICK;
      const next = (pickIsDue ? picks.shift() : undefined) ?? takeFresh() ?? picks.shift();
      if (!next) break;
      items.push(next.candidate);
      given += 1;
      found += 1;
      recentKinds.push(next.bucket);
      if (recentKinds.length > SAME_KIND_WINDOW) recentKinds.shift();
    }
    return items;
  };

  const hasMore = () =>
    canRank() || ranking !== null || ranked.length > 0 || leftovers.length > 0 || picks.length > 0 || !picksDone;

  return {
    async loadPage(page) {
      if (!ranker) {
        if (queue.length < UNRANKED_PER_PAGE && !listsDone) {
          await loadFresh().catch((error) => {
            if (!queue.length) throw error;
          });
        }
        const items = queue.splice(0, UNRANKED_PER_PAGE).map(({ show }) => ({ show }));
        return { items, hasMore: hasMore() };
      }

      const size = page > 1 ? PAGE : FIRST_PAGE;
      // One a previous visit found can make the first page, if it is there in time.
      if (page === 1) void returning?.recall();
      if (page > 1) {
        if (swipes() >= SEARCH_FROM_SWIPE) void returning?.search();
        if (swipes() >= ROUND_FROM_SWIPE) startRound(ranker);
        // Its failure is only news once the titles are needed, and then it is asked for again.
        if (swipes() > 0 && goodFits() < LOW_STOCK + size && canRank()) rankMore(ranker).catch(() => {});
      }

      let items = takeGood(size);
      if (!items.length && (ranking || canRank())) {
        await rankMore(ranker);
        items = takeGood(size);
        // On the first page the best there is beats an empty screen. Later on
        // the next set may hold something better.
        if (!items.length && page > 1 && canRank()) return { items, hasMore: true };
      }
      // Weak fits, then titles with no tie to the library at all.
      if (!items.length) items = ranked.splice(0, size).map(({ candidate }) => candidate);
      if (!items.length) items = leftovers.splice(0, size);
      if (!items.length) {
        const season = takeReturning();
        if (season) items = [season];
      }
      // Nothing left but the engine's own picks.
      if (!items.length && !picksDone) {
        startRound(ranker);
        await round;
        items = takeGood(size);
      }
      return { items, hasMore: hasMore() };
    },
  };
}
