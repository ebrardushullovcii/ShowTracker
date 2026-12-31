import { useMemo, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { ArtGrid } from "@/components/media/ArtGrid";
import type { ArtSession } from "@/components/media/ArtViewer";
import { ChipRow, MediaChip } from "@/components/media/MediaChip";
import { MediaTrouble, StillsPanel, type SceneProgress } from "@/components/media/StillsPanel";
import { VideoGrid } from "@/components/media/VideoGrid";
import { Pulse } from "@/components/Pulse";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { useMediaGallery } from "@/hooks/use-media-gallery";
import type { NormalizedEpisode, NormalizedSeason, NormalizedShow } from "@/lib/api/types";
import { artRows, featuredRows, type ArtRow } from "@/lib/media/layout";
import type { GalleryVideo } from "@/lib/media/types";

type Category = "all" | "featured" | "backdrops" | "posters" | "seasons" | "stills" | "logos" | "videos";

export type MediaTabProps = {
  show: NormalizedShow;
  originalLanguage?: string;
  progress: SceneProgress;
  prepareSeason: (season: NormalizedSeason) => NormalizedEpisode[];
  onOpenArt: (session: ArtSession) => void;
  onOpenVideo: (video: GalleryVideo) => void;
};

/** A title's artwork and videos. Mounted only while its tab is open, which is when they are asked for. */
export function MediaTab({ show, originalLanguage, progress, prepareSeason, onOpenArt, onOpenVideo }: MediaTabProps) {
  const desktop = useWindowDimensions().width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const { gallery, status, retry } = useMediaGallery(show, originalLanguage);
  const [chosen, setChosen] = useState<Category>("featured");
  const [includeUnwatched, setIncludeUnwatched] = useState(false);

  const pages = useMemo(() => {
    const { backdrops, posters, seasons, logos } = gallery;
    const featured = featuredRows(backdrops, posters, desktop);
    const seasonRows = artRows(seasons, desktop ? 4 : 2);
    const logoRows = artRows(logos, desktop ? 4 : 2);
    const more = seasons.length + logos.length;
    const total = backdrops.length + posters.length + more;
    const art: { value: Category; label: string; count: number; rows: ArtRow[]; limit: number }[] = [
      {
        value: "all", label: "All",
        // Without anything Featured leaves out, or with one kind only, it would say nothing new.
        count: more && total > Math.max(seasons.length, logos.length) ? total : 0,
        rows: [...featured, ...seasonRows, ...logoRows], limit: desktop ? 4 : 6,
      },
      {
        value: "featured", label: "Featured",
        // With only one of the two it would say the same as that one's own page.
        count: backdrops.length && posters.length ? backdrops.length + posters.length : 0,
        rows: featured, limit: desktop ? 2 : 4,
      },
      { value: "backdrops", label: "Backdrops", count: backdrops.length, rows: artRows(backdrops, desktop ? 2 : 1), limit: 4 },
      { value: "posters", label: "Posters", count: posters.length, rows: artRows(posters, desktop ? 4 : 2), limit: desktop ? 2 : 3 },
      { value: "seasons", label: "Seasons", count: seasons.length, rows: seasonRows, limit: 3 },
      { value: "logos", label: "Logos", count: logos.length, rows: logoRows, limit: 4 },
    ];
    return art.filter((page) => page.count > 0);
  }, [desktop, gallery]);

  const chips: { value: Category; label: string; count?: number }[] = [
    ...pages.filter((page) => page.value !== "logos"),
    ...(gallery.stills ? [{ value: "stills" as const, label: "Stills" }] : []),
    ...pages.filter((page) => page.value === "logos"),
    ...(gallery.videos.length ? [{ value: "videos" as const, label: "Videos", count: gallery.videos.length }] : []),
  ];
  const active = chips.find((chip) => chip.value === chosen)?.value ?? chips[0]?.value;
  const page = pages.find((entry) => entry.value === active);

  // A title TMDB knows shows its artwork at once. An anime that has to be found there first shows its own meanwhile.
  if (status === "loading" && (typeof show.tmdbId === "number" || !chips.length)) {
    return (
      <Pulse className="gap-2">
        <View className="mb-1 flex-row gap-1.5">
          {[92, 104, 88].map((width) => <View key={width} className="my-1 h-9 rounded-full bg-bg-surface" style={{ width }} />)}
        </View>
        <View className="rounded-[13px] bg-bg-surface" style={{ aspectRatio: desktop ? 32 / 9 : 16 / 9 }} />
        <View className="flex-row gap-2">
          {Array.from({ length: desktop ? 4 : 2 }, (_, at) => (
            <View key={at} className="flex-1 rounded-[13px] bg-bg-surface" style={{ aspectRatio: 2 / 3 }} />
          ))}
        </View>
      </Pulse>
    );
  }

  return (
    <View style={{ gap: 8 }}>
      {status === "error" ? <MediaTrouble text="Some artwork couldn't load." onRetry={retry} /> : null}
      {chips.length > 1 ? (
        <ChipRow label="Kinds of media" at={active}>
          {chips.map((chip) => (
            <MediaChip
              key={chip.value}
              label={chip.label}
              count={chip.count}
              selected={chip.value === active}
              onPress={() => setChosen(chip.value)}
            />
          ))}
        </ChipRow>
      ) : null}
      {page ? <ArtGrid key={page.value} rows={page.rows} limit={page.limit} desktop={desktop} onOpen={onOpenArt} /> : null}
      {active === "stills" && gallery.stills ? (
        <StillsPanel
          source={gallery.stills}
          progress={progress}
          prepareSeason={prepareSeason}
          includeUnwatched={includeUnwatched}
          onIncludeUnwatched={setIncludeUnwatched}
          desktop={desktop}
          onOpen={onOpenArt}
        />
      ) : null}
      {active === "videos" ? <VideoGrid videos={gallery.videos} desktop={desktop} onOpen={onOpenVideo} /> : null}
      {!chips.length && status === "ready" ? (
        <Text className="py-6 text-center text-[13px] text-text-secondary">No artwork for this title yet.</Text>
      ) : null}
    </View>
  );
}
