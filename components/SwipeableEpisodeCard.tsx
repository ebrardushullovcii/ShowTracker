import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { EpisodeCard, type EpisodeCardProps } from "@/components/EpisodeCard";

type PointerPositionEvent = { nativeEvent: { clientX: number; clientY: number; buttons: number } };
export type EpisodeSwipeAction = "watch" | "unwatch" | "rewatch" | "undoRewatch" | "options";
export type SwipeWatchSnapshot = {
  watchCount?: number;
  watchedAt?: number;
  rewatch?: EpisodeCardProps["rewatch"];
  rewatchStartedAt?: number | null;
};
type Action = EpisodeSwipeAction;
type SwipeableEpisodeCardProps = EpisodeCardProps & {
  watchedAt?: number;
  rewatchStartedAt?: number | null;
  onSwipeAction?: (action: Action, snapshot?: SwipeWatchSnapshot) => void;
  openRow: RefObject<(() => void) | null>;
  /** Draws a line above it, from where the title starts. */
  separated: boolean;
};

const actions = {
  watch: { icon: "checkmark", label: "Watch" },
  rewatch: { icon: "refresh", label: "Rewatch" },
  unwatch: { icon: "remove-circle-outline", label: "Unwatch" },
  undoRewatch: { icon: "arrow-undo", label: "Undo" },
  options: { icon: "ellipsis-horizontal", label: "Options" },
} as const;

export function SwipeableEpisodeCard({ watchedAt, rewatchStartedAt, onSwipeAction, openRow, separated, ...episode }: SwipeableEpisodeCardProps) {
  const ref = useRef<SwipeableMethods>(null);
  const close = useCallback(() => ref.current?.close(), []);
  // Snapshot the watch and rewatch run identity when a swipe opens so any remote
  // change closes the stale row and never acts on a newer watch or replacement run.
  const capturedWatchRef = useRef<SwipeWatchSnapshot | null>(null);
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
  // An episode done in the rewatch gives back that one watch, never everything before it.
  // Another swipe the other way must not count it a third time either.
  const done = episode.rewatch === "done";
  const right = done ? "options" : episode.watched ? "rewatch" : "watch";
  const left = done ? "undoRewatch" : "unwatch";
  const canSwipe = !episode.isUpdating && (episode.availability.isReleased || episode.watched);

  useEffect(
    () => () => {
      if (openRow.current === close) openRow.current = null;
    },
    [openRow, close]
  );

  useEffect(() => {
    const captured = capturedWatchRef.current;
    if (!captured || revealed === null) return;
    if (
      captured.watchCount !== episode.watchCount ||
      captured.watchedAt !== watchedAt ||
      captured.rewatch !== episode.rewatch ||
      captured.rewatchStartedAt !== rewatchStartedAt
    ) {
      capturedWatchRef.current = null;
      setRevealed(null);
      close();
    }
  }, [close, episode.rewatch, episode.watchCount, revealed, rewatchStartedAt, watchedAt]);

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
    const again = !!episode.rewatch && !destructive;
    const color = destructive ? "#fecaca" : again ? "#c7d2fe" : "#a7f3d0";
    return (
      <Pressable
        disabled={revealed !== action}
        aria-hidden={revealed !== action}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => {
          const snapshot = capturedWatchRef.current;
          capturedWatchRef.current = null;
          setRevealed(null);
          close();
          if (!snapshot) return;
          if (onSwipeAction) onSwipeAction(action, snapshot);
          else episode.onToggle();
        }}
        className="w-[88px] items-center justify-center gap-1 active:opacity-80"
        style={{ backgroundColor: destructive ? "#562029" : again ? "#262a50" : "#104438" }}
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
          capturedWatchRef.current = {
            watchCount: episode.watchCount,
            watchedAt,
            rewatch: episode.rewatch,
            rewatchStartedAt,
          };
          setRevealed(direction === "right" ? left : right);
        }}
        onSwipeableWillClose={() => {
          if (openRow.current === close) openRow.current = null;
          capturedWatchRef.current = null;
          setRevealed(null);
        }}
        renderLeftActions={episode.watched ? () => renderAction(left) : undefined}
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
