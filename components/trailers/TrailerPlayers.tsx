import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { TrailerPlayer } from "@/components/trailers/TrailerPlayer";
import type { TrailerLayout } from "@/lib/trailers/layout";
import type { TrailerPlayerMessage } from "@/lib/trailers/player-document";
import {
  PLAYERS,
  fewerSeats,
  movePlayer,
  playerPages,
  standIn,
  type PlayerHealth,
  type PlayerRequest,
  type Seats,
  type TrailerStage,
} from "@/lib/trailers/stage";
import type { TrailerFeedItem } from "@/lib/trailers/types";

/** The other players wait this long for the trailer on screen to start, and no longer. */
const HEAD_START_MS = 1500;
/**
 * YouTube's player keeps some of every video it has shown, about 3 MB each. After
 * this many it starts afresh. That takes seconds of work, so not more often.
 */
const FRESH_AFTER = 18;

/**
 * The players, standing behind the pages at the places of their picture frames.
 * They scroll with the pages and are never taken down between trailers: starting
 * a player takes seconds, giving a running one the next video a fraction of one.
 */
export function TrailerPlayers({
  stage,
  items,
  index,
  first,
  players = PLAYERS,
  layout,
  muted,
  onEnded,
}: {
  stage: TrailerStage;
  items: TrailerFeedItem[];
  /** The page on screen. */
  index: number;
  /** The first page with a player (see `firstPlayerPage`). */
  first: number;
  players?: number;
  layout: TrailerLayout;
  muted: boolean;
  /** The system ended a player to get its memory back. */
  onEnded: () => void;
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
  const [seats, setSeats] = useState<Seats>(() => Array.from({ length: players }, (_, player) => player));
  const [seated, setSeated] = useState(players);
  if (players < seated) {
    setSeated(players);
    setSeats(fewerSeats(seats, first, players));
  }
  const activeKey = items[index]?.key;
  const [last, setLast] = useState({ key: activeKey, index });
  if (last.key !== activeKey || last.index !== index) {
    setLast({ key: activeKey, index });
    if (activeKey && last.key === activeKey) {
      setSeats(movePlayer(seats, last.index, index, seated));
    }
  }
  const health = useRef<PlayerHealth[]>([]);
  const report = useCallback((player: number, state: PlayerHealth) => {
    health.current[player] = state;
    if (state === "broken") setSeats((current) => standIn(current, player, health.current));
  }, []);

  const pages = playerPages(first, seated);
  return seats.map((seat, player) => {
    if (seat === null) return null;
    const page = pages[seat];
    return (
      <Player
        key={player}
        player={player}
        stage={stage}
        itemKey={items[page]?.key}
        waits={page !== index && settledOn !== index}
        // As far away as there are players, with a trailer playing on screen: time enough to come up again.
        spare={page === index + seated - 1 && settledOn === index}
        style={{ ...layout.frame, top: page * layout.height + layout.frame.top }}
        muted={muted}
        onHealth={report}
        onEnded={onEnded}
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
  spare,
  style,
  muted,
  onHealth,
  onEnded,
  onPlaying,
}: {
  player: number;
  stage: TrailerStage;
  itemKey: string | undefined;
  /** Not its turn yet to load anything. */
  waits: boolean;
  /** Nobody needs it for a while. */
  spare: boolean;
  style: ViewStyle;
  muted: boolean;
  onHealth: (player: number, state: PlayerHealth) => void;
  onEnded: () => void;
  onPlaying?: () => void;
}) {
  const request = useSyncExternalStore(stage.subscribe, () => (itemKey && !waits ? stage.get(itemKey) : null));
  // With nothing to show it holds still and keeps its last video.
  const last = useRef<PlayerRequest | null>(null);
  if (request) last.current = request;
  const current = useRef(request);
  current.current = request;
  const [generation, setGeneration] = useState(0);
  // Counted as it is handed out, so the fresh one starts with the trailer it is needed for.
  const videoKey = request?.videoKey;
  const shownKeys = useRef<{ last?: string; count: number }>({ count: 0 });
  useEffect(() => {
    if (!videoKey || shownKeys.current.last === videoKey) return;
    shownKeys.current = { last: videoKey, count: shownKeys.current.count + 1 };
    if (!spare || shownKeys.current.count <= FRESH_AFTER) return;
    shownKeys.current.count = 1;
    setGeneration((value) => value + 1);
  }, [spare, videoKey]);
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
      <TrailerPlayer key={generation} {...shown} playing={!!request?.playing} muted={muted} onMessage={handleMessage} onEnded={onEnded} />
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { position: "absolute", overflow: "hidden", backgroundColor: "#000" },
});
