import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking, Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  Easing,
  FadeInDown,
  FadeOut,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Pulse } from "@/components/Pulse";
import { SwipeAway } from "@/components/trailers/SwipeAway";
import { TrailerPage, type TrailerPageActions } from "@/components/trailers/TrailerPage";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { useFillsScreen } from "@/hooks/use-fills-screen";
import { useTrailerSound } from "@/hooks/use-trailer-actions";
import { checkYoutubeEmbed, resolveTitleTrailerAlternates } from "@/lib/api/trailers";
import { getTrailerLayout } from "@/lib/trailers/layout";
import { youtubeSearchUrl, youtubeWatchUrl } from "@/lib/trailers/pick";
import type { TrailerFeedItem } from "@/lib/trailers/types";

const OPEN_MS = 260;
const CLOSE_MS = 180;
const OPEN_FALLBACK_MS = 48;
const UPRIGHT_WAIT_CAP_MS = 400;
const BAR_HEIGHT = 52;
const SIDEWAYS_UNDER = 500;
const IN_HAND = Platform.OS !== "web" || (typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);

function isInteractiveEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object" || !("tagName" in target)) return false;
  const el = target as HTMLElement;
  const tag = el.tagName?.toUpperCase();
  if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  const role = el.getAttribute?.("role");
  return role === "button" || role === "switch" || role === "link" || role === "slider";
}

type ViewerPhase = "closed" | "opening" | "open" | "closing";

function useAppActive() {
  const [active, setActive] = useState(AppState.currentState !== "background" && AppState.currentState !== "inactive");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => subscription.remove();
  }, []);
  return active;
}

/**
 * Full-screen trailer overlay launched directly from Show Details.
 * Reuses TrailerPage (including 2x hold-to-speed, ±10s double-tap, scrubbable
 * timeline, bare iOS player, landscape rotation and desktop fullscreen) while
 * keeping Details mounted underneath at its exact scroll position.
 */
export function TrailerViewer({
  visible,
  item,
  onlyThis = false,
  onClose,
}: {
  visible: boolean;
  item: TrailerFeedItem | null;
  /** This very video was asked for, so no other one stands in when it cannot be played. */
  onlyThis?: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const appActive = useAppActive();
  const reduceMotion = useReducedMotion();
  const windowDims = useWindowDimensions();
  const desktop = Platform.OS === "web" && windowDims.width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const sound = useTrailerSound();

  const [renderedItem, setRenderedItem] = useState<TrailerFeedItem | null>(item);
  const [phase, setPhase] = useState<ViewerPhase>("closed");
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [full, setFull] = useState(false);
  const [held, setHeld] = useState(false);
  const [pauseSignal, setPauseSignal] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const opacity = useSharedValue(0);
  const scale = useSharedValue(0.96);
  const zeroOffset = useSharedValue(0);
  const zeroBehind = useSharedValue(0);
  const chromeOpacity = useSharedValue(1);
  const phaseRef = useRef<ViewerPhase>("closed");
  const closingRef = useRef(false);
  const openAnimStartedRef = useRef(false);
  const openFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uprightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const setPhaseSync = useCallback((next: ViewerPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const markOpened = useCallback(() => {
    if (phaseRef.current === "opening") {
      setPhaseSync("open");
    }
  }, [setPhaseSync]);

  const mounted = phase !== "closed" && renderedItem !== null;
  const activeWidth = size?.width ?? windowDims.width;
  const activeHeight = size?.height ?? windowDims.height;
  const sideways = IN_HAND && mounted && activeWidth > activeHeight && activeHeight < SIDEWAYS_UNDER;
  const sidewaysRef = useRef(sideways);
  sidewaysRef.current = sideways;
  const allowRotation = phase === "opening" || phase === "open";
  useFillsScreen({ turns: allowRotation, fills: allowRotation && sideways });

  // Fade top chrome cleanly away while holding for 2x speed.
  useEffect(() => {
    chromeOpacity.value = withTiming(held ? 0 : 1, { duration: 160 });
  }, [chromeOpacity, held]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  const finishClose = useCallback(() => {
    if (phaseRef.current !== "closing") return;
    closingRef.current = false;
    openAnimStartedRef.current = false;
    setPhaseSync("closed");
    setSize(null);
    setFull(false);
    setHeld(false);
    setNotice(null);
    onCloseRef.current();
  }, [setPhaseSync]);

  const runCloseFade = useCallback(() => {
    if (uprightTimerRef.current) {
      clearTimeout(uprightTimerRef.current);
      uprightTimerRef.current = null;
    }
    const duration = reduceMotion ? 0 : CLOSE_MS;
    if (duration === 0) {
      opacity.value = 0;
      scale.value = 0.96;
      finishClose();
      return;
    }
    scale.value = withTiming(0.96, { duration, easing: Easing.in(Easing.quad) });
    opacity.value = withTiming(0, { duration, easing: Easing.in(Easing.quad) }, (finished) => {
      if (finished) runOnJS(finishClose)();
    });
  }, [finishClose, opacity, reduceMotion, scale]);

  /** Everything closing takes except the way out. False when it is closed or closing already. */
  const beginClose = useCallback(() => {
    if (closingRef.current || phaseRef.current === "closed") return false;
    if (openFallbackTimerRef.current) {
      clearTimeout(openFallbackTimerRef.current);
      openFallbackTimerRef.current = null;
    }
    closingRef.current = true;
    openAnimStartedRef.current = false;
    setHeld(false);
    if (Platform.OS === "web" && typeof document !== "undefined" && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    setFull(false);
    setPhaseSync("closing");
    return true;
  }, [setPhaseSync]);

  const requestClose = useCallback(() => {
    if (!beginClose()) return;
    // If closing while held sideways on a phone, release rotation first and give
    // iOS a brief window to return upright before fading back into portrait Details.
    if (sidewaysRef.current && Platform.OS !== "web") {
      uprightTimerRef.current = setTimeout(runCloseFade, UPRIGHT_WAIT_CAP_MS);
    } else {
      runCloseFade();
    }
  }, [beginClose, runCloseFade]);

  // Once a sideways phone finishes rotating back to portrait during close, fade immediately.
  useEffect(() => {
    if (phase === "closing" && !sideways && uprightTimerRef.current) {
      runCloseFade();
    }
  }, [phase, runCloseFade, sideways]);

  const startOpenAnimation = useCallback(() => {
    if (phaseRef.current !== "opening" || openAnimStartedRef.current) return;
    openAnimStartedRef.current = true;
    if (openFallbackTimerRef.current) {
      clearTimeout(openFallbackTimerRef.current);
      openFallbackTimerRef.current = null;
    }
    const duration = reduceMotion ? 0 : OPEN_MS;
    if (duration === 0) {
      opacity.value = 1;
      scale.value = 1;
      setPhaseSync("open");
      return;
    }
    scale.value = withTiming(1, { duration, easing: Easing.out(Easing.cubic) });
    opacity.value = withTiming(1, { duration, easing: Easing.out(Easing.cubic) }, (finished) => {
      if (finished) runOnJS(markOpened)();
    });
  }, [markOpened, opacity, reduceMotion, scale, setPhaseSync]);

  // Open only from a truly closed state so rotation or Details re-renders while
  // closing can never restart the viewer.
  useEffect(() => {
    if (visible && item) {
      if (phaseRef.current === "closed") {
        if (uprightTimerRef.current) {
          clearTimeout(uprightTimerRef.current);
          uprightTimerRef.current = null;
        }
        closingRef.current = false;
        openAnimStartedRef.current = false;
        setRenderedItem(item);
        setFull(false);
        setHeld(false);
        setNotice(null);
        opacity.value = reduceMotion ? 1 : 0;
        scale.value = reduceMotion ? 1 : 0.96;
        setPhaseSync("opening");
      } else if (phaseRef.current === "opening" || phaseRef.current === "open") {
        setRenderedItem(item);
      }
    } else if (!visible && (phaseRef.current === "opening" || phaseRef.current === "open")) {
      requestClose();
    }
  }, [item, opacity, reduceMotion, requestClose, scale, setPhaseSync, visible]);

  // On native, Modal's onShow triggers startOpenAnimation once the native modal
  // is attached so the full 260ms fade is visible; web (and environments where
  // onShow does not fire) fall back after one frame.
  useEffect(() => {
    if (phase !== "opening") return;
    if (reduceMotion) {
      startOpenAnimation();
      return;
    }
    if (Platform.OS === "web") {
      if (typeof requestAnimationFrame === "function") {
        const raf = requestAnimationFrame(() => startOpenAnimation());
        return () => cancelAnimationFrame(raf);
      }
      openFallbackTimerRef.current = setTimeout(startOpenAnimation, 16);
      return () => {
        if (openFallbackTimerRef.current) {
          clearTimeout(openFallbackTimerRef.current);
          openFallbackTimerRef.current = null;
        }
      };
    }
    openFallbackTimerRef.current = setTimeout(startOpenAnimation, OPEN_FALLBACK_MS);
    return () => {
      if (openFallbackTimerRef.current) {
        clearTimeout(openFallbackTimerRef.current);
        openFallbackTimerRef.current = null;
      }
    };
  }, [phase, reduceMotion, startOpenAnimation]);

  useEffect(() => () => {
    if (uprightTimerRef.current) clearTimeout(uprightTimerRef.current);
    if (openFallbackTimerRef.current) clearTimeout(openFallbackTimerRef.current);
  }, []);

  // Sole capture-phase web keyboard handler: Escape leaves fullscreen first, then
  // closes only the trailer overlay (never dismissing Details underneath). Space
  // toggles pause unless an interactive control (Close/Sound) has keyboard focus.
  useEffect(() => {
    if (Platform.OS !== "web" || !mounted) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (full || (typeof document !== "undefined" && document.fullscreenElement)) {
          if (typeof document !== "undefined" && document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
          }
          setFull(false);
        } else {
          requestClose();
        }
      } else if ((event.key === " " || event.code === "Space") && !isInteractiveEventTarget(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setPauseSignal((count) => count + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [full, mounted, requestClose]);

  const openOutside = useCallback((url: string) => {
    if (Platform.OS === "web") window.open(url, "_blank", "noopener,noreferrer");
    else void Linking.openURL(url).catch(() => setNotice("Couldn't open YouTube."));
  }, []);

  const { blocked: soundBlocked, toggle: toggleSound } = sound;
  const actions = useMemo<TrailerPageActions>(
    () => ({
      like: () => {},
      save: () => {},
      open: () => {},
      youtube: (_item, video) => openOutside(youtubeWatchUrl(video.key)),
      search: (target) => openOutside(onlyThis
        ? `https://www.youtube.com/results?search_query=${encodeURIComponent(`${target.show.title} ${target.videos[0]?.name ?? ""}`.trim())}`
        : youtubeSearchUrl(target.show.title)),
      isGone: async (video) => (await checkYoutubeEmbed(video.key)) === "gone",
      soundBlocked,
      toggleSound,
      alternates: async (target, tried) => (onlyThis ? [] : resolveTitleTrailerAlternates(target.show, tried)),
      details: async () => null,
    }),
    [onlyThis, openOutside, soundBlocked, toggleSound],
  );

  const layout = useMemo(
    () =>
      getTrailerLayout({
        width: activeWidth,
        height: activeHeight,
        top: insets.top + BAR_HEIGHT,
        bottom: Math.max(insets.bottom, desktop ? 24 : 16),
        sideways,
      }),
    [activeHeight, activeWidth, desktop, insets.bottom, insets.top, sideways],
  );

  const containerStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));
  const topChromeStyle = useAnimatedStyle(() => ({
    opacity: chromeOpacity.value,
  }));

  if (!mounted || !renderedItem) return null;

  // Delay WebView creation until the 220ms fade-in completes so opening stays 60fps,
  // and keep it mounted (paused & muted) through the 180ms close fade so the last
  // video frame and timeline never flash black while fading out.
  const preloadPlayer = phase === "open" || phase === "closing";
  const isPlaying = phase === "open" && appActive;
  const compact = activeWidth < 640;

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={["portrait", "landscape-left", "landscape-right"]}
      onShow={startOpenAnimation}
      onRequestClose={Platform.OS === "web" ? undefined : requestClose}
    >
      <GestureHandlerRootView style={styles.root}>
        <Animated.View
          style={[styles.backdrop, containerStyle]}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            if (width > 0 && height > 0) {
              setSize((current) =>
                current && current.width === width && current.height === height ? current : { width, height },
              );
            }
          }}
        >
          <SwipeAway
            enabled={phase === "open" && !held}
            sideways={sideways}
            width={activeWidth}
            height={activeHeight}
            closesItself={sideways}
            onLeave={sideways ? requestClose : beginClose}
            onGone={finishClose}
            onEscape={requestClose}
          >
            {sideways && Platform.OS === "android" ? <StatusBar hidden animated /> : null}

            <TrailerPage
              key={renderedItem.key}
              item={renderedItem}
              layout={layout}
              place={0}
              offset={zeroOffset}
              behind={zeroBehind}
              opening={false}
              landed
              active={isPlaying}
              preload={preloadPlayer}
              muted={sound.muted || phase === "closing"}
              liked={false}
              canExpand={desktop}
              full={full}
              onFullChange={setFull}
              onHoldChange={setHeld}
              pauseSignal={pauseSignal}
              actions={actions}
              onClose={requestClose}
              clip={onlyThis}
            />

            {full || sideways ? null : (
              <Animated.View pointerEvents="box-none" style={[styles.topChrome, topChromeStyle]}>
                <LinearGradient
                  pointerEvents="none"
                  colors={["#000000d9", "#00000080", "#00000000"]}
                  locations={[0, 0.55, 1]}
                  style={{ position: "absolute", top: 0, left: 0, right: 0, height: insets.top + BAR_HEIGHT + 16 }}
                />
                <View
                  pointerEvents="box-none"
                  style={{
                    position: "absolute",
                    top: insets.top,
                    left: 0,
                    right: 0,
                    height: BAR_HEIGHT,
                    paddingHorizontal: 10,
                  }}
                  className="flex-row items-center justify-between"
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={onlyThis ? "Close video" : "Close trailer"}
                    onPress={requestClose}
                    hitSlop={8}
                    className="h-11 min-w-[44px] flex-row items-center justify-center rounded-full bg-black/45 px-2.5 active:opacity-60"
                  >
                    <Ionicons name="close" size={24} color="#fafafa" />
                  </Pressable>

                  <Pressable
                    accessibilityRole="switch"
                    accessibilityLabel={sound.muted ? "Turn trailer sound on" : "Turn trailer sound off"}
                    accessibilityState={{ checked: !sound.muted }}
                    onPress={sound.toggle}
                    hitSlop={8}
                    className="h-11 min-w-[44px] flex-row items-center justify-center gap-1.5 rounded-full bg-black/45 px-3 active:opacity-60"
                  >
                    <Ionicons name={sound.muted ? "volume-mute" : "volume-high"} size={21} color="#fafafa" />
                    {!compact && sound.muted ? (
                      <Text maxFontSizeMultiplier={1.15} className="text-[14px] font-label text-white">
                        Sound off
                      </Text>
                    ) : null}
                  </Pressable>
                </View>
              </Animated.View>
            )}

            {notice ? (
              <Animated.View
                pointerEvents="none"
                accessibilityLiveRegion="polite"
                entering={FadeInDown.duration(180)}
                exiting={FadeOut.duration(160)}
                style={{ position: "absolute", left: 0, right: 0, bottom: Math.max(insets.bottom, 20) + 16 }}
                className="items-center px-6"
              >
                <View className="rounded-2xl bg-bg-elevated px-4 py-3">
                  <Text className="text-center text-[14px] font-label text-white">{notice}</Text>
                </View>
              </Animated.View>
            ) : null}
          </SwipeAway>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: { flex: 1 },
  topChrome: { ...StyleSheet.absoluteFillObject },
  room: { flexShrink: 0, overflow: "hidden" },
});

const REVEAL = { duration: 180, easing: Easing.out(Easing.cubic) };
/** The gap between the buttons of the hero, which goes with this one. */
const HERO_GAP = 8;

/**
 * Hero action button that opens TrailerViewer on Show Details. A placeholder of
 * the same size keeps its spot while the trailer is looked up, then turns into
 * the button, or closes up when there is no trailer.
 */
export function DetailTrailerButton({
  status,
  isDesktop,
  screenWidth,
  onPress,
}: {
  status: "idle" | "loading" | "ready" | "none";
  isDesktop: boolean;
  screenWidth: number;
  onPress: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const ready = status === "ready";
  const gone = status === "idle" || status === "none";
  const [placeholder, setPlaceholder] = useState(!ready);
  const [closed, setClosed] = useState(gone);
  const shown = useSharedValue(ready ? 1 : 0);
  const room = useSharedValue(gone ? 0 : 1);
  const naturalWidth = useSharedValue(0);

  useEffect(() => {
    const duration = reduceMotion ? 0 : REVEAL.duration;
    shown.value = ready ? withTiming(1, { ...REVEAL, duration }) : 0;
    room.value = gone ? withTiming(0, { ...REVEAL, duration }) : 1;
    if (!gone) setClosed(false);
    if (!ready && !gone) setPlaceholder(true);
    if (!ready && !gone) return;
    const timer = setTimeout(() => {
      setPlaceholder(false);
      setClosed(gone);
    }, duration);
    return () => clearTimeout(timer);
  }, [gone, ready, reduceMotion, room, shown]);

  const roomStyle = useAnimatedStyle(() =>
    room.value >= 1 || naturalWidth.value === 0
      ? { opacity: 1, width: "auto" as const, marginRight: 0 }
      : { opacity: room.value, width: naturalWidth.value * room.value, marginRight: -HERO_GAP * (1 - room.value) },
  );
  const buttonStyle = useAnimatedStyle(() => ({ opacity: shown.value }));
  const placeholderStyle = useAnimatedStyle(() => ({ opacity: 1 - shown.value }));

  if (gone && closed) return null;

  const iconOnly = !isDesktop && screenWidth < 360;
  const label = isDesktop ? "Watch trailer" : "Trailer";

  return (
    <Animated.View style={[styles.room, roomStyle]}>
      <View
        className="shrink-0 self-start"
        onLayout={(event) => {
          // Closing up squeezes it. The size to start from is the one before that.
          if (!gone) naturalWidth.value = event.nativeEvent.layout.width;
        }}
      >
        <Animated.View
          pointerEvents={ready ? "auto" : "none"}
          accessibilityElementsHidden={!ready}
          importantForAccessibility={ready ? "auto" : "no-hide-descendants"}
          aria-hidden={!ready}
          style={buttonStyle}
        >
          <Pressable
            onPress={onPress}
            disabled={!ready}
            accessibilityRole="button"
            accessibilityLabel="Watch trailer"
            className={
              iconOnly
                ? "h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/[0.12] bg-bg-elevated"
                : "min-h-11 shrink-0 flex-row items-center justify-center gap-2 rounded-full border border-white/[0.12] bg-bg-elevated px-4 py-2"
            }
            style={({ pressed }) => ({
              opacity: pressed ? 0.84 : 1,
              transform: [{ scale: pressed ? 0.97 : 1 }],
            })}
          >
            <Ionicons
              name="play"
              size={iconOnly ? 17 : 15}
              color="#fff"
              style={iconOnly ? { marginLeft: 2 } : undefined}
            />
            {iconOnly ? null : (
              <Text numberOfLines={1} className="text-[15px] font-semibold text-zinc-50">
                {label}
              </Text>
            )}
          </Pressable>
        </Animated.View>
        {placeholder ? (
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, placeholderStyle]}>
            <Pulse className="flex-1 flex-row items-center justify-center gap-2 rounded-full border border-white/[0.12] bg-bg-elevated px-4">
              <View className="h-3.5 w-3.5 rounded-full bg-white/15" />
              {iconOnly ? null : <View className="h-3 flex-1 rounded-full bg-white/15" />}
            </Pulse>
          </Animated.View>
        ) : null}
      </View>
    </Animated.View>
  );
}
