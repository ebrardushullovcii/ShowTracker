import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { TrailerCaption } from "@/components/trailers/TrailerCaption";
import { TrailerPlayer } from "@/components/trailers/TrailerPlayer";
import { TrailerRail } from "@/components/trailers/TrailerRail";
import { TrailerTimeline } from "@/components/trailers/TrailerTimeline";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { TrackedTitleState } from "@/lib/trailers/candidates";
import { createTrailerClock } from "@/lib/trailers/clock";
import type { TrailerLayout } from "@/lib/trailers/layout";
import { isVideoSpecificError, type TrailerPlayerMessage } from "@/lib/trailers/player-document";
import type { TrailerFeedItem, TrailerVideo } from "@/lib/trailers/types";

export type TrailerPageActions = {
  like: (item: TrailerFeedItem, video: TrailerVideo, liked: boolean) => void;
  save: (item: TrailerFeedItem) => void;
  open: (item: TrailerFeedItem, editTracking?: boolean) => void;
  youtube: (item: TrailerFeedItem, video: TrailerVideo) => void;
  /** For a video that is gone from YouTube: search for the title's trailer instead. */
  search: (item: TrailerFeedItem) => void;
  isGone: (video: TrailerVideo) => Promise<boolean>;
  soundBlocked: () => void;
  /** Other trailers of the same title, for when the ones at hand cannot be played. */
  alternates: (item: TrailerFeedItem, tried: readonly string[]) => Promise<TrailerVideo[]>;
  /** Artwork and facts for an item that was stored without them. */
  details: (item: TrailerFeedItem) => Promise<TrailerFeedItem | null>;
};

type TrailerPageProps = {
  item: TrailerFeedItem;
  layout: TrailerLayout;
  /** This is the page on screen and the feed is in view: play. */
  active: boolean;
  /** Keep a player loaded (the page on screen and the one after it). */
  preload: boolean;
  muted: boolean;
  liked: boolean;
  tracked?: TrackedTitleState;
  saving: boolean;
  /** The picture fills the screen. */
  full: boolean;
  onFullChange: (full: boolean) => void;
  /** Changes when the viewer asks to pause or resume from the keyboard. */
  pauseSignal: number;
  actions: TrailerPageActions;
  /** Nothing of this title could be played. */
  onUnplayable?: (item: TrailerFeedItem) => void;
};

const DOUBLE_TAP_MS = 280;
/**
 * For its first seconds YouTube's player lays its own title, buttons and logo
 * over the picture, and there is no way to ask it not to. The page spends that
 * time on the title's key art, with the sound already running, and then opens
 * onto a clean picture. A tap opens it sooner.
 */
const TITLE_CARD_MS = 3900;
const CONTROLS_MS = 2600;
const SHADE = ["#09090b00", "#09090b99", "#09090bf0", "#09090b"] as const;
const SHADE_STOPS = [0.35, 0.6, 0.85, 1] as const;
const OPENING = Easing.bezier(0.22, 0.8, 0.24, 1);
const web = Platform.OS === "web";

function sized(url: string | undefined, width: "w780" | "w1280") {
  return toHttpsImageUrl(url).replace(/\/t\/p\/w\d+\//, `/t/p/${width}/`);
}

export const TrailerPage = memo(function TrailerPage({
  item: given,
  layout,
  active,
  preload,
  muted,
  liked,
  tracked,
  saving,
  full,
  onFullChange,
  pauseSignal,
  actions,
  onUnplayable,
}: TrailerPageProps) {
  const { width, height, wide, frame, poster, side } = layout;
  // No room for a poster under the picture: wide artwork fills the page behind it.
  const theatre = wide || side !== null;
  const viewport = useWindowDimensions();
  const reduceMotion = useReducedMotion();

  // A liked trailer is stored without artwork. Look it up when its turn is near.
  const [details, setDetails] = useState<TrailerFeedItem | null>(null);
  const incomplete = !given.art;
  useEffect(() => {
    if (!incomplete || !preload) return;
    let cancelled = false;
    actions
      .details(given)
      .then((found) => {
        if (!cancelled) setDetails(found);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [actions, given, incomplete, preload]);
  const item = useMemo<TrailerFeedItem>(
    () =>
      details
        ? { ...given, show: { ...details.show, ...definedOnly(given.show) }, art: details.art, foreign: details.foreign, tagline: details.tagline, runtimeMinutes: details.runtimeMinutes }
        : given,
    [details, given]
  );
  const { show } = item;

  const [videos, setVideos] = useState(item.videos);
  const [videoIndex, setVideoIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  // "video": nothing of this title can be embedded. "player": the player itself did not load.
  const [failure, setFailure] = useState<"video" | "player" | null>(null);
  const [started, setStarted] = useState(false);
  const [opened, setOpened] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [seek, setSeek] = useState<{ seconds: number } | null>(null);
  const [clock] = useState(createTrailerClock);
  const triedAlternates = useRef(false);
  const video = videos[Math.min(videoIndex, videos.length - 1)];

  const wantPlaying = active && !userPaused && !failure;
  const waiting = useDelayedLoading(wantPlaying && !started);

  const rewind = useCallback(() => {
    setStarted(false);
    setOpened(false);
  }, []);

  useEffect(() => {
    if (active) return;
    // Leaving a page closes it and forgets a manual pause: coming back plays again.
    setUserPaused(false);
    rewind();
    if (full) onFullChange(false);
  }, [active, full, onFullChange, rewind]);

  useEffect(() => {
    if (!wantPlaying || !started || opened) return;
    const timer = setTimeout(() => setOpened(true), TITLE_CARD_MS);
    return () => clearTimeout(timer);
  }, [opened, started, wantPlaying]);

  const handledSignal = useRef(pauseSignal);
  useEffect(() => {
    if (handledSignal.current === pauseSignal) return;
    handledSignal.current = pauseSignal;
    if (active) setUserPaused((paused) => !paused);
  }, [active, pauseSignal]);

  const tryNextVideo = useCallback(() => {
    rewind();
    clock.set({ time: 0, duration: 0 });
    if (videoIndex + 1 < videos.length) {
      setVideoIndex(videoIndex + 1);
      return;
    }
    if (triedAlternates.current) {
      setFailure("video");
      return;
    }
    triedAlternates.current = true;
    actions
      .alternates(given, videos.map((entry) => entry.key))
      .then((more) => {
        if (!more.length) {
          setFailure("video");
          return;
        }
        setVideos((current) => [...current, ...more]);
        setVideoIndex((current) => current + 1);
      })
      .catch(() => setFailure("video"));
  }, [actions, clock, given, rewind, videoIndex, videos]);

  const handleMessage = useCallback(
    (message: TrailerPlayerMessage) => {
      switch (message.type) {
        case "ready":
          setFailure((current) => (current === "player" ? null : current));
          break;
        case "state":
          if (message.state === 1) setStarted(true);
          // It ended and starts over, and YouTube puts its own cards up: back to ours.
          else if (message.state === 0) rewind();
          break;
        case "progress":
          clock.set({ time: message.time, duration: message.duration });
          break;
        case "blocked":
          actions.soundBlocked();
          break;
        case "error":
          if (isVideoSpecificError(message.code)) tryNextVideo();
          else {
            rewind();
            setFailure("player");
          }
          break;
      }
    },
    [actions, clock, rewind, tryNextVideo]
  );

  const seekTo = useCallback(
    (seconds: number) => {
      clock.set({ ...clock.get(), time: seconds });
      setSeek({ seconds });
    },
    [clock]
  );

  // --- Motion -------------------------------------------------------------
  // 0: the key art covers the page. 1: it has dropped below the picture.
  const open = useSharedValue(0);
  const drift = useSharedValue(0);
  const showPicture = opened && !failure;
  useEffect(() => {
    open.value = withTiming(showPicture ? 1 : 0, { duration: showPicture ? 620 : 260, easing: OPENING });
  }, [open, showPicture]);
  useEffect(() => {
    // The art is never a still: it leans in slowly while the trailer gets going.
    drift.value = active && !reduceMotion ? withTiming(1, { duration: 7000, easing: Easing.out(Easing.quad) }) : withTiming(0, { duration: 300 });
  }, [active, drift, reduceMotion]);

  const posterStyle = useAnimatedStyle(() => {
    const closed = 1 - open.value;
    if (reduceMotion) return { transform: [{ translateY: showPicture ? 0 : -poster.top }, { scale: showPicture ? 1 : poster.coverScale }] };
    return {
      transform: [
        { translateY: -poster.top * closed },
        { scale: 1 + (poster.coverScale - 1 + 0.05 * drift.value) * closed },
      ],
    };
  }, [poster.coverScale, poster.top, reduceMotion, showPicture]);
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: 1 - open.value,
    transform: [{ scale: 1 + 0.03 * drift.value }],
  }));
  const openStyle = useAnimatedStyle(() => ({ opacity: open.value }));

  const paused = useSharedValue(0);
  useEffect(() => {
    paused.value = withTiming(active && userPaused ? 1 : 0, { duration: 160 });
  }, [active, paused, userPaused]);
  const pausedStyle = useAnimatedStyle(() => ({ opacity: paused.value, transform: [{ scale: 1.25 - 0.25 * paused.value }] }));
  const stillStyle = useAnimatedStyle(() => ({ opacity: paused.value }));

  const [burst, setBurst] = useState<{ x: number; y: number; tilt: number } | null>(null);
  const burstScale = useSharedValue(0);
  const burstFade = useSharedValue(0);
  const burstStyle = useAnimatedStyle(() => ({
    opacity: burstFade.value,
    transform: [{ translateY: -36 * (1 - burstFade.value) * (burstScale.value > 0.9 ? 1 : 0) }, { scale: burstScale.value }],
  }));

  // --- Touch --------------------------------------------------------------
  const [controls, setControls] = useState(true);
  useEffect(() => {
    if (!full || !controls || userPaused) return;
    const timer = setTimeout(() => setControls(false), CONTROLS_MS);
    return () => clearTimeout(timer);
  }, [controls, full, userPaused]);

  const lastTap = useRef(0);
  const singleTap = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (singleTap.current) clearTimeout(singleTap.current);
  }, []);

  const handleTap = (event: GestureResponderEvent) => {
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) {
      // Double tap: like. It never takes a like away.
      lastTap.current = 0;
      if (singleTap.current) clearTimeout(singleTap.current);
      const point = event.nativeEvent as { locationX?: number; locationY?: number; offsetX?: number; offsetY?: number };
      setBurst({
        x: point.locationX ?? point.offsetX ?? width / 2,
        y: point.locationY ?? point.offsetY ?? height / 2,
        tilt: (full && turnsOver ? 90 : 0) + (Math.random() * 30 - 15),
      });
      burstFade.value = withSequence(withTiming(1, { duration: 60 }), withDelay(420, withTiming(0, { duration: 260 })));
      burstScale.value = withSequence(withTiming(0.5, { duration: 0 }), withSpring(1, { stiffness: 380, damping: 13, mass: 0.6 }));
      if (video) actions.like(item, video, true);
      return;
    }
    lastTap.current = now;
    singleTap.current = setTimeout(() => {
      if (failure) return;
      if (full) setControls((visible) => !visible);
      else if (!opened && !userPaused) {
        if (started) setOpened(true);
      } else setUserPaused((value) => !value);
    }, DOUBLE_TAP_MS);
  };

  useEffect(() => {
    if (failure === "video") onUnplayable?.(given);
  }, [failure, given, onUnplayable]);

  // An unplayable video is usually one whose owner switched embedding off: it
  // still plays on YouTube. One that was deleted does not, so link to a search.
  const [gone, setGone] = useState(false);
  const original = given.videos[0];
  useEffect(() => {
    if (failure !== "video" || !original) return;
    let cancelled = false;
    actions
      .isGone(original)
      .then((isGone) => {
        if (!cancelled) setGone(isGone);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [actions, failure, original]);

  const openYoutube = (target: TrailerVideo) => {
    // Two copies of the same trailer should not talk over each other.
    if (!failure) setUserPaused(true);
    if (failure === "video" && gone) actions.search(item);
    else actions.youtube(item, failure === "video" ? (original ?? target) : target);
  };

  const retryPlayer = useCallback(() => {
    setFailure(null);
    rewind();
    setAttempt((current) => current + 1);
  }, [rewind]);
  // It failed while waiting its turn. The connection may be back by now.
  const failedAhead = useRef(false);
  useEffect(() => {
    if (!active) {
      failedAhead.current = failure === "player";
    } else if (failedAhead.current) {
      failedAhead.current = false;
      retryPlayer();
    }
  }, [active, failure, retryPlayer]);

  // --- Full screen --------------------------------------------------------
  // On a portrait screen the picture turns on its side. In a browser window
  // that is already wide, the page itself goes full screen, or fills the space
  // it has when the browser does not allow that.
  const [browserFull, setBrowserFull] = useState(false);
  const turnsOver = height > width;
  const page = useRef<View>(null);
  const enterFull = () => {
    setControls(true);
    setOpened(true);
    if (web && !turnsOver) {
      const node = page.current as unknown as HTMLElement | null;
      const asked = node?.requestFullscreen ? node.requestFullscreen() : Promise.reject(new Error("Unsupported"));
      void asked.then(
        () => {
          setBrowserFull(true);
          onFullChange(true);
        },
        () => {
          setBrowserFull(false);
          onFullChange(true);
        }
      );
      return;
    }
    onFullChange(true);
  };
  const leaveFull = useCallback(() => {
    if (web && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    onFullChange(false);
  }, [onFullChange]);
  useEffect(() => {
    if (Platform.OS !== "android" || !full) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      leaveFull();
      return true;
    });
    return () => subscription.remove();
  }, [full, leaveFull]);
  useEffect(() => {
    if (!web || !full) return;
    const wasNative = !!document.fullscreenElement;
    const onChange = () => {
      if (wasNative && !document.fullscreenElement) onFullChange(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") leaveFull();
    };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, [full, leaveFull, onFullChange]);

  const fullBox = turnsOver
    ? { ...layout.turned, transform: [{ rotate: "90deg" as const }] }
    : { left: 0, top: 0, width: browserFull ? viewport.width : width, height: browserFull ? viewport.height : height };
  const frameBox = full ? fullBox : frame;

  const posterUrl = item.art?.poster ?? sized(show.posterUrl ?? show.backdropUrl, "w780");
  const backdropUrl = sized(show.backdropUrl ?? show.posterUrl, wide ? "w1280" : "w780");
  const gutter = layout.floating ? 0 : 16;
  const railWidth = wide ? 210 : 60;
  const blockWidth = wide || layout.floating ? Math.max(layout.column, Math.min(width - 32, 480)) : width;

  return (
    <View ref={page} style={{ width, height, backgroundColor: "#000", overflow: "hidden" }}>
      {theatre && backdropUrl && !full ? (
        <Image
          aria-hidden
          accessible={false}
          source={{ uri: backdropUrl }}
          blurRadius={48}
          resizeMode="cover"
          fadeDuration={0}
          style={styles.wash}
        />
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failure ? `${show.title} trailer` : wantPlaying ? `Pause the ${show.title} trailer` : `Play the ${show.title} trailer`}
        accessibilityHint="Double tap to like"
        onPress={handleTap}
        style={[StyleSheet.absoluteFill, web ? ({ cursor: "default" } as object) : null]}
      />

      {/* pointerEvents as props throughout: "box-none" is dropped from a style on the web. */}
      <View
        pointerEvents="none"
        style={[styles.frame, { borderRadius: theatre && !full ? 16 : 0 }, frameBox]}
      >
        {preload && !failure && video ? (
          <TrailerPlayer
            key={`${video.key}:${attempt}`}
            videoKey={video.key}
            playing={wantPlaying}
            muted={muted}
            captionsWithSound={item.foreign}
            seek={seek}
            onMessage={handleMessage}
          />
        ) : null}
        {/* YouTube fills a paused picture with suggestions. Show the title's own still instead. */}
        <Animated.View style={[StyleSheet.absoluteFill, stillStyle]}>
          {backdropUrl ? (
            <Image accessible={false} source={{ uri: backdropUrl }} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} />
          ) : null}
          <View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.4)" }]} />
        </Animated.View>
        <Animated.View style={[styles.center, pausedStyle]}>
          <Ionicons name="play" size={full ? 64 : 54} color="#fafafa" style={styles.iconShadow} />
        </Animated.View>
      </View>

      {/* Hidden rather than removed in full screen: the art is still in place when the picture shrinks back. */}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, full ? styles.hidden : null]}>
        {theatre ? (
          <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
            {backdropUrl ? (
              <Image accessible={false} source={{ uri: backdropUrl }} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} />
            ) : null}
            <LinearGradient colors={SHADE} locations={SHADE_STOPS} style={StyleSheet.absoluteFill} />
          </Animated.View>
        ) : (
          <>
            <Animated.View
              style={[
                { position: "absolute", left: 0, top: poster.top, width, height: poster.height, transformOrigin: "top" },
                posterStyle,
              ]}
            >
              {posterUrl ? (
                <Image accessible={false} source={{ uri: posterUrl }} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} />
              ) : null}
            </Animated.View>
            <Animated.View style={[{ position: "absolute", left: 0, right: 0, top: poster.top, height: 96 }, openStyle]}>
              <LinearGradient colors={["#000000", "#00000080", "#00000000"]} locations={[0, 0.45, 1]} style={StyleSheet.absoluteFill} />
            </Animated.View>
          </>
        )}
      </View>

      {full ? null : (
        <>
          {theatre ? null : (
            <LinearGradient
              pointerEvents="none"
              colors={SHADE}
              locations={[0, 0.36, 0.74, 1]}
              style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: Math.min(height * 0.62, layout.bottom + 390) }}
            />
          )}

          {waiting ? (
            <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: frame.top, height: frame.height, alignItems: "center", justifyContent: "center" }}>
              <ActivityIndicator color="#fafafa" />
            </View>
          ) : null}

          <Animated.View
            pointerEvents={showPicture ? "box-none" : "none"}
            style={[{ position: "absolute", left: frame.left, top: frame.top + frame.height, width: frame.width }, openStyle]}
          >
            <TrailerTimeline clock={clock} width={frame.width} onSeek={seekTo}>
              <IconButton icon="expand" label="Full screen" onPress={enterFull} />
            </TrailerTimeline>
          </Animated.View>

          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              left: side ? side.left : (width - blockWidth) / 2,
              width: side ? side.width : blockWidth,
              bottom: layout.bottom + (wide ? 8 : 12),
              paddingLeft: gutter,
              paddingRight: layout.floating ? 0 : 8,
            }}
          >
            {failure ? (
              <View className="mb-4 flex-row items-center gap-3 rounded-2xl bg-black/60 py-3 pl-4 pr-3" style={{ marginRight: layout.floating ? 0 : 8 }}>
                <Text className="flex-1 text-[14px] leading-[19px] font-label text-white">
                  {failure === "player"
                    ? "The player didn't load. Check your connection."
                    : gone
                      ? "This trailer was taken down."
                      : "This one only plays on YouTube."}
                </Text>
                {failure === "player" ? (
                  <PillButton label="Try again" accessibilityLabel="Try loading the trailer again" onPress={retryPlayer} />
                ) : video ? (
                  <PillButton
                    label={gone ? "Find another" : "Watch there"}
                    accessibilityLabel={gone ? `Search YouTube for the ${show.title} trailer` : `Watch the ${show.title} trailer on YouTube`}
                    onPress={() => openYoutube(video)}
                  />
                ) : null}
              </View>
            ) : null}
            <View pointerEvents="box-none" className={side ? "gap-3" : "flex-row items-end justify-between"}>
              <TrailerCaption
                item={item}
                wide={wide}
                width={side ? side.width : Math.min(wide ? 620 : 420, blockWidth - gutter - railWidth - 20)}
                onOpen={() => actions.open(item)}
              />
              <TrailerRail
                title={show.title}
                row={theatre}
                liked={liked}
                tracked={tracked}
                saving={saving}
                onLike={video ? () => actions.like(item, video, !liked) : undefined}
                onSave={() => (tracked ? actions.open(item, true) : actions.save(item))}
                onYoutube={video ? () => openYoutube(video) : undefined}
              />
            </View>
          </View>
        </>
      )}

      {full ? (
        <View pointerEvents="box-none" style={[{ position: "absolute" }, fullBox]}>
          {controls || userPaused ? (
            <>
              <LinearGradient pointerEvents="none" colors={["#000000b3", "#00000000", "#00000000", "#000000cc"]} locations={[0, 0.3, 0.65, 1]} style={StyleSheet.absoluteFill} />
              <View pointerEvents="box-none" className="flex-row items-center gap-1 px-2 pt-2">
                <IconButton icon="close" label="Leave full screen" onPress={leaveFull} />
                <Text className="flex-1 text-[15px] font-title text-white" numberOfLines={1}>{show.title}</Text>
              </View>
              <View pointerEvents="box-none" style={styles.center}>
                {userPaused ? null : <IconButton icon="pause" size={40} label="Pause trailer" onPress={() => setUserPaused(true)} />}
                {userPaused ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Play trailer" onPress={() => setUserPaused(false)} style={{ width: 110, height: 110 }} />
                ) : null}
              </View>
              <View pointerEvents="box-none" style={{ position: "absolute", left: 24, right: 24, bottom: 4 }}>
                <TrailerTimeline clock={clock} width={fullBox.width - 48} onSeek={seekTo}>
                  <IconButton icon="contract" label="Leave full screen" onPress={leaveFull} />
                </TrailerTimeline>
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {burst ? (
        <View pointerEvents="none" style={{ position: "absolute", left: burst.x - 55, top: burst.y - 80, transform: [{ rotate: `${burst.tilt}deg` }] }}>
          <Animated.View style={burstStyle}>
            <Ionicons name="heart" size={110} color="#ef4444" style={styles.iconShadow} />
          </Animated.View>
        </View>
      ) : null}
    </View>
  );
});

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}

function IconButton({ icon, label, size = 21, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; size?: number; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({ minWidth: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
    >
      <Ionicons name={icon} size={size} color="#fafafa" style={styles.iconShadow} />
    </Pressable>
  );
}

function PillButton({ label, accessibilityLabel, onPress }: { label: string; accessibilityLabel: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className="min-h-11 justify-center rounded-full bg-primary px-4 active:opacity-80"
    >
      <Text className="text-[14px] font-title text-white">{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Oversized so the blur's soft edge falls outside the page.
  wash: { position: "absolute", top: "-10%", left: "-10%", width: "120%", height: "120%", opacity: 0.4 },
  frame: { position: "absolute", overflow: "hidden", backgroundColor: "#000" },
  center: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center" },
  hidden: { opacity: 0 },
  iconShadow: { textShadowColor: "rgba(0,0,0,0.5)", textShadowRadius: 10, textShadowOffset: { width: 0, height: 1 } },
});
