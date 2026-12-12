import { useCallback, useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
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
}: SegmentedControlProps<T>) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const reduce = useReducedMotion();
  const index = options.findIndex((o) => o.value === value);
  const slot = width / Math.max(options.length, 1);
  const stack = width > 0 && (fontScale > 1.5 || slot / fontScale < 51);
  const startIndex = useRef(0);
  const startX = useRef(0);
  const drag = useSharedValue<number | null>(null);
  const select = useCallback((i: number) => {
    if (disabled || i === index || !options[i]) return;
    selectionFeedback();
    onValueChange(options[i].value);
  }, [disabled, index, onValueChange, options]);

  // Claim deliberate horizontal drags before Home's page swipe. Vertical
  // motion stays with the list, and browsing through choices fires no queries.
  const responder = useMemo(() => {
    if (stack || disabled || !slot || options.length < 2) return;
    const position = (x: number) =>
      Math.max(0, Math.min(options.length - 1, startIndex.current + (x - startX.current) / slot));
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: (event) => {
        startX.current = event.nativeEvent.pageX;
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_, { dx, dy }) =>
        Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.5,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (event) => {
        drag.value = position(event.nativeEvent.pageX);
      },
      onPanResponderRelease: (event) => {
        drag.value = null;
        select(Math.round(position(event.nativeEvent.pageX)));
      },
      onPanResponderTerminate: () => {
        drag.value = null;
      },
    });
  }, [disabled, drag, options.length, select, slot, stack]);
  const selection = {
    backgroundColor: "#50232b",
    borderWidth: 1,
    borderColor: "#f66a7370",
    borderRadius: 16,
    borderCurve: "continuous" as const,
  };
  const motion = useAnimatedStyle(() => {
    const target = (drag.value ?? Math.max(0, index)) * slot;
    const translateX = reduce || drag.value !== null
      ? target
      : withSpring(target, { mass: 0.7, stiffness: 390, damping: 24 });
    return { transform: [{ translateX }] };
  });
  return (
    <View
      className={`rounded-[20px] bg-bg-surface p-1 ${className ?? ""}`}
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <View
        {...responder?.panHandlers}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessibilityRole={tabs ? "tablist" : undefined}
        style={{ flexDirection: stack ? "column" : "row" }}
      >
        {!stack && slot > 0 && index >= 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              { position: "absolute", top: 0, left: 0, bottom: 0, width: slot },
              selection,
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
            onStartShouldSetResponderCapture={() => {
              startIndex.current = i;
              return false;
            }}
            onPress={() => select(i)}
            className={`items-center justify-center rounded-2xl px-0.5 py-2 active:opacity-70 ${stack ? "" : "flex-1"}`}
            style={[{ minHeight: Platform.OS === "android" ? 48 : 44 }, stack && i === index && selection]}
          >
            <Text
              className={`text-center ${i === index ? "font-title text-white" : "font-label text-zinc-400"}`}
              style={{ fontSize: compact && options.length >= 4 ? 13 : 15, letterSpacing: -0.2 }}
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
