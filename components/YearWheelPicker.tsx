import { forwardRef, useCallback, useMemo, useRef, useState } from "react";
import { Animated, Pressable, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { useReducedMotion } from "react-native-reanimated";
import { useSheetWheelGesture } from "./Sheet";
import { clampIndex, INSET, ROW, YEARS, useYearWheel, YearWheelFrame, type YearWheelHandle, type YearWheelProps } from "./YearWheel";

export const YearWheelPicker = forwardRef<YearWheelHandle, YearWheelProps>(function YearWheelPicker(props, ref) {
  const reduce = useReducedMotion();
  const gesture = useSheetWheelGesture();
  const scroll = useRef<ScrollView>(null);
  const dragging = useRef(false);
  const interacting = useRef(false);
  const jump = useCallback((index: number) => {
    interacting.current = false;
    scroll.current?.scrollTo({ y: index * ROW, animated: false });
  }, []);
  const { selected, center, target, preview, settle, schedule, timer } = useYearWheel(props, ref, jump);
  const [offset] = useState(() => ({ x: 0, y: selected * ROW }));
  const [y] = useState(() => new Animated.Value(offset.y));
  const pick = useCallback((index: number) => {
    interacting.current = true;
    target.current = index;
    scroll.current?.scrollTo({ y: index * ROW, animated: !reduce });
    schedule();
  }, [reduce, schedule, target]);
  const update = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!interacting.current) return;
    preview(clampIndex(event.nativeEvent.contentOffset.y / ROW));
    if (!dragging.current) schedule();
  }, [preview, schedule]);
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y } } }], {
    useNativeDriver: true, listener: update,
  }), [update, y]);
  // Header previews must not rebuild 78 native animation graphs on every tick.
  const rows = useMemo(() => YEARS.map(({ label, value }, i) => {
    const inputRange = [-2, -1, 0, 1, 2].map((step) => (i + step) * ROW);
    const interpolate = <T extends number[] | string[]>(outputRange: T) =>
      y.interpolate<T[number]>({ inputRange, outputRange, extrapolate: "clamp" });
    return (
      <Pressable key={value} accessible={false} onPress={() => pick(i)}
        style={{ height: ROW, justifyContent: "center" }}>
        <Animated.Text style={{
          textAlign: "center", color: "#fafafa", fontSize: 20, fontWeight: "500", fontVariant: ["tabular-nums"],
          opacity: interpolate([0.3, 0.65, 1, 0.65, 0.3]),
          transform: reduce ? [] : [
            { perspective: 500 },
            { scale: interpolate([0.82, 0.92, 1, 0.92, 0.82]) },
            { rotateX: interpolate(["-35deg", "-18deg", "0deg", "18deg", "35deg"]) },
          ],
        }}>{label}</Animated.Text>
      </Pressable>
    );
  }), [pick, reduce, y]);
  return (
    <YearWheelFrame desktop={props.desktop}>
      <GestureDetector gesture={gesture}>
        <Animated.ScrollView
          ref={scroll}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Release year"
          accessibilityValue={{ text: YEARS[center.current].label }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) =>
            pick(clampIndex(center.current + (nativeEvent.actionName === "increment" ? 1 : -1)))}
          contentOffset={offset}
          contentContainerStyle={{ paddingVertical: INSET }}
          snapToInterval={ROW}
          decelerationRate="normal"
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          onScrollBeginDrag={() => {
            clearTimeout(timer.current);
            target.current = null;
            dragging.current = interacting.current = true;
          }}
          onScroll={onScroll}
          onScrollEndDrag={(event) => {
            dragging.current = false;
            update(event);
          }}
          onMomentumScrollEnd={(event) => {
            if (dragging.current || !interacting.current) return;
            update(event);
            settle();
            interacting.current = false;
          }}
        >
          {rows}
        </Animated.ScrollView>
      </GestureDetector>
    </YearWheelFrame>
  );
});
