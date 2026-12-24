import { hasReleaseSinceAutoPause } from "../lib/tracking/auto-pause.ts";
import {
  dedupeProviderEventsForReleaseFact, dedupeSingleShowEventsForSchedule, episodeFromEvent,
  findProviderReleaseDateConflicts, getDenseTmdbReleasedEpisodeCeiling,
  getScheduleAbsoluteSeasonOffsets,
  isProjectedScheduleEventWatched, isTerminalLifecycleStatus,
  parseWatchedEpisodeAnchors, scheduleLookaheadMs, singleTimedRelease,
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

// Some full-season drops have a time only for episode 1. Use it as a
// lower bound for date-only siblings, never for a partial or split season.
function seasonPremiere(rows, show, catalogue, primary) {
  if (show.media_type !== "tv" || !show.tvmaze_id ||
      catalogue?.providerShowId !== "tmdb:tv:" + show.tmdb_id) return null;
  const seasons = catalogue.seasonEpisodeCounts ?? [];
  const season = seasons.length;
  if (!season || !catalogue.exactSeasonNumbers?.includes(season) ||
      seasons.some((s, i) => s.seasonNumber !== i + 1 || !(s.episodeCount > 0))) return null;
  const size = seasons.at(-1).episodeCount;
  const total = seasons.reduce((sum, s) => sum + s.episodeCount, 0);
  if (size < 2 || primary?.totalEpisodes !== total) return null;
  const candidates = rows.filter(r => r.season_number === season);
  const times = candidates.filter(r => r.provider_show_id === "tvmaze:" + show.tvmaze_id)
    .sort((a, b) => a.episode_number - b.episode_number);
  const first = times[0];
  if ((times.length !== 1 && times.length !== size) ||
      times.some((r, i) => r.episode_number !== i + 1 || r.source_provider !== "tvmaze" ||
        !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(r.air_date) ||
        Date.parse(r.air_date) !== r.air_timestamp || r.air_timestamp !== first.air_timestamp)) return null;
  const day = first.air_date.slice(0, 10);
  const batch = candidates.filter(r => r.source_provider !== "tvmaze").sort((a, b) => a.episode_number - b.episode_number);
  if (batch.length + times.length !== candidates.length) return null;
  if (batch.length !== size || batch.some((r, i) => r.provider_show_id !== catalogue.providerShowId ||
      r.source_provider !== "tmdb" || r.episode_number !== i + 1 || r.air_date !== day)) return null;
  return { season, first, start: batch[0].air_timestamp, previous: total - size, size, candidates };
}

// A provider calendar date is not proof of midnight availability. Prefer
// an exact instant for the same regular episode. A UTC rollover requires
// corroboration by a named episode, otherwise keep the conflict for review.
function alignAirtimes(rows, now, batch) {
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
    const exact = batch?.season === row.season_number ? batch.first : precise.get(key(row));
    if (!exact) return row;
    const offset = exact.air_timestamp - row.air_timestamp;
    const named = row.name && row.name === exact.name && !/^(?:episode ?\d+|tba|tbd)$/i.test(row.name);
    if (offset < 0 || offset >= 30 * 3600000 || (offset >= 86400000 && !named)) return row;
    if (row.air_timestamp <= now && exact.air_timestamp > now && batch?.season !== row.season_number) delayed++;
    return { ...row, air_date: exact.air_date, air_timestamp: exact.air_timestamp };
  });
  return { aligned, delayed };
}

// Reviewed regular seasons in the 2026-10-15 archive, cross-checked against
// TheTVDB 70800 and Cinemeta's tt5102262 episode list. These are historical
// counts only. Neither source supplies trustworthy times for the undated tail.
const reviewedHistory = new Map([
  [13553, { imdb: "tt0360300", seasons: [13], datedThrough: 6, date: "2002-06-29" }],
  [83615, { imdb: "tt5102262", seasons: [26, 22], datedThrough: 17, date: "2005-12-26" }],
]);

function historicalCoverage(show, evidence, regular, released, now) {
  const { tmdbCatalogue: catalogue, sources, cached, ceiling } = evidence;
  if (show.media_type !== "tv" || !show.tmdb_id || cached || ceiling != null ||
      sources.tmdb?.releasedEpisodes == null || catalogue?.providerShowId !== "tmdb:tv:" + show.tmdb_id ||
      !(released < sources.tmdb.totalEpisodes)) return null;
  const counts = new Map(catalogue.seasonEpisodeCounts?.map(s => [s.seasonNumber, s.episodeCount]));
  const review = reviewedHistory.get(show.tmdb_id);
  const season = review?.seasons.length ?? Math.max(...counts.keys());
  if (!catalogue.exactSeasonNumbers?.includes(season)) return null;
  const dated = regular.filter(row => row.season_number === season && row.source_provider === "tmdb")
    .sort((a, b) => a.episode_number - b.episode_number);
  const last = dated.at(-1);
  // Age flags a possible data gap. It can never make an episode available.
  if (!last || !(last.air_timestamp <= now - 5 * 366 * 86400000) ||
      last.episode_number >= counts.get(season) ||
      regular.some(row => row.season_number === season && row.air_timestamp > now)) return null;
  if (!review) return { uncertain: true };
  const covered = review.seasons.reduce((sum, size) => sum + size, 0);
  const later = regular.filter(row => row.season_number > season && row.air_timestamp <= now);
  if (released >= covered + later.length) return null;
  // Full hydration can count only dated episodes even after a new season
  // starts. A summary including the old season needs no adjustment.
  const missing = counts.get(season) - review.datedThrough;
  if (show.imdb_id !== review.imdb || now < Date.parse("2026-10-15") || sources.tvmaze ||
      review.seasons.some((size, i) => counts.get(i + 1) !== size) ||
      !(show.total_episodes >= covered && sources.tmdb.totalEpisodes >= covered + later.length) ||
      last.air_date !== review.date || last.episode_number !== review.datedThrough ||
      dated.length !== review.datedThrough ||
      dated.some((row, i) => row.episode_number !== i + 1 || row.provider_show_id !== catalogue.providerShowId) ||
      later.some(row => row.provider_show_id !== catalogue.providerShowId ||
        !catalogue.exactSeasonNumbers.includes(row.season_number) || !(row.episode_number <= counts.get(row.season_number))) ||
      new Set(later.map(row => row.season_number + ":" + row.episode_number)).size !== later.length ||
      released + missing !== covered + later.length) return { uncertain: true };
  return { season, covered, datedReleased: released, missing };
}

export function resolveCatalogue(show, evidence, now) {
  const { rows, sources, ceiling, tmdbCatalogue, cached } = evidence;
  const numbered = rows.filter(r => r.season_number > 0 && r.episode_number > 0);
  const batch = seasonPremiere(numbered, show, tmdbCatalogue, sources.tmdb);
  const timed = singleTimedRelease(show, numbered, sources, now);
  const { aligned: regular, delayed } = alignAirtimes(timed?.rows ?? numbered, now, batch);
  const events = dedupeProviderEventsForReleaseFact(regular, now, show);
  const aired = events.filter(row => row.air_timestamp <= now);
  const future = dedupeSingleShowEventsForSchedule(events.filter(row => row.air_timestamp > now));
  const primary = show.media_type === "anime" ? sources.anilist :
    show.tmdb_id ? sources.tmdb : sources.tvmaze;
  const dense = getDenseTmdbReleasedEpisodeCeiling(show, regular, aired, now);
  const cachedCount = cached ? cachedTmdbCount(tmdbCatalogue, regular, now) : null;
  const reported = timed ? timed.released : primary?.releasedEpisodes != null
    ? Math.max(0, primary.releasedEpisodes - (primary === sources.tmdb ? delayed : 0))
    : cachedCount ?? dense ?? aired.length;
  // TMDB can either include today's batch already or still report yesterday's
  // count. Cap once so a lagging summary cannot lose a second batch.
  const released = batch && batch.start <= now && now < batch.first.air_timestamp
    ? Math.min(reported, batch.previous) : reported;
  const declared = primary?.totalEpisodes ?? (cached && tmdbCatalogue?.seasonEpisodeCounts?.length
    ? tmdbCatalogue.seasonEpisodeCounts.reduce((n, s) => n + s.episodeCount, 0)
    : show.total_episodes);
  const holds = [];
  const history = evidence.holds?.length ? null : historicalCoverage(show, evidence, regular, released, now);
  const releasedEpisodes = Math.min(released + (history?.missing ?? 0), ceiling ?? Infinity);
  const fixedTotal = primary?.totalEpisodes != null;
  const totalEpisodes = Math.max(declared ?? 0, releasedEpisodes + (fixedTotal ? 0 : future.length));
  const upcoming = future.filter(r => r.air_timestamp <= now + scheduleLookaheadMs);
  if (history?.uncertain) holds.push("unverified-historical-gap");
  if (!cached && primary?.releasedEpisodes == null) holds.push("missing-primary-count");
  if (findProviderReleaseDateConflicts(regular, now).length) holds.push("conflicting-dates");
  if (show.total_episodes > totalEpisodes) holds.push("shrinking-total");
  if (isTerminalLifecycleStatus(show.show_status) && !future.length &&
      (releasedEpisodes < totalEpisodes || !releasedEpisodes)) holds.push("incomplete-ended");
  if (!releasedEpisodes && !future.length) holds.push("no-release-evidence");
  if (fixedTotal && releasedEpisodes + future.length > totalEpisodes) holds.push("schedule-exceeds-total");
  if (show.tmdb_id && sources.tvmaze?.releasedEpisodes > releasedEpisodes &&
      ceiling == null && !primary?.completeRegularSeasonHydration) holds.push("unverified-extra");
  if (evidence.holds) holds.push(...evidence.holds);
  return {
    releasedEpisodes, totalEpisodes, holds, events, aired, future, history, batch,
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
  if (catalogue.history?.covered && (watched + viewer.remaining_episodes < catalogue.history.covered ||
      watched + viewer.remaining_episodes > catalogue.releasedEpisodes)) {
    return "historical-progress-conflict";
  }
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
    if (!shadow && fact.timedReleaseAt && now >= fact.timedReleaseAt) {
      released += fact.timedReleaseCount ?? 1;
      latest = fact.nextScheduled;
    }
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
    // Restoring a historical count is never a premiere or a status change.
    if (shadow && fact.history?.covered && released === fact.history.covered) {
      remainingEpisodes = imported;
    } else if (remainingEpisodes > 0 && latest && applySignal) {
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
