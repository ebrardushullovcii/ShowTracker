import { Ionicons } from "@expo/vector-icons";
import { totalMemory } from "expo-device";
import {
  forwardRef,
  useCallback,
  useDeferredValue,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  FlatList,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
} from "react-native";
import {
  cancelAnimation,
  ReduceMotion,
  runOnJS,
  runOnUI,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useDerivedValue,
  useEvent,
  useScrollOffset,
  useSharedValue,
  withSpring,
  type AnimatedRef,
} from "react-native-reanimated";
import { BrandLoader } from "@/components/BrandLoader";
import { TrailerPage, type TrailerPageActions } from "@/components/trailers/TrailerPage";
import { TrailerPlayers } from "@/components/trailers/TrailerPlayers";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { TrackedTitleState } from "@/lib/trailers/candidates";
import { clearAwayDelay } from "@/lib/trailers/clear-away";
import { landingPage } from "@/lib/trailers/landing";
import { getTrailerLayout } from "@/lib/trailers/layout";
import { FEW_PLAYERS, PLAYERS, createTrailerStage, firstPlayerPage, playerPages } from "@/lib/trailers/stage";
import type { TrailerFeedItem } from "@/lib/trailers/types";

export type TrailerPagerHandle = { scrollToTop: () => void };

type TrailerPagerProps = {
  /** Which list this is. Another one takes over the same players, so its trailer starts at once. */
  feed?: string;
  items: TrailerFeedItem[];
  size: { width: number; height: number };
  chrome: { top: number; bottom: number };
  /** A phone held sideways: every page is only its picture. */
  sideways: boolean;
  /** The pager is the view being looked at. Players stay loaded while it is. */
  visible: boolean;
  /** The screen is in front and the app is active: the page on screen plays. */
  playing: boolean;
  muted: boolean;
  /** Where to begin, here and whenever another list takes over. */
  startIndex?: number;
  likedKeys: ReadonlySet<string>;
  trackedStates: ReadonlyMap<string, TrackedTitleState>;
  actions: TrailerPageActions;
  /** What follows the last trailer. */
  tail: "loading" | "end" | "error" | "none";
  filteredEnd?: React.ReactNode;
  filterOpen?: boolean;
  /** Where to go on from the end. */
  onward?: { label: string; onPress: () => void };
  onRetry?: () => void;
  onSwipeStart?: () => void;
  onIndexChange?: (index: number) => void;
  /**
   * A trailer further down turned out to be unplayable. Taking it out here
   * means the viewer never lands on it. Leave unset to keep every page.
   */
  onDrop?: (key: string) => void;
  /** Mouse and keyboard paging, for a desktop browser. */
  desktop?: boolean;
  /** One trailer fills the screen. The pager holds still and the screen clears its chrome. */
  full: boolean;
  onFullChange: (full: boolean) => void;
};

const WHEEL_STEP_MS = 450;
/** A finger that moved the page this far, in points, meant to turn it. */
const SWIPE_MIN = 40;
/** Closer than this share of a page to where it belongs: the swipe is over. */
const AT_REST = 0.02;
/** No page moves this much of its height between two readings. */
const LEAP = 0.25;
/** A leap that is not taken back within this long was real. */
const CONFIRM_MS = 60;
/**
 * The page they came from keeps its player until it is out of sight. By now it
 * is, and a player further ahead is worth more.
 */
const SETTLED_MS = 1100;
/** Below this the device is short of memory from the start: phones sold with 4 GB. */
const PLENTY_OF_MEMORY = 5 * 1024 ** 3;
/** Artwork is fetched for this many pages ahead. */
const ART_AHEAD = 5;
/**
 * How a page comes in once the finger has let go: at the finger's own speed, as
 * quick as the system's paging and never past its place. It is movement they
 * started themselves, so it stays with Reduce Motion on, as the system's does.
 */
const GLIDE = { mass: 1, stiffness: 400, damping: 40, reduceMotion: ReduceMotion.Never, energyThreshold: 4e-7 };
/** How what is on a page hangs on to it: softly, and with next to no bounce. It happens on every swipe. */
const SOFT = { mass: 1, stiffness: 190, damping: 22, energyThreshold: 4e-4 };
// Both end where nobody can see them move any more: half a point from their place.
// Left alone they go on for another second, and an iPhone draws up to 120 frames in one.
/** Points. What hangs on a page only gives a tenth of it, so this is no visible step. */
const TOO_CLOSE_TO_SEE = 2;
/** The system clears up while the app is away. That says nothing about how much room there is. */
const BACK_FOR_MS = 5000;

type Collecting = { gc?: () => void };
/**
 * A page that is gone keeps its unpacked pictures, about 2 MB, until the engine
 * collects everything. It does not know their size, sees little to collect, and
 * lets a hundred pages pile up. Both engines hold on to them.
 */
function clearAway() {
  (globalThis as Collecting).gc?.();
  runOnUI(() => {
    "worklet";
    (globalThis as Collecting).gc?.();
  })();
}

function isTyping(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return !!element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName));
}

type LiftEvent = NativeScrollEvent & { eventName: string };

/**
 * On iPhone, takes the page from where the finger lets go to where the swipe
 * ends, and tells the feed which page that is. The system's own paging springs
 * back from a gentle swipe and cannot be talked out of it, so the page would
 * turn only after that. This runs where the scrolling does: JavaScript is often
 * drawing pages just then.
 */
function useLanding(scroller: AnimatedRef<ScrollView>, height: number, pages: number, onLanding: (page: number) => void, listKey: string) {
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
const PagerScrollView = forwardRef<ScrollView, ScrollViewProps & { scroller: AnimatedRef<ScrollView> }>(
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

export const TrailerPager = forwardRef<TrailerPagerHandle, TrailerPagerProps>(function TrailerPager(
  {
    feed = "",
    items,
    size,
    chrome,
    sideways,
    visible,
    playing,
    muted,
    startIndex = 0,
    likedKeys,
    trackedStates,
    actions,
    tail,
    filteredEnd,
    filterOpen,
    onward,
    onRetry,
    onSwipeStart,
    onIndexChange,
    onDrop,
    desktop,
    full,
    onFullChange,
  },
  ref
) {
  const list = useRef<FlatList<TrailerFeedItem>>(null);
  const [place, setPlace] = useState({ feed, index: startIndex });
  const index = place.feed === feed ? place.index : startIndex;
  const setIndex = useCallback((next: number) => setPlace({ feed, index: next }), [feed]);
  const current = useRef(startIndex);
  const { width, height } = size;
  const scroller = useAnimatedRef<ScrollView>();
  const reported = useSharedValue(startIndex * height);
  useScrollOffset(scroller, reported);
  // As a finger lifts, a browser can report places the page never was, for a
  // frame or two. A leap is only believed when it is not taken back.
  const offset = useSharedValue(startIndex * height);
  const doubted = useSharedValue(false);
  const confirming = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const confirmLeap = useCallback(() => {
    clearTimeout(confirming.current);
    confirming.current = setTimeout(() => {
      if (!doubted.value) return;
      doubted.value = false;
      offset.value = reported.value;
    }, CONFIRM_MS);
  }, [doubted, offset, reported]);
  useEffect(() => () => clearTimeout(confirming.current), []);
  useAnimatedReaction(
    () => reported.value,
    (now) => {
      if (Math.abs(now - offset.value) <= height * LEAP) {
        doubted.value = false;
        offset.value = now;
      } else if (!doubted.value) {
        doubted.value = true;
        runOnJS(confirmLeap)();
      }
    },
    [confirmLeap, height]
  );
  // Something soft that is pulled along by the pages, and how far behind it is.
  const soft = useSharedValue(startIndex * height);
  useAnimatedReaction(
    () => offset.value,
    (now, before) => {
      // Another feed, or another window size, is not a movement.
      const jumped = before === null || Math.abs(now - before) > height / 2;
      const there = Math.abs(now - soft.value) < TOO_CLOSE_TO_SEE && Math.abs(now - (before ?? now)) < TOO_CLOSE_TO_SEE;
      soft.value = jumped || there ? now : withSpring(now, SOFT);
    },
    [height]
  );
  const behind = useDerivedValue(() => offset.value - soft.value);
  const renderScroller = useCallback((props: ScrollViewProps) => <PagerScrollView {...props} scroller={scroller} />, [scroller]);
  /** A finger is moving the page. Until it lets go nothing is decided, and the trailer they are on goes on. */
  const dragging = useRef(false);
  const swiped = useRef(false);
  const resting = useRef(true);
  const refused = useRef<TrailerFeedItem[]>([]);
  /** The trailer they start on is the only one with an opening. Swiping through a hundred, nobody wants a hundred. */
  const [opening] = useState(items[startIndex]?.key);
  const count = useRef(items.length);
  const shownFeed = useRef(feed);
  useLayoutEffect(() => {
    if (shownFeed.current === feed) return;
    shownFeed.current = feed;
    count.current = items.length;
    current.current = startIndex;
    swiped.current = false;
    resting.current = true;
    refused.current = [];
    setIndex(startIndex);
    offset.value = startIndex * height;
    list.current?.scrollToOffset({ offset: startIndex * height, animated: false });
    // Only the moment another list takes over matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed]);
  // New trailers go in above the "finding more" page. A browser resting on that
  // page moves down with it, past all of them: stay, and be on the first one.
  useLayoutEffect(() => {
    const before = count.current;
    count.current = items.length;
    const at = current.current;
    if (Platform.OS !== "web" || items.length <= before || at < before) return;
    list.current?.scrollToOffset({ offset: before * height, animated: false });
    current.current = before;
    setIndex(before);
    // `height` only matters at the moment trailers arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length]);
  const layout = useMemo(
    () => getTrailerLayout({ width, height, ...chrome, sideways }),
    [chrome, height, sideways, width]
  );
  // Turning the phone draws every page anew. The one on screen goes first.
  const laterLayout = useDeferredValue(layout);
  const pages = items.length + (tail === "none" ? 0 : 1);
  // In the apps a few players go from page to page. A browser starts one quickly
  // enough for each page to have its own, and so do pages with artwork behind the picture.
  const staged = Platform.OS !== "web" && !layout.wide && !layout.side;
  const [stage] = useState(createTrailerStage);
  const [settledOn, setSettledOn] = useState({ feed, index: startIndex });
  useEffect(() => {
    const timer = setTimeout(() => setSettledOn({ feed, index }), SETTLED_MS);
    return () => clearTimeout(timer);
  }, [feed, index]);
  const from = settledOn.feed === feed ? settledOn.index : index;
  const first = firstPlayerPage(index, from);
  // Some devices are short of memory from the start. The others say so when it runs
  // out, or simply end a player, and building that one again takes seconds of work.
  // A player and a few pages fewer from then on.
  const [short, setShort] = useState(Platform.OS !== "web" && totalMemory !== null && totalMemory < PLENTY_OF_MEMORY);
  const hereSince = useRef(Date.now());
  const runShort = useCallback(() => {
    if (AppState.currentState === "active" && Date.now() - hereSince.current > BACK_FOR_MS) setShort(true);
  }, []);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const warned = AppState.addEventListener("memoryWarning", runShort);
    const moved = AppState.addEventListener("change", (state) => {
      if (state === "active") hereSince.current = Date.now();
    });
    return () => {
      warned.remove();
      moved.remove();
    };
  }, [runShort]);
  const players = short ? FEW_PLAYERS : PLAYERS;
  const loaded = staged ? playerPages(first, players) : from === index ? [index, index + 1] : [from, index];

  const goTo = useCallback(
    (next: number, animated = true) => {
      const target = Math.max(0, Math.min(pages - 1, next));
      list.current?.scrollToOffset({ offset: target * height, animated });
    },
    [height, pages]
  );
  const step = useCallback((delta: number) => goTo(current.current + delta), [goTo]);

  const latestItems = useRef(items);
  latestItems.current = items;
  const handleUnplayable = useCallback(
    (item: TrailerFeedItem) => {
      if (!resting.current) {
        // The viewer may be arriving on this very page. Taking it out from under
        // the swipe would drop them back a page: decide once they have landed.
        refused.current.push(item);
        return;
      }
      // Only a page the viewer has not reached may go: the one on screen (and
      // any above it) stays put and shows its "watch on YouTube" state instead.
      // The exception is the very first page before the first swipe. Nobody
      // chose it, and the feed should not open on a trailer that cannot play.
      const at = latestItems.current.findIndex((entry) => entry.key === item.key);
      if (at > current.current || (at === 0 && !swiped.current)) onDrop?.(item.key);
    },
    [onDrop]
  );
  useImperativeHandle(ref, () => ({ scrollToTop: () => goTo(0) }), [goTo]);

  // Start on the requested page, and stay on the same page when the window is
  // resized or the phone is turned. At once, so no other page flashes by, and again
  // when the pages have their new size.
  const decided = useRef(index);
  decided.current = index;
  useLayoutEffect(() => {
    // Turned while the page is still arriving, it is the one they are going to.
    current.current = decided.current;
    const stay = () => list.current?.scrollToOffset({ offset: current.current * height, animated: false });
    offset.value = current.current * height;
    stay();
    const frame = requestAnimationFrame(stay);
    return () => cancelAnimationFrame(frame);
  }, [height, offset]);

  useEffect(() => {
    onIndexChange?.(index);
  }, [index, onIndexChange]);

  const cleared = useRef(startIndex);
  useEffect(() => {
    const delay = Platform.OS === "web" ? null : clearAwayDelay(index, cleared.current);
    if (delay === null) return;
    const timer = setTimeout(() => {
      // Not under a moving finger. The next page is soon enough.
      if (dragging.current) return;
      cleared.current = index;
      clearAway();
    }, delay);
    return () => clearTimeout(timer);
  }, [index]);

  // Artwork for the next pages is fetched ahead, so it is there before the swipe
  // ends. Once each: fetching it again would unpack every picture again.
  const fetched = useRef(new Set<string>());
  useEffect(() => {
    for (const item of items.slice(index + 1, index + 1 + ART_AHEAD)) {
      for (const url of [item.art?.poster ?? item.show.posterUrl, item.art?.logo?.url, item.show.backdropUrl]) {
        const https = toHttpsImageUrl(url);
        if (!https || fetched.current.has(https)) continue;
        fetched.current.add(https);
        void Image.prefetch(https).catch(() => fetched.current.delete(https));
      }
    }
  }, [index, items]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.max(0, Math.round(event.nativeEvent.contentOffset.y / height));
    if (next !== current.current) {
      current.current = next;
      swiped.current = true;
      if (!dragging.current) setIndex(next);
    }
    resting.current = Math.abs(event.nativeEvent.contentOffset.y - next * height) < height * AT_REST;
    if (resting.current) refused.current.splice(0).forEach(handleUnplayable);
  };

  const handleDragStart = () => {
    dragging.current = true;
    onSwipeStart?.();
  };
  const handleDragEnd = () => {
    dragging.current = false;
    if (Platform.OS !== "ios") setIndex(current.current);
  };
  useLanding(scroller, height, pages, setIndex, feed);

  // A mouse wheel notch is far less than a page, so scroll snapping alone
  // springs back. One wheel gesture moves exactly one page instead.
  useEffect(() => {
    if (Platform.OS !== "web" || !desktop || !visible || full) return;
    const node = list.current?.getScrollableNode?.() as HTMLElement | undefined;
    if (!node) return;
    let lastStep = 0;
    let lastEvent = 0;
    let lastSize = 0;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      const now = Date.now();
      const magnitude = Math.abs(event.deltaY);
      // A trackpad keeps sending smaller and smaller events long after the fingers
      // lift. Only a pause, or a push harder than the tail end, starts a new gesture.
      const fresh = now - lastEvent > 150 || magnitude > lastSize + 30;
      lastEvent = now;
      lastSize = magnitude;
      if (magnitude < 4 || !fresh || now - lastStep < WHEEL_STEP_MS) return;
      lastStep = now;
      step(event.deltaY > 0 ? 1 : -1);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [desktop, full, step, visible]);

  // A browser turns the page only when a swipe would come to rest past the
  // halfway mark, so a short, unhurried one springs back. A phone app does not
  // do that. While a finger is moving the page, the page it started on stops
  // being a resting place, which leaves the next one in that direction.
  useEffect(() => {
    if (Platform.OS !== "web" || !visible || full) return;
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
    const onStart = () => {
      clearTimeout(restore);
      hold();
      onSwipeStart?.();
      from = Math.round(node.scrollTop / node.clientHeight) * node.clientHeight;
      dragging.current = true;
    };
    const onMove = () => {
      if (from === null) return;
      const meant = Math.abs(node.scrollTop - from) > SWIPE_MIN;
      if (meant && !released) {
        released = cellAt(from);
        if (released) released.style.scrollSnapAlign = "none";
      } else if (!meant) hold();
    };
    const onEnd = () => {
      from = null;
      dragging.current = false;
      setIndex(current.current);
      clearTimeout(restore);
      restore = setTimeout(hold, WHEEL_STEP_MS);
    };
    node.addEventListener("touchstart", onStart, { passive: true });
    node.addEventListener("scroll", onMove, { passive: true });
    node.addEventListener("touchend", onEnd, { passive: true });
    node.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      clearTimeout(restore);
      hold();
      dragging.current = false;
      node.removeEventListener("touchstart", onStart);
      node.removeEventListener("scroll", onMove);
      node.removeEventListener("touchend", onEnd);
      node.removeEventListener("touchcancel", onEnd);
    };
  }, [full, onSwipeStart, setIndex, visible]);

  const [held, setHeld] = useState(false);
  const [pauseSignal, setPauseSignal] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "web" || !playing || filterOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      if (event.key === " " && (event.target as HTMLElement | null)?.closest("button, [role=button], [role=checkbox]")) return;
      if (event.key === "ArrowDown" || event.key === "PageDown" || event.key === "j") step(1);
      else if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "k") step(-1);
      else if (event.key === " ") setPauseSignal((count) => count + 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterOpen, playing, step]);

  const renderItem = ({ item, index: page }: ListRenderItemInfo<TrailerFeedItem>) => (
    // Its place in the feed is right at once, whatever is drawn in it.
    <View style={{ width, height, overflow: "hidden" }}>
      <TrailerPage
        item={item}
        layout={page === index ? layout : laterLayout}
        place={page}
        offset={offset}
        behind={behind}
        opening={item.key === opening && !swiped.current}
        landed={page === index}
        active={playing && page === index}
        preload={visible && loaded.includes(page)}
        stage={staged ? stage : undefined}
        muted={muted}
        liked={likedKeys.has(item.key)}
        tracked={trackedStates.get(item.key)}
        canExpand={!!desktop}
        full={full && page === index}
        onFullChange={onFullChange}
        onHoldChange={setHeld}
        pauseSignal={pauseSignal}
        onUnplayable={onDrop ? handleUnplayable : undefined}
        actions={actions}
      />
    </View>
  );

  const tailPage =
    tail === "none" ? null : (
      <View style={{ width, height, paddingTop: chrome.top, paddingBottom: chrome.bottom }} className="items-center justify-center bg-[#09090b] px-8">
        {tail === "loading" ? (
          <>
            <BrandLoader />
            <Text className="mt-4 text-[14px] font-label text-text-secondary">
              {items.length ? "Finding more trailers" : "Finding trailers for you"}
            </Text>
          </>
        ) : tail === "end" && filteredEnd ? filteredEnd : (
          <>
            <Text className="text-center font-display text-[22px] text-white">
              {tail === "end" ? "That's every trailer for now" : "Trailers couldn't load"}
            </Text>
            <Text className="mt-2 text-center text-[14px] leading-[20px] text-text-secondary">
              {tail === "end" ? "New ones arrive as titles are announced, and as your library grows." : "Check your connection and try again."}
            </Text>
            {tail === "end" && onward ? (
              <Pressable
                accessibilityRole="button"
                onPress={onward.onPress}
                className="mt-5 min-h-11 justify-center rounded-full bg-primary px-5 active:opacity-80"
              >
                <Text className="text-[14px] font-title text-white">{onward.label}</Text>
              </Pressable>
            ) : null}
            {tail === "error" || items.length ? (
              <Pressable
                accessibilityRole="button"
                onPress={tail === "end" ? () => goTo(0) : onRetry}
                className={`min-h-11 justify-center rounded-full bg-white/15 px-5 active:opacity-80 ${tail === "end" && onward ? "mt-3" : "mt-5"}`}
              >
                <Text className="text-[14px] font-title text-white">{tail === "end" ? "Back to the start" : "Try again"}</Text>
              </Pressable>
            ) : null}
          </>
        )}
      </View>
    );

  return (
    <View style={{ width, height }}>
      <FlatList
        ref={list}
        data={items}
        renderItem={renderItem}
        keyExtractor={(item) => item.key}
        extraData={[index, playing, visible, muted, likedKeys, trackedStates, layout, laterLayout, pauseSignal, full]}
        // Ahead of the pages, so behind them: each page leaves its picture frame open.
        ListHeaderComponent={
          staged && visible ? (
            <TrailerPlayers stage={stage} items={items} index={index} first={first} players={players} layout={layout} muted={muted} onEnded={runShort} />
          ) : null
        }
        renderScrollComponent={renderScroller}
        getItemLayout={(_, page) => ({ length: height, offset: height * page, index: page })}
        ListFooterComponent={tailPage}
        initialScrollIndex={startIndex > 0 ? startIndex : undefined}
        // On iPhone the page stops where the finger leaves it, and useLanding takes it from there.
        pagingEnabled={Platform.OS !== "ios"}
        scrollEnabled={!full && !held}
        disableIntervalMomentum
        decelerationRate={Platform.OS === "ios" ? 0 : "fast"}
        onScroll={handleScroll}
        onScrollBeginDrag={Platform.OS === "web" ? undefined : handleDragStart}
        onScrollEndDrag={Platform.OS === "web" ? undefined : handleDragEnd}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        scrollsToTop={false}
        overScrollMode="never"
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        // A page that holds a web view is heavy: keep few alive, and never detach one mid-play.
        // Without one it is only artwork, and a second page ahead is there for a fast flick.
        windowSize={staged && !short ? 5 : 3}
        initialNumToRender={2}
        maxToRenderPerBatch={2}
        removeClippedSubviews={false}
        style={{ flex: 1, backgroundColor: staged ? "#000" : "#09090b" }}
      />
      {desktop && pages > 1 && !full ? (
        <View pointerEvents="box-none" style={{ position: "absolute", right: 20, top: 0, bottom: 0, justifyContent: "center", gap: 10 }}>
          {([-1, 1] as const).map((delta) => {
            const disabled = delta < 0 ? index <= 0 : index >= pages - 1;
            return (
              <Pressable
                key={delta}
                accessibilityRole="button"
                accessibilityLabel={delta < 0 ? "Previous trailer" : "Next trailer"}
                disabled={disabled}
                onPress={() => step(delta)}
                className={`h-11 w-11 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 ${disabled ? "opacity-30" : ""}`}
              >
                <Ionicons name={delta < 0 ? "chevron-up" : "chevron-down"} size={22} color="#fafafa" />
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
});
