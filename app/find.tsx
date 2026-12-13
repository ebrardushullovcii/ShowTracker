import { Redirect, useLocalSearchParams } from "expo-router";
import { Platform, useWindowDimensions } from "react-native";
import SearchScreen from "@/components/SearchScreen";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";

export default function FindRoute() {
  const { width } = useWindowDimensions();
  const { from } = useLocalSearchParams<{ from?: string }>();
  if (Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT) return <Redirect href="/search" />;
  return <SearchScreen fromY={Number(from)} />;
}
