import { memo } from "react";
import Animated from "react-native-reanimated";
import { usePressMotion } from "@/hooks/use-press-motion";
import { Image, Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import type { NormalizedShow } from "@/lib/api/types";
import { PosterCardTitle } from "@/components/PosterCardTitle";
import { PosterQuickActions } from "@/components/PosterQuickActions";
import { PROGRESS_TONE_COLORS } from "@/lib/progress-tone";
import { toHttpsImageUrl } from "@/lib/image-url";

interface MediaPosterCardProps {
  show: NormalizedShow;
  routeId: string;
  push?: boolean;
  onOpen?: () => void;
  rank?: number;
  className?: string;
  posterClassName?: string;
  containerStyle?: StyleProp<ViewStyle>;
  showOverview?: boolean;
  progress?: number;
  unwatchedCount?: number;
  stateLabel?: string | null;
  // One short line under the title, such as why this title is suggested.
  caption?: string | null;
  captionAccessibilityLabel?: string | null;
}

const mediaTypeLabel: Record<NormalizedShow["mediaType"], string> = {
  tv: "TV",
  anime: "Anime",
  movie: "Movie",
};

export const MediaPosterCard = memo(function MediaPosterCard({
  show,
  routeId,
  push,
  onOpen,
  rank,
  className,
  posterClassName,
  containerStyle,
  showOverview,
  progress,
  unwatchedCount,
  stateLabel,
  caption,
  captionAccessibilityLabel,
}: MediaPosterCardProps) {
  const year = show.firstAired?.slice(0, 4) || "TBA";

  const motion = usePressMotion();
  return (
    <PosterQuickActions
      routeId={routeId}
      title={show.title}
      tracked={stateLabel === undefined ? undefined : Boolean(stateLabel)}
      push={push}
      onOpen={onOpen}
    >
      <Pressable
        {...motion.handlers}
        accessibilityRole="link"
        accessibilityLabel={[
          show.title,
          mediaTypeLabel[show.mediaType],
          year,
          typeof rank === "number" ? `Rank ${rank}` : null,
          stateLabel,
          unwatchedCount ? `${unwatchedCount} unwatched` : null,
          captionAccessibilityLabel ?? caption,
        ]
          .filter(Boolean)
          .join(", ")}
        className={`w-36 ${className ?? ""}`.trim()}
        style={({ pressed }) => [containerStyle, pressed && { opacity: 0.88 }]}
      >
        <Animated.View style={motion.style}>
          <View
            className={`relative overflow-hidden rounded-2xl bg-bg-elevated ${
              posterClassName ?? "h-56"
            }`.trim()}
          >
            {show.posterUrl ? (
              <Image
                source={{ uri: toHttpsImageUrl(show.posterUrl) }}
                className="h-full w-full"
                resizeMode="cover"
              />
            ) : (
              <View className="h-full w-full items-center justify-center bg-bg-surface px-3">
                <PosterCardTitle title={show.title} className="text-center text-text-primary" />
              </View>
            )}

            {unwatchedCount ? (
              <View className="absolute right-2 top-2 rounded-lg bg-black/80 px-2 py-1">
                <Text className="text-xs font-bold text-white">{unwatchedCount} left</Text>
              </View>
            ) : null}

            {/* Progress bar */}
            {typeof progress === "number" && progress > 0 && progress < 1 ? (
              <View className="absolute bottom-0 left-0 right-0 h-1 bg-black/50">
                <View
                  className="h-full"
                  style={{
                    backgroundColor: PROGRESS_TONE_COLORS.active,
                    width: `${progress * 100}%`,
                  }}
                />
              </View>
            ) : null}

            {typeof rank === "number" ? (
              <View className="absolute left-2 top-2 rounded-lg bg-bg-base/95 px-2 py-1">
                <Text className="text-xs font-bold text-red-400">#{rank}</Text>
              </View>
            ) : null}
          </View>
        </Animated.View>

        <View className="mt-2 gap-0.5 px-0.5">
          <PosterCardTitle title={show.title} className="text-text-primary" />
          <Text className="text-[13px] leading-[18px] text-text-secondary">
            {mediaTypeLabel[show.mediaType]} · {year}
          </Text>
          {stateLabel ? <Text className="text-[13px] font-medium text-zinc-300">{stateLabel}</Text> : null}
          {caption ? (
            <Text className="text-[12px] leading-[17px] text-text-secondary" numberOfLines={1} ellipsizeMode="tail">
              {caption}
            </Text>
          ) : null}
          {showOverview && show.overview ? (
            <Text className="text-xs leading-relaxed text-text-secondary" numberOfLines={2}>
              {show.overview}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </PosterQuickActions>
  );
});
