type ClearPass = { removedCount: number; hitCap?: boolean };

export const MAX_CLEAR_PASSES = 20;

/**
 * The server clears a limited number of episodes per call and reports `hitCap` when it stopped there.
 * Calls again until it is done, stops making progress, or reaches `maxPasses`. Errors go to the caller.
 */
export async function clearUntilDone(
  clearPass: () => Promise<ClearPass>,
  maxPasses = MAX_CLEAR_PASSES
) {
  let removedCount = 0;
  let passes = 0;
  let hitCap = false;
  while (passes < maxPasses) {
    const result = await clearPass();
    passes += 1;
    removedCount += result.removedCount;
    hitCap = result.hitCap === true;
    if (!hitCap || result.removedCount <= 0) break;
  }
  return { removedCount, passes, hitCap };
}
