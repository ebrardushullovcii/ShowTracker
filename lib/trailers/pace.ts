/**
 * Lets the first `burst` calls go at once, then runs at most `lanes` at a time.
 * Ranking a feed takes many small requests to a provider that turns a flood
 * away: the first screen gets its answers quickly, the rest arrive in step.
 * The newest call in line goes first, so the few titles needed next are not
 * stuck behind a long round of picks that nobody is waiting for.
 */
export function pace<Args extends unknown[], Result>(
  run: (...args: Args) => Promise<Result>,
  { burst, lanes }: { burst: number; lanes: number }
): (...args: Args) => Promise<Result> {
  let left = burst;
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (...args) => {
    if (left > 0) {
      left -= 1;
      return run(...args);
    }
    if (running >= lanes) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try {
      return await run(...args);
    } finally {
      // Hand the lane straight on.
      const next = waiting.pop();
      if (next) next();
      else running -= 1;
    }
  };
}
