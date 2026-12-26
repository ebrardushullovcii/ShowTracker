import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedShow } from "@/lib/api/types";
import { trackedTitleStates, watchedTitleKeys, type TrackedTitle } from "@/lib/trailers/candidates";
import { TrailerFeed, type TrailerCandidateSource } from "@/lib/trailers/feed";
import type { TrailerFeedItem } from "@/lib/trailers/types";

function title(mediaType: "movie" | "tv" | "anime", tmdbId: number | undefined, name = `${mediaType} ${tmdbId}`): NormalizedShow {
  return { id: `tmdb:${tmdbId}`, mediaType, tmdbId, title: name };
}
const movie = (id: number) => title("movie", id);
const series = (id: number) => title("tv", id);

function playable(show: NormalizedShow): TrailerFeedItem {
  const key = `${show.mediaType}:${show.tmdbId}`;
  return {
    key,
    routeId: `tmdb:${key}`,
    show,
    videos: [{ key: "aaaaaaaaaaa", name: "Trailer", kind: "trailer", official: true }],
  };
}

function pages(...batches: NormalizedShow[][]): TrailerCandidateSource & { asked: number[] } {
  const asked: number[] = [];
  return {
    asked,
    async loadPage(page) {
      asked.push(page);
      return { items: (batches[page - 1] ?? []).map((show) => ({ show })), hasMore: page < batches.length };
    },
  };
}

const keys = (feed: TrailerFeed) => feed.snapshot().items.map((item) => item.key);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

test("watched and dropped titles leave the feed, the watchlist and shows in progress stay", () => {
  const tracked: TrackedTitle[] = [
    { mediaType: "movie", tmdbId: 1, status: "completed", watchedEpisodesCount: 1, totalEpisodes: 1 },
    { mediaType: "tv", tmdbId: 2, status: "watching", watchedEpisodesCount: 10, totalEpisodes: 10 },
    { mediaType: "tv", tmdbId: 3, status: "watching", watchedEpisodesCount: 4, totalEpisodes: 10 },
    { mediaType: "movie", tmdbId: 4, status: "plan_to_watch", watchedEpisodesCount: 0, totalEpisodes: null },
    { mediaType: "tv", tmdbId: 5, status: "dropped", watchedEpisodesCount: 2, totalEpisodes: 8 },
    { mediaType: "anime", tmdbId: 6, status: "completed", watchedEpisodesCount: 12, totalEpisodes: 12 },
    { mediaType: "anime", tmdbId: null, status: "completed", watchedEpisodesCount: 12, totalEpisodes: 12 },
  ];
  assert.deepEqual([...watchedTitleKeys(tracked)].sort(), ["movie:1", "tv:2", "tv:5", "tv:6"]);
  const states = trackedTitleStates(tracked);
  assert.equal(states.get("tv:3"), "watching");
  assert.equal(states.get("movie:4"), "watchlist");
  assert.equal(states.get("movie:1"), "watched");
});

test("only titles with a trailer enter the feed, in candidate order", async () => {
  const source = pages([movie(1), movie(2), series(3), movie(4), movie(5)]);
  const thirdLookup = deferred<void>();
  const feed = new TrailerFeed({
    source,
    // Start the next playable title while the first is still pending.
    concurrency: 3,
    resolve: async (show) => {
      if (show.tmdbId === 1) await thirdLookup.promise;
      if (show.tmdbId === 2) return null;
      if (show.tmdbId === 3) thirdLookup.resolve();
      if (show.tmdbId === 4) return { ...playable(show), videos: [] };
      return playable(show);
    },
  });
  await feed.ensure(10);
  assert.deepEqual(keys(feed), ["movie:1", "tv:3", "movie:5"]);
  assert.equal(feed.snapshot().exhausted, true);
});

test("the feed resolves only as far as it is asked to", async () => {
  const resolved: number[] = [];
  const source = pages([movie(1), movie(2), movie(3), movie(4)], [movie(5), movie(6)]);
  const feed = new TrailerFeed({
    source,
    concurrency: 2,
    resolve: async (show) => {
      resolved.push(show.tmdbId!);
      return playable(show);
    },
  });
  await feed.ensure(2);
  assert.deepEqual(resolved, [1, 2]);
  assert.deepEqual(source.asked, [1]);
  assert.equal(feed.snapshot().exhausted, false);

  await feed.ensure(5);
  assert.deepEqual(keys(feed), ["movie:1", "movie:2", "movie:3", "movie:4", "movie:5"]);
  assert.deepEqual(source.asked, [1, 2]);
});

test("watched titles never appear and a title offered twice appears once", async () => {
  const feed = new TrailerFeed({
    source: pages([movie(1), movie(2)], [movie(2), series(2), movie(3)]),
    resolve: async (show) => playable(show),
    exclude: new Set(["movie:1", "movie:3"]),
  });
  await feed.ensure(10);
  assert.deepEqual(keys(feed), ["movie:2", "tv:2"]);
});

test("recently seen titles wait until everything new has been offered", async () => {
  const feed = new TrailerFeed({
    source: pages([movie(1), movie(2)], [movie(3)]),
    resolve: async (show) => playable(show),
    recentlySeen: new Set(["movie:1"]),
  });
  await feed.ensure(2);
  assert.deepEqual(keys(feed), ["movie:2", "movie:3"]);
  await feed.ensure(3);
  assert.deepEqual(keys(feed), ["movie:2", "movie:3", "movie:1"]);
});

test("a trailer lookup that fails drops that title and keeps the rest", async () => {
  const feed = new TrailerFeed({
    source: pages([movie(1), movie(2), movie(3)]),
    resolve: async (show) => {
      if (show.tmdbId === 2) throw new Error("network");
      return playable(show);
    },
  });
  await feed.ensure(3);
  assert.deepEqual(keys(feed), ["movie:1", "movie:3"]);
});

for (const lead of [9, 4]) {
  test("refresh preserves all lookups in progress with " + (lead === 9 ? "a new" : "a queued") + " opening trailer", async () => {
    const started = deferred<void>();
    const seventh = deferred<void>();
    const feed = new TrailerFeed({
      source: pages(Array.from({ length: 8 }, (_, i) => movie(i + 1))),
      resolve: async show => {
        if (show.tmdbId === 7) await seventh.promise;
        if (show.tmdbId === 8) started.resolve();
        return playable(show);
      },
    });
    await feed.ensure(6);
    const filling = feed.ensure(8);
    await started.promise;
    feed.startWith(playable(movie(lead)), new Set(["movie:1", "movie:2"]));
    seventh.resolve();
    await filling;
    const unseen = [lead, ...[3, 4, 5, 6, 7, 8].filter(id => id !== lead)].map(n => "movie:" + n);
    assert.deepEqual(keys(feed), unseen);
    await feed.ensure(12);
    assert.deepEqual(keys(feed), [...unseen, "movie:1", "movie:2"]);
  });
}

test("a failed list load is reported and can be retried", async () => {
  let fail = true;
  const source: TrailerCandidateSource = {
    async loadPage() {
      if (fail) throw new Error("offline");
      return { items: [{ show: movie(1) }], hasMore: false };
    },
  };
  let changes = 0;
  const feed = new TrailerFeed({ source, resolve: async (show) => playable(show), onChange: () => (changes += 1) });
  await feed.ensure(1);
  assert.deepEqual(feed.snapshot(), { items: [], exhausted: false, failed: true });
  assert.ok(changes > 0);

  fail = false;
  await feed.ensure(1);
  assert.deepEqual(keys(feed), ["movie:1"]);
  assert.equal(feed.snapshot().failed, false);
});

test("a trailer found unplayable is taken out and the feed tops itself up", async () => {
  const source = pages([movie(1), movie(2), movie(3)], [movie(4)]);
  let changes = 0;
  const feed = new TrailerFeed({ source, resolve: async (show) => playable(show), concurrency: 3, onChange: () => (changes += 1) });
  await feed.ensure(3);
  assert.deepEqual(keys(feed), ["movie:1", "movie:2", "movie:3"]);

  const before = changes;
  feed.remove("movie:2");
  assert.deepEqual(keys(feed), ["movie:1", "movie:3"]);
  assert.ok(changes > before);
  await feed.ensure(3);
  assert.deepEqual(keys(feed), ["movie:1", "movie:3", "movie:4"]);

  // Removing something that is not there changes nothing.
  const settled = changes;
  feed.remove("movie:99");
  assert.equal(changes, settled);
});

test("a disposed feed stops reporting", async () => {
  let changes = 0;
  const feed = new TrailerFeed({
    source: pages([movie(1), movie(2)]),
    concurrency: 1,
    resolve: async (show) => {
      feed.dispose();
      return playable(show);
    },
    onChange: () => (changes += 1),
  });
  await feed.ensure(2);
  assert.equal(changes, 0);
  assert.deepEqual(keys(feed), []);
});

test("a trailer keeps the reason its title was picked for", async () => {
  const reason = { title: "Iron Man", relation: "watched" as const };
  const feed = new TrailerFeed({
    source: { loadPage: async () => ({ items: [{ show: movie(1), reason }, { show: movie(2) }], hasMore: false }) },
    resolve: async (show) => playable(show),
  });
  await feed.ensure(2);
  assert.deepEqual(feed.snapshot().items.map((item) => item.reason), [reason, undefined]);
});

test("a slow lookup does not change the order, and a slow page does not hold back ready trailers", async () => {
  const thirdLookup = deferred<void>();
  const firstPageReady = deferred<boolean>();
  const secondPage = deferred<void>();
  const source: TrailerCandidateSource = {
    async loadPage(page) {
      if (page === 1) return { items: [movie(1), movie(2), movie(3)].map((show) => ({ show })), hasMore: true };
      await secondPage.promise;
      return { items: [{ show: movie(4) }], hasMore: false };
    },
  };
  const feed = new TrailerFeed({
    source,
    resolve: async (show) => {
      if (show.tmdbId === 1) await thirdLookup.promise;
      if (show.tmdbId === 3) thirdLookup.resolve();
      return playable(show);
    },
    onChange: () => {
      if (feed.snapshot().items.length === 3) firstPageReady.resolve(true);
    },
  });
  const all = feed.ensure(4);
  try {
    assert.ok(await Promise.race([firstPageReady.promise, all]), "ensure finished before page one was ready");
    assert.deepEqual(keys(feed), ["movie:1", "movie:2", "movie:3"]);
  } finally {
    secondPage.resolve();
  }
  await all;
  assert.deepEqual(keys(feed), ["movie:1", "movie:2", "movie:3", "movie:4"]);
});

test("a watched show comes back only for its new season, with the trailer it was found with", async () => {
  const ready = { ...playable(series(7)), returning: { season: 2 } };
  const feed = new TrailerFeed({
    source: { loadPage: async () => ({ items: [{ show: series(6) }, { show: series(7), ready }, { show: movie(1) }], hasMore: false }) },
    resolve: async (show) => {
      assert.notEqual(show.tmdbId, 7);
      return playable(show);
    },
    exclude: new Set(["tv:6", "tv:7"]),
  });
  await feed.ensure(5);
  assert.deepEqual(keys(feed), ["tv:7", "movie:1"]);
  assert.deepEqual(feed.snapshot().items[0].returning, { season: 2 });
});
