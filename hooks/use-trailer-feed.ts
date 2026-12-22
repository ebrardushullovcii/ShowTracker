import { useQuery } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { catalogueTrailerSource, resolveTrailer } from "@/lib/api/trailers";
import { deviceStorage } from "@/lib/auth/token-storage";
import { watchedTitleKeys } from "@/lib/trailers/candidates";
import { TrailerFeed, type TrailerCandidateSource, type TrailerFeedSnapshot } from "@/lib/trailers/feed";
import {
  SEEN_TRAILERS_STORAGE_KEY,
  dayNumber,
  decodeSeenTrailers,
  encodeSeenTrailers,
} from "@/lib/trailers/seen";

/** Trailers resolved before the first page is shown. */
const FIRST_BATCH = 4;
/** Trailers kept ready beyond the one on screen. */
const LOOKAHEAD = 6;
const EMPTY: TrailerFeedSnapshot = { items: [], exhausted: false, failed: false };

export type TrailerFeedStatus = "loading" | "ready" | "empty" | "error";

/**
 * The trailer feed for this visit. Pass a different `source` to change where
 * candidate titles come from (see `TrailerCandidateSource`); everything after
 * that — skipping watched titles, finding trailers, holding back what was
 * shown recently — stays the same.
 */
export function useTrailerFeed(source: TrailerCandidateSource = catalogueTrailerSource) {
  const tracked = useQuery(api.shows.getTrackedIds, {});
  const [seen, setSeen] = useState<Map<string, number> | null>(null);
  const [snapshot, setSnapshot] = useState(EMPTY);
  const feed = useRef<TrailerFeed | null>(null);
  const wanted = useRef(FIRST_BATCH);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(deviceStorage.getItem(SEEN_TRAILERS_STORAGE_KEY))
      .then((text) => decodeSeenTrailers(text, Date.now()))
      .catch(() => new Map<string, number>())
      .then((stored) => {
        if (!cancelled) setSeen(stored);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The library and the seen list are read once, when the feed starts. A
  // title marked watched mid-visit must not pull a page out from under a swipe.
  const trackedAtStart = useRef(tracked);
  if (trackedAtStart.current === undefined) trackedAtStart.current = tracked;
  const ready = tracked !== undefined && seen !== null;

  useEffect(() => {
    if (!ready || !seen) return;
    const next = new TrailerFeed({
      source,
      resolve: resolveTrailer,
      exclude: watchedTitleKeys(trackedAtStart.current ?? []),
      recentlySeen: new Set(seen.keys()),
      onChange: () => setSnapshot(next.snapshot()),
    });
    feed.current = next;
    wanted.current = FIRST_BATCH;
    setSnapshot(next.snapshot());
    void next.ensure(FIRST_BATCH);
    return () => {
      next.dispose();
      if (feed.current === next) feed.current = null;
    };
    // `seen` is only the starting list: it grows as trailers are watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, source]);

  /** Call with the page on screen so the feed stays ahead of the viewer. */
  const reach = useCallback((index: number) => {
    wanted.current = Math.max(wanted.current, index + 1 + LOOKAHEAD);
    void feed.current?.ensure(wanted.current);
  }, []);

  /** A trailer the player could not load, found before the viewer reached it. */
  const drop = useCallback((key: string) => feed.current?.remove(key), []);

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
