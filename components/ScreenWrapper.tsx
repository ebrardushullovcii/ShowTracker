import { Stack, useRouter, type Href } from "expo-router";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type PropsWithChildren,
} from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type ScrollViewProps,
} from "react-native";
import Animated, {
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useScrollOffset,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppBackButton } from "@/components/AppBackButton";
import { CompactTitle } from "@/components/DetailTitle";
import { PageIntro, type PageIntroProps } from "@/components/PageIntro";
import { ScrollEdge, TITLE_BAR_HEIGHT as BAR_HEIGHT } from "@/components/ScrollEdge";
import { nativePageOptions } from "@/components/TabStack";
import { useOnTabReselect } from "@/hooks/use-tab-reselect";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";

type Heading = PageIntroProps & { backHref?: Href; inline?: boolean };
type PageContext = { header: Heading; desktop: boolean; offset: SharedValue<number>; space: number };
const Page = createContext<PageContext | null>(null);

// This stays in the list, so all filters and secondary controls can scroll out.
export function PageHeading() {
  const page = useContext(Page);
  if (!page) return null;
  const { header, desktop, space } = page;
  if (desktop) {
    return (
      <PageIntro
        {...header}
        leftSlot={header.leftSlot ?? (header.backHref ? <AppBackButton fallbackHref={header.backHref} /> : undefined)}
      />
    );
  }
  return <View style={{ height: space }} />;
}

// Observe the actual scroller without replacing FlashList's pagination listener.
export const PageScrollView = forwardRef<ScrollView, ScrollViewProps>(function PageScrollView(props, ref) {
  const page = useContext(Page);
  const scrollRef = useAnimatedRef<ScrollView>();
  const offset = page?.offset;
  const attached = useRef<ScrollView | null>(null);
  const track = Platform.OS !== "ios" && !!offset;
  const reduce = useReducedMotion();
  useOnTabReselect(useCallback(() => {
    attached.current?.scrollTo({ y: 0, animated: !reduce });
  }, [reduce]));
  useScrollOffset(track ? scrollRef : null, offset);
  // The monthly calendar takes over from the watchlist with a fixed heading.
  useEffect(() => {
    if (page?.desktop && offset) return () => { offset.value = 0; };
  }, [page?.desktop, offset]);
  const attach = useCallback(
    (node: ScrollView | null) => {
      if (node && track && node !== attached.current) {
        attached.current = node;
        offset.value = 0;
        scrollRef(node);
      }
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [offset, ref, scrollRef, track]
  );
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" scrollEventThrottle={16} {...props} ref={attach} />
  );
});

export const pageListProps =
  Platform.OS === "ios"
    ? { contentInsetAdjustmentBehavior: "automatic" as const }
    : { renderScrollComponent: PageScrollView, scrollEventThrottle: 16 };

function DesktopTitle({ header, offset }: PageContext) {
  const threshold = header.eyebrow ? 72 : 52;
  const fade = useDerivedValue(() => Math.max(0, Math.min(1, (offset.value - threshold) / 32)));
  return (
    <View pointerEvents="none" style={[styles.bar, { height: BAR_HEIGHT }]}>
      <CompactTitle title={header.title} opacity={fade} floating />
    </View>
  );
}

function FloatingTitle({ header, offset, space }: PageContext) {
  const { title, leftSlot, rightSlot, backHref, inline } = header;
  const reduce = useReducedMotion();
  const [barWidth, setBarWidth] = useState(0);
  const [titleWidth, setTitleWidth] = useState(0);
  const travel = space - BAR_HEIGHT;
  const titleStyle = useAnimatedStyle(() => {
    const p = inline ? 1 : Math.max(0, Math.min(1, offset.value / travel));
    const t = reduce ? (p >= 0.5 ? 1 : 0) : p;
    return {
      transform: [
        { translateX: ((barWidth - titleWidth) / 2 - 16) * t },
        { translateY: (1 - t) * (travel - 8) },
        { scale: 1 - t * 0.5 },
      ],
    };
  });
  const edge = useDerivedValue(() => Math.max(0, Math.min(1, offset.value / travel)));
  const actionStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: backHref || inline ? 0 : Math.max(0, travel - 8 - offset.value) }],
  }));
  return (
    <View
      pointerEvents="box-none"
      style={[styles.bar, { height: space, paddingBottom: travel }]}
      onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
    >
      {!inline ? <ScrollEdge opacity={edge} /> : null}
      {leftSlot || backHref ? (
        <View style={[styles.back, { top: (BAR_HEIGHT - 44) / 2 }]}>
          {leftSlot ?? <AppBackButton fallbackHref={backHref} />}
        </View>
      ) : null}
      <Animated.Text
        pointerEvents="none"
        accessibilityRole="header"
        numberOfLines={1}
        maxFontSizeMultiplier={1.25}
        onLayout={(e) => setTitleWidth(e.nativeEvent.layout.width)}
        style={[styles.title, { maxWidth: rightSlot && !backHref ? "64%" : "89%" }, titleStyle]}
      >
        {title}
      </Animated.Text>
      {rightSlot ? <Animated.View style={[styles.action, actionStyle]}>{rightSlot}</Animated.View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", top: 0, left: 0, right: 0, justifyContent: "center" },
  title: {
    marginLeft: 16,
    alignSelf: "flex-start",
    fontSize: 34,
    lineHeight: 42,
    color: "#fafafa",
    fontFamily: "Manrope_800ExtraBold",
    letterSpacing: -1.05,
    textShadowColor: "rgba(0,0,0,0.85)",
    textShadowRadius: 7,
    textShadowOffset: { width: 0, height: 1 },
  },
  action: { position: "absolute", top: 0, height: BAR_HEIGHT, justifyContent: "center", right: 16 },
  back: { position: "absolute", left: 12 },
});

interface ScreenWrapperProps extends PropsWithChildren {
  className?: string;
  contentClassName?: string;
  edges?: ComponentProps<typeof SafeAreaView>["edges"];
  header?: Heading;
}

function NativeTitle({ title, leftSlot, rightSlot, backHref, inline }: Heading) {
  const router = useRouter();
  const fallback = backHref && !router.canGoBack() ? backHref : undefined;
  const options = useMemo(
    () => ({
      ...nativePageOptions,
      title,
      headerTransparent: !inline,
      headerLargeTitleEnabled: !inline,
      headerBlurEffect: inline ? undefined : nativePageOptions.headerBlurEffect,
      headerStyle: inline ? { backgroundColor: "#09090b" } : undefined,
      headerLeft: leftSlot ? () => leftSlot : fallback ? () => <AppBackButton fallbackHref={fallback} /> : undefined,
      headerRight: rightSlot ? () => rightSlot : undefined,
    }),
    [fallback, inline, leftSlot, rightSlot, title]
  );
  return <Stack.Screen options={options} />;
}

export function ScreenWrapper({ children, className, contentClassName, edges, header }: ScreenWrapperProps) {
  const { width, fontScale } = useWindowDimensions();
  const desktop = Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const nativeBar = header && Platform.OS === "ios";
  const offset = useSharedValue(0);
  const space = nativeBar
    ? 8
    : header?.inline
      ? 64
      : (header?.backHref ? 112 : 80) + Math.round(30 * (Math.min(1.25, fontScale) - 1));
  const page = header ? { header, desktop, offset, space } : null;
  return (
    <SafeAreaView
      className={`flex-1 bg-bg-base ${className ?? ""}`}
      edges={edges ?? (nativeBar ? [] : ["top"])}
    >
      <Page.Provider value={page}>
        <View className="flex-1">
          <View
            className={`flex-1 ${contentClassName ?? (header && !desktop ? "px-page-gutter" : "px-page-gutter pt-4")}`}
          >
            {children}
          </View>
          {nativeBar ? <NativeTitle {...header} /> : page && !desktop ? <FloatingTitle {...page} /> : null}
          {page && desktop && !header?.inline ? <DesktopTitle {...page} /> : null}
        </View>
      </Page.Provider>
    </SafeAreaView>
  );
}
