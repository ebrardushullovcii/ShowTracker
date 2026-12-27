import { useIsFocused } from "@react-navigation/native";
import { usePathname } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { showNotice } from "@/components/Notice";
import { usePassedTitles } from "@/hooks/use-passed-titles";
import { useTasteProfile } from "@/hooks/use-taste-profile";
import type { NormalizedShow } from "@/lib/api/types";
import { deviceStorage } from "@/lib/auth/token-storage";
import { forYouFetchers } from "@/lib/recommendations/fetchers";
import { createForYouSession, type ForYouItem, type ForYouTab } from "@/lib/recommendations/session";
import type { SeedRelation, TasteProfile } from "@/lib/recommendations/taste-profile";

const HREF = "/recommendations";
/** Pages that lie over this one. Coming back from them is not coming back to it. */
const DETAIL = /^\/(show|person|list|share)\//;
/** Away this long, it is another visit. */
const STALE_MS = 4 * 60 * 60 * 1000;
/** They may still be adding things. Wait until they pause. */
const PREPARE_AFTER_MS = 2500;
const ANIME_RATE_LIMIT_COOLDOWN_MS = 90_000;

type Page = {
  session: ReturnType<typeof createForYouSession>;
  items: ForYouItem[];
  hasMore: boolean;
  builtAt: number;
  /** What the viewer had told us by then. */
  known: ReadonlyMap<string, SeedRelation>;
  /** Made because of something they added since the page before it. */
  forNews: boolean;
};

export function trackedKey(item: { mediaType: "tv" | "anime" | "movie"; tmdbId?: number | null; anilistId?: number | null }) {
  if (item.mediaType === "anime") return typeof item.anilistId === "number" ? `anime:${item.anilistId}` : null;
  return typeof item.tmdbId === "number" ? `${item.mediaType}:${item.tmdbId}` : null;
}

const knownIn = (profile: TasteProfile) => new Map(profile.seeds.map((seed) => [seed.key, seed.relation]));

/** Something was added, finished or liked. One more episode of a show is no news. */
const hasNews = (page: Page, profile: TasteProfile | undefined) =>
  !!profile?.seeds.some((seed) => page.known.get(seed.key) !== seed.relation);

/** Which part of the library leads. Moves on with every page, so no two are the same. */
async function nextTurn(tab: ForYouTab) {
  const key = `showtracker.forYou.rotation.${tab}`;
  const stored = Number(await deviceStorage.getItem(key));
  const turn = (Number.isSafeInteger(stored) && stored > 0 ? stored : 0) + 1;
  void deviceStorage.setItem(key, String(turn));
  return turn;
}

/**
 * The For You page. It takes in what the viewer adds or likes: the titles they
 * have not scrolled to yet follow at once, and the top is made anew when they
 * come back from another tab or after some hours. What is already on screen
 * never changes under them.
 */
export function useForYou(tab: ForYouTab, atTop: () => boolean) {
  const { profile, trackedIds, isLoading: isLibraryLoading } = useTasteProfile();
  const { look: noteLook, open, turnPage, flush } = usePassedTitles();
  const focused = useIsFocused();
  const pathname = usePathname();
  const inFront = focused && pathname === HREF;

  const [page, setPage] = useState<Page | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  /** A newer page is there, and the viewer is too far down this one to swap it. */
  const [offered, setOffered] = useState<Page | null>(null);
  const [isAnimeRateLimited, setIsAnimeRateLimited] = useState(false);

  const trackedKeys = useMemo(
    () => new Set((trackedIds ?? []).flatMap((item) => trackedKey(item) ?? [])),
    [trackedIds]
  );
  const hasTaste = profile ? profile.seeds.length > 0 : undefined;
  const latest = useRef({ profile, trackedKeys, isAnimeRateLimited, page, inFront, atTop });
  latest.current = {
    profile,
    trackedKeys: isLibraryLoading ? latest.current.trackedKeys : trackedKeys,
    isAnimeRateLimited,
    page,
    inFront,
    atTop,
  };
  const pages = useRef(new Map<ForYouTab, Page>());
  /** Made while the viewer was elsewhere. */
  const ready = useRef<Page | null>(null);
  const run = useRef<{ make: (why: "refresh" | "return" | "ahead") => Promise<void>; more: () => Promise<void> } | null>(null);

  useEffect(() => {
    if (!isAnimeRateLimited) return;
    const timer = setTimeout(() => setIsAnimeRateLimited(false), ANIME_RATE_LIMIT_COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [isAnimeRateLimited]);

  const show = useCallback((next: Page) => {
    ready.current = null;
    setOffered(null);
    setPage(next);
    setNote(next.forNews ? "Updated with what you added and liked" : "");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let making = false;
    let loadingMore = false;
    ready.current = null;
    setOffered(null);
    setRefreshing(false);
    setIsLoadingMore(false);
    setError(null);
    setNote("");

    const make = async (why: "first" | "refresh" | "return" | "ahead") => {
      const { profile } = latest.current;
      if (making || !profile) return;
      making = true;
      const before = pages.current.get(tab);
      const forNews = why !== "refresh" && !!before && hasNews(before, profile);
      if (why === "refresh") {
        setRefreshing(true);
      } else if (why !== "ahead") {
        setIsLoading(true);
        setPage(null);
        setNote("");
      }
      if (why !== "ahead") setError(null);
      try {
        const [turn, { passed, before: looked, since }] = await Promise.all([nextTurn(tab), turnPage()]);
        if (signal.aborted) return;
        const session = createForYouSession({
          profile,
          tab,
          turn,
          now: Date.now(),
          fetchers: forYouFetchers,
          isTracked: (item: NormalizedShow) => latest.current.trackedKeys.has(trackedKey(item) ?? ""),
          passed,
          // Asking for others means others. Coming back, a strong one may still be there.
          held: why === "refresh" ? looked : undefined,
          since,
          animeAllowed: () => !latest.current.isAnimeRateLimited,
        });
        const round = await session.nextRound(signal);
        if (signal.aborted) return;
        if (round.animeRateLimited) setIsAnimeRateLimited(true);
        if (!round.items.length) {
          if (before) {
            // Better the page they had than an empty one.
            if (why !== "ahead") setPage(before);
            if (why === "refresh") {
              setNote(round.failedSources ? "Couldn’t refresh. Please try again later." : "No other picks available right now.");
            }
            return;
          }
          if (round.failedSources) setError("Failed to load recommendations. Please try again.");
        }
        const next: Page = { session, items: round.items, hasMore: !round.done, builtAt: Date.now(), known: knownIn(profile), forNews };
        if (why === "ahead") {
          ready.current = next;
          // They came back while it was being made, and are looking at the page before it.
          if (latest.current.inFront) setOffered(next);
          return;
        }
        pages.current.set(tab, next);
        show(next);
        if (why === "refresh") {
          // Keep the spotlight and grid in place when the new picks arrive.
          showNotice({
            message: round.failedSources ? "Some sources were unavailable. Showing the picks we found." : "Refreshed from your watch history.",
          });
        }
      } catch (cause) {
        if (signal.aborted) return;
        console.error(cause);
        if (why === "ahead") return;
        setNote("");
        if (before) setPage(before);
        else setError("Failed to load recommendations. Please try again.");
      } finally {
        making = false;
        if (!signal.aborted) {
          setRefreshing(false);
          setIsLoading(false);
        }
      }
    };

    const more = async () => {
      const current = pages.current.get(tab);
      const { profile } = latest.current;
      if (loadingMore || making || !current?.hasMore || !profile) return;
      loadingMore = true;
      setIsLoadingMore(true);
      try {
        current.session.learn(profile);
        const round = await current.session.nextRound(signal);
        if (signal.aborted || pages.current.get(tab) !== current) return;
        if (round.animeRateLimited) setIsAnimeRateLimited(true);
        const had = new Set(current.items.map((item) => item.key));
        const next = { ...current, items: [...current.items, ...round.items.filter((item) => !had.has(item.key))], hasMore: !round.done };
        pages.current.set(tab, next);
        setPage(next);
      } catch (cause) {
        if (!signal.aborted) console.error(cause);
      } finally {
        loadingMore = false;
        if (!signal.aborted) setIsLoadingMore(false);
      }
    };

    run.current = { make, more };
    if (hasTaste === undefined) setIsLoading(true);
    else if (!hasTaste) {
      pages.current.clear();
      setPage(null);
      setIsLoading(false);
    } else {
      // Going back and forth between the kinds keeps each one's page.
      const kept = pages.current.get(tab);
      if (kept && Date.now() - kept.builtAt < STALE_MS && !hasNews(kept, latest.current.profile)) {
        setPage(kept);
        setIsLoading(false);
      } else void make("first");
    }
    return () => {
      controller.abort();
      run.current = null;
    };
    // The library changes with every episode marked. The page is made anew at
    // the moments below, not underneath the viewer.
  }, [hasTaste, show, tab, turnPage]);

  // On another tab, or with the app away. Opening a title from here is neither.
  const away = !inFront && !DETAIL.test(pathname);
  const leftAt = useRef<number | null>(null);
  const cameBack = useCallback(() => {
    const current = latest.current.page;
    if (!current) return;
    const stale = Date.now() - current.builtAt > STALE_MS;
    const next = ready.current;
    if (!next && !stale && !hasNews(current, latest.current.profile)) return;
    if (!latest.current.atTop()) {
      if (next) setOffered(next);
      else void run.current?.make("ahead");
    } else if (next) {
      pages.current.set(tab, next);
      show(next);
    } else void run.current?.make("return");
  }, [show, tab]);

  useEffect(() => {
    if (away) {
      leftAt.current ??= Date.now();
      void flush();
    } else if (inFront && leftAt.current !== null) {
      leftAt.current = null;
      cameBack();
    }
  }, [away, cameBack, flush, inFront]);
  useEffect(() => {
    // A glance at the notifications is "inactive". Only "background" is leaving.
    let left = false;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") left = true;
      if (state !== "active" || !left) return;
      left = false;
      if (latest.current.inFront) cameBack();
    });
    return () => subscription.remove();
  }, [cameBack]);

  // What they add elsewhere is worked into the next page before they are back for it.
  useEffect(() => {
    if (!away || !page || !hasNews(ready.current ?? page, profile)) return;
    const timer = setTimeout(() => void run.current?.make("ahead"), PREPARE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [away, page, profile]);

  const canRefresh = hasTaste === true && !isLoading && !refreshing && !isLoadingMore && !(tab === "anime" && isAnimeRateLimited);
  const refresh = useCallback(() => {
    if (canRefresh) void run.current?.make("refresh");
  }, [canRefresh]);
  const loadMore = useCallback(() => {
    if (!isLoading && !refreshing) void run.current?.more();
  }, [isLoading, refreshing]);
  const showOffered = useCallback(() => {
    if (!offered) return;
    pages.current.set(tab, offered);
    show(offered);
  }, [offered, show, tab]);
  const look = useCallback(
    (keys: readonly string[]) => {
      if (latest.current.inFront) noteLook(keys);
    },
    [noteLook]
  );

  return {
    items: page?.items ?? EMPTY,
    rotation: page?.session,
    inFront,
    trackedIds,
    hasTaste,
    isLoading,
    refreshing,
    isLoadingMore,
    isAnimeRateLimited,
    error,
    note,
    canRefresh,
    refresh,
    loadMore,
    offered: offered !== null,
    showOffered,
    look,
    open,
  };
}

const EMPTY: ForYouItem[] = [];
