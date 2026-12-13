import { Slot, Stack } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import type { PropsWithChildren } from "react";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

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
  scrollEdgeEffects: { top: "soft", bottom: "soft", left: "automatic", right: "automatic" },
  contentStyle: { backgroundColor: "#09090b" },
} as const;

export const nativeInlineOptions = {
  ...nativePageOptions,
  headerTransparent: false,
  headerBlurEffect: undefined,
  headerStyle: { backgroundColor: "#09090b" },
} as const;

// Darken only the artwork passing under iOS 26's floating tab bar. UIKit
// still owns the glass, its contrast settings, labels and touch handling.
function TabContent({ children }: PropsWithChildren) {
  const { bottom } = useSafeAreaInsets();
  return (
    <>
      {children}
      <LinearGradient
        pointerEvents="none"
        aria-hidden
        colors={["#09090b00", "#09090b21", "#09090ba6", "#09090bda", "#09090be6"]}
        locations={[0, 0.15, 0.38, 0.55, 1]}
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: Math.max(bottom, 84) + 36 }}
      />
    </>
  );
}

function renderTabContent({ children }: PropsWithChildren) {
  return <TabContent>{children}</TabContent>;
}

export function TabStack({ title }: { title: string }) {
  if (Platform.OS !== "ios") return <Slot />;
  return (
    <Stack screenOptions={nativePageOptions} screenLayout={glass ? renderTabContent : undefined}>
      <Stack.Screen name="index" options={{ title }} />
    </Stack>
  );
}
