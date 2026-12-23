/**
 * Hands over what several sources find for one question. Answers that come close
 * together are shown together. A slow source does not hold up the others: what it
 * finds comes after, for the caller to add at the end.
 */
export function collectAnswers<T>(
  sources: readonly Promise<T[]>[],
  {
    graceMs,
    signal,
    onAnswers,
  }: {
    /** How long the first answer waits for the others. */
    graceMs: number;
    signal: AbortSignal;
    /** `found` holds what is new, by source. */
    onAnswers: (found: T[][], state: { first: boolean; left: number; failed: number }) => void;
  }
) {
  let left = sources.length;
  let failed = 0;
  let first = true;
  let waiting: T[][] = sources.map(() => []);
  let grace: ReturnType<typeof setTimeout> | undefined;
  const show = () => {
    clearTimeout(grace);
    grace = undefined;
    if (signal.aborted) return;
    const found = waiting;
    waiting = sources.map(() => []);
    onAnswers(found, { first, left, failed });
    first = false;
  };
  signal.addEventListener("abort", () => clearTimeout(grace), { once: true });
  sources.forEach((source, at) => {
    void source
      .then(
        (items) => {
          waiting[at] = items;
        },
        () => {
          failed += 1;
        }
      )
      .then(() => {
        left -= 1;
        if (signal.aborted) return;
        if (!left || (!first && waiting[at].length)) show();
        else if (first && waiting[at].length) grace ??= setTimeout(show, graceMs);
      });
  });
}
