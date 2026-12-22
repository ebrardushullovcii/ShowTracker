import { useNavigation } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";

type Page = {
  getState(): { routes: { name: string }[] } | undefined;
  getParent(): Page | undefined;
  setOptions(options: { statusBarHidden: boolean; statusBarAnimation: "fade" }): void;
};

/**
 * Takes the clock and battery away on iPhone while something in a tab fills the
 * screen. Since iOS 27 an app cannot do that as a whole, only the page on screen
 * can, and for a tab that is the page holding all of them. This needs
 * UIViewControllerBasedStatusBarAppearance in app.json. With it, React Native's
 * own StatusBar no longer does anything on iPhone and must not be used there.
 */
export function useHiddenStatusBar(hidden: boolean) {
  const navigation = useNavigation() as unknown as Page;
  useEffect(() => {
    if (Platform.OS !== "ios" || !hidden) return;
    let page: Page | undefined = navigation;
    while (page && !page.getState()?.routes.some((route) => route.name === "(tabs)")) page = page.getParent();
    if (!page) return;
    const tabs = page;
    tabs.setOptions({ statusBarHidden: true, statusBarAnimation: "fade" });
    return () => tabs.setOptions({ statusBarHidden: false, statusBarAnimation: "fade" });
  }, [hidden, navigation]);
}
