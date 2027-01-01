import assert from "node:assert/strict";
import test from "node:test";
import {
  canShowRewatchOnHome, countRewatchScope, isPendingInHomeRewatch, lastWatchedAt, measureRewatch, newestWatches, planHomeRewatch,
  readRewatchRun, rewatchPassLabel, sameHomeRewatch, seasonsAround, settleHomeRewatch, skippedInRewatch,
  withoutLastWatch, withRewatch, type HomeRewatchFields, type RewatchRow, type RewatchStart,
} from "./home-rewatch";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

/** A season watched once, a day apart, long ago. */
const season = (number: number, episodes: number, first = 1): RewatchRow[] =>
  Array.from({ length: episodes }, (_, i) => {
    const at = NOW - 400 * DAY + (number * 100 + i) * 1000;
    return { season: number, episode: first + i, watchedAt: at, watchCount: 1, watchHistory: [at] };
  });

const at = (rows: RewatchRow[], s: number, e: number) => {
  const row = rows.find((entry) => entry.season === s && entry.episode === e);
  assert.ok(row, `S${s}E${e}`);
  return row;
};
const watchAgain = (rows: RewatchRow[], s: number, e: number, now: number) => Object.assign(at(rows, s, e), withRewatch(at(rows, s, e), now));
const undo = (rows: RewatchRow[], s: number, e: number) => Object.assign(at(rows, s, e), withoutLastWatch(at(rows, s, e)));
const start = (rows: RewatchRow[], options: RewatchStart & { excluded?: { season: number; episode: number }[]; now?: number } = {}) => {
  const fields = planHomeRewatch({ rows, now: NOW, ...options });
  assert.ok(fields);
  return fields;
};
const settle = (fields: HomeRewatchFields, rows: RewatchRow[], now = NOW + DAY) => settleHomeRewatch(fields.homeRewatch, rows, now);

test("a second and a third watch count up, finish by themselves and know which one they are", () => {
  const rows = [...season(1, 2), ...season(2, 1)];
  let run = start(rows);
  assert.deepEqual(run, {
    homeRewatchActive: true, homeRewatchActivityAt: NOW,
    homeRewatch: { startedAt: NOW, targetRanges: "[[1,1,2],[2,1,1]]", totalCount: 3, completedCount: 0, nextEpisode: { season: 1, episode: 1 }, passNumber: 2 },
  });
  watchAgain(rows, 1, 1, NOW + 1);
  run = settle(run, rows);
  assert.equal(run.homeRewatch?.completedCount, 1);
  assert.deepEqual(run.homeRewatch?.nextEpisode, { season: 1, episode: 2 });
  assert.equal(run.homeRewatchActivityAt, NOW + 1);
  watchAgain(rows, 1, 2, NOW + 2);
  watchAgain(rows, 2, 1, NOW + 3);
  run = settle(run, rows, NOW + 4);
  assert.equal(run.homeRewatchActive, undefined);
  assert.equal(run.homeRewatchActivityAt, undefined);
  assert.equal(run.homeRewatch?.finishedAt, NOW + 4);
  assert.equal(run.homeRewatch?.nextEpisode, undefined);
  // Nothing moves when it is looked at again later.
  assert.ok(sameHomeRewatch(run, settle(run, rows, NOW + DAY)));
  assert.equal(start(rows, { now: NOW + DAY }).homeRewatch?.passNumber, 3);
});

test("E1 to E3 already rewatched: starting at E4 covers E4 to the end, as a second watch", () => {
  const rows = season(1, 10);
  for (const episode of [1, 2, 3]) watchAgain(rows, 1, episode, NOW - DAY);
  const run = start(rows, { from: { season: 1, episode: 4 } });
  assert.equal(run.homeRewatch?.targetRanges, "[[1,4,10]]");
  assert.equal(run.homeRewatch?.totalCount, 7);
  assert.equal(run.homeRewatch?.passNumber, 2);
  assert.deepEqual(run.homeRewatch?.from, { season: 1, episode: 4 });
  // The ones before it are not part of it.
  watchAgain(rows, 1, 1, NOW + 1);
  assert.equal(settle(run, rows).homeRewatch?.completedCount, 0);
});

test("an abandoned rewatch started over counts its old rewatches as not done, and names no pass", () => {
  const rows = season(1, 5);
  watchAgain(rows, 1, 1, NOW - DAY);
  watchAgain(rows, 1, 2, NOW - DAY);
  const run = start(rows);
  assert.equal(run.homeRewatch?.completedCount, 0);
  assert.equal(run.homeRewatch?.passNumber, undefined);
  assert.deepEqual(run.homeRewatch?.nextEpisode, { season: 1, episode: 1 });
});

test("a favourite watched five times is one episode like the others", () => {
  const rows = season(1, 3);
  for (let i = 0; i < 4; i++) watchAgain(rows, 1, 2, NOW - DAY + i);
  let run = start(rows);
  assert.equal(run.homeRewatch?.totalCount, 3);
  for (const episode of [1, 3]) watchAgain(rows, 1, episode, NOW + episode);
  run = settle(run, rows);
  assert.equal(run.homeRewatchActive, true);
  assert.deepEqual(run.homeRewatch?.nextEpisode, { season: 1, episode: 2 });
  watchAgain(rows, 1, 2, NOW + 9);
  assert.equal(settle(run, rows).homeRewatchActive, undefined);
});

test("a new episode during the rewatch does not change its goal", () => {
  const rows = season(1, 2);
  const run = start(rows);
  rows.push({ season: 1, episode: 3, watchedAt: NOW + 1, watchCount: 1, watchHistory: [NOW + 1] });
  const later = settle(run, rows);
  assert.equal(later.homeRewatch?.totalCount, 2);
  assert.equal(later.homeRewatch?.completedCount, 0);
});

test("episodes the provider does not list, specials, split halves and early watches stay out", () => {
  const rows = [...season(0, 2), ...season(1, 12), ...season(2, 4)];
  const run = start(rows, {
    seasonLimits: [{ season: 1, maxEpisode: 10 }, { season: 2, maxEpisode: 4 }],
    excluded: [{ season: 1, episode: 7 }, { season: 2, episode: 4 }],
  });
  assert.equal(run.homeRewatch?.targetRanges, "[[1,1,6],[1,8,10],[2,1,3]]");
  assert.equal(run.homeRewatch?.totalCount, 12);
});

test("a season whose numbers go on from the one before is not cut off by its size", () => {
  const rows = [...season(1, 12), ...season(2, 12, 13)];
  const limits = [{ season: 1, maxEpisode: 12 }, { season: 2, maxEpisode: 12 }];
  assert.equal(start(rows, { seasonLimits: limits }).homeRewatch?.totalCount, 24);
  assert.equal(start(rows, { seasonLimits: [{ season: 1, maxEpisode: 0 }, { season: 2, maxEpisode: 0 }] }).homeRewatch?.totalCount, 24);
});

test("an episode that is left out does not decide how its season is numbered", () => {
  const rows = [...season(1, 12), ...season(2, 1), ...season(2, 12, 13)];
  const run = start(rows, {
    seasonLimits: [{ season: 1, maxEpisode: 12 }, { season: 2, maxEpisode: 12 }],
    excluded: [{ season: 2, episode: 1 }],
  });
  assert.equal(run.homeRewatch?.targetRanges, "[[1,1,12],[2,13,24]]");
});

test("a season the page does not list stays out, and one of unknown size does not", () => {
  const rows = [...season(1, 3), ...season(2, 2), ...season(3, 2)];
  assert.equal(start(rows, { seasonLimits: [{ season: 1, maxEpisode: 3 }, { season: 2, maxEpisode: 0 }] }).homeRewatch?.targetRanges, "[[1,1,3],[2,1,2]]");
  assert.equal(start(rows, { seasonLimits: [{ season: 1, maxEpisode: 0 }] }).homeRewatch?.targetRanges, "[[1,1,3]]");
  assert.equal(start(rows, { seasonLimits: [] }).homeRewatch?.totalCount, 7);
});

test("of an episode stored twice the row watched last counts", () => {
  const old = { season: 1, episode: 1, watchedAt: 5, watchCount: 4, watchHistory: [5] };
  const recent = { season: 1, episode: 1, watchedAt: 2, watchCount: 1, watchHistory: [9] };
  for (const rows of [[old, recent], [recent, old]]) assert.equal(newestWatches(rows).get("1:1"), recent);
});

test("episodes skipped on purpose are not next, and are not asked about again", () => {
  const rows = season(1, 6);
  const plan = start(rows);
  const read = () => {
    const progress = measureRewatch(plan.homeRewatch!, rows)!;
    return readRewatchRun({ ...progress, startedAt: NOW, passNumber: 2, nextEpisode: progress.nextEpisode ?? null, targetRanges: plan.homeRewatch!.targetRanges });
  };
  assert.deepEqual(skippedInRewatch(read(), { season: 1, episode: 2 }), [{ season: 1, episode: 1 }]);
  for (const episode of [2, 3, 4]) watchAgain(rows, 1, episode, NOW + episode);
  let run = read();
  assert.deepEqual(run.next, { season: 1, episode: 5 });
  assert.deepEqual(settle(plan, rows).homeRewatch?.nextEpisode, { season: 1, episode: 5 });
  assert.deepEqual(skippedInRewatch(run, { season: 1, episode: 5 }), []);
  assert.deepEqual(skippedInRewatch(run, { season: 1, episode: 6 }), [{ season: 1, episode: 5 }]);
  // E5 was tapped a moment ago and is still being saved.
  assert.deepEqual(skippedInRewatch(run, { season: 1, episode: 6 }, (key) => key === "1:5"), []);
  for (const episode of [5, 6]) watchAgain(rows, 1, episode, NOW + episode);
  run = read();
  assert.deepEqual(run.next, { season: 1, episode: 1 });
  assert.equal(run.canFinish, true);
});

test("undoing the last episode picks the finished rewatch up again", () => {
  const rows = season(1, 2);
  let run = start(rows);
  watchAgain(rows, 1, 1, NOW + 1);
  watchAgain(rows, 1, 2, NOW + 2);
  run = settle(run, rows);
  assert.equal(run.homeRewatchActive, undefined);
  undo(rows, 1, 2);
  run = settle(run, rows);
  assert.equal(run.homeRewatchActive, true);
  assert.equal(run.homeRewatch?.finishedAt, undefined);
  assert.equal(run.homeRewatch?.startedAt, NOW);
  assert.deepEqual(run.homeRewatch?.nextEpisode, { season: 1, episode: 2 });
  assert.equal(run.homeRewatchActivityAt, NOW + 1);
});

test("one of its episodes unwatched altogether ends it, finished or not", () => {
  const rows = season(1, 3);
  const run = start(rows);
  const without = rows.filter((row) => row.episode !== 2);
  assert.deepEqual(settle(run, without), { homeRewatchActive: undefined, homeRewatchActivityAt: undefined, homeRewatch: undefined });
  for (const episode of [1, 2, 3]) watchAgain(rows, 1, episode, NOW + episode);
  const finished = settle(run, rows);
  assert.equal(settle(finished, rows.slice(1)).homeRewatch, undefined);
  assert.equal(settleHomeRewatch({ ...run.homeRewatch!, targetRanges: "broken" }, rows, NOW).homeRewatch, undefined);
});

test("taking a watch back copes with histories that are short, missing or empty", () => {
  assert.equal(withoutLastWatch({ season: 1, episode: 1, watchedAt: 5 }), null);
  assert.equal(withoutLastWatch({ season: 1, episode: 1, watchedAt: 5, watchCount: 1, watchHistory: [5] }), null);
  assert.deepEqual(withoutLastWatch({ season: 1, episode: 1, watchedAt: 9, watchCount: 3, watchHistory: [1, 5, 9] }), { watchCount: 2, watchHistory: [1, 5], watchedAt: 5 });
  // Four watches with one date: the date stays.
  assert.deepEqual(withoutLastWatch({ season: 1, episode: 1, watchedAt: 5, watchCount: 4, watchHistory: [5] }), { watchCount: 3, watchHistory: [5], watchedAt: 5 });
  assert.deepEqual(withoutLastWatch({ season: 1, episode: 1, watchedAt: 5, watchCount: 2 }), { watchCount: 1, watchHistory: [5], watchedAt: 5 });
  // A rewatch and its undo leave every one of them as it was.
  for (const row of [{ watchedAt: 5 }, { watchedAt: 5, watchCount: 3, watchHistory: [5] }, { watchedAt: 5, watchCount: 2, watchHistory: [] }]) {
    const before = { season: 1, episode: 1, ...row };
    const after = { ...before, ...withoutLastWatch({ ...before, ...withRewatch(before, NOW) }) };
    assert.equal(lastWatchedAt(after), 5);
    assert.equal(after.watchCount, before.watchCount ?? 1);
  }
});

test("an episode is only pending once, and only inside an active rewatch", () => {
  const rows = season(1, 3);
  let run = start(rows, { from: { season: 1, episode: 2 } });
  assert.equal(isPendingInHomeRewatch(run, at(rows, 1, 1)), false);
  assert.equal(isPendingInHomeRewatch(run, at(rows, 1, 2)), true);
  watchAgain(rows, 1, 2, NOW + 1);
  run = settle(run, rows);
  assert.equal(isPendingInHomeRewatch(run, at(rows, 1, 2)), false);
  watchAgain(rows, 1, 3, NOW + 2);
  run = settle(run, rows);
  undo(rows, 1, 3);
  // The row still says finished here, so a late retry adds nothing.
  assert.equal(isPendingInHomeRewatch(run, at(rows, 1, 3)), false);
  assert.equal(isPendingInHomeRewatch({}, at(rows, 1, 3)), false);
});

test("Show on Home after a rewatch counts that one, but not one from long ago", () => {
  const rows = season(1, 4);
  const anchor = { season: 1, episode: 2 };
  watchAgain(rows, 1, 2, NOW - 5000);
  const run = start(rows, { anchor });
  assert.equal(run.homeRewatch?.startedAt, NOW - 5000);
  assert.equal(run.homeRewatch?.completedCount, 1);
  assert.equal(run.homeRewatch?.totalCount, 3);
  assert.equal(run.homeRewatch?.passNumber, 2);
  assert.deepEqual(run.homeRewatch?.from, anchor);
  assert.deepEqual(run.homeRewatch?.nextEpisode, { season: 1, episode: 3 });

  // Undone in the meantime: the old first watch must not make the rest count.
  undo(rows, 1, 2);
  const late = start(rows, { anchor });
  assert.equal(late.homeRewatch?.startedAt, NOW);
  assert.equal(late.homeRewatch?.completedCount, 0);
});

test("nothing starts without episodes, or when the only one was just rewatched", () => {
  const rows = season(1, 3);
  assert.equal(planHomeRewatch({ rows: [], now: NOW }), null);
  assert.equal(planHomeRewatch({ rows: season(0, 3), now: NOW }), null);
  assert.equal(planHomeRewatch({ rows, from: { season: 2, episode: 1 }, now: NOW }), null);
  watchAgain(rows, 1, 3, NOW);
  assert.equal(planHomeRewatch({ rows, anchor: { season: 1, episode: 3 }, now: NOW }), null);
  // Without an anchor the same episode is simply still to do, even in the same millisecond.
  assert.equal(start(rows, { from: { season: 1, episode: 3 } }).homeRewatch?.completedCount, 0);
});

test("only a caught-up series or anime is offered a place on Home", () => {
  const ready = { mediaType: "tv", status: "watching", remainingEpisodes: 0, active: false };
  assert.ok(canShowRewatchOnHome(ready));
  assert.ok(canShowRewatchOnHome({ ...ready, mediaType: "anime", status: "completed", active: undefined }));
  for (const change of [{ mediaType: "movie" }, { status: "paused" }, { status: "dropped" }, { status: "plan_to_watch" },
    { remainingEpisodes: 1 }, { remainingEpisodes: null }, { active: true }]) {
    assert.equal(canShowRewatchOnHome({ ...ready, ...change }), false, JSON.stringify(change));
  }
});

test("the same rewatch reads the same whatever order the database gives its fields in", () => {
  const run = start(season(1, 3), { from: { season: 1, episode: 2 } });
  const shuffled = Object.fromEntries(Object.entries(run.homeRewatch!).reverse()) as typeof run.homeRewatch;
  assert.ok(sameHomeRewatch(run, { ...run, homeRewatch: shuffled }));
  assert.ok(sameHomeRewatch({}, settleHomeRewatch(undefined, [], NOW)));
  assert.equal(sameHomeRewatch(run, {}), false);
});

test("the page knows what is done, what was skipped and when it can be finished early", () => {
  const rows = [...season(1, 3), ...season(2, 2)];
  const plan = start(rows);
  const read = () => {
    const progress = measureRewatch(plan.homeRewatch!, rows)!;
    return readRewatchRun({ ...progress, startedAt: NOW, passNumber: 2, nextEpisode: progress.nextEpisode ?? null, targetRanges: plan.homeRewatch!.targetRanges });
  };
  watchAgain(rows, 1, 1, NOW + 1);
  let run = read();
  assert.equal(run.states.get("1:1"), "done");
  assert.equal(run.states.get("1:2"), "pending");
  assert.equal(run.states.get("3:1"), undefined);
  assert.deepEqual(skippedInRewatch(run, { season: 1, episode: 2 }), []);
  assert.deepEqual(skippedInRewatch(run, { season: 2, episode: 1 }), [{ season: 1, episode: 2 }, { season: 1, episode: 3 }]);
  assert.deepEqual(run.seasons.get(1), { done: 1, total: 3 });
  assert.equal(run.canFinish, false);
  watchAgain(rows, 2, 2, NOW + 2);
  run = read();
  assert.equal(run.canFinish, true);
});

test("the number of episodes on offer follows what is loaded and what is not", () => {
  const seasons = [
    { season: 0, watchedCount: 4 },
    { season: 1, keys: ["1:1", "1:2", "1:3", "1:4"], watchedCount: 4, maxEpisode: 3 },
    { season: 2, watchedCount: 8 },
  ];
  const excluded = new Set(["1:2"]);
  assert.equal(countRewatchScope({ from: { season: 1, episode: 1 }, seasons, excluded }), 10);
  assert.equal(countRewatchScope({ from: { season: 1, episode: 3 }, seasons, excluded }), 9);
  assert.equal(countRewatchScope({ from: { season: 2, episode: 1 }, seasons, excluded }), 8);
});

test("the rail keeps to seasons next to each other", () => {
  const loaded = (seasonNumber: number, here = true) => ({ seasonNumber, episodes: here ? [] : undefined });
  const seasons = [loaded(0), loaded(1), loaded(2), loaded(3, false), loaded(4)];
  assert.deepEqual(seasonsAround(seasons, 2)?.map((entry) => entry.seasonNumber), [1, 2]);
  assert.deepEqual(seasonsAround(seasons, 4)?.map((entry) => entry.seasonNumber), [4]);
  assert.equal(seasonsAround(seasons, 3), null);
  assert.equal(seasonsAround(seasons, 9), null);
});

test("passes are named in words", () => {
  assert.deepEqual([null, 1, 2, 3, 4, 11, 12, 13, 21, 22].map(rewatchPassLabel), [
    "Rewatching", "Rewatching", "2nd watch", "3rd watch", "4th watch", "11th watch", "12th watch", "13th watch", "21st watch", "22nd watch",
  ]);
});
