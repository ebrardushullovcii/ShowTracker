// Which trailers the viewer has watched lately, so they start on something new
// instead of last visit's first page. The account keeps the list for all their
// devices. Each device has a copy for when the account cannot be reached, small
// enough for a keychain item. Entries age out.

export const SEEN_TRAILERS_STORAGE_KEY = "showtracker.trailers.seen.v1";
/** Trailers this device's player refuses, kept in the same way. Another device may well play them. */
export const REFUSED_TRAILERS_STORAGE_KEY = "showtracker.trailers.refused.v1";
/** What a device keeps. */
export const SEEN_TRAILERS_LIMIT = 150;
/** What the account keeps: about 40 a day for as long as one counts. */
export const ACCOUNT_SEEN_LIMIT = 800;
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

/** Adds what `other` has seen. For one that is in both, the later day counts. Returns the keys that are new or later. */
export function mergeSeenTrailers(seen: Map<string, number>, other: ReadonlyMap<string, number>): string[] {
  const later: string[] = [];
  for (const [key, day] of other) {
    if ((seen.get(key) ?? -1) >= day) continue;
    seen.set(key, day);
    later.push(key);
  }
  return later;
}

/** Newest first, capped. Keys that are not `movie:<id>` or `tv:<id>` are skipped. */
export function encodeSeenTrailers(seen: ReadonlyMap<string, number>, limit = SEEN_TRAILERS_LIMIT): string {
  const parts: { text: string; day: number }[] = [];
  for (const [key, day] of seen) {
    const match = /^(movie|tv):(\d{1,10})$/.exec(key);
    if (!match || !Number.isFinite(day) || day < 0) continue;
    parts.push({ text: `${match[1] === "movie" ? "m" : "t"}${match[2]}.${Math.floor(day).toString(36)}`, day });
  }
  return parts
    .sort((a, b) => b.day - a.day)
    .slice(0, limit)
    .map((part) => part.text)
    .join(",");
}
