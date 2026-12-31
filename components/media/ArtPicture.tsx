import { useCallback, useState } from "react";
import { Image, Pressable, StyleSheet, View } from "react-native";
import { ImageTrouble, useImageRetry } from "@/components/media/MediaImage";
import { gridUrl, viewerUrl } from "@/lib/media/select";
import type { ArtImage } from "@/lib/media/types";

type Props = { item: ArtImage; width: number; height: number; desktop: boolean; active: boolean };

/**
 * A picture at the size it is shown, sharp as soon as it can be: a smaller one
 * stays under it until then. On a desktop the one being looked at comes in full.
 */
export function ArtPicture({ item, width, height, desktop, active }: Props) {
  const { attempt, failed, fail, retry } = useImageRetry();
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const original = desktop && active;
  const under = original ? viewerUrl(item) : gridUrl(item, desktop);
  const sharp = viewerUrl(item, original);
  const resizeMode = item.kind === "logo" ? "contain" : "cover";
  const handleLoad = useCallback(() => setLoaded(sharp), [sharp]);
  const handleBroken = useCallback(() => setBroken(sharp), [sharp]);
  const layered = under !== sharp;
  const lost = failed && loaded !== sharp && (!layered || broken === sharp);
  return (
    <View style={{ width, height }}>
      {!layered || sharp !== loaded ? (
        <Image
          key={`under:${attempt}`}
          accessible={false}
          source={{ uri: under }}
          onError={fail}
          resizeMode={resizeMode}
          fadeDuration={0}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {layered ? (
        <Image
          key={`sharp:${attempt}`}
          accessible={false}
          source={{ uri: sharp }}
          onLoad={handleLoad}
          onError={handleBroken}
          resizeMode={resizeMode}
          fadeDuration={0}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {lost ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Try loading the image again"
          onPress={() => {
            setBroken(undefined);
            retry();
          }}
          style={StyleSheet.absoluteFill}
        >
          <ImageTrouble />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Logos are drawn for all sorts of backgrounds. On this grey black stands out 4.3 to 1 and white 4.8. */
export const LOGO_GREY = "#71717a";

export function LogoCard(props: Props) {
  const { width, height } = props;
  return (
    <View style={[styles.card, { width, height }]}>
      <ArtPicture {...props} width={width * 0.8} height={height * 0.68} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderRadius: 20,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    backgroundColor: LOGO_GREY,
  },
});
