import { v } from "convex/values";

export const franchiseMediaType = v.union(v.literal("tv"), v.literal("movie"));

/** What a title is to the one it is listed under. */
export const franchiseRelation = v.union(
  v.literal("spinoff"),
  v.literal("revival"),
  v.literal("sequel"),
  v.literal("prequel"),
  v.literal("continuation_movie"),
  v.literal("special_movie"),
  v.literal("more_seasons"),
  v.literal("remake"),
  v.literal("original"),
  v.literal("related_movie"),
);

export const franchiseItem = v.object({
  mediaType: franchiseMediaType,
  tmdbId: v.number(),
  title: v.string(),
  relation: franchiseRelation,
  posterUrl: v.optional(v.string()),
  backdropUrl: v.optional(v.string()),
  firstAired: v.optional(v.string()),
  overview: v.optional(v.string()),
  genres: v.optional(v.array(v.string())),
  genreIds: v.optional(v.array(v.number())),
  rating: v.optional(v.number()),
  voteCount: v.optional(v.number()),
  originalLanguage: v.optional(v.string()),
  originCountry: v.optional(v.array(v.string())),
});

export const franchiseLinkFields = {
  // "tv:65930" or "movie:875828"
  sourceKey: v.string(),
  sourceTitle: v.string(),
  items: v.array(franchiseItem),
};
