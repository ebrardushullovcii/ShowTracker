import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
} from "react-native";
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
  type NativeGesture,
  type PanGesture,
} from "react-native-gesture-handler";
import { SheetChrome, useSheetScroll } from "./SheetChrome";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import Animated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import {
  SHEET_CORNER_RADIUS,
  SheetDepthContext,
  useSheetMetrics,
  type SheetProps,
  type SheetRouteFrameProps,
  type SheetSize,
} from "@/components/sheetLayout";

export { SHEET_CORNER_RADIUS } from "@/components/sheetLayout";
export type { SheetProps, SheetRouteFrameProps, SheetSize } from "@/components/sheetLayout";

const DISMISS_DISTANCE = 110;
const DISMISS_VELOCITY = 900;
const OPEN_TIMING = { duration: 300, easing: Easing.out(Easing.cubic) };
const CLOSE_TIMING = { duration: 220, easing: Easing.in(Easing.quad) };
const SETTLE_SPRING = { damping: 30, stiffness: 320, overshootClamping: true };

type SheetGestureState = {
  scrollGesture: NativeGesture;
  scrollY: SharedValue<number>;
  touchingScroll: SharedValue<boolean>;
  /** Vertical extent of the sheet's scroll view inside the sheet frame. */
  scrollTop: SharedValue<number>;
  scrollBottom: SharedValue<number>;
  frameRef: RefObject<View | null>;
  translateY: SharedValue<number>;
  /** Set when only the grabber and SheetDragHandle regions drag the sheet. */
  handlePan: PanGesture | null;
};

const SheetGestureContext = createContext<SheetGestureState | null>(null);
const SheetDismissContext = createContext<(() => void) | null>(null);

/** Close action for buttons inside a sheet: animates the sheet out before `fallback` runs. */
export function useSheetDismiss(fallback: () => void) {
  return useContext(SheetDismissContext) ?? fallback;
}

/**
 * Scroll view that hands a downward drag to the sheet once its content is at the top,
 * so a sheet closes the same way a native iOS sheet does.
 */
export const SheetScrollView = forwardRef<ScrollView, ScrollViewProps>(function SheetScrollView(
  { onScroll, onLayout, scrollEventThrottle, ...props },
  forwardedRef,
) {
  const sheet = useContext(SheetGestureContext);
  const scrollRef = useRef<ScrollView>(null);
  useImperativeHandle(forwardedRef, () => scrollRef.current as ScrollView);

  const { height, content } = useSheetScroll(props);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (sheet) {
        const y = event.nativeEvent.contentOffset.y;
        sheet.scrollY.value = y;
        // While the sheet is being dragged down, keep the content pinned to the top.
        if (sheet.touchingScroll.value && sheet.translateY.value > 0 && y > 0) {
          scrollRef.current?.scrollTo({ y: 0, animated: false });
        }
      }
      onScroll?.(event);
    },
    [onScroll, sheet],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const frame = sheet?.frameRef.current;
      const host = scrollRef.current?.getNativeScrollRef();
      if (sheet && frame && host) {
        host.measureLayout(frame, (_x, y, _width, height) => {
          sheet.scrollTop.value = y;
          sheet.scrollBottom.value = y + height;
        });
      }
      onLayout?.(event);
    },
    [onLayout, sheet],
  );

  const scrollView = (
    <ScrollView
      ref={scrollRef}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      {...props}
      {...content}
      scrollIndicatorInsets={height ? { ...props.scrollIndicatorInsets, top: height } : props.scrollIndicatorInsets}
      onLayout={handleLayout}
      bounces={sheet ? false : props.bounces}
      overScrollMode={sheet ? "never" : props.overScrollMode}
      onScroll={handleScroll}
      scrollEventThrottle={scrollEventThrottle ?? 16}
    />
  );

  return sheet ? <GestureDetector gesture={sheet.scrollGesture}>{scrollView}</GestureDetector> : scrollView;
});

function useKeyboardVisible(enabled: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvent, () => setVisible(true));
    const hide = Keyboard.addListener(hideEvent, () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [enabled]);
  return enabled && visible;
}

/** Region that drags the sheet when its content handles its own scrolling (for example a WebView). */
export function SheetDragHandle({ children }: { children: ReactNode }) {
  const sheet = useContext(SheetGestureContext);
  if (!sheet?.handlePan) return <>{children}</>;
  return (
    <GestureDetector gesture={sheet.handlePan}>
      <View>{children}</View>
    </GestureDetector>
  );
}

function SheetGrabber({ closeLabel, compactTitle, onClose }: { closeLabel?: string; compactTitle?: ReactNode; onClose: () => void }) {
  if (!closeLabel) {
    return (
      <View className="items-center pb-1 pt-2.5" accessible={false} importantForAccessibility="no-hide-descendants">
        <View className="h-[5px] w-10 rounded-full bg-white/25" />
      </View>
    );
  }
  return (
    <View className="h-14 items-center pt-1.5" pointerEvents="box-none">
      <View pointerEvents="auto" style={StyleSheet.absoluteFill} />
      <View pointerEvents="none" className="absolute inset-x-0 bottom-0 top-2">{compactTitle}</View>
      <View className="h-[5px] w-10 rounded-full bg-white/25" accessible={false} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        onPress={onClose}
        hitSlop={8}
        className="absolute right-3 top-2.5 h-11 w-11 items-center justify-center rounded-full active:bg-white/20"
      >
        <View className="h-10 w-10 items-center justify-center rounded-full" style={styles.close}>
          <Ionicons name="close" size={22} color="#e4e4e7" />
        </View>
      </Pressable>
    </View>
  );
}

type SheetBodyProps = {
  children: ReactNode;
  label: string;
  presented: boolean;
  /** Route sheets animate out first, then ask the router to close. */
  closeAfterAnimation: boolean;
  onClose: () => void;
  onHidden?: () => void;
  size: SheetSize;
  dismissible: boolean;
  avoidKeyboard: boolean;
  padBottom: boolean;
  surfaceColor: string;
  contentDraggable: boolean;
  compactTitle?: ReactNode;
  closeLabel?: string;
  handlesBack?: boolean;
};

function SheetBody({
  children,
  label,
  presented,
  closeAfterAnimation,
  onClose,
  onHidden,
  size,
  dismissible,
  avoidKeyboard,
  padBottom,
  surfaceColor,
  contentDraggable,
  closeLabel,
  compactTitle,
  handlesBack = false,
}: SheetBodyProps) {
  const { height, insets, topGap, depth } = useSheetMetrics();
  const keyboardVisible = useKeyboardVisible(avoidKeyboard);
  const offscreen = height;
  const translateY = useSharedValue(offscreen);
  const scrollY = useSharedValue(0);
  const touchingScroll = useSharedValue(false);
  const chromeHeight = useSharedValue(0);
  const setChromeHeight = useCallback((value: number) => { chromeHeight.value = value; }, [chromeHeight]);
  const scrollTop = useSharedValue(0);
  const scrollBottom = useSharedValue(0);
  const frameRef = useRef<View>(null);
  const dragAnchor = useSharedValue(0);
  const closing = useSharedValue(false);
  const startedAtTop = useSharedValue(true);
  const isPresented = useSharedValue(presented);
  const presentedRef = useRef(presented);
  presentedRef.current = presented;
  const routeClosingRef = useRef(false);
  // Route drawers stop taking input once they start leaving, so nothing can interrupt the exit.
  const [exiting, setExiting] = useState(false);
  const interactive = presented && !exiting;
  // Parents usually pass an inline onClose; a ref keeps the gesture and context objects stable.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeFromRef = useCallback(() => onCloseRef.current(), []);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settle = useCallback(() => {
    translateY.value = withSpring(0, SETTLE_SPRING);
  }, [translateY]);

  const hide = useCallback(
    (after?: () => void) => {
      translateY.value = withTiming(offscreen, CLOSE_TIMING, (finished) => {
        if (finished && after) runOnJS(after)();
      });
    },
    [offscreen, translateY],
  );

  useEffect(() => {
    // A resize mid-exit must not reopen a route drawer that is already leaving.
    if (routeClosingRef.current) return;
    isPresented.value = presented;
    if (presented) {
      translateY.value = withTiming(0, OPEN_TIMING);
    } else {
      hide(onHidden);
    }
  }, [hide, isPresented, onHidden, presented, translateY]);

  useEffect(
    () => () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    },
    [],
  );

  const requestClose = useCallback(() => {
    if (!dismissible) {
      settle();
      return;
    }
    if (closeAfterAnimation) {
      // Two close triggers in a row must not dismiss the route twice.
      if (routeClosingRef.current) return;
      routeClosingRef.current = true;
      isPresented.value = false;
      setExiting(true);
      hide(closeFromRef);
      return;
    }
    if (!presentedRef.current) return;
    onCloseRef.current();
    // A parent that refuses to close (for example while saving) leaves the sheet open.
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      if (presentedRef.current) settle();
    }, 80);
  }, [closeAfterAnimation, closeFromRef, dismissible, hide, isPresented, settle]);

  // Android back on a route drawer animates it away like the other close paths, but only while
  // its route is the focused one; a screen pushed on top handles its own back press.
  useEffect(() => {
    if (!closeAfterAnimation || !handlesBack) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      requestClose();
      return true;
    });
    return () => subscription.remove();
  }, [closeAfterAnimation, handlesBack, requestClose]);

  const scrollGesture = useMemo(
    () =>
      // The scroll view only joins the pan so both run at once. Whether a touch started inside it
      // is decided from its measured frame, because its native gesture begins after the pan does.
      Gesture.Native(),
    [],
  );

  const makePan = useCallback(
    () =>
      Gesture.Pan()
        // A closing sheet ignores touches, so a drag cannot interrupt its exit animation.
        .enabled(dismissible && interactive)
        // Only a downward drag can start moving the sheet; upward drags are scrolls.
        .activeOffsetY(8)
        .failOffsetX([-16, 16])
        .simultaneousWithExternalGesture(scrollGesture)
        .onBegin((event) => {
          touchingScroll.value = event.y >= chromeHeight.value && event.y >= scrollTop.value && event.y <= scrollBottom.value;
        })
        .onStart(() => {
          dragAnchor.value = 0;
          closing.value = false;
          startedAtTop.value = !touchingScroll.value || scrollY.value <= 0.5;
        })
        .onUpdate((event) => {
          if (!isPresented.value) return;
          // Inside scrolled content, the drag scrolls first; the sheet follows once the top is reached.
          if (touchingScroll.value && scrollY.value > 0.5 && translateY.value <= 0) {
            dragAnchor.value = event.translationY;
            return;
          }
          translateY.value = Math.max(0, event.translationY - dragAnchor.value);
        })
        .onEnd((event) => {
          // A fling that started mid-content stops at the top, like a native sheet; only a
          // deliberate pull past the threshold closes the sheet then.
          const shouldClose =
            translateY.value > DISMISS_DISTANCE ||
            (startedAtTop.value && translateY.value > 12 && event.velocityY > DISMISS_VELOCITY);
          if (shouldClose) {
            closing.value = true;
            runOnJS(requestClose)();
          }
        })
        // Runs after onEnd and also when the system cancels the drag midway.
        .onFinalize(() => {
          if (!closing.value && isPresented.value && translateY.value > 0) {
            translateY.value = withSpring(0, SETTLE_SPRING);
          }
        }),
    [chromeHeight, closing, dismissible, dragAnchor, interactive, scrollBottom, scrollTop, startedAtTop, isPresented, requestClose, scrollGesture, scrollY, touchingScroll, translateY],
  );
  // A gesture object attaches to one detector, so the optional drag handle gets its own.
  const pan = useMemo(() => makePan(), [makePan]);
  const handlePan = useMemo(() => makePan(), [makePan]);

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateY.value, [0, offscreen], [1, 0], "clamp"),
  }));

  const gestureState = useMemo(
    () => ({
      scrollGesture,
      scrollY,
      touchingScroll,
      scrollTop,
      scrollBottom,
      frameRef,
      translateY,
      handlePan: contentDraggable ? null : handlePan,
    }),
    [contentDraggable, handlePan, scrollBottom, scrollGesture, scrollTop, scrollY, touchingScroll, translateY],
  );

  const grabber = <SheetGrabber compactTitle={compactTitle} closeLabel={closeLabel} onClose={requestClose} />;
  const surface = (
    <Animated.View
      pointerEvents={interactive ? "auto" : "none"}
      accessibilityViewIsModal
      accessibilityLabel={label}
      onAccessibilityEscape={requestClose}
      style={[
        styles.surface,
        {
          backgroundColor: surfaceColor,
          flexGrow: size === "tall" ? 1 : 0,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          // The keyboard covers the home indicator, so its inset would only add a gap.
          paddingBottom: padBottom && !keyboardVisible ? insets.bottom : 0,
        },
        sheetStyle,
      ]}
    >
      {/* Starts at the surface's top edge, so pan coordinates and measured scroll frames agree. */}
      <View ref={frameRef} collapsable={false} style={[styles.content, { flexGrow: size === "tall" ? 1 : 0 }]}>
        <SheetChrome
          surface={surfaceColor}
          offset={scrollY}
          onHeight={setChromeHeight}
          route={!!closeLabel}
          grabber={contentDraggable ? grabber : (
            <GestureDetector gesture={pan}><View>{grabber}</View></GestureDetector>
          )}
        >
          <SheetDepthContext.Provider value={depth + 1}>
            <SheetDismissContext.Provider value={requestClose}>
              <SheetGestureContext.Provider value={gestureState}>
                <View style={[styles.content, { flexGrow: size === "tall" ? 1 : 0 }]}>{children}</View>
              </SheetGestureContext.Provider>
            </SheetDismissContext.Provider>
          </SheetDepthContext.Provider>
        </SheetChrome>
      </View>
    </Animated.View>
  );

  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdropStyle]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          accessible={false}
          focusable={false}
          onPress={requestClose}
        />
      </Animated.View>
      <KeyboardAvoidingView
        enabled={avoidKeyboard && Platform.OS === "ios"}
        behavior="padding"
        style={styles.fill}
        pointerEvents="box-none"
      >
        <View style={[styles.fill, styles.dock, { paddingTop: topGap }]} pointerEvents="box-none">
          {contentDraggable ? <GestureDetector gesture={pan}>{surface}</GestureDetector> : surface}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

/** In-screen drawer. Tall sheets cover most of the screen; auto sheets fit their content. */
export function Sheet({
  visible,
  onClose,
  label,
  size = "auto",
  dismissible = true,
  avoidKeyboard = false,
  contentDraggable = true,
  closeLabel,
  onDismiss,
  surface = "raised",
  children,
}: SheetProps) {
  const [mounted, setMounted] = useState(visible);
  // Parents often clear the data behind a sheet as they close it; keep showing the last content
  // while the sheet slides away.
  const lastChildren = useRef(children);
  if (visible) lastChildren.current = children;

  useEffect(() => {
    if (visible) setMounted(true);
  }, [visible]);

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const handleHidden = useCallback(() => {
    setMounted(false);
    // React Native only reports Modal.onDismiss on iOS.
    if (Platform.OS !== "ios") onDismissRef.current?.();
  }, []);

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => {
        if (dismissible) onClose();
      }}
      onDismiss={onDismiss}
    >
      {mounted ? (
        <GestureHandlerRootView style={styles.fill}>
          <SheetBody
            label={label}
            presented={visible}
            closeAfterAnimation={false}
            onClose={onClose}
            onHidden={handleHidden}
            size={size}
            dismissible={dismissible}
            avoidKeyboard={avoidKeyboard}
            padBottom
            surfaceColor={surface === "base" ? "#09090b" : "#18181b"}
            contentDraggable={contentDraggable}
            closeLabel={closeLabel}
          >
            {visible ? children : lastChildren.current}
          </SheetBody>
        </GestureHandlerRootView>
      ) : null}
    </Modal>
  );
}

/** Whether the route that renders this drawer is the focused screen. */
export function useRouteFocused() {
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}

/** Frame for a route presented as a drawer over the page that opened it. */
export function SheetRouteFrame({ children, compactTitle, onClose, label, closeLabel }: SheetRouteFrameProps) {
  const focused = useRouteFocused();
  return (
    <SheetBody
      label={label}
      presented
      closeAfterAnimation
      onClose={onClose}
      size="tall"
      dismissible
      avoidKeyboard={false}
      padBottom={false}
      surfaceColor="#09090b"
      contentDraggable
      closeLabel={closeLabel}
      compactTitle={compactTitle}
      handlesBack={focused}
    >
      {children}
    </SheetBody>
  );
}

const styles = StyleSheet.create({
  close: { backgroundColor: "rgba(9,9,11,0.55)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)" },
  fill: { flex: 1 },
  dock: { justifyContent: "flex-end" },
  backdrop: { backgroundColor: "rgba(0,0,0,0.45)" },
  surface: {
    width: "100%",
    overflow: "hidden",
    flexShrink: 1,
    minHeight: 0,
    borderTopLeftRadius: SHEET_CORNER_RADIUS,
    borderTopRightRadius: SHEET_CORNER_RADIUS,
    borderTopWidth: 1,
    borderCurve: "continuous",
    borderColor: "rgba(255,255,255,0.12)",
  },
  content: { flexShrink: 1, minHeight: 0 },
});
