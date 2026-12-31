import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useMemo } from "react";
import { Image, Platform, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDecay,
  withTiming,
} from "react-native-reanimated";
import { ArtPicture, LogoCard } from "@/components/media/ArtPicture";
import { fitInside } from "@/lib/media/layout";
import { artCaption, washUrl } from "@/lib/media/select";
import type { ArtImage } from "@/lib/media/types";
import { ZOOMED_FROM, clampZoom, panLimits, pinchZoom, settleZoom, toggleZoom, type Zoom } from "@/lib/media/zoom";

const ZOOM_MS = 220;
const PAN_STARTS = 6;
const LOGO_CARD = { share: 0.84, max: 340 };

/** One picture of the phone viewer, which two fingers or a double tap take a closer look at. */
export const ArtPage = memo(function ArtPage({
  item,
  width,
  height,
  margin,
  active,
  onHold,
  onTap,
}: {
  item: ArtImage;
  width: number;
  height: number;
  /** Kept clear above and below, for the controls. */
  margin: number;
  active: boolean;
  /** The fingers are busy with the picture, so the page has to stay where it is. */
  onHold: (held: boolean) => void;
  onTap: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const logo = item.kind === "logo";
  const cardWidth = Math.min(width * LOGO_CARD.share, LOGO_CARD.max);
  const box = logo ? { width: cardWidth, height: (cardWidth * 9) / 16 } : fitInside(item.aspect, width, height - margin * 2);
  const boxWidth = box.width;
  const boxHeight = box.height;

  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const start = useSharedValue<Zoom>({ scale: 1, x: 0, y: 0 });
  const from = useSharedValue({ x: 0, y: 0 });
  const down = useSharedValue({ x: 0, y: 0 });
  const pinching = useSharedValue(false);
  const fingers = useSharedValue(0);

  // Another page, or the phone turned: back to the whole picture.
  useEffect(() => {
    const timing = { duration: active && !reduceMotion ? ZOOM_MS : 0 };
    scale.value = withTiming(1, timing);
    x.value = withTiming(0, timing);
    y.value = withTiming(0, timing);
  }, [active, height, reduceMotion, scale, width, x, y]);

  useAnimatedReaction(
    () => scale.value > ZOOMED_FROM || pinching.value || fingers.value > 1,
    (held, before) => {
      if (before !== null && held !== before) runOnJS(onHold)(held);
    },
    [onHold]
  );

  const gesture = useMemo(() => {
    const image = { width: boxWidth, height: boxHeight };
    const screen = { width, height };
    const timing = { duration: reduceMotion ? 0 : ZOOM_MS };
    const moveTo = (zoom: Zoom) => {
      "worklet";
      scale.value = withTiming(zoom.scale, timing);
      x.value = withTiming(zoom.x, timing);
      y.value = withTiming(zoom.y, timing);
    };
    const pinch = Gesture.Pinch()
      .enabled(active)
      // From the second finger on, before it is a pinch: otherwise the page scrolls away under it.
      .onTouchesDown((event) => {
        fingers.value = event.numberOfTouches;
      })
      .onTouchesUp((event) => {
        fingers.value = event.numberOfTouches;
      })
      .onTouchesCancelled(() => {
        fingers.value = 0;
      })
      .onStart((event) => {
        pinching.value = true;
        start.value = { scale: scale.value, x: x.value, y: y.value };
        from.value = { x: event.focalX - width / 2, y: event.focalY - height / 2 };
      })
      .onUpdate((event) => {
        // As one finger lifts, the middle jumps to the other.
        if (event.numberOfPointers < 2) return;
        const zoom = pinchZoom(start.value, from.value, { x: event.focalX - width / 2, y: event.focalY - height / 2 }, event.scale);
        scale.value = zoom.scale;
        x.value = zoom.x;
        y.value = zoom.y;
      })
      .onFinalize(() => {
        fingers.value = 0;
        if (!pinching.value) return;
        pinching.value = false;
        moveTo(settleZoom({ scale: scale.value, x: x.value, y: y.value }, image, screen));
      });
    const pan = Gesture.Pan()
      .enabled(active)
      .maxPointers(1)
      .manualActivation(true)
      .onTouchesDown((event) => {
        const touch = event.allTouches[0];
        if (touch) down.value = { x: touch.absoluteX, y: touch.absoluteY };
      })
      .onTouchesMove((event, state) => {
        const touch = event.allTouches[0];
        if (!touch || pinching.value) return;
        if (scale.value <= ZOOMED_FROM) state.fail();
        // A finger that taps trembles too.
        else if (Math.hypot(touch.absoluteX - down.value.x, touch.absoluteY - down.value.y) > PAN_STARTS) state.activate();
      })
      .onStart(() => {
        start.value = { scale: scale.value, x: x.value, y: y.value };
      })
      .onUpdate((event) => {
        const zoom = clampZoom(
          { scale: scale.value, x: start.value.x + event.translationX, y: start.value.y + event.translationY },
          image,
          screen
        );
        x.value = zoom.x;
        y.value = zoom.y;
      })
      .onEnd((event) => {
        if (reduceMotion || scale.value <= ZOOMED_FROM) return;
        const limits = panLimits(scale.value, image, screen);
        x.value = withDecay({ velocity: event.velocityX, clamp: [-limits.x, limits.x] });
        y.value = withDecay({ velocity: event.velocityY, clamp: [-limits.y, limits.y] });
      });
    const twice = Gesture.Tap()
      .enabled(active)
      .numberOfTaps(2)
      .maxDelay(240)
      .maxDistance(24)
      .onEnd((event, success) => {
        if (!success) return;
        moveTo(toggleZoom(
          { scale: scale.value, x: x.value, y: y.value },
          { x: event.x - width / 2, y: event.y - height / 2 },
          image,
          screen
        ));
      });
    const once = Gesture.Tap()
      .enabled(active)
      .maxDuration(250)
      .maxDistance(12)
      .onEnd((_event, success) => {
        if (success) runOnJS(onTap)();
      });
    return Gesture.Race(Gesture.Simultaneous(pinch, pan), Gesture.Exclusive(twice, once));
  }, [active, boxHeight, boxWidth, down, fingers, from, height, onTap, pinching, reduceMotion, scale, start, width, x, y]);

  const pictureStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));

  return (
    <GestureDetector gesture={gesture} touchAction="pan-y">
      <View
        collapsable={false}
        accessible
        accessibilityRole="image"
        accessibilityLabel={artCaption(item)}
        style={[styles.page, { width, height }]}
      >
        <Image
          accessible={false}
          source={{ uri: washUrl(item) }}
          blurRadius={Platform.OS === "web" ? 26 : 14}
          resizeMode="cover"
          fadeDuration={0}
          style={styles.wash}
        />
        <LinearGradient colors={["#000000b3", "#00000038", "#000000b3"]} style={StyleSheet.absoluteFill} />
        <Animated.View style={pictureStyle}>
          {logo ? (
            <LogoCard item={item} width={boxWidth} height={boxHeight} desktop={false} active={active} />
          ) : (
            <ArtPicture item={item} width={boxWidth} height={boxHeight} desktop={false} active={active} />
          )}
        </Animated.View>
      </View>
    </GestureDetector>
  );
});

const styles = StyleSheet.create({
  page: { alignItems: "center", justifyContent: "center", overflow: "hidden", backgroundColor: "#000" },
  // Oversized, so the blur's soft edge falls outside the page.
  wash: { position: "absolute", top: "-6%", left: "-6%", width: "112%", height: "112%", opacity: 0.34 },
});
