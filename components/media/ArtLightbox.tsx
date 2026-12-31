import { Ionicons } from "@expo/vector-icons";
import { useEffect, useRef } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { ArtPicture, LOGO_GREY, LogoCard } from "@/components/media/ArtPicture";
import { fitInside } from "@/lib/media/layout";
import { artCaption, smallUrl } from "@/lib/media/select";
import type { ArtImage } from "@/lib/media/types";
import { createWheelReader } from "@/lib/media/wheel";

const BAR = 64;
const CAPTION = 44;
const STRIP = 68;
const THUMB = 48;
const THUMB_GAP = 6;
const STRIP_PADDING = 16;
const SIDE = 76;
const FILMSTRIP_FROM = 1024;
const SWIPE = 50;

const thumbWidth = (item: ArtImage) => (item.kind === "logo" ? 72 : item.kind === "poster" || item.kind === "season" ? 32 : 84);
// Scrolling sideways past the end would take the browser back a page.
const KEEP_BACK = { overscrollBehaviorX: "contain" } as unknown as ViewStyle;

/** The desktop viewer: one picture at a time, sideways, with all of them along the bottom. */
export function ArtLightbox({
  items,
  index,
  width,
  height,
  onIndex,
  onClose,
}: {
  items: ArtImage[];
  index: number;
  width: number;
  height: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const root = useRef<View>(null);
  const strip = useRef<ScrollView>(null);
  const step = useRef<(to: "back" | "on" | "first" | "last") => void>(() => {});
  step.current = (to) => {
    const next = to === "first" ? 0 : to === "last" ? items.length - 1 : index + (to === "on" ? 1 : -1);
    if (next >= 0 && next < items.length && next !== index) onIndex(next);
  };

  useEffect(() => {
    const keys: Record<string, "back" | "on" | "first" | "last"> = { ArrowLeft: "back", ArrowRight: "on", Home: "first", End: "last" };
    const onKey = (event: KeyboardEvent) => {
      const to = keys[event.key];
      if (!to || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      step.current(to);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    const node = root.current as unknown as HTMLElement | null;
    if (!node) return;
    const read = createWheelReader();
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const film = strip.current?.getScrollableNode?.() as HTMLElement | undefined;
      if (film?.contains(event.target as Node) && film.scrollWidth > film.clientWidth && Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
      const way = read(event.deltaX * unit, event.deltaY * unit, Date.now());
      if (way) step.current(way > 0 ? "on" : "back");
    };
    // A tablet in a browser has no arrow keys.
    let from: { x: number; y: number } | null = null;
    const onTouchStart = (event: TouchEvent) => {
      const film = strip.current?.getScrollableNode?.() as HTMLElement | undefined;
      const touch = event.touches[0];
      from = event.touches.length === 1 && !film?.contains(event.target as Node) ? { x: touch.clientX, y: touch.clientY } : null;
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (!from) return;
      const x = event.changedTouches[0].clientX - from.x;
      const y = event.changedTouches[0].clientY - from.y;
      from = null;
      if (Math.abs(x) < SWIPE || Math.abs(x) < Math.abs(y) * 1.5) return;
      // Not a click on what is under the finger as well.
      event.preventDefault();
      step.current(x < 0 ? "on" : "back");
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    node.addEventListener("touchstart", onTouchStart, { passive: true });
    node.addEventListener("touchend", onTouchEnd, { passive: false });
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("touchstart", onTouchStart);
      node.removeEventListener("touchend", onTouchEnd);
    };
  }, []);

  const filmstrip = width >= FILMSTRIP_FROM && items.length > 1;
  const shown = useRef(false);
  useEffect(() => {
    if (!filmstrip) return;
    const before = items.slice(0, index).reduce((sum, item) => sum + thumbWidth(item) + THUMB_GAP, STRIP_PADDING);
    strip.current?.scrollTo({ x: Math.max(0, before + thumbWidth(items[index]) / 2 - width / 2), animated: shown.current });
    shown.current = true;
  }, [filmstrip, index, items, width]);

  const stage = {
    left: width >= 640 ? SIDE : 12,
    top: BAR,
    width: width - (width >= 640 ? SIDE : 12) * 2,
    height: Math.max(80, height - BAR - CAPTION - (filmstrip ? STRIP : 12)),
  };
  // The ones beside it are there already, and see-through, so they are loaded by the time they are wanted.
  const near = [index, index + 1, index - 1].filter((at) => at >= 0 && at < items.length);

  return (
    <View ref={root} style={[StyleSheet.absoluteFill, styles.root, KEEP_BACK]}>
      <Pressable aria-hidden focusable={false} tabIndex={-1} onPress={onClose} style={[StyleSheet.absoluteFill, { cursor: "auto" }]} />

      {near.map((at) => {
        const item = items[at];
        const logo = item.kind === "logo";
        const box = fitInside(logo ? 16 / 9 : item.aspect, logo ? Math.min(stage.width, 720) : stage.width, stage.height);
        return (
          <View
            key={item.id}
            accessible={at === index}
            accessibilityRole="image"
            accessibilityLabel={artCaption(item)}
            aria-hidden={at !== index}
            pointerEvents={at === index ? "auto" : "none"}
            style={{
              position: "absolute",
              left: stage.left + (stage.width - box.width) / 2,
              top: stage.top + (stage.height - box.height) / 2,
              ...box,
              overflow: "hidden",
              borderRadius: logo ? 20 : 10,
              opacity: at === index ? 1 : 0,
            }}
          >
            {logo ? <LogoCard item={item} {...box} desktop active={at === index} /> : <ArtPicture item={item} {...box} desktop active={at === index} />}
          </View>
        );
      })}

      {(["back", "on"] as const).map((way) => {
        const disabled = way === "back" ? index === 0 : index === items.length - 1;
        return items.length > 1 ? (
          <Pressable
            key={way}
            accessibilityRole="button"
            accessibilityLabel={way === "back" ? "Previous image" : "Next image"}
            disabled={disabled}
            onPress={() => step.current(way)}
            className={`h-11 w-11 items-center justify-center rounded-full border border-white/[0.18] bg-zinc-900/80 hover:bg-zinc-800 ${disabled ? "opacity-25" : ""}`}
            style={{ position: "absolute", top: stage.top + stage.height / 2 - 22, [way === "back" ? "left" : "right"]: 16 }}
          >
            <Ionicons name={way === "back" ? "chevron-back" : "chevron-forward"} size={22} color="#fafafa" />
          </Pressable>
        ) : null;
      })}

      <View pointerEvents="none" style={[styles.caption, { top: stage.top + stage.height }]}>
        <Text numberOfLines={1} className="text-[13px] font-label text-zinc-300">{artCaption(items[index])}</Text>
      </View>

      {filmstrip ? (
        <View style={styles.strip}>
          <ScrollView
            ref={strip}
            horizontal
            showsHorizontalScrollIndicator={false}
            style={KEEP_BACK}
            contentContainerStyle={styles.film}
          >
            {items.map((item, at) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={`${item.label}, ${at + 1} of ${items.length}`}
                accessibilityState={{ selected: at === index }}
                onPress={() => onIndex(at)}
                className={at === index ? "" : "opacity-50 hover:opacity-90"}
                style={[styles.thumb, { width: thumbWidth(item), borderColor: at === index ? "#ef4444" : "transparent" }, item.kind === "logo" ? { backgroundColor: LOGO_GREY } : null]}
              >
                <Image
                  accessible={false}
                  source={{ uri: smallUrl(item) }}
                  resizeMode={item.kind === "logo" ? "contain" : "cover"}
                  style={item.kind === "logo" ? styles.logo : StyleSheet.absoluteFill}
                />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: "#060608" },
  caption: { position: "absolute", left: 0, right: 0, height: CAPTION, alignItems: "center", justifyContent: "center" },
  strip: {
    position: "absolute", left: 0, right: 0, bottom: 0, height: STRIP,
    borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.08)", backgroundColor: "rgba(9,9,11,0.88)",
  },
  film: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: THUMB_GAP, paddingHorizontal: STRIP_PADDING },
  thumb: { height: THUMB, overflow: "hidden", borderRadius: 7, borderWidth: 2, backgroundColor: "#18181b" },
  logo: { position: "absolute", top: 6, bottom: 6, left: 6, right: 6 },
});
