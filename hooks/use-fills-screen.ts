import { requireOptionalNativeModule } from "expo";
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import {
  acquireScreenFilled,
  acquireScreenTurning,
  getScreenFilled,
  getScreenTurning,
  subscribeScreenFill,
} from "@/lib/navigation/screen-fill";
import { setTabBarHidden } from "@/lib/navigation/tab-bar";

/** Upright until it is told otherwise. Missing in builds before 0.1.10, which never turn. */
const turning =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<{ allow(turning: boolean): void }>("ShowTrackerTurning")
    : null;

export function useScreenTurning() {
  return useSyncExternalStore(subscribeScreenFill, getScreenTurning, () => false);
}

export function useScreenFilled() {
  return useSyncExternalStore(subscribeScreenFill, getScreenFilled, () => false);
}

/**
 * For a trailer screen (either the Trailers tab or a Details trailer overlay)
 * that fills the screen. With `turns` the app turns with the phone, which every
 * other page leaves alone. While it `fills` the screen, the tab bar, the clock
 * and battery, and the line at the bottom edge are gone.
 *
 * Since iOS 27 only the root stack options hide the clock reliably across tabs
 * and modal overlays, so `app/_layout.tsx` reads `useScreenFilled()` /
 * `useScreenTurning()` directly instead of mutating individual tab options.
 */
export function useFillsScreen({ turns, fills }: { turns: boolean; fills: boolean }) {
  useEffect(() => {
    if (Platform.OS === "web" || !turns) return;
    return acquireScreenTurning((allowed) => turning?.allow(allowed));
  }, [turns]);
  useEffect(() => {
    if (!fills) return;
    return acquireScreenFilled((hidden) => setTabBarHidden(hidden));
  }, [fills]);
}
