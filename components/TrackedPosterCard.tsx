import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import { Image, Pressable, Text, View, useWindowDimensions, type TextProps, type ViewProps } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { POSTER_TITLE_LINES } from "@/components/PosterCardTitle";
import { PosterQuickActions } from "@/components/PosterQuickActions";
import { ProgressBar } from "@/components/ProgressBar";
import { usePressMotion } from "@/hooks/use-press-motion";
import { toHttpsImageUrl } from "@/lib/image-url";
import type { ProgressTone } from "@/lib/progress-tone";

const MAX_FONT_SCALE = 1.4;
const TITLE_LINE_HEIGHT = 22;

// Home uses a compact title above progress. Library has room for a second line.
function titleLines(metaLines?: 0 | 1) {
  return metaLines === 0 ? POSTER_TITLE_LINES : 1;
}

type CardLayoutProps = {
  // Home still supplies its former minimum height. The poster now sizes from its width.
  minHeight?: number;
  metaLines?: 0 | 1;
};

function CardShell({
  artwork,
  metaLines,
  children,
  detail,
}: {
  artwork: ReactNode;
  metaLines?: 0 | 1;
  children: ReactNode;
  detail?: ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const scale = Math.min(Math.max(fontScale, 1), MAX_FONT_SCALE);
  const detailHeight = metaLines !== 0 && (detail || metaLines === 1) ? Math.ceil(20 * scale) + 4 : 0;
  const titleHeight = Math.ceil(titleLines(metaLines) * TITLE_LINE_HEIGHT * scale);
  const textBlockHeight = titleHeight + 2 + Math.ceil(16 * scale) + detailHeight;

  return (
    <View className="w-full">
      <View
        className="relative aspect-[2/3] w-full items-center justify-center overflow-hidden rounded-2xl bg-bg-surface"
        style={{ borderCurve: "continuous" }}
      >
        {artwork}
        <View
          pointerEvents="none"
          className="absolute inset-0 rounded-2xl border border-white/[0.08]"
          style={{ borderCurve: "continuous" }}
        />
      </View>
      <View className="mt-2 px-0.5" style={{ height: textBlockHeight }}>
        {children}
        {detailHeight > 0 && detail ? (
          <View className="overflow-hidden" style={{ maxHeight: detailHeight }}>
            {detail}
          </View>
        ) : null}
      </View>
    </View>
  );
}

// Home supplies a row with an optional icon and a two-line label. Keep the icon
// intact and ellipsize the label before it can wrap into the next grid row.
function compactDetail(row: ReactNode) {
  if (!isValidElement<ViewProps>(row)) return row;
  return cloneElement(
    row,
    { style: [row.props.style, { marginTop: 4 }] },
    Children.map(row.props.children, (child) =>
      isValidElement<TextProps>(child) && child.props.numberOfLines != null
        ? cloneElement(child, { numberOfLines: 1, maxFontSizeMultiplier: MAX_FONT_SCALE })
        : child
    )
  );
}

export function TrackedPosterCard({
  metaLines,
  title,
  posterUrl,
  routeId,
  caption,
  remainingLabel,
  progress = 0,
  tone,
  accessibilityLabel,
  children,
}: CardLayoutProps & {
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
    <CardShell
      metaLines={metaLines}
      detail={compactDetail(children)}
      artwork={
        <>
          {posterUrl ? (
            <Image
              source={{ uri: toHttpsImageUrl(posterUrl) }}
              resizeMode="cover"
              fadeDuration={reduceMotion ? 0 : 150}
              className="absolute inset-0 h-full w-full"
            />
          ) : (
            <Ionicons name="film-outline" size={40} color="#a1a1aa" />
          )}
          {progress > 0 ? (
            <>
              <LinearGradient
                pointerEvents="none"
                colors={["rgba(9,9,11,0)", "rgba(9,9,11,0.50)"]}
                style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 48 }}
              />
              <ProgressBar
                progress={progress}
                tone={tone}
                className="absolute inset-x-2.5 bottom-2.5 rounded-full bg-white/25"
              />
            </>
          ) : null}
        </>
      }
    >
      <Text
        className="text-base font-display tracking-tight text-white"
        style={{ lineHeight: TITLE_LINE_HEIGHT, paddingTop: 2, marginTop: -2 }}
        numberOfLines={titleLines(metaLines)}
        maxFontSizeMultiplier={MAX_FONT_SCALE}
      >
        {title}
      </Text>
      <View className="mt-0.5 flex-row items-baseline justify-between gap-x-1.5">
        <Text
          className="min-w-0 flex-1 text-[13px] leading-4 text-zinc-400"
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{ fontVariant: ["tabular-nums"] }}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
        >
          {caption}
        </Text>
        {remainingLabel ? (
          <Text
            className={`shrink-0 text-[13px] font-title leading-4 ${tone === "rewatch" ? "text-[#a5b4fc]" : "text-red-400"}`}
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_SCALE}
          >
            {remainingLabel}
          </Text>
        ) : null}
      </View>
    </CardShell>
  );

  if (!routeId) {
    return card;
  }

  return (
    <PosterQuickActions routeId={routeId} title={title} tracked>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={accessibilityLabel ?? [title, caption, remainingLabel].filter(Boolean).join(", ")}
        {...motion.handlers}
        style={({ pressed }) => pressed ? { opacity: 0.88 } : undefined}
      >
        <Animated.View style={motion.style}>{card}</Animated.View>
      </Pressable>
    </PosterQuickActions>
  );
}

export function TrackedPosterSkeleton({ metaLines }: CardLayoutProps) {
  return (
    <CardShell
      metaLines={metaLines}
      artwork={<LinearGradient colors={["#242429", "#111113"]} style={{ position: "absolute", inset: 0 }} />}
    >
      <View className="justify-center" style={{ height: TITLE_LINE_HEIGHT }}>
        <View className="h-3.5 w-3/4 rounded-full bg-white/15" />
      </View>
      <View className="mt-0.5 h-4 justify-center">
        <View className="h-2.5 w-2/5 rounded-full bg-white/10" />
      </View>
    </CardShell>
  );
}
