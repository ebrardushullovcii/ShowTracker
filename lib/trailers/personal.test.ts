import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedShow } from "@/lib/api/types";
import type { Bucket, ForYouItem, SourceCandidate, Told } from "@/lib/recommendations/session";
import type { TasteProfile } from "@/lib/recommendations/taste-profile";
import { pickTrailerArt } from "@/lib/trailers/art";
import type { TrackedTitleState } from "@/lib/trailers/candidates";
import { decodeTypes, detailsBucket, encodeTypes, normalizeTypes, showBucket, toggleType, trailerBucket } from "@/lib/trailers/filter";
import { pace } from "@/lib/trailers/pace";
import { createTrailerFeeds, type LearningRanker } from "@/lib/trailers/feeds";
import { createPersonalTrailerSource, type FreshTitles, type TasteRanker } from "@/lib/trailers/personal";
import { dayNumber } from "@/lib/trailers/seen";
import { trailerScope, type TrailerFeedItem } from "@/lib/trailers/types";
import { WEAK_FIT_DAYS, decodeWeakFits, encodeWeakFits } from "@/lib/trailers/weak-fits";

/** Without a date a title is still to come. */
function fresh(id: number, mediaType: "movie" | "tv" = "movie", genres: string[] = [], firstAired?: string): SourceCandidate {
  const show: NormalizedShow = { id: `tmdb:${id}`, mediaType, tmdbId: id, title: `${mediaType} ${id}`, posterUrl: "p", firstAired };
  return { show, signals: { genres, voteAverage: 0, voteCount: 0, japaneseAnimation: false } };
}

const out = (id: number) => fresh(id, "movie", [], "2019-05-01");

function scored(candidate: SourceCandidate, score: number, bucket: Bucket = candidate.show.mediaType === "tv" ? "tv" : "movie"): ForYouItem {
  return {
    key: `tmdb:${candidate.show.mediaType}:${candidate.show.tmdbId}`,
    show: candidate.show,
    bucket,
    score,
    sources: 1,
    reason: { kind: "seed", title: "Iron Man", relation: "watched" },
    genres: candidate.signals.genres,
  };
}

function rankerOf(scores: Record<number, number>, picks: ForYouItem[][] = [[]], asked: number[] = []): TasteRanker {
  let round = 0;
  return {
    async scoreTitles(candidates) {
      asked.push(candidates.length);
      return {
        items: candidates.map((entry) => scored(entry, scores[entry.show.tmdbId!] ?? 0)).sort((a, b) => b.score - a.score),
        failed: [],
      };
    },
    async nextRound() {
      const items = picks[round] ?? [];
      round += 1;
      return { items, failedSources: 0, animeRateLimited: false, done: round >= picks.length };
    },
    askNews: async () => [],
    take: () => [],
    rescore: () => new Map(),
  };
}

const onePage = (...lists: SourceCandidate[][]): FreshTitles => async () => ({ lists, hasMore: false });
const none = new Map<string, TrackedTitleState>();

async function drain(source: ReturnType<typeof createPersonalTrailerSource>, limit = 20) {
  const batches: number[][] = [];
  for (let page = 1; page <= limit; page += 1) {
    const { items, hasMore } = await source.loadPage(page);
    batches.push(items.map((item) => item.show.tmdbId!));
    if (!hasMore) return batches;
  }
  throw new Error("The source never finished.");
}

test("fresh titles come in the order they fit, whatever order the lists had", async () => {
  const source = createPersonalTrailerSource({
    scope: "upcoming",
    fresh: onePage([fresh(1), fresh(2), fresh(3)]),
    ranker: rankerOf({ 1: 0.2, 2: 0.9, 3: 0.5 }),
    tracked: none,
  });
  const { items } = await source.loadPage(1);
  assert.deepEqual(items.map((item) => item.show.tmdbId), [2, 3, 1]);
  assert.deepEqual(items[0].reason, { title: "Iron Man", relation: "watched" });
});

test("no page waits for the engine's picks; once they are there they lead what is out", async () => {
  const titles = Array.from({ length: 24 }, (_, index) => out(index + 1));
  const scores = Object.fromEntries(titles.map((entry, index) => [entry.show.tmdbId!, 0.9 - index * 0.01]));
  const picks = [100, 101, 102, 103, 104].map((id, index) => ({ ...scored(out(id), 1 - index / 100), reason: null }));
  const ranker = rankerOf(scores, [picks]);
  const round = ranker.nextRound;
  let release = () => {};
  ranker.nextRound = () => new Promise((resolve) => (release = () => resolve(round())));

  const source = createPersonalTrailerSource({ scope: "out", fresh: onePage(titles), ranker, tracked: none });
  const ids = async (page: number) => (await source.loadPage(page)).items.map((item) => item.show.tmdbId);
  assert.deepEqual(await ids(1), [1, 2, 3]);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([...(await ids(2)), ...(await ids(3)), ...(await ids(4))], [100, 101, 4, 102, 103, 5, 104, 6, 7]);
});

test("titles that can wait cost nothing on arrival, and still come once everything else has been offered", async () => {
  const titles = Array.from({ length: 60 }, (_, index) => fresh(index + 1));
  const waitingIds = Array.from({ length: 20 }, (_, index) => index + 1);
  const rankedIds: number[] = [];
  const weak: string[] = [];
  const ranker = rankerOf(Object.fromEntries(titles.map((entry, index) => [entry.show.tmdbId!, index % 3 ? 0.5 : 0.01])));
  const score = ranker.scoreTitles;
  ranker.scoreTitles = (candidates) => {
    rankedIds.push(...candidates.map((entry) => entry.show.tmdbId!));
    return score(candidates);
  };
  const source = createPersonalTrailerSource({
    scope: "upcoming",
    fresh: onePage(titles),
    ranker,
    tracked: none,
    canWait: new Set(waitingIds.map((id) => `movie:${id}`)),
    onWeakFits: (keys) => weak.push(...keys),
  });
  await source.loadPage(1);
  assert.equal(rankedIds.length, 36);
  assert.equal(rankedIds.some((id) => waitingIds.includes(id)), false);
  assert.deepEqual(weak, rankedIds.filter((id) => (id - 1) % 3 === 0).map((id) => `movie:${id}`));

  for (let page = 2, more = true; more; page += 1) {
    assert.ok(page < 60, "The source never finished.");
    more = (await source.loadPage(page)).hasMore;
  }
  assert.deepEqual([...rankedIds].sort((a, b) => a - b), titles.map((entry) => entry.show.tmdbId!));
  assert.equal(rankedIds.findIndex((id) => waitingIds.includes(id)), 40);
});

test("poor matches are remembered for a week, in a text a keychain item can hold", () => {
  const now = Date.UTC(2026, 11, 22);
  const today = dayNumber(now);
  const weak = new Map([["movie:1", today], ["tv:95479", today], ["movie:1290821", today - 3], ["tv:7", today - WEAK_FIT_DAYS]]);
  assert.deepEqual(decodeWeakFits(encodeWeakFits(weak), now), new Map([["movie:1", today], ["tv:95479", today], ["movie:1290821", today - 3]]));
  for (const text of [null, "", "nonsense", "mzz:,,", "x1:2;m:3", "t1:-5"]) assert.equal(decodeWeakFits(text, now).size, 0);
  const many = new Map(Array.from({ length: 900 }, (_, index) => [`movie:${1_200_000 + index}`, today - (index % 5)] as const));
  const text = encodeWeakFits(many);
  assert.ok(text.length <= 2000);
  const kept = decodeWeakFits(text, now);
  assert.ok(kept.size > 280);
  // When it is full the newest findings are the ones that stay.
  assert.equal([...kept.values()].filter((day) => day === today).length, 180);
});

test("arriving at what is to come ranks one set and nothing else; more follows the viewer", async () => {
  const asked: number[] = [];
  let rounds = 0;
  let swipes = 0;
  const many = Array.from({ length: 100 }, (_, index) => fresh(index + 1));
  const ranker = rankerOf(Object.fromEntries(many.map((entry, index) => [entry.show.tmdbId!, index % 4 ? 0 : 0.5])), [[], []], asked);
  const round = ranker.nextRound;
  ranker.nextRound = () => {
    rounds += 1;
    return round();
  };
  const source = createPersonalTrailerSource({ scope: "upcoming", fresh: onePage(many), ranker, tracked: none, swipes: () => swipes });
  await source.loadPage(1);
  assert.deepEqual([asked, rounds], [[36], 0]);

  // A first swipe ranks the next, smaller set before the good ones run out.
  swipes = 1;
  assert.equal((await source.loadPage(2)).items.length, 3);
  assert.deepEqual([asked, rounds], [[36, 18], 0]);

  // The engine finds what people have watched. That is no help with what nobody has seen yet.
  swipes = 3;
  await source.loadPage(3);
  assert.equal(rounds, 0);
  await createPersonalTrailerSource({ scope: "out", fresh: onePage(many), ranker, tracked: none }).loadPage(1);
  assert.equal(rounds, 1);
});

test("titles with no tie to the library only come once everything better is used up", async () => {
  const source = createPersonalTrailerSource({
    scope: "out",
    fresh: onePage([out(1), out(2), out(3)]),
    ranker: rankerOf({ 2: 0.6, 3: 0.02 }, [[scored(out(100), 1)]]),
    tracked: none,
  });
  const order = (await drain(source)).flat();
  assert.ok(order.indexOf(2) < order.indexOf(3));
  assert.ok(order.indexOf(3) < order.indexOf(1));
  assert.deepEqual([...order].sort((a, b) => a - b), [1, 2, 3, 100]);
});

test("nothing already started or dropped is asked about; the watchlist stays and needs no reason", async () => {
  const asked: number[] = [];
  const source = createPersonalTrailerSource({
    scope: "upcoming",
    fresh: onePage([fresh(1), fresh(2), fresh(3), fresh(4), fresh(5)]),
    ranker: rankerOf({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 }, [[]], asked),
    tracked: new Map([["movie:1", "watched"], ["movie:2", "watching"], ["movie:3", "dropped"], ["movie:4", "watchlist"]]),
  });
  const { items } = await source.loadPage(1);
  assert.deepEqual(items.map((item) => item.show.tmdbId), [4, 5]);
  assert.equal(items[0].reason, undefined);
  assert.deepEqual(asked, [2]);
});

test("one kind of title does not fill the page when others fit nearly as well", async () => {
  const source = createPersonalTrailerSource({
    scope: "upcoming",
    fresh: onePage([fresh(1), fresh(2), fresh(3), fresh(4)], [fresh(11, "tv"), fresh(12, "tv")]),
    ranker: rankerOf({ 1: 0.9, 2: 0.88, 3: 0.87, 4: 0.86, 11: 0.75, 12: 0.7 }),
    tracked: none,
  });
  const { items } = await source.loadPage(1);
  const kinds = items.map((item) => item.show.mediaType);
  assert.equal(kinds[1], "tv");
  assert.ok(kinds.slice(0, 4).filter((kind) => kind === "tv").length === 2);
});

test("a page asks about a bounded number of titles", async () => {
  const asked: number[] = [];
  const many = Array.from({ length: 100 }, (_, index) => fresh(index + 1));
  const source = createPersonalTrailerSource({ scope: "upcoming", fresh: onePage(many), ranker: rankerOf({}, [[]], asked), tracked: none });
  await source.loadPage(1);
  assert.deepEqual(asked, [36]);
});

test("without a library the fresh titles come as listed, one from each list in turn", async () => {
  const source = createPersonalTrailerSource({
    scope: "upcoming",
    fresh: onePage([fresh(1), fresh(2)], [fresh(11, "tv"), fresh(1)]),
    tracked: none,
  });
  assert.deepEqual(await drain(source), [[1, 11, 2]]);
});

test("when no title could be asked about, the feed falls back to the lists' order", async () => {
  const ranker = rankerOf({});
  ranker.scoreTitles = async (candidates) => ({ items: [], failed: candidates.map((entry) => entry.show.id) });
  const source = createPersonalTrailerSource({ scope: "upcoming", fresh: onePage([fresh(1), fresh(2)]), ranker, tracked: none });
  assert.deepEqual((await source.loadPage(1)).items.map((item) => item.show.tmdbId), [1, 2]);
});

test("a failed list load is reported and the same page can be asked for again", async () => {
  let fail = true;
  const source = createPersonalTrailerSource({
    scope: "upcoming",
    fresh: async () => {
      if (fail) throw new Error("offline");
      return { lists: [[fresh(1)]], hasMore: false };
    },
    ranker: rankerOf({ 1: 1 }),
    tracked: none,
  });
  await assert.rejects(source.loadPage(1));
  fail = false;
  assert.deepEqual((await source.loadPage(1)).items.map((item) => item.show.tmdbId), [1]);
});

test("key art without lettering is preferred, and only a logo the app can draw is used", () => {
  const art = pickTrailerArt(
    {
      posters: [
        { file_path: "/titled.jpg", iso_639_1: "en", vote_average: 9 },
        { file_path: "/plain.jpg", iso_639_1: null, vote_average: 5 },
        { file_path: "/better.jpg", iso_639_1: null, vote_average: 6 },
      ],
      logos: [
        { file_path: "/logo.svg", iso_639_1: "en", aspect_ratio: 3, vote_average: 9 },
        { file_path: "/strip.png", iso_639_1: "en", aspect_ratio: 13, vote_average: 8 },
        { file_path: "/logo.png", iso_639_1: "en", aspect_ratio: 3, vote_average: 4 },
      ],
    },
    "/fallback.jpg"
  );
  assert.match(art.poster!, /\/better\.jpg$/);
  assert.match(art.logo!.url, /\/logo\.png$/);
});

test("without textless key art a textless still stands in, and a lettered poster never gets the logo on top", () => {
  const logos = [{ file_path: "/logo.png", iso_639_1: "en", aspect_ratio: 3 }];
  const posters = [{ file_path: "/titled.jpg", iso_639_1: "en" }];
  const still = (width: number) => pickTrailerArt({ posters, logos, backdrops: [{ file_path: "/still.jpg", iso_639_1: null, width }] }, "/titled.jpg");
  assert.match(still(1920).poster!, /\/original\/still\.jpg$/);
  assert.match(still(3840).poster!, /\/w1280\/still\.jpg$/);
  assert.ok(still(1920).logo);

  const lettered = pickTrailerArt({ posters, logos, backdrops: [{ file_path: "/titled-still.jpg", iso_639_1: "en" }] }, "/titled.jpg");
  assert.match(lettered.poster!, /\/titled\.jpg$/);
  assert.equal(lettered.logo, undefined);
  assert.deepEqual(pickTrailerArt(null), { poster: undefined });
});

test("requests go out in one burst, then a few at a time, and a failure frees its lane", async () => {
  let running = 0;
  let peak = 0;
  const ask = pace(
    async (id: number) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      if (id % 3 === 0) throw new Error("refused");
      return id;
    },
    { burst: 3, lanes: 2 }
  );
  const settled = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => ask(index + 1)));
  assert.equal(settled.filter((result) => result.status === "fulfilled").length, 8);
  assert.equal(peak, 5);
});

test("new seasons of watched shows come as soon as they are found, with others between them", async () => {
  const titles = Array.from({ length: 30 }, (_, index) => fresh(index + 1));
  const season = (id: number) => ({
    key: `tv:${id}`,
    routeId: `tmdb:tv:${id}`,
    show: fresh(id, "tv").show,
    videos: [{ key: "aaaaaaaaaaa", name: "Season 2 Trailer", kind: "trailer" as const, official: true }],
    returning: { season: 2 },
  });
  let searches = 0;
  let recalls = 0;
  let swipes = 0;
  const returning = {
    ready: [season(900)],
    recall: async () => void (recalls += 1),
    search: async () => {
      searches += 1;
      if (searches === 1) returning.ready.push(season(901), season(900));
    },
  };
  const source = createPersonalTrailerSource({
    scope: "upcoming",
    fresh: onePage(titles),
    ranker: rankerOf(Object.fromEntries(titles.map((entry, index) => [entry.show.tmdbId!, 0.9 - index * 0.01]))),
    tracked: new Map([["tv:900", "watching"], ["tv:901", "watched"]]),
    returning,
    swipes: () => swipes,
  });
  const ids = async (page: number) => (await source.loadPage(page)).items.map((item) => item.show.tmdbId);
  assert.deepEqual(await ids(1), [1, 2, 900, 3, 4, 5]);
  assert.deepEqual([recalls, searches], [1, 0]);
  swipes = 2;
  assert.deepEqual([...(await ids(2)), ...(await ids(3)), ...(await ids(4))], [6, 901, 7, 8, 9, 10, 11, 12, 13]);
  assert.ok(searches > 0);
});

const LIKED: TasteProfile = { seeds: [], avoid: [], era: { tv: null, movie: null, anime: null } };
const CARTOON = ["animation", "comedy", "family"];

/** Two feeds over made-up titles. Each `learn` says the viewer has just liked the next of `likes`. */
function feedsOf(titles: SourceCandidate[], likes: Told[], scores: Record<number, number> = {}) {
  const ranker = rankerOf({ ...Object.fromEntries(titles.map((entry, index) => [entry.show.tmdbId!, 0.9 - index * 0.01])), ...scores }) as LearningRanker;
  let next = 0;
  ranker.learn = () => (likes[next] ? [likes[next++].key] : []);
  ranker.askNews = async (limit, only) => likes.filter((like) => only?.includes(like.key)).slice(0, limit);
  let shown: TrailerFeedItem[] = [];
  const feeds = createTrailerFeeds({
    ranker,
    fresh: async (scope) => ({ lists: [titles.filter((entry) => trailerScope(entry.show.firstAired, Date.now()) === scope)], hasMore: false }),
    resolve: async (show) => ({
      key: `${show.mediaType}:${show.tmdbId}`,
      routeId: `tmdb:${show.mediaType}:${show.tmdbId}`,
      show,
      videos: [{ key: "aaaaaaaaaaa", name: "Trailer", kind: "trailer", official: true }],
    }),
    tracked: none,
    onChange: (_, snapshot) => (shown = snapshot.items),
  });
  return { feeds, ids: () => shown.map((item) => item.show.tmdbId!), items: () => shown };
}

const told = (id: number, genres = CARTOON): Told => ({ key: `movie:${id}`, title: `Liked ${id}`, relation: "liked", mediaType: "movie", genres });

test("each feed holds only its own titles, and starts when it is wanted", async () => {
  assert.equal(trailerScope(new Date().toISOString().slice(0, 10), Date.now()), "out");
  assert.equal(trailerScope("2999-01-01", Date.now()), "upcoming");
  assert.equal(trailerScope(undefined, Date.now()), "upcoming");
  const { feeds, ids } = feedsOf([fresh(1), out(2), fresh(3), out(4)], []);
  await feeds.open("upcoming");
  assert.deepEqual(ids(), [1, 3]);
  await feeds.open("out");
  assert.deepEqual(ids(), [2, 4]);
});

function refreshFixture(source: Parameters<typeof createTrailerFeeds>[0]["fresh"]) {
  const lists = { upcoming: [] as number[], out: [] as number[] };
  const replaced: string[] = [];
  const feeds = createTrailerFeeds({
    tracked: none,
    fresh: source,
    resolve: async (show) => show.tmdbId === 99 ? null : {
      key: `movie:${show.tmdbId}`, routeId: `tmdb:movie:${show.tmdbId}`, show,
      videos: [{ key: "aaaaaaaaaaa", name: "Trailer", kind: "trailer", official: true }],
    },
    onChange: (scope, snapshot, reset) => {
      lists[scope] = snapshot.items.map((item) => item.show.tmdbId!);
      if (reset) replaced.push(scope);
    },
  });
  return { lists, feeds, replaced };
}

test("refresh starts the selected feed on a different playable trailer and leaves the other list intact", async () => {
  const calls: string[] = [];
  const { lists, feeds, replaced } = refreshFixture(async (scope, page, refresh) => {
    calls.push([scope, page, !!refresh].join("/"));
    return {
      lists: [scope === "out" ? [out(10), out(11)] : refresh
        ? [fresh(1), fresh(2), fresh(99), fresh(3), fresh(4)] : [fresh(1), fresh(2), fresh(3)]],
      hasMore: false,
    };
  });
  await feeds.open("out");
  feeds.reach("out", 1);
  await feeds.open("upcoming");
  feeds.reach("upcoming", 1);
  assert.equal(await feeds.refresh("upcoming", ["movie:3"]), "updated");
  await feeds.open("upcoming");
  assert.equal(lists.upcoming[0], 4);
  assert.deepEqual(lists.out, [10, 11]);
  assert.deepEqual(calls, ["out/1/false", "upcoming/1/false", "upcoming/1/true"]);
  assert.equal(await feeds.refresh("out"), "updated");
  assert.equal(lists.out[0], 10);
  assert.equal(lists.upcoming[0], 4);
  assert.deepEqual(replaced, ["upcoming", "out"]);
});

test("repeat presses do not duplicate requests or clear the playing trailer while loading", async () => {
  let calls = 0;
  let finish!: () => void;
  const ready = new Promise<void>(resolve => { finish = resolve; });
  const { feeds, lists, replaced } = refreshFixture(async (_scope, _, refresh) => {
    if (refresh) {
      calls++;
      await ready;
    }
    return { lists: [[fresh(1), fresh(2)]], hasMore: false };
  });
  await feeds.open("upcoming");
  const first = feeds.refresh("upcoming");
  assert.equal(await feeds.refresh("upcoming"), "ignored");
  assert.equal(calls, 1);
  assert.deepEqual(lists.upcoming, [1, 2]);
  finish();
  assert.equal(await first, "updated");
  assert.equal(lists.upcoming[0], 2);
  assert.deepEqual(replaced, ["upcoming"]);
});

test("empty, unchanged, failed and unplayable refreshes keep the old feed and allow retry", async () => {
  let attempt = 0;
  const { feeds, lists, replaced } = refreshFixture(async (_scope, _, refresh) => {
    if (!refresh) return { lists: [[fresh(1), fresh(2)]], hasMore: false };
    attempt++;
    if (attempt === 1) throw new Error("temporary failure");
    return { lists: [attempt === 2 ? [] : [fresh(attempt === 3 ? 1 : attempt === 4 ? 99 : 4)]], hasMore: false };
  });
  await feeds.open("upcoming");
  for (const result of ["failed", "unchanged", "unchanged", "unchanged"]) {
    assert.equal(await feeds.refresh("upcoming"), result);
    assert.deepEqual(lists.upcoming, [1, 2]);
    assert.deepEqual(replaced, []);
  }
  assert.equal(await feeds.refresh("upcoming"), "updated");
  assert.deepEqual(lists.upcoming, [4, 2], "the unseen second pick is retained");
});

test("All time refreshes never consume recommendation rounds, returning picks or ratings, even on cancellation", async t => {
  const candidates = Array.from({ length: 12 }, (_, i) => out(i + 1));
  const ranker = rankerOf(Object.fromEntries(candidates.map((_, i) => [i + 1, 1 - i / 100]))) as LearningRanker;
  ranker.learn = () => [];
  const rounds = t.mock.method(ranker, "nextRound");
  const news = t.mock.method(ranker, "askNews");
  const ratings = t.mock.method(ranker, "scoreTitles");
  const counts = () => [rounds, news, ratings].map(fn => fn.mock.callCount());
  const returning = { ready: [], recall: t.mock.fn(async () => {}), search: t.mock.fn(async () => {}) };
  let mode = "ok";
  let active: number[] = [];
  const feeds = createTrailerFeeds({
    ranker, returning, tracked: none,
    fresh: async () => {
      if (mode === "failed") throw new Error("provider offline");
      return { lists: [candidates], hasMore: false };
    },
    resolve: async show => ({
      key: `movie:${show.tmdbId}`, routeId: `tmdb:movie:${show.tmdbId}`, show,
      videos: [{ key: "aaaaaaaaaaa", name: "Trailer", kind: "trailer", official: true }],
    }),
    onChange: (_, state) => { active = state.items.map(item => item.show.tmdbId!); },
  });
  await feeds.open("out");
  const initial = counts();
  const first = active;
  assert.ok(initial[0] > 0 && first.length === 6);
  for (let i = 0; i < 10; i++) {
    const pending = feeds.refresh("out");
    feeds.cancelRefresh("out");
    assert.equal(await pending, "cancelled");
  }
  mode = "failed";
  assert.equal(await feeds.refresh("out"), "failed");
  assert.deepEqual(active, first);
  mode = "ok";
  assert.equal(await feeds.refresh("out"), "updated");
  assert.deepEqual(active, first.slice(1));
  assert.deepEqual(counts(), initial);
  assert.equal(returning.recall.mock.callCount(), 1);
  assert.equal(returning.search.mock.callCount(), 0);
  feeds.reach("out", 1);
  await feeds.open("out");
  assert.equal(new Set(active).size, active.length);
  assert.ok(active.length >= 8);
});

test("refresh skips watched and dropped shows, stops video lookups on a swipe and accepts a later retry", async () => {
  const attempts: number[] = [];
  let started!: () => void;
  const resolving = new Promise<void>(done => { started = done; });
  let last = 0;
  const feeds = createTrailerFeeds({
    tracked: none,
    fresh: async (_, page, signal) => {
      assert.equal(page, 1);
      return { lists: [signal ? [fresh(2), fresh(3), fresh(4), fresh(5)] : [fresh(1)]], hasMore: false };
    },
    resolve: async (show, signal) => {
      if (signal) {
        attempts.push(show.tmdbId!);
        if (attempts.length === 1) {
          started();
          await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
        }
      }
      return {
        key: `movie:${show.tmdbId}`, routeId: `tmdb:movie:${show.tmdbId}`, show,
        videos: [{ key: "aaaaaaaaaaa", name: "Trailer", kind: "trailer", official: true }],
      };
    },
    onChange: (_, state) => { last = state.items[0]?.show.tmdbId ?? 0; },
  });
  const tracked = new Map<string, TrackedTitleState>([["movie:2", "watched"], ["movie:3", "dropped"]]);
  await feeds.open("upcoming");
  const pending = feeds.refresh("upcoming", [], tracked);
  await resolving;
  feeds.cancelRefresh("upcoming");
  assert.equal(await pending, "cancelled");
  assert.deepEqual(attempts, [4]);
  assert.equal(last, 1);
  assert.equal(await feeds.refresh("upcoming", [], tracked), "updated");
  assert.equal(last, 4);
});

for (const reason of ["switch tabs", "swipe", "leave"] as const) {
  test("late refresh is ignored when viewers " + reason, async () => {
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    const ready = new Promise<void>(resolve => { finish = resolve; });
    const { feeds, lists, replaced } = refreshFixture(async (_scope, _, refresh) => {
      if (refresh) {
        signal = refresh;
        await ready;
      }
      return { lists: [refresh ? [fresh(3)] : [fresh(1), fresh(2)]], hasMore: false };
    });
    await feeds.open("upcoming");
    const work = feeds.refresh("upcoming");
    if (reason === "leave") feeds.dispose();
    else if (reason === "swipe") feeds.reach("upcoming", 1);
    else feeds.cancelRefresh("upcoming");
    assert.equal(signal?.aborted, true);
    finish();
    assert.equal(await work, "cancelled");
    assert.deepEqual(lists.upcoming, [1, 2]);
    assert.deepEqual(replaced, []);
  });
}

test("a like brings up titles of its sort within a few swipes, and says why", async () => {
  // Three cartoons near the end of a long list of dramas.
  const titles = [...Array.from({ length: 40 }, (_, index) => fresh(index + 1, "movie", ["drama"])), ...[91, 92, 93].map((id) => fresh(id, "movie", CARTOON))];
  const { feeds, ids, items } = feedsOf(titles, [told(500)]);
  await feeds.open("upcoming");
  feeds.reach("upcoming", 1);
  await feeds.open("upcoming");
  const before = ids();
  assert.equal(before.some((id) => id > 90), false);
  await feeds.learn(LIKED);
  const after = ids();
  // The trailer on screen and the next one stay put.
  assert.deepEqual(after.slice(0, 3), before.slice(0, 3));
  assert.ok(after[3] > 90);
  assert.deepEqual(items()[3].reason, { title: "Liked 500", relation: "liked" });
  assert.deepEqual(after.filter((id) => id <= 90), before.slice(0, after.filter((id) => id <= 90).length));
});

test("however many cartoons are liked, two of any three trailers are something else", async () => {
  const titles = [...Array.from({ length: 40 }, (_, index) => fresh(index + 1, "movie", ["drama"])), ...Array.from({ length: 20 }, (_, index) => fresh(index + 100, "movie", CARTOON))];
  const { feeds, ids } = feedsOf(titles, [told(500), told(501), told(502), told(503)]);
  await feeds.open("upcoming");
  for (let index = 1; index <= 4; index += 1) {
    feeds.reach("upcoming", index);
    await feeds.open("upcoming");
    await feeds.learn(LIKED);
  }
  feeds.reach("upcoming", 14);
  await feeds.open("upcoming");
  const shown = ids();
  assert.equal(new Set(shown).size, shown.length);
  const cartoons = shown.map((id) => id >= 100);
  assert.ok(cartoons.filter(Boolean).length >= 4);
  for (let at = 0; at + 3 <= cartoons.length; at += 1) assert.ok(cartoons.slice(at, at + 3).filter(Boolean).length <= 1, `at ${at}: ${shown}`);
});

test("a change that says nothing new leaves the feed alone", async () => {
  const { feeds, ids } = feedsOf(Array.from({ length: 20 }, (_, index) => fresh(index + 1, "movie", CARTOON)), []);
  await feeds.open("upcoming");
  const before = ids();
  await feeds.learn(LIKED);
  assert.deepEqual(ids(), before);
});

test("what was watched on another device meanwhile is skipped here, except what is already in view", async () => {
  const { feeds, ids } = feedsOf(Array.from({ length: 24 }, (_, index) => fresh(index + 1)), []);
  await feeds.open("upcoming");
  feeds.reach("upcoming", 1);
  await feeds.open("upcoming");
  const before = ids();
  // The one on screen, the next one, two further down, and one that has not come up yet.
  const watched = [before[1], before[2], before[4], before[5], 24];
  feeds.hold(new Set(watched.map((id) => `movie:${id}`)));
  await feeds.open("upcoming");
  const after = ids();
  assert.deepEqual(after.slice(0, 3), before.slice(0, 3));
  assert.equal(after.length, before.length);
  assert.equal(after.slice(3).some((id) => watched.includes(id)), false);
  // They are still there once everything new has been offered.
  feeds.reach("upcoming", 40);
  await feeds.open("upcoming");
  assert.deepEqual([...ids()].sort((a, b) => a - b), Array.from({ length: 24 }, (_, index) => index + 1));
  assert.deepEqual(new Set(ids().slice(-3)), new Set([before[4], before[5], 24]));
});

test("a feed that is opened later knows it too", async () => {
  const { feeds, ids } = feedsOf(Array.from({ length: 10 }, (_, index) => out(index + 1)), []);
  await feeds.open("upcoming");
  feeds.hold(new Set(["movie:1", "movie:2"]));
  await feeds.open("out");
  assert.equal(ids().slice(0, 6).some((id) => id <= 2), false);
});

test("type edits keep the third tick until close, and storage only keeps canonical selections", () => {
  const anime = toggleType([], "anime");
  const pair = toggleType(anime, "movie");
  const all = toggleType(pair, "tv");
  assert.deepEqual(anime, ["anime"]);
  assert.deepEqual(toggleType(anime, "anime"), []);
  assert.deepEqual(toggleType(pair, "all"), []);
  assert.deepEqual(toggleType(all, "anime"), ["movie", "tv"]);
  assert.deepEqual(normalizeTypes(all), []);
  assert.deepEqual(decodeTypes(encodeTypes(anime)), anime);
  assert.deepEqual(decodeTypes(encodeTypes(pair)), ["movie", "anime"]);
  assert.deepEqual(decodeTypes(encodeTypes(all)), []);
  assert.deepEqual(normalizeTypes(["tv", "tv"]), ["tv"]);
  for (const invalid of [null, undefined, "", "[]", "{}", "null", "tv", '["movie","unknown"]']) {
    assert.deepEqual(decodeTypes(invalid), []);
  }
});

test("Japanese animated series are anime, including when TMDB only has the genre name", () => {
  const details = { original_language: "ja", genres: [{ id: 16, name: "アニメーション" }] };
  assert.equal(detailsBucket({ mediaType: "movie" }, details), "movie");
  assert.equal(detailsBucket({ mediaType: "tv" }, details), "anime");
  assert.equal(detailsBucket({ mediaType: "tv" }, { ...details, genres: [{ id: 0, name: "Animation" }] }), "anime");
  assert.equal(detailsBucket({ mediaType: "tv" }, { ...details, original_language: "en" }), "tv");
  assert.equal(detailsBucket({ mediaType: "tv" }, { ...details, genres: [{ id: 18, name: "Drama" }] }), "tv");
  assert.equal(showBucket({ mediaType: "anime" }), "anime");
  assert.equal(trailerBucket({ show: fresh(1, "tv").show, mediaBucket: "anime" }), "anime");
});

function animeTitle(id: number) {
  const entry = fresh(id, "tv");
  entry.signals.japaneseAnimation = true;
  return entry;
}

function playable(show: NormalizedShow): TrailerFeedItem {
  return {
    key: `${show.mediaType}:${show.tmdbId}`, routeId: `tmdb:${show.mediaType}:${show.tmdbId}`, show,
    videos: [{ key: "aaaaaaaaaaa", name: "Trailer", kind: "trailer", official: true }],
  };
}

test("a replacement queue keeps the exact matching page, skips excluded lookups and filters refresh and both scopes", async () => {
  const active = { ...playable(animeTitle(1).show), mediaBucket: "anime" as const };
  const lookups: number[] = [];
  let items: TrailerFeedItem[] = [];
  const feeds = createTrailerFeeds({
    tracked: none, types: ["anime"],
    fresh: async (scope, _, signal, types) => {
      assert.deepEqual(types, ["anime"]);
      const candidates = [fresh(2), fresh(3, "tv"), animeTitle(1), animeTitle(signal ? 5 : scope === "out" ? 6 : 4)];
      if (scope === "out") for (const entry of candidates) entry.show.firstAired = "2020-01-01";
      return { lists: [candidates], hasMore: false };
    },
    resolve: async (show) => { lookups.push(show.tmdbId!); return playable(show); },
    onChange: (_, state) => { items = state.items; },
  });
  assert.equal(feeds.resume("upcoming", active).items[0], active);
  assert.deepEqual(feeds.resume("out", playable(out(7).show)).items, []);
  await feeds.open("upcoming");
  assert.equal(items[0], active);
  assert.deepEqual(lookups, [4]);
  assert.equal(trailerBucket(items[1]), "anime");
  assert.equal(await feeds.refresh("upcoming"), "updated");
  assert.equal(items[0].key, "tv:5");
  feeds.reach("out", 2);
  await feeds.open("out");
  assert.deepEqual(lookups, [4, 5, 1, 6]);
  assert.ok(items.every((item) => trailerBucket(item) === "anime"));
});

test("Movies + TV Shows excludes anime from fresh ranking, picks, follow-ups and returning seasons", async () => {
  const regular = fresh(2, "tv", [], "2019-05-01");
  const anime = animeTitle(3);
  anime.show.firstAired = regular.show.firstAired;
  const excluded = scored(animeTitle(4), 1, "anime");
  const asked: number[] = [];
  const ranker = rankerOf({ 1: 1, 2: 1 }, [[excluded, scored(out(5), 1)]], asked);
  ranker.take = () => [excluded];
  const season = (id: number, mediaBucket: Bucket) => ({
    ...playable(fresh(id, "tv").show), mediaBucket, returning: { airs: regular.show.firstAired },
  });
  const source = createPersonalTrailerSource({
    scope: "out", types: ["movie", "tv"], tracked: none, ranker,
    fresh: onePage([out(1), regular, anime]),
    returning: { ready: [season(6, "anime"), season(7, "tv")], recall: async () => {}, search: async () => {} },
  });
  assert.deepEqual((await drain(source)).flat().sort(), [1, 2, 5, 7]);
  assert.deepEqual(asked, [2]);
});

test("anime discovery only calls dedicated lists and checks details before contacting YouTube", async (t) => {
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
  const { loadFreshTitles, resolveTrailer, loadReturningTrailer } = await import("../api/trailers");
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    urls.push(url);
    if (url.pathname.endsWith("/tv/100")) return Response.json({
      original_language: "ja", genres: [{ id: 16, name: "Animation" }],
      videos: { results: [{ site: "YouTube", type: "Trailer", key: "aaaaaaaaaaa", name: "Official Trailer", iso_639_1: "en" }] },
    });
    const common = { name: "Show", poster_path: "/p", backdrop_path: "/b", genre_ids: [16], first_air_date: "2010-01-01" };
    return Response.json({ page: 1, total_pages: 1, results: [
      { ...common, id: 100, original_language: "ja" }, { ...common, id: 101, original_language: "en" },
    ] });
  });
  const page = await loadFreshTitles("out", 1, undefined, ["anime"]);
  assert.deepEqual(page.lists.flat().map(({ show }) => show.tmdbId), [100]);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((url) => url.pathname.endsWith("/discover/tv") && url.searchParams.get("with_original_language") === "ja"));
  urls.length = 0;
  await loadFreshTitles("upcoming", 1, undefined, ["movie"]);
  assert.ok(urls.length && urls.every((url) => url.pathname.includes("/movie")));
  urls.length = 0;
  assert.equal(await resolveTrailer(fresh(100, "tv").show, undefined, "tv", ["tv"]), null);
  assert.equal(await loadReturningTrailer({
    tmdbId: 100, mediaType: "tv", status: "watching", totalEpisodes: 20, watchedEpisodesCount: 10,
  }, undefined, ["tv"]), undefined);
  assert.deepEqual(urls.map((url) => url.pathname), ["/3/tv/100", "/3/tv/100"]);
});

const asFranchise = (item: ForYouItem, title: string, relation: "revival" | "continuation_movie"): ForYouItem => ({
  ...item,
  reason: { kind: "franchise", title, relation },
});

test("a film still to come of something they watch takes a pick's turn in Upcoming, with its reason and no engine round", async () => {
  const titles = Array.from({ length: 60 }, (_, index) => fresh(index + 1));
  const ranker = rankerOf(Object.fromEntries(titles.map((entry) => [entry.show.tmdbId!, 0.5])));
  let rounds = 0;
  ranker.nextRound = async () => {
    rounds += 1;
    return { items: [], failedSources: 0, animeRateLimited: false, done: true };
  };
  const backlog = [200, 201, 202, 203].map((id) => asFranchise(scored(fresh(id), 0.5), "Peaky Blinders", "continuation_movie"));
  const asked: unknown[] = [];
  ranker.take = (_limit, options) => {
    if (!options?.franchiseOnly) return [];
    asked.push(options.wanted?.(out(9).show, "movie"), options.wanted?.(fresh(9).show, "movie"), options.wanted?.(fresh(9, "tv").show, "tv"));
    return backlog.splice(0, 2);
  };
  const source = createPersonalTrailerSource({ scope: "upcoming", types: ["movie"], fresh: onePage(titles), ranker, tracked: none });
  const first = (await source.loadPage(1)).items;
  assert.deepEqual(first.flatMap((item, index) => (item.show.tmdbId! >= 200 ? [index] : [])), [2, 5]);
  assert.deepEqual(first[2].reason, { title: "Peaky Blinders", relation: "continuation_movie" });
  assert.deepEqual(asked, [false, true, false]);
  assert.equal(rounds, 0);

  // The rest of the backlog waits for another thirty trailers.
  const later: number[] = [];
  for (let page = 2; later.length < 30; page += 1) later.push(...(await source.loadPage(page)).items.map((item) => item.show.tmdbId!));
  assert.ok(later.findIndex((id) => id >= 200) >= 24);
  assert.equal(later.filter((id) => id >= 200).length <= 2, true);
});

test("Out now shows a franchise pick with its reason, but not for a title already on the watchlist", async () => {
  const revival = asFranchise(scored(out(100), 1), "Regular Show", "revival");
  const listed = out(1);
  const ranker = rankerOf({ 1: 0.5 }, [[revival]]);
  const score = ranker.scoreTitles;
  ranker.scoreTitles = async (candidates) => {
    const { items, failed } = await score(candidates);
    return { items: items.map((item) => asFranchise(item, "Regular Show", "revival")), failed };
  };
  const source = createPersonalTrailerSource({
    scope: "out",
    fresh: onePage([listed]),
    ranker,
    tracked: new Map<string, TrackedTitleState>([["movie:1", "watchlist"]]),
  });
  const shown = [];
  for (let page = 1, more = true; more && page < 10; page += 1) {
    const result = await source.loadPage(page);
    shown.push(...result.items);
    more = result.hasMore;
  }
  const reasons = new Map(shown.map((item) => [item.show.tmdbId, item.reason]));
  assert.deepEqual(reasons.get(100), { title: "Regular Show", relation: "revival" });
  assert.equal(reasons.has(1) && reasons.get(1) === undefined, true);
});
