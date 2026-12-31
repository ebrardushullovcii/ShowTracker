/** Pushed this far, it is meant. */
const THRESHOLD = 30;
const STEP_MS = 350;
const PAUSE_MS = 150;

/**
 * One push on a wheel or trackpad is one step, whichever way it is stronger.
 * A gentle push begins with tiny events, so they are added up until they mean something.
 */
export function createWheelReader() {
  let lastStep = -Infinity;
  let lastEvent = -Infinity;
  let lastSize = 0;
  let sum = 0;
  /** This push has made its step. What follows is its momentum. */
  let spent = false;
  return (deltaX: number, deltaY: number, now: number): -1 | 0 | 1 => {
    const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
    const size = Math.abs(delta);
    const again = spent && now - lastStep >= STEP_MS && size > lastSize + THRESHOLD;
    if (now - lastEvent > PAUSE_MS || again || (sum && delta && Math.sign(delta) !== Math.sign(sum))) {
      sum = 0;
      spent = false;
    }
    lastEvent = now;
    lastSize = size;
    sum += delta;
    if (spent || Math.abs(sum) < THRESHOLD || now - lastStep < STEP_MS) return 0;
    lastStep = now;
    spent = true;
    return sum > 0 ? 1 : -1;
  };
}
