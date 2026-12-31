import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import Animated, { Easing, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { SheetRouteFrame } from "@/components/Sheet";
import { SheetChrome } from "@/components/SheetChrome";
import { SheetCloseButton } from "@/components/SheetCloseButton";
import { SheetDepthContext, useSheetMetrics } from "@/components/sheetLayout";

export const EPISODE_PANEL_WIDTH = 600;
const EDGE = 16;
const OPEN = { duration: 240, easing: Easing.out(Easing.cubic) };
const CLOSE = { duration: 180, easing: Easing.in(Easing.quad) };

type FrameProps = { children: ReactNode; compactTitle: ReactNode; label: string; onClose: () => void };

const CLOSE_LABEL = "Close episode details";

function DesktopPanel({ children, compactTitle, label, onClose }: FrameProps) {
  const reduceMotion = useReducedMotion();
  const shown = useSharedValue(0);
  const panel = useRef<View>(null);
  const closing = useRef(false);
  const latest = useRef(onClose);
  latest.current = onClose;
  const finish = useCallback(() => latest.current(), []);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    shown.value = withTiming(0, { ...CLOSE, duration: reduceMotion ? 0 : CLOSE.duration }, (finished) => {
      if (finished) runOnJS(finish)();
    });
  }, [finish, reduceMotion, shown]);

  useEffect(() => {
    shown.value = withTiming(1, { ...OPEN, duration: reduceMotion ? 0 : OPEN.duration });
  }, [reduceMotion, shown]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    (panel.current as unknown as HTMLElement | null)?.focus?.({ preventScroll: true });
    // Whatever opened above this comes later in the page, and Escape is for that.
    const covered = () => Array.from(document.querySelectorAll('[aria-modal="true"]')).some((other) =>
      !!((panel.current as unknown as Node).compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING));
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !covered()) close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before?.isConnected) before.focus?.({ preventScroll: true });
    };
  }, [close]);

  const backdropStyle = useAnimatedStyle(() => ({ opacity: shown.value }));
  const panelStyle = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateX: (1 - shown.value) * 48 }],
  }));

  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdropStyle]}>
        <Pressable style={StyleSheet.absoluteFill} accessible={false} focusable={false} onPress={close} />
      </Animated.View>
      <Animated.View style={[styles.panel, panelStyle]}>
        <View
          ref={panel}
          role="dialog"
          aria-modal
          accessibilityLabel={label}
          tabIndex={-1}
          className="overlay-outline flex-1 bg-bg-base"
          style={styles.quiet}
        >
          <SheetChrome
            desktop
            route
            surface="#09090b"
            grabber={
              <>
                <View pointerEvents="none" className="absolute inset-0">{compactTitle}</View>
                <SheetCloseButton label={CLOSE_LABEL} placement="right" onPress={close} />
              </>
            }
          >
            {children}
          </SheetChrome>
        </View>
      </Animated.View>
    </View>
  );
}

/**
 * A drawer over Show Details, drawn inside its screen and not in a native modal. iOS presents one
 * modal per screen, so this leaves room for the watch dialogs and full-screen viewers above it,
 * and lets a person's page be pushed over both and come back to them as they were.
 */
export function EpisodeDrawerFrame({ depth, ...frame }: FrameProps & { depth: number }) {
  const { isDesktop } = useSheetMetrics();
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.above]}
      // On a phone-sized web page the drawer lives in <body>, and this must not lie over the page.
      pointerEvents={Platform.OS === "web" && !isDesktop ? "none" : "auto"}
      accessibilityViewIsModal
    >
      {isDesktop ? (
        <DesktopPanel {...frame} />
      ) : (
        <SheetDepthContext.Provider value={depth}>
          <SheetRouteFrame {...frame} closeLabel={CLOSE_LABEL} />
        </SheetDepthContext.Provider>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  above: { zIndex: 30 },
  backdrop: { backgroundColor: "rgba(0,0,0,0.6)" },
  panel: { position: "absolute", top: EDGE, bottom: EDGE, right: EDGE, left: EDGE, maxWidth: EPISODE_PANEL_WIDTH, marginLeft: "auto" },
  quiet: { outlineWidth: 0 },
});
