import { Ionicons } from "@expo/vector-icons";
import Constants from "expo-constants";
import { Link, useRouter } from "expo-router";
import { cloneElement, useState, type ReactElement } from "react";
import { Platform, Pressable, Text, View, type PressableProps } from "react-native";
import { Sheet, SheetScrollView } from "@/components/Sheet";
import { SheetHeader } from "@/components/SheetHeader";

type PosterAction = "tracking" | "list" | "share";
type PosterQuickActionsProps = {
  children: ReactElement<PressableProps>;
  routeId: string;
  title: string;
  tracked?: boolean;
  push?: boolean;
  onOpen?: () => void;
};

const nativeMenu = Platform.OS === "ios" && Constants.expoConfig?.newArchEnabled !== false;

export function PosterQuickActions({ children, routeId, title, tracked, push, onOpen }: PosterQuickActionsProps) {
  const router = useRouter();
  const [menu, setMenu] = useState<"open" | "closing" | PosterAction | null>(null);
  const actions = [
    {
      name: "tracking",
      label: tracked === false ? "Add to library" : tracked ? "Edit tracking" : "Manage tracking",
      symbol: "checkmark.circle",
      icon: "checkmark-circle-outline",
    },
    { name: "list", label: "Add to list", symbol: "text.badge.plus", icon: "list-outline" },
    { name: "share", label: "Share", symbol: "square.and.arrow.up", icon: "share-outline" },
  ] as const;
  const href = { pathname: "/show/[id]", params: { id: routeId } } as const;
  const open = (posterAction: PosterAction) => {
    router.push({ pathname: "/show/[id]", params: { id: routeId, posterAction } });
  };
  const showMenu = () => setMenu("open");
  const trigger = cloneElement(children, {
    ...(onOpen ? { onPress: onOpen } : {}),
    onLongPress: nativeMenu ? undefined : showMenu,
    accessibilityActions: actions.map(({ name, label }) => ({ name, label })),
    onAccessibilityAction: ({ nativeEvent }) => {
      const action = actions.find((item) => item.name === nativeEvent.actionName);
      if (action) open(action.name);
    },
  });

  // UIKit lifts the poster itself. A route preview would also mount the show
  // screen and start fetching episodes just to display the menu.
  if (nativeMenu) {
    return (
      <Link href={href} push={push} asChild>
        <Link.Trigger>{trigger}</Link.Trigger>
        <Link.Menu title={title}>
          {actions.map(({ name, label, symbol }) => (
            <Link.MenuAction key={name} title={label} icon={symbol} onPress={() => open(name)} />
          ))}
        </Link.Menu>
      </Link>
    );
  }

  const link = <Link href={href} push={push} asChild>{trigger}</Link>;
  const close = () => setMenu((current) => current === "open" ? "closing" : current);
  return (
    <>
      {Platform.OS === "web" ? (
        <div
          className="poster-with-actions"
          onTouchEnd={(event) => {
            // A long press puts a sheet under the finger. Don't let the
            // synthesized click dismiss it or select the row underneath.
            if (menu === "open") event.preventDefault();
          }}
        >
          {link}
          <button
            type="button"
            tabIndex={0}
            aria-label={`Actions for ${title}`}
            aria-haspopup="dialog"
            aria-expanded={menu === "open"}
            onClick={showMenu}
          >
            <Ionicons name="ellipsis-horizontal" size={20} color="white" />
          </button>
        </div>
      ) : link}
      {menu !== null ? (
        <Sheet
          visible={menu === "open"}
          label={`Actions for ${title}`}
          maxWidth={400}
          onClose={close}
          onDismiss={() => {
            // Finish dismissing before the selected action presents another sheet.
            setMenu(null);
            if (menu !== "closing" && menu !== "open") open(menu);
          }}
        >
          <SheetHeader title={title} onClose={close} closeLabel="Close show actions" />
          <SheetScrollView className="shrink" keyboardShouldPersistTaps="handled">
            <View className="mx-dialog-gutter mb-4 overflow-hidden rounded-[20px] bg-bg-elevated">
              {actions.map(({ name, label, icon }, index) => (
                <Pressable
                  key={name}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  className={`min-h-14 flex-row items-center gap-3 px-4 py-3 hover:bg-white/5 active:bg-white/10 ${index ? "border-t border-white/10" : ""}`}
                  onPress={() => setMenu((current) => current === "open" ? name : current)}
                >
                  <Ionicons name={icon} size={22} color="#e4e4e7" />
                  <Text className="flex-1 text-base font-label text-white">{label}</Text>
                </Pressable>
              ))}
            </View>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
