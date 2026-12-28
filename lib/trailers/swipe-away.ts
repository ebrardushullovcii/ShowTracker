/** Closing the Details trailer by swiping: down like a drawer, or in from the left edge like a page. */

/** How far from the left edge a swipe back may start. */
export const EDGE_WIDTH = 24;
/** A finger moves this far before the page follows it. A hold gives up at 10 points, so the two never overlap. */
export const SWIPE_STARTS = 12;

export type SwipeDirection = "down" | "back";

const MIN_TRAVEL = 12;
/** The same pull and flick that close the app's drawers. */
const DOWN = { reach: 110, flick: 900 };
const BACK = { share: 0.35, flick: 500 };
/** Moving back this fast at the end means the viewer changed their mind. */
const TAKEN_BACK = -100;

/** Whether letting go here closes the trailer. `travel` and `velocity` count in the direction of the swipe. */
export function swipesAway(direction: SwipeDirection, travel: number, velocity: number, width: number) {
  "worklet";
  if (travel <= MIN_TRAVEL || velocity < TAKEN_BACK) return false;
  const reach = direction === "down" ? DOWN.reach : width * BACK.share;
  const flick = direction === "down" ? DOWN.flick : BACK.flick;
  return travel > reach || velocity > flick;
}

/** How long the page takes to leave the screen, going on at about the speed of the finger. */
export function leaveDuration(left: number, velocity: number) {
  "worklet";
  return Math.min(260, Math.max(140, (2000 * Math.max(0, left)) / Math.max(velocity, 1)));
}
