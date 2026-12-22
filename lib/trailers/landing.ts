/** Points per millisecond. Slower than this a finger is still: none lifts without a tremble. */
const STILL = 0.1;
/** This fast it is a flick, however short. */
const FLICK = 0.25;

/** A finished drag. Places are counted in pages: 3.5 is halfway between page 3 and page 4. */
export type Drag = {
  /** Where the feed was as the finger came down. In mid-flight that is between two pages. */
  start: number;
  /** The furthest it was taken back and forward. */
  low: number;
  high: number;
  /** Where the finger let go, and the speed it had, in points per millisecond. */
  end: number;
  velocity: number;
};

/** The page a drag ends on. `reach` is how far a slow finger has to go to mean it. */
export function landingPage({ start, low, high, end, velocity }: Drag, reach: number): number {
  "worklet";
  const from = Math.round(start);
  const moved = end - start;
  const far = Math.abs(moved) >= reach;
  // A flick shows the way by itself. A slow, short swipe is meant to turn the
  // page as well, unless the finger was on its way back as it lifted.
  const way = Math.abs(velocity) >= (far ? STILL : FLICK) ? Math.sign(velocity) : far ? Math.sign(moved) : 0;
  const next = way > 0 ? Math.ceil(end) : way < 0 ? Math.floor(end) : Math.round(end);
  // However hard, one swipe is one page.
  const to = Math.max(from - 1, Math.min(from + 1, next));
  if (to === from) return from;
  // They pulled the page one way and brought it back where it was. The finger is
  // often still moving as it lifts, a hair past the start: that is not a swipe
  // to the page on the other side.
  const otherWay = to > from ? from - low : high - from;
  return otherWay >= reach && Math.abs(end - from) < reach ? from : to;
}
