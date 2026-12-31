import type { NormalizedShow } from "../api/types";
import {
  candidateKey,
  type Bucket,
  type ForYouItem,
  type ForYouReason,
  type ForYouRound,
  type PickOptions,
  type SourceCandidate,
  type Told,
} from "../recommendations/session";
import type { TrackedTitleState } from "./candidates";
import type { TrailerCandidateSource } from "./feed";
import { matchesType, showBucket, trailerBucket } from "./filter";
import type { ReturningShows } from "./returning";
import { trailerScope, trailerTitleKey, type TrailerCandidate, type TrailerFeedItem, type TrailerScope, type TrailerType } from "./types";

/** New or upcoming titles: one list per kind, most talked about first. */
export type FreshTitles = (page: number) => Promise<{ lists: SourceCandidate[][]; hasMore: boolean }>;

/** The For You engine, as far as this feed uses it. */
export type TasteRanker = {
  scoreTitles(candidates: readonly SourceCandidate[]): Promise<{ items: ForYouItem[]; failed: string[] }>;
  nextRound(signal?: AbortSignal, options?: PickOptions): Promise<ForYouRound>;
  askNews(limit: number, only?: readonly string[]): Promise<Told[]>;
  take(limit: number, options?: PickOptions): ForYouItem[];
  rescore(keys: readonly string[]): ReadonlyMap<string, Pick<ForYouItem, "score" | "sources" | "reason" | "news">>;
};

export type PersonalSourceOptions = {
  scope: TrailerScope;
  types?: readonly TrailerType[];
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
const FIRST_PAGE: Record<TrailerScope, number> = { upcoming: 6, out: 3 };
// Small, so that what is found while the viewer swipes comes up soon.
const PAGE = 3;
/**
 * Whose turn it is, over and over. What is still to come is mostly news, with a
 * title like the ones they liked now and then. What is out is led by the
 * engine's picks, from any year, with something recent in between.
 */
const TURNS: Record<TrailerScope, ("fresh" | "pick")[]> = {
  upcoming: ["fresh", "fresh", "pick"],
  out: ["pick", "pick", "fresh"],
};
/** Below this a title has a thread to the library but not a case for itself. */
const GOOD_FIT = 0.09;
/** Good fits in hand below this: rank more, before they are needed. */
const LOW_STOCK = 4;
/** A new season can be the third trailer, and after that there are four others between two of them. */
const FIRST_RETURNING = 2;
/** Looking for them waits for a second swipe. One found on an earlier visit does not. */
const SEARCH_FROM_SWIPE = 2;
const RETURNING_EVERY = 5;
/** What is to come has no rounds. Franchise titles join its picks this often, as many as a round would bring. */
const FRANCHISE_EVERY = 30;
/** The latest likes and saves looked into on arrival. */
const NEWS_ON_ARRIVAL = 6;
/** Of three trailers in a row, one may follow from something just liked or saved. */
const NEWS_GAP = 2;
/** And after a like this many are worked in among the next ones. */
const LIFTED = 3;
/** Little is known about titles that are not out yet. Sharing this much of its genres with a liked one is telling. */
const SAME_SORT = 0.55;
/** What that adds to a title's score. */
const SAME_SORT_BONUS = 0.5;
/** Of the titles nobody has asked about yet, this many of the liked sort are asked about at once. */
const SAME_SORT_CHECKS = 6;
const UNRANKED_PER_PAGE = 12;

/** The last title of a list's page counts this much less than its first. */
const BUZZ = 0.35;
/** What each of the last few trailers of the same kind takes off the next one. */
const SAME_KIND = 0.75;
const SAME_KIND_WINDOW = 4;
/** What following from the same title as one of the last few takes off. */
const SAME_LEAD = 0.5;

type Judged = { show: NormalizedShow; reason: ForYouReason | null; bucket: Bucket };
type Scored = Judged & {
  key: string;
  /** What the engine says. */
  fit: number;
  /** With how much it is talked about, and whether it is of a sort they just liked. */
  score: number;
  news: boolean;
  genres: readonly string[];
};

function freshCandidate({ show, signals }: SourceCandidate): TrailerCandidate {
  return { show, mediaBucket: showBucket(show, signals.japaneseAnimation) };
}

function withReason({ show, reason, bucket }: Judged, tracked: ReadonlyMap<string, TrackedTitleState>): TrailerCandidate {
  // A title already on the watchlist needs no argument.
  const known = tracked.has(trailerTitleKey(show) ?? "");
  const candidate = { show, mediaBucket: bucket };
  return known || !reason || reason.kind === "trending" ? candidate : { ...candidate, reason: { title: reason.title, relation: reason.relation } };
}

export type PersonalTrailerSource = TrailerCandidateSource & {
  /** Includes already ranked and still pending titles. No ranking work. */
  knows(key: string): boolean;
  /**
   * The viewer liked or saved something (`told`), and the engine has looked
   * into it. Everything not handed out yet gets its new place. Returns the few
   * titles that follow from it and should come up soon, best first. `ahead`
   * are the trailers already lined up that the viewer has not reached.
   */
  lift(told: readonly Told[], ahead: readonly TrailerFeedItem[]): Promise<TrailerCandidate[]>;
};

/** How much two titles are of the same sort, 0..1. */
function sameSort(a: readonly string[], b: readonly string[]) {
  const shared = a.filter((genre) => b.includes(genre)).length;
  return shared ? shared / (a.length + b.length - shared) : 0;
}

/**
 * One of the two feeds, made for one viewer: titles in the order they fit this
 * person's taste, new ones and the For You engine's own picks taking turns.
 *
 * Arriving costs one ranked set of new titles, and the engine's round where its
 * picks lead. From the first swipe on, more are ranked in the background before
 * the good ones run out. No page waits for the engine while there is anything
 * else to show. New titles nobody with this taste watches are kept back until
 * everything better has been shown.
 */
export function createPersonalTrailerSource({
  scope,
  types = [],
  fresh,
  ranker,
  tracked,
  returning,
  canWait,
  onWeakFits,
  swipes = () => Infinity,
}: PersonalSourceOptions): PersonalTrailerSource {
  const known = new Set<string>();
  let listPage = 1;
  let listsDone = false;
  let queue: SourceCandidate[] = [];
  let waiting: SourceCandidate[] = [];
  let ranked: Scored[] = [];
  let leftovers: TrailerCandidate[] = [];
  let picks: Scored[] = [];
  const buzz = new Map<string, number>();
  /** The genres of everything handed out, for when the viewer likes something. */
  const sorts = new Map<string, readonly string[]>();
  let lately: readonly Told[] = [];
  const recentKinds: Bucket[] = [];
  const recentLeads: (string | undefined)[] = [];
  let sinceNews = Infinity;
  // Hardly anything the engine finds by itself is still to come. There it only
  // adds what is like their likes, and what belongs with their own titles.
  let picksDone = !ranker || scope === "upcoming";
  let given = 0;
  let franchiseDue = 0;
  /** The next new season goes here, or as soon after it as there is one. */
  let returningDue = FIRST_RETURNING;
  /** Of those, how many were discoveries rather than new seasons. */
  let found = 0;
  const offered = new Set<string>();
  let setSize = FIRST_SET;
  let ranking: Promise<void> | null = null;
  let round: Promise<void> | null = null;
  /** What they liked before is being looked into, next to the first set. */
  let recalled: Promise<void> | null = null;

  const belongs = (released: string | undefined) => trailerScope(released, Date.now()) === scope;
  const inScope = (show: NormalizedShow, bucket: Bucket) => belongs(show.firstAired) && matchesType(types, bucket);

  const claim = (show: NormalizedShow, bucket: Bucket) => {
    if (!matchesType(types, bucket)) return false;
    const key = trailerTitleKey(show);
    if (!key || known.has(key)) return false;
    known.add(key);
    // A trailer sells something to start. Only what is still waiting on the
    // watchlist stays in; the rest of the library has been started or left.
    const state = tracked.get(key);
    return state === undefined || state === "watchlist";
  };

  /** The one of these it resembles most, if it is of the same sort at all. */
  const resembled = (told: readonly Told[], show: NormalizedShow, genres: readonly string[]) => {
    let best: { told: Told; value: number } | null = null;
    for (const one of told) {
      if (one.key === trailerTitleKey(show)) continue;
      const value = sameSort(one.genres, genres) * (one.mediaType === show.mediaType ? 1 : 0.85);
      if (value >= SAME_SORT && value > (best?.value ?? 0)) best = { told: one, value };
    }
    return best;
  };

  const weigh = (entry: Omit<Scored, "score">): Scored => {
    const like = resembled(lately, entry.show, entry.genres);
    return { ...entry, score: entry.fit * (buzz.get(entry.key) ?? 1) * (like ? 1 + SAME_SORT_BONUS * like.value : 1) };
  };
  const scored = ({ key, show, reason, score, bucket, news = false, genres = [] }: ForYouItem): Scored => {
    sorts.set(key, genres);
    return weigh({ key, show, reason, fit: score, bucket, news, genres });
  };

  const startRound = (taste: TasteRanker) => {
    if (round || picksDone || picks.length >= PAGE) return;
    round = taste
      .nextRound(undefined, { wanted: inScope })
      .catch(() => null)
      .then((result) => {
        round = null;
        // The picks are an addition. Without them the feed is still a good one.
        if (!result || result.done) picksDone = true;
        for (const item of result?.items ?? []) if (claim(item.show, item.bucket)) picks.push(scored(item));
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
        if (!candidate || !claim(candidate.show, showBucket(candidate.show, candidate.signals.japaneseAnimation))) continue;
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
    const [{ items, failed }] = await Promise.all([taste.scoreTitles(batch), recalled]);
    const weak: string[] = [];
    for (const item of items) {
      if (!matchesType(types, item.bucket)) continue;
      const entry = scored(item);
      if (entry.score < GOOD_FIT) weak.push(trailerTitleKey(item.show) ?? "");
      ranked.push(entry);
    }
    if (failed.length === batch.length) {
      // Nothing could be asked. The lists' own order is better than no feed.
      leftovers = [...batch.map(freshCandidate), ...leftovers];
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

  /** What they liked on an earlier visit, or on another device, counts from the first trailer on. */
  const recallNews = async (taste: TasteRanker) => {
    lately = await taste.askNews(NEWS_ON_ARRIVAL);
    for (const item of taste.take(PAGE, { wanted: inScope, newsOnly: true })) {
      if (item.score >= GOOD_FIT && claim(item.show, item.bucket)) picks.push(scored(item));
    }
  };

  /** A film or revival still to come of something they watch. Costs no request. */
  const recallFranchise = (taste: TasteRanker) => {
    if (scope !== "upcoming" || given < franchiseDue) return;
    franchiseDue = given + FRANCHISE_EVERY;
    for (const item of taste.take(PAGE, { wanted: inScope, franchiseOnly: true })) {
      if (claim(item.show, item.bucket)) picks.push(scored(item));
    }
  };

  const leadOf = ({ reason }: Judged) => (reason && reason.kind !== "trending" ? reason.title : undefined);

  // The best fit that is not one more of what was just shown.
  const takeBest = (list: Scored[], least = 0) => {
    let best = -1;
    let bestValue = 0;
    list.forEach((entry, index) => {
      if (entry.score < least || (entry.news && sinceNews < NEWS_GAP)) return;
      const lead = leadOf(entry);
      const value =
        entry.score *
        SAME_KIND ** recentKinds.filter((kind) => kind === entry.bucket).length *
        (lead !== undefined && recentLeads.includes(lead) ? SAME_LEAD : 1);
      if (value > bestValue) [best, bestValue] = [index, value];
    });
    return best < 0 ? undefined : list.splice(best, 1)[0];
  };
  const takeFresh = () => takeBest(ranked, GOOD_FIT);
  const takePick = () => takeBest(picks);

  const goodFits = () => ranked.filter((entry) => entry.score >= GOOD_FIT).length;

  const takeReturning = (): TrailerCandidate | undefined => {
    // Both feeds draw from the same few. Each takes its own.
    for (;;) {
      const at = returning?.ready.findIndex((item) => belongs(item.returning?.airs) && matchesType(types, trailerBucket(item))) ?? -1;
      if (at < 0) return undefined;
      const [item] = returning!.ready.splice(at, 1);
      if (offered.has(item.key)) continue;
      offered.add(item.key);
      return { show: item.show, ready: item };
    }
  };

  const gave = (entry: Scored) => {
    given += 1;
    found += 1;
    sinceNews = entry.news ? 0 : sinceNews + 1;
    recentKinds.push(entry.bucket);
    recentLeads.push(leadOf(entry));
    if (recentKinds.length > SAME_KIND_WINDOW) {
      recentKinds.shift();
      recentLeads.shift();
    }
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
      const turns = TURNS[scope];
      const next = turns[found % turns.length] === "pick" ? takePick() ?? takeFresh() : takeFresh() ?? takePick();
      if (!next) break;
      items.push({ ...withReason(next, tracked), ...(next.news ? { follows: true } : null) });
      gave(next);
    }
    // Nothing but follow-ups to a like is left. Better those than something that does not fit.
    if (!items.length && sinceNews < NEWS_GAP && [...ranked, ...picks].some((entry) => entry.news && entry.score >= GOOD_FIT)) {
      sinceNews = NEWS_GAP;
      return takeGood(1);
    }
    return items;
  };

  const hasMore = () =>
    canRank() || ranking !== null || ranked.length > 0 || leftovers.length > 0 || picks.length > 0 || !picksDone;

  return {
    knows: (key) => known.has(key),
    async loadPage(page) {
      if (!ranker) {
        if (queue.length < UNRANKED_PER_PAGE && !listsDone) {
          await loadFresh().catch((error) => {
            if (!queue.length) throw error;
          });
        }
        const items = queue.splice(0, UNRANKED_PER_PAGE).map(freshCandidate);
        return { items, hasMore: hasMore() };
      }

      const size = page > 1 ? PAGE : FIRST_PAGE[scope];
      if (scope === "out") startRound(ranker);
      recallFranchise(ranker);
      if (page === 1) {
        // One a previous visit found can make the first page, if it is there in time.
        void returning?.recall();
        recalled = recallNews(ranker).catch(() => {});
        await rankMore(ranker);
      } else {
        if (swipes() >= SEARCH_FROM_SWIPE) void returning?.search();
        // Its failure is only news once the titles are needed, and then it is asked for again.
        if (swipes() > 0 && goodFits() < LOW_STOCK + size && canRank()) rankMore(ranker).catch(() => {});
      }

      let items = takeGood(size);
      // On the first page the best there is beats waiting. Later on the next
      // set may hold something better.
      if (!items.length && page > 1 && (ranking || canRank())) {
        await rankMore(ranker);
        items = takeGood(size);
        if (!items.length && canRank()) return { items, hasMore: true };
      }
      // Nothing recent fits any more, but the engine is still looking.
      if (!items.length && round) {
        await round;
        items = takeGood(size);
      }
      // Weak fits, then titles with no tie to the library at all.
      if (!items.length) items = ranked.splice(0, size).map((entry) => withReason(entry, tracked));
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

    async lift(told, ahead) {
      if (!ranker || !told.length) return [];
      lately = [...told, ...lately].slice(0, NEWS_ON_ARRIVAL);
      const leads = new Set(told.map((one) => one.title));
      const follows: { candidate: TrailerCandidate; value: number; from?: Scored[]; entry?: Scored }[] = [];
      /** Does this title follow from what they just told us, and how strongly? */
      const judge = (show: NormalizedShow, bucket: Bucket, genres: readonly string[], score: number, reason: ForYouReason | null) => {
        const like = resembled(told, show, genres);
        const led = !!reason && reason.kind !== "trending" && leads.has(reason.title);
        if (!like && !led) return null;
        // Being the revival of something says more than resembling what they just liked.
        const because: ForYouReason = led || reason?.kind === "franchise" ? reason! : { kind: "seed", title: like!.told.title, relation: like!.told.relation };
        return { candidate: withReason({ show, bucket, reason: because }, tracked), value: (like?.value ?? SAME_SORT) + score };
      };

      // Titles of that sort nobody has asked about yet are asked about now.
      const wanted = queue
        .map((candidate) => ({ candidate, like: resembled(told, candidate.show, candidate.signals.genres)?.value ?? 0 }))
        .filter(({ like }) => like > 0)
        .sort((a, b) => b.like - a.like)
        .slice(0, SAME_SORT_CHECKS)
        .map(({ candidate }) => candidate);
      if (wanted.length) {
        queue = queue.filter((candidate) => !wanted.includes(candidate));
        const { items } = await ranker.scoreTitles(wanted).catch(() => ({ items: [] }));
        for (const item of items) if (matchesType(types, item.bucket)) ranked.push(scored(item));
      }
      // And what the engine now knows that goes with it waits with the picks until its turn.
      for (const item of ranker.take(LIFTED, { wanted: inScope, newsOnly: true })) {
        if (item.score >= GOOD_FIT && claim(item.show, item.bucket)) picks.push(scored(item));
      }

      const rescored = (list: Scored[]) => {
        const now = ranker.rescore(list.map((entry) => entry.key));
        return list.map((entry) => {
          const next = now.get(entry.key);
          return weigh(next ? { ...entry, fit: next.score, reason: next.reason, news: next.news === true } : entry);
        });
      };
      ranked = rescored(ranked).sort((a, b) => b.score - a.score);
      picks = rescored(picks);
      for (const list of [ranked, picks]) {
        for (const entry of list) {
          const follow = entry.fit > 0 && judge(entry.show, entry.bucket, entry.genres, entry.score, entry.reason);
          if (follow) follows.push({ ...follow, from: list, entry });
        }
      }
      const lined = ranker.rescore(ahead.map((item) => `tmdb:${item.key}`));
      for (const item of ahead) {
        const key = `tmdb:${item.key}`;
        const now = lined.get(key);
        const follow = !item.returning && judge(item.show, trailerBucket(item), sorts.get(key) ?? [], now?.score ?? 0, now?.reason ?? null);
        if (follow) follows.push(follow);
      }

      const chosen = follows.sort((a, b) => b.value - a.value).slice(0, LIFTED);
      for (const { from, entry } of chosen) if (from && entry) from.splice(from.indexOf(entry), 1);
      return chosen.map(({ candidate }) => candidate);
    },
  };
}
