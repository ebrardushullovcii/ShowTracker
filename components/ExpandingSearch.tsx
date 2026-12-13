import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, type ReactNode } from "react";
import { BackHandler, Keyboard, Platform, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { Easing, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type Props = { fromY: number; field: ReactNode; children: ReactNode; onExpanded: () => void };

function leaveSearch() {
  if (router.canGoBack()) router.back();
  else router.replace("/discover");
}

// The route is transparent, so Discover stays exactly where it was. Only
// the background grows. The input stays mounted when returning from a result.
export function ExpandingSearch({ fromY, field, children, onExpanded }: Props) {
  const { top, bottom } = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reduce = useReducedMotion();
  const targetY = top + 16;
  const origin = Number.isFinite(fromY) && fromY >= 0 && fromY < height - 50 ? fromY : targetY;
  const progress = useSharedValue(reduce ? 1 : 0);
  const started = useRef(false);
  const closing = useRef(false);

  // Starting the keyboard while UIKit mounts the route can use up nearly
  // the entire first animation. Wait for layout, then focus on completion.
  const finishOpening = useCallback(() => {
    if (!closing.current) onExpanded();
  }, [onExpanded]);
  const open = () => {
    if (started.current || closing.current) return;
    started.current = true;
    if (reduce) return finishOpening();
    progress.value = withTiming(1, { duration: 280, easing: Easing.bezier(0.22, 0.1, 0.2, 1) }, (done) => {
      if (done) runOnJS(finishOpening)();
    });
  };

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    Keyboard.dismiss();
    if (reduce) return leaveSearch();
    progress.value = withTiming(0, { duration: 190, easing: Easing.inOut(Easing.quad) }, (done) => {
      if (done) runOnJS(leaveSearch)();
    });
  }, [progress, reduce]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== "android") return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => handler.remove();
  }, [close]));

  // Only dragging the top row dismisses search. Lists can still scroll and
  // the keyboard can be dismissed independently with a drag over results.
  const drag = useMemo(() => Gesture.Pan()
    .activeOffsetY(12)
    .failOffsetX([-14, 14])
    .onUpdate((e) => {
      if (!reduce) progress.value = 1 - Math.max(0, Math.min(0.6, e.translationY / 260));
    })
    .onEnd((e, success) => {
      if (success && (e.translationY > 72 || e.velocityY > 750)) runOnJS(close)();
      else progress.value = withTiming(1, { duration: 160 });
    }), [close, progress, reduce]);

  const backdrop = useAnimatedStyle(() => {
    const remaining = 1 - progress.value;
    return {
      top: remaining * origin,
      bottom: remaining * (height - origin - 50),
      left: remaining * 16,
      right: remaining * 16,
      borderRadius: remaining * 16,
    };
  });
  const dim = useAnimatedStyle(() => ({ opacity: Math.min(0.72, progress.value * 2) }));
  const movement = useAnimatedStyle(() => ({
    transform: [{ translateY: (origin - targetY) * (1 - progress.value) }],
  }));
  const row = useAnimatedStyle(() => ({ paddingRight: progress.value * 52 }));
  const closePosition = useAnimatedStyle(() => ({
    transform: [{ translateX: (1 - progress.value) * 52 }],
  }));
  const fade = useAnimatedStyle(() => ({ opacity: Math.max(0, (progress.value - 0.35) / 0.65) }));

  return (
    <View style={styles.fill} onLayout={open} accessibilityViewIsModal onAccessibilityEscape={close}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dark, dim]} />
      <Animated.View pointerEvents="none" style={[styles.surface, backdrop]} />
      <Animated.View style={[styles.fill, { paddingTop: top, paddingBottom: bottom }, movement]}>
        <GestureDetector gesture={drag}>
          <Animated.View style={[styles.toolbar, row]}>
            <Animated.View style={[styles.handle, fade]} />
            {field}
            <Animated.View style={[styles.close, fade, closePosition]}>
              <Pressable accessibilityRole="button" accessibilityLabel="Close search" onPress={close}
                className="h-11 w-11 items-center justify-center rounded-full bg-bg-surface active:opacity-60">
                <Ionicons name="close" size={23} color="#fafafa" />
              </Pressable>
            </Animated.View>
          </Animated.View>
        </GestureDetector>
        <Animated.View style={[styles.results, fade]}>{children}</Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  results: { flex: 1, paddingHorizontal: 16 },
  dark: { backgroundColor: "#09090b" },
  surface: { position: "absolute", backgroundColor: "#09090b" },
  toolbar: { marginHorizontal: 16, paddingTop: 16 },
  handle: { position: "absolute", top: 2, left: "50%", marginLeft: -17, height: 4, width: 34, borderRadius: 2, backgroundColor: "#48484d" },
  close: { position: "absolute", right: 0, top: 19 },
});
