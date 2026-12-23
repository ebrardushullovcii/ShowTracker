import { Ionicons } from "@expo/vector-icons";
import { FlatList, Image, Pressable, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { BrandLoader } from "@/components/BrandLoader";
import { usePressMotion } from "@/hooks/use-press-motion";
import type { LikedTrailer } from "@/hooks/use-trailer-actions";
import { toHttpsImageUrl } from "@/lib/image-url";

const GAP = 8;
const MAX_WIDTH = 1180;

type LikedTrailersProps = {
  likes: LikedTrailer[] | undefined;
  /** The list could not be loaded. That is not the same as having no likes. */
  unavailable: boolean;
  size: { width: number; height: number };
  chrome: { top: number; bottom: number };
  onPlay: (index: number) => void;
  onBrowse: () => void;
};

// Where liked trailers are found again: a wall of posters, newest like first.
// Tapping one plays it, and swiping from there moves through the rest.
export function LikedTrailers({ likes, unavailable, size, chrome, onPlay, onBrowse }: LikedTrailersProps) {
  const gutter = size.width < 640 ? 12 : 16;
  const inner = Math.min(size.width, MAX_WIDTH) - gutter * 2;
  const columns = Math.max(3, Math.min(7, Math.floor((inner + GAP) / (156 + GAP))));
  const cardWidth = Math.floor((inner - GAP * (columns - 1)) / columns);

  if (!likes?.length) {
    return (
      <View
        style={{ width: size.width, height: size.height, paddingTop: chrome.top, paddingBottom: chrome.bottom }}
        className="items-center justify-center bg-bg-base px-8"
      >
        {likes === undefined ? (
          <BrandLoader />
        ) : unavailable ? (
          <>
            <Ionicons name="cloud-offline-outline" size={40} color="#a1a1aa" />
            <Text className="mt-4 text-center font-display text-[22px] text-white">Likes couldn&apos;t load</Text>
            <Text className="mt-2 max-w-[320px] text-center text-[14px] leading-[20px] text-text-secondary">
              Your liked trailers are safe. Trailers still play, so try this again in a little while.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={onBrowse}
              className="mt-5 min-h-11 justify-center rounded-full bg-white/15 px-5"
            >
              <Text className="text-[14px] font-title text-white">Watch trailers</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Ionicons name="heart-outline" size={40} color="#a1a1aa" />
            <Text className="mt-4 text-center font-display text-[22px] text-white">No liked trailers yet</Text>
            <Text className="mt-2 max-w-[320px] text-center text-[14px] leading-[20px] text-text-secondary">
              Tap the heart on a trailer, or double-tap the artwork below it, and it is kept here.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={onBrowse}
              className="mt-5 min-h-11 justify-center rounded-full bg-primary px-5"
            >
              <Text className="text-[14px] font-title text-white">Watch trailers</Text>
            </Pressable>
          </>
        )}
      </View>
    );
  }

  return (
    <FlatList
      // The column count is fixed for the life of a list.
      key={columns}
      data={likes}
      numColumns={columns}
      keyExtractor={(like) => like.key}
      style={{ width: size.width, height: size.height, backgroundColor: "#09090b" }}
      contentContainerStyle={{
        width: inner + gutter * 2,
        alignSelf: "center",
        paddingHorizontal: gutter,
        paddingTop: chrome.top + 4,
        paddingBottom: chrome.bottom + 16,
        gap: GAP,
      }}
      columnWrapperStyle={{ gap: GAP }}
      contentInsetAdjustmentBehavior="never"
      renderItem={({ item, index }) => <LikedPoster like={item} width={cardWidth} onPress={() => onPlay(index)} />}
    />
  );
}

function LikedPoster({ like, width, onPress }: { like: LikedTrailer; width: number; onPress: () => void }) {
  const press = usePressMotion();
  const poster = toHttpsImageUrl(like.posterUrl ?? like.backdropUrl);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Play the ${like.title} trailer`} onPress={onPress} {...press.handlers}>
      <Animated.View style={[{ width, height: Math.round(width * 1.5) }, press.style]} className="overflow-hidden rounded-xl bg-bg-surface">
        {poster ? (
          <Image accessible={false} source={{ uri: poster }} resizeMode="cover" style={{ width: "100%", height: "100%" }} />
        ) : (
          <View className="flex-1 items-center justify-center p-2">
            <Text className="text-center text-[13px] font-title text-white" numberOfLines={4}>{like.title}</Text>
          </View>
        )}
        <Ionicons
          name="play"
          size={18}
          color="#ffffff"
          style={{ position: "absolute", left: 8, bottom: 8, textShadowColor: "rgba(0,0,0,0.8)", textShadowRadius: 8, textShadowOffset: { width: 0, height: 1 } }}
        />
      </Animated.View>
    </Pressable>
  );
}
