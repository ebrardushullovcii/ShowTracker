import { Text, View } from "react-native";

type CountBadgeProps = {
  count: number | string;
  selected?: boolean;
  compact?: boolean;
  accent?: string;
};

export function CountBadge({ count, selected, compact, accent }: CountBadgeProps) {
  return (
    <View
      pointerEvents="none"
      className={`items-center justify-center rounded-full ${compact ? "min-h-5 min-w-[22px] px-1.5" : "min-h-6 min-w-7 px-2"} ${selected ? "bg-black/20" : "bg-white/10"}`}
      style={accent ? { backgroundColor: `${accent}20` } : undefined}
    >
      <Text
        className={`font-title ${compact ? "text-xs" : "text-[13px]"}`}
        style={{ color: accent ?? (selected ? "#fff" : "#e4e4e7"), fontVariant: ["tabular-nums"] }}
      >
        {count}
      </Text>
    </View>
  );
}
