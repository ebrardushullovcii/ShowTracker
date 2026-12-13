import { useConvexConnectionState, useQueries } from "convex/react";
import { requireOptionalNativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { Alert, AppState, Image, Linking, Modal, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { api } from "@/convex/_generated/api";
import { verifyStoreUpdate } from "@/lib/api/ios-updates";
import { APP_STORE_ID, updateKind, type IosUpdatePolicy, type UpdateKind } from "@/lib/ios-update-policy";

const storefront = requireOptionalNativeModule<{
  version: string;
  countryCode: () => Promise<string | null>;
}>("ShowTrackerStorefront");
const queries = { policy: { query: api.appUpdates.iosPolicy, args: {} } };
const laterKey = "showtracker.ios.deferredUpdate";

export function IosUpdatePrompt() {
  // Older TestFlight binaries on this runtime don't have the StoreKit bridge.
  return storefront?.version ? <ConnectedPrompt /> : null;
}

function ConnectedPrompt() {
  const { policy } = useQueries(queries) as { policy?: IosUpdatePolicy | null | Error };
  const { isWebSocketConnected } = useConvexConnectionState();
  if (!isWebSocketConnected || !policy || policy instanceof Error) return null;
  const kind = updateKind(storefront!.version, policy);
  return kind ? <StorePrompt key={policy.latest + kind} latest={policy.latest} kind={kind} /> : null;
}

function StorePrompt({ latest, kind }: { latest: string; kind: UpdateKind }) {
  const required = kind === "required";
  const [visible, setVisible] = useState(false);
  const [checking, setChecking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [background, setBackground] = useState(AppState.currentState === "background");

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "background") setBackground(true);
      if (state === "active") setBackground(false);
    });
    return () => listener.remove();
  }, []);

  useEffect(() => {
    if (dismissed || background) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setVisible(false);
      setChecking(false);
    }, 7000);
    async function check() {
      if (!required && (await SecureStore.getItemAsync(laterKey)) === latest) return false;
      const code = await storefront!.countryCode();
      return verifyStoreUpdate(code, latest, String(Platform.Version), controller.signal);
    }
    setChecking(true);
    check().catch(() => false).then((available) => {
      clearTimeout(timer);
      if (!controller.signal.aborted) {
        setVisible(available);
        setChecking(false);
      }
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [attempt, background, dismissed, latest, required]);

  function later() {
    if (required) return;
    setDismissed(true);
    void SecureStore.setItemAsync(laterKey, latest).catch(() => {});
  }

  async function openStore() {
    try {
      await Linking.openURL(`https://apps.apple.com/app/id${APP_STORE_ID}`);
    } catch {
      setDismissed(true);
      Alert.alert("Couldn’t open the App Store", "Search for ShowTracker in the App Store to update.");
    }
  }

  if (dismissed || !visible) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={later} supportedOrientations={["portrait"]}>
      <View className="flex-1 justify-center bg-black/70 px-6 py-16" accessibilityViewIsModal>
        <ScrollView
          className="w-full max-w-sm self-center rounded-3xl bg-zinc-900"
          style={{ flexGrow: 0 }}
          contentContainerStyle={{ padding: 24 }}
          bounces={false}
        >
          <Image source={require("../assets/icon.png")} className="mb-4 h-16 w-16 self-center rounded-2xl" accessible={false} />
          <Text accessibilityRole="header" className="text-center text-2xl font-bold text-white">
            {required ? "Update required" : "Update available"}
          </Text>
          <Text className="mb-6 mt-2 text-center text-base text-zinc-300">
            {required
              ? "This version of ShowTracker is no longer supported. Update in the App Store to continue."
              : "A new version of ShowTracker is ready in the App Store."}
          </Text>
          <Pressable accessibilityRole="button" onPress={openStore} className="rounded-full bg-red-600 px-4 py-3 active:opacity-75">
            <Text className="text-center text-base font-semibold text-white">Update now</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={required && checking}
            onPress={required ? () => setAttempt((value) => value + 1) : later}
            className="mt-2 rounded-full px-4 py-3 active:opacity-75"
          >
            <Text className="text-center text-base font-semibold text-zinc-200">
              {required ? (checking ? "Checking…" : "Check again") : "Later"}
            </Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}
