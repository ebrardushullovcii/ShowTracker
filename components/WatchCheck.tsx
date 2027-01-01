import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import { BrandLoader } from "./BrandLoader";
import { CheckGlyph, ClockHands } from "./CheckGlyph";

type WatchCheckProps = {
  checked: boolean;
  upcoming?: boolean;
  loading?: boolean;
  size?: number;
  variant?: "card" | "artwork";
  pressed?: boolean;
  /** Part of the rewatch on Home: indigo, and the empty one says "again" instead of "not watched". */
  rewatch?: boolean;
};

export const WatchCheck = memo(function WatchCheck({
  checked, upcoming, loading, size = 24, variant = "card", pressed, rewatch,
}: WatchCheckProps) {
  const previous = useRef(checked);
  const reduceMotion = useReducedMotion();
  const scale = useSharedValue(1);
  useEffect(() => {
    // Wait for an optimistic save's spinner to clear before showing the pop.
    if (loading) return;
    if (checked && !previous.current && !reduceMotion) {
      scale.value = 0.78;
      scale.value = withSpring(1, { damping: 18, stiffness: 360 });
    } else {
      scale.value = 1;
    }
    previous.current = checked;
  }, [checked, loading, reduceMotion, scale]);
  const motion = useAnimatedStyle(() => ({
    transform: [{ scale: pressed && !reduceMotion ? 0.94 : scale.value }],
  }));

  const artwork = variant === "artwork";
  const circle = { width: size, height: size, borderRadius: size / 2 };
  if (loading) {
    return <View style={[circle, styles.center]}><BrandLoader micro /></View>;
  }
  return (
    <Animated.View pointerEvents="none" aria-hidden style={[circle, styles.center, motion]}>
      {checked ? (
        <>
          {artwork && <View style={[styles.halo, { borderRadius: size / 2 + 2 }]} />}
          <LinearGradient colors={rewatch ? ["#C7D2FE", "#A5B4FC", "#818CF8"] : ["#46DDA7", "#34D399", "#22C08A"]} style={[circle, styles.disc]} />
          <CheckGlyph size={size} color={rewatch ? "#1E1B4B" : "#052E21"} />
        </>
      ) : rewatch ? (
        <>
          <View style={[circle, styles.ring, styles.rewatch]} />
          <Ionicons name="repeat" size={size * 0.58} color="#a5b4fc" />
        </>
      ) : upcoming ? (
        <>
          <View style={[circle, styles.ring, styles.upcoming]} />
          <ClockHands size={size} color="#a1a1aa" />
        </>
      ) : artwork ? (
        <View style={[circle, styles.ring, styles.artwork]} />
      ) : (
        <LinearGradient
          colors={["rgba(0,0,0,0.40)", "rgba(0,0,0,0.16)"]}
          style={[circle, styles.ring, styles.card]}
        />
      )}
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  halo: { position: "absolute", inset: -2, backgroundColor: "rgba(9,9,11,0.5)" },
  disc: { position: "absolute", borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" },
  ring: { position: "absolute", borderWidth: 1.5 },
  card: { backgroundColor: "#141418", borderColor: "#71717a" },
  rewatch: { backgroundColor: "#16182c", borderColor: "#a5b4fc" },
  artwork: { backgroundColor: "rgba(9,9,11,0.62)", borderColor: "rgba(255,255,255,0.82)" },
  upcoming: { backgroundColor: "#18181b", borderColor: "#52525b" },
});
