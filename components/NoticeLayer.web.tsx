import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** Above the drawers, which lie in <body> from 900 on, and above react-native-web's Modal at 9999. */
const NOTICE_Z_INDEX = 10_000;

export function NoticeLayer({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(
    // No height of its own, so it never takes a click meant for the page.
    <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, height: 0, minHeight: 0, zIndex: NOTICE_Z_INDEX }}>
      {children}
    </div>,
    document.body
  );
}
