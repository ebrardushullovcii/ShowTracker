const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const config = getDefaultConfig(__dirname);

// Lets the iPhone tab bar be hidden. See lib/navigation/screens-for-tabs.tsx.
const resolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, name, platform) => {
  const forTabs =
    platform === "ios" &&
    name === "react-native-screens" &&
    /expo-router[\\/]build[\\/]native-tabs[\\/]/.test(context.originModulePath);
  const target = forTabs ? path.join(__dirname, "lib/navigation/screens-for-tabs") : name;
  return (resolveRequest ?? context.resolveRequest)(context, target, platform);
};

module.exports = withNativeWind(config, {
  input: "./global.css",
  // Match web sizing on native, including 16pt body text and 44pt (h-11) controls.
  inlineRem: 16,
});
