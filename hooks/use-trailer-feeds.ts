import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFranchiseLinks } from "@/hooks/use-franchise-links";
import { useSeenTrailers } from "@/hooks/use-seen-trailers";
import { useTasteProfile } from "@/hooks/use-taste-profile";
import { loadFreshTitles, loadReturningSoon, loadReturningTrailer, resolveTrailer } from "@/lib/api/trailers";
import type { NormalizedShow } from "@/lib/api/types";
import { deviceStorage } from "@/lib/auth/token-storage";
import { forYouFetchers } from "@/lib/recommendations/fetchers";
import { franchiseMatches, type FranchiseLink } from "@/lib/recommendations/franchise";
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
import { dayNumber } from "@/lib/trailers/seen";
import { trailerTitleKey, type TrailerFeedItem, type TrailerScope, type TrailerType } from "@/lib/trailers/types";
import { WEAK_FITS_STORAGE_KEY, decodeWeakFits, encodeWeakFits } from "@/lib/trailers/weak-fits";

type FeedView = TrailerFeedSnapshot & { index: number; revision: number };
const EMPTY: FeedView = { items: [], exhausted: false, failed: false, index: 0, revision: 0 };
const NOTHING = { upcoming: EMPTY, out: EMPTY };
/** Likes and additions this recent still count as new on arrival. */
const NEWS_DAYS = 3;

export type TrailerFeedStatus = "loading" | "ready" | "empty" | "error";

/**
 * The two trailer feeds for this visit, made from the viewer's taste (see
 * `feeds.ts`). What they like, save or watch while they are here counts from
 * the next swipes on. `scope` is the feed on screen, `inFront` whether it is
 * being looked at.
 */
export function useTrailerFeeds(scope: TrailerScope | null, inFront: boolean, types: readonly TrailerType[] | null) {
  const taste = useTasteProfile();
  const { lists: seen, elsewhere, markSeen, markRefused } = useSeenTrailers(inFront);
  const loadFranchise = useFranchiseLinks();
  const franchise = useRef<FranchiseLink[]>([]);
  const [notesRead, setNotesRead] = useState(false);
  const returningMemo = useRef<ReturningMemo>(new Map());
  const weakFits = useRef(new Map<string, number>());
  const [snapshots, setSnapshots] = useState(NOTHING);
  const [feeds, setFeeds] = useState<TrailerFeeds | null>(null);

  useEffect(() => {
    let cancelled = false;
    const stored = (key: string) => Promise.resolve(deviceStorage.getItem(key)).catch(() => null);
    void Promise.all([stored(RETURNING_STORAGE_KEY), stored(WEAK_FITS_STORAGE_KEY), loadFranchise()]).then(([returningText, weakText, links]) => {
      if (cancelled) return;
      franchise.current = links;
      weakFits.current = decodeWeakFits(weakText, Date.now());
      returningMemo.current = decodeReturning(returningText, dayNumber(Date.now()));
      setNotesRead(true);
    });
    return () => {
      cancelled = true;
    };
  }, [loadFranchise]);

  // The library and the seen list are read once, when the feeds start. A
  // title marked watched mid-visit must not pull a page out from under a swipe.
  const latest = useRef(taste);
  latest.current = taste;
  const ready = !taste.isLoading && seen !== null && notesRead;

  // A new selection replaces both queues, carrying over only the page in front.
  // Scope switches alone reuse their existing lanes and positions.
  const active = useRef<TrailerFeedItem | undefined>(undefined);
  active.current = scope ? snapshots[scope].items[snapshots[scope].index] : undefined;
  useLayoutEffect(() => {
    const { profile, trackedIds } = latest.current;
    if (!ready || !seen || !profile || !types) return;
    const lifetime = new AbortController();
    const library = trackedIds ?? [];
    const tracked = trackedTitleStates(library);
    const now = Date.now();
    const recentlySeen = new Set([...seen.watched.keys(), ...seen.refused.keys()]);
    const ranker = profile.seeds.length
      ? createForYouSession({
          profile,
          tab: types.length === 1 ? types[0] : "all",
          turn: 0,
          now,
          fetchers: { ...forYouFetchers, seedRecommendations: pace(forYouFetchers.seedRecommendations, { burst: 44, lanes: 8 }) },
          seen: recentlySeen,
          isTracked: (show: NormalizedShow) => tracked.has(trailerTitleKey(show) ?? ""),
          franchise: franchiseMatches(franchise.current, library, recentlySeen),
          since: now - NEWS_DAYS * 86_400_000,
          // Its anime picks carry no TMDB id to find a trailer with. Anime
          // tracked or listed on TMDB still counts and still comes through.
          animeAllowed: () => false,
        })
      : undefined;
    const made = createTrailerFeeds({
      ranker,
      types,
      fresh: loadFreshTitles,
      resolve: (show, signal, bucket) => resolveTrailer(show, signal ?? lifetime.signal, bucket, types),
      tracked,
      returning: types.length === 1 && types[0] === "movie" ? undefined : createReturningShows({
        rows: types.length && !types.includes("anime") ? library.filter((row) => row.mediaType !== "anime") : library,
        memo: returningMemo.current,
        seen: recentlySeen,
        today: dayNumber(now),
        loadAhead: loadReturningSoon,
        load: (row) => loadReturningTrailer(row, { cache: true, signal: lifetime.signal }, types),
        remember: (memo) => void deviceStorage.setItem(RETURNING_STORAGE_KEY, encodeReturning(memo)),
      }),
      exclude: watchedTitleKeys(library),
      recentlySeen,
      weakFits: new Set(weakFits.current.keys()),
      onWeakFits: (keys) => {
        const today = dayNumber(Date.now());
        for (const key of keys) weakFits.current.set(key, today);
        void deviceStorage.setItem(WEAK_FITS_STORAGE_KEY, encodeWeakFits(weakFits.current));
      },
      onChange: (scope, snapshot, replaced) => setSnapshots((current) => ({
        ...current,
        [scope]: {
          ...current[scope],
          ...snapshot,
          // Replace items and reset their starting position in one render.
          ...(replaced && { index: 0, revision: current[scope].revision + 1 }),
        },
      })),
    });
    const item = active.current;
    const resumed = scope && item ? made.resume(scope, item) : null;
    setSnapshots((current) => ({
      upcoming: { ...EMPTY, ...(scope === "upcoming" && resumed), revision: current.upcoming.revision + 1 },
      out: { ...EMPTY, ...(scope === "out" && resumed), revision: current.out.revision + 1 },
    }));
    setFeeds(made);
    return () => {
      lifetime.abort();
      made.dispose();
      setFeeds((current) => (current === made ? null : current));
    };
    // `seen` is only the starting list: it grows as trailers are watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, types]);

  useEffect(() => {
    if (feeds && scope) void feeds.open(scope);
  }, [feeds, scope]);

  useEffect(() => {
    if (feeds && elsewhere.size) feeds.hold(elsewhere);
  }, [elsewhere, feeds]);

  const { profile } = taste;
  useEffect(() => {
    if (feeds && profile) void feeds.learn(profile);
  }, [feeds, profile]);

  /** Call with the page on screen so the feed stays ahead of the viewer. */
  const reach = useCallback(
    (index: number) => {
      if (!feeds || !scope) return;
      setSnapshots((current) => current[scope].index === index ? current : {
        ...current, [scope]: { ...current[scope], index },
      });
      feeds.reach(scope, index);
    },
    [feeds, scope]
  );
  const retry = useCallback(() => {
    if (feeds && scope) void feeds.open(scope);
  }, [feeds, scope]);
  const refresh = useCallback(() => {
    if (feeds && scope && seen) return feeds.refresh(scope, [...seen.watched.keys(), ...seen.refused.keys()],
      trackedTitleStates(latest.current.trackedIds ?? []));
  }, [feeds, scope, seen]);
  const cancelRefresh = useCallback(() => {
    if (scope) feeds?.cancelRefresh(scope);
  }, [feeds, scope]);
  /** Has the other feed ready by the time they look at it. */
  const prepare = useCallback((other: TrailerScope) => void feeds?.open(other), [feeds]);

  /**
   * A trailer the player refuses, found before the viewer reached it. It waits
   * like a watched one, so the next visit does not run into it first again.
   */
  const drop = useCallback(
    (key: string) => {
      if (scope) feeds?.remove(scope, key);
      markRefused(key);
    },
    [feeds, markRefused, scope]
  );

  const { items, exhausted, failed, index, revision } = scope ? snapshots[scope] : EMPTY;
  const status: TrailerFeedStatus = items.length ? "ready" : failed ? "error" : exhausted ? "empty" : "loading";

  return { items, status, exhausted, loadFailed: failed, index, revision, reach, retry, refresh, cancelRefresh, prepare, drop, markSeen };
}
