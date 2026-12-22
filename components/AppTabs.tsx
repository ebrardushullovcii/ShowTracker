import { Feather, Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import { Platform, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";
import { useTabReselect } from "@/hooks/use-tab-reselect";
import { useTabBarHidden } from "@/lib/navigation/tab-bar";

export default function TabsLayout() {
  const reselect = useTabReselect();
  const hidden = useTabBarHidden();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isDesktop = Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const isMobileWeb = Platform.OS === "web" && !isDesktop;
  const mobileWebBottomInset = isMobileWeb ? 16 : 0;
  const mobileTabBarPaddingBottom =
    Platform.OS === "ios" ? insets.bottom : isMobileWeb ? mobileWebBottomInset : Math.max(insets.bottom, 8);
  const mobileTabBarPaddingTop = Platform.OS === "ios" ? 2 : isMobileWeb ? 0 : 6;
  const mobileTabBarHeight =
    Platform.OS === "ios"
      ? 50 + mobileTabBarPaddingTop + mobileTabBarPaddingBottom
      : isMobileWeb
        ? 58 + mobileWebBottomInset
        : 56 + mobileTabBarPaddingBottom;

  return (
    <View className="flex-1" style={{ backgroundColor: "#09090b" }}>
      <Tabs
        backBehavior="history"
        screenListeners={({ navigation }) => ({
          tabPress: (event) => {
            const state = navigation.getState();
            if (state.routes[state.index]?.key === event.target) reselect();
          },
        })}
        screenOptions={{
          headerShown: false,
          tabBarHideOnKeyboard: true,
          tabBarStyle: isDesktop || hidden
            ? { display: "none" }
            : {
                backgroundColor: "#09090b",
                borderTopWidth: 1,
                borderTopColor: "#27272a",
                height: mobileTabBarHeight,
                paddingBottom: mobileTabBarPaddingBottom,
                paddingTop: mobileTabBarPaddingTop,
              },
          tabBarItemStyle: isMobileWeb ? { height: 58 } : undefined,
          tabBarActiveTintColor: "#ef4444",
          tabBarInactiveTintColor: "#a1a1aa",
          tabBarIconStyle: Platform.OS === "ios" ? { marginTop: -2 } : undefined,
          tabBarLabelStyle: {
            fontSize: 12,
            fontFamily: "Manrope_600SemiBold",
            marginBottom: Platform.OS === "ios" ? 2 : 0,
          },
          tabBarShowLabel: true,
        }}
      >
        <Tabs.Screen
          name="home"
          options={{
            title: "Home",
            tabBarIcon: ({ color, focused }) => (
              <Ionicons name={focused ? "home" : "home-outline"} size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="discover"
          options={{
            title: "Discover",
            tabBarIcon: ({ color, focused }) => (
              <Ionicons name={focused ? "compass" : "compass-outline"} size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="recommendations"
          options={{
            title: "For You",
            tabBarIcon: ({ color, focused }) => (
              <Ionicons name={focused ? "sparkles" : "sparkles-outline"} size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="trailers"
          options={{
            title: "Trailers",
            tabBarIcon: ({ color, focused }) => (
              <Ionicons name={focused ? "film" : "film-outline"} size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="search"
          options={{
            title: "Search",
            href: isDesktop ? undefined : null,
            tabBarIcon: ({ color }) => <Feather name="search" size={20} color={color} />,
          }}
        />
        <Tabs.Screen
          name="library"
          options={{
            title: "Library",
            tabBarIcon: ({ color, focused }) => (
              <Ionicons name={focused ? "albums" : "albums-outline"} size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: "Profile",
            tabBarIcon: ({ color, focused }) => (
              <Ionicons name={focused ? "person" : "person-outline"} size={22} color={color} />
            ),
          }}
        />
      </Tabs>
    </View>
  );
}
