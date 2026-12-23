import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { usePlayerOrders } from "@/components/trailers/use-player-orders";
import { HIDE_PLAYER_BUTTONS, barePlayerScript } from "@/lib/trailers/bare-player";
import { brokenPlayerScript } from "@/lib/trailers/broken-player";
import {
  PLAYER_ERROR_UNREACHABLE,
  TRAILER_PLAYER_ORIGIN,
  buildTrailerPlayerDocument,
  parseTrailerPlayerMessage,
  trailerPlayerCommandScript,
  type TrailerPlayerCommand,
} from "@/lib/trailers/player-document";
import type { PlayerRequest } from "@/lib/trailers/stage";

export type TrailerPlayerProps = PlayerRequest & {
  muted: boolean;
  /** Web only: the viewer may press YouTube's own buttons. */
  touchable?: boolean;
  /** Apps only: the system ended this player to get its memory back. It is built again by itself. */
  onEnded?: () => void;
};

/**
 * Nothing of YouTube's lies on the picture, so a page may leave it uncovered while
 * paused and draw on it. Only iOS can reach into the frame YouTube's player runs in.
 */
export const PICTURE_IS_BARE = HIDE_PLAYER_BUTTONS && Platform.OS === "ios";
const FRAME_SCRIPTS = brokenPlayerScript + (PICTURE_IS_BARE ? barePlayerScript : "");

// iOS and Android: YouTube's player in a web view that is part of the page.
// The web view never receives touches (the feed owns every swipe and tap) and
// never navigates: it shows the player page and nothing else.
export const TrailerPlayer = memo(function TrailerPlayer(props: TrailerPlayerProps) {
  const { attempt, videoKey, onMessage, onEnded } = props;
  const webView = useRef<WebView>(null);
  const missing = useRef(false);
  const order = useCallback((command: TrailerPlayerCommand) => {
    // The page itself did not load, so nobody is there to take the next video.
    if (missing.current && typeof command === "object") rebuildRef.current();
    else webView.current?.injectJavaScript(trailerPlayerCommandScript(command));
  }, []);
  const { wanted, receive } = usePlayerOrders(props, order);

  // The page starts in the state wanted when it is built. Later changes are orders.
  const build = useCallback(() => buildTrailerPlayerDocument({ ...wanted(), origin: TRAILER_PLAYER_ORIGIN }), [wanted]);
  const [page, setPage] = useState(() => ({ html: build(), generation: 0 }));
  const rebuild = useCallback(() => {
    missing.current = false;
    setPage((current) => ({ html: build(), generation: current.generation + 1 }));
  }, [build]);
  const rebuildRef = useRef(rebuild);
  rebuildRef.current = rebuild;
  const handleEnded = useCallback(() => {
    // The page covers its picture now, not only once the new player reports.
    onMessage({ type: "boot" });
    onEnded?.();
    rebuild();
  }, [onEnded, onMessage, rebuild]);
  const attempted = useRef({ videoKey, attempt });
  useEffect(() => {
    // The players go from page to page. A number from another page says nothing about this one.
    const before = attempted.current;
    attempted.current = { videoKey, attempt };
    if (before.videoKey === videoKey && attempt > before.attempt) rebuild();
  }, [attempt, rebuild, videoKey]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <WebView
        key={page.generation}
        ref={webView}
        source={{ html: page.html, baseUrl: `${TRAILER_PLAYER_ORIGIN}/` }}
        originWhitelist={["*"]}
        injectedJavaScriptBeforeContentLoaded={Platform.OS === "ios" ? FRAME_SCRIPTS : undefined}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
        onMessage={(event) => receive(parseTrailerPlayerMessage(event.nativeEvent.data))}
        onShouldStartLoadWithRequest={(request) =>
          // The player frame inside the page loads freely. The page itself may not go anywhere else.
          request.isTopFrame === false ||
          request.url.startsWith("https://www.youtube.com/embed/") ||
          request.url === "about:blank" ||
          request.url === "about:srcdoc" ||
          request.url === `${TRAILER_PLAYER_ORIGIN}/`
        }
        onError={() => {
          missing.current = true;
          onMessage({ type: "error", code: PLAYER_ERROR_UNREACHABLE });
        }}
        // The system can discard a web view's process to reclaim memory, which
        // leaves a blank view. Build the page again in the state wanted now.
        onContentProcessDidTerminate={handleEnded}
        onRenderProcessGone={handleEnded}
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
