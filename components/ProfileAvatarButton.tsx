import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "convex/react";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useState } from "react";
import { Image, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { glass } from "@/components/TabStack";
import { PROFILE_HREF } from "@/constants/navigation";
import { api } from "@/convex/_generated/api";
import { toHttpsImageUrl } from "@/lib/image-url";

// A twin of UIKit's round toolbar button, which sits beside it on For You and
// Library: same size, fill and lit rim. It is drawn here because real glass
// takes on the colour of the posters under it, while that button stays dark.
// Before iOS 26 toolbar buttons had no circle to match.
const SIZE = glass ? 44 : 34;
// UIKit lays a custom item out in 36 points and keeps 4 more on each side for
// the glass that this one hides. Fill that space too, or it sits off the line.
const OVERHANG = glass ? 4 : 0;
const RIM = 2 / 3;
const FILL = "#26262a";
// UIKit's button under a finger, measured on iOS 27: 44pt swells to 60pt in
// about 130ms, slightly overshooting, and lights up.
const PRESSED_SCALE = 60 / 44;
const PRESS_SPRING = { mass: 1, stiffness: 720, damping: 34 };
const FADE_MS = 180;

// The way into Profile on iPhone, where the tab bar has no Profile tab: the
// account's picture in the top-right corner of each top-level screen.
export function ProfileAvatarButton() {
  const router = useRouter();
  const identity = useQuery(api.stats.getProfileIdentity, {});
  const url = toHttpsImageUrl(identity?.avatarUrl);
  const [failedUrl, setFailedUrl] = useState("");
  const picture = url === failedUrl ? "" : url;
  // The empty circle covers a normal load, because a person icon that turns
  // into a picture a moment later reads as a flicker. A slow one gets the icon.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  const showIcon = slow || (identity !== undefined && !picture);

  // UIKit's own margin grows from 16 to 20 points on the widest phones. The
  // app's does not, so step out to stay in line with the posters below.
  const { width } = useWindowDimensions();
  const step = width >= 414 ? 4 : 0;

  const reduce = useReducedMotion();
  const press = useSharedValue(0);
  const swell = useAnimatedStyle(() => ({
    transform: [{ scale: reduce ? 1 : 1 + (PRESSED_SCALE - 1) * press.value }],
  }));
  const light = useAnimatedStyle(() => ({ opacity: Math.max(0, press.value) }));

  // Keep these styles plain. NativeWind drops a Pressable's style function on
  // native, which is how this once lost its circle and showed a bare square.
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Profile"
      hitSlop={(44 - SIZE) / 2}
      onPress={() => router.push(PROFILE_HREF)}
      onPressIn={() => { press.value = withSpring(1, PRESS_SPRING); }}
      onPressOut={() => { press.value = withSpring(0, PRESS_SPRING); }}
      style={{ marginVertical: -OVERHANG, marginLeft: step - OVERHANG, marginRight: -step - OVERHANG }}
    >
      <Animated.View style={[styles.button, swell]}>
        <LinearGradient colors={["#454549", "#2d2d31", "#454549"]} style={StyleSheet.absoluteFill} />
        <View style={styles.face}>
          {showIcon ? (
            <Animated.View entering={FadeIn.duration(FADE_MS)}>
              <Ionicons name="person" size={SIZE / 2} color="#fafafa" />
            </Animated.View>
          ) : null}
          {picture ? <Picture key={picture} uri={picture} onError={() => setFailedUrl(picture)} /> : null}
          <Animated.View style={[StyleSheet.absoluteFill, styles.light, light]} />
        </View>
      </Animated.View>
    </Pressable>
  );
}

// The solid backing hides the icon behind a picture that has transparent parts.
function Picture({ uri, onError }: { uri: string; onError: () => void }) {
  const opacity = useSharedValue(0);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.backing, fade]}>
      <Image
        accessible={false}
        source={{ uri }}
        resizeMode="cover"
        onLoad={() => { opacity.value = withTiming(1, { duration: FADE_MS }); }}
        onError={onError}
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: { width: SIZE, height: SIZE, borderRadius: SIZE / 2, overflow: "hidden" },
  face: {
    position: "absolute",
    top: RIM,
    left: RIM,
    right: RIM,
    bottom: RIM,
    borderRadius: SIZE / 2 - RIM,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: FILL,
  },
  backing: { backgroundColor: FILL },
  light: { backgroundColor: "#ffffff5c" },
});
