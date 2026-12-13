import { Slot, Stack } from "expo-router";
import { Platform } from "react-native";

// One transparent UIKit toolbar. Its title and action share the same row.
// The scroll view supplies the soft edge on iOS 26, older bars use a material.
export const glass = Platform.OS === "ios" && Number.parseInt(String(Platform.Version), 10) >= 26;
export const nativePageOptions = {
  headerShown: true,
  headerLargeTitleEnabled: false,
  headerTransparent: true,
  headerTintColor: "#fafafa",
  headerBackButtonDisplayMode: "minimal",
  headerShadowVisible: false,
  headerLargeTitleShadowVisible: false,
  headerTitleStyle: { color: "#fafafa", fontFamily: "Manrope_700Bold" },
  headerBlurEffect: glass ? undefined : "systemChromeMaterialDark",
  scrollEdgeEffects: { top: "soft", bottom: "automatic", left: "automatic", right: "automatic" },
  contentStyle: { backgroundColor: "#09090b" },
} as const;

export const nativeInlineOptions = {
  ...nativePageOptions,
  headerTransparent: false,
  headerBlurEffect: undefined,
  headerStyle: { backgroundColor: "#09090b" },
} as const;

export function TabStack({ title }: { title: string }) {
  if (Platform.OS !== "ios") return <Slot />;
  return (
    <Stack screenOptions={nativePageOptions}>
      <Stack.Screen name="index" options={{ title }} />
    </Stack>
  );
}
