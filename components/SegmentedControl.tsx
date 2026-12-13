import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, type SharedValue } from "react-native-reanimated";
import { CountBadge } from "@/components/CountBadge";
import { SelectionFill } from "@/components/SelectionFill";
import { selectionFeedback } from "@/lib/feedback";
import { selectionKeys } from "@/lib/selection-keys";

export interface SegmentOption<T extends string = string> {
  value: T;
  label: string;
  count?: number;
  accessibilityLabel?: string;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  className?: string;
  compact?: boolean;
  tabs?: boolean;
  disabled?: boolean;
  // For controls that move between two different scrolling containers.
  position?: SharedValue<number>;
}

const spring = { mass: 0.7, stiffness: 390, damping: 27, overshootClamping: true };

export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  className,
  compact,
  tabs,
  disabled,
  position,
}: SegmentedControlProps<T>) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const reduce = useReducedMotion();
  const index = options.findIndex((o) => o.value === value);
  const slot = width / Math.max(options.length, 1);
  const stack = width > 0 && (fontScale > 1.5 || slot / fontScale < 51);
  // Keep all counts on the same baseline when a longer label needs a second row.
  const longLabel = options.some((option) => option.count != null && option.label.length > 7);
  const countsBelow = !stack && slot / fontScale < (longLabel ? 128 : 90);
  const startIndex = useRef(0);
  const startX = useRef(0);
  // Animate in slots, not pixels. A new layout (or a remount at a nonzero
  // selection) must never look like a user change from the first option.
  const initial = Math.max(0, index);
  const localPosition = useSharedValue(initial);
  const indicator = position ?? localPosition;
  // Two taps can arrive before React commits the first value. Comparing
  // the second tap with that old render would discard a quick A → B → A.
  const requestedIndex = useRef<number | null>(null);
  const settle = useCallback((i: number) => {
    indicator.value = reduce ? i : withSpring(i, spring);
  }, [indicator, reduce]);
  useLayoutEffect(() => {
    // Also follow changes made outside the control, e.g. a page swipe.
    if (requestedIndex.current !== index) {
      requestedIndex.current = index;
      settle(initial);
    }
  }, [index, initial, settle]);
  const select = useCallback((i: number) => {
    if (disabled || !options[i] || i === requestedIndex.current) return;
    requestedIndex.current = i;
    settle(i);
    selectionFeedback();
    onValueChange(options[i].value);
  }, [disabled, onValueChange, options, settle]);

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
        indicator.value = position(event.nativeEvent.pageX);
      },
      onPanResponderRelease: (event) => {
        const next = Math.round(position(event.nativeEvent.pageX));
        if (next === requestedIndex.current) settle(next);
        else select(next);
      },
      onPanResponderTerminate: () => {
        settle(initial);
      },
    });
  }, [disabled, indicator, initial, options.length, select, settle, slot, stack]);
  // Percentages resolve against the thumb's own width on the very first
  // frame. Waiting for onLayout to supply pixels paints one frame at All.
  const motion = useAnimatedStyle(() => ({
    transform: [{ translateX: `${indicator.value * 100}%` as const }],
  }));
  return (
    <View
      className={`rounded-[20px] bg-bg-surface p-1 ${className ?? ""}`}
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <View
        {...responder?.panHandlers}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessibilityRole={tabs ? "tablist" : undefined}
        style={{
          flexDirection: stack ? "column" : "row",
          // Let the browser scroll vertically and zoom, but keep a horizontal
          // drag on the control from navigating back through page history.
          ...(responder && Platform.OS === "web" ? { touchAction: "pan-y pinch-zoom" } : {}),
        }}
      >
        {!stack && index >= 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              { position: "absolute", top: 0, left: 0, bottom: 0, width: `${100 / options.length}%` },
              motion,
            ]}
          >
            <SelectionFill />
          </Animated.View>
        ) : null}
        {options.map((option, i) => (
          <Pressable
            key={option.value}
            disabled={disabled}
            accessibilityRole={tabs ? "tab" : "button"}
            {...(tabs ? selectionKeys : undefined)}
            accessibilityLabel={option.accessibilityLabel}
            accessibilityState={{ selected: i === index, disabled }}
            aria-selected={tabs ? i === index : undefined}
            aria-pressed={tabs ? undefined : i === index}
            onStartShouldSetResponderCapture={() => {
              startIndex.current = i;
              return false;
            }}
            onPress={() => select(i)}
            className={`items-center justify-center rounded-2xl px-0.5 py-2 active:opacity-70 ${countsBelow ? "gap-1" : "flex-row flex-wrap content-center gap-x-1.5 gap-y-1"} ${stack ? "" : "flex-1"}`}
            style={{ minHeight: Platform.OS === "android" ? 48 : 44, borderCurve: "continuous" }}
          >
            {stack && i === index ? <SelectionFill /> : null}
            <Text
              className={`text-center ${i === index ? "font-title text-white" : "font-label text-zinc-400"}`}
              style={{ fontSize: compact && options.length >= 4 ? 13 : 15, letterSpacing: -0.2 }}
            >
              {option.label}
            </Text>
            {option.count != null ? <CountBadge count={option.count} selected={i === index} compact /> : null}
          </Pressable>
        ))}
      </View>
    </View>
  );
}
