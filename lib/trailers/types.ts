import type { NormalizedShow } from "../api/types";
import type { FranchiseRelation } from "../recommendations/franchise";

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
export type TrailerReason = { title: string; relation: "favorite" | "watched" | "planned" | "liked" | FranchiseRelation };

/** The two feeds: what is still to come, and everything that can be watched today. */
export type TrailerScope = "upcoming" | "out";

/** A show the viewer watches is coming back. */
export type TrailerReturn = {
  /** The number, when it is certain. Without one it is "new episodes". */
  season?: number;
  airs?: string;
};

export type TrailerType = "movie" | "tv" | "anime";

/** A title on its way into the feed. `ready` is set when its trailer is already known. */
export type TrailerCandidate = {
  mediaBucket?: TrailerType;
  show: NormalizedShow;
  reason?: TrailerReason;
  ready?: TrailerFeedItem;
  /** Here because of something they just liked or added. The feed keeps these apart. */
  follows?: boolean;
};

/** One page of the feed: a title and its playable videos, best first. */
export type TrailerFeedItem = {
  mediaBucket?: TrailerType;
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

/** Which feed something with this release date belongs in. Without a date it has not been announced yet. */
export function trailerScope(released: string | undefined, nowMs: number): TrailerScope {
  return released && released <= new Date(nowMs).toISOString().slice(0, 10) ? "out" : "upcoming";
}

export function trailerTitleKey(show: Pick<NormalizedShow, "mediaType" | "tmdbId">): string | null {
  if ((show.mediaType !== "movie" && show.mediaType !== "tv") || typeof show.tmdbId !== "number") {
    return null;
  }
  return `${show.mediaType}:${show.tmdbId}`;
}
