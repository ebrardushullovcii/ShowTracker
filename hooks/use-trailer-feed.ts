import { useCallback, useEffect, useRef, useState } from "react";
import { useTasteProfile } from "@/hooks/use-taste-profile";
import { loadFreshTitles, loadReturningSoon, loadReturningTrailer, resolveTrailer } from "@/lib/api/trailers";
import type { NormalizedShow } from "@/lib/api/types";
import { deviceStorage } from "@/lib/auth/token-storage";
import { forYouFetchers } from "@/lib/recommendations/fetchers";
import { createForYouSession } from "@/lib/recommendations/session";
import { trackedTitleStates, watchedTitleKeys } from "@/lib/trailers/candidates";
import { TrailerFeed, type TrailerFeedSnapshot } from "@/lib/trailers/feed";
import { pace } from "@/lib/trailers/pace";
import { createPersonalTrailerSource } from "@/lib/trailers/personal";
import { trailerTitleKey } from "@/lib/trailers/types";
import { WEAK_FITS_STORAGE_KEY, decodeWeakFits, encodeWeakFits } from "@/lib/trailers/weak-fits";
import {
  RETURNING_STORAGE_KEY,
  createReturningShows,
  decodeReturning,
  encodeReturning,
  type ReturningMemo,
} from "@/lib/trailers/returning";
import {
  SEEN_TRAILERS_STORAGE_KEY,
  dayNumber,
  decodeSeenTrailers,
  encodeSeenTrailers,
} from "@/lib/trailers/seen";

/** Trailers resolved before the first page is shown. */
const FIRST_BATCH = 6;
/** Trailers kept ready beyond the one on screen, from the first swipe on. */
const LOOKAHEAD = 6;
const EMPTY: TrailerFeedSnapshot = { items: [], exhausted: false, failed: false };

export type TrailerFeedStatus = "loading" | "ready" | "empty" | "error";

/**
 * The trailer feed for this visit: fresh titles ranked by this viewer's taste,
 * mixed with the For You engine's picks (see `personal.ts`).
 */
export function useTrailerFeed() {
  const taste = useTasteProfile();
  const [seen, setSeen] = useState<Map<string, number> | null>(null);
  const returningMemo = useRef<ReturningMemo>(new Map());
  const weakFits = useRef(new Map<string, number>());
  const [snapshot, setSnapshot] = useState(EMPTY);
  const feed = useRef<TrailerFeed | null>(null);
  const wanted = useRef(FIRST_BATCH);
  const reached = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const stored = (key: string) => Promise.resolve(deviceStorage.getItem(key)).catch(() => null);
    void Promise.all([
      stored(SEEN_TRAILERS_STORAGE_KEY),
      stored(RETURNING_STORAGE_KEY),
      stored(WEAK_FITS_STORAGE_KEY),
    ]).then(([seenText, returningText, weakText]) => {
      if (cancelled) return;
      weakFits.current = decodeWeakFits(weakText, Date.now());
      returningMemo.current = decodeReturning(returningText, dayNumber(Date.now()));
      setSeen(decodeSeenTrailers(seenText, Date.now()));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The library and the seen list are read once, when the feed starts. A
  // title marked watched mid-visit must not pull a page out from under a swipe.
  const latest = useRef(taste);
  latest.current = taste;
  const ready = !taste.isLoading && seen !== null;

  useEffect(() => {
    const { profile, trackedIds } = latest.current;
    if (!ready || !seen || !profile) return;
    const library = trackedIds ?? [];
    const tracked = trackedTitleStates(library);
    const ranker = profile.seeds.length
      ? createForYouSession({
          profile,
          tab: "all",
          turn: 0,
          now: Date.now(),
          fetchers: { ...forYouFetchers, seedRecommendations: pace(forYouFetchers.seedRecommendations, { burst: 40, lanes: 8 }) },
          isTracked: (show: NormalizedShow) => tracked.has(trailerTitleKey(show) ?? ""),
          // Its anime picks carry no TMDB id to find a trailer with. Anime
          // tracked or listed on TMDB still counts and still comes through.
          animeAllowed: () => false,
        })
      : undefined;
    const returning = createReturningShows({
      rows: library,
      memo: returningMemo.current,
      seen: new Set(seen.keys()),
      today: dayNumber(Date.now()),
      loadAhead: loadReturningSoon,
      load: loadReturningTrailer,
      remember: (memo) => void deviceStorage.setItem(RETURNING_STORAGE_KEY, encodeReturning(memo)),
    });
    const next = new TrailerFeed({
      source: createPersonalTrailerSource({
        fresh: loadFreshTitles,
        ranker,
        tracked,
        returning,
        canWait: new Set([...seen.keys(), ...weakFits.current.keys()]),
        onWeakFits: (keys) => {
          const today = dayNumber(Date.now());
          for (const key of keys) weakFits.current.set(key, today);
          void deviceStorage.setItem(WEAK_FITS_STORAGE_KEY, encodeWeakFits(weakFits.current));
        },
        swipes: () => reached.current,
      }),
      resolve: resolveTrailer,
      exclude: watchedTitleKeys(library),
      recentlySeen: new Set(seen.keys()),
      onChange: () => setSnapshot(next.snapshot()),
    });
    feed.current = next;
    wanted.current = FIRST_BATCH;
    reached.current = 0;
    setSnapshot(next.snapshot());
    void next.ensure(FIRST_BATCH);
    return () => {
      next.dispose();
      if (feed.current === next) feed.current = null;
    };
    // `seen` is only the starting list: it grows as trailers are watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  /** Call with the page on screen so the feed stays ahead of the viewer. */
  const reach = useCallback((index: number) => {
    // The first trailer has its followers ready. More are only worth loading
    // for someone who swipes.
    if (index < 1) return;
    reached.current = Math.max(reached.current, index);
    wanted.current = Math.max(wanted.current, index + 1 + LOOKAHEAD);
    void feed.current?.ensure(wanted.current);
  }, []);

  const retry = useCallback(() => {
    void feed.current?.ensure(wanted.current);
  }, []);

  const persist = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markSeen = useCallback((key: string) => {
    if (!seen) return;
    const today = dayNumber(Date.now());
    if (seen.get(key) === today) return;
    seen.set(key, today);
    if (persist.current) clearTimeout(persist.current);
    persist.current = setTimeout(() => {
      void deviceStorage.setItem(SEEN_TRAILERS_STORAGE_KEY, encodeSeenTrailers(seen));
    }, 1500);
  }, [seen]);

  /**
   * A trailer the player refuses, found before the viewer reached it. It waits
   * like a seen one, so the next visit does not run into it first again.
   */
  const drop = useCallback(
    (key: string) => {
      feed.current?.remove(key);
      markSeen(key);
    },
    [markSeen]
  );

  const { items, exhausted, failed } = snapshot;
  const status: TrailerFeedStatus = items.length
    ? "ready"
    : failed
      ? "error"
      : exhausted
        ? "empty"
        : "loading";

  return { items, status, exhausted, loadFailed: failed, reach, retry, drop, markSeen };
}
