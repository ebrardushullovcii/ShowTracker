import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { Link } from "expo-router";
import type { ReactNode } from "react";
import { Image, Pressable, Text, View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { PosterQuickActions } from "@/components/PosterQuickActions";
import { ProgressBar } from "@/components/ProgressBar";
import { usePressMotion } from "@/hooks/use-press-motion";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { ProgressTone } from "@/lib/progress-tone";

// The caption can grow into the artwork for longer titles, then increase
// the card height at larger text sizes. Always leave some artwork visible.
function CardFrame({
  minHeight,
  artwork,
  children,
}: {
  minHeight: number;
  artwork: ReactNode;
  children: ReactNode;
}) {
  return (
    <View
      className="justify-end overflow-hidden rounded-[20px] bg-zinc-800"
      style={{ minHeight, paddingTop: 112, borderCurve: "continuous" }}
    >
      <View className="absolute inset-x-0 top-0 items-center justify-center" style={{ bottom: 26 }}>
        {artwork}
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(9,9,11,0)", "rgba(9,9,11,0.55)"]}
          style={{ position: "absolute", left: 0, right: 0, bottom: 26, height: 64 }}
        />
      </View>
      <View className="rounded-t-[16px] bg-bg-surface px-3 pb-3 pt-2.5" style={{ borderCurve: "continuous" }}>
        {children}
      </View>
    </View>
  );
}

export function TrackedPosterCard({
  minHeight,
  title,
  posterUrl,
  routeId,
  caption,
  remainingLabel,
  progress = 0,
  tone,
  accessibilityLabel,
  children,
}: {
  minHeight: number;
  title: string;
  posterUrl: string | null;
  routeId: string | null;
  caption: string;
  remainingLabel?: string;
  progress?: number;
  tone?: ProgressTone;
  accessibilityLabel?: string;
  children?: ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  const motion = usePressMotion();
  const card = (
    <CardFrame
      minHeight={minHeight}
      artwork={
        posterUrl ? (
          <Image
            source={{ uri: toHttpsImageUrl(posterUrl) }}
            resizeMode="cover"
            fadeDuration={reduceMotion ? 0 : 150}
            className="absolute inset-0"
          />
        ) : (
          <Ionicons name="film-outline" size={40} color="#a1a1aa" />
        )
      }
    >
      <Text className="text-base font-display leading-5 tracking-tight text-white" numberOfLines={2}>
        {title}
      </Text>
      <View className="mt-1 flex-row flex-wrap items-baseline justify-between gap-x-1">
        <Text className="text-[13px] leading-[18px] text-zinc-300" style={{ fontVariant: ["tabular-nums"] }}>
          {caption}
        </Text>
        {remainingLabel ? (
          <Text className="text-[13px] font-title leading-[18px] text-red-400">{remainingLabel}</Text>
        ) : null}
      </View>
      {progress > 0 ? (
        <ProgressBar progress={progress} tone={tone} className="mt-2 bg-white/15" />
      ) : null}
      {children}
    </CardFrame>
  );

  if (!routeId) {
    return card;
  }

  const link = (
    <Link href={{ pathname: "/show/[id]", params: { id: routeId } }} asChild>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={accessibilityLabel ?? [title, caption, remainingLabel].filter(Boolean).join(", ")}
        {...motion.handlers}
        style={({ pressed }) => pressed ? { opacity: 0.88 } : undefined}
      >
        <Animated.View style={motion.style}>{card}</Animated.View>
      </Pressable>
    </Link>
  );
  return <PosterQuickActions routeId={routeId} tracked>{link}</PosterQuickActions>;
}

export function TrackedPosterSkeleton({ minHeight }: { minHeight: number }) {
  return (
    <CardFrame
      minHeight={minHeight}
      artwork={<LinearGradient colors={["#242429", "#111113"]} style={{ position: "absolute", inset: 0 }} />}
    >
      <View className="my-0.5 h-4 w-3/4 rounded-full bg-white/15" />
      <View className="mt-1 h-[18px] flex-row items-center justify-between">
        <View className="h-3 w-2/5 rounded-full bg-white/10" />
        <View className="h-3 w-1/4 rounded-full bg-white/10" />
      </View>
      <View className="mt-2 h-1 rounded-full bg-white/10" />
    </CardFrame>
  );
}
