import { Icon, Label, NativeTabs } from "expo-router/unstable-native-tabs";
import { DynamicColorIOS } from "react-native";

// The glass can choose a light appearance even over a dark screen.
const selectedTint = DynamicColorIOS({
  light: "#b91c1c",
  dark: "#ff8884",
  highContrastLight: "#920b14",
  highContrastDark: "#ffaaaa",
});

// An iPhone tab bar holds five tabs. Profile is not one of them: it opens from
// the avatar at the top-right of these screens (ProfileAvatarButton) as a page
// over the tabs. A tab left without a trigger here cannot be opened at all.
export default function IosTabsLayout() {
  return (
    <NativeTabs tintColor={selectedTint} disableTransparentOnScrollEdge>
      <NativeTabs.Trigger name="home">
        <Label>Home</Label>
        <Icon sf={{ default: "house", selected: "house.fill" }} />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="discover">
        <Label>Discover</Label>
        <Icon sf={{ default: "safari", selected: "safari.fill" }} />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="recommendations">
        <Label>For You</Label>
        <Icon sf="sparkles" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="trailers" disableScrollToTop>
        <Label>Trailers</Label>
        <Icon sf={{ default: "film", selected: "film.fill" }} />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="library">
        <Label>Library</Label>
        <Icon sf={{ default: "rectangle.stack", selected: "rectangle.stack.fill" }} />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
