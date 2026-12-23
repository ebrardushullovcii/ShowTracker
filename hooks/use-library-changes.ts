import { useMutation } from "convex/react";
import { useEffect, useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { showFavorite, showRemoved, showRestored, showStatus } from "@/lib/tracking/optimistic";
import type { FunctionArgs } from "convex/server";

type Title = FunctionArgs<typeof api.shows.removeFromWatchlist>;

const broughtBack = new Set<(from: object) => void>();

/**
 * Calls `refresh` when a title was brought back from another page than `page`.
 * Undo outlives the page it was offered on, and what this one has loaded about
 * watched episodes may be from before.
 */
export function useBroughtBackElsewhere(page: object, refresh: () => void) {
  useEffect(() => {
    const listener = (from: object) => {
      if (from !== page) refresh();
    };
    broughtBack.add(listener);
    return () => {
      broughtBack.delete(listener);
    };
  }, [page, refresh]);
}

/** Changes to the viewer's library that are on screen at once and saved behind it. */
export function useLibraryChanges() {
  const status = useMutation(api.shows.setWatchlistStatus);
  const favorite = useMutation(api.shows.setFavoriteStatus);
  const remove = useMutation(api.shows.removeFromWatchlist);
  const undoRemove = useMutation(api.shows.undoRemoveFromWatchlist);
  return useMemo(
    () => ({
      setStatus: status.withOptimisticUpdate((store, args) => showStatus(store, args)),
      setFavorite: favorite.withOptimisticUpdate((store, args) => showFavorite(store, args.show, args.isFavorite)),
      remove: remove.withOptimisticUpdate((store, args) => showRemoved(store, args.show)),
      /** `before` is how the title was tracked. Can be called before the removal has arrived: the server takes them in order. */
      undoRemove: async (args: Title, before: Parameters<typeof showRestored>[2], page: object) => {
        const undone = await undoRemove.withOptimisticUpdate((store, { show }) => showRestored(store, show, before))(args);
        if (undone) broughtBack.forEach((listener) => listener(page));
        return undone;
      },
    }),
    [favorite, remove, status, undoRemove]
  );
}
