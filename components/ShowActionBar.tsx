import { useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { BrandLoader } from "@/components/BrandLoader";
import { Pulse } from "@/components/Pulse";

type ShowActionBarProps = {
  statusLabel: string;
  addLabel?: string;
  isTracked: boolean;
  /** Whether the title is tracked is not known yet: a neutral placeholder stands in for the button. */
  isLoading?: boolean;
  isFavorite: boolean;
  canAddToList: boolean;
  isBusy: boolean;
  isRepairingTracking?: boolean;
  onToggleWatchlist: () => void;
  onToggleFavorite: () => void;
  onEditStatus: () => void;
  onAddToList: () => void;
  onRepairTracking?: () => void;
  onShare?: () => void;
};

type ActionButtonProps = {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  destructive?: boolean;
  loading?: boolean;
};

function MenuAction({
  label,
  icon,
  onPress,
  disabled = false,
  active = false,
  destructive = false,
  loading = false,
}: ActionButtonProps) {
  const iconColor = destructive ? "#ef4444" : active ? "#34d399" : "#a1a1aa";
  const textClass = destructive
    ? "text-primary"
    : active
      ? "text-success"
      : "text-text-primary";

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="flex-row items-center gap-3 px-4 py-3"
      style={({ pressed }) => ({
        opacity: disabled || loading ? 0.45 : pressed ? 0.84 : 1,
      })}
    >
      {loading ? (
        <BrandLoader compact />
      ) : (
        <Ionicons name={icon} size={18} color={iconColor} />
      )}
      <Text className={`text-sm font-semibold ${textClass}`}>{label}</Text>
    </Pressable>
  );
}

export function ShowActionBar({
  statusLabel,
  addLabel = "Add to watchlist",
  isTracked,
  isLoading = false,
  isFavorite,
  canAddToList,
  isBusy,
  isRepairingTracking = false,
  onToggleWatchlist,
  onToggleFavorite,
  onEditStatus,
  onAddToList,
  onRepairTracking,
  onShare,
}: ShowActionBarProps) {
  const [isMoreVisible, setIsMoreVisible] = useState(false);
  const [moreButtonFrame, setMoreButtonFrame] = useState({ x: 0, y: 0, width: 44, height: 44 });
  const moreButtonRef = useRef<View>(null);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const menuWidth = Math.min(208, width - insets.left - insets.right - 32);
  const anchorLeft = moreButtonFrame.x + moreButtonFrame.width / 2 < width / 2
    ? moreButtonFrame.x
    : moreButtonFrame.x + moreButtonFrame.width - menuWidth;
  const below = moreButtonFrame.y + moreButtonFrame.height + 4;
  const above = moreButtonFrame.y - 4;
  const availableBelow = height - insets.bottom - 16 - below;
  const availableAbove = above - insets.top - 16;
  const opensAbove = availableAbove > availableBelow && availableBelow < 256;

  const closeMore = () => setIsMoreVisible(false);
  const openMore = () => {
    moreButtonRef.current?.measureInWindow((x, y, width, height) => {
      setMoreButtonFrame({ x, y, width, height });
      setIsMoreVisible(true);
    });
  };

  return (
    <View className="relative z-30">
      <View className="flex-row items-center gap-2">
        <Pressable
          ref={moreButtonRef}
          onPress={() => {
            if (isMoreVisible) {
              closeMore();
              return;
            }

            openMore();
          }}
          disabled={isBusy || isLoading}
          accessibilityRole="button"
          accessibilityLabel="More show actions"
          accessibilityState={{ expanded: isMoreVisible }}
          className="h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/[0.12] bg-bg-elevated"
          style={({ pressed }) => ({
            opacity: isLoading ? 1 : isBusy ? 0.45 : pressed ? 0.84 : 1,
            transform: [{ scale: pressed && !isBusy ? 0.97 : 1 }],
          })}
        >
          <Ionicons name="ellipsis-horizontal" size={20} color="#fff" />
        </Pressable>

        {isLoading ? (
          <View accessible accessibilityLabel="Loading tracking status" className="min-w-0 shrink">
            <Pulse className="h-11 w-36 max-w-full justify-center rounded-full border border-white/[0.12] bg-bg-elevated px-4">
              <View className="h-3 w-full rounded-full bg-white/15" />
            </Pulse>
          </View>
        ) : (
        <Pressable
          onPress={isTracked ? onEditStatus : onToggleWatchlist}
          disabled={isBusy}
          accessibilityRole="button"
          accessibilityLabel={isTracked ? `Tracking status: ${statusLabel}` : addLabel}
          className={`min-h-11 min-w-0 shrink flex-row items-center gap-2 rounded-full px-4 py-2 ${
            isTracked ? "border border-white/[0.12] bg-bg-elevated" : "bg-primary active:bg-red-600"
          }`}
          style={({ pressed }) => ({
            opacity: isBusy ? 0.45 : pressed && isTracked ? 0.86 : 1,
          })}
        >
          {!isTracked && <Ionicons name="add" size={18} color="#fff" />}
          <Text numberOfLines={1} className={`min-w-0 shrink text-[15px] font-semibold ${isTracked ? "text-zinc-50" : "text-white"}`}>
            {isTracked ? statusLabel : addLabel}
          </Text>
          {isTracked && <Ionicons name="chevron-down" size={16} color="#a1a1aa" />}
        </Pressable>
        )}
      </View>

      <Modal
        visible={isMoreVisible}
        transparent
        animationType="fade"
        onRequestClose={closeMore}
      >
        <View className="flex-1">
          <Pressable className="absolute inset-0" focusable={false} onPress={closeMore} />
          <View
            className="overlay-outline absolute bg-bg-base shadow-2xl"
            style={{
              left: Math.max(insets.left + 16, Math.min(
                anchorLeft,
                width - insets.right - 16 - menuWidth,
              )),
              width: menuWidth,
              maxHeight: Math.max(0, opensAbove ? availableAbove : availableBelow),
              ...(opensAbove ? { bottom: height - above } : { top: below }),
            }}
          >
            <ScrollView bounces={false}>
              <View className="border-b border-border-default">
                <MenuAction
                  label={isTracked ? "Remove from Library" : "Save to Library"}
                  icon={isTracked ? "remove-circle-outline" : "add-circle-outline"}
                  onPress={() => {
                    closeMore();
                    onToggleWatchlist();
                  }}
                  disabled={isBusy}
                  destructive={isTracked}
                />
              </View>

              <View className="border-b border-border-default">
                <MenuAction
                  label={isFavorite ? "Favorited" : "Add Favorite"}
                  icon={isFavorite ? "heart" : "heart-outline"}
                  onPress={() => {
                    closeMore();
                    onToggleFavorite();
                  }}
                  disabled={isBusy}
                  active={isFavorite}
                />
              </View>

              {isTracked && onRepairTracking ? (
                <View className="border-b border-border-default">
                  <MenuAction
                    label="Refresh Tracking"
                    icon="refresh-outline"
                    onPress={() => {
                      closeMore();
                      onRepairTracking();
                    }}
                    disabled={isBusy || isRepairingTracking}
                    loading={isRepairingTracking}
                  />
                </View>
              ) : null}

              {onShare ? (
                <View className="border-b border-border-default">
                  <MenuAction label="Share this show" icon="share-outline" onPress={() => { closeMore(); onShare(); }} />
                </View>
              ) : null}
              {canAddToList ? (
                <MenuAction
                  label="Add to List"
                  icon="bookmark-outline"
                  onPress={() => {
                    closeMore();
                    onAddToList();
                  }}
                  disabled={isBusy}
                />
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}
