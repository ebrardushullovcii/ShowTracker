import { View } from "react-native";

type GlyphProps = { size?: number; color: string };
type Point = readonly [number, number];

// Endpoints are the centres of the round caps, so adjacent strokes share a join.
function stroke(from: Point, to: Point, thickness: number, scale: number, color: string) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const height = thickness * scale;
  const width = Math.hypot(dx, dy) * scale + height;
  return (
    <View
      style={{
        position: "absolute",
        left: ((from[0] + to[0]) * scale - width) / 2,
        top: ((from[1] + to[1]) * scale - height) / 2,
        width,
        height,
        borderRadius: height / 2,
        backgroundColor: color,
        transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
      }}
    />
  );
}

export function CheckGlyph({ size = 24, color }: GlyphProps) {
  const scale = size / 24;
  return (
    <View pointerEvents="none" aria-hidden style={{ width: size, height: size }}>
      {stroke([7.2, 12.2], [10.5, 15.5], 2.8, scale, color)}
      {stroke([10.5, 15.5], [16.8, 8], 2.8, scale, color)}
    </View>
  );
}

export function ClockHands({ size = 24, color }: GlyphProps) {
  const scale = size / 24;
  return (
    <View pointerEvents="none" aria-hidden style={{ width: size, height: size }}>
      {stroke([12, 6.5], [12, 12], 1.9, scale, color)}
      {stroke([12, 12], [15.8, 14.4], 1.9, scale, color)}
    </View>
  );
}
