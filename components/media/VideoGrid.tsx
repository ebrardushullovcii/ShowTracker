import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { FoldedRows, GRID_GAP, useGridWidth } from "@/components/media/ArtGrid";
import { MediaImage, useImageRetry } from "@/components/media/MediaImage";
import type { GalleryVideo } from "@/lib/media/types";

function VideoCard({ video, width, onOpen }: { video: GalleryVideo; width: number; onOpen: (video: GalleryVideo) => void }) {
  const { attempt, failed, fail, retry } = useImageRetry();
  const thumb = `https://img.youtube.com/vi/${video.key}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Play ${video.name}, ${video.type}`}
      onPress={() => onOpen(video)}
      className="active:opacity-85"
      style={{ width }}
    >
      <View
        className="items-center justify-center overflow-hidden rounded-[13px] border border-white/[0.07] bg-bg-surface"
        style={{ height: (width * 9) / 16, borderCurve: "continuous" }}
      >
        {failed ? null : (
          <MediaImage
            key={attempt}
            urls={[`${thumb}/hq720.jpg`, `${thumb}/hqdefault.jpg`]}
            onFail={fail}
            resizeMode="cover"
            style={StyleSheet.absoluteFill}
          />
        )}
        <LinearGradient colors={["#00000033", "#00000014", "#00000073"]} style={StyleSheet.absoluteFill} />
        <View className="h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/60">
          <Ionicons name="play" size={19} color="#fafafa" style={{ marginLeft: 2 }} />
        </View>
        {failed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Try loading the picture of ${video.name} again`}
            onPress={retry}
            className="absolute bottom-0 right-0 h-11 w-11 items-center justify-center active:opacity-70"
          >
            <Ionicons name="refresh" size={18} color="#a1a1aa" />
          </Pressable>
        ) : null}
        <View className="absolute left-2 top-2 rounded-[7px] border border-white/[0.14] bg-black/70 px-2 py-[3px]">
          <Text maxFontSizeMultiplier={1.4} className="text-[11px] font-title text-zinc-50">{video.type}</Text>
        </View>
      </View>
      <Text numberOfLines={2} className="mb-2 mt-2 text-[14px] font-label leading-[19px] text-text-primary">{video.name}</Text>
    </Pressable>
  );
}

export function VideoGrid({ videos, desktop, onOpen }: { videos: GalleryVideo[]; desktop: boolean; onOpen: (video: GalleryVideo) => void }) {
  const { width, onLayout } = useGridWidth();
  const columns = desktop ? 2 : 1;
  const cell = (width - GRID_GAP * (columns - 1)) / columns;
  const rows: GalleryVideo[][] = [];
  for (let at = 0; at < videos.length; at += columns) rows.push(videos.slice(at, at + columns));
  return (
    <View onLayout={onLayout}>
      <FoldedRows rows={rows} limit={3} count={videos.length}>
        {(row) => (
          <View key={row[0].key} className="flex-row" style={{ gap: GRID_GAP }}>
            {row.map((video) => <VideoCard key={video.key} video={video} width={cell} onOpen={onOpen} />)}
          </View>
        )}
      </FoldedRows>
    </View>
  );
}
