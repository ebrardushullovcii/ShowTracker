import type { TrailerVideo } from "./types";

/** The fields of a TMDB `/videos` result that the picker reads. */
export type TrailerVideoSource = {
  key?: string | null;
  site?: string | null;
  type?: string | null;
  name?: string | null;
  official?: boolean | null;
  iso_639_1?: string | null;
  published_at?: string | null;
};

const YOUTUBE_KEY = /^[A-Za-z0-9_-]{11}$/;

// Studios file reaction videos, dubs, ticket spots and audio-described cuts as
// trailers and teasers. They play, but they are not what someone swiping for
// "what is this film like" wants to land on.
const OFF_TARGET =
  /\b(react(s|ion|ions|ing)?|recreation|dub(bed)?|audio[\s-]?descri\w*|tv spot|spot|promo|tickets?|countdown|sing[\s-]?along|sign language|bsl|asl|shorts?|vertical|recap|weeks ahead|now playing)\b/i;
// Not the studio's work at all. "Fan" alone would catch titles ("The Fan").
const FAN_MADE = /\b(fan[\s-]?(made|edit(ed)?|cut|trailer|film)|concept|parody|mash[\s-]?up|re-?cut|unofficial)\b/i;
// For someone deciding whether to start a series, a later season's trailer
// gives away what the first one sets up.
const LATER_SEASON = /\b(season|series|part|volume|vol\.?)\s*([2-9]|[1-9]\d|two|three|four|five|six|seven|eight|nine|ten)\b|\b(final|last|new) season\b|\bs([2-9]|0[2-9]|[1-9]\d)\b/i;
const HEADLINE = /\b(official|final|main|full|theatrical|launch)\b.*\btrailer\b|\btrailer\b.*\b(official|final)\b/i;

/** The season a trailer's own name speaks of. */
export function trailerNameSeason(name: string): number | null {
  const match = /\b(?:season|series)\s*(\d{1,2})\b/i.exec(name) ?? /第\s*(\d{1,2})\s*期/.exec(name);
  return match ? Number(match[1]) : null;
}

export function isYoutubeKey(value: unknown): value is string {
  return typeof value === "string" && YOUTUBE_KEY.test(value);
}

function publishedTime(value?: string | null) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : 0;
}

/**
 * Orders a title's playable YouTube trailers best first: trailers before
 * teasers, official before fan uploads, the preferred language before others,
 * a headline cut ("Official Trailer", "Final Trailer") before a special look,
 * and the newest of equals. For a `newcomer` to a series, trailers of its later
 * seasons go last. `strict` leaves out promos and recaps instead of ranking them last. Fan-made videos and everything that is not a trailer or
 * teaser on YouTube are left out.
 */
export function rankTrailerVideos(
  videos: readonly TrailerVideoSource[] | null | undefined,
  preferredLanguages: readonly string[] = ["en"],
  { newcomer = false, strict = false }: { newcomer?: boolean; strict?: boolean } = {}
): TrailerVideo[] {
  const seen = new Set<string>();
  const ranked: { video: TrailerVideo; score: number; time: number; order: number }[] = [];

  (videos ?? []).forEach((source, order) => {
    if (source.site !== "YouTube" || !isYoutubeKey(source.key) || seen.has(source.key)) return;
    const kind = source.type === "Trailer" ? "trailer" : source.type === "Teaser" ? "teaser" : null;
    if (!kind) return;
    seen.add(source.key);
    if (FAN_MADE.test(source.name ?? "")) return;

    const name = source.name?.trim() || (kind === "trailer" ? "Trailer" : "Teaser");
    const official = source.official === true;
    const language = source.iso_639_1 ?? undefined;
    const languageRank = language ? preferredLanguages.indexOf(language) : -1;
    const offTarget = OFF_TARGET.test(name);
    if (offTarget && strict) return;

    // Each term outweighs everything below it.
    const score =
      (offTarget ? 0 : 10_000) +
      (newcomer && LATER_SEASON.test(name) ? 0 : 5_000) +
      (kind === "trailer" ? 1_000 : 0) +
      (official ? 100 : 0) +
      (languageRank >= 0 ? 10 * (9 - Math.min(languageRank, 8)) : 0) +
      (HEADLINE.test(name) ? 1 : 0);

    ranked.push({
      video: { key: source.key, name, kind, official, language, publishedAt: source.published_at ?? undefined },
      score,
      time: publishedTime(source.published_at),
      order,
    });
  });

  return ranked
    .sort((a, b) => b.score - a.score || b.time - a.time || a.order - b.order)
    .map((entry) => entry.video);
}

export function youtubeWatchUrl(key: string) {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(key)}`;
}

/** For a trailer that no longer exists: a search for the title's trailer instead. */
export function youtubeSearchUrl(title: string) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title} trailer`)}`;
}
