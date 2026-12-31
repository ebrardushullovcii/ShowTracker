import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { Easing, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

const OPEN_MS = 240;
const CLOSE_MS = 180;
/** Where the native modal does not say that it is up. */
const OPEN_FALLBACK_MS = 48;
/** A phone held sideways gets this long to turn its screen upright before the page underneath shows. */
const UPRIGHT_WAIT_MS = 400;

type Phase = "closed" | "opening" | "open" | "closing";

/** How a full-screen viewer comes and goes: the same way as the trailer over Show Details. */
export function useViewerPhase(sideways: boolean, onClosed: () => void) {
  const reduceMotion = useReducedMotion();
  const [phase, setPhase] = useState<Phase>("closed");
  const now = useRef<Phase>("closed");
  const opacity = useSharedValue(0);
  const scale = useSharedValue(0.96);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const upright = useRef(false);
  const latest = useRef({ sideways, onClosed });
  latest.current = { sideways, onClosed };

  const go = useCallback((next: Phase) => {
    now.current = next;
    setPhase(next);
  }, []);

  const opened = useCallback(() => {
    if (now.current === "opening") go("open");
  }, [go]);

  const finishClose = useCallback(() => {
    if (now.current !== "closing") return;
    go("closed");
    latest.current.onClosed();
  }, [go]);

  const fadeOut = useCallback(() => {
    clearTimeout(timer.current);
    upright.current = false;
    const timing = { duration: reduceMotion ? 0 : CLOSE_MS, easing: Easing.in(Easing.quad) };
    scale.value = withTiming(0.96, timing);
    opacity.value = withTiming(0, timing, (finished) => {
      if (finished) runOnJS(finishClose)();
    });
  }, [finishClose, opacity, reduceMotion, scale]);

  /** Everything closing takes except the way out, for a page that a finger pulls away. */
  const beginClose = useCallback(() => {
    if (now.current === "closed" || now.current === "closing") return false;
    clearTimeout(timer.current);
    go("closing");
    return true;
  }, [go]);

  const close = useCallback(() => {
    if (!beginClose()) return;
    if (latest.current.sideways && Platform.OS !== "web") {
      upright.current = true;
      timer.current = setTimeout(fadeOut, UPRIGHT_WAIT_MS);
    } else fadeOut();
  }, [beginClose, fadeOut]);

  useEffect(() => {
    if (phase === "closing" && !sideways && upright.current) fadeOut();
  }, [fadeOut, phase, sideways]);

  const fadeIn = useCallback(() => {
    if (now.current !== "opening") return;
    clearTimeout(timer.current);
    const timing = { duration: reduceMotion ? 0 : OPEN_MS, easing: Easing.out(Easing.cubic) };
    scale.value = withTiming(1, timing);
    opacity.value = withTiming(1, timing, (finished) => {
      if (finished) runOnJS(opened)();
    });
  }, [opacity, opened, reduceMotion, scale]);

  const open = useCallback(() => {
    if (now.current !== "closed") return;
    opacity.value = 0;
    scale.value = 0.96;
    go("opening");
    timer.current = setTimeout(fadeIn, Platform.OS === "web" ? 16 : OPEN_FALLBACK_MS);
  }, [fadeIn, go, opacity, scale]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ scale: scale.value }] }));
  return { phase, style, open, fadeIn, close, beginClose, finishClose };
}
