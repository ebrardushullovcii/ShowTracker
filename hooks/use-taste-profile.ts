import { useQuery } from "convex/react";
import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { buildTasteProfile, withRecentActivity, type TasteProfile } from "@/lib/recommendations/taste-profile";

const RECENT_SEEDS_PER_TYPE = 30;
const FAVORITES_LIMIT = 60;

/**
 * What the library and the liked trailers say about the viewer's taste, for every screen that ranks
 * titles by it (For You and Trailers). It follows the library live: a screen
 * that should not reshuffle under the viewer keeps the profile it started with.
 */
export function useTasteProfile() {
  const trackedIds = useQuery(api.shows.getTrackedIds, {});
  // Newest activity straight from the watch indexes. It keeps very large
  // libraries current, where the tracked rows above stop at their limit.
  const recentActivity = useQuery(api.shows.getRecommendationSeedsByMedia, {
    limitPerType: RECENT_SEEDS_PER_TYPE,
  });
  const favorites = useQuery(api.stats.getUserFavorites, { limit: FAVORITES_LIMIT });
  const likes = useQuery(api.trailers.listLikes, {});

  const profile = useMemo<TasteProfile | undefined>(() => {
    if (trackedIds === undefined || recentActivity === undefined || favorites === undefined || likes === undefined) return undefined;
    const recent = [...recentActivity.tv, ...recentActivity.anime, ...recentActivity.movie];
    return buildTasteProfile(withRecentActivity(trackedIds, recent), favorites, Date.now(), likes);
  }, [favorites, likes, recentActivity, trackedIds]);

  return { profile, trackedIds, isLoading: profile === undefined };
}
