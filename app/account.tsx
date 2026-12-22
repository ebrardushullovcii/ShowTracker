import { Redirect } from "expo-router";
import { Platform } from "react-native";
import ProfileScreen from "./(tabs)/profile/index";

// Profile on iPhone. The tab bar there has five slots and Profile is not one of
// them, and a tab without a slot cannot be opened, so the same screen is
// presented here as a page over the tabs (see PROFILE_HREF). Everywhere else
// Profile is still a tab.
export default function AccountRoute() {
  if (Platform.OS !== "ios") return <Redirect href="/profile" />;
  return <ProfileScreen />;
}
