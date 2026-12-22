import type { TasteProfile } from "../recommendations/taste-profile";
import type { TrackedTitleState } from "./candidates";
import { TrailerFeed, type TrailerFeedSnapshot, type TrailerResolver } from "./feed";
import { createPersonalTrailerSource, type FreshTitles, type PersonalTrailerSource, type TasteRanker } from "./personal";
import type { ReturningShows } from "./returning";
import type { TrailerScope } from "./types";

/** Trailers resolved before the first page is shown. */
const FIRST_BATCH = 6;
/** Trailers kept ready beyond the one on screen, from the first swipe on. */
const LOOKAHEAD = 6;
/** Likes and saves looked into at a time. More than one means they are being quick. */
const NEWS_AT_ONCE = 3;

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
  fresh: (scope: TrailerScope, page: number) => ReturnType<FreshTitles>;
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
  onChange?: (scope: TrailerScope, snapshot: TrailerFeedSnapshot) => void;
}) {
  const { ranker, fresh, resolve, tracked, returning, exclude, recentlySeen, weakFits, onWeakFits, onChange } = options;
  const lanes = new Map<TrailerScope, Lane>();
  const seenLately = new Set(recentlySeen);

  const lane = (scope: TrailerScope): Lane => {
    const existing = lanes.get(scope);
    if (existing) return existing;
    const source = createPersonalTrailerSource({
      scope,
      fresh: (page) => fresh(scope, page),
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

  return {
    /** Starts this feed if it was not started yet. */
    open(scope: TrailerScope) {
      const { feed, wanted } = lane(scope);
      return feed.ensure(wanted);
    },
    /** Call with the page on screen, so the feed stays ahead of the viewer. */
    reach(scope: TrailerScope, index: number) {
      const at = lane(scope);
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
      for (const { feed } of lanes.values()) feed.dispose();
      lanes.clear();
    },
  };
}

export type TrailerFeeds = ReturnType<typeof createTrailerFeeds>;
