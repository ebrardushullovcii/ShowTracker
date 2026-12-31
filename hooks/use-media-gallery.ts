import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadMediaGallery, startingGallery } from "@/lib/api/media-gallery";
import type { NormalizedShow } from "@/lib/api/types";
import type { MediaGallery } from "@/lib/media/types";

type Answer = { key: string; gallery: MediaGallery | null };

/** Asks for a title's artwork and videos once the Media tab is open. Until then there is what the page already has. */
export function useMediaGallery(show: NormalizedShow, originalLanguage?: string) {
  const key = `${show.mediaType}:${show.tmdbId ?? ""}:${show.anilistId ?? ""}:${show.id}:${originalLanguage ?? ""}`;
  const showRef = useRef(show);
  showRef.current = show;
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setAnswer(null);
    loadMediaGallery(showRef.current, { originalLanguage, signal: controller.signal })
      .catch(() => null)
      .then((gallery) => {
        if (!controller.signal.aborted) setAnswer({ key, gallery });
      });
    return () => controller.abort();
  }, [attempt, key, originalLanguage]);

  const current = answer?.key === key ? answer : null;
  const { posterUrl, backdropUrl } = show;
  const starting = useMemo(() => startingGallery({ ...showRef.current, posterUrl, backdropUrl }), [backdropUrl, posterUrl]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return {
    status: !current ? ("loading" as const) : current.gallery ? ("ready" as const) : ("error" as const),
    gallery: current?.gallery ?? starting,
    retry,
  };
}
