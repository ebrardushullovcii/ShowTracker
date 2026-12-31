import { useEffect, useRef, type ReactElement } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { selectionFeedback } from "@/lib/feedback";

/** Quieter than the tabs above it: the red stays with them. */
export function MediaChip({
  label,
  count,
  selected,
  onPress,
}: {
  label: string;
  count?: number;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={count === undefined ? label : `${label}, ${count}`}
      accessibilityState={{ selected }}
      aria-pressed={selected}
      onPress={() => {
        if (selected) return;
        selectionFeedback();
        onPress();
      }}
      className="min-h-11 min-w-11 justify-center active:opacity-80"
    >
      <View
        className={`min-h-9 flex-row items-center justify-center gap-1.5 rounded-full border px-3.5 ${
          selected ? "border-zinc-100 bg-zinc-100" : "border-white/[0.08] bg-bg-surface"
        }`}
      >
        <Text className={`text-[13px] font-label ${selected ? "text-zinc-950" : "text-zinc-300"}`}>{label}</Text>
        {count === undefined ? null : (
          <Text className={`text-xs font-title ${selected ? "text-zinc-600" : "text-zinc-400"}`} style={{ fontVariant: ["tabular-nums"] }}>
            {count}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

/** Chips in one line that scrolls sideways. `at` is the key of the selected one, which is brought into view. */
export function ChipRow({ label, at, children }: { label: string; at?: string; children: ReactElement[] }) {
  const scroller = useRef<ScrollView>(null);
  const places = useRef(new Map<string, { x: number; width: number }>());
  const view = useRef(0);
  const shown = useRef<string | undefined>(undefined);
  const reveal = useRef(() => {});
  reveal.current = () => {
    const place = at ? places.current.get(at) : undefined;
    if (!place || !view.current || shown.current === at) return;
    // In place at once as the row appears, and gliding there from then on.
    scroller.current?.scrollTo({ x: Math.max(0, place.x + place.width / 2 - view.current / 2), animated: shown.current !== undefined });
    shown.current = at;
  };
  useEffect(() => reveal.current(), [at]);
  return (
    <ScrollView
      ref={scroller}
      horizontal
      accessibilityLabel={label}
      showsHorizontalScrollIndicator={false}
      onLayout={(event) => {
        view.current = event.nativeEvent.layout.width;
        reveal.current();
      }}
      style={{ flexGrow: 0, marginHorizontal: -16 }}
      contentContainerStyle={{ gap: 6, paddingHorizontal: 16 }}
    >
      {children.map((child) => (
        <View
          key={child.key}
          onLayout={(event) => {
            places.current.set(String(child.key), event.nativeEvent.layout);
            if (String(child.key) === at) reveal.current();
          }}
        >
          {child}
        </View>
      ))}
    </ScrollView>
  );
}
