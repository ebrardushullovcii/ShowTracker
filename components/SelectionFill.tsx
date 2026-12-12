import { LinearGradient } from "expo-linear-gradient";
import { StyleSheet } from "react-native";
import { selectionEdge, selectionStops } from "@/constants/selection";

// Tint the track with ShowTracker red. Keep the text and counts fully opaque.
export function SelectionFill({ radius = 16 }: { radius?: number }) {
  return (
    <LinearGradient
      pointerEvents="none"
      colors={selectionStops}
      start={{ x: 0, y: 0.5 }}
      end={{ x: 1, y: 0.5 }}
      style={[StyleSheet.absoluteFill, {
        borderRadius: radius,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: selectionEdge,
      }]}
    />
  );
}
