// Which trailers this device has already shown, so a returning viewer starts on
// something new instead of last visit's first page. It is a small device
// preference, not account data: entries age out and the list is capped so it
// stays well inside the size a keychain item can hold.

export const SEEN_TRAILERS_STORAGE_KEY = "showtracker.trailers.seen.v1";
export const SEEN_TRAILERS_LIMIT = 150;
export const SEEN_TRAILERS_MAX_AGE_DAYS = 21;

const DAY_MS = 86_400_000;
const ENTRY = /^([mt])(\d{1,10})\.([0-9a-z]{1,6})$/;

export function dayNumber(timeMs: number) {
  return Math.floor(timeMs / DAY_MS);
}

/** Reads the stored list, dropping malformed and expired entries. */
export function decodeSeenTrailers(text: string | null | undefined, nowMs: number): Map<string, number> {
  const seen = new Map<string, number>();
  if (!text) return seen;
  const today = dayNumber(nowMs);
  for (const part of text.split(",")) {
    const match = ENTRY.exec(part);
    if (!match) continue;
    const day = Number.parseInt(match[3], 36);
    if (!Number.isFinite(day) || day > today || today - day > SEEN_TRAILERS_MAX_AGE_DAYS) continue;
    seen.set(`${match[1] === "m" ? "movie" : "tv"}:${match[2]}`, day);
  }
  return seen;
}

/** Newest first, capped. Keys that are not `movie:<id>` or `tv:<id>` are skipped. */
export function encodeSeenTrailers(seen: ReadonlyMap<string, number>): string {
  const parts: { text: string; day: number }[] = [];
  for (const [key, day] of seen) {
    const match = /^(movie|tv):(\d{1,10})$/.exec(key);
    if (!match || !Number.isFinite(day) || day < 0) continue;
    parts.push({ text: `${match[1] === "movie" ? "m" : "t"}${match[2]}.${Math.floor(day).toString(36)}`, day });
  }
  return parts
    .sort((a, b) => b.day - a.day)
    .slice(0, SEEN_TRAILERS_LIMIT)
    .map((part) => part.text)
    .join(",");
}
