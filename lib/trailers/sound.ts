/**
 * Whether a browser would now start a trailer with sound. It wants a real click
 * or key press on the page first, and only the browser knows which ones count: a
 * modifier held for a shortcut or a screenshot reaches the page without counting.
 * Browsers too old to be asked get the benefit of the doubt after a click.
 */
export function browserAllowsSound(
  browser: { userActivation?: { hasBeenActive: boolean } } | undefined,
  event?: string
) {
  if (!browser) return false;
  return browser.userActivation ? browser.userActivation.hasBeenActive : event === "pointerup";
}
