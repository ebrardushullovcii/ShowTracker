import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "convex/react";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BrandLoader } from "@/components/BrandLoader";
import { useDetailTitle } from "@/components/DetailTitle";
import { EPISODE_PANEL_WIDTH, EpisodeDrawerFrame } from "@/components/episode/EpisodeDrawerFrame";
import { EpisodeCrew, EpisodeSection, GuestStars, WatchHistoryCard } from "@/components/episode/EpisodeSections";
import { ArtGrid } from "@/components/media/ArtGrid";
import type { ArtSession } from "@/components/media/ArtViewer";
import { MediaTrouble } from "@/components/media/StillsPanel";
import { VideoGrid } from "@/components/media/VideoGrid";
import { Pulse } from "@/components/Pulse";
import { SheetScrollView } from "@/components/Sheet";
import { useSheetMetrics } from "@/components/sheetLayout";
import { WatchCheck } from "@/components/WatchCheck";
import { api } from "@/convex/_generated/api";
import { useEpisodeDetails } from "@/hooks/use-episode-details";
import type { NormalizedEpisode, NormalizedShow } from "@/lib/api/types";
import {
  airCountdown,
  episodeArt,
  episodeBadge,
  episodeCode,
  episodeKeyOf,
  fittingLabel,
  isSpoilerProtected,
  revealedAfter,
  summarizeWatchHistory,
  watchAction,
  type EpisodeNeighbor,
  type ProgressStatus,
  type SavedWatch,
  type WatchAction,
} from "@/lib/episodes/details";
import { selectionFeedback } from "@/lib/feedback";
import { toHttpsImageUrl } from "@/lib/image-url";
import { artRows } from "@/lib/media/layout";
import type { GalleryVideo } from "@/lib/media/types";
import type { EpisodeRewatchState } from "@/lib/tracking/home-rewatch";

export type DrawerNeighbor = EpisodeNeighbor | null;

type EpisodeDrawerProps = {
  show: NormalizedShow;
  episode: NormalizedEpisode;
  originalLanguage?: string;
  /** How many drawers this one lies on. */
  depth: number;
  watched: boolean;
  /** As the server has it: a mark that is still being saved does not count. Null until known. */
  savedAsWatched: boolean | null;
  progress: ProgressStatus;
  isUpdating: boolean;
  watchCount?: number;
  availability: { isReleased: boolean; canMarkEarly?: boolean; dateLabel: string; stateLabel: string };
  /** Where it stands in the rewatch on Home, if it is part of one. */
  rewatch?: EpisodeRewatchState;
  previous: DrawerNeighbor;
  next: DrawerNeighbor;
  /** Seasons whose episodes could not be loaded. */
  failedSeasons: Record<number, string | null>;
  error: string | null;
  onStep: (episode: NormalizedEpisode) => void;
  onLoadSeason: (seasonNumber: number) => void;
  onReloadProgress: () => void;
  /** The same as the check on the episode's row. */
  onWatchPress: (episode: NormalizedEpisode) => void;
  onOpenArt: (session: ArtSession) => void;
  onOpenVideo: (video: GalleryVideo) => void;
  onClose: () => void;
};

/** Counts down on its own while the drawer is open. */
function useNow(running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

function StepButton({ way, neighbor, oneSeason, currentSeason, failed, onStep, onRetry }: {
  way: "previous" | "next";
  neighbor: DrawerNeighbor;
  oneSeason: boolean;
  currentSeason: number;
  failed: boolean;
  onStep: (episode: NormalizedEpisode) => void;
  onRetry: (seasonNumber: number) => void;
}) {
  const back = way === "previous";
  const word = back ? "Previous" : "Next";
  const waiting = neighbor?.kind === "season" && !failed;
  const disabled = !neighbor || waiting;
  const target = neighbor?.kind === "episode" ? neighbor.episode : null;
  const season = neighbor?.kind === "season" ? neighbor.seasonNumber : null;
  const label = target
    ? `${word} episode, ${oneSeason ? "" : `season ${target.seasonNumber}, `}episode ${target.episodeNumber}`
    : waiting ? `Loading the ${back ? "previous" : "next"} season`
    : season !== null ? `Try loading season ${season} again`
    : `No ${back ? "previous" : "next"} episode`;
  const text = target
    ? target.seasonNumber === currentSeason ? `E${target.episodeNumber}` : `S${target.seasonNumber} E${target.episodeNumber}`
    : season !== null ? `S${season}` : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy: waiting }}
      disabled={disabled}
      onPress={() => {
        if (target) onStep(target);
        else if (season !== null) onRetry(season);
      }}
      className={`min-h-[52px] w-[60px] items-center justify-center gap-0.5 rounded-[16px] bg-bg-surface hover:bg-bg-elevated active:bg-bg-elevated ${neighbor ? "" : "opacity-35"}`}
      style={{ borderCurve: "continuous" }}
    >
      {waiting ? <BrandLoader micro /> : (
        <Ionicons
          name={neighbor && !target ? "refresh" : back ? "chevron-back" : "chevron-forward"}
          size={18}
          color="#f4f4f5"
        />
      )}
      {text ? (
        <Text maxFontSizeMultiplier={1.2} numberOfLines={1} className="text-[11px] font-title text-text-secondary">{text}</Text>
      ) : null}
    </Pressable>
  );
}

const ACTION_STYLE: Partial<Record<WatchAction["kind"], string>> = {
  mark: "bg-red-600 hover:bg-red-500",
  options: "border border-success/30 bg-success/10",
  early: "border border-warning/30 bg-warning/10",
  rewatch: "border border-[#a5b4fc]/40 bg-[#a5b4fc]/15",
};
const REWATCHED_STYLE = "border border-[#a5b4fc]/25 bg-[#a5b4fc]/10";

const MAX_ACTION_SCALE = 1.3;

export function EpisodeDrawer(props: EpisodeDrawerProps) {
  const { show, episode, watched, progress, isUpdating, availability, onOpenArt } = props;
  const { isDesktop } = useSheetMetrics();
  const { width, fontScale } = useWindowDimensions();
  // What the buttons beside it, the gaps, its padding and its icon leave.
  const actionRoom = (isDesktop ? EPISODE_PANEL_WIDTH : width) - 224;
  const insets = useSafeAreaInsets();
  const scroller = useRef<ScrollView>(null);
  const oneSeason = show.mediaType === "anime";
  const key = episodeKeyOf(episode);
  const title = episode.name?.trim() || `Episode ${episode.episodeNumber}`;
  const { details, status, retry } = useEpisodeDetails(show, episode, props.originalLanguage);

  const [revealed, setRevealed] = useState<string | null>(null);
  const { savedAsWatched } = props;
  const covered = isSpoilerProtected({ key, watched: savedAsWatched }, revealed);
  const before = useRef<SavedWatch>({ key, watched: savedAsWatched });
  useEffect(() => {
    const now = { key, watched: savedAsWatched };
    const last = before.current;
    // While progress is loaded anew, what was known before stays.
    if (now.key === last.key && now.watched === null) return;
    before.current = now;
    setRevealed((current) => revealedAfter(current, last, now));
  }, [key, savedAsWatched]);
  useEffect(() => {
    scroller.current?.scrollTo({ y: 0, animated: false });
  }, [key]);

  const { mediaType, tmdbId, anilistId, malId, tvmazeId, imdbId, title: showTitle } = show;
  const { seasonNumber, episodeNumber } = episode;
  const historyArgs = useMemo(() => ({
    show: { mediaType, tmdbId, anilistId, malId, tvmazeId, imdbId, title: showTitle, lastUpdated: 0 },
    season: seasonNumber,
    episode: episodeNumber,
  }), [anilistId, episodeNumber, imdbId, malId, mediaType, seasonNumber, showTitle, tmdbId, tvmazeId]);
  // Not while a first mark is being saved. A rewatch keeps the card, and the new date appears in it.
  const saved = watched && savedAsWatched === true;
  const record = useQuery(api.shows.getEpisodeWatchHistory, saved ? historyArgs : "skip");

  const art = useMemo(() => episodeArt(episode, show, details), [details, episode, show]);
  const { still, gallery } = art;
  const overview = episode.overview?.trim() || details?.overview;
  const runtime = episode.runtime ?? details?.runtime;
  const badge = episodeBadge(episode, details?.type, oneSeason);
  const now = useNow(!availability.isReleased);
  const countdown = availability.isReleased ? null : airCountdown(episode, now);
  const action = watchAction({ watched, progress, isUpdating, watchCount: props.watchCount, availability, rewatch: props.rewatch });

  const videos = details?.videos ?? [];
  const guests = details?.guests ?? [];
  const hidden = [
    overview ? "synopsis" : null,
    still ? "stills" : null,
    videos.length ? "clips" : null,
    guests.length ? "guest stars" : null,
  ].filter((name): name is string => name !== null);
  const hiddenText = hidden.length > 1 ? `${hidden.slice(0, -1).join(", ")} and ${hidden[hidden.length - 1]}` : hidden[0];

  const { compactTitle, onScroll } = useDetailTitle(title, isDesktop ? 330 : 230);
  const heroUrl = still ? (covered ? art.blurUrl : still.url ? toHttpsImageUrl(still.url) : `https://image.tmdb.org/t/p/w780${still.path}`) : art.fallbackUrl;
  const openStill = (session: ArtSession) => {
    // The grid leaves out the one at the top. The viewer has them all.
    onOpenArt(still ? { ...session, items: [still, ...session.items], index: session.index + 1 } : session);
  };
  const awaitsStills = status === "loading" && !covered && availability.isReleased && show.mediaType === "tv";
  const nothingYet = status === "ready" && !hidden.length && !details?.directors.length && !details?.writers.length;

  const step = (way: "previous" | "next") => {
    const neighbor = props[way];
    return (
      <StepButton
        way={way}
        neighbor={neighbor}
        oneSeason={oneSeason}
        currentSeason={episode.seasonNumber}
        failed={neighbor?.kind === "season" && !!props.failedSeasons[neighbor.seasonNumber]}
        onStep={(target) => {
          selectionFeedback();
          props.onStep(target);
        }}
        onRetry={props.onLoadSeason}
      />
    );
  };

  return (
    <EpisodeDrawerFrame depth={props.depth} compactTitle={compactTitle} label={`Episode details, ${title}`} onClose={props.onClose}>
      <View className="min-h-0 flex-1">
        <SheetScrollView ref={scroller} className="flex-1" onScroll={onScroll}>
          {heroUrl ? (
            <Pressable
              disabled={!still || covered}
              accessibilityRole={still && !covered ? "button" : undefined}
              accessibilityLabel={still && !covered ? `Still from ${title}` : undefined}
              accessibilityHint={still && !covered ? "Opens full screen" : undefined}
              accessible={!!still && !covered}
              onPress={(event) => {
                if (still) onOpenArt({ items: [still, ...gallery], index: 0, origin: event.currentTarget });
              }}
              className="w-full overflow-hidden bg-bg-surface"
              style={{ aspectRatio: 16 / 9 }}
            >
              <Image
                key={`${heroUrl}:${covered}`}
                accessible={false}
                source={{ uri: toHttpsImageUrl(heroUrl) }}
                resizeMode="cover"
                fadeDuration={0}
                blurRadius={still && covered ? (Platform.OS === "web" ? 24 : 16) : 0}
                style={[StyleSheet.absoluteFill, still && covered ? styles.blurred : null]}
              />
              <LinearGradient
                pointerEvents="none"
                colors={["rgba(9,9,11,0.72)", "rgba(9,9,11,0.42)", "rgba(9,9,11,0)", "rgba(9,9,11,0)", "rgba(9,9,11,1)"]}
                locations={[0, 0.14, 0.38, 0.55, 1]}
                style={StyleSheet.absoluteFill}
              />
              {still && !covered ? (
                <View pointerEvents="none" className="absolute bottom-4 right-4 h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-black/55">
                  <Ionicons name="expand" size={16} color="#fafafa" />
                </View>
              ) : null}
            </Pressable>
          ) : (
            <View style={{ height: 60 }} />
          )}

          <View className="gap-7 px-page-gutter pb-8" style={{ marginTop: heroUrl ? -14 : 0 }}>
            <View className="gap-2">
              <View className="flex-row flex-wrap items-center gap-1.5">
                <View className="rounded-lg bg-bg-elevated px-2.5 py-1">
                  <Text className="text-[13px] font-title text-text-primary">{episodeCode(episode, oneSeason)}</Text>
                </View>
                {badge ? (
                  <View className="rounded-lg bg-primary/15 px-2.5 py-1">
                    <Text className="text-[13px] font-title text-red-300">{badge}</Text>
                  </View>
                ) : null}
                {countdown ? (
                  <View className="rounded-lg bg-warning/15 px-2.5 py-1">
                    <Text className="text-[13px] font-title text-warning">{countdown}</Text>
                  </View>
                ) : null}
              </View>
              <Text accessibilityRole="header" className="text-[26px] font-display leading-[33px] text-text-primary" style={{ letterSpacing: -0.6 }}>
                {title}
              </Text>
              <View className="flex-row flex-wrap items-center gap-x-2">
                <Text className="text-[14px] leading-5 text-text-secondary">
                  {[runtime ? `${runtime} min` : null, availability.dateLabel].filter(Boolean).join("  ·  ")}
                </Text>
                {details?.rating ? (
                  <Text accessibilityLabel={`Rated ${details.rating.toFixed(1)} out of 10`} className="text-[14px] font-title leading-5 text-warning">
                    ★ {details.rating.toFixed(1)}
                  </Text>
                ) : null}
              </View>
            </View>

            {covered && hidden.length ? (
              <View className="flex-row items-center gap-3 rounded-[16px] bg-bg-surface py-3 pl-4 pr-3" style={{ borderCurve: "continuous" }}>
                <Ionicons name="eye-off-outline" size={20} color="#a1a1aa" />
                <View className="flex-1 gap-0.5">
                  <Text className="text-[15px] font-title text-text-primary">Spoilers hidden</Text>
                  <Text className="text-[13px] leading-[18px] text-text-secondary">Covers the {hiddenText}.</Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Reveal spoilers for this episode"
                  accessibilityHint="Does not mark it watched"
                  onPress={() => {
                    selectionFeedback();
                    setRevealed(key);
                  }}
                  className="min-h-11 justify-center rounded-full bg-bg-elevated px-4 hover:bg-bg-hover active:opacity-75"
                >
                  <Text className="text-[14px] font-title text-text-primary">Reveal</Text>
                </Pressable>
              </View>
            ) : null}

            {!covered && overview ? (
              <Text className="text-[16px] leading-[25px] text-zinc-300">{overview}</Text>
            ) : null}

            {saved && record !== null ? (
              <WatchHistoryCard history={record === undefined ? "loading" : summarizeWatchHistory(record)} />
            ) : null}

            {!covered && gallery.length ? (
              <EpisodeSection title="Stills">
                <ArtGrid key={key} rows={artRows(gallery, gallery.length === 1 ? 1 : 2)} limit={3} desktop={isDesktop} onOpen={openStill} />
              </EpisodeSection>
            ) : awaitsStills ? (
              <Pulse className="flex-row gap-2">
                {[0, 1].map((at) => <View key={at} className="flex-1 rounded-[13px] bg-bg-surface" style={{ aspectRatio: 16 / 9 }} />)}
              </Pulse>
            ) : null}

            {!covered && videos.length ? (
              <EpisodeSection title={videos.length === 1 ? "Clip" : "Clips"}>
                <VideoGrid key={key} videos={videos} desktop={isDesktop} onOpen={props.onOpenVideo} />
              </EpisodeSection>
            ) : null}

            {!covered && guests.length ? <GuestStars key={key} guests={guests} desktop={isDesktop} /> : null}

            {details ? <EpisodeCrew directors={details.directors} writers={details.writers} /> : null}

            {status === "failed" ? <MediaTrouble text="More about this episode couldn't load." onRetry={retry} /> : null}
            {nothingYet ? <Text className="text-[14px] leading-5 text-text-secondary">No synopsis or stills yet.</Text> : null}
          </View>
        </SheetScrollView>

        <View className="border-t border-border-default bg-bg-base px-page-gutter pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
          {props.error ? (
            <Text accessibilityRole="alert" className="mb-2.5 text-center text-[13px] text-red-400">{props.error}</Text>
          ) : null}
          <View className="flex-row items-stretch gap-2">
            {step("previous")}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={action.kind === "options" ? `${action.label.split(" · ")[0]}, show ${props.rewatch ? "undo and watch" : "rewatch and unwatch"} options` : action.label}
              accessibilityState={{ disabled: action.disabled, busy: action.kind === "saving" || action.kind === "loading" }}
              accessibilityHint={action.kind === "early" ? "Confirm watching before airtime" : undefined}
              disabled={action.disabled}
              onPress={() => (action.kind === "retry" ? props.onReloadProgress() : props.onWatchPress(episode))}
              className={`min-h-[52px] min-w-0 flex-1 flex-row items-center justify-center gap-2 rounded-[16px] px-3 active:opacity-80 ${action.kind === "options" && props.rewatch ? REWATCHED_STYLE : ACTION_STYLE[action.kind] ?? "bg-bg-surface"}`}
              style={{ borderCurve: "continuous" }}
            >
              {action.kind === "saving" || action.kind === "loading" ? <BrandLoader micro />
                : action.kind === "options" ? <WatchCheck checked rewatch={!!props.rewatch} size={22} />
                : action.kind === "rewatch" ? <Ionicons name="repeat" size={20} color="#a5b4fc" />
                : action.kind === "mark" ? <Ionicons name="checkmark" size={20} color="#fff" />
                : action.kind === "unavailable" || action.kind === "early" ? <Ionicons name="time-outline" size={19} color={action.kind === "early" ? "#fbbf24" : "#a1a1aa"} />
                : <Ionicons name="refresh" size={18} color="#f4f4f5" />}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_ACTION_SCALE}
                className={`shrink text-[16px] font-title ${action.kind === "rewatch" || (action.kind === "options" && props.rewatch) ? "text-[#a5b4fc]" : action.kind === "options" ? "text-success" : action.disabled ? "text-text-secondary" : "text-white"}`}
              >
                {fittingLabel(action, actionRoom, Math.min(fontScale, MAX_ACTION_SCALE))}
              </Text>
            </Pressable>
            {step("next")}
          </View>
        </View>
      </View>
    </EpisodeDrawerFrame>
  );
}

const styles = StyleSheet.create({
  // Past the edges, where a blur lets the background through.
  blurred: { transform: [{ scale: 1.15 }] },
});
