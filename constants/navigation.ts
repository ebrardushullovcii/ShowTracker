import { Platform } from "react-native";

/**
 * Where Profile opens. It is a tab everywhere except iPhone, whose tab bar has
 * no room for it: there it is a page over the tabs, reached from the avatar in
 * the top-right corner. Link to this rather than to "/profile".
 */
export const PROFILE_HREF = Platform.OS === "ios" ? "/account" : "/profile";

/** Midnight Pulse - desktop sidebar breakpoint */
export const DESKTOP_SIDEBAR_BREAKPOINT = 1024;

/** Sidebar width when expanded */
export const SIDEBAR_WIDTH_EXPANDED = 240;

/** Sidebar width when collapsed (icon rail with labels) */
export const SIDEBAR_WIDTH_COLLAPSED = 84;

/** Gap between sidebar and main content */
export const SIDEBAR_CONTENT_GAP = 0;

export function getMainContentWidth(
  windowWidth: number,
  isWeb: boolean,
  sidebarCollapsed: boolean
) {
  if (!isWeb || windowWidth < DESKTOP_SIDEBAR_BREAKPOINT) {
    return windowWidth;
  }
  const sidebarWidth = sidebarCollapsed
    ? SIDEBAR_WIDTH_COLLAPSED
    : SIDEBAR_WIDTH_EXPANDED;
  return Math.max(360, windowWidth - sidebarWidth - SIDEBAR_CONTENT_GAP);
}

/** Legacy aliases for gradual migration */
export const DESKTOP_TAB_RAIL_BREAKPOINT = DESKTOP_SIDEBAR_BREAKPOINT;
export const DESKTOP_TAB_RAIL_WIDTH = SIDEBAR_WIDTH_COLLAPSED;
export const DESKTOP_TAB_RAIL_GAP = SIDEBAR_CONTENT_GAP;

export function getTabContentWidth(windowWidth: number, isWeb: boolean) {
  return getMainContentWidth(windowWidth, isWeb, false);
}
