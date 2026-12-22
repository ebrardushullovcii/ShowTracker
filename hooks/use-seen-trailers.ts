import { useConvex, useMutation } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { deviceStorage } from "@/lib/auth/token-storage";
import {
  REFUSED_TRAILERS_STORAGE_KEY,
  SEEN_TRAILERS_STORAGE_KEY,
  dayNumber,
  decodeSeenTrailers,
  encodeSeenTrailers,
  mergeSeenTrailers,
} from "@/lib/trailers/seen";

/** The first trailer does not wait for the account longer than this. */
const ACCOUNT_WAIT_MS = 2500;
/** A few swipes make one save. */
const SAVE_AFTER_MS = 4000;
/** Back this soon, nothing will have been watched elsewhere. */
const FRESH_MS = 15_000;
const NONE: ReadonlySet<string> = new Set();

const stored = (key: string) => Promise.resolve(deviceStorage.getItem(key)).catch(() => null);
const within = <T,>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Too slow")), ms))]);

/**
 * The trailers this viewer has watched lately, on any of their devices.
 * `watched` is null until it is known. `elsewhere` are the ones that turned out
 * to have been watched on another device while this one was open.
 */
export function useSeenTrailers(inFront: boolean) {
  const convex = useConvex();
  const note = useMutation(api.trailers.noteSeen);
  const [lists, setLists] = useState<{ watched: Map<string, number>; refused: Map<string, number> } | null>(null);
  const [elsewhere, setElsewhere] = useState(NONE);
  const unsaved = useRef(new Map<string, number>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readAt = useRef(0);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!unsaved.current.size) return;
    const batch = unsaved.current;
    unsaved.current = new Map();
    try {
      await note({ seen: encodeSeenTrailers(batch) });
    } catch {
      // Goes with the next ones, or on the next visit from the device's own list.
      mergeSeenTrailers(unsaved.current, batch);
    }
  }, [note]);
  const saveSoon = useCallback(() => {
    timer.current ??= setTimeout(() => void save(), SAVE_AFTER_MS);
  }, [save]);

  const readAccount = useCallback(async () => {
    const seen = decodeSeenTrailers(await convex.query(api.trailers.getSeen, {}), Date.now());
    readAt.current = Date.now();
    return seen;
  }, [convex]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [ownText, refusedText, account] = await Promise.all([
        stored(SEEN_TRAILERS_STORAGE_KEY),
        stored(REFUSED_TRAILERS_STORAGE_KEY),
        within(readAccount(), ACCOUNT_WAIT_MS).catch(() => null),
      ]);
      if (cancelled) return;
      const watched = decodeSeenTrailers(ownText, Date.now());
      if (account) {
        // What only this device knows: from before the account kept the list, or from when it was offline.
        const both = new Map(account);
        for (const key of mergeSeenTrailers(both, watched)) unsaved.current.set(key, both.get(key)!);
        mergeSeenTrailers(watched, account);
        if (unsaved.current.size) saveSoon();
      }
      setLists({ watched, refused: decodeSeenTrailers(refusedText, Date.now()) });
    })();
    return () => {
      cancelled = true;
    };
  }, [readAccount, saveSoon]);

  // Leaving is when the last few would be lost. Coming back is when another device may know more.
  useEffect(() => {
    if (!inFront) {
      void save();
      return;
    }
    if (!lists || Date.now() - readAt.current < FRESH_MS) return;
    let cancelled = false;
    void readAccount()
      .then((account) => {
        if (cancelled) return;
        const news = mergeSeenTrailers(lists.watched, account);
        if (!news.length) return;
        void deviceStorage.setItem(SEEN_TRAILERS_STORAGE_KEY, encodeSeenTrailers(lists.watched));
        setElsewhere(new Set(news));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [inFront, lists, readAccount, save]);
  useEffect(() => () => void save(), [save]);

  const markSeen = useCallback(
    (key: string) => {
      const today = dayNumber(Date.now());
      if (!lists || lists.watched.get(key) === today) return;
      lists.watched.set(key, today);
      void deviceStorage.setItem(SEEN_TRAILERS_STORAGE_KEY, encodeSeenTrailers(lists.watched));
      unsaved.current.set(key, today);
      saveSoon();
    },
    [lists, saveSoon]
  );
  /** This device's player refuses it. Another one may well play it, so only this one remembers. */
  const markRefused = useCallback(
    (key: string) => {
      if (!lists) return;
      lists.refused.set(key, dayNumber(Date.now()));
      void deviceStorage.setItem(REFUSED_TRAILERS_STORAGE_KEY, encodeSeenTrailers(lists.refused));
    },
    [lists]
  );

  return { lists, elsewhere, markSeen, markRefused };
}
