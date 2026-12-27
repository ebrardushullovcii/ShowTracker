import { Pressable, View, Text, Image, Platform } from "react-native";
import { WatchCheck } from "@/components/WatchCheck";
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
  watchCount?: number;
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
  watchCount,
}: EpisodeCardProps) {
  const canToggle = availability.isReleased || !!availability.canMarkEarly || watched;

  const title = name || `Episode ${episodeNumber}`;
  const count = watchCount && watchCount > 1 ? ` · ${watchCount}×` : "";
  const status = watched ? "Watched" + count : availability.isReleased ? "Unwatched" : "Upcoming";
  const thumbUrl = toEpisodeThumbUrl(stillUrl);

  return (
    <Pressable
      onPress={onToggle}
      disabled={isUpdating || !canToggle}
      accessibilityRole="button"
      accessibilityLabel={`Season ${seasonNumber}, episode ${episodeNumber}. ${title}. ${status}. ${availability.dateLabel}`}
      accessibilityState={{ busy: isUpdating, disabled: isUpdating || !canToggle }}
      accessibilityHint={watched ? "Show rewatch and unwatch options" :
        availability.canMarkEarly ? "Confirm watching before airtime" : canToggle ? "Mark watched" : undefined}
      className="bg-bg-surface pl-4 py-3.5 active:bg-bg-elevated"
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
        <View className="flex-1 gap-0.5">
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
        <View className="w-[56px] items-center justify-center">
          <WatchCheck checked={watched} upcoming={!availability.isReleased} loading={isUpdating} size={24} />
        </View>
      </View>
      {overview ? (
        <Text className="mt-2.5 pr-4 text-[15px] leading-[22px] text-text-secondary">{overview}</Text>
      ) : null}
    </Pressable>
  );
}
