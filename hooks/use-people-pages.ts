import { useCallback, useEffect, useRef, useState } from "react";

// The caller keys the component by query or person so a new identity starts empty.
export function usePeoplePages<T extends { more: boolean }>(
  load: (page: number, signal: AbortSignal) => Promise<T>,
) {
  const [pages, setPages] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const active = useRef<AbortController | null>(null);

  const fetchPage = useCallback(
    async (number: number) => {
      if (active.current) return;
      const controller = new AbortController();
      active.current = controller;
      setLoading(true);
      setFailed(false);
      const timeout = setTimeout(() => {
        if (active.current !== controller) return;
        active.current = null;
        controller.abort();
        setFailed(true);
        setLoading(false);
      }, 15000);
      try {
        const value = await load(number, controller.signal);
        if (!controller.signal.aborted) setPages((prev) => [...prev.slice(0, number - 1), value]);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        clearTimeout(timeout);
        if (active.current === controller) {
          active.current = null;
          setLoading(false);
        }
      }
    },
    [load],
  );

  useEffect(() => {
    void fetchPage(1);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [fetchPage]);

  return { pages, loading, failed, more: pages[pages.length - 1]?.more, fetchPage };
}
