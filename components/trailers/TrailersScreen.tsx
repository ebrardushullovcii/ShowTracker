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
import { FilteredEnd, TrailerFilterTrigger, TrailerTypeFilter } from "@/components/trailers/TrailerTypeFilter";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { useFillsScreen } from "@/hooks/use-fills-screen";
import { useTrailerReselect } from "@/hooks/use-trailer-reselect";
import {
  useTrailerLibrary,
  useTrailerLikes,
  useTrailerSound,
  type LikedTrailer,
} from "@/hooks/use-trailer-actions";
import { useTrailerFeeds } from "@/hooks/use-trailer-feeds";
import { checkYoutubeEmbed, resolveTrailer } from "@/lib/api/trailers";
import { deviceStorage } from "@/lib/auth/token-storage";
import { selectionFeedback } from "@/lib/feedback";
import { TYPES_STORAGE_KEY, decodeTypes, encodeTypes, normalizeTypes } from "@/lib/trailers/filter";
import { youtubeSearchUrl, youtubeWatchUrl } from "@/lib/trailers/pick";
import type { TrailerFeedItem, TrailerScope, TrailerType } from "@/lib/trailers/types";

type Section = "feed" | "liked";

const SCOPES: { value: TrailerScope; label: string }[] = [
  { value: "upcoming", label: "Upcoming" },
  { value: "out", label: "All time" },
];
const SCOPE_STORAGE_KEY = "showtracker.trailers.tab.v1";

/** Height of the title row, below the status bar. */
const BAR = 52;
const BAR_RIGHT = 8;

/** Lower than this and wider than tall is a phone held sideways. */
const SIDEWAYS_UNDER = 500;
/** What is turned by hand is touched. A low browser window on a desktop is not. */
const IN_HAND = Platform.OS !== "web" || (typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);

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

  const [types, setTypes] = useState<TrailerType[] | null>(null);
  const [draft, setDraft] = useState<TrailerType[] | null>(null);
  const [trailingWidth, setTrailingWidth] = useState(88);
  const trigger = useRef<View>(null);
  // Load both preferences before either feed can open.
  const [scope, setScope] = useState<TrailerScope | null>(null);
  useEffect(() => {
    let cancelled = false;
    const read = (key: string) => Promise.resolve(deviceStorage.getItem(key)).catch(() => null);
    void Promise.all([read(SCOPE_STORAGE_KEY), read(TYPES_STORAGE_KEY)]).then(([stored, selection]) => {
      if (cancelled) return;
      setTypes(decodeTypes(selection));
      setScope((current) => current ?? (stored === "out" ? "out" : "upcoming"));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  // A title page opened over the feed changes the path without unmounting the tab.
  const inFront = focused && appActive && pathname === "/trailers";
  const feed = useTrailerFeeds(scope, inFront, types);
  const { likes, likedKeys, like, unavailable: likesUnavailable } = useTrailerLikes();
  const sound = useTrailerSound();
  const library = useTrailerLibrary();
  const pager = useRef<TrailerPagerHandle>(null);

  const playingLiked = view === "liked" && likedPlayback !== null;
  const picture = (view === "feed" && feed.status === "ready") || playingLiked;
  // With a trailer in front, turning the phone fills the screen with it, and turning it back brings the page back.
  const sideways = IN_HAND && picture && size !== null && size.width > size.height && size.height < SIDEWAYS_UNDER;
  const onTrailersRoute = focused && pathname === "/trailers";
  useFillsScreen({ turns: onTrailersRoute && picture, fills: onTrailersRoute && sideways });
  const chrome = useMemo(
    () => ({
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

  const { reach, prepare, markSeen, items: feedItems, index: feedIndex, refresh, cancelRefresh } = feed;
  const handleFeedIndex = useCallback(
    (index: number) => {
      if (!scope) return;
      reach(index);
      // Someone who swipes is staying, and may look at the other one too.
      if (index > 0) prepare(scope === "out" ? "upcoming" : "out");
    },
    [prepare, reach, scope]
  );
  const chooseScope = useCallback(
    (next: TrailerScope) => {
      if (next === scope) {
        pager.current?.scrollToTop();
        return;
      }
      selectionFeedback();
      setScope(next);
      void deviceStorage.setItem(SCOPE_STORAGE_KEY, next);
    },
    [scope]
  );
  // Once there are players they stay, whatever the other tab is still loading.
  const [hasPlayers, setHasPlayers] = useState(false);
  if (feed.status === "ready" && !hasPlayers) setHasPlayers(true);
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
  const [refreshing, setRefreshing] = useState(false);
  const currentRefresh = useRef<Promise<unknown> | null>(null);
  const stopRefresh = useCallback(() => {
    if (!currentRefresh.current) return;
    currentRefresh.current = null;
    cancelRefresh();
    setRefreshing(false);
  }, [cancelRefresh]);
  useEffect(() => {
    if (!feedPlaying) return;
    return stopRefresh;
  }, [feedPlaying, stopRefresh]);
  useTrailerReselect(
    inFront,
    useCallback(() => {
      if (!inFront) return;
      if (view === "liked") return showLiked();
      if (currentRefresh.current || feed.status === "loading") return;
      const work = refresh();
      if (!work) return;
      currentRefresh.current = work;
      selectionFeedback();
      setNotice(null);
      setRefreshing(true);
      void work.then((result) => {
        if (currentRefresh.current !== work) return;
        currentRefresh.current = null;
        setRefreshing(false);
        if (result === "failed") setNotice("Couldn't refresh trailers. Try again.");
        if (result === "unchanged") setNotice("No new trailers right now.");
      });
    }, [feed.status, inFront, refresh, showLiked, view])
  );

  const compact = (size?.width ?? windowWidth) < 640;
  const narrow = (size?.width ?? windowWidth) < 360;
  const canFilter = view === "feed" && !full && !sideways;
  const filterOpen = canFilter && draft !== null;
  useEffect(() => {
    if (!canFilter || !inFront) setDraft(null);
  }, [canFilter, inFront]);
  const closeFilter = useCallback(() => {
    setDraft(null);
    if (Platform.OS === "web") trigger.current?.focus();
  }, []);
  const applyTypes = (selection: TrailerType[]) => {
    const next = normalizeTypes(selection);
    if (!types || next.join() === types.join()) return;
    stopRefresh();
    setTypes(next);
    void deviceStorage.setItem(TYPES_STORAGE_KEY, encodeTypes(next));
  };
  const applyDraft = () => {
    if (!draft) return;
    closeFilter();
    applyTypes(draft);
  };
  const filteredEnd = types?.length && scope ? (
    <FilteredEnd types={types} scope={scope} empty={!feedItems.length} seeOut={() => chooseScope("out")} clear={() => applyTypes([])} />
  ) : null;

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
            {hasPlayers && scope ? (
              <TrailerPager
                ref={pager}
                feed={`${scope}:${feed.revision}`}
                startIndex={Math.min(feedIndex, Math.max(0, feedItems.length - 1))}
                items={feedItems}
                size={size}
                chrome={chrome}
                sideways={sideways}
                visible={!playingLiked}
                playing={feedPlaying}
                muted={sound.muted}
                likedKeys={likedKeys}
                trackedStates={library.states}
                actions={actions}
                tail={feed.exhausted ? "end" : feed.loadFailed ? "error" : "loading"}
                onward={scope === "upcoming" ? { label: "See what's already out", onPress: () => chooseScope("out") } : undefined}
                filterOpen={filterOpen}
                filteredEnd={filteredEnd}
                onRetry={feed.retry}
                onSwipeStart={stopRefresh}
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
                ) : feed.status === "empty" && filteredEnd ? filteredEnd : (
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
                sideways={sideways}
                visible
                playing={inFront}
                muted={sound.muted}
                startIndex={likedPlayback.index}
                likedKeys={likedKeys}
                trackedStates={library.states}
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

          {sideways && Platform.OS === "android" ? <StatusBar hidden animated /> : null}
          {full || sideways ? null : (
            <>
              {picture ? (
                <LinearGradient
                  pointerEvents="none"
                  colors={["#000000d9", "#00000080", "#00000000"]}
                  locations={[0, 0.55, 1]}
                  style={{ position: "absolute", top: 0, left: 0, right: 0, height: chrome.top }}
                />
              ) : null}
              {canFilter ? (
                <TrailerTypeFilter
                  draft={draft}
                  onChange={setDraft}
                  onApply={applyDraft}
                  onCancel={closeFilter}
                  anchor={size.width - BAR_RIGHT - trailingWidth}
                  width={size.width}
                  top={chrome.top + 4}
                  touch={IN_HAND}
                />
              ) : null}
              <View
                pointerEvents="box-none"
                style={{ position: "absolute", top: insets.top, left: 0, right: 0, height: BAR, paddingLeft: view === "liked" ? 4 : narrow ? 8 : 16, paddingRight: BAR_RIGHT }}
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
                {view === "liked" ? (
                  <Text accessibilityRole="header" className="flex-1 font-display text-[24px] text-white" numberOfLines={1}>
                    Liked
                  </Text>
                ) : (
                  <View accessibilityRole="tablist" accessibilityLabel="Trailers" pointerEvents={filterOpen ? "none" : "box-none"} className="flex-1 flex-row items-center" style={{ gap: narrow ? 14 : 20 }}>
                    {SCOPES.map(({ value, label }) => {
                      const selected = value === scope;
                      return (
                        <Pressable
                          key={value}
                          accessibilityRole="tab"
                          accessibilityState={{ selected }}
                          aria-selected={selected}
                          hitSlop={8}
                          onPress={() => chooseScope(value)}
                          className="h-11 shrink justify-center active:opacity-60"
                        >
                          <Text
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            maxFontSizeMultiplier={1.15}
                            style={{ fontSize: narrow ? 18 : 20 }}
                            className={`font-display ${selected ? "text-white" : "text-white/50"}`}
                          >
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
                {view === "feed" && types ? (
                  <TrailerFilterTrigger
                    ref={trigger}
                    types={types}
                    compact={compact}
                    expanded={filterOpen}
                    onPress={() => {
                      if (filterOpen) return applyDraft();
                      stopRefresh();
                      setDraft(types);
                    }}
                  />
                ) : null}
                <View
                  className="flex-row items-center"
                  onLayout={({ nativeEvent: { layout } }) => setTrailingWidth(layout.width)}
                >
                  {picture ? (
                    <ChromeButton
                      icon={sound.muted ? "volume-mute" : "volume-high"}
                      text={!compact && sound.muted ? "Sound off" : undefined}
                      label={sound.muted ? "Turn trailer sound on" : "Turn trailer sound off"}
                      role="switch"
                      checked={!sound.muted}
                      onPress={filterOpen ? applyDraft : sound.toggle}
                    />
                  ) : null}
                  {view === "feed" ? (
                    <ChromeButton icon="heart" text={compact ? undefined : "Liked"} label="Liked trailers" onPress={showLiked} />
                  ) : null}
                </View>
              </View>
            </>
          )}

          {notice || refreshing ? (
            <Animated.View
              pointerEvents="none"
              accessibilityLiveRegion="polite"
              entering={FadeInDown.duration(180)}
              exiting={FadeOut.duration(160)}
              style={{ position: "absolute", left: 0, right: 0, bottom: chrome.bottom + 16 }}
              className="items-center px-6"
            >
              <View className="rounded-2xl bg-bg-elevated px-4 py-3">
                <Text className="text-center text-[14px] font-label text-white">{refreshing ? "Refreshing trailers…" : notice}</Text>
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
      {text ? <Text maxFontSizeMultiplier={1.15} className="text-[14px] font-label text-white">{text}</Text> : null}
    </Pressable>
  );
}
