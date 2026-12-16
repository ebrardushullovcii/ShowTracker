import { hasReleaseSinceAutoPause } from "../lib/tracking/auto-pause.ts";
import {
  dedupeProviderEventsForReleaseFact, dedupeSingleShowEventsForSchedule, episodeFromEvent,
  findProviderReleaseDateConflicts, getDenseTmdbReleasedEpisodeCeiling,
  getScheduleAbsoluteSeasonOffsets,
  isProjectedScheduleEventWatched, isTerminalLifecycleStatus,
  parseWatchedEpisodeAnchors, scheduleLookaheadMs,
} from "./schedule-confidence.mjs";
import { shouldShowActiveWatchlistItem } from "../lib/tracking/home-watchlist-visibility.ts";
import {
  shiftWatchlistDate, watchlistEpisodeTiming, watchlistLocalDate, watchlistDayStart,
} from "../lib/tracking/watchlist-episode-timing.ts";

// Explicit whitelist. In particular released_episodes can be a viewer-derived
// fallback in the SQLite import. Only the show's shared total is a prior.
export function showInput(item) {
  const { show_id, media_type, show_status, total_episodes, tmdb_id, tvmaze_id,
    anilist_id, mal_id, imdb_id } = item;
  return { show_id, media_type, show_status, total_episodes, tmdb_id, tvmaze_id,
    anilist_id, mal_id, imdb_id };
}

function cachedTmdbCount(evidence, rows, now) {
  // Offline replays have no fresh provider summary. Only count past seasons
  // when a later regular season has actually started.
  const seasons = evidence?.seasonEpisodeCounts;
  const aired = rows.filter(row => row.source_provider === "tmdb" && row.air_timestamp <= now);
  if (!seasons?.length || !aired.length) return null;
  const last = Math.max(...aired.map(row => row.season_number));
  const previous = seasons.filter(s => s.seasonNumber < last);
  if (previous.length !== last - 1) return null;
  const current = new Set(aired.filter(row => row.season_number === last).map(row => row.episode_number));
  return previous.reduce((n, s) => n + s.episodeCount, 0) + current.size;
}

// A provider calendar date is not proof of midnight availability. Prefer
// an exact instant for the same regular episode. A UTC rollover requires
// corroboration by a named episode, otherwise keep the conflict for review.
function alignAirtimes(rows, now) {
  const key = row => [row.season_number, row.episode_number].join(":");
  const precise = new Map();
  for (const row of rows) {
    if (row.source_provider !== "tvmaze" || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(row.air_date)) continue;
    const id = key(row);
    precise.set(id, precise.has(id) ? null : row);
  }
  let delayed = 0;
  const aligned = rows.map(row => {
    if (row.source_provider !== "tmdb" || !/^\d{4}-\d{2}-\d{2}$/.test(row.air_date)) return row;
    const exact = precise.get(key(row));
    if (!exact) return row;
    const offset = exact.air_timestamp - row.air_timestamp;
    const named = row.name && row.name === exact.name && !/^(?:episode ?\d+|tba|tbd)$/i.test(row.name);
    if (offset < 0 || offset >= 30 * 3600000 || (offset >= 86400000 && !named)) return row;
    if (row.air_timestamp <= now && exact.air_timestamp > now) delayed++;
    return { ...row, air_date: exact.air_date, air_timestamp: exact.air_timestamp };
  });
  return { aligned, delayed };
}

export function resolveCatalogue(show, evidence, now) {
  const { rows, sources, ceiling, tmdbCatalogue, cached } = evidence;
  const { aligned: regular, delayed } = alignAirtimes(
    rows.filter(r => r.season_number > 0 && r.episode_number > 0), now
  );
  const events = dedupeProviderEventsForReleaseFact(regular, now, show);
  const aired = events.filter(row => row.air_timestamp <= now);
  const future = dedupeSingleShowEventsForSchedule(events.filter(row => row.air_timestamp > now));
  const primary = show.media_type === "anime" ? sources.anilist :
    show.tmdb_id ? sources.tmdb : sources.tvmaze;
  const dense = getDenseTmdbReleasedEpisodeCeiling(show, regular, aired, now);
  const cachedCount = cached ? cachedTmdbCount(tmdbCatalogue, regular, now) : null;
  const released = primary?.releasedEpisodes != null
    ? Math.max(0, primary.releasedEpisodes - (primary === sources.tmdb ? delayed : 0))
    : cachedCount ?? dense ?? aired.length;
  const declared = primary?.totalEpisodes ?? (cached && tmdbCatalogue?.seasonEpisodeCounts?.length
    ? tmdbCatalogue.seasonEpisodeCounts.reduce((n, s) => n + s.episodeCount, 0)
    : show.total_episodes);
  const releasedEpisodes = Math.min(released, ceiling ?? Infinity);
  const fixedTotal = primary?.totalEpisodes != null;
  const totalEpisodes = Math.max(declared ?? 0, releasedEpisodes + (fixedTotal ? 0 : future.length));
  const upcoming = future.filter(r => r.air_timestamp <= now + scheduleLookaheadMs);
  const holds = [];
  if (!cached && primary?.releasedEpisodes == null) holds.push("missing-primary-count");
  if (findProviderReleaseDateConflicts(regular, now).length) holds.push("conflicting-dates");
  if (show.total_episodes > totalEpisodes) holds.push("shrinking-total");
  if (isTerminalLifecycleStatus(show.show_status) && !future.length &&
      (releasedEpisodes < totalEpisodes || !releasedEpisodes)) holds.push("incomplete-ended");
  if (!releasedEpisodes && !future.length) holds.push("no-release-evidence");
  if (fixedTotal && releasedEpisodes + future.length > totalEpisodes) holds.push("schedule-exceeds-total");
  if (show.tmdb_id && sources.tvmaze?.releasedEpisodes > releasedEpisodes &&
      ceiling == null && !primary?.completeRegularSeasonHydration) holds.push("unverified-extra");
  return {
    releasedEpisodes, totalEpisodes, holds, events, aired, future,
    latestReleased: aired.length ? episodeFromEvent(aired.at(-1)) : undefined,
    nextScheduled: upcoming.length ? episodeFromEvent(upcoming[0]) : undefined,
    upcomingEpisodes: upcoming.map(episodeFromEvent),
  };
}

function scheduleCounts(viewer, events, now, zone) {
  const today = watchlistLocalDate(now, zone);
  const from = shiftWatchlistDate(today, -7);
  const to = shiftWatchlistDate(today, 90);
  const watchedEpisodeAnchors = parseWatchedEpisodeAnchors(viewer.watched_episode_anchors_json);
  const schedule = [];
  for (const row of events) {
    if (Math.abs(row.air_timestamp - now) > 92 * 86400000) continue;
    const episode = episodeFromEvent(row);
    const { airtime, day } = watchlistEpisodeTiming(episode.airDate.slice(0, 10), episode.airDate, zone);
    if (day < from || day > to) continue;
    schedule.push({ day, airtime, watchedEpisodeAnchors, watchedEpisodesCount: viewer.watched_episodes_count,
      payload: { ...episode, episodeName: episode.name, showId: viewer.show_id } });
  }
  const offsets = getScheduleAbsoluteSeasonOffsets(schedule);
  const counts = { availableCount: 0, unavailableCount: 0, futureCount: 0 };
  for (const event of schedule) {
    if (isProjectedScheduleEventWatched(event, offsets)) continue;
    if (event.day > today) counts.futureCount++;
    if (event.day > today || (event.day === today && event.airtime > now)) counts.unavailableCount++;
    else counts.availableCount++;
  }
  return counts;
}

// Only simulate known releases within the observation week. A cached clock
// transition cannot discover a new announcement or validate a postponement.
export function releaseBoundaries(rows, now, zone, mode) {
  const times = new Set();
  const end = now + 7 * 86400000;
  for (const row of rows) {
    if (row.air_timestamp < now - 86400000 || row.air_timestamp > end + 86400000) continue;
    const { day, airtime } = watchlistEpisodeTiming(row.air_date.slice(0, 10), row.air_date, zone);
    const at = mode === "after_airtime" && airtime !== null ? airtime : watchlistDayStart(day, zone);
    if (at > now && at <= end) times.add(at);
  }
  return [...times].sort((a, b) => a - b);
}

export function viewerHold(viewer, catalogue) {
  if (catalogue.holds.length) return "catalogue-held";
  const watched = viewer.watched_episodes_count;
  if (watched > catalogue.releasedEpisodes) return "watched-above-released";
  if (watched + viewer.remaining_episodes > catalogue.releasedEpisodes && !catalogue.future.length) {
    return "imported-backlog-above-released";
  }
  return null;
}

// This models the release delta and active Home predicate on the imported
// projection. No-op nights retain imported progress on the live side.
export function projectViewer(viewer, fact, { shadow, now, zone, mode, events, exported = true }) {
  const watched = viewer.watched_episodes_count;
  const imported = viewer.remaining_episodes;
  const counts = scheduleCounts(viewer, events, now, zone);
  let remainingEpisodes = imported;
  let status = viewer.status;
  let signal = viewer.new_episode_signal_at;
  const held = shadow && viewerHold(viewer, fact);
  if (fact && !held) {
    let released = Math.min(fact.releasedEpisodes, fact.totalEpisodes ?? Infinity);
    let latest = fact.latestReleased;
    if (shadow) {
      const today = watchlistLocalDate(now, zone);
      // Evaluate near-midnight dates and exact times against the viewer's
      // clock without another provider call. Keep future dates out of signals.
      const isAvailable = row => {
        const { day, airtime } = watchlistEpisodeTiming(row.air_date.slice(0, 10), row.air_date, zone);
        return day < today || (day === today && (airtime === null || airtime <= now));
      };
      const available = fact.aired.filter(row => row.air_timestamp < now - 86400000 || isAvailable(row));
      const due = fact.future.filter(isAvailable);
      released += due.length - (fact.aired.length - available.length);
      available.push(...due);
      latest = available.length ? episodeFromEvent(available.at(-1)) : null;
      released = Math.max(watched, released);
    }
    remainingEpisodes = Math.max(0, released - watched);
    // A schedule can draw attention on the same day. Only an actual
    // release can resume tracking or create a fresh signal.
    const resumePaused = latest && hasReleaseSinceAutoPause({
      status, autoPausedAt: viewer.auto_paused_at, lastWatchedAt: viewer.last_watched_at,
    }, latest.airTimestamp, now);
    const applySignal = resumePaused || !shadow || exported || (remainingEpisodes > (imported ?? 0) &&
      (status === "watching" || status === "completed"));
    if (remainingEpisodes > 0 && latest && applySignal) {
      signal = Math.max(signal ?? 0, Math.min(now, latest.airTimestamp));
      if (status === "completed" || resumePaused) status = watched ? "watching" : "plan_to_watch";
    } else if (!remainingEpisodes) {
      if ((shadow ? exported || imported > 0 : fact.clearStaleEpisodeSignal) && signal > (viewer.last_watched_at ?? 0)) signal = null;
      const caughtUp = shadow ? !fact.future.length && watched === fact.releasedEpisodes :
        ["available_now", "caught_up"].includes(fact.releaseState);
      if (status === "watching" && isTerminalLifecycleStatus(viewer.show_status) &&
          released > 0 && caughtUp) status = "completed";
    }
  }
  const home = shouldShowActiveWatchlistItem({ status, watchedEpisodes: watched,
    remainingEpisodes, lastWatchedAt: viewer.last_watched_at, newEpisodeSignalAt: signal }, counts, mode);
  return { remainingEpisodes, status, home, signal, counts };
}
