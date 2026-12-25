type ClearPass = { removedCount: number; hitCap?: boolean };

export const MAX_CLEAR_PASSES = 20;

export class IncompleteClearError extends Error {
  readonly removedCount: number;
  readonly passes: number;

  constructor(removedCount: number, passes: number) {
    super("Could not finish clearing all watched episodes. Please try again.");
    this.name = "IncompleteClearError";
    this.removedCount = removedCount;
    this.passes = passes;
  }
}

/**
 * The server clears a limited number of episodes per call and reports `hitCap` when it stopped there.
 * Calls again until it is done, stops making progress, or reaches `maxPasses`. Errors go to the caller.
 */
export async function clearUntilDone(
  clearPass: () => Promise<ClearPass>,
  maxPasses = MAX_CLEAR_PASSES,
  onPass?: (result: ClearPass) => void
) {
  let removedCount = 0;
  let passes = 0;
  let hitCap = false;
  while (passes < maxPasses) {
    const result = await clearPass();
    passes += 1;
    removedCount += result.removedCount;
    onPass?.(result);
    hitCap = result.hitCap === true;
    if (!hitCap || result.removedCount <= 0) break;
  }
  return { removedCount, passes, hitCap };
}

/**
 * Runs a capped franchise clear and keeps client state honest when a pass fails or hits the cap.
 * If nothing was committed yet, rolls back the optimistic state; if at least one pass committed or
 * the server still reports `hitCap`, reloads authoritative server state instead of restoring stale UI.
 */
export async function runFranchiseClear(options: {
  clearPass: () => Promise<ClearPass>;
  onComplete: (result: { removedCount: number; passes: number }) => void;
  onRollback: () => void;
  onPartialReconcile: () => void;
  maxPasses?: number;
}) {
  let committedCount = 0;
  try {
    const result = await clearUntilDone(
      options.clearPass,
      options.maxPasses ?? MAX_CLEAR_PASSES,
      (pass) => {
        if (pass.removedCount > 0) committedCount += pass.removedCount;
      }
    );
    if (result.hitCap) {
      options.onPartialReconcile();
      throw new IncompleteClearError(result.removedCount, result.passes);
    }
    options.onComplete({ removedCount: result.removedCount, passes: result.passes });
    return result;
  } catch (error) {
    if (!(error instanceof IncompleteClearError)) {
      if (committedCount > 0) {
        options.onPartialReconcile();
      } else {
        options.onRollback();
      }
    }
    throw error;
  }
}
