import { useEffect, useMemo, useRef, useState } from "react";
import { resolveTitleTrailer, resolveTitleTrailerEarly, trailerSeed, withTitleDetails } from "@/lib/api/trailers";
import type { NormalizedShow } from "@/lib/api/types";
import type { ShowRouteId } from "@/lib/show-route";
import type { TrailerFeedItem } from "@/lib/trailers/types";

export type TitleTrailerStatus = "idle" | "loading" | "ready" | "none";

type Lookup = {
  key: string | null;
  /** "undecided": the id alone was not enough, so it takes the loaded title. */
  status: TitleTrailerStatus | "undecided";
  item: TrailerFeedItem | null;
};

const NOTHING: Lookup = { key: null, status: "idle", item: null };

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
 * Resolves a playable trailer in the background for a Show Details title. The
 * lookup starts from the link, beside the page's own request, so the button is
 * usually ready with the page. Keyed on the title identity so tracking/progress
 * mutations never trigger duplicate lookups or flicker the button.
 */
export function useTitleTrailer(show: NormalizedShow | null, route: ShowRouteId | null, enabled = true) {
  const seed = useMemo(() => (enabled ? trailerSeed(route) : null), [enabled, route]);
  const key = enabled ? titleIdentityKey(seed ?? show) : null;
  const showRef = useRef(show);
  showRef.current = show;
  const seedRef = useRef(seed);
  seedRef.current = seed;

  const [lookup, setLookup] = useState<Lookup>(NOTHING);

  useEffect(() => {
    const early = seedRef.current;
    const target = early ?? showRef.current;
    if (!key || !target) {
      setLookup(NOTHING);
      return;
    }
    const controller = new AbortController();
    setLookup({ key, status: "loading", item: null });
    void (early ? resolveTitleTrailerEarly(target, controller.signal) : resolveTitleTrailer(target, controller.signal))
      .catch(() => null)
      .then((item) => {
        if (controller.signal.aborted) return;
        setLookup({ key, status: item ? "ready" : item === undefined ? "undecided" : "none", item: item ?? null });
      });
    return () => controller.abort();
  }, [key]);

  const current = lookup.key === key ? lookup : null;
  const needsShow = current?.status === "undecided" && show !== null;
  useEffect(() => {
    const target = showRef.current;
    if (!needsShow || !target) return;
    const controller = new AbortController();
    void resolveTitleTrailer(target, controller.signal)
      .catch(() => null)
      .then((item) => {
        if (!controller.signal.aborted) setLookup({ key, status: item ? "ready" : "none", item });
      });
    return () => controller.abort();
  }, [key, needsShow]);

  const found = current?.item ?? null;
  const item = useMemo(() => (found ? withTitleDetails(found, show) : null), [found, show]);
  const status: TitleTrailerStatus = !key
    ? "idle"
    : !current || current.status === "undecided"
      ? "loading"
      : current.status;
  return { status, item };
}
