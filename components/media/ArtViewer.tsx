import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArtLightbox } from "@/components/media/ArtLightbox";
import { ArtPager } from "@/components/media/ArtPager";
import { SwipeAway } from "@/components/trailers/SwipeAway";
import { useFillsScreen } from "@/hooks/use-fills-screen";
import { useViewerPhase } from "@/hooks/use-viewer-phase";
import { artCaption } from "@/lib/media/select";
import type { ArtImage } from "@/lib/media/types";

/** Every picture of the list that was open, and the one that was tapped. */
export type ArtSession = { items: ArtImage[]; index: number; origin?: unknown };

const BAR = 52;
const SIDEWAYS_UNDER = 500;
const PHONE_UNDER = 768;
const TOUCH = Platform.OS === "web" && typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

/** Full-screen artwork over Show Details: up and down on a phone, sideways on a desktop. */
export function ArtViewer({ session, onClose }: { session: ArtSession | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const [shown, setShown] = useState<ArtSession | null>(null);
  const [index, setIndex] = useState(0);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [hud, setHud] = useState(true);
  const [held, setHeld] = useState(false);

  const width = size?.width ?? screen.width;
  const height = size?.height ?? screen.height;
  // The shorter side, so a phone turned sideways stays a phone.
  const phone = Platform.OS !== "web" || (TOUCH && Math.min(screen.width, screen.height) < PHONE_UNDER);
  const sideways = phone && !!shown && width > height && height < SIDEWAYS_UNDER;

  const origin = useRef<unknown>(null);
  const handleClosed = useCallback(() => {
    setShown(null);
    setSize(null);
    onClose();
    if (Platform.OS !== "web") return;
    const element = origin.current as HTMLElement | null;
    // After the modal has given the focus back to wherever it came from.
    setTimeout(() => element?.isConnected && element.focus?.({ preventScroll: true }), 0);
  }, [onClose]);
  const { phase, style, open, fadeIn, close, beginClose, finishClose } = useViewerPhase(sideways, handleClosed);

  useEffect(() => {
    if (session) {
      origin.current = session.origin ?? null;
      setShown(session);
      setIndex(session.index);
      setHud(true);
      setHeld(false);
      open();
    } else close();
  }, [close, open, session]);

  const upright = phase === "opening" || phase === "open";
  useFillsScreen({ turns: upright, fills: upright && sideways });

  const visible = !!shown && phase !== "closed";
  useEffect(() => {
    if (Platform.OS !== "web" || !visible) return;
    // Before anything underneath hears of it: Details stays open.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close, visible]);

  const chrome = useSharedValue(1);
  // Zoomed in there is only the picture. The controls are back as soon as it is whole again.
  const hudShown = !phone || (hud && !held);
  useEffect(() => {
    chrome.value = withTiming(hudShown ? 1 : 0, { duration: 160 });
  }, [chrome, hudShown]);
  const chromeStyle = useAnimatedStyle(() => ({ opacity: chrome.value }));
  const heldNow = useRef(held);
  heldNow.current = held;
  const toggleHud = useCallback(() => {
    if (!heldNow.current) setHud((on) => !on);
  }, []);

  if (!visible) return null;
  const item = shown.items[Math.min(index, shown.items.length - 1)];
  const side = Math.max(12, insets.left, insets.right);
  const top = sideways ? 8 : insets.top;
  const bottom = Math.max(insets.bottom, 16);

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={["portrait", "landscape-left", "landscape-right"]}
      onShow={fadeIn}
      onRequestClose={Platform.OS === "web" ? undefined : close}
    >
      <GestureHandlerRootView style={styles.fill}>
        <Animated.View
          style={[styles.fill, style]}
          onLayout={(event) => {
            const { width: w, height: h } = event.nativeEvent.layout;
            if (w > 0 && h > 0) setSize((now) => (now?.width === w && now.height === h ? now : { width: w, height: h }));
          }}
        >
          <SwipeAway
            enabled={phase === "open" && !held}
            sideways={sideways}
            width={width}
            height={height}
            closesItself={false}
            allowDown={false}
            onLeave={beginClose}
            onGone={finishClose}
            onEscape={close}
          >
            {sideways && Platform.OS === "android" ? <StatusBar hidden animated /> : null}
            {phone ? (
              <ArtPager
                // A browser goes back to the first page when all of them change size. A new list starts on this one.
                key={Platform.OS === "web" ? `${width}x${height}` : "pager"}
                items={shown.items}
                index={index}
                width={width}
                height={height}
                margin={sideways ? 0 : Math.max(insets.top, insets.bottom) + BAR}
                held={held}
                onHold={setHeld}
                onIndex={setIndex}
                onTap={toggleHud}
              />
            ) : (
              <ArtLightbox items={shown.items} index={index} width={width} height={height} onIndex={setIndex} onClose={close} />
            )}

            <Animated.View pointerEvents={hudShown ? "box-none" : "none"} style={[StyleSheet.absoluteFill, chromeStyle]}>
              {phone ? (
                <LinearGradient pointerEvents="none" colors={["#000000b8", "#00000000"]} style={[styles.scrim, { top: 0, height: top + BAR + 24 }]} />
              ) : null}
              <View pointerEvents="box-none" style={[styles.bar, { top, left: side, right: side }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Close image viewer"
                  onPress={close}
                  hitSlop={8}
                  className="h-11 w-11 items-center justify-center rounded-full border border-white/[0.18] bg-zinc-900/70 hover:bg-zinc-800 active:opacity-60"
                >
                  <Ionicons name="close" size={24} color="#fafafa" />
                </Pressable>
                <View
                  pointerEvents="none"
                  accessible
                  accessibilityLabel={`Image ${index + 1} of ${shown.items.length}`}
                  className="rounded-full border border-white/[0.16] bg-zinc-900/70 px-3 py-1.5"
                >
                  <Text maxFontSizeMultiplier={1.3} className="text-[13px] font-title text-white" style={{ fontVariant: ["tabular-nums"] }}>
                    {index + 1} / {shown.items.length}
                  </Text>
                </View>
              </View>
              {phone ? (
                <LinearGradient
                  pointerEvents="none"
                  colors={["#00000000", "#000000cc"]}
                  style={[styles.scrim, { bottom: 0, paddingTop: 32, paddingBottom: bottom, paddingHorizontal: Math.max(16, side) }]}
                >
                  <Text maxFontSizeMultiplier={1.3} numberOfLines={1} className="text-center text-[13px] font-label text-white">
                    {artCaption(item)}
                  </Text>
                </LinearGradient>
              ) : null}
            </Animated.View>
          </SwipeAway>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scrim: { position: "absolute", left: 0, right: 0 },
  bar: { position: "absolute", height: BAR, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
});
