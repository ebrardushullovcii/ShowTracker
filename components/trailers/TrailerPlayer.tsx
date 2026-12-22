import { memo, useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import {
  PLAYER_ERROR_UNREACHABLE,
  TRAILER_PLAYER_ORIGIN,
  buildTrailerPlayerDocument,
  parseTrailerPlayerMessage,
  trailerPlayerCommandScript,
  type TrailerPlayerCommand,
  type TrailerPlayerMessage,
} from "@/lib/trailers/player-document";

export type TrailerPlayerProps = {
  videoKey: string;
  playing: boolean;
  muted: boolean;
  captionsWithSound?: boolean;
  /** Moves the trailer to a point. A new object is a new request. */
  seek?: { seconds: number } | null;
  onMessage: (message: TrailerPlayerMessage) => void;
};

// iOS and Android: YouTube's player in a web view that is part of the page.
// The web view never receives touches (the feed owns every swipe and tap) and
// never navigates: it shows the player page and nothing else.
export const TrailerPlayer = memo(function TrailerPlayer({ videoKey, playing, muted, captionsWithSound, seek, onMessage }: TrailerPlayerProps) {
  const webView = useRef<WebView>(null);
  const wanted = useRef({ playing, muted });
  wanted.current = { playing, muted };
  const build = () =>
    buildTrailerPlayerDocument({ videoKey, captionsWithSound, origin: TRAILER_PLAYER_ORIGIN, ...wanted.current });
  // The page starts in the state wanted when it is built. Later changes are orders.
  const [page, setPage] = useState(() => ({ html: build(), generation: 0 }));

  const order = useCallback((command: TrailerPlayerCommand) => {
    webView.current?.injectJavaScript(trailerPlayerCommandScript(command));
  }, []);
  const sync = useCallback(() => {
    order(wanted.current.muted ? "mute" : "unmute");
    order(wanted.current.playing ? "play" : "pause");
  }, [order]);

  useEffect(() => {
    order(muted ? "mute" : "unmute");
  }, [muted, order]);
  useEffect(() => {
    order(playing ? "play" : "pause");
  }, [order, playing]);
  useEffect(() => {
    if (seek) order(`seek:${seek.seconds}`);
  }, [order, seek]);

  const handleMessage = (event: WebViewMessageEvent) => {
    const message = parseTrailerPlayerMessage(event.nativeEvent.data);
    if (!message) return;
    // An order sent while the page was still loading had nowhere to land.
    if (message.type === "boot" || message.type === "ready") sync();
    onMessage(message);
  };

  // The system can discard a web view's process to reclaim memory, which
  // leaves a blank view. Build the page again in the state wanted now.
  const rebuild = () => setPage((current) => ({ html: build(), generation: current.generation + 1 }));

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <WebView
        key={page.generation}
        ref={webView}
        source={{ html: page.html, baseUrl: `${TRAILER_PLAYER_ORIGIN}/` }}
        originWhitelist={["*"]}
        onMessage={handleMessage}
        onShouldStartLoadWithRequest={(request) =>
          // The player frame inside the page loads freely. The page itself may not go anywhere else.
          request.isTopFrame === false ||
          request.url.startsWith("https://www.youtube.com/embed/") ||
          request.url === "about:blank" ||
          request.url === "about:srcdoc" ||
          request.url === `${TRAILER_PLAYER_ORIGIN}/`
        }
        onError={() => onMessage({ type: "error", code: PLAYER_ERROR_UNREACHABLE })}
        onContentProcessDidTerminate={rebuild}
        onRenderProcessGone={rebuild}
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        allowsFullscreenVideo={false}
        allowsPictureInPictureMediaPlayback={false}
        allowsLinkPreview={false}
        javaScriptEnabled
        domStorageEnabled
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        dataDetectorTypes="none"
        textInteractionEnabled={false}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        style={styles.webView}
        containerStyle={styles.webView}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  webView: { flex: 1, backgroundColor: "#000" },
});
