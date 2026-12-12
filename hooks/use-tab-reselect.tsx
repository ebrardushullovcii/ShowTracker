import { useFocusEffect } from "expo-router";
import { createContext, useCallback, useContext, useRef, type PropsWithChildren, type RefObject } from "react";

// Only the focused screen handles a repeat press. Switching tabs leaves each
// list's position alone. iOS already handles repeat presses in NativeTabs.
type Handler = () => void;
const ActiveTab = createContext<RefObject<Handler | null> | null>(null);

export function TabReselectProvider({ children }: PropsWithChildren) {
  const action = useRef<Handler | null>(null);
  return <ActiveTab.Provider value={action}>{children}</ActiveTab.Provider>;
}

export function useTabReselect() {
  const action = useContext(ActiveTab);
  return useCallback(() => action?.current?.(), [action]);
}

export function useOnTabReselect(handler: Handler) {
  const action = useContext(ActiveTab);
  useFocusEffect(useCallback(() => {
    if (!action) return;
    action.current = handler;
    return () => {
      if (action.current === handler) action.current = null;
    };
  }, [action, handler]));
}
