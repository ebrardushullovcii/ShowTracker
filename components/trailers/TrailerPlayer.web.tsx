import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  buildTrailerPlayerDocument,
  parseTrailerPlayerMessage,
  trailerPlayerCommandMessage,
  type TrailerPlayerCommand,
} from "@/lib/trailers/player-document";
import type { TrailerPlayerProps } from "./TrailerPlayer";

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

// Web: the same player page the phones use, in a frame instead of a web view.
export const TrailerPlayer = memo(function TrailerPlayer({ videoKey, playing, muted, captionsWithSound, seek, onMessage }: TrailerPlayerProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const wanted = useRef({ playing, muted });
  wanted.current = { playing, muted };
  const listener = useRef(onMessage);
  listener.current = onMessage;
  // The page starts in the state wanted when it is built. Later changes are orders.
  const [html] = useState(() =>
    buildTrailerPlayerDocument({ videoKey, captionsWithSound, origin: window.location.origin, ...wanted.current })
  );

  const order = useCallback((command: TrailerPlayerCommand) => {
    frame.current?.contentWindow?.postMessage(trailerPlayerCommandMessage(command), window.location.origin);
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const message = parseTrailerPlayerMessage(event.data);
      if (!message) return;
      // An order sent while the page was still loading had nowhere to land.
      if (message.type === "boot" || message.type === "ready") {
        order(wanted.current.muted ? "mute" : "unmute");
        order(wanted.current.playing ? "play" : "pause");
      }
      listener.current(message);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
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

  return (
    <iframe
      ref={frame}
      srcDoc={html}
      title="Trailer"
      allow="autoplay; encrypted-media"
      tabIndex={-1}
      aria-hidden
      style={frameStyle}
    />
  );
});
