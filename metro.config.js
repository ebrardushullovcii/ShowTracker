const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const config = getDefaultConfig(__dirname);

module.exports = withNativeWind(config, {
  input: "./global.css",
  // Match web sizing on native, including 16pt body text and 44pt (h-11) controls.
  inlineRem: 16,
});
