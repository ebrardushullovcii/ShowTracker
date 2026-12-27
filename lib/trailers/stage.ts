import type { TrailerPlayerMessage } from "./player-document";

/** Players kept running: for the page on screen and the two after it. */
export const PLAYERS = 3;
/** And when the device is short of memory: each one takes about 200 MB. */
export const FEW_PLAYERS = 2;

/**
 * The first page with a player while page `index` is on screen, and `from` was
 * before it. A page they are leaving keeps its player until it is out of sight.
 * After that the player goes ahead: hardly anyone swipes back.
 */
export function firstPlayerPage(index: number, from: number): number {
  return index > from ? index - 1 : index;
}

/**
 * The page each player stands on, from page `first` on. Moving on by a page
 * sends one player ahead and leaves the other two where they are.
 */
export function playerPages(first: number, players = PLAYERS): number[] {
  return Array.from({ length: players }, (_, player) => first + ((((player - first) % players) + players) % players));
}

/** Where each player sits among the pages of `playerPages`. A player that was let go has no seat. */
export type Seats = (number | null)[];

/** Who stays when there are to be fewer: the players on the first pages, each on the page it is on. */
export function fewerSeats(seats: Seats, first: number, players: number): Seats {
  const now = playerPages(first, seats.length);
  const then = playerPages(first, players);
  return seats.map((seat) => {
    const next = seat === null ? -1 : then.indexOf(now[seat]);
    return next < 0 ? null : next;
  });
}

/** When filtering moves the same page to the front, keep its original WebView. */
export function movePlayer(seats: Seats, from: number, to: number, players: number): Seats {
  const shift = (to - from) % players;
  return seats.map((seat) => seat === null ? null : (seat + shift + players) % players);
}

/** "proven" has played a video. "ready" has come up and may still turn out broken. */
export type PlayerHealth = "coming up" | "ready" | "proven" | "broken";

/**
 * Who sits where after `player` broke: the best of the others changes places with
 * it. With none that has come up yet, everyone stays and the page waits for the new one.
 */
export function standIn(seats: Seats, player: number, health: (PlayerHealth | undefined)[]): Seats {
  const others = seats.flatMap((seat, other) => (other !== player && seat !== null ? [other] : []));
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
