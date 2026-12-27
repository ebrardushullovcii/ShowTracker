import type { NormalizedShow } from "../api/types";
import type { TrailerFeedItem, TrailerType } from "./types";

export const TYPES_STORAGE_KEY = "showtracker.trailers.types.v1";
export const TRAILER_TYPES: readonly TrailerType[] = ["movie", "tv", "anime"];
export const TYPE_LABELS = { movie: "Movies", tv: "TV Shows", anime: "Anime" };

export function normalizeTypes(value: unknown): TrailerType[] {
  if (!Array.isArray(value) || value.some((type) => !TRAILER_TYPES.includes(type))) return [];
  const ordered = TRAILER_TYPES.filter((type) => value.includes(type));
  return ordered.length === TRAILER_TYPES.length ? [] : ordered;
}

export function decodeTypes(text: string | null | undefined) {
  try {
    return normalizeTypes(JSON.parse(text ?? "[]"));
  } catch {
    return [];
  }
}

export function encodeTypes(types: readonly TrailerType[]) {
  return JSON.stringify(normalizeTypes(types));
}

// Keep all three individual checks until dismissal so one can still be removed.
export function toggleType(draft: readonly TrailerType[], type: TrailerType | "all"): TrailerType[] {
  if (type === "all") return [];
  return draft.includes(type) ? draft.filter((entry) => entry !== type) : [...draft, type];
}

export function matchesType(types: readonly TrailerType[], bucket: TrailerType) {
  return !types.length || types.includes(bucket);
}

export function showBucket(show: Pick<NormalizedShow, "mediaType">, japaneseAnimation = false): TrailerType {
  if (show.mediaType === "movie") return "movie";
  return show.mediaType === "anime" || japaneseAnimation ? "anime" : "tv";
}

export function trailerBucket(item: Pick<TrailerFeedItem, "show" | "mediaBucket">) {
  return item.mediaBucket ?? showBucket(item.show);
}

export function detailsBucket(
  show: Pick<NormalizedShow, "mediaType">,
  details: { original_language?: string; genres?: { id: number; name: string }[] },
  fallback = showBucket(show)
): TrailerType {
  if (!details.original_language || !details.genres) return fallback;
  return showBucket(show, details.original_language === "ja" &&
    details.genres.some(({ id, name }) => id === 16 || name === "Animation"));
}
