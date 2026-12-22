import { Ionicons } from "@expo/vector-icons";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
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
/** No scroll event for this long: the page has come to rest. */
const SETTLED_MS = 180;

function isTyping(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return !!element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName));
}

export const TrailerPager = forwardRef<TrailerPagerHandle, TrailerPagerProps>(function TrailerPager(
  {
    items: latest,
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
  // Trailers join and leave the feed while it is being swiped. A list that
  // changes length mid-swipe can snap back to the page the finger just left,
  // so changes wait until the page has settled.
  const [items, setItems] = useState(latest);
  const newest = useRef(latest);
  newest.current = latest;
  const settling = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!settling.current) setItems(latest);
  }, [latest]);
  useEffect(() => () => {
    if (settling.current) clearTimeout(settling.current);
  }, []);
  const [index, setIndex] = useState(startIndex);
  const current = useRef(startIndex);
  const { width, height } = size;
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
  const handleUnplayable = useCallback(
    (item: TrailerFeedItem) => {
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
    if (settling.current) clearTimeout(settling.current);
    settling.current = setTimeout(() => {
      settling.current = null;
      setItems(newest.current);
    }, SETTLED_MS);
    const next = Math.max(0, Math.round(event.nativeEvent.contentOffset.y / height));
    if (next !== current.current) {
      current.current = next;
      swiped.current = true;
      setIndex(next);
    }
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
