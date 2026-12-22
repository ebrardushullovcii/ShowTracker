// A trailer is 16:9 and a phone is about 9:19. What is left under a full-width
// frame is almost exactly a 2:3 poster, so that is what the page is: the
// trailer on top, the title's key art below it, edge to edge. The picture is
// never cropped and nothing on the screen is filler.

/** Height kept under the frame for the title, synopsis and actions. */
export const TRAILER_INFO_ROOM = 250;
/** The same on a wide window, where the actions sit beside the text instead of stacked. */
export const TRAILER_INFO_ROOM_WIDE = 262;
/** The row under the frame with the time and the full-screen button. */
export const TRAILER_TIMELINE_HEIGHT = 44;
/** Lower than this and wider than tall: a phone's browser held sideways. */
const SHORT_UNDER = 480;
const SIDE_GAP = 20;
const WIDE_FROM = 900;
const WIDE_COLUMN = 640;
const MAX_COLUMN = 1120;
const MIN_COLUMN = 280;
const FRAME = 16 / 9;
const POSTER = 2 / 3;

type Box = { left: number; top: number; width: number; height: number };

/** Full screen keeps this much beside the picture for its buttons: nothing may lie on a playing video. */
export const FULL_BAR = 48;

export type TrailerLayout = {
  width: number;
  height: number;
  /** Space the top controls take. Page content starts below it. */
  top: number;
  /** Space to keep clear at the bottom (a tab bar floating over the page). */
  bottom: number;
  /** Width of the content column: the frame and the text under it. */
  column: number;
  frame: Box;
  /** The frame turned on its side to fill a portrait screen. The box is before the turn. */
  turned: Box;
  /** Top of the row past the turned frame's end, where the full-screen buttons go. */
  turnedBar: number;
  /** Key art under the frame, and how much larger it is drawn when it covers the whole page. */
  poster: { top: number; height: number; coverScale: number };
  /** The column is narrower than the page, so it floats with rounded corners. */
  floating: boolean;
  /** Room for the actions in a row beside the text. */
  wide: boolean;
  /** On a short screen the words go here, beside the picture instead of under it. */
  side: { left: number; width: number } | null;
};

export function getTrailerLayout(size: {
  width: number;
  height: number;
  top: number;
  bottom: number;
  /** The status bar and camera, which full screen stays clear of. */
  inset?: number;
}): TrailerLayout {
  const { width, height, top, bottom, inset = 0 } = size;
  // On a phone the screen width decides. On a wide window the height does:
  // the frame grows until the text under it would no longer fit.
  const fit = (infoRoom: number) => {
    const room = Math.max(0, height - top - bottom - infoRoom);
    return Math.round(Math.min(width, MAX_COLUMN, Math.max(MIN_COLUMN, room * FRAME)));
  };
  // The actions only go beside the text when the column is wide enough to hold both.
  const wide = width >= WIDE_FROM && fit(TRAILER_INFO_ROOM_WIDE) >= WIDE_COLUMN;
  const short = height < SHORT_UNDER && width > height;
  const column = short
    ? Math.round(Math.max(MIN_COLUMN, Math.min(width * 0.55, (height - top - bottom - TRAILER_TIMELINE_HEIGHT) * FRAME)))
    : fit(wide ? TRAILER_INFO_ROOM_WIDE : TRAILER_INFO_ROOM);
  const frameHeight = Math.round(column / FRAME);
  const frame = { left: short ? SIDE_GAP : Math.round((width - column) / 2), top, width: column, height: frameHeight };
  const sideLeft = frame.left + column + SIDE_GAP;

  // On its side the frame's length runs down the screen, between the status bar
  // and the tab bar, with a row for the buttons at its end.
  const room = Math.max(0, height - inset - bottom - FULL_BAR);
  const length = Math.round(Math.min(room, width * FRAME));
  const across = Math.round(length / FRAME);
  const turned = { left: (width - length) / 2, top: inset + (room - across) / 2, width: length, height: across };

  const posterTop = top + frameHeight;
  const posterHeight = Math.max(Math.round(width / POSTER), height - posterTop);
  return {
    width,
    height,
    top,
    bottom,
    column,
    frame,
    turned,
    turnedBar: height - bottom - FULL_BAR,
    poster: { top: posterTop, height: posterHeight, coverScale: Math.max(1, height / posterHeight) },
    floating: column < width - 1,
    wide,
    side: short ? { left: sideLeft, width: width - sideLeft - SIDE_GAP } : null,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;
const NEW_FOR_DAYS = 60;

/** "2024", "Out now", "Coming Dec 25", "Coming Mar 2027" or "Coming 2028", by how close the date is. */
export function releaseLabel(
  firstAired: string | null | undefined,
  nowMs: number,
  kind: "movie" | "tv" | "returning" = "movie"
): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(firstAired ?? "");
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const released = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(released) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const days = (released - nowMs) / DAY_MS;
  if (days <= -NEW_FOR_DAYS) return String(year);
  if (days <= 0) return kind === "tv" ? "New series" : "Out now";
  if (days < NEW_FOR_DAYS) return `Coming ${MONTHS[month - 1]} ${day}`;
  return days < 330 ? `Coming ${MONTHS[month - 1]} ${year}` : `Coming ${year}`;
}

/** 75 becomes "1:15". */
export function clockLabel(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
