import type { Href } from "expo-router";
import { useCallback, type ReactNode } from "react";
import { Platform, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { AppBackButton } from "@/components/AppBackButton";

// The sheet keeps its own gesture handler. Observing the offset here leaves the
// list, the navigation stack and a downward drag at the top in control.
export function useDetailTitle(title: string, threshold: number) {
  const opacity = useSharedValue(0);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = event.nativeEvent.contentOffset.y;
      opacity.value = Math.max(0, Math.min(1, (y - threshold) / 38));
    },
    [threshold, opacity]
  );
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const compactTitle = (
    <Animated.View pointerEvents="none" aria-hidden style={[styles.title, fade]}>
      <Animated.Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={styles.text}>
        {title}
      </Animated.Text>
    </Animated.View>
  );
  return { compactTitle, onScroll };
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
  bar: { height: 56, paddingHorizontal: 12, alignItems: "flex-start", justifyContent: "center" },
  floating: { position: "absolute", top: 0, left: 0, right: 0 },
  title: {
    ...StyleSheet.absoluteFillObject,
    paddingHorizontal: 64,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Platform.OS === "web" ? "rgba(9,9,11,0.88)" : "#09090b",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#ffffff15",
    ...Platform.select({ web: { backdropFilter: "blur(24px)" } }),
  },
  text: { fontSize: 17, color: "#fafafa", fontWeight: "600" },
});
