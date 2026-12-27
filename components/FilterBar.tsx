import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

type DropdownFilterChipProps = {
  label: string;
  accessibilityLabel?: string;
  active?: boolean;
  open?: boolean;
  onPress: () => void;
  /** Short text that never truncates, shown after the label (for example "+2"). */
  suffix?: string;
  /** When set, an active chip shows a clear button in place of its chevron. */
  onClear?: () => void;
  clearAccessibilityLabel?: string;
  className?: string;
};

type ClearFilterChipProps = {
  label?: string;
  onPress: () => void;
};

export function DropdownFilterChip({
  label,
  accessibilityLabel,
  suffix,
  active = false,
  open = false,
  onPress,
  onClear,
  clearAccessibilityLabel,
  className,
}: DropdownFilterChipProps) {
  const showClear = active && onClear;
  return (
    <View
      className={`min-h-11 flex-row items-center rounded-full border ${
        active ? "border-primary/50 bg-primary/15" : "border-transparent bg-bg-surface"
      } ${className ?? ""}`.trim()}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ expanded: open, selected: active }}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint="Opens filter options"
        className={`min-h-11 min-w-0 shrink flex-row items-center gap-1.5 py-2 pl-4 ${showClear ? "pr-1" : "pr-3.5"}`}
        style={({ pressed }) => (pressed ? { opacity: 0.84 } : undefined)}
      >
        <Text
          numberOfLines={1}
          className={`max-w-[140px] shrink text-[13px] font-semibold ${
            active ? "text-text-primary" : "text-text-secondary"
          }`}
        >
          {label}
        </Text>
        {suffix ? (
          <Text className="shrink-0 text-xs font-black text-primary">{suffix}</Text>
        ) : null}
        {showClear ? null : (
          <Ionicons name="chevron-down" size={16} color={active ? "#ef4444" : "#a1a1aa"} />
        )}
      </Pressable>
      {showClear ? (
        <Pressable
          onPress={onClear}
          accessibilityRole="button"
          accessibilityLabel={clearAccessibilityLabel ?? `Clear ${label}`}
          hitSlop={6}
          className="mr-1.5 h-8 w-8 items-center justify-center rounded-full bg-primary/25"
          style={({ pressed }) => (pressed ? { opacity: 0.7 } : undefined)}
        >
          <Ionicons name="close" size={16} color="#fafafa" />
        </Pressable>
      ) : null}
    </View>
  );
}

export function ClearFilterChip({ label = "Clear", onPress }: ClearFilterChipProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      className="min-h-11 flex-row items-center gap-1.5 rounded-full border border-transparent bg-bg-surface px-4 py-2"
      style={({ pressed }) => (pressed ? { opacity: 0.84 } : undefined)}
    >
      <Ionicons name="close" size={16} color="#a1a1aa" />
      <Text className="text-[13px] font-semibold text-text-secondary">
        {label}
      </Text>
    </Pressable>
  );
}
