import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initDb, upsertLibraryItem, reconcile, recordAppliedBatch } from "./schedule-confidence.mjs";
import * as shared from "./shared-catalogue.mjs";
import { captureRun } from "./catalogue-capture.mjs";
import { streamingAt, streamingFixture } from "./streaming-finale-fixture.mjs";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
const day = 86400000;
const date = "2027-01-14";
const at = Date.parse("2027-01-15T01:00:00Z");

test("the Friday streaming finale takes one schedule slot before the Sunday broadcast", async t => {
  const { run } = streamingFixture(t);
  const before = await run(streamingAt - 4 * day);
  assert.equal(before.releasedEpisodes, 19);
  assert.equal(before.timedReleaseAt, undefined);
  assert.equal(before.nextScheduled.airTimestamp, streamingAt);
  assert.deepEqual(before.upcomingEpisodes.map(e => e.episodeNumber), [10]);
  assert.equal(new Date(streamingAt).toLocaleString("en-GB", { timeZone: "Europe/Belgrade", hour: "2-digit",
    minute: "2-digit" }), "09:00");
  const midnight = await run(Date.parse("2027-01-01T00:22Z"));
  assert.equal(midnight.releasedEpisodes, 19);
  assert.equal(midnight.timedReleaseAt, streamingAt);
  assert.equal(midnight.nextScheduled.airTimestamp, streamingAt);
  const after = await run(streamingAt);
  assert.equal(after.releasedEpisodes, 20);
  assert.equal(after.latestReleased.airTimestamp, streamingAt);
  assert.equal(after.timedReleaseAt, undefined);
  assert.equal(after.nextScheduled, undefined);
  assert.deepEqual(after.upcomingEpisodes, []);
  const later = await run(streamingAt + 2 * day, 20);
  if (later) {
    assert.equal(later.releasedEpisodes, 20);
    assert.equal(later.latestReleased.airTimestamp, streamingAt);
    assert.equal(later.nextScheduled, undefined);
  }
});

test("the Friday streaming clock accepts a corrected TMDB Friday but does not invent evidence in an outage", async t => {
  const { maze, season, run } = streamingFixture(t);
  maze.unavailable = true;
  const missing = await run(streamingAt - 8 * 3600000);
  assert.notEqual(missing?.timedReleaseAt, streamingAt);
  maze.unavailable = false;
  season.episodes[9].air_date = "2027-01-01";
  assert.equal((await run(streamingAt - 6 * 3600000)).timedReleaseAt, streamingAt);
  season.episodes[9].air_date = "2027-01-03";
  maze.unavailable = true;
  assert.equal(await run(streamingAt + day, 20), undefined);
  maze.unavailable = false;
  const recovered = await run(streamingAt + day + 1000, 20);
  assert.equal(recovered.releasedEpisodes, 20);
  assert.equal(recovered.latestReleased.airTimestamp, streamingAt);
});

for (const failure of ["empty", "truncated", "both empty", "revised hour", "later week",
  "nine primary episodes", "primary missing date", "nineteen with a missing prior episode", "nineteen with a duplicate",
  "full list missing date", "full list missing finale date", "full list duplicate", "malformed prior clock", "special in regular history"]) {
  test("published streaming facts survive a provider failure, " + failure, async t => {
    const { season, maze, run } = streamingFixture(t);
    let when = streamingAt;
    if (failure === "revised hour") {
      Object.assign(maze[19], { airtime: "06:00", airstamp: "2027-01-01T11:00:00Z" });
      when = Date.parse(maze[19].airstamp);
    } else if (failure === "later week") {
      season.episodes[9].air_date = "2027-01-10";
      Object.assign(maze[19], { airdate: "2027-01-08", airstamp: "2027-01-08T12:00:00Z" });
      when = Date.parse(maze[19].airstamp);
    }
    await run(when - 2 * 3600000);
    const published = await run(when);
    assert.equal(published.releasedEpisodes, 20);
    assert.equal(published.latestReleased.airTimestamp, when);
    if (failure === "empty" || failure === "both empty") maze.splice(0);
    else if (failure === "truncated") maze.splice(3);
    else if (failure === "nine primary episodes") season.episodes.splice(9);
    else if (failure === "primary missing date") season.episodes[9] = { ...season.episodes[9], air_date: null };
    else if (failure === "nineteen with a missing prior episode") maze.splice(1, 1);
    else if (failure === "nineteen with a duplicate") {
      maze.pop();
      maze[4] = { ...maze[3] };
    }
    else if (failure === "full list missing date") maze[1].airdate = null;
    else if (failure === "full list missing finale date") maze[19].airdate = null;
    else if (failure === "full list duplicate") maze[4] = { ...maze[3] };
    else if (failure === "malformed prior clock") maze[1].airstamp = "invalid";
    else if (failure === "special in regular history") maze[2].type = "significant_special";
    else maze.unavailable = true;
    if (!maze.unavailable) maze.incomplete = true;
    if (failure === "both empty") season.episodes.splice(0);
    const next = await run(when + 17 * 3600000, 20, [20,19]);
    assert.equal(next, undefined, "neither withdraw nor rewrite the published clock");
  });
}

for (const bad of ["undated", "bad clock", "missing number", "special", "invalid ID"]) {
  test("a malformed later season cannot bypass the published-finale guard, " + bad, async t => {
    const { maze, run } = streamingFixture(t);
    assert.equal((await run(streamingAt)).releasedEpisodes, 20);
    const later = { id: 45555, season: 3, number: 1, name: "Episode 1", type: "regular",
      airdate: "2032-03-10", airtime: "12:00", airstamp: "2032-03-10T17:00:00Z" };
    if (bad === "undated") later.airdate = null;
    if (bad === "bad clock") later.airstamp = "invalid";
    if (bad === "missing number") later.number = null;
    if (bad === "special") later.type = "significant_special";
    if (bad === "invalid ID") later.id = -1;
    maze.splice(0, 2, later);
    maze.incomplete = true;
    const revised = await run(streamingAt + 17 * 3600000, 20, [20,19]);
    assert.equal(revised, undefined);
  });
}

for (const source of ["TVMaze", "both", "prior date", "truncated", "unavailable"]) {
  test("a cached Friday listing cannot self-publish after " + source + " loses a date", async t => {
    const { maze, season, run } = streamingFixture(t);
    const nightly = Date.parse("2027-01-01T00:42:00Z");
    const initial = await run(nightly - 2 * day, 19, [19]);
    assert.equal(initial.nextScheduled.airTimestamp, streamingAt);
    if (source === "TVMaze" || source === "both") maze[19].airdate = null;
    if (source === "both") season.episodes[9].air_date = null;
    if (source === "prior date") maze[1].airdate = null;
    if (source === "truncated") maze.splice(3);
    if (source === "unavailable") maze.unavailable = true;
    maze.incomplete = source !== "TVMaze";
    for (const now of [nightly, nightly + day]) {
      const next = await run(now, 19, [19]);
      if (!next && now !== nightly) continue;
      assert.equal(next.releasedEpisodes, 19);
      assert.equal(next.timedReleaseAt, undefined);
      assert.ok(!next.nextScheduled || next.nextScheduled.airDate === "2027-01-03");
      if (now === nightly) assert.ok(next.scheduleCacheProviderPrunes.some(p => p.providerShowId === "tvmaze:78665" &&
        p.episodes.some(e => e.seasonNumber === 2 && e.episodeNumber === 10)));
    }
  });
}

for (const issue of ["TMDB offline", "TMDB blank date", "both offline"]) {
  test("a primary failure preserves the calendar and still checks the stream, " + issue, async t => {
    const { maze, season, details, run } = streamingFixture(t);
    const nightly = Date.parse("2027-01-01T00:42:00Z");
    const initial = await run(nightly - 2 * day, 19, [19]);
    assert.equal(initial.nextScheduled.airTimestamp, streamingAt);
    if (issue === "TMDB blank date") {
      season.episodes[9].air_date = null;
      season.incomplete = true;
    } else details.unavailable = true;
    if (issue === "both offline") maze.unavailable = true;
    // Neither create a timer on fresh single-source evidence nor erase the stored listing.
    assert.equal(await run(nightly, 19, [19]), undefined);
    // A manual retry after the approved time must not move the episode
    // back to the provider's noon placeholder while TMDB is unavailable.
    for (const elapsed of [0, 3600000, 4 * 3600000 - 1]) {
      assert.equal(await run(streamingAt + elapsed, 19, [19]), undefined);
    }
    const after = await run(nightly + day, 19, [19]);
    if (issue === "both offline") assert.equal(after, undefined);
    else {
      assert.equal(after.releasedEpisodes, 20);
      assert.equal(after.latestReleased.episodeNumber, 10);
      assert.equal(after.latestReleased.airTimestamp, streamingAt, "retain the previously verified clock");
    }
  });
}

for (const lagging of ["2027-01-01", "2027-01-03"]) {
  for (const viewers of [[19], [19,18], [18,19]]) {
    test("a primary outage never advances the accepted January 10 day to " + lagging + " for " + viewers, async t => {
      const { maze, details, season, run } = streamingFixture(t);
      const nightly = Date.parse("2027-01-01T00:42Z");
      season.episodes[9].air_date = "2027-01-10";
      Object.assign(maze[19], { airdate: lagging, airstamp: lagging + "T12:00:00Z" });
      const accepted = await run(nightly - 2 * day, 19, viewers);
      assert.equal(accepted.nextScheduled.airDate, "2027-01-10");
      details.unavailable = true;
      for (const now of [nightly, streamingAt + 3600000, nightly + day, nightly + 3 * day]) {
        assert.equal(await run(now, 19, viewers), undefined);
      }
    });
  }
}

test("a dated later move during a primary outage can only postpone the old clock", async t => {
  const { maze, details, run } = streamingFixture(t);
  const nightly = Date.parse("2027-01-01T00:42Z");
  assert.equal((await run(nightly - day, 19, [19])).nextScheduled.airTimestamp, streamingAt);
  details.unavailable = true;
  Object.assign(maze[19], { airdate: "2027-01-08", airstamp: "2027-01-08T12:00:00Z" });
  const later = await run(nightly, 19, [19]);
  assert.equal(later.releasedEpisodes, 19);
  assert.equal(later.nextScheduled.airDate, "2027-01-08T12:00:00Z");
  assert.equal(later.timedReleaseAt, undefined);
  assert.equal(await run(nightly + day, 19, [19]), undefined);
});

test("withdrawn fallback dates are also pruned under the calendar's TVMaze key", async t => {
  const { maze, season, run } = streamingFixture(t);
  const nightly = Date.parse("2027-01-01T00:42Z");
  await run(nightly - 2 * day, 19, [19,18]);
  maze[19].airdate = null;
  maze[19].airstamp = null;
  const fallback = await run(nightly, 19, [19,18]);
  assert.equal(fallback.nextScheduled.airDate, "2027-01-03");
  season.episodes[9].air_date = null;
  season.incomplete = true;
  const removed = await run(nightly + day, 19, [19,18]);
  assert.equal(removed.releasedEpisodes, 19);
  assert.equal(removed.nextScheduled, undefined);
  for (const id of ["tvmaze:78665", "tmdb:tv:259909"]) {
    assert.ok(removed.scheduleCacheProviderPrunes.some(p => p.providerShowId === id &&
      p.episodes.some(e => e.seasonNumber === 2 && e.episodeNumber === 10 && e.airDate === "2027-01-03")));
  }
});

for (const viewers of [[18,19], [19,18]]) {
  test("primary outage retains the same clock across viewer order " + viewers, async t => {
    const { details, run } = streamingFixture(t);
    const nightly = Date.parse("2027-01-01T00:42Z");
    assert.equal((await run(nightly - 2 * day, 19, viewers)).nextScheduled.airTimestamp, streamingAt);
    details.unavailable = true;
    assert.equal(await run(nightly, 19, viewers), undefined);
    const after = await run(nightly + day, 19, viewers);
    assert.equal(after.latestReleased.airTimestamp, streamingAt);
    assert.equal(after.releasedEpisodes, 20);
    assert.equal(after.nextScheduled, undefined);
  });
}

for (const extra of ["undated", "special", "invalid number", "invalid clock"]) {
  test("an appended S3 placeholder leaves the complete stream intact, " + extra, async t => {
    const { maze, run } = streamingFixture(t);
    const e = { id: 45555, season: 3, number: 1, name: "Episode 1", type: "regular",
      airdate: "2032-03-10", airstamp: "2032-03-10T17:00:00Z" };
    if (extra === "undated") e.airdate = null;
    if (extra === "special") e.type = "significant_special";
    if (extra === "invalid number") e.number = 0;
    if (extra === "invalid clock") e.airstamp = "bad";
    maze.push(e);
    const before = await run(streamingAt - 7 * 3600000);
    assert.equal(before.timedReleaseAt, streamingAt);
    assert.equal(before.upcomingEpisodes.length, 1);
    assert.equal((await run(streamingAt)).releasedEpisodes, 20);
    const after = await run(streamingAt + 17 * 3600000, 20, [20,19]);
    if (after) {
      assert.equal(after.releasedEpisodes, 20);
      assert.equal(after.latestReleased.airTimestamp, streamingAt);
    }
  });
}

test("the separate season response can move to Friday before the series summary", async t => {
  const { season, details, run } = streamingFixture(t);
  details.next_episode_to_air = { ...details.next_episode_to_air };
  season.episodes[9].air_date = "2027-01-01";
  assert.equal(details.next_episode_to_air.air_date, "2027-01-03");
  const before = await run(streamingAt - 7 * 3600000);
  assert.equal(before.timedReleaseAt, streamingAt);
  assert.equal((await run(streamingAt)).releasedEpisodes, 20);
});

test("an editorial title change cannot retract an already released stream", async t => {
  const { season, maze, run } = streamingFixture(t);
  assert.equal((await run(streamingAt)).releasedEpisodes, 20);
  season.episodes[9].name += " (Finale)";
  maze[19].name = "NOW YOU SEE ME!";
  const later = await run(streamingAt + 17 * 3600000, 20, [20,19]);
  if (later) {
    assert.equal(later.releasedEpisodes, 20);
    assert.equal(later.latestReleased.airTimestamp, streamingAt);
    assert.equal(later.nextScheduled, undefined);
  }
  assert.equal((await run(streamingAt - 3600000, 19)).timedReleaseAt, streamingAt);
});

for (const [date, broadcast, stamp] of [
  ["2027-01-01", "2027-01-03", "2027-01-01T11:00:00Z"],
  ["2027-01-08", "2027-01-10", "2027-01-08T12:00:00Z"],
]) {
  test("a revised Friday listing beats the Sunday broadcast once out, " + date, async t => {
    const { season, maze, run } = streamingFixture(t);
    season.episodes[9].air_date = broadcast;
    Object.assign(maze[19], { airdate: date, airtime: date.endsWith("01") ? "06:00" : "", airstamp: stamp });
    const at = Date.parse(stamp);
    if (date.endsWith("01")) {
      const before = await run(streamingAt - 3600000);
      assert.equal(before.releasedEpisodes, 19);
      assert.equal(before.timedReleaseAt, at);
      assert.equal(before.streamingBroadcastDay, broadcast);
    }
    const after = await run(at + 13 * 3600000, 20, [20,19]);
    assert.equal(after.releasedEpisodes, 20);
    assert.equal(after.latestReleased.airTimestamp, at);
    assert.equal(after.streamingBroadcastDay, broadcast);
    assert.equal(after.nextScheduled, undefined);
  });
}

for (const stamp of ["2027-01-03T12:00:00Z", "2027-01-04T02:00:00Z"]) {
  test("Sunday replacement keeps its clock before local midnight even outside the timer window, " + stamp, async t => {
    const { maze, run } = streamingFixture(t);
    Object.assign(maze[19], { airdate: "2027-01-03", airtime: stamp.endsWith("02:00:00Z") ? "21:00" : "", airstamp: stamp });
    const first = await run(Date.parse("2027-01-02T00:15Z"), 20, [20,19]);
    assert.equal(first.releasedEpisodes, 19);
    assert.equal(first.timedReleaseAt, undefined);
    assert.equal(first.nextScheduled.airTimestamp, Date.parse(stamp));
    assert.equal(first.verifiedFinaleClock, true);
    const armed = await run(Date.parse(stamp) - 5 * 3600000);
    assert.equal(armed.timedReleaseAt, Date.parse(stamp));
  });
}

test("the old finale exception steps aside for a later season when the primary still lists only two", async t => {
  const { maze, run } = streamingFixture(t);
  const at = Date.parse("2032-03-10T17:00Z");
  maze.push({ id: 555, name: "A New Chapter", season: 3, number: 1, airdate: "2032-03-10",
    airtime: "12:00", airstamp: new Date(at).toISOString() });
  const before = await run(at - 5 * 3600000, 20, [20,19]);
  assert.equal(before.nextScheduled.seasonNumber, 3);
  assert.equal(before.nextScheduled.airTimestamp, at);
  const after = await run(at + 3600000, 20, [20]);
  assert.equal(after.releasedEpisodes, 21);
  assert.equal(after.latestReleased.seasonNumber, 3);
});

for (const [reason, change] of [
  ["moved streaming day", ({ maze }) => { maze[19].airdate = "2027-01-08"; maze[19].airstamp = "2027-01-08T12:00:00Z"; }],
  ["new explicit time", ({ maze }) => { maze[19].airtime = "12:00"; }],
  ["removed listing", ({ maze }) => { maze.pop(); }],
  ["renumbered stream", ({ maze }) => { maze[19].id++; }],
  ["different story", ({ maze }) => { maze[19].name = "Another title"; }],
  ["ambiguous times", ({ maze }) => { maze.push({ ...maze[19], airstamp: "2027-01-01T17:00:00Z" }); }],
  ["changed primary date", ({ season }) => { season.episodes[9].air_date = "2027-01-10"; }],
  ["changed primary episode", ({ season }) => { season.episodes[9].id++; }],
  ["a later date only on the series summary", ({ details }) => {
    details.next_episode_to_air = { ...details.next_episode_to_air, air_date: "2027-01-10" };
  }],
  ["a conflicting identity on the series summary", ({ details }) => {
    details.last_episode_to_air = { ...details.next_episode_to_air, id: 777 };
  }],
  ["duplicate instead of a previous episode", ({ maze }) => { maze[4] = { ...maze[3] }; }],
  ["special replacing a regular episode", ({ maze }) => { maze[0].type = "significant_special"; }],
  ["a second unaired episode in the season", ({ season }) => { season.episodes[7].air_date = "2027-01-09"; }],
  ["different season", ({ season }) => { season.id++; }],
  ["changed IMDb ID", ({ details }) => { details.external_ids.imdb_id = "tt22222222"; }],
]) {
  test("the next import retires the Friday streaming override for " + reason, async t => {
    const input = streamingFixture(t);
    assert.equal((await input.run(streamingAt - 3600000)).timedReleaseAt, streamingAt);
    change(input);
    if (reason === "duplicate instead of a previous episode" || reason === "special replacing a regular episode" ||
        reason === "ambiguous times") {
      input.maze.incomplete = true;
    }
    const revised = await input.run(streamingAt - 1800000);
    assert.ok(revised, "the prior timer must be superseded");
    assert.notEqual(revised.timedReleaseAt, streamingAt);
    assert.notEqual(revised.nextScheduled?.airTimestamp, streamingAt);
  });
}

for (const counts of [[20, 19, 18, 0], [0, 18, 19, 20]]) {
  for (const [time, stamp] of [["", "2027-01-03T12:00:00Z"], ["21:00", "2027-01-04T02:00:00Z"]]) {
    test("Sunday clock first discovered after 20/20 cannot be pinned, " + stamp + " first " + counts[0], async t => {
      const { maze, run } = streamingFixture(t);
      const before = await run(streamingAt + 17 * 3600000, 20, counts);
      assert.equal(before.latestReleased.airTimestamp, streamingAt);
      Object.assign(maze[19], { airdate: "2027-01-03", airtime: time, airstamp: stamp });
      const now = Date.parse("2027-01-03T00:42Z");
      const at = Date.parse(stamp);
      const revised = await run(now, 20, counts);
      assert.equal(revised.releasedEpisodes, 19);
      assert.equal(revised.latestReleased, undefined);
      assert.deepEqual(revised.upcomingEpisodes.map(e => e.airTimestamp), [at]);
      assert.equal(revised.timedReleaseAt, at - now <= day ? at : undefined);
      if (at - now > day) {
        const armed = await run(now + day, 19, counts.map(n => Math.min(n, 19)));
        assert.equal(armed.releasedEpisodes, 19);
        assert.equal(armed.timedReleaseAt, at);
      }
      const after = await run(at, 19, counts.map(n => Math.min(n, 19)));
      assert.equal(after.releasedEpisodes, 20);
      assert.equal(after.latestReleased.airTimestamp, at);
      assert.equal(after.timedReleaseAt, undefined);
    });
  }

  test("a Friday withdrawal first seen after Sunday moves both viewers to the new day, first " + counts[0], async t => {
    const { maze, season, details, run } = streamingFixture(t);
    assert.equal((await run(streamingAt)).releasedEpisodes, 20);
    const next = "2027-01-08";
    maze[19].airdate = next;
    maze[19].airstamp = next + "T12:00:00Z";
    season.episodes[9].air_date = next;
    details.next_episode_to_air = season.episodes[9];
    const moved = await run(Date.parse("2027-01-03T00:42Z"), 20, counts);
    assert.equal(moved.releasedEpisodes, 19);
    assert.equal(moved.timedReleaseAt, undefined);
    assert.equal(moved.latestReleased, undefined);
    assert.deepEqual(moved.upcomingEpisodes.map(e => e.airDate), [next]);
    const later = await run(Date.parse("2027-01-09T00:42Z"), 19, counts);
    assert.equal(later.releasedEpisodes, 20);
  });

  test("a completed viewer cannot retain a withdrawn Friday slot for others, first viewer " + counts[0], async t => {
    const { maze, run } = streamingFixture(t);
    assert.equal((await run(streamingAt - 3600000)).timedReleaseAt, streamingAt);
    maze[19].airdate = "2027-01-08";
    maze[19].airstamp = "2027-01-08T12:00:00Z";
    const moved = await run(streamingAt + 17 * 3600000, 20, counts);
    assert.equal(moved.releasedEpisodes, 19);
    assert.equal(moved.timedReleaseAt, undefined);
    assert.deepEqual(moved.upcomingEpisodes.map(e => e.airDate), ["2027-01-03"]);
    assert.equal(moved.nextScheduled.airDate, "2027-01-03");
    assert.equal(moved.latestReleased, undefined);
  });
}

function broadcast(t, { extra = 0, missing = 0, stale = false, premiere = false,
  title = "Episode 1", scheduled = "Episode 1", status = "watching", lifecycle = "returning" } = {}) {
  const db = new DatabaseSync(":memory:");
  initDb(db);
  t.after(() => db.close());
  const past = [1, 2, 3].map(n => ({ name: "Chapter " + n, season_number: 1, episode_number: n,
    air_date: "2026-01-0" + n }));
  const season = (premiere ? [1] : [1, 2]).map(n => ({ season_number: 2, episode_number: n,
    name: n === 1 ? title : "Episode 2", air_date: n === 1 ? date : "2027-01-21" }));
  const maze = [...past.slice(missing), ...season].map(e => ({
    season: e.season_number, number: e.episode_number,
    name: e.season_number === 2 ? scheduled : e.name,
    airdate: e.air_date, airstamp: new Date(Date.parse(e.air_date) + 25 * 3600000).toISOString(),
  }));
  if (extra) maze.unshift({ ...maze[0], number: 4, name: "Special" });
  const details = { name: "Weekly", external_ids: { imdb_id: "tt1234" },
    number_of_episodes: stale || premiere ? 3 : 5, last_episode_to_air: past.at(-1),
    seasons: [{ season_number: 1, episode_count: 3 }] };
  if (!premiere) {
    details.next_episode_to_air = season[0];
    details.seasons.push({ season_number: 2, episode_count: 2 });
  }
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes")) return Response.json(maze);
    if (path.endsWith("/season/1")) return Response.json({ season_number: 1, episodes: past });
    if (path.endsWith("/season/2")) return Response.json({ season_number: 2, episodes: season });
    assert.ok(path.endsWith("/tv/123"));
    return Response.json(details);
  });
  let clock, applied;
  t.mock.method(Date, "now", () => clock);
  async function run(time, prior = 3) {
    clock = time;
    for (const n of [Math.min(3, prior), 1]) {
      const total = stale ? Math.max(4, prior) : premiere ? prior : 5;
      upsertLibraryItem(db, { showId: "weekly", title: "Weekly", userId: n > 1 ? "watching" : "paused", mediaType: "tv",
        tmdbId: 123, tvmazeId: 456, imdbId: "tt1234", status: n > 1 ? status : "paused",
        watchedEpisodesCount: n, remainingEpisodes: prior - n, totalEpisodes: total, showStatus: lifecycle,
        showVersion: JSON.stringify([1, prior, total, 2, lifecycle, null, "tv", 123, null, 456, null, null, "tt1234"]) });
    }
    const result = await reconcile(db, { nowMs: clock, fetchProviders: true, capture: captureRun(), shared });
    assert.equal(result.realProviderErrors, 0);
    const pending = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(row => JSON.parse(row.payload_json));
    assert.ok(pending.length <= 1);
    recordAppliedBatch(db, pending, {});
    if (pending.length) applied = pending[0];
    return applied;
  }
  return { run, maze, season, details, past };
}

for (const lifecycle of ["ended", "canceled", "cancelled"]) {
  test("a verified return after five years waits for airtime despite status " + lifecycle, async t => {
    const { run, details, past, maze } = broadcast(t, { lifecycle });
    Object.assign(details, { id: 123, status: "Returning Series" });
    for (const [i, episode] of past.entries()) {
      episode.air_date = episode.air_date.replace("2026", "2021");
      maze[i].airdate = episode.air_date;
      maze[i].airstamp = maze[i].airstamp.replace("2026", "2021");
    }
    for (const time of [at - day - 1200000, at - 1]) {
      const delta = await run(time);
      assert.equal(delta.releasedEpisodes, 3);
      assert.equal(delta.nextScheduled.airTimestamp, at);
      assert.equal(delta.timedReleaseAt, time < at - day ? undefined : at);
    }
    const aired = await run(at);
    assert.equal(aired.releasedEpisodes, 4);
    assert.equal(aired.latestReleased.airTimestamp, at);
  });
}

for (const [name, opts] of [
  ["TBA with a lagging series total and missing historical episode", { missing: 1, stale: true, scheduled: "TBA" }],
  ["named premiere with an extra historical episode", { extra: 1, title: "Acts of Crime" }],
  ["two generic names", {}],
]) {
  test("local broadcast date matches across midnight: " + name, async t => {
    const { run } = broadcast(t, opts);
    const future = await run(at - 3 * day);
    assert.equal(future.nextScheduled.airTimestamp, at);
    assert.equal(future.upcomingEpisodes[1].airTimestamp, at + 7 * day);
    for (const time of [at - day - 1200000, at - 1200000, at - 1]) {
      const before = await run(time);
      assert.equal(before.releasedEpisodes, 3);
      assert.equal(before.nextScheduled.airTimestamp, at);
      if (time > at - day) assert.equal(before.timedReleaseAt, at);
    }
    for (const hours of [0, 24, 48, 120]) {
      const aired = await run(at + hours * 3600000, hours ? 4 : 3);
      assert.equal(aired.releasedEpisodes, 4);
      assert.equal(aired.latestReleased.airTimestamp, at);
      assert.equal(aired.nextScheduled.airTimestamp, at + 7 * day);
      assert.equal(aired.timedReleaseAt, undefined);
    }
    const next = await run(at + 7 * day - 1200000, 4);
    assert.equal(next.timedReleaseAt, at + 7 * day);
    assert.equal(next.releasedEpisodes, 4);
    assert.equal((await run(at + 7 * day, 4)).releasedEpisodes, 5);
  });
}

test("a still-unwatched release cannot age out before the next listing", async t => {
  const { run, season, maze } = broadcast(t, { extra: 1, title: "Acts of Crime" });
  season[1].air_date = null;
  maze.pop();
  assert.equal((await run(at - 1200000)).timedReleaseAt, at);
  for (const days of [1, 6, 8, 20]) {
    const result = await run(at + days * day, 4);
    assert.equal(result.releasedEpisodes, 4);
    assert.equal(result.latestReleased.airTimestamp, at);
  }
});

test("a known premiere survives a late canonical season without crediting undated watches", async t => {
  const db = new DatabaseSync(":memory:");
  initDb(db);
  t.after(() => db.close());
  const instant = Date.parse("2027-01-16T12:00:00Z");
  const past = Array.from({ length: 13 }, (_, i) => ({ season_number: 1, episode_number: i + 1,
    air_date: "2025-08-" + String(i + 1).padStart(2, "0"), name: "Chapter " + i }));
  const maze = past.map(e => ({ season: 1, number: e.episode_number, airdate: e.air_date, name: e.name }));
  const premiere = { season: 2, number: 1, name: "Episode 1",
    airdate: "2027-01-16", airstamp: new Date(instant).toISOString() };
  maze.push(premiere);
  const details = { name: "Lord of Mysteries", external_ids: { imdb_id: "tt28618556" },
    number_of_episodes: 13, last_episode_to_air: past.at(-1), seasons: [{ season_number: 1, episode_count: 13 }] };
  let clock;
  t.mock.method(Date, "now", () => clock);
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes")) return Response.json(maze);
    if (path.endsWith("/season/1")) return Response.json({ season_number: 1, episodes: past });
    assert.ok(path.endsWith("/tv/232230"));
    return Response.json(details);
  });
  async function run(time, previous) {
    clock = time;
    upsertLibraryItem(db, { showId: "series", title: details.name, userId: "u", mediaType: "tv",
      tmdbId: 232230, tvmazeId: 70766, imdbId: "tt28618556", status: "watching",
      watchedEpisodesCount: 13, remainingEpisodes: previous - 13, totalEpisodes: previous, showStatus: "returning",
      showVersion: JSON.stringify([1, previous, previous, 1, "returning", null, "tv", 232230, null, 70766]) });
    await reconcile(db, { nowMs: time, fetchProviders: true, capture: captureRun(), shared });
    return JSON.parse(db.prepare("SELECT payload_json FROM convex_deltas").get().payload_json);
  }
  const before = await run(instant - 1200000, 13);
  assert.equal(before.releasedEpisodes, 13);
  assert.equal(before.timedReleaseAt, instant);
  assert.equal(before.totalEpisodes, 14);
  maze.push({ ...premiere, number: 2, name: "Episode 2", airdate: "2027-02-06",
    airstamp: "2027-02-06T12:00:00Z" });
  assert.equal((await run(instant - 1000, 13)).timedReleaseAt, instant);
  for (const days of [0, 2, 7, 14]) {
    const after = await run(instant + days * day, days ? 14 : 13);
    assert.equal(after.timedReleaseAt, undefined);
    assert.equal(after.releasedEpisodes, 14);
    assert.equal(after.latestReleased.airTimestamp, instant);
  }
  // An already published second episode must outlive the normal signal
  // window if TMDB still only knows about season one.
  const second = Date.parse(maze.at(-1).airstamp);
  const published = await run(second, 14);
  assert.equal(published.releasedEpisodes, 15);
  const later = await run(second + 3 * day, 15);
  assert.equal(later.releasedEpisodes, 15);
  assert.equal(later.totalEpisodes, 15);
  assert.equal(later.latestReleased.airTimestamp, second);
  premiere.airstamp = "2027-01-23T12:00:00Z";
  premiere.airdate = "2027-01-23";
  const moved = await run(instant + day, 13);
  assert.equal(moved.releasedEpisodes, 13);
  assert.equal(moved.timedReleaseAt, undefined);
});

for (const [reason, change] of [
  ["local dates disagree", e => { e.airdate = "2027-01-15"; }],
  ["timestamp lacks a time zone", e => { e.airstamp = "2027-01-15T01:00:00"; }],
  ["named titles disagree", e => { e.name = "A different story"; }],
  ["the episode number changes", e => { e.number = 50; }],
  ["a second premiere has the same time", (e, list) => { list.push({ ...e, number: 3 }); }],
]) {
  test("no broadcast override when " + reason, async t => {
    const { maze, run } = broadcast(t, { title: "The Return" });
    change(maze.find(e => e.season === 2 && e.number === 1), maze);
    const result = await run(at - 1200000);
    assert.notEqual(result.timedReleaseAt, at);
  });
}

test("Chicago crossover suffixes preserve the network time without weakening title checks", async t => {
  const { run } = broadcast(t, { title: "Hunted: Part 2 (II)", scheduled: "Hunted" });
  assert.equal((await run(at - 1200000)).timedReleaseAt, at);
});

for (const [reason, date] of [["undated", null], ["out of order", "2027-01-17"]]) {
  test("a prior " + reason + " episode cannot make a second nightly run count the same slot twice", async t => {
    const { run, past, maze } = broadcast(t);
    past[1].air_date = date;
    maze.splice(1, 1);
    const first = await run(at - day - 1200000, 2);
    assert.equal(first.releasedEpisodes, 2);
    const rerun = await run(at - 1200000, first.releasedEpisodes);
    assert.equal(rerun.releasedEpisodes, 2);
    assert.equal(rerun.timedReleaseAt, at);
    // An earlier sync may already have promoted the midnight date.
    const credited = await run(at - 1000, 3);
    assert.equal(credited.releasedEpisodes, 3);
    assert.equal(credited.timedReleaseAt, undefined);
    assert.equal((await run(at, 3)).releasedEpisodes, 3);
  });
}

test("CBS's two distinct premiere times survive a single duplicated TVMaze time", async () => {
  const { broadcastRelease } = await import("./broadcast-releases.mjs");
  const first = Date.parse("2027-01-22T02:00:00Z"), second = first + 3600000;
  const show = { tmdb_id: 226174, tvmaze_id: 66872, imdb_id: "tt26591147", total_episodes: 35,
    media_type: "tv", show_status: "returning" };
  const common = { season_number: 3, inserted_at: first, imdb_id: show.imdb_id };
  const rows = [
    { ...common, provider_show_id: "tmdb:tv:226174", source_provider: "tmdb",
      episode_number: 1, air_date: "2027-01-21" },
    ...["It's Always Personal", "Working Girls"].map((name, i) => ({ ...common,
      source_provider: "tvmaze", air_date: new Date(first).toISOString(),
      episode_number: i + 1, name, provider_show_id: "tvmaze:66872", air_timestamp: first })),
  ];
  const run = (time, previous) => broadcastRelease(show, rows, { tvmaze: {}, tmdb: {} },
    { providerShowId: "tmdb:tv:226174", exactSeasonNumbers: [3] },
    { upcomingEpisodes: [] }, previous, first - 1000, time);
  const before = run(first - 1, 35);
  assert.equal(before.count, 35);
  assert.deepEqual(before.aligned.upcomingEpisodes.map(e => e.airTimestamp), [first, second]);
  assert.equal(before.aligned.timedReleaseAt, first);
  assert.equal(run(first, 35).count, 36);
  assert.equal(run(second - 1, 36).aligned.timedReleaseAt, second);
  const after = run(second, 36);
  assert.equal(after.count, 37);
  assert.deepEqual(after.aligned.releasedBatch.map(e => e.episodeNumber), [1, 2]);
  rows[0].name = "A Different Title";
  assert.equal(run(first, 35), null);
  rows[0].name = "Episode 1";
  rows[2].air_timestamp += day;
  assert.equal(run(first, 35), null);
});

test("nightly reconciliation preserves both CBS slots even when the job starts late", async t => {
  const db = new DatabaseSync(":memory:");
  initDb(db);
  t.after(() => db.close());
  const first = Date.parse("2027-01-22T02:00:00Z"), second = first + 3600000;
  const seasons = [19, 16, 1].map((length, i) => ({
    season_number: i + 1,
    episodes: Array.from({ length }, (_, n) => ({ season_number: i + 1, episode_number: n + 1,
      name: "Episode " + (n + 1), air_date: i === 2 ? "2027-01-21" :
        "2026-0" + (i + 1) + "-" + String(n + 1).padStart(2, "0") })),
  }));
  const maze = seasons.slice(0, 2).flatMap(s => s.episodes.map(e => ({
    season: e.season_number, number: e.episode_number, airdate: e.air_date, name: e.name,
  })));
  maze.push(...["It's Always Personal", "Working Girls"].map((name, i) => ({
    season: 3, number: i + 1, name, airdate: "2027-01-21", airstamp: new Date(first).toISOString(),
  })));
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes")) return Response.json(maze);
    if (path.includes("/season/")) return Response.json(seasons[Number(path.split("/").pop()) - 1]);
    assert.ok(path.endsWith("/tv/226174"));
    return Response.json({ name: "Matlock", external_ids: { imdb_id: "tt26591147" },
      number_of_episodes: 35 + seasons[2].episodes.length, last_episode_to_air: seasons[1].episodes.at(-1),
      next_episode_to_air: seasons[2].episodes[0],
      seasons: seasons.map(s => ({ season_number: s.season_number, episode_count: s.episodes.length })) });
  });
  let clock;
  t.mock.method(Date, "now", () => clock);
  const third = second + 7 * day;
  for (const [time, prior, released, timer] of [
    [first - 26 * 3600000, 35, 35, undefined], [first - 1, 35, 35, first],
    [first + 1000, 35, 36, second], [second + 1000, 36, 37, undefined],
    [second + 2 * day, 37, 37, undefined], [third - 60000, 37, 37, third],
    [third, 37, 38, undefined],
  ]) {
    clock = time;
    if (time === second + 2 * day) {
      seasons[2].episodes.push(
        { season_number: 3, episode_number: 2, name: "Episode 2", air_date: "2027-01-21" },
        { season_number: 3, episode_number: 3, name: "Episode 3", air_date: "2027-01-28" },
      );
      maze.push({ season: 3, number: 3, name: "Episode 3", airdate: "2027-01-28",
        airstamp: new Date(third).toISOString() });
    }
    const total = time < first ? 35 : 37;
    upsertLibraryItem(db, { showId: "cbs", title: "Matlock", userId: "u", mediaType: "tv",
      tmdbId: 226174, tvmazeId: 66872, imdbId: "tt26591147", status: "watching",
      watchedEpisodesCount: 35, remainingEpisodes: prior - 35, totalEpisodes: total, showStatus: "returning",
      showVersion: JSON.stringify([1, prior, total, 3, "returning", null, "tv", 226174, null, 66872]) });
    const result = await reconcile(db, { nowMs: clock, fetchProviders: true, capture: captureRun(), shared });
    assert.equal(result.realProviderErrors, 0);
    const pending = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.equal(pending.length, 1);
    const [delta] = pending;
    assert.equal(delta.releasedEpisodes, released);
    assert.equal(delta.timedReleaseAt, timer);
    const slots = seasons[2].episodes.length === 3 ? [first, second, third] : [first, second];
    assert.deepEqual(delta.upcomingEpisodes?.map(e => e.airTimestamp) ?? [], slots.filter(at => at > time));
    if (time >= first) assert.equal(delta.latestReleased.airTimestamp, slots.filter(at => at <= time).at(-1));
    recordAppliedBatch(db, pending, {});
  }
});
