import { useSyncExternalStore } from "react";

let hidden = false;
const listeners = new Set<() => void>();

/** Takes the tab bar away while something in a tab fills the screen. */
export function setTabBarHidden(next: boolean) {
  if (hidden === next) return;
  hidden = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTabBarHidden() {
  return useSyncExternalStore(subscribe, () => hidden, () => false);
}
