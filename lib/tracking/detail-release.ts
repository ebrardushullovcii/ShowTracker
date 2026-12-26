import type { NormalizedEpisode } from "../api/types";
import { getEpisodeAvailabilityLabel, isEpisodeReleased } from "../show-detail-helpers";

type Slot = { season: number; episode: number; at: number };
export type DetailAirtimes = {
  tmdbId: number;
  afterAirtime: boolean;
  released: number | null;
  earlyWatches?: (Slot & { position?: number })[];
  postponed?: { season: number; episode: number; date: number }[];
  slots: Slot[];
};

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
  return episodes.map(e => {
    if (e.seasonNumber !== season) return e;
    const at = byNumber.get(e.episodeNumber) ?? (e.airDate === episodes[0].airDate ? premiere : undefined);
    const delay = delays.get(e.episodeNumber);
    if (delay && (at === undefined || at < delay)) {
      // A stale open checklist may still carry today's date. The revised
      // day is known, but it is not an exact early-confirmation time.
      const airDate = Date.parse(e.airDate ?? "") > delay ? e.airDate : new Date(delay).toISOString().slice(0, 10);
      return { ...e, airDate, postponedUntil: delay };
    }
    if (at === undefined) return e;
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
    ? isEpisodeReleased(episode.airDate, now) : episode.scheduledAt <= now.getTime();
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
