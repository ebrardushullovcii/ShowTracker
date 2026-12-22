import { Ionicons } from "@expo/vector-icons";
import { useEffect, useRef } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { usePressMotion } from "@/hooks/use-press-motion";
import type { TrackedTitleState } from "@/lib/trailers/candidates";

const TRACKED_LABEL: Record<TrackedTitleState, string> = {
  watchlist: "Saved",
  watching: "Watching",
  watched: "Watched",
  dropped: "Dropped",
};
const ON = "#ef4444";
const OFF = "#ffffff";

/** An icon that fills and kicks when it turns on. That is the whole confirmation. */
export function PopIcon({ icon, on, size }: { icon: keyof typeof Ionicons.glyphMap; on: boolean; size: number }) {
  const reduce = useReducedMotion();
  const pop = useSharedValue(1);
  const before = useRef(on);
  useEffect(() => {
    if (on && !before.current && !reduce) {
      pop.value = withSequence(withTiming(1.35, { duration: 110 }), withSpring(1, { stiffness: 320, damping: 11, mass: 0.6 }));
    }
    before.current = on;
  }, [on, pop, reduce]);
  const popStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));
  return (
    <Animated.View style={popStyle}>
      <Ionicons name={icon} size={size} color={on ? ON : OFF} style={shadow} />
    </Animated.View>
  );
}

function RailButton({
  icon,
  label,
  on = false,
  busy = false,
  role = "button",
  accessibilityLabel,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  on?: boolean;
  busy?: boolean;
  role?: "button" | "link";
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const press = usePressMotion(0.86);

  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: on, busy }}
      disabled={busy}
      hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
      onPress={onPress}
      {...press.handlers}
      style={{ width: 60, alignItems: "center" }}
    >
      <Animated.View style={press.style}>
        <View style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}>
          {busy ? <ActivityIndicator color="#fafafa" /> : <PopIcon icon={icon} on={on} size={33} />}
        </View>
      </Animated.View>
      <Text className="mt-0.5 text-[12px] font-label text-white" style={shadow} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** What to do with a trailer: keep it, plan the title, or take the video to YouTube. */
export function TrailerRail({
  title,
  row,
  liked,
  tracked,
  saving,
  onLike,
  onSave,
  onYoutube,
}: {
  title: string;
  /** Side by side instead of stacked. */
  row: boolean;
  liked: boolean;
  tracked?: TrackedTitleState;
  saving: boolean;
  onLike?: () => void;
  onSave: () => void;
  onYoutube?: () => void;
}) {
  return (
    <View style={{ flexDirection: row ? "row" : "column", gap: row ? 12 : 18 }}>
      {onLike ? (
        <RailButton
          icon="heart"
          label={liked ? "Liked" : "Like"}
          on={liked}
          accessibilityLabel={liked ? `Remove like from ${title}` : `Like the ${title} trailer`}
          onPress={onLike}
        />
      ) : null}
      <RailButton
        icon={tracked === "watched" ? "checkmark-circle" : "bookmark"}
        label={tracked ? TRACKED_LABEL[tracked] : "Watchlist"}
        on={!!tracked}
        busy={saving}
        accessibilityLabel={tracked ? `${title} is in your library. Edit tracking` : `Add ${title} to your watchlist`}
        onPress={onSave}
      />
      {onYoutube ? (
        <RailButton
          icon="logo-youtube"
          label="YouTube"
          role="link"
          accessibilityLabel={`Open the ${title} trailer on YouTube`}
          onPress={onYoutube}
        />
      ) : null}
    </View>
  );
}

const shadow = { textShadowColor: "rgba(0,0,0,0.55)", textShadowRadius: 8, textShadowOffset: { width: 0, height: 1 } };
