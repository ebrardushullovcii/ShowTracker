import {
  distinctTitle, heldTargets, listingHold, matchRelease, possiblePositions, validReleaseGroup,
} from "../lib/tracking/release-matching.ts";

// Public, independently verified release information. The existing worker
// reads this registry once per show, never once per viewer. Additional
// announcements can be supplied by the operator without updating clients.
export const premieres = [{
  tmdbId: 232230, tvmazeId: 70766, imdbId: "tt28618556", day: "2027-01-16",
  source: "https://www.sina.cn/news/detail/5379589720507423.html",
  // No announced hour. Allow the entire confirmed day in the distributor's
  // time zone. TVMaze's synthetic noon stamp is not a broadcast time.
  dayEndsAt: "2027-01-17T00:00:00+08:00",
  anchor: { season: 1, episode: 13, id: 6342385, day: "2025-08-16" },
  previous: 13, episodeIds: [3872265], lastTvmazeId: 3289939,
  firstPosition: { season: 2, episode: 1 },
}];

const dayMs = 86400000;
const isDay = value => typeof value === "string" && Number.isFinite(Date.parse(value));
// Only the operator's reviewed notices are trusted. Neither an app payload
// nor a missing season is a release announcement.
function reviewedNotices() {
  const config = process.env.SHOWTRACKER_VERIFIED_PREMIERES;
  if (!config) return [];
  try {
    const list = JSON.parse(config);
    if (Array.isArray(list)) return list.filter(n => n?.anchor?.id && Array.isArray(n.episodeIds) &&
      n.episodeIds.length && n.episodeIds.every(Number.isSafeInteger) && /^https:\/\//.test(n.source));
  } catch { /* Do not stop the ordinary catalogue refresh. */ }
  return [];
}
const configured = reviewedNotices();
export function releaseNotice(item, additional = configured) {
  if (item.media_type !== "tv" || !item.tmdb_id || !item.tvmaze_id || !item.imdb_id) return null;
  const candidates = [...premieres, ...additional].filter(n =>
    n.tmdbId === item.tmdb_id && n.tvmazeId === item.tvmaze_id && n.imdbId === item.imdb_id);
  return candidates.length === 1 ? candidates[0] : null;
}

function string(value, limit) {
  return typeof value === "string" ? value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, limit) : undefined;
}

function record(e, tmdb) {
  const runtime = e.runtime;
  return {
    id: e.id, season: tmdb ? e.season_number : e.season,
    episode: tmdb ? e.episode_number : e.number, day: tmdb ? e.air_date : e.airdate,
    title: string(e.name, 160),
    ...(Number.isSafeInteger(runtime) && runtime > 0 && runtime < 1000 && { runtime }),
  };
}

// Called only for a reviewed show's season(s). Never fill a date from
// a season count or from a viewer's progress.
export function readCanonical(notice, details, seasons) {
  if (!notice || details?.id !== notice.tmdbId || details.external_ids?.imdb_id !== notice.imdbId) return null;
  const summaries = details.seasons?.filter(s => s.season_number > 0 && s.episode_count > 0);
  if (!summaries?.length || summaries.reduce((sum, s) => sum + s.episode_count, 0) !== details.number_of_episodes) return null;
  if (new Set(summaries.map(s => s.season_number)).size !== summaries.length) return null;
  const prior = summaries.filter(s => s.season_number < notice.anchor.season).reduce((n,s) => n+s.episode_count,0);
  const rows = [];
  for (const s of summaries.filter(s => s.season_number >= notice.anchor.season)) {
    const found = seasons.filter(q => q?.season_number === s.season_number);
    if (found.length !== 1 || found[0].episodes?.length !== s.episode_count ||
        (s.id && found[0].id !== s.id)) return null;
    for (const ep of found[0].episodes) {
      if (ep.show_id !== notice.tmdbId || ep.season_number !== s.season_number ||
          !Number.isSafeInteger(ep.episode_number) || ep.episode_number < 1) return null;
      rows.push(record(ep, true));
    }
  }
  rows.sort((a,b) => a.season - b.season || a.episode - b.episode);
  const anchor = rows[notice.previous - prior - 1];
  if (anchor?.id !== notice.anchor.id || anchor.season !== notice.anchor.season ||
      anchor.episode !== notice.anchor.episode || anchor.day !== notice.anchor.day) return null;
  // Keep undated places in the window. Removing them could shift a later
  // episode to an earlier position. An undated future episode strictly after
  // the noticed premiere batch must not block canonical matching.
  const slice = rows.slice(notice.previous - prior);
  const result = [anchor];
  let trailingTitles = [], movedTo;
  for (let i = 0; i < slice.length; i++) {
    const episode = slice[i];
    if (!isDay(episode.day)) {
      const dated = result.length - 1;
      // An undated first row means TMDB has no premiere on the day, even when
      // the following week is dated. A partly dated batch, or a row dated on
      // the announced day after a gap, is not usable.
      if ((dated > 0 && dated < notice.episodeIds.length) || slice.slice(i + 1).some(e =>
        isDay(e.day) && Date.parse(e.day) <= Date.parse(notice.day) + dayMs)) return null;
      trailingTitles = slice.slice(i).map(e => e.title).filter(Boolean);
      break;
    }
    // A regular episode between the last season and the premiere moves every
    // later position. It must not be mistaken for the premiere itself.
    if (Date.parse(episode.day) < Date.parse(notice.day) - dayMs) return null;
    if (Date.parse(episode.day) > Date.parse(notice.day) + dayMs) {
      // The next episode can keep its own day when only the premiere moved.
      if (slice.slice(i + 1, i ? undefined : notice.episodeIds.length).some(e => e.day && Number.isFinite(Date.parse(e.day)) &&
          Date.parse(e.day) <= Date.parse(notice.day) + dayMs)) return null;
      trailingTitles = slice.slice(i).map(e => e.title).filter(Boolean);
      // Nothing is left on the announced day, and the next row has a later one.
      if (result.length === 1) movedTo = episode.day;
      break;
    }
    result.push(episode);
  }
  if (movedTo) Object.defineProperty(result, "movedTo", { value: movedTo });
  if (trailingTitles.length) {
    Object.defineProperty(result, "trailingTitles", { value: trailingTitles });
  }
  return result;
}

export function readEarlyListing(notice, entries) {
  if (!notice || !Array.isArray(entries) || !entries.length) return null;
  const previous = entries.filter(e => e.type === "regular" && e.id &&
    /^\d{4}-\d{2}-\d{2}$/.test(e.airdate) && e.airdate < notice.day);
  const history = !!notice.lastTvmazeId && previous.length >= notice.previous &&
    previous.some(e => e.id === notice.lastTvmazeId) &&
    new Set(previous.map(e => e.id)).size === previous.length &&
    new Set(previous.map(e => [e.season, e.number].join(":"))).size === previous.length;
  const episodes = [];
  for (const id of notice.episodeIds) {
    const matching = entries.filter(e => e?.id === id);
    if (!matching.length && history) return { withdrawn: true };
    if (matching.length !== 1) return null;
    const e = matching[0];
    if (history && (e.type === "insignificant_special" || e.type === "significant_special" ||
        (e.type === "regular" && (e.airdate === "" || e.airdate === null)))) return { withdrawn: true };
    if (e.type !== "regular" || !e.airdate ||
        entries.filter(x => x?.season === e.season && x?.number === e.number).length !== 1) return null;
    if (e.airdate !== notice.day) {
      if (!Number.isFinite(Date.parse(e.airdate)) || !history) return null;
      // A new day only counts when the whole batch has it.
      const moved = e.airdate > notice.day && notice.episodeIds.every(id =>
        entries.find(x => x?.id === id)?.airdate === e.airdate);
      return { withdrawn: true, ...(moved && { movedTo: e.airdate }) };
    }
    if (notice.firstPosition && (e.season !== notice.firstPosition.season ||
        e.number !== notice.firstPosition.episode + episodes.length)) return null;
    const precise = !!e.airtime && !!e.airstamp && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(e.airstamp);
    const availableAt = precise ? Date.parse(e.airstamp) :
      notice.dayEndsAt ? Date.parse(notice.dayEndsAt) : Date.parse(e.airdate) + dayMs;
    if (!Number.isFinite(availableAt)) return null;
    const image = e.image?.medium;
    episodes.push({ ...record(e, false), precise, availableAt, summary: string(e.summary, 360),
      ...(typeof image === "string" && /^https:\/\/static\.tvmaze\.com\//.test(image) && { image }) });
  }
  if (entries.some(e => e.type === "regular" && e.airdate === notice.day && !notice.episodeIds.includes(e.id))) return null;
  return { episodes };
}

// A shortened list can look like a normal answer. It proves nothing about the
// premiere unless every announced row is still in it.
export const missesPremiere = (notice, entries) => (entries ?? []).filter(e =>
  e.airdate === notice.day && (!e.type || e.type === "regular")).length < notice.episodeIds.length;

// An evening broadcast in the Americas is already the next day in UTC. Use the
// same range that validReleaseGroup accepts around the announced day.
const latestOpening = notice => Date.parse(notice.day) + 36 * 3600000;
const rowTime = row => row.air_timestamp ?? Date.parse(row.air_date);
const nearNotice = (notice, row) => {
  const at = rowTime(row);
  return at >= Date.parse(notice.day) - 14 * 3600000 && at <= latestOpening(notice);
};

// When the listing cannot be read, hold the premiere until it must be out.
// The cached exact time is best, also once it has passed. A date without an hour
// covers the whole day.
function noticeOpens(notice, rows) {
  if (notice.dayEndsAt) return Date.parse(notice.dayEndsAt);
  const { firstPosition: first, episodeIds } = notice;
  const cached = rows.filter(r => r.source_provider === "tvmaze" && nearNotice(notice, r) && (first
    ? r.season_number === first.season && r.episode_number >= first.episode &&
      r.episode_number < first.episode + episodeIds.length
    : r.season_number >= notice.anchor.season));
  if (!cached.length) return latestOpening(notice);
  const exact = cached.filter(r => /T/.test(r.air_date) && Number.isFinite(r.air_timestamp)).map(r => r.air_timestamp);
  return exact.length ? Math.max(...exact) : Date.parse(notice.day) + dayMs;
}

// Only real titles can prove that a row was displaced.
const trailingFields = primary => {
  const trailingTitles = primary.trailingTitles?.filter(distinctTitle);
  return trailingTitles?.length ? { trailingTitles } : {};
};

// TMDB can answer on a night that TVMaze does not. Its current rows replace the
// stored ones, so a row that TMDB removed can never be published by the timer.
// A later date withdraws the announcement, unless its accepted time has passed.
// Only Convex has that time.
export function evaluatePrimary(notice, primary) {
  if (!notice || !primary?.length) return;
  const anchorId = notice.anchor.id;
  if (primary.movedTo) return { anchorId, targets: [], movedTo: primary.movedTo };
  return { anchorId, targets: primary.slice(1), ...trailingFields(primary) };
}

// Without a new day from TMDB, TVMaze's goes next to a withdrawal that has none. Convex
// only uses it while it knows no other day.
export const tvmazeDay = (notice, listing) => listing.movedTo
  ? { anchorId: notice.anchor.id, targets: [], movedTo: listing.movedTo } : undefined;

// TMDB moved the premiere, so an earlier row from TVMaze is out of date, also one
// for a day in between. Once TMDB's own date arrives only the announced day is.
// A local broadcast on the new day can start on the UTC day before it.
export function outdatedRows(notice, movedTo, rows, prior, now) {
  const day = Date.parse(movedTo ?? "");
  if (!notice || !movedTo || (prior > notice.previous && now < day)) return [];
  return rows.filter(r => r.source_provider === "tvmaze" && r.season_number >= notice.anchor.season &&
    (nearNotice(notice, r) || (now < day && rowTime(r) > latestOpening(notice) && rowTime(r) < day - 14 * 3600000)));
}

// Do not let the later title of an older episode or a recap open a new
// season on Home. A row contributes to availability only after its day.
export function evaluateNotice(notice, primary, secondary, now) {
  if (!notice || !secondary) return null;
  // Positive withdrawal evidence from complete TVMaze history invalidates an
  // armed announcement even while TMDB is temporarily unavailable or incomplete.
  // The new day keeps a watch confirmed early out of the count until then.
  // TVMaze's own day goes through tvmazeDay, so it cannot replace a stored one.
  const movedTo = primary?.movedTo;
  const withdrawal = { withdrawal: notice.episodeIds, ...(movedTo && { movedTo }) };
  if (secondary.withdrawn) return withdrawal;
  if (!primary?.length || !secondary.episodes?.length) return null;
  const [anchor, ...targets] = primary;
  if (anchor.id !== notice.anchor.id || anchor.day !== notice.anchor.day) return null;
  // An empty target list would still open the early listing on the old day. Also
  // report a new day that has arrived, because a later one can be stored. Convex
  // knows whether the listing already opened and then ignores this.
  if (primary.movedTo) return withdrawal;
  const { tmdbId, tvmazeId, imdbId, previous, source } = notice;
  const group = { tmdbId, tvmazeId, imdbId, previous, source, anchor, episodes: secondary.episodes };
  if (!validReleaseGroup(group)) return null;
  const ready = episodesDueSoon(group, now);
  if (targets.length === 0) {
    return { group, phase: "waiting", targets: [], ready };
  }
  const match = matchRelease(group, primary, now, primary.trailingTitles);
  if (match.kind === "waiting") {
    const atRelease = Math.max(now, ...group.episodes.map(e => e.availableAt),
      ...targets.map(t => Date.parse(t.day)).filter(Number.isFinite));
    const projected = matchRelease(group, primary, atRelease, primary.trailingTitles);
    return {
      group, phase: "waiting", targets, ready,
      ...trailingFields(primary),
      ...(projected.kind === "review" && { ambiguous: true }),
    };
  }
  return { group, phase: match.kind, targets, ready: true, ...trailingFields(primary) };
}

function episodesDueSoon(group, now) {
  return group.episodes.every(e => e.availableAt <= now + 48 * 3600000);
}

// Report TMDB's own dated regular-episode count even when later episodes are
// undated or TMDB continued the same season, so stale checklistGaps retire.
export function tmdbCoverage(item, details, hydratedSeasons) {
  if (item.media_type !== "tv" || !item.tmdb_id || !item.tvmaze_id ||
      !item.imdb_id || details?.external_ids?.imdb_id !== item.imdb_id ||
      item.tmdb_id !== details.id || !Array.isArray(details.seasons)) return;
  const regular = details.seasons
    .filter(s => Number.isSafeInteger(s.season_number) && s.season_number > 0 &&
      Number.isSafeInteger(s.episode_count) && s.episode_count > 0)
    .sort((a, b) => a.season_number - b.season_number);
  if (!regular.length || new Set(regular.map(s => s.season_number)).size !== regular.length) return;
  const bySeason = new Map();
  for (const season of hydratedSeasons ?? []) {
    if (Number.isSafeInteger(season?.season_number) && Array.isArray(season.episodes)) {
      bySeason.set(season.season_number, season);
    }
  }
  const latestRefSeason = Math.max(
    details.last_episode_to_air?.season_number ?? 0,
    details.next_episode_to_air?.season_number ?? 0,
    ...bySeason.keys(),
  );
  let dated = 0;
  let lastDatedSeason = 0;
  for (const s of regular) {
    const hydrated = bySeason.get(s.season_number);
    if (hydrated) {
      const count = hydrated.episodes.filter(e =>
        e && e.show_id === details.id && e.season_number === s.season_number &&
        Number.isSafeInteger(e.episode_number) && e.episode_number >= 1 &&
        e.air_date && Number.isFinite(Date.parse(e.air_date))
      ).length;
      dated += count;
      if (count > 0) lastDatedSeason = s.season_number;
    } else if (s.season_number < latestRefSeason) {
      dated += s.episode_count;
      lastDatedSeason = s.season_number;
    }
  }
  if (dated <= 0 || lastDatedSeason <= 0) return;
  return { previous: dated, season: lastDatedSeason, entries: [] };
}

// A season number by itself is not proof of a return. Require a complete
// regular-season summary, the real final row and the same series IDs before
// holding any TVMaze dates out of Home. The dates still belong on Schedule.
export function checklistBoundary(item, details, seasons, now) {
  if (item.media_type !== "tv" || !item.tmdb_id || !item.tvmaze_id ||
      !item.imdb_id || details?.external_ids?.imdb_id !== item.imdb_id ||
      item.tmdb_id !== details.id || !Array.isArray(details.seasons)) return;
  const regular = details.seasons.filter(s => s.season_number > 0 && s.episode_count > 0)
    .sort((a,b) => a.season_number - b.season_number);
  const declared = regular.reduce((n,s) => n + s.episode_count, 0);
  if (!Number.isSafeInteger(declared) || declared !== details.number_of_episodes ||
      new Set(regular.map(s => s.season_number)).size !== regular.length) return;
  // TMDB often adds the next season before it has any dates. Those rows are
  // not a checklist yet, so the boundary stays at the last dated season.
  const isPlaceholder = s => {
    const full = seasons.find(q => q?.season_number === s.season_number);
    if (full) return Array.isArray(full.episodes) && full.episodes.every(e => !isDay(e?.air_date));
    return !isDay(s.air_date) && s.season_number > (details.last_episode_to_air?.season_number ?? Infinity);
  };
  let upcoming = false;
  while (regular.length && isPlaceholder(regular[regular.length - 1])) {
    regular.pop();
    upcoming = true;
  }
  const last = regular[regular.length - 1];
  const total = regular.reduce((n,s) => n + s.episode_count, 0);
  if (!last || total <= 0) return;
  const season = seasons.find(s => s?.season_number === last.season_number);
  if (!season?.episodes || season.episodes.length !== last.episode_count || (last.id && season.id !== last.id)) return;
  const tail = [...season.episodes].sort((a,b) => b.episode_number - a.episode_number)[0];
  if (!tail?.id || tail.season_number !== last.season_number || tail.show_id !== details.id ||
      !Number.isSafeInteger(tail.episode_number) || tail.episode_number < 1 || !Number.isFinite(Date.parse(tail.air_date)) ||
      season.episodes.some(e => !e.air_date || e.air_date > tail.air_date ||
        e.show_id !== details.id || e.season_number !== tail.season_number)) return;
  const next = details.next_episode_to_air;
  const finished = details.last_episode_to_air?.id === tail.id && Date.parse(tail.air_date) <= now &&
    (!next || (upcoming && next.season_number > last.season_number && !isDay(next.air_date)));
  // An unfinished season next to a placeholder proves nothing. Keep any
  // boundary that is already stored instead of reporting it as cleared.
  if (upcoming && !finished) return;
  return { previous: total, season: last.season_number, episode: tail.episode_number, day: tail.air_date, finished };
}

export function scheduleOnlyEntries(boundary, list, now) {
  if (!boundary || !Array.isArray(list) || !list.length) return;
  const { previous, season, episode, day, finished } = boundary;
  const coverage = { previous, season, entries: [] };
  if (!finished) return coverage;
  const anchor = list.filter(e => e.season === season && e.number === episode);
  if (anchor.length !== 1 || !(Math.abs(Date.parse(anchor[0].airdate) - Date.parse(day)) <= 3 * dayMs)) return;
  const next = list.filter(e => e.season === season + 1 && e.type === "regular" &&
    Number.isSafeInteger(e.number) && e.number > 0 && e.id && /^\d{4}-\d{2}-\d{2}$/.test(e.airdate));
  if (!next.length) return coverage;
  const opening = next.filter(e => e.number === 1);
  if (opening.length !== 1 || !(Date.parse(opening[0].airdate) >= Date.parse(day) + 14 * dayMs) ||
      new Set(next.map(e => e.number)).size !== next.length) return;
  coverage.entries = next.filter(e => Date.parse(e.airdate) >= now - 45 * dayMs &&
    Date.parse(e.airdate) <= now + 120 * dayMs)
    .map(e => ({ season: e.season, episode: e.number, day: e.airdate }));
  return coverage;
}

// Even a malformed notice response cannot fall through to the normal
// airtime path and promote the same unsupported coordinate. Keep the
// calendar, unless the provider explicitly classified it as a special.
// `dated` is TMDB's count of dated episodes, never its declared total. No
// rows means no evidence, so the caller can use what it already knows.
export function noticeGap(notice, dated, list) {
  if (!notice?.firstPosition || dated !== notice.previous || !Array.isArray(list)) return;
  const { season, episode } = notice.firstPosition;
  const rows = list.filter(e => e.season === season && Number.isSafeInteger(e.number) && e.number >= episode &&
    e.type === "regular" && /^\d{4}-\d{2}-\d{2}$/.test(e.airdate));
  if (!rows.length) return;
  return { previous: notice.previous, season: notice.anchor.season, entries: rows
    .map(e => ({ season: e.season, episode: e.number, day: e.airdate })) };
}

// When either provider fails, the worker still has yesterday's TVMaze rows. On
// release day they look released, although nobody confirmed a checklist entry.
export function outageGap({ notice, result, prior, rows, now }) {
  if (!notice) return;
  // A premiere that moved has nothing left to hold on the announced day.
  if ((result.listingUpdate && "withdrawal" in result.listingUpdate) || result.canonical?.movedTo) return;
  const known = result.checklistGap?.entries?.length ? result.checklistGap : undefined;
  // TMDB can answer on a night that TVMaze does not.
  const dated = result.sources?.tmdb ? result.coverage?.previous ?? result.tmdbReleasedEpisodes : undefined;
  const listed = (season, from) => rows.filter(r => r.source_provider === "tvmaze" && r.season_number === season &&
    Number.isSafeInteger(r.episode_number) && r.episode_number >= from && /^\d{4}-\d{2}-\d{2}/.test(r.air_date))
    .map(r => ({ season: r.season_number, episode: r.episode_number, day: r.air_date.slice(0, 10) }));
  if (typeof prior === "number" && prior > notice.previous) return;
  const opens = noticeOpens(notice, rows);
  // An exact time that already passed today is still the answer for today.
  const covered = notice.dayEndsAt ? opens : Math.max(opens, Date.parse(notice.day) + dayMs);
  if (!known && dated > notice.previous && now >= opens) return;
  const entries = known?.entries ??
    (notice.firstPosition ? listed(notice.firstPosition.season, notice.firstPosition.episode) : []);
  const gap = { previous: notice.previous, season: notice.anchor.season, entries };
  if (now < Date.parse(notice.day) - dayMs || now >= covered) return entries.length ? gap : undefined;
  // On release day the announcement alone is enough. The worker may have no
  // TVMaze rows yet, and TMDB can use any of its own numberings.
  const add = (season, episode, day) => {
    if (!gap.entries.some(e => e.season === season && e.episode === episode)) {
      gap.entries = [...gap.entries, { season, episode, day }];
    }
  };
  notice.episodeIds.forEach((_, i) => {
    if (notice.firstPosition) add(notice.firstPosition.season, notice.firstPosition.episode + i, notice.day);
    for (const p of possiblePositions(notice, i)) add(p.season, p.episode, notice.day);
  });
  for (const row of result.canonical?.slice(1) ?? []) add(row.season, row.episode, row.day);
  // Convex only stores positions in the current or the next season.
  gap.entries = gap.entries.filter(e => e.season === gap.season || e.season === gap.season + 1);
  return { ...gap, until: opens };
}

// A temporary episode never increments the common catalogue. Its exact
// clock belongs to the listing timer. A date-only episode has no clock.
// The same applies to a row TMDB already lists, until its announced time.
export function protectChecklist(payload, now = payload.reconciledAt ?? Date.now()) {
  const state = payload.listingUpdate?.phase === "waiting" ? payload.listingUpdate : null;
  const hold = state && listingHold(state, now);
  const pending = state && (hold || !state.targets.length) ? state.group : null;
  const gap = payload.checklistGap;
  const positions = [
    ...(pending?.episodes.slice(hold?.opened ?? 0) ?? []),
    ...(pending ? heldTargets(state, now).map(h => h.target) : []),
    ...(gap?.entries ?? []),
  ];
  if (!positions.length) return;
  const base = pending ? hold?.released ?? pending.previous : gap.previous;
  let prior;
  try { prior = JSON.parse(payload.expectedShowVersion)[1]; } catch { return; }
  // Existing normal episodes and watch coordinates must never be demoted
  // when a provider temporarily omits a season.
  if (typeof prior !== "number" || prior > base) return;
  const held = row => row && positions.find(e => e.season === row.seasonNumber && e.episode === row.episodeNumber &&
    Math.abs(Date.parse(e.day) - Date.parse(row.airDate)) <= 36 * 3600000);
  const validTiming = row => {
    const listing = pending && held(row);
    return listing?.precise === false ? { ...row, airDate: listing.day, airTimestamp: Date.parse(listing.day) } : row;
  };
  if (held(payload.nextScheduled)) {
    // A real TMDB row with an exact time already has a safe count and a timer.
    if (!state?.targets.length) {
      delete payload.timedReleaseAt;
      delete payload.timedReleaseCount;
    }
    payload.nextScheduled = validTiming(payload.nextScheduled);
  }
  if (payload.upcomingEpisodes) payload.upcomingEpisodes = payload.upcomingEpisodes.map(validTiming);
  if (held(payload.latestReleased)) {
    // Retain the calendar entry without sending a released signal.
    const earlier = payload.latestReleased;
    // Without a listing to confirm its number, it does not belong on the calendar.
    const alreadyThere = gap?.until || payload.upcomingEpisodes?.some(e => e.seasonNumber === earlier.seasonNumber &&
      e.episodeNumber === earlier.episodeNumber);
    if (!alreadyThere) payload.upcomingEpisodes = [...(payload.upcomingEpisodes ?? []), validTiming(earlier)];
    delete payload.latestReleased;
    payload.releaseState = payload.nextScheduled ? "upcoming" : "caught_up";
  }
  if (gap?.until && payload.releasedBatch) {
    payload.releasedBatch = payload.releasedBatch.filter(e => !held(e));
    if (!payload.releasedBatch.length) delete payload.releasedBatch;
  }
  const inBatch = count => count > base && count <= base + positions.length;
  if (inBatch(payload.releasedEpisodes)) payload.releasedEpisodes = base;
  // The exact timer needs the planned total to be above the released count.
  if (inBatch(payload.totalEpisodes) && !payload.timedReleaseAt) payload.totalEpisodes = base;
}
