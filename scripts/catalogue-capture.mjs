// Observation only. Never pass mutable production records to the shadow resolver.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function eventDigest(rows) {
  // Re-fetching exactly the same episodes changes inserted_at.
  return digest(rows.map(({ inserted_at: _, ...row }) => row));
}

export function releaseSummary(fact) {
  const episode = e => e ? [e.seasonNumber, e.episodeNumber, e.airDate, e.name ?? null] : null;
  return {
    released: fact.releasedEpisodes, total: fact.totalEpisodes,
    latest: episode(fact.latestReleased),
    next: episode(fact.nextScheduled),
    upcoming: (fact.upcomingEpisodes ?? []).map(episode),
  };
}

export function captureRun() {
  const observations = [];
  let failed = false;
  let libraryDigest;
  return {
    bindLibrary(items) {
      try {
        libraryDigest = digest(items);
      } catch (error) {
        failed = true;
        console.warn("Cannot bind shadow import", error.code ?? error.name);
      }
    },
    observe(showId, match, result, payload, selection) {
      if (failed) return;
      try {
        observations.push({
          showId, confidence: match.confidence, events: eventDigest(match.rows),
          sources: result?.sources ?? {}, errors: result?.errors.length ?? 0,
          selection, candidate: payload ? releaseSummary(payload) : null,
        });
      } catch (error) {
        failed = true;
        console.warn("Catalogue shadow capture failed, continuing normal reconciliation", error.code ?? error.name);
      }
    },
    save(directory, runId, nowMs, fetchProviders, deltaPath) {
      if (failed) return;
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const file = path.join(directory, "capture.json");
        writeFileSync(file + ".tmp", JSON.stringify({
          runId, nowMs, fetchProviders, deltaPath, observations, libraryDigest,
          deltaDigest: digest(JSON.parse(readFileSync(deltaPath, "utf8")).deltas),
        }), { mode: 0o600 });
        renameSync(file + ".tmp", file);
      } catch (error) {
        console.warn("Catalogue shadow capture unavailable, continuing normal reconciliation", error.code ?? error.name);
      }
    },
  };
}

// Snapshot the schedule actually sent to Convex, without account IDs or
// progress. This is the control for Home, independent of proposed episodes.
export function captureSchedule(directory, generatedAt, users, supersededShowIds = []) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const events = users.flatMap(user => user.events.map(event => ({
    viewer: digest(user.userId), showId: event.showId, season_number: event.seasonNumber,
    episode_number: event.episodeNumber, air_date: event.airDate ?? event.date,
    air_timestamp: event.airtimeMs, name: event.episodeName,
  })));
  const file = path.join(directory, "schedule.json");
  writeFileSync(file + ".tmp", JSON.stringify({ generatedAt, events, supersededShowIds }), { mode: 0o600 });
  renameSync(file + ".tmp", file);
}
