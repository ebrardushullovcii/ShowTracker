import { useState } from "react";
import { Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, withSpring } from "react-native-reanimated";
import { selectionFeedback } from "@/lib/feedback";

export interface SegmentOption<T extends string = string> {
  value: T;
  label: string;
  count?: number;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  className?: string;
  compact?: boolean;
  tabs?: boolean;
  underline?: boolean;
  disabled?: boolean;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  className,
  compact,
  tabs,
  disabled,
  underline,
}: SegmentedControlProps<T>) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const reduce = useReducedMotion();
  const index = options.findIndex((o) => o.value === value);
  const slot = width / Math.max(options.length, 1);
  const stack = width > 0 && (fontScale > 1.5 || slot / fontScale < 51);
  const motion = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: reduce
          ? Math.max(0, index) * slot
          : withSpring(Math.max(0, index) * slot, {
              mass: 0.7,
              stiffness: 390,
              damping: 24,
            }),
      },
    ],
  }));
  return (
    <View
      className={`${underline ? "border-b border-white/10" : "rounded-[20px] bg-bg-surface p-1"} ${className ?? ""}`}
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessibilityRole={tabs ? "tablist" : undefined}
        style={{ flexDirection: stack ? "column" : "row" }}
      >
        {!stack && slot > 0 && index >= 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              underline
                ? {
                    position: "absolute",
                    height: 3,
                    left: slot * 0.15,
                    bottom: -1,
                    width: slot * 0.7,
                    borderRadius: 2,
                    backgroundColor: "#ef4444",
                  }
                : {
                    position: "absolute",
                    top: 0,
                    left: 0,
                    bottom: 0,
                    width: slot,
                    borderRadius: 16,
                    borderCurve: "continuous",
                    backgroundColor: "#50232b",
                    borderWidth: 1,
                    borderColor: "#f66a7370",
                  },
              motion,
            ]}
          />
        ) : null}
        {options.map((option, i) => (
          <Pressable
            key={option.value}
            disabled={disabled}
            accessibilityRole={tabs ? "tab" : "button"}
            accessibilityState={{ selected: i === index, disabled }}
            aria-selected={tabs ? i === index : undefined}
            aria-pressed={tabs ? undefined : i === index}
            onPress={() => {
              if (i === index) return;
              selectionFeedback();
              onValueChange(option.value);
            }}
            className={`items-center justify-center rounded-2xl px-0.5 py-2 active:opacity-70 ${stack ? (i === index ? "bg-[#50232b]" : "") : "flex-1"}`}
            style={{ minHeight: Platform.OS === "android" ? 48 : 44 }}
          >
            <Text
              className={`text-center font-semibold ${i === index ? (underline ? "text-red-400" : "text-white") : "text-zinc-400"}`}
              style={{ fontSize: compact && options.length >= 5 ? 13 : underline ? 15 : 14 }}
            >
              {option.label}
              {option.count != null ? (
                <Text className="text-[13px] font-medium text-text-secondary"> {option.count}</Text>
              ) : null}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
