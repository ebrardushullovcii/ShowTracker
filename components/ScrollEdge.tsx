import { LinearGradient } from "expo-linear-gradient";
import { Platform, StyleSheet } from "react-native";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";

export const TITLE_BAR_HEIGHT = 56;

// Feather the blur itself as well as the tint. A rectangular blur would still
// leave a sharp seam where artwork comes out from under the title.
const mask = "linear-gradient(black 36%, rgba(0,0,0,.80) 55%, transparent 100%)";

export function ScrollEdge({ opacity, belowBar }: { opacity: SharedValue<number>; belowBar?: boolean }) {
  // Opacity on a parent would isolate the web blur from the scrolling content.
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View pointerEvents="none" aria-hidden style={[styles.edge, belowBar && styles.belowBar, fade]}>
      <LinearGradient
        style={StyleSheet.absoluteFill}
        colors={[
          belowBar ? "#09090b" : Platform.OS === "web" ? "rgba(9,9,11,0.44)" : "rgba(9,9,11,0.57)",
          Platform.OS === "web" ? "rgba(9,9,11,0.30)" : "rgba(9,9,11,0.48)",
          "rgba(9,9,11,0.10)",
          "rgba(9,9,11,0)",
        ]}
        locations={belowBar ? [0, 0.2, 0.55, 1] : [0, 0.44, 0.73, 1]}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Sheet content starts below the grabber, so soften the first visible rows.
  belowBar: { top: TITLE_BAR_HEIGHT - 1, height: 24 },
  edge: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: TITLE_BAR_HEIGHT + 16,
    ...Platform.select({
      web: {
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        maskImage: mask,
        WebkitMaskImage: mask,
      },
    }),
  },
});
