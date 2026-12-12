import { Platform, View } from "react-native";
import { PROGRESS_TONE_COLORS, type ProgressTone } from "@/lib/progress-tone";

interface ProgressBarProps {
  /** 0–1 progress value */
  progress: number;
  className?: string;
  /** Height of the bar in pixels */
  height?: number;
  animated?: boolean;
  tone?: ProgressTone;
}

export function ProgressBar({
  progress,
  className,
  height = 4,
  animated = false,
  tone = "active",
}: ProgressBarProps) {
  const clampedProgress = Number.isFinite(progress)
    ? Math.max(0, Math.min(1, progress))
    : 0;
  const widthPercent = `${Math.round(clampedProgress * 100)}%` as `${number}%`;

  return (
    <View
      className={`overflow-hidden bg-bg-hover/50 ${className ?? ""}`.trim()}
      style={{ height, borderRadius: height / 2 }}
    >
      <View
        className="h-full"
        style={{
          backgroundColor: PROGRESS_TONE_COLORS[tone],
          width: widthPercent,
          ...(animated && Platform.OS === "web"
            ? { transition: "width 0.4s ease-out" as string }
            : {}),
        }}
      />
    </View>
  );
}
