import { Ionicons } from "@expo/vector-icons";
import Animated, { useAnimatedStyle, useReducedMotion, withSpring } from "react-native-reanimated";

export function DisclosureChevron({ expanded }: { expanded: boolean }) {
  const reduce = useReducedMotion();
  const rotation = useAnimatedStyle(() => {
    const angle = expanded ? "180deg" : "0deg";
    const current = reduce ? angle : withSpring(angle, { mass: 0.55, stiffness: 320, damping: 22 });
    return { transform: [{ rotate: current }] };
  });
  return (
    <Animated.View style={rotation} aria-hidden>
      <Ionicons name="chevron-down" size={19} color="#a1a1aa" />
    </Animated.View>
  );
}
