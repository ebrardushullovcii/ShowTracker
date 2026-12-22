import type { NormalizedShow } from "../api/types";

export type TrailerVideo = {
  /** YouTube video id. */
  key: string;
  name: string;
  kind: "trailer" | "teaser";
  official: boolean;
  language?: string;
  publishedAt?: string;
};

/** Artwork made for showing big: tall key art, without lettering where there is any, and the title's own logo. */
export type TrailerArt = {
  poster?: string;
  logo?: { url: string; aspect: number };
};

/** Why a title is in this viewer's feed. */
export type TrailerReason = { title: string; relation: "favorite" | "watched" | "planned" };

/** A show the viewer watches is coming back. */
export type TrailerReturn = {
  /** The number, when it is certain. Without one it is "new episodes". */
  season?: number;
  airs?: string;
};

/** A title on its way into the feed. `ready` is set when its trailer is already known. */
export type TrailerCandidate = { show: NormalizedShow; reason?: TrailerReason; ready?: TrailerFeedItem };

/** One page of the feed: a title and its playable videos, best first. */
export type TrailerFeedItem = {
  /** `movie:123` or `tv:456`, the same key the tracked-library maps use. */
  key: string;
  routeId: string;
  show: NormalizedShow;
  /** The first entry plays. The rest stand in when a video cannot be embedded. */
  videos: TrailerVideo[];
  tagline?: string;
  art?: TrailerArt;
  /** Not originally in English, so its trailer may not be either. */
  foreign?: boolean;
  reason?: TrailerReason;
  runtimeMinutes?: number;
  returning?: TrailerReturn;
};

export type TrailerMediaType = "movie" | "tv";

export function trailerTitleKey(show: Pick<NormalizedShow, "mediaType" | "tmdbId">): string | null {
  if ((show.mediaType !== "movie" && show.mediaType !== "tv") || typeof show.tmdbId !== "number") {
    return null;
  }
  return `${show.mediaType}:${show.tmdbId}`;
}
