import { Pressable, View, Text, Image, Platform } from "react-native";
import { WatchCheck } from "@/components/WatchCheck";
import type { EpisodeRewatchState } from "@/lib/tracking/home-rewatch";
import { toEpisodeThumbUrl } from "./episode-thumb";

interface EpisodeAvailability {
  isReleased: boolean;
  canMarkEarly?: boolean;
  dateLabel: string;
  stateLabel: string;
  stateClassName: string;
}

export interface EpisodeCardProps {
  episodeNumber: number;
  seasonNumber: number;
  name?: string;
  overview?: string;
  stillUrl?: string;
  runtime?: number;
  watched: boolean;
  isUpdating: boolean;
  availability: EpisodeAvailability;
  onToggle: () => void;
  onOpenDetails: () => void;
  watchCount?: number;
  /** Where it stands in the rewatch on Home, if it is part of one. */
  rewatch?: EpisodeRewatchState;
}

export function EpisodeCard({
  episodeNumber,
  seasonNumber,
  name,
  overview,
  stillUrl,
  runtime,
  watched,
  isUpdating,
  availability,
  onToggle,
  onOpenDetails,
  watchCount,
  rewatch,
}: EpisodeCardProps) {
  const canToggle = availability.isReleased || !!availability.canMarkEarly || watched;

  const title = name || `Episode ${episodeNumber}`;
  const count = watchCount && watchCount > 1 ? ` · ${watchCount}×` : "";
  const status = rewatch === "pending" ? "To rewatch" + count : rewatch ? "Rewatched" + count : watched ? "Watched" + count : availability.isReleased ? "Unwatched" : "Upcoming";
  const thumbUrl = toEpisodeThumbUrl(stillUrl);

  const position = `Season ${seasonNumber}, episode ${episodeNumber}`;

  return (
    <View className="flex-row items-stretch bg-bg-surface">
      <Pressable
        onPress={onOpenDetails}
        accessibilityRole="button"
        accessibilityLabel={`${position}. ${title}. ${status}. ${availability.dateLabel}`}
        accessibilityHint="Opens episode details"
        className="min-w-0 flex-1 py-3.5 pl-4 pr-3 active:bg-bg-elevated"
      >
        <View className="flex-row items-center gap-3">
          {thumbUrl ? (
            <Image
              source={{ uri: thumbUrl }}
              className="h-[54px] w-[82px] rounded-[10px] bg-bg-elevated"
              resizeMode="cover"
              {...(Platform.OS === "web" ? { loading: "lazy", decoding: "async" } : {})}
            />
          ) : null}
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-[13px] font-semibold text-text-secondary">
              E{episodeNumber}
              {runtime ? ` · ${runtime} min` : ""}
              {watched ? count : ""}
            </Text>
            <Text className="text-[15px] font-title leading-5 text-text-primary">{title}</Text>
            <Text className={availability.isReleased || watched ? "text-[13px] text-text-muted" : "text-[13px] text-warning"}>
              {availability.dateLabel}
            </Text>
          </View>
        </View>
        {overview ? (
          <Text className="mt-2.5 text-[15px] leading-[22px] text-text-secondary">{overview}</Text>
        ) : null}
      </Pressable>
      <View className="h-8 w-px self-center rounded-full bg-white/[0.13]" />
      <Pressable
        onPress={onToggle}
        disabled={isUpdating || !canToggle}
        accessibilityRole="button"
        accessibilityLabel={`${status}. ${position}`}
        accessibilityState={{ busy: isUpdating, disabled: isUpdating || !canToggle }}
        accessibilityHint={rewatch === "pending" ? "Mark rewatched" : rewatch ? "Show undo and watch options" : watched ? "Show rewatch and unwatch options" :
          availability.canMarkEarly ? "Confirm watching before airtime" : canToggle ? "Mark watched" : undefined}
        className="w-[66px] items-center justify-center active:bg-bg-elevated"
      >
        <WatchCheck checked={watched && rewatch !== "pending"} rewatch={!!rewatch} upcoming={!availability.isReleased} loading={isUpdating} size={24} />
      </Pressable>
    </View>
  );
}
