import { Ionicons } from "@expo/vector-icons";
import { useIsFocused } from "@react-navigation/native";
import { LinearGradient } from "expo-linear-gradient";
import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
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

type View_ = "feed" | "liked";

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
  const [view, setView] = useState<View_>("feed");
  // Liked trailers being played: a copy of the list as it was when playback
  // began, so unliking one does not pull its page out from under the viewer.
  const [likedPlayback, setLikedPlayback] = useState<{ items: TrailerFeedItem[]; index: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const feed = useTrailerFeed();
  const { likes, likedKeys, like, unavailable: likesUnavailable } = useTrailerLikes();
  const sound = useTrailerSound();
  const library = useTrailerLibrary();
  const pager = useRef<TrailerPagerHandle>(null);

  // A title page opened over the feed changes the path without unmounting the tab.
  const inFront = focused && appActive && pathname === "/trailers";
  const chrome = useMemo(
    () => ({
      top: insets.top + 56,
      // iOS draws its tab bar over the page. Elsewhere the bar sits below it.
      bottom: Platform.OS === "ios" ? Math.max(insets.bottom, 84) + 10 : desktop ? 24 : 14,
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
  const { blocked: soundBlocked } = sound;
  const actions = useMemo<TrailerPageActions>(
    () => ({
      like: (item, video, liked) => {
        void like(item, video, liked)?.catch(() => setNotice("Couldn't save that like. Try again."));
      },
      save: (item) => {
        void save(item).then((saved) =>
          setNotice(saved ? `${item.show.title} is on your watchlist` : "Couldn't add that to your watchlist.")
        );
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
      alternates: async (item, tried) => {
        const resolved = await resolveTrailer(item.show);
        return (resolved?.videos ?? []).filter((video) => !tried.includes(video.key));
      },
    }),
    [like, openOutside, router, save, soundBlocked]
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

  const tabs: { value: View_; label: string }[] = [
    { value: "feed", label: "Trailers" },
    { value: "liked", label: "Liked" },
  ];

  return (
    <View
      className="flex-1 bg-[#050506]"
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
          <View style={view === "feed" ? { flex: 1 } : { display: "none" }}>
            {feed.status === "ready" ? (
              <TrailerPager
                ref={pager}
                items={feedItems}
                size={size}
                chrome={chrome}
                visible={view === "feed"}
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
              />
            ) : (
              <View className="flex-1 items-center justify-center px-8" style={{ paddingTop: chrome.top, paddingBottom: chrome.bottom }}>
                {feed.status === "loading" ? (
                  <>
                    <BrandLoader />
                    <Text className="mt-4 text-[14px] font-label text-text-secondary">Lining up trailers</Text>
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

          <LinearGradient
            pointerEvents="none"
            colors={["#050506e6", "#05050699", "#05050600"]}
            locations={[0, 0.55, 1]}
            style={{ position: "absolute", top: 0, left: 0, right: 0, height: chrome.top + 28 }}
          />
          <View
            pointerEvents="box-none"
            style={{ position: "absolute", top: insets.top + 6, left: 0, right: 0, height: 44, paddingHorizontal: 12 }}
            className="flex-row items-center justify-center"
          >
            {likedPlayback ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back to liked trailers"
                onPress={showLiked}
                hitSlop={8}
                style={{ position: "absolute", left: 12 }}
                className="h-10 w-10 items-center justify-center rounded-full bg-white/10"
              >
                <Ionicons name="chevron-back" size={22} color="#fafafa" />
              </Pressable>
            ) : null}
            <View accessibilityRole="tablist" className="flex-row items-center gap-6">
              {tabs.map((tab) => {
                const selected = view === tab.value;
                return (
                  <Pressable
                    key={tab.value}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    hitSlop={8}
                    onPress={tab.value === "feed" ? showFeed : showLiked}
                    className="items-center py-1.5"
                  >
                    <Text
                      className={`text-[17px] ${selected ? "font-display text-white" : "font-label text-white/60"}`}
                      style={{ textShadowColor: "rgba(0,0,0,0.5)", textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } }}
                    >
                      {tab.label}
                    </Text>
                    <View className={`mt-1 h-[3px] w-6 rounded-full ${selected ? "bg-white" : "bg-transparent"}`} />
                  </Pressable>
                );
              })}
            </View>
            {view === "feed" || likedPlayback ? (
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={sound.muted ? "Turn trailer sound on" : "Turn trailer sound off"}
                accessibilityState={{ checked: !sound.muted }}
                onPress={sound.toggle}
                hitSlop={8}
                style={{ position: "absolute", right: 12 }}
                className="h-10 flex-row items-center gap-1.5 rounded-full bg-white/10 px-3"
              >
                <Ionicons name={sound.muted ? "volume-mute" : "volume-high"} size={20} color="#fafafa" />
                {sound.muted && size.width >= 480 ? (
                  <Text className="text-[13px] font-label text-white">Sound off</Text>
                ) : null}
              </Pressable>
            ) : null}
          </View>

          {notice ? (
            <View
              pointerEvents="none"
              accessibilityLiveRegion="polite"
              style={{ position: "absolute", left: 0, right: 0, top: chrome.top + 4 }}
              className="items-center px-6"
            >
              <View className="rounded-full bg-bg-elevated px-4 py-2.5">
                <Text className="text-center text-[13px] font-label text-white" numberOfLines={2}>
                  {notice}
                </Text>
              </View>
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
