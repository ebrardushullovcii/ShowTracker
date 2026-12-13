const fs = require("node:fs");
const path = require("node:path");
const { withAppDelegate, withInfoPlist, withPodfile } = require("expo/config-plugins");

// SDK 54 binds the React factory in AppDelegate. Keep that setup, but wait for
// the iOS scene (and its cold-start link) before creating the root window.
// Remove this plugin when adopting Expo's built-in scene delegate.
const sceneClass = "ShowTrackerSceneDelegate";
const legacyStartup = /#if os\(iOS\) \|\| os\(tvOS\)\s+window = UIWindow\(frame: UIScreen\.main\.bounds\)\s+factory\.startReactNative\(\s+withModuleName: "main",\s+in: window,\s+launchOptions: launchOptions\)\s+#endif/;

module.exports = function withIosScene(config) {
  config = withPodfile(config, (mod) => {
    const podfile = mod.modResults;
    if (podfile.contents.includes("# ShowTracker minimum iOS SDK target")) return mod;
    const postInstall = /\n    react_native_post_install\([\s\S]*?\n    \)/;
    if (!postInstall.test(podfile.contents)) {
      throw new Error("Cannot find the React Native Podfile post-install hook.");
    }
    // Xcode 27 rejects legacy deployment targets even on resource bundles
    // (SDWebImage and ReachabilitySwift). Keep the app and widget minima intact.
    podfile.contents = podfile.contents.replace(postInstall, `$&

    # ShowTracker minimum iOS SDK target
    minimum = Gem::Version.new(podfile_properties['ios.deploymentTarget'] || '15.1')
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        version = config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_s
        next unless version.match?(/\\A\\d+(?:\\.\\d+)*\\z/) && Gem::Version.new(version) < minimum
        config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = minimum.to_s
      end
    end`);
    return mod;
  });

  config = withInfoPlist(config, (mod) => {
    const plist = mod.modResults;
    const role = "UIWindowSceneSessionRoleApplication";
    const current = plist.UIApplicationSceneManifest;
    if (current && current.UISceneConfigurations?.[role]?.[0]?.UISceneDelegateClassName !== sceneClass) {
      throw new Error("A scene manifest already exists. Check the Expo template before enabling withIosScene.");
    }
    plist.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        [role]: [{ UISceneConfigurationName: "ShowTracker", UISceneDelegateClassName: sceneClass }],
      },
    };
    return mod;
  });

  return withAppDelegate(config, (mod) => {
    const delegate = mod.modResults;
    const scene = fs.readFileSync(path.join(__dirname, "ShowTrackerSceneDelegate.swift"), "utf8");
    const source = delegate.contents;
    const section = /\/\/ @generated begin ShowTrackerScene\b[\s\S]*?\/\/ @generated end ShowTrackerScene/;
    const code = `// @generated begin ShowTrackerScene\n${scene.trim()}\n// @generated end ShowTrackerScene`;
    if (section.test(source) && source.includes("self.initialOptions = launchOptions")) {
      delegate.contents = source.replace(section, () => code);
      return mod;
    }
    if (delegate.language !== "swift" || !source.includes("bindReactNativeFactory(factory)") ||
        !source.includes("var window: UIWindow?") || !legacyStartup.test(source)) {
      throw new Error("Unexpected Expo AppDelegate. Review window creation before building iOS.");
    }
    delegate.contents = source
      .replace("var window: UIWindow?", "var window: UIWindow?\n  var initialOptions: [UIApplication.LaunchOptionsKey: Any]?")
      .replace(legacyStartup, "    self.initialOptions = launchOptions")
      .concat("\n", code, "\n");
    return mod;
  });
};
