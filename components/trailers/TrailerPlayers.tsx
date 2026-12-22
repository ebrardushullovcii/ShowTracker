import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { TrailerPlayer } from "@/components/trailers/TrailerPlayer";
import type { TrailerLayout } from "@/lib/trailers/layout";
import type { TrailerPlayerMessage } from "@/lib/trailers/player-document";
import { playerPages, standIn, type PlayerHealth, type PlayerRequest, type TrailerStage } from "@/lib/trailers/stage";
import type { TrailerFeedItem } from "@/lib/trailers/types";

/** The other players wait this long for the trailer on screen to start, and no longer. */
const HEAD_START_MS = 1500;

/** The picture turned on its side to fill an upright screen. */
export function turnedFrame(layout: TrailerLayout) {
  return { ...layout.turned, transform: [{ rotate: "90deg" as const }] };
}

/**
 * The players, standing behind the pages at the places of their picture frames.
 * They scroll with the pages and are never taken down between trailers: starting
 * a player takes seconds, giving a running one the next video a fraction of one.
 */
export function TrailerPlayers({
  stage,
  items,
  index,
  layout,
  full,
  muted,
}: {
  stage: TrailerStage;
  items: TrailerFeedItem[];
  /** The page on screen. */
  index: number;
  layout: TrailerLayout;
  full: boolean;
  muted: boolean;
}) {
  // The trailer on screen has the device and the connection to itself until it
  // plays. Only then are the others given theirs to make ready.
  const [settledOn, setSettledOn] = useState(-1);
  const settle = useCallback(() => setSettledOn(index), [index]);
  useEffect(() => {
    const timer = setTimeout(settle, HEAD_START_MS);
    return () => clearTimeout(timer);
  }, [settle]);

  // Each player keeps its seat from page to page. When one breaks, one that works
  // takes over its page and the broken one is built again out of sight.
  const [seats, setSeats] = useState([0, 1, 2]);
  const health = useRef<PlayerHealth[]>([]);
  const report = useCallback((player: number, state: PlayerHealth) => {
    health.current[player] = state;
    if (state === "broken") setSeats((current) => standIn(current, player, health.current));
  }, []);

  const pages = playerPages(index);
  return seats.map((seat, player) => {
    const page = pages[seat];
    const box = full && page === index ? turnedFrame(layout) : layout.frame;
    return (
      <Player
        key={player}
        player={player}
        stage={stage}
        itemKey={items[page]?.key}
        waits={page !== index && settledOn !== index}
        style={{ ...box, top: page * layout.height + box.top }}
        muted={muted}
        onHealth={report}
        onPlaying={page === index ? settle : undefined}
      />
    );
  });
}

const Player = memo(function Player({
  player,
  stage,
  itemKey,
  waits,
  style,
  muted,
  onHealth,
  onPlaying,
}: {
  player: number;
  stage: TrailerStage;
  itemKey: string | undefined;
  /** Not its turn yet to load anything. */
  waits: boolean;
  style: ViewStyle;
  muted: boolean;
  onHealth: (player: number, state: PlayerHealth) => void;
  onPlaying?: () => void;
}) {
  const request = useSyncExternalStore(stage.subscribe, () => (itemKey && !waits ? stage.get(itemKey) : null));
  // With nothing to show it holds still and keeps its last video.
  const last = useRef<PlayerRequest | null>(null);
  if (request) last.current = request;
  const current = useRef(request);
  current.current = request;
  const [generation, setGeneration] = useState(0);
  const handleMessage = useCallback(
    (message: TrailerPlayerMessage) => {
      if (message.type === "boot") onHealth(player, "coming up");
      else if (message.type === "ready") onHealth(player, "ready");
      else if (message.type === "state" && message.state === 1) {
        onHealth(player, "proven");
        onPlaying?.();
      }
      current.current?.onMessage(message);
      if (message.type === "stalled") {
        last.current = null;
        setGeneration((value) => value + 1);
        onHealth(player, "broken");
      }
    },
    [onHealth, onPlaying, player]
  );
  const shown = request ?? last.current;
  if (!shown) return null;
  return (
    <View pointerEvents="none" style={[styles.frame, style]}>
      <TrailerPlayer key={generation} {...shown} playing={!!request?.playing} muted={muted} onMessage={handleMessage} />
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { position: "absolute", overflow: "hidden", backgroundColor: "#000" },
});
