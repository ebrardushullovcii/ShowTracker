import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/** How much of the screen the iPhone keyboard covers. Elsewhere the window itself gets smaller, so 0. */
export function useKeyboardHeight() {
  const [height, setHeight] = useState(() => (Platform.OS === "ios" ? (Keyboard.metrics()?.height ?? 0) : 0));
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const shown = Keyboard.addListener("keyboardWillShow", (event) => setHeight(event.endCoordinates.height));
    const gone = Keyboard.addListener("keyboardWillHide", () => setHeight(0));
    return () => {
      shown.remove();
      gone.remove();
    };
  }, []);
  return height;
}
