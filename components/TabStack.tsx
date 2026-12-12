import { Slot, Stack } from "expo-router";
import { Platform } from "react-native";

// Let UIKit own both sizes of the title and the transition between them.
// iOS 26 draws its own scroll edge, so only older bars need a material.
export const nativePageOptions = {
  headerShown: true,
  headerLargeTitleEnabled: true,
  headerTransparent: true,
  headerTintColor: "#fafafa",
  headerBackButtonDisplayMode: "minimal",
  headerShadowVisible: false,
  headerLargeTitleShadowVisible: false,
  headerTitleStyle: { color: "#fafafa", fontFamily: "Manrope_700Bold" },
  headerLargeTitleStyle: { color: "#fafafa", fontFamily: "Manrope_800ExtraBold" },
  headerBlurEffect: Number.parseInt(String(Platform.Version), 10) < 26 ? "systemThinMaterialDark" : undefined,
  scrollEdgeEffects: { top: "soft", bottom: "automatic", left: "automatic", right: "automatic" },
  contentStyle: { backgroundColor: "#09090b" },
} as const;

export function TabStack({ title }: { title: string }) {
  if (Platform.OS !== "ios") return <Slot />;
  return (
    <Stack screenOptions={nativePageOptions}>
      <Stack.Screen name="index" options={{ title }} />
    </Stack>
  );
}
