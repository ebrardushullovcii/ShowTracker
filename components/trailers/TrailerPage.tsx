import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { TrailerPlayer } from "@/components/trailers/TrailerPlayer";
import { useDelayedLoading } from "@/hooks/use-delayed-loading";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { TrackedTitleState } from "@/lib/trailers/candidates";
import { releaseLabel, type TrailerLayout } from "@/lib/trailers/layout";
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
  /** Changes when the viewer asks to pause or resume from the keyboard. */
  pauseSignal: number;
  actions: TrailerPageActions;
  /** Nothing of this title could be played. */
  onUnplayable?: (item: TrailerFeedItem) => void;
};

const DOUBLE_TAP_MS = 280;
const TRACKED_LABEL: Record<TrackedTitleState, string> = {
  watchlist: "Saved",
  watching: "Watching",
  watched: "Watched",
  dropped: "Dropped",
};

function sharpArtwork(url: string | undefined, width: number) {
  const https = toHttpsImageUrl(url);
  // The feed's artwork is sized for a phone. A desktop frame is wider than that.
  return width > 780 ? https.replace("/t/p/w780/", "/t/p/w1280/") : https;
}

function RailButton({
  icon,
  label,
  color = "#fafafa",
  busy,
  accessibilityLabel,
  selected,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  color?: string;
  busy?: boolean;
  accessibilityLabel: string;
  selected?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, busy }}
      disabled={busy}
      hitSlop={4}
      onPress={onPress}
      className="items-center"
      style={({ pressed }) => (pressed ? { transform: [{ scale: 0.92 }] } : undefined)}
    >
      <View style={styles.railIcon}>
        {busy ? <ActivityIndicator size="small" color="#fafafa" /> : <Ionicons name={icon} size={24} color={color} />}
      </View>
      <Text className="mt-1 text-[11px] font-label text-white" style={styles.shadowed} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export const TrailerPage = memo(function TrailerPage({
  item,
  layout,
  active,
  preload,
  muted,
  liked,
  tracked,
  saving,
  pauseSignal,
  actions,
  onUnplayable,
}: TrailerPageProps) {
  const { show } = item;
  const [videos, setVideos] = useState(item.videos);
  const [videoIndex, setVideoIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  // "video": nothing of this title can be embedded. "player": the player itself did not load.
  const [failure, setFailure] = useState<"video" | "player" | null>(null);
  const [started, setStarted] = useState(false);
  const [playerState, setPlayerState] = useState(-1);
  const [userPaused, setUserPaused] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;
  const cover = useRef(new Animated.Value(1)).current;
  const triedAlternates = useRef(false);
  const video = videos[Math.min(videoIndex, videos.length - 1)];

  const wantPlaying = active && !userPaused && !failure;
  // Ended (0) is the instant before the trailer starts over.
  const showVideo = wantPlaying && started && (playerState === 1 || playerState === 3 || playerState === 0);
  const waiting = useDelayedLoading(wantPlaying && !showVideo);

  useEffect(() => {
    // Leaving a page forgets a manual pause: coming back plays again.
    if (!active) setUserPaused(false);
  }, [active]);

  const handledSignal = useRef(pauseSignal);
  useEffect(() => {
    if (handledSignal.current === pauseSignal) return;
    handledSignal.current = pauseSignal;
    if (active) setUserPaused((paused) => !paused);
  }, [active, pauseSignal]);

  useEffect(() => {
    if (preload) return;
    // The player was unloaded. The next one starts from nothing.
    setStarted(false);
    setPlayerState(-1);
  }, [preload]);

  useEffect(() => {
    Animated.timing(cover, {
      toValue: showVideo ? 0 : 1,
      duration: showVideo ? 220 : 140,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [cover, showVideo]);

  const tryNextVideo = useCallback(() => {
    setStarted(false);
    setPlayerState(-1);
    progress.setValue(0);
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
      .alternates(item, videos.map((entry) => entry.key))
      .then((more) => {
        if (!more.length) {
          setFailure("video");
          return;
        }
        setVideos((current) => [...current, ...more]);
        setVideoIndex((current) => current + 1);
      })
      .catch(() => setFailure("video"));
  }, [actions, item, progress, videoIndex, videos]);

  const handleMessage = useCallback(
    (message: TrailerPlayerMessage) => {
      switch (message.type) {
        case "ready":
          setFailure((current) => (current === "player" ? null : current));
          break;
        case "state":
          setPlayerState(message.state);
          if (message.state === 1) setStarted(true);
          break;
        case "progress":
          progress.setValue(Math.min(1, message.time / message.duration));
          break;
        case "blocked":
          actions.soundBlocked();
          break;
        case "error":
          if (isVideoSpecificError(message.code)) tryNextVideo();
          else setFailure("player");
          break;
      }
    },
    [actions, progress, tryNextVideo]
  );

  const burst = useSharedValue(0);
  const burstStyle = useAnimatedStyle(() => ({
    opacity: burst.value,
    transform: [{ scale: 0.6 + burst.value * 0.5 }],
  }));
  const lastTap = useRef(0);
  const singleTap = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (singleTap.current) clearTimeout(singleTap.current);
  }, []);

  const handleTap = () => {
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) {
      // Double tap: like. It never takes a like away.
      lastTap.current = 0;
      if (singleTap.current) clearTimeout(singleTap.current);
      burst.value = withSequence(withTiming(1, { duration: 160 }), withDelay(380, withTiming(0, { duration: 220 })));
      if (video) actions.like(item, video, true);
      return;
    }
    lastTap.current = now;
    singleTap.current = setTimeout(() => {
      if (!failure) setUserPaused((paused) => !paused);
    }, DOUBLE_TAP_MS);
  };

  useEffect(() => {
    if (failure === "video") onUnplayable?.(item);
  }, [failure, item, onUnplayable]);

  // An unplayable video is usually one whose owner switched embedding off: it
  // still plays on YouTube. One that was deleted does not, so link to a search.
  const [gone, setGone] = useState(false);
  const original = item.videos[0];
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
    setUserPaused(true);
    if (failure === "video" && gone) actions.search(item);
    else actions.youtube(item, failure === "video" ? (original ?? target) : target);
  };

  const retryPlayer = () => {
    setFailure(null);
    setStarted(false);
    setPlayerState(-1);
    setAttempt((current) => current + 1);
  };

  const mediaLabel = show.mediaType === "movie" ? "Movie" : "Series";
  const meta = [
    releaseLabel(show.firstAired, Date.now()),
    typeof show.rating === "number" && show.rating > 0 ? `★ ${show.rating.toFixed(1)}` : null,
    item.runtimeMinutes && show.mediaType === "movie"
      ? `${Math.floor(item.runtimeMinutes / 60)}h ${item.runtimeMinutes % 60}m`.replace(/^0h /, "")
      : null,
    show.genres?.slice(0, 2).join(", ") || null,
  ].filter(Boolean);
  const blurb = show.overview?.trim() || item.tagline;
  const gutter = layout.floating ? 0 : 16;
  const poster = toHttpsImageUrl(show.posterUrl ?? show.backdropUrl);
  const backdrop = sharpArtwork(show.backdropUrl ?? show.posterUrl, layout.column);

  return (
    <View style={{ width: layout.width, height: layout.height, backgroundColor: "#050506", overflow: "hidden" }}>
      {poster ? (
        <Image
          aria-hidden
          accessible={false}
          source={{ uri: poster }}
          blurRadius={Platform.OS === "web" ? 36 : 28}
          resizeMode="cover"
          fadeDuration={0}
          style={styles.wash}
        />
      ) : null}
      <LinearGradient
        pointerEvents="none"
        colors={["#050506b3", "#05050633", "#05050666", "#050506eb"]}
        locations={[0, 0.28, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failure ? `${show.title} trailer` : wantPlaying ? "Pause trailer" : "Play trailer"}
        accessibilityHint="Double tap to like"
        onPress={handleTap}
        style={[StyleSheet.absoluteFill, Platform.OS === "web" ? ({ cursor: "default" } as object) : null]}
      />

      {/* pointerEvents as props throughout: "box-none" is dropped from a style on the web. */}
      <View
        pointerEvents="box-none"
        style={{ flex: 1, alignItems: "center", paddingTop: layout.top, paddingBottom: layout.bottom }}
      >
        <View pointerEvents="none" style={styles.spacer} />
        <View
          pointerEvents="none"
          style={{
            width: layout.column,
            height: layout.frameHeight,
            borderRadius: layout.floating ? 18 : 0,
            overflow: "hidden",
            backgroundColor: "#000",
          }}
        >
          {preload && !failure && video ? (
            <TrailerPlayer
              key={`${video.key}:${attempt}`}
              videoKey={video.key}
              playing={wantPlaying}
              muted={muted}
              onMessage={handleMessage}
            />
          ) : null}
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: cover }]}>
            {backdrop ? (
              <Image
                accessible={false}
                source={{ uri: backdrop }}
                resizeMode="cover"
                fadeDuration={0}
                style={StyleSheet.absoluteFill}
              />
            ) : null}
            {failure || (active && userPaused) ? <View style={[StyleSheet.absoluteFill, styles.dim]} /> : null}
            <View style={styles.center}>
              {failure ? null : active && userPaused ? (
                <View style={styles.playBadge}>
                  <Ionicons name="play" size={30} color="#fafafa" style={{ marginLeft: 3 }} />
                </View>
              ) : waiting ? (
                <ActivityIndicator color="#fafafa" />
              ) : null}
            </View>
          </Animated.View>
          <Reanimated.View style={[styles.center, burstStyle]}>
            <Ionicons name="heart" size={96} color="#ef4444" />
          </Reanimated.View>
        </View>

        <View style={[styles.progressTrack, { width: layout.column - (layout.floating ? 36 : 0) }]}>
          <Animated.View
            style={[
              styles.progressFill,
              { width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) },
            ]}
          />
        </View>

        {failure ? (
          <View style={{ width: layout.column, paddingHorizontal: gutter, marginTop: 14 }}>
            <View className="flex-row items-center gap-3 rounded-2xl bg-black/50 px-4 py-3">
              <Ionicons name="alert-circle-outline" size={22} color="#fbbf24" />
              <Text className="flex-1 text-[13px] font-label text-white">
                {failure === "player"
                  ? "The player didn't load. Check your connection."
                  : gone
                    ? "This trailer was taken down. Look for another on YouTube."
                    : "This trailer can only be played on YouTube."}
              </Text>
              {failure === "player" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Try loading the trailer again"
                  onPress={retryPlayer}
                  className="min-h-9 justify-center rounded-full bg-white/15 px-4"
                >
                  <Text className="text-[13px] font-title text-white">Retry</Text>
                </Pressable>
              ) : video ? (
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={
                    gone ? `Search YouTube for the ${show.title} trailer` : `Watch the ${show.title} trailer on YouTube`
                  }
                  onPress={() => openYoutube(video)}
                  className="min-h-9 flex-row items-center gap-1.5 rounded-full bg-primary px-4"
                >
                  <Ionicons name="logo-youtube" size={16} color="#fff" />
                  <Text className="text-[13px] font-title text-white">{gone ? "Search" : "Watch"}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        <View pointerEvents="none" style={styles.spacer} />

        <View
          pointerEvents="box-none"
          style={{
            width: layout.column,
            paddingHorizontal: gutter,
            flexDirection: "row",
            alignItems: "flex-end",
            gap: 12,
          }}
        >
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`${show.title}. Open details`}
            onPress={() => actions.open(item)}
            style={{ flex: 1, paddingBottom: 2 }}
          >
            <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
              <View className="rounded-md bg-white/15 px-1.5 py-0.5">
                <Text className="text-[11px] font-title uppercase tracking-wide text-white">{mediaLabel}</Text>
              </View>
              {meta.length ? (
                <Text className="text-[13px] font-label text-white/80" style={styles.shadowed} numberOfLines={1}>
                  {meta.join("  ·  ")}
                </Text>
              ) : null}
            </View>
            <Text
              accessibilityRole="header"
              className="mt-2 font-display text-[23px] leading-[28px] text-white"
              style={styles.shadowed}
              numberOfLines={2}
            >
              {show.title}
            </Text>
            {blurb ? (
              <Text
                className="mt-1.5 text-[14px] leading-[20px] text-white/80"
                style={styles.shadowed}
                numberOfLines={layout.wide ? 2 : 3}
              >
                {blurb}
              </Text>
            ) : null}
            <View className="mt-2 flex-row items-center gap-1">
              <Text className="text-[13px] font-title text-white">Details</Text>
              <Ionicons name="chevron-forward" size={14} color="#fafafa" />
              {video ? (
                <Text className="ml-2 flex-1 text-[12px] font-label text-white/60" numberOfLines={1}>
                  {video.name}
                </Text>
              ) : null}
            </View>
          </Pressable>

          <View
            style={
              layout.wide
                ? { flexDirection: "row", gap: 22, alignItems: "flex-start", paddingBottom: 6 }
                : { gap: 14, alignItems: "center", width: 56 }
            }
          >
            <RailButton
              icon={liked ? "heart" : "heart-outline"}
              color={liked ? "#ef4444" : "#fafafa"}
              label={liked ? "Liked" : "Like"}
              selected={liked}
              accessibilityLabel={liked ? `Remove like from ${show.title}` : `Like the ${show.title} trailer`}
              onPress={() => video && actions.like(item, video, !liked)}
            />
            <RailButton
              icon={tracked === "watched" ? "checkmark-circle" : tracked ? "bookmark" : "bookmark-outline"}
              color={tracked ? "#ef4444" : "#fafafa"}
              label={tracked ? TRACKED_LABEL[tracked] : "Watchlist"}
              selected={!!tracked}
              busy={saving}
              accessibilityLabel={
                tracked ? `${show.title} is in your library. Edit tracking` : `Add ${show.title} to your watchlist`
              }
              onPress={() => (tracked ? actions.open(item, true) : actions.save(item))}
            />
            {video ? (
              <RailButton
                icon="logo-youtube"
                label="YouTube"
                accessibilityLabel={`Open the ${show.title} trailer on YouTube`}
                onPress={() => openYoutube(video)}
              />
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  // Oversized so the blur's soft edge falls outside the page.
  wash: { position: "absolute", top: "-8%", left: "-8%", width: "116%", height: "116%", opacity: 0.9 },
  spacer: { flex: 1 },
  dim: { backgroundColor: "rgba(5,5,6,0.45)" },
  center: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center" },
  playBadge: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(9,9,11,0.6)",
  },
  progressTrack: { height: 2, backgroundColor: "rgba(255,255,255,0.16)", overflow: "hidden" },
  progressFill: { height: 2, backgroundColor: "#ef4444" },
  railIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  shadowed: { textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } },
});
