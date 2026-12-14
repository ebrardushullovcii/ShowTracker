import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { initDb, reconcile, upsertLibraryItem } from "./schedule-confidence.mjs";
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
