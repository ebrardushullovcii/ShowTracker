import { DEXTER_FINALE, isFinaleTitle } from "../lib/api/reviewed-tv.ts";

// A cross-midnight network listing can be more than 24h after midnight on
// TMDB's date. Only trust that date when TVMaze explicitly supplied it too.
// Count the canonical episode's position, never TVMaze's historical extras.
const day = 86400000;
const key = (season, number) => season + ":" + number;
const name = text => String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const generic = text => /^(?:episode\d+|tba|tbd)?$/.test(name(text));
// TMDB appends a numbered crossover part to the network's common title.
const baseTitle = text => name(String(text).replace(/: Part \d+ \([IVX]+\)$/i, ""));
const positionKey = e => key(e.seasonNumber, e.episodeNumber);

function matchedRollovers(show, rows, sources, catalogue, startedAt) {
  const seasons = catalogue.seasonEpisodeCounts;
  if (!sources.tvmaze.rollovers?.length || !seasons?.length ||
      seasons.some((s, i) => s.seasonNumber !== i + 1 || !Number.isSafeInteger(s.episodeCount) ||
        s.episodeCount < 1)) return [];
  const matches = [];
  for (const [season, number, date, time] of sources.tvmaze.rollovers) {
    if (!catalogue.exactSeasonNumbers?.includes(season) || !Number.isSafeInteger(number) ||
        number < 1 || !(number <= seasons[season - 1]?.episodeCount)) continue;
    const primary = rows.filter(r => r.provider_show_id === catalogue.providerShowId &&
      r.season_number === season && r.episode_number === number);
    const network = rows.filter(r => r.provider_show_id === "tvmaze:" + show.tvmaze_id &&
      r.season_number === season && r.episode_number === number);
    const [t] = primary, [v] = network;
    if (primary.length !== 1 || network.length !== 1 || t.air_date !== date || v.air_date !== time ||
        Date.parse(date) !== t.air_timestamp || Date.parse(time) !== v.air_timestamp ||
        t.source_provider !== "tmdb" || v.source_provider !== "tvmaze" ||
        t.imdb_id !== show.imdb_id || v.imdb_id !== show.imdb_id ||
        t.inserted_at < startedAt || v.inserted_at !== t.inserted_at ||
        (!generic(t.name) && !generic(v.name) && name(t.name) !== name(v.name) &&
          baseTitle(t.name) !== name(v.name))) continue;
    // No inference across a multi-episode drop or a conflicting coordinate.
    if (rows.some(r => r !== t && r !== v && (r.air_date === date || r.air_timestamp === v.air_timestamp))) continue;
    // A season size is not a released count. For every hydrated season
    // through this slot, require an unbroken sequence of earlier dates.
    const earlier = rows.filter(r => r.provider_show_id === catalogue.providerShowId &&
      r.inserted_at >= startedAt && r.air_timestamp < t.air_timestamp);
    const gap = catalogue.exactSeasonNumbers.some(n => {
      if (n > season) return false;
      const expected = n === season ? number - 1 : seasons[n - 1]?.episodeCount;
      const seen = new Set(earlier.filter(r => r.season_number === n).map(r => r.episode_number));
      return seen.size !== expected || [...seen].some(i => !Number.isSafeInteger(i) || i < 1 || i > expected);
    });
    const previous = seasons.slice(0, season - 1).reduce((n, s) => n + s.episodeCount, 0);
    let position = previous + number;
    if (gap) {
      // With a missing or postponed episode, only count a fully fetched
      // history whose earlier coordinates agree on both services.
      if (!sources.tmdb.completeRegularSeasonHydration || earlier.length >= position - 1) continue;
      const aired = rows.filter(r => r.provider_show_id === v.provider_show_id &&
        r.inserted_at >= startedAt && r.air_timestamp < v.air_timestamp);
      const keys = new Set(aired.map(r => key(r.season_number, r.episode_number)));
      if (keys.size !== aired.length || earlier.length !== aired.length ||
          !earlier.every(r => keys.delete(key(r.season_number, r.episode_number)))) continue;
      position = earlier.length + 1;
    }
    matches.push({ position, date, episode: {
      seasonNumber: season, episodeNumber: number, name: generic(t.name) && !generic(v.name) ? v.name : t.name,
      airDate: new Date(v.air_timestamp).toISOString(), airTimestamp: v.air_timestamp,
    } });
  }
  return matches;
}

// CBS lists separate 9 and 10 PM Eastern slots. TVMaze currently puts both
// at 9, and TMDB currently lists only the first. Do not infer other doubles.
// https://www.paramountpressexpress.com/cbs-entertainment/shows/matlock/episodes/
function backToBack(show, rows, catalogue, fact, prior, startedAt, now, exact) {
  if (show.tmdb_id !== 226174 || show.tvmaze_id !== 66872 || show.imdb_id !== "tt26591147" ||
      prior < 35 || prior > 37 || !catalogue.exactSeasonNumbers?.includes(3)) return null;
  const date = "2027-01-21";
  const first = Date.parse("2027-01-22T02:00:00Z");
  const second = first + 3600000;
  const current = rows.filter(r => r.season_number === 3 && r.episode_number <= 2);
  const primary = current.filter(r => r.provider_show_id === catalogue.providerShowId);
  const maze = current.filter(r => r.provider_show_id === "tvmaze:66872").sort((a, b) => a.episode_number - b.episode_number);
  if (primary.filter(r => r.episode_number === 1).length !== 1 ||
      primary.filter(r => r.episode_number === 2).length > 1 ||
      primary.some(r => r.air_date !== date || r.source_provider !== "tmdb" ||
        (!generic(r.name) && name(r.name) !== name(maze[r.episode_number - 1]?.name))) ||
      current.some(r => r.inserted_at < startedAt || r.imdb_id !== show.imdb_id) ||
      maze.length !== 2 || maze[0].episode_number !== 1 || maze[1].episode_number !== 2 ||
      maze.some(r => r.source_provider !== "tvmaze" || Date.parse(r.air_date) !== r.air_timestamp) ||
      name(maze[0].name) !== "itsalwayspersonal" || name(maze[1].name) !== "workinggirls" ||
      maze[0].air_timestamp !== first || ![first, second].includes(maze[1].air_timestamp)) return null;
  const releases = [first, second].map((at, i) => ({ seasonNumber: 3, episodeNumber: i + 1,
    name: maze[i].name, airDate: new Date(at).toISOString(), airTimestamp: at }));
  const count = 35 + releases.filter(e => e.airTimestamp <= now).length;
  if (count < prior) return null;
  const later = fact.upcomingEpisodes.filter(e => e.seasonNumber !== 3 || e.episodeNumber > 2);
  const upcomingEpisodes = [...releases.filter(e => e.airTimestamp > now && e.airTimestamp <= now + 120 * day),
    ...later.map(e => exact.get(positionKey(e)) ?? e)];
  const nextScheduled = upcomingEpisodes[0];
  return { count, total: Math.max(show.total_episodes, first <= now + day ? 37 : 35), aligned: {
    sourceProvider: "cbs", upcomingEpisodes, nextScheduled,
    latestReleased: count > 35 ? releases[count - 36] :
      fact.latestReleased?.seasonNumber === 3 ? undefined : fact.latestReleased,
    releasedBatch: count === 37 ? releases : undefined,
    timedReleaseAt: count < 37 && nextScheduled?.airTimestamp <= now + day ? nextScheduled.airTimestamp : undefined,
  } };
}

// The distributor announced January 16, 2027 for Lord of Mysteries season 2.
// Only TVMaze currently carries the time. Retire the exception as soon as
// the canonical catalogue includes the new season or the listing moves.
function announcedPremiere(show, rows, sources, catalogue, fact, prior, startedAt, now) {
  if (show.tmdb_id !== 232230 || show.tvmaze_id !== 70766 || show.imdb_id !== "tt28618556" ||
      prior < 13 ||
      sources.tmdb.releasedEpisodes !== 13 || sources.tmdb.totalEpisodes !== 13 ||
      !sources.tmdb.completeRegularSeasonHydration || catalogue.seasonEpisodeCounts?.length !== 1 ||
      catalogue.seasonEpisodeCounts[0].seasonNumber !== 1 || catalogue.seasonEpisodeCounts[0].episodeCount !== 13 ||
      rows.some(r => r.source_provider === "tmdb" && r.season_number > 1)) return null;
  const network = rows.filter(r => r.provider_show_id === "tvmaze:70766" && r.season_number > 1);
  const e = network.find(r => r.season_number === 2 && r.episode_number === 1);
  if (!e || network.some(r => r !== e && (r.air_timestamp <= e.air_timestamp ||
      (r.season_number === 2 && r.episode_number === 1))) ||
      e.inserted_at < startedAt || e.imdb_id !== show.imdb_id ||
      !/^2027-01-16T.*(?:Z|[+-]\d\d:\d\d)$/.test(e.air_date) ||
      Date.parse(e.air_date) !== e.air_timestamp) return null;
  const aired = e.air_timestamp <= now;
  // Further episodes use normal publication. A later refresh must not
  // erase already published slots while the entire season is missing
  // upstream. Require a fresh, uninterrupted run, and never add to it.
  const published = network.filter(r => r.air_timestamp <= now).sort((a, b) => a.air_timestamp - b.air_timestamp);
  if (published.length > 1) {
    if (prior !== 13 + published.length || sources.tvmaze.releasedEpisodes !== prior ||
        show.total_episodes < prior || fact.latestReleased?.airTimestamp !== published.at(-1).air_timestamp ||
        fact.latestReleased.seasonNumber !== 2 || fact.latestReleased.episodeNumber !== published.length ||
        published.some((r, i) => r.season_number !== 2 || r.episode_number !== i + 1 ||
          r.inserted_at < startedAt || r.imdb_id !== show.imdb_id ||
          !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(r.air_date) || Date.parse(r.air_date) !== r.air_timestamp ||
          (i > 0 && r.air_timestamp <= published[i - 1].air_timestamp))) return null;
    return { count: prior, total: show.total_episodes, aligned: {} };
  }
  if (show.total_episodes > 14) return null;
  const count = aired ? 14 : 13;
  const release = aired ? fact.latestReleased : fact.nextScheduled;
  if (count < prior || sources.tvmaze.releasedEpisodes !== count ||
      release?.airTimestamp !== e.air_timestamp || release.seasonNumber !== 2 ||
      release.episodeNumber !== 1 || (!aired && e.air_timestamp > now + day)) return null;
  return { count, total: 14, aligned: { timedReleaseAt: aired ? undefined : e.air_timestamp } };
}

// Keep the two original listings untouched. Only publish the streaming
// slot while both fresh episode identities and the Friday still agree.
function streamingFinale(show, rows, sources, catalogue, fact, prior, startedAt, now) {
  const d = DEXTER_FINALE;
  if (show.media_type !== "tv" || show.tmdb_id !== d.tmdbId || show.tvmaze_id !== d.tvmazeId ||
      show.imdb_id !== d.imdbId || !sources.tmdb?.dexterFinale || !sources.tvmaze?.dexterFinale ||
      catalogue?.providerShowId !== "tmdb:tv:" + d.tmdbId || !catalogue.exactSeasonNumbers?.includes(2) ||
      catalogue.seasonEpisodeCounts?.length !== 2 ||
      catalogue.seasonEpisodeCounts.some((s, i) => s.seasonNumber !== i + 1 || s.episodeCount !== 10) ||
      show.total_episodes !== 20 || (prior !== 19 && prior !== 20) ||
      (prior === 20 && now < d.at) || ![19, 20].includes(sources.tvmaze.releasedEpisodes) ||
      rows.some(r => r.season_number > 2 || r.episode_number > 10)) return null;
  const pair = rows.filter(r => r.season_number === 2 && r.episode_number === 10);
  const t = pair.find(r => r.source_provider === "tmdb" && r.provider_show_id === catalogue.providerShowId);
  const v = pair.find(r => r.source_provider === "tvmaze" && r.provider_show_id === "tvmaze:" + d.tvmazeId);
  if (pair.length !== 2 || !t || !v || t.inserted_at !== v.inserted_at ||
      pair.some(r => !isFinaleTitle(r.name) || r.inserted_at < startedAt || r.imdb_id !== d.imdbId ||
        Date.parse(r.air_date) !== r.air_timestamp) ||
      ![d.broadcastDay, d.streamingDay].includes(t.air_date) ||
      v.air_date.slice(0, 10) !== d.streamingDay ||
      ![d.at, Date.parse(d.streamingDay + "T12:00:00Z")].includes(v.air_timestamp)) return null;
  const released = now >= d.at;
  const episode = { seasonNumber: 2, episodeNumber: 10, name: d.name,
    airTimestamp: d.at, airDate: new Date(d.at).toISOString() };
  const early = fact.latestReleased?.seasonNumber === 2 && fact.latestReleased.episodeNumber === 10;
  return { count: released ? 20 : 19, total: 20, aligned: {
    latestReleased: released ? episode : early ? undefined : fact.latestReleased,
    upcomingEpisodes: released ? [] : [episode], nextScheduled: released ? undefined : episode,
    timedReleaseAt: !released && d.at - now <= day ? d.at : undefined,
  } };
}

// A viewer who already watched the stream must not pin the Friday
// listing for everyone else. A fresh primary listing can retire it
// without deleting or inferring anything about that viewer's history.
function withdrawnFinale(show, rows, sources, catalogue, prior, startedAt, now) {
  const d = DEXTER_FINALE;
  if (show.tmdb_id !== d.tmdbId || show.tvmaze_id !== d.tvmazeId || show.imdb_id !== d.imdbId ||
      show.media_type !== "tv" || show.total_episodes !== 20 || (prior !== 19 && prior !== 20) ||
      ![19, 20].includes(sources.tmdb?.releasedEpisodes) ||
      rows.some(r => r.season_number > 2 || (r.season_number === 2 && r.episode_number > 10)) ||
      catalogue?.providerShowId !== "tmdb:tv:" + d.tmdbId || !catalogue.exactSeasonNumbers?.includes(2) ||
      catalogue.seasonEpisodeCounts?.length !== 2 ||
      catalogue.seasonEpisodeCounts.some((s, i) => s.seasonNumber !== i + 1 || s.episodeCount !== 10)) return null;
  const primary = rows.filter(r => r.source_provider === "tmdb" && r.provider_show_id === catalogue.providerShowId &&
    r.season_number === 2 && r.episode_number === 10 && r.imdb_id === d.imdbId && r.inserted_at >= startedAt);
  const [e] = primary;
  if (primary.length !== 1 || e.air_timestamp !== Date.parse(e.air_date) ||
      e.air_date < d.broadcastDay || !/^\d{4}-\d{2}-\d{2}$/.test(e.air_date)) return null;
  if (sources.tmdb.releasedEpisodes !== (e.air_timestamp <= now ? 20 : 19)) return null;

  // Resolve the replacement independently of viewer progress, including
  // the first import on its broadcast day. Only the matching day's clock
  // can refine a date. A different day's noon placeholder cannot.
  const network = rows.filter(r => r.source_provider === "tvmaze" && r.provider_show_id === "tvmaze:" + d.tvmazeId &&
    r.season_number === 2 && r.episode_number === 10);
  const [v] = network;
  const sameStory = isFinaleTitle(e.name) && isFinaleTitle(v?.name);
  const fresh = network.length === 1 && v.inserted_at === e.inserted_at && v.imdb_id === d.imdbId &&
    (sameStory || (v.name === e.name && !generic(e.name))) && Date.parse(v.air_date) === v.air_timestamp &&
    /T.*(?:Z|[+-]\d\d:\d\d)$/.test(v.air_date);
  // Beyond the one reviewed hour, use the provider's own timestamp.
  // Follow a changed Friday only when the two original episode IDs,
  // Friday stream and corresponding Sunday broadcast all still agree.
  const stream = fresh && sameStory && sources.tmdb.finaleDay === e.air_date &&
    sources.tvmaze?.finaleDay === v.air_date.slice(0, 10) &&
    new Date(v.air_timestamp).getUTCDay() === 5 &&
    Date.parse(sources.tvmaze.finaleDay) + 2 * day === e.air_timestamp &&
    (sources.tvmaze.finaleTime === v.air_timestamp ||
      (sources.tvmaze.finaleDay > d.streamingDay && v.air_timestamp <= now));
  const clock = fresh &&
    // Keep an explicit broadcast clock in the calendar even when it
    // is too early to arm the timer. Resolve the next broadcast day
    // before the first local midnight, including a placeholder hour.
    (sources.tvmaze?.finaleTime === v.air_timestamp || e.air_timestamp <= now + day) &&
    v.air_timestamp >= e.air_timestamp &&
    v.air_timestamp < e.air_timestamp + 30 * 3600000 &&
    (v.air_date.slice(0, 10) === e.air_date || sources.tvmaze?.rollovers?.some(
      ([season, number, day, time]) => season === 2 && number === 10 && day === e.air_date && time === v.air_date));
  const selected = clock || stream ? v : e;
  const episode = { seasonNumber: 2, episodeNumber: 10, name: sameStory ? d.name : e.name,
    airTimestamp: selected.air_timestamp, airDate: selected.air_date };
  const aired = selected.air_timestamp <= now;
  return { count: aired ? 20 : 19, total: 20, withdrawnFinale: !aired, aligned: {
    // Only a fresh, matched replacement may shorten a previous date-only
    // hold. A primary date or a stale timestamp alone is insufficient.
    ...(clock && sources.tvmaze && sameStory && { verifiedFinaleClock: true }),
    ...(stream && { streamingBroadcastDay: e.air_date }),
    latestReleased: aired ? episode : undefined, nextScheduled: aired ? undefined : episode,
    upcomingEpisodes: aired ? [] : [episode],
    timedReleaseAt: (clock || stream) && !aired && selected.air_timestamp - now <= day ? selected.air_timestamp : undefined,
  } };
}

export function broadcastRelease(show, rows, sources, catalogue, fact, prior, startedAt, now, previous, initialCorrection = false) {
  const streaming = streamingFinale(show, rows, sources, catalogue, fact, prior, startedAt, now);
  if (streaming) return streaming;
  const retired = withdrawnFinale(show, rows, sources, catalogue, prior, startedAt, now);
  if (retired) return retired;
  // The stored lifecycle may predate a revival. Use a fresh direct match
  // for this timing decision, without rewriting a viewer's status.
  const returning = show.show_status === "returning" ||
    (["ended", "canceled", "cancelled"].includes(show.show_status) && sources.tmdb?.verifiedReturning === true);
  if (!show.imdb_id || !show.tvmaze_id || !show.tmdb_id || show.media_type !== "tv" ||
      !returning || !sources.tvmaze || !sources.tmdb ||
      !Number.isSafeInteger(prior) || prior < 1 || fact.timedReleaseAt ||
      catalogue?.providerShowId !== "tmdb:tv:" + show.tmdb_id) return null;
  const matches = matchedRollovers(show, rows, sources, catalogue, startedAt);
  const exact = new Map(matches.map(m => [positionKey(m.episode), m.episode]));
  const double = backToBack(show, rows, catalogue, fact, prior, startedAt, now, exact);
  if (double && !rows.some(r => r.season_number === 3 && r.episode_number > 2 &&
      r.air_timestamp <= now)) return double;
  const premiere = announcedPremiere(show, rows, sources, catalogue, fact, prior, startedAt, now);
  if (premiere) return premiere;
  if (!matches.length) return null;
  const reported = sources.tmdb.releasedEpisodes;
  const delayed = matches.find(m => m.position === reported && m.episode.airTimestamp > now &&
    Date.parse(m.date) <= now);
  const count = delayed ? reported - 1 : reported;
  // After a verified double, the next single's date may already be in
  // the summary. Keep the last published slot while that single waits.
  const last = matches.find(m => m.position === count && m.episode.airTimestamp <= now) ??
    (delayed?.episode.seasonNumber === 3 && delayed.episode.episodeNumber === 3 &&
      count === 37 && double?.count === count ? { episode: double.aligned.latestReleased } : null);
  const next = matches.find(m => m.position === count + 1 && m.episode.airTimestamp > now);
  // If TMDB already includes this date, only the slot we just subtracted
  // can be armed. A partial history must never count a broadcast twice.
  if (next && next !== delayed && Date.parse(next.date) <= now) return null;
  // If the first verified correction had to wait through an outage, the
  // exact, paired S23 airing may already have passed. Keep its real time.
  const recovered = initialCorrection && last && last.episode.seasonNumber === 23 &&
    count > prior && last.episode.episodeNumber === count - 460;
  if ((!next && !last) || (count !== prior && !recovered && !(count === prior + 1 && last &&
      last.episode.airTimestamp >= now - 2 * day))) return null;
  const upcoming = new Map(fact.upcomingEpisodes.map(e => [positionKey(e), exact.get(positionKey(e)) ?? e]));
  if (delayed) upcoming.set(positionKey(delayed.episode), delayed.episode);
  const upcomingEpisodes = [...upcoming.values()].sort((a, b) => a.airTimestamp - b.airTimestamp);
  const nextScheduled = upcomingEpisodes[0];
  if (next && nextScheduled !== next.episode) return null;
  // Never re-signal an old backlog on first rollout. A previously published
  // exact timestamp may stay current indefinitely while a listing is unchanged.
  const retain = last && (recovered || last.episode.airTimestamp >= now - 2 * day ||
    previous?.airTimestamp === last.episode.airTimestamp && positionKey(previous) === positionKey(last.episode));
  if (!next && !retain) return null;
  const latestReleased = retain ? last.episode : delayed ? undefined : fact.latestReleased;
  const total = Math.max(show.total_episodes, count + Number(next?.episode.airTimestamp <= now + day));
  return { count, total, aligned: { latestReleased, nextScheduled, upcomingEpisodes,
    timedReleaseAt: next && next.episode.airTimestamp <= now + day ? next.episode.airTimestamp : undefined } };
}
