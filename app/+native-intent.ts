import { Platform } from "react-native";
import { profileLinkForIphone } from "@/lib/profile-link";

// Links that arrive from outside the app (a notification, a widget, a shared
// URL). On iPhone a link to the Profile tab is sent to the page that holds
// Profile there. Every other link is passed through untouched.
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  if (Platform.OS !== "ios" || typeof path !== "string") return path;
  return profileLinkForIphone(path);
}
