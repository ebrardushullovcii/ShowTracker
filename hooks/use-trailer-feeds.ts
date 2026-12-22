import { useCallback, useEffect, useRef, useState } from "react";
import { useTasteProfile } from "@/hooks/use-taste-profile";
import { loadFreshTitles, loadReturningSoon, loadReturningTrailer, resolveTrailer } from "@/lib/api/trailers";
import type { NormalizedShow } from "@/lib/api/types";
import { deviceStorage } from "@/lib/auth/token-storage";
import { forYouFetchers } from "@/lib/recommendations/fetchers";
import { createForYouSession } from "@/lib/recommendations/session";
import { trackedTitleStates, watchedTitleKeys } from "@/lib/trailers/candidates";
import type { TrailerFeedSnapshot } from "@/lib/trailers/feed";
import { createTrailerFeeds, type TrailerFeeds } from "@/lib/trailers/feeds";
import { pace } from "@/lib/trailers/pace";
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
import { trailerTitleKey, type TrailerScope } from "@/lib/trailers/types";
import { WEAK_FITS_STORAGE_KEY, decodeWeakFits, encodeWeakFits } from "@/lib/trailers/weak-fits";

const EMPTY: TrailerFeedSnapshot = { items: [], exhausted: false, failed: false };
const NOTHING = { upcoming: EMPTY, out: EMPTY };
/** Likes and additions this recent still count as new on arrival. */
const NEWS_DAYS = 3;

export type TrailerFeedStatus = "loading" | "ready" | "empty" | "error";

/**
 * The two trailer feeds for this visit, made from the viewer's taste (see
 * `feeds.ts`). What they like, save or watch while they are here counts from
 * the next swipes on. `scope` is the feed on screen.
 */
export function useTrailerFeeds(scope: TrailerScope | null) {
  const taste = useTasteProfile();
  const [seen, setSeen] = useState<Map<string, number> | null>(null);
  const returningMemo = useRef<ReturningMemo>(new Map());
  const weakFits = useRef(new Map<string, number>());
  const [snapshots, setSnapshots] = useState(NOTHING);
  const [feeds, setFeeds] = useState<TrailerFeeds | null>(null);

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

  // The library and the seen list are read once, when the feeds start. A
  // title marked watched mid-visit must not pull a page out from under a swipe.
  const latest = useRef(taste);
  latest.current = taste;
  const ready = !taste.isLoading && seen !== null;

  useEffect(() => {
    const { profile, trackedIds } = latest.current;
    if (!ready || !seen || !profile) return;
    const library = trackedIds ?? [];
    const tracked = trackedTitleStates(library);
    const now = Date.now();
    const ranker = profile.seeds.length
      ? createForYouSession({
          profile,
          tab: "all",
          turn: 0,
          now,
          fetchers: { ...forYouFetchers, seedRecommendations: pace(forYouFetchers.seedRecommendations, { burst: 44, lanes: 8 }) },
          isTracked: (show: NormalizedShow) => tracked.has(trailerTitleKey(show) ?? ""),
          since: now - NEWS_DAYS * 86_400_000,
          // Its anime picks carry no TMDB id to find a trailer with. Anime
          // tracked or listed on TMDB still counts and still comes through.
          animeAllowed: () => false,
        })
      : undefined;
    const made = createTrailerFeeds({
      ranker,
      fresh: loadFreshTitles,
      resolve: resolveTrailer,
      tracked,
      returning: createReturningShows({
        rows: library,
        memo: returningMemo.current,
        seen: new Set(seen.keys()),
        today: dayNumber(now),
        loadAhead: loadReturningSoon,
        load: loadReturningTrailer,
        remember: (memo) => void deviceStorage.setItem(RETURNING_STORAGE_KEY, encodeReturning(memo)),
      }),
      exclude: watchedTitleKeys(library),
      recentlySeen: new Set(seen.keys()),
      weakFits: new Set(weakFits.current.keys()),
      onWeakFits: (keys) => {
        const today = dayNumber(Date.now());
        for (const key of keys) weakFits.current.set(key, today);
        void deviceStorage.setItem(WEAK_FITS_STORAGE_KEY, encodeWeakFits(weakFits.current));
      },
      onChange: (scope, snapshot) => setSnapshots((current) => ({ ...current, [scope]: snapshot })),
    });
    setSnapshots(NOTHING);
    setFeeds(made);
    return () => {
      made.dispose();
      setFeeds((current) => (current === made ? null : current));
    };
    // `seen` is only the starting list: it grows as trailers are watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    if (feeds && scope) void feeds.open(scope);
  }, [feeds, scope]);

  const { profile } = taste;
  useEffect(() => {
    if (feeds && profile) void feeds.learn(profile);
  }, [feeds, profile]);

  /** Call with the page on screen so the feed stays ahead of the viewer. */
  const reach = useCallback(
    (index: number) => {
      if (feeds && scope) feeds.reach(scope, index);
    },
    [feeds, scope]
  );
  const retry = useCallback(() => {
    if (feeds && scope) void feeds.open(scope);
  }, [feeds, scope]);
  /** Has the other feed ready by the time they look at it. */
  const prepare = useCallback((other: TrailerScope) => void feeds?.open(other), [feeds]);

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
      if (scope) feeds?.remove(scope, key);
      markSeen(key);
    },
    [feeds, markSeen, scope]
  );

  const { items, exhausted, failed } = scope ? snapshots[scope] : EMPTY;
  const status: TrailerFeedStatus = items.length ? "ready" : failed ? "error" : exhausted ? "empty" : "loading";

  return { items, status, exhausted, loadFailed: failed, reach, retry, prepare, drop, markSeen };
}
