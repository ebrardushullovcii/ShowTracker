import { Ionicons } from "@expo/vector-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ArtGrid } from "@/components/media/ArtGrid";
import type { ArtSession } from "@/components/media/ArtViewer";
import { Pulse } from "@/components/Pulse";
import { loadSceneSeasons, loadScenes, releasedSeasons } from "@/lib/api/media-gallery";
import type { NormalizedEpisode, NormalizedSeason } from "@/lib/api/types";
import { selectionFeedback } from "@/lib/feedback";
import { artRows } from "@/lib/media/layout";
import { NOTHING_SEEN, eligibleEpisodes, hasUnwatchedAired, keepEpisodes, sceneSeasons, type WatchedEpisodes } from "@/lib/media/stills";
import type { MediaGallery, SceneEpisode } from "@/lib/media/types";

/** What the page knows of the viewer's progress. Until it is "ready" nobody can tell what would spoil them. */
export type SceneProgress = {
  status: "loading" | "ready" | "failed";
  watched: WatchedEpisodes;
  /** Names what is still missing. Changes when there is something new to load. */
  missing: string;
  /** Loads it, once. After a failure it takes another call. */
  load: () => void;
};

/** Loads something for `key`, once there is one. `value` is null when it could not be loaded. */
function useLoaded<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const [loaded, setLoaded] = useState<{ key: string; value: T | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    setLoaded(null);
    latest.current(controller.signal)
      .catch(() => null)
      .then((value) => {
        if (!controller.signal.aborted) setLoaded({ key, value });
      });
    return () => controller.abort();
  }, [attempt, key]);
  return { answer: key && loaded?.key === key ? loaded : null, retry: () => setAttempt((count) => count + 1) };
}

/** The best stills of the best episodes the viewer has seen. Nothing is asked for until this is on screen. */
export function StillsPanel({
  source,
  progress,
  prepareSeason,
  includeUnwatched,
  onIncludeUnwatched,
  desktop,
  onOpen,
}: {
  source: NonNullable<MediaGallery["stills"]>;
  progress: SceneProgress;
  /** Gives a season's episodes the dates the page goes by. */
  prepareSeason: (season: NormalizedSeason) => NormalizedEpisode[];
  includeUnwatched: boolean;
  onIncludeUnwatched: (include: boolean) => void;
  desktop: boolean;
  onOpen: (session: ArtSession) => void;
}) {
  const { load, missing } = progress;
  useEffect(() => {
    if (source.sharesProgress) load();
  }, [load, missing, source.sharesProgress]);
  const status = source.sharesProgress ? progress.status : "ready";
  const watched = source.sharesProgress ? progress.watched : NOTHING_SEEN;

  const mode = `${source.tmdbId}:${includeUnwatched}`;
  // While progress is loaded anew, what was chosen before stays.
  const kept = useRef<{ mode: string; episodes: SceneEpisode[] } | null>(null);
  const before = kept.current?.mode === mode ? kept.current.episodes : null;
  const ready = status === "ready";
  const seasons = useLoaded(ready || before ? mode : null, () =>
    loadSceneSeasons(source.tmdbId, sceneSeasons(source.seasons, watched, includeUnwatched)));
  const answer = seasons.answer?.value;
  const released = useMemo(() => (answer ? releasedSeasons(answer, prepareSeason) : null), [answer, prepareSeason]);

  const episodes = !ready ? before : released && keepEpisodes(before, eligibleEpisodes(released, watched, includeUnwatched));
  useEffect(() => {
    if (episodes) kept.current = { mode, episodes };
  });

  const wanted = episodes?.length
    ? `${source.tmdbId}:${episodes.map((episode) => `${episode.seasonNumber}.${episode.episodeNumber}`).join(",")}`
    : null;
  const scenes = useLoaded(wanted, (signal) => loadScenes(source.tmdbId, episodes!, signal));
  const images = scenes.answer?.value;

  const [offered, setOffered] = useState(false);
  const unwatched = ready && released ? hasUnwatchedAired(source.seasons, released, watched) : null;
  useEffect(() => {
    // Between the two answers the switch stays where it is.
    if (unwatched !== null) setOffered(unwatched);
  }, [unwatched]);

  const columns = desktop ? 3 : 2;
  const trouble =
    status === "failed" && !before ? { text: "Your watched episodes couldn't load.", retry: load }
    : seasons.answer?.value === null ? { text: "Stills couldn't load.", retry: seasons.retry }
    : scenes.answer?.value === null ? { text: "Stills couldn't load.", retry: scenes.retry }
    : null;

  return (
    <View style={{ gap: 6 }}>
      {offered && (ready || before) ? (
        <View className="min-h-11 flex-row items-center justify-between gap-3">
          <Text numberOfLines={1} className="shrink text-[13px] text-zinc-400">
            {includeUnwatched ? "From all aired episodes" : watched.seen.size ? "From watched episodes" : "From the first episode"}
          </Text>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="Include stills from unwatched episodes"
            accessibilityState={{ checked: includeUnwatched }}
            onPress={() => {
              selectionFeedback();
              onIncludeUnwatched(!includeUnwatched);
            }}
            className="min-h-11 shrink-0 flex-row items-center gap-1.5 pl-3 active:opacity-70"
          >
            <Ionicons name={includeUnwatched ? "eye" : "eye-off-outline"} size={16} color={includeUnwatched ? "#fafafa" : "#a1a1aa"} />
            <Text className={`text-[13px] font-label ${includeUnwatched ? "text-zinc-50" : "text-zinc-400"}`}>Include unwatched</Text>
          </Pressable>
        </View>
      ) : null}

      {trouble ? (
        <MediaTrouble text={trouble.text} onRetry={trouble.retry} />
      ) : images?.length ? (
        <ArtGrid key={wanted} rows={artRows(images, columns)} limit={desktop ? 3 : 4} desktop={desktop} onOpen={onOpen} />
      ) : images || (episodes && !episodes.length) ? (
        <Text className="py-6 text-center text-[13px] text-text-secondary">No stills to show yet.</Text>
      ) : (
        <Pulse className="gap-2">
          {[0, 1].map((row) => (
            <View key={row} className="flex-row gap-2">
              {Array.from({ length: columns }, (_, at) => (
                <View key={at} className="flex-1 rounded-[13px] bg-bg-surface" style={{ aspectRatio: 16 / 9 }} />
              ))}
            </View>
          ))}
        </Pulse>
      )}
    </View>
  );
}

export function MediaTrouble({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <View className="flex-row items-center justify-between gap-3 rounded-[13px] bg-bg-surface py-2 pl-4 pr-2">
      <Text className="flex-1 text-[13px] text-text-secondary">{text}</Text>
      <Pressable accessibilityRole="button" onPress={onRetry} className="min-h-11 justify-center rounded-full px-4 active:opacity-70">
        <Text className="text-[13px] font-title text-text-primary">Try again</Text>
      </Pressable>
    </View>
  );
}
