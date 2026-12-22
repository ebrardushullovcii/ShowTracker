import { useConvex, useMutation } from "convex/react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { api } from "@/convex/_generated/api";
import { decodePassed, notePassed, restingTitles, type Passed } from "@/lib/recommendations/passed";

/** Half of it on screen for this long, and the viewer has had a look at it. */
export const LOOKED_AT = { itemVisiblePercentThreshold: 50, minimumViewTime: 1000 };
const SAVE_AFTER_MS = 30_000;
const SAVE_LIMIT = 200;
/** First time here: what was added in the last few days is still news. */
const NEWS_DAYS = 3;

/**
 * Remembers which suggestions the viewer has looked at and left, on this
 * device and any other, so the next page can lead with something else.
 */
export function usePassedTitles() {
  const convex = useConvex();
  const save = useMutation(api.suggestions.notePassed);
  const memory = useRef<ReadonlyMap<string, Passed>>(new Map());
  const seen = useRef(new Set<string>());
  const wanted = useRef(new Set<string>());
  const unsaved = useRef({ keys: new Set<string>(), opened: new Set<string>() });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPage = useRef<number | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const keys = [...unsaved.current.keys].slice(0, SAVE_LIMIT);
    const opened = [...unsaved.current.opened].slice(0, SAVE_LIMIT);
    if (!keys.length && !opened.length) return;
    keys.forEach((key) => unsaved.current.keys.delete(key));
    opened.forEach((key) => unsaved.current.opened.delete(key));
    try {
      await save({ keys, opened });
    } catch {
      // Goes with the next ones. Until then this device knows.
      keys.forEach((key) => unsaved.current.keys.add(key));
      opened.forEach((key) => unsaved.current.opened.add(key));
    }
  }, [save]);

  const saveSoon = useCallback(() => {
    timer.current ??= setTimeout(() => void flush(), SAVE_AFTER_MS);
  }, [flush]);

  /** Call with what is on screen, as often as it changes. */
  const look = useCallback(
    (keys: readonly string[]) => {
      for (const key of keys) {
        if (seen.current.has(key) || wanted.current.has(key)) continue;
        seen.current.add(key);
        unsaved.current.keys.add(key);
        saveSoon();
      }
    },
    [saveSoon]
  );

  /** The viewer opened this one, which is the opposite of passing it over. */
  const open = useCallback(
    (key: string) => {
      wanted.current.add(key);
      unsaved.current.keys.delete(key);
      unsaved.current.opened.add(key);
      saveSoon();
    },
    [saveSoon]
  );

  /** For a new page: what is resting, what was looked at on the page before it, and since when the viewer's changes are news. */
  const turnPage = useCallback(async () => {
    const before: ReadonlySet<string> = new Set(seen.current);
    await flush();
    let since = lastPage.current;
    try {
      const { passed, at } = await convex.query(api.suggestions.getPassed, {});
      memory.current = decodePassed(passed);
      since ??= at;
    } catch {
      // A page without it is still a good one.
      memory.current = notePassed(memory.current, [...before], Date.now());
    }
    const now = Date.now();
    const { keys, opened } = unsaved.current;
    memory.current = notePassed(memory.current, [...keys], now, [...opened]);
    seen.current = new Set();
    lastPage.current = now;
    return { passed: restingTitles(memory.current, now), before, since: since ?? now - NEWS_DAYS * 86_400_000 };
  }, [convex, flush]);

  // Leaving is when the last few would be lost.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") void flush();
    });
    return () => {
      subscription.remove();
      void flush();
    };
  }, [flush]);

  return useMemo(() => ({ look, open, turnPage, flush }), [flush, look, open, turnPage]);
}
