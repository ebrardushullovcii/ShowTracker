import { Slot } from "expo-router";

// The feed is full-bleed on every platform: it draws its own controls over the
// artwork instead of sitting under a navigation bar.
export default function Layout() {
  return <Slot />;
}
