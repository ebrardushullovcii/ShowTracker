import { Ionicons } from "@expo/vector-icons";
import { Pressable } from "react-native";

type SheetCloseButtonProps = {
  label: string;
  onPress: () => void;
  placement?: "inline" | "left" | "right";
};

export function SheetCloseButton({ label, onPress, placement = "inline" }: SheetCloseButtonProps) {
  const position = placement === "inline" ? "" : `absolute top-1.5 z-10 ${placement === "left" ? "left-4" : "right-4"}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      className={`${position} h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-bg-base/80 hover:bg-zinc-700 active:opacity-80`}
    >
      <Ionicons name="close" size={22} color="#f4f4f5" />
    </Pressable>
  );
}
