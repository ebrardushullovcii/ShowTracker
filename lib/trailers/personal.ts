import type { NormalizedShow } from "../api/types";
import { candidateKey, type Bucket, type ForYouItem, type ForYouRound, type SourceCandidate } from "../recommendations/session";
import type { TrackedTitleState } from "./candidates";
import type { TrailerCandidateSource } from "./feed";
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
};

// Each scored title costs one request, so a page asks about a bounded number.
const SCORED_PER_PAGE = 36;
const FIRST_PAGE = 6;
const PAGE = 9;
/** One of the engine's own picks after this many fresh titles. */
const FRESH_PER_PICK = 2;
/** Below this a title has a thread to the library but not a case for itself. */
const GOOD_FIT = 0.09;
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
 * It loads as the viewer swipes. The first page ranks one set of fresh titles
 * and does not wait for the engine's picks, so the first trailer comes up
 * quickly; the picks are fetched meanwhile and join from the second page on.
 * Fresh titles nobody with this taste watches are kept back until everything
 * better has been shown.
 */
export function createPersonalTrailerSource({ fresh, ranker, tracked }: PersonalSourceOptions): TrailerCandidateSource {
  const known = new Set<string>();
  let listPage = 1;
  let listsDone = false;
  let queue: SourceCandidate[] = [];
  let ranked: Scored[] = [];
  let leftovers: TrailerCandidate[] = [];
  let picks: Scored[] = [];
  const buzz = new Map<string, number>();
  const recentKinds: Bucket[] = [];
  let round: Promise<ForYouRound | null> | null = null;
  let picksDone = !ranker;

  const claim = (show: NormalizedShow) => {
    const key = trailerTitleKey(show);
    if (!key || known.has(key)) return false;
    known.add(key);
    // A trailer sells something to start. Only what is still waiting on the
    // watchlist stays in; the rest of the library has been started or left.
    const state = tracked.get(key);
    return state === undefined || state === "watchlist";
  };

  const startRound = () => {
    if (!picksDone && !round && ranker) round = ranker.nextRound().catch(() => null);
  };

  const collectPicks = async () => {
    if (!round) return;
    const result = await round;
    round = null;
    // The picks are an addition. Without them the feed is still a good one.
    if (!result || result.done) picksDone = true;
    for (const item of result?.items ?? []) {
      if (claim(item.show)) picks.push({ candidate: withReason(item, tracked), score: item.score, bucket: item.bucket });
    }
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
        queue.push(candidate);
      }
    }
  };

  const scoreFresh = async (taste: TasteRanker) => {
    const batch = queue.splice(0, SCORED_PER_PAGE);
    if (!batch.length) return;
    const { items, failed } = await taste.scoreTitles(batch);
    for (const item of items) {
      const score = item.score * (buzz.get(item.key) ?? 1);
      if (score > 0) ranked.push({ candidate: withReason(item, tracked), score, bucket: item.bucket });
      else leftovers.push({ show: item.show });
    }
    if (failed.length === batch.length) {
      // Nothing could be asked. The lists' own order is better than no feed.
      leftovers = [...batch.map(({ show }) => ({ show })), ...leftovers];
    }
    ranked.sort((a, b) => b.score - a.score);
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

  const hasMore = () =>
    !listsDone || queue.length > 0 || ranked.length > 0 || leftovers.length > 0 || picks.length > 0 || !picksDone;

  return {
    async loadPage(page) {
      const wantsFresh = queue.length < SCORED_PER_PAGE && !listsDone;
      if (wantsFresh) {
        try {
          await loadFresh();
        } catch (error) {
          // With something else in hand the lists can be tried again later.
          if (!ranked.length && !picks.length && !queue.length) throw error;
        }
      }

      if (!ranker) {
        const items = queue.splice(0, UNRANKED_PER_PAGE).map(({ show }) => ({ show }));
        return { items, hasMore: hasMore() };
      }

      const scoring = scoreFresh(ranker);
      startRound();
      await scoring;
      if (page > 1 && picks.length < PAGE) {
        await collectPicks();
        startRound();
      }

      const size = page > 1 ? PAGE : FIRST_PAGE;
      const items: TrailerCandidate[] = [];
      while (items.length < size) {
        const pickIsDue = items.length % (FRESH_PER_PICK + 1) === FRESH_PER_PICK;
        const next = (pickIsDue ? picks.shift() : undefined) ?? takeFresh() ?? picks.shift();
        if (!next) break;
        items.push(next.candidate);
        recentKinds.push(next.bucket);
        if (recentKinds.length > SAME_KIND_WINDOW) recentKinds.shift();
      }
      // Weak fits, and then the titles with no tie to the library at all, only
      // once there is nothing better left to load.
      if (!items.length && listsDone && !queue.length && picksDone) {
        items.push(...ranked.splice(0, PAGE).map(({ candidate }) => candidate));
        if (!items.length) items.push(...leftovers.splice(0, PAGE));
      }
      // Nothing cleared the bar on the very first page: show the best of it.
      if (!items.length && page === 1) items.push(...ranked.splice(0, FIRST_PAGE).map(({ candidate }) => candidate));
      if (!items.length && page === 1) items.push(...leftovers.splice(0, FIRST_PAGE));
      return { items, hasMore: hasMore() };
    },
  };
}
