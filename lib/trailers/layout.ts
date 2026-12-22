// A trailer is 16:9 and a phone is not. Rather than crop the picture to fill a
// portrait screen, each page keeps the whole frame sharp, fills the rest of
// the screen with a blurred wash of the title's artwork, and puts the words and
// buttons underneath the frame, never on top of the video.

/** Height kept under the frame for the title, synopsis and actions. */
export const TRAILER_INFO_ROOM = 236;
/** The same on a wide window, where the actions sit beside the text instead of stacked. */
export const TRAILER_INFO_ROOM_WIDE = 172;
const WIDE_FROM = 900;
const WIDE_COLUMN = 640;
const MAX_COLUMN = 1040;
const MIN_COLUMN = 280;

export type TrailerLayout = {
  width: number;
  height: number;
  /** Space the top controls take. Page content starts below it. */
  top: number;
  /** Space to keep clear at the bottom (a tab bar floating over the page). */
  bottom: number;
  /** Width of the content column: the frame and the text under it. */
  column: number;
  frameHeight: number;
  /** The column is narrower than the page, so it floats with rounded corners. */
  floating: boolean;
  /** Room for the actions in a row beside the text. */
  wide: boolean;
};

export function getTrailerLayout(size: { width: number; height: number; top: number; bottom: number }): TrailerLayout {
  const { width, height, top, bottom } = size;
  // On a phone the screen width decides. On a wide window the height does:
  // the frame grows until the text under it would no longer fit.
  const fit = (infoRoom: number) => {
    const room = Math.max(0, height - top - bottom - infoRoom);
    return Math.round(Math.min(width, MAX_COLUMN, Math.max(MIN_COLUMN, (room * 16) / 9)));
  };
  // The actions only go beside the text when the column is wide enough to hold both.
  const wide = width >= WIDE_FROM && fit(TRAILER_INFO_ROOM_WIDE) >= WIDE_COLUMN;
  const column = fit(wide ? TRAILER_INFO_ROOM_WIDE : TRAILER_INFO_ROOM);
  return {
    width,
    height,
    top,
    bottom,
    column,
    frameHeight: Math.round((column * 9) / 16),
    floating: column < width - 1,
    wide,
  };
}

/** "2024" for a released title, "Coming Dec 18" or "Coming 2027" for a future one. */
export function releaseLabel(firstAired: string | null | undefined, nowMs: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(firstAired ?? "");
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const released = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(released) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (released <= nowMs) return String(year);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // Within a year the day matters. Beyond that only the year does.
  return released - nowMs < 330 * 86_400_000 ? `Coming ${months[month - 1]} ${day}` : `Coming ${year}`;
}
