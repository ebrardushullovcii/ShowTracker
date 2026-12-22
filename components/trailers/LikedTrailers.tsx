import { Ionicons } from "@expo/vector-icons";
import { FlatList, Image, Pressable, Text, View } from "react-native";
import { BrandLoader } from "@/components/BrandLoader";
import type { LikedTrailer } from "@/hooks/use-trailer-actions";
import { toHttpsImageUrl } from "@/lib/image-url";

const GAP = 12;
const GUTTER = 16;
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

// Where liked trailers are found again: a wall of stills, newest like first.
// Tapping one plays it, and swiping from there moves through the rest.
export function LikedTrailers({ likes, unavailable, size, chrome, onPlay, onBrowse }: LikedTrailersProps) {
  const inner = Math.min(size.width, MAX_WIDTH) - GUTTER * 2;
  const columns = Math.max(2, Math.min(5, Math.floor((inner + GAP) / (240 + GAP))));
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
              Tap the heart on a trailer, or double-tap the video, and it is kept here.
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
        width: inner + GUTTER * 2,
        alignSelf: "center",
        paddingHorizontal: GUTTER,
        paddingTop: chrome.top + 8,
        paddingBottom: chrome.bottom + 16,
        gap: GAP + 4,
      }}
      columnWrapperStyle={{ gap: GAP }}
      contentInsetAdjustmentBehavior="never"
      renderItem={({ item, index }) => {
        const still = toHttpsImageUrl(item.backdropUrl ?? item.posterUrl);
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Play the ${item.title} trailer`}
            onPress={() => onPlay(index)}
            style={({ pressed }) => [{ width: cardWidth }, pressed ? { opacity: 0.85 } : null]}
          >
            <View
              style={{ width: cardWidth, height: Math.round((cardWidth * 9) / 16) }}
              className="items-center justify-center overflow-hidden rounded-xl bg-bg-surface"
            >
              {still ? (
                <Image
                  accessible={false}
                  source={{ uri: still }}
                  resizeMode="cover"
                  style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
                />
              ) : null}
              <View className="h-9 w-9 items-center justify-center rounded-full bg-black/55">
                <Ionicons name="play" size={16} color="#fafafa" style={{ marginLeft: 2 }} />
              </View>
            </View>
            <Text className="mt-2 text-[14px] font-title text-white" numberOfLines={1}>
              {item.title}
            </Text>
            <Text className="mt-0.5 text-[12px] font-label text-text-secondary" numberOfLines={1}>
              {[item.mediaType === "movie" ? "Movie" : "Series", item.firstAired?.slice(0, 4)].filter(Boolean).join(" · ")}
            </Text>
          </Pressable>
        );
      }}
    />
  );
}
