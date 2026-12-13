import { DarkTheme, ThemeProvider as NavigationThemeProvider } from "@react-navigation/native";
import type { PropsWithChildren } from "react";
import { useEffect } from "react";
import { Platform } from "react-native";
import { useColorScheme } from "nativewind";

export function ThemeProvider({ children }: PropsWithChildren) {
  const { setColorScheme } = useColorScheme();

  useEffect(() => {
    setColorScheme("dark");
  }, [setColorScheme]);

  // Native stack headers take their UIKit appearance from React Navigation, independently of NativeWind.
  if (Platform.OS === "ios") {
    return <NavigationThemeProvider value={DarkTheme}>{children}</NavigationThemeProvider>;
  }

  return <>{children}</>;
}
