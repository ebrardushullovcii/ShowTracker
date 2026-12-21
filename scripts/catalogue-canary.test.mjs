import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { initDb, reconcile, upsertLibraryItem, recordAppliedBatch } from "./schedule-confidence.mjs";
import { captureRun } from "./catalogue-capture.mjs";
import * as canary from "./catalogue-canary.mjs";
import { database } from "./convex-test-db.mjs";
import { showRefreshVersion } from "../convex/lib/showRefreshVersion.ts";
import { shouldShowActiveWatchlistItem } from "../lib/tracking/home-watchlist-visibility.ts";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
process.env.SCHEDULE_CONFIDENCE_IMPORT_TOKEN = "fixture";
const { applyReleaseDeltas } = await import("../convex/scheduleConfidence.ts");
const { getHomeActiveFeed } = await import("../convex/shows.ts");

const now = Date.parse("2026-12-21T00:20:00Z");
const show = { _id: "l", title: "Lupin", mediaType: "tv", tmdbId: 96677, tvmazeId: 50701,
  imdbId: "tt2531336", lastUpdated: 1, status: "returning", releasedEpisodes: 17, totalEpisodes: 25 };
const dates = ["2021-01-08", "2021-06-11", "2023-10-05", "2026-10-23"];
const last = Date.parse(dates[3] + "T12:00:00Z");
function mockProviders(t) {
  const tmdb = [], maze = [];
  for (const [i, count] of [5, 5, 7, 8].entries()) {
    for (let n = 1; n <= count; n++) {
      const num = i === 1 ? n + 5 : n;
      tmdb.push({ season_number: i || 1, episode_number: num, name: "Chapter " + num, air_date: dates[i] });
      maze.push({ season: i + 1, number: n, name: "Chapitre " + num,
        airdate: dates[i], airstamp: dates[i] + "T12:00:00Z" });
    }
  }
  const details = { id: 96677, name: "Lupin", status: "Returning Series", number_of_episodes: 25,
    seasons: [10, 7, 8].map((episode_count, i) => ({ season_number: i + 1, episode_count })),
    last_episode_to_air: tmdb.at(-1) };
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/tv/96677")) return Response.json(details);
    if (path.includes("/season/")) return Response.json({
      episodes: tmdb.filter(ep => ep.season_number === Number(path.split("/").at(-1))),
    });
    assert.ok(path.endsWith("/shows/50701/episodes"));
    return Response.json(maze);
  });
  return { maze, details };
}

function seed(t, counts = [5, 10]) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initDb(db);
  for (const n of counts) {
    upsertLibraryItem(db, { ...show, id: String(n), userId: String(n), showId: show._id,
      status: "watching", showStatus: show.status, watchedEpisodesCount: n, remainingEpisodes: 17 - n,
      newEpisodeSignalAt: last, showVersion: showRefreshVersion(show) });
  }
  // The normal fetch refreshes the current season. Reproduce the prior history in SQLite.
  for (let n = 0; n < 17; n++) {
    const date = dates[n < 5 ? 0 : n < 10 ? 1 : 2];
    db.prepare(`INSERT INTO provider_events
      (id,source_provider,provider_show_id,title,normalized_title,media_type,region,season_number,
       episode_number,name,air_date,air_timestamp,tmdb_id,imdb_id,inserted_at)
      VALUES (?, 'tmdb','tmdb:tv:96677','Lupin','lupin','tv','global',?,?,?,?,?,96677,'tt2531336',1)`)
      .run(String(n), n < 10 ? 1 : 2, n % 10 + 1, "Chapter " + (n % 10 + 1), date, Date.parse(date));
  }
  return db;
}

async function run(db, enabled = true) {
  const summary = await reconcile(db, { nowMs: now, capture: captureRun(), fetchProviders: true,
    canary: enabled ? canary : undefined });
  const deltas = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
    .map(row => JSON.parse(row.payload_json));
  for (const d of deltas) delete d.simulatedProjection;
  return { selection: summary.catalogueCanary, deltas };
}

test("one shared count in either order, no change to the original path with the switch off", async t => {
  mockProviders(t);
  const control = await run(seed(t), false);
  assert.equal(control.selection, undefined);
  assert.equal(control.deltas[0].releasedEpisodes, 17);
  for (const order of [[5, 10], [10, 5]]) {
    const db = seed(t, order);
    const { selection, deltas } = await run(db);
    assert.equal(selection.mode, "shared", JSON.stringify(selection));
    assert.equal(deltas.length, 1);
    assert.deepEqual(deltas[0], { ...control.deltas[0], reconciledAt: deltas[0].reconciledAt, releasedEpisodes: 25 });
    recordAppliedBatch(db, deltas, {});
    const off = await run(db, false);
    assert.equal(off.deltas[0].releasedEpisodes, 17);
  }
  assert.equal(canary.isCanaryTitle({ media_type: "tv", tmdb_id: 5920 }), false);
});

test("a new season, bad dates, new viewers, changed progress or missing metadata fall back", async t => {
  const { maze, details } = mockProviders(t);
  const check = async db => assert.equal((await run(db)).selection.mode, "legacy");
  await check(seed(t, [5, 10, 11]));
  await check(seed(t, [5, 17]));
  const missing = seed(t);
  missing.exec("DELETE FROM provider_events WHERE season_number=1 AND episode_number=1");
  await check(missing);
  for (const change of ["status='paused'", "show_version=NULL", "imdb_id='other'", "new_episode_signal_at=NULL"]) {
    const db = seed(t);
    db.exec("UPDATE library_items SET " + change + " WHERE id='5'");
    await check(db);
  }
  const stable = seed(t);
  stable.prepare("UPDATE library_items SET show_version=?, remaining_episodes=25-watched_episodes_count")
    .run(showRefreshVersion({ ...show, releasedEpisodes: 25 }));
  assert.equal((await run(stable)).selection.count, 25);
  const date = maze[0].airstamp;
  maze[0].airstamp = "2020-01-01T12:00:00Z";
  await check(seed(t));
  maze[0].airstamp = date;
  details.next_episode_to_air = { season_number: 4, episode_number: 1, air_date: "2027-01-01" };
  details.number_of_episodes++;
  await check(seed(t));
  delete details.next_episode_to_air;
  details.number_of_episodes--;
  maze.pop();
  await check(seed(t));
});

test("real Convex apply, duplicate, concurrent detail refresh and version-checked reversal preserve Home", async t => {
  mockProviders(t);
  const { deltas: [delta] } = await run(seed(t));
  const users = [5, 10].map(n => ({ _id: String(n) }));
  const userShows = users.map(({ _id: userId }) => ({ _id: "link" + userId, userId, showId: "l",
    status: "watching", watchedEpisodesCount: Number(userId), lastWatchedAt: 2, addedAt: 1, newEpisodeSignalAt: last }));
  const ctx = database({ shows: [show], users, userShows, feedProjections: [] });
  const apply = d => applyReleaseDeltas._handler(ctx, { importToken: "fixture", runId: "test", generatedAt: now, deltas: [d] });
  async function check(total) {
    assert.deepEqual(ctx.tables.userShows, userShows);
    for (const { _id } of users) {
      const [card] = await getHomeActiveFeed._handler({ ...ctx,
        auth: { getUserIdentity: async () => ({ subject: _id + "|session" }) } }, { limit: 128 });
      assert.equal(card.remainingEpisodes, total - Number(_id));
      for (const mode of ["same_day", "after_airtime"]) assert.ok(shouldShowActiveWatchlistItem(card, undefined, mode));
    }
  }
  await apply({ ...delta, releasedEpisodes: 17 });
  await check(17);
  await apply(delta);
  await check(25);
  assert.deepEqual((await apply(delta)).supersededShowIds, ["l"]);
  const rollback = { ...delta, releasedEpisodes: 17, expectedShowVersion: showRefreshVersion(ctx.tables.shows[0]) };
  await apply(rollback);
  await check(17);
  ctx.tables.shows[0].lastUpdated++;
  assert.deepEqual((await apply(delta)).supersededShowIds, ["l"]);
  assert.deepEqual((await apply(rollback)).supersededShowIds, ["l"]);
  await check(17);
});
