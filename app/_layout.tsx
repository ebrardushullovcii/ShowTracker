import "@/global.css";
import { Manrope_600SemiBold } from "@expo-google-fonts/manrope/600SemiBold";
import { Manrope_700Bold } from "@expo-google-fonts/manrope/700Bold";
import { Manrope_800ExtraBold } from "@expo-google-fonts/manrope/800ExtraBold";
import { useFonts } from "expo-font";
import { Stack, usePathname } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ClearWatchlistWidget } from "@/components/WatchlistWidgetSnapshot";
import { LogBox, Platform, View, useWindowDimensions } from "react-native";
import { ConvexAuthProvider, useAuthToken } from "@convex-dev/auth/react";
import { useEffect, type PropsWithChildren } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { SignOutProvider, useSignOut } from "@/components/SignOutProvider";
import { AuthGate } from "@/components/AuthGate";
import { ThemeProvider } from "@/components/ThemeProvider";
import { IosUpdatePrompt } from "@/components/IosUpdatePrompt";
import { NoticeBar } from "@/components/Notice";
import { Sidebar } from "@/components/Sidebar";
import { nativeInlineOptions, nativePageOptions } from "@/components/TabStack";
import { RecentSearchProvider } from "@/hooks/use-recent-searches";
import { useScreenFilled, useScreenTurning } from "@/hooks/use-fills-screen";
import { TabReselectProvider } from "@/hooks/use-tab-reselect";
import { WatchlistPushProvider } from "@/components/WatchlistPush";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { convex } from "@/lib/convex/client";
import { tokenStorage } from "@/lib/auth/token-storage";
import { setProviderAccessToken } from "@/lib/api/auth-token";
import { api } from "@/convex/_generated/api";

LogBox.ignoreLogs([
  "SafeAreaView has been deprecated and will be removed in a future release.",
]);

function renderGatedScreen({ children }: PropsWithChildren) {
  return <AuthGate>{children}</AuthGate>;
}

// Routes presented as drawers over the page that opened them (ADR 0001). SheetRouteFrame draws
// the drawer, so the route itself is a transparent modal without its own animation. On web the
// route container is not draggable so it does not compete with the drawer's own gesture.
const SHEET_ROUTE_OPTIONS = {
  presentation: "transparentModal" as const,
  animation: "none" as const,
  gestureEnabled: false,
  contentStyle: { backgroundColor: "transparent" },
};

const SHELL_PATHS = new Set([
  "/home",
  "/discover",
  "/trailers",
  "/recommendations",
  "/search",
  "/library",
  "/profile",
  "/profile/settings",
  "/import",
]);

function RootLayoutContent() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { isSigningOut } = useSignOut();
  const access = useQuery(api.access.current, isAuthenticated && !isSigningOut ? {} : "skip");
  const token = useAuthToken();
  useEffect(() => {
    setProviderAccessToken(token);
    return () => setProviderAccessToken(null);
  }, [token]);
  const { width } = useWindowDimensions();
  const isDesktop = Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const screenFilled = useScreenFilled();
  const screenTurning = useScreenTurning();
  const pathname = usePathname();
  const isShellPath =
    SHELL_PATHS.has(pathname) || pathname.startsWith("/list/") || pathname.startsWith("/show/") || pathname.startsWith("/person/");
  const shouldShowDesktopSidebar =
    isDesktop && isShellPath && access?.status === "approved";
  const clearSessionData =
    isSigningOut || (!isLoading && !isAuthenticated) || (access !== undefined && access?.status !== "approved");

  return (
    <View className="flex-1 flex-row" style={{ backgroundColor: "#09090b" }}>
      <ClearWatchlistWidget clear={clearSessionData} />
      {shouldShowDesktopSidebar ? <Sidebar /> : null}
      <View className="flex-1 min-w-0">
        <WatchlistPushProvider canReceive={access?.status === "approved"}>
          <RecentSearchProvider reset={clearSessionData}>
            <AppErrorBoundary resetKey={pathname}>
              <Stack
                screenLayout={renderGatedScreen}
                screenOptions={{
                  headerShown: false,
                  gestureEnabled: true,
                  fullScreenGestureEnabled: false,
                  animationMatchesGesture: Platform.OS === "ios",
                  // Trailers (tab or Details overlay) may turn with the phone (useFillsScreen).
                  // Nothing else does. An iPhone uses modules/turning plus statusBarHidden here.
                  orientation: Platform.OS === "android" ? (screenTurning ? "default" : "portrait") : undefined,
                  statusBarHidden: Platform.OS === "ios" ? screenFilled : undefined,
                  statusBarAnimation: Platform.OS === "ios" ? "fade" : undefined,
                  autoHideHomeIndicator: Platform.OS === "ios" ? screenFilled : undefined,
                  contentStyle: Platform.OS === "ios" ? { backgroundColor: "#09090b" } : undefined,
                }}
              >
                <Stack.Protected guard={!isSigningOut}>
                  <Stack.Screen name="(tabs)" />
                  <Stack.Screen
                    name="list/create"
                    options={Platform.OS === "ios" ? { ...nativeInlineOptions, title: "New list" } : undefined}
                  />
                  <Stack.Screen
                    name="account"
                    options={Platform.OS === "ios" ? { ...nativePageOptions, title: "Profile" } : undefined}
                  />
                  <Stack.Screen name="find" options={{ ...SHEET_ROUTE_OPTIONS, title: "Search" }} />
                  <Stack.Screen name="show/[id]" options={SHEET_ROUTE_OPTIONS} />
                  <Stack.Screen name="person/[id]" options={SHEET_ROUTE_OPTIONS} />
                </Stack.Protected>
                <Stack.Screen name="profile/settings" options={SHEET_ROUTE_OPTIONS} />
              </Stack>
            </AppErrorBoundary>
          </RecentSearchProvider>
        </WatchlistPushProvider>
      </View>
    </View>
  );
}

export function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({ Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold });
  if (!fontsLoaded && !fontError && Platform.OS !== "web") return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ConvexAuthProvider
        client={convex}
        storage={tokenStorage}
        storageNamespace={process.env.EXPO_PUBLIC_AUTH_STORAGE_NAMESPACE}
        // App currently uses password auth only.
        // Disable auth code handling to avoid verifyCode runtime failures
        // when stale `code` params are present.
        shouldHandleCode={false}
      >
        <ThemeProvider>
          {/* On iPhone the text follows the app's dark appearance. See useHiddenStatusBar. */}
          {Platform.OS === "ios" ? null : <StatusBar style="light" />}
          <SignOutProvider>
            <TabReselectProvider>
              <RootLayoutContent />
              <NoticeBar />
              <IosUpdatePrompt />
            </TabReselectProvider>
          </SignOutProvider>
        </ThemeProvider>
      </ConvexAuthProvider>
    </GestureHandlerRootView>
  );
}

export default RootLayout;
