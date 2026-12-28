const stateListeners = new Set<() => void>();
let turningHolders = 0;
let fillsHolders = 0;

function emitState() {
  stateListeners.forEach((listener) => listener());
}

export function subscribeScreenFill(listener: () => void) {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function getScreenTurning() {
  return turningHolders > 0;
}

export function getScreenFilled() {
  return fillsHolders > 0;
}

/** Reference-counted rotation permission so nested trailer overlays never clobber an underlying tab. */
export function acquireScreenTurning(onChange?: (allowed: boolean) => void) {
  turningHolders += 1;
  if (turningHolders === 1) {
    onChange?.(true);
    emitState();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    turningHolders = Math.max(0, turningHolders - 1);
    if (turningHolders === 0) {
      onChange?.(false);
      emitState();
    }
  };
}

/** Reference-counted fullscreen chrome hiding (tab bar, iOS status bar & home indicator). */
export function acquireScreenFilled(onChange?: (filled: boolean) => void) {
  fillsHolders += 1;
  if (fillsHolders === 1) {
    onChange?.(true);
    emitState();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    fillsHolders = Math.max(0, fillsHolders - 1);
    if (fillsHolders === 0) {
      onChange?.(false);
      emitState();
    }
  };
}
