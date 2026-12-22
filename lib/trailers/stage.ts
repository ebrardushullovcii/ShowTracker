import type { TrailerPlayerMessage } from "./player-document";

/** Players kept running: for the page on screen and the pages a swipe away. */
const PLAYERS = 3;

/**
 * The page each player stands on while page `index` is on screen. A swipe sends
 * one player ahead to a new page and leaves the other two where they are.
 */
export function playerPages(index: number): number[] {
  const first = Math.max(0, index - 1);
  return Array.from({ length: PLAYERS }, (_, player) => first + ((((player - first) % PLAYERS) + PLAYERS) % PLAYERS));
}

/** "proven" has played a video. "ready" has come up and may still turn out broken. */
export type PlayerHealth = "coming up" | "ready" | "proven" | "broken";

/**
 * Who sits where after `player` broke: the best of the others changes places with
 * it. With none that has come up yet, everyone stays and the page waits for the new one.
 */
export function standIn(seats: number[], player: number, health: (PlayerHealth | undefined)[]): number[] {
  const others = seats.map((_, other) => other).filter((other) => other !== player);
  const other = others.find((one) => health[one] === "proven") ?? others.find((one) => health[one] === "ready");
  if (other === undefined) return seats;
  return seats.map((seat, one) => (one === player ? seats[other] : one === other ? seats[player] : seat));
}

/** What a page asks of the player in its picture frame. */
export type PlayerRequest = {
  videoKey: string;
  /** Keep captions with the sound on. */
  captionsWithSound?: boolean;
  playing: boolean;
  /** Playback speed. */
  rate: number;
  /** Moves the trailer to a point. A new object is a new request. */
  seek: { seconds: number } | null;
  /** The second to begin at whenever the video has to be loaded. */
  startAt: () => number;
  /** Goes up to have the player built again from nothing. */
  attempt: number;
  onMessage: (message: TrailerPlayerMessage) => void;
};

/**
 * Where the pages leave their requests. A page comes and goes with every swipe
 * and a player takes seconds to come up, so the players stand outside the pages
 * and pick up what the page they stand on is asking for.
 */
export type TrailerStage = ReturnType<typeof createTrailerStage>;

export function createTrailerStage() {
  const requests = new Map<string, PlayerRequest>();
  const listeners = new Set<() => void>();
  return {
    get: (key: string): PlayerRequest | null => requests.get(key) ?? null,
    set: (key: string, request: PlayerRequest | null) => {
      if ((requests.get(key) ?? null) === request) return;
      if (request) requests.set(key, request);
      else requests.delete(key);
      [...listeners].forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
