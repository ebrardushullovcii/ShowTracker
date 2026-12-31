import { selectStills, selectVideos, tmdbImagePath, type TmdbImage, type TmdbVideo } from "../media/select";
import type { ArtImage, GalleryVideo } from "../media/types";
import { getCached, setCached } from "./cache";
import { resolveTmdbTitle } from "./media-gallery";
import { findTmdbByImdbId, getTmdbSeasonDetails, requestTmdb } from "./tmdb";
import type { NormalizedEpisode, NormalizedShow } from "./types";

/** Short, because the days around a premiere are when stills and guests are filled in. */
const TTL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_VOTES = 10;
const MAX_STILLS = 24;
const MAX_GUESTS = 20;
const MAX_DIRECTORS = 3;
const MAX_WRITERS = 4;
const PROFILE_BASE = "https://image.tmdb.org/t/p/w185";

export type EpisodePerson = { id: string; name: string; role?: string; photoUrl?: string };

export type EpisodeDetails = {
  overview?: string;
  runtime?: number;
  /** Null with too few votes to mean anything. */
  rating: number | null;
  /** TMDB's "finale", "mid_season" or "standard". */
  type: string | null;
  stillPath: string | null;
  stills: ArtImage[];
  videos: GalleryVideo[];
  guests: EpisodePerson[];
  directors: EpisodePerson[];
  writers: EpisodePerson[];
};

type TmdbPerson = { id: number; name?: string | null; profile_path?: string | null };
export type TmdbEpisodePayload = {
  id: number;
  name?: string | null;
  overview?: string | null;
  air_date?: string | null;
  runtime?: number | null;
  still_path?: string | null;
  vote_average?: number | null;
  vote_count?: number | null;
  episode_type?: string | null;
  crew?: (TmdbPerson & { job?: string | null; department?: string | null })[] | null;
  guest_stars?: (TmdbPerson & { character?: string | null; order?: number | null })[] | null;
  images?: { stills?: TmdbImage[] | null } | null;
  videos?: { results?: TmdbVideo[] | null } | null;
};

type TmdbRow = { id: number; episode_number: number; name?: string | null; air_date?: string | null };
type TmdbSeasonRow = { season_number: number; air_date?: string | null };

/** The calendar day a date names, as a number to compare. */
function dayNumber(date?: string | null): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? "");
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS : null;
}

const PARTS: Record<string, string> = { one: "1", i: "1", two: "2", ii: "2", three: "3", iii: "3", four: "4", iv: "4" };

/** Null for a missing title and for "Episode 5", which every show has. */
function titleKey(name?: string | null): string | null {
  const plain = (name ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFKC").toLowerCase()
    .replace(/&/g, " and ").replace(/['’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    // "Finale, Part Two", "Finale (2)" and "Finale Part II" are one title.
    .replace(/ (?:part|pt) (\w+)$/, (_, part: string) => ` ${PARTS[part] ?? part}`);
  return !plain || /^(episode|ep|folge|aflevering) ?\d+$/.test(plain) || /^\d+$/.test(plain) ? null : plain;
}

const sameTitle = (a?: string | null, b?: string | null) => titleKey(a) !== null && titleKey(a) === titleKey(b);

/** Whether TMDB's answer is about this very episode. Numbers alone are not enough: catalogues count differently. */
export function isSameEpisode(payload: Pick<TmdbEpisodePayload, "id" | "name" | "air_date">, episode: NormalizedEpisode) {
  const known = /^tmdb-episode:(\d+)$/.exec(episode.id);
  if (known) return Number(known[1]) === payload.id;
  // Two episodes can come out on one day. Where both have a title of their own, the titles decide.
  if (titleKey(payload.name) !== null && titleKey(episode.name) !== null && !sameTitle(payload.name, episode.name)) return false;
  const theirs = dayNumber(payload.air_date);
  const ours = dayNumber(episode.airDate);
  if (theirs !== null && ours !== null) return Math.abs(theirs - ours) <= 1;
  return sameTitle(payload.name, episode.name);
}

/**
 * The TMDB row for an anime episode. The day has to agree, and so does its number, its title,
 * or its place counted from the day this part of the series began. Several that fit are none.
 */
export function matchAnimeRow(
  rows: readonly TmdbRow[],
  episode: Pick<NormalizedEpisode, "episodeNumber" | "name" | "airDate">,
  firstAired?: string
): TmdbRow | null {
  const day = dayNumber(episode.airDate);
  if (day === null) return null;
  const near = (date: string | null | undefined, to: number | null) => {
    const at = dayNumber(date);
    return at !== null && to !== null && Math.abs(at - to) <= 1;
  };
  const start = rows.findIndex((row) => near(row.air_date, dayNumber(firstAired)));
  const sameDay = rows.map((row, at) => ({ row, at })).filter(({ row }) => near(row.air_date, day));
  const titled = sameDay.filter(({ row }) => sameTitle(row.name, episode.name));
  if (titled.length === 1) return titled[0].row;
  const placed = sameDay.filter(({ row, at }) => start >= 0
    ? at - start + 1 === episode.episodeNumber
    : row.episode_number === episode.episodeNumber);
  return placed.length === 1 ? placed[0].row : null;
}

const VOICE = /\s*\((?:voice|uncredited voice)\)\s*$/i;

function toPerson(person: TmdbPerson, role?: string | null): EpisodePerson {
  return {
    id: `tmdb:person:${person.id}`,
    name: person.name!.trim(),
    role: role?.replace(VOICE, "").trim() || undefined,
    photoUrl: person.profile_path ? `${PROFILE_BASE}${person.profile_path}` : undefined,
  };
}

function uniquePeople(people: EpisodePerson[], limit: number) {
  return [...new Map(people.map((person) => [person.id, person])).values()].slice(0, limit);
}

/** The first of these jobs that anyone is credited with. An animated episode lists hundreds of others. */
const DIRECTING = [["Director"], ["Episode Director", "Co-Director"]];
const WRITING = [["Writer", "Teleplay", "Screenplay"], ["Story", "Series Composition"]];

function crewFor(crew: NonNullable<TmdbEpisodePayload["crew"]>, choices: string[][], limit: number) {
  for (const jobs of choices) {
    const people = crew.filter((person) => person.name?.trim() && jobs.includes(person.job ?? ""));
    if (people.length) return uniquePeople(people.map((person) => toPerson(person)), limit);
  }
  return [];
}

export function selectEpisodeDetails(payload: TmdbEpisodePayload, episode: NormalizedEpisode): EpisodeDetails {
  const stillPath = payload.still_path ?? null;
  const votes = payload.vote_count ?? 0;
  const guests = (payload.guest_stars ?? [])
    .filter((person) => person.name?.trim())
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || 0);
  return {
    overview: payload.overview?.trim() || undefined,
    runtime: payload.runtime && payload.runtime > 0 ? payload.runtime : undefined,
    rating: votes >= MIN_VOTES && payload.vote_average ? payload.vote_average : null,
    type: payload.episode_type ?? null,
    stillPath,
    stills: selectStills(payload.images?.stills, {
      seasonNumber: episode.seasonNumber,
      episodeNumber: episode.episodeNumber,
      name: episode.name ?? `Episode ${episode.episodeNumber}`,
      rating: 0,
      votes: 0,
      stillPath: tmdbImagePath(episode.stillUrl) ?? stillPath ?? undefined,
    }, MAX_STILLS),
    videos: selectVideos(payload.videos?.results),
    guests: uniquePeople(guests.map((person) => toPerson(person, person.character)), MAX_GUESTS),
    directors: crewFor(payload.crew ?? [], DIRECTING, MAX_DIRECTORS),
    writers: crewFor(payload.crew ?? [], WRITING, MAX_WRITERS),
  };
}

/** `id` is the TMDB episode a catalogue's row was matched to. */
type Place = { tmdbId: number; season: number; episode: number; id?: number };

async function animeSeasons(tmdbId: number, signal?: AbortSignal): Promise<TmdbSeasonRow[]> {
  const cacheKey = `episode-anime-seasons:${tmdbId}`;
  const cached = getCached<TmdbSeasonRow[]>(cacheKey);
  if (cached) return cached;
  const { seasons } = await requestTmdb<{ seasons?: TmdbSeasonRow[] | null }>(`/tv/${tmdbId}`, undefined, { signal });
  const rows = (seasons ?? []).map(({ season_number, air_date }) => ({ season_number, air_date }));
  setCached(cacheKey, rows, TTL_MS);
  return rows;
}

async function animeRows(tmdbId: number, season: number): Promise<TmdbRow[]> {
  const cacheKey = `episode-anime-rows:${tmdbId}:${season}`;
  const cached = getCached<TmdbRow[]>(cacheKey);
  if (cached) return cached;
  const details = await getTmdbSeasonDetails(tmdbId, season);
  const rows = (details.episodes ?? []).map(({ id, episode_number, name, air_date }) => ({ id, episode_number, name, air_date }));
  setCached(cacheKey, rows, TTL_MS);
  return rows;
}

async function placeAnime(show: NormalizedShow, episode: NormalizedEpisode, signal?: AbortSignal): Promise<Place | null> {
  const day = dayNumber(episode.airDate);
  if (day === null || show.anilistFormat === "MOVIE") return null;
  const title = await resolveTmdbTitle(show, signal);
  if (title?.mediaType !== "tv") return null;
  // The season on the air that day, and the one before it in case it ran on.
  const begun = (await animeSeasons(title.tmdbId, signal))
    .filter((season) => season.season_number > 0 && (dayNumber(season.air_date) ?? Infinity) <= day + 1)
    .sort((a, b) => b.season_number - a.season_number)
    .slice(0, 2);
  for (const { season_number } of begun) {
    const row = matchAnimeRow(await animeRows(title.tmdbId, season_number), episode, show.firstAired);
    if (row) return { tmdbId: title.tmdbId, season: season_number, episode: row.episode_number, id: row.id };
  }
  return null;
}

async function placeEpisode(show: NormalizedShow, episode: NormalizedEpisode, signal?: AbortSignal): Promise<Place | null> {
  if (show.mediaType === "movie") return null;
  if (show.mediaType === "anime") return placeAnime(show, episode, signal);
  let tmdbId = show.tmdbId;
  if (tmdbId === undefined && show.imdbId) {
    tmdbId = (await findTmdbByImdbId(show.imdbId))?.items.find((item) => item.mediaType === "tv")?.tmdbId;
  }
  return tmdbId === undefined ? null : { tmdbId, season: episode.seasonNumber, episode: episode.episodeNumber };
}

const isMissing = (error: unknown) => (error as { status?: number } | null)?.status === 404;

/**
 * Stills, videos, guests and credits of one episode, asked for when it is opened.
 * Null when TMDB does not have it, or has another one in its place. Throws when it could not be asked.
 */
export async function loadEpisodeDetails(
  show: NormalizedShow,
  episode: NormalizedEpisode,
  options: { originalLanguage?: string; signal?: AbortSignal } = {}
): Promise<EpisodeDetails | null> {
  const { signal } = options;
  const cacheKey = `episode-details:${show.id}:${episode.id}:${episode.seasonNumber}:${episode.episodeNumber}`;
  const cached = getCached<EpisodeDetails | "none">(cacheKey);
  if (cached) return cached === "none" ? null : cached;

  const place = await placeEpisode(show, episode, signal);
  let details: EpisodeDetails | null = null;
  if (place) {
    const original = options.originalLanguage ?? (show.mediaType === "anime" ? "ja" : undefined);
    const languages = [...new Set(["en", "null", ...(original ? [original] : [])])].join(",");
    try {
      const payload = await requestTmdb<TmdbEpisodePayload>(
        `/tv/${place.tmdbId}/season/${place.season}/episode/${place.episode}`,
        { append_to_response: "images,videos", include_image_language: languages, include_video_language: languages },
        { signal }
      );
      if (place.id === undefined ? isSameEpisode(payload, episode) : payload.id === place.id) details = selectEpisodeDetails(payload, episode);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  setCached(cacheKey, details ?? "none", TTL_MS);
  return details;
}
