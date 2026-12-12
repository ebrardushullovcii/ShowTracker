import type { PropsWithChildren, ReactNode } from "react";
import { View } from "react-native";
import { SheetRouteFrame } from "@/components/Sheet";

type OverlayDetailFrameProps = PropsWithChildren<{
  compactTitle?: ReactNode;
  onClose: () => void;
  closeAccessibilityLabel?: string;
}>;

export function OverlayDetailFrame({
  children,
  compactTitle,
  onClose,
  closeAccessibilityLabel = "Close show details",
}: OverlayDetailFrameProps) {
  return (
    <SheetRouteFrame
      onClose={onClose}
      compactTitle={compactTitle}
      label="Show details"
      closeLabel={closeAccessibilityLabel}
      desktopCloseSide="left"
      alignEnd
      maxWidth={1024}
    >
      <View className="min-h-0 flex-1">{children}</View>
    </SheetRouteFrame>
  );
}
