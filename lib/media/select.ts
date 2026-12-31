import { isYoutubeKey } from "../trailers/pick";
import type { ArtImage, ArtKind, GalleryVideo, MediaGallery, SceneEpisode, StillSeason } from "./types";

export const CAPS = { backdrops: 24, posters: 24, seasons: 30, logos: 8, videos: 24, stills: 24 } as const;

const IMAGE_BASE = "https://image.tmdb.org/t/p/";
const ASPECT: Record<ArtKind, number> = { backdrop: 16 / 9, poster: 2 / 3, season: 2 / 3, logo: 16 / 9, still: 16 / 9 };
/** AniList's banners are wide strips. */
const BANNER_ASPECT = 4.75;
/** The app cannot draw an SVG. */
const RASTER = /\.(png|jpe?g|webp)$/i;

export type TmdbImage = {
  file_path?: string | null;
  iso_639_1?: string | null;
  aspect_ratio?: number | null;
  width?: number | null;
  height?: number | null;
  vote_average?: number | null;
  vote_count?: number | null;
};
export type TmdbVideo = {
  key?: string | null;
  site?: string | null;
  type?: string | null;
  name?: string | null;
  official?: boolean | null;
  iso_639_1?: string | null;
  published_at?: string | null;
};
export type TmdbGalleryDetails = {
  id: number;
  original_language?: string | null;
  images?: { posters?: TmdbImage[]; backdrops?: TmdbImage[]; logos?: TmdbImage[] } | null;
  videos?: { results?: TmdbVideo[] } | null;
  seasons?: {
    season_number: number;
    name?: string | null;
    air_date?: string | null;
    episode_count?: number | null;
    poster_path?: string | null;
  }[] | null;
  last_episode_to_air?: { season_number?: number; episode_number?: number } | null;
  next_episode_to_air?: { season_number?: number } | null;
};

/** The file path in a TMDB image address of any size. */
export function tmdbImagePath(url?: string | null): string | null {
  return /^https?:\/\/image\.tmdb\.org\/t\/p\/[^/]+(\/[^/?#]+)/.exec(url ?? "")?.[1] ?? null;
}

function toArt(image: TmdbImage & { file_path: string }, kind: ArtKind, label: string, tag?: string): ArtImage {
  const width = image.width || undefined;
  const height = image.height || undefined;
  return {
    id: image.file_path,
    kind,
    path: image.file_path,
    width,
    height,
    aspect: width && height ? width / height : image.aspect_ratio || ASPECT[kind],
    language: image.iso_639_1 ?? null,
    label,
    tag,
  };
}

function uniqueImages(images: readonly TmdbImage[] | null | undefined, skip: ReadonlySet<string> = new Set()) {
  const seen = new Set(skip);
  return (images ?? []).filter((image): image is TmdbImage & { file_path: string } => {
    if (!image.file_path || seen.has(image.file_path)) return false;
    seen.add(image.file_path);
    return true;
  });
}

const lettered = (noun: string, language?: string | null) =>
  language ? `${noun} (${language.toUpperCase()})` : `Textless ${noun}`;

/** Sorted by `rank`, and otherwise in TMDB's own order, which weighs votes by how many there are. */
function ranked<T>(items: readonly T[], rank: (item: T) => number): T[] {
  return items
    .map((item, order) => ({ item, order, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map((entry) => entry.item);
}

/** Pictures without lettering first, and the one already at the top of the page after the others like it. */
export function selectBackdrops(images: TmdbImage[] | null | undefined, heroPath?: string | null) {
  return ranked(uniqueImages(images), (image) => (image.iso_639_1 ? 2 : image.file_path === heroPath ? 1 : 0))
    .slice(0, CAPS.backdrops)
    .map((image) => toArt(image, "backdrop", lettered("Backdrop", image.iso_639_1)));
}

export function selectPosters(
  images: TmdbImage[] | null | undefined,
  seasonPaths: ReadonlySet<string>,
  originalLanguage?: string | null
) {
  const known = new Set([null, undefined, "", "en", originalLanguage]);
  return ranked(uniqueImages(images, seasonPaths), (image) => (known.has(image.iso_639_1) ? 0 : 1))
    .slice(0, CAPS.posters)
    .map((image) => toArt(image, "poster", lettered("Poster", image.iso_639_1)));
}

/** One poster per season, in order. Specials are not a season. */
export function selectSeasonPosters(details: Pick<TmdbGalleryDetails, "seasons" | "images">) {
  const sizes = new Map((details.images?.posters ?? []).map((image) => [image.file_path, image]));
  const seasons = (details.seasons ?? [])
    .filter((season) => season.season_number > 0 && season.poster_path)
    .sort((a, b) => a.season_number - b.season_number);
  const seen = new Set<string>();
  const posters: ArtImage[] = [];
  for (const season of seasons) {
    const path = season.poster_path!;
    if (seen.has(path)) continue;
    seen.add(path);
    const name = `Season ${season.season_number}`;
    posters.push(toArt({ ...sizes.get(path), file_path: path }, "season", `${name} Poster`, name));
  }
  return posters.slice(0, CAPS.seasons);
}

export function selectLogos(images: TmdbImage[] | null | undefined, originalLanguage?: string | null) {
  const rank = (image: TmdbImage) => (image.iso_639_1 === "en" ? 0 : image.iso_639_1 === originalLanguage ? 1 : 2);
  return ranked(uniqueImages(images).filter((image) => RASTER.test(image.file_path)), rank)
    .slice(0, CAPS.logos)
    .map((image) => toArt(image, "logo", image.iso_639_1 ? `Logo (${image.iso_639_1.toUpperCase()})` : "Logo"));
}

const VIDEO_TYPES = ["Trailer", "Opening Credits", "Teaser", "Featurette", "Behind the Scenes", "Clip", "Bloopers"];

export function selectVideos(videos: TmdbVideo[] | null | undefined): GalleryVideo[] {
  const seen = new Set<string>();
  const playable = (videos ?? []).filter((video) => {
    if (video.site !== "YouTube" || !isYoutubeKey(video.key) || seen.has(video.key)) return false;
    seen.add(video.key);
    return true;
  });
  const typeRank = (type?: string | null) => {
    const at = VIDEO_TYPES.indexOf(type ?? "");
    return at < 0 ? VIDEO_TYPES.length : at;
  };
  return ranked(
    playable,
    (video) => (video.official ? 0 : 100) + typeRank(video.type) * 2 + (video.iso_639_1 === "en" ? 0 : 1)
  )
    .slice(0, CAPS.videos)
    .map((video) => ({
      key: video.key!,
      name: video.name?.trim() || video.type || "Video",
      type: video.type || "Video",
      official: video.official === true,
    }));
}

/** Seasons that have begun, so nothing from one still to come is given away. */
export function airedSeasons(details: Pick<TmdbGalleryDetails, "seasons" | "last_episode_to_air" | "next_episode_to_air">, today: string): StillSeason[] {
  const latest = details.last_episode_to_air;
  const next = details.next_episode_to_air?.season_number;
  return (details.seasons ?? [])
    .filter((season) => season.season_number > 0 && !!season.air_date && season.air_date <= today && season.episode_count !== 0)
    .sort((a, b) => a.season_number - b.season_number)
    .map((season) => ({
      seasonNumber: season.season_number,
      name: `Season ${season.season_number}`,
      // Only the season on the air has episodes still to come.
      aired: (latest?.season_number === season.season_number ? latest.episode_number : undefined) ?? season.episode_count ?? 1,
      finished: season.season_number !== next && season.season_number < (latest?.season_number ?? 0),
    }));
}

export function selectGallery(
  mediaType: "tv" | "movie",
  details: TmdbGalleryDetails,
  options: { heroPath?: string | null; originalLanguage?: string | null; today: string }
): MediaGallery {
  const language = details.original_language ?? options.originalLanguage;
  const seasons = mediaType === "tv" ? selectSeasonPosters(details) : [];
  const aired = mediaType === "tv" ? airedSeasons(details, options.today) : [];
  return {
    backdrops: selectBackdrops(details.images?.backdrops, options.heroPath),
    posters: selectPosters(details.images?.posters, new Set(seasons.map((season) => season.id)), language),
    seasons,
    logos: selectLogos(details.images?.logos, language),
    videos: selectVideos(details.videos?.results),
    stills: aired.length ? { tmdbId: details.id, seasons: aired, sharesProgress: true } : null,
  };
}

const STILLS_PER_EPISODE = 4;

/** An episode's best stills. The one on its row in the episode list is no news, so it comes last, or steps in when there is no other. */
export function selectStills(images: TmdbImage[] | null | undefined, episode: SceneEpisode, limit: number = STILLS_PER_EPISODE): ArtImage[] {
  const own = episode.stillPath;
  const all = uniqueImages(images);
  const score = (image: TmdbImage) => {
    const votes = image.vote_count ?? 0;
    return ((image.vote_average ?? 0) * votes) / (votes + 2);
  };
  const best = ranked(all, (image) => (image.file_path === own ? 1 : -score(image)));
  const picked = best.length || !own ? best : [{ file_path: own }];
  return picked
    .slice(0, limit)
    .map((image) => toArt(image, "still", `S${episode.seasonNumber}E${episode.episodeNumber} · ${episode.name}`));
}

/** The best still of every episode, then the second best, so the first rows already show them all. */
export function mixStills(episodes: readonly (readonly ArtImage[])[]): ArtImage[] {
  const seen = new Set<string>();
  const mixed: ArtImage[] = [];
  for (let at = 0; at < Math.max(0, ...episodes.map((stills) => stills.length)); at += 1) {
    for (const stills of episodes) {
      const still = stills[at];
      if (!still || seen.has(still.id)) continue;
      seen.add(still.id);
      mixed.push(still);
    }
  }
  return mixed.slice(0, CAPS.stills);
}

/** What the page already shows: the title's own poster and backdrop. */
export function pageArt(show: { posterUrl?: string; backdropUrl?: string }): Pick<MediaGallery, "backdrops" | "posters"> {
  const own = (url: string | undefined, kind: "backdrop" | "poster"): ArtImage[] => {
    if (!url) return [];
    const path = tmdbImagePath(url);
    if (path) return [{ id: path, kind, path, aspect: ASPECT[kind], label: kind === "poster" ? "Poster" : "Backdrop" }];
    return [{
      id: url, kind, url,
      aspect: kind === "poster" ? ASPECT.poster : /anilist/i.test(url) ? BANNER_ASPECT : ASPECT.backdrop,
      label: kind === "poster" ? "Cover" : "Banner",
    }];
  };
  // Some titles use one picture for both.
  const backdrops = show.backdropUrl === show.posterUrl ? [] : own(show.backdropUrl, "backdrop");
  return { backdrops, posters: own(show.posterUrl, "poster") };
}

/**
 * Art found through an earlier season is the whole series'. The season on the page comes
 * first with its own, and the rest says what it is.
 */
export function withSeasonArt(gallery: MediaGallery, own: Pick<MediaGallery, "backdrops" | "posters">): MediaGallery {
  const series = (list: ArtImage[]) => list.map((item) => ({ ...item, label: `${item.label} · Series artwork` }));
  return {
    ...gallery,
    backdrops: [...own.backdrops, ...series(gallery.backdrops)].slice(0, CAPS.backdrops),
    posters: [...own.posters, ...series(gallery.posters)].slice(0, CAPS.posters),
    logos: series(gallery.logos),
  };
}

/** The page's own pictures close the lists they are not already in. TMDB's own only step in for an empty list. */
export function withPageArt(gallery: MediaGallery, own: Pick<MediaGallery, "backdrops" | "posters">): MediaGallery {
  const add = (list: ArtImage[], extra: ArtImage[], cap: number) => {
    const fresh = extra.filter((item) => (item.path ? !list.length : !list.some((entry) => entry.id === item.id)));
    return fresh.length ? [...list.slice(0, cap - fresh.length), ...fresh] : list;
  };
  return {
    ...gallery,
    backdrops: add(gallery.backdrops, own.backdrops, CAPS.backdrops),
    posters: add(gallery.posters, own.posters, CAPS.posters),
  };
}

export const EMPTY_GALLERY: MediaGallery = { backdrops: [], posters: [], seasons: [], logos: [], videos: [], stills: null };

const sized = (item: ArtImage, size: string) => (item.path ? `${IMAGE_BASE}${size}${item.path}` : item.url ?? "");

export function gridUrl(item: ArtImage, desktop: boolean) {
  if (item.kind === "backdrop") return sized(item, desktop ? "w1280" : "w780");
  return sized(item, item.kind === "still" ? "w780" : "w500");
}

/**
 * What the viewer lays over the thumbnail. Unpacked, a poster at its original
 * size takes 24 MB and a logo up to 30, so a phone never asks for one. A
 * desktop does, for the one picture being looked at.
 */
export function viewerUrl(item: ArtImage, original = false) {
  if (item.kind === "logo") return sized(item, "w500");
  if (original) return sized(item, "original");
  return sized(item, item.kind === "backdrop" || item.kind === "still" ? "w1280" : "w780");
}

/** Behind the picture, blurred, and in the filmstrip. */
export const smallUrl = (item: ArtImage) => sized(item, item.kind === "poster" || item.kind === "season" ? "w185" : "w300");
export const washUrl = (item: ArtImage) => sized(item, "w300");

export function artCaption(item: ArtImage) {
  return item.width && item.height ? `${item.label} · ${item.width} × ${item.height}` : item.label;
}

/** Whether the tab is worth offering before anything has been asked of TMDB. */
export function hasMedia(show: {
  mediaType: string; tmdbId?: number; anilistId?: number; posterUrl?: string; backdropUrl?: string;
}) {
  return (
    typeof show.tmdbId === "number" ||
    (show.mediaType === "anime" && typeof show.anilistId === "number") ||
    (!!show.posterUrl && !!show.backdropUrl)
  );
}
