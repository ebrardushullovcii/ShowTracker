import { getCached, setCached } from "./cache";
import { readErrorBody } from "./error-body";
import { createAbortError, createCooldown, waitWithAbort } from "./cooldown";
import type {
  JikanAnimeEpisodesPage,
  NormalizedEpisode,
  NormalizedShow,
} from "./types";
import {
  normalizeJikanAnime,
  parseJikanDurationToMinutes,
} from "./normalize";

function resolveJikanBaseUrl() {
  const configured = process.env.EXPO_PUBLIC_JIKAN_BASE_URL?.trim();
  const base = configured && configured.length > 0
    ? configured.replace(/\/+$/, "")
    : "https://api.jikan.moe/v4";

  return base.endsWith("/v4") ? base : `${base}/v4`;
}

const jikanBaseUrl = resolveJikanBaseUrl();

const cacheTtlMs = 15 * 60 * 1000;
// Default to a short crawl unless a caller explicitly opts into more pages.
const DEFAULT_CONSERVATIVE_JIKAN_EPISODE_PAGES = 3;
const MAX_JIKAN_EPISODE_PAGES = 25;

export type JikanAnime = {
  mal_id: number;
  title: string;
  title_english?: string | null;
  synopsis?: string | null;
  images?: {
    jpg?: { image_url?: string; large_image_url?: string };
    webp?: { image_url?: string; large_image_url?: string };
  };
  genres?: { name: string }[];
  status?: string | null;
  episodes?: number | null;
  duration?: string | null;
  score?: number | null;
  aired?: { from?: string | null };
};

export type JikanAnimeEpisode = {
  mal_id: number;
  title?: string | null;
  title_romanji?: string | null;
  aired?: string | null;
  filler?: boolean;
  recap?: boolean;
  duration?: string | null;
};

type JikanSearchResponse = {
  data: JikanAnime[];
  pagination?: {
    last_visible_page: number;
    current_page: number;
    items: { total: number };
  };
};

type JikanAnimeEpisodesResponse = {
  data: JikanAnimeEpisode[];
  pagination?: {
    has_next_page?: boolean;
    last_visible_page?: number;
    current_page?: number;
  };
};

function normalizeDateString(value?: string | null) {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const directDate = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (directDate?.[1]) {
    return directDate[1];
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return parsed.toISOString().slice(0, 10);
}

// Recommendation pages can overlap. Space actual starts (including retries)
// across pages, even when a suspended app wakes several timers together.
const recommendationSpacing = createCooldown();
const recommendationBackoff = createCooldown();

/** How much longer Jikan turns recommendation requests away, 0 when it does not. */
export function getJikanRecommendationBackoffMs() {
  return recommendationBackoff.left();
}

async function waitForRecommendationSlot(signal?: AbortSignal) {
  for (;;) {
    if (signal?.aborted) throw createAbortError();
    if (recommendationBackoff.left() > 0) throw new Error("Jikan is rate limited");
    const delay = recommendationSpacing.left();
    if (delay === 0) break;
    await waitWithAbort(delay, signal);
  }
  recommendationSpacing.begin(340);
}

async function request<T>(
  path: string,
  params?: Record<string, string>,
  signal?: AbortSignal,
  recommendation = false
) {
  const normalizedPath = path.replace(/^\/+/, "");
  const url = new URL(normalizedPath, `${jikanBaseUrl}/`);
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });
  }
  const maxAttempts = 4;
  const baseDelayMs = 700;
  type JikanError = {
    status: number;
    body: unknown;
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (recommendation && attempt > 1) await waitForRecommendationSlot(signal);
    const response = await fetch(url.toString(), { signal });
    if (response.ok) {
      return (await response.json()) as T;
    }
    if (response.status !== 429 || attempt === maxAttempts) {
      const body = await readErrorBody(response);
      const error: JikanError = { status: response.status, body };
      throw error;
    }
    const retryAfter = response.headers.get("Retry-After");
    const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : NaN;
    const delayMs = Number.isFinite(retryAfterMs)
      ? retryAfterMs
      : baseDelayMs * 2 ** (attempt - 1);
    if (recommendation) recommendationBackoff.begin(delayMs);
    const jitter = Math.random() * 250;
    await waitWithAbort(delayMs + jitter, signal);
  }

  const error: JikanError = {
    status: 429,
    body: "Jikan request failed: exceeded retry attempts",
  };
  throw error;
}

export async function searchJikan(query: string, page = 1, options?: { signal?: AbortSignal }) {
  const cacheKey = `jikan-search:${query}:${page}`;
  const cached = getCached<NormalizedShow[]>(cacheKey);
  if (cached) {
    return cached;
  }
  const data = await request<JikanSearchResponse>("/anime", {
    q: query,
    page: String(page),
  }, options?.signal);
  const normalized = data.data.map((anime) => normalizeJikanAnime(anime));
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

export async function getJikanAnime(
  id: number,
  options?: { signal?: AbortSignal; recommendation?: boolean; timeoutMs?: number }
): Promise<NormalizedShow> {
  const cacheKey = `jikan-anime:${id}`;
  const cached = getCached<NormalizedShow>(cacheKey);
  if (cached) {
    return cached;
  }

  const { signal, recommendation, timeoutMs } = options ?? {};
  if (recommendation) {
    await waitForRecommendationSlot(signal);
    const queuedResult = getCached<NormalizedShow>(cacheKey);
    if (queuedResult) return queuedResult;
  }
  if (signal?.aborted) throw createAbortError();

  // Queue time is separate from the per-title network timeout.
  const controller = timeoutMs ? new AbortController() : undefined;
  const abort = () => controller?.abort();
  const timer = timeoutMs ? setTimeout(abort, timeoutMs) : undefined;
  if (controller) signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await request<{ data: JikanAnime }>(
      `/anime/${id}`, undefined, controller?.signal ?? signal, recommendation
    );
    const normalized = normalizeJikanAnime(response.data);
    setCached(cacheKey, normalized, cacheTtlMs);
    return normalized;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (controller) signal?.removeEventListener("abort", abort);
  }
}

export async function getJikanAnimeEpisodes(
  malId: number,
  maxPages?: number
): Promise<NormalizedEpisode[]> {
  const safeMaxPages = Number.isFinite(maxPages)
    ? Math.min(Math.max(1, Math.floor(maxPages as number)), MAX_JIKAN_EPISODE_PAGES)
    : DEFAULT_CONSERVATIVE_JIKAN_EPISODE_PAGES;
  const cacheKey = `jikan-anime-episodes:${malId}:${safeMaxPages}`;
  const cached = getCached<NormalizedEpisode[]>(cacheKey);
  if (cached) {
    return cached;
  }

  const episodes: NormalizedEpisode[] = [];
  let page = 1;

  while (page <= safeMaxPages) {
    const pageResult = await getJikanAnimeEpisodesPage(malId, page);
    episodes.push(...pageResult.episodes);

    if (!pageResult.hasNextPage) {
      break;
    }

    page += 1;
  }

  episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);

  setCached(cacheKey, episodes, cacheTtlMs);
  return episodes;
}

export async function getJikanAnimeEpisodesPage(
  malId: number,
  page = 1
): Promise<JikanAnimeEpisodesPage> {
  const safePage = Math.max(1, Math.floor(page));
  const cacheKey = `jikan-anime-episodes-page:${malId}:${safePage}`;
  const cached = getCached<JikanAnimeEpisodesPage>(cacheKey);
  if (cached) {
    return cached;
  }

  const response = await request<JikanAnimeEpisodesResponse>(
    `/anime/${malId}/episodes`,
    { page: String(safePage) }
  );

  const episodes = response.data.map((episode, index) => {
    const fallbackEpisodeNumber = (safePage - 1) * 100 + index + 1;
    const episodeNumber =
      typeof episode.mal_id === "number" && episode.mal_id > 0
        ? episode.mal_id
        : fallbackEpisodeNumber;

    return {
      id: `jikan-episode:${malId}:${episodeNumber}`,
      seasonNumber: 1,
      episodeNumber,
      name: episode.title ?? episode.title_romanji ?? `Episode ${episodeNumber}`,
      airDate: normalizeDateString(episode.aired),
      runtime: parseJikanDurationToMinutes(episode.duration),
    };
  });

  const result = {
    episodes,
    hasNextPage: Boolean(response.pagination?.has_next_page),
  };

  setCached(cacheKey, result, cacheTtlMs);
  return result;
}
