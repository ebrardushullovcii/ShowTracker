import assert from "node:assert/strict";
import test from "node:test";
import { buildTasteProfile, withRecentActivity, type TrackedRow } from "./taste-profile";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 22);

function row(tmdbId: number, patch: Partial<TrackedRow> = {}): TrackedRow {
  return {
    mediaType: "tv",
    tmdbId,
    anilistId: null,
    status: "completed",
    watchedEpisodesCount: 12,
    totalEpisodes: 12,
    title: `Title ${tmdbId}`,
    year: 2015,
    lastWatchedAt: NOW - 400 * DAY - tmdbId * DAY,
    ...patch,
  };
}

const weights = (rows: TrackedRow[], favorites: Parameters<typeof buildTasteProfile>[1] = []) =>
  new Map(buildTasteProfile(rows, favorites, NOW).seeds.map((seed) => [seed.key, seed]));

test("an import's timestamps are not treated as recent viewing, while dated activity and favourites lead", () => {
  const imported = Array.from({ length: 40 }, (_, i) =>
    // Forty titles stamped seconds apart yesterday: an import, not a binge.
    row(100 + i, { lastWatchedAt: NOW - DAY + i * 1000 })
  );
  const seeds = weights(
    [
      ...imported,
      row(1, { lastWatchedAt: NOW - 2 * DAY, status: "watching", watchedEpisodesCount: 6 }),
      row(2, { lastWatchedAt: NOW - 300 * DAY }),
      row(3, { lastWatchedAt: NOW - DAY + 5000 }),
    ],
    [{ mediaType: "tv", tmdbId: 3 }]
  );

  assert.equal(seeds.get("tv:100")!.confident, false);
  assert.equal(seeds.get("tv:1")!.confident, true);
  assert.ok(seeds.get("tv:1")!.weight > seeds.get("tv:100")!.weight * 2);
  // Dated but long ago still beats nothing, and never an import pretending to be yesterday.
  assert.ok(seeds.get("tv:2")!.weight < seeds.get("tv:1")!.weight);
  // A favourite stamped by the same import is still a favourite.
  assert.equal(seeds.get("tv:3")!.relation, "favorite");
  assert.equal(seeds.get("tv:3")!.confident, true);
  assert.equal(buildTasteProfile([...imported, row(3)], [{ mediaType: "tv", tmdbId: 3 }], NOW).seeds[0].key, "tv:3");
});

test("working through a page of suggestions says what someone likes today; filling in a library does not", () => {
  const sitting = (first: number, count: number, ago: number) =>
    Array.from({ length: count }, (_, i) => row(first + i, { mediaType: "movie", totalEpisodes: 1, watchedEpisodesCount: 1, lastWatchedAt: NOW - ago + i * 12_000 }));
  const seeds = weights([...sitting(1, 3, DAY), ...sitting(100, 17, 2 * DAY), ...sitting(1000, 90, 3 * DAY), row(9, { mediaType: "movie", lastWatchedAt: null })]);
  const [few, page, library, undated] = ["movie:1", "movie:100", "movie:1000", "movie:9"].map((key) => seeds.get(key)!);
  assert.deepEqual([few.confident, page.confident, library.confident, undated.confident], [true, true, false, false]);
  assert.ok(few.weight > page.weight && page.weight > 1.5 * library.weight);
  assert.ok(library.weight < 1.1 * undated.weight);
  assert.equal(page.at, NOW - 2 * DAY);
});

test("a liked trailer counts whether or not the title was added, and more on top of a bookmark", () => {
  const likes = [
    { mediaType: "movie" as const, tmdbId: 1, title: "Only liked", likedAt: NOW - 60_000 },
    { mediaType: "movie" as const, tmdbId: 2, title: "Liked and added", likedAt: NOW - 60_000 },
    { mediaType: "tv" as const, tmdbId: 4, title: "Given up on", likedAt: NOW - 60_000 },
  ];
  const planned = { mediaType: "movie" as const, status: "plan_to_watch" as const, watchedEpisodesCount: 0, lastWatchedAt: NOW - 90_000 };
  const profile = buildTasteProfile([row(2, planned), row(3, planned), row(4, { status: "dropped", watchedEpisodesCount: 1 })], [], NOW, likes);
  const seeds = new Map(profile.seeds.map((seed) => [seed.key, seed]));
  const [liked, both, added] = ["movie:1", "movie:2", "movie:3"].map((key) => seeds.get(key)!);
  assert.deepEqual([liked.relation, liked.title, liked.confident, liked.at], ["liked", "Only liked", true, NOW - 60_000]);
  assert.deepEqual([both.relation, both.at], ["planned", NOW - 60_000]);
  assert.ok(both.weight > added.weight);
  assert.ok(both.weight > liked.weight);
  // Liking a trailer does not undo having given a show up.
  assert.equal(seeds.has("tv:4"), false);
  assert.deepEqual(profile.avoid.map((seed) => seed.key), ["tv:4"]);
});

test("commitment counts: a finished long series outweighs a finished short one and a sampled one", () => {
  const recent = { lastWatchedAt: NOW - 10 * DAY };
  const seeds = weights([
    row(1, { ...recent, watchedEpisodesCount: 500, totalEpisodes: 500 }),
    row(2, { ...recent, lastWatchedAt: NOW - 11 * DAY }),
    row(3, { ...recent, lastWatchedAt: NOW - 12 * DAY, status: "watching", watchedEpisodesCount: 2, totalEpisodes: 60 }),
    row(4, { ...recent, lastWatchedAt: NOW - 13 * DAY, mediaType: "movie", watchedEpisodesCount: 1, totalEpisodes: 1 }),
  ]);
  assert.ok(seeds.get("tv:1")!.weight > seeds.get("tv:2")!.weight);
  assert.ok(seeds.get("tv:2")!.weight > seeds.get("tv:3")!.weight);
  assert.ok(seeds.get("movie:4")!.weight > 0);
});

test("dropping early counts against a title, dropping late counts for nothing, and a watchlist is intent", () => {
  const profile = buildTasteProfile(
    [
      row(1, { status: "dropped", watchedEpisodesCount: 2, totalEpisodes: 40 }),
      row(2, { status: "dropped", watchedEpisodesCount: 30, totalEpisodes: 40 }),
      row(3, { status: "plan_to_watch", watchedEpisodesCount: 0, lastWatchedAt: NOW - 3 * DAY }),
      row(4, { lastWatchedAt: NOW - 3 * DAY - 60_000 * 90 }),
      row(5, { status: "dropped", watchedEpisodesCount: 1, totalEpisodes: 40 }),
    ],
    [{ mediaType: "tv", tmdbId: 5 }],
    NOW
  );
  const seeds = new Map(profile.seeds.map((seed) => [seed.key, seed]));
  assert.deepEqual(profile.avoid.map((seed) => seed.key), ["tv:1"]);
  assert.equal(seeds.has("tv:1"), false);
  assert.equal(seeds.has("tv:2"), false);
  assert.equal(seeds.get("tv:3")!.relation, "planned");
  assert.ok(seeds.get("tv:3")!.weight < seeds.get("tv:4")!.weight);
  // Calling something a favourite outranks having dropped it.
  assert.equal(seeds.get("tv:5")!.relation, "favorite");
});

test("titles need a provider ID, untracked favourites still count, and the era follows the library", () => {
  const rows = [
    ...Array.from({ length: 20 }, (_, i) => row(10 + i, { year: 2000 + i })),
    row(1, { mediaType: "anime", tmdbId: null, anilistId: null }),
    row(2, { mediaType: "anime", tmdbId: null, anilistId: 77, year: null }),
    row(3, { tmdbId: null }),
  ];
  const profile = buildTasteProfile(rows, [{ mediaType: "movie", tmdbId: 900, title: "Loved" }], NOW);
  const keys = profile.seeds.map((seed) => seed.key);
  assert.ok(keys.includes("anime:77"));
  assert.equal(keys.some((key) => key.includes("null")), false);
  assert.equal(profile.seeds.find((seed) => seed.key === "movie:900")!.title, "Loved");
  assert.deepEqual(profile.era.tv, { floor: 2001, early: 2004 });
  // Too few titles to say what era someone watches.
  assert.equal(profile.era.anime, null);
  assert.equal(profile.era.movie, null);
});

test("works against a backend that sends no titles, years or timestamps", () => {
  const bare = Array.from({ length: 30 }, (_, i) => ({
    mediaType: "tv" as const,
    tmdbId: i + 1,
    anilistId: null,
    status: "completed" as const,
    watchedEpisodesCount: 10,
    totalEpisodes: 10,
  }));
  const profile = buildTasteProfile(bare, [{ mediaType: "tv", tmdbId: 5 }], NOW);
  assert.equal(profile.seeds.length, 30);
  assert.equal(profile.seeds[0].key, "tv:5");
  assert.deepEqual(profile.seeds.filter((seed) => seed.confident).map((seed) => seed.key), ["tv:5"]);
  assert.deepEqual(profile.era, { tv: null, movie: null, anime: null });
});

test("recent activity beyond the tracked-row limit is put back, and fills in missing titles", () => {
  const rows = [
    { mediaType: "tv" as const, tmdbId: 1, anilistId: null, status: "completed" as const, watchedEpisodesCount: 8, totalEpisodes: 8 },
  ];
  const merged = withRecentActivity(rows, [
    { mediaType: "tv", tmdbId: 1, title: "Known", lastWatchedAt: NOW - DAY, status: "watching", watchedEpisodesCount: 99 },
    { mediaType: "movie", tmdbId: 2, title: "Beyond the limit", lastWatchedAt: NOW - 2 * DAY },
    { mediaType: "anime", anilistId: undefined, title: "No usable ID" },
  ]);
  assert.equal(merged.length, 2);
  // The tracked row is the authority on progress; the index only adds what it lacks.
  assert.deepEqual(merged[0], {
    mediaType: "tv", tmdbId: 1, anilistId: null, status: "completed", watchedEpisodesCount: 8, totalEpisodes: 8,
    title: "Known", year: undefined, lastWatchedAt: NOW - DAY,
  });
  assert.equal(merged[1].title, "Beyond the limit");
  assert.equal(merged[1].status, "watching");
  const profile = buildTasteProfile(merged, [], NOW);
  assert.equal(profile.seeds.find((seed) => seed.key === "movie:2")!.confident, true);
});
