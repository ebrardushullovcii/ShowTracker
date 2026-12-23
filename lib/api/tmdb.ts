import { plainBio, type Person } from "../people";
import { getCached, setCached } from "./cache";
import type { TmdbCreditsPayload } from "./credits";
import { normalizeTmdbEpisode, normalizeTmdbMedia } from "./normalize";
import type { NormalizedEpisode, NormalizedShow } from "./types";
import {
  lookupTvMazeShowByImdb,
  searchTvMazeShows,
  type TvMazeShow,
} from "./tvmaze";

function normalizeTmdbBaseUrl(input?: string) {
  const fallback = "https://api.themoviedb.org/3";
  if (!input?.trim()) {
    return fallback;
  }

  const trimmed = input.trim().replace(/\/+$/, "");

  try {
    const parsed = new URL(trimmed);
    const isTmdbHost = parsed.hostname === "api.themoviedb.org";
    const hasVersionPath = parsed.pathname === "/3";
    if (isTmdbHost && !hasVersionPath) {
      parsed.pathname = "/3";
      return parsed.toString().replace(/\/+$/, "");
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return fallback;
  }
}

function sanitizeCredential(value?: string) {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("your_")) {
    return undefined;
  }
  return trimmed;
}

const tmdbBaseUrl = normalizeTmdbBaseUrl(process.env.EXPO_PUBLIC_TMDB_BASE_URL);
const tmdbApiKey = sanitizeCredential(process.env.EXPO_PUBLIC_TMDB_API_KEY);
const tmdbReadAccessToken = sanitizeCredential(
  process.env.EXPO_PUBLIC_TMDB_READ_ACCESS_TOKEN
);

const cacheTtlMs = 15 * 60 * 1000;

export type MoviePerson = {
  id: number;
  name: string;
  profile_path?: string;
  known_for_department?: string;
  known_for?: TmdbMedia[];
  biography?: string;
  birthday?: string;
  place_of_birth?: string;
  adult?: boolean;
};

export function moviePerson(p: MoviePerson): Person {
  return {
    id: `tmdb:person:${p.id}`, name: p.name,
    photo: p.profile_path ? `https://image.tmdb.org/t/p/w185${p.profile_path}` : undefined,
    detail: p.known_for_department,
    known: p.known_for?.map(m => m.title || m.name).filter(Boolean).slice(0, 2).join(" · "),
    bio: plainBio(p.biography),
    born: [p.birthday?.slice(0, 4), p.place_of_birth].filter(Boolean).join(" · "),
  };
}

export type TmdbSearchResult = {
  page: number;
  results: TmdbMedia[];
  total_pages: number;
  total_results: number;
};

export type TmdbNormalizedResult = {
  page: number;
  totalPages: number;
  totalResults: number;
  people?: Person[];
  items: NormalizedShow[];
};

function normalizeTmdbSearchResult(data: TmdbSearchResult): TmdbNormalizedResult {
  return {
    page: data.page,
    totalPages: data.total_pages,
    totalResults: data.total_results,
    people: data.results
      .filter((item): item is TmdbMedia & MoviePerson => item.media_type === "person" && !!item.name && !!item.id)
      .filter(person => !person.adult)
      .map(moviePerson),
    items: data.results
      .filter((item) => item.media_type !== "person")
      .map((item) => normalizeTmdbMedia(item)),
  };
}

export type TmdbFilterParams = {
  with_genres?: string;
  first_air_date_year?: number;
  primary_release_year?: number;
  vote_average_gte?: number;
  with_status?: string;
};

export type TmdbMedia = {
  id: number;
  media_type?: "tv" | "movie" | "person";
  name?: string;
  title?: string;
  original_name?: string;
  original_title?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genre_ids?: number[];
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  original_language?: string;
  origin_country?: string[];
  adult?: boolean;
  first_air_date?: string;
  release_date?: string;
};

export type TmdbShowDetails = TmdbCreditsPayload & {
  id: number;
  name?: string;
  title?: string;
  original_name?: string;
  original_title?: string;
  alternative_titles?: {
    results?: { title?: string }[];
    titles?: { title?: string }[];
  };
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genres?: { id: number; name: string }[];
  status?: string;
  number_of_episodes?: number;
  number_of_seasons?: number;
  episode_run_time?: number[];
  runtime?: number | null;
  vote_average?: number;
  first_air_date?: string;
  release_date?: string;
  imdb_id?: string | null;
  last_episode_to_air?: {
    id?: number;
    name?: string | null;
    overview?: string | null;
    vote_average?: number | null;
    vote_count?: number | null;
    episode_type?: string | null;
    production_code?: string | null;
    runtime?: number | null;
    show_id?: number | null;
    still_path?: string | null;
    season_number?: number;
    episode_number?: number;
    air_date?: string | null;
  } | null;
  next_episode_to_air?: {
    id?: number;
    name?: string | null;
    overview?: string | null;
    vote_average?: number | null;
    vote_count?: number | null;
    episode_type?: string | null;
    production_code?: string | null;
    runtime?: number | null;
    show_id?: number | null;
    still_path?: string | null;
    season_number?: number;
    episode_number?: number;
    air_date?: string | null;
  } | null;
  seasons?: {
    season_number: number;
    name?: string;
    episode_count?: number;
  }[];
};

export type TmdbSeasonDetails = {
  id: number;
  name?: string;
  overview?: string;
  season_number: number;
  poster_path?: string | null;
  episodes?: TmdbEpisode[];
};

export type TmdbEpisode = {
  id: number;
  name?: string;
  overview?: string;
  episode_number: number;
  season_number: number;
  still_path?: string | null;
  air_date?: string | null;
  runtime?: number | null;
};

type TmdbFindResponse = {
  movie_results: TmdbMedia[];
  tv_results: TmdbMedia[];
  person_results: TmdbMedia[];
};

export type TmdbFindNormalizedResult = {
  items: NormalizedShow[];
};

function normalizeTmdbFindResponse(data: TmdbFindResponse): TmdbFindNormalizedResult {
  const items = [
    ...data.movie_results.map((entry) =>
      normalizeTmdbMedia({ ...entry, media_type: "movie" })
    ),
    ...data.tv_results.map((entry) => normalizeTmdbMedia({ ...entry, media_type: "tv" })),
  ];

  const deduped = new Map<string, NormalizedShow>();
  for (const item of items) {
    const key = `${item.mediaType}:${item.tmdbId ?? item.id}`;
    if (!deduped.has(key)) {
      deduped.set(key, item);
    }
  }

  return {
    items: Array.from(deduped.values()),
  };
}

function assertTmdbCredentials() {
  if (!tmdbApiKey && !tmdbReadAccessToken) {
    throw new Error(
      "TMDB is not configured. Add EXPO_PUBLIC_TMDB_API_KEY or EXPO_PUBLIC_TMDB_READ_ACCESS_TOKEN to your env."
    );
  }
}

function buildUrl(path: string, params: Record<string, string | number> = {}) {
  const normalizedPath = path.replace(/^\/+/, "");
  const base = tmdbBaseUrl.replace(/\/+$/, "");
  const url = new URL(`${base}/${normalizedPath}`);
  if (!tmdbReadAccessToken && tmdbApiKey) {
    url.searchParams.set("api_key", tmdbApiKey);
  }
  Object.entries(params).forEach(([key, value]) => {
    url.searchParams.set(key, String(value));
  });
  return url;
}

type RequestOptions = {
  signal?: AbortSignal;
};

async function request<T>(
  path: string,
  params?: Record<string, string | number>,
  options?: RequestOptions
) {
  assertTmdbCredentials();
  const url = buildUrl(path, params);
  const maxAttempts = 4;
  const baseDelayMs = 500;
  // Prefer bearer auth because TMDB's API-key path can return gzip bytes that
  // browser/Node fetch expose as an undecoded JSON body.
  const headers: HeadersInit = tmdbReadAccessToken
    ? {
        Authorization: `Bearer ${tmdbReadAccessToken}`,
      }
    : {};
  const parseResponseBody = async (response: Response) => {
    try {
      return await response.json();
    } catch {
      return await response.text();
    }
  };

  type TmdbError = {
    status: number;
    body: unknown;
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const response = await fetch(url.toString(), {
      headers,
      signal: options?.signal,
    });
    if (response.ok) {
      return (await response.json()) as T;
    }
    if (response.status !== 429) {
      const body = await parseResponseBody(response);
      const error: TmdbError = { status: response.status, body };
      throw error;
    }
    if (attempt === maxAttempts) {
      const body = await parseResponseBody(response);
      const error: TmdbError = { status: response.status, body };
      throw error;
    }
    const retryAfter = response.headers.get("Retry-After");
    const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : NaN;
    const delayMs = Number.isFinite(retryAfterMs)
      ? retryAfterMs
      : baseDelayMs * 2 ** (attempt - 1);
    const jitter = Math.random() * 200;
    await new Promise((resolve) => setTimeout(resolve, delayMs + jitter));
  }

  const error: TmdbError = {
    status: 429,
    body: "TMDB request failed: exceeded retry attempts",
  };
  throw error;
}

function pickPositiveRuntime(value?: number | null) {
  return typeof value === "number" && value > 0 ? value : undefined;
}

function tvMazeRuntime(show: TvMazeShow) {
  return pickPositiveRuntime(show.averageRuntime) ?? pickPositiveRuntime(show.runtime);
}

async function resolveTmdbTvRuntimeFallback(details: TmdbShowDetails) {
  const directRuntime =
    details.episode_run_time?.find((value) => pickPositiveRuntime(value)) ??
    pickPositiveRuntime(details.runtime);
  if (typeof directRuntime === "number") {
    return directRuntime;
  }

  const imdbId = details.imdb_id?.trim();
  if (imdbId) {
    try {
      const tvMazeShow = await lookupTvMazeShowByImdb(imdbId);
      const runtime = tvMazeRuntime(tvMazeShow);
      if (typeof runtime === "number") {
        return runtime;
      }
    } catch {
      // Ignore lookup failures and continue with title-based fallback.
    }
  }

  const title = (details.name ?? details.title ?? "").trim();
  if (!title) {
    return undefined;
  }

  // Extract expected premiere year from TMDB data for validation
  const firstAirDate = details.first_air_date;
  const expectedYear = firstAirDate ? Number(firstAirDate.split("-")[0]) : undefined;

  try {
    const results = await searchTvMazeShows(title);
    for (const result of results) {
      const runtime = tvMazeRuntime(result.show);
      if (typeof runtime !== "number") {
        continue;
      }

      // Validate match by premiere year when available
      const tvMazePremiered = result.show.premiered;
      const tvMazeYear = tvMazePremiered ? Number(tvMazePremiered.split("-")[0]) : undefined;

      if (expectedYear && tvMazeYear && expectedYear === tvMazeYear) {
        // Validated match by year
        return runtime;
      }

      // If no year match but runtime is valid, check if we have externals for additional validation
      const hasImdbMatch = result.show.externals?.imdb && imdbId && result.show.externals.imdb === imdbId;
      if (hasImdbMatch) {
        return runtime;
      }

      // If we have expected year but no match, continue to next candidate
      if (expectedYear && tvMazeYear && expectedYear !== tvMazeYear) {
        continue;
      }

      // Title-only fallback without verification - log warning for observability
      console.warn(
        `TVMaze runtime fallback: using unverified title-only match for "${title}" (expected year: ${expectedYear ?? "unknown"}, matched show premiered: ${tvMazePremiered ?? "unknown"})`
      );
      return runtime;
    }
  } catch {
    // Ignore fallback search failures.
  }

  return undefined;
}

export async function searchTmdb(
  query: string,
  mediaType: "multi" | "tv" | "movie" = "multi",
  page = 1,
  filters?: TmdbFilterParams,
  options?: RequestOptions
) {
  const filterKey = filters
    ? Object.entries(filters)
        .map(([k, v]) => `${k}:${v}`)
        .join(",")
    : "";
  const cacheKey = `tmdb-search:${mediaType}:${query}:${page}:${filterKey}`;
  const cached = getCached<TmdbNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const params: Record<string, string | number> = {
    query,
    page,
    include_adult: "false",
  };

  if (filters) {
    if (mediaType === "tv" && filters.first_air_date_year) {
      params.first_air_date_year = filters.first_air_date_year;
    }
    if (mediaType === "movie" && filters.primary_release_year) {
      params.primary_release_year = filters.primary_release_year;
    }
  }

  const data = await request<TmdbSearchResult>(`/search/${mediaType}`, params, options);
  const normalized = normalizeTmdbSearchResult(data);
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

// Discover endpoint for filtered browsing (better for filters than search)
export async function discoverTmdb(
  mediaType: "tv" | "movie",
  page = 1,
  filters?: TmdbFilterParams,
  options?: RequestOptions
) {
  const filterKey = filters
    ? Object.entries(filters)
        .map(([k, v]) => `${k}:${v}`)
        .join(",")
    : "";
  const cacheKey = `tmdb-discover:${mediaType}:${page}:${filterKey}`;
  const cached = getCached<TmdbNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const params: Record<string, string | number> = {
    page,
    include_adult: "false",
    sort_by: "popularity.desc",
  };

  if (filters) {
    if (filters.with_genres) {
      params.with_genres = filters.with_genres;
    }
    if (filters.first_air_date_year) {
      params.first_air_date_year = filters.first_air_date_year;
    }
    if (filters.primary_release_year) {
      params.primary_release_year = filters.primary_release_year;
    }
    if (filters.vote_average_gte) {
      params["vote_average.gte"] = filters.vote_average_gte;
    }
    if (filters.with_status) {
      params.with_status = filters.with_status;
    }
  }

  const data = await request<TmdbSearchResult>(`/discover/${mediaType}`, params, options);
  const normalized = normalizeTmdbSearchResult(data);
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

export async function getTrendingTmdb(
  mediaType: "all" | "tv" | "movie" = "all",
  timeWindow: "day" | "week" = "week",
  page = 1
) {
  const cacheKey = `tmdb-trending:${mediaType}:${timeWindow}:${page}`;
  const cached = getCached<TmdbNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<TmdbSearchResult>(
    `/trending/${mediaType}/${timeWindow}`,
    { page }
  );
  const normalized = normalizeTmdbSearchResult(data);
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

export async function findTmdbByImdbId(imdbId: string) {
  const normalized = imdbId.trim();
  if (!normalized) {
    return null;
  }

  const cacheKey = `tmdb-find:imdb:${normalized}`;
  const cached = getCached<TmdbFindNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<TmdbFindResponse>(`/find/${encodeURIComponent(normalized)}`, {
    external_source: "imdb_id",
  });

  const normalizedResult = normalizeTmdbFindResponse(data);
  setCached(cacheKey, normalizedResult, cacheTtlMs);
  return normalizedResult;
}

export async function findTmdbByTvdbId(tvdbId: number | string) {
  const normalized = String(tvdbId).trim();
  if (!normalized || normalized === "-1" || normalized === "0") {
    return null;
  }

  const cacheKey = `tmdb-find:tvdb:${normalized}`;
  const cached = getCached<TmdbFindNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<TmdbFindResponse>(`/find/${encodeURIComponent(normalized)}`, {
    external_source: "tvdb_id",
  });

  const normalizedResult = normalizeTmdbFindResponse(data);
  setCached(cacheKey, normalizedResult, cacheTtlMs);
  return normalizedResult;
}

export async function getTmdbShowDetails(
  mediaType: "tv" | "movie",
  id: number,
  options: {
    includeAlternativeTitles?: boolean;
    includeCredits?: boolean;
    resolveRuntimeFallback?: boolean;
  } = {}
) {
  const appended = [
    options.includeAlternativeTitles ? "alternative_titles" : null,
    // TV aggregate credits cover every season, not just the latest one.
    options.includeCredits ? (mediaType === "tv" ? "aggregate_credits" : "credits") : null,
  ].filter(Boolean);
  const details = await request<TmdbShowDetails>(
    `/${mediaType}/${id}`,
    appended.length > 0 ? { append_to_response: appended.join(",") } : undefined
  );

  if (mediaType === "tv" && options.resolveRuntimeFallback !== false) {
    const fallbackRuntime = await resolveTmdbTvRuntimeFallback(details);
    if (typeof fallbackRuntime === "number") {
      const existingRuntime =
        details.episode_run_time?.find((value) => pickPositiveRuntime(value)) ??
        pickPositiveRuntime(details.runtime);
      if (typeof existingRuntime !== "number") {
        details.episode_run_time = [fallbackRuntime];
      }
    }
  }

  return details;
}

export async function getTmdbSeasonDetails(id: number, seasonNumber: number) {
  return request<TmdbSeasonDetails>(`/tv/${id}/season/${seasonNumber}`);
}

/** Only how long a season's episodes are, 0 where nobody knows. Small enough to keep. */
export async function getTmdbSeasonRuntimes(id: number, seasonNumber: number): Promise<number[]> {
  const cacheKey = `tmdb-season-runtimes:${id}:${seasonNumber}`;
  const cached = getCached<number[]>(cacheKey);
  if (cached) return cached;
  const season = await getTmdbSeasonDetails(id, seasonNumber);
  const runtimes = (season.episodes ?? []).map((episode) => episode.runtime ?? 0);
  setCached(cacheKey, runtimes, cacheTtlMs);
  return runtimes;
}

export async function getTmdbEpisodeDetails(
  id: number,
  seasonNumber: number,
  episodeNumber: number
): Promise<NormalizedEpisode> {
  const response = await request<TmdbEpisode>(
    `/tv/${id}/season/${seasonNumber}/episode/${episodeNumber}`
  );
  return normalizeTmdbEpisode(response);
}

// Get recommendations based on a movie
export async function getMovieRecommendations(
  movieId: number,
  page = 1,
  options?: RequestOptions
): Promise<NormalizedShow[]> {
  const cacheKey = `tmdb-movie-recommendations:${movieId}:${page}`;
  const cached = getCached<NormalizedShow[]>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<TmdbSearchResult>(
    `/movie/${movieId}/recommendations`,
    { page },
    options
  );
  const normalized = data.results
    .filter((item) => item.media_type !== "person")
    .map((item) => normalizeTmdbMedia(item));
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

// Get recommendations based on a TV show
export async function getTvRecommendations(
  tvId: number,
  page = 1,
  options?: RequestOptions
): Promise<NormalizedShow[]> {
  const cacheKey = `tmdb-tv-recommendations:${tvId}:${page}`;
  const cached = getCached<NormalizedShow[]>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<TmdbSearchResult>(
    `/tv/${tvId}/recommendations`,
    { page },
    options
  );
  const normalized = data.results
    .filter((item) => item.media_type !== "person")
    .map((item) => normalizeTmdbMedia(item));
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

// Get similar movies
export async function getSimilarMovies(
  movieId: number,
  page = 1,
  options?: RequestOptions
): Promise<NormalizedShow[]> {
  const cacheKey = `tmdb-similar-movies:${movieId}:${page}`;
  const cached = getCached<NormalizedShow[]>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<TmdbSearchResult>(
    `/movie/${movieId}/similar`,
    { page },
    options
  );
  const normalized = data.results
    .filter((item) => item.media_type !== "person")
    .map((item) => normalizeTmdbMedia(item));
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

// Get similar TV shows
export async function getSimilarTv(
  tvId: number,
  page = 1,
  options?: RequestOptions
): Promise<NormalizedShow[]> {
  const cacheKey = `tmdb-similar-tv:${tvId}:${page}`;
  const cached = getCached<NormalizedShow[]>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<TmdbSearchResult>(
    `/tv/${tvId}/similar`,
    { page },
    options
  );
  const normalized = data.results
    .filter((item) => item.media_type !== "person")
    .map((item) => normalizeTmdbMedia(item));
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

// What list endpoints say about a title beyond its card: enough to judge it
// as a recommendation without another request per title.
export type TmdbCandidateSignals = {
  genreIds: number[];
  voteAverage: number;
  voteCount: number;
  popularity: number;
  originalLanguage?: string;
  originCountry?: string[];
};

export type TmdbCandidate = {
  show: NormalizedShow;
  signals: TmdbCandidateSignals;
};

export type TmdbSeedRecommendations = {
  // Only the first page carries the seed itself.
  seed: (TmdbCandidateSignals & { title: string; year?: number }) | null;
  candidates: TmdbCandidate[];
  totalPages: number;
};

function toTmdbCandidates(results: TmdbMedia[] | undefined, mediaType: "tv" | "movie") {
  const candidates: TmdbCandidate[] = [];
  for (const item of results ?? []) {
    if (item.media_type === "person" || item.adult || !item.id) continue;
    candidates.push({
      show: normalizeTmdbMedia({ ...item, media_type: mediaType }),
      signals: {
        genreIds: item.genre_ids ?? [],
        voteAverage: item.vote_average ?? 0,
        voteCount: item.vote_count ?? 0,
        popularity: item.popularity ?? 0,
        originalLanguage: item.original_language,
        originCountry: item.origin_country,
      },
    });
  }
  return candidates;
}

const recommendationCacheTtlMs = 60 * 60 * 1000;

// TMDB's "recommendations" follow what viewers of a title also watched. Its
// "similar" list only matches genres and keywords, so it is not used here.
export async function getTmdbSeedRecommendations(
  mediaType: "tv" | "movie",
  id: number,
  page = 1,
  options?: RequestOptions
): Promise<TmdbSeedRecommendations> {
  const cacheKey = `tmdb-seed-recommendations:${mediaType}:${id}:${page}`;
  const cached = getCached<TmdbSeedRecommendations>(cacheKey);
  if (cached) return cached;

  let result: TmdbSeedRecommendations;
  if (page === 1) {
    const details = await request<
      TmdbShowDetails & {
        vote_count?: number;
        popularity?: number;
        original_language?: string;
        origin_country?: string[];
        recommendations?: TmdbSearchResult;
      }
    >(`/${mediaType}/${id}`, { append_to_response: "recommendations" }, options);
    const year = Number((details.first_air_date ?? details.release_date ?? "").slice(0, 4));
    result = {
      seed: {
        title: details.name ?? details.title ?? "",
        year: Number.isFinite(year) && year > 0 ? year : undefined,
        genreIds: details.genres?.map((genre) => genre.id) ?? [],
        voteAverage: details.vote_average ?? 0,
        voteCount: details.vote_count ?? 0,
        popularity: details.popularity ?? 0,
        originalLanguage: details.original_language,
        originCountry: details.origin_country,
      },
      candidates: toTmdbCandidates(details.recommendations?.results, mediaType),
      totalPages: details.recommendations?.total_pages ?? 1,
    };
  } else {
    const data = await request<TmdbSearchResult>(
      `/${mediaType}/${id}/recommendations`,
      { page },
      options
    );
    result = {
      seed: null,
      candidates: toTmdbCandidates(data.results, mediaType),
      totalPages: data.total_pages,
    };
  }
  setCached(cacheKey, result, recommendationCacheTtlMs);
  return result;
}

export async function getTmdbTrendingCandidates(
  mediaType: "tv" | "movie",
  options?: RequestOptions
): Promise<TmdbCandidate[]> {
  const cacheKey = `tmdb-trending-candidates:${mediaType}`;
  const cached = getCached<TmdbCandidate[]>(cacheKey);
  if (cached) return cached;
  const data = await request<TmdbSearchResult>(`/trending/${mediaType}/week`, { page: 1 }, options);
  const candidates = toTmdbCandidates(data.results, mediaType);
  setCached(cacheKey, candidates, recommendationCacheTtlMs);
  return candidates;
}

/** One page of any TMDB movie or series list, with what ranking needs to know about each title. */
export async function getTmdbCandidateList(
  mediaType: "tv" | "movie",
  path: string,
  params: Record<string, string | number>,
  options?: RequestOptions
): Promise<{ candidates: TmdbCandidate[]; hasMore: boolean }> {
  const cacheKey = `tmdb-candidate-list:${mediaType}:${path}:${JSON.stringify(params)}`;
  const cached = getCached<{ candidates: TmdbCandidate[]; hasMore: boolean }>(cacheKey);
  if (cached) return cached;
  const data = await request<TmdbSearchResult>(path, params, options);
  const result = { candidates: toTmdbCandidates(data.results, mediaType), hasMore: data.page < data.total_pages };
  setCached(cacheKey, result, recommendationCacheTtlMs);
  return result;
}

// Titles of one kind that many people have watched and rated highly, most
// rated first. The same lists for every viewer, so they cache well.
const ACCLAIMED_FILTERS = {
  tv: { "vote_average.gte": 7.6, "vote_count.gte": 600, without_genres: "10763,10764,10766,10767" },
  anime: { "vote_average.gte": 7.6, "vote_count.gte": 300, with_genres: 16, with_original_language: "ja" },
  movie: { "vote_average.gte": 7.4, "vote_count.gte": 3000 },
} as const;

export async function getTmdbAcclaimedCandidates(
  kind: keyof typeof ACCLAIMED_FILTERS,
  page = 1,
  options?: RequestOptions
): Promise<TmdbCandidate[]> {
  const cacheKey = `tmdb-acclaimed-candidates:${kind}:${page}`;
  const cached = getCached<TmdbCandidate[]>(cacheKey);
  if (cached) return cached;
  const mediaType = kind === "movie" ? "movie" : "tv";
  const data = await request<TmdbSearchResult>(
    `/discover/${mediaType}`,
    { ...ACCLAIMED_FILTERS[kind], sort_by: "vote_count.desc", include_adult: "false", page },
    options
  );
  const candidates = toTmdbCandidates(data.results, mediaType);
  setCached(cacheKey, candidates, recommendationCacheTtlMs);
  return candidates;
}

export { request as requestTmdb };
