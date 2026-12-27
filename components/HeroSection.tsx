import { Animated, Platform, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LinearGradient } from "expo-linear-gradient";
import { FadeUnderTitle } from "@/components/ScreenWrapper";
import { toHttpsImageUrl } from "@/lib/image-url";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";

interface HeroSectionProps {
  imageUrl?: string | null;
  title?: string;
  subtitle?: string;
  eyebrow?: string;
  eyebrowHighlight?: string;
  loading?: boolean;
  showEyebrowSkeleton?: boolean;
  showSubtitleSkeleton?: boolean;
  children?: ReactNode;
  mobileHeight?: number;
  className?: string;
}

function HeroArtwork({ uri }: { uri: string }) {
  const [visible, setVisible] = useState<string | null>(null);
  const fade = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReducedMotion();
  useEffect(() => () => {
    fade.stopAnimation();
    fade.setValue(0);
  }, [fade, uri]);
  // Keep the last decoded image until its replacement has faded in.
  return (
    <>
      {(visible && visible !== uri ? [visible, uri] : [uri]).map((url) => (
        <Animated.Image
          key={url}
          source={{ uri: url }}
          style={[StyleSheet.absoluteFill, url !== visible && { opacity: fade }]}
          resizeMode="cover"
          fadeDuration={0}
          onError={() => setVisible(null)}
          onLoad={url !== visible ? () => {
            Animated.timing(fade, {
              toValue: 1, duration: reduceMotion ? 0 : 200, isInteraction: false, useNativeDriver: Platform.OS !== "web",
            }).start(({ finished }) => { if (finished) setVisible(uri); });
          } : undefined}
        />
      ))}
    </>
  );
}

function HeroSkeleton({ desktop, eyebrow, subtitle }: { desktop: boolean; eyebrow: boolean; subtitle: boolean }) {
  const opacity = useRef(new Animated.Value(0.65)).current;
  const reduceMotion = useReducedMotion();
  useEffect(() => {
    if (reduceMotion) return;
    const pulse = (toValue: number) => Animated.timing(opacity, {
      toValue, duration: 800, isInteraction: false, useNativeDriver: Platform.OS !== "web",
    });
    const animation = Animated.loop(Animated.sequence([pulse(1), pulse(0.65)]));
    animation.start();
    return () => animation.stop();
  }, [opacity, reduceMotion]);

  return (
    <Animated.View style={{ opacity }} aria-hidden>
      {eyebrow && <View className="mb-2 h-[18px] justify-center"><View className="h-3.5 w-32 rounded-full bg-white/15" /></View>}
      <View style={{ height: (desktop ? 46 : 32) * (eyebrow ? 1 : 2), justifyContent: "space-around" }}>
        <View className="w-[78%] rounded-lg bg-white/15" style={{ height: desktop ? 34 : 24 }} />
        {!eyebrow && <View className="w-[48%] rounded-lg bg-white/15" style={{ height: desktop ? 34 : 24 }} />}
      </View>
      {subtitle && (
        <View className={desktop ? "mt-3 h-12 justify-around" : "mt-1.5 h-10 justify-around"}>
          <View className="h-3 w-[92%] rounded-full bg-white/10" />
          <View className="h-3 w-[68%] rounded-full bg-white/10" />
        </View>
      )}
      <View className={desktop ? "mt-6" : "mt-3"}>
        <View className="min-h-12 w-[138px] rounded-full bg-white/15" />
      </View>
    </Animated.View>
  );
}

export function HeroDetailsButton() {
  return (
    <View className="min-h-12 min-w-[138px] self-start items-center justify-center rounded-full bg-primary px-5 py-3">
      <Text maxFontSizeMultiplier={1.3} className="text-[15px] font-title text-white">View details</Text>
    </View>
  );
}

export function HeroSection({
  imageUrl,
  title,
  subtitle,
  eyebrow,
  eyebrowHighlight,
  loading = false,
  showEyebrowSkeleton = false,
  showSubtitleSkeleton = false,
  children,
  mobileHeight = 250,
  className,
}: HeroSectionProps) {
  const { width, fontScale } = useWindowDimensions();
  const desktop = Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const heroHeight = desktop
    ? Math.min(400, Math.max(344, Math.round(width * 0.24)))
    : Math.max(mobileHeight, Math.ceil(100 + 116 * fontScale));
  const heroImageUrl = toHttpsImageUrl(imageUrl);
  // Anchor the entire For You block so a short title leaves space below
  // the button instead of opening a gap between title and synopsis.
  const reserveEyebrow = desktop && (loading ? showEyebrowSkeleton : !!eyebrow);
  const highlight = eyebrow && eyebrowHighlight ? eyebrow.lastIndexOf(eyebrowHighlight) : -1;

  return (
    <View
      className={`relative w-full overflow-hidden rounded-[22px] ${className ?? ""}`.trim()}
      style={{ height: heroHeight, backgroundColor: desktop ? "#111115" : "#191417", borderWidth: 1, borderColor: "rgba(255,255,255,0.07)" }}
    >
      <View pointerEvents="none" className={desktop ? "hero-artwork absolute bottom-0 right-0 top-0 w-[78%]" : "absolute inset-0"}>
        {loading && desktop ? (
          <LinearGradient colors={["transparent", "#1d1d22"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />
        ) : heroImageUrl ? (
          <>
            <HeroArtwork uri={heroImageUrl} />
            {desktop && (
              <LinearGradient
                colors={["#111115", "#111115e6", "#11111570", "#1111150a"]}
                locations={[0, 0.18, 0.40, 0.62]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={StyleSheet.absoluteFill}
              />
            )}
          </>
        ) : null}
      </View>
      <View
        className={desktop ? "my-auto w-[46%] max-w-[620px] px-9" : "mt-auto p-5"}
        // Eyebrow, two title lines, two synopsis lines and the action, including gaps.
        style={reserveEyebrow ? { minHeight: 26 + 92 + 60 + 72 } : undefined}
      >
        {!desktop && (
          <LinearGradient
            pointerEvents="none"
            colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.56)", "rgba(0,0,0,0.88)"]}
            locations={[0, 0.2, 1]}
            style={{ position: "absolute", top: -32, right: 0, bottom: 0, left: 0 }}
          />
        )}
        {loading ? <HeroSkeleton desktop={desktop} eyebrow={showEyebrowSkeleton} subtitle={showSubtitleSkeleton} /> : (
          <>
            <View style={desktop && !eyebrow ? { minHeight: 92, justifyContent: "flex-end" } : undefined}>
              {eyebrow && (
                <Text className="mb-2 text-[13px] leading-[18px] text-zinc-300" numberOfLines={desktop ? 1 : 2}>
                  {highlight >= 0 && eyebrowHighlight ? (
                    <>
                      {eyebrow.slice(0, highlight)}
                      <Text className="font-label text-zinc-50">{eyebrowHighlight}</Text>
                      {eyebrow.slice(highlight + eyebrowHighlight.length)}
                    </>
                  ) : eyebrow}
                </Text>
              )}
              {title && (
                <FadeUnderTitle>
                  <Text className={desktop ? "text-[38px] leading-[46px] font-display tracking-tight text-white" : "text-white text-[26px] leading-8 font-display tracking-[-0.5px]"} numberOfLines={2}>
                    {title}
                  </Text>
                </FadeUnderTitle>
              )}
            </View>
            {subtitle && (
              <Text className={desktop ? "mt-3 min-h-12 max-w-[520px] text-base leading-6 text-zinc-200" : "mt-1.5 text-sm leading-5 text-zinc-200"} numberOfLines={desktop && !eyebrow ? 3 : 2}>
                {subtitle}
              </Text>
            )}
            {children ? <View className={desktop ? "mt-6" : "mt-3"}>{children}</View> : null}
          </>
        )}
      </View>
    </View>
  );
}
