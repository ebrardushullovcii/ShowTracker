import { Ionicons } from "@expo/vector-icons";
import { useIsFocused } from "@react-navigation/native";
import { LinearGradient } from "expo-linear-gradient";
import { StatusBar } from "expo-status-bar";
import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Animated, { FadeInDown, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BrandLoader } from "@/components/BrandLoader";
import { LikedTrailers } from "@/components/trailers/LikedTrailers";
import type { TrailerPageActions } from "@/components/trailers/TrailerPage";
import { TrailerPager, type TrailerPagerHandle } from "@/components/trailers/TrailerPager";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { useOnTabReselect } from "@/hooks/use-tab-reselect";
import {
  useTrailerLibrary,
  useTrailerLikes,
  useTrailerSound,
  type LikedTrailer,
} from "@/hooks/use-trailer-actions";
import { useTrailerFeed } from "@/hooks/use-trailer-feed";
import { checkYoutubeEmbed, resolveTrailer } from "@/lib/api/trailers";
import { youtubeSearchUrl, youtubeWatchUrl } from "@/lib/trailers/pick";
import type { TrailerFeedItem } from "@/lib/trailers/types";

type Section = "feed" | "liked";

/** Height of the title row, below the status bar. */
const BAR = 52;

/** In an app, taking a view out of the layout takes its web views down with it. */
const HIDDEN = Platform.OS === "web" ? ({ display: "none" } as const) : ({ ...StyleSheet.absoluteFillObject, opacity: 0 } as const);

/** A trailer counts as seen once it has been on screen this long. */
const SEEN_AFTER_MS = 2500;

function likedItem(like: LikedTrailer): TrailerFeedItem {
  return {
    key: like.key,
    routeId: `tmdb:${like.mediaType}:${like.tmdbId}`,
    show: {
      id: `tmdb:${like.tmdbId}`,
      mediaType: like.mediaType,
      tmdbId: like.tmdbId,
      title: like.title,
      overview: like.overview ?? undefined,
      posterUrl: like.posterUrl ?? undefined,
      backdropUrl: like.backdropUrl ?? undefined,
      firstAired: like.firstAired ?? undefined,
    },
    videos: [{ key: like.videoKey, name: like.videoName ?? "Trailer", kind: "trailer", official: true }],
  };
}

function useAppActive() {
  const [active, setActive] = useState(AppState.currentState !== "background" && AppState.currentState !== "inactive");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => subscription.remove();
  }, []);
  return active;
}

export function TrailersScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const focused = useIsFocused();
  const appActive = useAppActive();
  const { width: windowWidth } = useWindowDimensions();
  const desktop = Platform.OS === "web" && windowWidth >= DESKTOP_SIDEBAR_BREAKPOINT;
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [view, setView] = useState<Section>("feed");
  // Liked trailers being played: a copy of the list as it was when playback
  // began, so unliking one does not pull its page out from under the viewer.
  const [likedPlayback, setLikedPlayback] = useState<{ items: TrailerFeedItem[]; index: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [full, setFull] = useState(false);

  const feed = useTrailerFeed();
  const { likes, likedKeys, like, unavailable: likesUnavailable } = useTrailerLikes();
  const sound = useTrailerSound();
  const library = useTrailerLibrary();
  const pager = useRef<TrailerPagerHandle>(null);

  // A title page opened over the feed changes the path without unmounting the tab.
  const inFront = focused && appActive && pathname === "/trailers";
  const chrome = useMemo(
    () => ({
      inset: insets.top,
      top: insets.top + BAR,
      // iOS draws its tab bar over the page. Elsewhere the bar sits below it.
      bottom: Platform.OS === "ios" ? Math.max(insets.bottom, 84) : desktop ? 24 : 4,
    }),
    [desktop, insets.bottom, insets.top]
  );

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  const openOutside = useCallback((url: string) => {
    if (Platform.OS === "web") window.open(url, "_blank", "noopener,noreferrer");
    else void Linking.openURL(url).catch(() => setNotice("Couldn't open YouTube."));
  }, []);
  const { save } = library;
  const { blocked: soundBlocked, toggle: toggleSound } = sound;
  const actions = useMemo<TrailerPageActions>(
    () => ({
      like: (item, video, liked) => {
        void like(item, video, liked)?.catch(() => setNotice("Couldn't save that like. Try again."));
      },
      save: (item) => {
        // The button shows that it worked. Only a failure needs words.
        void save(item).then((saved) => {
          if (!saved) setNotice("Couldn't add that to your watchlist. Try again.");
        });
      },
      open: (item, editTracking) => {
        router.push({
          pathname: "/show/[id]",
          params: editTracking ? { id: item.routeId, posterAction: "tracking" } : { id: item.routeId },
        });
      },
      youtube: (_item, video) => openOutside(youtubeWatchUrl(video.key)),
      search: (item) => openOutside(youtubeSearchUrl(item.show.title)),
      isGone: async (video) => (await checkYoutubeEmbed(video.key)) === "gone",
      soundBlocked,
      toggleSound,
      alternates: async (item, tried) => {
        // Its other trailers are for seasons this viewer has already seen.
        if (item.returning) return [];
        const resolved = await resolveTrailer(item.show);
        return (resolved?.videos ?? []).filter((video) => !tried.includes(video.key));
      },
      details: (item) => resolveTrailer(item.show),
    }),
    [like, openOutside, router, save, soundBlocked, toggleSound]
  );

  const { reach, markSeen, items: feedItems } = feed;
  const [feedIndex, setFeedIndex] = useState(0);
  const handleFeedIndex = useCallback(
    (index: number) => {
      setFeedIndex(index);
      reach(index);
    },
    [reach]
  );
  const feedPlaying = inFront && view === "feed";
  const onScreenKey = feedItems[feedIndex]?.key;
  useEffect(() => {
    if (!feedPlaying || !onScreenKey) return;
    const timer = setTimeout(() => markSeen(onScreenKey), SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [feedPlaying, markSeen, onScreenKey]);

  const showFeed = useCallback(() => {
    setView("feed");
    setLikedPlayback(null);
  }, []);
  const showLiked = useCallback(() => {
    setView("liked");
    setLikedPlayback(null);
  }, []);
  useOnTabReselect(
    useCallback(() => {
      if (view === "liked") showLiked();
      else pager.current?.scrollToTop();
    }, [showLiked, view])
  );

  const playingLiked = view === "liked" && likedPlayback !== null;
  const picture = (view === "feed" && feed.status === "ready") || playingLiked;

  return (
    <View
      className="flex-1 bg-bg-base"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((current) =>
          current && current.width === width && current.height === height ? current : { width, height }
        );
      }}
    >
      {size ? (
        <>
          {/* The feed stays mounted behind the Liked view, so coming back resumes where it was. */}
          <View
            style={view === "feed" ? { flex: 1 } : HIDDEN}
            pointerEvents={view === "feed" ? "auto" : "none"}
            accessibilityElementsHidden={view !== "feed"}
            importantForAccessibility={view === "feed" ? "auto" : "no-hide-descendants"}
          >
            {feed.status === "ready" ? (
              <TrailerPager
                ref={pager}
                items={feedItems}
                size={size}
                chrome={chrome}
                visible={!playingLiked}
                playing={feedPlaying}
                muted={sound.muted}
                likedKeys={likedKeys}
                trackedStates={library.states}
                saving={library.saving}
                actions={actions}
                tail={feed.exhausted ? "end" : feed.loadFailed ? "error" : "loading"}
                onRetry={feed.retry}
                onIndexChange={handleFeedIndex}
                onDrop={feed.drop}
                desktop={desktop}
                full={full}
                onFullChange={setFull}
              />
            ) : (
              <View className="flex-1 items-center justify-center px-8" style={{ paddingTop: chrome.top, paddingBottom: chrome.bottom }}>
                {feed.status === "loading" ? (
                  <>
                    <BrandLoader />
                    <Text className="mt-4 text-[14px] font-label text-text-secondary">Finding trailers for you</Text>
                  </>
                ) : (
                  <>
                    <Text className="text-center font-display text-[22px] text-white">
                      {feed.status === "error" ? "Trailers couldn't load" : "No trailers right now"}
                    </Text>
                    <Text className="mt-2 text-center text-[14px] leading-[20px] text-text-secondary">
                      {feed.status === "error"
                        ? "Check your connection and try again."
                        : "Nothing new has a trailer at the moment. Check back soon."}
                    </Text>
                    {feed.status === "error" ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={feed.retry}
                        className="mt-5 min-h-11 justify-center rounded-full bg-primary px-5"
                      >
                        <Text className="text-[14px] font-title text-white">Try again</Text>
                      </Pressable>
                    ) : null}
                  </>
                )}
              </View>
            )}
          </View>

          {view === "liked" ? (
            likedPlayback ? (
              <TrailerPager
                key={`liked:${likedPlayback.items[likedPlayback.index]?.key}`}
                items={likedPlayback.items}
                size={size}
                chrome={chrome}
                visible
                playing={inFront}
                muted={sound.muted}
                startIndex={likedPlayback.index}
                likedKeys={likedKeys}
                trackedStates={library.states}
                saving={library.saving}
                actions={actions}
                tail="none"
                desktop={desktop}
                full={full}
                onFullChange={setFull}
              />
            ) : (
              <LikedTrailers
                likes={likes}
                unavailable={likesUnavailable}
                size={size}
                chrome={chrome}
                onPlay={(index) => setLikedPlayback({ items: (likes ?? []).map(likedItem), index })}
                onBrowse={showFeed}
              />
            )
          ) : null}

          {full ? <StatusBar hidden animated /> : null}
          {full ? null : (
            <>
              {picture ? (
                <LinearGradient
                  pointerEvents="none"
                  colors={["#000000d9", "#00000080", "#00000000"]}
                  locations={[0, 0.55, 1]}
                  style={{ position: "absolute", top: 0, left: 0, right: 0, height: chrome.top }}
                />
              ) : null}
              <View
                pointerEvents="box-none"
                style={{ position: "absolute", top: insets.top, left: 0, right: 0, height: BAR, paddingLeft: view === "liked" ? 4 : 16, paddingRight: 8 }}
                className="flex-row items-center"
              >
                {view === "liked" ? (
                  <ChromeButton
                    icon="chevron-back"
                    size={26}
                    label={playingLiked ? "Back to liked trailers" : "Back to trailers"}
                    onPress={playingLiked ? showLiked : showFeed}
                  />
                ) : null}
                <Text accessibilityRole="header" className="flex-1 font-display text-[24px] text-white" numberOfLines={1}>
                  {view === "liked" ? "Liked" : "Trailers"}
                </Text>
                {picture ? (
                  <ChromeButton
                    icon={sound.muted ? "volume-mute" : "volume-high"}
                    text={sound.muted ? "Sound off" : undefined}
                    label={sound.muted ? "Turn trailer sound on" : "Turn trailer sound off"}
                    role="switch"
                    checked={!sound.muted}
                    onPress={sound.toggle}
                  />
                ) : null}
                {view === "feed" ? (
                  <ChromeButton icon="heart" text="Liked" label="Liked trailers" onPress={showLiked} />
                ) : null}
              </View>
            </>
          )}

          {notice ? (
            <Animated.View
              pointerEvents="none"
              accessibilityLiveRegion="polite"
              entering={FadeInDown.duration(180)}
              exiting={FadeOut.duration(160)}
              style={{ position: "absolute", left: 0, right: 0, bottom: chrome.bottom + 16 }}
              className="items-center px-6"
            >
              <View className="rounded-2xl bg-bg-elevated px-4 py-3">
                <Text className="text-center text-[14px] font-label text-white">{notice}</Text>
              </View>
            </Animated.View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function ChromeButton({
  icon,
  text,
  label,
  size = 22,
  role = "button",
  checked,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  text?: string;
  label: string;
  size?: number;
  role?: "button" | "switch";
  checked?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={role === "switch" ? { checked } : undefined}
      onPress={onPress}
      className="h-11 min-w-[44px] flex-row items-center justify-center gap-1.5 px-2.5 active:opacity-60"
    >
      <Ionicons name={icon} size={size} color="#fafafa" />
      {text ? <Text className="text-[14px] font-label text-white">{text}</Text> : null}
    </Pressable>
  );
}
