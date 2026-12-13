import { Icon, Label, NativeTabs } from "expo-router/unstable-native-tabs";
import { DynamicColorIOS } from "react-native";

// The glass can choose a light appearance even over a dark screen.
const selectedTint = DynamicColorIOS({
  light: "#b91c1c",
  dark: "#ff6868",
  highContrastLight: "#920b14",
  highContrastDark: "#ffaaaa",
});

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
      <NativeTabs.Trigger name="library">
        <Label>Library</Label>
        <Icon sf={{ default: "rectangle.stack", selected: "rectangle.stack.fill" }} />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="profile">
        <Label>Profile</Label>
        <Icon sf={{ default: "person.crop.circle", selected: "person.crop.circle.fill" }} />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
