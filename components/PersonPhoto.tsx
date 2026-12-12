import { useState } from "react";
import { Image, Text, View } from "react-native";

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

export function PersonPhoto({
  uri,
  fallbackName,
  width,
  height,
}: {
  uri?: string;
  fallbackName: string;
  width: number;
  height: number;
}) {
  const [failed, setFailed] = useState<string>();
  return (
    <View
      className="items-center justify-center overflow-hidden rounded-lg bg-bg-elevated"
      style={{ width, height }}
    >
      {uri && uri !== failed ? (
        <Image onError={() => setFailed(uri)} source={{ uri }} style={{ width, height }} resizeMode="cover" />
      ) : (
        <Text className="text-sm font-black text-text-muted">{initials(fallbackName)}</Text>
      )}
    </View>
  );
}
