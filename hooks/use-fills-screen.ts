import { requireOptionalNativeModule } from "expo";
import { useNavigation } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";
import { setTabBarHidden } from "@/lib/navigation/tab-bar";

/** Upright until it is told otherwise. Missing in builds before 0.1.10, which never turn. */
const turning = Platform.OS === "ios" ? requireOptionalNativeModule<{ allow(turning: boolean): void }>("ShowTrackerTurning") : null;

type PageOptions = {
  /** Android only. */
  orientation?: "default" | "portrait";
  statusBarHidden?: boolean;
  statusBarAnimation?: "fade";
  autoHideHomeIndicator?: boolean;
};
type Page = {
  getState(): { routes: { name: string }[] } | undefined;
  getParent(): Page | undefined;
  setOptions(options: PageOptions): void;
};

/** The page that holds the tabs. iOS asks that one, a tab has no say. */
function tabsPage(navigation: Page) {
  let page: Page | undefined = navigation;
  while (page && !page.getState()?.routes.some((route) => route.name === "(tabs)")) page = page.getParent();
  return page;
}

/**
 * For something in a tab that fills the screen. With `turns` the app turns with
 * the phone, which every other page leaves alone. While it `fills` the screen,
 * the tab bar, the clock and battery, and the line at the bottom edge are gone.
 *
 * Since iOS 27 only the page on screen can hide the clock. This needs
 * UIViewControllerBasedStatusBarAppearance in app.json. With it, React Native's
 * own StatusBar no longer does anything on iPhone and must not be used there.
 */
export function useFillsScreen({ turns, fills }: { turns: boolean; fills: boolean }) {
  const navigation = useNavigation() as unknown as Page;
  useEffect(() => {
    if (Platform.OS === "web" || !turns) return;
    if (Platform.OS === "ios") {
      turning?.allow(true);
      return () => turning?.allow(false);
    }
    const page = tabsPage(navigation);
    page?.setOptions({ orientation: "default" });
    return () => page?.setOptions({ orientation: "portrait" });
  }, [navigation, turns]);
  useEffect(() => {
    if (!fills) return;
    setTabBarHidden(true);
    const page = Platform.OS === "ios" ? tabsPage(navigation) : undefined;
    page?.setOptions({ statusBarHidden: true, statusBarAnimation: "fade", autoHideHomeIndicator: true });
    return () => {
      setTabBarHidden(false);
      page?.setOptions({ statusBarHidden: false, statusBarAnimation: "fade", autoHideHomeIndicator: false });
    };
  }, [fills, navigation]);
}
