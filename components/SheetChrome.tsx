import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View, type ScrollViewProps } from "react-native";
import { useDerivedValue, useSharedValue, type SharedValue } from "react-native-reanimated";
import { ScrollEdge, TITLE_BAR_HEIGHT } from "./ScrollEdge";
import { SHEET_CORNER_RADIUS } from "./sheetLayout";

type Chrome = {
  floating: boolean;
  leading: number;
  height: number;
  measure: (height: number) => void;
  register: (mounted: boolean) => void;
  grabber: ReactNode;
  edge: ReactNode;
  scrollY: SharedValue<number>;
};

const Context = createContext<Chrome | null>(null);

export function SheetChrome({
  grabber, children, route, desktop = false, surface, offset, onHeight,
}: {
  grabber?: ReactNode;
  children: ReactNode;
  route: boolean;
  desktop?: boolean;
  surface: string;
  offset?: SharedValue<number>;
  onHeight?: (height: number) => void;
}) {
  const [scrollable, register] = useState(false);
  const leading = desktop ? (grabber ? 12 : 0) : 19;
  const [measured, measure] = useState<number | null>(null);
  const height = route ? TITLE_BAR_HEIGHT : measured ?? 60 + leading;
  const localY = useSharedValue(0);
  const scrollY = offset ?? localY;
  const opacity = useDerivedValue(() => Math.max(0, Math.min(1, scrollY.value / (route ? 28 : 24))));
  useLayoutEffect(() => {
    onHeight?.(scrollable ? height : 0);
  }, [height, onHeight, scrollable]);

  const edge = scrollable ? (
    <ScrollEdge
      opacity={opacity}
      headerHeight={height}
      radius={desktop ? 16 : SHEET_CORNER_RADIUS}
      surface={surface}
    />
  ) : null;
  // Let the header size itself in flow first. Trading its space for exactly
  // that much scroll padding also preserves an auto sheet's natural height.
  const floating = scrollable && !route && measured !== null;
  return (
    <Context.Provider value={{ floating, leading, height, measure, register, grabber, edge, scrollY }}>
      {route && scrollable ? (
        <View pointerEvents="box-none" style={[styles.overlay, { height }]}>
          {edge}
          {grabber}
        </View>
      ) : !floating ? grabber : null}
      {children}
    </Context.Provider>
  );
}

/** Keep the same header (and focused search field) mounted as results appear and disappear. */
export function SheetHeaderFrame({ children }: { children: ReactNode }) {
  const chrome = useContext(Context);
  const floating = chrome?.floating;
  return (
    <View
      pointerEvents="box-none"
      style={floating ? styles.overlay : undefined}
      onLayout={(event) => {
        if (chrome) chrome.measure(event.nativeEvent.layout.height + (floating ? 0 : chrome.leading));
      }}
    >
      {floating && chrome.edge}
      {floating && chrome.grabber}
      {floating && Platform.OS !== "web" && <View style={StyleSheet.absoluteFill} pointerEvents="auto" />}
      {children}
    </View>
  );
}

export function useSheetScroll(props: ScrollViewProps) {
  const chrome = useContext(Context);
  const register = chrome?.register;
  const scrollY = chrome?.scrollY;
  useLayoutEffect(() => {
    register?.(true);
    return () => {
      register?.(false);
      if (scrollY) scrollY.value = 0;
    };
  }, [register, scrollY]);

  const height = chrome?.height ?? 0;
  const padding = chrome?.floating ? height : 0;
  const { contentContainerClassName, contentContainerStyle, children } = props;
  const content = StyleSheet.flatten(contentContainerStyle);
  const top = content?.paddingTop ?? content?.paddingVertical ?? content?.padding ?? 0;
  // NativeWind resolves class padding at the host View. Put those classes on
  // the inner content so the measured inset adds to them, including gaps.
  const wrap = !!chrome && (!!contentContainerClassName || typeof top !== "number");
  return {
    height,
    scrollY,
    content: {
      contentContainerClassName: wrap ? undefined : contentContainerClassName,
      contentContainerStyle: wrap ? { paddingTop: padding } : padding
        ? [contentContainerStyle, { paddingTop: padding + Number(top) }]
        : contentContainerStyle,
      children: wrap ? <View className={contentContainerClassName} style={contentContainerStyle}>{children}</View> : children,
    },
  };
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 20 },
});
