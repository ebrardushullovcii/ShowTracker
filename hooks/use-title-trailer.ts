import { useEffect, useMemo, useRef, useState } from "react";
import { resolveTitleTrailer } from "@/lib/api/trailers";
import type { NormalizedShow } from "@/lib/api/types";
import type { TrailerFeedItem } from "@/lib/trailers/types";

export type TitleTrailerStatus = "idle" | "loading" | "ready" | "none";

function titleIdentityKey(show: NormalizedShow | null): string | null {
  if (!show) return null;
  if (show.mediaType === "anime") {
    if (typeof show.anilistId === "number") return `anime:anilist:${show.anilistId}`;
    if (typeof show.malId === "number") return `anime:mal:${show.malId}`;
    return null;
  }
  return typeof show.tmdbId === "number" ? `${show.mediaType}:${show.tmdbId}` : null;
}

/**
 * Resolves a playable trailer in the background for a Show Details title.
 * Keyed on the provider title identity so tracking/progress mutations never
 * trigger duplicate lookups or flicker the button.
 */
export function useTitleTrailer(show: NormalizedShow | null, enabled = true) {
  const key = useMemo(() => (enabled ? titleIdentityKey(show) : null), [enabled, show]);
  const showRef = useRef(show);
  showRef.current = show;

  const [state, setState] = useState<{ key: string | null; status: TitleTrailerStatus; item: TrailerFeedItem | null }>({
    key: null,
    status: "idle",
    item: null,
  });

  useEffect(() => {
    const target = showRef.current;
    if (!key || !target) {
      setState({ key: null, status: "idle", item: null });
      return;
    }

    const controller = new AbortController();
    setState((current) =>
      current.key === key && current.status === "ready"
        ? current
        : { key, status: "loading", item: null },
    );

    void resolveTitleTrailer(target, controller.signal)
      .then((item) => {
        if (controller.signal.aborted) return;
        setState({ key, status: item ? "ready" : "none", item });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ key, status: "none", item: null });
      });

    return () => controller.abort();
  }, [key]);

  if (!key || state.key !== key) {
    return {
      status: (key ? "loading" : "idle") as TitleTrailerStatus,
      item: null as TrailerFeedItem | null,
    };
  }
  return { status: state.status, item: state.item };
}
