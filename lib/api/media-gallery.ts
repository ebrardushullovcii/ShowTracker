import { EMPTY_GALLERY, mixStills, pageArt, selectGallery, selectStills, tmdbImagePath, withPageArt, withSeasonArt, type TmdbGalleryDetails, type TmdbImage } from "../media/select";
import type { ReleasedSeasons } from "../media/stills";
import type { ArtImage, MediaGallery, SceneEpisode } from "../media/types";
import { canIncludeInBulk } from "../tracking/detail-release";
import { requestAniList } from "./anilist";
import { getCached, setCached } from "./cache";
import { normalizeTmdbSeason } from "./normalize";
import { getTmdbSeasonDetails, requestTmdb, searchTmdb } from "./tmdb";
import { matchTmdbAnimeCandidate } from "./trailers";
import type { NormalizedEpisode, NormalizedSeason, NormalizedShow } from "./types";

const TTL_MS = 6 * 60 * 60 * 1000;
/** Fewer posters than this in the languages asked for, and every language will do. */
const ENOUGH_POSTERS = 2;
/** AniList answers with two steps back at a time. The last part of a long series is five from its first. */
const MAX_PREQUEL_LOOKUPS = 3;

type TmdbTitle = {
  mediaType: "tv" | "movie";
  tmdbId: number;
  /** Found through an earlier season of the same anime. */
  earlierSeason: boolean;
};

type PrequelNode = {
  id: number;
  type?: string | null;
  format?: string | null;
  title?: { romaji?: string | null; english?: string | null; native?: string | null } | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  relations?: { edges?: ({ relationType?: string | null; node?: PrequelNode | null } | null)[] | null } | null;
};

const NODE = "id type format title { romaji english native } startDate { year month day }";
const PREQUELS_QUERY = `query ($id: Int) {
  Media(id: $id, type: ANIME) {
    ${NODE}
    relations { edges { relationType node {
      ${NODE}
      relations { edges { relationType node { ${NODE} } } }
    } } }
  }
}`;

type AnimeIdentity = Parameters<typeof matchTmdbAnimeCandidate>[0];

function animeIdentity(node: PrequelNode): AnimeIdentity {
  const { year, month, day } = node.startDate ?? {};
  const names = [node.title?.english, node.title?.romaji, node.title?.native].filter((name): name is string => !!name);
  return {
    title: names[0] ?? "",
    alternativeTitles: names.slice(1),
    anilistFormat: node.format ?? undefined,
    firstAired: !year ? undefined : month && day
      ? `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      : String(year),
  };
}

/** The title and date have to agree. A wrong title's art is worse than none. */
async function matchAnime(anime: AnimeIdentity, signal?: AbortSignal): Promise<number | null> {
  const mediaType = anime.anilistFormat === "MOVIE" ? "movie" : "tv";
  const names = [...new Set([anime.title, ...(anime.alternativeTitles ?? [])].map((name) => name.trim()).filter(Boolean))];
  for (const name of names.slice(0, 2)) {
    const { items } = await searchTmdb(name, mediaType, 1, undefined, { signal });
    const match = matchTmdbAnimeCandidate(anime, items);
    if (typeof match?.tmdbId === "number") return match.tmdbId;
  }
  return null;
}

const prequelsOf = (node: PrequelNode | null | undefined) =>
  (node?.relations?.edges ?? []).flatMap((edge) =>
    edge?.relationType === "PREQUEL" && edge.node && edge.node.type !== "MANGA" ? [edge.node] : []);

type PrequelAnswer = { data?: { Media?: PrequelNode | null } | null; errors?: { message?: string }[] | null };

/** TMDB files a later season under the first one, so that is where its art is. */
async function matchEarlierSeason(anilistId: number, signal?: AbortSignal): Promise<number | null> {
  const seen = new Set([anilistId]);
  /** Where the answer so far ended, and what may lie further back. */
  let ends = [anilistId];
  for (let lookup = 0; lookup < MAX_PREQUEL_LOOKUPS && ends.length; lookup += 1) {
    const [from, ...others] = ends;
    const answer = await requestAniList<PrequelAnswer>(PREQUELS_QUERY, { id: from }, { signal, optional: true });
    // AniList reports some failures with a 200. That is no answer, least of all "no prequels".
    if (answer.errors?.length || !answer.data?.Media) throw new Error(answer.errors?.[0]?.message ?? "AniList sent no title.");
    const further: PrequelNode[] = [];
    let nodes = prequelsOf(answer.data.Media);
    while (nodes.length) {
      const next: PrequelNode[] = [];
      for (const node of nodes) {
        if (seen.has(node.id)) continue;
        seen.add(node.id);
        // A film between two seasons leads on to the one before it, but its art is another title's.
        if (node.format !== "MOVIE") {
          const match = await matchAnime(animeIdentity(node), signal);
          if (match !== null) return match;
        }
        if (node.relations) next.push(...prequelsOf(node));
        else further.push(node);
      }
      nodes = next;
    }
    // Seasons before films: with few lookups left, the likelier way back goes first.
    further.sort((a, b) => Number(a.format === "MOVIE") - Number(b.format === "MOVIE"));
    ends = [...further.map((node) => node.id), ...others];
  }
  return null;
}

/** The TMDB title a show's artwork and episodes are filed under, or null when nothing agrees. */
export async function resolveTmdbTitle(show: NormalizedShow, signal?: AbortSignal): Promise<TmdbTitle | null> {
  const mediaType =
    show.mediaType === "movie" || (show.mediaType === "anime" && show.anilistFormat === "MOVIE") ? "movie" : "tv";
  if (typeof show.tmdbId === "number") return { mediaType, tmdbId: show.tmdbId, earlierSeason: false };
  if (show.mediaType !== "anime") return null;

  const cacheKey = `media-gallery-anime:${show.anilistId ? `anilist:${show.anilistId}` : `mal:${show.malId}`}`;
  const cached = getCached<TmdbTitle | "none">(cacheKey);
  if (cached) return cached === "none" ? null : cached;

  let tmdbId = await matchAnime(show, signal);
  const earlierSeason = tmdbId === null;
  if (tmdbId === null && mediaType === "tv" && typeof show.anilistId === "number") {
    tmdbId = await matchEarlierSeason(show.anilistId, signal);
  }
  const title = tmdbId === null ? null : { mediaType, tmdbId, earlierSeason } as const;
  setCached(cacheKey, title ?? "none", TTL_MS);
  return title;
}

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

async function loadTmdbGallery(
  { mediaType, tmdbId }: TmdbTitle,
  originalLanguage: string | undefined,
  heroPath: string | null,
  signal?: AbortSignal
): Promise<MediaGallery> {
  const cacheKey = `media-gallery:${mediaType}:${tmdbId}:${originalLanguage ?? ""}:${heroPath ?? ""}`;
  const cached = getCached<MediaGallery>(cacheKey);
  if (cached) return cached;

  const languages = ["en", "null", ...(originalLanguage && originalLanguage !== "en" ? [originalLanguage] : [])].join(",");
  let details = await requestTmdb<TmdbGalleryDetails>(
    `/${mediaType}/${tmdbId}`,
    { append_to_response: "images,videos", include_image_language: languages, include_video_language: languages },
    { signal }
  );
  let complete = true;
  if ((details.images?.posters?.length ?? 0) < ENOUGH_POSTERS) {
    try {
      const every = await requestTmdb<NonNullable<TmdbGalleryDetails["images"]>>(`/${mediaType}/${tmdbId}/images`, undefined, { signal });
      const both = (name: "posters" | "backdrops" | "logos") => [...(details.images?.[name] ?? []), ...(every[name] ?? [])];
      details = { ...details, images: { posters: both("posters"), backdrops: both("backdrops"), logos: both("logos") } };
    } catch (error) {
      if (signal?.aborted) throw error;
      complete = false;
    }
  }
  const gallery = selectGallery(mediaType, details, { heroPath, originalLanguage, today: today() });
  if (complete) setCached(cacheKey, gallery, TTL_MS);
  return gallery;
}

/** What can be shown before TMDB has answered. */
export function startingGallery(show: NormalizedShow): MediaGallery {
  return withPageArt(EMPTY_GALLERY, pageArt(show));
}

/** Everything in the Media tab but the episode stills. Throws when a provider could not be asked. */
export async function loadMediaGallery(
  show: NormalizedShow,
  options: { originalLanguage?: string; signal?: AbortSignal } = {}
): Promise<MediaGallery> {
  const title = await resolveTmdbTitle(show, options.signal);
  if (!title) return startingGallery(show);
  const language = options.originalLanguage ?? (show.mediaType === "anime" ? "ja" : undefined);
  const gallery = await loadTmdbGallery(title, language, tmdbImagePath(show.backdropUrl), options.signal);
  const own = pageArt(show);
  return title.earlierSeason
    ? withSeasonArt({ ...gallery, stills: gallery.stills && { ...gallery.stills, sharesProgress: false } }, own)
    : withPageArt(gallery, own);
}

type SceneSeason = { season: NormalizedSeason; votes: Record<number, { rating: number; votes: number }> };

async function loadSceneSeason(tmdbId: number, number: number): Promise<SceneSeason> {
  const cacheKey = `media-scene-season:${tmdbId}:${number}`;
  const cached = getCached<SceneSeason>(cacheKey);
  if (cached) return cached;
  const details = await getTmdbSeasonDetails(tmdbId, number);
  if (!Array.isArray(details.episodes)) throw new Error("Season response is missing episodes.");
  const votes: SceneSeason["votes"] = {};
  for (const episode of details.episodes as (typeof details.episodes[number] & { vote_average?: number })[]) {
    votes[episode.episode_number] = { rating: episode.vote_average ?? 0, votes: episode.vote_count ?? 0 };
  }
  const { seasonNumber, name, episodes } = normalizeTmdbSeason(details, tmdbId);
  const slim = episodes?.map((episode) => ({ ...episode, overview: undefined }));
  const result = { season: { seasonNumber, name, episodes: slim }, votes };
  setCached(cacheKey, result, TTL_MS);
  return result;
}

/** The seasons that scenes are chosen from. One that fails is left out. Throws only when all of them do. */
export async function loadSceneSeasons(tmdbId: number, numbers: readonly number[]): Promise<SceneSeason[]> {
  const answers = await Promise.allSettled(numbers.map((number) => loadSceneSeason(tmdbId, number)));
  const loaded = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
  const failed = answers.find((answer) => answer.status === "rejected");
  if (!loaded.length && failed) throw failed.reason;
  return loaded;
}

/** `prepare` gives a season's episodes the dates the page goes by: confirmed releases, airtimes and postponements. */
export function releasedSeasons(
  seasons: readonly SceneSeason[],
  prepare: (season: NormalizedSeason) => NormalizedEpisode[],
  now = new Date()
): ReleasedSeasons {
  return new Map(seasons.map(({ season, votes }) => [
    season.seasonNumber,
    prepare(season)
      .filter((episode) => episode.episodeNumber > 0 && canIncludeInBulk(episode, now))
      .map((episode): SceneEpisode => ({
        seasonNumber: episode.seasonNumber,
        episodeNumber: episode.episodeNumber,
        name: episode.name ?? `Episode ${episode.episodeNumber}`,
        rating: votes[episode.episodeNumber]?.rating ?? 0,
        votes: votes[episode.episodeNumber]?.votes ?? 0,
        stillPath: tmdbImagePath(episode.stillUrl) ?? undefined,
      })),
  ]));
}

async function loadEpisodeStills(tmdbId: number, episode: SceneEpisode, signal?: AbortSignal): Promise<ArtImage[]> {
  const { seasonNumber, episodeNumber } = episode;
  const cacheKey = `media-stills:${tmdbId}:${seasonNumber}:${episodeNumber}`;
  const cached = getCached<ArtImage[]>(cacheKey);
  if (cached) return cached;
  const answer = await requestTmdb<{ stills?: TmdbImage[] }>(
    `/tv/${tmdbId}/season/${seasonNumber}/episode/${episodeNumber}/images`, undefined, { signal }
  );
  const stills = selectStills(answer.stills, episode);
  setCached(cacheKey, stills, TTL_MS);
  return stills;
}

/** The best stills of the chosen episodes, mixed. One request each. */
export async function loadScenes(tmdbId: number, episodes: readonly SceneEpisode[], signal?: AbortSignal): Promise<ArtImage[]> {
  const answers = await Promise.allSettled(episodes.map((episode) => loadEpisodeStills(tmdbId, episode, signal)));
  const failed = answers.find((answer) => answer.status === "rejected");
  if (failed && answers.every((answer) => answer.status === "rejected")) throw failed.reason;
  return mixStills(answers.map((answer, at) => (answer.status === "fulfilled" ? answer.value : selectStills([], episodes[at]))));
}
