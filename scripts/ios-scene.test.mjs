import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import test from "node:test";
import withIosScene from "../plugins/withIosScene.js";

const require = createRequire(import.meta.url);
const config = withIosScene({ name: "ShowTracker", slug: "showtracker" });
const template = join(dirname(require.resolve("expo/package.json")), "template.tgz");
async function apply(modName, modResults) {
  const result = await config.mods.ios[modName]({
    ...config,
    modRequest: { projectRoot: process.cwd(), platform: "ios", modName },
    modResults,
  });
  return result.modResults;
}

test("Expo's iOS template starts React once in the scene declared by the app manifest", async () => {
  const contents = execFileSync("tar", ["-xOf", template, "package/ios/HelloWorld/AppDelegate.swift"], { encoding: "utf8" });
  const swift = await apply("appDelegate", { language: "swift", contents });
  const plist = await apply("infoPlist", { UIUserInterfaceStyle: "Dark" });
  const manifest = plist.UIApplicationSceneManifest;
  const [scene] = manifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication;
  assert.equal(manifest.UIApplicationSupportsMultipleScenes, false);
  assert.equal(plist.UIUserInterfaceStyle, "Dark");
  assert.ok(swift.contents.includes(`@objc(${scene.UISceneDelegateClassName})`));
  assert.doesNotMatch(swift.contents, /UIWindow\(frame:/);
  assert.equal(swift.contents.match(/startReactNative\(/g)?.length, 1);
  assert.match(swift.contents, /UIWindow\(windowScene: scene\)[\s\S]+app.window = root[\s\S]+factory.startReactNative/);
  assert.match(swift.contents, /launch\[\.url\] = url/);
  assert.match(swift.contents, /connection.notificationResponse/);
  const rerun = await apply("appDelegate", { ...swift });
  assert.equal(rerun.contents, swift.contents);
});

test("Xcode 27 raises only outdated Pod targets after React Native configures them", async () => {
  const contents = execFileSync("tar", ["-xOf", template, "package/ios/Podfile"], { encoding: "utf8" });
  const podfile = await apply("podfile", { contents });
  assert.match(podfile.contents, /react_native_post_install\([\s\S]+Gem::Version.new\(version\) < minimum/);
  assert.ok(podfile.contents.includes(String.raw`/\A\d+(?:\.\d+)*\z/`));
  const rerun = await apply("podfile", { ...podfile });
  assert.equal(rerun.contents, podfile.contents);
});

test("An unrecognized Expo template or a second scene implementation fails at prebuild", async () => {
  await assert.rejects(apply("appDelegate", { language: "swift", contents: "class AppDelegate {}" }), /Unexpected Expo/);
  await assert.rejects(apply("infoPlist", { UIApplicationSceneManifest: {} }), /already exists/);
});
