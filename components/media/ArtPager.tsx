import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  FlatList,
  Platform,
  View,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  type ScrollViewProps,
} from "react-native";
import { useAnimatedRef } from "react-native-reanimated";
import { ArtPage } from "@/components/media/ArtPage";
import { PagerScrollView, clearAway, useLanding, useWebLanding } from "@/components/trailers/paging";
import type { ArtImage } from "@/lib/media/types";
import { clearAwayDelay } from "@/lib/trailers/clear-away";

/** After the phone turns, the list reports places that belong to its old size. */
const TURNED_MS = 300;

/** The phone viewer: one picture per page, turned by swiping up and down like the trailers. */
export function ArtPager({
  items,
  index,
  width,
  height,
  margin,
  held,
  onHold,
  onIndex,
  onTap,
}: {
  items: ArtImage[];
  index: number;
  width: number;
  height: number;
  margin: number;
  held: boolean;
  onHold: (held: boolean) => void;
  onIndex: (index: number) => void;
  onTap: () => void;
}) {
  const list = useRef<FlatList<ArtImage>>(null);
  // Turned while zoomed in, a new pager begins with every picture whole again.
  useLayoutEffect(() => {
    onHold(false);
    return () => onHold(false);
  }, [onHold]);
  const scroller = useAnimatedRef<ScrollView>();
  const current = useRef(index);
  const decided = useRef(index);
  decided.current = index;
  const dragging = useRef(false);
  const at = useRef(index * height);
  const turnedAt = useRef(0);
  const [startIndex] = useState(index);
  const renderScroller = useCallback((props: ScrollViewProps) => <PagerScrollView {...props} scroller={scroller} />, [scroller]);

  // On the picture that was tapped, and still on it when the phone is turned.
  useLayoutEffect(() => {
    turnedAt.current = Date.now();
    current.current = decided.current;
    const stay = () => list.current?.scrollToOffset({ offset: decided.current * height, animated: false });
    stay();
    const frame = requestAnimationFrame(stay);
    if (Platform.OS !== "web") return () => cancelAnimationFrame(frame);
    // While the list fills in, a browser would follow whichever page it had snapped to, away from this one.
    const node = list.current?.getScrollableNode?.() as HTMLElement | undefined;
    if (!node) return () => cancelAnimationFrame(frame);
    node.style.scrollSnapType = "none";
    const holding = setInterval(stay, 40);
    const settle = () => {
      clearInterval(holding);
      clearTimeout(timer);
      node.style.scrollSnapType = "";
    };
    const timer = setTimeout(settle, TURNED_MS);
    node.addEventListener("touchstart", settle, { passive: true, once: true });
    return () => {
      cancelAnimationFrame(frame);
      node.removeEventListener("touchstart", settle);
      settle();
    };
  }, [height, width]);

  // A pinch can begin while the page is already moving. It goes back to its place.
  useEffect(() => {
    if (!held || Math.abs(at.current - decided.current * height) < 1) return;
    list.current?.scrollToOffset({ offset: decided.current * height, animated: true });
  }, [held, height]);

  const cleared = useRef(startIndex);
  useEffect(() => {
    const delay = Platform.OS === "web" ? null : clearAwayDelay(index, cleared.current);
    if (delay === null) return;
    const timer = setTimeout(() => {
      if (dragging.current) return;
      cleared.current = index;
      clearAway();
    }, delay);
    return () => clearTimeout(timer);
  }, [index]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    at.current = event.nativeEvent.contentOffset.y;
    if (Date.now() - turnedAt.current < TURNED_MS) return;
    const next = Math.max(0, Math.min(items.length - 1, Math.round(at.current / height)));
    if (next === current.current) return;
    current.current = next;
    if (!dragging.current) onIndex(next);
  };
  const handleStart = useCallback(() => {
    turnedAt.current = 0;
    dragging.current = true;
  }, []);
  const handleEnd = useCallback(() => {
    dragging.current = false;
    onIndex(current.current);
  }, [onIndex]);
  const handleGone = useCallback(() => {
    dragging.current = false;
  }, []);
  useLanding(scroller, height, items.length, onIndex, "art");
  useWebLanding(list, !held, handleStart, handleEnd, handleGone);

  const renderItem = ({ item, index: page }: ListRenderItemInfo<ArtImage>) => (
    <View style={{ width, height, overflow: "hidden" }}>
      <ArtPage item={item} width={width} height={height} margin={margin} active={page === index} onHold={onHold} onTap={onTap} />
    </View>
  );

  return (
    <FlatList
      ref={list}
      data={items}
      renderItem={renderItem}
      keyExtractor={(item) => item.id}
      extraData={[index, width, height, margin]}
      renderScrollComponent={renderScroller}
      getItemLayout={(_, page) => ({ length: height, offset: height * page, index: page })}
      initialScrollIndex={startIndex > 0 ? startIndex : undefined}
      // On iPhone the page stops where the finger leaves it, and useLanding takes it from there.
      pagingEnabled={Platform.OS !== "ios"}
      scrollEnabled={!held}
      disableIntervalMomentum
      decelerationRate={Platform.OS === "ios" ? 0 : "fast"}
      onScroll={handleScroll}
      onScrollBeginDrag={Platform.OS === "web" ? undefined : handleStart}
      onScrollEndDrag={Platform.OS === "web" ? undefined : Platform.OS === "ios" ? handleGone : handleEnd}
      scrollEventThrottle={16}
      showsVerticalScrollIndicator={false}
      scrollsToTop={false}
      overScrollMode="never"
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustContentInsets={false}
      windowSize={3}
      initialNumToRender={1}
      maxToRenderPerBatch={2}
      removeClippedSubviews={false}
      style={{ flex: 1, backgroundColor: "#000" }}
    />
  );
}
