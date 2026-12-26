import type { NormalizedEpisode } from "../api/types";
import { DEXTER_FINALE, isFinaleTitle } from "../api/reviewed-tv";
import { getEpisodeAvailabilityLabel, isEpisodeReleased, parseEpisodeAirDate } from "../show-detail-helpers";

type Slot = { season: number; episode: number; at: number; broadcastDay?: string };
export type DetailAirtimes = {
  tmdbId: number;
  afterAirtime: boolean;
  released: number | null;
  earlyWatches?: (Slot & { position?: number; dateOnly?: boolean })[];
  postponed?: { season: number; episode: number; date: number }[];
  slots: Slot[];
};

// Date-only postponements are stored at UTC midnight. A viewer west of
// UTC should still see the hold until their checklist reaches that day.
export function localWatchHoldEnd(slot: { at: number; dateOnly?: boolean }) {
  if (!slot.dateOnly) return slot.at;
  const local = parseEpisodeAirDate(new Date(slot.at).toISOString().slice(0, 10));
  return Math.max(slot.at, local?.getTime() ?? slot.at);
}

// The day is local for marking and display. Removing a previously saved
// early watch still uses the more conservative localWatchHoldEnd.
export function localReleaseDay(tmdbId: number, season: number, episode: number, date: number) {
  if (tmdbId !== DEXTER_FINALE.tmdbId || season !== 2 || episode !== 10 ||
      date % 86400000 !== 0 || date < Date.parse(DEXTER_FINALE.broadcastDay)) return date;
  return parseEpisodeAirDate(new Date(date).toISOString().slice(0, 10))?.getTime() ?? date;
}

// An import and the phone's season response can disagree until the next
// update. A confirmation for nine released episodes must not remove a
// tenth mark just because its former clock has passed on the server.
export function omittedTimedWatches(
  timing: DetailAirtimes | null | undefined,
  offered: readonly Pick<NormalizedEpisode, "seasonNumber" | "episodeNumber">[],
  season?: number,
) {
  if (!timing) return [];
  const listed = new Set(offered.map(e => e.seasonNumber + ":" + e.episodeNumber));
  const omitted = new Set<string>();
  // A date-only entry may already be available locally while its saved
  // watch is still protected. Capture that promise even if it is listed.
  const now = Date.now();
  for (const slot of timing.earlyWatches ?? []) {
    if ((season === undefined || slot.season === season) && localWatchHoldEnd(slot) > now) {
      omitted.add(slot.season + ":" + slot.episode);
    }
  }
  for (const slot of [...timing.slots, ...(timing.earlyWatches ?? []), ...(timing.postponed ?? [])]) {
    if (season !== undefined && slot.season !== season) continue;
    const key = slot.season + ":" + slot.episode;
    if (!listed.has(key)) omitted.add(key);
  }
  return Array.from(omitted);
}

// A sheet can stay open across airtime or a calendar replacement. A fresh
// restriction can narrow the action, but an expired one cannot widen it.
export function watchExclusions(atOpen: Iterable<string>, atConfirm: Iterable<string>) {
  return new Set([...atOpen, ...atConfirm]);
}

// Only infer a shared time within the provider's broadcast day. A late
// network listing may cross midnight in UTC.
function matches(episode: NormalizedEpisode, at: number) {
  const date = episode.airDate ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return Date.parse(date) === at;
  const gap = at - Date.parse(date);
  return gap >= 0 && gap < 30 * 3600000;
}

export function applySeasonAirtimes(episodes: NormalizedEpisode[], timing?: DetailAirtimes | null, now = Date.now()) {
  if (!timing || !episodes.length) return episodes;
  const season = episodes[0].seasonNumber;
  const slots = timing.slots.filter(s => s.season === season);
  const delays = new Map(timing.postponed?.filter(p => p.season === season && p.date > now)
    .map(p => [p.episode, p.date]));
  if (!slots.length && !delays.size) return episodes;
  const first = slots.find(s => s.episode === 1);
  const premiere = first && !delays.has(1) && episodes.length > 1 &&
    episodes.every((e, i) => e.seasonNumber === season && e.episodeNumber === i + 1) &&
    matches(episodes[0], first.at) ? first.at : undefined;
  const byNumber = new Map(slots.map(s => [s.episode, s.at]));
  const stream = timing.tmdbId === DEXTER_FINALE.tmdbId && season === 2
    ? slots.find(s => s.episode === 10) : undefined;
  return episodes.map(e => {
    if (e.seasonNumber !== season) return e;
    const at = byNumber.get(e.episodeNumber) ?? (e.airDate === episodes[0].airDate ? premiere : undefined);
    const delay = delays.get(e.episodeNumber);
    if (delay && (at === undefined || at < delay)) {
      // A stale open checklist may still carry today's date. The revised
      // day is known, but it is not an exact early-confirmation time.
      const airDate = Date.parse(e.airDate ?? "") > delay ? e.airDate : new Date(delay).toISOString().slice(0, 10);
      return { ...e, airDate, postponedUntil: localReleaseDay(timing.tmdbId, season, e.episodeNumber, delay) };
    }
    if (at === undefined) return e;
    const d = DEXTER_FINALE;
    if (stream && e.episodeNumber === 10 && e.id === "tmdb-episode:" + d.episodeId && isFinaleTitle(e.name) &&
        (stream.at === d.at || stream.broadcastDay) &&
        (e.airDate === (stream.broadcastDay ?? d.broadcastDay) ||
          (!e.airDate && timing.released === 20 && stream.at <= now))) {
      return { ...e, airDate: new Date(stream.at).toISOString(), scheduledAt: stream.at };
    }
    const inferred = !byNumber.has(e.episodeNumber);
    // The server rejects a direct future coordinate even when the episode
    // list has an older date. Offer confirmation; never copy this conflict
    // to siblings or bring a later primary date forward.
    const pending = !inferred && at > now && Date.parse(e.airDate ?? "") < at;
    return matches(e, at) || pending ? { ...e, scheduledAt: at, inferredAirtime: inferred } : e;
  });
}

// Bulk actions never imply that someone watched an early release.
export function canIncludeInBulk(episode: NormalizedEpisode, now = new Date()) {
  if (episode.postponedUntil && now.getTime() < episode.postponedUntil) return false;
  return episode.scheduledAt === undefined
    ? (!episode.airDate && !!episode.releasedWithoutDate) || isEpisodeReleased(episode.airDate, now)
    : episode.scheduledAt <= now.getTime();
}

export function datedEpisodes(episodes: NormalizedEpisode[], now = Date.now(), confirmed?: NormalizedEpisode) {
  // The user can confirm before UTC midnight. Keep the provider's
  // broadcast-day membership for a later date-only import. The server
  // separately requires the corresponding count and exact pending slots.
  const through = confirmed?.scheduledAt && matches(confirmed, confirmed.scheduledAt)
    ? Math.max(now, Date.parse(confirmed.airDate!)) : now;
  return episodes.filter(e => e.airDate && Date.parse(e.airDate) <= through &&
    (!e.scheduledAt || e.scheduledAt <= now || matches(e, e.scheduledAt)) &&
    (e.postponedUntil === undefined || e.postponedUntil <= now)).map(e => e.episodeNumber);
}

export function countEligibleWatched(eligible: NormalizedEpisode[], keys: ReadonlySet<string>) {
  return eligible.filter(e => keys.has(e.seasonNumber + ":" + e.episodeNumber)).length;
}

export function countsInDetail(episode: NormalizedEpisode, afterAirtime: boolean, now = new Date()) {
  if (episode.scheduledAt === undefined || afterAirtime) return canIncludeInBulk(episode, now);
  return isEpisodeReleased(new Date(episode.scheduledAt).toISOString(), now);
}

const localClock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const calendarDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function detailAvailability(episode: NormalizedEpisode, now = new Date()) {
  if (episode.postponedUntil && now.getTime() < episode.postponedUntil) {
    return { ...getEpisodeAvailabilityLabel(episode.airDate, now), isReleased: false,
      stateLabel: "Rescheduled", stateClassName: "text-warning" };
  }
  const at = episode.scheduledAt;
  if (at === undefined && !episode.airDate && episode.releasedWithoutDate) {
    return { isReleased: true, dateLabel: "Air date unavailable", stateLabel: "Released", stateClassName: "text-success" };
  }
  if (at === undefined) return getEpisodeAvailabilityLabel(episode.airDate, now);
  const start = new Date(at);
  const today = start.toDateString() === now.toDateString();
  if (at <= now.getTime()) {
    const label = getEpisodeAvailabilityLabel(start.toISOString(), now);
    return today ? { ...label, dateLabel: "Aired at " + localClock.format(start) } : label;
  }
  const dateLabel = "Airs " + (today ? "" : calendarDate.format(start) + " ") + "at " + localClock.format(start);
  return { isReleased: false, canMarkEarly: !episode.inferredAirtime,
    dateLabel, stateLabel: "Upcoming", stateClassName: "text-warning" };
}
