// First rollout: only the released count of one verified, historical batch.
// Never substitute a schedule, signal, lifecycle decision or viewer progress.
import { eventDigest, releaseSummary } from "./catalogue-capture.mjs";
import { resolveCatalogue, showInput, viewerHold } from "./release-catalogue.mjs";
import { findProviderConflicts, parseWatchedEpisodeAnchors } from "./schedule-confidence.mjs";

const tmdbId = 96677;
const tvmazeId = 50701;
const imdbId = "tt2531336";

export function isCanaryTitle(item) {
  return item.media_type === "tv" && item.tmdb_id === tmdbId;
}

// The two catalogues group the same release batches into different seasons.
// Compare the dated regular episodes without merging their numbering.
function releaseDays(rows, provider) {
  const episodes = rows.filter(row => row.source_provider === provider);
  const keys = new Set(episodes.map(row => row.season_number + ":" + row.episode_number));
  if (keys.size !== episodes.length) return [];
  return episodes.map(row => new Date(row.air_timestamp).toISOString().slice(0, 10)).sort();
}

export function selectCatalogueCount(db, items, pending, now, startedAt) {
  const fallback = reason => ({ mode: "legacy", reason });
  const first = pending[0];
  if (!first) return fallback("not-tracked");
  const { item, match, providerResult } = first;
  const viewers = items.filter(v => v.show_id === item.show_id || isCanaryTitle(v));
  const show = showInput(item);
  const sameShow = v => isCanaryTitle(v) && v.show_id === show.show_id &&
    v.tvmaze_id === tvmazeId && v.imdb_id === imdbId && !v.anilist_id && !v.mal_id &&
    v.show_status === "returning" && v.total_episodes === show.total_episodes &&
    v.show_version && v.show_version === item.show_version;
  if (viewers.length !== pending.length || viewers.length > 2 ||
      !viewers.every(sameShow) || !pending.every(p => sameShow(p.item))) return fallback("identity");
  // showRefreshVersion appends a field for pending timed releases. Decline
  // confirmed releases, pending timers and any unknown version format.
  const version = JSON.parse(item.show_version);
  const prior = version[1];
  if (version.length !== 13 || version[4] !== show.show_status || version[5] != null || version[6] !== "tv" ||
      version[7] !== tmdbId || version[9] !== tvmazeId || version[12] !== imdbId ||
      version[2] !== show.total_episodes || !Number.isSafeInteger(prior) || prior < 1) return fallback("version");

  const { rows } = match;
  const { sources } = providerResult;
  if (pending.some(p => p.match.confidence !== "direct_id" || p.providerResult.errors.length ||
      p.providerResult.scheduleCacheProviderPrunes.length || p.item.historical_release_ceiling != null ||
      p.fact.timedReleaseAt || p.fact.nextScheduled || p.fact.releaseState !== "available_now" ||
      p.fact.releasedEpisodes !== prior || p.fact.totalEpisodes !== show.total_episodes ||
      eventDigest(p.match.rows) !== eventDigest(rows) ||
      JSON.stringify(p.providerResult.sources) !== JSON.stringify(sources)) ||
      findProviderConflicts(show, rows).length) return fallback("inconsistent-evidence");

  const fetched = db.prepare("SELECT fetched_at, evidence_json FROM provider_catalogues WHERE provider_show_id=? AND show_id=?")
    .get("tmdb:tv:" + tmdbId, show.show_id);
  if (!fetched || fetched.fetched_at < startedAt || rows.some(row =>
    row.season_number <= 0 || row.episode_number <= 0 || !Number.isFinite(row.air_timestamp) ||
    row.air_timestamp > now - 30 * 86400000 ||
    !["tmdb:tv:" + tmdbId, "tvmaze:" + tvmazeId].includes(row.provider_show_id))) return fallback("schedule");

  const result = resolveCatalogue(show, { rows, sources, tmdbCatalogue: JSON.parse(fetched.evidence_json) }, now);
  const count = result.releasedEpisodes;
  const days = releaseDays(rows, "tmdb");
  if (result.holds.length || result.future.length || count !== show.total_episodes ||
      sources.tmdb?.totalEpisodes !== count || sources.tmdb?.releasedEpisodes !== count ||
      sources.tvmaze?.releasedEpisodes !== count || days.length !== count ||
      JSON.stringify(days) !== JSON.stringify(releaseDays(rows, "tvmaze")) ||
      prior > count || count - prior > 8) return fallback("unverified-count");

  // Only the reviewed October batch is eligible. New releases and provider
  // renumbering must continue through the normal discovery and timing path.
  const latest = result.latestReleased;
  if (latest?.airTimestamp !== Date.parse("2026-10-23T12:00:00Z") ||
      latest.seasonNumber !== 3 || latest.episodeNumber !== 8) return fallback("different-batch");
  if (pending.some(({ fact, item: v }) =>
    JSON.stringify(releaseSummary(fact).latest) !== JSON.stringify(releaseSummary(result).latest) ||
    v.status !== "watching" || v.auto_paused_at || v.projection_needs_repair ||
    !(v.watched_episodes_count > 0 && v.remaining_episodes > 0) ||
    v.watched_episodes_count + v.remaining_episodes !== prior ||
    parseWatchedEpisodeAnchors(v.watched_episode_anchors_json).length > v.watched_episodes_count ||
    v.new_episode_signal_at !== latest.airTimestamp || viewerHold(v, result))) return fallback("viewer-change");
  return { mode: "shared", tmdbId, prior, count, viewers: viewers.length };
}
