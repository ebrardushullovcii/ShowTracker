import assert from "node:assert/strict";
import test from "node:test";
import { rankTrailerVideos } from "@/lib/trailers/pick";
import {
  createReturningShows,
  decodeReturning,
  encodeReturning,
  freshVideos,
  returningCandidates,
  returningSeason,
  whatReturns,
  type ReturningRow,
} from "@/lib/trailers/returning";
import type { TrailerFeedItem } from "@/lib/trailers/types";

const NOW = Date.UTC(2026, 11, 22);
const season = (season_number: number, air_date: string | null, episode_count: number) => ({ season_number, air_date, episode_count });

function row(tmdbId: number, patch: Partial<ReturningRow> = {}): ReturningRow {
  return { mediaType: "tv", tmdbId, status: "watching", watchedEpisodesCount: 8, totalEpisodes: 14, lastWatchedAt: tmdbId, ...patch };
}

test("a season ahead of a viewer who is caught up is new, and so is one that just premiered", () => {
  const seasons = [season(0, "2024-01-01", 3), season(1, "2024-03-21", 8), season(2, "2027-01-13", 6)];
  assert.deepEqual(whatReturns({ seasons }, 8, NOW), { kind: "season", seasons: [{ number: 2, airs: "2027-01-13" }] });
  // Still halfway through the first season: the news is the same.
  assert.equal(whatReturns({ seasons }, 3, NOW)?.kind, "season");
  assert.equal(whatReturns({ seasons: [season(1, "2022-09-13", 10), season(2, "2026-10-20", 10)] }, 10, NOW)?.seasons[0].number, 2);
  // Announced without a date.
  assert.equal(whatReturns({ seasons: [season(1, "2022-10-11", 12), season(2, null, 0)] }, 12, NOW)?.seasons[0].number, 2);
});

test("a season already started, long out, or the first one is not new", () => {
  assert.equal(whatReturns({ seasons: [season(1, "2022-04-09", 24), season(2, "2026-10-04", 24)] }, 35, NOW), null);
  assert.equal(whatReturns({ seasons: [season(1, "2020-01-01", 10), season(2, "2023-01-01", 10)] }, 10, NOW), null);
  assert.equal(whatReturns({ seasons: [season(1, "2026-12-01", 8)] }, 2, NOW), null);
  assert.equal(whatReturns({}, 5, NOW), null);
});

test("with a placeholder season listed after the real one, both are looked at", () => {
  const show = { seasons: [season(1, "2023-01-01", 10), season(2, "2027-02-01", 8), season(3, null, 0)] };
  assert.deepEqual(whatReturns(show, 10, NOW)?.seasons.map((entry) => entry.number), [3, 2]);
});

test("a long single season counts as returning after a break, not from week to week", () => {
  const show = (last: string, next: string) => ({
    seasons: [season(1, "2023-04-08", 25)],
    last_episode_to_air: { air_date: last, season_number: 1 },
    next_episode_to_air: { air_date: next, season_number: 1 },
  });
  assert.deepEqual(whatReturns(show("2024-03-30", "2027-01-10"), 24, NOW), {
    kind: "episodes",
    seasons: [{ number: 1, airs: "2027-01-10" }],
  });
  assert.equal(whatReturns(show("2026-12-20", "2026-12-27"), 24, NOW), null);
  // The season is only named when the trailer names it.
  assert.equal(returningSeason("episodes", 1, "Season 3 Official Trailer"), 3);
  assert.equal(returningSeason("episodes", 1, "【特報】第2期 制作決定"), 2);
  assert.equal(returningSeason("episodes", 1, "Final Exam Arc Trailer"), undefined);
  // The second half of the season they are in.
  assert.equal(returningSeason("episodes", 3, "Season 3 Part 2 Trailer"), undefined);
  assert.equal(returningSeason("season", 2, "Official Teaser"), 2);
});

test("only trailers of the last three months count, and recaps and weekly promos never do", () => {
  const video = (key: string, name: string, published_at: string) => ({ key, site: "YouTube", type: "Trailer", official: true, iso_639_1: "en", name, published_at });
  const listed = [
    video("aaaaaaaaaaa", "Season 1 Recap", "2026-12-20T00:00:00Z"),
    video("bbbbbbbbbbb", "Weeks Ahead Trailer", "2026-12-19T00:00:00Z"),
    video("ccccccccccc", "Season 2 Official Teaser", "2026-11-17T00:00:00Z"),
    video("ddddddddddd", "Season 2 First Look", "2026-08-01T00:00:00Z"),
  ];
  const ranked = rankTrailerVideos(freshVideos(listed, NOW), ["en"], { strict: true });
  assert.deepEqual(ranked.map((entry) => entry.key), ["ccccccccccc"]);
});

test("only watched and finished shows with something ahead are looked at, likeliest first", () => {
  const rows = [
    row(1, { totalEpisodes: 8 }),
    row(2),
    row(3, { totalEpisodes: 8, status: "completed" }),
    row(4),
    row(5, { status: "dropped" }),
    row(6, { status: "paused" }),
    row(7, { mediaType: "movie" }),
    row(8, { watchedEpisodesCount: 0, status: "plan_to_watch" }),
    row(9, { tmdbId: null }),
  ];
  assert.deepEqual(returningCandidates(rows, new Set([3, 4, 5, 6, 7])).map((entry) => entry.tmdbId), [4, 3, 2]);
});

function finder(rows: ReturningRow[], hits: number[], memo = new Map(), seen = new Set<string>()) {
  const asked: number[] = [];
  let lists = 0;
  const shows = createReturningShows({
    rows,
    memo,
    seen,
    today: 100,
    loadAhead: async () => {
      lists += 1;
      return new Set<number>();
    },
    load: async ({ tmdbId }) => {
      asked.push(tmdbId!);
      if (tmdbId === 13) throw new Error("offline");
      return hits.includes(tmdbId!) ? ({ key: `tv:${tmdbId}` } as TrailerFeedItem) : null;
    },
    remember: () => {},
  });
  return { shows, asked, memo, lists: () => lists };
}

test("a visit looks at a bounded number of shows, once, and remembers what it learned", async () => {
  const many = Array.from({ length: 480 }, (_, index) => row(index + 1));
  const { shows, asked, memo, lists } = finder(many, [480, 470]);
  await Promise.all([shows.search(), shows.search()]);
  await shows.search();
  assert.equal(asked.length, 12);
  assert.equal(lists(), 1);
  assert.deepEqual(shows.ready.map((item) => item.key), ["tv:480", "tv:470"]);

  // The next visit starts with a known one and moves on past what had nothing.
  const next = finder(many, [480, 470], memo);
  await next.shows.recall();
  assert.equal(next.asked.length, 1);
  assert.equal(next.shows.ready.length, 1);
  await next.shows.search();
  assert.ok(next.asked.every((id) => id === 480 || id === 470 || id < 469));
});

test("nothing is recalled that was shown lately, and a failed look is not taken for an answer", async () => {
  const memo = new Map([[1, { day: 90, hit: true }]]);
  const { shows, asked } = finder([row(1), row(13)], [1], memo, new Set(["tv:1"]));
  await shows.recall();
  assert.deepEqual(asked, []);
  await shows.search();
  assert.deepEqual(asked, [13]);
  assert.equal(memo.has(13), false);
});

test("what is remembered survives a round trip, expires, and stays small", () => {
  const memo = new Map([
    [108545, { day: 20000, hit: true }],
    [7, { day: 20000, hit: false }],
  ]);
  assert.deepEqual([...decodeReturning(encodeReturning(memo), 20001)], [...memo]);
  assert.deepEqual([...decodeReturning(encodeReturning(memo), 20010).keys()], [108545]);
  assert.equal(decodeReturning("garbage,,1.zz,5.a.x", 20000).size, 0);
  const large = new Map(Array.from({ length: 500 }, (_, index) => [1_000_000 + index, { day: 20000, hit: false }]));
  assert.ok(encodeReturning(large).length < 2048);
});
