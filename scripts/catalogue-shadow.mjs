#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { readFileSync, renameSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  getLibraryItems, applyManualProviderLink, findEventsForItem, findProviderConflicts,
  getHistoricalReleaseCeiling, dedupeSingleShowEventsForSchedule,
} from "./schedule-confidence.mjs";
import { digest, eventDigest, releaseSummary } from "./catalogue-capture.mjs";
import { resolveCatalogue, projectViewer, showInput, viewerHold, releaseBoundaries } from "./release-catalogue.mjs";

const groupBy = (rows, key) => Map.groupBy(rows, key);
const distinct = values => [...new Map(values.map(value => [digest(value), value])).values()];
const scenarios = ["Europe/Belgrade", "America/Los_Angeles", "Asia/Tokyo"].flatMap(zone =>
  ["same_day", "after_airtime"].map(mode => ({ zone, mode })));

// The legacy worker can fetch different depths for different viewers. Accept
// the deeper response only when the provider counts agree. Never pick by order.
function providerEvidence(observations, holds) {
  const sources = {};
  for (const key of ["tmdb", "tvmaze", "anilist"]) {
    const versions = distinct(observations.map(o => o.sources[key]).filter(Boolean));
    if (distinct(versions.map(v => [v.releasedEpisodes, v.totalEpisodes])).length > 1) {
      holds.push("inconsistent-" + key);
      continue;
    }
    sources[key] = versions.find(v => v.completeRegularSeasonHydration) ?? versions[0];
  }
  return sources;
}

export function compareRun(db, capture, deltas, schedule, supersededShowIds = []) {
  const control = schedule && groupBy(schedule, e => e.viewer + ":" + e.showId);
  const { runId, nowMs: now, fetchProviders, observations } = capture;
  if (capture.deltaDigest !== digest(deltas)) throw Error("Wrong delta export");
  const run = db.prepare("SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT 1").get();
  if (run?.id !== runId || !run.finished_at || run.scanned_items === 0) throw Error("Missing or stale capture");
  const { catalogueCanary, sharedCatalogue } = JSON.parse(run.summary_json);
  const library = getLibraryItems(db);
  if (digest(library) !== capture.libraryDigest) throw Error("Library changed after capture");
  const items = library.filter(i => i.media_type !== "movie").map(i => applyManualProviderLink(db, i));
  const groups = groupBy(items, i => i.show_id);
  const observed = groupBy(observations, o => o.showId);
  const outbound = groupBy(deltas, delta => delta.showId);
  if (!groups.size || observations.length !== items.length || deltas.length !== JSON.parse(run.summary_json).deltas) {
    throw Error("Incomplete comparison inputs");
  }
  const summary = { shows: groups.size, viewers: items.length, scenarios: scenarios.length,
    compared: 0, held: 0, skipped: 0, catalogueDiffs: 0, heldCatalogueDiffs: 0, legacyDisagreements: 0,
    comparedViewers: 0, heldViewers: 0, skippedViewers: 0, boundaryChecks: 0, boundaryHomeDiffs: 0,
    viewerDiffs: 0, homeDiffs: 0, statusDiffs: 0, remainingDiffs: 0, signalDiffs: 0 };
  const reviews = [];
  const predictions = [];
  const catalogues = [];
  const readCatalogue = db.prepare("SELECT fetched_at, evidence_json FROM provider_catalogues WHERE provider_show_id=? AND show_id=?");
  for (const [showId, viewers] of groups) {
    const inputs = distinct(viewers.map(showInput));
    const records = observed.get(showId);
    if (records?.length !== viewers.length) throw Error("Incomplete show capture");
    const { title } = viewers[0];
    const match = findEventsForItem(db, viewers[0]);
    const batch = outbound.get(showId) ?? [];
    const live = batch.at(-1);
    const candidates = distinct(records.map(r => r.candidate));
    const selection = records[0].selection;
    const review = { showId, title, exported: Boolean(live), candidates, selection, changes: [] };
    if (inputs.length !== 1 || match.confidence !== "direct_id" || batch.length > 1 ||
        records.some(r => r.confidence !== match.confidence) ||
        findProviderConflicts(inputs[0], match.rows).length) {
      summary.skipped++;
      summary.skippedViewers += viewers.length;
      reviews.push({ ...review, skipped: "ambiguous identity or provider match", confidence: match.confidence });
      continue;
    }
    const show = inputs[0];
    const holds = [];
    if (supersededShowIds.includes(showId)) holds.push("superseded-during-refresh");
    const hash = eventDigest(match.rows);
    if (records.some(r => r.events !== hash)) holds.push("events-changed-during-run");
    if (records.some(r => r.errors)) holds.push("provider-error");
    const sources = providerEvidence(records, holds);
    const fetched = readCatalogue.get("tmdb:tv:" + show.tmdb_id, showId);
    if (fetchProviders && sources.tmdb && (!fetched || fetched.fetched_at < run.started_at)) {
      holds.push("stale-primary-catalogue");
    }
    const tmdbCatalogue = JSON.parse(fetched?.evidence_json ?? "null");
    const ceiling = getHistoricalReleaseCeiling(db, show, match.rows, now, sources.tmdb?.releasedEpisodes);
    const catalogue = resolveCatalogue(show, { rows: match.rows, sources, ceiling,
      tmdbCatalogue, cached: !fetchProviders, holds }, now);
    const proposed = releaseSummary(catalogue);
    const baseline = live ? releaseSummary(live) : records.at(-1).candidate;
    const differs = digest(baseline) !== digest(proposed);
    const disagreement = candidates.length > 1;
    if (!catalogue.holds.length) summary.compared++;
    if (differs && catalogue.holds.length) summary.heldCatalogueDiffs++;
    else if (differs) summary.catalogueDiffs++;
    if (disagreement) summary.legacyDisagreements++;
    if (catalogue.holds.length) summary.held++;
    catalogues.push({ showId, title, ...proposed, selection, evidence: hash, holds: catalogue.holds,
      history: catalogue.history ?? undefined });
    const replaySchedule = control ? null : dedupeSingleShowEventsForSchedule(
      match.rows.filter(r => r.season_number > 0 && r.episode_number > 0 && r.air_timestamp >= now - 9 * 86400000 && r.air_timestamp <= now + 100 * 86400000)
    );
    for (const viewer of viewers) {
      const viewerKey = digest(viewer.user_id);
      const liveEvents = control ? control.get(viewerKey + ":" + showId) ?? [] : replaySchedule;
      const hold = viewerHold(viewer, catalogue);
      const subject = { viewer: viewerKey.slice(0, 12), watched: viewer.watched_episodes_count,
        imported: viewer.remaining_episodes, status: viewer.status };
      if (hold) {
        summary.heldViewers++;
        review.changes.push({ ...subject, hold,
          proposedRemaining: Math.max(0, catalogue.releasedEpisodes - viewer.watched_episodes_count),
          controlRemaining: live ? Math.max(0, live.releasedEpisodes - viewer.watched_episodes_count)
            : viewer.remaining_episodes });
        continue;
      }
      summary.comparedViewers++;
      // Validate the control model on the next import. Compare only fields
      // independent of simulated timezone and keep viewer identity pseudonymous.
      // The next import should include a scheduled release even when the
      // nightly run itself happened before the exact airtime.
      const predicted = projectViewer(viewer, live, { ...scenarios[0], now: live?.timedReleaseAt ?? now,
        shadow: false, events: liveEvents });
      predictions.push({ showId, viewer: subject.viewer, progress: digest([subject.watched, viewer.last_watched_at]),
        imported: [viewer.status, viewer.remaining_episodes], expected: [predicted.status, predicted.remainingEpisodes] });
      const changed = new Set();
      const boundaries = [];
      const cases = [];
      for (const scenario of scenarios) {
        const options = { ...scenario, now, events: catalogue.events, exported: Boolean(live) };
        const dates = releaseBoundaries([...catalogue.events, ...liveEvents], now, scenario.zone, scenario.mode);
        for (const at of dates) {
          // Include a scheduled production increment as both clocks advance.
          const sample = time => {
            const controlView = projectViewer(viewer, live, { ...options, now: time, shadow: false, events: liveEvents });
            const proposedView = projectViewer(viewer, catalogue, { ...options, now: time, shadow: true });
            return { control: controlView.home, proposed: proposedView.home };
          };
          const left = sample(at - 1);
          const right = sample(at);
          summary.boundaryChecks++;
          if (left.control !== left.proposed || right.control !== right.proposed) {
            summary.boundaryHomeDiffs++;
            boundaries.push({ ...scenario, at, left, right });
          }
        }
        const before = projectViewer(viewer, live, { ...options, shadow: false, events: liveEvents });
        const after = projectViewer(viewer, catalogue, { ...options, shadow: true });
        const fields = Object.keys(before).filter(k => k !== "counts" && before[k] !== after[k]);
        if (!fields.length) continue;
        fields.forEach(k => changed.add(k));
        cases.push({ ...scenario, before, after });
      }
      if (changed.size) {
        summary.viewerDiffs++;
        if (changed.has("home")) summary.homeDiffs++;
        if (changed.has("status")) summary.statusDiffs++;
        if (changed.has("remainingEpisodes")) summary.remainingDiffs++;
        if (changed.has("signal")) summary.signalDiffs++;
      }
      if (changed.size || boundaries.length) review.changes.push({ ...subject, cases, boundaries });
    }
    const selected = catalogueCanary?.mode === "shared" && catalogueCanary.tmdbId === show.tmdb_id;
    // Keep both calculations after activation, including when the two new
    // paths agree but the original per-viewer worker would have disagreed.
    const legacyDiff = sharedCatalogue && (selection?.mode !== "shared" ||
      candidates.some(candidate => candidate && (candidate.released !== selection.count ||
        candidate.total !== selection.total)));
    if (legacyDiff || selected || differs || disagreement || catalogue.holds.length || review.changes.length) {
      // Retain the evidence needed to investigate even if a later fetch
      // reschedules the episode or deletes it from SQLite.
      const nearby = match.rows.filter(row => Math.abs(row.air_timestamp - now) <= 9 * 86400000)
        .map(row => [row.source_provider, row.season_number, row.episode_number, row.air_date, row.name]);
      reviews.push({ ...review, baseline, proposed, holds: catalogue.holds, sources, ceiling, nearby,
        priorTotal: show.total_episodes, seasonCounts: tmdbCatalogue?.seasonEpisodeCounts,
        providerReads: distinct(records.map(r => ({ sources: r.sources, errors: r.errors, events: r.events }))),
        catalogueDiff: differs, legacyDisagreement: disagreement });
    }
  }
  return { runId, now, ...(sharedCatalogue && { sharedCatalogue }), ...(catalogueCanary && { catalogueCanary }), simulation: "Imported progress and active Home predicate, excluding concurrent detail writes, aggregate repairs, confirmed release floors and private settings",
    scheduleSource: schedule ? "applied" : "replay", mode: fetchProviders ? "providers" : "cached-replay", summary, reviews, catalogues, predictions };
}

// A later detail refresh, a manual status edit or a release can also explain
// a discrepancy. These are review leads, never automatic corrections.
export function checkPreviousPredictions(previous, report) {
  const current = new Map(report.predictions.map(row => [row.showId + ":" + row.viewer, row]));
  const result = { runId: previous.runId, checked: 0, changedOrMissing: 0, differences: [] };
  for (const row of previous.predictions) {
    const next = current.get(row.showId + ":" + row.viewer);
    if (row.progress !== next?.progress) {
      result.changedOrMissing++;
      continue;
    }
    result.checked++;
    if (row.expected[0] !== next.imported[0] || row.expected[1] !== next.imported[1]) {
      result.differences.push({ showId: row.showId, viewer: row.viewer,
        expected: row.expected, imported: next.imported });
    }
  }
  return result;
}

function main() {
  const nightly = process.argv[2] === "--nightly";
  const dbPath = path.resolve(nightly ? ".schedule-confidence/schedule-confidence.sqlite" : process.argv[2]);
  const dir = path.join(path.dirname(dbPath), "shadow");
  const capture = JSON.parse(readFileSync(path.join(dir, "capture.json"), "utf8"));
  const payload = JSON.parse(readFileSync(capture.deltaPath, "utf8"));
  const schedule = nightly && JSON.parse(readFileSync(path.join(dir, "schedule.json"), "utf8"));
  if (nightly && (!capture.fetchProviders || schedule.generatedAt !== payload.generatedAt)) {
    throw Error("Missing matching production schedule");
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("BEGIN");
    const report = compareRun(db, capture, payload.deltas, schedule?.events, schedule?.supersededShowIds);
    db.exec("COMMIT");
    if (nightly) {
      const previous = readdirSync(dir).filter(name => {
        const match = /^providers-(\d{13})-[a-f0-9-]{36}\.json$/.exec(name);
        return match && Number(match[1]) < report.now && report.now - Number(match[1]) < 36 * 3600000;
      }).sort().at(-1);
      if (previous) {
        const prior = JSON.parse(readFileSync(path.join(dir, previous), "utf8"));
        if (prior.predictions) report.previousCheck = checkPreviousPredictions(prior, report);
      }
    }
    const output = path.join(dir, report.mode + "-" + report.now + "-" + report.runId + ".json");
    writeFileSync(output + ".tmp", JSON.stringify(report), { mode: 0o600 });
    renameSync(output + ".tmp", output);
    console.log("Catalogue shadow", JSON.stringify({ runId: report.runId, mode: report.mode, ...report.summary }));
    for (const name of readdirSync(dir)) {
      const match = /^(?:providers|cached-replay)-(\d{13})-[a-f0-9-]{36}\.json$/.exec(name);
      if (match && Number(match[1]) < report.now - 21 * 86400000) unlinkSync(path.join(dir, name));
    }
  } finally {
    db.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
