import { requireNativeView, requireOptionalNativeModule } from "expo";
import { LinearGradient } from "expo-linear-gradient";
import { Platform, StyleSheet, View, type ViewProps } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, type SharedValue } from "react-native-reanimated";

export const TITLE_BAR_HEIGHT = 56;
export const TitleMaterial = Platform.OS === "ios" && requireOptionalNativeModule("ShowTrackerTitleMaterial")
  ? requireNativeView<ViewProps>("ShowTrackerTitleMaterial")
  : null;

const pageMask = "linear-gradient(black 36%, rgba(0,0,0,.80) 55%, transparent 100%)";
const mask = "linear-gradient(to bottom, black 0%, black calc(100% - 28px), rgba(0,0,0,0.80) calc(100% - 18px), transparent 100%)";

// Chrome can composite a backdrop at full strength through a CSS mask. Step
// down the radius over just the narrow feather, so text still emerges gradually.
const feather = [
  { bottom: 0, blur: 0.8 },
  { bottom: 6, blur: 2 },
  { bottom: 12, blur: 4 },
];

function webBlur(blur: number, gradient: string) {
  return Platform.select({
    web: {
      backdropFilter: `blur(${blur}px)`,
      WebkitBackdropFilter: `blur(${blur}px)`,
      maskImage: gradient,
      WebkitMaskImage: gradient,
    },
  });
}

export function ScrollEdge({ opacity, headerHeight, radius = 0, surface = "#09090b" }: {
  opacity: SharedValue<number>;
  headerHeight?: number;
  radius?: number;
  surface?: string;
}) {
  const height = (headerHeight ?? TITLE_BAR_HEIGHT) + 28;
  const reduce = useReducedMotion();
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const slide = useAnimatedStyle(() => {
    const progress = reduce ? (opacity.value >= 0.5 ? 1 : 0) : opacity.value;
    return { transform: [{ translateY: (progress - 1) * height }] };
  });

  if (!headerHeight) {
    return (
      <Animated.View pointerEvents="none" aria-hidden style={[styles.page, fade]}>
        <LinearGradient
          style={StyleSheet.absoluteFill}
          colors={[
            Platform.OS === "web" ? "rgba(9,9,11,0.44)" : "rgba(9,9,11,0.57)",
            Platform.OS === "web" ? "rgba(9,9,11,0.30)" : "rgba(9,9,11,0.48)",
            "rgba(9,9,11,0.10)", "rgba(9,9,11,0)",
          ]}
          locations={[0, 0.44, 0.73, 1]}
        />
      </Animated.View>
    );
  }

  const rgb = surface === "#18181b" ? "24,24,27" : "9,9,11";
  const corners = { borderTopLeftRadius: radius, borderTopRightRadius: radius };
  return (
    <View pointerEvents="none" aria-hidden style={[styles.clip, Platform.OS !== "web" && corners, { height }]}>
      {Platform.OS === "web" ? (
        <>
          {feather.map(({ bottom, blur }) => (
            <Animated.View key={bottom} style={[styles.strip, { bottom, ...webBlur(blur, mask) }, fade]} />
          ))}
          <Animated.View style={[styles.blur, corners, fade]} />
        </>
      ) : TitleMaterial ? (
        // UIVisualEffectView must sample at full opacity. Only translate its
        // parent under the clip. The fading tint is a separate sibling.
        <Animated.View style={[StyleSheet.absoluteFill, slide]}>
          <TitleMaterial style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : null}
      <Animated.View style={[StyleSheet.absoluteFill, fade]}>
        <LinearGradient
          style={StyleSheet.absoluteFill}
          colors={[`rgba(${rgb},0.68)`, `rgba(${rgb},0.54)`, `rgba(${rgb},0.14)`, `rgba(${rgb},0)`]}
          locations={[0, headerHeight / height, (height - 10) / height, 1]}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    position: "absolute", top: 0, left: 0, right: 0,
    height: TITLE_BAR_HEIGHT + 16,
    ...webBlur(12, pageMask),
  },
  clip: { position: "absolute", top: 0, left: 0, right: 0, overflow: Platform.OS === "web" ? "visible" : "hidden" },
  strip: { position: "absolute", left: 0, right: 0, height: 42 },
  blur: { ...StyleSheet.absoluteFillObject, bottom: 18, overflow: "hidden", ...webBlur(12, mask) },
});
