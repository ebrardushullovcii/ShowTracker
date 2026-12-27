import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Switch, Text, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Ionicons } from "@expo/vector-icons";
import { selectionFeedback } from "@/lib/feedback";
import { ratingDetail, ratingLabel, spokenRating, type RatingFilter, type RatingMode } from "@/lib/filters/rating";

function starsAt(x: number, width: number) {
  return Math.max(1, Math.min(10, Math.floor((x / width) * 10) + 1));
}

type StripProps = {
  children: ReactNode;
  stars: number;
  description: string;
  preview: (stars: number | null) => void;
  commit: (stars: number, tap?: boolean) => void;
};

function NativeStrip({ children, stars, description, preview, commit }: StripProps) {
  const width = useRef(1);
  const pan = Gesture.Pan().runOnJS(true)
    .activeOffsetX([-6, 6]).failOffsetY([-10, 10])
    .onStart(({ x }) => preview(starsAt(x, width.current)))
    .onUpdate(({ x }) => preview(starsAt(x, width.current)))
    .onEnd(({ x }) => commit(starsAt(x, width.current)))
    .onFinalize(() => preview(null));
  const tap = Gesture.Tap().runOnJS(true).maxDeltaY(10)
    .onEnd(({ x }, success) => {
      if (success) commit(starsAt(x, width.current), true);
    });
  return (
    <GestureDetector gesture={Gesture.Race(pan, tap)}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Rating"
        accessibilityValue={{ min: 0, max: 10, now: stars, text: description }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent }) =>
          commit(Math.max(0, Math.min(10, stars + (nativeEvent.actionName === "increment" ? 1 : -1))))}
        onLayout={(event) => { width.current = event.nativeEvent.layout.width; }}
      >
        {children}
      </View>
    </GestureDetector>
  );
}

function WebStrip({ children, stars, description, preview, commit }: StripProps) {
  const drag = useRef<{ id: number; x: number; moved: boolean } | null>(null);
  const position = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return starsAt(event.clientX - rect.left, rect.width);
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Rating"
      aria-valuemin={0}
      aria-valuemax={10}
      aria-valuenow={stars}
      aria-valuetext={description}
      data-vaul-no-drag=""
      style={{ cursor: "pointer", touchAction: "pan-y", userSelect: "none" }}
      onKeyDown={(event) => {
        const keys: Record<string, number> = {
          ArrowLeft: stars - 1, ArrowDown: stars - 1, ArrowRight: stars + 1, ArrowUp: stars + 1,
          Home: 0, End: 10,
        };
        if (!(event.key in keys)) return;
        event.preventDefault();
        commit(Math.max(0, Math.min(10, keys[event.key])));
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, moved: false };
        preview(position(event));
      }}
      onPointerMove={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        drag.current.moved ||= Math.abs(event.clientX - drag.current.x) >= 6;
        preview(position(event));
      }}
      onPointerUp={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        commit(position(event), !drag.current.moved);
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        preview(null);
      }}
    >
      {children}
    </div>
  );
}

const StarStrip = Platform.OS === "web" ? WebStrip : NativeStrip;

export function RatingFilterPicker({ value, onChange, mode, onModeChange }: {
  value: RatingFilter;
  onChange: (filter: RatingFilter) => void;
  mode: RatingMode;
  onModeChange: (mode: RatingMode) => void;
}) {
  const { width } = useWindowDimensions();
  const [draft, setDraft] = useState<number | null>(null);
  const current = draft == null ? value : { stars: draft, mode };
  const stars = current?.stars ?? 0;
  const lastTick = useRef<number | null>(null);
  const preview = (next: number | null) => {
    if (next != null && next !== (lastTick.current ?? value?.stars ?? 0)) selectionFeedback();
    lastTick.current = next;
    setDraft(next);
  };
  const commit = (next: number, tap = false) => {
    if (tap && next === value?.stars) next = 0;
    if (next !== (lastTick.current ?? value?.stars ?? 0)) selectionFeedback();
    preview(null);
    if (next !== (value?.stars ?? 0) || !next) onChange(next ? { stars: next, mode } : null);
  };
  return (
    <View className="w-full max-w-[400px] self-center">
      <View className="h-14 flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1" accessible accessibilityLabel={spokenRating(current)}>
          <Text numberOfLines={1} className={`text-base font-semibold ${stars ? "text-amber-400" : "text-zinc-50"}`}>
            {ratingLabel(current)}
          </Text>
          <Text numberOfLines={1} className="text-[13px] text-zinc-400">{ratingDetail(current)}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear rating"
          aria-hidden={!value}
          disabled={!value}
          onPress={() => commit(0)}
          className="min-h-11 min-w-11 items-end justify-center"
          style={{ opacity: value ? 1 : 0 }}
        >
          <Text className="text-sm font-semibold text-red-400">Clear</Text>
        </Pressable>
      </View>
      <StarStrip stars={stars} description={spokenRating(current)} preview={preview} commit={commit}>
        <View pointerEvents="none" aria-hidden className="h-[52px] flex-row">
          {Array.from({ length: 10 }, (_, i) => (
            <View key={i} className="flex-1 items-center justify-center gap-0.5">
              <Ionicons
                name={i < stars ? "star" : "star-outline"}
                color={i < stars ? "#fbbf24" : mode === "above" ? "rgba(251,191,36,0.45)" : "#52525b"}
                size={width >= 720 ? 28 : width < 390 ? 22 : 24}
              />
              <Text className={`text-[11px] font-medium ${stars === i + 1 ? "text-zinc-50" : "text-zinc-400"}`}>
                {i + 1}
              </Text>
            </View>
          ))}
        </View>
      </StarStrip>
      <View className="min-h-11 flex-row items-center justify-between" style={{ opacity: stars === 10 ? 0.5 : 1 }}>
        <Text className="text-[15px] font-medium text-zinc-200">And above</Text>
        <Switch
          accessibilityLabel="And above"
          disabled={stars === 10}
          value={mode === "above"}
          thumbColor="#fafafa"
          {...(Platform.OS === "web" ? { activeThumbColor: "#fafafa" } : {})}
          trackColor={{ true: "#ef4444", false: "#52525b" }}
          onValueChange={(above) => onModeChange(above ? "above" : "exact")}
        />
      </View>
    </View>
  );
}
