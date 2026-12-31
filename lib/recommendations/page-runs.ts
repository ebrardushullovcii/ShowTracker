export type PageRun = { signal: AbortSignal; end(): void };

/**
 * Who may make a page. One the viewer waits for goes before one made out of
 * sight: it takes its place, and is never turned away because of it.
 */
export function createPageRuns() {
  const running: Record<"foreground" | "ahead", AbortController | null> = { foreground: null, ahead: null };
  const stop = (kind: "foreground" | "ahead") => {
    running[kind]?.abort();
    running[kind] = null;
  };
  return {
    /** Null when another one is already on its way. `outdated`: the one out of sight misses the latest news. */
    start(kind: "foreground" | "ahead", outdated = false): PageRun | null {
      if (running.foreground || (kind === "ahead" && running.ahead && !outdated)) return null;
      stop("ahead");
      const controller = new AbortController();
      running[kind] = controller;
      return {
        signal: controller.signal,
        end() {
          // One that was replaced must not end the one that took its place.
          if (running[kind] === controller) running[kind] = null;
        },
      };
    },
    /** The viewer is waiting for a whole new page. One out of sight does not count. */
    waiting: () => running.foreground !== null,
    stopAll() {
      stop("foreground");
      stop("ahead");
    },
  };
}
