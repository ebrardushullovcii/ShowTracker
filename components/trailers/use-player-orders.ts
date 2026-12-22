import { useCallback, useEffect, useRef } from "react";
import type { TrailerPlayerProps } from "@/components/trailers/TrailerPlayer";
import type { TrailerPlayerCommand, TrailerPlayerLoad, TrailerPlayerMessage } from "@/lib/trailers/player-document";

/** Turns what the player should be doing into orders to its page, wherever that page is hosted. */
export function usePlayerOrders(props: TrailerPlayerProps, order: (command: TrailerPlayerCommand) => void) {
  const { videoKey, playing, muted, rate, seek } = props;
  const latest = useRef(props);
  latest.current = props;

  const wanted = useCallback((): TrailerPlayerLoad => {
    const { videoKey, captionsWithSound, playing, muted, startAt } = latest.current;
    return { videoKey, captionsWithSound, playing, muted, start: startAt() };
  }, []);

  // The page is built with the first video. The ones after it are orders.
  const shown = useRef(videoKey);
  useEffect(() => {
    if (shown.current === videoKey) return;
    shown.current = videoKey;
    order({ load: wanted() });
  }, [order, videoKey, wanted]);
  useEffect(() => {
    order(muted ? "mute" : "unmute");
  }, [muted, order]);
  // Before playing: a trailer that starts over should not show where it was.
  useEffect(() => {
    if (seek) order(`seek:${seek.seconds}`);
  }, [order, seek]);
  useEffect(() => {
    order(playing ? "play" : "pause");
  }, [order, playing]);
  useEffect(() => {
    order(`rate:${rate}`);
  }, [order, rate]);

  const receive = useCallback(
    (message: TrailerPlayerMessage | null) => {
      if (!message) return;
      const { videoKey, playing, muted, onMessage } = latest.current;
      if (message.type === "boot" || message.type === "ready") {
        // An order sent while the page was still loading had nowhere to land.
        if (message.video !== videoKey) order({ load: wanted() });
        order(muted ? "mute" : "unmute");
        order(playing ? "play" : "pause");
      }
      // The player can still have something to say about the video before this one.
      if (message.video === videoKey) onMessage(message);
    },
    [order, wanted]
  );

  return { wanted, receive };
}
