import { useCallback, useEffect, useRef, useState } from "react";
import { loadEpisodeDetails, type EpisodeDetails } from "@/lib/api/episode-details";
import type { NormalizedEpisode, NormalizedShow } from "@/lib/api/types";

/** Asks for what the episode list does not have. A new answer never shows under another episode. */
export function useEpisodeDetails(show: NormalizedShow, episode: NormalizedEpisode, originalLanguage?: string) {
  const key = `${show.id}:${episode.id}:${episode.seasonNumber}:${episode.episodeNumber}`;
  const latest = useRef({ show, episode, originalLanguage });
  latest.current = { show, episode, originalLanguage };
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; details: EpisodeDetails | null; failed: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setAnswer(null);
    const { show, episode, originalLanguage } = latest.current;
    loadEpisodeDetails(show, episode, { originalLanguage, signal: controller.signal }).then(
      (details) => {
        if (!controller.signal.aborted) setAnswer({ key, details, failed: false });
      },
      () => {
        if (!controller.signal.aborted) setAnswer({ key, details: null, failed: true });
      }
    );
    return () => controller.abort();
  }, [attempt, key]);

  const current = answer?.key === key ? answer : null;
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return {
    details: current?.details ?? null,
    status: !current ? ("loading" as const) : current.failed ? ("failed" as const) : ("ready" as const),
    retry,
  };
}
