import { Stack, useNavigation, useRouter, type Href } from "expo-router";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { LinearGradient } from "expo-linear-gradient";
import { HeaderHeightContext } from "@react-navigation/elements";
import type { NativeStackHeaderItemButton, NativeStackNavigationOptions } from "@react-navigation/native-stack";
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
  Text,
  View,
  useWindowDimensions,
  type ScrollViewProps,
  type ViewProps,
} from "react-native";
import Animated, {
  measure,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useScrollOffset,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBackButton } from "@/components/AppBackButton";
import { CompactTitle } from "@/components/DetailTitle";
import { PageIntro, type PageIntroProps } from "@/components/PageIntro";
import { ProfileAvatarButton } from "@/components/ProfileAvatarButton";
import { ScrollEdge, TITLE_BAR_HEIGHT as BAR_HEIGHT } from "@/components/ScrollEdge";
import { glass, nativeInlineOptions, nativePageOptions } from "@/components/TabStack";
import { useOnTabReselect } from "@/hooks/use-tab-reselect";
import { DESKTOP_SIDEBAR_BREAKPOINT } from "@/constants/navigation";

type Heading = PageIntroProps & {
  backHref?: Href;
  inline?: boolean;
  iosAction?: NativeStackHeaderItemButton;
  showBrandMark?: boolean;
};
type PageContext = {
  header: Heading;
  desktop: boolean;
  offset: SharedValue<number>;
  space: number;
  insetContent: boolean;
  onScrollMount: () => void;
};
const Page = createContext<PageContext | null>(null);
const ios = Platform.OS === "ios";
const gutter = 16;
const TitleMaterial = ios && requireOptionalNativeModule("ShowTrackerTitleMaterial")
  ? requireNativeView<ViewProps>("ShowTrackerTitleMaterial")
  : null;

// Full-width native scroll views let UIKit feather to the edges. The posters
// still use the same inner width that the padded container measures elsewhere.
export function pageGridWidth(width: number) {
  return Math.max(0, width - (ios ? gutter * 2 : 0));
}

export function usePageTopOffset() {
  const height = useContext(HeaderHeightContext);
  return ios ? -(height ?? 0) : 0;
}

// The artwork starts behind the navigation bar. A pull moves its centre up
// by half the extra height, keeping its top fixed and bottom on the panel.
export function PageBanner({ children, height }: PropsWithChildren<{ height: number }>) {
  const page = useContext(Page);
  const offset = page?.offset;
  const rest = usePageTopOffset();
  const fullHeight = height - rest;
  const stretch = useAnimatedStyle(() => {
    const pull = ios && offset ? Math.max(0, rest - offset.value) : 0;
    return { transform: [{ translateY: -pull / 2 }, { scale: 1 + pull / fullHeight }] };
  });
  if (page?.desktop) return <View className="h-[284px] overflow-hidden bg-[#23171b]">{children}</View>;
  return (
    <Animated.View style={[{ marginTop: rest, height: fullHeight }, stretch]}>
      {children}
    </Animated.View>
  );
}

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

// Fade a whole line before the glass catches its first few pixels. Use the
// actual position so that a wrapped feature title fades at the right point.
export function FadeUnderTitle({ children }: PropsWithChildren) {
  const offset = useContext(Page)?.offset;
  const rest = usePageTopOffset();
  const ref = useAnimatedRef<View>();
  const { height } = useWindowDimensions();
  const fade = useAnimatedStyle(() => {
    if (!ios || !offset || offset.value <= rest) return { opacity: 1 };
    // Both labels live in the first viewport of the Discover header.
    if (offset.value > height) return { opacity: 0 };
    const frame = measure(ref);
    if (!frame) return { opacity: 1 };
    return { opacity: Math.min(1, Math.max(0, (frame.pageY + rest + 8) / 30)) };
  });
  if (!ios) return <>{children}</>;
  return <Animated.View ref={ref} style={fade}>{children}</Animated.View>;
}

// Observe the actual scroller without replacing FlashList's pagination listener.
export const PageScrollView = forwardRef<ScrollView, ScrollViewProps>(function PageScrollView(props, ref) {
  const page = useContext(Page);
  const scrollRef = useAnimatedRef<ScrollView>();
  const offset = page?.offset;
  const attached = useRef<ScrollView | null>(null);
  const track = !!offset;
  const onScrollMount = page?.onScrollMount;
  const restOffset = usePageTopOffset();
  useEffect(() => { onScrollMount?.(); }, [onScrollMount]);
  const reduce = useReducedMotion();
  useOnTabReselect(useCallback(() => {
    attached.current?.scrollTo({ y: restOffset, animated: !reduce });
  }, [reduce, restOffset]));
  useScrollOffset(track ? scrollRef : null, offset);
  // The monthly calendar takes over from the watchlist with a fixed heading.
  useEffect(() => {
    if (page?.desktop && offset) return () => { offset.value = 0; };
  }, [page?.desktop, offset]);
  const attach = useCallback(
    (node: ScrollView | null) => {
      if (node && track && node !== attached.current) {
        attached.current = node;
        offset.value = restOffset;
        scrollRef(node);
      }
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [offset, ref, restOffset, scrollRef, track]
  );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior={ios ? "always" : "automatic"}
      // The top is above zero, behind the toolbar. React Native only knows its
      // own insets, not UIKit's, and would stop a jump to the top at zero.
      scrollToOverflowEnabled={ios}
      scrollEventThrottle={16}
      {...props}
      contentContainerStyle={[page?.insetContent && { paddingHorizontal: gutter }, props.contentContainerStyle]}
      ref={attach}
    />
  );
});

export const pageListProps = { renderScrollComponent: PageScrollView, scrollEventThrottle: 16 };

function DesktopTitle({ header, offset }: PageContext) {
  const threshold = header.eyebrow ? 72 : 52;
  const fade = useDerivedValue(() => Math.max(0, Math.min(1, (offset.value - threshold) / 32)));
  return (
    <View pointerEvents="none" style={[styles.bar, { height: BAR_HEIGHT }]}>
      <CompactTitle title={header.title} opacity={fade} floating />
    </View>
  );
}

// Keep the mark out of the measured word so the compact title centres by
// itself. The icon's transparent padding puts the red ink at the 16pt gutter.
const markSpace = 41;
const wordmarkSize = 30;
// UIKit centres its buttons in the top 44 points of the toolbar, which is ten
// points taller than that since iOS 26. The label shares their line.
const buttonRow = 44;
function MobileLabel({ header, progress }: { header: Heading; progress: SharedValue<number> }) {
  const fade = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - progress.value * 2) }));
  return (
    <>
      {header.showBrandMark ? (
        <Animated.Image
          accessible={false}
          aria-hidden
          source={require("../assets/showtracker-mark.png")}
          resizeMode="contain"
          fadeDuration={0}
          style={[styles.mark, fade]}
        />
      ) : null}
      <Text
        accessibilityRole="header"
        accessibilityLabel={header.title}
        numberOfLines={1}
        maxFontSizeMultiplier={ios ? 1.15 : 1.25}
        style={[styles.title, header.showBrandMark && { fontSize: wordmarkSize }]}
      >
        {header.showBrandMark ? "ShowTracker" : header.title}
      </Text>
    </>
  );
}

function labelTransform(width: number, labelWidth: number, branded: boolean, t: number) {
  "worklet";
  const start = branded ? markSpace : 0;
  const end = (width - labelWidth) / 2 - gutter;
  const compactScale = branded ? 17 / wordmarkSize : 0.5;
  return [{ translateX: start + (end - start) * t }, { scale: 1 - (1 - compactScale) * t }];
}

function FloatingTitle({ header, offset, space }: PageContext) {
  const { leftSlot, rightSlot, backHref, inline } = header;
  const branded = !!header.showBrandMark;
  const reduce = useReducedMotion();
  const [barWidth, setBarWidth] = useState(0);
  const [titleWidth, setTitleWidth] = useState(0);
  const travel = space - BAR_HEIGHT;
  const titleStyle = useAnimatedStyle(() => {
    const p = inline ? 1 : Math.max(0, Math.min(1, offset.value / travel));
    const t = reduce ? (p >= 0.5 ? 1 : 0) : p;
    return {
      transform: [
        { translateY: (1 - t) * (travel - 8) },
        ...labelTransform(barWidth, titleWidth, branded, t),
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
      <Animated.View
        pointerEvents="none"
        onLayout={(e) => setTitleWidth(e.nativeEvent.layout.width)}
        style={[styles.label, { maxWidth: rightSlot && !backHref ? "64%" : "89%" }, titleStyle]}
      >
        <MobileLabel header={header} progress={edge} />
      </Animated.View>
      {rightSlot ? <Animated.View style={[styles.action, actionStyle]}>{rightSlot}</Animated.View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", top: 0, left: 0, right: 0, justifyContent: "center" },
  label: { marginLeft: gutter, alignSelf: "flex-start" },
  mark: { position: "absolute", left: -markSpace - 4, top: "50%", marginTop: -12, width: 39, height: 26 },
  title: {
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

function EmptyTitle() {
  return <View />;
}

// A single label moves between the two positions. Keeping it outside UIKit's
// left button means it can reach the center without getting clipped or asking
// UIKit to reserve space for a second (invisible) title.
function NativeBarTitle({ header, offset }: Pick<PageContext, "header" | "offset">) {
  const branded = !!header.showBrandMark;
  const reduce = useReducedMotion();
  const [labelWidth, setLabelWidth] = useState(0);
  const { width } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  const toolbarBottom = -usePageTopOffset();
  const height = Math.max(44, Math.min(58, toolbarBottom - top));
  const progress = useDerivedValue(() => Math.min(1, Math.max(0, offset.value / 52)));
  const transition = useAnimatedStyle(() => {
    const p = progress.value;
    const t = reduce ? (p >= 0.5 ? 1 : 0) : p * p * (3 - 2 * p);
    return { transform: labelTransform(width, labelWidth, branded, t) };
  });
  const barTop = Math.max(top, toolbarBottom - height);
  // Start feathering just above the title's centre. Leave artwork below
  // the bar unfiltered apart from a short, soft transition.
  const edgeHeight = barTop + height + 32;
  // Moving the feather keeps the banner clear at rest. Opacity on a parent
  // of UIVisualEffectView would interrupt live background sampling.
  const edge = useAnimatedStyle(() => {
    const p = Math.min(1, offset.value / 36);
    const visible = reduce ? (p >= 0.5 ? 1 : 0) : 1 - (1 - p) ** 2;
    return { transform: [{ translateY: (visible - 1) * edgeHeight }] };
  });
  return (
    <View pointerEvents="none" style={[styles.bar, { top: barTop, height: buttonRow }]}>
      <Animated.View style={[styles.bar, { top: -barTop, height: edgeHeight }, edge]}>
        {TitleMaterial ? <TitleMaterial style={StyleSheet.absoluteFill} /> : (
          <LinearGradient
            style={StyleSheet.absoluteFill}
            colors={["#09090bed", "#09090be0", "#09090b00"]}
            locations={[0, 0.61, 1]}
          />
        )}
      </Animated.View>
      <Animated.View
        onLayout={(event) => setLabelWidth(event.nativeEvent.layout.width)}
        // Centres the capitals on the buttons. In their own line they sit a point
        // too high at the title's size and a point too low at the wordmark's.
        style={[styles.label, { maxWidth: "72%", top: branded ? -1 : 1 }, transition]}
      >
        <MobileLabel header={header} progress={progress} />
      </Animated.View>
    </View>
  );
}

function tabAction(item: NativeStackHeaderItemButton): NativeStackHeaderItemButton {
  // UIKit dims the symbol on a plain disabled item. Prominent items only dim the fill.
  if (!glass || item.disabled) return item;
  return { variant: "prominent", tintColor: "#26262a", ...item };
}

function NativeTitle({ header, offset }: PageContext) {
  const { title, leftSlot, rightSlot, backHref, inline, iosAction } = header;
  const router = useRouter();
  const fallback = backHref && !router.canGoBack() ? backHref : undefined;
  const restOffset = usePageTopOffset();
  const distance = useDerivedValue(() => Math.max(0, offset.value - restOffset));
  const collapsing = !inline && !backHref && !leftSlot;
  // The top-level tab screens carry the way into Profile, which has no tab on
  // iPhone. It sits at the far right, after any action the screen has. Ask the
  // navigator rather than the URL, which changes as soon as Profile or a title
  // opens on top and would pull the button out of a toolbar still in view.
  const navigation = useNavigation();
  const profile = collapsing && navigation.getParent()?.getState()?.type === "tab";
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...(inline ? nativeInlineOptions : nativePageOptions),
      title,
      headerBlurEffect: inline || collapsing ? undefined : nativePageOptions.headerBlurEffect,
      headerTitle: collapsing ? EmptyTitle : undefined,
      unstable_headerLeftItems: leftSlot || fallback
        ? () => [{ type: "custom", hidesSharedBackground: true, element: <>{leftSlot ?? <AppBackButton fallbackHref={fallback} />}</> }]
        : undefined,
      unstable_headerRightItems: iosAction || profile
        ? () => [
            ...(iosAction ? [collapsing ? tabAction(iosAction) : iosAction] : []),
            ...(profile ? [{ type: "custom" as const, hidesSharedBackground: true, element: <ProfileAvatarButton /> }] : []),
          ]
        : rightSlot ? () => [{ type: "custom", hidesSharedBackground: true, element: <>{rightSlot}</> }] : undefined,
    }),
    [collapsing, fallback, inline, iosAction, leftSlot, profile, rightSlot, title]
  );
  return (
    <>
      <Stack.Screen options={options} />
      {collapsing ? <NativeBarTitle header={header} offset={distance} /> : null}
    </>
  );
}

export function ScreenWrapper({ children, className, contentClassName, edges, header }: ScreenWrapperProps) {
  const { width, fontScale } = useWindowDimensions();
  const desktop = Platform.OS === "web" && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const nativeBar = header && Platform.OS === "ios";
  const restOffset = usePageTopOffset();
  const offset = useSharedValue(restOffset);
  // UIKit reports the toolbar's real height just after the first render. A page
  // that has not scrolled moves with it, or its title starts out part collapsed.
  const lastRest = useRef(restOffset);
  useEffect(() => {
    if (offset.value === lastRest.current) offset.value = restOffset;
    lastRest.current = restOffset;
  }, [offset, restOffset]);
  const navigation = useNavigation();
  const flipped = useRef(false);
  const onScrollMount = useCallback(() => {
    if (!glass) return;
    // Force UIKit to apply the soft edge to a newly mounted scroller. The
    // horizontal edge is unused, so changing it cannot affect vertical motion.
    flipped.current = !flipped.current;
    navigation.setOptions({
      scrollEdgeEffects: { ...nativePageOptions.scrollEdgeEffects, left: flipped.current ? "soft" : "automatic" },
    });
  }, [navigation]);
  const space = nativeBar
    ? 8
    : header?.inline
      ? 64
      : (header?.backHref ? 112 : 80) + Math.round(30 * (Math.min(1.25, fontScale) - 1));
  const insetContent = !!nativeBar && !header.inline && !contentClassName;
  const page = header ? { header, desktop, offset, space, insetContent, onScrollMount } : null;
  return (
    <SafeAreaView
      className={`flex-1 bg-bg-base ${className ?? ""}`}
      edges={edges ?? (nativeBar ? [] : ["top"])}
    >
      <Page.Provider value={page}>
        <View className="flex-1">
          <View
            className={`flex-1 ${contentClassName ?? (insetContent ? "" : header && !desktop ? "px-page-gutter" : "px-page-gutter pt-4")}`}
          >
            {children}
          </View>
          {nativeBar && page ? <NativeTitle {...page} /> : page && !desktop ? <FloatingTitle {...page} /> : null}
          {page && desktop && !header?.inline ? <DesktopTitle {...page} /> : null}
        </View>
      </Page.Provider>
    </SafeAreaView>
  );
}
