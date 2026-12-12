import type { KeyboardEvent } from "react";
import { Platform } from "react-native";

// React Native Web handles Enter on Pressable, but only handles Space on
// buttons. Let tabs, radios, switches and checkboxes follow the same press path.
export const selectionKeys = Platform.OS === "web" ? {
  onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const control = event.currentTarget;
    if (event.key !== " " || event.defaultPrevented || control.tagName === "BUTTON" || event.target !== control) return;
    event.preventDefault();
    if (!event.repeat && control.getAttribute("aria-disabled") !== "true") control.click();
  },
} : {};
