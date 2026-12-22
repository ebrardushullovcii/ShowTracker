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

/** One page of the feed: a title and its playable videos, best first. */
export type TrailerFeedItem = {
  /** `movie:123` or `tv:456`, the same key the tracked-library maps use. */
  key: string;
  routeId: string;
  show: NormalizedShow;
  /** The first entry plays. The rest stand in when a video cannot be embedded. */
  videos: TrailerVideo[];
  tagline?: string;
  runtimeMinutes?: number;
};

export type TrailerMediaType = "movie" | "tv";

export function trailerTitleKey(show: Pick<NormalizedShow, "mediaType" | "tmdbId">): string | null {
  if ((show.mediaType !== "movie" && show.mediaType !== "tv") || typeof show.tmdbId !== "number") {
    return null;
  }
  return `${show.mediaType}:${show.tmdbId}`;
}
