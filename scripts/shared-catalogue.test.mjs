import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initDb, upsertLibraryItem, reconcile, recordAppliedBatch, buildFreshCatalogueCachePrunes } from "./schedule-confidence.mjs";
import * as shared from "./shared-catalogue.mjs";
import { captureRun } from "./catalogue-capture.mjs";
import { historicalCases, historicalSeries } from "./historical-catalogue-fixture.mjs";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
const now = Date.parse("2026-10-01T00:15:00Z");

function fixture(t, { order = [2, 5], previous = 6, size = 12, last = "2026-08-01", time,
  missing = false, broken = false, status = "watching" } = {}) {
  const db = new DatabaseSync(":memory:");
  initDb(db);
  t.after(() => db.close());
  const called = [];
  const episodes = Array.from({ length: size }, (_, i) => ({
    season_number: 1, episode_number: i + 1, name: "Chapter " + (i + 1),
    air_date: i + 1 === size ? last : new Date(Date.parse(last) - (size - i - 1) * 604800000).toISOString().slice(0, 10),
  }));
  const maze = episodes.map((e, i) => ({ season: 1, number: i + 1, name: e.name, airdate: e.air_date,
    airstamp: i + 1 === size && time ? time : e.air_date + "T12:00:00Z" }));
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    called.push(path);
    if (path.endsWith("/episodes")) {
      if (broken) throw new Error("simulated outage");
      return Response.json(missing ? maze.slice(0, -1) : maze);
    }
    if (path.endsWith("/season/1")) return Response.json({ episodes });
    return Response.json({ id: 123, name: "Weekly", status: "Returning Series",
      number_of_episodes: size, seasons: [{ season_number: 1, episode_count: size }],
      ...(Date.parse(last) > now ? { last_episode_to_air: episodes.at(-2), next_episode_to_air: episodes.at(-1) }
        : { last_episode_to_air: episodes.at(-1) }) });
  });
  for (const n of order) upsertLibraryItem(db, {
    userId: "viewer-" + n, showId: "weekly", title: "Weekly", status, mediaType: "tv",
    showVersion: JSON.stringify([1,previous,size,1,"returning",null,"tv",123,null,456,null,null,null]),
    showStatus: "returning", tmdbId: 123, tvmazeId: 456, watchedEpisodesCount: n, totalEpisodes: size,
    remainingEpisodes: Math.max(0, previous - n), newEpisodeSignalAt: Date.parse(maze.at(-1).airstamp),
  });
  return { db, called, async run(at = now, enabled = true) {
    const result = await reconcile(db, { nowMs: at, fetchProviders: true, capture: captureRun(),
      shared: enabled ? shared : undefined });
    const deltas = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL")
      .all().map(r => JSON.parse(r.payload_json));
    return { summary: result.sharedCatalogue, deltas };
  }};
}

for (const order of [[2,5,1], [1,5,2]]) {
  test("one provider pass and one count for a shared backlog in order " + order, async t => {
    const { run, called } = fixture(t, { order });
    const { summary, deltas } = await run();
    assert.equal(summary.selected, 1);
    assert.equal(summary.changed, 1);
    assert.equal(summary.providerReads, 1);
    assert.equal(called.length, 3);
    assert.equal(deltas.length, 1);
    assert.equal(deltas[0].releasedEpisodes, 12);
    assert.equal(deltas[0].totalEpisodes, 12);
    assert.equal(deltas[0].projectionRepair, undefined);
    assert.equal(deltas[0].releaseState, "available_now");
  });
}

for (const sample of historicalCases) {
  test("missing dates from the archive never create calendar events for " + sample.title, async t => {
    const { tmdbId, imdbId, title, sizes } = sample;
    const { episodes, fetch } = historicalSeries(sample);
    t.mock.method(globalThis, "fetch", fetch);
    const when = Date.parse("2026-12-26T12:00Z");
    const lifecycle = sample.ended ? "ended" : "returning";
    const size = episodes.length;
    for (const order of [[size, size - 1], [size - 1, size]]) {
      const db = new DatabaseSync(":memory:");
      t.after(() => db.close());
      initDb(db);
      for (const n of order) upsertLibraryItem(db, {
        userId: "viewer-" + n, showId: "archived", title, status: "watching", mediaType: "tv",
        showVersion: JSON.stringify([1,size,size,sizes.length,lifecycle,null,"tv",tmdbId,null,null,null,null,imdbId]),
        showStatus: lifecycle, tmdbId, imdbId, watchedEpisodesCount: n,
        totalEpisodes: size, remainingEpisodes: size - n,
      });
      const result = await reconcile(db, { nowMs: when, fetchProviders: true, capture: captureRun(), shared });
      assert.equal(result.realProviderErrors, 0);
      const deltas = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL")
        .all().map(r => JSON.parse(r.payload_json));
      assert.ok(deltas.length <= 1);
      for (const delta of deltas) {
        assert.equal(delta.releasedEpisodes, size);
        assert.equal(delta.nextScheduled, undefined);
        assert.equal(delta.timedReleaseAt, undefined);
        assert.ok(!delta.latestReleased || delta.latestReleased.airTimestamp < Date.parse("2012-01-01"));
      }
      const events = db.prepare("SELECT season_number,episode_number FROM provider_events").all();
      assert.ok(events.length);
      for (const e of episodes.filter(row => row.air_date === null)) {
        assert.equal(events.some(row => row.season_number === e.season_number &&
          row.episode_number === e.episode_number), false);
      }
    }
  });
}

test("a changed historical season cannot unlock undated placeholders or future episodes", async () => {
  const { reviewedUndatedEpisodes } = await import("../lib/api/reviewed-tv.ts");
  const now = Date.parse("2026-12-26T17:00Z");
  for (const sample of historicalCases) {
    const { tmdbId } = sample;
    const { seasons } = historicalSeries(sample);
    for (const [sn, , first] of sample.missing) {
      const season = seasons[sn - 1];
      const reviewed = (s, id = tmdbId) => reviewedUndatedEpisodes(id, s, now)?.has(first) ?? false;
      assert.equal(reviewed(season), true);
      const bundled = structuredClone(season);
      delete bundled.id;
      assert.equal(reviewed(bundled), true);
      bundled.episodes[first - 1].id++;
      assert.equal(reviewed(bundled), false);
      assert.equal(reviewed(season, 999999), false);
      assert.equal(reviewed({ ...season, id: 999999 }), false);
      assert.equal(reviewed({ ...season, episodes: season.episodes.slice(0, -1) }), false);
      for (const patch of [{ id: 12345678 }, { show_id: 9 }, { season_number: 0 }, { episode_number: 0 },
        { air_date: "2027-01-01" }, { air_date: "2005-02-02" }, { air_date: undefined }]) {
        const changed = structuredClone(season);
        Object.assign(changed.episodes[first - 1], patch);
        assert.equal(reviewed(changed), false);
      }
    }
  }
});

test("the flag alone cannot re-signal or reorder an unchanged planned show", async t => {
  const { db, run } = fixture(t, { status: "plan_to_watch", previous: 12, order: [0] });
  const baseline = await run(now, false);
  assert.equal(baseline.deltas.length, 1);
  recordAppliedBatch(db, baseline.deltas, {});
  assert.deepEqual((await run()).deltas, []);
  assert.deepEqual((await run()).deltas, []);
  assert.deepEqual((await run(now, false)).deltas, []);
});

test("partial provider failures retain the fallback path", async t => {
  const { summary } = await fixture(t, { broken: true }).run();
  assert.equal(summary.selected, 0);
  assert.equal(summary.fallback["provider-error"], 1);
});

test("conflicting released counts cannot raise an old backlog", async t => {
  const { summary, deltas } = await fixture(t, { missing: true }).run();
  assert.equal(summary.selected, 0);
  assert.equal(deltas[0].releasedEpisodes, 6);
});

test("a new season or episode announced for the future stays unavailable", async t => {
  const { summary, deltas } = await fixture(t, { last: "2026-10-07", previous: 11, order: [11, 2] }).run();
  assert.equal(summary.selected, 1, JSON.stringify(summary));
  assert.equal(deltas[0].releasedEpisodes, 11);
  assert.equal(deltas[0].totalEpisodes, 12);
  assert.equal(deltas[0].nextScheduled.episodeNumber, 12);
});

test("a precise midnight rollover supersedes an early date-only count and gets a timer", async t => {
  const time = "2026-10-02T01:00:00Z";
  const { run } = fixture(t, { last: "2026-10-01", time, previous: 11, order: [2,11] });
  const first = await run();
  assert.equal(first.summary.selected, 1, JSON.stringify(first.summary));
  assert.equal(first.deltas[0].releasedEpisodes, 11);
  assert.equal(first.deltas[0].timedReleaseAt, undefined);
  const next = await run(now + 86400000);
  assert.equal(next.deltas[0].timedReleaseAt, Date.parse(time));
  assert.equal(next.deltas[0].releasedEpisodes, 11);
  const aired = await run(Date.parse(time));
  assert.equal(aired.deltas[0].releasedEpisodes, 12);
  assert.equal(aired.deltas[0].timedReleaseAt, undefined);
});

test("a provider shrink cannot erase watched history, even in fallback", async t => {
  const { run } = fixture(t, { previous: 13, size: 12, order: [13] });
  const { summary, deltas } = await run();
  assert.equal(summary.selected, 0);
  assert.ok(deltas.every(d => d.releasedEpisodes >= 13));
});

test("absence of a consistent version prevents shared selection", async t => {
  const { db, run } = fixture(t);
  db.exec("UPDATE library_items SET show_version=NULL WHERE watched_episodes_count=2");
  const { summary } = await run();
  assert.equal(summary.selected, 0);
  assert.equal(summary.fallback["missing-or-conflicting-match"], 1);
});

test("an earlier reinstated episode accompanies the latest fact without a second provider pass", async t => {
  const { db, run, called } = fixture(t, { previous: 11, size: 12, order: [11, 10] });
  const first = await run();
  recordAppliedBatch(db, first.deltas, {});
  called.length = 0;
  const postponed = [{ season: 1, episode: 10, originalAt: Date.parse("2026-07-18T12:00Z"),
    date: now + 3 * 86400000 }];
  db.prepare("UPDATE library_items SET release_changes_json=?").run(JSON.stringify({ postponed }));
  const { deltas } = await run();
  assert.equal(called.length, 3);
  assert.equal(deltas.length, 1);
  assert.equal(deltas[0].latestReleased.episodeNumber, 12);
  assert.deepEqual(deltas[0].releasedBatch.map(e => e.episodeNumber), [10]);
  recordAppliedBatch(db, deltas, {});
  db.exec("UPDATE library_items SET release_changes_json=NULL, remaining_episodes=12-watched_episodes_count");
  assert.deepEqual((await run()).deltas, []);
});

test("the shared job schedules one full returning season for both caught-up and backlog viewers", async t => {
  const db = new DatabaseSync(":memory:");
  initDb(db);
  t.after(() => db.close());
  const date = "2026-10-01";
  const time = date + "T12:00:00Z";
  const seasons = [1, 2].map(season_number => ({ season_number, episode_count: 10 }));
  const episodes = seasons.flatMap(({ season_number }) => Array.from({ length: 10 }, (_, i) => ({
    season_number, episode_number: i + 1, name: "Episode " + (i + 1),
    air_date: season_number === 1 ? "2025-10-01" : date,
  })));
  let timed = 10;
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes")) return Response.json(episodes.slice(0, 10 + timed).map(e => ({
      season: e.season_number, number: e.episode_number, name: e.name,
      airdate: e.air_date, airstamp: e.air_date + "T12:00:00Z",
    })));
    if (path.includes("/season/")) return Response.json({
      season_number: Number(path.at(-1)),
      episodes: episodes.filter(e => e.season_number === Number(path.at(-1))),
    });
    return Response.json({ id: 123, name: "Batch", status: "Returning Series", number_of_episodes: 20,
      seasons, last_episode_to_air: episodes.at(-1) });
  });
  for (const n of [4, 10]) upsertLibraryItem(db, {
    userId: "viewer-" + n, showId: "batch", title: "Batch", status: n === 4 ? "paused" : "watching",
    mediaType: "tv", showVersion: JSON.stringify([1,10,20,2,"returning",null,"tv",123,null,456,null,null,null]),
    showStatus: "returning", tmdbId: 123, tvmazeId: 456, watchedEpisodesCount: n, totalEpisodes: 20,
    remainingEpisodes: 10 - n,
  });
  for (timed of [10, 1]) {
    db.exec("DELETE FROM provider_events; DELETE FROM convex_deltas; DELETE FROM release_facts");
    const result = await reconcile(db, { nowMs: now, fetchProviders: true, capture: captureRun(), shared });
    assert.equal(result.sharedCatalogue.selected, 1, JSON.stringify(result.sharedCatalogue));
    const rows = db.prepare("SELECT payload_json FROM convex_deltas").all();
    assert.equal(rows.length, 1);
    const delta = JSON.parse(rows[0].payload_json);
    assert.equal(delta.releasedEpisodes, 10);
    assert.equal(delta.totalEpisodes, 20);
    assert.equal(delta.latestReleased, undefined);
    assert.equal(delta.timedReleaseCount, 10);
    assert.equal(delta.timedReleaseAt, Date.parse(time));
    assert.equal(delta.upcomingEpisodes.length, 10);
    assert.ok(delta.upcomingEpisodes.every((e, i) => e.episodeNumber === i + 1 && e.airTimestamp === Date.parse(time)));
    const cache = (entries) => [{ date, mediaType: "tv", episodes: JSON.stringify(
      entries.map(episode => ({ showId: "tvmaze:456", normalizedTitle: "batch", episode }))),
    }];
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, cache(delta.upcomingEpisodes), now), []);

    db.prepare("UPDATE library_items SET remaining_episodes=20-watched_episodes_count, show_version=?")
      .run(JSON.stringify([2,20,20,2,"returning",null,"tv",123,null,456,null,null,null]));
    await reconcile(db, { nowMs: now + 86400000, fetchProviders: true, capture: captureRun(), shared });
    const aired = JSON.parse(db.prepare("SELECT payload_json FROM convex_deltas").get().payload_json);
    assert.equal(aired.timedReleaseCount, undefined);
    assert.equal(aired.releasedEpisodes, 20);
    assert.equal(aired.releasedBatch.length, 10);
    assert.ok(aired.releasedBatch.every((e, i) => e.episodeNumber === i + 1 && e.airTimestamp === Date.parse(time)));
    const releasedRows = cache(aired.releasedBatch);
    const remove = (cacheRows = releasedRows) => buildFreshCatalogueCachePrunes(db, cacheRows, Date.now())
      .flatMap(d => d.scheduleCacheProviderPrunes.flatMap(p => p.episodes.map(e => e.episodeNumber)));
    assert.deepEqual(remove(), []);
    if (timed === 1) {
      const last = aired.releasedBatch.at(-1);
      assert.deepEqual(remove(cache([{ ...last, episodeNumber: 11 }])), [11]);
      assert.deepEqual(remove(cache([{ ...last, airDate: date + "T14:00:00Z" }])), [10]);
      assert.deepEqual(remove([{ ...releasedRows[0], date: "2026-10-02" }]), [2, 3, 4, 5, 6, 7, 8, 9, 10]);
      // Loss of a canonical coordinate invalidates the proof for all
      // siblings. A one-episode schedule alone cannot keep them alive.
      db.exec("DELETE FROM provider_events WHERE source_provider='tmdb' AND season_number=2 AND episode_number=6");
      assert.deepEqual(remove(), [2, 3, 4, 5, 6, 7, 8, 9, 10]);
      db.prepare("UPDATE library_items SET release_changes_json=?").run(JSON.stringify({
        partial: { season: 2, at: Date.parse(time), episodes: [2, 4, 5, 6] },
      }));
      // E6 is no longer corroborated. E2, E4 and E5 are still present in
      // the fresh primary feed and in the published partial season.
      assert.deepEqual(remove(), [3, 6, 7, 8, 9, 10]);
      assert.deepEqual(remove(cache([{ ...last, episodeNumber: 2, airDate: date + "T14:00:00Z" }])), [2]);
      db.exec("UPDATE library_items SET release_changes_json=NULL");
    }
    db.prepare("UPDATE library_items SET remaining_episodes=10-watched_episodes_count, show_version=?")
      .run(JSON.stringify([1,10,20,2,"returning",null,"tv",123,null,456,null,null,null]));
  }
});
