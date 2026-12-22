import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "convex/react";
import { useRouter } from "expo-router";
import { Image, Pressable } from "react-native";
import { PROFILE_HREF } from "@/constants/navigation";
import { api } from "@/convex/_generated/api";
import { toHttpsImageUrl } from "@/lib/image-url";

const SIZE = 34;

// The way into Profile on iPhone, where the tab bar has no Profile tab: the
// account's picture in the top-right corner of each top-level screen.
export function ProfileAvatarButton() {
  const router = useRouter();
  const identity = useQuery(api.stats.getProfileIdentity, {});
  const avatarUrl = toHttpsImageUrl(identity?.avatarUrl);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Profile"
      hitSlop={6}
      onPress={() => router.push(PROFILE_HREF)}
      style={({ pressed }) => ({
        width: SIZE,
        height: SIZE,
        borderRadius: SIZE / 2,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "#27272a",
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {avatarUrl ? (
        <Image accessible={false} source={{ uri: avatarUrl }} resizeMode="cover" style={{ width: SIZE, height: SIZE }} />
      ) : (
        <Ionicons name="person" size={18} color="#e4e4e7" />
      )}
    </Pressable>
  );
}
