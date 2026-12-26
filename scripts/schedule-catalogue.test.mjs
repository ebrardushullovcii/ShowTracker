import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initDb, upsertLibraryItem, reconcile, rememberProviderCatalogue,
  buildFreshCatalogueCachePrunes, isUnconfirmedProviderPlaceholder } from "./schedule-confidence.mjs";

const now = Date.UTC(2026, 9, 1, 14);
const episode = (seasonNumber, episodeNumber) => ({ seasonNumber, episodeNumber });
const tmdb = {
  sourceProvider: "tmdb", providerShowId: "tmdb:tv:72649", mediaType: "tv",
  mode: "season_bounds", validEpisodes: [episode(31, 1), episode(31, 2)],
  exactSeasonNumbers: [31], seasonEpisodeCounts: [{ seasonNumber: 31, episodeCount: 2 }],
};
const tvmaze = {
  sourceProvider: "tvmaze", providerShowId: "tvmaze:1", mediaType: "tv",
  mode: "exact_episode_set", validEpisodes: [episode(31, 1), episode(31, 2), episode(31, 3)],
};

test("only unannounced TVMaze placeholders absent from a hydrated canonical season are rejected", () => {
  const row = { source_provider: "tvmaze", season_number: 31, episode_number: 3, name: "TBA ... While Eating Spicy Wings" };
  assert.equal(isUnconfirmedProviderPlaceholder(row, tmdb), true);
  assert.equal(isUnconfirmedProviderPlaceholder({ ...row, name: "A real guest" }, tmdb), false);
  assert.equal(isUnconfirmedProviderPlaceholder({ ...row, name: "Episode 3" }, tmdb), false);
  assert.equal(isUnconfirmedProviderPlaceholder({ ...row, episode_number: 2 }, tmdb), false);
  assert.equal(isUnconfirmedProviderPlaceholder(row, { ...tmdb, exactSeasonNumbers: [] }), false);
  assert.equal(isUnconfirmedProviderPlaceholder(row, null), false);
  assert.equal(isUnconfirmedProviderPlaceholder({ ...row, source_provider: "tmdb" }, tmdb), false);
});

test("fresh catalogue prunes Convex orphans even after SQLite provider rows were already removed", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initDb(db);
    upsertLibraryItem(db, { showId: "hot", title: "Hot Ones", mediaType: "tv", status: "watching", tmdbId: 72649, tvmazeId: 1 });
    upsertLibraryItem(db, { showId: "delicious", title: "Delicious in Dungeon", mediaType: "tv", status: "watching", tmdbId: 207784, tvmazeId: 69046 });
    rememberProviderCatalogue(db, { show_id: "hot" }, tmdb, now);
    rememberProviderCatalogue(db, { show_id: "hot" }, tvmaze, now);
    rememberProviderCatalogue(db, { show_id: "delicious" }, { ...tvmaze, providerShowId: "tvmaze:69046", validEpisodes: [episode(1, 24)] }, now);
    rememberProviderCatalogue(db, { show_id: "delicious" }, { ...tmdb, providerShowId: "tmdb:tv:207784", validEpisodes: [episode(2, 1)], exactSeasonNumbers: [2] }, now);
    const cached = [{ date: "2026-10-01", mediaType: "tv", episodes: JSON.stringify([
      { showId: "tvmaze:1", episode: { ...episode(31, 3), name: "TBA While Eating Spicy Wings" } },
      { showId: "tvmaze:1", episode: { ...episode(31, 2), name: "Willem Dafoe" } },
      { showId: "tvmaze:69046", episode: { ...episode(2, 1), name: "Episode 1" } },
      { showId: "tvmaze:999", episode: { ...episode(2, 1), name: "Unrelated" } },
    ]) }];
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM provider_events").get().n, 0);
    const deltas = buildFreshCatalogueCachePrunes(db, cached, now);
    assert.equal(deltas.length, 2);
    assert.deepEqual(deltas.map((delta) => delta.scheduleCacheProviderPrunes[0].episodes), [
      [{ ...episode(31, 3), name: "TBA While Eating Spicy Wings", airDate: "2026-10-01" }],
      [{ ...episode(2, 1), name: "Episode 1", airDate: "2026-10-01" }],
    ]);
    assert.ok(deltas.every((delta) => delta.scheduleCachePruneOnly && delta.releaseState === "unknown" && delta.releasedEpisodes === undefined));
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, cached, now + 37 * 3600000), []);
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, [{ ...cached[0], episodes: "invalid" }], now), []);
    db.prepare("INSERT INTO runs (id, mode, started_at) VALUES (?, ?, ?)").run("fresh-failed-pass", "local", now + 1000);
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, cached, now + 2000), [], "Previous-pass evidence cannot authorize deletion after a failed fetch");
    rememberProviderCatalogue(db, { show_id: "delicious" }, { ...tvmaze, providerShowId: "tvmaze:69046", validEpisodes: [] }, now + 2000);
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, cached, now + 2000), [], "An empty response cannot renew stale proof");
    rememberProviderCatalogue(db, { show_id: "delicious" }, { ...tvmaze, providerShowId: "tvmaze:69046", validEpisodes: [episode(1, 24)] }, now + 2000);
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, cached, now + 2000), [], "A failed canonical-provider fetch must not misclassify coordinates as removed");
    rememberProviderCatalogue(db, { show_id: "delicious" }, { ...tmdb, providerShowId: "tmdb:tv:207784", validEpisodes: [episode(2, 1)], exactSeasonNumbers: [2] }, now + 2000);
    assert.equal(buildFreshCatalogueCachePrunes(db, cached, now + 2000).length, 1, "Only the successfully refreshed provider can prune in this pass");
  } finally { db.close(); }
});

test("fresh same-date provider aliases preserve canonical cache coordinates without protecting orphans", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initDb(db);
    upsertLibraryItem(db, { showId: "apothecary", title: "The Apothecary Diaries", mediaType: "tv", status: "watching", tmdbId: 220542, tvmazeId: 67017 });
    const canonicalCatalogue = { ...tmdb, providerShowId: "tmdb:tv:220542",
      validEpisodes: [episode(1, 49)], exactSeasonNumbers: [1],
      seasonEpisodeCounts: [{ seasonNumber: 1, episodeCount: 49 }] };
    const timingCatalogue = { ...tvmaze, providerShowId: "tvmaze:67017", validEpisodes: [episode(3, 1)] };
    for (const catalogue of [canonicalCatalogue, timingCatalogue]) {
      rememberProviderCatalogue(db, { show_id: "apothecary" }, catalogue, now);
    }
    const insert = db.prepare(`INSERT INTO provider_events
      (id, source_provider, provider_show_id, title, normalized_title, media_type,
       season_number, episode_number, name, air_date, air_timestamp, tmdb_id, tvmaze_id, inserted_at)
      VALUES (?, ?, ?, 'The Apothecary Diaries', 'theapothecarydiaries', 'tv', ?, ?, ?, ?, ?, 220542, 67017, ?)`);
    insert.run("canonical", "tmdb", "tmdb:tv:220542", 1, 49, "Locusts", "2026-10-02", Date.UTC(2026, 9, 2), now);
    insert.run("timing", "tvmaze", "tvmaze:67017", 3, 1, "Locusts", "2026-10-02T13:30:00+00:00", Date.UTC(2026, 9, 2, 13, 30), now);
    const entry = { showId: "tvmaze:67017", episode: { ...episode(1, 49), name: "Locusts", airDate: "2026-10-02T13:30:00+00:00" } };
    const cache = (date = "2026-10-02", value = entry) => [{ date, mediaType: "tv", episodes: JSON.stringify([value]) }];
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, cache(), now), [], "TVMaze airtime with verified TMDB numbering is valid");
    assert.equal(buildFreshCatalogueCachePrunes(db, cache("2026-10-01"), now).length, 1, "A moved date is not protected");
    assert.equal(buildFreshCatalogueCachePrunes(db, cache("2026-10-02", { ...entry, episode: episode(1, 50) }), now).length, 1, "An unrelated canonical coordinate is not protected");
    db.prepare("UPDATE provider_events SET name = 'Different episode' WHERE id = 'timing'").run();
    assert.equal(buildFreshCatalogueCachePrunes(db, cache(), now).length, 1, "Different names and numbers do not establish an alias");
    db.prepare("UPDATE provider_events SET name = 'Locusts', inserted_at = ? WHERE id = 'timing'").run(now - 37 * 3600000);
    assert.equal(buildFreshCatalogueCachePrunes(db, cache(), now).length, 1, "Old raw provider rows cannot establish a fresh alias");
    db.prepare("UPDATE provider_events SET inserted_at = ? WHERE id = 'timing'").run(now);
    db.prepare("DELETE FROM provider_catalogues WHERE provider_show_id = 'tmdb:tv:220542'").run();
    assert.deepEqual(buildFreshCatalogueCachePrunes(db, cache(), now), [], "Missing canonical evidence must defer deletion, not assume raw provider coordinates");
    rememberProviderCatalogue(db, { show_id: "apothecary" }, canonicalCatalogue, now);
    rememberProviderCatalogue(db, { show_id: "apothecary" }, { ...timingCatalogue, validEpisodes: [episode(3, 2)] }, now);
    assert.equal(buildFreshCatalogueCachePrunes(db, cache(), now).length, 1, "A removed own-provider episode is still pruned");
  } finally { db.close(); }
});

// A long-running show with only the latest season hydrated on TMDB. TVMaze
// counts an old special in season 1. Both viewers share one outbound show delta.
test("old season count differences cannot turn a viewer's real backlog into a new release for everyone", async t => {
  const previousKey = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
  t.after(() => {
    if (previousKey === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = previousKey;
  });
  const finale = { season_number: 2, episode_number: 1, air_date: "2026-05-17", name: "The Finale" };
  const premiere = { season_number: 3, episode_number: 1, air_date: "2026-10-05", name: "The Return" };
  const second = { ...premiere, episode_number: 2, name: "Part Two" };
  const mazeEpisodes = [
    { season: 1, number: 1, name: "One", airdate: "2025-01-01" },
    { season: 1, number: 2, name: "Two", airdate: "2025-01-08" },
    { season: 1, number: 3, name: "Special", airdate: "2025-01-15" },
    { season: 2, number: 1, name: finale.name, airdate: "2026-05-18" },
  ];
  let announced = false;
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes")) return Response.json(mazeEpisodes);
    if (path.endsWith("/season/2")) return Response.json({ season_number: 2, episodes: [finale] });
    if (path.endsWith("/season/3")) return Response.json({ season_number: 3, episodes: [premiere, second] });
    assert.ok(path.endsWith("/tv/123"));
    return Response.json({
      name: "Returning", last_episode_to_air: finale, number_of_episodes: announced ? 5 : 3,
      next_episode_to_air: announced ? premiere : null,
      seasons: [{ season_number: 1, episode_count: 2 }, { season_number: 2, episode_count: 1 },
        ...(announced ? [{ season_number: 3, episode_count: 2 }] : [])],
    });
  });

  async function run(at, viewers, total = 3) {
    const db = new DatabaseSync(":memory:");
    try {
      initDb(db);
      for (const watched of viewers) {
        upsertLibraryItem(db, {
          userId: "viewer-" + watched, showId: "shared", title: "Returning", mediaType: "tv",
          status: "watching", showStatus: "returning", tmdbId: 123, tvmazeId: 456,
          watchedEpisodesCount: watched, totalEpisodes: total, remainingEpisodes: total - watched,
          lastWatchedAt: Date.parse("2026-07-01"),
        });
      }
      const result = await reconcile(db, { fetchProviders: true, nowMs: Date.parse(at) });
      assert.equal(result.realProviderErrors, 0);
      assert.equal(result.deltas, 1);
      return JSON.parse(db.prepare("SELECT payload_json FROM convex_deltas").get().payload_json);
    } finally { db.close(); }
  }

  for (const viewers of [[3, 1], [1, 3]]) {
    for (const total of [3, 4]) {
      const delta = await run("2026-10-01", viewers, total);
      assert.equal(delta.releasedEpisodes, 3);
      assert.equal(delta.totalEpisodes, 3);
      assert.equal(delta.projectionRepair, undefined);
      assert.equal(delta.simulatedProjection.remainingEpisodes, 3 - viewers.at(-1));
    }
  }
  // Without a matching episode or contiguous history there is no proof
  // that the extra count belongs to a past season. Keep the original result.
  mazeEpisodes[3].name = "Another finale";
  assert.equal((await run("2026-10-01", [3, 1])).releasedEpisodes, 4);
  mazeEpisodes[3].name = finale.name;
  mazeEpisodes[2].number = 4;
  assert.equal((await run("2026-10-01", [3, 1])).releasedEpisodes, 4);
  mazeEpisodes[2].number = 3;

  announced = true;
  mazeEpisodes.push({ season: 3, number: 1, name: premiere.name, airdate: "2026-10-04", airstamp: "2026-10-04T23:00:00Z" });
  const future = await run("2026-10-04T22:59:59Z", [1, 3]);
  assert.equal(future.releaseState, "upcoming");
  assert.equal(future.releasedEpisodes, 3);
  assert.equal(future.nextScheduled.seasonNumber, 3);
  const first = await run("2026-10-04T23:00:00Z", [3, 1]);
  assert.equal(first.releasedEpisodes, 4);
  assert.equal(first.projectionRepair.providerReleasedEpisodes, 4);
  const both = await run("2026-10-05T00:00:00Z", [1, 3]);
  assert.equal(both.releasedEpisodes, 5);
  assert.equal(both.simulatedProjection.remainingEpisodes, 2);
});

test("one timed episode uses the pre-air count even when the backlog repair runs last", async t => {
  const previous = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
  t.after(() => {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = previous;
  });
  const at = Date.parse("2026-10-01T15:00:00Z");
  const episodes = ["First", "Another", "Three", "Make Allies", "Inherit the Crown"].map((name, i) => ({
    season_number: 1, episode_number: i + 1, name,
    air_date: new Date(at - (4 - i) * 604800000).toISOString().slice(0, 10),
  }));
  const timed = episodes.map((e, i) => ({
    season: i < 2 ? 1 : 2, number: i < 2 ? i + 1 : i - 1,
    name: i === 4 ? "Episode 5" : e.name.toLowerCase(),
    airdate: e.air_date, airstamp: e.air_date + "T15:00:00+00:00",
  }));
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes")) return Response.json(timed);
    if (path.endsWith("/season/1")) return Response.json({ season_number: 1, episodes });
    assert.ok(path.endsWith("/tv/123"));
    return Response.json({ name: "Weekly", last_episode_to_air: episodes.at(-1),
      number_of_episodes: 5, seasons: [{ season_number: 1, episode_count: 5 }] });
  });
  async function run(viewers, nowMs) {
    const db = new DatabaseSync(":memory:");
    try {
      initDb(db);
      for (const watched of viewers) upsertLibraryItem(db, {
        userId: "viewer-" + watched, showId: "weekly", showVersion: "current", title: "Weekly",
        status: "watching", mediaType: "tv", showStatus: "returning", tmdbId: 123, tvmazeId: 456,
        watchedEpisodesCount: watched, totalEpisodes: 5, remainingEpisodes: 4 - watched,
        lastWatchedAt: at - 86400000,
      });
      const result = await reconcile(db, { fetchProviders: true, nowMs });
      assert.equal(result.realProviderErrors, 0);
      assert.equal(result.deltas, 1);
      return JSON.parse(db.prepare("SELECT payload_json FROM convex_deltas").get().payload_json);
    } finally { db.close(); }
  }
  for (const viewers of [[4, 2], [2, 4]]) {
    for (const name of ["Episode 5", "Inherit the Crown"]) {
      timed[4].name = name;
      const delta = await run(viewers, at - 1);
      assert.equal(delta.timedReleaseAt, at);
      assert.equal(delta.nextScheduled.airTimestamp, at);
      assert.equal(delta.nextScheduled.episodeNumber, 5);
      assert.equal(delta.releasedEpisodes, 4);
      assert.equal(delta.totalEpisodes, 5);
      assert.equal(delta.projectionRepair, undefined);
      assert.equal(delta.simulatedProjection.remainingEpisodes, 4 - viewers.at(-1));
      const aired = await run(viewers, at);
      assert.equal(aired.timedReleaseAt, undefined);
      assert.equal(aired.releasedEpisodes, 5);
    }
  }
});

test("Conan keeps broadcaster time and absolute numbering across a late annual listing", async t => {
  const previous = process.env.EXPO_PUBLIC_TMDB_API_KEY;
  process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
  t.after(() => {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_TMDB_API_KEY;
    else process.env.EXPO_PUBLIC_TMDB_API_KEY = previous;
  });
  const episodes = [1224, 1225].map((n, i) => ({
    season_number: 1, episode_number: n, name: ["Investigation", "Resolution"][i],
    air_date: ["2026-12-19", "2026-12-26"][i],
  }));
  const at = Date.parse("2026-12-26T09:00:00Z");
  const maze = episodes.map((e, i) => ({
    season: 2026, number: 38 + i, name: "Island - " + e.name,
    airdate: e.air_date, airstamp: e.air_date + "T09:00:00+00:00",
  }));
  let lateListing = false;
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes")) return Response.json(lateListing ? maze : maze.slice(0, 1));
    if (path.endsWith("/season/1")) return Response.json({ season_number: 1, episodes });
    assert.ok(path.endsWith("/tv/30983"));
    return Response.json({ name: "Detective Conan", last_episode_to_air: episodes.at(-1),
      external_ids: { imdb_id: "tt0131179" }, number_of_episodes: 1225,
      seasons: [{ season_number: 1, episode_count: 1225 }] });
  });
  const cached = episodes.map(e => ({ date: e.air_date, mediaType: "tv", episodes: JSON.stringify([
    { showId: "tvmaze:5429", episode: episode(1, e.episode_number) },
  ]) }));
  const shared = await import("./shared-catalogue.mjs");
  const { captureRun } = await import("./catalogue-capture.mjs");
  async function run(time) {
    t.mock.method(Date, "now", () => time);
    const db = new DatabaseSync(":memory:");
    try {
      initDb(db);
      for (const watched of [1224, 0]) {
        upsertLibraryItem(db, {
          userId: "viewer-" + watched, showId: "conan", title: "Detective Conan", mediaType: "tv",
          status: watched ? "watching" : "plan_to_watch", showStatus: "returning", tmdbId: 30983,
          tvmazeId: 5429, imdbId: "tt0131179", watchedEpisodesCount: watched, totalEpisodes: 1225,
          remainingEpisodes: 1224 - watched, showVersion: JSON.stringify([1, 1224, 1225]),
        });
      }
      const result = await reconcile(db, { fetchProviders: true, nowMs: time, shared, capture: captureRun() });
      assert.equal(result.realProviderErrors, 0);
      const rows = db.prepare("SELECT payload_json FROM convex_deltas").all();
      assert.equal(rows.length, 1);
      return { delta: JSON.parse(rows[0].payload_json), prunes: buildFreshCatalogueCachePrunes(db, cached, time) };
    } finally { db.close(); }
  }
  for (lateListing of [false, true]) {
    const { delta, prunes } = await run(at - 1);
    assert.equal(delta.releasedEpisodes, 1224);
    assert.equal(delta.latestReleased.seasonNumber, 1);
    assert.equal(delta.latestReleased.episodeNumber, 1224);
    assert.equal(delta.latestReleased.airTimestamp, at - 7 * 86400000);
    assert.equal(delta.timedReleaseAt, at);
    assert.equal(delta.upcomingEpisodes.length, 1);
    assert.equal(delta.nextScheduled.episodeNumber, 1225);
    assert.equal(delta.nextScheduled.seasonNumber, 1);
    assert.deepEqual(prunes, []);
    const after = await run(at + 2 * 86400000);
    assert.equal(after.delta.releasedEpisodes, 1225);
    assert.equal(after.delta.latestReleased.airTimestamp, at);
    assert.equal(after.delta.latestReleased.episodeNumber, 1225);
    assert.equal(after.delta.timedReleaseAt, undefined);
    assert.deepEqual(after.prunes, []);
  }
  episodes[1].air_date = "2027-01-02";
  lateListing = false;
  const moved = await run(at - 1);
  assert.notEqual(moved.delta.timedReleaseAt, at);
  assert.deepEqual(moved.prunes.flatMap(p => p.scheduleCacheProviderPrunes[0].episodes),
    [{ ...episode(1, 1225), airDate: "2026-12-26" }]);
});
