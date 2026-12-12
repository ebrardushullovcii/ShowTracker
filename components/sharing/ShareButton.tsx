import { Pressable, Text } from "react-native";

export function ShareButton({
  onPress,
  disabled,
  label = "Share",
}: {
  onPress: () => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="min-h-12 min-w-12 items-center justify-center px-1 active:opacity-60"
    >
      <Text className={`text-[16px] font-semibold ${disabled ? "text-text-muted" : "text-red-400"}`}>
        Share
      </Text>
    </Pressable>
  );
}
