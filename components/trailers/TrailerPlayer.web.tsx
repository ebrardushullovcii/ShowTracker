import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { usePlayerOrders } from "@/components/trailers/use-player-orders";
import {
  buildTrailerPlayerDocument,
  parseTrailerPlayerMessage,
  trailerPlayerCommandMessage,
  type TrailerPlayerCommand,
} from "@/lib/trailers/player-document";
import type { TrailerPlayerProps } from "./TrailerPlayer";

/** A browser does not let a page change what is inside YouTube's frame. */
export const PICTURE_IS_BARE = false;

const frameStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  border: 0,
  background: "#000",
  // The feed owns scrolling, taps and keys. The player is only ever looked at.
  pointerEvents: "none",
};

const touchableStyle: CSSProperties = { ...frameStyle, pointerEvents: "auto" };

// Web: the same player page the phones use, in a frame instead of a web view.
export const TrailerPlayer = memo(function TrailerPlayer(props: TrailerPlayerProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const order = useCallback((command: TrailerPlayerCommand) => {
    frame.current?.contentWindow?.postMessage(trailerPlayerCommandMessage(command), window.location.origin);
  }, []);
  const { wanted, receive } = usePlayerOrders(props, order);
  // The page starts in the state wanted when it is built. Later changes are orders.
  const [html] = useState(() => buildTrailerPlayerDocument({ ...wanted(), origin: window.location.origin }));

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (frame.current && event.source === frame.current.contentWindow) receive(parseTrailerPlayerMessage(event.data));
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [receive]);

  return (
    <iframe
      ref={frame}
      srcDoc={html}
      title="Trailer"
      allow="autoplay; encrypted-media"
      tabIndex={-1}
      aria-hidden
      style={props.touchable ? touchableStyle : frameStyle}
    />
  );
});
