import { aniListRatingParams, matchesRatingFilter, tmdbRatingParams, type RatingFilter } from "../filters/rating";
import type { NormalizedShow } from "./types";
import { getTrendingAniList, searchAniList } from "./anilist";
import { discoverTmdb, getTrendingTmdb } from "./tmdb";

export const INITIAL_ITEMS_PER_PAGE = 20;

type Category = "tv" | "anime" | "movie";
type Filters = { genres: string[]; year?: number; rating?: RatingFilter };

/** A null page means the category is exhausted or still loading its first page. */
export async function loadDiscoverPages(
  pages: Record<Category, number | null>,
  filters: Filters | undefined,
  signal: AbortSignal,
  tab: Category | "all"
) {
  const rating = filters?.rating ?? null;
  async function load<T extends { items: NormalizedShow[] }>(category: Category, fetchPage: (page: number) => Promise<T>) {
    const page = pages[category];
    if (page === null || signal.aborted || (tab !== "all" && tab !== category)) return null;
    try {
      const result = await fetchPage(page);
      return rating
        ? { ...result, items: result.items.filter((item) => matchesRatingFilter(item.rating, rating)) }
        : result;
    } catch (error) {
      if (signal.aborted) return null;
      if (tab !== "all") throw error;
      console.warn(`Failed to fetch ${category}:`, error);
      return null;
    }
  }

  const tmdb = (category: "tv" | "movie") => load(category, (page) =>
    filters
      ? discoverTmdb(category, page, {
          with_genres: filters.genres.join(","),
          [category === "tv" ? "first_air_date_year" : "primary_release_year"]: filters.year,
          ...tmdbRatingParams(rating, category),
        }, { signal })
      : getTrendingTmdb(category, "week", page, { signal })
  );
  const options = { signal, optional: tab === "all" };
  return Promise.all([
    tmdb("tv"),
    load("anime", (page) => filters
      ? searchAniList("", page, INITIAL_ITEMS_PER_PAGE, {
          genres: filters.genres.length ? filters.genres : undefined,
          seasonYear: filters.year,
          ...aniListRatingParams(rating),
        }, options)
      : getTrendingAniList(page, INITIAL_ITEMS_PER_PAGE, undefined, options)),
    tmdb("movie"),
  ]);
}
