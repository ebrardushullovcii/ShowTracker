import { Ionicons } from "@expo/vector-icons";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FlatList,
  Image,
  Platform,
  Pressable,
  Text,
  View,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { BrandLoader } from "@/components/BrandLoader";
import { TrailerPage, type TrailerPageActions } from "@/components/trailers/TrailerPage";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { TrackedTitleState } from "@/lib/trailers/candidates";
import { getTrailerLayout } from "@/lib/trailers/layout";
import type { TrailerFeedItem } from "@/lib/trailers/types";

export type TrailerPagerHandle = { scrollToTop: () => void };

type TrailerPagerProps = {
  items: TrailerFeedItem[];
  size: { width: number; height: number };
  chrome: { top: number; bottom: number };
  /** The pager is the view being looked at. Players stay loaded while it is. */
  visible: boolean;
  /** The screen is in front and the app is active: the page on screen plays. */
  playing: boolean;
  muted: boolean;
  startIndex?: number;
  likedKeys: ReadonlySet<string>;
  trackedStates: ReadonlyMap<string, TrackedTitleState>;
  saving: ReadonlySet<string>;
  actions: TrailerPageActions;
  /** What follows the last trailer. */
  tail: "loading" | "end" | "error" | "none";
  onRetry?: () => void;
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

function isTyping(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return !!element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName));
}

export const TrailerPager = forwardRef<TrailerPagerHandle, TrailerPagerProps>(function TrailerPager(
  {
    items,
    size,
    chrome,
    visible,
    playing,
    muted,
    startIndex = 0,
    likedKeys,
    trackedStates,
    saving,
    actions,
    tail,
    onRetry,
    onIndexChange,
    onDrop,
    desktop,
    full,
    onFullChange,
  },
  ref
) {
  const list = useRef<FlatList<TrailerFeedItem>>(null);
  const [index, setIndex] = useState(startIndex);
  const current = useRef(startIndex);
  const { width, height } = size;
  // New trailers go in above the "finding more" page. A browser resting on that
  // page moves down with it, past all of them: stay, and be on the first one.
  const count = useRef(items.length);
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
    () => getTrailerLayout({ width, height, top: chrome.top, bottom: chrome.bottom }),
    [chrome.bottom, chrome.top, height, width]
  );
  const pages = items.length + (tail === "none" ? 0 : 1);

  const goTo = useCallback(
    (next: number, animated = true) => {
      const target = Math.max(0, Math.min(pages - 1, next));
      list.current?.scrollToOffset({ offset: target * height, animated });
    },
    [height, pages]
  );
  const step = useCallback((delta: number) => goTo(current.current + delta), [goTo]);

  const swiped = useRef(false);
  const latestItems = useRef(items);
  latestItems.current = items;
  const resting = useRef(true);
  const refused = useRef<TrailerFeedItem[]>([]);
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

  // Start on the requested page, and stay on the same page when the window is resized.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      list.current?.scrollToOffset({ offset: current.current * height, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [height]);

  useEffect(() => {
    onIndexChange?.(index);
  }, [index, onIndexChange]);

  // Artwork for the next pages is fetched ahead, so it is there before the swipe ends.
  useEffect(() => {
    for (const item of items.slice(index + 1, index + 4)) {
      for (const url of [item.art?.poster ?? item.show.posterUrl, item.art?.logo?.url, item.show.backdropUrl]) {
        const https = toHttpsImageUrl(url);
        if (https) void Image.prefetch(https).catch(() => {});
      }
    }
  }, [index, items]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.max(0, Math.round(event.nativeEvent.contentOffset.y / height));
    if (next !== current.current) {
      current.current = next;
      swiped.current = true;
      setIndex(next);
    }
    resting.current = Math.abs(event.nativeEvent.contentOffset.y - next * height) < height * AT_REST;
    if (resting.current) refused.current.splice(0).forEach(handleUnplayable);
  };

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
      from = Math.round(node.scrollTop / node.clientHeight) * node.clientHeight;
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
      node.removeEventListener("touchstart", onStart);
      node.removeEventListener("scroll", onMove);
      node.removeEventListener("touchend", onEnd);
      node.removeEventListener("touchcancel", onEnd);
    };
  }, [full, visible]);

  const [pauseSignal, setPauseSignal] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "web" || !playing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      if (event.key === "ArrowDown" || event.key === "PageDown" || event.key === "j") step(1);
      else if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "k") step(-1);
      else if (event.key === " ") setPauseSignal((count) => count + 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing, step]);

  const renderItem = ({ item, index: page }: ListRenderItemInfo<TrailerFeedItem>) => (
    <TrailerPage
      item={item}
      layout={layout}
      active={playing && page === index}
      preload={visible && (page === index || page === index + 1)}
      muted={muted}
      liked={likedKeys.has(item.key)}
      tracked={trackedStates.get(item.key)}
      saving={saving.has(item.key)}
      full={full && page === index}
      onFullChange={onFullChange}
      pauseSignal={pauseSignal}
      onUnplayable={onDrop ? handleUnplayable : undefined}
      actions={actions}
    />
  );

  const tailPage =
    tail === "none" ? null : (
      <View style={{ width, height, paddingTop: chrome.top, paddingBottom: chrome.bottom }} className="items-center justify-center bg-[#09090b] px-8">
        {tail === "loading" ? (
          <>
            <BrandLoader />
            <Text className="mt-4 text-[14px] font-label text-text-secondary">Finding more trailers</Text>
          </>
        ) : (
          <>
            <Text className="text-center font-display text-[22px] text-white">
              {tail === "end" ? "That's every trailer for now" : "Couldn't load more trailers"}
            </Text>
            <Text className="mt-2 text-center text-[14px] leading-[20px] text-text-secondary">
              {tail === "end" ? "New ones arrive as titles are announced, and as your library grows." : "Check your connection and try again."}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={tail === "end" ? () => goTo(0) : onRetry}
              className="mt-5 min-h-11 justify-center rounded-full bg-white/15 px-5"
            >
              <Text className="text-[14px] font-title text-white">{tail === "end" ? "Back to the start" : "Try again"}</Text>
            </Pressable>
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
        extraData={[index, playing, visible, muted, likedKeys, trackedStates, saving, layout, pauseSignal, full]}
        getItemLayout={(_, page) => ({ length: height, offset: height * page, index: page })}
        ListFooterComponent={tailPage}
        initialScrollIndex={startIndex > 0 ? startIndex : undefined}
        pagingEnabled
        scrollEnabled={!full}
        disableIntervalMomentum
        decelerationRate="fast"
        onScroll={handleScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        scrollsToTop={false}
        overScrollMode="never"
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        // A page holds a web view: keep few alive, and never detach one mid-play.
        windowSize={3}
        initialNumToRender={2}
        maxToRenderPerBatch={2}
        removeClippedSubviews={false}
        style={{ flex: 1, backgroundColor: "#09090b" }}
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
