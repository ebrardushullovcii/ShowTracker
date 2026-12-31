import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  interpolate,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { TrailerCaption } from "@/components/trailers/TrailerCaption";
import { PICTURE_IS_BARE, TrailerPlayer } from "@/components/trailers/TrailerPlayer";
import { PopIcon, TrailerRail } from "@/components/trailers/TrailerRail";
import { TrailerTimeline } from "@/components/trailers/TrailerTimeline";
import { selectionFeedback } from "@/lib/feedback";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { TrackedTitleState } from "@/lib/trailers/candidates";
import { createTrailerClock } from "@/lib/trailers/clock";
import type { TrailerLayout } from "@/lib/trailers/layout";
import { isVideoSpecificError, type TrailerPlayerMessage } from "@/lib/trailers/player-document";
import type { PlayerRequest, TrailerStage } from "@/lib/trailers/stage";
import { DOUBLE_TAP_MS, SKIP_GOES_ON_MS, createTapReader, skipTo, type Side } from "@/lib/trailers/taps";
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
  toggleSound: () => void;
  /** Other trailers of the same title, for when the ones at hand cannot be played. */
  alternates: (item: TrailerFeedItem, tried: readonly string[]) => Promise<TrailerVideo[]>;
  /** Artwork and facts for an item that was stored without them. */
  details: (item: TrailerFeedItem) => Promise<TrailerFeedItem | null>;
};

type TrailerPageProps = {
  item: TrailerFeedItem;
  layout: TrailerLayout;
  /** Its place in the feed, and how far the feed is scrolled. */
  place: number;
  offset: SharedValue<number>;
  /** How far something soft hanging on the pages is behind them, in points. */
  behind: SharedValue<number>;
  /** The feed opens on this page: its key art makes way for the picture. Every other page arrives open. */
  opening: boolean;
  /** This is the page the swipe came to rest on, playing or not. */
  landed: boolean;
  /** This is the page on screen and the feed is in view: play. */
  active: boolean;
  /** Keep a player loaded: this page is on screen, or a swipe away. */
  preload: boolean;
  /** The players stand behind the page, which asks for one here and leaves its picture frame open. */
  stage?: TrailerStage;
  muted: boolean;
  liked: boolean;
  tracked?: TrackedTitleState;
  /** On a desktop there is a button for full screen. A phone is turned sideways instead. */
  canExpand: boolean;
  /** The picture fills a desktop's screen, or the whole window. */
  full: boolean;
  onFullChange: (full: boolean) => void;
  /** A finger is holding the trailer at double speed: the feed keeps still. */
  onHoldChange: (held: boolean) => void;
  /** Changes when the viewer asks to pause or resume from the keyboard. */
  pauseSignal: number;
  actions: TrailerPageActions;
  /** Nothing of this title could be played. */
  onUnplayable?: (item: TrailerFeedItem) => void;
  /** Provided when opened as a standalone overlay from Show Details. */
  onClose?: () => void;
  /** A certain video was asked for, like a clip or a featurette, and not just the title's trailer. */
  clip?: boolean;
};

/** A finger that rests this long plays the trailer at double speed until it lifts. */
const HOLD_MS = 350;
const HOLD_RATE = 2;
/** Players that may break on one trailer before it says that something is wrong. */
const MAX_REBUILDS = 2;
/** A start slower than this gets a spinner. Most take about a second. */
const SLOW_START_MS = 1500;
/**
 * In the apps: a trailer that has not started by now gets a new player. The
 * second wait is longer, for a slow connection. After it the page says so.
 */
const STUCK_MS = [10_000, 20_000];
/** On the web: a trailer that has not started with sound by now is tried without. */
const SILENT_RETRY_MS = 4000;
/** And by now YouTube's own player is uncovered, so its play button or its message can be reached. */
const HAND_OVER_MS = 8000;
const SHADE = ["#09090b00", "#09090b99", "#09090bf0", "#09090b"] as const;
const SHADE_STOPS = [0.35, 0.6, 0.85, 1] as const;
/** The key art making way for the picture as the feed opens: unhurried, with a small bounce at the end. */
const SETTLE = { mass: 1, stiffness: 85, damping: 12 };
/** How far it stretches for what the spring goes past its end: a few hundredths of its size. */
const STRETCH = 0.5;
/** By then the art is in its place, and the time line fades in. */
const OPENED_MS = 520;
const LINE_MS = 220;
/** On a page that is leaving the words dim, and are gone before they reach the bar at the top. Shares of a page, and what is left of them there. */
const WORDS_FADE = { away: [0.35, 0.65, 0.9], left: [1, 0.45, 0] };
/** How much of the pull each part of a page gives in to. The buttons are the loosest. */
const GIVE = { line: 0.03, words: 0.07, buttons: 0.11 };
const GIVE_MAX = 24;
/**
 * How far a part is from its place. Takes the value, not the shared value: a
 * style only follows the shared values it reads itself, not those a helper reads.
 */
function give(behind: number, share: number) {
  "worklet";
  return Math.max(-GIVE_MAX, Math.min(GIVE_MAX, behind * share));
}
/** A swipe has carried a page off the screen by then. A browser clears up on the same thread it moves things on, so there it waits for the next page to have opened. */
const GONE_MS = Platform.OS === "web" ? 900 : 500;
const BURST = 110;
/** Room for the time line and buttons under a picture that fills a desktop's screen. */
const FULL_BAR = 64;
/** The lower edge of an iPhone listens for the swipe that leaves the app. */
const OFF_THE_EDGE = 16;
/** On a phone held sideways the buttons go beside the picture, where this much is left there. */
const BESIDE = 52;
const web = Platform.OS === "web";

function sized(url: string | undefined, width: "w300" | "w780" | "w1280") {
  return toHttpsImageUrl(url).replace(/\/t\/p\/w\d+\//, `/t/p/${width}/`);
}

export const TrailerPage = memo(function TrailerPage({
  item: given,
  layout,
  place,
  offset,
  behind,
  opening,
  landed,
  active,
  preload,
  stage,
  muted,
  liked,
  tracked,
  canExpand,
  full,
  onFullChange,
  onHoldChange,
  pauseSignal,
  actions,
  onUnplayable,
  onClose,
  clip = false,
}: TrailerPageProps) {
  const standalone = typeof onClose === "function";
  const { width, height, wide, frame, poster, side, sideways } = layout;
  /** Nothing but the picture. */
  const bare = full || sideways;
  // No room for a poster under the picture: wide artwork fills the page behind it.
  const theatre = wide || side !== null;
  const viewport = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const opens = opening && !reduceMotion;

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
        ? { ...given, mediaBucket: details.mediaBucket, show: { ...details.show, ...definedOnly(given.show) }, art: details.art, foreign: details.foreign, tagline: details.tagline, runtimeMinutes: details.runtimeMinutes }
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
  const [buffering, setBuffering] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [credit, setCredit] = useState<{ title: string; channel: string } | null>(null);
  const [seek, setSeek] = useState<{ seconds: number } | null>(null);
  const [clock] = useState(createTrailerClock);
  const triedAlternates = useRef(false);
  const rebuilds = useRef(0);
  const video = videos[Math.min(videoIndex, videos.length - 1)];

  const wantPlaying = active && !userPaused && !failure;
  // Swiped away, a trailer whose paused picture would show more than the picture
  // plays on until its page is out of sight.
  const [leaving, setLeaving] = useState(false);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    setLeaving(!PICTURE_IS_BARE && !active && !landed);
  }
  // The page's own still covers the frame until the player says it is playing. A
  // playing video is never covered. A paused one is only where YouTube would
  // otherwise lay its title and buttons over it.
  // On the web one that will not start is uncovered too, for the viewer to press
  // play in YouTube's own player or to read why it does not.
  const [handedOver, setHandedOver] = useState(false);
  const covered = (!started && !handedOver) || failure !== null || (userPaused && !PICTURE_IS_BARE);
  const starting = wantPlaying && (!started || buffering);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [starting]);

  // Not every browser says that it refused to start a trailer, or says so in time.
  const waiting = web && wantPlaying && !started;
  useEffect(() => {
    if (!waiting || muted) return;
    const timer = setTimeout(actions.soundBlocked, SILENT_RETRY_MS);
    return () => clearTimeout(timer);
  }, [actions, muted, videoIndex, waiting]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setHandedOver(true), HAND_OVER_MS);
    return () => {
      clearTimeout(timer);
      setHandedOver(false);
    };
  }, [attempt, videoIndex, waiting]);

  const waits = useRef(0);
  // A player that has only just come up gets the whole time again.
  const [boots, setBoots] = useState(0);
  const stuck = !web && wantPlaying && !started;
  useEffect(() => {
    if (!stuck) return;
    const timer = setTimeout(() => {
      waits.current += 1;
      if (waits.current < STUCK_MS.length) setAttempt((current) => current + 1);
      else setFailure("player");
    }, STUCK_MS[Math.min(waits.current, STUCK_MS.length - 1)]);
    return () => clearTimeout(timer);
  }, [attempt, boots, stuck, videoIndex]);

  const rewind = useCallback(() => {
    setStarted(false);
    setBuffering(false);
  }, []);

  // Kept beside the state: a finger can lift before the hold has been drawn.
  const holding = useRef(false);
  const letGo = useCallback(() => {
    if (!holding.current) return;
    holding.current = false;
    setHeld(false);
    onHoldChange(false);
  }, [onHoldChange]);

  useEffect(() => {
    if (active) return;
    // Leaving a page closes it and forgets a manual pause: coming back plays again.
    setUserPaused(false);
    letGo();
    if (full) onFullChange(false);
    if (landed) {
      // Something opened over the page. The picture waits under it as it is,
      // unless YouTube would lay its own things over a paused one.
      if (!(PICTURE_IS_BARE && preload)) rewind();
      return;
    }
    // A page that is swiped away looks the same until it is out of sight.
    const timer = setTimeout(() => {
      setLeaving(false);
      rewind();
    }, GONE_MS);
    return () => clearTimeout(timer);
  }, [active, full, landed, letGo, onFullChange, preload, rewind]);

  const handledSignal = useRef(pauseSignal);
  useEffect(() => {
    if (handledSignal.current === pauseSignal) return;
    handledSignal.current = pauseSignal;
    if (active) setUserPaused((paused) => !paused);
  }, [active, pauseSignal]);

  const tryNextVideo = useCallback(() => {
    rewind();
    setCredit(null);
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
        // A player that starts from nothing has no picture yet.
        case "boot":
          rewind();
          setBoots((count) => count + 1);
          break;
        case "ready":
          setFailure((current) => (current === "player" ? null : current));
          break;
        case "state":
          if (message.state === 1) {
            waits.current = 0;
            setStarted(true);
          }
          // It ended and starts over: back to the still, like any other start.
          else if (message.state === 0) rewind();
          setBuffering(message.state === 3);
          break;
        case "credit":
          setCredit({ title: message.title, channel: message.channel });
          break;
        case "progress":
          clock.set({ time: message.time, duration: message.duration });
          break;
        case "blocked":
          actions.soundBlocked();
          break;
        case "stalled":
          rewind();
          // Another player goes on from the same place. The stage sees to it by itself.
          rebuilds.current += 1;
          if (rebuilds.current > MAX_REBUILDS) setFailure("player");
          else if (!stage) setAttempt((current) => current + 1);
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
    [actions, clock, rewind, stage, tryNextVideo]
  );

  const seekTo = useCallback(
    (seconds: number) => {
      clock.set({ ...clock.get(), time: seconds });
      setSeek({ seconds });
    },
    [clock]
  );

  // Coming back to a trailer starts it over. One that was only interrupted goes on.
  const left = useRef(false);
  useEffect(() => {
    if (!landed) return;
    if (left.current) seekTo(0);
    return () => {
      left.current = true;
      clock.set({ time: 0, duration: 0 });
    };
  }, [clock, landed, seekTo]);

  const startAt = useCallback(() => clock.get().time, [clock]);
  const request = useMemo<PlayerRequest | null>(
    () =>
      preload && !failure && video
        ? {
            videoKey: video.key,
            captionsWithSound: item.foreign,
            playing: wantPlaying || (leaving && started),
            rate: held && wantPlaying ? HOLD_RATE : 1,
            seek,
            startAt,
            attempt,
            onMessage: handleMessage,
          }
        : null,
    [attempt, failure, handleMessage, held, item.foreign, leaving, preload, seek, startAt, started, video, wantPlaying]
  );
  useLayoutEffect(() => {
    stage?.set(given.key, request);
  }, [given.key, request, stage]);
  useLayoutEffect(() => () => stage?.set(given.key, null), [given.key, stage]);

  // --- Motion -------------------------------------------------------------
  // A swipe is movement enough: pages arrive open, and only their words and
  // buttons give a little. The feed's first page has an opening (see OpeningArt).
  const away = useDerivedValue(() => Math.abs(offset.value / height - place), [height, place]);
  const loose = reduceMotion ? 0 : 1;
  // Out of sight nothing has to move, and a page that stands still costs no frame.
  const lineStyle = useAnimatedStyle(() => ({ transform: [{ translateY: away.value < 1 ? loose * give(behind.value, GIVE.line) : 0 }] }), [loose]);
  const captionStyle = useAnimatedStyle(() => ({ transform: [{ translateY: away.value < 1 ? loose * give(behind.value, GIVE.words) : 0 }] }), [loose]);
  const railStyle = useAnimatedStyle(() => ({ transform: [{ translateY: away.value < 1 ? loose * give(behind.value, GIVE.buttons) : 0 }] }), [loose]);

  const cover = useSharedValue(1);
  useEffect(() => {
    cover.value = withTiming(covered ? 1 : 0, { duration: covered ? 100 : 280 });
  }, [cover, covered]);
  const coverStyle = useAnimatedStyle(() => ({ opacity: cover.value }));
  // Held at double speed, only the trailer is left on the page.
  const words = useSharedValue(1);
  useEffect(() => {
    words.value = withTiming(held ? 0 : 1, { duration: 160 });
  }, [held, words]);
  const wordsStyle = useAnimatedStyle(() => ({
    opacity: words.value * interpolate(away.value, WORDS_FADE.away, WORDS_FADE.left, "clamp"),
  }));

  // Behind the bar at the top a page is black. On its way it brings its own art there instead.
  const lidStyle = useAnimatedStyle(() => ({ opacity: interpolate(away.value, [0.02, 0.16], [0, 1], "clamp") }));

  const [burst, setBurst] = useState<BurstAt | null>(null);

  // --- Touch --------------------------------------------------------------
  const [readTap] = useState(createTapReader);
  const [skip, setSkip] = useState<{ side: Side; seconds: number } | null>(null);
  useEffect(() => {
    if (!skip) return;
    const timer = setTimeout(() => setSkip(null), SKIP_GOES_ON_MS);
    return () => clearTimeout(timer);
  }, [skip]);
  const singleTap = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toldEarly = useRef(false);
  useEffect(() => () => {
    if (singleTap.current) clearTimeout(singleTap.current);
  }, []);

  const handleTap = (event: GestureResponderEvent) => {
    const point = event.nativeEvent as { locationX?: number; locationY?: number; offsetX?: number; offsetY?: number; timestamp?: number; timeStamp?: number };
    // When the finger did it, not when a busy app came round to it.
    const at = point.timestamp ?? point.timeStamp ?? Date.now();
    const x = point.locationX ?? point.offsetX ?? width / 2;
    const y = point.locationY ?? point.offsetY ?? height / 2;
    const { left, top, width: across, height: down } = frameBox;
    const onPicture = x >= left && x <= left + across && y >= top && y <= top + down;
    const skipSide: Side | null = onPicture
      ? x < left + across / 2 ? -1 : 1
      : standalone
        ? x < width / 2 ? -1 : 1
        : null;
    const meaning = readTap(at, skipSide);
    if (meaning.kind === "single") {
      const pauseOrPlay = () => {
        singleTap.current = null;
        toldEarly.current = !failure;
        if (!failure) setUserPaused((value) => !value);
      };
      toldEarly.current = false;
      if (singleTap.current) clearTimeout(singleTap.current);
      singleTap.current = setTimeout(pauseOrPlay, DOUBLE_TAP_MS);
      return;
    }
    if (singleTap.current) clearTimeout(singleTap.current);
    singleTap.current = null;
    // The first tap had already been taken for a single one.
    if (toldEarly.current) setUserPaused((value) => !value);
    toldEarly.current = false;
    if (meaning.kind === "skip") {
      const { time, duration } = clock.get();
      if (failure || !duration) return;
      selectionFeedback();
      seekTo(skipTo(time, duration, meaning.side));
      setSkip({ side: meaning.side, seconds: meaning.seconds });
      return;
    }
    if (standalone) return;
    // Beside the picture a double tap likes. It never takes a like away.
    setBurst({ id: at, x, y, tilt: Math.random() * 30 - 15 });
    selectionFeedback();
    if (video) actions.like(item, video, true);
  };

  const canHold = (standalone || !web) && wantPlaying && started;
  const hold = () => {
    selectionFeedback();
    holding.current = true;
    setHeld(true);
    onHoldChange(true);
  };
  // On web, releasing a pointer outside the window or blurring must still restore 1x.
  useEffect(() => {
    if (!web || !held) return;
    const release = () => letGo();
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      window.removeEventListener("blur", release);
    };
  }, [held, letGo]);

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
    rebuilds.current = 0;
    waits.current = 0;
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
  // On a desktop the page itself goes full screen, or fills the window when the
  // browser does not allow that. A phone only has to be turned (see TrailersScreen).
  const [browserFull, setBrowserFull] = useState(false);
  const page = useRef<View>(null);
  const enterFull = () => {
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
  };
  const leaveFull = useCallback(() => {
    if (web && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    onFullChange(false);
  }, [onFullChange]);
  useEffect(() => {
    if (!web || !full) return;
    const wasNative = !!document.fullscreenElement;
    const onChange = () => {
      if (wasNative && !document.fullscreenElement) onFullChange(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        leaveFull();
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    // Standalone TrailerViewer owns Escape exclusively so one Escape never leaves
    // fullscreen and also dismisses the overlay.
    if (!standalone) window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (!standalone) window.removeEventListener("keydown", onKey, true);
    };
  }, [full, leaveFull, onFullChange, standalone]);

  const spaceWidth = browserFull ? viewport.width : width;
  const spaceHeight = browserFull ? viewport.height : height;
  const fullWidth = Math.min(spaceWidth, Math.max(0, spaceHeight - FULL_BAR) * (16 / 9));
  const fullBox = { left: (spaceWidth - fullWidth) / 2, top: 0, width: fullWidth, height: (fullWidth * 9) / 16 };
  const frameBox = full ? fullBox : frame;

  const soundButton = (
    <IconButton
      icon={muted ? "volume-mute" : "volume-high"}
      label={muted ? "Turn trailer sound on" : "Turn trailer sound off"}
      onPress={actions.toggleSound}
    />
  );
  const closeButton = onClose ? (
    <IconButton
      icon="close"
      label="Close trailer"
      onPress={onClose}
    />
  ) : null;
  const likeButton = !standalone && video ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={liked ? `Remove like from ${show.title}` : `Like the ${show.title} trailer`}
      accessibilityState={{ selected: liked }}
      onPress={() => actions.like(item, video, !liked)}
      style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
    >
      <PopIcon icon="heart" on={liked} size={26} />
    </Pressable>
  ) : null;
  // The video that was asked for, by its own name: not every one is a trailer.
  const what = clip && original ? `“${original.name}”` : `the ${show.title} trailer`;
  const trouble = failure ? (
    <View className="flex-row items-center gap-3 rounded-2xl bg-black/60 py-3 pl-4 pr-3">
      <Text className="flex-1 text-[14px] leading-[19px] font-label text-white">
        {failure === "player"
          ? "The player didn't load. Check your connection."
          : gone
            ? clip ? `${what} was taken down.` : "This trailer was taken down."
            : clip ? `${what} only plays on YouTube.` : "This one only plays on YouTube."}
      </Text>
      {failure === "player" ? (
        <PillButton label="Try again" accessibilityLabel="Try loading the trailer again" onPress={retryPlayer} />
      ) : video ? (
        <PillButton
          label={gone ? (clip ? "Search YouTube" : "Find another") : "Watch there"}
          accessibilityLabel={gone ? `Search YouTube for ${what}` : `Watch ${what} on YouTube`}
          onPress={() => openYoutube(video)}
        />
      ) : null}
    </View>
  ) : null;

  const posterUrl = item.art?.poster ?? sized(show.posterUrl ?? show.backdropUrl, "w780");
  const backdropUrl = sized(show.backdropUrl ?? show.posterUrl, wide ? "w1280" : "w780");
  // Blurred anyway, so the smallest one does. Unpacked it takes a seventh of the room.
  const lidUrl = sized(show.backdropUrl ?? show.posterUrl, "w300");
  const gutter = layout.floating ? 0 : 16;
  const railWidth = standalone ? 0 : wide ? 210 : 60;
  const blockWidth = wide || layout.floating ? Math.max(layout.column, Math.min(width - 32, 480)) : width;

  return (
    <View ref={page} style={{ width, height, backgroundColor: stage ? "transparent" : "#000", overflow: "hidden" }}>
      {theatre && backdropUrl && !bare ? (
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

      {!theatre && !bare && backdropUrl ? (
        <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 0, right: 0, top: 0, height: frame.top, overflow: "hidden" }, lidStyle]}>
          <Image accessible={false} source={{ uri: lidUrl }} blurRadius={web ? 24 : 10} resizeMode="cover" fadeDuration={0} style={styles.lid} />
        </Animated.View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failure ? (clip ? what : `${show.title} trailer`) : `${wantPlaying ? "Pause" : "Play"} ${what}`}
        accessibilityHint={
          standalone
            ? "Double tap a side to skip 10 seconds. Touch and hold for double speed."
            : `Double tap a side of the picture to skip 10 seconds, or below it to like.${web ? "" : " Touch and hold for double speed."}`
        }
        onPress={handleTap}
        delayLongPress={HOLD_MS}
        onLongPress={canHold ? hold : undefined}
        onPressOut={letGo}
        style={[StyleSheet.absoluteFill, web ? ({ cursor: "default" } as object) : null]}
      />

      {/* pointerEvents as props throughout: "box-none" is dropped from a style on the web. */}
      <View
        pointerEvents={handedOver ? "auto" : "none"}
        style={[styles.frame, stage ? null : styles.black, { borderRadius: theatre && !bare ? 16 : 0 }, frameBox]}
      >
        {request && !stage ? <TrailerPlayer key={attempt} {...request} muted={muted || leaving} touchable={handedOver} /> : null}
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.black, coverStyle]}>
          {backdropUrl ? (
            <Image accessible={false} source={{ uri: backdropUrl }} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} />
          ) : null}
        </Animated.View>
        {active && userPaused ? (
          <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(160)} pointerEvents="none" style={[styles.center, styles.dim]}>
            <Ionicons name="play" size={bare ? 64 : 54} color="#fafafa" style={styles.iconShadow} />
          </Animated.View>
        ) : null}
        {slow && !handedOver ? (
          <View pointerEvents="none" style={styles.center}>
            <View className="h-12 w-12 items-center justify-center rounded-full bg-black/55">
              <ActivityIndicator color="#fafafa" />
            </View>
          </View>
        ) : null}
      </View>

      {/* Hidden rather than removed while the picture is all there is: the art is still in place when it shrinks back. */}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, bare ? styles.hidden : null]}>
        {theatre ? (
          opens && backdropUrl ? <OpeningBackdrop url={backdropUrl} /> : null
        ) : (
          <KeyArt opens={opens} poster={poster} width={width}>
            {posterUrl ? (
              <Image accessible={false} source={{ uri: posterUrl }} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} />
            ) : null}
            {/* Its upper edge is a shadow, never a cut. */}
            <LinearGradient
              colors={["#000000", "#00000080", "#00000000"]}
              locations={[0, 0.45, 1]}
              style={{ position: "absolute", left: 0, right: 0, top: 0, height: 96 }}
            />
          </KeyArt>
        )}
      </View>

      {bare ? null : (
        <>
          {theatre ? null : (
            <LinearGradient
              pointerEvents="none"
              colors={SHADE}
              locations={[0, 0.36, 0.74, 1]}
              style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: Math.min(height * 0.62, layout.bottom + 390) }}
            />
          )}

          <Animated.View
            pointerEvents="box-none"
            style={[{ position: "absolute", left: frame.left, top: frame.top + frame.height, width: frame.width }, lineStyle]}
          >
            {/* It never lies across the art of the opening. */}
            <Animated.View pointerEvents="box-none" entering={opens ? FadeIn.delay(OPENED_MS).duration(LINE_MS) : undefined}>
              <TrailerTimeline clock={clock} width={frame.width} onSeek={seekTo}>
                {canExpand ? <IconButton icon="expand" label="Full screen" onPress={enterFull} /> : null}
              </TrailerTimeline>
            </Animated.View>
          </Animated.View>

          <Animated.View
            pointerEvents="box-none"
            style={[
              {
                position: "absolute",
                left: side ? side.left : (width - blockWidth) / 2,
                width: side ? side.width : blockWidth,
                bottom: layout.bottom + (wide ? 8 : 12),
                paddingLeft: gutter,
                paddingRight: layout.floating ? 0 : 8,
              },
              wordsStyle,
            ]}
          >
            {trouble ? <View className="mb-4" style={{ marginRight: layout.floating ? 0 : 8 }}>{trouble}</View> : null}
            <View pointerEvents="box-none" className={side ? "gap-3" : "flex-row items-end justify-between"}>
              <Animated.View pointerEvents="box-none" style={captionStyle}>
                <TrailerCaption
                  item={item}
                  wide={wide}
                  width={side ? side.width : Math.min(wide ? 620 : 420, blockWidth - gutter - railWidth - (standalone ? 16 : 20))}
                  credit={(PICTURE_IS_BARE || standalone) && !failure && video ? (credit ?? { title: video.name, channel: "" }) : null}
                  standalone={standalone}
                  onOpen={standalone ? undefined : () => actions.open(item)}
                  onCredit={video ? () => openYoutube(video) : undefined}
                />
              </Animated.View>
              {standalone ? null : (
                <Animated.View pointerEvents="box-none" style={railStyle}>
                  <TrailerRail
                    title={show.title}
                    row={theatre}
                    liked={liked}
                    tracked={tracked}
                    onLike={video ? () => actions.like(item, video, !liked) : undefined}
                    onSave={() => (tracked ? actions.open(item, true) : actions.save(item))}
                    onYoutube={video ? () => openYoutube(video) : undefined}
                  />
                </Animated.View>
              )}
            </View>
          </Animated.View>
        </>
      )}

      {sideways ? (
        <>
          {/* Words and time only lie on a paused picture. */}
          {userPaused || trouble ? (
            <View pointerEvents="box-none" style={[{ position: "absolute" }, frame]}>
              <Text className="px-5 pt-4 text-[17px] font-title text-white" style={styles.iconShadow} numberOfLines={1}>
                {show.title}
              </Text>
              <View pointerEvents="box-none" style={{ position: "absolute", left: 24, right: 24, bottom: trouble ? 20 : OFF_THE_EDGE }}>
                {trouble ?? <TrailerTimeline clock={clock} width={frame.width - 48} onSeek={seekTo} />}
              </View>
            </View>
          ) : null}
          {/* The corners, not the middle: a camera may be there. */}
          {closeButton && (frame.left >= BESIDE || userPaused || !!trouble) ? (
            <View
              pointerEvents="box-none"
              style={{ position: "absolute", left: Math.max(4, (frame.left - 44) / 2), top: 10 }}
            >
              {closeButton}
            </View>
          ) : null}
          {frame.left >= BESIDE || userPaused || !!trouble ? (
            <View
              pointerEvents="box-none"
              style={{ position: "absolute", right: Math.max(4, (frame.left - 44) / 2), top: 10, bottom: frame.left >= BESIDE ? 10 : 48, justifyContent: "space-between" }}
            >
              {soundButton}
              {likeButton}
            </View>
          ) : null}
        </>
      ) : full ? (
        <>
          {trouble ? (
            <View pointerEvents="box-none" style={{ position: "absolute", left: 24, right: 24, bottom: Math.max(24, spaceHeight - fullBox.height + 16), alignItems: "center" }}>
              <View style={{ width: "100%", maxWidth: 480 }}>{trouble}</View>
            </View>
          ) : null}
          <View style={{ position: "absolute", left: 24, width: spaceWidth - 48, top: fullBox.height }}>
            <TrailerTimeline clock={clock} width={spaceWidth - 48} onSeek={seekTo}>
              {soundButton}
              {likeButton}
              <IconButton icon="contract" label="Leave full screen" onPress={leaveFull} />
              {closeButton}
            </TrailerTimeline>
          </View>
        </>
      ) : null}

      {/* In the row under the picture, or on it when it fills the screen. */}
      {held ? (
        <View
          pointerEvents="none"
          style={[
            { position: "absolute", alignItems: "center" },
            bare ? [frameBox, { paddingTop: 16 }] : { left: frame.left, width: frame.width, top: frame.top + frame.height + 18 },
          ]}
        >
          <SpeedBadge />
        </View>
      ) : null}

      {/* On the side that was tapped. Nothing may lie on a playing YouTube picture, so there it goes just below. */}
      {skip ? (
        <View
          pointerEvents="none"
          style={[
            { position: "absolute", justifyContent: "center" },
            PICTURE_IS_BARE || bare ? frameBox : { left: frame.left, width: frame.width, top: frame.top + frame.height + 14 },
          ]}
        >
          <View style={{ width: "50%", alignItems: "center", alignSelf: skip.side < 0 ? "flex-start" : "flex-end" }}>
            <Animated.View entering={FadeIn.duration(80)} exiting={FadeOut.duration(220)} accessibilityLiveRegion="polite">
              <Text className="text-[24px] font-title text-white" style={styles.iconShadow}>
                {skip.side < 0 ? "−" : "+"}
                {skip.seconds}
              </Text>
            </Animated.View>
          </View>
        </View>
      ) : null}

      {burst ? <HeartBurst key={burst.id} at={burst} /> : null}
    </View>
  );
});

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}

type ArtBox = TrailerLayout["poster"];

/** The title's key art under the picture. */
function KeyArt({ opens, poster, width, children }: { opens: boolean; poster: ArtBox; width: number; children: ReactNode }) {
  const box = { position: "absolute", left: 0, top: poster.top, width, height: poster.height } as const;
  return opens ? (
    <OpeningArt box={box} poster={poster}>
      {children}
    </OpeningArt>
  ) : (
    <View style={box}>{children}</View>
  );
}

/** The feed opens with its first title's key art over the whole page. From there it makes way for the picture, on a soft spring. */
function OpeningArt({ box, poster, children }: { box: ViewStyle; poster: ArtBox; children: ReactNode }) {
  const settle = useSharedValue(0);
  useEffect(() => {
    settle.value = withSpring(1, SETTLE);
  }, [settle]);
  const style = useAnimatedStyle(() => {
    const left = Math.max(0, 1 - settle.value);
    // It bounces by stretching from its upper edge. Moving on past its place, it
    // would open a gap under the picture.
    const over = Math.max(0, settle.value - 1);
    return {
      transform: [{ translateY: -poster.top * left }, { scale: 1 + (poster.coverScale - 1) * left + STRETCH * over }],
    };
  }, [poster.coverScale, poster.top]);
  return <Animated.View style={[box, { transformOrigin: "top" }, style]}>{children}</Animated.View>;
}

/** The same on a wide page, where the art fades. */
function OpeningBackdrop({ url }: { url: string }) {
  const left = useSharedValue(1);
  useEffect(() => {
    left.value = withTiming(0, { duration: OPENED_MS });
  }, [left]);
  const style = useAnimatedStyle(() => ({ opacity: left.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]}>
      <Image accessible={false} source={{ uri: url }} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} />
      <LinearGradient colors={SHADE} locations={SHADE_STOPS} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

type BurstAt = { id: number; x: number; y: number; tilt: number };

/** The heart that answers a double tap. */
function HeartBurst({ at }: { at: BurstAt }) {
  const scale = useSharedValue(0.5);
  const fade = useSharedValue(0);
  useEffect(() => {
    fade.value = withSequence(withTiming(1, { duration: 60 }), withDelay(420, withTiming(0, { duration: 260 })));
    scale.value = withSpring(1, { stiffness: 380, damping: 13, mass: 0.6 });
  }, [fade, scale]);
  const style = useAnimatedStyle(() => ({ opacity: fade.value, transform: [{ scale: scale.value }] }));
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: at.x - BURST / 2, top: at.y - BURST / 2, transform: [{ rotate: `${at.tilt}deg` }] }}>
      <Animated.View style={style}>
        <Ionicons name="heart" size={BURST} color="#ef4444" style={styles.iconShadow} />
      </Animated.View>
    </View>
  );
}

/** Double speed, while a finger holds the trailer. */
function SpeedBadge() {
  return (
    <Animated.View
      entering={FadeIn.duration(120)}
      exiting={FadeOut.duration(120)}
      accessibilityLiveRegion="polite"
      style={styles.badge}
    >
      <Text className="text-[13px] font-title text-white">{HOLD_RATE}x</Text>
      <Ionicons name="play-forward" size={13} color="#fafafa" />
    </Animated.View>
  );
}

function IconButton({
  icon,
  label,
  style,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  style?: StyleProp<ViewStyle>;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="active:opacity-60"
      style={[{ minWidth: 44, height: 44, alignItems: "center", justifyContent: "center" }, style]}
    >
      <Ionicons name={icon} size={21} color="#fafafa" style={styles.iconShadow} />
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
  // Its soft lower edge lies behind the picture, for a page that comes to rest.
  lid: { position: "absolute", left: "-8%", top: "-30%", width: "116%", height: "160%", opacity: 0.7 },
  frame: { position: "absolute", overflow: "hidden" },
  center: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center" },
  badge: { flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 16, backgroundColor: "rgba(0,0,0,0.55)", paddingHorizontal: 12, paddingVertical: 5 },

  black: { backgroundColor: "#000" },
  dim: { backgroundColor: "rgba(0,0,0,0.4)" },
  hidden: { opacity: 0 },
  iconShadow: { textShadowColor: "rgba(0,0,0,0.5)", textShadowRadius: 10, textShadowOffset: { width: 0, height: 1 } },
});
