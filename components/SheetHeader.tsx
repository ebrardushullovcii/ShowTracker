import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SheetHeaderFrame } from "./SheetChrome";
import { useSheetDismiss } from "@/components/Sheet";

type SheetHeaderProps = {
  title: string;
  /** Short context shown next to (or under) the title. */
  detail?: string;
  /** Inline secondary text sits beside the title; stacked sits underneath. */
  detailPlacement?: "inline" | "stacked";
  actionLabel?: string;
  actionDisabled?: boolean;
  onAction?: () => void;
  /** Shows a close button on the title row. Inside a drawer it animates the drawer away first. */
  onClose?: () => void;
  closeLabel?: string;
  /** Extra content under the title row, such as a search field. */
  children?: ReactNode;
};

/** One-row title for drawers, so they spend little height on chrome above their content. */
export function SheetHeader({
  title,
  detail,
  detailPlacement = "inline",
  actionLabel,
  onAction,
  actionDisabled,
  onClose,
  closeLabel = "Close",
  children,
}: SheetHeaderProps) {
  const dismiss = useSheetDismiss(onClose ?? noop);
  return (
    <SheetHeaderFrame>
      <View pointerEvents="box-none" className="gap-3 px-dialog-gutter pb-2 pt-1">
        <View pointerEvents="box-none" className="min-h-12 flex-row items-center gap-2">
          <View
            pointerEvents="none"
            className={`min-w-0 flex-1 ${detailPlacement === "inline" ? "flex-row flex-wrap items-baseline gap-x-2" : ""}`}
          >
            <Text
              accessibilityRole="header"
              numberOfLines={2}
              className="shrink text-[22px] font-display tracking-tight text-text-primary"
            >
              {title}
            </Text>
            {detail ? (
              <Text numberOfLines={2} className="shrink text-sm text-text-secondary">
                {detail}
              </Text>
            ) : null}
          </View>
          {actionLabel && onAction ? (
            <Pressable
              accessibilityRole="button"
              onPress={onAction}
              disabled={actionDisabled}
              style={{ opacity: actionDisabled ? 0.5 : 1 }}
              hitSlop={8}
              className="min-h-11 justify-center rounded-full bg-bg-elevated px-4 active:bg-white/20"
            >
              <Text className="text-[15px] font-title text-red-400">{actionLabel}</Text>
            </Pressable>
          ) : null}
          {onClose ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              onPress={dismiss}
              hitSlop={8}
              className="h-11 w-11 items-center justify-center rounded-full bg-white/10 active:bg-white/20"
            >
              <Ionicons name="close" size={22} color="#e4e4e7" />
            </Pressable>
          ) : null}
        </View>
        {children}
      </View>
    </SheetHeaderFrame>
  );
}

function noop() {}
