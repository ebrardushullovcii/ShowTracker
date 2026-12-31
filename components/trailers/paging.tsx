import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { Platform, ScrollView, type FlatList, type NativeScrollEvent, type ScrollViewProps } from "react-native";
import {
  cancelAnimation,
  ReduceMotion,
  runOnJS,
  runOnUI,
  scrollTo,
  useAnimatedReaction,
  useEvent,
  useSharedValue,
  withSpring,
  type AnimatedRef,
} from "react-native-reanimated";
import { landingPage } from "@/lib/trailers/landing";

// How one full-screen page turns into the next, for the trailers and the artwork viewer.

/** After a swipe the browser gets this long to come to rest. */
const WEB_REST_MS = 450;
/** A finger that moved the page this far, in points, meant to turn it. */
const SWIPE_MIN = 40;
/**
 * How a page comes in once the finger has let go: at the finger's own speed, as
 * quick as the system's paging and never past its place. It is movement they
 * started themselves, so it stays with Reduce Motion on, as the system's does.
 */
const GLIDE = { mass: 1, stiffness: 400, damping: 40, reduceMotion: ReduceMotion.Never, energyThreshold: 4e-7 };

type Collecting = { gc?: () => void };
/**
 * A page that is gone keeps its unpacked pictures, about 2 MB, until the engine
 * collects everything. It does not know their size, sees little to collect, and
 * lets a hundred pages pile up. Both engines hold on to them.
 */
export function clearAway() {
  (globalThis as Collecting).gc?.();
  runOnUI(() => {
    "worklet";
    (globalThis as Collecting).gc?.();
  })();
}

type LiftEvent = NativeScrollEvent & { eventName: string };

/**
 * On iPhone, takes the page from where the finger lets go to where the swipe
 * ends, and tells the feed which page that is. The system's own paging springs
 * back from a gentle swipe and cannot be talked out of it, so the page would
 * turn only after that. This runs where the scrolling does: JavaScript is often
 * drawing pages just then.
 */
export function useLanding(scroller: AnimatedRef<ScrollView>, height: number, pages: number, onLanding: (page: number) => void, listKey: string) {
  const feed = useSharedValue({ height, pages });
  useEffect(() => {
    feed.value = { height, pages };
  }, [feed, height, pages]);
  const told = useRef(onLanding);
  useEffect(() => {
    told.current = onLanding;
  }, [onLanding]);
  const tell = useCallback((page: number) => told.current(page), []);
  const glide = useSharedValue(0);
  const gliding = useSharedValue(false);
  // An old spring must not move a replacement list past its opening page.
  useLayoutEffect(() => {
    gliding.value = false;
    cancelAnimation(glide);
  }, [glide, gliding, height, listKey]);
  useAnimatedReaction(
    () => (gliding.value ? glide.value : null),
    (y) => {
      if (y !== null) scrollTo(scroller, 0, y, false);
    }
  );
  const drag = useSharedValue({ down: false, start: 0, low: 0, high: 0 });
  const handler = useEvent<LiftEvent>(
    (event) => {
      "worklet";
      const { height: page, pages: count } = feed.value;
      const y = event.contentOffset.y;
      const at = y / page;
      const { down, start, low, high } = drag.value;
      if (event.eventName.endsWith("onScrollBeginDrag")) {
        // Caught in mid-flight.
        cancelAnimation(glide);
        gliding.value = false;
        drag.value = { down: true, start: at, low: at, high: at };
      } else if (event.eventName.endsWith("onScrollEndDrag")) {
        drag.value = { down: false, start, low, high };
        if (!down) return;
        const speed = event.velocity?.y ?? 0;
        const landing = landingPage(
          { start, low: Math.min(low, at), high: Math.max(high, at), end: at, velocity: speed },
          SWIPE_MIN / page
        );
        const to = Math.max(0, Math.min(count - 1, landing));
        // Pulled past the first page or the last, the system brings it back itself.
        if (at > 0 && at < count - 1) {
          glide.value = y;
          gliding.value = true;
          glide.value = withSpring(to * page, { ...GLIDE, velocity: speed * 1000 }, (arrived) => {
            gliding.value = false;
            if (arrived) scrollTo(scroller, 0, to * page, false);
          });
        }
        // It is known where this ends, so that trailer starts while its page is still arriving.
        runOnJS(tell)(to);
      } else if (down) {
        drag.value = { down, start, low: Math.min(low, at), high: Math.max(high, at) };
      }
    },
    ["onScrollBeginDrag", "onScroll", "onScrollEndDrag"]
  );
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    // The way Reanimated's own useScrollOffset listens to a scroller it did not make.
    const { workletEventHandler } = handler as unknown as {
      workletEventHandler: { registerForEvents(tag: number): void; unregisterFromEvents(tag: number): void };
    };
    return (scroller as unknown as { observe(seen: (tag: number | null) => (() => void) | void): () => void }).observe((tag) => {
      if (!tag) return;
      workletEventHandler.registerForEvents(tag);
      return () => workletEventHandler.unregisterFromEvents(tag);
    });
  }, [handler, scroller]);
}

/** The list's own scroller, which the pages' motion follows as well. */
export const PagerScrollView = forwardRef<ScrollView, ScrollViewProps & { scroller: AnimatedRef<ScrollView> }>(
  function PagerScrollView({ scroller, ...props }, ref) {
    const attach = useCallback(
      (node: ScrollView | null) => {
        if (node) scroller(node);
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [ref, scroller]
    );
    return <ScrollView {...props} ref={attach} />;
  }
);

/**
 * A browser turns the page only when a swipe would come to rest past the
 * halfway mark, so a short, unhurried one springs back. A phone app does not
 * do that. While a finger is moving the page, the page it started on stops
 * being a resting place, which leaves the next one in that direction.
 */
export function useWebLanding<T>(
  list: RefObject<FlatList<T> | null>,
  enabled: boolean,
  onStart: () => void,
  onEnd: () => void,
  onGone: () => void
) {
  useEffect(() => {
    if (Platform.OS !== "web" || !enabled) return;
    const node = list.current?.getScrollableNode?.() as HTMLElement | undefined;
    if (!node) return;
    let from: number | null = null;
    let released: HTMLElement | null = null;
    let restore: ReturnType<typeof setTimeout> | undefined;
    const hold = () => {
      if (released) released.style.scrollSnapAlign = "";
      released = null;
    };
    const cellAt = (top: number) =>
      Array.from(node.firstElementChild?.children ?? []).find(
        (element): element is HTMLElement =>
          element instanceof HTMLElement &&
          getComputedStyle(element).scrollSnapAlign !== "none" &&
          Math.abs(element.offsetTop - top) < 2
      ) ?? null;
    const begin = () => {
      clearTimeout(restore);
      hold();
      onStart();
      from = Math.round(node.scrollTop / node.clientHeight) * node.clientHeight;
    };
    const move = () => {
      if (from === null) return;
      const meant = Math.abs(node.scrollTop - from) > SWIPE_MIN;
      if (meant && !released) {
        released = cellAt(from);
        if (released) released.style.scrollSnapAlign = "none";
      } else if (!meant) hold();
    };
    const finish = () => {
      from = null;
      onEnd();
      clearTimeout(restore);
      restore = setTimeout(hold, WEB_REST_MS);
    };
    node.addEventListener("touchstart", begin, { passive: true });
    node.addEventListener("scroll", move, { passive: true });
    node.addEventListener("touchend", finish, { passive: true });
    node.addEventListener("touchcancel", finish, { passive: true });
    return () => {
      clearTimeout(restore);
      hold();
      onGone();
      node.removeEventListener("touchstart", begin);
      node.removeEventListener("scroll", move);
      node.removeEventListener("touchend", finish);
      node.removeEventListener("touchcancel", finish);
    };
  }, [enabled, list, onEnd, onGone, onStart]);
}
