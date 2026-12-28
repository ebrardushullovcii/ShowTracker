import { useMutation, useQueries, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { api } from "@/convex/_generated/api";
import { loadWatchlistPayload } from "@/lib/api/trailers";
import { deviceStorage } from "@/lib/auth/token-storage";
import { selectionFeedback } from "@/lib/feedback";
import { confirmTrackingChange } from "@/lib/tracking-feedback";
import { trackedTitleStates } from "@/lib/trailers/candidates";
import { browserAllowsSound } from "@/lib/trailers/sound";
import type { TrailerFeedItem, TrailerMediaType, TrailerVideo } from "@/lib/trailers/types";

const MUTED_STORAGE_KEY = "showtracker.trailers.muted.v1";

function soundAllowed(event?: string) {
  return Platform.OS !== "web" || browserAllowsSound(typeof navigator === "undefined" ? undefined : navigator, event);
}

// Shared sound state so muting in Details stays in sync with the Trailers tab.
type SoundSnapshot = { prefersMuted: boolean; allowed: boolean };
let soundSnapshot: SoundSnapshot = {
  prefersMuted: Platform.OS === "web",
  allowed: soundAllowed(),
};
let soundLoaded = false;
let soundRefused = false;
let webSoundListenersAttached = false;
const soundListeners = new Set<() => void>();

function emitSound(next: SoundSnapshot) {
  if (soundSnapshot.prefersMuted === next.prefersMuted && soundSnapshot.allowed === next.allowed) return;
  soundSnapshot = next;
  soundListeners.forEach((listener) => listener());
}

function subscribeSound(listener: () => void) {
  soundListeners.add(listener);
  return () => {
    soundListeners.delete(listener);
  };
}

function getSoundSnapshot() {
  return soundSnapshot;
}

function ensureSoundLoaded() {
  if (soundLoaded) return;
  soundLoaded = true;
  void Promise.resolve(deviceStorage.getItem(MUTED_STORAGE_KEY))
    .then((stored) => {
      if (stored === "1" || stored === "0") {
        emitSound({ ...soundSnapshot, prefersMuted: stored === "1" });
      }
    })
    .catch(() => {});
}

function ensureWebSoundUnlockListener() {
  if (Platform.OS !== "web" || webSoundListenersAttached || typeof window === "undefined") return;
  webSoundListenersAttached = true;
  const allow = (event: Event) => {
    if (!soundSnapshot.allowed && !soundRefused && soundAllowed(event.type)) {
      emitSound({ ...soundSnapshot, allowed: true });
    }
  };
  window.addEventListener("pointerup", allow, true);
  window.addEventListener("keydown", allow, true);
}

/**
 * Sound is one choice for the whole app, remembered on the device. Phones
 * start with sound on, like any video feed. Browsers refuse to start audio
 * until the visitor has interacted with the page, so the web starts muted and
 * a remembered "sound on" takes effect from the first click.
 */
export function useTrailerSound() {
  const snapshot = useSyncExternalStore(subscribeSound, getSoundSnapshot, getSoundSnapshot);

  useEffect(() => {
    ensureSoundLoaded();
    ensureWebSoundUnlockListener();
  }, []);

  const muted = snapshot.prefersMuted || !snapshot.allowed;
  const toggle = useCallback(() => {
    // Pressing the button is the interaction the browser was waiting for.
    soundRefused = false;
    const nextMuted = !(soundSnapshot.prefersMuted || !soundSnapshot.allowed);
    emitSound({ prefersMuted: nextMuted, allowed: true });
    void deviceStorage.setItem(MUTED_STORAGE_KEY, nextMuted ? "1" : "0");
  }, []);
  /** The trailer would not start with sound. */
  const blocked = useCallback(() => {
    soundRefused = soundAllowed();
    emitSound({ ...soundSnapshot, allowed: false });
  }, []);

  return { muted, toggle, blocked };
}

export type LikedTrailer = {
  key: string;
  mediaType: TrailerMediaType;
  tmdbId: number;
  videoKey: string;
  videoName: string | null;
  title: string;
  overview: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  firstAired: string | null;
  likedAt: number;
};

type LikeRows = FunctionReturnType<typeof api.trailers.listLikes>;
const EMPTY_LIKES: LikeRows = [];
const LIKES_QUERY = { likes: { query: api.trailers.listLikes, args: {} } };

export function useTrailerLikes() {
  // Read so that a failure comes back as a value instead of being thrown. Likes
  // are an extra: if they cannot be loaded the feed must still play, and that
  // includes the window where this screen is live before its backend is.
  const { likes: result } = useQueries(LIKES_QUERY);
  const unavailable = result instanceof Error;
  const rows = unavailable ? EMPTY_LIKES : (result as LikeRows | undefined);
  const setLike = useMutation(api.trailers.setLike).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.trailers.listLikes, {});
    if (current === undefined) return;
    const same = (row: (typeof current)[number]) => row.mediaType === args.mediaType && row.tmdbId === args.tmdbId;
    if (!args.liked) {
      store.setQuery(api.trailers.listLikes, {}, current.filter((row) => !same(row)));
    } else if (!current.some(same)) {
      store.setQuery(api.trailers.listLikes, {}, [
        {
          mediaType: args.mediaType,
          tmdbId: args.tmdbId,
          videoKey: args.videoKey,
          videoName: args.videoName ?? null,
          title: args.title,
          overview: args.overview ?? null,
          posterUrl: args.posterUrl ?? null,
          backdropUrl: args.backdropUrl ?? null,
          firstAired: args.firstAired ?? null,
          likedAt: Date.now(),
        },
        ...current,
      ]);
    }
  });

  const likes = useMemo<LikedTrailer[] | undefined>(
    () => rows?.map((row) => ({ ...row, key: `${row.mediaType}:${row.tmdbId}` })),
    [rows]
  );
  const likedKeys = useMemo(() => new Set(likes?.map((like) => like.key)), [likes]);

  const like = useCallback(
    (item: TrailerFeedItem, video: TrailerVideo, liked: boolean) => {
      const { show } = item;
      if (typeof show.tmdbId !== "number" || (show.mediaType !== "movie" && show.mediaType !== "tv")) return;
      selectionFeedback();
      return setLike({
        mediaType: show.mediaType,
        tmdbId: show.tmdbId,
        liked,
        videoKey: video.key,
        videoName: video.name,
        title: show.title,
        overview: show.overview?.slice(0, 600),
        posterUrl: show.posterUrl,
        backdropUrl: show.backdropUrl,
        firstAired: show.firstAired,
      });
    },
    [setLike]
  );

  return { likes, likedKeys, like, unavailable };
}

/** What the library already holds, and adding a title to the watchlist. */
export function useTrailerLibrary() {
  const tracked = useQuery(api.shows.getTrackedIds, {});
  const addToWatchlist = useMutation(api.shows.addToWatchlist);
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set());
  const states = useMemo(() => {
    const now = trackedTitleStates(tracked ?? []);
    // On screen from the tap on. Looking up its details and saving takes a moment.
    for (const key of saving) if (!now.has(key)) now.set(key, "watchlist");
    return now;
  }, [saving, tracked]);

  const save = useCallback(
    async (item: TrailerFeedItem) => {
      setSaving((current) => new Set(current).add(item.key));
      confirmTrackingChange();
      try {
        // The same full details the title's own page stores when it is tracked.
        await addToWatchlist(await loadWatchlistPayload(item.show));
        return true;
      } catch (error) {
        console.error("Failed to add trailer title to watchlist", error);
        return false;
      } finally {
        setSaving((current) => {
          const next = new Set(current);
          next.delete(item.key);
          return next;
        });
      }
    },
    [addToWatchlist]
  );

  return { states, save };
}
