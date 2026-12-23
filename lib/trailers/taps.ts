/** Two taps this close together are a double tap. */
export const DOUBLE_TAP_MS = 280;
/** A double tap on the picture skips this far, and every further tap as far again. */
export const SKIP_SECONDS = 10;
/** This long after a skip, one more tap on the same side still belongs to it. */
export const SKIP_GOES_ON_MS = 700;

/** -1 is the left half of the picture, 1 the right half. */
export type Side = -1 | 1;
export type TapMeaning = { kind: "single" } | { kind: "like" } | { kind: "skip"; side: Side; seconds: number };

/** Tells what a tap means, given the ones before it. `side` is null beside the picture. */
export function createTapReader() {
  let last = -Infinity;
  let skip: { side: Side; seconds: number; until: number } | null = null;
  return (at: number, side: Side | null): TapMeaning => {
    if (skip && side === skip.side && at < skip.until) {
      skip = { side, seconds: skip.seconds + SKIP_SECONDS, until: at + SKIP_GOES_ON_MS };
      return { kind: "skip", side, seconds: skip.seconds };
    }
    skip = null;
    const isSecond = at - last < DOUBLE_TAP_MS;
    last = isSecond ? -Infinity : at;
    if (!isSecond) return { kind: "single" };
    if (side === null) return { kind: "like" };
    skip = { side, seconds: SKIP_SECONDS, until: at + SKIP_GOES_ON_MS };
    return { kind: "skip", side, seconds: SKIP_SECONDS };
  };
}

/** Where a skip lands. Just short of the end, so the trailer still ends by itself. */
export function skipTo(time: number, duration: number, side: Side) {
  return Math.min(Math.max(0, time + side * SKIP_SECONDS), Math.max(0, duration - 1));
}
