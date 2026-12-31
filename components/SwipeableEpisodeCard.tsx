import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { EpisodeCard, type EpisodeCardProps } from "@/components/EpisodeCard";

type PointerPositionEvent = { nativeEvent: { clientX: number; clientY: number; buttons: number } };
type Action = "watch" | "unwatch" | "rewatch";
type SwipeableEpisodeCardProps = EpisodeCardProps & {
  onSwipeAction?: (action: Action) => void;
  openRow: RefObject<(() => void) | null>;
  /** Draws a line above it, from where the title starts. */
  separated: boolean;
};

const actions = {
  watch: { icon: "checkmark", label: "Watch" },
  rewatch: { icon: "refresh", label: "Rewatch" },
  unwatch: { icon: "remove-circle-outline", label: "Unwatch" },
} as const;

export function SwipeableEpisodeCard({ onSwipeAction, openRow, separated, ...episode }: SwipeableEpisodeCardProps) {
  const ref = useRef<SwipeableMethods>(null);
  const close = useCallback(() => ref.current?.close(), []);
  // A browser can dispatch click after a pointer drag, even when the pan wins.
  const pointer = useRef({ x: 0, y: 0, dragged: false, startedOpen: false });
  const webGuard =
    Platform.OS === "web"
      ? {
          onPointerDown: ({ nativeEvent: { clientX, clientY } }: PointerPositionEvent) => {
            pointer.current = {
              x: clientX,
              y: clientY,
              dragged: false,
              startedOpen: openRow.current === close,
            };
          },
          onPointerMove: ({ nativeEvent: { clientX, clientY, buttons } }: PointerPositionEvent) => {
            const origin = pointer.current;
            if (buttons && Math.hypot(clientX - origin.x, clientY - origin.y) > 10) origin.dragged = true;
          },
        }
      : undefined;
  const [revealed, setRevealed] = useState<Action | null>(null);
  const right = episode.watched ? "rewatch" : "watch";
  const canSwipe = !episode.isUpdating && (episode.availability.isReleased || episode.watched);

  useEffect(
    () => () => {
      if (openRow.current === close) openRow.current = null;
    },
    [openRow, close]
  );

  // While a row is swiped open, a tap on either side of any row only closes it.
  function tap(act: () => void) {
    if (pointer.current.dragged || pointer.current.startedOpen) {
      pointer.current.startedOpen = false;
      pointer.current.dragged = false;
      return;
    }
    if (openRow.current) openRow.current();
    else act();
  }

  function renderAction(action: Action) {
    const { icon, label } = actions[action];
    const destructive = action === "unwatch";
    const color = destructive ? "#fecaca" : "#a7f3d0";
    return (
      <Pressable
        disabled={revealed !== action}
        aria-hidden={revealed !== action}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => {
          close();
          if (onSwipeAction) onSwipeAction(action);
          else episode.onToggle();
        }}
        className="w-[88px] items-center justify-center gap-1 active:opacity-80"
        style={{ backgroundColor: destructive ? "#562029" : "#104438" }}
      >
        <Ionicons name={icon} size={23} color={color} />
        <Text className="text-[13px] font-semibold" style={{ color }}>
          {label}
        </Text>
      </Pressable>
    );
  }

  return (
    <View className="bg-bg-surface" {...webGuard}>
      {separated ? <View className={`mr-4 h-px bg-white/[0.06] ${episode.stillUrl ? "ml-[110px]" : "ml-4"}`} /> : null}
      <ReanimatedSwipeable
        ref={ref}
        enabled={canSwipe}
        friction={1.25}
        leftThreshold={40}
        rightThreshold={40}
        dragOffsetFromLeftEdge={18}
        dragOffsetFromRightEdge={18}
        overshootLeft={false}
        overshootRight={false}
        onSwipeableOpenStartDrag={() => {
          if (openRow.current !== close) openRow.current?.();
        }}
        onSwipeableWillOpen={(direction) => {
          openRow.current = close;
          setRevealed(direction === "right" ? "unwatch" : right);
        }}
        onSwipeableWillClose={() => {
          if (openRow.current === close) openRow.current = null;
          setRevealed(null);
        }}
        renderLeftActions={episode.watched ? () => renderAction("unwatch") : undefined}
        renderRightActions={() => renderAction(right)}
      >
        <EpisodeCard
          {...episode}
          onToggle={() => tap(episode.onToggle)}
          onOpenDetails={() => tap(episode.onOpenDetails)}
        />
      </ReanimatedSwipeable>
    </View>
  );
}
