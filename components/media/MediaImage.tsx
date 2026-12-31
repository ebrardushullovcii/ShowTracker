import { Ionicons } from "@expo/vector-icons";
import { useCallback, useState } from "react";
import { Image, StyleSheet, Text, View, type ImageResizeMode, type ImageStyle, type StyleProp } from "react-native";

/** Whether a picture could not be loaded, and another go at it. */
export function useImageRetry() {
  const [attempt, setAttempt] = useState(0);
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const fail = useCallback(() => setFailedAt(attempt), [attempt]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return { attempt, failed: failedAt === attempt, fail, retry };
}

type Loaded = { nativeEvent?: { source?: { width?: number }; target?: { naturalWidth?: number } } };

/** YouTube answers for a missing thumbnail with a small grey picture, which a browser takes for the real one. */
const PLACEHOLDER_WIDTH = 120;

/** A picture that goes on to the next address when one does not work, and says when none does. Give it `attempt` as its key. */
export function MediaImage({
  urls,
  resizeMode,
  style,
  onFail,
}: {
  urls: string[];
  resizeMode: ImageResizeMode;
  style: StyleProp<ImageStyle>;
  onFail: () => void;
}) {
  const [at, setAt] = useState(0);
  const last = at >= urls.length - 1;
  const next = useCallback(() => {
    if (last) onFail();
    else setAt((now) => now + 1);
  }, [last, onFail]);
  const check = useCallback(
    (event: unknown) => {
      if (last) return;
      const { source, target } = (event as Loaded).nativeEvent ?? {};
      const width = source?.width ?? target?.naturalWidth;
      if (width && width <= PLACEHOLDER_WIDTH) next();
    },
    [last, next]
  );
  return <Image accessible={false} source={{ uri: urls[at] }} resizeMode={resizeMode} fadeDuration={0} onError={next} onLoad={check} style={style} />;
}

export function ImageTrouble({ small }: { small?: boolean }) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} className="items-center justify-center gap-1.5 bg-bg-surface">
      <Ionicons name="refresh" size={small ? 18 : 22} color="#a1a1aa" />
      <Text maxFontSizeMultiplier={1.4} className="text-xs font-label text-zinc-400">Tap to retry</Text>
    </View>
  );
}
