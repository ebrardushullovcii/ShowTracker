/** After this many trailers it is time to clear away what the ones before left behind. */
export const CLEAR_AFTER = 8;
/** By now the page has settled and its trailer plays. The clearing is over before the next swipe. */
const CALM_MS = 1600;
/** Someone who never rests gets it between two swipes, once it is long overdue. */
const OVERDUE_MS = 350;

/** How long to wait on page `index` before clearing, or null when it is too early. `cleared` is the page it was last done on. */
export function clearAwayDelay(index: number, cleared: number): number | null {
  const passed = Math.abs(index - cleared);
  if (passed < CLEAR_AFTER) return null;
  return passed < CLEAR_AFTER * 2 ? CALM_MS : OVERDUE_MS;
}
