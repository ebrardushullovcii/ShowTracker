import { LinearGradient } from "expo-linear-gradient";
import { StyleSheet, View } from "react-native";
import { CheckGlyph } from "./CheckGlyph";

export function FilterCheckbox({ checked, single }: { checked: boolean; single?: boolean }) {
  const borderRadius = single ? 11 : 7;
  return (
    <View pointerEvents="none" aria-hidden style={{ width: 22, height: 22 }}>
      {checked ? (
        <>
          <LinearGradient
            colors={["#F55A5A", "#EF4444", "#DF3838"]}
            style={[StyleSheet.absoluteFill, { borderRadius, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" }]}
          />
          <CheckGlyph size={22} color="#fff" />
        </>
      ) : (
        <View style={[StyleSheet.absoluteFill, {
          borderRadius, borderWidth: 1.5, borderColor: "#71717a", backgroundColor: "rgba(255,255,255,0.04)",
        }]} />
      )}
    </View>
  );
}
