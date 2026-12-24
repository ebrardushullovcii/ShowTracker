import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { initDb, reconcile, recordAppliedBatch, upsertLibraryItem } from "./schedule-confidence.mjs";
import { captureRun, captureSchedule, digest } from "./catalogue-capture.mjs";
import { compareRun, checkPreviousPredictions } from "./catalogue-shadow.mjs";
import { projectViewer, resolveCatalogue, showInput, viewerHold, releaseBoundaries } from "./release-catalogue.mjs";

const now = Date.parse("2026-12-14T00:15:00Z");
const show = { show_id: "mental", media_type: "tv", show_status: "ended", total_episodes: 151, tmdb_id: 1 };
function episode(season, number, airDate) {
  return { season_number: season, episode_number: number, air_date: airDate, air_timestamp: Date.parse(airDate),
    source_provider: "tmdb", provider_show_id: "tmdb:tv:1", tmdb_id: 1, media_type: "tv",
    normalized_title: "mental", name: "Title " + number };
}
const viewer = { ...show, status: "watching", watched_episodes_count: 13, remaining_episodes: 138,
  last_watched_at: now - 86400000, new_episode_signal_at: null };
function resolve(rows, released, total, item = show, ceiling = null) {
  return resolveCatalogue(showInput(item), { rows, sources: { tmdb: {
    releasedEpisodes: released, totalEpisodes: total, completeRegularSeasonHydration: true,
  } }, ceiling }, now);
}
function view(fact, item, at = now, zone = "Europe/Belgrade", mode = "after_airtime") {
  return projectViewer(item, fact, { now: at, zone, mode, events: fact.events, shadow: true });
}

test("only show evidence reaches the resolver, including with a lone S1E12 viewer", () => {
  const rows = [episode(7, 12, "2015-02-18"), episode(7, 13, "2015-02-18")];
  const other = { ...viewer, watched_episodes_count: 12, remaining_episodes: 0, watched_episode_anchors_json: "[]" };
  assert.deepEqual(showInput(other), showInput(viewer));
  const result = resolve(rows, 151, 151, other);
  assert.equal(result.releasedEpisodes, 151);
  assert.equal(view(result, viewer).remainingEpisodes, 138);
  assert.equal(view(result, other).remainingEpisodes, 139);
  assert.equal(view(result, viewer).home, true);
  const shrink = resolve(rows, 12, 12);
  assert.ok(shrink.holds.includes("shrinking-total"));
  assert.equal(view(shrink, viewer).remainingEpisodes, 138);
  assert.equal(view(shrink, viewer).status, "watching");
  const sparse = resolve(rows, 10, 10, { ...show, total_episodes: 10 });
  assert.equal(view(sparse, { ...viewer, watched_episodes_count: 14, remaining_episodes: 0 }).status, "watching");
  assert.equal(sparse.releasedEpisodes, 10);
  assert.equal(viewerHold(viewer, sparse), "watched-above-released");
  assert.equal(viewerHold({ ...viewer, watched_episodes_count: 9 }, sparse), "imported-backlog-above-released");
});

function historicalFixture(tmdb = 13553) {
  const cafe = tmdb === 83615;
  const seasons = cafe ? [26, 22] : [13];
  const prefix = cafe ? 17 : 6;
  const total = cafe ? 48 : 13;
  const date = cafe ? "2005-12-26" : "2002-06-29";
  const item = { ...show, tmdb_id: tmdb, imdb_id: cafe ? "tt5102262" : "tt0360300",
    total_episodes: total, show_status: "returning" };
  const providerShowId = "tmdb:tv:" + tmdb;
  const rows = Array.from({ length: prefix }, (_, i) => ({
    ...episode(seasons.length, i + 1, new Date(Date.parse(date) - (prefix - i - 1) * 7 * 86400000)
      .toISOString().slice(0, 10)), tmdb_id: tmdb, provider_show_id: providerShowId,
  }));
  const sources = { tmdb: { releasedEpisodes: cafe ? 43 : 6, totalEpisodes: total } };
  const tmdbCatalogue = { providerShowId, exactSeasonNumbers: [seasons.length],
    seasonEpisodeCounts: seasons.map((episodeCount, i) => ({ seasonNumber: i + 1, episodeCount })) };
  return { item, evidence: { rows, sources, tmdbCatalogue } };
}

test("reviewed old seasons preserve counts without inventing air dates, alerts or status changes", () => {
  for (const id of [13553, 83615]) {
    const { item, evidence } = historicalFixture(id);
    const total = item.total_episodes;
    const fact = resolveCatalogue(item, evidence, now);
    assert.equal(fact.releasedEpisodes, total);
    assert.equal(fact.history.datedReleased, evidence.sources.tmdb.releasedEpisodes);
    assert.deepEqual(fact.holds, []);
    assert.equal(fact.events.length, evidence.rows.length);
    assert.equal(fact.latestReleased.airDate, evidence.rows.at(-1).air_date);
    assert.equal(fact.nextScheduled, undefined);
    const done = { ...viewer, ...item, watched_episodes_count: total, remaining_episodes: 0 };
    assert.equal(viewerHold(done, fact), null);
    assert.equal(view(fact, done).home, false);
    assert.equal(view(fact, done).status, "watching");
    for (const status of ["watching", "paused", "completed"]) {
      const partial = { ...done, status, watched_episodes_count: 3, remaining_episodes: total - 3 };
      const result = view(fact, partial);
      assert.equal(result.status, status);
      assert.equal(result.remainingEpisodes, total - 3);
      assert.equal(result.signal, null);
      assert.equal(result.home, status === "watching");
      const conflict = { ...partial, remaining_episodes: 0 };
      assert.equal(viewerHold(conflict, fact), "historical-progress-conflict");
      assert.equal(view(fact, conflict).home, false);
    }
  }
});

test("an old season alone, changed numbering, stale evidence and provider failures cannot promote undated episodes", () => {
  for (const change of [
    ({ item }) => { item.imdb_id = "tt999"; },
    ({ evidence }) => { evidence.rows.splice(2, 1); },
    ({ evidence }) => { evidence.tmdbCatalogue.seasonEpisodeCounts[0].episodeCount++; },
    ({ evidence }) => { evidence.tmdbCatalogue.exactSeasonNumbers = []; },
    ({ evidence }) => { evidence.cached = true; },
    ({ evidence }) => { evidence.holds = ["stale-primary-catalogue"]; },
    ({ evidence }) => { evidence.holds = ["provider-error"]; },
    ({ evidence }) => { evidence.ceiling = 6; },
    ({ evidence }) => { evidence.rows.push(episode(1, 7, "2027-01-14")); },
  ]) {
    const fixture = historicalFixture();
    change(fixture);
    assert.equal(resolveCatalogue(fixture.item, fixture.evidence, now).releasedEpisodes, 6);
  }
  const other = historicalFixture(999);
  const uncertain = resolveCatalogue(other.item, other.evidence, now);
  assert.ok(uncertain.holds.includes("unverified-historical-gap"));
  assert.equal(uncertain.releasedEpisodes, 6);
});

test("historical coverage stops at the reviewed season and a real premiere still reaches Home", () => {
  const { item, evidence } = historicalFixture();
  const done = { ...viewer, ...item, status: "completed", watched_episodes_count: 13, remaining_episodes: 0 };
  evidence.tmdbCatalogue.seasonEpisodeCounts.push({ seasonNumber: 2, episodeCount: 1 });
  evidence.sources.tmdb.totalEpisodes = 14;
  const undated = resolveCatalogue(item, evidence, now);
  assert.equal(undated.releasedEpisodes, 13);
  assert.equal(view(undated, done).home, false);
  const first = { ...episode(2, 1, "2027-01-14T08:00:00Z"), tmdb_id: item.tmdb_id,
    provider_show_id: evidence.tmdbCatalogue.providerShowId };
  evidence.rows.push(first);
  evidence.tmdbCatalogue.exactSeasonNumbers.push(2);
  const dated = resolveCatalogue(item, evidence, now);
  assert.equal(view(dated, done, first.air_timestamp - 1).home, false);
  const aired = view(dated, done, first.air_timestamp);
  assert.equal(aired.home, true);
  assert.equal(aired.remainingEpisodes, 1);
  assert.equal(aired.signal, first.air_timestamp);
  // A provider may still omit the seven undated episodes from the new count.
  evidence.sources.tmdb.releasedEpisodes = 7;
  const sparse = resolveCatalogue(item, evidence, first.air_timestamp);
  assert.equal(sparse.releasedEpisodes, 14);
  assert.deepEqual(view(sparse, done, first.air_timestamp), aired);
  evidence.sources.tmdb.releasedEpisodes = 14;
  const refreshed = resolveCatalogue(item, evidence, first.air_timestamp);
  assert.equal(refreshed.releasedEpisodes, 14);
  assert.equal(refreshed.history, null);
});

test("regular count excludes specials, new seasons become available by clock and mode across DST", () => {
  const returning = { ...viewer, show_status: "returning", watched_episodes_count: 456,
    total_episodes: 456, remaining_episodes: 0, status: "completed" };
  const last = episode(24, 15, "2026-05-17");
  const fact = resolve([last, episode(0, 19, "2026-10-14")], 457, 456, returning, 456);
  assert.equal(fact.releasedEpisodes, 456);
  assert.equal(view(fact, returning).home, false);
  const first = episode(25, 1, "2027-03-28T01:00:00Z");
  const next = resolve([last, first, episode(25, 2, first.air_date)], 456, 458, returning);
  const before = first.air_timestamp - 1;
  assert.deepEqual(releaseBoundaries(next.events, before, "Europe/Belgrade", "after_airtime"), [first.air_timestamp]);
  assert.deepEqual(releaseBoundaries(next.events, before, "Europe/Belgrade", "same_day"), []);
  assert.equal(view(next, returning, before).home, false);
  assert.equal(view(next, returning, before, "Europe/Belgrade", "same_day").home, true);
  assert.equal(view(next, returning, first.air_timestamp).remainingEpisodes, 2);
  assert.equal(view(next, returning, first.air_timestamp).status, "watching");
  const moved = resolve([last, episode(25, 1, "2027-04-04T01:00:00Z")], 456, 457, returning);
  assert.equal(view(moved, returning, first.air_timestamp).home, false);
});

test("date-only release waits for midnight locally, including west of UTC", () => {
  const fact = resolve([episode(7, 13, "2026-12-14")], 151, 151);
  const caughtUp = { ...viewer, watched_episodes_count: 150, remaining_episodes: 0 };
  assert.equal(view(fact, caughtUp, now, "America/Los_Angeles").home, false);
  assert.equal(view(fact, caughtUp, now, "Asia/Tokyo").home, true);
  assert.equal(view(fact, caughtUp, Date.parse("2026-12-14T08:00:00Z"), "America/Los_Angeles").home, true);
});

test("capture leaves production output intact, replay checks input identity and uses the exported winner", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "catalogue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initDb(db);
  for (const count of [13, 12]) upsertLibraryItem(db, {
    showId: "mental", userId: "viewer" + count, title: "The Mentalist", mediaType: "tv",
    tmdbId: 1, showStatus: "ended", status: "watching", watchedEpisodesCount: count,
    totalEpisodes: 151, remainingEpisodes: 151 - count, lastWatchedAt: now - 86400000,
  });
  db.exec(`INSERT INTO provider_events
    (id,source_provider,provider_show_id,title,normalized_title,media_type,season_number,
    episode_number,name,air_date,air_timestamp,tmdb_id,inserted_at)
    VALUES ('one','tmdb','tmdb:tv:1','The Mentalist','thementalist','tv',7,12,'Finale','2015-02-18',1424217600000,1,1)`);
  const capture = captureRun();
  const run = await reconcile(db, { nowMs: now, capture });
  const payload = JSON.parse(db.prepare("SELECT payload_json FROM convex_deltas").get().payload_json);
  const deltaPath = path.join(dir, "out.json");
  writeFileSync(deltaPath, JSON.stringify({ deltas: [payload] }));
  capture.save(dir, run.runId, now, false, deltaPath);
  const input = JSON.parse(readFileSync(path.join(dir, "capture.json")));
  assert.ok(!JSON.stringify(input).includes("viewer13"));
  captureSchedule(dir, now, [{ userId: "viewer13", events: [{ showId: "mental", seasonNumber: 1,
    episodeNumber: 14, date: "2026-12-14", airtimeMs: now }] }]);
  const schedule = JSON.parse(readFileSync(path.join(dir, "schedule.json")));
  assert.equal(schedule.events[0].viewer, digest("viewer13"));
  db.exec("PRAGMA query_only=ON");
  const report = compareRun(db, input, [payload], schedule.events);
  assert.ok(compareRun(db, input, [payload], schedule.events, ["mental"])
    .catalogues[0].holds.includes("superseded-during-refresh"));
  assert.equal(report.summary.shows, 1);
  assert.equal(report.summary.viewers, 2);
  assert.equal(report.reviews[0].baseline.released, payload.releasedEpisodes);
  assert.equal(report.summary.legacyDisagreements, 1);
  assert.equal(report.summary.held, 1);
  assert.equal(report.summary.heldViewers, 2);
  assert.equal(report.summary.comparedViewers, 0);
  assert.ok(report.reviews[0].changes.every(row => row.hold && row.proposedRemaining === 0));
  const unstable = structuredClone(input);
  unstable.observations[0].events = "different";
  unstable.observations[1].errors = 1;
  const held = compareRun(db, unstable, [payload]);
  assert.ok(held.catalogues[0].holds.includes("events-changed-during-run"));
  assert.ok(held.catalogues[0].holds.includes("provider-error"));
  assert.ok(!JSON.stringify(report).includes("viewer13"));
  input.observations.reverse();
  assert.deepEqual(compareRun(db, input, [payload]).catalogues, report.catalogues);
  assert.throws(() => compareRun(db, input, []), /Wrong delta/);
  assert.throws(() => compareRun(db, { ...input, runId: "old" }, [payload]), /stale/);
  db.exec("PRAGMA query_only=OFF; UPDATE library_items SET imported_at=imported_at+1");
  assert.throws(() => compareRun(db, input, [payload]), /Library changed/);
});

test("next import validates control predictions without treating a watch as an unexplained change", () => {
  const row = { showId: "show", viewer: "one", progress: "same", expected: ["watching", 2] };
  const prior = { runId: "old", predictions: [row, { ...row, viewer: "two" }, { ...row, viewer: "three" }] };
  const result = checkPreviousPredictions(prior, { predictions: [
    { ...row, imported: ["completed", 0] },
    { ...row, viewer: "two", progress: "changed", imported: ["watching", 1] },
    { ...row, viewer: "three", imported: ["watching", 2] },
  ] });
  assert.equal(result.checked, 2);
  assert.equal(result.changedOrMissing, 1);
  assert.equal(result.differences.length, 1);
  assert.equal(result.differences[0].viewer, "one");
});

test("a date-only summary and matching exact time do not release or resume a show early", () => {
  const item = { ...viewer, show_status: "returning", watched_episodes_count: 150,
    remaining_episodes: 0, status: "completed" };
  const date = episode(7, 13, "2026-12-14");
  const timed = { ...episode(7, 13, "2026-12-14T09:00:00Z"), source_provider: "tvmaze" };
  for (const time of [timed, { ...timed, air_date: "2026-12-15T01:00:00Z",
    air_timestamp: Date.parse("2026-12-15T01:00:00Z") }]) {
    const fact = resolve([date, time], 151, 151, item);
    assert.deepEqual(fact.holds, []);
    assert.equal(fact.releasedEpisodes, 150);
    assert.equal(fact.future.length, 1);
    const early = view(fact, item, time.air_timestamp - 1, "Europe/Belgrade", "same_day");
    assert.equal(early.home, true);
    assert.equal(early.status, "completed");
    assert.equal(early.remainingEpisodes, 0);
    assert.equal(early.signal, null);
    assert.equal(view(fact, item, time.air_timestamp - 1).home, false);
    assert.equal(view(fact, item, time.air_timestamp).remainingEpisodes, 1);
  }
  const postponed = { ...timed, air_date: "2026-12-21T09:00:00Z", air_timestamp: timed.air_timestamp + 7*86400000 };
  assert.ok(resolve([date, postponed], 151, 151, item).holds.includes("conflicting-dates"));
});

test("open-ended providers can announce another episode without declaring a series total", () => {
  for (const key of ["anilist", "tvmaze"]) {
    const item = { ...show, tmdb_id: null, media_type: key === "anilist" ? "anime" : "tv",
      show_status: "returning", total_episodes: 12 };
    const rows = [{ ...episode(1, 13, "2026-12-20"), source_provider: key }];
    const sources = { [key]: { releasedEpisodes: 12, totalEpisodes: null } };
    const fact = resolveCatalogue(item, { rows, sources }, now);
    assert.deepEqual(fact.holds, []);
    assert.equal(fact.totalEpisodes, 13);
    sources[key].releasedEpisodes = null;
    assert.ok(resolveCatalogue(item, { rows, sources }, now).holds.includes("missing-primary-count"));
  }
});

test("no-op backlogs never invent fresh signals", () => {
  const fact = resolve([episode(7, 13, "2015-02-18")], 151, 151);
  for (const status of ["watching", "plan_to_watch", "dropped"]) {
    const projected = projectViewer({ ...viewer, status }, fact, { now, zone: "Europe/Belgrade",
      mode: "same_day", events: fact.events, shadow: true, exported: false });
    assert.equal(projected.signal, null);
  }
});

test("stale nightly payload is discarded and rebuilt on fresh import without permanent churn", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initDb(db);
  const item = { showId: "mental", userId: "u", title: "The Mentalist", mediaType: "tv",
    tmdbId: 1, showStatus: "ended", status: "paused", watchedEpisodesCount: 13,
    totalEpisodes: 151, remainingEpisodes: 138, autoPausedAt: now - 100 };
  db.exec(`INSERT INTO provider_events
    (id,source_provider,provider_show_id,title,normalized_title,media_type,season_number,
    episode_number,name,air_date,air_timestamp,tmdb_id,inserted_at)
    VALUES ('one','tmdb','tmdb:tv:1','The Mentalist','thementalist','tv',7,12,'Finale','2015-02-18',1424217600000,1,1)`);
  async function run(showVersion) {
    upsertLibraryItem(db, { ...item, showVersion });
    await reconcile(db, { nowMs: now });
    return db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
  }
  const first = await run("before");
  assert.equal(first[0].expectedShowVersion, "before");
  assert.equal(db.prepare("SELECT auto_paused_at FROM library_items").get().auto_paused_at, item.autoPausedAt);
  recordAppliedBatch(db, first, { supersededShowIds: ["mental"] });
  assert.equal(db.prepare("SELECT count(*) AS n FROM convex_deltas").get().n, 0);
  const second = await run("after");
  assert.equal(second[0].expectedShowVersion, "after");
  recordAppliedBatch(db, second, { supersededShowIds: [] });
  assert.deepEqual(await run("cosmetic-edit"), []);
});

test("shadow and control only bring a paused backlog back for a post-pause episode", () => {
  const row = { ...viewer, status: "paused", auto_paused_at: now - 1000 };
  for (const shadow of [false, true]) {
    for (const offset of [-2000, -1000, -1]) {
      const fact = resolve([episode(7, 13, new Date(now + offset).toISOString())], 151, 151);
      const result = projectViewer(row, fact, { shadow, now, events: fact.events,
        zone: "Europe/Belgrade", mode: "after_airtime" });
      assert.equal(result.status, offset === -1 ? "watching" : "paused");
      assert.equal(result.home, offset === -1);
    }
  }
});

test("a date-only season drop cannot appear before the timed premiere in after-airtime mode", () => {
  const date = "2026-12-24";
  const item = { ...viewer, tmdb_id: 1, tvmaze_id: 2, show_status: "returning", total_episodes: 50,
    status: "completed", watched_episodes_count: 50, remaining_episodes: 0 };
  const batch = Array.from({ length: 10 }, (_, i) => episode(6, i + 1, date));
  const first = { ...episode(6, 1, date + "T12:00:00Z"), source_provider: "tvmaze",
    provider_show_id: "tvmaze:2", tvmaze_id: 2, name: "TBA" };
  const catalogue = { providerShowId: "tmdb:tv:1", exactSeasonNumbers: [5, 6],
    seasonEpisodeCounts: Array.from({ length: 6 }, (_, i) => ({ seasonNumber: i + 1, episodeCount: 10 })) };
  const snapshot = (at, count, rows = [...batch, first]) => resolveCatalogue(showInput(item), {
    rows, tmdbCatalogue: catalogue, sources: { tmdb: { releasedEpisodes: count, totalEpisodes: 60 } },
  }, at);
  const fact = snapshot(now, 50);
  assert.equal(fact.future.length, 10);
  assert.deepEqual(fact.holds, []);
  for (const zone of ["Europe/Belgrade", "Asia/Tokyo", "America/Los_Angeles"]) {
    const before = view(fact, item, first.air_timestamp - 1, zone);
    assert.equal(before.home, false);
    assert.equal(before.remainingEpisodes, 0);
    assert.equal(before.status, "completed");
    assert.equal(before.signal, null);
    assert.equal(view(fact, item, first.air_timestamp - 1, zone, "same_day").home, true);
    const at = view(fact, item, first.air_timestamp, zone);
    assert.equal(at.home, true);
    assert.equal(at.remainingEpisodes, 10);
    assert.equal(at.status, "watching");
    assert.equal(at.signal, first.air_timestamp);
  }
  for (const reported of [50, 60]) {
    const overnight = snapshot(Date.parse(date + "T00:15:00Z"), reported);
    assert.equal(overnight.releasedEpisodes, 50);
    assert.deepEqual(overnight.holds, []);
    assert.equal(overnight.future.length, 10);
  }
  assert.equal(snapshot(first.air_timestamp, 60).releasedEpisodes, 60);
  // A different date, an incomplete season, or a second time is independent evidence.
  const split = { ...first, episode_number: 2, air_date: date + "T16:00:00Z",
    air_timestamp: first.air_timestamp + 4 * 3600000 };
  const timed = snapshot(now, 50, [...batch, first, split]);
  assert.equal(timed.batch, null);
  assert.equal(timed.future.find(r => r.episode_number === 2).air_timestamp, split.air_timestamp);
  const partial = snapshot(now, 50, [...batch.slice(0, 2), first]);
  assert.equal(partial.batch, null);
  assert.equal(partial.future.find(r => r.episode_number === 2).air_date, date);
  const allTimed = batch.map(r => ({ ...first, episode_number: r.episode_number }));
  const midnight = Date.parse(date + "T00:15:00Z");
  assert.equal(snapshot(midnight, 50, [...batch, ...allTimed]).releasedEpisodes, 50);
  assert.equal(snapshot(midnight, 60, [...batch, ...allTimed.with(1, split)]).batch, null);
  assert.equal(snapshot(midnight, 60, [...batch, ...allTimed.with(1, first)]).batch, null);
  assert.equal(batch[1].air_date, date);
});

test("absolute vs season numbering needs corroboration before delaying a single episode", () => {
  const item = { ...show, tvmaze_id: 2, show_status: "returning", total_episodes: 62 };
  const sources = { tmdb: { releasedEpisodes: 62, totalEpisodes: 62 }, tvmaze: { releasedEpisodes: 61 } };
  const dates = ["2026-11-30", "2026-12-07", "2026-12-14"];
  const rows = dates.flatMap((date, i) => {
    const r = { ...episode(1, 60 + i, date), inserted_at: now };
    const stamp = date + "T15:00:00Z";
    return [r, { ...r, source_provider: "tvmaze", provider_show_id: "tvmaze:2",
      season_number: 4, episode_number: 10 + i, air_date: stamp, air_timestamp: Date.parse(stamp),
      name: i === 2 ? "Episode 62" : r.name.toLowerCase() }];
  });
  const at = rows.at(-1).air_timestamp;
  const caughtUp = { ...viewer, ...item, watched_episodes_count: 61, remaining_episodes: 0,
    watched_episode_anchors_json: JSON.stringify([{ season: 1, episode: 61 }]) };
  const fact = resolveCatalogue(item, { rows, sources }, now);
  assert.deepEqual(fact.holds, []);
  assert.equal(fact.releasedEpisodes, 61);
  assert.equal(fact.nextScheduled.episodeNumber, 62);
  for (const zone of ["Europe/Belgrade", "America/Los_Angeles", "Asia/Tokyo"]) {
    const before = view(fact, caughtUp, at - 1, zone);
    assert.equal(before.home, false);
    assert.equal(before.remainingEpisodes, 0);
    const early = view(fact, caughtUp, at - 1, zone, "same_day");
    assert.equal(early.home, zone !== "Asia/Tokyo"); // 15:00 UTC is Tokyo midnight.
    assert.equal(early.remainingEpisodes, 0);
    assert.equal(early.signal, null);
    const due = view(fact, caughtUp, at, zone);
    assert.equal(due.home, true);
    assert.equal(due.remainingEpisodes, 1);
    assert.equal(due.signal, at);
    const control = projectViewer(caughtUp, { ...fact, timedReleaseAt: at },
      { shadow: false, now: at, mode: "after_airtime", events: fact.events, zone });
    assert.equal(control.remainingEpisodes, 1);
    assert.equal(control.home, true);
  }
  for (const changed of [
    rows.slice(2), rows.with(1, { ...rows[1], name: "Other" }),
    rows.with(5, { ...rows[5], name: "Episode 63" }),
    rows.with(5, { ...rows[5], inserted_at: now - 86400000 }),
    rows.with(5, { ...rows[5], provider_show_id: "tvmaze:9" }),
    [...rows, { ...rows[4], episode_number: 63 }],
  ]) {
    assert.ok(resolveCatalogue(item, { rows: changed, sources }, now).holds.includes("schedule-exceeds-total"));
  }
});
