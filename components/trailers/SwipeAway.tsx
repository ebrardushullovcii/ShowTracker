import { createContext, useContext, useMemo, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector, type PanGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { SHEET_CORNER_RADIUS } from "@/components/sheetLayout";
import { EDGE_WIDTH, SWIPE_STARTS, leaveDuration, swipesAway, type SwipeDirection } from "@/lib/trailers/swipe-away";

const SETTLE_SPRING = { damping: 30, stiffness: 320, overshootClamping: true };
/** How dark the page underneath is when a swipe begins to uncover it. */
const SCRIM = 0.6;
const ROUNDED_AFTER = 24;

const SwipeBackContext = createContext<PanGesture | null>(null);

/** The swipe in from the left edge, for a control that lies across that edge and has to let it go first. */
export function useSwipeBack() {
  return useContext(SwipeBackContext);
}

/**
 * The trailer page, which a finger can pull off the screen on iOS. Mount it
 * anew for every opening: it starts in place and never comes back once it left.
 */
export function SwipeAway({
  enabled,
  sideways,
  width,
  height,
  closesItself,
  allowDown = true,
  onLeave,
  onGone,
  onEscape,
  children,
}: {
  enabled: boolean;
  /** On a phone held sideways only the swipe down closes, and black stays behind it until the phone's screen is upright. */
  sideways: boolean;
  width: number;
  height: number;
  /** `onLeave` finishes the closing too, so `onGone` is not called. */
  closesItself: boolean;
  /** Off where a swipe down already means something else, like the page before. */
  allowDown?: boolean;
  onLeave: () => void;
  onGone: () => void;
  onEscape: () => void;
  children: ReactNode;
}) {
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const leaving = useSharedValue(false);
  const solid = useSharedValue(false);

  const gestures = useMemo(() => {
    if (Platform.OS !== "ios") return null;
    const follow = (pan: PanGesture, direction: SwipeDirection, travel: SharedValue<number>, extent: number) => {
      // Marked as worklets by hand: that only happens by itself on a chain that begins with `Gesture`.
      return pan
        .onStart(() => {
          "worklet";
          if (!leaving.value) solid.value = sideways;
        })
        .onUpdate((event) => {
          "worklet";
          if (leaving.value) return;
          travel.value = Math.max(0, direction === "down" ? event.translationY : event.translationX);
        })
        .onEnd((event, success) => {
          "worklet";
          const velocity = direction === "down" ? event.velocityY : event.velocityX;
          if (!success || leaving.value || !swipesAway(direction, travel.value, velocity, width)) return;
          leaving.value = true;
          // Before the animation: with Reduce Motion that is over at once, and the closing has to have begun.
          runOnJS(onLeave)();
          travel.value = withTiming(
            extent,
            { duration: leaveDuration(extent - travel.value, velocity), easing: Easing.out(Easing.quad) },
            () => {
              if (!closesItself) runOnJS(onGone)();
            },
          );
        })
        // Also when the system takes the touch away midway.
        .onFinalize(() => {
          "worklet";
          if (!leaving.value && travel.value > 0) travel.value = withSpring(0, SETTLE_SPRING);
        });
    };
    const back = follow(
      Gesture.Pan()
        .enabled(enabled && !sideways)
        .hitSlop({ left: 0, width: EDGE_WIDTH })
        .activeOffsetX(SWIPE_STARTS)
        .failOffsetX(-6)
        .failOffsetY([-16, 16]),
      "back",
      x,
      width,
    );
    const down = follow(
      Gesture.Pan().enabled(enabled && allowDown).activeOffsetY(SWIPE_STARTS).failOffsetX([-16, 16]),
      "down",
      y,
      // The longer side: the screen may turn upright while the page is on its way out.
      Math.max(width, height),
    );
    return { back, all: Gesture.Race(down, back) };
  }, [allowDown, closesItself, enabled, height, leaving, onGone, onLeave, sideways, solid, width, x, y]);

  const cardStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }],
    borderRadius: interpolate(Math.max(x.value, y.value), [0, ROUNDED_AFTER], [0, SHEET_CORNER_RADIUS], "clamp"),
  }));
  const scrimStyle = useAnimatedStyle(() => {
    const progress = Math.max(x.value / Math.max(1, width), y.value / Math.max(1, height));
    return { opacity: solid.value || progress <= 0 ? 1 : interpolate(progress, [0, 1], [SCRIM, 0], "clamp") };
  }, [height, width]);

  if (!gestures) return <View style={[styles.fill, styles.black]}>{children}</View>;

  return (
    <GestureDetector gesture={gestures.all}>
      <View collapsable={false} style={styles.fill}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.black, scrimStyle]} />
        <Animated.View onAccessibilityEscape={onEscape} style={[styles.fill, styles.black, styles.card, cardStyle]}>
          <SwipeBackContext.Provider value={gestures.back}>{children}</SwipeBackContext.Provider>
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  black: { backgroundColor: "#000" },
  card: { overflow: "hidden", borderCurve: "continuous" },
});
