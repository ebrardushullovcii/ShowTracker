/** Where a trailer is. Kept outside React state so a tick redraws the time and nothing else. */
export type TrailerClock = {
  get(): TrailerTime;
  set(next: TrailerTime): void;
  subscribe(listener: () => void): () => void;
};
export type TrailerTime = { time: number; duration: number };

export function createTrailerClock(): TrailerClock {
  let value: TrailerTime = { time: 0, duration: 0 };
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
