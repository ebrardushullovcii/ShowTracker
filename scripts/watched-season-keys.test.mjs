import test from "node:test";
import assert from "node:assert/strict";
import { getWatchedEpisodesForSeason, getWatchedEpisodesForSeasons } from "../convex/shows.ts";
import { database } from "./convex-test-db.mjs";

const signedIn = (userId) => ({ getUserIdentity: async () => ({ subject: `${userId}|session` }) });
const title = { tmdbId: 1416 };

/** A viewer twenty seasons into a series, with what years of use leave in the rows. */
function longRunning() {
  let created = 0;
  const row = (userId, season, episode, extra = {}) => ({
    _id: `w${created}`, _creationTime: created++, userId, showId: "s", season, episode, watchedAt: 1000 + created, runtime: 42, watchCount: 1, ...extra,
  });
  const watched = [];
  for (let season = 1; season <= 20; season++) {
    for (let episode = 1; episode <= (season === 20 ? 2 : 22); episode++) watched.push(row("u", season, episode));
  }
  watched.push(
    row("u", 0, 3), row("u", 0, 1),                 // specials, out of order
    row("u", 7, 9, { watchCount: 3 }),              // the same episode stored twice
    row("u", 12, 40),                               // past the end of its season
    row("u", 2.5, 1),                               // a season number no provider has
    row("other", 3, 1), row("other", 25, 1),        // somebody else's
    { ...row("u", 3, 1), showId: "another" },       // another show's
  );
  const instance = database({
    users: [{ _id: "u" }, { _id: "other" }, { _id: "new" }],
    shows: [
      { _id: "s", _creationTime: 1, title: "Long running", mediaType: "tv", tmdbId: 1416, totalSeasons: 20, lastUpdated: 1 },
      { _id: "another", _creationTime: 2, title: "Another", mediaType: "tv", tmdbId: 7, lastUpdated: 1 },
    ],
    userShows: [{ _id: "us", _creationTime: 1, userId: "u", showId: "s", status: "watching", mediaType: "tv", addedAt: 1 }],
    watchedEpisodes: watched,
  });
  return { instance, ctx: { ...instance, auth: signedIn("u") } };
}

function counted(instance) {
  for (const counter of [instance.reads, instance.bytes]) for (const key of Object.keys(counter)) delete counter[key];
  return () => Object.values(instance.reads).reduce((sum, value) => sum + value, 0);
}

/** The answer as it was put together before: one question per season. */
async function oneByOne(ctx, lookup, seasons) {
  const answer = [];
  for (const season of seasons) answer.push({ season, keys: await getWatchedEpisodesForSeason._handler(ctx, { ...lookup, season }) });
  return answer;
}

test("the seasons of a show asked for together are what they are asked for one by one", async () => {
  const { instance, ctx } = longRunning();
  const questions = [
    Array.from({ length: 19 }, (_, index) => index + 1),
    [20], [0], [7, 12], [2.5, 3], [21, 99, -1], [],
    [5, 5, 4, 5],
    Array.from({ length: 50 }, (_, index) => index),
  ];
  for (const seasons of questions) {
    const together = await getWatchedEpisodesForSeasons._handler(ctx, { ...title, seasons });
    assert.deepEqual(together, await oneByOne(ctx, title, [...new Set(seasons)]), `seasons ${seasons}`);
  }
  // What is in them, spelled out once: order, the episode stored twice, the special, nobody else's rows.
  const [seven, specials, three] = await getWatchedEpisodesForSeasons._handler(ctx, { ...title, seasons: [7, 0, 3] });
  assert.equal(seven.keys.length, 23);
  assert.deepEqual(seven.keys.slice(7, 11), ["7:8", "7:9", "7:9", "7:10"]);
  assert.deepEqual(specials, { season: 0, keys: ["0:1", "0:3"] });
  assert.equal(three.keys.length, 22);

  // The first tick in season 20 asked about nineteen seasons. Each question read the account and the show again.
  const read = counted(instance);
  await oneByOne(ctx, title, questions[0]);
  const before = read();
  const again = counted(instance);
  await getWatchedEpisodesForSeasons._handler(ctx, { ...title, seasons: questions[0] });
  const after = again();
  assert.equal(before, 19 * 2 + 19 * 22 + 2);
  assert.equal(after, 2 + 19 * 22 + 2);
});

test("an unknown title, no title, another viewer, nobody and too many seasons", async () => {
  const { ctx } = longRunning();
  const empty = (seasons) => seasons.map((season) => ({ season, keys: [] }));
  for (const lookup of [{ tmdbId: 404 }, {}, { mediaType: "tv" }]) {
    assert.deepEqual(await getWatchedEpisodesForSeasons._handler(ctx, { ...lookup, seasons: [1, 2] }), empty([1, 2]));
    assert.deepEqual(await oneByOne(ctx, lookup, [1, 2]), empty([1, 2]));
  }
  // Rows of a title that is not in the library are still that viewer's rows, as before.
  const other = { ...ctx, auth: signedIn("other") };
  assert.deepEqual(await getWatchedEpisodesForSeasons._handler(other, { ...title, seasons: [3, 25, 1] }), [
    { season: 3, keys: ["3:1"] }, { season: 25, keys: ["25:1"] }, { season: 1, keys: [] },
  ]);
  assert.deepEqual(await getWatchedEpisodesForSeasons._handler({ ...ctx, auth: signedIn("new") }, { ...title, seasons: [1] }), empty([1]));

  await assert.rejects(getWatchedEpisodesForSeasons._handler({ ...ctx, auth: { getUserIdentity: async () => null } }, { ...title, seasons: [1] }));
  const tooMany = Array.from({ length: 51 }, (_, index) => index);
  await assert.rejects(getWatchedEpisodesForSeasons._handler(ctx, { ...title, seasons: tooMany }), /at most 50 seasons/);
  // Fifty-one names for fifty seasons are fifty seasons.
  assert.equal((await getWatchedEpisodesForSeasons._handler(ctx, { ...title, seasons: [...tooMany.slice(0, 50), 3] })).length, 50);
});
