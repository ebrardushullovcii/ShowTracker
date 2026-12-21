// Nightly catalogue selection. The existing Convex writer remains responsible
// for version checks, per-viewer progress, status and scheduled publication.
import { digest, eventDigest } from "./catalogue-capture.mjs";
import { showInput, resolveCatalogue, viewerHold } from "./release-catalogue.mjs";
import { findProviderConflicts, getHistoricalReleaseCeiling } from "./schedule-confidence.mjs";

const fallback = reason => ({ mode: "legacy", reason });

export function sharedFetchInput(viewers) {
  const first = viewers[0];
  const input = showInput(first);
  if (!first.show_version || viewers.some(v => v.show_version !== first.show_version ||
    v.title !== first.title || v.first_aired !== first.first_aired ||
    digest(showInput(v)) !== digest(input))) return null;
  // Retain the deepest existing terminal-season check needed by the group.
  // Only provider facts, never this hint, can contribute to the count.
  return { ...input, title: first.title, first_aired: first.first_aired,
    needsHistory: viewers.some(v => v.remaining_episodes > 0 ||
      (v.total_episodes ?? 0) > (v.watched_episodes_count ?? 0)) };
}

export function selectSharedCatalogue(db, candidates, now, startedAt) {
  const { item, match, providerResult, fact } = candidates[0];
  const show = showInput(item);
  const { rows } = match;
  const sources = providerResult.sources;
  if (!sharedFetchInput(candidates.map(c => c.item)) || match.confidence !== "direct_id" ||
      findProviderConflicts(show, rows).length) return fallback("identity");
  if (providerResult.errors.length || !sources) return fallback("provider-error");
  const hash = eventDigest(rows);
  if (candidates.some(c => c.match.confidence !== "direct_id" ||
      c.providerResult.errors.length || digest(c.providerResult.sources) !== digest(sources) ||
      eventDigest(c.match.rows) !== hash || c.fact.timedReleaseAt !== fact.timedReleaseAt ||
      c.fact.canonicalKey !== fact.canonicalKey)) return fallback("inconsistent-evidence");
  const fetched = db.prepare("SELECT fetched_at, evidence_json FROM provider_catalogues WHERE provider_show_id=? AND show_id=?")
    .get("tmdb:tv:" + show.tmdb_id, show.show_id);
  if (sources.tmdb && (!fetched || fetched.fetched_at < startedAt)) return fallback("stale-primary-catalogue");
  const ceiling = getHistoricalReleaseCeiling(db, show, rows, now, sources.tmdb?.releasedEpisodes);
  const result = resolveCatalogue(show, { rows, sources, ceiling,
    tmdbCatalogue: JSON.parse(fetched?.evidence_json ?? "null") }, now);
  if (result.holds.length) return fallback(result.holds[0]);
  const count = result.releasedEpisodes;
  const total = result.totalEpisodes;
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(total) ||
      count > total) return fallback("invalid-count");
  const prior = JSON.parse(item.show_version)[1];
  const changed = candidates.some(c => c.fact.releasedEpisodes !== count);
  if (changed && sources.tvmaze && sources.tmdb && sources.tvmaze.releasedEpisodes !== count &&
      count > (prior ?? 0) && !result.history && ceiling == null) return fallback("disputed-increase");
  // An exact single release already has a version-bound timer. Never replace
  // it with a date-only event, or invent a timer for an ambiguous batch.
  if (fact.timedReleaseAt && (changed || result.nextScheduled?.airTimestamp !== fact.timedReleaseAt)) {
    return fallback("timed-release");
  }
  if (prior > count) return fallback("shrinking-released");
  for (const { item: viewer } of candidates) {
    const hold = viewerHold(viewer, result);
    if (hold) return fallback(hold);
  }
  // A named episode can cross UTC midnight. When the two fresh listings
  // agree on its identity, hold it back and use the existing publication timer
  // once inside its supported 24-hour window. Never infer a multi-episode drop.
  const next = result.nextScheduled;
  if (changed && prior === count && fact.releasedEpisodes === count + 1 &&
      sources.tmdb?.releasedEpisodes === count + 1 && sources.tvmaze?.releasedEpisodes === count &&
      next?.airTimestamp > now && next.airTimestamp - now < 30 * 3600000 &&
      next.airTimestamp === Date.parse(next.airDate) && next.name &&
      !/^(episode ?[0-9]+|tba|tbd)$/i.test(next.name) &&
      fact.latestReleased?.name === next.name && fact.latestReleased.seasonNumber === next.seasonNumber &&
      fact.latestReleased.episodeNumber === next.episodeNumber &&
      rows.some(r => r.provider_show_id === "tvmaze:" + show.tvmaze_id && r.inserted_at >= startedAt &&
        r.season_number === next.seasonNumber && r.episode_number === next.episodeNumber &&
        r.name === next.name && r.air_timestamp === next.airTimestamp) &&
      rows.some(r => r.provider_show_id === "tmdb:tv:" + show.tmdb_id && r.inserted_at >= startedAt &&
        r.season_number === next.seasonNumber && r.episode_number === next.episodeNumber &&
        r.name === next.name && r.air_timestamp <= now && next.airTimestamp - r.air_timestamp < 30 * 3600000) &&
      result.future.filter(r => r.air_timestamp === next.airTimestamp).length === 1) {
    return { mode: "shared", count, total, prior, changed, aligned: {
      latestReleased: result.latestReleased, nextScheduled: next, upcomingEpisodes: result.upcomingEpisodes,
      timedReleaseAt: next.airTimestamp - now <= 86400000 ? next.airTimestamp : undefined,
    } };
  }
  // Use the existing signal and schedule path. An undated historical repair
  // cannot create a release or move a caught-up viewer back onto Home.
  if (changed && candidates.some(c => c.fact.latestReleased?.airTimestamp !== result.latestReleased?.airTimestamp ||
      (c.item.remaining_episodes === 0 && c.item.watched_episodes_count < count &&
        count > c.fact.releasedEpisodes && result.latestReleased?.airTimestamp < now - 7 * 86400000))) {
    return fallback("release-boundary");
  }
  return { mode: "shared", count, total, prior, changed };
}
