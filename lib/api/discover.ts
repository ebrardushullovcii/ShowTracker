import { getTrendingAniList, searchAniList } from "./anilist";
import { discoverTmdb, getTrendingTmdb } from "./tmdb";

export const INITIAL_ITEMS_PER_PAGE = 20;

type Category = "tv" | "anime" | "movie";
type Filters = { genres: string[]; year?: number; rating?: number };

/** A null page means the category is exhausted or still loading its first page. */
export async function loadDiscoverPages(
  pages: Record<Category, number | null>,
  filters: Filters | undefined,
  signal: AbortSignal,
  tab: Category | "all"
) {
  async function load<T>(category: Category, fetchPage: (page: number) => Promise<T>) {
    const page = pages[category];
    if (page === null || signal.aborted || (tab !== "all" && tab !== category)) return null;
    try {
      return await fetchPage(page);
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
          vote_average_gte: filters.rating,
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
          minScore: filters.rating === undefined ? undefined : filters.rating * 10,
        }, options)
      : getTrendingAniList(page, INITIAL_ITEMS_PER_PAGE, undefined, options)),
    tmdb("movie"),
  ]);
}
