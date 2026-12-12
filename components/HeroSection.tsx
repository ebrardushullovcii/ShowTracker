import { Image, Platform, Text, View, useWindowDimensions } from "react-native";
import type { ReactNode } from "react";
import { LinearGradient } from "expo-linear-gradient";
import { toHttpsImageUrl } from "@/lib/image-url";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";

interface HeroSectionProps {
  imageUrl?: string | null;
  title?: string;
  subtitle?: string;
  children?: ReactNode;
  mobileHeight?: number;
  className?: string;
}

export function HeroSection({
  imageUrl,
  title,
  subtitle,
  children,
  mobileHeight = 250,
  className,
}: HeroSectionProps) {
  const isWeb = Platform.OS === "web";
  const { width } = useWindowDimensions();
  const desktop = isWeb && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const heroHeight = isWeb && width >= 720 ? Math.min(448, Math.max(280, Math.round(width * 0.25))) : mobileHeight;
  const heroImageUrl = toHttpsImageUrl(imageUrl);

  return (
    <View
      className={`relative w-full overflow-hidden ${className ?? ""}`.trim()}
      style={{ minHeight: heroHeight, backgroundColor: "#191417" }}
    >
      {desktop ? (
        <LinearGradient
          pointerEvents="none"
          colors={["#2c161c", "#191417"]}
          locations={[0, 0.46]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={{ position: "absolute", inset: 0 }}
        />
      ) : null}
      {heroImageUrl ? (
        <View className={desktop ? "absolute bottom-0 right-0 top-0 w-[54%] max-w-[840px]" : "absolute inset-0"}>
          <Image source={{ uri: heroImageUrl }} className="absolute inset-0" resizeMode="cover" />
          {desktop ? (
            <LinearGradient
              pointerEvents="none"
              colors={["#191417", "rgba(25,20,23,0)"]}
              locations={[0, 0.38]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={{ flex: 1 }}
            />
          ) : null}
        </View>
      ) : null}
      <View className={desktop ? "my-auto w-[46%] max-w-[620px] p-9" : "mt-auto p-5"}>
        {!desktop ? (
          <LinearGradient
            pointerEvents="none"
            colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.56)", "rgba(0,0,0,0.88)"]}
            locations={[0, 0.2, 1]}
            style={{ position: "absolute", top: -32, right: 0, bottom: 0, left: 0 }}
          />
        ) : null}
        {title ? (
          <Text className={desktop ? "text-[38px] font-display tracking-tight text-white" : "text-white text-[26px] font-display tracking-[-0.5px]"} numberOfLines={2}>
            {title}
          </Text>
        ) : null}
        {subtitle ? (
          <Text className={desktop ? "mt-3 text-base leading-6 text-zinc-200" : "mt-1.5 text-sm leading-5 text-zinc-200"} numberOfLines={desktop ? 3 : 2}>
            {subtitle}
          </Text>
        ) : null}
        {children ? <View className={desktop ? "mt-6" : "mt-3"}>{children}</View> : null}
      </View>
    </View>
  );
}
