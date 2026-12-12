import type { Href } from "expo-router";
import { useCallback, type ReactNode } from "react";
import { StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, type SharedValue } from "react-native-reanimated";
import { AppBackButton } from "@/components/AppBackButton";
import { ScrollEdge, TITLE_BAR_HEIGHT } from "@/components/ScrollEdge";

// The sheet keeps its own gesture handler. Observing the offset here leaves the
// list, the navigation stack and a downward drag at the top in control.
export function useDetailTitle(title: string, threshold: number, { floating = false } = {}) {
  const opacity = useSharedValue(0);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = event.nativeEvent.contentOffset.y;
      opacity.value = Math.max(0, Math.min(1, (y - threshold) / 38));
    },
    [threshold, opacity]
  );
  const compactTitle = <CompactTitle title={title} opacity={opacity} floating={floating} />;
  return { compactTitle, onScroll };
}

export function CompactTitle({ title, opacity, floating }: { title: string; opacity: SharedValue<number>; floating: boolean }) {
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <View pointerEvents="none" aria-hidden style={styles.title}>
      <ScrollEdge opacity={opacity} belowBar={!floating} />
      <Animated.Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.text, fade]}>
        {title}
      </Animated.Text>
    </View>
  );
}

export function DetailTitleBar({
  children,
  backHref,
  floating,
}: {
  children: ReactNode;
  backHref: Href;
  floating?: boolean;
}) {
  return (
    <View pointerEvents="box-none" style={[styles.bar, floating && styles.floating]}>
      {children}
      <AppBackButton fallbackHref={backHref} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: TITLE_BAR_HEIGHT, zIndex: 1, paddingHorizontal: 12, alignItems: "flex-start", justifyContent: "center" },
  floating: { position: "absolute", top: 0, left: 0, right: 0 },
  title: {
    ...StyleSheet.absoluteFillObject,
    paddingHorizontal: 64,
    alignItems: "center",
    justifyContent: "center",
  },
  text: {
    fontSize: 17,
    color: "#fafafa",
    fontFamily: "Manrope_700Bold",
    letterSpacing: -0.3,
    textShadowColor: "rgba(0,0,0,0.85)",
    textShadowRadius: 4,
    textShadowOffset: { width: 0, height: 1 },
  },
});
