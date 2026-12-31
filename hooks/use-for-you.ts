import { useIsFocused } from "@react-navigation/native";
import { usePathname } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { showNotice } from "@/components/Notice";
import { useFranchiseLinks } from "@/hooks/use-franchise-links";
import { usePassedTitles } from "@/hooks/use-passed-titles";
import { useTasteProfile } from "@/hooks/use-taste-profile";
import type { NormalizedShow } from "@/lib/api/types";
import { deviceStorage } from "@/lib/auth/token-storage";
import { catchUp, knownIn, newsSince, type KnownSeed } from "@/lib/recommendations/catch-up";
import { forYouFetchers } from "@/lib/recommendations/fetchers";
import { franchiseMatches } from "@/lib/recommendations/franchise";
import { createPageRuns } from "@/lib/recommendations/page-runs";
import { createForYouSession, type ForYouItem, type ForYouTab } from "@/lib/recommendations/session";
import type { TasteProfile } from "@/lib/recommendations/taste-profile";

const HREF = "/recommendations";
/** Pages that lie over this one. Coming back from them is no new visit, unless something was watched or added there. */
const DETAIL = /^\/(show|person|list|share)\//;
/** Away this long, it is another visit. */
const STALE_MS = 4 * 60 * 60 * 1000;
/** They may still be adding things. Wait until they pause. */
const PREPARE_AFTER_MS = 2500;
/** What they marked just before closing Details can take this long to come round. */
const SETTLES_MS = 5000;
const ANIME_RATE_LIMIT_COOLDOWN_MS = 90_000;

type Page = {
  session: ReturnType<typeof createForYouSession>;
  items: ForYouItem[];
  hasMore: boolean;
  builtAt: number;
  /** What the viewer had told us by then. */
  known: ReadonlyMap<string, KnownSeed>;
  /** Made because of something they added since the page before it. */
  forNews: boolean;
};

export function trackedKey(item: { mediaType: "tv" | "anime" | "movie"; tmdbId?: number | null; anilistId?: number | null }) {
  if (item.mediaType === "anime") return typeof item.anilistId === "number" ? `anime:${item.anilistId}` : null;
  return typeof item.tmdbId === "number" ? `${item.mediaType}:${item.tmdbId}` : null;
}

const hasNews = (page: Page, profile: TasteProfile | undefined) => newsSince(page.known, profile).size > 0;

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
 * come back from another tab or after some hours, or from a title they watched
 * or added. What is already on screen never changes under them.
 */
export function useForYou(tab: ForYouTab, atTop: () => boolean) {
  const { profile, trackedIds, isLoading: isLibraryLoading } = useTasteProfile();
  const { look: noteLook, open, turnPage, flush } = usePassedTitles();
  const loadFranchise = useFranchiseLinks();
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
  const latest = useRef({ profile, trackedIds, trackedKeys, isAnimeRateLimited, page, inFront, atTop });
  latest.current = {
    profile,
    trackedIds,
    trackedKeys: isLibraryLoading ? latest.current.trackedKeys : trackedKeys,
    isAnimeRateLimited,
    page,
    inFront,
    atTop,
  };
  const pages = useRef(new Map<ForYouTab, Page>());
  /** Made while the viewer was elsewhere. */
  const ready = useRef<Page | null>(null);
  /** What was looked at, and since when things are news, as far as only a page nobody has seen yet took it in. */
  const owed = useRef<{ looked: Set<string>; since: number }>({ looked: new Set(), since: Infinity });
  const run = useRef<{ make: (why: "refresh" | "return" | "ahead") => Promise<void>; more: () => Promise<void> } | null>(null);

  useEffect(() => {
    if (!isAnimeRateLimited) return;
    const timer = setTimeout(() => setIsAnimeRateLimited(false), ANIME_RATE_LIMIT_COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [isAnimeRateLimited]);

  const show = useCallback((next: Page) => {
    ready.current = null;
    owed.current = { looked: new Set(), since: Infinity };
    setOffered(null);
    setPage(next);
    setNote(next.forNews ? "Updated with what you added and liked" : "");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const runs = createPageRuns();
    let aheadKnows: Page["known"] = new Map();
    let loadingMore = false;
    ready.current = null;
    setOffered(null);
    setRefreshing(false);
    setIsLoadingMore(false);
    setError(null);
    setNote("");

    const make = async (why: "first" | "refresh" | "return" | "ahead") => {
      const { profile } = latest.current;
      if (!profile) return;
      const own = why === "ahead"
        ? runs.start("ahead", newsSince(aheadKnows, profile).size > 0)
        : runs.start("foreground");
      if (!own) return;
      const { signal } = own;
      if (why === "ahead") aheadKnows = knownIn(profile);
      const before = pages.current.get(tab);
      const news = before && newsSince(before.known, profile);
      const forNews = why !== "refresh" && !!news?.size;
      if (why === "refresh") {
        setRefreshing(true);
      } else if (why !== "ahead") {
        setIsLoading(true);
        setPage(null);
        setNote("");
      }
      if (why !== "ahead") setError(null);
      try {
        const turned = turnPage().then(({ passed, before: looked, since }) => {
          // Kept even when this page is given up: the next one still has to know.
          looked.forEach((key) => owed.current.looked.add(key));
          owed.current.since = Math.min(owed.current.since, since);
          return passed;
        });
        const [turn, passed, links] = await Promise.all([nextTurn(tab), turned, loadFranchise()]);
        if (signal.aborted) return;
        const { looked, since } = owed.current;
        const session = createForYouSession({
          profile,
          tab,
          turn,
          now: Date.now(),
          fetchers: forYouFetchers,
          isTracked: (item: NormalizedShow) => latest.current.trackedKeys.has(trackedKey(item) ?? ""),
          franchise: franchiseMatches(links, latest.current.trackedIds ?? []),
          passed,
          // Asking for others means others. Coming back, a strong one may still be there.
          held: why === "refresh" ? looked : undefined,
          since,
          news,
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
        own.end();
        if (!signal.aborted && why !== "ahead") {
          setRefreshing(false);
          setIsLoading(false);
        }
      }
    };

    const more = async () => {
      const current = pages.current.get(tab);
      const { profile } = latest.current;
      if (loadingMore || runs.waiting() || !current?.hasMore || !profile) return;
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
      runs.stopAll();
      run.current = null;
    };
    // The library changes with every episode marked. The page is made anew at
    // the moments below, not underneath the viewer.
  }, [hasTaste, loadFranchise, show, tab, turnPage]);

  // On another tab, or with the app away. Opening a title from here is neither.
  const inDetails = !inFront && DETAIL.test(pathname);
  const away = !inFront && !inDetails;
  const left = useRef<"away" | "details" | null>(null);
  /** Until then, news still belongs to the title they just closed. */
  const settlesAt = useRef(0);
  const cameBack = useCallback((from: "away" | "details" | "late") => {
    const { page: current, profile, atTop } = latest.current;
    if (!current) return false;
    // One made before the last thing they told us is out of date itself.
    const next = ready.current && !hasNews(ready.current, profile) ? ready.current : null;
    const move = catchUp({
      from,
      news: hasNews(current, profile),
      stale: Date.now() - current.builtAt > STALE_MS,
      ready: next !== null,
      atTop: atTop(),
    });
    if (move === "offer") setOffered(next);
    else if (move === "prepare") void run.current?.make("ahead");
    else if (move === "remake") void run.current?.make("return");
    else if (move === "show" && next) {
      pages.current.set(tab, next);
      show(next);
    }
    return move !== "nothing";
  }, [show, tab]);

  useEffect(() => {
    if (away) {
      left.current = "away";
      void flush();
    } else if (inDetails) {
      left.current ??= "details";
    } else if (inFront && left.current !== null) {
      const from = left.current;
      left.current = null;
      const caughtUp = cameBack(from);
      settlesAt.current = caughtUp ? 0 : Date.now() + SETTLES_MS;
    }
  }, [away, cameBack, flush, inDetails, inFront]);
  useEffect(() => {
    if (inFront && Date.now() < settlesAt.current && cameBack("late")) settlesAt.current = 0;
  }, [cameBack, inFront, profile]);
  useEffect(() => {
    // A glance at the notifications is "inactive". Only "background" is leaving.
    let hidden = false;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") hidden = true;
      if (state !== "active" || !hidden) return;
      hidden = false;
      if (latest.current.inFront) cameBack("away");
    });
    return () => subscription.remove();
  }, [cameBack]);

  // What they add elsewhere, or on a title's own page, is worked into the next
  // page before they are back for it.
  useEffect(() => {
    if (inFront || !page || !hasNews(ready.current ?? page, profile)) return;
    const timer = setTimeout(() => void run.current?.make("ahead"), PREPARE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [inFront, page, profile]);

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
