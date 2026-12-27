import { getCached, setCached } from "./cache";
import { readErrorBody } from "./error-body";
import { getProviderAccessToken } from "./auth-token";
import { createAbortError, createAllowance, createCooldown, waitWithAbort } from "./cooldown";
import {
  EMPTY_SHOW_CREDITS,
  normalizeAniListCredits,
  type AniListCreditsMedia,
  type ShowCredits,
} from "./credits";
import { normalizeAniListMedia } from "./normalize";
import { getJikanAnime, getJikanRecommendationBackoffMs } from "./jikan";
import type { NormalizedShow } from "./types";

const anilistUrl =
  process.env.EXPO_PUBLIC_ANILIST_URL ?? "https://graphql.anilist.co";
const convexSiteUrl = process.env.EXPO_PUBLIC_CONVEX_SITE_URL?.replace(/\/+$/, "");

const anilistScheduleCacheVersion = "v3";
const anilistRelationsCacheVersion = "v1";

const cacheTtlMs = 15 * 60 * 1000;

function isBrowserDomAvailable() {
  return (
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    typeof document.createElement === "function"
  );
}

function getAniListRequestUrls() {
  const urls: string[] = [];

  if (isBrowserDomAvailable() && convexSiteUrl) {
    urls.push(`${convexSiteUrl}/anilist`);
  }

  urls.push(anilistUrl);
  return Array.from(new Set(urls));
}

const anilistMediaSelection = `
  id
  idMal
  type
  title { romaji english native }
  description
  coverImage { large extraLarge }
  bannerImage
  genres
  status
  episodes
  duration
  averageScore
  startDate { year month day }
  format
  season
  seasonYear
  nextAiringEpisode { episode }
`;

type AniListMediaType = "ANIME" | "MANGA";

export type AniListRelationEdge = {
  relationType?: string | null;
  node?: AniListMedia | null;
};

export type AniListMedia = {
  id: number;
  idMal?: number | null;
  type?: AniListMediaType;
  title: {
    romaji?: string;
    english?: string;
    native?: string;
  };
  description?: string | null;
  coverImage?: { large?: string; extraLarge?: string };
  bannerImage?: string | null;
  genres?: string[];
  status?: string;
  episodes?: number;
  duration?: number;
  averageScore?: number;
  startDate?: { year?: number; month?: number; day?: number };
  format?: string | null;
  season?: string | null;
  seasonYear?: number | null;
  nextAiringEpisode?: { episode?: number | null } | null;
  relations?: {
    edges?: AniListRelationEdge[] | null;
  } | null;
};

export type AniListSearchResult = {
  data: {
    Page: {
      pageInfo: { total: number; currentPage: number; lastPage: number };
      media: AniListMedia[];
    };
  };
};

export type AniListNormalizedResult = {
  items: NormalizedShow[];
  pageInfo: {
    total: number;
    currentPage: number;
    lastPage: number;
  };
};

export type AniListScheduleResult = {
  data: {
    Page: {
      pageInfo?: {
        currentPage?: number;
        hasNextPage?: boolean;
      };
      airingSchedules: AniListAiringSchedule[];
    };
  };
};

export type AniListMediaByIdResult = {
  data: {
    Media: AniListMedia | null;
  };
};

export type AniListMediaByMalIdResult = {
  data: {
    Media: AniListMedia | null;
  };
};

export type AniListMediaRelationsResult = {
  data: {
    Media: AniListMedia | null;
  };
};

export type AniListAiringSchedule = {
  id: number;
  airingAt: number;
  episode: number;
  media: AniListMedia;
};

export type AniListRelatedShow = {
  relationType: string;
  anilistId: number;
  show: NormalizedShow;
};

export type AniListAnimeRelations = {
  root: NormalizedShow;
  relations: AniListRelatedShow[];
};

function hasRequiredAnimeFields(show: NormalizedShow) {
  return (
    !!show.firstAired &&
    typeof show.totalEpisodes === "number" &&
    typeof show.episodeRuntime === "number"
  );
}

/** Jikan only fills gaps here, and it can be slow. The title itself does not wait longer for it than this. */
const GAPS_WAIT_MS = 1500;

/** Jikan does not know the title. Anything else that fails may work the next time. */
function isJikanNotFound(error: unknown) {
  return (error as { status?: unknown } | null | undefined)?.status === 404;
}

/** `degraded` means Jikan could not answer for now, so gaps may remain that a later try can fill. */
async function patchAniListWithJikanFallback(
  show: NormalizedShow,
  malId?: number,
  options?: { recommendation: true; signal?: AbortSignal }
): Promise<{ show: NormalizedShow; degraded: boolean }> {
  const resolvedMalId = show.malId ?? malId;
  if (!resolvedMalId || hasRequiredAnimeFields(show)) {
    return { show, degraded: false };
  }

  try {
    const jikanShow = await getJikanAnime(resolvedMalId, { ...options, timeoutMs: GAPS_WAIT_MS });
    return {
      show: {
        ...show,
        malId: show.malId ?? jikanShow.malId,
        firstAired: show.firstAired ?? jikanShow.firstAired,
        totalEpisodes: show.totalEpisodes ?? jikanShow.totalEpisodes,
        episodeRuntime: show.episodeRuntime ?? jikanShow.episodeRuntime,
        status: show.status ?? jikanShow.status,
        releasedEpisodes: show.releasedEpisodes ?? jikanShow.releasedEpisodes,
      },
      degraded: false,
    };
  } catch (error) {
    if (options?.signal?.aborted) throw createAbortError();
    return { show, degraded: !isJikanNotFound(error) };
  }
}

async function normalizeAniListMediaWithFallback(media: AniListMedia) {
  const normalized = normalizeAniListMedia(media);
  const { show } = await patchAniListWithJikanFallback(normalized, media.idMal ?? undefined);
  return show;
}

/** AniList allows 30 requests a minute. Searching leaves some of them for what has no other source. */
const optionalAllowance = createAllowance(18, 60_000);
const cooldowns = new Map<string, ReturnType<typeof createCooldown>>();
function cooldownOf(url: string) {
  const known = cooldowns.get(url);
  if (known) return known;
  const made = createCooldown();
  cooldowns.set(url, made);
  return made;
}

export type AniListRequestOptions = {
  signal?: AbortSignal;
  /** There is something else to show. Fail at once rather than wait while AniList turns us away. */
  optional?: boolean;
};

async function request<T>(
  query: string,
  variables: Record<string, unknown>,
  options?: AniListRequestOptions
) {
  const baseDelayMs = 750;
  const tooMany = { status: 429, body: "AniList is turning requests away for now." };

  type AniListError = {
    status: number;
    body: unknown;
  };

  const requestUrls = getAniListRequestUrls();

  for (let urlIndex = 0; urlIndex < requestUrls.length; urlIndex += 1) {
    const requestUrl = requestUrls[urlIndex];
    const isLastUrl = urlIndex === requestUrls.length - 1;
    const maxAttempts = requestUrl === anilistUrl ? 4 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (options?.signal?.aborted) {
        throw createAbortError();
      }

      const cooldown = cooldownOf(requestUrl);
      if (cooldown.left() > 0) {
        if (!isLastUrl) break;
        if (options?.optional) throw tooMany;
        await waitWithAbort(cooldown.left() + Math.random() * 250, options?.signal);
      }
      if (requestUrl === anilistUrl) {
        if (options?.optional && optionalAllowance.isUsedUp()) throw tooMany;
        optionalAllowance.note();
      }

      let response: Response;
      try {
        response = await fetch(requestUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...(requestUrl === `${convexSiteUrl}/anilist` && getProviderAccessToken()
              ? { Authorization: `Bearer ${getProviderAccessToken()}` } : {}),
          },
          body: JSON.stringify({ query, variables }),
          signal: options?.signal,
        });
      } catch (error) {
        if (!isLastUrl && !options?.signal?.aborted) {
          break;
        }
        throw error;
      }

      if (response.ok) {
        return (await response.json()) as T;
      }

      const retryAfter = response.headers.get("Retry-After");
      const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : NaN;
      const delayMs = Number.isFinite(retryAfterMs)
        ? retryAfterMs
        : baseDelayMs * 2 ** (attempt - 1);
      if (response.status === 429) cooldown.begin(delayMs);

      if (response.status !== 429) {
        if (
          !isLastUrl &&
          (response.status === 403 ||
            (response.status >= 500 && response.status < 600))
        ) {
          break;
        }

        const body = await readErrorBody(response);
        const error: AniListError = { status: response.status, body };
        throw error;
      }

      if (attempt === maxAttempts || options?.optional) {
        if (!isLastUrl) {
          break;
        }

        const body = await readErrorBody(response);
        const error: AniListError = { status: response.status, body };
        throw error;
      }

      // The next attempt waits until the cooldown is over.
    }
  }

  throw new Error("AniList request failed: exceeded retry attempts");
}

export type AniListFilterParams = {
  genres?: string[];
  seasonYear?: number;
  minScore?: number;
  maxScore?: number;
  status?: string;
};

export async function searchAniList(
  query: string,
  page = 1,
  perPage = 20,
  filters?: AniListFilterParams,
  options?: AniListRequestOptions
) {
  const normalizedQuery = query.trim();
  const hasSearch = normalizedQuery.length > 0;
  const filterKey = filters
    ? Object.entries(filters)
        .map(([k, v]) => `${k}:${JSON.stringify(v)}`)
        .join(",")
    : "";
  const cacheKey = `anilist-search:${normalizedQuery}:${page}:${perPage}:${filterKey}`;
  const cached = getCached<AniListNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const conditions: string[] = ["type: ANIME"];
  const variableDefinitions: string[] = ["$page: Int", "$perPage: Int"];
  const variables: Record<string, unknown> = {
    page,
    perPage,
  };

  if (hasSearch) {
    conditions.push(`search: $search`);
    variableDefinitions.unshift("$search: String");
    variables.search = normalizedQuery;
  }
  if (filters?.genres?.length) {
    conditions.push(`genre_in: $genres`);
    variableDefinitions.push("$genres: [String]");
    variables.genres = filters.genres;
  }
  if (filters?.seasonYear) {
    conditions.push(`seasonYear: $seasonYear`);
    variableDefinitions.push("$seasonYear: Int");
    variables.seasonYear = filters.seasonYear;
  }
  if (filters?.minScore) {
    conditions.push(`averageScore_greater: $minScore`);
    variableDefinitions.push("$minScore: Int");
    variables.minScore = filters.minScore;
  }
  if (filters?.maxScore != null) {
    conditions.push("averageScore_lesser: $maxScore");
    variableDefinitions.push("$maxScore: Int");
    variables.maxScore = filters.maxScore;
  }
  if (filters?.status) {
    conditions.push(`status: $status`);
    variableDefinitions.push("$status: MediaStatus");
    variables.status = filters.status;
  }

  const data = await request<AniListSearchResult>(
    `query (${variableDefinitions.join(", ")}) {
      Page(page: $page, perPage: $perPage) {
        pageInfo { total currentPage lastPage }
        media(${conditions.join(", ")}, sort: POPULARITY_DESC) {
          ${anilistMediaSelection}
        }
      }
    }`,
    variables,
    options
  );

  const normalized: AniListNormalizedResult = {
    items: data.data.Page.media.map((media) => normalizeAniListMedia(media)),
    pageInfo: data.data.Page.pageInfo,
  };

  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

export async function getTrendingAniList(
  page = 1,
  perPage = 20,
  filters?: AniListFilterParams,
  options?: AniListRequestOptions
) {
  const filterKey = filters
    ? Object.entries(filters)
        .map(([k, v]) => `${k}:${JSON.stringify(v)}`)
        .join(",")
    : "";
  const cacheKey = `anilist-trending:${page}:${perPage}:${filterKey}`;
  const cached = getCached<AniListNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const conditions: string[] = ["type: ANIME"];
  const variableDefinitions: string[] = ["$page: Int", "$perPage: Int"];
  const variables: Record<string, unknown> = {
    page,
    perPage,
  };

  if (filters?.genres?.length) {
    conditions.push(`genre_in: $genres`);
    variableDefinitions.push("$genres: [String]");
    variables.genres = filters.genres;
  }
  if (filters?.seasonYear) {
    conditions.push(`seasonYear: $seasonYear`);
    variableDefinitions.push("$seasonYear: Int");
    variables.seasonYear = filters.seasonYear;
  }
  if (filters?.minScore) {
    conditions.push(`averageScore_greater: $minScore`);
    variableDefinitions.push("$minScore: Int");
    variables.minScore = filters.minScore;
  }
  if (filters?.maxScore != null) {
    conditions.push("averageScore_lesser: $maxScore");
    variableDefinitions.push("$maxScore: Int");
    variables.maxScore = filters.maxScore;
  }
  if (filters?.status) {
    conditions.push(`status: $status`);
    variableDefinitions.push("$status: MediaStatus");
    variables.status = filters.status;
  }

  const data = await request<AniListSearchResult>(
    `query (${variableDefinitions.join(", ")}) {
      Page(page: $page, perPage: $perPage) {
        pageInfo { total currentPage lastPage }
        media(${conditions.join(", ")}, sort: TRENDING_DESC) {
          ${anilistMediaSelection}
        }
      }
    }`,
    variables,
    options
  );

  const normalized: AniListNormalizedResult = {
    items: data.data.Page.media.map((media) => normalizeAniListMedia(media)),
    pageInfo: data.data.Page.pageInfo,
  };

  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

export async function getAniListAiringSchedule(
  page = 1,
  perPage = 50,
  fromTimestamp?: number,
  toTimestamp?: number
) {
  const cacheKey = `anilist-schedule:${anilistScheduleCacheVersion}:${page}:${perPage}:${fromTimestamp}:${toTimestamp}`;
  const cached = getCached<AniListScheduleResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<AniListScheduleResult>(
    `query ($page: Int, $perPage: Int, $airingAt_greater: Int, $airingAt_lesser: Int) {
      Page(page: $page, perPage: $perPage) {
        pageInfo { currentPage hasNextPage }
        airingSchedules(
          airingAt_greater: $airingAt_greater
          airingAt_lesser: $airingAt_lesser
        ) {
          id
          airingAt
          episode
          media {
            ${anilistMediaSelection}
          }
        }
      }
    }`,
    {
      page,
      perPage,
      airingAt_greater: fromTimestamp,
      airingAt_lesser: toTimestamp,
    }
  );

  setCached(cacheKey, data, cacheTtlMs);
  return data;
}

export async function getAniListMediaById(
  id: number
): Promise<NormalizedShow | null> {
  const cacheKey = `anilist-media:${id}`;
  const cached = getCached<NormalizedShow>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<AniListMediaByIdResult>(
    `query ($id: Int) {
      Media(id: $id, type: ANIME) {
        ${anilistMediaSelection}
      }
    }`,
    { id }
  );

  const media = data.data.Media;
  if (!media) {
    return null;
  }

  const normalized = await normalizeAniListMediaWithFallback(media);
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

const anilistCreditPersonSelection = `id name { full } image { large }`;

export async function getAniListCredits(id: number): Promise<ShowCredits> {
  const cacheKey = `anilist-credits:${id}`;
  const cached = getCached<ShowCredits>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<{ data: { Media: AniListCreditsMedia | null } }>(
    `query ($id: Int) {
      Media(id: $id, type: ANIME) {
        characters(sort: [ROLE, RELEVANCE, ID], perPage: 20) {
          edges {
            role
            node { ${anilistCreditPersonSelection} }
            japaneseVoiceActors: voiceActors(language: JAPANESE, sort: [RELEVANCE, ID]) { ${anilistCreditPersonSelection} }
            voiceActors(sort: [RELEVANCE, ID]) { ${anilistCreditPersonSelection} languageV2 }
          }
        }
        staff(sort: [RELEVANCE, ID], perPage: 25) {
          edges { role node { ${anilistCreditPersonSelection} } }
        }
      }
    }`,
    { id }
  );

  const credits = data.data.Media ? normalizeAniListCredits(data.data.Media) : EMPTY_SHOW_CREDITS;
  setCached(cacheKey, credits, cacheTtlMs);
  return credits;
}

export async function getAniListMediaByMalId(
  malId: number
): Promise<NormalizedShow | null> {
  const cacheKey = `anilist-media-by-mal:${malId}`;
  const cached = getCached<NormalizedShow>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<AniListMediaByMalIdResult>(
    `query ($idMal: Int) {
      Media(idMal: $idMal, type: ANIME) {
        ${anilistMediaSelection}
      }
    }`,
    { idMal: malId }
  );

  const media = data.data.Media;
  if (!media) {
    return null;
  }

  const normalized = await normalizeAniListMediaWithFallback(media);
  setCached(cacheKey, normalized, cacheTtlMs);
  return normalized;
}

export async function getAniListAnimeRelations(
  anilistId: number
): Promise<AniListAnimeRelations | null> {
  const cacheKey = `anilist-relations:${anilistRelationsCacheVersion}:${anilistId}`;
  const cached = getCached<AniListAnimeRelations>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<AniListMediaRelationsResult>(
    `query ($id: Int) {
      Media(id: $id, type: ANIME) {
        ${anilistMediaSelection}
        relations {
          edges {
            relationType
            node {
              ${anilistMediaSelection}
            }
          }
        }
      }
    }`,
    { id: anilistId }
  );

  const media = data.data.Media;
  if (!media) {
    return null;
  }

  const rootShowBase = await normalizeAniListMediaWithFallback(media);
  const relatedShows: AniListRelatedShow[] = [];
  const seen = new Set<number>();

  for (const edge of media.relations?.edges ?? []) {
    const node = edge?.node;
    const relationType = edge?.relationType ?? "UNKNOWN";
    if (!node || node.type !== "ANIME") {
      continue;
    }

    if (seen.has(node.id)) {
      continue;
    }
    seen.add(node.id);

    const normalizedNode = await normalizeAniListMediaWithFallback(node);
    relatedShows.push({
      relationType,
      anilistId: node.id,
      show: normalizedNode,
    });
  }

  const rootShow: NormalizedShow = {
    ...rootShowBase,
    rootAnilistId: rootShowBase.anilistId ?? media.id,
    relatedAnilistIds: relatedShows.map((entry) => entry.anilistId),
  };

  const result: AniListAnimeRelations = {
    root: rootShow,
    relations: relatedShows,
  };

  setCached(cacheKey, result, cacheTtlMs);
  return result;
}

export async function getAniListRecommendations(
  anilistId: number,
  page: number = 1,
  perPage: number = 10,
  options?: { signal?: AbortSignal }
): Promise<AniListNormalizedResult> {
  const cacheKey = `anilist-recommendations:${anilistId}:${page}:${perPage}`;
  const cached = getCached<AniListNormalizedResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const data = await request<{
    data: {
      Media: {
        recommendations: {
          pageInfo: {
            total: number;
            currentPage: number;
            lastPage: number;
          };
          nodes: {
            mediaRecommendation?: AniListMedia | null;
          }[];
        };
      } | null;
    };
  }>(
    `query ($id: Int, $page: Int, $perPage: Int) {
      Media(id: $id, type: ANIME) {
        recommendations(page: $page, perPage: $perPage) {
          pageInfo {
            total
            currentPage
            lastPage
          }
          nodes {
            mediaRecommendation {
              ${anilistMediaSelection}
            }
          }
        }
      }
    }`,
    { id: anilistId, page, perPage },
    options
  );

  const media = data.data.Media;
  if (!media) {
    return {
      items: [],
      pageInfo: { total: 0, currentPage: page, lastPage: page },
    };
  }

  const recommendations = media.recommendations?.nodes ?? [];
  const patched = await Promise.all(recommendations.flatMap((node) => {
    const media = node?.mediaRecommendation;
    return media?.type === "ANIME"
      ? [patchAniListWithJikanFallback(normalizeAniListMedia(media), media.idMal ?? undefined, {
          recommendation: true, signal: options?.signal,
        })]
      : [];
  }));
  if (options?.signal?.aborted) throw createAbortError();
  const items = patched.map(({ show }) => show);

  const pageInfo = media.recommendations?.pageInfo ?? {
    total: items.length,
    currentPage: page,
    lastPage: page,
  };

  const result: AniListNormalizedResult = {
    items,
    pageInfo,
  };

  // Keep a page with unfilled gaps only while Jikan turns us away. The next call after that fills them.
  const degraded = patched.some((entry) => entry.degraded);
  const ttlMs = degraded ? Math.min(getJikanRecommendationBackoffMs(), cacheTtlMs) : cacheTtlMs;
  if (ttlMs > 0) setCached(cacheKey, result, ttlMs);
  return result;
}

export { request as requestAniList };
