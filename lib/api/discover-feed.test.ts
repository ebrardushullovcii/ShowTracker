import test from "node:test";
import assert from "node:assert/strict";
import {
  appendUnique,
  CATEGORIES_GRACE_MS,
  MAX_SPARSE_TOPUPS_PER_CATEGORY,
  nextDiscoverPinnedPrefixOnMerge,
  PRESERVED_DISCOVER_PREFIX,
  selectDiscover,
  selectDiscoverAll,
  sparseDiscoverCategories,
  type DiscoverCategoryLists,
} from "./discover-feed";
import type { NormalizedShow } from "./types";
import { collectAnswers } from "../search/collect";

const makeMovie = (id: number): NormalizedShow => ({ id: `m${id}`, title: `Film ${id}`, mediaType: "movie", tmdbId: id });
const makeTv = (id: number): NormalizedShow => ({ id: `t${id}`, title: `Series ${id}`, mediaType: "tv", tmdbId: id });
const makeAnime = (id: number): NormalizedShow => ({ id: `a${id}`, title: `Anime ${id}`, mediaType: "anime", anilistId: id });

const movie = makeMovie(1);
const tv = makeTv(1);
const anime = makeAnime(1);

test("provider results wait for the library and skip tracked arrivals", () => {
  assert.deepEqual(selectDiscover([movie], [movie], undefined), { items: [], hero: undefined });
  const tracked = new Map([["movie:1", true]]);
  assert.equal(selectDiscover([], [movie], tracked).hero, undefined);
  assert.equal(selectDiscover([], [movie, tv], tracked).hero, tv);
  assert.deepEqual(selectDiscover([movie, tv], [movie], tracked, movie), { items: [tv], hero: tv });
});

test("first eligible hero precedes grid grace and late category keeps top 3 pinned while interleaving right after", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tracked = new Map();
  const arrivals: NormalizedShow[] = [];
  let committed: DiscoverCategoryLists = { tv: [], anime: [], movie: [] };
  const source = async (ms: number, ...items: NormalizedShow[]) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    arrivals.push(...items);
    return items;
  };
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const tv2 = makeTv(2);
  const tv3 = makeTv(3);
  const movie2 = makeMovie(2);
  const anime2 = makeAnime(2);

  collectAnswers(
    [source(50, tv, tv2, tv3), source(1200, anime, anime2), source(10, movie, movie2)],
    {
      graceMs: CATEGORIES_GRACE_MS,
      signal: new AbortController().signal,
      onAnswers: (batch) => {
        committed = {
          tv: appendUnique(committed.tv, batch[0] ?? []),
          anime: appendUnique(committed.anime, batch[1] ?? []),
          movie: appendUnique(committed.movie, batch[2] ?? []),
        };
      },
    },
  );
  await tick(10);
  const first = selectDiscoverAll(committed, arrivals, tracked);
  assert.equal(first.hero, movie);
  assert.deepEqual(first.items, []);

  // After graceMs, TV and Movie commit and top 3 are pinned.
  await tick(CATEGORIES_GRACE_MS + 10);
  const beforeAnime = selectDiscoverAll(committed, arrivals, tracked, first.hero);
  const pinned = beforeAnime.items.slice(0, PRESERVED_DISCOVER_PREFIX);
  assert.deepEqual(pinned, [tv, movie, tv2]);

  // When late Anime arrives, top 3 stay pinned and deficit balancing brings
  // TV, Anime, and Movie to an exact 2/2/2 tie by slot 6.
  await tick(700);
  const afterAnime = selectDiscoverAll(committed, arrivals, tracked, first.hero, pinned);
  assert.deepEqual(afterAnime.items.slice(0, 3), [tv, movie, tv2]);
  assert.equal(afterAnime.items[3], anime);
  assert.equal(afterAnime.items[4], anime2);
  assert.equal(afterAnime.items[5], movie2);
  assert.equal(afterAnime.items[6], tv3);
  assert.equal(afterAnime.hero, movie);
});

test("selectDiscoverAll compensates for late Movies arrival to hit an exact 6/6/6 split in top 18", () => {
  const initialCommitted: DiscoverCategoryLists = {
    tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 1)),
    anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 1)),
    movie: [],
  };
  const tracked = new Map<string, boolean>();
  const beforeMovies = selectDiscoverAll(initialCommitted, [], tracked);
  const pinned = beforeMovies.items.slice(0, PRESERVED_DISCOVER_PREFIX);
  // Before movies arrive: [TV1, Anime1, TV2] -> 2 TV, 1 Anime, 0 Movies.
  assert.deepEqual(pinned.map((x) => x.mediaType), ["tv", "anime", "tv"]);

  const afterMoviesCommitted: DiscoverCategoryLists = {
    ...initialCommitted,
    movie: Array.from({ length: 20 }, (_, i) => makeMovie(i + 1)),
  };
  const afterMovies = selectDiscoverAll(afterMoviesCommitted, [], tracked, undefined, pinned);
  assert.deepEqual(afterMovies.items.slice(0, 3), pinned);
  const top18 = afterMovies.items.slice(0, 18);
  assert.equal(top18.filter((x) => x.mediaType === "tv").length, 6);
  assert.equal(top18.filter((x) => x.mediaType === "anime").length, 6);
  assert.equal(top18.filter((x) => x.mediaType === "movie").length, 6);
});

test("selectDiscoverAll keeps already visible cards pinned in place when load-more appends page 2", () => {
  const page1: DiscoverCategoryLists = {
    tv: Array.from({ length: 12 }, (_, i) => makeTv(i + 1)),
    anime: Array.from({ length: 12 }, (_, i) => makeAnime(i + 1)),
    movie: Array.from({ length: 12 }, (_, i) => makeMovie(i + 1)),
  };
  // Tracked movies leave page 1 uneven (only 6 untracked movies vs 12 TV/Anime).
  const tracked = new Map([1, 2, 3, 4, 5, 6].map((id) => [`movie:${id}`, true]));
  const beforeLoadMore = selectDiscoverAll(page1, [], tracked);

  const page2: DiscoverCategoryLists = {
    tv: [...page1.tv, ...Array.from({ length: 12 }, (_, i) => makeTv(i + 13))],
    anime: [...page1.anime, ...Array.from({ length: 12 }, (_, i) => makeAnime(i + 13))],
    movie: [...page1.movie, ...Array.from({ length: 12 }, (_, i) => makeMovie(i + 13))],
  };
  const afterLoadMore = selectDiscoverAll(page2, [], tracked, undefined, beforeLoadMore.items);
  // Zero existing cards shift position when page 2 arrives.
  assert.deepEqual(
    afterLoadMore.items.slice(0, beforeLoadMore.items.length).map((x) => x.id),
    beforeLoadMore.items.map((x) => x.id),
  );
  // Page 2 mixes in strict 1/3 round-robin starting with Movie, never clumping
  // consecutive movies to repay the historical page-1 deficit.
  const appended = afterLoadMore.items.slice(beforeLoadMore.items.length);
  assert.deepEqual(
    appended.slice(0, 9).map((x) => x.mediaType),
    ["movie", "tv", "anime", "movie", "tv", "anime", "movie", "tv", "anime"],
  );
  assert.equal(appended.slice(0, 18).filter((x) => x.mediaType === "movie").length, 6);
  assert.equal(appended.slice(0, 18).filter((x) => x.mediaType === "tv").length, 6);
  assert.equal(appended.slice(0, 18).filter((x) => x.mediaType === "anime").length, 6);
});

test("selectDiscoverAll keeps page-2+ balanced when 6 of 20 initial movies are tracked", () => {
  const page1: DiscoverCategoryLists = {
    tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 1)),
    anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 1)),
    movie: Array.from({ length: 20 }, (_, i) => makeMovie(i + 1)),
  };
  const tracked = new Map([1, 2, 3, 4, 5, 6].map((id) => [`movie:${id}`, true]));
  // Sparse top-up also flags movies when 6 of 20 (30%) are already tracked.
  assert.deepEqual(
    sparseDiscoverCategories(page1, tracked, { tv: 2, anime: 2, movie: 2 }, { tv: 0, anime: 0, movie: 0 }),
    ["movie"],
  );
  // Even without sparse top-up, paginating to balanced page 2 never produces
  // runs of 6 consecutive movies or 12 consecutive non-movies.
  const firstPage = selectDiscoverAll(page1, [], tracked);
  const page2: DiscoverCategoryLists = {
    tv: [...page1.tv, ...Array.from({ length: 20 }, (_, i) => makeTv(i + 21))],
    anime: [...page1.anime, ...Array.from({ length: 20 }, (_, i) => makeAnime(i + 21))],
    movie: [...page1.movie, ...Array.from({ length: 20 }, (_, i) => makeMovie(i + 21))],
  };
  const secondPage = selectDiscoverAll(page2, [], tracked, undefined, firstPage.items);
  const appended = secondPage.items.slice(firstPage.items.length);
  assert.equal(appended.length, 60);
  // Every consecutive 3-card window on page 2 has 1 movie, 1 tv, 1 anime.
  for (let i = 0; i < appended.length; i += 3) {
    const slice = appended.slice(i, i + 3).map((x) => x.mediaType).sort();
    assert.deepEqual(slice, ["anime", "movie", "tv"]);
  }
});

test("selectDiscoverAll holds surplus topped-up movies behind the balanced frontier so load-more never pins a movie clump", () => {
  // Page 1 had 6 tracked movies (20 TV, 20 Anime, 14 Movies); automatic sparse
  // top-up delivered Movies page 2 before TV/Anime page 2 arrived (34 untracked movies).
  const afterTopUp: DiscoverCategoryLists = {
    tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 1)),
    anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 1)),
    movie: Array.from({ length: 40 }, (_, i) => makeMovie(i + 1)),
  };
  const tracked = new Map([1, 2, 3, 4, 5, 6].map((id) => [`movie:${id}`, true]));
  const frontier = { tv: true, anime: true, movie: true };

  // Surplus 14 movies stay buffered instead of dangling as 14 consecutive movies.
  const visiblePage1 = selectDiscoverAll(afterTopUp, [], tracked, undefined, [], frontier);
  assert.equal(visiblePage1.items.length, 60);
  assert.equal(visiblePage1.items.filter((x) => x.mediaType === "tv").length, 20);
  assert.equal(visiblePage1.items.filter((x) => x.mediaType === "anime").length, 20);
  assert.equal(visiblePage1.items.filter((x) => x.mediaType === "movie").length, 20);

  // User triggers load-more and TV page 2 arrives while Anime page 2 is still delayed:
  // pinned prefix holds only the 60 balanced items and appends 0 unbalanced movies until Anime arrives.
  const pinnedOnLoadMore = nextDiscoverPinnedPrefixOnMerge(
    afterTopUp,
    [],
    visiblePage1.items,
    { tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 21)) },
    tracked,
    { hasPendingCategory: false, freezeVisible: true },
  );
  assert.equal(pinnedOnLoadMore.length, 60);

  const withTvOnly: DiscoverCategoryLists = {
    ...afterTopUp,
    tv: [...afterTopUp.tv, ...Array.from({ length: 20 }, (_, i) => makeTv(i + 21))],
  };
  const waitingForAnime = selectDiscoverAll(withTvOnly, [], tracked, undefined, pinnedOnLoadMore, frontier);
  assert.equal(waitingForAnime.items.length, 60);

  // Once Anime page 2 arrives, the buffered 14 movies mix cleanly with TV/Anime page 2.
  const withAnimePage2: DiscoverCategoryLists = {
    ...withTvOnly,
    anime: [...withTvOnly.anime, ...Array.from({ length: 20 }, (_, i) => makeAnime(i + 21))],
  };
  const page2Result = selectDiscoverAll(withAnimePage2, [], tracked, undefined, pinnedOnLoadMore, frontier);
  assert.equal(page2Result.items.length, 102); // 60 + 14 balanced triples (42)
  assert.deepEqual(
    page2Result.items.slice(0, 60).map((x) => x.id),
    visiblePage1.items.map((x) => x.id),
  );
  const appended = page2Result.items.slice(60);
  for (let i = 0; i < appended.length; i += 3) {
    const slice = appended.slice(i, i + 3).map((x) => x.mediaType).sort();
    assert.deepEqual(slice, ["anime", "movie", "tv"]);
  }
});

test("nextDiscoverPinnedPrefixOnMerge keeps only top 3 pinned when an empty or fully-tracked category recovers on load-more or replenishment", () => {
  // Case A: failed initial Movies request recovers during load-more OR a later automatic replenishment.
  const beforeRecovery: DiscoverCategoryLists = {
    tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 1)),
    anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 1)),
    movie: [],
  };
  const emptyTracked = new Map<string, boolean>();
  const visibleBefore = selectDiscoverAll(beforeRecovery, [], emptyTracked, undefined, [], { tv: true, anime: true, movie: false });
  assert.equal(visibleBefore.items.length, 40);

  const recoveredMovies = Array.from({ length: 20 }, (_, i) => makeMovie(i + 1));
  const pinnedAfterLoadMoreRecovery = nextDiscoverPinnedPrefixOnMerge(
    beforeRecovery,
    [],
    visibleBefore.items,
    {
      tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 21)),
      anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 21)),
      movie: recoveredMovies,
    },
    emptyTracked,
    { hasPendingCategory: false, freezeVisible: true },
  );
  assert.equal(pinnedAfterLoadMoreRecovery.length, PRESERVED_DISCOVER_PREFIX);

  // Even if load-more ran first (pinning 40 TV+Anime cards) and automatic replenishment
  // recovered Movies one retry later, replenishment trims the pin back to top 3.
  const pinnedAfterTopUpRecovery = nextDiscoverPinnedPrefixOnMerge(
    beforeRecovery,
    visibleBefore.items,
    visibleBefore.items,
    { movie: recoveredMovies },
    emptyTracked,
    { hasPendingCategory: false, freezeVisible: false },
  );
  assert.equal(pinnedAfterTopUpRecovery.length, PRESERVED_DISCOVER_PREFIX);

  const afterRecovery: DiscoverCategoryLists = {
    tv: [...beforeRecovery.tv, ...Array.from({ length: 20 }, (_, i) => makeTv(i + 21))],
    anime: [...beforeRecovery.anime, ...Array.from({ length: 20 }, (_, i) => makeAnime(i + 21))],
    movie: recoveredMovies,
  };
  const merged = selectDiscoverAll(afterRecovery, [], emptyTracked, undefined, pinnedAfterTopUpRecovery, { tv: true, anime: true, movie: true });
  const top18 = merged.items.slice(0, 18);
  assert.equal(top18.filter((x) => x.mediaType === "tv").length, 6);
  assert.equal(top18.filter((x) => x.mediaType === "anime").length, 6);
  assert.equal(top18.filter((x) => x.mediaType === "movie").length, 6);

  // Case B: all 20 initial Movies are already tracked (0 eligible) and load-more fetches page 2.
  const allInitialMoviesTracked: DiscoverCategoryLists = {
    tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 1)),
    anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 1)),
    movie: Array.from({ length: 20 }, (_, i) => makeMovie(i + 1)),
  };
  const tracked20 = new Map(Array.from({ length: 20 }, (_, i) => [`movie:${i + 1}`, true]));
  const visibleWith0Movies = selectDiscoverAll(allInitialMoviesTracked, [], tracked20, undefined, [], { tv: true, anime: true, movie: true });
  assert.equal(visibleWith0Movies.items.length, 40);

  const page2Movies = Array.from({ length: 20 }, (_, i) => makeMovie(i + 21));
  const pinnedAfterTrackedPage2 = nextDiscoverPinnedPrefixOnMerge(
    allInitialMoviesTracked,
    [],
    visibleWith0Movies.items,
    {
      tv: Array.from({ length: 20 }, (_, i) => makeTv(i + 21)),
      anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 21)),
      movie: page2Movies,
    },
    tracked20,
    { hasPendingCategory: false, freezeVisible: true },
  );
  assert.equal(pinnedAfterTrackedPage2.length, PRESERVED_DISCOVER_PREFIX);

  const mergedTracked = selectDiscoverAll(
    {
      tv: [...allInitialMoviesTracked.tv, ...Array.from({ length: 20 }, (_, i) => makeTv(i + 21))],
      anime: [...allInitialMoviesTracked.anime, ...Array.from({ length: 20 }, (_, i) => makeAnime(i + 21))],
      movie: [...allInitialMoviesTracked.movie, ...page2Movies],
    },
    [],
    tracked20,
    undefined,
    pinnedAfterTrackedPage2,
    { tv: true, anime: true, movie: true },
  );
  assert.equal(mergedTracked.items[3].mediaType, "movie");
  const trackedTop18 = mergedTracked.items.slice(0, 18);
  assert.equal(trackedTop18.filter((x) => x.mediaType === "tv").length, 6);
  assert.equal(trackedTop18.filter((x) => x.mediaType === "anime").length, 6);
  assert.equal(trackedTop18.filter((x) => x.mediaType === "movie").length, 6);
});

test("selectDiscoverAll filters tracked titles per category before interleaving for an exact 1/3 split", () => {
  const committed: DiscoverCategoryLists = {
    tv: [1, 2, 3, 4, 5, 6].map(makeTv),
    anime: [1, 2, 3, 4, 5, 6].map(makeAnime),
    // Viewer already tracked the top 6 trending movies; untracked movies start at #7.
    movie: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(makeMovie),
  };
  const tracked = new Map([1, 2, 3, 4, 5, 6].map((id) => [`movie:${id}`, true]));
  const { items } = selectDiscoverAll(committed, [], tracked);
  const top18 = items.slice(0, 18);
  assert.equal(top18.length, 18);
  assert.equal(top18.filter((x) => x.mediaType === "tv").length, 6);
  assert.equal(top18.filter((x) => x.mediaType === "anime").length, 6);
  assert.equal(top18.filter((x) => x.mediaType === "movie").length, 6);
  assert.deepEqual(
    top18.slice(0, 6).map((x) => `${x.mediaType}:${x.tmdbId ?? x.anilistId}`),
    ["tv:1", "anime:1", "movie:7", "tv:2", "anime:2", "movie:8"],
  );
});

test("sparseDiscoverCategories flags only underrepresented categories with remaining pages and respects cap", () => {
  const committed: DiscoverCategoryLists = {
    tv: Array.from({ length: 16 }, (_, i) => makeTv(i + 1)),
    anime: Array.from({ length: 20 }, (_, i) => makeAnime(i + 1)),
    movie: Array.from({ length: 20 }, (_, i) => makeMovie(i + 1)),
  };
  // 10 of 20 movies already tracked -> 10 left vs 16 TV and 20 Anime.
  const tracked = new Map(Array.from({ length: 10 }, (_, i) => [`movie:${i + 1}`, true]));
  assert.deepEqual(
    sparseDiscoverCategories(committed, tracked, { tv: 2, anime: 2, movie: 2 }, { tv: 0, anime: 0, movie: 0 }),
    ["movie"],
  );
  // Respects top-up cap and exhausted next page.
  assert.deepEqual(
    sparseDiscoverCategories(
      committed,
      tracked,
      { tv: 2, anime: 2, movie: 2 },
      { tv: 0, anime: 0, movie: MAX_SPARSE_TOPUPS_PER_CATEGORY },
    ),
    [],
  );
  assert.deepEqual(
    sparseDiscoverCategories(committed, tracked, { tv: 2, anime: 2, movie: null }, { tv: 0, anime: 0, movie: 0 }),
    [],
  );
});
