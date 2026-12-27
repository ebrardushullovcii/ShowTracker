import { createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, View, type ScrollViewProps } from "react-native";
import { Drawer } from "vaul";
import { useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { DialogBackdrop, TallDialog } from "@/components/DialogBackdrop";
import { SheetChrome, useSheetScroll } from "./SheetChrome";
import {
  SHEET_CORNER_RADIUS,
  SheetDepthContext,
  useSheetMetrics,
  type SheetProps,
  type SheetRouteFrameProps,
  type SheetSize,
} from "@/components/sheetLayout";

export { SHEET_CORNER_RADIUS } from "@/components/sheetLayout";
export type { SheetProps, SheetRouteFrameProps, SheetSize } from "@/components/sheetLayout";

// vaul already lets a scrolled element keep the drag until it reaches its top edge, and content in an
// iframe (the share composer) never reaches vaul, so `contentDraggable` needs no web handling.
export const SheetScrollView = forwardRef<ScrollView, ScrollViewProps>(function SheetScrollView(props, ref) {
  const { height, scrollY, content } = useSheetScroll(props);
  const scrollRef = useRef<ScrollView>(null);
  useImperativeHandle(ref, () => scrollRef.current as ScrollView);
  useEffect(() => {
    const node = scrollRef.current?.getScrollableNode() as HTMLElement | undefined;
    if (!node || !height) return;
    node.style.scrollPaddingTop = height + "px";
    // Wheel input over an interactive control doesn't reach its sibling scroller.
    const sheet = node.closest<HTMLElement>('[data-vaul-drawer], [aria-modal="true"]');
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || node.contains(event.target as Node) || event.defaultPrevented) return;
      const y = event.clientY - node.getBoundingClientRect().top;
      if (y < 0 || y >= height) return;
      event.preventDefault();
      node.scrollTop += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1);
    };
    sheet?.addEventListener("wheel", wheel, { passive: false });
    return () => sheet?.removeEventListener("wheel", wheel);
  }, [height]);
  return (
    <ScrollView
      ref={scrollRef}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={16}
      {...props}
      {...content}
      onScroll={(event) => {
        if (scrollY) scrollY.value = event.nativeEvent.contentOffset.y;
        props.onScroll?.(event);
      }}
    />
  );
});

const SheetDismissContext = createContext<(() => void) | null>(null);

/** Close action for buttons inside a sheet: animates the sheet out before `fallback` runs. */
export function useSheetDismiss(fallback: () => void) {
  return useContext(SheetDismissContext) ?? fallback;
}

/** vaul already leaves scrollable content alone, so the handle needs no extra gesture on web. */
export function SheetDragHandle({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

// vaul's close transition is 500ms.
const CLOSE_ANIMATION_MS = 500;

// Sheets sit below react-native-web's Modal layer so confirmation dialogs opened from a sheet stay on top.
// vaul portals every drawer straight into <body>, so a drawer opened from another one needs a higher layer.
const SHEET_Z_INDEX = 900;
const sheetLayer = (depth: number) => SHEET_Z_INDEX + depth * 2;

const srOnly: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

function Grabber({ closeLabel, compactTitle, onClose }: { closeLabel?: string; compactTitle?: ReactNode; onClose: () => void }) {
  const bar = <div aria-hidden style={{ zIndex: 1, width: 40, height: 5, borderRadius: 999, background: "rgba(255,255,255,0.25)" }} />;
  if (!closeLabel) {
    return <div style={{ display: "flex", justifyContent: "center", padding: "10px 0 4px", flexShrink: 0 }}>{bar}</div>;
  }
  return (
    <div style={{ position: "relative", zIndex: 1, height: 56, paddingTop: 6, boxSizing: "border-box", display: "flex", alignItems: "flex-start", justifyContent: "center", flexShrink: 0 }}>
      <View pointerEvents="none" className="absolute inset-x-0 bottom-0 top-2">{compactTitle}</View>
      {bar}
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        style={{
          position: "absolute",
          right: 12, top: 10,
          width: 44,
          height: 44,
          borderRadius: 999,
          border: "none",
          background: "transparent",
          cursor: "pointer",
          padding: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

type MobileDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  label: string;
  size: SheetSize;
  dismissible: boolean;
  background: string;
  compactTitle?: ReactNode;
  closeLabel?: string;
  /** Route content already pads its own bottom safe area. */
  padBottom?: boolean;
  hidden?: boolean;
  children: ReactNode;
};

function MobileDrawer({
  open,
  onOpenChange,
  onClosed,
  label,
  size,
  dismissible,
  background,
  closeLabel,
  compactTitle,
  padBottom = true,
  hidden = false,
  children,
}: MobileDrawerProps) {
  const { maxHeight, insets, depth } = useSheetMetrics();
  const layer = sheetLayer(depth);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const wasOpen = useRef(open);
  const layerRef = useRef(layer);
  layerRef.current = layer;
  const requestClose = () => {
    if (dismissible) onOpenChange(false);
  };

  // vaul does not report the end of its close animation in non-modal mode, so wait it out.
  // vaul also drops the backdrop as soon as closing starts, so a blocker catches taps until the
  // close finishes; otherwise a tap could open another show that this route's close then dismisses.
  useEffect(() => {
    if (wasOpen.current && !open) {
      wasOpen.current = open;
      const blocker = document.createElement("div");
      blocker.setAttribute("aria-hidden", "true");
      Object.assign(blocker.style, { position: "fixed", inset: "0", zIndex: String(layerRef.current) });
      document.body.appendChild(blocker);
      const timer = setTimeout(() => {
        blocker.remove();
        onClosedRef.current?.();
      }, CLOSE_ANIMATION_MS);
      return () => {
        clearTimeout(timer);
        blocker.remove();
      };
    }
    wasOpen.current = open;
  }, [open]);

  return (
    <Drawer.Root
      open={open}
      onOpenChange={onOpenChange}
      // A hidden drawer sits under another screen and must not react to Escape or drags meant for it.
      dismissible={dismissible && !hidden}
      // Non-modal keeps react-native-web dialogs opened from inside the sheet clickable.
      modal={false}
      repositionInputs={false}
    >
      <Drawer.Portal>
        <div
          aria-hidden
          onClick={requestClose}
          style={{
            display: hidden ? "none" : undefined,
            position: "fixed",
            inset: 0,
            zIndex: layer,
            background: "rgba(0,0,0,0.45)",
            // Swiping the dimmed page must not scroll the page behind it.
            touchAction: "none",
            overscrollBehavior: "contain",
            opacity: open ? 1 : 0,
            transition: "opacity 300ms cubic-bezier(0.32, 0.72, 0, 1)",
            pointerEvents: open ? "auto" : "none",
          }}
        />
        <Drawer.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (hidden) event.preventDefault();
          }}
          style={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: layer + 1,
            // vaul leaves closed content clickable while it slides away.
            pointerEvents: open && !hidden ? "auto" : "none",
            visibility: hidden ? "hidden" : undefined,
            display: "flex",
            flexDirection: "column",
            // The app's global `body > div { min-height: 100% }` would otherwise stretch the portal.
            minHeight: 0,
            height: size === "tall" ? maxHeight : "auto",
            maxHeight,
            paddingBottom: padBottom ? insets.bottom : 0,
            background,
            borderTopLeftRadius: SHEET_CORNER_RADIUS,
            borderTopRightRadius: SHEET_CORNER_RADIUS,
            borderTop: "1px solid rgba(255,255,255,0.12)",
            overflow: "hidden",
            outline: "none",
          }}
        >
          <Drawer.Title style={srOnly}>{label}</Drawer.Title>
          <SheetChrome
            surface={background}
            route={!!closeLabel}
            grabber={<Grabber compactTitle={compactTitle} closeLabel={closeLabel} onClose={requestClose} />}
          >
            <div style={{ position: "relative", display: "flex", flexDirection: "column", flexGrow: size === "tall" ? 1 : 0, flexShrink: 1, minHeight: 0 }}>
              <SheetDepthContext.Provider value={depth + 1}>
                <SheetDismissContext.Provider value={requestClose}>{children}</SheetDismissContext.Provider>
              </SheetDepthContext.Provider>
            </div>
          </SheetChrome>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

function CloseIcon() {
  return (
    <View className="h-10 w-10 items-center justify-center rounded-full" style={{
      backgroundColor: "rgba(9,9,11,0.55)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)",
    }}>
      <Ionicons name="close" size={22} color="#e4e4e7" />
    </View>
  );
}

/** Corner close button for the centered desktop dialog, which has no grabber row. */
function DesktopCloseButton({ label, onPress, side = "right" }: { label: string; onPress: () => void; side?: "left" | "right" }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className={`absolute ${side === "left" ? "left-4" : "right-3"} top-1.5 z-10 h-11 w-11 items-center justify-center rounded-full hover:bg-zinc-700 active:opacity-80`}
    >
      <CloseIcon />
    </Pressable>
  );
}

export function Sheet({
  visible,
  onClose,
  label,
  size = "auto",
  dismissible = true,
  avoidKeyboard = false,
  maxWidth = 512,
  closeLabel,
  onDismiss,
  surface = "raised",
  children,
}: SheetProps) {
  const { isDesktop } = useSheetMetrics();
  // Parents often clear the data behind a sheet as they close it; keep the last content while it slides away.
  const lastChildren = useRef(children);
  if (visible) lastChildren.current = children;
  const closeIfDismissible = () => {
    if (dismissible) onClose();
  };

  if (isDesktop) {
    return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (dismissible) onClose();
        }}
        onDismiss={onDismiss}
      >
        <DialogBackdrop avoidKeyboard={avoidKeyboard}>
          <Pressable
            className="absolute inset-0"
            accessible={false}
            focusable={false}
            onPress={closeIfDismissible}
          />
          <View
            accessibilityViewIsModal
            aria-modal
            accessibilityLabel={label}
            className="dialog-panel"
            style={{ maxWidth, height: size === "tall" ? "85%" : undefined, ...(surface === "base" ? { backgroundColor: "#09090b" } : {}) }}
          >
            <SheetChrome
              desktop
              route={!!closeLabel}
              surface={surface === "base" ? "#09090b" : "#18181b"}
              grabber={closeLabel ? <DesktopCloseButton label={closeLabel} onPress={closeIfDismissible} /> : <View className="h-3" />}
            >
              <SheetDismissContext.Provider value={closeIfDismissible}>{children}</SheetDismissContext.Provider>
            </SheetChrome>
          </View>
        </DialogBackdrop>
      </Modal>
    );
  }

  return (
    <MobileDrawer
      open={visible}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onClosed={onDismiss}
      label={label}
      size={size}
      dismissible={dismissible}
      background={surface === "base" ? "#09090b" : "#18181b"}
      closeLabel={closeLabel}
    >
      {visible ? children : lastChildren.current}
    </MobileDrawer>
  );
}

function useRouteFocused() {
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}

export function SheetRouteFrame({ children, compactTitle, onClose, label, maxWidth = 1024, alignEnd, closeLabel, desktopCloseSide }: SheetRouteFrameProps) {
  const { isDesktop } = useSheetMetrics();
  const [open, setOpen] = useState(true);
  const focused = useRouteFocused();

  if (isDesktop) {
    return (
      <TallDialog onClose={onClose} alignEnd={alignEnd} maxWidth={maxWidth}>
        <SheetChrome
          desktop
          route={!!closeLabel}
          surface="#09090b"
          grabber={closeLabel ? (
            <>
              <View pointerEvents="none" className="absolute inset-0">{compactTitle}</View>
              <DesktopCloseButton label={closeLabel} side={desktopCloseSide} onPress={onClose} />
            </>
          ) : null}
        >
          {children}
        </SheetChrome>
      </TallDialog>
    );
  }

  return (
    <MobileDrawer
      open={open}
      onOpenChange={setOpen}
      onClosed={onClose}
      // The drawer portals into <body>, outside the stack that hides unfocused routes, so it hides
      // itself while another screen is on top. It stays mounted so its content and scroll survive.
      hidden={!focused}
      label={label}
      size="tall"
      dismissible
      background="#09090b"
      closeLabel={closeLabel}
      compactTitle={compactTitle}
      padBottom={false}
    >
      {children}
    </MobileDrawer>
  );
}
