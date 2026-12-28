import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSwipeBack } from "@/components/trailers/SwipeAway";
import { clockLabel } from "@/lib/trailers/layout";
import type { TrailerClock } from "@/lib/trailers/clock";

const STEP_SECONDS = 10;
const TOUCH_HEIGHT = 24;
const THUMB = 11;

/**
 * How far the trailer is, just under the picture and never on it. Drag it
 * sideways or tap it to move; a swipe up or down still turns the page.
 */
export function TrailerTimeline({
  clock,
  width,
  onSeek,
  children,
}: {
  clock: TrailerClock;
  width: number;
  onSeek: (seconds: number) => void;
  /** Buttons at the end of the row. */
  children?: ReactNode;
}) {
  const { time, duration } = useSyncExternalStore(clock.subscribe, clock.get, clock.get);
  const [scrub, setScrub] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const share = scrub ?? (duration > 0 ? Math.min(1, time / duration) : 0);
  const shown = scrub === null ? time : scrub * duration;
  const active = scrub !== null || hovered;

  const swipeBack = useSwipeBack();
  const gesture = useMemo(() => {
    const at = (x: number) => Math.min(1, Math.max(0, x / Math.max(1, width)));
    const pan = Gesture.Pan()
      .runOnJS(true)
      .activeOffsetX([-5, 5])
      .failOffsetY([-12, 12])
      .onStart((event) => setScrub(at(event.x)))
      .onUpdate((event) => setScrub(at(event.x)))
      .onEnd((event, success) => {
        if (success) onSeek(at(event.x) * clock.get().duration);
      })
      .onFinalize(() => setScrub(null));
    const tap = Gesture.Tap()
      .runOnJS(true)
      .onEnd((event) => onSeek(at(event.x) * clock.get().duration));
    if (swipeBack) {
      // The line reaches the left edge and starts moving sooner than a swipe back
      // does. There it waits, so that closing the trailer never seeks on the way.
      pan.requireExternalGestureToFail(swipeBack);
      tap.requireExternalGestureToFail(swipeBack);
    }
    return Gesture.Race(pan, tap);
  }, [clock, onSeek, swipeBack, width]);

  return (
    <View pointerEvents="box-none" style={{ width }}>
      <GestureDetector gesture={gesture} touchAction="pan-y">
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Trailer position"
          accessibilityValue={{ text: `${clockLabel(shown)} of ${clockLabel(duration)}` }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) => {
            const step = nativeEvent.actionName === "increment" ? STEP_SECONDS : -STEP_SECONDS;
            const now = clock.get();
            onSeek(Math.min(now.duration, Math.max(0, now.time + step)));
          }}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          style={[
            { height: TOUCH_HEIGHT },
            Platform.OS === "web" ? ({ cursor: "pointer" } as object) : null,
          ]}
        >
          <View style={{ marginTop: active ? 3 : 4, height: active ? 5 : 3, backgroundColor: "rgba(255,255,255,0.24)" }}>
            <View style={{ width: `${share * 100}%`, height: "100%", backgroundColor: "#ef4444" }} />
          </View>
          {active ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                top: 0,
                left: Math.min(width - THUMB, Math.max(0, share * width - THUMB / 2)),
                width: THUMB,
                height: THUMB,
                borderRadius: THUMB / 2,
                backgroundColor: "#fafafa",
              }}
            />
          ) : null}
        </View>
      </GestureDetector>
      <View pointerEvents="box-none" className="flex-row items-center justify-between" style={{ marginTop: -14, paddingLeft: 16, paddingRight: 6 }}>
        {duration > 0 ? (
          <Animated.View entering={FadeIn.duration(200)}>
            <Text className="text-[12px] font-label text-white/80" style={{ fontVariant: ["tabular-nums"] }}>
              {`${clockLabel(shown)} / ${clockLabel(duration)}`}
            </Text>
          </Animated.View>
        ) : (
          <View />
        )}
        <View pointerEvents="box-none" className="flex-row items-center">{children}</View>
      </View>
    </View>
  );
}
