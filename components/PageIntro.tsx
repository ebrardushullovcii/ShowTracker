import type { ReactNode } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Platform, Text, View } from "react-native";

export interface PageIntroProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  rightLabel?: string;
  leftSlot?: ReactNode;
  rightSlot?: ReactNode;
  icon?: keyof typeof Ionicons.glyphMap;
  className?: string;
}

export function PageIntro({
  title,
  subtitle,
  eyebrow,
  rightLabel,
  leftSlot,
  rightSlot,
  icon,
  className,
}: PageIntroProps) {
  return (
    <View className={`min-h-[76px] flex-row items-center gap-4 py-2 ${className ?? ""}`}>
      {leftSlot}
      <View className="min-w-0 flex-1">
        {eyebrow ? (
          // Reserve the icon line while the web font loads so the hero stays put.
          <View className="mb-1 flex-row items-center gap-2" style={icon && Platform.OS === "web" ? { minHeight: 18 } : undefined}>
            {icon ? <Ionicons name={icon} size={15} color="#f87171" /> : null}
            <Text className="font-mono text-xs font-semibold uppercase tracking-widest text-red-400">
              {eyebrow}
            </Text>
          </View>
        ) : null}
        <View className="min-h-12 flex-row items-center gap-4">
          <Text
            accessibilityRole="header"
            className="min-w-0 flex-1 text-[34px] font-display tracking-tight text-white"
            numberOfLines={2}
          >
            {title}
          </Text>
          {rightSlot ??
            (rightLabel ? (
              <Text className="text-[14px] font-semibold text-text-secondary">{rightLabel}</Text>
            ) : null)}
        </View>
        {subtitle ? <Text className="mt-1 text-[15px] text-text-secondary">{subtitle}</Text> : null}
      </View>
    </View>
  );
}
