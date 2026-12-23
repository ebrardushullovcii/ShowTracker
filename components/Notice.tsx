import { useEffect, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Platform, Pressable, Text, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardHeight } from "@/hooks/use-keyboard-height";
import { FullWindowOverlay } from "react-native-screens";

type Notice = {
  message: string;
  /** Something they can still do about it. `run` resolves to false when it did not work. */
  action?: { label: string; run: () => Promise<boolean>; failed: string };
};

const SHOWN_MS = 4000;
/** With something to decide on it stays longer. */
const SHOWN_WITH_ACTION_MS = 7000;
/** Clear of the tab bar, which lies over the page on iPhone and below it elsewhere. */
const ABOVE_TABS = 68;

let notice: Notice | null = null;
const listeners = new Set<() => void>();
function show(next: Notice | null) {
  notice = next;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * A line at the bottom of the screen, for what was just done or could not be
 * done. It outlives the page it came from, so a page can close at once and
 * leave the saving behind it.
 */
export function showNotice(next: Notice) {
  show(next);
  if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(next.action ? `${next.message}. ${next.action.label}.` : next.message);
}

export function NoticeBar() {
  const current = useSyncExternalStore(subscribe, () => notice, () => null);
  if (!current) return null;
  // On iPhone a title's page can be presented over the whole app. This belongs above it.
  return Platform.OS === "ios" ? (
    <FullWindowOverlay>
      <Bar current={current} />
    </FullWindowOverlay>
  ) : (
    <Bar current={current} />
  );
}

function Bar({ current }: { current: Notice }) {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const [state, setState] = useState<{ of: Notice; is: "offered" | "running" | "failed" }>({ of: current, is: "offered" });
  const is = state.of === current ? state.is : "offered";
  const { message, action } = current;
  useEffect(() => {
    if (is === "running") return;
    const timer = setTimeout(
      () => {
        if (notice === current) show(null);
      },
      action ? SHOWN_WITH_ACTION_MS : SHOWN_MS
    );
    return () => clearTimeout(timer);
  }, [action, current, is]);

  const run = async () => {
    if (!action) return;
    setState({ of: current, is: "running" });
    const worked = await action.run().catch(() => false);
    // Something newer may have taken its place meanwhile.
    if (notice !== current) return;
    if (worked) show(null);
    else setState({ of: current, is: "failed" });
  };

  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", left: 0, right: 0, bottom: Math.max(insets.bottom + ABOVE_TABS, keyboard ? keyboard + 12 : 0), zIndex: 100, alignItems: "center", paddingHorizontal: 16 }}
    >
      <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(140)} style={{ maxWidth: 420, width: action ? "100%" : undefined }}>
        {/* The look goes on a plain view: an animated one drops class names. */}
        <View
          accessibilityLiveRegion="polite"
          className={`min-h-[52px] flex-row items-center rounded-2xl border border-white/10 bg-bg-elevated pl-4 shadow-2xl ${action ? "pr-1" : "pr-4"}`}
        >
          <Text className={`py-3 text-[15px] font-label text-white ${action ? "flex-1" : ""}`}>
            {is === "failed" && action ? action.failed : message}
          </Text>
          {action ? (
            <Pressable
              accessibilityRole="button"
              disabled={is === "running"}
              onPress={() => void run()}
              className={`min-h-11 justify-center px-4 active:opacity-60 ${is === "running" ? "opacity-50" : ""}`}
            >
              <Text className="text-[15px] font-title text-red-400">{is === "failed" ? "Try again" : action.label}</Text>
            </Pressable>
          ) : null}
        </View>
      </Animated.View>
    </View>
  );
}
