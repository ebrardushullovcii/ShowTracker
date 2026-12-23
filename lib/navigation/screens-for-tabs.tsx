import type { ComponentProps } from "react";
import { BottomTabs as NativeBottomTabs } from "react-native-screens";
import { useTabBarHidden } from "./tab-bar";

// expo-router draws the iPhone tab bar with react-native-screens, which can hide
// it, but has no option for that yet. metro.config.js hands expo-router's tabs
// this module instead, the same one with that single prop filled in.
export * from "react-native-screens";

export function BottomTabs(props: ComponentProps<typeof NativeBottomTabs>) {
  return <NativeBottomTabs {...props} tabBarHidden={useTabBarHidden()} />;
}
