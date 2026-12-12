import {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

// Keep the hit area still. Only the artwork inside it moves, and navigation
// never waits for the release animation.
export function usePressMotion(depth = 0.965) {
  const reduce = useReducedMotion();
  const scale = useSharedValue(1);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return {
    style,
    handlers: {
      onPressIn() {
        if (!reduce) scale.value = withTiming(depth, { duration: 75 });
      },
      onPressOut() {
        if (!reduce) scale.value = withSpring(1, { mass: 0.55, stiffness: 345, damping: 17 });
      },
    },
  };
}
