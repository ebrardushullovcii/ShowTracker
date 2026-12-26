import { useNavigation } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";
import { useOnTabReselect } from "@/hooks/use-tab-reselect";

export function useTrailerReselect(active: boolean, onReselect: () => void) {
  useOnTabReselect(onReselect);
  const navigation = useNavigation();
  useEffect(() => {
    if (!active || Platform.OS !== "ios") return;
    // Expo NativeTabs dispatches JUMP_TO even for the selected tab. Only
    // that tab's history changes on a repeat, not on a child screen update.
    let tabs: typeof navigation | undefined = navigation;
    while (tabs && tabs.getState()?.type !== "tab") tabs = tabs.getParent();
    if (!tabs) return;
    let previous = tabs.getState();
    return tabs.addListener("state", ({ data: { state } }) => {
      const before = previous;
      previous = state;
      if (before && state.key === before.key && state.history !== before.history &&
          state.routes[state.index]?.name === "trailers" &&
          before.routes[before.index]?.key === state.routes[state.index]?.key &&
          navigation.isFocused()) onReselect();
    });
  }, [active, navigation, onReselect]);
}
