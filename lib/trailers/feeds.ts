import type { TasteProfile } from "../recommendations/taste-profile";
import type { NormalizedShow } from "../api/types";
import type { TrackedTitleState } from "./candidates";
import { TrailerFeed, type TrailerFeedSnapshot, type TrailerResolver } from "./feed";
import { matchesType, showBucket, trailerBucket } from "./filter";
import { createPersonalTrailerSource, type FreshTitles, type PersonalTrailerSource, type TasteRanker } from "./personal";
import type { ReturningShows } from "./returning";
import { trailerScope, trailerTitleKey, type TrailerFeedItem, type TrailerScope, type TrailerType } from "./types";

/** Trailers resolved before the first page is shown. */
const FIRST_BATCH = 6;
/** Trailers kept ready beyond the one on screen, from the first swipe on. */
const LOOKAHEAD = 6;
/** Likes and saves looked into at a time. More than one means they are being quick. */
const NEWS_AT_ONCE = 3;
/** Bound video lookups when there are genuinely new titles on the first page. */
const REFRESH_LOOKUPS = 3;

export type LearningRanker = TasteRanker & { learn(profile: TasteProfile): readonly string[] };

type Lane = { feed: TrailerFeed; source: PersonalTrailerSource; wanted: number; reached: number };

/**
 * The two trailer feeds of one visit. They share what is known about the
 * viewer, so a like in one counts in the other. Each only starts when it is
 * wanted.
 */
export function createTrailerFeeds(options: {
  /** Leave out for someone with no library yet. */
  ranker?: LearningRanker;
  types?: readonly TrailerType[];
  fresh: (scope: TrailerScope, page: number, refresh?: AbortSignal, types?: readonly TrailerType[]) => ReturnType<FreshTitles>;
  resolve: TrailerResolver;
  tracked: ReadonlyMap<string, TrackedTitleState>;
  returning?: ReturningShows;
  /** Titles that never enter a feed. */
  exclude?: ReadonlySet<string>;
  /** Trailers shown lately. */
  recentlySeen?: ReadonlySet<string>;
  /** A poor match on an earlier visit. */
  weakFits?: ReadonlySet<string>;
  onWeakFits?: (keys: string[]) => void;
  onChange?: (scope: TrailerScope, snapshot: TrailerFeedSnapshot, replaced?: boolean) => void;
}) {
  const { ranker, fresh, types = [], tracked, returning, exclude, recentlySeen, weakFits, onWeakFits, onChange } = options;
  const lanes = new Map<TrailerScope, Lane>();
  const seenLately = new Set(recentlySeen);
  const pending = new Map<TrailerScope, AbortController>();

  const resolve: TrailerResolver = async (show, signal, bucket = showBucket(show)) => {
    if (!matchesType(types, bucket)) return null;
    const item = await options.resolve(show, signal, bucket);
    if (!item || !matchesType(types, item.mediaBucket ?? bucket)) return null;
    return item.mediaBucket ? item : { ...item, mediaBucket: bucket };
  };

  const lane = (scope: TrailerScope): Lane => {
    const existing = lanes.get(scope);
    if (existing) return existing;
    const source = createPersonalTrailerSource({
      scope,
      types,
      fresh: (page) => fresh(scope, page, undefined, types),
      ranker,
      tracked,
      returning,
      canWait: new Set([...seenLately, ...(weakFits ?? [])]),
      onWeakFits,
      swipes: () => made.reached,
    });
    const feed = new TrailerFeed({
      source,
      resolve,
      exclude,
      recentlySeen: seenLately,
      onChange: () => onChange?.(scope, feed.snapshot()),
    });
    const made: Lane = { feed, source, wanted: FIRST_BATCH, reached: 0 };
    lanes.set(scope, made);
    return made;
  };
  const cancelRefresh = (scope: TrailerScope) => {
    const work = pending.get(scope);
    if (!work) return;
    pending.delete(scope);
    work.abort();
  };

  return {
    /** Seed a replacement feed before opening it. Keep the exact page object and its player. */
    resume(scope: TrailerScope, item: TrailerFeedItem) {
      const { feed } = lane(scope);
      if (matchesType(types, trailerBucket(item))) feed.startWith(item, seenLately);
      return feed.snapshot();
    },
    /** Starts this feed if it was not started yet. */
    open(scope: TrailerScope) {
      const { feed, wanted } = lane(scope);
      return feed.ensure(wanted);
    },
    // Never open a second recommendation session or consume the next
    // round of picks. Refresh just the lists and keep the working queue.
    async refresh(scope: TrailerScope, recent: Iterable<string> = [], library = tracked) {
      const current = lanes.get(scope);
      if (!current || pending.has(scope)) return "ignored" as const;
      const request = new AbortController();
      pending.set(scope, request);
      const { signal } = request;
      try {
        const { lists } = await fresh(scope, 1, signal, types);
        if (signal.aborted) return "cancelled" as const;
        const before = current.feed.snapshot();
        const seen = new Set([...seenLately, ...recent]);
        for (const item of before.items.slice(0, current.reached + 1)) seen.add(item.key);
        const available = (key: string) => !library.has(key) || library.get(key) === "watchlist";
        const titles = new Map<string, { show: NormalizedShow; bucket: TrailerType }>();
        for (const { show, signals } of lists.flat()) {
          const bucket = showBucket(show, signals.japaneseAnimation);
          if (!matchesType(types, bucket)) continue;
          const key = trailerTitleKey(show);
          if (key && available(key) && !exclude?.has(key) && trailerScope(show.firstAired, Date.now()) === scope) {
            titles.set(key, { show, bucket });
          }
        }
        // Prefer new arrivals. With unchanged listings use an unseen
        // trailer already ranked for this viewer, preserving its reason.
        const queued = before.items.find(item => !seen.has(item.key) && titles.has(item.key));
        let lead = queued;
        let asked = 0;
        for (const [key, { show, bucket }] of titles) {
          if (seen.has(key) || seenLately.has(key) || current.feed.knows(key) ||
              (queued && current.source.knows(key))) continue;
          if (++asked > REFRESH_LOOKUPS) break;
          const found = await resolve(show, signal, bucket);
          if (signal.aborted) return "cancelled" as const;
          if (found?.videos.length && found.key === key && !current.feed.knows(key) && !seenLately.has(key)) {
            lead = found;
            break;
          }
        }
        if (!lead) {
          // The viewer can be at the end of a small catalogue.
          lead = before.items.find((item, i) => i !== current.reached && titles.has(item.key));
        }
        if (!lead || signal.aborted) return "unchanged" as const;
        for (const key of seen) seenLately.add(key);
        current.feed.startWith(lead, seenLately);
        current.reached = 0;
        current.wanted = FIRST_BATCH;
        onChange?.(scope, current.feed.snapshot(), true);
        return "updated" as const;
      } catch {
        return signal.aborted ? "cancelled" as const : "failed" as const;
      } finally {
        if (pending.get(scope) === request) pending.delete(scope);
      }
    },
    cancelRefresh,
    /** Call with the page on screen, so the feed stays ahead of the viewer. */
    reach(scope: TrailerScope, index: number) {
      const at = lane(scope);
      if (at.reached !== index) cancelRefresh(scope);
      at.reached = index;
      // The first trailer has its followers ready. More are only worth loading
      // for someone who swipes.
      if (index < 1) return;
      at.wanted = Math.max(at.wanted, index + 1 + LOOKAHEAD);
      void at.feed.ensure(at.wanted);
    },
    retry(scope: TrailerScope) {
      return this.open(scope);
    },
    remove(scope: TrailerScope, key: string) {
      cancelRefresh(scope);
      lanes.get(scope)?.feed.remove(key);
    },
    /** Watched on another device meanwhile: not shown here again before everything new. */
    hold(keys: ReadonlySet<string>) {
      keys.forEach((key) => seenLately.add(key));
      for (const { feed, reached } of lanes.values()) feed.hold(keys, reached);
    },
    /**
     * Takes in the library and likes as they are now. Something new is looked
     * into at once, and what is like it comes up within the next few swipes.
     */
    async learn(profile: TasteProfile) {
      const news = ranker?.learn(profile);
      if (!ranker || !news?.length) return;
      const told = await ranker.askNews(NEWS_AT_ONCE, news);
      await Promise.all(
        [...lanes.values()].map(async (at) => {
          const follows = await at.source.lift(told, at.feed.snapshot().items.slice(at.reached + 2));
          await at.feed.weave(follows, () => at.reached);
        })
      );
    },
    dispose() {
      for (const scope of pending.keys()) cancelRefresh(scope);
      for (const { feed } of lanes.values()) feed.dispose();
      lanes.clear();
    },
  };
}

export type TrailerFeeds = ReturnType<typeof createTrailerFeeds>;
