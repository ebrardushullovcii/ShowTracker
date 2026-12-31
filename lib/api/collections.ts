import type { FranchiseItem } from "../recommendations/franchise";
import { getCached, setCached } from "./cache";
import { normalizeTmdbMedia } from "./normalize";
import { requestTmdb, type TmdbCandidate, type TmdbMedia } from "./tmdb";

type MovieDetails = { belongs_to_collection?: { id: number } | null };
type Collection = { parts?: TmdbMedia[] };

const COLLECTION_TTL_MS = 60 * 60 * 1000;

/** The movies of a TMDB collection in the order they came out, what has no date last. */
export async function getTmdbCollection(collectionId: number, signal?: AbortSignal): Promise<TmdbCandidate[]> {
  const cacheKey = `tmdb-collection:${collectionId}`;
  const cached = getCached<TmdbCandidate[]>(cacheKey);
  if (cached) return cached;
  const { parts = [] } = await requestTmdb<Collection>(`/collection/${collectionId}`, undefined, { signal });
  const movies = parts
    // An announced sequel can be no more than a working title. It joins once there is something to show.
    .filter((part) => part.id && !part.adult && (part.poster_path || part.release_date))
    .sort((a, b) => (a.release_date || "9999").localeCompare(b.release_date || "9999"))
    .map((part) => ({
      show: { ...normalizeTmdbMedia({ ...part, media_type: "movie" }), firstAired: part.release_date || undefined },
      signals: {
        genreIds: part.genre_ids ?? [],
        voteAverage: part.vote_average ?? 0,
        voteCount: part.vote_count ?? 0,
        popularity: part.popularity ?? 0,
        originalLanguage: part.original_language,
        originCountry: part.origin_country,
      },
    }));
  setCached(cacheKey, movies, COLLECTION_TTL_MS);
  return movies;
}

/** The other movies of the series this one belongs to, or none. */
export async function getTmdbCollectionMovies(movieId: number, signal?: AbortSignal): Promise<FranchiseItem[]> {
  const movie = await requestTmdb<MovieDetails>(`/movie/${movieId}`, undefined, { cache: true, signal });
  if (!movie.belongs_to_collection) return [];
  const movies = await getTmdbCollection(movie.belongs_to_collection.id, signal);
  return movies.flatMap(({ show }): FranchiseItem[] =>
    show.tmdbId === undefined || show.tmdbId === movieId
      ? []
      : [
          {
            mediaType: "movie",
            tmdbId: show.tmdbId,
            title: show.title,
            relation: "related_movie",
            posterUrl: show.posterUrl,
            firstAired: show.firstAired,
          },
        ]
  );
}
