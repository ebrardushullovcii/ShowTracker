import { useMutation } from "convex/react";
import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { showFavorite, showRemoved, showRestored, showStatus, type Tracking } from "@/lib/tracking/optimistic";
import type { FunctionArgs } from "convex/server";

type Title = FunctionArgs<typeof api.shows.removeFromWatchlist>;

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
      undoRemove: (args: Title, before: Tracking | undefined) =>
        undoRemove.withOptimisticUpdate((store, { show }) => showRestored(store, show, before))(args),
    }),
    [favorite, remove, status, undoRemove]
  );
}
