import { requireNativeView, requireOptionalNativeModule } from "expo";
import { LinearGradient } from "expo-linear-gradient";
import { Platform, StyleSheet, View, type ViewProps } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, type SharedValue } from "react-native-reanimated";

export const TITLE_BAR_HEIGHT = 56;
export const TitleMaterial = Platform.OS === "ios" && requireOptionalNativeModule("ShowTrackerTitleMaterial")
  ? requireNativeView<ViewProps>("ShowTrackerTitleMaterial")
  : null;

const pageMask = "linear-gradient(black 36%, rgba(0,0,0,.80) 55%, transparent 100%)";
const DRAWER_FEATHER = 44;

// The strongest blur recedes first. All layers cover the whole drawer edge
// so there is no hard boundary where one radius gives way to the next.
function drawerMask(quarter: number, half: number, threeQuarters: number) {
  return `linear-gradient(to bottom,
    black calc(100% - ${DRAWER_FEATHER}px),
    rgba(0,0,0,${quarter}) calc(100% - ${DRAWER_FEATHER * 0.75}px),
    rgba(0,0,0,${half}) calc(100% - ${DRAWER_FEATHER * 0.5}px),
    rgba(0,0,0,${threeQuarters}) calc(100% - ${DRAWER_FEATHER * 0.25}px),
    transparent 100%)`;
}

const drawerBlurs = [
  { blur: 1, mask: drawerMask(0.94, 0.68, 0.24) },
  { blur: 4, mask: drawerMask(0.8, 0.36, 0.08) },
  { blur: 12, mask: drawerMask(0.6, 0.16, 0.02) },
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
  const height = (headerHeight ?? TITLE_BAR_HEIGHT) + DRAWER_FEATHER;
  // Start the iOS dissolve a little before a tall sheet header ends so
  // the first option clears the tint sooner. Keep the detail route unchanged.
  const materialHeight = TitleMaterial && headerHeight && headerHeight > TITLE_BAR_HEIGHT
    ? Math.max(height, Math.ceil(headerHeight / 0.64))
    : height;
  const reduce = useReducedMotion();
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const slide = useAnimatedStyle(() => {
    const progress = reduce ? (opacity.value >= 0.5 ? 1 : 0) : opacity.value;
    return { transform: [{ translateY: (progress - 1) * materialHeight }] };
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
  const edge = headerHeight / materialHeight;
  const tail = 1 - edge;
  // On native the sheet's continuous corners clip both layers together.
  const corners = Platform.OS === "web" ? { borderTopLeftRadius: radius, borderTopRightRadius: radius } : undefined;
  return (
    <View pointerEvents="none" aria-hidden style={[styles.clip, { height: materialHeight }]}>
      {Platform.OS === "web" ? (
        drawerBlurs.map(({ blur, mask }) => (
          <Animated.View key={blur} style={[styles.layer, { ...corners, ...webBlur(blur, mask) }, fade]} />
        ))
      ) : TitleMaterial ? (
        // UIVisualEffectView must sample at full opacity. Only translate its
        // parent under the clip. The fading tint is a separate sibling.
        <Animated.View style={[StyleSheet.absoluteFill, slide]}>
          <TitleMaterial style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : null}
      <Animated.View style={[styles.layer, corners, fade]}>
        <LinearGradient
          style={StyleSheet.absoluteFill}
          colors={[
            `rgba(${rgb},0.76)`, `rgba(${rgb},0.60)`, `rgba(${rgb},0.50)`,
            `rgba(${rgb},0.30)`, `rgba(${rgb},0.09)`, `rgba(${rgb},0)`,
          ]}
          locations={[0, edge, edge + tail * 0.25, edge + tail * 0.5, edge + tail * 0.75, 1]}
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
  layer: { ...StyleSheet.absoluteFillObject, overflow: "hidden" },
});
