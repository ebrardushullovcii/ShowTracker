import type { ReactNode } from "react";
import { LinearGradient } from "expo-linear-gradient";
import { Image, View, Text } from "react-native";
import { TITLE_BAR_HEIGHT } from "./ScrollEdge";
import { toHttpsImageUrl } from "@/lib/image-url";

interface ShowHeaderProps {
  backdropUrl?: string | null;
  posterUrl?: string | null;
  title: string;
  mediaType: "tv" | "movie" | "anime";
  firstAired?: string | null;
  rating?: number | null;
  isDesktop: boolean;
  mobileOverlay?: boolean;
  actionSlot?: ReactNode;
}

function mediaTypeLabel(type: "tv" | "movie" | "anime"): string {
  switch (type) {
    case "movie":
      return "Movie";
    case "anime":
      return "Anime";
    default:
      return "TV Series";
  }
}

export function ShowHeader({
  backdropUrl,
  posterUrl,
  title,
  mediaType,
  firstAired,
  rating,
  isDesktop,
  mobileOverlay,
  actionSlot,
}: ShowHeaderProps) {
  const heroHeight = isDesktop ? 420 : 316 + (mobileOverlay ? TITLE_BAR_HEIGHT : 0);

  return (
    <View
      style={{ minHeight: heroHeight }}
      className="relative overflow-hidden web:lg:rounded-[22px]"
    >
      {/* Backdrop Image */}
      {backdropUrl ? (
        <Image
          source={{ uri: toHttpsImageUrl(backdropUrl) }}
          className="absolute inset-0 h-full w-full"
          resizeMode="cover"
        />
      ) : (
        <LinearGradient
          colors={["#27272a", "#18181b", "#09090b"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
        />
      )}

      {/* Global darkening for readability */}
      <LinearGradient
        colors={["rgba(9,9,11,0.2)", "rgba(9,9,11,0.04)", "rgba(9,9,11,0.85)"]}
        locations={[0, 0.32, 0.92]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
      />

      <LinearGradient
        pointerEvents="none"
        colors={["rgba(9,9,11,0.52)", "rgba(9,9,11,0)"]}
        style={{ position: "absolute", left: 0, right: 0, top: 0, height: 96 }}
      />

      {actionSlot ? (
        <View className={`absolute right-4 ${isDesktop ? "top-3" : mobileOverlay ? "top-16" : "top-1.5"} z-20`}>
          {actionSlot}
        </View>
      ) : null}

      {/* Content */}
      <View
        className={`mt-auto ${mobileOverlay ? "pt-36" : "pt-20"} ${isDesktop ? "px-8 pb-8" : "px-page-gutter pb-11"}`}
      >
        <View className={`${isDesktop ? "flex-row items-end gap-6" : ""}`}>
          {/* Poster - Only visible on desktop, floating over the hero */}
          {isDesktop && posterUrl && (
            <View
              className="overflow-hidden rounded-2xl shadow-2xl"
              style={{
                width: 160,
                height: 240,
                shadowColor: "#000",
                shadowOffset: { width: 0, height: 20 },
                shadowOpacity: 0.5,
                shadowRadius: 40,
                elevation: 20,
              }}
            >
              <Image
                source={{ uri: toHttpsImageUrl(posterUrl) }}
                className="h-full w-full"
                resizeMode="cover"
              />
            </View>
          )}

          {/* Title Section */}
          <View className="min-w-0 web:lg:flex-1">
            <View className="mb-1 flex-row flex-wrap items-center gap-3">
              <Text className="text-sm font-semibold text-white">
                {mediaTypeLabel(mediaType)}{firstAired ? `  ·  ${firstAired.slice(0, 4)}` : ""}
              </Text>
              {rating != null && rating > 0 ? (
                <Text className="text-sm font-bold text-warning">★ {rating.toFixed(1)}</Text>
              ) : null}
            </View>
            {/* Title */}
            <Text
              accessibilityRole="header"
              className={`text-text-primary ${isDesktop ? "text-5xl" : "text-3xl"}`}
              style={{
                letterSpacing: -0.8,
                fontFamily: "Manrope_800ExtraBold",
                textShadowColor: "rgba(0,0,0,0.5)",
                textShadowOffset: { width: 0, height: 2 },
                textShadowRadius: 20,
              }}
            >
              {title}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
