import { Ionicons } from "@expo/vector-icons";
import { forwardRef, useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { FilterCheckbox } from "@/components/FilterCheckbox";
import { selectionKeys } from "@/lib/selection-keys";
import { TRAILER_TYPES, TYPE_LABELS, toggleType } from "@/lib/trailers/filter";
import type { TrailerScope, TrailerType } from "@/lib/trailers/types";

const CARD_WIDTH = 188;
const ROWS = ["all", ...TRAILER_TYPES] as const;

export const TrailerFilterTrigger = forwardRef<View, {
  types: TrailerType[];
  compact: boolean;
  expanded: boolean;
  onPress: () => void;
}>(function TrailerFilterTrigger({ types, compact, expanded, onPress }, ref) {
  const labels = types.map((type) => TYPE_LABELS[type]);
  const filtered = !!types.length;
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      aria-expanded={expanded}
      accessibilityLabel={filtered ? `Filter trailers, showing ${labels.join(" and ")}` : "Filter trailers, all types"}
      onPress={onPress}
      className="h-11 min-w-[44px] items-center justify-center active:opacity-70"
    >
      <View style={{
        flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
        height: 36, width: compact ? 36 : undefined, paddingHorizontal: compact ? 0 : 10,
        borderRadius: 18, backgroundColor: expanded ? "rgba(255,255,255,0.14)" : "transparent",
      }}>
        <View>
          <Ionicons name={filtered ? "options" : "options-outline"} size={20} color={filtered ? "#fafafa" : "rgba(255,255,255,0.82)"} />
          {filtered ? (
            <View style={{ position: "absolute", top: -2, right: -3, width: 10, height: 10, borderRadius: 5,
              borderWidth: 1.5, borderColor: "#09090b", backgroundColor: "#ef4444" }} />
          ) : null}
        </View>
        {compact ? null : <Text maxFontSizeMultiplier={1.15} className="text-[14px] font-label text-white">{labels.join(", ") || "Filter"}</Text>}
      </View>
    </Pressable>
  );
});

export function TrailerTypeFilter({
  draft, onChange, onApply, onCancel, top, anchor, width, touch,
}: {
  draft: TrailerType[] | null;
  onChange: (next: TrailerType[]) => void;
  onApply: () => void;
  onCancel: () => void;
  top: number;
  anchor: number;
  width: number;
  touch: boolean;
}) {
  const reduce = useReducedMotion();
  const rows = useRef<(View | null)[]>([]);
  const open = draft !== null;
  const [progress] = useState(() => new Animated.Value(0));
  // Retain the last checks until the exit fade finishes.
  const [displayed, setDisplayed] = useState(draft);
  if (draft && displayed !== draft) setDisplayed(draft);
  useEffect(() => {
    if (open && Platform.OS === "web") rows.current[0]?.focus();
    const animation = Animated.timing(progress, { toValue: open ? 1 : 0, duration: 140, useNativeDriver: Platform.OS !== "web" });
    animation.start(({ finished }) => {
      if (finished && !open) setDisplayed(null);
    });
    return () => animation.stop();
  }, [open, progress]);

  useEffect(() => {
    if (Platform.OS !== "web" || !open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      } else if (event.key === "Tab" || event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const index = rows.current.findIndex((row) => (row as unknown) === document.activeElement);
        const delta = event.shiftKey || event.key === "ArrowUp" ? -1 : 1;
        rows.current[(index + ROWS.length + delta) % ROWS.length]?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, open]);

  if (!displayed) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? "box-none" : "none"} aria-hidden={!open}>
      <Pressable accessible={false} tabIndex={-1} onPress={onApply} style={StyleSheet.absoluteFill} />
      <Animated.View
        accessibilityViewIsModal
        style={{
          position: "absolute", top, left: Math.max(12, Math.min(width - 12, anchor) - CARD_WIDTH),
          width: CARD_WIDTH, borderRadius: 14, backgroundColor: "rgba(24,24,27,0.96)",
          borderWidth: 1, borderColor: "rgba(255,255,255,0.11)", boxShadow: "0 12px 32px rgba(0,0,0,0.5)",
          opacity: progress, transform: reduce ? [] : [
            { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) },
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] }) },
          ],
        }}
      >
        <View style={{ borderRadius: 13, overflow: "hidden" }}>
          {ROWS.map((type, index) => {
            const label = type === "all" ? "All" : TYPE_LABELS[type];
            const checked = type === "all" ? !displayed.length || displayed.length === TRAILER_TYPES.length : displayed.includes(type);
            return (
              <Pressable
                key={type}
                ref={(node) => { rows.current[index] = node; }}
                accessibilityRole="checkbox"
                accessibilityLabel={label}
                accessibilityState={{ checked }}
                aria-checked={checked}
                {...selectionKeys}
                disabled={!open}
                onPress={() => onChange(toggleType(displayed, type))}
                className="flex-row items-center gap-3 px-3 active:bg-white/[0.06] hover:bg-white/[0.06]"
                style={{ height: touch ? 44 : 40, borderBottomWidth: index === 0 ? 1 : 0, borderColor: "rgba(255,255,255,0.08)" }}
              >
                <FilterCheckbox checked={checked} />
                <Text className="font-label text-[15px] text-[#fafafa]">{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </Animated.View>
    </View>
  );
}

export function FilteredEnd({ types, scope, empty, seeOut, clear }: {
  types: TrailerType[];
  scope: TrailerScope;
  empty: boolean;
  seeOut: () => void;
  clear: () => void;
}) {
  const upcoming = scope === "upcoming";
  const label = types.map((type) => ({ movie: "movie", tv: "TV show", anime: "anime" })[type]).join(" or ");
  const subject = `${upcoming ? "upcoming " : ""}${label}`;
  return (
    <>
      <Text className="text-center font-display text-[22px] text-white">
        {empty ? `No ${subject} trailers right now` : `That's every ${subject} trailer`}
      </Text>
      <Pressable accessibilityRole="button" onPress={upcoming ? seeOut : clear}
        className="mt-5 min-h-11 justify-center rounded-full bg-white px-5 active:opacity-80">
        <Text className="text-center text-[14px] font-title text-[#09090b]">
          {upcoming ? `See all-time ${types.map((type) => TYPE_LABELS[type]).join(" and ")}` : "Show all types"}
        </Text>
      </Pressable>
      {upcoming ? (
        <Pressable accessibilityRole="button" onPress={clear} className="mt-2 min-h-11 justify-center px-5 active:opacity-70">
          <Text className="text-[14px] font-title text-white">Show all types</Text>
        </Pressable>
      ) : null}
    </>
  );
}
