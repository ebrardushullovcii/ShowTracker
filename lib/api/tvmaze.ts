import { getCached, setCached } from "./cache";
import {
  normalizeTvMazeCredits,
  type ShowCredits,
  type TvMazeCastEntry,
  type TvMazeCrewEntry,
} from "./credits";

const tvmazeBaseUrl =
  process.env.EXPO_PUBLIC_TVMAZE_BASE_URL ?? "https://api.tvmaze.com";

const cacheTtlMs = 15 * 60 * 1000;

export type TvMazeShow = {
  id: number;
  name: string;
  summary?: string | null;
  image?: { medium?: string; original?: string } | null;
  genres?: string[];
  status?: string;
  premiered?: string | null;
  runtime?: number | null;
  /** Set for streaming shows too, which have no slot of a fixed length. */
  averageRuntime?: number | null;
  externals?: { imdb?: string | null; thetvdb?: number | null };
};

export type TvMazeEpisode = {
  id: number;
  name?: string | null;
  season: number;
  number: number;
  summary?: string | null;
  airdate?: string | null;
  airtime?: string | null;
  airstamp?: string | null;
  runtime?: number | null;
  image?: { medium?: string; original?: string } | null;
};

export type TvMazeScheduleEntry = {
  id: number;
  name: string;
  airdate?: string | null;
  airtime?: string | null;
  airstamp?: string | null;
  season: number;
  number: number;
  runtime?: number | null;
  show: TvMazeShow;
  image?: { medium?: string; original?: string } | null;
};

type TvMazeWebScheduleEntry = Omit<TvMazeScheduleEntry, "show"> & {
  _embedded?: {
    show?: TvMazeShow;
  };
};

export type TvMazeSearchResult = {
  score: number;
  show: TvMazeShow;
};

async function request<T>(path: string, params?: Record<string, string>, signal?: AbortSignal) {
  const url = new URL(path, tvmazeBaseUrl);
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });
  }
  const maxAttempts = 4;
  const baseDelayMs = 500;
  const parseResponseBody = async (response: Response) => {
    try {
      return await response.json();
    } catch {
      return await response.text();
    }
  };

  type TvMazeError = {
    status: number;
    body: unknown;
    message: string;
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const response = await fetch(url.toString(), { signal });
    if (response.ok) {
      return (await response.json()) as T;
    }
    if (response.status !== 429) {
      const body = await parseResponseBody(response);
      const error: TvMazeError = {
        status: response.status,
        body,
        message: "TVMaze request failed",
      };
      throw error;
    }
    if (attempt === maxAttempts) {
      const body = await parseResponseBody(response);
      const error: TvMazeError = {
        status: response.status,
        body,
        message: "TVMaze request failed",
      };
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

  const error: TvMazeError = {
    status: 429,
    body: "TVMaze request failed: exceeded retry attempts",
    message: "TVMaze request failed",
  };
  throw error;
}

export async function getTvMazeScheduleByDate(
  date: string,
  country = "US"
) {
  const cacheKey = `tvmaze-schedule:${date}:${country}:with-web`;
  const cached = getCached<TvMazeScheduleEntry[]>(cacheKey);
  if (cached) {
    return cached;
  }

  const [countrySchedule, webSchedule] = await Promise.all([
    request<TvMazeScheduleEntry[]>("/schedule", {
      date,
      country,
    }),
    request<TvMazeWebScheduleEntry[]>("/schedule/web", {
      date,
    }).catch((error) => {
      console.warn("TVMaze web schedule request failed", error);
      return [] as TvMazeWebScheduleEntry[];
    }),
  ]);

  const byEpisodeId = new Map<number, TvMazeScheduleEntry>();
  for (const entry of countrySchedule) {
    byEpisodeId.set(entry.id, entry);
  }

  for (const entry of webSchedule) {
    const show = entry._embedded?.show;
    if (
      !show ||
      !Number.isFinite(entry.id) ||
      !Number.isFinite(entry.season) ||
      !Number.isFinite(entry.number) ||
      byEpisodeId.has(entry.id)
    ) {
      continue;
    }

    byEpisodeId.set(entry.id, {
      id: entry.id,
      name: entry.name,
      airdate: entry.airdate,
      airtime: entry.airtime,
      airstamp: entry.airstamp,
      season: entry.season,
      number: entry.number,
      runtime: entry.runtime,
      image: entry.image,
      show,
    });
  }

  const data = Array.from(byEpisodeId.values());
  setCached(cacheKey, data, cacheTtlMs);
  return data;
}

export async function getTvMazeShow(id: number) {
  return request<TvMazeShow>(`/shows/${id}`);
}

export async function getTvMazeCredits(id: number): Promise<ShowCredits> {
  const cacheKey = `tvmaze-credits:${id}`;
  const cached = getCached<ShowCredits>(cacheKey);
  if (cached) {
    return cached;
  }

  const [cast, crew] = await Promise.all([
    request<TvMazeCastEntry[]>(`/shows/${id}/cast`),
    request<TvMazeCrewEntry[]>(`/shows/${id}/crew`).catch(() => [] as TvMazeCrewEntry[]),
  ]);
  const credits = normalizeTvMazeCredits(cast, crew);
  setCached(cacheKey, credits, cacheTtlMs);
  return credits;
}

export async function getTvMazeShowEpisodes(id: number, includeSpecials = false) {
  const cacheKey = `tvmaze-show-episodes:${id}:specials-${includeSpecials ? "yes" : "no"}`;
  const cached = getCached<TvMazeEpisode[]>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<TvMazeEpisode[]>(
    `/shows/${id}/episodes`,
    includeSpecials ? { specials: "1" } : undefined
  );
  setCached(cacheKey, data, cacheTtlMs);
  return data;
}

export async function lookupTvMazeShowByImdb(imdbId: string) {
  const normalizedImdbId = imdbId.trim();
  const cacheKey = `tvmaze-lookup-imdb:${normalizedImdbId}`;
  const cached = getCached<TvMazeShow>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<TvMazeShow>("/lookup/shows", { imdb: normalizedImdbId });
  setCached(cacheKey, data, cacheTtlMs);
  return data;
}

export async function lookupTvMazeShowByTvdb(tvdbId: number | string) {
  const normalizedTvdbId = String(tvdbId).trim();
  if (!normalizedTvdbId || normalizedTvdbId === "-1" || normalizedTvdbId === "0") {
    throw new Error("Invalid TVDB id for TVMaze lookup");
  }

  const cacheKey = `tvmaze-lookup-tvdb:${normalizedTvdbId}`;
  const cached = getCached<TvMazeShow>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<TvMazeShow>("/lookup/shows", {
    thetvdb: normalizedTvdbId,
  });
  setCached(cacheKey, data, cacheTtlMs);
  return data;
}

export async function searchTvMazeShows(query: string) {
  const normalizedQuery = query.trim();
  const cacheKey = `tvmaze-search:${normalizedQuery}`;
  const cached = getCached<TvMazeSearchResult[]>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<TvMazeSearchResult[]>("/search/shows", {
    q: normalizedQuery,
  });
  setCached(cacheKey, data, cacheTtlMs);
  return data;
}

export async function getTvMazeEpisode(id: number) {
  return request<TvMazeEpisode>(`/episodes/${id}`);
}

export { request as requestTvMaze };
