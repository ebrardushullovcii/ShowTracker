import { dayNumber } from "./seen";

// Titles an earlier visit ranked and found a poor match. Without this every
// visit ranks them again on its way to something new, so the tab opens slower
// the more it is used. A small device note like the seen list: entries age out,
// and the text stays inside the size a keychain item can hold.

export const WEAK_FITS_STORAGE_KEY = "showtracker.trailers.weak.v1";
/** Tastes and lists move on. After this a title gets another chance. */
export const WEAK_FIT_DAYS = 7;
const MAX_TEXT = 2000;

const PREFIX = { movie: "m", tv: "t" } as const;

/** Days are written once per group and ids in base 36, which fits about 300 titles. */
export function encodeWeakFits(weak: ReadonlyMap<string, number>): string {
  const groups = new Map<string, string[]>();
  for (const [key, day] of [...weak].sort((a, b) => b[1] - a[1])) {
    const match = /^(movie|tv):(\d{1,10})$/.exec(key);
    if (!match || !Number.isInteger(day) || day < 0) continue;
    const group = `${PREFIX[match[1] as keyof typeof PREFIX]}${day.toString(36)}`;
    groups.set(group, [...(groups.get(group) ?? []), Number(match[2]).toString(36)]);
  }
  let text = "";
  for (const [group, ids] of groups) {
    for (const [index, id] of ids.entries()) {
      const next = `${index ? "," : `${text ? ";" : ""}${group}:`}${id}`;
      if (text.length + next.length > MAX_TEXT) return text;
      text += next;
    }
  }
  return text;
}

export function decodeWeakFits(text: string | null | undefined, nowMs: number): Map<string, number> {
  const weak = new Map<string, number>();
  const today = dayNumber(nowMs);
  for (const part of (text ?? "").split(";")) {
    const match = /^([mt])([0-9a-z]{1,6}):([0-9a-z,]+)$/.exec(part);
    if (!match) continue;
    const day = Number.parseInt(match[2], 36);
    if (day > today || today - day >= WEAK_FIT_DAYS) continue;
    for (const id of match[3].split(",")) {
      const value = Number.parseInt(id, 36);
      if (Number.isSafeInteger(value) && value > 0) weak.set(`${match[1] === "m" ? "movie" : "tv"}:${value}`, day);
    }
  }
  return weak;
}
